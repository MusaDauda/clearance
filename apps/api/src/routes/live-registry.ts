import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ClearanceError,
  type RegistryUpdate,
  type TestnetAgentKey,
  type TestnetAgentRegistry,
} from '@clearance/sdk';
import type { LiveOperationStep, LiveOperationStore } from '../db/live-operations.js';

const action = 'agent-registry-registration';
const network = 'concordium-testnet';
const path = '/api/v1/wallet/registry-operations';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

interface RegistryEffect extends RegistryUpdate, TestnetAgentKey {
  alias: string;
  action: typeof action;
}

function readEffect(step: LiveOperationStep): RegistryEffect {
  const effect = step.expected_effect;
  const receiveName = step.step_number === 1 ? 'CIS-8.registerExternalKey' : 'CIS-8004.register';
  if (step.network !== network || effect.action !== action || typeof effect.alias !== 'string' ||
      (effect.namespace !== 'eip155:84532' && effect.namespace !== 'solana:devnet') ||
      typeof effect.publicKeyHex !== 'string' || typeof effect.contractIndex !== 'string' ||
      typeof effect.moduleReference !== 'string' || typeof effect.parameterHex !== 'string' ||
      effect.receiveName !== receiveName) {
    throw new ClearanceError('REGISTRY_OPERATION_NOT_FOUND', 'No matching registry operation for this wallet', 404);
  }
  return {
    action, alias: effect.alias, namespace: effect.namespace, publicKeyHex: effect.publicKeyHex,
    contractIndex: effect.contractIndex, moduleReference: effect.moduleReference,
    parameterHex: effect.parameterHex, receiveName,
  };
}

function stepView(step: LiveOperationStep) {
  const { alias, namespace, publicKeyHex, contractIndex, receiveName } = readEffect(step);
  return {
    stepNumber: step.step_number, alias, namespace, publicKeyHex, contractIndex, receiveName,
    state: step.state, txHash: step.tx_hash, finalizedBlock: step.finalized_block, errorCode: step.error_code, receipt: step.receipt,
  };
}

function replyWithStep(reply: FastifyReply, operationId: string, step: LiveOperationStep) {
  const status = step.state === 'submitted' ? 202
    : step.state === 'expired' ? 409
      : step.state === 'finalized_rejected' ? 422 : 200;
  return reply.code(status).header('Cache-Control', 'no-store').send({ operationId, ...stepView(step) });
}

export function registerLiveRegistryRoutes(
  app: FastifyInstance,
  operations: LiveOperationStore,
  registry: TestnetAgentRegistry,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
) {
  async function readOperation(account: string, operationId: string) {
    if (!uuid.test(operationId)) throw new ClearanceError('INVALID_OPERATION_ID', 'Expected a registry operation ID', 400);
    const steps = await operations.listSteps(account, operationId);
    if (steps.length !== 2 || steps.some(step => step.expected_effect.action !== action)) {
      throw new ClearanceError('REGISTRY_OPERATION_NOT_FOUND', 'No matching registry operation for this wallet', 404);
    }
    return steps;
  }

  async function readCurrentStep(account: string, operationId: string, stepNumber: string) {
    if (stepNumber !== '1' && stepNumber !== '2') {
      throw new ClearanceError('INVALID_REGISTRY_STEP', 'Expected registry step 1 or 2', 400);
    }
    const steps = await readOperation(account, operationId);
    if (stepNumber === '2' && steps[0]?.state !== 'finalized_success') {
      throw new ClearanceError('REGISTRY_KEY_NOT_FINALIZED', 'Finish the CIS-8 registration before preparing the badge', 409);
    }
    const step = steps.find(row => row.step_number === Number(stepNumber));
    if (!step) throw new ClearanceError('INVALID_REGISTRY_STEP', 'The operation is missing the requested registry step', 409);
    return step;
  }

  app.post<{ Body: { alias?: unknown; namespace?: unknown; publicKeyHex?: unknown; signatureHex?: unknown } }>(
    path, { bodyLimit: 2048 }, async (req, reply) => {
      const account = await authenticatedAccount(req);
      const idempotencyKey = req.headers['idempotency-key'];
      if (typeof idempotencyKey !== 'string' || !uuid.test(idempotencyKey)) {
        throw new ClearanceError('INVALID_IDEMPOTENCY_KEY', 'Expected a UUID v4 idempotency key', 400);
      }
      const { alias, namespace, publicKeyHex, signatureHex } = req.body ?? {};
      if (typeof alias !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(alias) ||
          (namespace !== 'eip155:84532' && namespace !== 'solana:devnet') ||
          typeof publicKeyHex !== 'string' || typeof signatureHex !== 'string') {
        throw new ClearanceError('INVALID_REGISTRY_REQUEST', 'Provide an alias, a supported Testnet namespace, a public key and an ownership signature', 400);
      }
      const key: TestnetAgentKey = { namespace, publicKeyHex: publicKeyHex.toLowerCase() };
      const proof = signatureHex.toLowerCase().replace(/^0x/, '');
      const requestSha256 = createHash('sha256').update(JSON.stringify({ alias, ...key, proof })).digest('hex');
      let operationId = await operations.findByIdempotencyKey(account, action, idempotencyKey, requestSha256);
      if (!operationId) {
        const registration = await registry.prepareKeyRegistration(account, key, proof);
        const badge = await registry.prepareBadgeRegistration(key);
        operationId = await operations.create(account, {
          action, idempotencyKey, requestSha256,
          steps: [registration, badge].map(update => ({ network, expectedEffect: { action, alias, ...key, ...update } })),
        });
      }
      const steps = await readOperation(account, operationId);
      return reply.header('Cache-Control', 'no-store').send({ operationId, steps: steps.map(stepView) });
    },
  );

  app.get<{ Params: { operationId: string } }>(`${path}/:operationId`, async (req, reply) => {
    const account = await authenticatedAccount(req);
    const { operationId } = req.params;
    const steps = await readOperation(account, operationId);
    return reply.header('Cache-Control', 'no-store').send({ operationId, steps: steps.map(stepView) });
  });

  app.post<{ Params: { operationId: string; stepNumber: string } }>(`${path}/:operationId/steps/:stepNumber/prepare`, async (req, reply) => {
    const account = await authenticatedAccount(req);
    const { operationId, stepNumber } = req.params;
    const step = await readCurrentStep(account, operationId, stepNumber);
    if (step.state !== 'prepared') return replyWithStep(reply, operationId, step);
    const prepared = await registry.prepareSignable(account, readEffect(step));
    return reply.header('Cache-Control', 'no-store').send({ operationId, ...stepView(step), ...prepared });
  });

  app.post<{ Params: { operationId: string; stepNumber: string }; Body: { signedJson?: unknown } }>(
    `${path}/:operationId/steps/:stepNumber/submit`, { bodyLimit: 16_384 }, async (req, reply) => {
      const account = await authenticatedAccount(req);
      const { operationId, stepNumber } = req.params;
      const step = await readCurrentStep(account, operationId, stepNumber);
      const effect = readEffect(step);
      const { signedJson } = req.body ?? {};
      if (signedJson !== undefined && typeof signedJson !== 'string') {
        throw new ClearanceError('INVALID_SIGNED_UPDATE', 'Expected signed transaction JSON', 400);
      }
      if (signedJson && step.tx_hash && registry.decodeSignedUpdate(account, effect, signedJson).txHash !== step.tx_hash) {
        throw new ClearanceError('OPERATION_STEP_CONFLICT', 'A different signed transaction already belongs to this step', 409);
      }
      if (step.state !== 'prepared' && step.state !== 'submitted') return replyWithStep(reply, operationId, step);

      let submission;
      if (step.state === 'prepared') {
        if (!signedJson) throw new ClearanceError('REGISTRY_SIGNATURE_REQUIRED', 'Sign the prepared registry update first', 409);
        submission = await registry.validateSubmission(account, effect, signedJson);
        await operations.recordSubmission(account, operationId, step.step_number, submission.txHash, submission.signedJson, submission);
      } else {
        if (!step.submission_reference) throw new ClearanceError('MISSING_REGISTRY_SUBMISSION', 'The saved signed update is unavailable', 503);
        submission = registry.decodeSignedUpdate(account, effect, step.submission_reference);
        if (submission.txHash !== step.tx_hash) {
          throw new ClearanceError('REGISTRY_HASH_MISMATCH', 'The saved signed update does not match its transaction hash', 503);
        }
      }

      const observation = await registry.status(account, effect, effect, submission);
      if (observation.state === 'success' || observation.state === 'rejected' || observation.state === 'expired') {
        const receipt = observation.state === 'expired'
          ? { outcome: 'expired' as const, observedAtBlock: observation.observedAtBlock }
          : observation.state === 'rejected'
            ? { outcome: 'rejected' as const, block: observation.receipt.blockHash, errorCode: observation.errorCode, details: observation.receipt }
            : { outcome: 'success' as const, block: observation.receipt.blockHash, details: observation.receipt };
        await operations.recordFinalizedReceipt(account, operationId, step.step_number, submission.txHash, receipt);
        const stored = await readCurrentStep(account, operationId, stepNumber);
        return replyWithStep(reply, operationId, stored);
      }
      if (observation.state === 'not_found' && submission.expiresAt.getTime() > Date.now()) {
        await registry.broadcast(submission);
      }
      return replyWithStep(reply, operationId, { ...step, state: 'submitted', tx_hash: submission.txHash });
    },
  );
}
