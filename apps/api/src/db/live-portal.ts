import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ClearanceError } from '@clearance/sdk';
import { Pool, type PoolClient } from 'pg';

export interface LiveOrganizationRecord {
  principal_account: string;
  entity_name: string;
  corporate_lei: string;
  support_email: string;
  created_at: Date;
  updated_at: Date;
}

export interface LiveApiKeyRecord {
  key_id: string;
  principal_account: string;
  label: string;
  key_prefix: string;
  scopes: string[];
  revoked_at: Date | null;
  created_at: Date;
}

export interface LiveWebhookOutboxRecord {
  outbox_id: string;
  principal_account: string;
  event_type: string;
  target_url: string;
  payload: Record<string, unknown>;
  attempt_count: number;
  last_status: number | null;
  last_error: string | null;
  state: 'pending' | 'delivered' | 'failed';
  created_at: Date;
  updated_at: Date;
}

export interface LiveSupportCaseRecord {
  case_id: string;
  principal_account: string;
  subject: string;
  category: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  status: 'open' | 'in_progress' | 'resolved';
  created_at: Date;
  updated_at: Date;
}

export class LivePortalStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async getOrInitOrg(principal: string): Promise<LiveOrganizationRecord> {
    return this.withPrincipal(principal, async (client) => {
      await client.query(
        `INSERT INTO cl_live.organizations (principal_account) VALUES ($1) ON CONFLICT (principal_account) DO NOTHING`,
        [principal],
      );
      const { rows: [row] } = await client.query<LiveOrganizationRecord>(
        `SELECT * FROM cl_live.organizations WHERE principal_account = $1`,
        [principal],
      );
      return row!;
    });
  }

  async updateOrg(
    principal: string,
    patch: Partial<{ entityName: string; corporateLei: string; supportEmail: string }>,
  ): Promise<LiveOrganizationRecord> {
    await this.getOrInitOrg(principal);
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveOrganizationRecord>(
        `UPDATE cl_live.organizations
         SET entity_name = COALESCE($2, entity_name),
             corporate_lei = COALESCE($3, corporate_lei),
             support_email = COALESCE($4, support_email),
             updated_at = NOW()
         WHERE principal_account = $1
         RETURNING *`,
        [principal, patch.entityName ?? null, patch.corporateLei ?? null, patch.supportEmail ?? null],
      );
      return row!;
    });
  }

  async listSupportCases(principal: string): Promise<LiveSupportCaseRecord[]> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<LiveSupportCaseRecord>(
        `SELECT * FROM cl_live.support_cases WHERE principal_account = $1 ORDER BY created_at DESC`,
        [principal],
      );
      return rows;
    });
  }

  async createSupportCase(
    principal: string,
    input: { subject: string; category: string; severity: 'low' | 'medium' | 'high' | 'critical'; description: string },
  ): Promise<LiveSupportCaseRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveSupportCaseRecord>(
        `INSERT INTO cl_live.support_cases (case_id, principal_account, subject, category, severity, description)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [randomUUID(), principal, input.subject, input.category, input.severity, input.description],
      );
      return row!;
    });
  }

  async listApiKeys(principal: string): Promise<LiveApiKeyRecord[]> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<LiveApiKeyRecord>(
        `SELECT key_id, principal_account, label, key_prefix, scopes, revoked_at, created_at
         FROM cl_live.api_keys WHERE principal_account = $1 ORDER BY created_at DESC`,
        [principal],
      );
      return rows;
    });
  }

  async createApiKey(
    principal: string,
    input: { label: string; scopes: string[] },
  ): Promise<{ record: LiveApiKeyRecord; rawSecret: string }> {
    const rawSecret = `clr_live_${randomBytes(24).toString('hex')}`;
    const keyPrefix = rawSecret.slice(0, 16);
    const keySha256 = createHash('sha256').update(rawSecret).digest('hex');

    const record = await this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveApiKeyRecord>(
        `INSERT INTO cl_live.api_keys (key_id, principal_account, label, key_prefix, key_sha256, scopes)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING key_id, principal_account, label, key_prefix, scopes, revoked_at, created_at`,
        [randomUUID(), principal, input.label, keyPrefix, keySha256, input.scopes],
      );
      return row!;
    });
    return { record, rawSecret };
  }

  async revokeApiKey(principal: string, keyId: string): Promise<LiveApiKeyRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveApiKeyRecord>(
        `UPDATE cl_live.api_keys
         SET revoked_at = COALESCE(revoked_at, NOW())
         WHERE principal_account = $1 AND key_id = $2
         RETURNING key_id, principal_account, label, key_prefix, scopes, revoked_at, created_at`,
        [principal, keyId],
      );
      if (!row) throw new ClearanceError('API_KEY_NOT_FOUND', 'API key not found', 404);
      return row;
    });
  }

  async listWebhooks(principal: string): Promise<LiveWebhookOutboxRecord[]> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<LiveWebhookOutboxRecord>(
        `SELECT * FROM cl_live.webhook_outbox WHERE principal_account = $1 ORDER BY created_at DESC`,
        [principal],
      );
      return rows;
    });
  }

  async getWebhook(principal: string, outboxId: string): Promise<LiveWebhookOutboxRecord | null> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveWebhookOutboxRecord>(
        `SELECT * FROM cl_live.webhook_outbox WHERE principal_account = $1 AND outbox_id = $2`,
        [principal, outboxId],
      );
      return row ?? null;
    });
  }

  async enqueueWebhook(
    principal: string,
    input: { eventType: string; targetUrl: string; payload: Record<string, unknown> },
  ): Promise<LiveWebhookOutboxRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveWebhookOutboxRecord>(
        `INSERT INTO cl_live.webhook_outbox (outbox_id, principal_account, event_type, target_url, payload)
         VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *`,
        [randomUUID(), principal, input.eventType, input.targetUrl, JSON.stringify(input.payload)],
      );
      return row!;
    });
  }

  async recordWebhookAttempt(
    principal: string,
    outboxId: string,
    result: { ok: boolean; statusCode: number | null; error: string | null },
  ): Promise<LiveWebhookOutboxRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveWebhookOutboxRecord>(
        `UPDATE cl_live.webhook_outbox
         SET attempt_count = attempt_count + 1,
             last_status = $3,
             last_error = $4,
             state = $5,
             updated_at = NOW()
         WHERE principal_account = $1 AND outbox_id = $2
         RETURNING *`,
        [principal, outboxId, result.statusCode, result.error, result.ok ? 'delivered' : 'failed'],
      );
      if (!row) throw new ClearanceError('WEBHOOK_NOT_FOUND', 'Webhook outbox item not found', 404);
      return row;
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withPrincipal<T>(principal: string, run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query(`SELECT set_config('clearance.principal_account', $1, true)`, [principal]);
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }
      throw error;
    } finally {
      client.release(discardClient);
    }
  }
}
