import { lookup } from 'node:dns/promises';
import { request as requestHttps } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ClearanceError, type ConcordiumLiveBridge, type TestnetTeurqDeployment } from '@clearance/sdk';
import type { LiveCheckoutStore } from '../db/live-checkout.js';
import type { LiveEscrowOrderStore } from '../db/live-escrow-orders.js';
import type {
  LiveApiKeyRecord,
  LiveOrganizationRecord,
  LivePortalStore,
  LiveSupportCaseRecord,
  LiveWebhookOutboxRecord,
} from '../db/live-portal.js';

const testnetGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const severities = ['low', 'medium', 'high', 'critical'] as const;
const scopes = ['read', 'write', 'webhooks'] as const;

export interface LivePortalStatusSources {
  pingDatabase: () => Promise<void>;
  signers: { refundRelayer: boolean; dossierSigner: boolean };
  contracts: Record<string, string | null>;
  telemetry?: {
    checkoutStore: LiveCheckoutStore;
    escrowOrders: LiveEscrowOrderStore | null;
    tokenDeployment: () => TestnetTeurqDeployment;
  };
}

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

const serializeOrg = (org: LiveOrganizationRecord) => ({
  principalAccount: org.principal_account,
  entityName: org.entity_name,
  corporateLei: org.corporate_lei,
  supportEmail: org.support_email,
  createdAtIso: iso(org.created_at),
  updatedAtIso: iso(org.updated_at),
});

const serializeCase = (item: LiveSupportCaseRecord) => ({
  caseId: item.case_id,
  subject: item.subject,
  category: item.category,
  severity: item.severity,
  description: item.description,
  status: item.status,
  createdAtIso: iso(item.created_at),
  updatedAtIso: iso(item.updated_at),
});

const serializeKey = (key: LiveApiKeyRecord) => ({
  keyId: key.key_id,
  label: key.label,
  keyPrefix: key.key_prefix,
  scopes: key.scopes,
  status: key.revoked_at ? 'Revoked' : 'Active',
  revokedAtIso: iso(key.revoked_at),
  createdAtIso: iso(key.created_at),
});

const serializeWebhook = (item: LiveWebhookOutboxRecord) => ({
  outboxId: item.outbox_id,
  eventType: item.event_type,
  targetUrl: item.target_url,
  payload: item.payload,
  attemptCount: item.attempt_count,
  lastStatus: item.last_status,
  lastError: item.last_error,
  state: item.state,
  createdAtIso: iso(item.created_at),
  updatedAtIso: iso(item.updated_at),
});

function text(value: unknown, field: string, max: number, required = true): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new ClearanceError('INVALID_PORTAL_INPUT', `${field} must be a non-empty string of at most ${max} characters`, 400);
  }
  return value.trim();
}

// Deliveries go to public HTTPS endpoints only, never to the host network.
export function checkWebhookTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClearanceError('INVALID_WEBHOOK_URL', 'Expected an absolute webhook URL', 400);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.internal') || (isIP(host) !== 0 && !publicAddress(host))) {
    throw new ClearanceError('INVALID_WEBHOOK_URL', 'Webhooks must target a public HTTPS endpoint', 400);
  }
  return url;
}

const privateNetworks = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) privateNetworks.addSubnet(address, prefix, 'ipv4');

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !privateNetworks.check(address, 'ipv4');
  // Global unicast addresses currently use 2000::/3.
  return isIP(address) === 6 && /^[23]/.test(address);
}

async function deliverPublicWebhook(url: URL, headers: Record<string, string>, body: string) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const resolved = family ? [{ address: host, family }] : await lookup(host, { all: true });
  if (resolved.length === 0 || resolved.some(({ address }) => !publicAddress(address))) {
    throw new ClearanceError('INVALID_WEBHOOK_URL', 'Webhook DNS resolved to a non-public address', 400);
  }
  // Connect to the exact address we checked and preserve hostname-based TLS validation.
  const selected = resolved[0]!;
  return new Promise<number>((resolve, reject) => {
    const req = requestHttps({
      hostname: selected.address,
      port: url.port || 443,
      path: url.pathname + url.search,
      servername: family ? undefined : host,
      method: 'POST',
      headers: { ...headers, Host: url.host },
      signal: AbortSignal.timeout(5_000),
    }, (response) => {
      resolve(response.statusCode ?? 502);
      response.destroy();
    });
    req.once('error', reject);
    req.end(body);
  });
}

async function deliver(item: LiveWebhookOutboxRecord, fetchImpl?: typeof fetch) {
  try {
    const target = checkWebhookTarget(item.target_url);
    const headers = {
      'Content-Type': 'application/json',
      'Clearance-Event-Id': item.outbox_id,
      'Clearance-Event-Type': item.event_type,
    };
    const body = JSON.stringify({ id: item.outbox_id, type: item.event_type, createdAt: iso(item.created_at), data: item.payload });
    const statusCode = fetchImpl
      ? (await fetchImpl(target, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5_000), headers, body })).status
      : await deliverPublicWebhook(target, headers, body);
    const ok = statusCode >= 200 && statusCode < 300;
    return { ok, statusCode, error: ok ? null : `HTTP ${statusCode}` };
  } catch (error) {
    return { ok: false, statusCode: null, error: error instanceof Error ? error.message.slice(0, 200) : 'Delivery failed' };
  }
}

export function registerLivePortalRoutes(
  app: FastifyInstance,
  store: LivePortalStore,
  liveChain: ConcordiumLiveBridge,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
  status: LivePortalStatusSources,
  fetchImpl?: typeof fetch,
) {
  const noStore = { 'Cache-Control': 'no-store' };

  app.get('/api/v1/organization', async (req, reply) => {
    const account = await authenticatedAccount(req);
    return reply.headers(noStore).send({ organization: serializeOrg(await store.getOrInitOrg(account)) });
  });

  app.patch<{ Body: { entityName?: unknown; corporateLei?: unknown; supportEmail?: unknown } }>(
    '/api/v1/organization', { bodyLimit: 4096 }, async (req, reply) => {
      const account = await authenticatedAccount(req);
      const body = req.body ?? {};
      const corporateLei = text(body.corporateLei, 'corporateLei', 20, false);
      if (corporateLei !== undefined && !/^[A-Z0-9]{18}[0-9]{2}$/.test(corporateLei)) {
        throw new ClearanceError('INVALID_LEI', 'corporateLei must be a 20-character ISO 17442 code', 400);
      }
      const supportEmail = text(body.supportEmail, 'supportEmail', 254, false);
      if (supportEmail !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
        throw new ClearanceError('INVALID_PORTAL_INPUT', 'supportEmail must be an email address', 400);
      }
      const organization = await store.updateOrg(account, {
        entityName: text(body.entityName, 'entityName', 200, false),
        corporateLei,
        supportEmail,
      });
      return reply.headers(noStore).send({ organization: serializeOrg(organization) });
    },
  );

  app.get('/api/v1/support/cases', async (req, reply) => {
    const account = await authenticatedAccount(req);
    return reply.headers(noStore).send({ cases: (await store.listSupportCases(account)).map(serializeCase) });
  });

  app.post<{ Body: { subject?: unknown; category?: unknown; severity?: unknown; description?: unknown } }>(
    '/api/v1/support/cases', { bodyLimit: 16_384 }, async (req, reply) => {
      const account = await authenticatedAccount(req);
      const body = req.body ?? {};
      const severity = body.severity ?? 'medium';
      if (!severities.includes(severity as (typeof severities)[number])) {
        throw new ClearanceError('INVALID_PORTAL_INPUT', 'severity must be low, medium, high or critical', 400);
      }
      const created = await store.createSupportCase(account, {
        subject: text(body.subject, 'subject', 200)!,
        category: text(body.category ?? 'general', 'category', 60)!,
        severity: severity as (typeof severities)[number],
        description: text(body.description, 'description', 8000)!,
      });
      return reply.status(201).headers(noStore).send({ case: serializeCase(created) });
    },
  );

  app.get('/api/v1/developers/keys', async (req, reply) => {
    const account = await authenticatedAccount(req);
    return reply.headers(noStore).send({ keys: (await store.listApiKeys(account)).map(serializeKey) });
  });

  app.post<{ Body: { label?: unknown; scopes?: unknown } }>('/api/v1/developers/keys', { bodyLimit: 2048 }, async (req, reply) => {
    const account = await authenticatedAccount(req);
    const requested = req.body?.scopes ?? ['read'];
    if (!Array.isArray(requested) || requested.length === 0 ||
        !requested.every((scope) => scopes.includes(scope as (typeof scopes)[number]))) {
      throw new ClearanceError('INVALID_PORTAL_INPUT', 'scopes must be a subset of read, write and webhooks', 400);
    }
    const { record, rawSecret } = await store.createApiKey(account, {
      label: text(req.body?.label, 'label', 80)!,
      scopes: [...new Set(requested as string[])],
    });
    return reply.status(201).headers(noStore).send({ key: serializeKey(record), secret: rawSecret });
  });

  app.post<{ Params: { keyId: string } }>('/api/v1/developers/keys/:keyId/revoke', async (req, reply) => {
    const account = await authenticatedAccount(req);
    if (!uuidPattern.test(req.params.keyId)) throw new ClearanceError('INVALID_PORTAL_INPUT', 'Expected an API key ID', 400);
    return reply.headers(noStore).send({ key: serializeKey(await store.revokeApiKey(account, req.params.keyId)) });
  });

  app.get('/api/v1/developers/webhooks', async (req, reply) => {
    const account = await authenticatedAccount(req);
    return reply.headers(noStore).send({ deliveries: (await store.listWebhooks(account)).map(serializeWebhook) });
  });

  app.get('/api/v1/developers/logs', async (req, reply) => {
    await authenticatedAccount(req);
    return reply.headers(noStore).send({ logs: [] });
  });

  app.post<{ Body: { targetUrl?: unknown; eventType?: unknown } }>('/api/v1/developers/webhooks', { bodyLimit: 4096 }, async (req, reply) => {
    const account = await authenticatedAccount(req);
    const targetUrl = checkWebhookTarget(text(req.body?.targetUrl, 'targetUrl', 2048)!).toString();
    const eventType = text(req.body?.eventType ?? 'webhook.test', 'eventType', 80)!;
    const queued = await store.enqueueWebhook(account, {
      eventType, targetUrl, payload: { principalAccount: account, note: 'Endpoint verification event' },
    });
    const delivered = await store.recordWebhookAttempt(account, queued.outbox_id, await deliver(queued, fetchImpl));
    return reply.status(201).headers(noStore).send({ delivery: serializeWebhook(delivered) });
  });

  app.post<{ Params: { outboxId: string } }>('/api/v1/developers/webhooks/:outboxId/replay', async (req, reply) => {
    const account = await authenticatedAccount(req);
    if (!uuidPattern.test(req.params.outboxId)) throw new ClearanceError('INVALID_PORTAL_INPUT', 'Expected an outbox ID', 400);
    const item = await store.getWebhook(account, req.params.outboxId);
    if (!item) throw new ClearanceError('WEBHOOK_NOT_FOUND', 'Webhook outbox item not found', 404);
    const delivered = await store.recordWebhookAttempt(account, item.outbox_id, await deliver(item, fetchImpl));
    return reply.headers(noStore).send({ delivery: serializeWebhook(delivered) });
  });

  app.get('/api/v1/billing', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const [keys, deliveries, cases] = await Promise.all([
      store.listApiKeys(account), store.listWebhooks(account), store.listSupportCases(account),
    ]);
    return reply.headers(noStore).send({
      plan: 'Testnet pilot',
      currency: 'EUR',
      invoices: [],
      usage: {
        activeApiKeys: keys.filter((key) => !key.revoked_at).length,
        webhookDeliveries: deliveries.reduce((total, item) => total + item.attempt_count, 0),
        openSupportCases: cases.filter((item) => item.status !== 'resolved').length,
      },
      note: 'Testnet usage is not billed.',
    });
  });

  app.get('/api/v1/status', async (_req, reply) => {
    const [snapshot, database] = await Promise.all([
      liveChain.getConsensusSnapshot(),
      status.pingDatabase().then(() => 'operational' as const, () => 'unavailable' as const),
    ]);
    const node = !snapshot.live ? 'unavailable' : snapshot.genesisBlock === testnetGenesis ? 'operational' : 'wrong_chain';
    return reply.headers(noStore).send({
      network: 'testnet',
      checkedAtIso: snapshot.fetchedAtIso,
      components: {
        concordiumNode: node,
        database,
        refundRelayer: status.signers.refundRelayer ? 'configured' : 'not_configured',
        dossierSigner: status.signers.dossierSigner ? 'configured' : 'not_configured',
      },
      chain: snapshot.live ? {
        grpcEndpoint: snapshot.grpcEndpoint,
        protocolVersion: snapshot.protocolVersion,
        lastFinalizedBlock: snapshot.lastFinalizedBlock,
        lastFinalizedBlockHeight: snapshot.lastFinalizedBlockHeight,
        bestBlock: snapshot.bestBlock,
        pltTokens: snapshot.pltTokens,
      } : null,
      contracts: status.contracts,
    });
  });

  app.get('/api/v1/telemetry', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const [snapshot, org, policy, orders] = await Promise.all([
      liveChain.getConsensusSnapshot(),
      store.getOrInitOrg(account),
      status.telemetry ? status.telemetry.checkoutStore.getOrInitPolicy(account) : Promise.resolve(null),
      status.telemetry?.escrowOrders ? status.telemetry.escrowOrders.listByPrincipal(account) : Promise.resolve([]),
    ]);

    let teurqBalanceMinor = 0;
    if (status.telemetry) {
      try {
        const bal = await liveChain.getTeurqBalance(status.telemetry.tokenDeployment(), account);
        teurqBalanceMinor = Number(bal.balanceMinor);
      } catch {
        teurqBalanceMinor = 0;
      }
    }

    let lockedEscrowMinor = 0;
    let settledVolumeMinor = 0;
    let refundedVolumeMinor = 0;
    for (const order of orders) {
      const amt = Number(order.amount_minor);
      if (order.state === 'locked' || order.state === 'committed') lockedEscrowMinor += amt;
      else if (order.state === 'released') settledVolumeMinor += amt;
      else if (order.state === 'refunded') refundedVolumeMinor += amt;
    }

    return reply.headers(noStore).send({
      network: 'testnet',
      offlineMode: false,
      finalitySeconds: 2,
      latestBlockHeight: snapshot.lastFinalizedBlockHeight,
      latestBlockHash: snapshot.lastFinalizedBlock,
      resolverMode: 'grpc_direct_fallback',
      mcpFailoverCount: 0,
      grpcEndpoint: snapshot.grpcEndpoint,
      principal: {
        principalAccount: account,
        entityName: org.entity_name || account.slice(0, 10),
        corporateLei: org.corporate_lei || 'UNREGISTERED',
        jurisdiction: '',
        network: 'testnet',
        leiCredentialHash: '',
        badgeId: status.contracts.cis8004 ?? '',
        credentialRegistrationId: '',
        identityProviderIndex: 0,
        teurqBalanceMinor,
        autoSpendCapMinor: Number(policy?.auto_spend_cap_minor ?? 100000),
        dailySwarmCapMinor: Number(policy?.daily_swarm_cap_minor ?? 1000000),
        allowedCountries: policy?.allowed_countries ?? [],
        minimumAgeYears: policy?.minimum_age_years ?? 18,
        swarmEpoch: policy?.kill_switch_epoch ?? 1,
        globalKillSwitch: policy?.paused ?? false,
        lastKillSwitchAtIso: null,
        onboardingCompleted: Boolean(org.entity_name || orders.length > 0),
      },
      principals: [
        {
          principalAccount: account,
          entityName: org.entity_name || account.slice(0, 10),
          corporateLei: org.corporate_lei || 'UNREGISTERED',
          jurisdiction: '',
        },
      ],
      activeSubAgents: 0,
      totalSubAgents: 0,
      maxSubAgents: 25,
      pendingApprovals: 0,
      sponsorTank: {
        sponsorAccount: account,
        remainingCcd: 0,
        capacityCcd: 0,
        maxTxPerHour: 0,
        maxExpirySeconds: 35,
      },
      treasuryMetrics: {
        availableMinor: teurqBalanceMinor,
        lockedEscrowMinor,
        settledVolumeMinor,
        refundedVolumeMinor,
        spentTodayMinor: settledVolumeMinor,
        blockedThreatsCount: 0,
        cashflowSeries: [],
      },
      contracts: {
        cis8: status.contracts.cis8 ?? '',
        cis8004: status.contracts.cis8004 ?? '',
        swarmRegistry: status.contracts.swarmRegistry ?? '',
        cis2Teurq: status.contracts.teurq ?? '',
        escrow: status.contracts.escrow ?? '',
        reputation: status.contracts.reputation ?? '',
      },
    });
  });
}
