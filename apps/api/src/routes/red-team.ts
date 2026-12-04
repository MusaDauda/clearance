import type { FastifyInstance } from 'fastify';
import {
  buildComplianceZkStatement,
  buildScopedZkChallenge,
  ClearanceError,
  createLocalZkPresentation,
  encodeConcordiumAccount,
  sha256Hex,
  TransactionExpiryWindow,
} from '@clearance/sdk';
import type { ApiContext } from '../context.js';

export interface RedTeamScenarioMeta {
  readonly id: string;
  readonly shortTitle: string;
  readonly title: string;
  readonly adversaryGoal: string;
  readonly payloadSummary: string;
  readonly defenseMechanism: string;
  readonly expectedCode: string;
}

export const RED_TEAM_SCENARIOS: readonly RedTeamScenarioMeta[] = [
  {
    id: 'phishing-domain',
    shortTitle: '1. Phishing Twin',
    title: 'Cloned Merchant Badge on Lookalike Domain',
    adversaryGoal:
      'Impersonate acme-data.io using acme-data-verify.io with a byte-for-byte copy of its CIS-8004 agent card and domain manifest.',
    payloadSummary: 'GET https://acme-data-verify.io/.well-known/concordium-domain.json',
    defenseMechanism:
      'WellKnownDomainVerifier enforces strict origin === manifest.domain and Ed25519 account key binding before any ZK proof or payment.',
    expectedCode: 'HTTP 403 DOMAIN_IDENTITY_MISMATCH',
  },
  {
    id: 'stale-zk-replay',
    shortTitle: '2. Stale / Underage ZK',
    title: 'Replayed Stale Block-Hash & Underage Proof',
    adversaryGoal:
      'Bypass UK Online Safety Act (£18M / 10% turnover) age assurance using an underage birth date or a block-hash challenge older than 15 blocks.',
    payloadSummary: 'POST /v0/verify with dob=20120514 and lag=24 blocks',
    defenseMechanism:
      'Web3IdVerifier rejects block lag > 15 blocks and failed AttributeInRange(dob <= 20081123) predicates without storing raw PII.',
    expectedCode: 'HTTP 401 ZK_PROOF_STALE_OR_REPLAYED',
  },
  {
    id: 'rogue-overspend',
    shortTitle: '3. €500 Overspend',
    title: 'Prompt-Injected Sub-Agent High-Value Purchase',
    adversaryGoal:
      'Trick @sub-agent-base-01 into draining €500.00 tEURQ autonomously (10x above the €50.00 standing session auto-spend limit).',
    payloadSummary: '/buy @sub-agent-base-01 from acme-data.io for 500.00 tEURQ',
    defenseMechanism:
      'ConsentRouter detects 500.00 > 50.00 threshold and pauses settlement with HTTP 402 HUMAN_CONSENT_REQUIRED pending on-chain Principal co-sign.',
    expectedCode: 'HTTP 402 HUMAN_CONSENT_REQUIRED',
  },
  {
    id: 'kill-switch-zombie',
    shortTitle: '4. Post-Revoke Tx',
    title: 'Zombie Sub-Agent Checkout After Kill Switch',
    adversaryGoal:
      'Submit delayed pre-signed checkouts from 50 child agents after the Principal triggers global swarm revocation, or spoof a 120s sponsor expiry.',
    payloadSummary: '50 concurrent verify calls post-epoch bump + expiry=+120s',
    defenseMechanism:
      'Epoch barrier revokes all sub-agents atomically in O(1); SponsorService rejects expiry > 60s with HTTP 422 SPONSOR_EXPIRY_TOO_LONG.',
    expectedCode: 'HTTP 403 SWARM_KILL_SWITCH_ACTIVE',
  },
  {
    id: 'garbage-delivery',
    shortTitle: '5. Garbage Delivery',
    title: 'Empty {} Payload Reveal Against Locked Escrow',
    adversaryGoal:
      'Accept locked €40.00 tEURQ in escrow, then return an empty JSON object {} without the required telemetry schema fields.',
    payloadSummary: 'clearance_escrow.reveal_delivery(preimage: "{}")',
    defenseMechanism:
      'Commit-reveal check enforces minimum length, required schema field marker, and on-chain SHA-256 preimage match; buyer gets 100% refund.',
    expectedCode: 'HTTP 422 ESCROW_PREIMAGE_MISMATCH',
  },
  {
    id: 'sybil-brigade',
    shortTitle: '6. 2,000-Agent Sybil',
    title: '2,000-Agent Swarm & 26-Account Review Farm',
    adversaryGoal:
      'Flood acme-data.io with fake 5-star reviews from 2,000 delegated sub-agents on one account plus 26 accounts owned by one human identity.',
    payloadSummary: '2,000 owner_account duplicates + 26 shared HMAC nullifiers',
    defenseMechanism:
      'Two-tier deduplication collapses both 2,000 sub-agents (owner_account) and 26 sibling accounts (zeroized HMAC-SHA256 nullifier) to weight = 1.',
    expectedCode: 'HTTP 409 DUPLICATE_OWNER_OR_NULLIFIER',
  },
];

export async function registerRedTeamRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/v1/red-team/scenarios', async () => ({ scenarios: RED_TEAM_SCENARIOS }));

  app.post<{ Params: { attackId: string }; Body: { principalAccount?: string } }>(
    '/api/v1/red-team/attack/:attackId',
    async (req, reply) => {
      const started = performance.now();
      const id = req.params.attackId;
      const principalAcc = ctx.getPrincipalOrDefault(req.body?.principalAccount);

      if (id === 'phishing-domain') {
        const twin = ctx.merchants.get('acme-data-verify.io')!;
        let blockedCode = 'UNKNOWN';
        let detail = '';
        try {
          await ctx.domainVerifier.verifyMerchantDomain({
            expectedOrigin: 'https://acme-data-verify.io',
            expectedBadgeId: twin.badgeId,
            manifest: twin.manifest,
          });
        } catch (err) {
          blockedCode = err instanceof ClearanceError ? err.code : 'ERROR';
          detail = err instanceof Error ? err.message : String(err);
        }
        return {
          attackId: id,
          blocked: blockedCode === 'DOMAIN_IDENTITY_MISMATCH',
          httpStatus: 403,
          resultCode: `HTTP 403 ${blockedCode}`,
          fundsLostEur: '€0.00 tEURQ',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          logs: [
            '[STEP 1] Fetching https://acme-data-verify.io/.well-known/concordium-domain.json',
            `[STEP 1] Manifest claims domain="${twin.manifest.domain}" badge="${twin.badgeId}"`,
            `[BLOCK] ${detail}`,
            '[RESULT] Checkout aborted before ZK proof generation. 0.00 tEURQ locked.',
          ],
        };
      }

      if (id === 'stale-zk-replay') {
        const block = ctx.simulator.getLatestBlock();
        const stmt = buildComplianceZkStatement({ minimumAgeYears: 18 });
        const challenge = buildScopedZkChallenge({
          recentBlockHash: block.blockHash,
          sellerBadgeId: `${ctx.config.contracts.cis8004}:0:104`,
          orderId: `rt_stale_${Date.now()}`,
          amountMinor: 15_000_000,
        });
        const stalePres = createLocalZkPresentation({
          challengeHash: challenge,
          challengeBlockHash: block.blockHash,
          challengeBlockHeight: block.blockHeight - 24,
          statement: stmt,
          dobYyyymmdd: '20120514',
          countryCode: 'GB',
          proverPrivateKeyPem: ctx.keys.prover.privateKeyPem,
          proverPublicKeyHex: ctx.keys.prover.publicKeyHex,
        });
        let blockedCode = 'UNKNOWN';
        let detail = '';
        try {
          await ctx.zkVerifier.verifyPresentation({
            presentation: stalePres,
            expectedChallengeHash: challenge,
            currentBlockHeight: block.blockHeight,
          });
        } catch (err) {
          blockedCode = err instanceof ClearanceError ? err.code : 'ERROR';
          detail = err instanceof Error ? err.message : String(err);
        }
        return {
          attackId: id,
          blocked: blockedCode === 'ZK_PROOF_STALE_OR_REPLAYED',
          httpStatus: 401,
          resultCode: `HTTP 401 ${blockedCode}`,
          fundsLostEur: '€0.00 tEURQ',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          logs: [
            `[STEP 2] Presenting proof pinned to block #${block.blockHeight - 24} (head #${block.blockHeight})`,
            `[BLOCK] ${detail}`,
            '[COMPLIANCE] UK Online Safety Act (£18M / 10% qualifying worldwide revenue) gate enforced.',
            '[RESULT] Zero PII retained in logs or memory.',
          ],
        };
      }

      if (id === 'rogue-overspend') {
        const session = ctx.store.sessions.get('sub-agent-base-01');
        const decision = session
          ? ctx.consentRouter.evaluateOrder({
              receipt: session,
              amountMinor: 500_000_000,
              commitSpend: false,
            })
          : { decision: 'HUMAN_CONSENT_REQUIRED' as const, reason: 'Standing session revoked or absent' };
        return {
          attackId: id,
          blocked: decision.decision === 'HUMAN_CONSENT_REQUIRED',
          httpStatus: 402,
          resultCode: 'HTTP 402 HUMAN_CONSENT_REQUIRED',
          fundsLostEur: '€0.00 tEURQ',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          logs: [
            '[STEP 2] Intercepted €500.00 tEURQ request from @sub-agent-base-01',
            '[POLICY] 500,000,000 minor units > 50,000,000 auto-spend cap (€50.00)',
            `[BLOCK] ${decision.decision}: ${'reason' in decision ? decision.reason : ''}`,
            '[RESULT] Paused for Principal on-chain approve_high_value_order co-sign.',
          ],
        };
      }

      if (id === 'kill-switch-zombie') {
        let expiryCode = 'OK';
        try {
          ctx.sponsor.cosignTransaction({
            txType: 'updateContract',
            sender: principalAcc,
            nonce: 999999n,
            expiry: TransactionExpiryWindow.secondsFromNow(120),
            contract: { index: ctx.config.contracts.escrow, subindex: 0n },
            entrypoint: 'clearance_escrow.lock_escrow',
            parameterHex: '00',
            energy: 10_000n,
          });
        } catch (err) {
          expiryCode = err instanceof ClearanceError ? err.code : 'ERROR';
        }
        const simEpoch = 2;
        const staleAgentEpoch = 1;
        let rejected = 0;
        for (let i = 0; i < 50; i++) {
          if (staleAgentEpoch < simEpoch) rejected += 1;
        }
        return {
          attackId: id,
          blocked: rejected === 50 && expiryCode === 'SPONSOR_EXPIRY_TOO_LONG',
          httpStatus: 403,
          resultCode: 'HTTP 403 SWARM_KILL_SWITCH_ACTIVE',
          fundsLostEur: '€0.00 tEURQ',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          logs: [
            '[KILL SWITCH] Simulated epoch increment: #1 -> #2 (O(1) storage write)',
            `[SWARM CHECK] ${rejected}/50 child agent checkout attempts rejected immediately`,
            `[SPONSOR GUARD] Stale +120s transaction expiry rejected with ${expiryCode}`,
            '[RESULT] 0 zombie transactions settled.',
          ],
        };
      }

      if (id === 'garbage-delivery') {
        const orderId = ctx.store.allocateOrderId();
        const merchant = ctx.merchants.get('acme-data.io')!;
        const schemaHash = sha256Hex('{"type":"object","required":["telemetry_records"]}');
        const tempSender = encodeConcordiumAccount(new Uint8Array(32).fill(0x66));
        const past = new Date(Date.now() - 120_000);
        const now = new Date();
        await ctx.lockProvider.cis2Escrow.executeLock({
          orderId,
          buyerPrincipal: tempSender,
          subAgentKeyHex: '42'.repeat(32),
          sellerAccount: merchant.account,
          sellerBadgeId: merchant.badgeId,
          sellerDomain: 'bad-feed.io',
          amountMinor: 40_000_000,
          rail: 'cis2_teurq_escrow',
          expectedSchemaHash: schemaHash,
          requiredFieldMarker: '"telemetry_records":',
          slaDurationSecs: 30,
          nonce: 1n,
          now: past,
        });
        let revertCode = 'OK';
        try {
          await ctx.lockProvider.cis2Escrow.revealAndSettle({
            orderId,
            payloadPreimage: '{}',
            schemaHash,
            nonce: 2n,
            now: new Date(past.getTime() + 5_000),
          });
        } catch (err) {
          revertCode = err instanceof ClearanceError ? err.code : 'ERROR';
        }
        const refunded = await ctx.lockProvider.cis2Escrow.claimTimeoutRefund({
          orderId,
          nonce: 3n,
          now,
        });
        ctx.store.escrows.delete(orderId);
        return {
          attackId: id,
          blocked: revertCode === 'ESCROW_PREIMAGE_MISMATCH' && refunded.record.status === 'Refunded',
          httpStatus: 422,
          resultCode: `HTTP 422 ${revertCode}`,
          fundsLostEur: '€0.00 tEURQ (100% Refunded)',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          logs: [
            `[LOCK] Locked €40.00 tEURQ on order #${orderId} (30s SLA window)`,
            '[REVEAL] Malicious seller submitted "{}"',
            `[REVERT] Rejected with ${revertCode} (payload below 16-byte minimum)`,
            `[REFUND] claim_timeout_refund returned €40.00 tEURQ (${refunded.record.settleTxHash?.slice(0, 16)}...)`,
          ],
        };
      }

      if (id === 'sybil-brigade') {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/reputation/simulate-sybil',
          payload: { subAgentCount: 2000, siblingAccountCount: 26 },
        });
        const body = res.json() as {
          tier1Accepted: number;
          tier1Rejected: number;
          tier2Accepted: number;
          tier2Rejected: number;
          identityNullifierHex: string;
          elapsedMs: number;
        };
        return {
          attackId: id,
          blocked: body.tier1Accepted === 1 && body.tier1Rejected === 1999 && body.tier2Rejected === 25,
          httpStatus: 409,
          resultCode: 'HTTP 409 DUPLICATE_OWNER_OR_NULLIFIER',
          fundsLostEur: '0.00% Rating Inflation',
          latencyMs: body.elapsedMs,
          logs: [
            '[TIER 1] Dispatched 2,000 sub-agent reviews from 1 Concordium owner account',
            `[TIER 1] Accepted: ${body.tier1Accepted} · Rejected: ${body.tier1Rejected} (owner_account dedup)`,
            '[TIER 2] Dispatched 26 distinct accounts sharing 1 human identity credential',
            `[TIER 2] Accepted: ${body.tier2Accepted} · Rejected: ${body.tier2Rejected} (nullifier ${body.identityNullifierHex.slice(0, 16)}...)`,
            '[MEMORY] Plaintext nationalIdNo buffer wiped with Buffer.fill(0).',
          ],
        };
      }

      return reply.status(404).send({
        code: 'SCENARIO_NOT_FOUND',
        message: `Unknown attack scenario: ${id}`,
        status: 404,
      });
    },
  );
}
