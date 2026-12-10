import { ClearanceError } from '@clearance/sdk';
import { Pool, type PoolClient } from 'pg';

export type LiveEscrowOrderState = 'locked' | 'committed' | 'released' | 'refunded';

export interface LiveEscrowOrderRecord {
  order_id: string;
  principal_account: string;
  buyer_account: string;
  seller_account: string;
  seller_badge_id: string;
  amount_minor: string;
  sla_deadline_at: Date;
  state: LiveEscrowOrderState;
  lock_operation_id: string;
  lock_tx_hash: string;
  commit_tx_hash: string | null;
  settlement_tx_hash: string | null;
  committed_payload_sha256: string | null;
  receipt: object | null;
  refund_claimed_at: Date | null;
  refund_worker_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface RecordLockedOrderInput {
  orderId: string;
  buyerAccount: string;
  sellerAccount: string;
  sellerBadgeId: string;
  amountMinor: string;
  slaDeadlineAt: Date;
  lockOperationId: string;
  lockTxHash: string;
  receipt: object;
}

export class LiveEscrowOrderStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async recordLocked(principal: string, input: RecordLockedOrderInput): Promise<LiveEscrowOrderRecord> {
    return this.withScope({ principal }, async (client) => {
      const { rows } = await client.query<LiveEscrowOrderRecord>(
        `INSERT INTO cl_live.escrow_orders (
           order_id, principal_account, buyer_account, seller_account, seller_badge_id,
           amount_minor, sla_deadline_at, state, lock_operation_id, lock_tx_hash, receipt
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'locked', $8, $9, $10::jsonb)
         ON CONFLICT (order_id) DO NOTHING
         RETURNING *`,
        [
          input.orderId,
          principal,
          input.buyerAccount,
          input.sellerAccount,
          input.sellerBadgeId,
          input.amountMinor,
          input.slaDeadlineAt,
          input.lockOperationId,
          input.lockTxHash,
          JSON.stringify(input.receipt),
        ],
      );
      if (rows[0]) return rows[0];

      const { rows: [existing] } = await client.query<LiveEscrowOrderRecord>(
        `SELECT * FROM cl_live.escrow_orders WHERE order_id = $1 AND principal_account = $2`,
        [input.orderId, principal],
      );
      if (!existing || existing.lock_tx_hash !== input.lockTxHash) {
        throw new ClearanceError('ESCROW_ORDER_CONFLICT', 'This order ID is already recorded with a different lock', 409);
      }
      return existing;
    });
  }

  async listByPrincipal(principal: string, limit = 50): Promise<LiveEscrowOrderRecord[]> {
    return this.withScope({ principal }, async (client) => {
      const { rows } = await client.query<LiveEscrowOrderRecord>(
        `SELECT * FROM cl_live.escrow_orders WHERE principal_account = $1 ORDER BY created_at DESC LIMIT $2`,
        [principal, limit],
      );
      return rows;
    });
  }

  async getByOrderId(principal: string, orderId: string): Promise<LiveEscrowOrderRecord | null> {
    return this.withScope({ principal }, async (client) => {
      const { rows: [row] } = await client.query<LiveEscrowOrderRecord>(
        `SELECT * FROM cl_live.escrow_orders WHERE principal_account = $1 AND order_id = $2`,
        [principal, orderId],
      );
      return row ?? null;
    });
  }

  async recordCommitted(
    principal: string,
    orderId: string,
    commitTxHash: string,
    committedPayloadSha256: string,
    receipt: object,
  ): Promise<LiveEscrowOrderRecord> {
    return this.withScope({ principal }, async (client) => {
      const { rows: [updated] } = await client.query<LiveEscrowOrderRecord>(
        `UPDATE cl_live.escrow_orders
         SET state = 'committed', commit_tx_hash = $3, committed_payload_sha256 = $4,
             receipt = $5::jsonb, updated_at = NOW()
         WHERE principal_account = $1 AND order_id = $2
           AND (state = 'locked' OR (state = 'committed' AND commit_tx_hash = $3))
         RETURNING *`,
        [principal, orderId, commitTxHash, committedPayloadSha256, JSON.stringify(receipt)],
      );
      if (!updated) {
        throw new ClearanceError('ESCROW_STATE_CONFLICT', 'Order cannot transition to committed', 409);
      }
      return updated;
    });
  }

  async recordSettled(
    principal: string,
    orderId: string,
    outcome: 'released' | 'refunded',
    settlementTxHash: string,
    receipt: object,
  ): Promise<LiveEscrowOrderRecord> {
    return this.withScope({ principal }, async (client) => {
      const { rows: [updated] } = await client.query<LiveEscrowOrderRecord>(
        `UPDATE cl_live.escrow_orders
         SET state = $3, settlement_tx_hash = $4, receipt = $5::jsonb,
             refund_claimed_at = NULL, refund_worker_id = NULL, updated_at = NOW()
         WHERE principal_account = $1 AND order_id = $2
           AND (state IN ('locked', 'committed') OR (state = $3 AND settlement_tx_hash = $4))
         RETURNING *`,
        [principal, orderId, outcome, settlementTxHash, JSON.stringify(receipt)],
      );
      if (!updated) {
        throw new ClearanceError('ESCROW_STATE_CONFLICT', `Order cannot transition to ${outcome}`, 409);
      }
      return updated;
    });
  }

  async claimExpiredForRefund(workerId: string, nodeSlotTime: Date, limit = 10): Promise<LiveEscrowOrderRecord[]> {
    return this.withScope({ watcher: true }, async (client) => {
      const { rows } = await client.query<LiveEscrowOrderRecord>(
        `WITH due AS (
           SELECT order_id
           FROM cl_live.escrow_orders
           WHERE state IN ('locked', 'committed')
             AND sla_deadline_at < $1
             AND (refund_claimed_at IS NULL OR refund_claimed_at < NOW() - INTERVAL '60 seconds')
           ORDER BY sla_deadline_at ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         UPDATE cl_live.escrow_orders AS target
         SET refund_claimed_at = NOW(), refund_worker_id = $3, updated_at = NOW()
         FROM due
         WHERE target.order_id = due.order_id
         RETURNING target.*`,
        [nodeSlotTime, limit, workerId],
      );
      return rows;
    });
  }

  async releaseClaim(orderId: string, workerId: string): Promise<void> {
    await this.withScope({ watcher: true }, async (client) => {
      await client.query(
        `UPDATE cl_live.escrow_orders
         SET refund_claimed_at = NULL, refund_worker_id = NULL, updated_at = NOW()
         WHERE order_id = $1 AND refund_worker_id = $2 AND state IN ('locked', 'committed')`,
        [orderId, workerId],
      );
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withScope<T>(
    scope: { principal?: string; watcher?: boolean },
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      if (scope.principal) {
        await client.query(`SELECT set_config('clearance.principal_account', $1, true)`, [scope.principal]);
      }
      if (scope.watcher) {
        await client.query(`SELECT set_config('clearance.sla_watcher', 'true', true)`);
      }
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
