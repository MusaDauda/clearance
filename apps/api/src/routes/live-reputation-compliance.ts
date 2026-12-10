import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ClearanceError,
  DossierExporter,
  REGULATORY_CITATIONS,
  verifySignedDossier,
  type Article12Dossier,
  type ConcordiumLiveBridge,
  type SignedArticle12Dossier,
} from '@clearance/sdk';
import type { LiveEscrowOrderStore } from '../db/live-escrow-orders.js';
import type { LivePortalStore } from '../db/live-portal.js';
import type { LiveReputationStore } from '../db/live-reputation.js';

const uint64Pattern = /^(?:0|[1-9][0-9]{0,19})$/;
const hex64Pattern = /^[0-9a-f]{64}$/;

function createDossierExporterFromPem(privateKeyPem: string): DossierExporter {
  const privateKey = createPrivateKey(privateKeyPem);
  const spkiDer = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const rawPubHex = spkiDer.subarray(spkiDer.length - 32).toString('hex');
  return new DossierExporter(privateKeyPem, rawPubHex);
}

export function registerLiveReputationAndComplianceRoutes(
  app: FastifyInstance,
  reputationStore: LiveReputationStore,
  escrowOrders: LiveEscrowOrderStore | null,
  liveChain: ConcordiumLiveBridge,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
  contracts: { reputation: bigint; cis8004: bigint },
  options?: { dossierSigningKeyPem?: string; portalStore?: LivePortalStore },
) {
  const exporter = options?.dossierSigningKeyPem ? createDossierExporterFromPem(options.dossierSigningKeyPem) : null;

  app.get('/api/v1/reputation', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const [orders, reviews, blockedCounts] = await Promise.all([
      escrowOrders ? escrowOrders.listByPrincipal(account) : Promise.resolve([]),
      reputationStore.listReviews(account),
      reputationStore.countBlockedByBadge(account),
    ]);

    const byBadge = new Map<string, {
      sellerBadgeId: string;
      sellerAccount: string;
      uniquePrincipals: number;
      blockedSybilAttempts: number;
      totalSettledVolumeMinor: string;
      averageRatingBps: number;
      releasedCount: number;
      refundedTimeoutCount: number;
      reviews: Array<{
        reviewId: string;
        orderId: string;
        ratingBps: number;
        identityNullifierHex: string;
        txHash: string;
        blockHash: string;
        createdAtIso: string;
      }>;
    }>();

    for (const order of orders) {
      const entry = byBadge.get(order.seller_badge_id) ?? {
        sellerBadgeId: order.seller_badge_id,
        sellerAccount: order.seller_account,
        uniquePrincipals: 0,
        blockedSybilAttempts: blockedCounts.get(order.seller_badge_id) ?? 0,
        totalSettledVolumeMinor: '0',
        averageRatingBps: 0,
        releasedCount: 0,
        refundedTimeoutCount: 0,
        reviews: [],
      };
      if (order.state === 'released') {
        entry.releasedCount += 1;
        entry.totalSettledVolumeMinor = (BigInt(entry.totalSettledVolumeMinor) + BigInt(order.amount_minor)).toString();
      } else if (order.state === 'refunded') {
        entry.refundedTimeoutCount += 1;
      }
      byBadge.set(order.seller_badge_id, entry);
    }

    for (const rev of reviews) {
      const entry = byBadge.get(rev.seller_badge_id) ?? {
        sellerBadgeId: rev.seller_badge_id,
        sellerAccount: rev.seller_account,
        uniquePrincipals: 0,
        blockedSybilAttempts: blockedCounts.get(rev.seller_badge_id) ?? 0,
        totalSettledVolumeMinor: '0',
        averageRatingBps: 0,
        releasedCount: 0,
        refundedTimeoutCount: 0,
        reviews: [],
      };
      entry.reviews.push({
        reviewId: rev.review_id,
        orderId: rev.order_id,
        ratingBps: rev.rating_bps,
        identityNullifierHex: rev.identity_nullifier_hex,
        txHash: rev.tx_hash,
        blockHash: rev.block_hash,
        createdAtIso: (rev.created_at instanceof Date ? rev.created_at : new Date(rev.created_at)).toISOString(),
      });
      entry.uniquePrincipals = entry.reviews.length;
      const sum = entry.reviews.reduce((acc, r) => acc + r.ratingBps, 0);
      entry.averageRatingBps = Math.round(sum / entry.reviews.length);
      byBadge.set(rev.seller_badge_id, entry);
    }

    return reply.header('Cache-Control', 'no-store').send({
      contract: `${contracts.reputation},0`,
      sellers: [...byBadge.values()],
      totalReviews: reviews.length,
    });
  });

  app.post<{
    Body: {
      orderId?: string;
      ratingBps?: number;
      identityNullifierHex?: string;
      txHash?: string;
    };
  }>('/api/v1/reputation/feedback', async (req, reply) => {
    const account = await authenticatedAccount(req);
    if (!escrowOrders) {
      throw new ClearanceError('ESCROW_STORE_UNAVAILABLE', 'Escrow persistence is not configured', 503);
    }
    const orderId = req.body?.orderId ?? '';
    const ratingBps = req.body?.ratingBps;
    const identityNullifierHex = req.body?.identityNullifierHex ?? '';
    const txHash = req.body?.txHash ?? '';

    if (!uint64Pattern.test(orderId) || typeof ratingBps !== 'number' || !Number.isInteger(ratingBps) ||
        ratingBps < 0 || ratingBps > 10000 || !hex64Pattern.test(identityNullifierHex) || !hex64Pattern.test(txHash)) {
      throw new ClearanceError('INVALID_FEEDBACK_INTENT', 'Expected orderId, ratingBps (0..10000), identityNullifierHex, and txHash', 400);
    }

    const order = await escrowOrders.getByOrderId(account, orderId);
    if (!order) {
      throw new ClearanceError('ESCROW_ORDER_NOT_FOUND', 'No matching persisted escrow order for this wallet', 404);
    }
    if (order.state !== 'released' && order.state !== 'refunded') {
      throw new ClearanceError('ORDER_NOT_SETTLED', 'Feedback requires a finalized settled escrow order', 409);
    }

    const tx = await liveChain.lookupTransaction(txHash);
    const expectedTarget = contracts.reputation > 0n ? `<${contracts.reputation}, 0>` : null;
    if (!tx.foundOnChain || tx.status !== 'finalized' || tx.executionOutcome !== 'success' ||
        !tx.blockHashes[0] || tx.sender !== account ||
        tx.entrypoint !== 'clearance_reputation.submit_verified_feedback' ||
        (expectedTarget && tx.target !== expectedTarget)) {
      throw new ClearanceError(
        'FEEDBACK_TX_NOT_FINALIZED',
        'Feedback transaction is not a finalized submit_verified_feedback call on the pinned reputation contract',
        409,
      );
    }

    const saved = await reputationStore.recordReview(account, {
      sellerBadgeId: order.seller_badge_id,
      sellerAccount: order.seller_account,
      orderId: order.order_id,
      identityNullifierHex,
      ratingBps,
      txHash,
      blockHash: tx.blockHashes[0],
    });

    return reply.status(201).header('Cache-Control', 'no-store').send({
      reviewId: saved.review_id,
      sellerBadgeId: saved.seller_badge_id,
      orderId: saved.order_id,
      ratingBps: saved.rating_bps,
      txHash: saved.tx_hash,
      blockHash: saved.block_hash,
    });
  });

  app.post('/api/v1/compliance/export', async (req, reply) => {
    const account = await authenticatedAccount(req);
    if (!exporter) {
      throw new ClearanceError('DOSSIER_SIGNER_UNCONFIGURED', 'Compliance dossier signing key is not configured', 503);
    }
    const [orders, reviews, org] = await Promise.all([
      escrowOrders ? escrowOrders.listByPrincipal(account) : Promise.resolve([]),
      reputationStore.listReviews(account),
      options?.portalStore ? options.portalStore.getOrInitOrg(account) : Promise.resolve(null),
    ]);

    const settledOrders = orders.filter((o) => o.state === 'released' || o.state === 'refunded');
    const dossier: Article12Dossier = {
      schemaVersion: 'CLEARANCE-EU-AI-ACT-ART12-V1',
      dossierId: `dos_${randomUUID().slice(0, 12)}`,
      generatedAtIso: new Date().toISOString(),
      swarmSessionId: `live_${account.slice(0, 10)}`,
      regulationRefs: [
        REGULATORY_CITATIONS.euAiActArticle12,
        REGULATORY_CITATIONS.ukOnlineSafetyAct,
      ],
      principalIdentity: {
        principalBadgeId: `${contracts.cis8004}:0`,
        principalDid: `did:ccd:testnet:acc:${account}`,
        ownerAccount: account,
        corporateLeiCode: org?.corporate_lei || 'UNREGISTERED',
        leiCredentialHash: 'UNAVAILABLE',
        cis8004ContractIndex: `${contracts.cis8004},0`,
      },
      delegationTimeline: [],
      zkVerificationReceipts: [],
      humanConsentReceipts: [],
      escrowAndSybilAudit: settledOrders.map((order) => {
        const rev = reviews.find((r) => r.order_id === order.order_id);
        return {
          orderId: Number(order.order_id),
          escrowReceiptId: Number(order.order_id),
          settlementRail: 'cis2_teurq_escrow',
          amountMinor: Number(order.amount_minor),
          expectedSchemaHash: order.committed_payload_sha256 ?? 'UNAVAILABLE',
          revealedPayloadSha256: order.committed_payload_sha256 ?? 'UNAVAILABLE',
          outcome: order.state === 'released' ? 'RELEASED' : 'REFUNDED_TIMEOUT',
          settlementTxHash: order.settlement_tx_hash ?? order.lock_tx_hash,
          ...(rev ? { identityNullifierHex: rev.identity_nullifier_hex } : {}),
        };
      }),
      privacyGuardianEscalation: {
        legalNotice:
          'Concordium identity disclosure requires a formal judicial court order and is never a self-serve API.',
        statutoryBasis: [
          REGULATORY_CITATIONS.euAiActArticle12,
          REGULATORY_CITATIONS.ukOnlineSafetyAct,
        ],
        subjectOwnerAccount: account,
        subjectDid: `did:ccd:testnet:acc:${account}`,
        credentialRegistrationId: 'UNAVAILABLE',
        identityProviderIndex: 0,
        requiredCourtOrderJurisdictions: 2,
        anonymityRevokerQuorum:
          '2-of-3 Independent Privacy Guardian Law Firms + Issuing Identity Provider',
        privacyGuardiansUrl: 'https://www.concordium.com/privacy-guardians',
      },
    };

    const bundle = exporter.exportSigned(dossier);
    const pdf = exporter.renderPdfBuffer(bundle);
    return reply.header('Cache-Control', 'no-store').send({
      bundle,
      pdfBase64: pdf.toString('base64'),
      pdfByteLength: pdf.byteLength,
    });
  });

  app.post<{ Body: SignedArticle12Dossier }>('/api/v1/compliance/verify', async (req) => {
    return verifySignedDossier(req.body);
  });
}
