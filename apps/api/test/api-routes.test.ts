import { afterEach, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server.js';

let running: BuiltServer | null = null;

afterEach(async () => {
  if (running) {
    await running.app.close();
    running = null;
  }
});

describe('Clearance API routes', () => {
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
