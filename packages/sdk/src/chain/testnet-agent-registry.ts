import { createHash } from 'node:crypto';
import {
  AccountAddress,
  AccountTransactionType,
  CcdAmount,
  ContractAddress,
  ContractName,
  Energy,
  EntrypointName,
  Parameter,
  ReceiveName,
  RejectReasonTag,
  ReturnValue,
  serializeUpdateContractParameters,
  deserializeReceiveReturnValue,
  Transaction,
  TransactionEventTag,
  TransactionExpiry,
  TransactionHash,
  TransactionKindString,
  TransactionSummaryType,
  isRpcError,
} from '@concordium/web-sdk';
import type { BlockHash } from '@concordium/web-sdk';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { ClearanceError } from '../types.js';

const testnetGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const executionEnergy = 15_000n;
const transactionLifetimeMs = 120_000;
const keyRegistration = 'CIS-8.registerExternalKey';
const badgeRegistration = 'CIS-8004.register';

export interface TestnetAgentKey {
  namespace: 'eip155:84532' | 'solana:devnet';
  publicKeyHex: string;
}

interface RegistryInstance {
  index: bigint;
  moduleReference: string;
}

export interface TestnetRegistryDeployment {
  genesisHash: string;
  cis8: RegistryInstance;
  cis8004: RegistryInstance;
}

export interface RegistryUpdate {
  contractIndex: string;
  moduleReference: string;
  receiveName: typeof keyRegistration | typeof badgeRegistration;
  parameterHex: string;
}

export interface RegistryReceipt {
  blockHash: string;
  sender: string;
  costMicroCcd: string;
  tokenId?: string;
}

type SignedRegistryUpdate = {
  transaction: Transaction.Finalized;
  txHash: string;
  nonce: string;
  expiresAt: Date;
  signedJson: string;
};

type RegistryTransactionStatus =
  | { state: 'not_found' | 'received' | 'committed' }
  | { state: 'expired'; observedAtBlock: string }
  | { state: 'rejected'; errorCode: string; receipt: RegistryReceipt }
  | { state: 'success'; receipt: RegistryReceipt };

function externalKey(key: TestnetAgentKey) {
  const evm = key.namespace === 'eip155:84532';
  const pattern = evm ? /^(02|03)[0-9a-f]{64}$/ : /^[0-9a-f]{64}$/;
  if ((!evm && key.namespace !== 'solana:devnet') || !pattern.test(key.publicKeyHex)) {
    throw new ClearanceError('INVALID_EXTERNAL_KEY', 'Invalid public key for this network', 400);
  }
  return {
    namespace: key.namespace,
    key_type: evm ? 'secp256k1-compressed' : 'ed25519',
    public_key: [...Buffer.from(key.publicKeyHex, 'hex')],
  };
}

function matchesExternalKey(value: unknown, key: TestnetAgentKey): boolean {
  if (!value || typeof value !== 'object') return false;
  const expected = externalKey(key);
  const actual = value as Record<string, unknown>;
  return actual.namespace === expected.namespace && actual.key_type === expected.key_type &&
    Array.isArray(actual.public_key) && actual.public_key.length === expected.public_key.length &&
    actual.public_key.every((byte, index) => {
      const expectedByte = expected.public_key[index]!;
      return typeof byte === 'bigint' ? byte === BigInt(expectedByte) : byte === expectedByte;
    });
}

function parseAccount(address: string): AccountAddress.Type {
  try {
    return AccountAddress.fromBase58(address);
  } catch {
    throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected a Concordium account address', 400);
  }
}

export class TestnetAgentRegistry {
  private readonly schemas = new Map<string, ArrayBuffer>();

  constructor(
    private readonly client: ConcordiumGRPCNodeClient,
    private readonly deployment: TestnetRegistryDeployment,
  ) {}

  private async node<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (!isRpcError(error)) throw error;
      throw new ClearanceError('TESTNET_NODE_UNAVAILABLE', `Concordium Testnet request failed (${error.code})`, 503);
    }
  }

  private async finalizedBlock() {
    const consensus = await this.node(() => this.client.getConsensusStatus());
    if (this.deployment.genesisHash !== testnetGenesis || consensus.genesisBlock.toString() !== testnetGenesis) {
      throw new ClearanceError('WRONG_CHAIN', 'Concordium Testnet genesis mismatch', 503);
    }
    return consensus.lastFinalizedBlock;
  }

  private target(receiveName: RegistryUpdate['receiveName']) {
    return receiveName === keyRegistration
      ? { name: 'CIS-8', ...this.deployment.cis8 }
      : { name: 'CIS-8004', ...this.deployment.cis8004 };
  }

  private async instance(target: RegistryInstance & { name: string }, block: BlockHash.Type) {
    const address = ContractAddress.create(target.index, 0n);
    const info = await this.node(() => this.client.getInstanceInfo(address, block));
    if (info.name.toString() !== `init_${target.name}` || info.sourceModule.toString() !== target.moduleReference) {
      throw new ClearanceError('WRONG_REGISTRY_INSTANCE', `${target.name} does not match the configured Testnet module`, 503);
    }
    return { address, info };
  }

  private async schema(target: RegistryInstance & { name: string }, block: BlockHash.Type) {
    const { address, info } = await this.instance(target, block);
    const cached = this.schemas.get(target.moduleReference);
    if (cached) return { address, schema: cached };
    const schema = await this.node(() => this.client.getEmbeddedSchema(info.sourceModule, block));
    if (schema?.type !== 'versioned') {
      throw new ClearanceError('REGISTRY_SCHEMA_UNAVAILABLE', `${target.name} schema is unavailable`, 503);
    }
    this.schemas.set(target.moduleReference, schema.buffer);
    return { address, schema: schema.buffer };
  }

  private parameter(receiveName: `${string}.${string}`, value: unknown, schema: ArrayBuffer) {
    const [contract, entrypoint] = receiveName.split('.') as [string, string];
    return serializeUpdateContractParameters(ContractName.fromString(contract), EntrypointName.fromString(entrypoint), value, schema);
  }

  private externalReference(key: TestnetAgentKey) {
    return {
      contract_address: { index: Number(this.deployment.cis8.index), subindex: 0 },
      kind: { Cis8: [externalKey(key)] },
    };
  }

  private checkedTarget(update: RegistryUpdate) {
    const target = this.target(update.receiveName);
    if (update.contractIndex !== target.index.toString() || update.moduleReference !== target.moduleReference) {
      throw new ClearanceError('REGISTRY_INTENT_MISMATCH', 'The registry deployment changed after the operation was created', 409);
    }
    return target;
  }

  private async dryRun(address: string, update: RegistryUpdate, block: BlockHash.Type) {
    const { address: contract } = await this.instance(this.checkedTarget(update), block);
    const result = await this.node(() => this.client.invokeContract({
      contract,
      invoker: parseAccount(address),
      method: ReceiveName.fromString(update.receiveName),
      parameter: Parameter.fromHexString(update.parameterHex),
    }, block));
    if (result.tag !== 'success') {
      const reason = result.reason?.tag === RejectReasonTag.RejectedReceive ? ` (${result.reason.rejectReason})` : '';
      throw new ClearanceError('REGISTRY_UPDATE_REJECTED', `The Testnet registry rejected ${update.receiveName}${reason}`, 422);
    }
    if (result.usedEnergy.value > executionEnergy) {
      throw new ClearanceError('REGISTRY_ENERGY_LIMIT', 'The registry update exceeds the execution energy limit', 422);
    }
    return result.usedEnergy.value;
  }

  async prepareKeyRegistration(address: string, key: TestnetAgentKey, signatureHex: string) {
    const external_key = externalKey(key);
    const evm = key.namespace === 'eip155:84532';
    const signaturePattern = evm ? /^[0-9a-f]{130}$/ : /^[0-9a-f]{128}$/;
    if (!signaturePattern.test(signatureHex)) {
      throw new ClearanceError('INVALID_EXTERNAL_KEY_PROOF', 'Invalid signature encoding for this network', 400);
    }
    const block = await this.finalizedBlock();
    const target = this.target(keyRegistration);
    const { schema } = await this.schema(target, block);
    const parameter = this.parameter(keyRegistration, {
      external_key,
      proof: {
        scheme: evm ? 'ethereum-personal-sign' : 'solana-ed25519',
        signature: [...Buffer.from(signatureHex, 'hex')],
      },
      metadata: [],
    }, schema);
    const update: RegistryUpdate = {
      contractIndex: target.index.toString(), moduleReference: target.moduleReference,
      receiveName: keyRegistration, parameterHex: Parameter.toHexString(parameter),
    };
    const estimatedEnergy = await this.dryRun(address, update, block);
    return { ...update, preflightBlock: block.toString(), estimatedExecutionEnergy: estimatedEnergy.toString() };
  }

  async prepareBadgeRegistration(key: TestnetAgentKey) {
    const block = await this.finalizedBlock();
    const target = this.target(badgeRegistration);
    const { schema } = await this.schema(target, block);
    const parameter = this.parameter(badgeRegistration, {
      agent_uri: { None: [] },
      metadata_hash: { None: [] },
      external_reference: { Some: [this.externalReference(key)] },
      initial_metadata: [],
    }, schema);
    return {
      contractIndex: target.index.toString(), moduleReference: target.moduleReference,
      receiveName: badgeRegistration, parameterHex: Parameter.toHexString(parameter),
    } satisfies RegistryUpdate;
  }

  async prepareSignable(address: string, update: RegistryUpdate) {
    const sender = parseAccount(address);
    const block = await this.finalizedBlock();
    const usedEnergy = await this.dryRun(address, update, block);
    const margin = usedEnergy / 5n > 300n ? usedEnergy / 5n : 300n;
    const paddedEnergy = usedEnergy + margin;
    const budget = paddedEnergy < executionEnergy ? paddedEnergy : executionEnergy;
    const { nonce, allFinal } = await this.node(() => this.client.getNextAccountNonce(sender));
    if (!allFinal) throw new ClearanceError('REGISTRY_SENDER_PENDING', 'Wait for the wallet’s existing transaction to finalize', 409);
    const expiry = TransactionExpiry.fromDate(new Date(Date.now() + transactionLifetimeMs));
    const signable = Transaction.updateContract({
      amount: CcdAmount.zero(),
      address: ContractAddress.create(BigInt(update.contractIndex), 0n),
      receiveName: ReceiveName.fromString(update.receiveName),
      message: Parameter.fromHexString(update.parameterHex),
    }, Energy.create(budget)).addMetadata({ sender, nonce, expiry }).build();
    return { signableJson: Transaction.toJSONString(signable), expiresAt: TransactionExpiry.toDate(expiry).toISOString() };
  }

  decodeSignedUpdate(address: string, update: RegistryUpdate, signedJson: string): SignedRegistryUpdate & { signable: Transaction.Signable } {
    const sender = parseAccount(address);
    const target = this.checkedTarget(update);
    try {
      const signable = Transaction.fromJSONString(signedJson, Transaction.signableFromJSON);
      const { payload, header } = signable;
      if (signable.version !== 0 || payload.type !== AccountTransactionType.Update ||
          !AccountAddress.equals(sender, header.sender) || header.executionEnergyAmount.value <= 0n ||
          header.executionEnergyAmount.value > executionEnergy ||
          !ContractAddress.equals(payload.address, ContractAddress.create(target.index, 0n)) ||
          payload.amount.microCcdAmount !== 0n || payload.receiveName.toString() !== update.receiveName ||
          Parameter.toHexString(payload.message) !== update.parameterHex) {
        throw new Error('Update payload does not match the intent');
      }
      const signatureCount = Object.values(signable.signature).reduce((count, credential) => count + Object.keys(credential).length, 0);
      if (signatureCount === 0 || BigInt(signatureCount) !== header.numSignatures) {
        throw new Error('Signature count does not match the transaction header');
      }
      const transaction = Transaction.finalize(signable);
      return {
        signable,
        transaction,
        // The v0 account hash helper in SDK 12 hashes the transaction without
        // the block item tag. SendBlockItem returns the hash including that tag.
        txHash: createHash('sha256').update(Transaction.serializeBlockItem(transaction)).digest('hex'),
        nonce: header.nonce.value.toString(),
        expiresAt: TransactionExpiry.toDate(header.expiry),
        signedJson: Transaction.toJSONString(signable),
      };
    } catch {
      throw new ClearanceError('REGISTRY_SIGNED_UPDATE_MISMATCH', 'The signed update does not match the saved registry step', 422);
    }
  }

  async validateSubmission(address: string, update: RegistryUpdate, signedJson: string): Promise<SignedRegistryUpdate> {
    const { signable, ...submission } = this.decodeSignedUpdate(address, update, signedJson);
    const validFor = submission.expiresAt.getTime() - Date.now();
    if (validFor <= 0 || validFor > transactionLifetimeMs) {
      throw new ClearanceError('REGISTRY_INVALID_EXPIRY', 'Prepare a fresh registry transaction before signing', 409);
    }
    const block = await this.finalizedBlock();
    await this.instance(this.checkedTarget(update), block);
    const sender = signable.header.sender;
    const account = await this.node(() => this.client.getAccountInfo(sender, block));
    if (signable.version !== 0 || account.accountAddress.toString() !== address ||
        !await Transaction.verifySignature(signable, signable.signature, account)) {
      throw new ClearanceError('REGISTRY_INVALID_SIGNATURE', 'Concordium account signature could not be verified', 422);
    }
    const { nonce, allFinal } = await this.node(() => this.client.getNextAccountNonce(sender));
    if (!allFinal || nonce.value.toString() !== submission.nonce) {
      throw new ClearanceError('REGISTRY_NONCE_UNAVAILABLE', 'Wait for finality or prepare a fresh registry transaction', 409);
    }
    return submission;
  }

  async broadcast(submission: SignedRegistryUpdate) {
    const hash = await this.node(() => this.client.sendTransaction(submission.transaction));
    if (hash.toString() !== submission.txHash) {
      throw new ClearanceError('REGISTRY_BROADCAST_HASH_MISMATCH', 'The node returned an unexpected transaction hash', 503);
    }
  }

  private async lookup(receiveName: `${string}.${string}`, target: RegistryInstance & { name: string }, value: unknown, block: BlockHash.Type) {
    const { address: contract, schema } = await this.schema(target, block);
    const result = await this.node(() => this.client.invokeContract({
      contract,
      method: ReceiveName.fromString(receiveName),
      parameter: this.parameter(receiveName, value, schema),
    }, block));
    if (result.tag !== 'success' || !result.returnValue) {
      throw new ClearanceError('REGISTRY_OWNERSHIP_UNVERIFIED', `Could not resolve ${target.name} ownership from the finalized block`, 503);
    }
    const [, entrypoint] = receiveName.split('.') as [string, string];
    return deserializeReceiveReturnValue(
      Uint8Array.from(ReturnValue.toBuffer(result.returnValue)).buffer, schema,
      ContractName.fromString(target.name), EntrypointName.fromString(entrypoint),
    ) as unknown;
  }

  private async verifyOwner(address: string, update: RegistryUpdate, key: TestnetAgentKey, block: BlockHash.Type) {
    if (update.receiveName === keyRegistration) {
      const result = await this.lookup('CIS-8.ownerOfKey', this.target(keyRegistration), { external_key: externalKey(key) }, block);
      const registration = (result as { Some?: Array<{ owner?: unknown; external_key?: unknown; status?: { Active?: unknown } }> })?.Some?.[0];
      if (registration?.owner === address && registration.status?.Active !== undefined && matchesExternalKey(registration.external_key, key)) return;
    } else {
      const result = await this.lookup('CIS-8004.agentByExternalReference', this.target(badgeRegistration), this.externalReference(key), block);
      type AgentView = {
        token_id?: unknown;
        owner_account?: unknown;
        status?: { Active?: unknown };
        external_reference?: { Some?: Array<{ contract_address: { index: unknown; subindex: unknown }; kind: { Cis8?: unknown[] } }> };
      };
      // The pinned Testnet module wraps the deployed lookup in an option.
      const agent = (result as { Some?: [AgentView] })?.Some?.[0];
      const reference = agent?.external_reference?.Some?.[0];
      if (agent?.owner_account === address && agent.status?.Active !== undefined && typeof agent.token_id === 'string' &&
          /^[0-9a-f]{16}$/.test(agent.token_id) && reference?.contract_address?.index?.toString() === this.deployment.cis8.index.toString() &&
          reference.contract_address.subindex?.toString() === '0' && matchesExternalKey(reference.kind?.Cis8?.[0], key)) {
        return agent.token_id;
      }
    }
    throw new ClearanceError('REGISTRY_OWNERSHIP_UNVERIFIED', 'The finalized registry record does not match the intended owner and key', 503);
  }

  async status(address: string, update: RegistryUpdate, key: TestnetAgentKey, submission: SignedRegistryUpdate): Promise<RegistryTransactionStatus> {
    const finalized = await this.finalizedBlock();
    const hash = TransactionHash.fromHexString(submission.txHash);
    const item = await this.node(() => this.client.getBlockItemStatus(hash).catch((error: unknown) => {
      if (isRpcError(error) && error.code === 'NOT_FOUND') return null;
      throw error;
    }));
    if (!item) {
      if (submission.expiresAt.getTime() <= Date.now()) {
        const { blockSlotTime } = await this.node(() => this.client.getBlockInfo(finalized));
        if (blockSlotTime >= submission.expiresAt) return { state: 'expired', observedAtBlock: finalized.toString() };
      }
      return { state: 'not_found' };
    }
    if (item.status !== 'finalized') return { state: item.status };

    const { summary, blockHash } = item.outcome;
    if (summary?.type !== TransactionSummaryType.AccountTransaction || summary.sender.toString() !== address) {
      throw new ClearanceError('REGISTRY_RECEIPT_MISMATCH', 'The finalized registry transaction has an unexpected sender', 422);
    }
    const receipt = { blockHash: blockHash.toString(), sender: address, costMicroCcd: summary.cost.toString() };
    if (summary.transactionType === TransactionKindString.Failed) {
      const reason = summary.rejectReason;
      const errorCode = reason?.tag === RejectReasonTag.RejectedReceive ? `RejectedReceive(${reason.rejectReason})` : reason?.tag ?? 'UNKNOWN';
      return { state: 'rejected', errorCode, receipt };
    }
    const target = this.checkedTarget(update);
    const contract = ContractAddress.create(target.index, 0n);
    if (summary.transactionType !== TransactionKindString.Update || !summary.events.some((event) => (
      event?.tag === TransactionEventTag.Updated && ContractAddress.equals(event.address, contract) &&
      event.receiveName.toString() === update.receiveName && event.amount.microCcdAmount === 0n &&
      Parameter.toHexString(event.message) === update.parameterHex
    ))) {
      throw new ClearanceError('REGISTRY_RECEIPT_MISMATCH', 'The finalized update does not match the intended registry action', 422);
    }
    const tokenId = await this.verifyOwner(address, update, key, blockHash);
    return { state: 'success', receipt: { ...receipt, ...(tokenId === undefined ? {} : { tokenId }) } };
  }
}
