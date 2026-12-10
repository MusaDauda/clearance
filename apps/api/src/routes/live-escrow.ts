import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { canonicalizeJson, ClearanceError, type TestnetEscrowLock, type TestnetEscrowVerifier } from '@clearance/sdk';
import type { LiveEscrowOrderStore } from '../db/live-escrow-orders.js';
import type { LiveOperationStore } from '../db/live-operations.js';

const action = 'wallet-escrow-lock';
const network = 'concordium-testnet';
const path = '/api/v1/wallet/escrow-locks';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const uint64 = /^(?:0|[1-9][0-9]{0,19})$/;
const hexHash = /^[0-9a-f]{64}$/;
const hexBytes = /^(?:[0-9a-f]{2}){8,65535}$/;
const textFields = ['orderId', 'seller', 'sellerBadgeId', 'agentPublicKeyHex', 'domainSha256',
  'deliverySchemaSha256', 'requiredField', 'amountMinor', 'expiresAt'] as const;
const numberFields = ['categoryBit', 'slaSeconds'] as const;
type PreparedLock = Awaited<ReturnType<TestnetEscrowVerifier['prepareLock']>>;
type Effect = TestnetEscrowLock & PreparedLock & { action: typeof action };

function readOrder(body: unknown, buyer: string): TestnetEscrowLock {
  const fields: string[] = [...textFields, ...numberFields];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== fields.length || Object.keys(body).some(key => !fields.includes(key))) {
    throw new ClearanceError('INVALID_ESCROW_INTENT', 'Expected the typed escrow order fields', 400);
  }
  const record = body as Record<string, unknown>;
  if (!textFields.every(key => typeof record[key] === 'string') ||
      !numberFields.every(key => typeof record[key] === 'number' && Number.isSafeInteger(record[key]))) {
    throw new ClearanceError('INVALID_ESCROW_INTENT', 'Invalid escrow order fields', 400);
  }
  return { ...(body as Omit<TestnetEscrowLock, 'buyer'>), buyer };
}

export function registerLiveEscrowRoutes(
  app: FastifyInstance,
  operations: LiveOperationStore,
  chain: TestnetEscrowVerifier,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
  deployment: { index: bigint; moduleReference: string },
  orderStore?: LiveEscrowOrderStore,
) {
  async function load(buyer: string, operationId: string) {
    if (!uuid.test(operationId)) throw new ClearanceError('INVALID_OPERATION_ID', 'Expected a wallet operation ID', 400);
    const [step] = await operations.listSteps(buyer, operationId);
    if (!step || step.expected_effect.action !== action || step.network !== network || step.expected_effect.buyer !== buyer) {
      throw new ClearanceError('ESCROW_OPERATION_NOT_FOUND', 'No matching escrow operation for this wallet', 404);
    }
    return { step, effect: step.expected_effect as unknown as Effect };
  }

  function view(operationId: string, current: Awaited<ReturnType<typeof load>>) {
    const { step, effect } = current;
    return {
      operationId, state: step.state, txHash: step.tx_hash, receipt: step.receipt, orderId: effect.orderId,
      contractIndex: effect.contractIndex, receiveName: effect.receiveName, parameterHex: effect.parameterHex,
      expiry: effect.expiry, estimatedExecutionEnergy: effect.estimatedExecutionEnergy,
    };
  }

  async function verifyLifecycleTransition(
    buyer: string,
    orderId: string,
    phase: 'commit' | 'release' | 'refund',
    body: { txHash?: unknown; parameterHex?: unknown; committedPayloadSha256?: unknown; sender?: unknown },
  ) {
    if (!orderStore) {
      throw new ClearanceError('ESCROW_STORE_UNCONFIGURED', 'Escrow order persistence is unavailable', 503);
    }
    if (!uint64.test(orderId) || typeof body?.txHash !== 'string' || !hexHash.test(body.txHash) ||
        typeof body?.parameterHex !== 'string' || !hexBytes.test(body.parameterHex)) {
      throw new ClearanceError('INVALID_WALLET_RECEIPT', 'Expected txHash and parameterHex for the escrow transition', 400);
    }
    if (phase === 'commit') {
      if (typeof body.committedPayloadSha256 !== 'string' || !hexHash.test(body.committedPayloadSha256)) {
        throw new ClearanceError('INVALID_WALLET_RECEIPT', 'Expected committedPayloadSha256 for delivery commit', 400);
      }
      if (body.parameterHex.length < 80 || body.parameterHex.slice(16, 80).toLowerCase() !== body.committedPayloadSha256.toLowerCase()) {
        throw new ClearanceError('ESCROW_RECEIPT_MISMATCH', 'committedPayloadSha256 does not match the commit parameter digest', 422);
      }
    }
    if (phase === 'refund' && body.sender !== undefined && typeof body.sender !== 'string') {
      throw new ClearanceError('INVALID_WALLET_RECEIPT', 'Expected a string sender address', 400);
    }
    const order = await orderStore.getByOrderId(buyer, orderId);
    if (!order) {
      throw new ClearanceError('ESCROW_ORDER_NOT_FOUND', 'No matching escrow order for this wallet', 404);
    }
    const receipt = await chain.verifyMovement({
      phase,
      txHash: body.txHash,
      orderId,
      buyer: order.buyer_account,
      seller: order.seller_account,
      sender: typeof body.sender === 'string' ? body.sender : undefined,
      sellerBadgeId: order.seller_badge_id,
      amountMinor: order.amount_minor,
      parameterHex: body.parameterHex,
    });
    if (phase === 'commit') {
      return orderStore.recordCommitted(buyer, orderId, body.txHash, body.committedPayloadSha256 as string, receipt);
    }
    return orderStore.recordSettled(buyer, orderId, phase === 'release' ? 'released' : 'refunded', body.txHash, receipt);
  }

  app.get(path, async (req, reply) => {
    const buyer = await authenticatedAccount(req);
    const orders = orderStore ? await orderStore.listByPrincipal(buyer) : [];
    return reply.header('Cache-Control', 'no-store').send({ orders });
  });

  app.post(path, { bodyLimit: 4096 }, async (req, reply) => {
    const buyer = await authenticatedAccount(req);
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !uuid.test(key)) throw new ClearanceError('INVALID_IDEMPOTENCY_KEY', 'Expected a UUID v4 idempotency key', 400);
    const order = readOrder(req.body, buyer);
    const requestSha256 = createHash('sha256').update(canonicalizeJson(order)).digest('hex');
    let operationId = await operations.findByIdempotencyKey(buyer, action, key, requestSha256);
    if (!operationId) {
      const prepared = await chain.prepareLock(order);
      operationId = await operations.create(buyer, {
        action, idempotencyKey: key, requestSha256,
        steps: [{ network, expectedEffect: { ...order, ...prepared, action } }],
      });
    }
    return reply.header('Cache-Control', 'no-store').send(view(operationId, await load(buyer, operationId)));
  });

  app.get<{ Params: { operationId: string } }>(`${path}/:operationId`, async (req, reply) => {
    const buyer = await authenticatedAccount(req);
    return reply.header('Cache-Control', 'no-store').send(view(req.params.operationId, await load(buyer, req.params.operationId)));
  });

  app.post<{ Params: { operationId: string }; Body: { txHash?: unknown } }>(
    `${path}/:operationId/receipt`, { bodyLimit: 512 }, async (req, reply) => {
      const buyer = await authenticatedAccount(req);
      const { operationId } = req.params;
      const txHash = req.body?.txHash;
      if (typeof txHash !== 'string' || !hexHash.test(txHash)) {
        throw new ClearanceError('INVALID_WALLET_RECEIPT', 'Expected a Concordium transaction hash', 400);
      }
      const { step, effect } = await load(buyer, operationId);
      if (step.tx_hash && step.tx_hash !== txHash) {
        throw new ClearanceError('OPERATION_HASH_CONFLICT', 'This operation has a different transaction', 409);
      }
      if (step.state === 'finalized_success') return reply.header('Cache-Control', 'no-store').send(view(operationId, { step, effect }));
      if (effect.contractIndex !== deployment.index.toString() || effect.moduleReference !== deployment.moduleReference) {
        throw new ClearanceError('ESCROW_DEPLOYMENT_CHANGED', 'The escrow deployment changed after this intent was prepared', 409);
      }
      const receipt = await chain.verifyMovement({ ...effect, phase: 'lock', txHash });
      if (Date.parse(receipt.blockTime) < step.created_at.getTime()) {
        throw new ClearanceError('WALLET_RECEIPT_BEFORE_INTENT', 'The lock predates this operation', 422);
      }
      await operations.recordSubmission(buyer, operationId, step.step_number, txHash, null);
      await operations.recordFinalizedReceipt(buyer, operationId, step.step_number, txHash, {
        outcome: 'success', block: receipt.blockHash, details: receipt,
      });
      if (orderStore) {
        await orderStore.recordLocked(buyer, {
          orderId: effect.orderId,
          buyerAccount: effect.buyer,
          sellerAccount: effect.seller,
          sellerBadgeId: effect.sellerBadgeId,
          amountMinor: effect.amountMinor,
          slaDeadlineAt: new Date(Date.parse(receipt.blockTime) + effect.slaSeconds * 1000),
          lockOperationId: operationId,
          lockTxHash: txHash,
          receipt,
        });
      }
      return reply.header('Cache-Control', 'no-store').send(view(operationId, await load(buyer, operationId)));
    },
  );

  for (const phase of ['commit', 'release', 'refund'] as const) {
    app.post<{
      Params: { orderId: string };
      Body: { txHash?: unknown; parameterHex?: unknown; committedPayloadSha256?: unknown; sender?: unknown };
    }>(`${path}/:orderId/${phase}`, { bodyLimit: 4096 }, async (req, reply) => {
      const buyer = await authenticatedAccount(req);
      const order = await verifyLifecycleTransition(buyer, req.params.orderId, phase, req.body ?? {});
      return reply.header('Cache-Control', 'no-store').send({ order });
    });
  }
}
