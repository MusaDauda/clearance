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
    const submitPinnedContractUpdate = vi.fn().mockImplementation(async ({ entrypoint }: { entrypoint: string }) => {
      txSeq += 1;
      const txHash = txSeq.toString(16).padStart(64, '0');
      return {
        txHash,
        blockHash: 'aa'.repeat(32),
        blockTime: new Date().toISOString(),
        feeMicroCcd: '11000',
        parameterHex: '00',
        ccdscanUrl: `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${txHash}`,
        entrypoint,
      };
    });

    const liveChain = {
      getConsensusSnapshot: vi.fn().mockResolvedValue({
        live: true,
        lastFinalizedBlock: 'bb'.repeat(32),
        lastFinalizedBlockHeight: 555111,
      }),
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
      dossierSigningKeyPem,
      maxRunsPerHour: 2,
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

    // 1. Under-cap Base order
    const underCap = await app.inject({ method: 'POST', url: '/api/v1/hosted/orders/under-cap' });
    expect(underCap.statusCode).toBe(200);
    expect(underCap.json().run.state).toBe('released');
    expect(submitPinnedContractUpdate).toHaveBeenCalledTimes(3);

    // 2. Over-cap Solana order -> held -> approved
    const overCap = await app.inject({ method: 'POST', url: '/api/v1/hosted/orders/over-cap' });
    expect(overCap.statusCode).toBe(202);
    const orderId = overCap.json().run.orderId;
    expect(overCap.json().run.state).toBe('pending_approval');

    const approved = await app.inject({ method: 'POST', url: `/api/v1/hosted/orders/${orderId}/approve` });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().run.state).toBe('released');
    expect(submitPinnedContractUpdate).toHaveBeenCalledTimes(7); // 3 + 4 (approve, lock, commit, reveal)

    // 3. Hourly rate limit reached (maxRunsPerHour = 2)
    const limited = await app.inject({ method: 'POST', url: '/api/v1/hosted/orders/under-cap' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('HOSTED_RATE_LIMIT');

    // 4. Revocation blocks agent immediately
    const rev = await app.inject({
      method: 'POST',
      url: '/api/v1/hosted/agents/base-settlement-demo/revoke',
      payload: { reason: 'Compromised key' },
    });
    expect(rev.statusCode).toBe(200);
    const blocked = await app.inject({ method: 'POST', url: '/api/v1/hosted/orders/under-cap' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('AGENT_REVOKED');

    // 5. Article 12 dossier export & verification
    const exp = await app.inject({ method: 'POST', url: '/api/v1/hosted/dossier/export' });
    expect(exp.statusCode).toBe(200);
    const { bundle, pdfBase64 } = exp.json();
    expect(Buffer.from(pdfBase64, 'base64').subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(verifySignedDossier(bundle).valid).toBe(true);
    expect(bundle.dossier.escrowAndSybilAudit).toHaveLength(2);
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
      getConsensusSnapshot: vi.fn().mockResolvedValue({ live: true, lastFinalizedBlock: 'bb'.repeat(32), lastFinalizedBlockHeight: 1 }),
      getTeurqBalance: vi.fn().mockRejectedValue(new Error('unconfigured')),
    } as unknown as ConcordiumLiveBridge;

    registerLiveHostedAgentRoutes(app, liveChain, {
      maxRunsPerHour: 20,
      contracts: { swarm: 13377n, escrow: 13378n, teurq: 13358n, cis8004: 12802n },
      tokenDeployment: () => ({ index: 13358n, moduleReference: '12'.repeat(32), genesisHash: '42'.repeat(32) }),
    });

    const res = await app.inject({ method: 'POST', url: '/api/v1/hosted/orders/under-cap' });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('HOSTED_AGENT_SIGNER_UNCONFIGURED');
  });
});
