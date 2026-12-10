import { generateKeyPairSync, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, type ConcordiumLiveBridge } from '@clearance/sdk';
import type { LiveEscrowOrderRecord, LiveEscrowOrderStore } from '../src/db/live-escrow-orders.js';
import type { LivePortalStore } from '../src/db/live-portal.js';
import type { LiveReputationReviewRecord, LiveReputationStore } from '../src/db/live-reputation.js';
import { registerLiveReputationAndComplianceRoutes } from '../src/routes/live-reputation-compliance.js';

const principal = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const seller = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';

let app: ReturnType<typeof Fastify> | null = null;

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

describe('live reputation and compliance routes', () => {
  it('enforces settled-order eligibility, Sybil nullifier uniqueness, and real Article 12 dossier export/verify', async () => {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });

    const reviews: LiveReputationReviewRecord[] = [];
    const blocked = new Map<string, number>();

    const reputationStore = {
      async listReviews() {
        return reviews;
      },
      async countBlockedByBadge() {
        return blocked;
      },
      async recordReview(
        _p: string,
        input: {
          sellerBadgeId: string;
          sellerAccount: string;
          orderId: string;
          identityNullifierHex: string;
          ratingBps: number;
          txHash: string;
          blockHash: string;
        },
      ) {
        if (reviews.some((r) => r.seller_badge_id === input.sellerBadgeId && r.identity_nullifier_hex === input.identityNullifierHex)) {
          blocked.set(input.sellerBadgeId, (blocked.get(input.sellerBadgeId) ?? 0) + 1);
          throw new ClearanceError('SYBIL_DUPLICATE_NULLIFIER', 'Duplicate nullifier', 409);
        }
        const rec: LiveReputationReviewRecord = {
          review_id: randomUUID(),
          principal_account: principal,
          seller_badge_id: input.sellerBadgeId,
          seller_account: input.sellerAccount,
          order_id: input.orderId,
          identity_nullifier_hex: input.identityNullifierHex,
          rating_bps: input.ratingBps,
          tx_hash: input.txHash,
          block_hash: input.blockHash,
          created_at: new Date(),
        };
        reviews.push(rec);
        return rec;
      },
    } as unknown as LiveReputationStore;

    const orders: LiveEscrowOrderRecord[] = [
      {
        order_id: '101',
        principal_account: principal,
        buyer_account: principal,
        seller_account: seller,
        seller_badge_id: '8b08000000000000',
        amount_minor: '90000',
        sla_deadline_at: new Date(),
        state: 'released',
        lock_operation_id: randomUUID(),
        lock_tx_hash: '11'.repeat(32),
        commit_tx_hash: '22'.repeat(32),
        settlement_tx_hash: '33'.repeat(32),
        committed_payload_sha256: '44'.repeat(32),
        receipt: {},
        refund_claimed_at: null,
        refund_worker_id: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        order_id: '102',
        principal_account: principal,
        buyer_account: principal,
        seller_account: seller,
        seller_badge_id: '8b08000000000000',
        amount_minor: '50000',
        sla_deadline_at: new Date(),
        state: 'locked',
        lock_operation_id: randomUUID(),
        lock_tx_hash: '55'.repeat(32),
        commit_tx_hash: null,
        settlement_tx_hash: null,
        committed_payload_sha256: null,
        receipt: null,
        refund_claimed_at: null,
        refund_worker_id: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
    ];

    const escrowOrders = {
      async listByPrincipal() {
        return orders;
      },
      async getByOrderId(_p: string, orderId: string) {
        return orders.find((o) => o.order_id === orderId) ?? null;
      },
    } as unknown as LiveEscrowOrderStore;

    const liveChain = {
      lookupTransaction: vi.fn().mockResolvedValue({
        foundOnChain: true,
        status: 'finalized',
        executionOutcome: 'success',
        sender: principal,
        target: '<13379, 0>',
        entrypoint: 'clearance_reputation.submit_verified_feedback',
        blockHashes: ['aa'.repeat(32)],
      }),
    } as unknown as ConcordiumLiveBridge;

    const { privateKey } = generateKeyPairSync('ed25519');
    const dossierSigningKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const portalStore = {
      async getOrInitOrg() {
        return { corporate_lei: '529900T8BM49AURSDO55' };
      },
    } as unknown as LivePortalStore;

    registerLiveReputationAndComplianceRoutes(app, reputationStore, escrowOrders, liveChain, async () => principal, {
      reputation: 13379n,
      cis8004: 12802n,
    }, { dossierSigningKeyPem, portalStore });

    // Unsettled order rejected
    const unsettled = await app.inject({
      method: 'POST',
      url: '/api/v1/reputation/feedback',
      payload: {
        orderId: '102',
        ratingBps: 9500,
        identityNullifierHex: 'cc'.repeat(32),
        txHash: 'dd'.repeat(32),
      },
    });
    expect(unsettled.statusCode).toBe(409);
    expect(unsettled.json().code).toBe('ORDER_NOT_SETTLED');

    // Settled order accepted
    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/reputation/feedback',
      payload: {
        orderId: '101',
        ratingBps: 9800,
        identityNullifierHex: 'cc'.repeat(32),
        txHash: 'dd'.repeat(32),
      },
    });
    expect(ok.statusCode).toBe(201);

    // Duplicate nullifier blocked
    const dup = await app.inject({
      method: 'POST',
      url: '/api/v1/reputation/feedback',
      payload: {
        orderId: '101',
        ratingBps: 5000,
        identityNullifierHex: 'cc'.repeat(32),
        txHash: 'ee'.repeat(32),
      },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('SYBIL_DUPLICATE_NULLIFIER');

    const rep = await app.inject({ method: 'GET', url: '/api/v1/reputation' });
    expect(rep.statusCode).toBe(200);
    expect(rep.json().sellers[0]).toMatchObject({
      sellerBadgeId: '8b08000000000000',
      releasedCount: 1,
      blockedSybilAttempts: 1,
      averageRatingBps: 9800,
    });

    const exported = await app.inject({ method: 'POST', url: '/api/v1/compliance/export' });
    expect(exported.statusCode).toBe(200);
    const { bundle, pdfBase64 } = exported.json();
    expect(Buffer.from(pdfBase64, 'base64').subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(bundle.dossier.escrowAndSybilAudit).toHaveLength(1);
    expect(bundle.dossier.escrowAndSybilAudit[0].orderId).toBe(101);

    const verified = await app.inject({ method: 'POST', url: '/api/v1/compliance/verify', payload: bundle });
    expect(verified.json().valid).toBe(true);

    const tampered = { ...bundle, dossier: { ...bundle.dossier, swarmSessionId: 'tampered' } };
    const badVerify = await app.inject({ method: 'POST', url: '/api/v1/compliance/verify', payload: tampered });
    expect(badVerify.json().valid).toBe(false);
  });
});
