import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../packages/sdk/src/index.js';
import { buildServer, type BuiltServer } from '../../apps/api/src/server.js';

let running: BuiltServer | null = null;

afterEach(async () => {
  if (running) {
    await running.app.close();
    running = null;
  }
});

describe('End-to-end clearinghouse lifecycle', () => {
  it('completes onboarding, cross-chain delegation, dual-rail settlement, feedback, and dossier export', async () => {
    running = await buildServer();
    const { app } = running;

    const telemetry = await app.inject({ method: 'GET', url: '/api/v1/telemetry' });
    expect(telemetry.statusCode).toBe(200);
    const principalAccount = telemetry.json().principal.principalAccount as string;

    const faucet = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/faucet',
      payload: { principalAccount, amountMinor: 10_000_000_000 },
    });
    expect(faucet.statusCode).toBe(200);
    expect(faucet.json().mintedMinor).toBe(10_000_000_000);

    const lei = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/lei-badge',
      payload: {
        principalAccount,
        corporateLei: '5493001KJTIIGC8Y1R12',
        entityName: 'Acme Quantitative Capital Ltd',
        jurisdiction: 'GB',
      },
    });
    expect(lei.statusCode).toBe(200);
    expect(lei.json().corporateLei).toBe('5493001KJTIIGC8Y1R12');

    const rules = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/house-rules',
      payload: {
        principalAccount,
        autoSpendCapMinor: 50_000_000,
        dailySwarmCapMinor: 200_000_000,
        allowedCountries: ['GB', 'DE', 'FR', 'NL', 'CH'],
        minimumAgeYears: 18,
      },
    });
    expect(rules.statusCode).toBe(200);
    expect(rules.json().rawPiiStored).toBe(false);

    const baseAgent = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/agents',
      payload: {
        principalAccount,
        handle: '@e2e-base-trader',
        chainType: 'evm-secp256k1',
        publicKeyHex: '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        perTxCapMinor: 50_000_000,
        dailyCapMinor: 200_000_000,
      },
    });
    expect(baseAgent.statusCode).toBe(201);
    expect(baseAgent.json().agent.chainNamespace).toBe('eip155:8453');

    const solAgent = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/agents',
      payload: {
        principalAccount,
        handle: '@e2e-sol-router',
        chainType: 'solana-ed25519',
        publicKeyHex: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
        perTxCapMinor: 50_000_000,
        dailyCapMinor: 200_000_000,
      },
    });
    expect(solAgent.statusCode).toBe(201);
    expect(solAgent.json().agent.chainNamespace).toBe('solana:devnet');

    const challenge = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { principalAccount, merchantDomain: 'acme-data.io', amountMinor: 15_000_000 },
    });
    expect(challenge.statusCode).toBe(402);
    expect(challenge.headers['www-authenticate']).toBe('X402-Concordium');
    expect(challenge.json().code).toBe('PAYMENT_AND_ZK_REQUIRED');
    expect(challenge.json().regulatoryNotice).toContain('£18 million');

    const autoBuy = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        principalAccount,
        agentId: 'e2e-base-trader',
        merchantDomain: 'acme-data.io',
        amountMinor: 15_000_000,
        useStandingSession: true,
        autoCompleteReveal: true,
      },
    });
    expect(autoBuy.statusCode).toBe(200);
    expect(autoBuy.json().status).toBe('Released');
    const settledOrderId = autoBuy.json().orderId as number;

    const highValue = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        principalAccount,
        agentId: 'e2e-base-trader',
        merchantDomain: 'acme-data.io',
        amountMinor: 500_000_000,
        useStandingSession: true,
      },
    });
    expect(highValue.statusCode).toBe(402);
    expect(highValue.json().code).toBe('HUMAN_CONSENT_REQUIRED');
    const highOrderId = highValue.json().escalation.orderId as number;

    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/x402/consent/${highOrderId}/approve`,
      payload: {},
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('APPROVED');

    const deliveryPayload = '{"telemetry_records":[{"station":"EGLL","visibilityM":10000}]}';
    const commitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/escrow/${highOrderId}/commit`,
      payload: { payloadSha256: sha256Hex(deliveryPayload) },
    });
    expect(commitRes.statusCode).toBe(200);

    const revealRes = await app.inject({
      method: 'POST',
      url: `/api/v1/escrow/${highOrderId}/reveal`,
      payload: { payloadPreimage: deliveryPayload },
    });
    expect(revealRes.statusCode).toBe(200);
    expect(revealRes.json().escrow.status).toBe('Released');

    const pltBuy = await app.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: {
        principalAccount,
        agentId: 'e2e-sol-router',
        merchantDomain: 'acme-data.io',
        amountMinor: 10_000_000,
        settlementRail: 'plt_direct',
        useStandingSession: true,
      },
    });
    expect(pltBuy.statusCode).toBe(200);
    expect(pltBuy.json().status).toBe('DirectSettled');

    const sellerBadgeId = autoBuy.json().escrow.sellerBadgeId as string;
    const nullifier = await app.inject({
      method: 'POST',
      url: '/api/v1/reputation/nullifier',
      payload: {
        sellerBadgeId,
        buyerOwnerAccount: principalAccount,
        orderId: settledOrderId,
        idDocIssuer: 'GB',
        nationalIdNo: 'DOC-E2E-001',
      },
    });
    expect(nullifier.statusCode).toBe(200);
    expect(nullifier.json().piiZeroized).toBe(true);

    const feedback = await app.inject({
      method: 'POST',
      url: '/api/v1/reputation/feedback',
      payload: {
        orderId: settledOrderId,
        principalAccount,
        ratingBps: 9_800,
        comment: 'Low-latency verified telemetry feed',
        identityNullifierHex: nullifier.json().identityNullifierHex,
        attestationSignatureHex: nullifier.json().ed25519SignatureHex,
      },
    });
    expect(feedback.statusCode).toBe(201);

    const exported = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/export',
      payload: { principalAccount },
    });
    expect(exported.statusCode).toBe(200);
    const { bundle } = exported.json();

    const pdfRes = await app.inject({
      method: 'GET',
      url: `/api/v1/compliance/export.pdf?principal=${encodeURIComponent(principalAccount)}`,
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.rawPayload.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');

    const okVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/verify',
      payload: bundle,
    });
    expect(okVerify.statusCode).toBe(200);
    expect(okVerify.json().valid).toBe(true);

    const badVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/verify',
      payload: {
        ...bundle,
        dossier: { ...bundle.dossier, generatedAtIso: '2099-01-01T00:00:00.000Z' },
      },
    });
    expect(badVerify.statusCode).toBe(200);
    expect(badVerify.json().valid).toBe(false);
  });
});
