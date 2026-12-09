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

    const preparedUpdate = await app.inject({
      method: 'POST',
      url: '/api/v1/chain/prepare-tx',
      payload: {
        senderAddress: defaultSender,
        kind: 'update_contract',
        contractIndex: 12852,
        contractSubindex: 0,
        receiveName: 'clearance_escrow.lock_escrow',
        parameterHex: '01020304',
        amountMicroCcd: 0,
        maxEnergy: 25_000,
      },
    });
    expect(preparedUpdate.statusCode).toBe(200);
    expect(preparedUpdate.json().prepared.browserWalletRequest.type).toBe('Update');
    expect(preparedUpdate.json().prepared.browserWalletRequest.payload.message).toBe('01020304');

    const badReceiveName = await app.inject({
      method: 'POST',
      url: '/api/v1/chain/prepare-tx',
      payload: {
        senderAddress: defaultSender,
        kind: 'update_contract',
        contractIndex: 12852,
        receiveName: 'missing_contract_prefix',
      },
    });
    expect(badReceiveName.statusCode).toBe(400);
    expect(badReceiveName.json().code).toBe('INVALID_RECEIVE_NAME');

    const badParamHex = await app.inject({
      method: 'POST',
      url: '/api/v1/chain/prepare-tx',
      payload: {
        senderAddress: defaultSender,
        kind: 'update_contract',
        contractIndex: 12852,
        receiveName: 'clearance_escrow.lock_escrow',
        parameterHex: 'abc',
      },
    });
    expect(badParamHex.statusCode).toBe(400);
    expect(badParamHex.json().code).toBe('INVALID_PARAMETER_HEX');

    const badSponsor = await app.inject({
      method: 'POST',
      url: '/api/v1/chain/prepare-tx',
      payload: {
        senderAddress: defaultSender,
        sponsorAddress: 'not-a-valid-concordium-address',
        kind: 'register_data',
      },
    });
    expect(badSponsor.statusCode).toBe(400);
    expect(badSponsor.json().code).toBe('INVALID_SPONSOR_ADDRESS');

    const unsignedBroadcast = await app.inject({
      method: 'POST',
      url: '/api/v1/chain/broadcast',
      payload: {
        signableJson: prepared.json().prepared.signableJson,
      },
    });
    expect(unsignedBroadcast.statusCode).toBe(400);
    expect(unsignedBroadcast.json().code).toBe('MISSING_TRANSACTION_SIGNATURE');

    const badManifestSchema = await app.inject({
      method: 'POST',
      url: '/api/v1/merchants/validate-manifest',
      payload: {
        domain: 'bloomberg-feed.io',
        manifestJson: '{"domain": 123}',
      },
    });
    expect(badManifestSchema.statusCode).toBe(200);
    expect(badManifestSchema.json().valid).toBe(false);
    expect(badManifestSchema.json().code).toBe('INVALID_MANIFEST_SCHEMA');
  }, 30_000);

  it('enforces frozen and capped virtual spend instruments and custom spend policy rules during live x402 checkout', async () => {
    running = await buildServer();
    const { app } = running;

    // 1. Freeze @sub-agent-base-01's seeded CIS-2 spend instrument -> checkout must reject fail-closed (403)
    const freezeRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/treasury/instruments/inst_base_market',
      payload: { status: 'Frozen' },
    });
    expect(freezeRes.statusCode).toBe(200);

    const blockedByFreeze = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        agentId: 'sub-agent-base-01',
        merchantDomain: 'bloomberg-feed.io',
        amountMinor: 15_000_000,
        useStandingSession: true,
      },
    });
    expect(blockedByFreeze.statusCode).toBe(403);
    expect(blockedByFreeze.json().code).toBe('SPEND_INSTRUMENT_FROZEN');

    // Resume instrument and verify settled checkout increments spentMonthMinor
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/treasury/instruments/inst_base_market',
      payload: { status: 'Active' },
    });

    const beforeTreasury = await app.inject({ method: 'GET', url: '/api/v1/treasury' });
    const beforeSpent = beforeTreasury
      .json()
      .instruments.find((i: { instrumentId: string }) => i.instrumentId === 'inst_base_market')
      .spentMonthMinor as number;

    const settledRes = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        agentId: 'sub-agent-base-01',
        merchantDomain: 'bloomberg-feed.io',
        amountMinor: 15_000_000,
        useStandingSession: true,
      },
    });
    expect(settledRes.statusCode).toBe(200);

    const afterTreasury = await app.inject({ method: 'GET', url: '/api/v1/treasury' });
    const afterSpent = afterTreasury
      .json()
      .instruments.find((i: { instrumentId: string }) => i.instrumentId === 'inst_base_market')
      .spentMonthMinor as number;
    expect(afterSpent).toBe(beforeSpent + 15_000_000);

    // 2. Add a custom REQUIRE_HUMAN_402 rule for orders >= €20 -> €25 order must escalate to HTTP 402
    const humanRule = await app.inject({
      method: 'POST',
      url: '/api/v1/policies/rules',
      payload: {
        name: 'Escalate Above EUR 20',
        minAmountMinor: 20_000_000,
        maxAmountMinor: 50_000_000,
        action: 'REQUIRE_HUMAN_402',
      },
    });
    expect(humanRule.statusCode).toBe(201);

    const escalatedByRule = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        agentId: 'sub-agent-base-01',
        merchantDomain: 'bloomberg-feed.io',
        amountMinor: 25_000_000,
        useStandingSession: true,
      },
    });
    expect(escalatedByRule.statusCode).toBe(402);
    expect(escalatedByRule.json().code).toBe('HUMAN_CONSENT_REQUIRED');
    expect(escalatedByRule.json().message).toContain('Escalate Above EUR 20');

    // 3. Add a custom HARD_BLOCK rule for orders >= €35 -> €40 order must fail closed with HTTP 403
    const blockRule = await app.inject({
      method: 'POST',
      url: '/api/v1/policies/rules',
      payload: {
        name: 'Freeze Above EUR 35',
        minAmountMinor: 35_000_000,
        maxAmountMinor: 50_000_000,
        action: 'HARD_BLOCK',
      },
    });
    expect(blockRule.statusCode).toBe(201);

    const hardBlocked = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        agentId: 'sub-agent-base-01',
        merchantDomain: 'bloomberg-feed.io',
        amountMinor: 40_000_000,
        useStandingSession: true,
      },
    });
    expect(hardBlocked.statusCode).toBe(403);
    expect(hardBlocked.json().code).toBe('POLICY_RULE_HARD_BLOCK');
  });
});
