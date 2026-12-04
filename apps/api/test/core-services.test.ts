import { afterEach, describe, expect, it } from 'vitest';
import { buildServer, type BuiltServer } from '../src/server.js';

let running: BuiltServer | null = null;

afterEach(async () => {
  if (running) {
    await running.app.close();
    running = null;
  }
});

describe('Clearance API core operational services', () => {
  it('generates and verifies CIS-8 ownership signatures for Base secp256k1 and Solana ed25519 sub-agents', async () => {
    running = await buildServer();
    const { app, ctx } = running;
    const principalAccount = ctx.getPrincipalOrDefault();

    const baseSignedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/cis8/sign-demo',
      payload: {
        principalAccount,
        chainType: 'evm-secp256k1',
        chainNamespace: 'eip155:8453',
      },
    });
    expect(baseSignedRes.statusCode).toBe(200);
    const baseSigned = baseSignedRes.json();
    expect(baseSigned.domainTag).toBe('CIS-8/v1/canonical');
    expect(baseSigned.publicKeyHex).toHaveLength(66);
    expect(baseSigned.derivedAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(baseSigned.canonicalMessageHex.startsWith('4349532d382f76312f63616e6f6e6963616c')).toBe(
      true,
    );

    const baseRegisterRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/agents',
      payload: {
        principalAccount,
        handle: '@signed-base-buyer',
        chainType: 'evm-secp256k1',
        chainNamespace: 'eip155:8453',
        publicKeyHex: baseSigned.publicKeyHex,
        derivedAddress: baseSigned.derivedAddress,
        cis8SignatureHex: baseSigned.cis8SignatureHex,
        perTxCapMinor: 30_000_000,
        dailyCapMinor: 120_000_000,
      },
    });
    expect(baseRegisterRes.statusCode).toBe(201);
    const baseRegistered = baseRegisterRes.json();
    expect(baseRegistered.cis8TxHash).toMatch(/^[0-9a-f]{64}$/);
    expect(baseRegistered.cis8004TxHash).toMatch(/^[0-9a-f]{64}$/);
    expect(baseRegistered.policyTxHash).toMatch(/^[0-9a-f]{64}$/);
    expect(baseRegistered.agent.cis8TxHash).toBe(baseRegistered.cis8TxHash);
    expect(baseRegistered.agent.cis8004TxHash).toBe(baseRegistered.cis8004TxHash);
    expect(baseRegistered.agent.policyTxHash).toBe(baseRegistered.policyTxHash);

    const solSignedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/cis8/sign-demo',
      payload: {
        principalAccount,
        chainType: 'solana-ed25519',
        chainNamespace: 'solana:devnet',
      },
    });
    expect(solSignedRes.statusCode).toBe(200);
    const solSigned = solSignedRes.json();
    expect(solSigned.domainTag).toBe('CIS-8/v1/canonical');
    expect(solSigned.publicKeyHex).toHaveLength(64);
    expect(solSigned.cis8SignatureHex).toHaveLength(128);

    const solRegisterRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/agents',
      payload: {
        principalAccount,
        handle: '@signed-sol-buyer',
        chainType: 'solana-ed25519',
        chainNamespace: 'solana:devnet',
        publicKeyHex: solSigned.publicKeyHex,
        derivedAddress: solSigned.derivedAddress,
        cis8SignatureHex: solSigned.cis8SignatureHex,
        perTxCapMinor: 35_000_000,
        dailyCapMinor: 140_000_000,
      },
    });
    expect(solRegisterRes.statusCode).toBe(201);
    expect(solRegisterRes.json().agent.cis8TxHash).toHaveLength(64);
    expect(solRegisterRes.json().agent.cis8004TxHash).toHaveLength(64);
    expect(solRegisterRes.json().agent.policyTxHash).toHaveLength(64);

    const freshSolRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/cis8/sign-demo',
      payload: {
        principalAccount,
        chainType: 'solana-ed25519',
      },
    });
    const freshSol = freshSolRes.json();
    const firstHexChar = freshSol.cis8SignatureHex[0] === 'a' ? 'b' : 'a';
    const tamperedSig = `${firstHexChar}${freshSol.cis8SignatureHex.slice(1)}`;

    const rejectedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/agents',
      payload: {
        principalAccount,
        handle: '@tampered-sol-buyer',
        chainType: 'solana-ed25519',
        publicKeyHex: freshSol.publicKeyHex,
        cis8SignatureHex: tamperedSig,
      },
    });
    expect(rejectedRes.statusCode).toBe(403);
    expect(rejectedRes.json().code).toBe('INVALID_CIS8_SIGNATURE');

    const freshEvmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/cis8/sign-demo',
      payload: {
        principalAccount,
        chainType: 'evm-secp256k1',
      },
    });
    const freshEvm = freshEvmRes.json();
    const rawEvmSig = freshEvm.cis8SignatureHex.replace(/^0x/i, '');
    const flippedEvmByte = rawEvmSig[0] === '1' ? '2' : '1';
    const tamperedEvmSig = `0x${flippedEvmByte}${rawEvmSig.slice(1)}`;

    const rejectedEvmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/swarm/agents',
      payload: {
        principalAccount,
        handle: '@tampered-evm-buyer',
        chainType: 'evm-secp256k1',
        publicKeyHex: freshEvm.publicKeyHex,
        cis8SignatureHex: tamperedEvmSig,
      },
    });
    expect(rejectedEvmRes.statusCode).toBe(403);
    expect(rejectedEvmRes.json().code).toBe('INVALID_CIS8_SIGNATURE');
  }, 30_000);

  it('reaps expired escrows via SlaWatcher while keeping background polling disabled by default', async () => {
    running = await buildServer();
    const { app, ctx } = running;
    const principalAccount = ctx.getPrincipalOrDefault();
    const balanceBefore = ctx.store.principals.get(principalAccount)!.teurqBalanceMinor;

    const initialWatcher = await app.inject({
      method: 'GET',
      url: '/api/v1/escrow/watcher',
    });
    expect(initialWatcher.statusCode).toBe(200);
    expect(initialWatcher.json().enabled).toBe(false);
    expect(ctx.store.escrows.get(4092)!.status).toBe('Locked');

    const reapRes = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/reap-expired',
      payload: { principalAccount },
    });
    expect(reapRes.statusCode).toBe(200);
    expect(reapRes.json()).toEqual({
      refundedCount: 1,
      refundedMinor: 40_000_000,
      refundedOrderIds: [4092],
    });
    expect(ctx.store.escrows.get(4092)!.status).toBe('Refunded');
    expect(ctx.store.escrows.get(4093)!.status).toBe('Locked');
    expect(ctx.store.principals.get(principalAccount)!.teurqBalanceMinor).toBe(
      balanceBefore + 40_000_000,
    );

    const secondReapRes = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/reap-expired',
      payload: { principalAccount },
    });
    expect(secondReapRes.statusCode).toBe(200);
    expect(secondReapRes.json()).toEqual({
      refundedCount: 0,
      refundedMinor: 0,
      refundedOrderIds: [],
    });

    const toggleOn = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/watcher',
      payload: { enabled: true, intervalMs: 1_000 },
    });
    expect(toggleOn.statusCode).toBe(200);
    expect(toggleOn.json().enabled).toBe(true);
    expect(toggleOn.json().intervalMs).toBe(1_000);
    expect(toggleOn.json().totalReapedCount).toBe(1);

    const toggleOff = await app.inject({
      method: 'POST',
      url: '/api/v1/escrow/watcher',
      payload: { enabled: false },
    });
    expect(toggleOff.statusCode).toBe(200);
    expect(toggleOff.json().enabled).toBe(false);
  });

  it('issues and verifies W3C CorporateLeiCredential records and records transactional webhook outbox receipts', async () => {
    running = await buildServer();
    const { app, ctx } = running;
    const principalAccount = ctx.getPrincipalOrDefault();

    const invalidLeiRes = await app.inject({
      method: 'POST',
      url: '/api/v1/lei/issue',
      payload: {
        principalAccount,
        corporateLei: 'short-lei',
      },
    });
    expect(invalidLeiRes.statusCode).toBe(400);
    expect(invalidLeiRes.json().code).toBe('INVALID_LEI_FORMAT');

    const issueRes = await app.inject({
      method: 'POST',
      url: '/api/v1/lei/issue',
      payload: {
        principalAccount,
        corporateLei: '5493008812TREASURY77',
        entityName: 'Acme Regulated Clearing Ltd',
        jurisdiction: 'GB',
      },
    });
    expect(issueRes.statusCode).toBe(200);
    const { credential } = issueRes.json();
    expect(credential.corporateLei).toBe('5493008812TREASURY77');
    expect(credential.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(credential.signatureHex).toMatch(/^[0-9a-f]{128}$/);

    const getCredRes = await app.inject({
      method: 'GET',
      url: `/api/v1/lei/credentials?principal=${encodeURIComponent(principalAccount)}`,
    });
    expect(getCredRes.statusCode).toBe(200);
    expect(getCredRes.json().credential.credentialId).toBe(credential.credentialId);

    const verifyOkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/lei/verify',
      payload: credential,
    });
    expect(verifyOkRes.statusCode).toBe(200);
    expect(verifyOkRes.json()).toEqual({
      valid: true,
      recomputedSha256Hex: credential.payloadSha256,
    });

    const verifyTamperedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/lei/verify',
      payload: {
        ...credential,
        corporateLei: '5493008812TAMPERED99',
      },
    });
    expect(verifyTamperedRes.statusCode).toBe(200);
    expect(verifyTamperedRes.json().valid).toBe(false);

    const outboxRes = await app.inject({
      method: 'GET',
      url: `/api/v1/webhooks/outbox?principal=${encodeURIComponent(principalAccount)}`,
    });
    expect(outboxRes.statusCode).toBe(200);
    const outboxBody = outboxRes.json();
    expect(outboxBody.deliveredCount).toBeGreaterThanOrEqual(3);
    expect(outboxBody.outbox.length).toBe(outboxBody.deliveredCount);
    expect(
      outboxBody.outbox.some(
        (entry: { eventType: string; summary: string; payloadSha256: string }) =>
          entry.eventType === 'DELEGATION' &&
          entry.summary.includes('5493008812TREASURY77') &&
          /^[0-9a-f]{64}$/.test(entry.payloadSha256),
      ),
    ).toBe(true);
  });
});
