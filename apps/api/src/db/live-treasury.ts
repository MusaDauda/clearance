import { randomUUID } from 'node:crypto';
import { ClearanceError } from '@clearance/sdk';
import { Pool, type PoolClient } from 'pg';

export interface LiveSpendInstrumentRecord {
  instrument_id: string;
  principal_account: string;
  label: string;
  assigned_agent_handle: string;
  rail: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
  per_tx_limit_minor: string;
  monthly_limit_minor: string;
  spent_month_minor: string;
  allowed_categories: string[];
  status: 'Active' | 'Frozen';
  created_at: Date;
  updated_at: Date;
}

export interface LiveSweepPolicyRecord {
  principal_account: string;
  enabled: boolean;
  target_reserve_minor: string;
  sweep_threshold_minor: string;
  schedule: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL';
  last_sweep_at: Date | null;
  updated_at: Date;
}

export class LiveTreasuryStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async listInstruments(principal: string): Promise<LiveSpendInstrumentRecord[]> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<LiveSpendInstrumentRecord>(
        `SELECT * FROM cl_live.spend_instruments WHERE principal_account = $1 ORDER BY created_at DESC`,
        [principal],
      );
      return rows;
    });
  }

  async createInstrument(
    principal: string,
    input: {
      label: string;
      assignedAgentHandle: string;
      rail: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
      perTxLimitMinor: string;
      monthlyLimitMinor: string;
      allowedCategories: string[];
    },
  ): Promise<LiveSpendInstrumentRecord> {
    return this.withPrincipal(principal, async (client) => {
      const id = randomUUID();
      const { rows: [row] } = await client.query<LiveSpendInstrumentRecord>(
        `INSERT INTO cl_live.spend_instruments (
           instrument_id, principal_account, label, assigned_agent_handle, rail,
           per_tx_limit_minor, monthly_limit_minor, allowed_categories
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          id,
          principal,
          input.label,
          input.assignedAgentHandle,
          input.rail,
          input.perTxLimitMinor,
          input.monthlyLimitMinor,
          input.allowedCategories,
        ],
      );
      await client.query(
        `INSERT INTO cl_live.treasury_audit (audit_id, principal_account, action, details)
         VALUES ($1, $2, 'instrument.created', $3::jsonb)`,
        [randomUUID(), principal, JSON.stringify({ instrumentId: id, label: input.label })],
      );
      return row!;
    });
  }

  async updateInstrument(
    principal: string,
    instrumentId: string,
    patch: Partial<{ status: 'Active' | 'Frozen'; perTxLimitMinor: string; monthlyLimitMinor: string }>,
  ): Promise<LiveSpendInstrumentRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [current] } = await client.query<LiveSpendInstrumentRecord>(
        `SELECT * FROM cl_live.spend_instruments WHERE principal_account = $1 AND instrument_id = $2`,
        [principal, instrumentId],
      );
      if (!current) {
        throw new ClearanceError('INSTRUMENT_NOT_FOUND', `Spend instrument ${instrumentId} not found`, 404);
      }
      const nextPerTx = patch.perTxLimitMinor ?? current.per_tx_limit_minor;
      const nextMonthly = patch.monthlyLimitMinor ?? current.monthly_limit_minor;
      if (BigInt(nextPerTx) <= 0n || BigInt(nextMonthly) < BigInt(nextPerTx)) {
        throw new ClearanceError('INVALID_INSTRUMENT_LIMITS', 'monthlyLimitMinor must be >= perTxLimitMinor and > 0', 400);
      }
      const { rows: [updated] } = await client.query<LiveSpendInstrumentRecord>(
        `UPDATE cl_live.spend_instruments
         SET status = COALESCE($3, status),
             per_tx_limit_minor = $4,
             monthly_limit_minor = $5,
             updated_at = NOW()
         WHERE principal_account = $1 AND instrument_id = $2
         RETURNING *`,
        [principal, instrumentId, patch.status ?? null, nextPerTx, nextMonthly],
      );
      await client.query(
        `INSERT INTO cl_live.treasury_audit (audit_id, principal_account, action, details)
         VALUES ($1, $2, 'instrument.updated', $3::jsonb)`,
        [randomUUID(), principal, JSON.stringify({ instrumentId, status: updated!.status })],
      );
      return updated!;
    });
  }

  async getOrInitSweepPolicy(principal: string): Promise<LiveSweepPolicyRecord> {
    return this.withPrincipal(principal, async (client) => {
      await client.query(
        `INSERT INTO cl_live.sweep_policies (principal_account) VALUES ($1) ON CONFLICT (principal_account) DO NOTHING`,
        [principal],
      );
      const { rows: [row] } = await client.query<LiveSweepPolicyRecord>(
        `SELECT * FROM cl_live.sweep_policies WHERE principal_account = $1`,
        [principal],
      );
      return row!;
    });
  }

  async updateSweepPolicy(
    principal: string,
    patch: Partial<{
      enabled: boolean;
      targetReserveMinor: string;
      sweepThresholdMinor: string;
      schedule: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL';
    }>,
  ): Promise<LiveSweepPolicyRecord> {
    await this.getOrInitSweepPolicy(principal);
    return this.withPrincipal(principal, async (client) => {
      const { rows: [updated] } = await client.query<LiveSweepPolicyRecord>(
        `UPDATE cl_live.sweep_policies
         SET enabled = COALESCE($2, enabled),
             target_reserve_minor = COALESCE($3, target_reserve_minor),
             sweep_threshold_minor = COALESCE($4, sweep_threshold_minor),
             schedule = COALESCE($5, schedule),
             updated_at = NOW()
         WHERE principal_account = $1
         RETURNING *`,
        [
          principal,
          patch.enabled ?? null,
          patch.targetReserveMinor ?? null,
          patch.sweepThresholdMinor ?? null,
          patch.schedule ?? null,
        ],
      );
      await client.query(
        `INSERT INTO cl_live.treasury_audit (audit_id, principal_account, action, details)
         VALUES ($1, $2, 'sweep.updated', $3::jsonb)`,
        [randomUUID(), principal, JSON.stringify({ enabled: updated!.enabled, schedule: updated!.schedule })],
      );
      return updated!;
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
