import { randomUUID } from 'node:crypto';
import { ClearanceError } from '@clearance/sdk';
import { Pool, type PoolClient } from 'pg';

export interface LivePolicyRecord {
  principal_account: string;
  auto_spend_cap_minor: string;
  daily_swarm_cap_minor: string;
  minimum_age_years: number;
  allowed_countries: string[];
  paused: boolean;
  kill_switch_epoch: number;
  updated_at: Date;
}

export interface LiveSpendRuleRecord {
  rule_id: string;
  principal_account: string;
  name: string;
  priority: number;
  min_amount_minor: string;
  max_amount_minor: string | null;
  categories: string[];
  action: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
  approver_role: string;
  enabled: boolean;
  updated_at: Date;
}

export type LiveChallengeState =
  | 'challenged'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'settled'
  | 'expired';

export interface LiveChallengeRecord {
  order_id: string;
  numeric_order_id: string;
  principal_account: string;
  agent_key: string;
  merchant_domain: string;
  seller_account: string;
  seller_badge_id: string;
  sku_id: string;
  amount_minor: string;
  settlement_rail: 'cis2_teurq_escrow' | 'native_ccd_escrow' | 'plt_direct';
  quote_sha256: string;
  recent_block_hash: string;
  recent_block_height: string;
  zk_challenge_hash: string;
  state: LiveChallengeState;
  approval_tx_hash: string | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

export class LiveCheckoutStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async getOrInitPolicy(principal: string): Promise<LivePolicyRecord> {
    return this.withPrincipal(principal, async (client) => {
      await client.query(
        `INSERT INTO cl_live.policies (principal_account) VALUES ($1) ON CONFLICT (principal_account) DO NOTHING`,
        [principal],
      );
      const { rows: [row] } = await client.query<LivePolicyRecord>(
        `SELECT * FROM cl_live.policies WHERE principal_account = $1`,
        [principal],
      );
      return row!;
    });
  }

  async updatePolicy(
    principal: string,
    patch: Partial<{
      autoSpendCapMinor: string;
      dailySwarmCapMinor: string;
      paused: boolean;
      killSwitchEpoch: number;
    }>,
  ): Promise<LivePolicyRecord> {
    await this.getOrInitPolicy(principal);
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LivePolicyRecord>(
        `UPDATE cl_live.policies
         SET auto_spend_cap_minor = COALESCE($2, auto_spend_cap_minor),
             daily_swarm_cap_minor = COALESCE($3, daily_swarm_cap_minor),
             paused = COALESCE($4, paused),
             kill_switch_epoch = COALESCE($5, kill_switch_epoch),
             updated_at = NOW()
         WHERE principal_account = $1
         RETURNING *`,
        [
          principal,
          patch.autoSpendCapMinor ?? null,
          patch.dailySwarmCapMinor ?? null,
          patch.paused ?? null,
          patch.killSwitchEpoch ?? null,
        ],
      );
      return row!;
    });
  }

  async listRules(principal: string): Promise<LiveSpendRuleRecord[]> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<LiveSpendRuleRecord>(
        `SELECT * FROM cl_live.spend_policy_rules WHERE principal_account = $1 ORDER BY priority ASC`,
        [principal],
      );
      return rows;
    });
  }

  async createRule(
    principal: string,
    input: {
      name: string;
      minAmountMinor: string;
      maxAmountMinor: string | null;
      categories: string[];
      action: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
      approverRole: string;
    },
  ): Promise<LiveSpendRuleRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: priorityRows } = await client.query<{ next_priority: number }>(
        `SELECT COALESCE(MAX(priority), 0) + 1 AS next_priority FROM cl_live.spend_policy_rules WHERE principal_account = $1`,
        [principal],
      );
      const nextPriority = priorityRows[0]?.next_priority ?? 1;
      const { rows: [row] } = await client.query<LiveSpendRuleRecord>(
        `INSERT INTO cl_live.spend_policy_rules (
           rule_id, principal_account, name, priority, min_amount_minor, max_amount_minor,
           categories, action, approver_role
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          randomUUID(),
          principal,
          input.name,
          nextPriority,
          input.minAmountMinor,
          input.maxAmountMinor,
          input.categories,
          input.action,
          input.approverRole,
        ],
      );
      return row!;
    });
  }

  async toggleRule(principal: string, ruleId: string, enabled: boolean): Promise<LiveSpendRuleRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveSpendRuleRecord>(
        `UPDATE cl_live.spend_policy_rules SET enabled = $3, updated_at = NOW()
         WHERE principal_account = $1 AND rule_id = $2 RETURNING *`,
        [principal, ruleId, enabled],
      );
      if (!row) throw new ClearanceError('POLICY_RULE_NOT_FOUND', 'Policy rule not found', 404);
      return row;
    });
  }

  async createChallenge(
    principal: string,
    input: Omit<LiveChallengeRecord, 'principal_account' | 'state' | 'approval_tx_hash' | 'created_at' | 'updated_at'>,
  ): Promise<LiveChallengeRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveChallengeRecord>(
        `INSERT INTO cl_live.x402_challenges (
           order_id, numeric_order_id, principal_account, agent_key, merchant_domain,
           seller_account, seller_badge_id, sku_id, amount_minor, settlement_rail,
           quote_sha256, recent_block_hash, recent_block_height, zk_challenge_hash,
           state, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'challenged', $15)
         RETURNING *`,
        [
          input.order_id,
          input.numeric_order_id,
          principal,
          input.agent_key,
          input.merchant_domain,
          input.seller_account,
          input.seller_badge_id,
          input.sku_id,
          input.amount_minor,
          input.settlement_rail,
          input.quote_sha256,
          input.recent_block_hash,
          input.recent_block_height,
          input.zk_challenge_hash,
          input.expires_at,
        ],
      );
      return row!;
    });
  }

  async getChallenge(principal: string, orderId: string): Promise<LiveChallengeRecord | null> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveChallengeRecord>(
        `SELECT * FROM cl_live.x402_challenges WHERE principal_account = $1 AND order_id = $2`,
        [principal, orderId],
      );
      return row ?? null;
    });
  }

  async recordDecision(
    principal: string,
    orderId: string,
    state: LiveChallengeState,
    approvalTxHash?: string,
  ): Promise<LiveChallengeRecord> {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<LiveChallengeRecord>(
        `UPDATE cl_live.x402_challenges
         SET state = $3, approval_tx_hash = COALESCE($4, approval_tx_hash), updated_at = NOW()
         WHERE principal_account = $1 AND order_id = $2
         RETURNING *`,
        [principal, orderId, state, approvalTxHash ?? null],
      );
      if (!row) throw new ClearanceError('CHALLENGE_NOT_FOUND', 'No matching x402 challenge found', 404);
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
