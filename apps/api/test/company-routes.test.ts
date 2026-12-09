import { afterEach, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server.js';

let running: BuiltServer | null = null;

afterEach(async () => {
  if (running) {
    await running.app.close();
    running = null;
  }
});

describe('Expanded institutional clearinghouse API routes', () => {
  it('serves multi-currency treasury balances, issues spend instruments, and updates sweep policies', async () => {
    running = await buildServer();
    const { app } = running;

    const overview = await app.inject({ method: 'GET', url: '/api/v1/treasury' });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().balances.teurqCis2AvailableMinor).toBe(10_000_000_000);
    expect(overview.json().instruments.length).toBeGreaterThanOrEqual(3);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/v1/treasury/instruments',
      payload: { label: 'Bad Limits', perTxLimitMinor: 100_000_000, monthlyLimitMinor: 10_000_000 },
    });
    expect(invalid.statusCode).toBe(400);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/treasury/instruments',
      payload: {
        label: 'Frankfurt FX Execution Pool',
        assignedAgentHandle: '@sub-agent-base-01',
        rail: 'cis2_teurq_escrow',
        perTxLimitMinor: 40_000_000,
        monthlyLimitMinor: 800_000_000,
      },
    });
    expect(created.statusCode).toBe(201);
    const instId = created.json().instrument.instrumentId as string;

    const frozen = await app.inject({
      method: 'PATCH',
      url: `/api/v1/treasury/instruments/${instId}`,
      payload: { status: 'Frozen' },
    });
    expect(frozen.statusCode).toBe(200);
    expect(frozen.json().instrument.status).toBe('Frozen');

    const sweep = await app.inject({
      method: 'PATCH',
      url: '/api/v1/treasury/sweep',
      payload: { enabled: true, schedule: 'HOURLY', sweepThresholdMinor: 30_000_000_000 },
    });
    expect(sweep.statusCode).toBe(200);
    expect(sweep.json().sweepPolicy.schedule).toBe('HOURLY');
  });

  it('manages spend policy rules, firewall enforcement toggles, and 30-day policy backtests', async () => {
    running = await buildServer();
    const { app } = running;

    const policies = await app.inject({ method: 'GET', url: '/api/v1/policies' });
    expect(policies.statusCode).toBe(200);
    expect(policies.json().firewallRules).toHaveLength(5);

    const addedRule = await app.inject({
      method: 'POST',
      url: '/api/v1/policies/rules',
      payload: {
        name: 'Intraday Grid Auto-Clear',
        minAmountMinor: 0,
        maxAmountMinor: 30_000_000,
        categories: ['Energy Grid'],
        action: 'AUTO_APPROVE_ZK',
      },
    });
    expect(addedRule.statusCode).toBe(201);

    const toggledFw = await app.inject({
      method: 'PATCH',
      url: '/api/v1/policies/firewall/FW-SCHEMA-04',
      payload: { enforcement: 'SHADOW' },
    });
    expect(toggledFw.statusCode).toBe(200);
    expect(toggledFw.json().rule.enforcement).toBe('SHADOW');

    const backtest = await app.inject({
      method: 'POST',
      url: '/api/v1/policies/backtest',
      payload: {
        candidateAutoSpendCapMinor: 50_000_000,
        candidateDailyCapMinor: 500_000_000,
        allowedCountries: ['GB', 'DE', 'SE'],
      },
    });
    expect(backtest.statusCode).toBe(200);
    expect(backtest.json().sampleSize).toBeGreaterThan(400);
    expect(backtest.json().blockedCount).toBe(11);
  });

  it('lists verified merchant profiles, validates .well-known manifests, and registers new counterparties', async () => {
    running = await buildServer();
    const { app } = running;

    const list = await app.inject({ method: 'GET', url: '/api/v1/merchants' });
    expect(list.statusCode).toBe(200);
    expect(list.json().merchants.length).toBeGreaterThanOrEqual(5);

    const validManifest = await app.inject({
      method: 'POST',
      url: '/api/v1/merchants/validate-manifest',
      payload: { domain: 'bloomberg-feed.io' },
    });
    expect(validManifest.statusCode).toBe(200);
    expect(validManifest.json().valid).toBe(true);

    const spoofManifest = await app.inject({
      method: 'POST',
      url: '/api/v1/merchants/validate-manifest',
      payload: { domain: 'acme-data-verify.io' },
    });
    expect(spoofManifest.statusCode).toBe(200);
    expect(spoofManifest.json().valid).toBe(false);
    expect(spoofManifest.json().code).toBe('DOMAIN_IDENTITY_MISMATCH');

    const registered = await app.inject({
      method: 'POST',
      url: '/api/v1/merchants/register',
      payload: {
        domain: 'mistral-enterprise.fr',
        displayName: 'Mistral Paris Inference Grid',
        category: 'Cloud Compute',
        jurisdiction: 'FR',
        corporateLei: '5493007MISTRALFR8821',
        defaultSkuPriceMinor: 32_000_000,
      },
    });
    expect(registered.statusCode).toBe(201);
    expect(registered.json().profile.verified).toBe(true);
  });

  it('serves live system status, issues and revokes developer API keys, and replays webhooks', async () => {
    running = await buildServer();
    const { app } = running;

    const status = await app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json().subsystems).toHaveLength(6);
    expect(status.json().contracts).toHaveLength(6);

    const issued = await app.inject({
      method: 'POST',
      url: '/api/v1/developers/keys',
      payload: { name: 'Automated Settlement Worker', environment: 'live', scopes: ['x402:checkout'] },
    });
    expect(issued.statusCode).toBe(201);
    expect(issued.json().secretKey).toMatch(/^clr_live_/);
    const keyId = issued.json().key.keyId as string;

    const revoked = await app.inject({
      method: 'POST',
      url: `/api/v1/developers/keys/${keyId}/revoke`,
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().key.status).toBe('Revoked');

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/developers/webhooks/out_seed_01/replay',
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);
  });

  it('handles SLA support cases, institutional contact inquiries, RBAC members, and billing invoices', async () => {
    running = await buildServer();
    const { app } = running;

    const createdCase = await app.inject({
      method: 'POST',
      url: '/api/v1/support/cases',
      payload: {
        severity: 'P2',
        category: '402 Escalation',
        subject: 'Hardware passkey rotation for dual-control signer',
        description: 'Rotating primary YubiKey FIDO2 credential for Treasury Principal seat.',
        requesterEmail: 'security@acme-capital.example',
      },
    });
    expect(createdCase.statusCode).toBe(201);
    expect(createdCase.json().supportCase.slaTargetMinutes).toBe(30);

    const contact = await app.inject({
      method: 'POST',
      url: '/api/v1/contact',
      payload: {
        fullName: 'Lukas Weber',
        workEmail: 'l.weber@zurich-quant.ch',
        companyName: 'Zurich Quant AG',
        corporateLei: '5493004ZURICHQUANT11',
      },
    });
    expect(contact.statusCode).toBe(201);

    const member = await app.inject({
      method: 'POST',
      url: '/api/v1/organization/members',
      payload: {
        fullName: 'Klara Nilsson',
        email: 'k.nilsson@acme-capital.example',
        role: 'Security Auditor',
      },
    });
    expect(member.statusCode).toBe(201);

    const billing = await app.inject({ method: 'GET', url: '/api/v1/billing' });
    expect(billing.statusCode).toBe(200);
    expect(billing.json().invoices.length).toBeGreaterThanOrEqual(2);
  });

  it('prepares real @concordium/web-sdk Protocol 10 transactions and validates live chain routes', async () => {
    running = await buildServer();
    const { app, ctx } = running;
    const defaultSender = [...ctx.store.principals.keys()][0]!;

    const consensus = await app.inject({ method: 'GET', url: '/api/v1/chain/consensus' });
    expect(consensus.statusCode).toBe(200);
    expect(consensus.json().protocolVersion).toBe('10');

    const accountLookup = await app.inject({
      method: 'GET',
      url: `/api/v1/chain/account/${defaultSender}`,
    });
    expect(accountLookup.statusCode).toBe(200);
    expect(accountLookup.json().validFormat).toBe(true);

    const prepared = await app.inject({
      method: 'POST',
      url: '/api/v1/chain/prepare-tx',
      payload: {
        senderAddress: defaultSender,
        kind: 'register_data',
        anchorTag: 'ARTICLE12_DOSSIER',
        anchorPayload: { orderId: 4091, status: 'Released' },
      },
    });
    expect(prepared.statusCode).toBe(200);
    expect(prepared.json().prepared.protocolVersion).toBe('10');
    expect(prepared.json().prepared.browserWalletRequest.type).toBe('RegisterData');
    expect(JSON.parse(prepared.json().prepared.signableJson).payload.type).toBe('registerData');
  });
});
