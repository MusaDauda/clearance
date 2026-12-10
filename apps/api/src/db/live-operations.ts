import { randomUUID } from 'node:crypto';
import { ClearanceError } from '@clearance/sdk';
import { Pool, type PoolClient } from 'pg';

interface OperationIntent {
  action: string;
  idempotencyKey: string;
  requestSha256: string;
  // Callers compute the digest over the request and ordered expected effects.
  steps: readonly { network: string; expectedEffect: Readonly<Record<string, unknown>> }[];
}

type StepReceipt =
  | { block: string; outcome: 'success'; details?: object }
  | { block: string; outcome: 'rejected'; errorCode: string; details?: object }
  | { outcome: 'expired'; observedAtBlock: string };

export interface LiveOperationStep {
  step_number: number;
  network: string;
  expected_effect: Readonly<Record<string, unknown>>;
  submission_reference: string | null;
  tx_hash: string | null;
  state: 'prepared' | 'submitted' | 'finalized_success' | 'finalized_rejected' | 'expired';
  finalized_block: string | null;
  error_code: string | null;
  created_at: Date;
  receipt: object | null;
}

export class LiveOperationStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async create(principal: string, intent: OperationIntent): Promise<string> {
    if (intent.steps.length === 0) {
      throw new Error('A live operation requires at least one step');
    }
    return this.withPrincipal(principal, async (client) => {
      const id = randomUUID();
      const inserted = await client.query(
        `INSERT INTO cl_live.operations (operation_id, principal_account, action, idempotency_key, request_sha256)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (principal_account, action, idempotency_key) DO NOTHING`,
        [id, principal, intent.action, intent.idempotencyKey, intent.requestSha256],
      );
      if (inserted.rowCount === 0) {
        const { rows: [existing] } = await client.query<{ operation_id: string; request_sha256: string }>(
          `SELECT operation_id, request_sha256 FROM cl_live.operations
           WHERE principal_account = $1 AND action = $2 AND idempotency_key = $3`,
          [principal, intent.action, intent.idempotencyKey],
        );
        if (!existing || existing.request_sha256 !== intent.requestSha256) {
          throw new ClearanceError('OPERATION_INTENT_CONFLICT', 'This key already belongs to a different request', 409);
        }
        return existing.operation_id;
      }
      for (const [index, step] of intent.steps.entries()) {
        await client.query(
          `INSERT INTO cl_live.operation_steps (principal_account, operation_id, step_number, network, expected_effect)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [principal, id, index + 1, step.network, JSON.stringify(step.expectedEffect)],
        );
      }
      return id;
    });
  }

  async findByIdempotencyKey(principal: string, action: string, key: string, requestSha256: string) {
    return this.withPrincipal(principal, async (client) => {
      const { rows: [row] } = await client.query<{ operation_id: string; request_sha256: string }>(
        `SELECT operation_id, request_sha256 FROM cl_live.operations
         WHERE principal_account = $1 AND action = $2 AND idempotency_key = $3`,
        [principal, action, key],
      );
      if (row && row.request_sha256 !== requestSha256) {
        throw new ClearanceError('OPERATION_INTENT_CONFLICT', 'This key already belongs to a different request', 409);
      }
      return row?.operation_id;
    });
  }

  async listSteps(principal: string, operationId: string): Promise<LiveOperationStep[]> {
    return this.withPrincipal(principal, async (client) => {
      const result = await client.query<LiveOperationStep>(`SELECT step_number, network, expected_effect, submission_reference, tx_hash, state, finalized_block, error_code, op.created_at, receipt
          FROM cl_live.operation_steps JOIN cl_live.operations AS op USING (principal_account, operation_id)
          WHERE principal_account = $1 AND operation_id = $2 ORDER BY step_number`,
        [principal, operationId]);
      return result.rows;
    });
  }

  async recordSubmission(
    principal: string, operationId: string, step: number, txHash: string, reference: string | null,
    signing?: { nonce: string; expiresAt: Date },
  ) {
    await this.withPrincipal(principal, async (client) => {
      const updated = await client.query(
        `UPDATE cl_live.operation_steps AS target
         SET tx_hash = $4, submission_reference = $5, state = 'submitted', signer_nonce = $6, submission_expires_at = $7
         WHERE principal_account = $1 AND operation_id = $2 AND step_number = $3 AND state = 'prepared'
           AND NOT EXISTS (
             SELECT 1 FROM cl_live.operation_steps AS prior
             WHERE prior.operation_id = target.operation_id AND prior.step_number < target.step_number
               AND prior.state <> 'finalized_success'
           )`,
        [principal, operationId, step, txHash, reference, signing?.nonce ?? null, signing?.expiresAt ?? null],
      );
      if (updated.rowCount === 1) return;
      const { rowCount } = await client.query(
        `SELECT 1 FROM cl_live.operation_steps WHERE principal_account = $1 AND operation_id = $2
           AND step_number = $3 AND tx_hash = $4 AND submission_reference IS NOT DISTINCT FROM $5`,
        [principal, operationId, step, txHash, reference],
      );
      if (rowCount !== 1) {
        throw new ClearanceError('OPERATION_STEP_CONFLICT', 'This step cannot accept the submission', 409);
      }
    }).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'constraint' in error && error.constraint === 'live_network_tx_unique') {
        throw new ClearanceError('OPERATION_HASH_CONFLICT', 'This transaction already belongs to an operation', 409);
      }
      if (typeof error === 'object' && error !== null && 'constraint' in error && error.constraint === 'live_signer_nonce_unique') {
        throw new ClearanceError('OPERATION_NONCE_CONFLICT', 'This sender nonce belongs to another operation', 409);
      }
      throw error;
    });
  }

  // The caller verifies the receipt and its effect against the immutable intent first.
  async recordFinalizedReceipt(principal: string, operationId: string, step: number, txHash: string, receipt: StepReceipt) {
    await this.withPrincipal(principal, async (client) => {
      const state = receipt.outcome === 'expired' ? 'expired' : `finalized_${receipt.outcome}`;
      const block = receipt.outcome === 'expired' ? null : receipt.block;
      const error = receipt.outcome === 'expired' ? 'TX_EXPIRED' : receipt.outcome === 'rejected' ? receipt.errorCode : null;
      const details = receipt.outcome === 'expired' ? { observedAtBlock: receipt.observedAtBlock } : receipt.details;
      const { rowCount } = await client.query(
        `UPDATE cl_live.operation_steps SET state = $5, finalized_block = $6, error_code = $7, receipt = $8::jsonb
         WHERE principal_account = $1 AND operation_id = $2 AND step_number = $3 AND tx_hash = $4
           AND (state = 'submitted' OR (state = $5 AND finalized_block IS NOT DISTINCT FROM $6
             AND error_code IS NOT DISTINCT FROM $7 AND receipt IS NOT DISTINCT FROM $8::jsonb))`,
        [principal, operationId, step, txHash, state, block, error, details ? JSON.stringify(details) : null],
      );
      if (rowCount !== 1) {
        throw new ClearanceError('OPERATION_RECEIPT_CONFLICT', 'The receipt cannot complete this step', 409);
      }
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
