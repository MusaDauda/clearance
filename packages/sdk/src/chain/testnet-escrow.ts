import {
  AccountAddress, CIS2Contract, ContractAddress, ContractEvent, ContractName, deserializeCIS2Event,
  deserializeReceiveReturnValue, EntrypointName, isRpcError, ModuleReference, Parameter, ReceiveName, ReturnValue,
  serializeUpdateContractParameters, TransactionEventTag, TransactionHash, TransactionKindString, TransactionSummaryType,
} from '@concordium/web-sdk';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { ClearanceError } from '../types.js';

const testnetGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const escrowName = ContractName.fromString('clearance_escrow');
const methods = {
  lock: 'lock_escrow',
  commit: 'commit_delivery',
  release: 'reveal_delivery',
  refund: 'claim_timeout_refund',
} as const;

export interface TestnetEscrowDeployment {
  readonly escrow: { index: bigint; moduleReference: string };
  readonly token: { index: bigint; moduleReference: string };
}

export interface ExpectedEscrowMovement {
  readonly phase: keyof typeof methods;
  readonly txHash: string;
  readonly orderId: string;
  readonly buyer: string;
  readonly seller: string;
  readonly sender?: string;
  readonly sellerBadgeId: string;
  readonly amountMinor: string;
  readonly parameterHex: string;
}

export interface TestnetEscrowLock {
  readonly orderId: string;
  readonly buyer: string;
  readonly seller: string;
  readonly sellerBadgeId: string;
  readonly agentPublicKeyHex: string;
  readonly domainSha256: string;
  readonly deliverySchemaSha256: string;
  readonly requiredField: string;
  readonly amountMinor: string;
  readonly categoryBit: number;
  readonly slaSeconds: number;
  readonly expiresAt: string;
}

export interface TestnetEscrowCommit {
  readonly orderId: string;
  readonly seller: string;
  readonly committedPayloadSha256: string;
  readonly expiresAt: string;
}

export interface TestnetEscrowReveal {
  readonly orderId: string;
  readonly seller: string;
  readonly payloadPreimageHex: string;
  readonly schemaSha256: string;
  readonly committedPayloadSha256?: string;
  readonly expiresAt: string;
}

export interface TestnetEscrowRefund {
  readonly orderId: string;
  readonly caller: string;
  readonly expiresAt: string;
}

function mismatch(message: string): never {
  throw new ClearanceError('ESCROW_RECEIPT_MISMATCH', message, 422);
}

function parseMovement(intent: ExpectedEscrowMovement) {
  if (!Object.hasOwn(methods, intent.phase) || !/^[0-9a-f]{64}$/.test(intent.txHash) ||
      !/^(?:0|[1-9][0-9]{0,19})$/.test(intent.orderId) || !/^[1-9][0-9]{0,19}$/.test(intent.amountMinor) ||
      !/^(?:[0-9a-f]{2}){8,65535}$/.test(intent.parameterHex) || !intent.sellerBadgeId) {
    throw new ClearanceError('INVALID_ESCROW_INTENT', 'Expected a typed escrow movement with exact contract parameters', 400);
  }
  const amount = BigInt(intent.amountMinor);
  if (amount > 0xffffffffffffffffn || Buffer.from(intent.parameterHex.slice(0, 16), 'hex').readBigUInt64LE() !== BigInt(intent.orderId)) {
    throw new ClearanceError('INVALID_ESCROW_INTENT', 'Order or amount does not fit the escrow intent', 400);
  }
  try {
    return {
      amount,
      buyer: AccountAddress.fromBase58(intent.buyer),
      seller: AccountAddress.fromBase58(intent.seller),
      sender: intent.sender ? AccountAddress.fromBase58(intent.sender) : undefined,
    };
  } catch {
    throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected Concordium buyer and seller addresses', 400);
  }
}

export class TestnetEscrowVerifier {
  constructor(private readonly client: ConcordiumGRPCNodeClient, private readonly deployment: TestnetEscrowDeployment) {}

  async getNodeSlotTime(): Promise<Date> {
    const { genesisBlock, lastFinalizedBlock } = await this.client.getConsensusStatus();
    if (genesisBlock.toString() !== testnetGenesis) {
      throw new ClearanceError('WRONG_CHAIN', 'Concordium Testnet genesis mismatch', 503);
    }
    const { blockSlotTime } = await this.client.getBlockInfo(lastFinalizedBlock);
    return blockSlotTime;
  }

  private async prepareContractCall(
    methodKey: keyof typeof methods,
    invoker: AccountAddress.Type,
    expiresAt: string,
    buildPayload: (expiryMs: number) => Record<string, unknown>,
  ) {
    const expiry = Date.parse(expiresAt);
    if (!Number.isFinite(expiry)) {
      throw new ClearanceError('INVALID_ESCROW_INTENT', 'Invalid escrow expiry timestamp', 400);
    }
    try {
      const { genesisBlock, lastFinalizedBlock: block } = await this.client.getConsensusStatus();
      if (genesisBlock.toString() !== testnetGenesis) throw new ClearanceError('WRONG_CHAIN', 'Concordium Testnet genesis mismatch', 503);
      const contract = ContractAddress.create(this.deployment.escrow.index, 0n);
      const ref = ModuleReference.fromHexString(this.deployment.escrow.moduleReference);
      const [instance, schema, { blockSlotTime }] = await Promise.all([
        this.client.getInstanceInfo(contract, block), this.client.getEmbeddedSchema(ref, block), this.client.getBlockInfo(block),
      ]);
      if (instance.name.toString() !== 'init_clearance_escrow' || instance.sourceModule.toString() !== ref.toString() || schema?.type !== 'versioned') {
        throw new ClearanceError('WRONG_ESCROW_DEPLOYMENT', 'The escrow does not match the pinned Testnet deployment', 503);
      }
      if (expiry <= Date.now() || expiry <= blockSlotTime.getTime() || expiry - blockSlotTime.getTime() > 35_000) {
        throw new ClearanceError('ESCROW_LOCK_EXPIRY', 'The transaction expiry must be within the contract’s 35-second window', 409);
      }
      const entrypoint = EntrypointName.fromString(methods[methodKey]);
      const parameter = serializeUpdateContractParameters(escrowName, entrypoint, buildPayload(expiry), schema.buffer);
      const method = ReceiveName.fromString(`${escrowName}.${methods[methodKey]}`);
      const result = await this.client.invokeContract({ contract, invoker, method, parameter }, block);
      if (result.tag !== 'success') {
        throw new ClearanceError('ESCROW_LOCK_REJECTED', 'The Testnet contracts rejected this order in preflight', 422);
      }
      return {
        contractIndex: this.deployment.escrow.index.toString(), moduleReference: ref.toString(),
        receiveName: method.toString(), parameterHex: Parameter.toHexString(parameter),
        expiry: new Date(expiry).toISOString(), preflightBlock: block.toString(),
        estimatedExecutionEnergy: result.usedEnergy.value.toString(),
      };
    } catch (error) {
      if (error instanceof ClearanceError) throw error;
      throw new ClearanceError('ESCROW_PREFLIGHT_UNAVAILABLE', 'Could not prepare the escrow call against Concordium Testnet', 503);
    }
  }

  async prepareLock(intent: TestnetEscrowLock) {
    const uint64 = /^(?:0|[1-9][0-9]{0,19})$/;
    const mask = intent.categoryBit >>> 0;
    const expiry = Date.parse(intent.expiresAt);
    if (!uint64.test(intent.orderId) || !uint64.test(intent.amountMinor) || BigInt(intent.orderId) > 0xffffffffffffffffn ||
        BigInt(intent.amountMinor) < 1n || BigInt(intent.amountMinor) > 0xffffffffffffffffn ||
        !/^(?:[0-9a-f]{64}|0[23][0-9a-f]{64})$/.test(intent.agentPublicKeyHex) ||
        ![intent.domainSha256, intent.deliverySchemaSha256].every(hash => /^[0-9a-f]{64}$/.test(hash)) ||
        !intent.sellerBadgeId || intent.sellerBadgeId.length > 256 || !intent.requiredField || Buffer.byteLength(intent.requiredField) > 256 ||
        mask !== intent.categoryBit || mask === 0 || (mask & (mask - 1)) !== 0 ||
        !Number.isInteger(intent.slaSeconds) || intent.slaSeconds < 10 || intent.slaSeconds > 86400 || !Number.isFinite(expiry)) {
      throw new ClearanceError('INVALID_ESCROW_INTENT', 'The order cannot be encoded for the Testnet escrow', 400);
    }
    let invoker: AccountAddress.Type;
    try {
      invoker = AccountAddress.fromBase58(intent.buyer);
      AccountAddress.fromBase58(intent.seller);
    } catch {
      throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected Concordium buyer and seller addresses', 400);
    }
    const bytes = (hex: string) => [...Buffer.from(hex, 'hex')];
    return this.prepareContractCall('lock', invoker, intent.expiresAt, (expiryMs) => ({
      order_id: BigInt(intent.orderId), sub_agent_key: bytes(intent.agentPublicKeyHex), seller_account: intent.seller,
      seller_badge_id: intent.sellerBadgeId, domain_hash: bytes(intent.domainSha256),
      amount_minor: BigInt(intent.amountMinor), category_bit: mask, expected_schema_hash: bytes(intent.deliverySchemaSha256),
      required_field_marker: [...Buffer.from(intent.requiredField)], sla_duration_secs: BigInt(intent.slaSeconds),
      tx_expiry_timestamp: new Date(expiryMs).toISOString(),
    }));
  }

  async prepareCommit(intent: TestnetEscrowCommit) {
    if (!/^(?:0|[1-9][0-9]{0,19})$/.test(intent.orderId) || BigInt(intent.orderId) > 0xffffffffffffffffn ||
        !/^[0-9a-f]{64}$/.test(intent.committedPayloadSha256)) {
      throw new ClearanceError('INVALID_ESCROW_INTENT', 'Invalid escrow commit intent', 400);
    }
    let invoker: AccountAddress.Type;
    try {
      invoker = AccountAddress.fromBase58(intent.seller);
    } catch {
      throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected Concordium seller address', 400);
    }
    return this.prepareContractCall('commit', invoker, intent.expiresAt, () => ({
      order_id: BigInt(intent.orderId),
      committed_payload_sha256: [...Buffer.from(intent.committedPayloadSha256, 'hex')],
    }));
  }

  async prepareReveal(intent: TestnetEscrowReveal) {
    if (!/^(?:0|[1-9][0-9]{0,19})$/.test(intent.orderId) || BigInt(intent.orderId) > 0xffffffffffffffffn ||
        !/^(?:[0-9a-f]{2})+$/.test(intent.payloadPreimageHex) || !/^[0-9a-f]{64}$/.test(intent.schemaSha256) ||
        (intent.committedPayloadSha256 !== undefined && !/^[0-9a-f]{64}$/.test(intent.committedPayloadSha256))) {
      throw new ClearanceError('INVALID_ESCROW_INTENT', 'Invalid escrow reveal intent', 400);
    }
    let invoker: AccountAddress.Type;
    try {
      invoker = AccountAddress.fromBase58(intent.seller);
    } catch {
      throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected Concordium seller address', 400);
    }
    return this.prepareContractCall('release', invoker, intent.expiresAt, () => ({
      order_id: BigInt(intent.orderId),
      payload_preimage_bytes: [...Buffer.from(intent.payloadPreimageHex, 'hex')],
      schema_hash: [...Buffer.from(intent.schemaSha256, 'hex')],
      committed_payload_sha256: intent.committedPayloadSha256
        ? { Some: [[...Buffer.from(intent.committedPayloadSha256, 'hex')]] }
        : { None: [] },
    }));
  }

  async prepareRefund(intent: TestnetEscrowRefund) {
    if (!/^(?:0|[1-9][0-9]{0,19})$/.test(intent.orderId) || BigInt(intent.orderId) > 0xffffffffffffffffn) {
      throw new ClearanceError('INVALID_ESCROW_INTENT', 'Invalid escrow refund intent', 400);
    }
    let invoker: AccountAddress.Type;
    try {
      invoker = AccountAddress.fromBase58(intent.caller);
    } catch {
      throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected Concordium caller address', 400);
    }
    return this.prepareContractCall('refund', invoker, intent.expiresAt, () => ({
      order_id: BigInt(intent.orderId),
    }));
  }

  async verifyMovement(intent: ExpectedEscrowMovement) {
    const { amount, buyer, seller, sender: overrideSender } = parseMovement(intent);
    try {
      const { genesisBlock } = await this.client.getConsensusStatus();
      if (genesisBlock.toString() !== testnetGenesis) {
        throw new ClearanceError('WRONG_CHAIN', 'Concordium Testnet genesis mismatch', 503);
      }
      const status = await this.client.getBlockItemStatus(TransactionHash.fromHexString(intent.txHash)).catch((error: unknown) => {
        if (isRpcError(error) && error.code === 'NOT_FOUND') return null;
        throw error;
      });
      if (status?.status !== 'finalized') {
        throw new ClearanceError('ESCROW_AWAITING_FINALITY', 'The escrow transaction has not finalized', 409);
      }
      const { summary, blockHash } = status.outcome;
      const escrow = ContractAddress.create(this.deployment.escrow.index, 0n);
      const token = ContractAddress.create(this.deployment.token.index, 0n);
      const expectedSender =
        intent.phase === 'commit' || intent.phase === 'release'
          ? seller
          : intent.phase === 'refund'
            ? (overrideSender ?? buyer)
            : buyer;
      if (summary?.type !== TransactionSummaryType.AccountTransaction || summary.transactionType !== TransactionKindString.Update ||
          !AccountAddress.equals(summary.sender, expectedSender)) mismatch('Expected a successful update by the intended wallet');
      const expectedMethod = `${escrowName}.${methods[intent.phase]}`;
      if (!summary.events.some(event => event?.tag === TransactionEventTag.Updated && ContractAddress.equals(event.address, escrow) &&
          event.receiveName.toString() === expectedMethod && Parameter.toHexString(event.message) === intent.parameterHex &&
          event.amount.microCcdAmount === 0n)) mismatch('The finalized update differs from the intended escrow action');

      const [escrowInfo, tokenInfo, block] = await Promise.all([
        this.client.getInstanceInfo(escrow, blockHash), this.client.getInstanceInfo(token, blockHash), this.client.getBlockInfo(blockHash),
      ]);
      if (escrowInfo.name.toString() !== 'init_clearance_escrow' || escrowInfo.sourceModule.toString() !== this.deployment.escrow.moduleReference ||
          tokenInfo.name.toString() !== 'init_clearance_cis2_teurq' || tokenInfo.sourceModule.toString() !== this.deployment.token.moduleReference) {
        throw new ClearanceError('WRONG_ESCROW_DEPLOYMENT', 'The receipt instances differ from the configured Testnet modules', 503);
      }

      const from = (intent.phase === 'lock' ? buyer : intent.phase === 'commit' ? seller : escrow).toString();
      const to = (intent.phase === 'lock' || intent.phase === 'commit' ? escrow : intent.phase === 'release' ? seller : buyer).toString();
      if (intent.phase !== 'commit') {
        const logs = summary.events.flatMap(event => event?.tag === TransactionEventTag.Updated && ContractAddress.equals(event.address, token) &&
          event.receiveName.toString() === 'clearance_cis2_teurq.transfer' ? event.events : []);
        if (logs.length !== 1) mismatch('Expected one tEURQ transfer trace');
        const log = logs[0]!;
        const transfer = deserializeCIS2Event(log);
        if (transfer.type !== 0 || ContractEvent.toBuffer(log)[1] !== 0 ||
            transfer.from.toString() !== from || transfer.to.toString() !== to || transfer.tokenAmount !== amount) {
          mismatch('Unexpected tEURQ transfer token, amount or counterparties');
        }
      }

      const outcome = intent.phase === 'lock'
        ? 'locked'
        : intent.phase === 'commit'
          ? 'committed'
          : intent.phase === 'release'
            ? 'released'
            : 'refunded';
      if (intent.phase === 'release' || intent.phase === 'refund') {
        const view = EntrypointName.fromString('get_escrow_receipt');
        const schema = await this.client.getEmbeddedSchema(ModuleReference.fromHexString(this.deployment.escrow.moduleReference), blockHash);
        if (schema?.type !== 'versioned') throw new ClearanceError('ESCROW_SCHEMA_UNAVAILABLE', 'The pinned escrow schema could not be loaded', 503);
        const parameter = serializeUpdateContractParameters(escrowName, view, { order_id: BigInt(intent.orderId) }, schema.buffer);
        const result = await this.client.invokeContract({
          contract: escrow, method: ReceiveName.fromString('clearance_escrow.get_escrow_receipt'), parameter,
        }, blockHash);
        if (result.tag !== 'success' || !result.returnValue) mismatch('The escrow has no matching settled receipt');
        const receipt = deserializeReceiveReturnValue(Uint8Array.from(ReturnValue.toBuffer(result.returnValue)).buffer,
          schema.buffer, escrowName, view) as {
          order_id: bigint; buyer_principal: string; seller_account: string; seller_badge_id: string;
          amount_minor: bigint; outcome: { Released?: unknown; SlashedTimeout?: unknown };
        };
        if (receipt.order_id.toString() !== intent.orderId || receipt.buyer_principal !== intent.buyer ||
            receipt.seller_account !== intent.seller || receipt.seller_badge_id !== intent.sellerBadgeId ||
            receipt.amount_minor.toString() !== intent.amountMinor ||
            (outcome === 'released' ? receipt.outcome.Released : receipt.outcome.SlashedTimeout) === undefined) {
          mismatch('The stored escrow receipt differs from the expected order');
        }
      }
      const cis2 = await CIS2Contract.create(this.client, token);
      const balances = async (at: typeof blockHash) => {
        const [buyerBalance, escrowBalance, sellerBalance] = await Promise.all(
          [buyer, escrow, seller].map(address => cis2.balanceOf({ address, tokenId: '' }, at)),
        );
        return { buyer: buyerBalance!.toString(), escrow: escrowBalance!.toString(), seller: sellerBalance!.toString() };
      };
      const [balancesBeforeMinor, balancesAfterMinor] = await Promise.all([balances(block.blockParent), balances(blockHash)]);
      return {
        txHash: intent.txHash, orderId: intent.orderId, outcome, from, to, amountMinor: intent.amountMinor,
        blockHash: blockHash.toString(), blockTime: block.blockSlotTime.toISOString(),
        feeMicroCcd: summary.cost.toString(), balancesBeforeMinor, balancesAfterMinor,
      };
    } catch (error) {
      if (error instanceof ClearanceError) throw error;
      throw new ClearanceError('ESCROW_VERIFICATION_UNAVAILABLE', 'Could not verify the movement against Concordium Testnet', 503);
    }
  }
}
