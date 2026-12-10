import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, type TestnetEscrowVerifier } from '@clearance/sdk';
import type { LiveEscrowOrderRecord, LiveEscrowOrderStore, RecordLockedOrderInput } from '../src/db/live-escrow-orders.js';
import type { LiveOperationStep, LiveOperationStore } from '../src/db/live-operations.js';
import { registerLiveEscrowRoutes } from '../src/routes/live-escrow.js';
import { LiveSlaWatcher } from '../src/workers/live-sla-watcher.js';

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

  it('persists full lock -> commit -> release and refund lifecycle via LiveEscrowOrderStore', async () => {
    const orders = new Map<string, LiveEscrowOrderRecord>();
    const orderStore = {
      async recordLocked(principal: string, input: RecordLockedOrderInput) {
        const rec: LiveEscrowOrderRecord = {
          order_id: input.orderId,
          principal_account: principal,
          buyer_account: input.buyerAccount,
          seller_account: input.sellerAccount,
          seller_badge_id: input.sellerBadgeId,
          amount_minor: input.amountMinor,
          sla_deadline_at: input.slaDeadlineAt,
          state: 'locked',
          lock_operation_id: input.lockOperationId,
          lock_tx_hash: input.lockTxHash,
          commit_tx_hash: null,
          settlement_tx_hash: null,
          committed_payload_sha256: null,
          receipt: input.receipt,
          refund_claimed_at: null,
          refund_worker_id: null,
          created_at: new Date(),
          updated_at: new Date(),
        };
        orders.set(input.orderId, rec);
        return rec;
      },
      async listByPrincipal(principal: string) {
        return [...orders.values()].filter((o) => o.principal_account === principal);
      },
      async getByOrderId(principal: string, orderId: string) {
        const o = orders.get(orderId);
        return o && o.principal_account === principal ? o : null;
      },
      async recordCommitted(principal: string, orderId: string, commitTxHash: string, committedPayloadSha256: string, receipt: object) {
        const o = orders.get(orderId);
        if (!o || o.principal_account !== principal || o.state !== 'locked') {
          throw new ClearanceError('ESCROW_STATE_CONFLICT', 'Cannot commit', 409);
        }
        o.state = 'committed';
        o.commit_tx_hash = commitTxHash;
        o.committed_payload_sha256 = committedPayloadSha256;
        o.receipt = receipt;
        return o;
      },
      async recordSettled(principal: string, orderId: string, outcome: 'released' | 'refunded', settlementTxHash: string, receipt: object) {
        const o = orders.get(orderId);
        if (!o || o.principal_account !== principal || !['locked', 'committed'].includes(o.state)) {
          throw new ClearanceError('ESCROW_STATE_CONFLICT', 'Cannot settle', 409);
        }
        o.state = outcome;
        o.settlement_tx_hash = settlementTxHash;
        o.receipt = receipt;
        return o;
      },
      async claimExpiredForRefund(workerId: string, nodeSlotTime: Date) {
        const due: LiveEscrowOrderRecord[] = [];
        for (const o of orders.values()) {
          if ((o.state === 'locked' || o.state === 'committed') && o.sla_deadline_at < nodeSlotTime && !o.refund_claimed_at) {
            o.refund_claimed_at = new Date();
            o.refund_worker_id = workerId;
            due.push(o);
          }
        }
        return due;
      },
      async releaseClaim(orderId: string, workerId: string) {
        const o = orders.get(orderId);
        if (o && o.refund_worker_id === workerId) {
          o.refund_claimed_at = null;
          o.refund_worker_id = null;
        }
      },
    } as unknown as LiveEscrowOrderStore;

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
      verifyMovement: vi.fn().mockImplementation(async (intent: { phase: string; txHash: string; orderId: string }) => ({
        txHash: intent.txHash,
        orderId: intent.orderId,
        outcome: intent.phase === 'lock' ? 'locked' : intent.phase === 'commit' ? 'committed' : intent.phase,
        from: buyer,
        to: seller,
        amountMinor: '90000',
        blockHash: '33'.repeat(32),
        blockTime: new Date().toISOString(),
        feeMicroCcd: '12000',
        balancesBeforeMinor: { buyer: '100000', escrow: '0', seller: '0' },
        balancesAfterMinor: { buyer: '10000', escrow: '0', seller: '90000' },
      })),
    } as unknown as TestnetEscrowVerifier;

    registerLiveEscrowRoutes(app, store, chain, async () => buyer, deployment, orderStore);

    const locked = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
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
      },
    });
    const { operationId } = locked.json();
    await app.inject({
      method: 'POST',
      url: `/api/v1/wallet/escrow-locks/${operationId}/receipt`,
      payload: { txHash: '22'.repeat(32) },
    });

    const listRes = await app.inject({ method: 'GET', url: '/api/v1/wallet/escrow-locks' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().orders).toHaveLength(1);
    expect(listRes.json().orders[0].state).toBe('locked');

    const badCommit = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks/101/commit',
      payload: {
        txHash: '66'.repeat(32),
        parameterHex: '6500000000000000' + '88'.repeat(32),
        committedPayloadSha256: '77'.repeat(32),
      },
    });
    expect(badCommit.statusCode).toBe(422);
    expect(badCommit.json().code).toBe('ESCROW_RECEIPT_MISMATCH');

    const commitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks/101/commit',
      payload: {
        txHash: '66'.repeat(32),
        parameterHex: '6500000000000000' + '77'.repeat(32),
        committedPayloadSha256: '77'.repeat(32),
      },
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().order.state).toBe('committed');

    const releaseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/escrow-locks/101/release',
      payload: {
        txHash: '88'.repeat(32),
        parameterHex: '6500000000000000',
      },
    });
    expect(releaseRes.statusCode).toBe(200);
    expect(releaseRes.json().order.state).toBe('released');
  });

  it('LiveSlaWatcher claims expired orders once and releases claim on transient failure', async () => {
    const expiredOrder: LiveEscrowOrderRecord = {
      order_id: '202',
      principal_account: buyer,
      buyer_account: buyer,
      seller_account: seller,
      seller_badge_id: '8b08000000000000',
      amount_minor: '50000',
      sla_deadline_at: new Date(Date.now() - 10_000),
      state: 'locked',
      lock_operation_id: randomUUID(),
      lock_tx_hash: '11'.repeat(32),
      commit_tx_hash: null,
      settlement_tx_hash: null,
      committed_payload_sha256: null,
      receipt: null,
      refund_claimed_at: null,
      refund_worker_id: null,
      created_at: new Date(),
      updated_at: new Date(),
    };

    const orderStore = {
      async claimExpiredForRefund(workerId: string, nodeSlotTime: Date) {
        if (expiredOrder.state === 'locked' && expiredOrder.sla_deadline_at < nodeSlotTime && !expiredOrder.refund_claimed_at) {
          expiredOrder.refund_claimed_at = new Date();
          expiredOrder.refund_worker_id = workerId;
          return [expiredOrder];
        }
        return [];
      },
      async releaseClaim(orderId: string, workerId: string) {
        if (expiredOrder.order_id === orderId && expiredOrder.refund_worker_id === workerId) {
          expiredOrder.refund_claimed_at = null;
          expiredOrder.refund_worker_id = null;
        }
      },
      async recordSettled(_principal: string, _orderId: string, outcome: 'released' | 'refunded', txHash: string, receipt: object) {
        expiredOrder.state = outcome;
        expiredOrder.settlement_tx_hash = txHash;
        expiredOrder.receipt = receipt;
        expiredOrder.refund_claimed_at = null;
        expiredOrder.refund_worker_id = null;
        return expiredOrder;
      },
    } as unknown as LiveEscrowOrderStore;

    const chain = {
      getNodeSlotTime: vi.fn().mockResolvedValue(new Date()),
      prepareRefund: vi.fn().mockResolvedValue({
        contractIndex: '13378',
        moduleReference,
        receiveName: 'clearance_escrow.claim_timeout_refund',
        parameterHex: 'ca00000000000000',
        expiry: new Date(Date.now() + 20_000).toISOString(),
        preflightBlock: '11'.repeat(32),
        estimatedExecutionEnergy: '3200',
      }),
      verifyMovement: vi.fn().mockResolvedValue({
        txHash: '99'.repeat(32),
        orderId: '202',
        outcome: 'refunded',
      }),
    } as unknown as TestnetEscrowVerifier;

    const submitRefund = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient node error'))
      .mockResolvedValueOnce({ txHash: '99'.repeat(32), senderAccount: buyer });

    const watcher = new LiveSlaWatcher(orderStore, chain, { workerId: 'worker-1', submitRefund });

    // First tick fails transiently and releases claim
    expect(await watcher.tick()).toBe(0);
    expect(expiredOrder.refund_claimed_at).toBeNull();
    expect(expiredOrder.state).toBe('locked');

    // Second tick succeeds and settles order; third tick finds nothing
    expect(await watcher.tick()).toBe(1);
    expect(expiredOrder.state).toBe('refunded');
    expect(expiredOrder.settlement_tx_hash).toBe('99'.repeat(32));
    expect(await watcher.tick()).toBe(0);
  });
});
