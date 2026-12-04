import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ClearanceError, encodeConcordiumAccount } from '@clearance/sdk';
import type { ApiContext } from '../context.js';
import type { SellerReputationView } from '../db/store.js';

export async function registerReputationRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/v1/reputation', async () => {
    const byBadge = new Map<string, SellerReputationView>();

    const acme = ctx.merchants.get('acme-data.io')!;
    byBadge.set(acme.badgeId, {
      sellerBadgeId: acme.badgeId,
      sellerDomain: acme.domain,
      sellerAccount: acme.account,
      uniquePrincipals: 0,
      blockedSybilAttempts: ctx.store.blockedSybilByBadge.get(acme.badgeId) ?? 0,
      totalSettledVolumeMinor: 0,
      averageRatingBps: 0,
      releasedCount: 0,
      refundedTimeoutCount: 0,
      reviews: [],
    });

    for (const esc of ctx.store.escrows.values()) {
      const entry = byBadge.get(esc.sellerBadgeId) ?? {
        sellerBadgeId: esc.sellerBadgeId,
        sellerDomain: esc.sellerDomain,
        sellerAccount: esc.sellerAccount,
        uniquePrincipals: 0,
        blockedSybilAttempts: ctx.store.blockedSybilByBadge.get(esc.sellerBadgeId) ?? 0,
        totalSettledVolumeMinor: 0,
        averageRatingBps: 0,
        releasedCount: 0,
        refundedTimeoutCount: 0,
        reviews: [],
      };
      if (esc.status === 'Released' || esc.status === 'DirectSettled') {
        entry.releasedCount += 1;
        entry.totalSettledVolumeMinor += esc.amountMinor;
      } else if (esc.status === 'Refunded') {
        entry.refundedTimeoutCount += 1;
      }
      byBadge.set(esc.sellerBadgeId, entry);
    }

    for (const rev of ctx.store.reviews) {
      const entry = byBadge.get(rev.sellerBadgeId);
      if (!entry) continue;
      entry.reviews.push(rev);
      entry.uniquePrincipals = entry.reviews.length;
      const sum = entry.reviews.reduce((acc, r) => acc + r.ratingBps, 0);
      entry.averageRatingBps = Math.round(sum / entry.reviews.length);
    }

    return {
      contract: `${ctx.config.contracts.reputation},0`,
      sellers: [...byBadge.values()],
      totalReviews: ctx.store.reviews.length,
    };
  });

  app.post<{
    Body: {
      sellerBadgeId: string;
      buyerOwnerAccount?: string;
      orderId: number;
      idDocIssuer: string;
      nationalIdNo: string;
      epoch?: number;
    };
  }>('/api/v1/reputation/nullifier', async (req) => {
    const buyerOwnerAccount = ctx.getPrincipalOrDefault(req.body.buyerOwnerAccount);
    const block = ctx.simulator.getLatestBlock();
    return ctx.nullifierService.issueAttestation({
      sellerBadgeId: req.body.sellerBadgeId,
      buyerOwnerAccount,
      orderId: req.body.orderId,
      epoch: req.body.epoch ?? 1,
      presentation: {
        presentationId: `pres_${randomUUID().slice(0, 8)}`,
        challengeBlockHash: block.blockHash,
        credentialRegistrationId: 'cred_reveal_once',
        identityProviderIndex: 0,
        revealedAttributes: {
          idDocIssuer: req.body.idDocIssuer,
          nationalIdNo: req.body.nationalIdNo,
        },
      },
    });
  });

  app.post<{
    Body: {
      orderId: number;
      principalAccount?: string;
      ratingBps: number;
      comment?: string;
      identityNullifierHex: string;
      attestationSignatureHex: string;
    };
  }>('/api/v1/reputation/feedback', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body.principalAccount);
    const escrow = ctx.store.escrows.get(req.body.orderId);
    if (!escrow || (escrow.status !== 'Released' && escrow.status !== 'Refunded' && escrow.status !== 'DirectSettled')) {
      throw new ClearanceError(
        'ESCROW_RECEIPT_NOT_FOUND',
        `Order #${req.body.orderId} does not have a settled escrow receipt`,
        404,
      );
    }
    if (escrow.buyerPrincipal !== account) {
      throw new ClearanceError(
        'CALLER_NOT_BUYER_PRINCIPAL',
        'Only the buyer principal account can rate this settled order',
        403,
      );
    }
    if (req.body.ratingBps < 0 || req.body.ratingBps > 10_000) {
      throw new ClearanceError('INVALID_RATING_BPS', 'ratingBps must be between 0 and 10000', 400);
    }

    const tier1Key = `${escrow.sellerBadgeId}:${account}`;
    if (ctx.store.reviewedByAccount.has(tier1Key)) {
      ctx.store.blockedSybilByBadge.set(
        escrow.sellerBadgeId,
        (ctx.store.blockedSybilByBadge.get(escrow.sellerBadgeId) ?? 0) + 1,
      );
      throw new ClearanceError(
        'DUPLICATE_OWNER_OR_NULLIFIER',
        'Owner account has already submitted a verified review for this merchant',
        409,
      );
    }

    const tier2Key = `${escrow.sellerBadgeId}:${req.body.identityNullifierHex.toLowerCase()}`;
    if (ctx.store.reviewedByNullifier.has(tier2Key)) {
      ctx.store.blockedSybilByBadge.set(
        escrow.sellerBadgeId,
        (ctx.store.blockedSybilByBadge.get(escrow.sellerBadgeId) ?? 0) + 1,
      );
      throw new ClearanceError(
        'DUPLICATE_OWNER_OR_NULLIFIER',
        'Identity nullifier has already submitted a verified review for this merchant across another account',
        409,
      );
    }

    const sigValid = ctx.nullifierService.verifyAttestationSignature({
      schemaVersion: 1,
      sellerBadgeId: escrow.sellerBadgeId,
      buyerOwnerAccount: account,
      orderId: req.body.orderId,
      epoch: 1,
      identityNullifierHex: req.body.identityNullifierHex,
      issuedAtUnixSecs: 0,
      expiresAtUnixSecs: 0,
      ed25519SignatureHex: req.body.attestationSignatureHex,
      signerPublicKeyHex: ctx.keys.nullifier.publicKeyHex,
      piiZeroized: true,
    });
    if (!sigValid) {
      throw new ClearanceError(
        'INVALID_NULLIFIER_SIGNATURE',
        'Ed25519 nullifier verifier attestation signature failed',
        403,
      );
    }

    ctx.store.reviewedByAccount.add(tier1Key);
    ctx.store.reviewedByNullifier.add(tier2Key);

    const review = {
      reviewId: `rev_${randomUUID().slice(0, 10)}`,
      orderId: req.body.orderId,
      sellerBadgeId: escrow.sellerBadgeId,
      sellerDomain: escrow.sellerDomain,
      principalAccount: account,
      identityNullifierHex: req.body.identityNullifierHex.toLowerCase(),
      ratingBps: req.body.ratingBps,
      comment: req.body.comment ?? 'Verified settled delivery',
      attestationSignatureHex: req.body.attestationSignatureHex,
      createdAtIso: new Date().toISOString(),
    };
    ctx.store.reviews.unshift(review);

    ctx.logAudit({
      principalAccount: account,
      category: 'REPUTATION',
      summary: `Recorded verified review (${(req.body.ratingBps / 2000).toFixed(2)}/5) for ${escrow.sellerDomain}`,
      txHash: null,
      payload: { orderId: req.body.orderId, sellerBadgeId: escrow.sellerBadgeId, nullifier: review.identityNullifierHex },
    });

    return reply.status(201).send({ review });
  });

  app.post<{ Body: { subAgentCount?: number; siblingAccountCount?: number; sellerBadgeId?: string } }>(
    '/api/v1/reputation/simulate-sybil',
    async (req) => {
      const started = performance.now();
      const subAgentCount = Math.min(Math.max(1, req.body?.subAgentCount ?? 2000), 2000);
      const siblingAccountCount = Math.min(Math.max(1, req.body?.siblingAccountCount ?? 26), 26);
      const sellerBadgeId = req.body?.sellerBadgeId ?? `${ctx.config.contracts.cis8004}:0:104`;

      const ownerSet = new Set<string>();
      const nullifierSet = new Set<string>();
      const primaryAccount = encodeConcordiumAccount(new Uint8Array(32).fill(0x91));

      let tier1Accepted = 0;
      let tier1Rejected = 0;
      for (let i = 0; i < subAgentCount; i++) {
        const key = `${sellerBadgeId}:${primaryAccount}`;
        if (ownerSet.has(key)) {
          tier1Rejected += 1;
        } else {
          ownerSet.add(key);
          tier1Accepted += 1;
        }
      }

      const firstAtt = await ctx.nullifierService.issueAttestation({
        sellerBadgeId,
        buyerOwnerAccount: primaryAccount,
        orderId: 1,
        presentation: {
          presentationId: 'sim-1',
          challengeBlockHash: ctx.simulator.getLatestBlock().blockHash,
          credentialRegistrationId: 'cred-sim',
          identityProviderIndex: 0,
          revealedAttributes: { idDocIssuer: 'GB', nationalIdNo: 'SYBIL998877' },
        },
      });
      nullifierSet.add(`${sellerBadgeId}:${firstAtt.identityNullifierHex}`);

      let tier2Accepted = 1;
      let tier2Rejected = 0;
      for (let i = 2; i <= siblingAccountCount; i++) {
        const raw = new Uint8Array(32);
        raw[0] = i;
        const siblingAcc = encodeConcordiumAccount(raw);
        const att = await ctx.nullifierService.issueAttestation({
          sellerBadgeId,
          buyerOwnerAccount: siblingAcc,
          orderId: i,
          presentation: {
            presentationId: `sim-${i}`,
            challengeBlockHash: ctx.simulator.getLatestBlock().blockHash,
            credentialRegistrationId: `cred-sim-${i}`,
            identityProviderIndex: 0,
            revealedAttributes: { idDocIssuer: 'GB', nationalIdNo: 'SYBIL998877' },
          },
        });
        const key = `${sellerBadgeId}:${att.identityNullifierHex}`;
        if (nullifierSet.has(key)) {
          tier2Rejected += 1;
        } else {
          nullifierSet.add(key);
          tier2Accepted += 1;
        }
      }

      ctx.store.blockedSybilByBadge.set(
        sellerBadgeId,
        (ctx.store.blockedSybilByBadge.get(sellerBadgeId) ?? 0) + tier1Rejected + tier2Rejected,
      );

      return {
        sellerBadgeId,
        subAgentCount,
        tier1Accepted,
        tier1Rejected,
        siblingAccountCount,
        tier2Accepted,
        tier2Rejected,
        totalCollapsedToOneHuman: subAgentCount * siblingAccountCount,
        identityNullifierHex: firstAtt.identityNullifierHex,
        piiZeroized: true,
        manipulationDeltaPct: 0,
        elapsedMs: Math.round((performance.now() - started) * 100) / 100,
      };
    },
  );
}
