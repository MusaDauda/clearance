import { ECDH, createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import {
  ClearanceError,
  DossierExporter,
  REGULATORY_CITATIONS,
  verifySignedDossier,
  type Article12Dossier,
  type ConcordiumLiveBridge,
  type SignedArticle12Dossier,
  type TestnetTeurqDeployment,
} from '@clearance/sdk';
import { createLivePool } from '../db/pg-pool.js';

interface ManifestAgent {
  alias: string;
  namespace: 'eip155:84532' | 'solana:devnet';
  owner: string;
  publicKeyHex: string;
  cis8004: { tokenIdHex: string };
}

interface ManifestData {
  verifiedAgentRegistrations?: ManifestAgent[];
  verifiedSettlementSmoke?: {
    buyer?: string;
    seller?: string;
    sellerBadgeId?: string;
    orders?: Array<{
      scenario: string;
      agentAlias?: string;
      namespace?: string;
      orderId: string;
      amountMinor: string;
      outcome: string;
      approvalTxHash?: string;
      lockTxHash: string;
      commitTxHash?: string;
      terminalTxHash: string;
    }>;
  };
  nativeAgentReceipts?: {
    base?: { txHash: string; agentAddress: string; explorerUrl?: string };
    solana?: { signature: string; agentAddress: string; explorerUrl?: string };
  };
}

export interface HostedRunRecord {
  runId: string;
  action: string;
  agentAlias: string;
  orderId: string;
  amountMinor: string;
  state: 'processing' | 'pending_approval' | 'released' | 'refunded' | 'blocked';
  details: Record<string, unknown>;
  createdAtIso: string;
}

export interface HostedAgentsConfig {
  databaseUrl?: string;
  walletOrigin?: string;
  genesisHash?: string;
  operatorAccount?: string;
  operatorSigningKeyHex?: string;
  sellerAccount?: string;
  sponsor?: { account: string; signingKeyHex: string };
  sellerSigningKeyHex?: string;
  dossierSigningKeyPem?: string;
  maxRunsPerHour: number;
  contracts: {
    swarm: bigint;
    swarmModuleReference?: string;
    escrow: bigint;
    escrowModuleReference?: string;
    teurq: bigint;
    cis8004: bigint;
  };
  tokenDeployment: () => TestnetTeurqDeployment;
}

const DEFAULT_BASE_PUBKEY = '031090eb64b743f2679e8d311eb00e95fd1c193448a5b9d5015b49b6c7344f97e1';
const DEFAULT_SOLANA_PUBKEY = '1269926ec4f22c260a951c9646d1b642c7224b6ff1fc8a8458732d6f491bd6fb';
const DEFAULT_SELLER_BADGE = '12802:0:8b08000000000000';
const DOMAIN = 'clearance.cv';
const REQUIRED_FIELD = '"telemetry"';
const SCHEMA_JSON = '{"type":"object","required":["telemetry"]}';

function sha256Bytes(value: string | Buffer): number[] {
  return [...createHash('sha256').update(value).digest()];
}

function loadManifest(): ManifestData {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'contracts/deploy/testnet-manifest.json'),
    path.resolve(here, '../../../../contracts/deploy/testnet-manifest.json'),
  ];
  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as ManifestData;
      } catch {
        return {};
      }
    }
  }
  return {};
}

function ccdscanTx(hash: string): string {
  return `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${hash}`;
}

export function registerLiveHostedAgentRoutes(
  app: FastifyInstance,
  liveChain: ConcordiumLiveBridge,
  cfg: HostedAgentsConfig,
) {
  const manifest = loadManifest();
  const pool: Pool | null = cfg.databaseUrl ? createLivePool(cfg.databaseUrl, { max: 3 }) : null;
  if (pool) {
    app.addHook('onClose', async () => {
      await pool.end();
    });
  }

  const baseReg = manifest.verifiedAgentRegistrations?.find((a) => a.namespace === 'eip155:84532');
  const solReg = manifest.verifiedAgentRegistrations?.find((a) => a.namespace === 'solana:devnet');
  const sellerBadgeId = manifest.verifiedSettlementSmoke?.sellerBadgeId ?? DEFAULT_SELLER_BADGE;
  const buyerAccount = cfg.operatorAccount ?? manifest.verifiedSettlementSmoke?.buyer ?? '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
  const sellerAccount = cfg.sellerAccount ?? manifest.verifiedSettlementSmoke?.seller ?? '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';

  const catalog = {
    'base-settlement-demo': {
      alias: 'base-settlement-demo',
      namespace: 'eip155:84532' as const,
      label: 'Base Sepolia Agent',
      badgeId: `12802:0:${baseReg?.cis8004.tokenIdHex ?? '8908000000000000'}`,
      publicKeyHex: baseReg?.publicKeyHex ?? DEFAULT_BASE_PUBKEY,
      perTxCapMinor: '100000',
      dailyCapMinor: '400000',
      nativeProof: manifest.nativeAgentReceipts?.base ?? null,
    },
    'solana-settlement-demo': {
      alias: 'solana-settlement-demo',
      namespace: 'solana:devnet' as const,
      label: 'Solana Devnet Agent',
      badgeId: `12802:0:${solReg?.cis8004.tokenIdHex ?? '8a08000000000000'}`,
      publicKeyHex: solReg?.publicKeyHex ?? DEFAULT_SOLANA_PUBKEY,
      perTxCapMinor: '100000',
      dailyCapMinor: '400000',
      nativeProof: manifest.nativeAgentReceipts?.solana ?? null,
    },
  };
  type AgentAlias = keyof typeof catalog;

  // In-memory fallback only when DATABASE_URL is unset (local / unit tests).
  const memRevoked = new Map<string, { revoked: boolean; reason: string | null }>();
  const memRuns: HostedRunRecord[] = [];
  const localChallenges = new Map<string, { account: string; message: string; expiresAt: number }>();
  const localSessions = new Map<string, { account: string; expiresAt: number }>();

  async function resolveBearerAccount(authHeader?: string): Promise<string | null> {
    const token = /^Bearer ([0-9a-f]{64})$/.exec(authHeader ?? '')?.[1];
    if (!token) return null;
    const tokenSha = createHash('sha256').update(token).digest('hex');
    if (pool) {
      const { rows: [session] } = await pool.query<{ account: string }>(
        'SELECT account FROM cl_live.wallet_sessions WHERE token_sha256 = $1 AND expires_at > NOW()',
        [tokenSha],
      );
      return session?.account ?? null;
    }
    const local = localSessions.get(tokenSha);
    if (local && local.expiresAt > Date.now()) return local.account;
    return null;
  }

  async function authorizeHostedMutation(req: { headers: { authorization?: string } }) {
    const sessionAccount = await resolveBearerAccount(req.headers.authorization);
    if (!sessionAccount || sessionAccount !== buyerAccount) {
      throw new ClearanceError(
        'WALLET_SESSION_REQUIRED',
        'Sign in with the operator Concordium wallet to authorize hosted signing on this public host',
        401,
      );
    }
  }

  async function isRevoked(alias: string): Promise<{ revoked: boolean; reason: string | null }> {
    if (!pool) return memRevoked.get(alias) ?? { revoked: false, reason: null };
    const { rows: [row] } = await pool.query<{ revoked: boolean; revoked_reason: string | null }>(
      `SELECT revoked, revoked_reason FROM cl_live.hosted_agent_authorities WHERE alias = $1`,
      [alias],
    );
    return { revoked: row?.revoked ?? false, reason: row?.revoked_reason ?? null };
  }

  async function setRevoked(alias: AgentAlias, revoked: boolean, reason: string | null) {
    const info = catalog[alias];
    if (!pool) {
      memRevoked.set(alias, { revoked, reason });
      return;
    }
    await pool.query(
      `INSERT INTO cl_live.hosted_agent_authorities (alias, namespace, badge_id, revoked, revoked_reason, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (alias) DO UPDATE SET revoked = $4, revoked_reason = $5, updated_at = NOW()`,
      [alias, info.namespace, info.badgeId, revoked, reason],
    );
  }

  async function enforceHourlyQuota() {
    const limit = Math.max(1, cfg.maxRunsPerHour);
    if (!pool) {
      const hourAgo = Date.now() - 3_600_000;
      const count = memRuns.filter((r) => Date.parse(r.createdAtIso) > hourAgo && r.state !== 'pending_approval').length;
      if (count >= limit) {
        throw new ClearanceError('HOSTED_RATE_LIMIT', `Hosted Testnet execution limit (${limit}/hour) reached`, 429);
      }
      return;
    }
    const { rows: [row] } = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM cl_live.hosted_agent_runs
       WHERE created_at > NOW() - INTERVAL '1 hour' AND state IN ('processing', 'released', 'refunded')`,
    );
    if (Number(row?.total ?? '0') >= limit) {
      throw new ClearanceError('HOSTED_RATE_LIMIT', `Hosted Testnet execution limit (${limit}/hour) reached`, 429);
    }
  }

  async function saveRun(run: HostedRunRecord) {
    if (!pool) {
      const idx = memRuns.findIndex((r) => r.orderId === run.orderId && run.orderId !== '');
      if (idx >= 0) memRuns[idx] = run;
      else memRuns.unshift(run);
      return;
    }
    await pool.query(
      `INSERT INTO cl_live.hosted_agent_runs (run_id, action, agent_alias, order_id, amount_minor, state, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [run.runId, run.action, run.agentAlias, run.orderId || null, run.amountMinor || null, run.state, JSON.stringify(run.details)],
    );
  }

  async function updateRunByOrder(orderId: string, state: HostedRunRecord['state'], details: Record<string, unknown>) {
    if (!pool) {
      const found = memRuns.find((r) => r.orderId === orderId);
      if (found) {
        found.state = state;
        found.details = { ...found.details, ...details };
      }
      return;
    }
    await pool.query(
      `UPDATE cl_live.hosted_agent_runs SET state = $2, details = details || $3::jsonb WHERE order_id = $1`,
      [orderId, state, JSON.stringify(details)],
    );
  }

  async function listRuns(refundOnly = false, orderId?: string): Promise<HostedRunRecord[]> {
    if (!pool) return memRuns.filter((run) => !refundOnly ||
      (run.action === 'base-timeout-refund' && (orderId ? run.orderId === orderId : run.state === 'processing'))).slice(0, 25);
    const { rows } = await pool.query<{
      run_id: string;
      action: string;
      agent_alias: string;
      order_id: string | null;
      amount_minor: string | null;
      state: HostedRunRecord['state'];
      details: Record<string, unknown>;
      created_at: Date;
    }>(`SELECT * FROM cl_live.hosted_agent_runs
      WHERE NOT $1::boolean OR (action = 'base-timeout-refund' AND
        CASE WHEN $2::text IS NULL THEN state = 'processing' ELSE order_id::text = $2 END)
      ORDER BY created_at DESC LIMIT 25`, [refundOnly, orderId ?? null]);
    return rows.map((r) => ({
      runId: r.run_id,
      action: r.action,
      agentAlias: r.agent_alias,
      orderId: r.order_id ?? '',
      amountMinor: r.amount_minor ?? '0',
      state: r.state === 'pending_approval' && r.action !== 'solana-over-cap' ? 'processing' : r.state,
      details: r.details,
      createdAtIso: (r.created_at instanceof Date ? r.created_at : new Date(r.created_at)).toISOString(),
    }));
  }

  function requireSigners() {
    if (!cfg.operatorAccount || !cfg.operatorSigningKeyHex || !cfg.sellerAccount || !cfg.sellerSigningKeyHex ||
        !cfg.contracts.escrowModuleReference || !cfg.contracts.swarmModuleReference) {
      throw new ClearanceError(
        'HOSTED_AGENT_SIGNER_UNCONFIGURED',
        'Hosted Testnet buyer/seller signers are not configured on this server',
        503,
      );
    }
    return {
      buyerAccount: cfg.operatorAccount,
      buyerKey: cfg.operatorSigningKeyHex,
      sellerAccount: cfg.sellerAccount,
      sellerKey: cfg.sellerSigningKeyHex,
      escrowModuleRef: cfg.contracts.escrowModuleReference,
      swarmModuleRef: cfg.contracts.swarmModuleReference,
    };
  }

  const missingExecutionSettings = Object.entries({
    CLEARANCE_OPERATOR_ACCOUNT: cfg.operatorAccount,
    CLEARANCE_OPERATOR_SIGNING_KEY_HEX: cfg.operatorSigningKeyHex,
    CLEARANCE_SELLER_ACCOUNT: cfg.sellerAccount,
    CLEARANCE_SELLER_SIGNING_KEY_HEX: cfg.sellerSigningKeyHex,
    ESCROW_MODULE_REFERENCE: cfg.contracts.escrowModuleReference,
    SWARM_REGISTRY_MODULE_REFERENCE: cfg.contracts.swarmModuleReference,
  }).filter(([, value]) => !value).map(([name]) => name);
  const hostedExecutionEnabled = missingExecutionSettings.length === 0;

  function submitHostedUpdate(params: Parameters<ConcordiumLiveBridge['submitPinnedContractUpdate']>[0]) {
    const sponsor = cfg.sponsor?.account === sellerAccount && params.senderAccount === sellerAccount
      ? undefined
      : cfg.sponsor;
    return liveChain.submitPinnedContractUpdate({ ...params, testnetGenesis: cfg.genesisHash ?? params.testnetGenesis, sponsor });
  }

  const noStore = { 'Cache-Control': 'no-store' };

  const localDelegations = new Map<string, Record<string, unknown>>();

  app.post<{ Body: {
    handle?: string;
    label?: string;
    publicKeyHex?: string;
    chainType?: string;
    perTxCapMinor?: number;
    dailyCapMinor?: number;
  } }>('/api/v1/hosted/delegations', async (req, reply) => {
    await authorizeHostedMutation(req);
    const { handle, label, chainType, publicKeyHex, perTxCapMinor = 0, dailyCapMinor = 0 } = req.body ?? {};
    const base = chainType === 'evm-secp256k1';
    const keyPattern = base ? /^(02|03)[a-f0-9]{64}$/ : /^[a-f0-9]{64}$/;
    if (typeof handle !== 'string' || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(handle) ||
        (label !== undefined && (typeof label !== 'string' || label.length > 100)) ||
        (!base && chainType !== 'solana-ed25519') || typeof publicKeyHex !== 'string' ||
        !keyPattern.test(publicKeyHex) || !Number.isSafeInteger(perTxCapMinor) ||
        !Number.isSafeInteger(dailyCapMinor) || perTxCapMinor <= 0 || dailyCapMinor < perTxCapMinor) {
      throw new ClearanceError('INVALID_DELEGATION', 'Use a valid handle, external key and spending limits', 400);
    }
    if (base) {
      try {
        ECDH.convertKey(publicKeyHex, 'secp256k1', 'hex', 'hex', 'compressed');
      } catch {
        throw new ClearanceError('INVALID_DELEGATION_KEY', 'The Base key is not a valid compressed secp256k1 point', 400);
      }
    }
    if (Object.hasOwn(catalog, handle) || Object.values(catalog).some((agent) => agent.publicKeyHex === publicKeyHex)) {
      throw new ClearanceError('DELEGATION_EXISTS', 'This handle or key is already in the hosted fleet', 409);
    }
    if (!cfg.operatorSigningKeyHex || !cfg.operatorAccount || !cfg.contracts.swarmModuleReference) {
      throw new ClearanceError('DELEGATION_SIGNER_UNCONFIGURED', 'The Testnet swarm operator is not configured', 503);
    }
    const namespace = base ? 'eip155:84532' : 'solana:devnet';
    const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const draft = {
      alias: handle, namespace, label: label?.trim() || handle, badgeId: '', publicKeyHex,
      perTxCapMinor: String(perTxCapMinor), dailyCapMinor: String(dailyCapMinor),
      revoked: false, revokedReason: null, nativeProof: null, expiresAt,
    };
    let reserved = false;
    const tx = await submitHostedUpdate({
      contractIndex: cfg.contracts.swarm,
      moduleReference: cfg.contracts.swarmModuleReference,
      contractName: 'clearance_swarm_registry',
      entrypoint: 'register_sub_agent',
      testnetGenesis: cfg.genesisHash ?? cfg.tokenDeployment().genesisHash,
      senderAccount: cfg.operatorAccount,
      senderSigningKeyHex: cfg.operatorSigningKeyHex,
      payload: {
        sub_agent_key: [...Buffer.from(publicKeyHex, 'hex')],
        chain_type: base ? { EvmSecp256k1: [] } : { SolanaEd25519: [] },
        per_tx_cap_minor: BigInt(perTxCapMinor), daily_cap_minor: BigInt(dailyCapMinor),
        allowed_categories: 1, expires_at: expiresAt,
      },
      beforeBroadcast: async (txHash) => {
        const pending = { ...draft, policyTxHash: txHash, finalized: false };
        if (pool) {
          const result = await pool.query(
            'INSERT INTO cl_live.hosted_delegations (alias, public_key, agent) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [handle, publicKeyHex, pending],
          );
          reserved = result.rowCount === 1;
        } else if (!localDelegations.has(handle) && ![...localDelegations.values()].some((agent) => agent.publicKeyHex === publicKeyHex)) {
          localDelegations.set(handle, pending);
          reserved = true;
        }
        if (!reserved) throw new ClearanceError('DELEGATION_EXISTS', 'This handle or key already has a delegation submission', 409);
      },
    });
    const agent = { ...draft, policyTxHash: tx.txHash, finalized: true, feePayerAccount: tx.feePayerAccount, feeMicroCcd: tx.feeMicroCcd };
    if (pool) await pool.query('UPDATE cl_live.hosted_delegations SET agent = $2 WHERE alias = $1', [handle, agent]);
    else localDelegations.set(handle, agent);
    return reply.status(201).headers(noStore).send({ agent, txHash: tx.txHash });
  });

  app.get('/api/v1/hosted/overview', async (_req, reply) => {
    const [snapshot, baseAuth, solAuth, dbRuns, delegated] = await Promise.all([
      liveChain.getConsensusSnapshot(),
      isRevoked('base-settlement-demo'),
      isRevoked('solana-settlement-demo'),
      listRuns(),
      pool ? pool.query<{ agent: Record<string, unknown> }>(
        "SELECT agent FROM cl_live.hosted_delegations WHERE agent->>'finalized' = 'true'",
      ).then(({ rows }) => rows.map(({ agent }) => agent)) : [...localDelegations.values()].filter((agent) => agent.finalized),
    ]);

    let buyerTeurqMinor: string | null = null;
    let sellerTeurqMinor: string | null = null;
    let buyerCcdMicro: string | null = null;
    try {
      const dep = cfg.tokenDeployment();
      const [b, s] = await Promise.all([
        liveChain.getTeurqBalance(dep, buyerAccount),
        liveChain.getTeurqBalance(dep, sellerAccount),
      ]);
      buyerTeurqMinor = b.balanceMinor;
      sellerTeurqMinor = s.balanceMinor;
    } catch {
      buyerTeurqMinor = null;
      sellerTeurqMinor = null;
    }
    try {
      if (typeof liveChain.lookupAccount === 'function') {
        const acc = await liveChain.lookupAccount(buyerAccount);
        if (acc?.foundOnChain) buyerCcdMicro = acc.availableMicroCcd ?? acc.totalMicroCcd ?? null;
      }
    } catch {
      buyerCcdMicro = null;
    }

    let sponsorCcdMicro: string | null = null;
    if (cfg.sponsor) {
      try {
        const feeAccount = await liveChain.lookupAccount(cfg.sponsor.account);
        if (feeAccount.foundOnChain) sponsorCcdMicro = feeAccount.availableMicroCcd;
      } catch {
        // The network can be reachable while the balance lookup is unavailable.
      }
    }

    const manifestReceipts = (manifest.verifiedSettlementSmoke?.orders ?? []).map((s) => ({
      label: s.scenario,
      agentAlias: s.agentAlias ?? (s.scenario.includes('solana') ? 'solana-settlement-demo' : 'base-settlement-demo'),
      orderId: s.orderId,
      amountMinor: s.amountMinor,
      outcome: s.outcome,
      approvalTxHash: s.approvalTxHash ?? null,
      lockTxHash: s.lockTxHash,
      commitTxHash: s.commitTxHash ?? null,
      terminalTxHash: s.terminalTxHash,
      ccdscanUrl: ccdscanTx(s.terminalTxHash),
    }));

    return reply.headers(noStore).send({
      network: 'concordium-testnet',
      hostedExecutionEnabled,
      missingExecutionSettings,
      sponsorAccount: cfg.sponsor?.account ?? null,
      dossierSignerEnabled: Boolean(cfg.dossierSigningKeyPem),
      buyerAccount,
      sellerAccount,
      sellerBadgeId,
      balances: {
        buyerTeurqMinor,
        sellerTeurqMinor,
        buyerCcdMicro,
        sponsorCcdMicro,
      },
      chain: {
        live: snapshot.live,
        lastFinalizedBlock: snapshot.lastFinalizedBlock,
        lastFinalizedBlockHeight: snapshot.lastFinalizedBlockHeight,
      },
      contracts: {
        teurq: `${cfg.contracts.teurq},0`,
        swarm: `${cfg.contracts.swarm},0`,
        escrow: `${cfg.contracts.escrow},0`,
        cis8004: `${cfg.contracts.cis8004},0`,
      },
      agents: [
        { ...catalog['base-settlement-demo'], revoked: baseAuth.revoked, revokedReason: baseAuth.reason },
        { ...catalog['solana-settlement-demo'], revoked: solAuth.revoked, revokedReason: solAuth.reason },
        ...delegated,
      ],
      runs: dbRuns,
      verifiedManifestReceipts: manifestReceipts,
    });
  });

  async function checkoutAgent(alias: string) {
    if (Object.hasOwn(catalog, alias)) return catalog[alias as AgentAlias];
    const agent = pool ? (await pool.query(
      "SELECT agent FROM cl_live.hosted_delegations WHERE alias = $1 AND agent->>'finalized' = 'true'",
      [alias],
    )).rows[0]?.agent : localDelegations.get(alias);
    if (!agent?.finalized || Date.parse(agent.expiresAt) <= Date.now()) {
      throw new ClearanceError('AGENT_UNAVAILABLE', 'Select a finalized, active delegation', 400);
    }
    return agent as { publicKeyHex: string; perTxCapMinor: string; dailyCapMinor: string };
  }

  type CheckoutTerms = { agentAlias?: string; merchantDomain?: string; amountMinor?: string };

  function checkoutAmount(body: CheckoutTerms | undefined, overCap: boolean, agent: { dailyCapMinor: string; perTxCapMinor: string }): string {
    const merchant = body?.merchantDomain ?? DOMAIN;
    const amount = body?.amountMinor ?? (overCap ? '150000' : '90000');
    if (merchant !== DOMAIN) {
      throw new ClearanceError('MERCHANT_UNAVAILABLE', 'The hosted Testnet seller is clearance.cv', 400);
    }
    if (typeof amount !== 'string' || !/^[1-9][0-9]{0,15}$/.test(amount) ||
        BigInt(amount) > BigInt(agent.dailyCapMinor) || (BigInt(amount) > BigInt(agent.perTxCapMinor)) !== overCap) {
      throw new ClearanceError('INVALID_ORDER_AMOUNT', 'Amount must match the selected approval path and fit within the selected agent daily cap', 400);
    }
    return amount;
  }

  app.post<{ Body: CheckoutTerms }>('/api/v1/hosted/orders/under-cap', async (req, reply) => {
    await authorizeHostedMutation(req);
    const alias = req.body?.agentAlias ?? 'base-settlement-demo';
    const agent = await checkoutAgent(alias);
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const signers = requireSigners();
    await enforceHourlyQuota();

    const orderId = randomBytes(6).readUIntBE(0, 6).toString();
    const amountMinor = checkoutAmount(req.body, false, agent);
    const domainHash = sha256Bytes(DOMAIN);
    const schemaHash = sha256Bytes(SCHEMA_JSON);
    const expiresAt = new Date(Date.now() + 28_000).toISOString();
    const delivery = Buffer.from(JSON.stringify({ telemetry: `Clearance live order ${orderId}` }));
    const deliveredPayloadSha256 = createHash('sha256').update(delivery).digest('hex');

    // Persist intent BEFORE broadcasting lock_escrow so crashes remain recoverable.
    const runId = randomUUID();
    const initialRun: HostedRunRecord = {
      runId,
      action: 'base-under-cap',
      agentAlias: alias,
      orderId,
      amountMinor,
      state: 'processing',
      details: {
        sellerAccount: signers.sellerAccount,
        sellerBadgeId,
        deliveredPayloadSha256,
        phase: 'locking',
      },
      createdAtIso: new Date().toISOString(),
    };
    await saveRun(initialRun);

    const lock = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'lock_escrow',
      beforeBroadcast: (lockTxHash) => updateRunByOrder(orderId, 'processing', { lockTxHash }),
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: {
        order_id: BigInt(orderId),
        sub_agent_key: [...Buffer.from(agent.publicKeyHex, 'hex')],
        seller_account: signers.sellerAccount,
        seller_badge_id: sellerBadgeId,
        domain_hash: domainHash,
        amount_minor: BigInt(amountMinor),
        category_bit: 1,
        expected_schema_hash: schemaHash,
        required_field_marker: [...Buffer.from(REQUIRED_FIELD)],
        sla_duration_secs: 240n,
        tx_expiry_timestamp: expiresAt,
      },
    });
    await updateRunByOrder(orderId, 'processing', { lockTxHash: lock.txHash, phase: 'locked' });

    const commit = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'commit_delivery',
      beforeBroadcast: (commitTxHash) => updateRunByOrder(orderId, 'processing', { commitTxHash }),
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: sha256Bytes(delivery),
      },
    });
    await updateRunByOrder(orderId, 'processing', { commitTxHash: commit.txHash, phase: 'committed' });

    const release = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'reveal_delivery',
      beforeBroadcast: (releaseTxHash) => updateRunByOrder(orderId, 'processing', { releaseTxHash }),
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: { None: [] },
        payload_preimage_bytes: [...delivery],
        schema_hash: schemaHash,
      },
    });

    const finalDetails = {
      sellerAccount: signers.sellerAccount,
      sellerBadgeId,
      deliveredPayloadSha256,
      lockTxHash: lock.txHash,
      lockFeePayerAccount: lock.feePayerAccount,
      lockFeeMicroCcd: lock.feeMicroCcd,
      commitTxHash: commit.txHash,
      releaseTxHash: release.txHash,
      releaseFeePayerAccount: release.feePayerAccount,
      releaseFeeMicroCcd: release.feeMicroCcd,
      ccdscanUrl: release.ccdscanUrl,
      phase: 'released',
    };
    await updateRunByOrder(orderId, 'released', finalDetails);
    const run: HostedRunRecord = { ...initialRun, state: 'released', details: finalDetails };
    return reply.headers(noStore).send({ run });
  });

  app.post<{ Body: CheckoutTerms }>('/api/v1/hosted/orders/over-cap', async (req, reply) => {
    await authorizeHostedMutation(req);
    const alias = req.body?.agentAlias ?? 'solana-settlement-demo';
    const agent = await checkoutAgent(alias);
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const orderId = randomBytes(6).readUIntBE(0, 6).toString();
    const amountMinor = checkoutAmount(req.body, true, agent);
    const run: HostedRunRecord = {
      runId: randomUUID(),
      action: 'solana-over-cap',
      agentAlias: alias,
      orderId,
      amountMinor,
      state: 'pending_approval',
      details: {
        sellerAccount,
        sellerBadgeId,
        sku: 'Market Telemetry Feed (Premium)',
        holdReason: 'Order exceeds the delegated per-transaction cap',
      },
      createdAtIso: new Date().toISOString(),
    };
    await saveRun(run);
    return reply.status(202).headers(noStore).send({ run });
  });

  app.post<{ Params: { orderId: string } }>('/api/v1/hosted/orders/:orderId/approve', async (req, reply) => {
    await authorizeHostedMutation(req);
    const orderId = req.params.orderId;
    if (!/^[0-9]{1,18}$/.test(orderId)) {
      throw new ClearanceError('INVALID_ORDER_ID', 'Expected numeric hosted order ID', 400);
    }
    const runs = await listRuns();
    const pending = runs.find((r) => r.orderId === orderId && r.action === 'solana-over-cap' && r.state === 'pending_approval');
    if (!pending) {
      throw new ClearanceError('HOSTED_ORDER_NOT_FOUND', 'No pending hosted order found for this ID', 404);
    }
    if (pending.details.sellerAccount !== sellerAccount || pending.details.sellerBadgeId !== sellerBadgeId) {
      throw new ClearanceError('MERCHANT_CHANGED', 'The seller changed after the order was created', 409);
    }
    const alias = pending.agentAlias;
    const agent = await checkoutAgent(alias);
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const signers = requireSigners();
    await enforceHourlyQuota();

    const domainHash = sha256Bytes(DOMAIN);
    const schemaHash = sha256Bytes(SCHEMA_JSON);
    const approvalExpiry = new Date(Date.now() + 86_400_000).toISOString();

    if (pool) {
      const claimed = await pool.query(
        "UPDATE cl_live.hosted_agent_runs SET state = 'processing' WHERE order_id = $1 AND action = 'solana-over-cap' AND state = 'pending_approval'",
        [orderId],
      );
      if (claimed.rowCount !== 1) throw new ClearanceError('APPROVAL_IN_PROGRESS', 'This order is already processing', 409);
    } else if (pending.state === 'pending_approval') {
      pending.state = 'processing';
    } else {
      throw new ClearanceError('APPROVAL_IN_PROGRESS', 'This order is already processing', 409);
    }

    const approval = await submitHostedUpdate({
      contractIndex: cfg.contracts.swarm,
      moduleReference: signers.swarmModuleRef,
      contractName: 'clearance_swarm_registry',
      entrypoint: 'approve_high_value_order',
      beforeBroadcast: (approvalTxHash) => updateRunByOrder(orderId, 'processing', { approvalTxHash }),
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: {
        order_id: BigInt(orderId),
        seller_account: signers.sellerAccount,
        seller_badge_hash: sha256Bytes(sellerBadgeId),
        domain_hash: domainHash,
        amount_minor: BigInt(pending.amountMinor),
        expires_at: approvalExpiry,
      },
    });

    const lock = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'lock_escrow',
      beforeBroadcast: (lockTxHash) => updateRunByOrder(orderId, 'processing', { lockTxHash }),
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: {
        order_id: BigInt(orderId),
        sub_agent_key: [...Buffer.from(agent.publicKeyHex, 'hex')],
        seller_account: signers.sellerAccount,
        seller_badge_id: sellerBadgeId,
        domain_hash: domainHash,
        amount_minor: BigInt(pending.amountMinor),
        category_bit: 1,
        expected_schema_hash: schemaHash,
        required_field_marker: [...Buffer.from(REQUIRED_FIELD)],
        sla_duration_secs: 240n,
        tx_expiry_timestamp: new Date(Date.now() + 28_000).toISOString(),
      },
    });

    const delivery = Buffer.from(JSON.stringify({ telemetry: `Clearance approved order ${orderId}` }));
    const deliveredPayloadSha256 = createHash('sha256').update(delivery).digest('hex');
    const commit = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'commit_delivery',
      beforeBroadcast: (commitTxHash) => updateRunByOrder(orderId, 'processing', { commitTxHash }),
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: sha256Bytes(delivery),
      },
    });

    const release = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'reveal_delivery',
      beforeBroadcast: (releaseTxHash) => updateRunByOrder(orderId, 'processing', { releaseTxHash }),
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: { None: [] },
        payload_preimage_bytes: [...delivery],
        schema_hash: schemaHash,
      },
    });

    const details = {
      deliveredPayloadSha256,
      approvalTxHash: approval.txHash,
      lockTxHash: lock.txHash,
      lockFeePayerAccount: lock.feePayerAccount,
      lockFeeMicroCcd: lock.feeMicroCcd,
      commitTxHash: commit.txHash,
      releaseTxHash: release.txHash,
      releaseFeePayerAccount: release.feePayerAccount,
      releaseFeeMicroCcd: release.feeMicroCcd,
      ccdscanUrl: release.ccdscanUrl,
    };
    await updateRunByOrder(orderId, 'released', details);
    return reply.headers(noStore).send({
      run: { ...pending, state: 'released', details: { ...pending.details, ...details } },
    });
  });

  const refundSlaSeconds = 10;
  let refundInFlight: Promise<HostedRunRecord> | undefined;

  async function runTimeoutRefund(resumeOnly: boolean, requestedOrderId?: string): Promise<HostedRunRecord> {
    const signers = requireSigners();
    const [existing] = await listRuns(true, requestedOrderId);
    if (existing) {
      if (existing.state !== 'processing') return existing;
      const { lockTxHash, refundTxHash } = existing.details;
      if (typeof refundTxHash === 'string') {
        const tx = await liveChain.lookupTransaction(refundTxHash);
        if (tx.status === 'finalized' && tx.executionOutcome === 'success') {
          const details = { ...existing.details, phase: 'refunded', ccdscanUrl: ccdscanTx(refundTxHash), refundFeePayerAccount: tx.feePayerAccount, refundFeeMicroCcd: tx.sponsorFeeMicroCcd ?? tx.costMicroCcd };
          await updateRunByOrder(existing.orderId, 'refunded', details);
          return { ...existing, state: 'refunded', details };
        }
        if (tx.status !== 'finalized' || tx.executionOutcome !== 'rejected') return existing;
      }
      if (typeof lockTxHash !== 'string') {
        return existing;
      }
      const lock = await liveChain.lookupTransaction(lockTxHash);
      if (lock.status !== 'finalized') return existing;
      if (lock.executionOutcome !== 'success') {
        await updateRunByOrder(existing.orderId, 'blocked', { phase: 'lock_rejected' });
        return { ...existing, state: 'blocked' };
      }
      const eligible = Date.parse(String(existing.details.refundEligibleAt ?? existing.createdAtIso)) + (refundSlaSeconds + 2) * 1000;
      if (Date.now() < eligible) return existing;
      return refundLockedRun(existing, signers);
    }
    if (resumeOnly || requestedOrderId) {
      throw new ClearanceError('REFUND_ORDER_NOT_FOUND', 'No matching hosted timeout order to resume', 404);
    }
    const alias: AgentAlias = 'base-settlement-demo';
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    await enforceHourlyQuota();

    const orderId = randomBytes(6).readUIntBE(0, 6).toString();
    const amountMinor = '75000';
    const domainHash = sha256Bytes(DOMAIN);
    const schemaHash = sha256Bytes(SCHEMA_JSON);

    const initialRun: HostedRunRecord = {
      runId: randomUUID(), action: 'base-timeout-refund', agentAlias: alias, orderId, amountMinor,
      state: 'processing', createdAtIso: new Date().toISOString(),
      details: { sellerAccount: signers.sellerAccount, sellerBadgeId, phase: 'locking' },
    };
    await saveRun(initialRun);
    const lock = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'lock_escrow',
      beforeBroadcast: (lockTxHash) => updateRunByOrder(orderId, 'processing', { lockTxHash }),
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: {
        order_id: BigInt(orderId),
        sub_agent_key: [...Buffer.from(catalog[alias].publicKeyHex, 'hex')],
        seller_account: signers.sellerAccount,
        seller_badge_id: sellerBadgeId,
        domain_hash: domainHash,
        amount_minor: BigInt(amountMinor),
        category_bit: 1,
        expected_schema_hash: schemaHash,
        required_field_marker: [...Buffer.from(REQUIRED_FIELD)],
        sla_duration_secs: BigInt(refundSlaSeconds),
        tx_expiry_timestamp: new Date(Date.now() + 28_000).toISOString(),
      },
    });

    const details = { ...initialRun.details, lockTxHash: lock.txHash, phase: 'locked', refundEligibleAt: lock.blockTime };
    await updateRunByOrder(orderId, 'processing', details);
    const deadlineMs = Date.parse(lock.blockTime) + (refundSlaSeconds + 2) * 1000;
    while (Date.now() < deadlineMs) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    return refundLockedRun({ ...initialRun, details }, signers);
  }

  async function refundLockedRun(run: HostedRunRecord, signers: ReturnType<typeof requireSigners>): Promise<HostedRunRecord> {
    const refund = await submitHostedUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'claim_timeout_refund',
      beforeBroadcast: (refundTxHash) => updateRunByOrder(run.orderId, 'processing', { refundTxHash, phase: 'refunding' }),
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: { order_id: BigInt(run.orderId) },
    });
    const details = { ...run.details, refundTxHash: refund.txHash, refundFeePayerAccount: refund.feePayerAccount, refundFeeMicroCcd: refund.feeMicroCcd, ccdscanUrl: refund.ccdscanUrl, phase: 'refunded' };
    await updateRunByOrder(run.orderId, 'refunded', details);
    return { ...run, state: 'refunded', details };
  }

  app.post<{ Body: { resumeOnly?: boolean; orderId?: string } }>('/api/v1/hosted/orders/timeout-refund', async (req, reply) => {
    await authorizeHostedMutation(req);
    if (refundInFlight) throw new ClearanceError('REFUND_IN_PROGRESS', 'A refund request is already running', 409);
    refundInFlight = runTimeoutRefund(req.body?.resumeOnly === true, req.body?.orderId).finally(() => { refundInFlight = undefined; });
    const run = await refundInFlight;
    return reply.status(run.state === 'processing' ? 202 : 200).headers(noStore).send({ run });
  });

  if (pool && hostedExecutionEnabled) {
    const timer = setInterval(() => {
      if (refundInFlight) return;
      refundInFlight = runTimeoutRefund(true).finally(() => { refundInFlight = undefined; });
      void refundInFlight.catch((error: unknown) => {
        if (!(error instanceof ClearanceError && error.code === 'REFUND_ORDER_NOT_FOUND')) {
          app.log.warn({ err: error }, 'Hosted timeout refund reconciliation failed');
        }
      });
    }, 15_000);
    timer.unref();
    app.addHook('preClose', async () => {
      clearInterval(timer);
      await refundInFlight?.catch(() => undefined);
    });
  }

  app.post<{ Params: { alias: string }; Body: { reason?: string } }>('/api/v1/hosted/agents/:alias/revoke', async (req, reply) => {
    await authorizeHostedMutation(req);
    const alias = req.params.alias as AgentAlias;
    if (!Object.hasOwn(catalog, alias)) {
      throw new ClearanceError('AGENT_NOT_FOUND', 'Unknown hosted agent alias', 404);
    }
    const reason = req.body?.reason?.trim() || 'Revoked by operator from live console';
    await setRevoked(alias, true, reason);
    return reply.headers(noStore).send({ alias, revoked: true, reason });
  });

  app.post<{ Params: { alias: string } }>('/api/v1/hosted/agents/:alias/restore', async (req, reply) => {
    await authorizeHostedMutation(req);
    const alias = req.params.alias as AgentAlias;
    if (!Object.hasOwn(catalog, alias)) {
      throw new ClearanceError('AGENT_NOT_FOUND', 'Unknown hosted agent alias', 404);
    }
    await setRevoked(alias, false, null);
    return reply.headers(noStore).send({ alias, revoked: false, reason: null });
  });

  async function buildHostedDossier() {
    if (!cfg.dossierSigningKeyPem) {
      throw new ClearanceError('DOSSIER_SIGNER_UNCONFIGURED', 'Compliance dossier signing key is not configured', 503);
    }
    const privateKey = createPrivateKey(cfg.dossierSigningKeyPem);
    const spkiDer = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    const exporter = new DossierExporter(cfg.dossierSigningKeyPem, spkiDer.subarray(spkiDer.length - 32).toString('hex'));

    const runs = (await listRuns()).filter((r) => r.state === 'released' || r.state === 'refunded');
    const manifestRuns = manifest.verifiedSettlementSmoke?.orders ?? [];

    const auditRows = runs.length > 0
      ? runs.map((r) => ({
          orderId: Number(r.orderId || 0),
          escrowReceiptId: Number(r.orderId || 0),
          settlementRail: 'cis2_teurq_escrow' as const,
          amountMinor: Number(r.amountMinor || 0),
          expectedSchemaHash: createHash('sha256').update(SCHEMA_JSON).digest('hex'),
          revealedPayloadSha256: String(r.details.deliveredPayloadSha256 ?? 'UNAVAILABLE'),
          outcome: r.state === 'released' ? ('RELEASED' as const) : ('REFUNDED_TIMEOUT' as const),
          settlementTxHash: String(r.details.releaseTxHash ?? r.details.refundTxHash ?? r.details.lockTxHash ?? ''),
        }))
      : manifestRuns.map((m) => ({
          orderId: Number(m.orderId),
          escrowReceiptId: Number(m.orderId),
          settlementRail: 'cis2_teurq_escrow' as const,
          amountMinor: Number(m.amountMinor),
          expectedSchemaHash: createHash('sha256').update(SCHEMA_JSON).digest('hex'),
          revealedPayloadSha256: 'UNAVAILABLE',
          outcome: m.outcome.toLowerCase().includes('refund') ? ('REFUNDED_TIMEOUT' as const) : ('RELEASED' as const),
          settlementTxHash: m.terminalTxHash,
        }));

    const dossier: Article12Dossier = {
      schemaVersion: 'CLEARANCE-EU-AI-ACT-ART12-V1',
      dossierId: `dos_${randomUUID().slice(0, 12)}`,
      generatedAtIso: new Date().toISOString(),
      swarmSessionId: 'hosted_testnet_operator',
      regulationRefs: [REGULATORY_CITATIONS.euAiActArticle12, REGULATORY_CITATIONS.ukOnlineSafetyAct],
      principalIdentity: {
        principalBadgeId: `${cfg.contracts.cis8004}:0`,
        principalDid: `did:ccd:testnet:acc:${buyerAccount}`,
        ownerAccount: buyerAccount,
        corporateLeiCode: 'UNREGISTERED',
        leiCredentialHash: 'UNAVAILABLE',
        cis8004ContractIndex: `${cfg.contracts.cis8004},0`,
      },
      delegationTimeline: [],
      zkVerificationReceipts: [],
      humanConsentReceipts: [],
      escrowAndSybilAudit: auditRows,
      privacyGuardianEscalation: {
        legalNotice: 'Concordium identity disclosure requires a formal judicial court order and is never a self-serve API.',
        statutoryBasis: [REGULATORY_CITATIONS.euAiActArticle12, REGULATORY_CITATIONS.ukOnlineSafetyAct],
        subjectOwnerAccount: buyerAccount,
        subjectDid: `did:ccd:testnet:acc:${buyerAccount}`,
        credentialRegistrationId: 'UNAVAILABLE',
        identityProviderIndex: 0,
        requiredCourtOrderJurisdictions: 2,
        anonymityRevokerQuorum: '2-of-3 Independent Privacy Guardian Law Firms + Issuing Identity Provider',
        privacyGuardiansUrl: 'https://www.concordium.com/privacy-guardians',
      },
    };

    const bundle = exporter.exportSigned(dossier);
    const pdf = exporter.renderPdfBuffer(bundle);
    return { exporter, bundle, pdf };
  }

  app.post('/api/v1/hosted/dossier/export', async (_req, reply) => {
    const { bundle, pdf } = await buildHostedDossier();
    return reply.headers(noStore).send({
      bundle,
      pdfBase64: pdf.toString('base64'),
      pdfByteLength: pdf.byteLength,
    });
  });

  if (!cfg.databaseUrl && cfg.walletOrigin) {
    const genesisHash = cfg.genesisHash ?? '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
    const accountPattern = /^[1-9A-HJ-NP-Za-km-z]{45,55}$/;
    const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    const localInstruments: Array<{
      instrumentId: string;
      principalAccount: string;
      label: string;
      assignedAgentHandle: string;
      rail: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
      perTxLimitMinor: number;
      monthlyLimitMinor: number;
      spentMonthMinor: number;
      allowedCategories: string[];
      status: 'Active' | 'Frozen';
      createdAtIso: string;
    }> = [];
    let localSweepSchedule: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL' = 'MANUAL';
    let localOrg = {
      entityName: 'Clearance Testnet Operator',
      corporateLei: '',
      supportEmail: '',
      samlIdpEntityId: '',
      samlSsoEnabled: false,
      hardwarePasskeyRequired: true,
      updatedAtIso: new Date().toISOString(),
    };
    const localKeys: Array<{
      keyId: string;
      principalAccount: string;
      name: string;
      prefix: string;
      environment: 'live' | 'test';
      scopes: string[];
      status: 'Active' | 'Revoked';
      lastUsedIso: string | null;
      createdAtIso: string;
    }> = [];
    const localCases: Array<{
      caseId: string;
      principalAccount: string;
      severity: string;
      category: string;
      subject: string;
      description: string;
      requesterEmail: string;
      diagnosticRef: string;
      status: 'Open' | 'Investigating' | 'Resolved';
      slaTargetMinutes: number;
      createdAtIso: string;
    }> = [];

    app.post<{ Body: { address?: string } }>('/api/v1/wallet/challenge', async (req, reply) => {
      const address = req.body?.address;
      if (typeof address !== 'string' || !accountPattern.test(address)) {
        throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected a Concordium account address', 400);
      }
      const challengeId = randomUUID();
      const expiresAtMs = Date.now() + 90_000;
      const expiresAt = new Date(expiresAtMs).toISOString();
      const message = `Clearance sign-in\nOrigin: ${cfg.walletOrigin}\nConcordium Testnet: ${genesisHash}\nAccount: ${address}\nChallenge: ${challengeId}\nExpires: ${expiresAt}`;
      localChallenges.set(challengeId, { account: address, message, expiresAt: expiresAtMs });
      return reply.headers(noStore).send({ challengeId, message, expiresAt });
    });

    app.post<{ Body: { challengeId?: string; signature?: Record<string, Record<string, string>> } }>('/api/v1/wallet/session', async (req, reply) => {
      const { challengeId, signature } = req.body ?? {};
      if (typeof challengeId !== 'string' || !uuidPattern.test(challengeId) || !signature || typeof signature !== 'object') {
        throw new ClearanceError('INVALID_WALLET_PROOF', 'Expected a challenge ID and account signature', 400);
      }
      const ch = localChallenges.get(challengeId);
      if (!ch || ch.expiresAt <= Date.now() || !(await liveChain.verifyWalletMessage({
        genesisHash,
        address: ch.account,
        message: ch.message,
        signature,
      }))) {
        throw new ClearanceError('WALLET_PROOF_REJECTED', 'Wallet proof expired or could not be verified', 401);
      }
      localChallenges.delete(challengeId);
      const token = randomBytes(32).toString('hex');
      const expiresAtMs = Date.now() + 15 * 60_000;
      localSessions.set(createHash('sha256').update(token).digest('hex'), { account: ch.account, expiresAt: expiresAtMs });
      return reply.headers(noStore).send({ token, account: ch.account, expiresAt: new Date(expiresAtMs).toISOString() });
    });

    app.get('/api/v1/status', async (_req, reply) => {
      const snapshot = await liveChain.getConsensusSnapshot();
      return reply.headers(noStore).send({
        network: 'testnet',
        checkedAtIso: snapshot.fetchedAtIso,
        components: {
          concordiumNode: snapshot.live ? 'operational' : 'unavailable',
          database: 'not_configured',
          refundRelayer: hostedExecutionEnabled ? 'configured' : 'not_configured',
          dossierSigner: cfg.dossierSigningKeyPem ? 'configured' : 'not_configured',
        },
        chain: snapshot.live
          ? {
              grpcEndpoint: snapshot.grpcEndpoint,
              protocolVersion: snapshot.protocolVersion,
              lastFinalizedBlock: snapshot.lastFinalizedBlock,
              lastFinalizedBlockHeight: snapshot.lastFinalizedBlockHeight,
              bestBlock: snapshot.bestBlock,
              pltTokens: snapshot.pltTokens,
            }
          : null,
        contracts: {
          teurq: `${cfg.contracts.teurq},0`,
          swarm: `${cfg.contracts.swarm},0`,
          escrow: `${cfg.contracts.escrow},0`,
          cis8004: `${cfg.contracts.cis8004},0`,
        },
      });
    });

    app.get('/api/v1/treasury', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      let ccdBalanceMicro: string | null = null;
      let teurqMinor: string | null = null;
      try {
        const acc = await liveChain.lookupAccount(account);
        if (acc.foundOnChain) ccdBalanceMicro = acc.availableMicroCcd ?? acc.totalMicroCcd ?? '0';
      } catch {
        ccdBalanceMicro = null;
      }
      try {
        const bal = await liveChain.getTeurqBalance(cfg.tokenDeployment(), account);
        teurqMinor = bal.balanceMinor;
      } catch {
        teurqMinor = null;
      }
      const runs = await listRuns();
      const settledMinor = runs
        .filter((r) => r.state === 'released')
        .reduce((s, r) => s + Number(r.amountMinor || '0'), 0);
      const refundedMinor = runs
        .filter((r) => r.state === 'refunded')
        .reduce((s, r) => s + Number(r.amountMinor || '0'), 0);
      const ccdNum = ccdBalanceMicro ? Number(ccdBalanceMicro) / 1_000_000 : 0;
      const teurqNum = teurqMinor ? Number(teurqMinor) : 0;
      return reply.headers(noStore).send({
        principalAccount: account,
        entityName: localOrg.entityName,
        corporateLei: localOrg.corporateLei,
        balances: {
          ccdBalanceMicro,
          eurqPltReserveMinor: 0,
          teurqCis2AvailableMinor: teurqNum,
          totalTreasuryEurMinor: teurqNum,
          lockedEscrowMinor: 0,
          settledVolumeMinor: settledMinor,
          refundedVolumeMinor: refundedMinor,
          sponsorRemainingCcd: ccdNum,
          sponsorCapacityCcd: ccdNum,
        },
        instruments: localInstruments,
        sweepPolicy: {
          principalAccount: account,
          enabled: false,
          targetReserveMinor: 0,
          sweepThresholdMinor: 1_000_000,
          custodianName: 'Concordium Testnet Direct Custody',
          custodianIbanMasked: 'TESTNET-CIS2',
          settlementRail: 'EURQ_PLT',
          schedule: localSweepSchedule,
          lastSweepAtIso: '',
        },
        movements: runs
          .filter((r) => r.state === 'released' || r.state === 'refunded')
          .map((r) => ({
            movementId: `mov_${r.orderId}`,
            orderId: Number(r.orderId || 0),
            direction: r.state === 'refunded' ? 'INFLOW' : 'OUTFLOW',
            rail: 'cis2_teurq_escrow',
            counterparty: sellerAccount,
            amountMinor: Number(r.amountMinor || 0),
            currency: 'tEURQ',
            status: r.state,
            txHash: String(r.details.releaseTxHash ?? r.details.refundTxHash ?? r.details.lockTxHash ?? ''),
            timestampIso: r.createdAtIso,
          })),
        statements: [],
      });
    });

    app.post<{ Body: { label?: string; assignedAgentHandle?: string; rail?: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow'; perTxLimitMinor?: number; monthlyLimitMinor?: number; allowedCategories?: string[] } }>('/api/v1/treasury/instruments', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      const label = (req.body?.label ?? '').trim();
      const perTxLimitMinor = Number(req.body?.perTxLimitMinor ?? 0);
      const monthlyLimitMinor = Number(req.body?.monthlyLimitMinor ?? 0);
      if (!label || perTxLimitMinor <= 0 || monthlyLimitMinor < perTxLimitMinor) {
        throw new ClearanceError('INVALID_INSTRUMENT_LIMITS', 'Valid label and monthlyLimitMinor >= perTxLimitMinor are required', 400);
      }
      const instrument = {
        instrumentId: randomUUID(),
        principalAccount: account,
        label,
        assignedAgentHandle: req.body?.assignedAgentHandle?.trim() || '@base-settlement-demo',
        rail: req.body?.rail ?? 'cis2_teurq_escrow',
        perTxLimitMinor,
        monthlyLimitMinor,
        spentMonthMinor: 0,
        allowedCategories: req.body?.allowedCategories ?? ['Telemetry API'],
        status: 'Active' as const,
        createdAtIso: new Date().toISOString(),
      };
      localInstruments.unshift(instrument);
      return reply.status(201).headers(noStore).send({ instrument });
    });

    app.patch<{ Params: { id: string }; Body: { status?: 'Active' | 'Frozen'; perTxLimitMinor?: number; monthlyLimitMinor?: number } }>('/api/v1/treasury/instruments/:id', async (req, reply) => {
      const found = localInstruments.find((i) => i.instrumentId === req.params.id);
      if (!found) throw new ClearanceError('INSTRUMENT_NOT_FOUND', 'Instrument not found', 404);
      if (req.body?.status) found.status = req.body.status;
      if (typeof req.body?.perTxLimitMinor === 'number') found.perTxLimitMinor = req.body.perTxLimitMinor;
      if (typeof req.body?.monthlyLimitMinor === 'number') found.monthlyLimitMinor = req.body.monthlyLimitMinor;
      return reply.headers(noStore).send({ instrument: found });
    });

    app.patch<{ Body: { schedule?: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL' } }>('/api/v1/treasury/sweep', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      if (req.body?.schedule) localSweepSchedule = req.body.schedule;
      return reply.headers(noStore).send({
        sweepPolicy: {
          principalAccount: account,
          enabled: false,
          targetReserveMinor: 0,
          sweepThresholdMinor: 1_000_000,
          custodianName: 'Concordium Testnet Direct Custody',
          custodianIbanMasked: 'TESTNET-CIS2',
          settlementRail: 'EURQ_PLT',
          schedule: localSweepSchedule,
          lastSweepAtIso: '',
        },
      });
    });

    app.get('/api/v1/organization', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      return reply.headers(noStore).send({
        settings: {
          principalAccount: account,
          legalEntityName: localOrg.entityName,
          corporateLei: localOrg.corporateLei,
          jurisdiction: 'Concordium Testnet',
          samlSsoEnabled: localOrg.samlSsoEnabled,
          samlIdpEntityId: localOrg.samlIdpEntityId,
          scimDirectorySync: false,
          hardwarePasskeyRequired: localOrg.hardwarePasskeyRequired,
          dualControlThresholdMinor: 100_000,
          dossierRetentionYears: 10,
          updatedAtIso: localOrg.updatedAtIso,
        },
        members: [],
        operatorSummary: null,
      });
    });

    app.patch<{ Body: { legalEntityName?: string; entityName?: string; corporateLei?: string; samlIdpEntityId?: string; samlSsoEnabled?: boolean; hardwarePasskeyRequired?: boolean } }>('/api/v1/organization', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      const body = req.body ?? {};
      if (typeof body.legalEntityName === 'string' && body.legalEntityName.trim()) localOrg.entityName = body.legalEntityName.trim();
      else if (typeof body.entityName === 'string' && body.entityName.trim()) localOrg.entityName = body.entityName.trim();
      if (typeof body.corporateLei === 'string') localOrg.corporateLei = body.corporateLei.trim();
      if (typeof body.samlIdpEntityId === 'string') localOrg.samlIdpEntityId = body.samlIdpEntityId.trim();
      if (typeof body.samlSsoEnabled === 'boolean') localOrg.samlSsoEnabled = body.samlSsoEnabled;
      if (typeof body.hardwarePasskeyRequired === 'boolean') localOrg.hardwarePasskeyRequired = body.hardwarePasskeyRequired;
      localOrg.updatedAtIso = new Date().toISOString();
      return reply.headers(noStore).send({
        settings: {
          principalAccount: account,
          legalEntityName: localOrg.entityName,
          corporateLei: localOrg.corporateLei,
          jurisdiction: 'Concordium Testnet',
          samlSsoEnabled: localOrg.samlSsoEnabled,
          samlIdpEntityId: localOrg.samlIdpEntityId,
          scimDirectorySync: false,
          hardwarePasskeyRequired: localOrg.hardwarePasskeyRequired,
          dualControlThresholdMinor: 100_000,
          dossierRetentionYears: 10,
          updatedAtIso: localOrg.updatedAtIso,
        },
      });
    });

    app.get('/api/v1/billing', async (_req, reply) => {
      const runs = await listRuns();
      const settledMinor = runs
        .filter((r) => r.state === 'released')
        .reduce((s, r) => s + Number(r.amountMinor || '0'), 0);
      return reply.headers(noStore).send({
        plan: {
          tierId: 'testnet-pilot',
          name: 'Testnet Pilot',
          monthlyBaseMinor: 0,
          takeRateBps: 0,
          includedSponsoredGasTx: 1000,
          maxSubAgents: 16,
          dossierRetentionYears: 10,
        },
        currentPeriod: {
          periodLabel: 'Concordium Testnet (No Fee)',
          settledVolumeMinor: settledMinor,
          meteredFeeMinor: 0,
          sponsoredTransactionsCount: runs.length,
          userGasPaidEurMinor: 0,
        },
        invoices: [],
      });
    });

    app.get('/api/v1/developers/keys', async (_req, reply) => reply.headers(noStore).send({ keys: localKeys }));
    app.post<{ Body: { name?: string; label?: string; environment?: 'live' | 'test'; scopes?: string[] } }>('/api/v1/developers/keys', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      const name = (req.body?.name ?? req.body?.label ?? '').trim();
      if (!name) throw new ClearanceError('INVALID_PORTAL_INPUT', 'API key name is required', 400);
      const secretKey = `clr_test_${randomBytes(24).toString('hex')}`;
      const key = {
        keyId: randomUUID(),
        principalAccount: account,
        name,
        prefix: secretKey.slice(0, 16),
        environment: req.body?.environment ?? 'test',
        scopes: req.body?.scopes ?? ['read'],
        status: 'Active' as const,
        lastUsedIso: null,
        createdAtIso: new Date().toISOString(),
      };
      localKeys.unshift(key);
      return reply.status(201).headers(noStore).send({ key, secretKey });
    });
    app.post<{ Params: { keyId: string } }>('/api/v1/developers/keys/:keyId/revoke', async (req, reply) => {
      const found = localKeys.find((k) => k.keyId === req.params.keyId);
      if (!found) throw new ClearanceError('API_KEY_NOT_FOUND', 'API key not found', 404);
      found.status = 'Revoked';
      return reply.headers(noStore).send({ key: found });
    });

    app.get('/api/v1/developers/logs', async (_req, reply) => reply.headers(noStore).send({ logs: [] }));
    app.get('/api/v1/developers/webhooks', async (_req, reply) => reply.headers(noStore).send({ endpoints: [], outbox: [] }));
    app.get('/api/v1/webhooks/outbox', async (_req, reply) => reply.headers(noStore).send({ outbox: [], deliveredCount: 0 }));

    app.get('/api/v1/support/cases', async (_req, reply) => reply.headers(noStore).send({ cases: localCases }));
    app.post<{ Body: { subject?: string; description?: string; category?: string; severity?: string; requesterEmail?: string; diagnosticRef?: string } }>('/api/v1/support/cases', async (req, reply) => {
      const account = (await resolveBearerAccount(req.headers.authorization)) ?? buyerAccount;
      const subject = (req.body?.subject ?? '').trim();
      const description = (req.body?.description ?? '').trim();
      if (!subject || !description) throw new ClearanceError('INVALID_PORTAL_INPUT', 'Subject and description are required', 400);
      const supportCase = {
        caseId: `CASE-${randomBytes(3).toString('hex').toUpperCase()}`,
        principalAccount: account,
        severity: req.body?.severity ?? 'P3',
        category: req.body?.category ?? 'Escrow SLA',
        subject,
        description,
        requesterEmail: req.body?.requesterEmail ?? '',
        diagnosticRef: req.body?.diagnosticRef ?? '',
        status: 'Open' as const,
        slaTargetMinutes: 240,
        createdAtIso: new Date().toISOString(),
      };
      localCases.unshift(supportCase);
      return reply.status(201).headers(noStore).send({ supportCase });
    });

    app.post('/api/v1/compliance/export', async (_req, reply) => {
      const { bundle, pdf } = await buildHostedDossier();
      return reply.headers(noStore).send({
        bundle,
        pdfBase64: pdf.toString('base64'),
        pdfByteLength: pdf.byteLength,
      });
    });

    app.get('/api/v1/compliance/export.pdf', async (_req, reply) => {
      const { pdf } = await buildHostedDossier();
      return reply
        .headers(noStore)
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', 'attachment; filename="clearance-article12-dossier.pdf"')
        .send(pdf);
    });

    app.post('/api/v1/compliance/verify', async (req, reply) => {
      return reply.headers(noStore).send(verifySignedDossier(req.body as SignedArticle12Dossier));
    });
  }
}
