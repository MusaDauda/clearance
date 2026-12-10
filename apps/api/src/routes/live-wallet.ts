import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Pool } from 'pg';
import { ClearanceError, type ConcordiumLiveBridge, type TestnetRegistryDeployment, type TestnetTeurqDeployment } from '@clearance/sdk';
import { LiveCheckoutStore } from '../db/live-checkout.js';
import { LiveEscrowOrderStore } from '../db/live-escrow-orders.js';
import { LiveOperationStore } from '../db/live-operations.js';
import { LivePortalStore } from '../db/live-portal.js';
import { LiveReputationStore } from '../db/live-reputation.js';
import { LiveTreasuryStore } from '../db/live-treasury.js';
import { registerLiveCheckoutRoutes } from './live-checkout.js';
import { registerLivePortalRoutes } from './live-portal.js';
import { registerLiveRegistryRoutes } from './live-registry.js';
import { registerLiveEscrowRoutes } from './live-escrow.js';
import { registerLiveReputationAndComplianceRoutes } from './live-reputation-compliance.js';
import { registerLiveTreasuryRoutes } from './live-treasury.js';
import { LiveSlaWatcher, type LiveSlaWatcherOptions } from '../workers/live-sla-watcher.js';

const accountPattern = /^[1-9A-HJ-NP-Za-km-z]{45,55}$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

function validSignature(value: unknown): value is Record<string, Record<string, string>> {
  const validMap = (map: unknown, check: (entry: unknown) => boolean) => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
    const entries = Object.entries(map);
    return entries.length > 0 && entries.length <= 255 && entries.every(([index, entry]) =>
      /^(0|[1-9][0-9]{0,2})$/.test(index) && Number(index) <= 255 && check(entry));
  };
  return validMap(value, (keys) => validMap(keys, (sig) => typeof sig === 'string' && /^[a-f0-9]{128}$/i.test(sig)));
}

export function registerLiveWalletRoutes(
  app: FastifyInstance,
  config: { databaseUrl: string; walletOrigin: string; genesisHash: string },
  chain: ConcordiumLiveBridge,
  tokenDeployment: () => TestnetTeurqDeployment,
  registryDeployment?: TestnetRegistryDeployment,
  escrowDeployment?: { index: bigint; moduleReference: string },
  slaRefundRelayer?: Pick<LiveSlaWatcherOptions, 'submitRefund'>,
  reputationIndex = 0n,
  options?: { dossierSigningKeyPem?: string; swarmIndex?: bigint },
) {
  const pool = new Pool({ connectionString: config.databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  const operations = new LiveOperationStore(config.databaseUrl);
  const checkoutStore = new LiveCheckoutStore(config.databaseUrl);
  const portalStore = new LivePortalStore(config.databaseUrl);
  const reputationStore = new LiveReputationStore(config.databaseUrl);
  const treasuryStore = new LiveTreasuryStore(config.databaseUrl);
  const escrowOrders = escrowDeployment ? new LiveEscrowOrderStore(config.databaseUrl) : null;
  let slaWatcher: LiveSlaWatcher | null = null;
  app.addHook('onClose', async () => {
    await slaWatcher?.stop();
    await Promise.all([pool.end(), operations.close(), checkoutStore.close(), portalStore.close(), reputationStore.close(), treasuryStore.close(), escrowOrders?.close()]);
  });

  function checkOrigin(req: FastifyRequest) {
    if (req.headers.origin !== config.walletOrigin) {
      throw new ClearanceError('WALLET_ORIGIN_MISMATCH', 'The wallet request must come from the configured origin', 403);
    }
  }

  async function authenticatedAccount(req: FastifyRequest): Promise<string> {
    if (req.method !== 'GET' || req.headers.origin !== undefined) checkOrigin(req);
    const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    if (token) {
      const { rows: [session] } = await pool.query<{ account: string }>(
        'SELECT account FROM cl_live.wallet_sessions WHERE token_sha256 = $1 AND expires_at > NOW()', [digest(token)]);
      if (session) return session.account;
    }
    throw new ClearanceError('WALLET_SESSION_REQUIRED', 'A valid wallet session is required', 401);
  }

  if (registryDeployment) {
    registerLiveRegistryRoutes(app, operations, chain.agentRegistry(registryDeployment), authenticatedAccount);
  }
  let teurqIndex = 0n;
  try {
    teurqIndex = tokenDeployment().index;
  } catch {
    teurqIndex = 0n;
  }
  registerLiveCheckoutRoutes(app, checkoutStore, chain, authenticatedAccount, {
    escrow: escrowDeployment?.index ?? 0n,
    teurq: teurqIndex,
    cis8004: registryDeployment?.cis8004.index ?? 0n,
    swarm: options?.swarmIndex,
  });
  registerLiveTreasuryRoutes(app, treasuryStore, chain, authenticatedAccount, tokenDeployment, escrowOrders);
  registerLiveReputationAndComplianceRoutes(app, reputationStore, escrowOrders, chain, authenticatedAccount, {
    reputation: reputationIndex,
    cis8004: registryDeployment?.cis8004.index ?? 0n,
  }, {
    dossierSigningKeyPem: options?.dossierSigningKeyPem,
    portalStore,
  });
  registerLivePortalRoutes(app, portalStore, chain, authenticatedAccount, {
    pingDatabase: async () => {
      await pool.query('SELECT 1');
    },
    signers: {
      refundRelayer: Boolean(slaRefundRelayer?.submitRefund),
      dossierSigner: Boolean(options?.dossierSigningKeyPem),
    },
    contracts: {
      teurq: teurqIndex ? `${teurqIndex},0` : null,
      escrow: escrowDeployment ? `${escrowDeployment.index},0` : null,
      swarmRegistry: options?.swarmIndex ? `${options.swarmIndex},0` : null,
      cis8: registryDeployment ? `${registryDeployment.cis8.index},0` : null,
      cis8004: registryDeployment ? `${registryDeployment.cis8004.index},0` : null,
      reputation: reputationIndex ? `${reputationIndex},0` : null,
    },
    telemetry: {
      checkoutStore,
      escrowOrders,
      tokenDeployment,
    },
  });
  if (escrowDeployment && escrowOrders) {
    const token = tokenDeployment();
    const verifier = chain.escrowVerifier({ escrow: escrowDeployment, token });
    registerLiveEscrowRoutes(app, operations, verifier, authenticatedAccount, escrowDeployment, escrowOrders);
    if (slaRefundRelayer?.submitRefund) {
      slaWatcher = new LiveSlaWatcher(escrowOrders, verifier, { submitRefund: slaRefundRelayer.submitRefund });
      slaWatcher.start();
    }
  }

  const mintAction = 'teurq-faucet-mint';
  const mintNetwork = 'concordium-testnet';
  app.post('/api/v1/wallet/teurq-intents', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !uuidPattern.test(key)) {
      throw new ClearanceError('INVALID_IDEMPOTENCY_KEY', 'Expected a UUID v4 idempotency key', 400);
    }
    const deployment = tokenDeployment();
    const prepared = await chain.prepareTeurqFaucet(deployment, account);
    const expectedEffect = {
      action: mintAction,
      address: account,
      amountMinor: prepared.amountMinor,
      receiveName: prepared.receiveName,
      contractIndex: prepared.contractIndex,
      moduleReference: deployment.moduleReference,
      genesisHash: deployment.genesisHash,
    };
    const operationId = await operations.create(account, {
      action: mintAction, idempotencyKey: key, requestSha256: digest(JSON.stringify(expectedEffect)),
      steps: [{ network: mintNetwork, expectedEffect }],
    });
    return reply.header('Cache-Control', 'no-store').send({ operationId, ...prepared });
  });

  app.post<{ Body: { operationId?: string; txHash?: string } }>('/api/v1/chain/record-wallet-tx', { bodyLimit: 1024 }, async (req, reply) => {
    const account = await authenticatedAccount(req);
    const { operationId, txHash } = req.body ?? {};
    if (typeof operationId !== 'string' || !uuidPattern.test(operationId) ||
        typeof txHash !== 'string' || !/^[a-f0-9]{64}$/i.test(txHash)) {
      throw new ClearanceError('INVALID_WALLET_RECEIPT', 'Expected an operation ID and transaction hash', 400);
    }
    const [step] = await operations.listSteps(account, operationId);
    if (!step || step.network !== mintNetwork || step.expected_effect.action !== mintAction) {
      throw new ClearanceError('WALLET_INTENT_NOT_FOUND', 'No matching wallet operation was found', 404);
    }
    const deployment = tokenDeployment();
    const expected = step.expected_effect;
    if (expected.address !== account || expected.contractIndex !== deployment.index.toString() ||
        expected.moduleReference !== deployment.moduleReference || expected.genesisHash !== deployment.genesisHash ||
        expected.amountMinor !== '1000000' || expected.receiveName !== 'clearance_cis2_teurq.faucet_mint') {
      throw new ClearanceError('WALLET_INTENT_MISMATCH', 'The expected mint no longer matches its deployment', 409);
    }
    const hash = txHash.toLowerCase();
    const receipt = await chain.verifyTeurqMint(deployment, { txHash: hash, address: account, amountMinor: 1_000_000n });
    if (Date.parse(receipt.blockTime) < step.created_at.getTime()) {
      throw new ClearanceError('WALLET_RECEIPT_BEFORE_INTENT', 'The mint predates this operation', 422);
    }
    await operations.recordSubmission(account, operationId, step.step_number, hash, null);
    await operations.recordFinalizedReceipt(account, operationId, step.step_number, hash, { outcome: 'success', block: receipt.blockHash });
    return reply.header('Cache-Control', 'no-store').send({ operationId, ...receipt });
  });

  app.post<{ Body: { address?: string } }>('/api/v1/wallet/challenge', { bodyLimit: 1024 }, async (req, reply) => {
    checkOrigin(req);
    const address = req.body?.address;
    if (typeof address !== 'string' || !accountPattern.test(address)) {
      throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected a Concordium account address', 400);
    }
    const challengeId = randomUUID();
    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    const message = `Clearance sign-in\nOrigin: ${config.walletOrigin}\nConcordium Testnet: ${config.genesisHash}\nAccount: ${address}\nChallenge: ${challengeId}\nExpires: ${expiresAt}`;
    await pool.query('DELETE FROM cl_live.wallet_challenges WHERE expires_at <= NOW()');
    await pool.query('INSERT INTO cl_live.wallet_challenges VALUES ($1, $2, $3, $4)', [challengeId, address, message, expiresAt]);
    return reply.header('Cache-Control', 'no-store').send({ challengeId, message, expiresAt });
  });

  app.post<{ Body: { challengeId?: string; signature?: unknown } }>('/api/v1/wallet/session', { bodyLimit: 32_768 }, async (req, reply) => {
    checkOrigin(req);
    const { challengeId, signature } = req.body ?? {};
    if (typeof challengeId !== 'string' || !uuidPattern.test(challengeId) || !validSignature(signature)) {
      throw new ClearanceError('INVALID_WALLET_PROOF', 'Expected a challenge ID and account signature', 400);
    }
    const { rows: [challenge] } = await pool.query<{ account: string; message: string }>(
      'SELECT account, message FROM cl_live.wallet_challenges WHERE challenge_id = $1 AND expires_at > NOW()', [challengeId]);
    if (!challenge || !await chain.verifyWalletMessage({
      genesisHash: config.genesisHash, address: challenge.account, message: challenge.message, signature,
    })) {
      throw new ClearanceError('WALLET_PROOF_REJECTED', 'Wallet proof expired or could not be verified', 401);
    }

    const token = randomBytes(32).toString('hex');
    const { rows: [session] } = await pool.query<{ expires_at: Date }>(
      `WITH consumed AS (
         DELETE FROM cl_live.wallet_challenges WHERE challenge_id = $1 AND expires_at > NOW() RETURNING account
       ) INSERT INTO cl_live.wallet_sessions (token_sha256, account, expires_at)
         SELECT $2, account, NOW() + INTERVAL '15 minutes' FROM consumed RETURNING expires_at`,
      [challengeId, digest(token)],
    );
    if (!session) throw new ClearanceError('WALLET_PROOF_REJECTED', 'Wallet challenge already used or expired', 401);
    await pool.query('DELETE FROM cl_live.wallet_sessions WHERE expires_at <= NOW()');
    return reply.header('Cache-Control', 'no-store').send({ token, account: challenge.account, expiresAt: session.expires_at });
  });
}
