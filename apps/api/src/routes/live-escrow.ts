import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { canonicalizeJson, ClearanceError, type TestnetEscrowLock, type TestnetEscrowVerifier } from '@clearance/sdk';
import type { LiveOperationStore } from '../db/live-operations.js';

const action = 'wallet-escrow-lock';
const network = 'concordium-testnet';
const path = '/api/v1/wallet/escrow-locks';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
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
  app: FastifyInstance, operations: LiveOperationStore, chain: TestnetEscrowVerifier,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
  deployment: { index: bigint; moduleReference: string },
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
      if (typeof txHash !== 'string' || !/^[0-9a-f]{64}$/.test(txHash)) {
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
      return reply.header('Cache-Control', 'no-store').send(view(operationId, await load(buyer, operationId)));
    },
  );
}
