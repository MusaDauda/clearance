import { generateKeyPairSync } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, verifySignedDossier, type ConcordiumLiveBridge } from '@clearance/sdk';
import { registerLiveHostedAgentRoutes } from '../src/routes/live-hosted-agents.js';

const buyer = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const seller = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';

let app: ReturnType<typeof Fastify> | null = null;

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

async function operatorHeaders(server: ReturnType<typeof Fastify>, address: string) {
  const challenge = await server.inject({ method: 'POST', url: '/api/v1/wallet/challenge', payload: { address } });
  const session = await server.inject({
    method: 'POST', url: '/api/v1/wallet/session',
    payload: { challengeId: challenge.json().challengeId, signature: { '0': { '0': '00' } } },
  });
  expect(session.statusCode).toBe(200);
  return { authorization: `Bearer ${session.json().token}` };
}

describe('live hosted sponsored agent routes', () => {
  it('executes under-cap Base order, over-cap Solana hold + approval, revocation, rate limits, and Article 12 export', async () => {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });

    let txSeq = 0;
    let interruptedRefundHash: string | undefined;
    const submitPinnedContractUpdate = vi.fn().mockImplementation(async ({ entrypoint, beforeBroadcast }: { entrypoint: string; beforeBroadcast?: (hash: string) => Promise<void> }) => {
      txSeq += 1;
      const txHash = txSeq.toString(16).padStart(64, '0');
      await beforeBroadcast?.(txHash);
      if (entrypoint === 'claim_timeout_refund') {
        interruptedRefundHash = txHash;
        throw new ClearanceError('CHAIN_RESPONSE_LOST', 'Mock interruption after submission', 503);
      }
      return {
        txHash,
        blockHash: 'aa'.repeat(32),
        blockTime: new Date(Date.now() - 60_000).toISOString(),
        feeMicroCcd: '11000',
        parameterHex: '00',
        ccdscanUrl: `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${txHash}`,
        entrypoint,
      };
    });

    const liveChain = {
      verifyWalletMessage: vi.fn().mockResolvedValue(true),
      getConsensusSnapshot: vi.fn().mockResolvedValue({
        live: true,
        lastFinalizedBlock: 'bb'.repeat(32),
        lastFinalizedBlockHeight: 555111,
      }),
      lookupTransaction: vi.fn().mockImplementation(async (hash: string) => ({
        status: hash === interruptedRefundHash ? 'finalized' : 'not_found',
        executionOutcome: hash === interruptedRefundHash ? 'success' : null,
      })),
      getTeurqBalance: vi.fn().mockResolvedValue({ balanceMinor: '760000' }),
      submitPinnedContractUpdate,
    } as unknown as ConcordiumLiveBridge;

    const { privateKey } = generateKeyPairSync('ed25519');
    const dossierSigningKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    registerLiveHostedAgentRoutes(app, liveChain, {
      operatorAccount: buyer,
      operatorSigningKeyHex: '11'.repeat(32),
      sellerAccount: seller,
      sellerSigningKeyHex: '22'.repeat(32),
      sponsor: { account: seller, signingKeyHex: '22'.repeat(32) },
      dossierSigningKeyPem,
      walletOrigin: 'http://127.0.0.1:8001',
      maxRunsPerHour: 3,
      contracts: {
        swarm: 13377n,
        swarmModuleReference: 'c0'.repeat(32),
        escrow: 13378n,
        escrowModuleReference: '66'.repeat(32),
        teurq: 13358n,
        cis8004: 12802n,
      },
      tokenDeployment: () => ({ index: 13358n, moduleReference: '12'.repeat(32), genesisHash: '42'.repeat(32) }),
    });

    const overview = await app.inject({ method: 'GET', url: '/api/v1/hosted/overview' });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().hostedExecutionEnabled).toBe(true);
    expect(overview.json().agents).toHaveLength(2);
    expect(overview.json().balances.buyerTeurqMinor).toBe('760000');

    const unauthorized = await app.inject({ method: 'POST', url: '/api/v1/hosted/orders/under-cap' });
    expect(unauthorized.statusCode).toBe(401);
    const headers = await operatorHeaders(app, buyer);
    const badMerchant = await app.inject({
      method: 'POST', headers, url: '/api/v1/hosted/orders/under-cap',
      payload: { merchantDomain: 'another-seller.example', amountMinor: '50000' },
    });
    expect(badMerchant.statusCode).toBe(400);

    // 1. Under-cap Base order
    const underCap = await app.inject({
      method: 'POST', headers, url: '/api/v1/hosted/orders/under-cap',
      payload: { merchantDomain: 'clearance.cv', amountMinor: '50000' },
    });
    expect(underCap.statusCode).toBe(200);
    expect(underCap.json().run.state).toBe('released');
    expect(underCap.json().run.amountMinor).toBe('50000');
    expect(submitPinnedContractUpdate).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ amount_minor: 50_000n }) }));
    expect(submitPinnedContractUpdate).toHaveBeenCalledTimes(3);
    expect(submitPinnedContractUpdate).toHaveBeenNthCalledWith(1,
      expect.objectContaining({ entrypoint: 'lock_escrow', sponsor: expect.objectContaining({ account: seller }) }));
    expect(submitPinnedContractUpdate).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ entrypoint: 'commit_delivery', sponsor: undefined }));

    // 2. Over-cap Solana order -> held -> approved
    const overCap = await app.inject({ method: 'POST', headers, url: '/api/v1/hosted/orders/over-cap' });
    expect(overCap.statusCode).toBe(202);
    const orderId = overCap.json().run.orderId;
    expect(overCap.json().run.state).toBe('pending_approval');

    const approved = await app.inject({ method: 'POST', headers, url: `/api/v1/hosted/orders/${orderId}/approve` });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().run.state).toBe('released');
    expect(submitPinnedContractUpdate).toHaveBeenCalledTimes(7); // 3 + 4 (approve, lock, commit, reveal)

    const interrupted = await app.inject({ method: 'POST', headers, url: '/api/v1/hosted/orders/timeout-refund' });
    expect(interrupted.statusCode).toBe(503);
    const afterInterruption = await app.inject({ method: 'GET', url: '/api/v1/hosted/overview' });
    const refundId = afterInterruption.json().runs.find((run: { action: string }) => run.action === 'base-timeout-refund').orderId;
    const callsBeforeRecovery = submitPinnedContractUpdate.mock.calls.length;
    const recovered = await app.inject({
      method: 'POST', headers, url: '/api/v1/hosted/orders/timeout-refund',
      payload: { resumeOnly: true, orderId: refundId },
    });
    expect(recovered.json().run.state).toBe('refunded');
    expect(recovered.json().run.details.refundTxHash).toBe(interruptedRefundHash);
    expect(submitPinnedContractUpdate).toHaveBeenCalledTimes(callsBeforeRecovery);

    // All three completed orders count toward the hourly limit.
    const limited = await app.inject({ method: 'POST', headers, url: '/api/v1/hosted/orders/under-cap' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('HOSTED_RATE_LIMIT');

    // 4. Revocation blocks agent immediately
    const rev = await app.inject({
      method: 'POST',
      headers,
      url: '/api/v1/hosted/agents/base-settlement-demo/revoke',
      payload: { reason: 'Compromised key' },
    });
    expect(rev.statusCode).toBe(200);
    const blocked = await app.inject({ method: 'POST', headers, url: '/api/v1/hosted/orders/under-cap' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('AGENT_REVOKED');

    for (const [handle, chainType, publicKeyHex] of [
      ['base-external-test', 'evm-secp256k1', '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'],
      ['sol-external-test', 'solana-ed25519', 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'],
    ]) {
      const delegated = await app.inject({
        method: 'POST', headers, url: '/api/v1/hosted/delegations',
        payload: { handle, chainType, publicKeyHex, perTxCapMinor: 50_000, dailyCapMinor: 100_000 },
      });
      expect(delegated.statusCode).toBe(201);
      expect(delegated.json().agent.publicKeyHex).toBe(publicKeyHex);
      expect(submitPinnedContractUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
        entrypoint: 'register_sub_agent',
        payload: expect.objectContaining({ per_tx_cap_minor: 50_000n, daily_cap_minor: 100_000n }),
      }));
    }

    // 5. Article 12 dossier export & verification
    const exp = await app.inject({ method: 'POST', url: '/api/v1/hosted/dossier/export' });
    expect(exp.statusCode).toBe(200);
    const { bundle, pdfBase64 } = exp.json();
    expect(Buffer.from(pdfBase64, 'base64').subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(verifySignedDossier(bundle).valid).toBe(true);
    const pdf = await app.inject({ method: 'GET', url: '/api/v1/compliance/export.pdf' });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.rawPayload.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(bundle.dossier.escrowAndSybilAudit).toHaveLength(3);
  });

  it('fails closed with 503 when hosted signers are unconfigured', async () => {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });

    const liveChain = {
      verifyWalletMessage: vi.fn().mockResolvedValue(true),
      getConsensusSnapshot: vi.fn().mockResolvedValue({ live: true, lastFinalizedBlock: 'bb'.repeat(32), lastFinalizedBlockHeight: 1 }),
      getTeurqBalance: vi.fn().mockRejectedValue(new Error('unconfigured')),
    } as unknown as ConcordiumLiveBridge;

    registerLiveHostedAgentRoutes(app, liveChain, {
      walletOrigin: 'http://127.0.0.1:8001',
      maxRunsPerHour: 20,
      contracts: { swarm: 13377n, escrow: 13378n, teurq: 13358n, cis8004: 12802n },
      tokenDeployment: () => ({ index: 13358n, moduleReference: '12'.repeat(32), genesisHash: '42'.repeat(32) }),
    });

    const headers = await operatorHeaders(app, buyer);
    const res = await app.inject({ method: 'POST', headers, url: '/api/v1/hosted/orders/under-cap' });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('HOSTED_AGENT_SIGNER_UNCONFIGURED');
  });
});
