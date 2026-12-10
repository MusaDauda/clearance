import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import {
  ClearanceError,
  DossierExporter,
  REGULATORY_CITATIONS,
  type Article12Dossier,
  type ConcordiumLiveBridge,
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
    scenarios?: Array<{
      label: string;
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
  state: 'pending_approval' | 'released' | 'refunded' | 'blocked';
  details: Record<string, unknown>;
  createdAtIso: string;
}

export interface HostedAgentsConfig {
  databaseUrl?: string;
  operatorAccount?: string;
  operatorSigningKeyHex?: string;
  sellerAccount?: string;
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

  // In-memory fallback only when DATABASE_URL is unset (unit tests).
  const memRevoked = new Map<string, { revoked: boolean; reason: string | null }>();
  const memRuns: HostedRunRecord[] = [];

  async function isRevoked(alias: AgentAlias): Promise<{ revoked: boolean; reason: string | null }> {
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
       WHERE created_at > NOW() - INTERVAL '1 hour' AND state IN ('released', 'refunded')`,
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

  async function listRuns(): Promise<HostedRunRecord[]> {
    if (!pool) return memRuns.slice(0, 25);
    const { rows } = await pool.query<{
      run_id: string;
      action: string;
      agent_alias: string;
      order_id: string | null;
      amount_minor: string | null;
      state: HostedRunRecord['state'];
      details: Record<string, unknown>;
      created_at: Date;
    }>(`SELECT * FROM cl_live.hosted_agent_runs ORDER BY created_at DESC LIMIT 25`);
    return rows.map((r) => ({
      runId: r.run_id,
      action: r.action,
      agentAlias: r.agent_alias,
      orderId: r.order_id ?? '',
      amountMinor: r.amount_minor ?? '0',
      state: r.state,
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

  const hostedExecutionEnabled = Boolean(
    cfg.operatorAccount &&
      cfg.operatorSigningKeyHex &&
      cfg.sellerAccount &&
      cfg.sellerSigningKeyHex &&
      cfg.contracts.escrowModuleReference &&
      cfg.contracts.swarmModuleReference,
  );

  const noStore = { 'Cache-Control': 'no-store' };

  app.get('/api/v1/hosted/overview', async (_req, reply) => {
    const [snapshot, baseAuth, solAuth, dbRuns] = await Promise.all([
      liveChain.getConsensusSnapshot(),
      isRevoked('base-settlement-demo'),
      isRevoked('solana-settlement-demo'),
      listRuns(),
    ]);

    let buyerTeurqMinor: string | null = null;
    let sellerTeurqMinor: string | null = null;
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

    const manifestReceipts = (manifest.verifiedSettlementSmoke?.scenarios ?? []).map((s) => ({
      label: s.label,
      agentAlias: s.agentAlias ?? (s.label.includes('solana') ? 'solana-settlement-demo' : 'base-settlement-demo'),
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
      dossierSignerEnabled: Boolean(cfg.dossierSigningKeyPem),
      buyerAccount,
      sellerAccount,
      sellerBadgeId,
      balances: {
        buyerTeurqMinor,
        sellerTeurqMinor,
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
      ],
      runs: dbRuns,
      verifiedManifestReceipts: manifestReceipts,
    });
  });

  app.post('/api/v1/hosted/orders/under-cap', async (_req, reply) => {
    const alias: AgentAlias = 'base-settlement-demo';
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const signers = requireSigners();
    await enforceHourlyQuota();

    const orderId = randomBytes(6).readUIntBE(0, 6).toString();
    const amountMinor = '90000';
    const domainHash = sha256Bytes(DOMAIN);
    const schemaHash = sha256Bytes(SCHEMA_JSON);
    const expiresAt = new Date(Date.now() + 28_000).toISOString();

    const lock = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'lock_escrow',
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
        sla_duration_secs: 240n,
        tx_expiry_timestamp: expiresAt,
      },
    });

    const delivery = Buffer.from(JSON.stringify({ telemetry: `Clearance live order ${orderId}` }));
    const commit = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'commit_delivery',
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: sha256Bytes(delivery),
      },
    });

    const release = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'reveal_delivery',
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: { None: [] },
        payload_preimage_bytes: [...delivery],
        schema_hash: schemaHash,
      },
    });

    const run: HostedRunRecord = {
      runId: randomUUID(),
      action: 'base-under-cap',
      agentAlias: alias,
      orderId,
      amountMinor,
      state: 'released',
      details: {
        sellerAccount: signers.sellerAccount,
        sellerBadgeId,
        lockTxHash: lock.txHash,
        commitTxHash: commit.txHash,
        releaseTxHash: release.txHash,
        ccdscanUrl: release.ccdscanUrl,
      },
      createdAtIso: new Date().toISOString(),
    };
    await saveRun(run);
    return reply.headers(noStore).send({ run });
  });

  app.post('/api/v1/hosted/orders/over-cap', async (_req, reply) => {
    const alias: AgentAlias = 'solana-settlement-demo';
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const orderId = randomBytes(6).readUIntBE(0, 6).toString();
    const amountMinor = '150000';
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
        holdReason: 'Amount 0.15 tEURQ exceeds 0.10 tEURQ per-transaction cap',
      },
      createdAtIso: new Date().toISOString(),
    };
    await saveRun(run);
    return reply.status(202).headers(noStore).send({ run });
  });

  app.post<{ Params: { orderId: string } }>('/api/v1/hosted/orders/:orderId/approve', async (req, reply) => {
    const orderId = req.params.orderId;
    if (!/^[0-9]{1,18}$/.test(orderId)) {
      throw new ClearanceError('INVALID_ORDER_ID', 'Expected numeric hosted order ID', 400);
    }
    const runs = await listRuns();
    const pending = runs.find((r) => r.orderId === orderId && r.state === 'pending_approval');
    if (!pending) {
      throw new ClearanceError('HOSTED_ORDER_NOT_FOUND', 'No pending hosted order found for this ID', 404);
    }
    const alias = pending.agentAlias as AgentAlias;
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const signers = requireSigners();
    await enforceHourlyQuota();

    const domainHash = sha256Bytes(DOMAIN);
    const schemaHash = sha256Bytes(SCHEMA_JSON);
    const approvalExpiry = new Date(Date.now() + 86_400_000).toISOString();

    const approval = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.swarm,
      moduleReference: signers.swarmModuleRef,
      contractName: 'clearance_swarm_registry',
      entrypoint: 'approve_high_value_order',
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

    const lock = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'lock_escrow',
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: {
        order_id: BigInt(orderId),
        sub_agent_key: [...Buffer.from(catalog[alias].publicKeyHex, 'hex')],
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
    const commit = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'commit_delivery',
      senderAccount: signers.sellerAccount,
      senderSigningKeyHex: signers.sellerKey,
      payload: {
        order_id: BigInt(orderId),
        committed_payload_sha256: sha256Bytes(delivery),
      },
    });

    const release = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'reveal_delivery',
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
      approvalTxHash: approval.txHash,
      lockTxHash: lock.txHash,
      commitTxHash: commit.txHash,
      releaseTxHash: release.txHash,
      ccdscanUrl: release.ccdscanUrl,
    };
    await updateRunByOrder(orderId, 'released', details);
    return reply.headers(noStore).send({
      run: { ...pending, state: 'released', details: { ...pending.details, ...details } },
    });
  });

  app.post('/api/v1/hosted/orders/timeout-refund', async (_req, reply) => {
    const alias: AgentAlias = 'base-settlement-demo';
    const auth = await isRevoked(alias);
    if (auth.revoked) {
      throw new ClearanceError('AGENT_REVOKED', `Agent ${alias} spending authority is revoked`, 403);
    }
    const signers = requireSigners();
    await enforceHourlyQuota();

    const orderId = randomBytes(6).readUIntBE(0, 6).toString();
    const amountMinor = '75000';
    const domainHash = sha256Bytes(DOMAIN);
    const schemaHash = sha256Bytes(SCHEMA_JSON);
    const slaSeconds = 10;

    const lock = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'lock_escrow',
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
        sla_duration_secs: BigInt(slaSeconds),
        tx_expiry_timestamp: new Date(Date.now() + 28_000).toISOString(),
      },
    });

    const deadlineMs = Date.parse(lock.blockTime) + (slaSeconds + 2) * 1000;
    while (Date.now() < deadlineMs) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }

    const refund = await liveChain.submitPinnedContractUpdate({
      contractIndex: cfg.contracts.escrow,
      moduleReference: signers.escrowModuleRef,
      contractName: 'clearance_escrow',
      entrypoint: 'claim_timeout_refund',
      senderAccount: signers.buyerAccount,
      senderSigningKeyHex: signers.buyerKey,
      payload: { order_id: BigInt(orderId) },
    });

    const run: HostedRunRecord = {
      runId: randomUUID(),
      action: 'base-timeout-refund',
      agentAlias: alias,
      orderId,
      amountMinor,
      state: 'refunded',
      details: {
        sellerAccount: signers.sellerAccount,
        sellerBadgeId,
        lockTxHash: lock.txHash,
        refundTxHash: refund.txHash,
        ccdscanUrl: refund.ccdscanUrl,
      },
      createdAtIso: new Date().toISOString(),
    };
    await saveRun(run);
    return reply.headers(noStore).send({ run });
  });

  app.post<{ Params: { alias: string }; Body: { reason?: string } }>('/api/v1/hosted/agents/:alias/revoke', async (req, reply) => {
    const alias = req.params.alias as AgentAlias;
    if (!Object.hasOwn(catalog, alias)) {
      throw new ClearanceError('AGENT_NOT_FOUND', 'Unknown hosted agent alias', 404);
    }
    const reason = req.body?.reason?.trim() || 'Revoked by operator from live console';
    await setRevoked(alias, true, reason);
    return reply.headers(noStore).send({ alias, revoked: true, reason });
  });

  app.post<{ Params: { alias: string } }>('/api/v1/hosted/agents/:alias/restore', async (req, reply) => {
    const alias = req.params.alias as AgentAlias;
    if (!Object.hasOwn(catalog, alias)) {
      throw new ClearanceError('AGENT_NOT_FOUND', 'Unknown hosted agent alias', 404);
    }
    await setRevoked(alias, false, null);
    return reply.headers(noStore).send({ alias, revoked: false, reason: null });
  });

  app.post('/api/v1/hosted/dossier/export', async (_req, reply) => {
    if (!cfg.dossierSigningKeyPem) {
      throw new ClearanceError('DOSSIER_SIGNER_UNCONFIGURED', 'Compliance dossier signing key is not configured', 503);
    }
    const privateKey = createPrivateKey(cfg.dossierSigningKeyPem);
    const spkiDer = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    const exporter = new DossierExporter(cfg.dossierSigningKeyPem, spkiDer.subarray(spkiDer.length - 32).toString('hex'));

    const runs = (await listRuns()).filter((r) => r.state === 'released' || r.state === 'refunded');
    const manifestRuns = manifest.verifiedSettlementSmoke?.scenarios ?? [];

    const auditRows = runs.length > 0
      ? runs.map((r) => ({
          orderId: Number(r.orderId || 0),
          escrowReceiptId: Number(r.orderId || 0),
          settlementRail: 'cis2_teurq_escrow' as const,
          amountMinor: Number(r.amountMinor || 0),
          expectedSchemaHash: createHash('sha256').update(SCHEMA_JSON).digest('hex'),
          revealedPayloadSha256: String(r.details.releaseTxHash ?? r.details.refundTxHash ?? 'UNAVAILABLE'),
          outcome: r.state === 'released' ? ('RELEASED' as const) : ('REFUNDED_TIMEOUT' as const),
          settlementTxHash: String(r.details.releaseTxHash ?? r.details.refundTxHash ?? r.details.lockTxHash ?? ''),
        }))
      : manifestRuns.map((m) => ({
          orderId: Number(m.orderId),
          escrowReceiptId: Number(m.orderId),
          settlementRail: 'cis2_teurq_escrow' as const,
          amountMinor: Number(m.amountMinor),
          expectedSchemaHash: createHash('sha256').update(SCHEMA_JSON).digest('hex'),
          revealedPayloadSha256: m.terminalTxHash,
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
    return reply.headers(noStore).send({
      bundle,
      pdfBase64: pdf.toString('base64'),
      pdfByteLength: pdf.byteLength,
    });
  });
}
