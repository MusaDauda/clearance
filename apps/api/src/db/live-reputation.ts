import { randomUUID } from 'node:crypto';
import { ClearanceError } from '@clearance/sdk';
import { Pool, type PoolClient } from 'pg';

export interface LiveReputationReviewRecord {
  review_id: string;
  principal_account: string;
  seller_badge_id: string;
  seller_account: string;
  order_id: string;
  identity_nullifier_hex: string;
  rating_bps: number;
  tx_hash: string;
  block_hash: string;
  created_at: Date;
}

export class LiveReputationStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async listReviews(principal: string): Promise<LiveReputationReviewRecord[]> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<LiveReputationReviewRecord>(
        `SELECT * FROM cl_live.reputation_reviews WHERE principal_account = $1 ORDER BY created_at DESC`,
        [principal],
      );
      return rows;
    });
  }

  async countBlockedByBadge(principal: string): Promise<Map<string, number>> {
    return this.withPrincipal(principal, async (client) => {
      const { rows } = await client.query<{ seller_badge_id: string; total: string }>(
        `SELECT seller_badge_id, COUNT(*)::text AS total
         FROM cl_live.reputation_sybil_blocks
         WHERE principal_account = $1
         GROUP BY seller_badge_id`,
        [principal],
      );
      return new Map(rows.map((r) => [r.seller_badge_id, Number(r.total)]));
    });
  }

  async recordReview(
    principal: string,
    input: {
      sellerBadgeId: string;
      sellerAccount: string;
      orderId: string;
      identityNullifierHex: string;
      ratingBps: number;
      txHash: string;
      blockHash: string;
    },
  ): Promise<LiveReputationReviewRecord> {
    try {
      return await this.withPrincipal(principal, async (client) => {
        const { rows: [row] } = await client.query<LiveReputationReviewRecord>(
          `INSERT INTO cl_live.reputation_reviews (
             review_id, principal_account, seller_badge_id, seller_account, order_id,
             identity_nullifier_hex, rating_bps, tx_hash, block_hash
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING *`,
          [
            randomUUID(),
            principal,
            input.sellerBadgeId,
            input.sellerAccount,
            input.orderId,
            input.identityNullifierHex,
            input.ratingBps,
            input.txHash,
            input.blockHash,
          ],
        );
        return row!;
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === '23505'
      ) {
        await this.withPrincipal(principal, async (client) => {
          await client.query(
            `INSERT INTO cl_live.reputation_sybil_blocks (
               block_id, principal_account, seller_badge_id, identity_nullifier_hex, order_id, reason
             ) VALUES ($1, $2, $3, $4, $5, 'Duplicate Sybil nullifier for seller badge')`,
            [randomUUID(), principal, input.sellerBadgeId, input.identityNullifierHex, input.orderId],
          );
        }).catch(() => undefined);
        throw new ClearanceError(
          'SYBIL_DUPLICATE_NULLIFIER',
          'This identity nullifier has already submitted feedback for this seller badge',
          409,
        );
      }
      throw error;
    }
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
