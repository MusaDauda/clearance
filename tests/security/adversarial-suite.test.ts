import { afterEach, describe, expect, it } from 'vitest';
import {
  buildComplianceZkStatement,
  buildScopedZkChallenge,
  createLocalZkPresentation,
} from '../../packages/sdk/src/index.js';
import { buildServer, type BuiltServer } from '../../apps/api/src/server.js';

let running: BuiltServer | null = null;

afterEach(async () => {
  if (running) {
    await running.app.close();
    running = null;
  }
});

describe('Six-vector adversarial security suite', () => {
  it('1. blocks lookalike phishing twin domains before any ZK proof or payment', async () => {
    running = await buildServer();
    const { app, ctx } = running;

    const principalAcc = ctx.getPrincipalOrDefault();
    const balanceBefore = ctx.store.principals.get(principalAcc)!.teurqBalanceMinor;
    const receiptsBefore = ctx.store.zkReceipts.length;

    for (const host of ['acme-data-verify.io', 'evil-merchant.test']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/x402/checkout',
        payload: {
          merchantDomain: host,
          agentId: 'sub-agent-base-01',
          amountMinor: 25_000_000,
          useStandingSession: true,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('DOMAIN_IDENTITY_MISMATCH');
    }

    expect(ctx.store.principals.get(principalAcc)!.teurqBalanceMinor).toBe(balanceBefore);
    expect(ctx.store.zkReceipts.length).toBe(receiptsBefore);
  });

  it('2. rejects stale block hash, replayed presentation, underage dob, restricted country, and RevealAttribute', async () => {
    running = await buildServer();
    const { app, ctx } = running;

    const statement = buildComplianceZkStatement({
      minimumAgeYears: 18,
      allowedCountries: ['GB', 'DE', 'FR', 'NL', 'CH'],
    });
    const staleBlock = ctx.simulator.getLatestBlock();
    const staleChallenge = buildScopedZkChallenge({
      recentBlockHash: staleBlock.blockHash,
      sellerBadgeId: `${ctx.config.contracts.cis8004}:0:104`,
      orderId: 'ord_stale_01',
      amountMinor: 10_000_000,
    });
    const stalePres = createLocalZkPresentation({
      challengeHash: staleChallenge,
      challengeBlockHash: staleBlock.blockHash,
      challengeBlockHeight: staleBlock.blockHeight,
      statement,
      dobYyyymmdd: '19920411',
      countryCode: 'GB',
      proverPrivateKeyPem: ctx.keys.prover.privateKeyPem,
      proverPublicKeyHex: ctx.keys.prover.publicKeyHex,
    });

    ctx.simulator.advanceBlocks(20);
    const staleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        orderId: 'ord_stale_01',
        merchantDomain: 'acme-data.io',
        amountMinor: 10_000_000,
        zkPresentation: stalePres,
      },
    });
    expect(staleRes.statusCode).toBe(401);

    const freshBlock = ctx.simulator.getLatestBlock();
    const freshChallenge = buildScopedZkChallenge({
      recentBlockHash: freshBlock.blockHash,
      sellerBadgeId: `${ctx.config.contracts.cis8004}:0:104`,
      orderId: 'ord_replay_01',
      amountMinor: 10_000_000,
    });
    const freshPres = createLocalZkPresentation({
      challengeHash: freshChallenge,
      challengeBlockHash: freshBlock.blockHash,
      challengeBlockHeight: freshBlock.blockHeight,
      statement,
      dobYyyymmdd: '19920411',
      countryCode: 'GB',
      proverPrivateKeyPem: ctx.keys.prover.privateKeyPem,
      proverPublicKeyHex: ctx.keys.prover.publicKeyHex,
    });

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        orderId: 'ord_replay_01',
        merchantDomain: 'acme-data.io',
        amountMinor: 10_000_000,
        zkPresentation: freshPres,
      },
    });
    expect(first.statusCode).toBe(200);

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        orderId: 'ord_replay_01',
        merchantDomain: 'acme-data.io',
        amountMinor: 10_000_000,
        zkPresentation: freshPres,
      },
    });
    expect([401, 409]).toContain(replay.statusCode);

    const underage = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        amountMinor: 10_000_000,
        skipChallenge: true,
        dobYyyymmdd: '20120514',
        countryCode: 'GB',
      },
    });
    expect(underage.statusCode).toBe(403);

    const restricted = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        amountMinor: 10_000_000,
        skipChallenge: true,
        dobYyyymmdd: '19920411',
        countryCode: 'US',
      },
    });
    expect(restricted.statusCode).toBe(403);

    const revealChallenge = buildScopedZkChallenge({
      recentBlockHash: freshBlock.blockHash,
      sellerBadgeId: `${ctx.config.contracts.cis8004}:0:104`,
      orderId: 'ord_reveal_01',
      amountMinor: 10_000_000,
    });
    const revealPres = createLocalZkPresentation({
      challengeHash: revealChallenge,
      challengeBlockHash: freshBlock.blockHash,
      challengeBlockHeight: freshBlock.blockHeight,
      statement: {
        ...statement,
        statement: [
          ...statement.statement,
          { type: 'RevealAttribute' as const, attributeTag: 'nationalIdNo' },
        ],
      },
      dobYyyymmdd: '19920411',
      countryCode: 'GB',
      proverPrivateKeyPem: ctx.keys.prover.privateKeyPem,
      proverPublicKeyHex: ctx.keys.prover.publicKeyHex,
    });
    await expect(
      ctx.zkVerifier.verifyPresentation({
        presentation: revealPres,
        expectedChallengeHash: revealChallenge,
        currentBlockHeight: freshBlock.blockHeight,
      }),
    ).rejects.toMatchObject({ code: 'ZK_PII_REVEAL_FORBIDDEN', status: 400 });
  });

  it('3. pauses compromised sub-agent €500 overspend with zero funds moved', async () => {
    running = await buildServer();
    const { app, ctx } = running;
    const principalAcc = ctx.getPrincipalOrDefault();
    const balanceBefore = ctx.store.principals.get(principalAcc)!.teurqBalanceMinor;

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 500_000_000,
        useStandingSession: true,
      },
    });
    expect(res.statusCode).toBe(402);
    expect(res.json().code).toBe('HUMAN_CONSENT_REQUIRED');
    expect(ctx.store.principals.get(principalAcc)!.teurqBalanceMinor).toBe(balanceBefore);
  });

  it('4. blocks 50 zombie sub-agent attempts post-kill-switch and enforces sponsor guardrails', async () => {
    running = await buildServer();
    const { app } = running;

    const killed = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/kill-switch',
      payload: { reason: 'Compromised sub-agent cluster' },
    });
    expect(killed.statusCode).toBe(200);

    const started = performance.now();
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/v1/x402/checkout',
          payload: {
            merchantDomain: 'acme-data.io',
            agentId: 'sub-agent-base-01',
            amountMinor: 5_000_000,
            useStandingSession: true,
          },
        }),
      ),
    );
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(2_000);
    for (const r of results) {
      expect(r.statusCode).toBe(403);
      expect(r.json().code).toBe('SWARM_KILL_SWITCH_ACTIVE');
    }

    const longExpiry = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsor/cosign',
      payload: { expirySeconds: 120 },
    });
    expect(longExpiry.statusCode).toBe(422);

    const badContract = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsor/cosign',
      payload: { contractIndex: 99999, expirySeconds: 30 },
    });
    expect(badContract.statusCode).toBe(403);

    let hit429 = false;
    for (let i = 0; i < 35; i++) {
      const signed = await app.inject({
        method: 'POST',
        url: '/api/v1/sponsor/cosign',
        payload: { expirySeconds: 30 },
      });
      if (signed.statusCode === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('5. rejects garbage {} reveal on locked escrow and refunds 100% on SLA timeout', async () => {
    running = await buildServer();
    const { app, ctx } = running;
    const principalAcc = ctx.getPrincipalOrDefault();

    const garbage = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/4093/reveal',
      payload: { payloadPreimage: '{}' },
    });
    expect(garbage.statusCode).toBe(422);
    expect(ctx.store.escrows.get(4093)!.status).toBe('Locked');

    const badPreimage = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/4093/reveal',
      payload: {
        payloadPreimage: '{"wrong_field":[{"station":"EGLL","visibilityM":9000}]}',
      },
    });
    expect(badPreimage.statusCode).toBe(422);
    expect(ctx.store.escrows.get(4093)!.status).toBe('Locked');

    const balanceBefore = ctx.store.principals.get(principalAcc)!.teurqBalanceMinor;
    const refund = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/4092/refund',
      payload: {},
    });
    expect(refund.statusCode).toBe(200);
    expect(refund.json().escrow.status).toBe('Refunded');
    expect(ctx.store.principals.get(principalAcc)!.teurqBalanceMinor).toBe(
      balanceBefore + 40_000_000,
    );
  });

  it('6. collapses 2,000 sub-agents and 26 sibling accounts to a single verified review weight', async () => {
    running = await buildServer();
    const { app } = running;

    const sim = await app.inject({
      method: 'POST',
      url: '/api/v1/reputation/simulate-sybil',
      payload: { subAgentCount: 2000, siblingAccountCount: 26 },
    });
    expect(sim.statusCode).toBe(200);
    const body = sim.json();
    expect(body.tier1Accepted).toBe(1);
    expect(body.tier1Rejected).toBe(1999);
    expect(body.tier2Accepted).toBe(1);
    expect(body.tier2Rejected).toBe(25);
    expect(body.piiZeroized).toBe(true);
    expect(body.totalCollapsedToOneHuman).toBe(52_000);
  });
});
