import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, type TestnetEscrowVerifier } from '@clearance/sdk';
import type { LiveOperationStep, LiveOperationStore } from '../src/db/live-operations.js';
import { registerLiveEscrowRoutes } from '../src/routes/live-escrow.js';

const buyer = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const seller = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';
const moduleReference = '6637f6d800000000000000000000000000000000000000000000000000000000';
const deployment = { index: 13378n, moduleReference };

function createMemoryOperationStore() {
  const ops = new Map<string, { principal: string; action: string; idempotencyKey: string; requestSha256: string; steps: LiveOperationStep[] }>();

  const store = {
    async findByIdempotencyKey(principal: string, action: string, key: string, requestSha256: string) {
      for (const [id, op] of ops.entries()) {
        if (op.principal === principal && op.action === action && op.idempotencyKey === key) {
          if (op.requestSha256 !== requestSha256) {
            throw new ClearanceError('OPERATION_INTENT_CONFLICT', 'This key already belongs to a different request', 409);
          }
          return id;
        }
      }
      return undefined;
    },
    async create(principal: string, intent: { action: string; idempotencyKey: string; requestSha256: string; steps: readonly { network: string; expectedEffect: Readonly<Record<string, unknown>> }[] }) {
      const existing = await store.findByIdempotencyKey(principal, intent.action, intent.idempotencyKey, intent.requestSha256);
      if (existing) return existing;
      const id = randomUUID();
      ops.set(id, {
        principal,
        action: intent.action,
        idempotencyKey: intent.idempotencyKey,
        requestSha256: intent.requestSha256,
        steps: intent.steps.map((step, index) => ({
          step_number: index + 1,
          network: step.network,
          expected_effect: step.expectedEffect,
          submission_reference: null,
          tx_hash: null,
          state: 'prepared',
          finalized_block: null,
          error_code: null,
          created_at: new Date(Date.now() - 5_000),
          receipt: null,
        })),
      });
      return id;
    },
    async listSteps(principal: string, operationId: string) {
      const op = ops.get(operationId);
      if (!op || op.principal !== principal) return [];
      return op.steps;
    },
    async recordSubmission(principal: string, operationId: string, stepNumber: number, txHash: string, reference: string | null) {
      const op = ops.get(operationId);
      const step = op?.steps.find((s) => s.step_number === stepNumber);
      if (!op || op.principal !== principal || !step) throw new ClearanceError('OPERATION_STEP_CONFLICT', 'Missing step', 409);
      step.tx_hash = txHash;
      step.submission_reference = reference;
      step.state = 'submitted';
    },
    async recordFinalizedReceipt(principal: string, operationId: string, stepNumber: number, txHash: string, receipt: { outcome: 'success'; block: string; details?: object }) {
      const op = ops.get(operationId);
      const step = op?.steps.find((s) => s.step_number === stepNumber);
      if (!op || op.principal !== principal || !step || step.tx_hash !== txHash) {
        throw new ClearanceError('OPERATION_RECEIPT_CONFLICT', 'Cannot complete step', 409);
      }
      step.state = 'finalized_success';
      step.finalized_block = receipt.block;
      step.receipt = receipt.details ?? null;
    },
  } as unknown as LiveOperationStore;

  return store;
}

let app: ReturnType<typeof Fastify> | null = null;

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

describe('live escrow lock routes', () => {
  it('prepares, replays idempotently, and verifies finalized lock receipts', async () => {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });

    const store = createMemoryOperationStore();
    const chain = {
      prepareLock: vi.fn().mockResolvedValue({
        contractIndex: '13378',
        moduleReference,
        receiveName: 'clearance_escrow.lock_escrow',
        parameterHex: '6500000000000000',
        expiry: new Date(Date.now() + 20_000).toISOString(),
        preflightBlock: '11'.repeat(32),
        estimatedExecutionEnergy: '4100',
      }),
      verifyMovement: vi.fn().mockResolvedValue({
        txHash: '22'.repeat(32),
        orderId: '101',
        outcome: 'locked',
        from: buyer,
        to: '13378',
        amountMinor: '90000',
        blockHash: '33'.repeat(32),
        blockTime: new Date().toISOString(),
        feeMicroCcd: '12000',
        balancesBeforeMinor: { buyer: '100000', escrow: '0', seller: '0' },
        balancesAfterMinor: { buyer: '10000', escrow: '90000', seller: '0' },
      }),
    } as unknown as TestnetEscrowVerifier;

    registerLiveEscrowRoutes(app, store, chain, async () => buyer, deployment);

    const idempotencyKey = randomUUID();
    const payload = {
      orderId: '101',
      seller,
      sellerBadgeId: '8b08000000000000',
      agentPublicKeyHex: 'ab'.repeat(32),
      domainSha256: 'cd'.repeat(32),
      deliverySchemaSha256: 'ef'.repeat(32),
      requiredField: 'data',
      amountMinor: '90000',
      expiresAt: new Date(Date.now() + 20_000).toISOString(),
      categoryBit: 1,
      slaSeconds: 120,
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks',
      headers: { 'idempotency-key': idempotencyKey },
      payload,
    });
    expect(first.statusCode).toBe(200);
    const { operationId } = first.json();
    expect(first.json().state).toBe('prepared');

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks',
      headers: { 'idempotency-key': idempotencyKey },
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().operationId).toBe(operationId);
    expect(chain.prepareLock).toHaveBeenCalledTimes(1);

    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks',
      headers: { 'idempotency-key': idempotencyKey },
      payload: { ...payload, orderId: '102' },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('OPERATION_INTENT_CONFLICT');

    const receipt = await app.inject({
      method: 'POST',
      url: `/api/v1/wallet/escrow-locks/${operationId}/receipt`,
      payload: { txHash: '22'.repeat(32) },
    });
    expect(receipt.statusCode).toBe(200);
    expect(receipt.json().state).toBe('finalized_success');

    const diffHash = await app.inject({
      method: 'POST',
      url: `/api/v1/wallet/escrow-locks/${operationId}/receipt`,
      payload: { txHash: '44'.repeat(32) },
    });
    expect(diffHash.statusCode).toBe(409);
    expect(diffHash.json().code).toBe('OPERATION_HASH_CONFLICT');
  });
});
