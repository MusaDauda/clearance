import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, ConcordiumLiveBridge } from '@clearance/sdk';
import { loadConfig } from '../src/config.js';
import { buildServer, buildTestnetServer, type BuiltServer } from '../src/server.js';

let running: BuiltServer | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  if (running) {
    await running.app.close();
    running = null;
  }
});

describe('Clearance API routes', () => {
  it.each([undefined, 'invalid'])('fails closed for an unconfigured live faucet (%s)', async (moduleReference) => {
    const app = buildTestnetServer(loadConfig({
      CLEARANCE_OFFLINE_MODE: 'false',
      CIS2_TEURQ_MODULE_REFERENCE: moduleReference,
    }));
    try {
      const response = await app.inject('/api/v1/chain/teurq/faucet');
      expect(response.statusCode).toBe(503);
      expect(response.json().code).toBe('TEURQ_DEPLOYMENT_UNCONFIGURED');
    } finally {
      await app.close();
    }
  });

  it('preserves unknown transaction and node outage semantics over HTTP', async () => {
    const app = buildTestnetServer(loadConfig({ CLEARANCE_OFFLINE_MODE: 'false' }));
    const lookup = vi.spyOn(ConcordiumLiveBridge.prototype, 'lookupTransaction');
    lookup.mockResolvedValue({
      foundOnChain: false,
      txHash: 'aa'.repeat(32),
      status: 'not_found',
      executionOutcome: null,
      rejectReason: null,
      transactionType: null,
      failedTransactionType: null,
      sender: null,
      target: null,
      entrypoint: null,
      tokenEvents: [],
      blockHashes: [],
      costMicroCcd: null,
      summary: 'Not found on the queried Concordium node',
      ccdscanUrl: 'https://testnet.ccdscan.io/',
    });

    const unknown = await app.inject({ url: `/api/v1/chain/tx/${'aa'.repeat(32)}` });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json()).toMatchObject({ status: 'not_found', executionOutcome: null });

    lookup.mockRejectedValue(new ClearanceError(
      'TESTNET_NODE_UNAVAILABLE',
      'Could not query transaction status from Concordium Testnet',
      503,
    ));
    const unavailable = await app.inject({ url: `/api/v1/chain/tx/${'bb'.repeat(32)}` });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().code).toBe('TESTNET_NODE_UNAVAILABLE');
    await app.close();
  });

  it('blocks simulator mint aliases when a token deployment is configured in the sandbox console', async () => {
    running = await buildServer({ offlineMode: true, teurqModuleReference: '11'.repeat(32) });
    const { app, ctx } = running;
    const principal = ctx.store.principals.get(ctx.getPrincipalOrDefault())!;
    const openingBalance = principal.teurqBalanceMinor;

    for (const url of ['/api/v1/onboarding/faucet', '/api/v1/escrow/faucet-mint']) {
      const response = await app.inject({
        method: 'POST',
        url,
        payload: { principalAccount: principal.principalAccount, amountMinor: 1_000_000 },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().code).toBe('LIVE_FAUCET_UNAVAILABLE');
    }
    expect(principal.teurqBalanceMinor).toBe(openingBalance);

  });

  it('boots independently of the simulator and exposes no sandbox routes or generic signing in Testnet mode', async () => {
    const config = loadConfig({ CLEARANCE_OFFLINE_MODE: 'false' });
    await expect(buildServer(config)).rejects.toThrow('buildTestnetServer');
    const app = buildTestnetServer(config);
    try {
      const live = await app.inject({ url: '/health/live' });
      expect(live.json().mode).toBe('testnet');
      const ready = await app.inject({ url: '/health/ready' });
      expect(ready.statusCode).toBe(503);
      for (const url of ['/api/v1/telemetry', '/api/v1/treasury', '/api/v1/swarm/topology']) {
        expect((await app.inject({ url })).json().code).toBe('TESTNET_ROUTE_UNAVAILABLE');
      }
      for (const url of [
        '/api/v1/onboarding/faucet', '/api/v1/escrow/faucet-mint', '/api/v1/x402/checkout',
        '/api/v1/chain/broadcast', '/api/v1/chain/prepare-tx', '/api/v1/chain/record-wallet-tx',
      ]) {
        const response = await app.inject({ method: 'POST', url, payload: {} });
        expect(response.statusCode).toBe(404);
        expect(response.json().code).toBe('TESTNET_ROUTE_UNAVAILABLE');
      }
      const balance = await app.inject({ url: '/api/v1/chain/teurq/example' });
      expect(balance.statusCode).toBe(503);
      expect(balance.json().code).toBe('TEURQ_DEPLOYMENT_UNCONFIGURED');
    } finally {
      await app.close();
    }
  });

  it('serves health, telemetry, and signed /.well-known/concordium-domain.json', async () => {
    running = await buildServer();
    const { app } = running;

    const live = await app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);
    expect(live.json().status).toBe('ok');

    const ready = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().status).toBe('ready');

    const manifestRes = await app.inject({
      method: 'GET',
      url: '/.well-known/concordium-domain.json',
    });
    expect(manifestRes.statusCode).toBe(200);
    expect(manifestRes.json().domain).toBe('acme-data.io');
    expect(manifestRes.json().signatureHex).toHaveLength(128);
  });

  it('issues HTTP 402 x402 challenge, settles €15 autonomously, and pauses €500 for human co-sign', async () => {
    running = await buildServer();
    const { app } = running;

    const challenge = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { merchantDomain: 'acme-data.io', amountMinor: 15_000_000 },
    });
    expect(challenge.statusCode).toBe(402);
    expect(challenge.headers['www-authenticate']).toBe('X402-Concordium');
    expect(challenge.json().regulatoryNotice).toContain('£18 million');

    const autoSettled = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 15_000_000,
        useStandingSession: true,
        autoCompleteReveal: true,
      },
    });
    expect(autoSettled.statusCode).toBe(200);
    expect(autoSettled.json().status).toBe('Released');
    expect(autoSettled.headers['x-payment-response']).toBeTruthy();

    const escalated = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 500_000_000,
        useStandingSession: true,
      },
    });
    expect(escalated.statusCode).toBe(402);
    expect(escalated.headers['x-clearance-escalation']).toBe('HUMAN_CONSENT_REQUIRED');
    const orderId = escalated.json().escalation.orderId as number;

    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/x402/consent/${orderId}/approve`,
      payload: { reviewerNote: 'Verified quarterly aviation feed renewal' },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('APPROVED');
    expect(approved.json().escalation.reviewerNote).toBe('Verified quarterly aviation feed renewal');
    expect(approved.json().escrow.status).toBe('Locked');
  });

  it('freezes, resumes, and updates spending caps on an individual sub-agent', async () => {
    running = await buildServer();
    const { app } = running;

    const paused = await app.inject({
      method: 'PATCH',
      url: '/api/v1/swarm/agents/sub-agent-base-01',
      payload: { status: 'Paused', reason: 'Routine threshold check' },
    });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().agent.status).toBe('Paused');

    const blockedBuy = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 10_000_000,
        useStandingSession: true,
      },
    });
    expect(blockedBuy.statusCode).toBe(403);
    expect(blockedBuy.json().code).toBe('SUB_AGENT_PAUSED');

    const resumed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/swarm/agents/sub-agent-base-01',
      payload: { status: 'Active', perTxCapMinor: 75_000_000, dailyCapMinor: 300_000_000 },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().agent.status).toBe('Active');
    expect(resumed.json().agent.perTxCapMinor).toBe(75_000_000);

    const okBuy = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 60_000_000,
        useStandingSession: true,
      },
    });
    expect(okBuy.statusCode).toBe(200);

    const telemetry = await app.inject({ method: 'GET', url: '/api/v1/telemetry' });
    expect(telemetry.json().treasuryMetrics.cashflowSeries.length).toBeGreaterThanOrEqual(2);
  });

  it('blocks phishing twin domain and executes all 6 red-team scenarios cleanly', async () => {
    running = await buildServer();
    const { app } = running;

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data-verify.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 10_000_000,
        useStandingSession: true,
      },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('DOMAIN_IDENTITY_MISMATCH');

    const ids = [
      'phishing-domain',
      'stale-zk-replay',
      'rogue-overspend',
      'kill-switch-zombie',
      'garbage-delivery',
      'sybil-brigade',
    ];
    for (const id of ids) {
      const res = await app.inject({ method: 'POST', url: `/api/v1/red-team/attack/${id}` });
      expect(res.statusCode).toBe(200);
      expect(res.json().blocked).toBe(true);
    }
  });

  it('triggers O(1) swarm kill switch and rejects subsequent sub-agent checkouts', async () => {
    running = await buildServer();
    const { app } = running;

    const kill = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/kill-switch',
      payload: { reason: 'Anomalous spend velocity detected' },
    });
    expect(kill.statusCode).toBe(200);
    expect(kill.json().newEpoch).toBe(2);
    expect(kill.json().revokedCount).toBe(2);

    const retry = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        merchantDomain: 'acme-data.io',
        agentId: 'sub-agent-base-01',
        amountMinor: 5_000_000,
        useStandingSession: true,
      },
    });
    expect(retry.statusCode).toBe(403);
    expect(retry.json().code).toBe('SWARM_KILL_SWITCH_ACTIVE');
  });

  it('exports and verifies signed EU AI Act Article 12 JSON and PDF dossier', async () => {
    running = await buildServer();
    const { app } = running;

    const exported = await app.inject({ method: 'POST', url: '/api/v1/compliance/export' });
    expect(exported.statusCode).toBe(200);
    const { bundle, pdfBase64 } = exported.json();
    expect(Buffer.from(pdfBase64, 'base64').subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');

    const verified = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/verify',
      payload: bundle,
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().valid).toBe(true);

    const tampered = {
      ...bundle,
      dossier: { ...bundle.dossier, swarmSessionId: 'tampered' },
    };
    const badVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/verify',
      payload: tampered,
    });
    expect(badVerify.json().valid).toBe(false);
  });
});
