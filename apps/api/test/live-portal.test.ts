import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, type ConcordiumLiveBridge } from '@clearance/sdk';
import type {
  LiveApiKeyRecord,
  LiveOrganizationRecord,
  LivePortalStore,
  LiveSupportCaseRecord,
  LiveWebhookOutboxRecord,
} from '../src/db/live-portal.js';
import { registerLivePortalRoutes } from '../src/routes/live-portal.js';

const principalA = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const principalB = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';
const testnetGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

let app: ReturnType<typeof Fastify> | null = null;

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

function createMemoryPortalStore() {
  const orgs = new Map<string, LiveOrganizationRecord>();
  const cases: LiveSupportCaseRecord[] = [];
  const keys: LiveApiKeyRecord[] = [];
  const webhooks: LiveWebhookOutboxRecord[] = [];

  return {
    async getOrInitOrg(principal: string) {
      let org = orgs.get(principal);
      if (!org) {
        org = {
          principal_account: principal,
          entity_name: '',
          corporate_lei: '',
          support_email: '',
          created_at: new Date(),
          updated_at: new Date(),
        };
        orgs.set(principal, org);
      }
      return org;
    },
    async updateOrg(principal: string, patch: Partial<{ entityName: string; corporateLei: string; supportEmail: string }>) {
      const cur = await this.getOrInitOrg(principal);
      const next: LiveOrganizationRecord = {
        ...cur,
        entity_name: patch.entityName ?? cur.entity_name,
        corporate_lei: patch.corporateLei ?? cur.corporate_lei,
        support_email: patch.supportEmail ?? cur.support_email,
        updated_at: new Date(),
      };
      orgs.set(principal, next);
      return next;
    },
    async listSupportCases(principal: string) {
      return cases.filter((c) => c.principal_account === principal);
    },
    async createSupportCase(principal: string, input: { subject: string; category: string; severity: 'low' | 'medium' | 'high' | 'critical'; description: string }) {
      const rec: LiveSupportCaseRecord = {
        case_id: randomUUID(),
        principal_account: principal,
        subject: input.subject,
        category: input.category,
        severity: input.severity,
        description: input.description,
        status: 'open',
        created_at: new Date(),
        updated_at: new Date(),
      };
      cases.push(rec);
      return rec;
    },
    async listApiKeys(principal: string) {
      return keys.filter((k) => k.principal_account === principal);
    },
    async createApiKey(principal: string, input: { label: string; scopes: string[] }) {
      const rawSecret = `clr_live_${createHash('sha256').update(randomUUID()).digest('hex').slice(0, 48)}`;
      const record: LiveApiKeyRecord = {
        key_id: randomUUID(),
        principal_account: principal,
        label: input.label,
        key_prefix: rawSecret.slice(0, 16),
        scopes: input.scopes,
        revoked_at: null,
        created_at: new Date(),
      };
      keys.push(record);
      return { record, rawSecret };
    },
    async revokeApiKey(principal: string, keyId: string) {
      const key = keys.find((k) => k.principal_account === principal && k.key_id === keyId);
      if (!key) throw new ClearanceError('API_KEY_NOT_FOUND', 'API key not found', 404);
      key.revoked_at = key.revoked_at ?? new Date();
      return key;
    },
    async listWebhooks(principal: string) {
      return webhooks.filter((w) => w.principal_account === principal);
    },
    async getWebhook(principal: string, outboxId: string) {
      return webhooks.find((w) => w.principal_account === principal && w.outbox_id === outboxId) ?? null;
    },
    async enqueueWebhook(principal: string, input: { eventType: string; targetUrl: string; payload: Record<string, unknown> }) {
      const rec: LiveWebhookOutboxRecord = {
        outbox_id: randomUUID(),
        principal_account: principal,
        event_type: input.eventType,
        target_url: input.targetUrl,
        payload: input.payload,
        attempt_count: 0,
        last_status: null,
        last_error: null,
        state: 'pending',
        created_at: new Date(),
        updated_at: new Date(),
      };
      webhooks.push(rec);
      return rec;
    },
    async recordWebhookAttempt(principal: string, outboxId: string, result: { ok: boolean; statusCode: number | null; error: string | null }) {
      const rec = webhooks.find((w) => w.principal_account === principal && w.outbox_id === outboxId);
      if (!rec) throw new ClearanceError('WEBHOOK_NOT_FOUND', 'Webhook outbox item not found', 404);
      rec.attempt_count += 1;
      rec.last_status = result.statusCode;
      rec.last_error = result.error;
      rec.state = result.ok ? 'delivered' : 'failed';
      rec.updated_at = new Date();
      return rec;
    },
  } as unknown as LivePortalStore;
}

describe('live operational portal routes', () => {
  it('manages org, support cases, hashed API keys, webhook outbox replay, billing, and live status with principal isolation', async () => {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });

    const store = createMemoryPortalStore();
    const liveChain = {
      getConsensusSnapshot: vi.fn().mockResolvedValue({
        live: true,
        network: 'testnet',
        grpcEndpoint: 'grpc.testnet.concordium.com:20000',
        protocolVersion: '10',
        genesisBlock: testnetGenesis,
        lastFinalizedBlock: 'aa'.repeat(32),
        lastFinalizedBlockHeight: 998877,
        bestBlock: 'bb'.repeat(32),
        pltTokens: ['EURQ'],
        fetchedAtIso: new Date().toISOString(),
      }),
    } as unknown as ConcordiumLiveBridge;

    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 202 } as Response) as unknown as typeof fetch;

    registerLivePortalRoutes(
      app,
      store,
      liveChain,
      async (req) => (req.headers['x-test-principal'] as string) || principalA,
      {
        pingDatabase: async () => undefined,
        signers: { refundRelayer: false, dossierSigner: true },
        contracts: { escrow: '13378,0', teurq: '13358,0' },
      },
      mockFetch,
    );

    // 1. Empty org -> update org -> invalid LEI rejected
    const emptyOrg = await app.inject({ method: 'GET', url: '/api/v1/organization' });
    expect(emptyOrg.statusCode).toBe(200);
    expect(emptyOrg.json().organization.entityName).toBe('');

    const badLei = await app.inject({
      method: 'PATCH',
      url: '/api/v1/organization',
      payload: { corporateLei: 'BAD-LEI' },
    });
    expect(badLei.statusCode).toBe(400);
    expect(badLei.json().code).toBe('INVALID_LEI');

    const okOrg = await app.inject({
      method: 'PATCH',
      url: '/api/v1/organization',
      payload: { entityName: 'Nordic Clearing AB', corporateLei: '529900T8BM49AURSDO55', supportEmail: 'ops@example.com' },
    });
    expect(okOrg.statusCode).toBe(200);
    expect(okOrg.json().organization.corporateLei).toBe('529900T8BM49AURSDO55');

    // 2. API keys: secret shown once, never in GET, revocable
    const keyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/developers/keys',
      payload: { label: 'CI runner', scopes: ['read', 'webhooks'] },
    });
    expect(keyRes.statusCode).toBe(201);
    expect(keyRes.json().secret).toMatch(/^clr_live_/);
    const keyId = keyRes.json().key.keyId;

    const listedKeys = await app.inject({ method: 'GET', url: '/api/v1/developers/keys' });
    expect(listedKeys.json().keys).toHaveLength(1);
    expect(listedKeys.json().keys[0].secret).toBeUndefined();

    const revoked = await app.inject({ method: 'POST', url: `/api/v1/developers/keys/${keyId}/revoke` });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().key.status).toBe('Revoked');

    // 3. Webhooks: rejects private/localhost URLs, delivers and replays with same outboxId
    const badHook = await app.inject({
      method: 'POST',
      url: '/api/v1/developers/webhooks',
      payload: { targetUrl: 'http://127.0.0.1:8080/hook' },
    });
    expect(badHook.statusCode).toBe(400);
    expect(badHook.json().code).toBe('INVALID_WEBHOOK_URL');

    const hookRes = await app.inject({
      method: 'POST',
      url: '/api/v1/developers/webhooks',
      payload: { targetUrl: 'https://hooks.example.com/clearance', eventType: 'escrow.released' },
    });
    expect(hookRes.statusCode).toBe(201);
    const outboxId = hookRes.json().delivery.outboxId;
    expect(hookRes.json().delivery.attemptCount).toBe(1);
    expect(hookRes.json().delivery.state).toBe('delivered');

    const replayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/developers/webhooks/${outboxId}/replay`,
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().delivery.outboxId).toBe(outboxId);
    expect(replayRes.json().delivery.attemptCount).toBe(2);

    // 4. Support cases & cross-principal isolation
    const caseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/support/cases',
      payload: { subject: 'Settlement delay', severity: 'high', description: 'Check order 101' },
    });
    expect(caseRes.statusCode).toBe(201);

    const principalBCases = await app.inject({
      method: 'GET',
      url: '/api/v1/support/cases',
      headers: { 'x-test-principal': principalB },
    });
    expect(principalBCases.json().cases).toHaveLength(0);

    // 5. Billing (real counts, zero fabricated invoices) and live Status
    const billing = await app.inject({ method: 'GET', url: '/api/v1/billing' });
    expect(billing.statusCode).toBe(200);
    expect(billing.json().invoices).toEqual([]);
    expect(billing.json().usage).toEqual({ activeApiKeys: 0, webhookDeliveries: 2, openSupportCases: 1 });

    const status = await app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json().components).toEqual({
      concordiumNode: 'operational',
      database: 'operational',
      refundRelayer: 'not_configured',
      dossierSigner: 'configured',
    });
    expect(status.json().chain.lastFinalizedBlockHeight).toBe(998877);
  });
});
