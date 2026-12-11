import { createHash } from 'node:crypto';
import {
  AccountAddress,
  buildBasicAccountSigner,
  CcdAmount,
  CIS2Contract,
  ContractAddress,
  ContractEvent,
  ContractName,
  DataBlob,
  Energy,
  EntrypointName,
  deserializeCIS2Event,
  ModuleReference,
  Parameter,
  ReceiveName,
  SequenceNumber,
  serializeUpdateContractParameters,
  Transaction,
  TransactionExpiry,
  TransactionHash,
  TransactionEventTag,
  TransactionKindString,
  RejectReasonTag,
  TransactionSummaryType,
  isRpcError,
  verifyMessageSignature,
  type AccountTransactionSignature,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { canonicalizeJson, sha256Hex } from '../crypto/jcs.js';
import { ClearanceError } from '../types.js';
import { TestnetAgentRegistry, type TestnetRegistryDeployment } from './testnet-agent-registry.js';
import { TestnetEscrowVerifier, type TestnetEscrowDeployment } from './testnet-escrow.js';

export interface LiveConsensusSnapshot {
  readonly live: boolean;
  readonly network: 'testnet' | 'mainnet';
  readonly grpcEndpoint: string;
  readonly protocolVersion: string;
  readonly genesisBlock: string;
  readonly lastFinalizedBlock: string;
  readonly lastFinalizedBlockHeight: number;
  readonly bestBlock: string;
  readonly pltTokens: string[];
  readonly identityProviders: Array<{ id: number; name: string }>;
  readonly ccdscanBaseUrl: string;
  readonly fetchedAtIso: string;
  readonly fallbackReason?: string;
}

export interface LiveAccountLookupResult {
  readonly validFormat: boolean;
  readonly foundOnChain: boolean;
  readonly address: string;
  readonly network: 'testnet' | 'mainnet';
  readonly totalMicroCcd: string;
  readonly availableMicroCcd: string;
  readonly stakedMicroCcd: string;
  readonly nextNonce: number;
  readonly credentialsCount: number;
  readonly ccdscanUrl: string;
  readonly note?: string;
}

export interface LiveTransactionLookupResult {
  readonly foundOnChain: boolean;
  readonly txHash: string;
  readonly status: 'received' | 'committed' | 'finalized' | 'not_found';
  readonly executionOutcome: 'success' | 'rejected' | 'unknown' | null;
  readonly rejectReason: string | null;
  readonly transactionType: string | null;
  readonly failedTransactionType: string | null;
  readonly sender: string | null;
  readonly target: string | null;
  readonly entrypoint: string | null;
  readonly tokenEvents: Array<{
    readonly standard: 'CIS-2';
    readonly contract: string;
    readonly eventType: string;
    readonly tokenId: string | null;
    readonly amount: string | null;
    readonly from: string | null;
    readonly to: string | null;
    readonly owner: string | null;
  }>;
  readonly blockHashes: string[];
  readonly costMicroCcd: string | null;
  readonly feePayerAccount?: string | null;
  readonly sponsorFeeMicroCcd?: string | null;
  readonly summary: string;
  readonly ccdscanUrl: string;
}

export interface PrepareConcordiumTxInput {
  readonly senderAddress: string;
  readonly sponsorAddress?: string;
  readonly sponsorPrivateKeyHex?: string;
  readonly kind: 'register_data' | 'update_contract';
  readonly anchorTag?: string;
  readonly anchorPayload?: Record<string, unknown>;
  readonly contractIndex?: number;
  readonly contractSubindex?: number;
  readonly receiveName?: string;
  readonly parameterHex?: string;
  readonly amountMicroCcd?: number;
  readonly maxEnergy?: number;
  readonly expirySeconds?: number;
}

export interface TestnetTeurqDeployment {
  readonly genesisHash: string;
  readonly moduleReference: string;
  readonly index: bigint;
}

const TEURQ_MINT_ENTRYPOINT = 'clearance_cis2_teurq.faucet_mint';
const MAX_TEURQ_MINT_MINOR = 10_000_000_000n;
const CIS2_MINT_EVENT = 1; // SDK's decoded CIS-2 event type.

export function encodeTeurqMintAmount(amountMinor: bigint): string {
  if (amountMinor < 1n || amountMinor > MAX_TEURQ_MINT_MINOR) {
    throw new ClearanceError('INVALID_MINT_AMOUNT', 'Expected 1 to 10000000000 tEURQ minor units', 400);
  }
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(amountMinor);
  return bytes.toString('hex');
}

function parseTeurqAccount(address: string): AccountAddress.Type {
  try {
    return AccountAddress.fromBase58(address);
  } catch {
    throw new ClearanceError('INVALID_ACCOUNT_ADDRESS', 'Expected a Concordium account address', 400);
  }
}

export interface PreparedConcordiumTx {
  readonly protocolVersion: '10';
  readonly network: 'testnet' | 'mainnet';
  readonly sponsored: boolean;
  readonly senderAddress: string;
  readonly sponsorAddress: string | null;
  readonly nonce: number;
  readonly onChainAccountFound: boolean;
  readonly anchorDigestHex: string;
  readonly dataHex: string;
  readonly signableJson: string;
  readonly browserWalletRequest: {
    readonly type: 'RegisterData' | 'Update';
    readonly payload: Record<string, unknown>;
  };
  readonly ccdscanAccountUrl: string;
}

export class ConcordiumLiveBridge {
  private readonly host: string;
  private readonly port: number;
  private readonly network: 'testnet' | 'mainnet';
  private readonly timeoutMs: number;
  private sharedClient: ConcordiumGRPCNodeClient | null = null;
  private cachedConsensus: { expiresAtMs: number; snapshot: LiveConsensusSnapshot } | null = null;

  constructor(options: {
    host: string;
    port: number;
    network: 'testnet' | 'mainnet';
    timeoutMs?: number;
  }) {
    this.host = options.host;
    this.port = options.port;
    this.network = options.network;
    this.timeoutMs = options.timeoutMs ?? 3500;
  }

  get ccdscanBaseUrl(): string {
    return this.network === 'mainnet'
      ? 'https://ccdscan.io'
      : 'https://testnet.ccdscan.io';
  }

  private createClient(): ConcordiumGRPCNodeClient {
    if (!this.sharedClient) {
      this.sharedClient = new ConcordiumGRPCNodeClient(
        this.host,
        this.port,
        credentials.createSsl(),
        { timeout: this.timeoutMs },
      );
    }
    return this.sharedClient;
  }

  agentRegistry(deployment: TestnetRegistryDeployment): TestnetAgentRegistry {
    if (this.network !== 'testnet') throw new ClearanceError('WRONG_CHAIN', 'Agent registration requires Concordium Testnet', 503);
    return new TestnetAgentRegistry(this.createClient(), deployment);
  }

  escrowVerifier(deployment: TestnetEscrowDeployment) {
    if (this.network !== 'testnet') throw new ClearanceError('WRONG_CHAIN', 'The escrow verifier requires Testnet', 503);
    return new TestnetEscrowVerifier(this.createClient(), deployment);
  }

  async verifyWalletMessage(input: {
    genesisHash: string;
    address: string;
    message: string;
    signature: AccountTransactionSignature;
  }): Promise<boolean> {
    const address = parseTeurqAccount(input.address);
    const client = this.createClient();
    const info = await (async () => {
      try {
        const consensus = await client.getConsensusStatus();
        if (this.network !== 'testnet' || consensus.genesisBlock.toString() !== input.genesisHash) {
          throw new ClearanceError('WRONG_CHAIN', 'Concordium Testnet genesis mismatch', 503);
        }
        return await client.getAccountInfo(address, consensus.lastFinalizedBlock);
      } catch (error) {
        if (error instanceof ClearanceError) throw error;
        if (isRpcError(error) && error.code === 'NOT_FOUND') return null;
        throw new ClearanceError('TESTNET_NODE_UNAVAILABLE', 'Could not read wallet credentials from Concordium Testnet', 503);
      }
    })();
    // One account can have aliases. Use its canonical address as the authenticated principal.
    if (!info || info.accountAddress.toString() !== input.address) return false;
    return verifyMessageSignature(input.message, input.signature, info);
  }

  private async verifyTeurqDeployment(deployment: TestnetTeurqDeployment) {
    const client = this.createClient();
    const consensus = await client.getConsensusStatus();
    if (this.network !== 'testnet' || consensus.genesisBlock.toString() !== deployment.genesisHash) {
      throw new ClearanceError('WRONG_CHAIN', 'Concordium Testnet genesis mismatch', 503);
    }
    const contract = ContractAddress.create(deployment.index, 0n);
    const block = consensus.lastFinalizedBlock;
    const instance = await client.getInstanceInfo(contract, block);
    if (
      instance.name.toString() !== 'init_clearance_cis2_teurq' ||
      instance.sourceModule.toString() !== deployment.moduleReference ||
      !instance.methods.some((method) => method.toString() === TEURQ_MINT_ENTRYPOINT)
    ) {
      throw new ClearanceError('WRONG_TOKEN_INSTANCE', 'tEURQ contract does not match the deployment', 503);
    }
    return { client, contract, block };
  }

  async checkTeurqDeployment(deployment: TestnetTeurqDeployment) {
    const { block } = await this.verifyTeurqDeployment(deployment);
    return { latestBlockHash: block.toString() };
  }

  async getAgentBudget(address: string, key: string) {
    if (this.network !== 'testnet' || !/^(?:[a-f0-9]{64}|0[23][a-f0-9]{64})$/i.test(key))
      throw new ClearanceError('INVALID_AGENT', 'Expected a Testnet agent public key', 400);
    const account = parseTeurqAccount(address);
    const client = this.createClient();
    const block = (await client.getConsensusStatus()).lastFinalizedBlock;
    const length = Buffer.alloc(4);
    length.writeUInt32LE(key.length / 2);
    const result = await client.invokeContract({
      contract: ContractAddress.create(13385n, 0n),
      method: ReceiveName.fromString('agent_budget.view_budget'),
      parameter: Parameter.fromBuffer(Uint8Array.from(Buffer.concat([AccountAddress.toBuffer(account), length, Buffer.from(key, 'hex')])).buffer),
    }, block);
    if (result.tag !== 'success' || !result.returnValue) throw new ClearanceError('BUDGET_UNAVAILABLE', 'Budget lookup failed', 503);
    const data = Buffer.from(result.returnValue.buffer);
    if (data.length === 1 && data[0] === 0) return {budget:null};
    if (data.length !== 41 || data[0] !== 1) throw new ClearanceError('BUDGET_UNAVAILABLE', 'Unexpected contract response', 503);
    return {budget:{balance:data.readBigUInt64LE(1).toString(),auto:data.readBigUInt64LE(9).toString(),daily:data.readBigUInt64LE(17).toString()}};
  }

  async getTeurqBalance(deployment: TestnetTeurqDeployment, address: string) {
    const account = parseTeurqAccount(address);
    const { client, contract, block } = await this.verifyTeurqDeployment(deployment);
    const token = await CIS2Contract.create(client, contract);
    const balance = await token.balanceOf({ address: account, tokenId: '' }, block);
    return { balanceMinor: balance.toString(), blockHash: block.toString() };
  }

  async prepareTeurqFaucet(deployment: TestnetTeurqDeployment, address: string) {
    const account = parseTeurqAccount(address);
    const { client, contract, block } = await this.verifyTeurqDeployment(deployment);
    const receiveName = ReceiveName.fromString(TEURQ_MINT_ENTRYPOINT);
    const amountMinor = 1_000_000n;
    const parameter = Parameter.fromHexString(encodeTeurqMintAmount(amountMinor));
    const [schema, dryRun] = await Promise.all([
      client.getEmbeddedSchema(ModuleReference.fromHexString(deployment.moduleReference), block),
      client.invokeContract({ contract, invoker: account, method: receiveName, parameter }, block),
    ]);
    if (schema?.type !== 'versioned' || dryRun.tag !== 'success') {
      throw new ClearanceError('MINT_PREFLIGHT_FAILED', 'The wallet mint could not be prepared against the deployed contract', 422);
    }
    return {
      contractIndex: deployment.index.toString(),
      receiveName: receiveName.toString(),
      amountMinor: amountMinor.toString(),
      maxEnergy: '3000',
      schema: Buffer.from(schema.buffer).toString('base64'),
    };
  }

  async verifyTeurqMint(
    deployment: TestnetTeurqDeployment,
    expected: { txHash: string; address: string; amountMinor: bigint },
  ) {
    const parameter = encodeTeurqMintAmount(expected.amountMinor);
    const account = parseTeurqAccount(expected.address);
    const { client, contract } = await this.verifyTeurqDeployment(deployment);
    const hash = TransactionHash.fromHexString(expected.txHash);
    const status = await client.getBlockItemStatus(hash).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'NOT_FOUND') return undefined;
      throw error;
    });
    if (status?.status !== 'finalized') {
      throw new ClearanceError('MINT_AWAITING_FINALITY', 'Mint has not finalized', 409);
    }
    const { blockHash, summary } = status.outcome;
    if (
      summary?.type !== TransactionSummaryType.AccountTransaction ||
      summary.transactionType !== TransactionKindString.Update ||
      !AccountAddress.equals(summary.sender, account)
    ) {
      throw new ClearanceError('INVALID_MINT_RECEIPT', 'Expected a successful contract update by the mint recipient', 422);
    }
    const [update] = summary.events;
    if (
      summary.events.length !== 1 ||
      update?.tag !== TransactionEventTag.Updated ||
      !ContractAddress.equals(update.address, contract) ||
      update.receiveName.toString() !== TEURQ_MINT_ENTRYPOINT ||
      Parameter.toHexString(update.message) !== parameter
    ) {
      throw new ClearanceError('INVALID_MINT_RECEIPT', 'Finalized contract update does not match the requested mint', 422);
    }
    const hasMint = update.events.some((log) => {
      const event = deserializeCIS2Event(log);
      const tokenIdLength = ContractEvent.toBuffer(log)[1];
      return event.type === CIS2_MINT_EVENT &&
        tokenIdLength === 0 && event.tokenAmount === expected.amountMinor &&
        AccountAddress.instanceOf(event.owner) && AccountAddress.equals(event.owner, account);
    });
    if (!hasMint) {
      throw new ClearanceError('MINT_EVENT_MISSING', 'Finalized update did not emit the matching CIS-2 mint', 422);
    }

    const blockInfo = await client.getBlockInfo(blockHash);
    const token = await CIS2Contract.create(client, contract);
    const query = { address: account, tokenId: '' };
    const [before, after] = await Promise.all([
      token.balanceOf(query, blockInfo.blockParent),
      token.balanceOf(query, blockHash),
    ]);
    return {
      txHash: hash.toString(),
      blockHash: blockHash.toString(),
      blockTime: blockInfo.blockSlotTime.toISOString(),
      address: expected.address,
      contract: contract.toString(),
      mintedMinor: expected.amountMinor.toString(),
      balanceBeforeMinor: before.toString(),
      balanceAfterMinor: after.toString(),
      blockBalanceDeltaMinor: (after - before).toString(),
      userGasMicroCcd: summary.cost.toString(),
      ccdscanUrl: `${this.ccdscanBaseUrl}/?dcount=1&dentity=transaction&dhash=${hash}`,
    };
  }

  async getConsensusSnapshot(fallbackBlock?: {
    blockHash: string;
    blockHeight: number;
    genesisHash: string;
  }): Promise<LiveConsensusSnapshot> {
    const now = Date.now();
    if (this.cachedConsensus && now < this.cachedConsensus.expiresAtMs) {
      return this.cachedConsensus.snapshot;
    }

    try {
      const client = this.createClient();
      const status = await client.getConsensusStatus();

      const pltTokens: string[] = [];
      try {
        for await (const tok of client.getTokenList()) {
          const val = typeof tok === 'object' && tok && 'value' in tok ? String((tok as { value: unknown }).value) : String(tok);
          pltTokens.push(val);
          if (pltTokens.length >= 8) break;
        }
      } catch {
        // Optional Protocol 10 PLT list enumeration
      }

      const identityProviders: Array<{ id: number; name: string }> = [];
      try {
        for await (const ip of client.getIdentityProviders()) {
          identityProviders.push({
            id: Number(ip.ipIdentity),
            name: ip.ipDescription?.name ?? `IP #${ip.ipIdentity}`,
          });
          if (identityProviders.length >= 6) break;
        }
      } catch {
        // Optional identity provider enumeration
      }

      const snapshot: LiveConsensusSnapshot = {
        live: true,
        network: this.network,
        grpcEndpoint: `${this.host}:${this.port}`,
        protocolVersion: String(status.protocolVersion),
        genesisBlock: status.genesisBlock.toString(),
        lastFinalizedBlock: status.lastFinalizedBlock.toString(),
        lastFinalizedBlockHeight: Number(status.lastFinalizedBlockHeight),
        bestBlock: status.bestBlock.toString(),
        pltTokens,
        identityProviders,
        ccdscanBaseUrl: this.ccdscanBaseUrl,
        fetchedAtIso: new Date().toISOString(),
      };
      this.cachedConsensus = { expiresAtMs: now + 3_000, snapshot };
      return snapshot;
    } catch (err) {
      return {
        live: false,
        network: this.network,
        grpcEndpoint: `${this.host}:${this.port}`,
        protocolVersion: '10',
        genesisBlock: fallbackBlock?.genesisHash ?? '',
        lastFinalizedBlock: fallbackBlock?.blockHash ?? '',
        lastFinalizedBlockHeight: fallbackBlock?.blockHeight ?? 0,
        bestBlock: fallbackBlock?.blockHash ?? '',
        pltTokens: [],
        identityProviders: [],
        ccdscanBaseUrl: this.ccdscanBaseUrl,
        fetchedAtIso: new Date().toISOString(),
        fallbackReason: err instanceof Error ? err.message : 'grpc_unreachable',
      };
    }
  }

  async lookupAccount(addressInput: string): Promise<LiveAccountLookupResult> {
    const trimmed = addressInput.trim();
    let parsed: AccountAddress.Type;
    try {
      parsed = AccountAddress.fromBase58(trimmed);
    } catch {
      throw new ClearanceError(
        'INVALID_CONCORDIUM_ADDRESS',
        'Invalid Concordium Base58Check account address',
        400,
      );
    }

    const ccdscanUrl = `${this.ccdscanBaseUrl}/?dcount=1&dentity=account&daddress=${encodeURIComponent(trimmed)}`;
    try {
      const client = this.createClient();
      const [info, nonceInfo] = await Promise.all([
        client.getAccountInfo(parsed),
        client.getNextAccountNonce(parsed),
      ]);

      const totalMicro = info.accountAmount.microCcdAmount;
      const stakedMicro =
        'accountBaker' in info && info.accountBaker
          ? info.accountBaker.stakedAmount.microCcdAmount
          : 'accountDelegation' in info && info.accountDelegation
            ? info.accountDelegation.stakedAmount.microCcdAmount
            : 0n;
      const availMicro = totalMicro > stakedMicro ? totalMicro - stakedMicro : 0n;

      return {
        validFormat: true,
        foundOnChain: true,
        address: trimmed,
        network: this.network,
        totalMicroCcd: totalMicro.toString(),
        availableMicroCcd: availMicro.toString(),
        stakedMicroCcd: stakedMicro.toString(),
        nextNonce: Number(nonceInfo.nonce.value),
        credentialsCount: Object.keys(info.accountCredentials).length,
        ccdscanUrl,
      };
    } catch (err) {
      if (isRpcError(err) && err.code.toUpperCase() === 'NOT_FOUND') {
        return {
          validFormat: true,
          foundOnChain: false,
          address: trimmed,
          network: this.network,
          totalMicroCcd: '0',
          availableMicroCcd: '0',
          stakedMicroCcd: '0',
          nextNonce: 1,
          credentialsCount: 0,
          ccdscanUrl,
          note: `Account has not been initialized on Concordium ${this.network} yet. Fund it via Concordium Browser Wallet to broadcast live transactions.`,
        };
      }

      throw new ClearanceError(
        'TESTNET_NODE_UNAVAILABLE',
        'Could not query account information from Concordium Testnet',
        503,
        'Retry after the configured Concordium node is reachable.',
      );
    }
  }

  async lookupTransaction(txHashHex: string): Promise<LiveTransactionLookupResult> {
    const clean = txHashHex.trim().replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) {
      throw new ClearanceError(
        'INVALID_TRANSACTION_HASH',
        'Transaction hash must be a 64-character hex string',
        400,
      );
    }
    const ccdscanUrl = `${this.ccdscanBaseUrl}/?dcount=1&dentity=transaction&dhash=${clean}`;

    const hash = TransactionHash.fromHexString(clean);
    let status: Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>> | undefined;
    try {
      status = await this.createClient().getBlockItemStatus(hash);
    } catch (err) {
      if (isRpcError(err) && err.code.toUpperCase() === 'NOT_FOUND') {
        return {
          foundOnChain: false,
          txHash: clean,
          status: 'not_found',
          executionOutcome: null,
          rejectReason: null,
          transactionType: null,
          failedTransactionType: null,
          sender: null,
          target: null,
          entrypoint: null,
          tokenEvents: [],
          blockHashes: [],
          costMicroCcd: null,
          summary: 'Not found on the queried Concordium node',
          ccdscanUrl,
        };
      }

      throw new ClearanceError(
        'TESTNET_NODE_UNAVAILABLE',
        'Could not query transaction status from Concordium Testnet',
        503,
        'Retry after the configured Concordium node is reachable.',
      );
    }

    if (!status) {
      return {
        foundOnChain: false,
        txHash: clean,
        status: 'not_found',
        executionOutcome: null,
        rejectReason: null,
        transactionType: null,
        failedTransactionType: null,
        sender: null,
        target: null,
        entrypoint: null,
        tokenEvents: [],
        blockHashes: [],
        costMicroCcd: null,
        summary: 'Not found on the queried Concordium node',
        ccdscanUrl,
      };
    }

    if (status.status === 'received') {
      return {
        foundOnChain: true,
        txHash: clean,
        status: 'received',
        executionOutcome: null,
        rejectReason: null,
        transactionType: null,
        failedTransactionType: null,
        sender: null,
        target: null,
        entrypoint: null,
        tokenEvents: [],
        blockHashes: [],
        costMicroCcd: null,
        summary: 'Received in Concordium node mempool; awaiting block inclusion',
        ccdscanUrl,
      };
    }
    if (status.status === 'committed') {
      const hashes = status.outcomes.map(({ blockHash }) => blockHash.toString());
      return {
        foundOnChain: true,
        txHash: clean,
        status: 'committed',
        executionOutcome: null,
        rejectReason: null,
        transactionType: null,
        failedTransactionType: null,
        sender: null,
        target: null,
        entrypoint: null,
        tokenEvents: [],
        blockHashes: hashes,
        costMicroCcd: null,
        summary: `Committed in ${hashes.length} block(s); awaiting BFT finalization`,
        ccdscanUrl,
      };
    }
    const outcome = status.outcome;
    const costMicroCcd =
      outcome.summary && 'cost' in outcome.summary
        ? String(outcome.summary.cost)
        : null;
    let executionOutcome: LiveTransactionLookupResult['executionOutcome'] = 'unknown';
    let rejectReason: string | null = null;
    let transactionType: string | null = null;
    let failedTransactionType: string | null = null;
    let sender: string | null = null;
    let target: string | null = null;
    let entrypoint: string | null = null;
    const tokenEvents: Array<LiveTransactionLookupResult['tokenEvents'][number]> = [];
    if (outcome.summary) {
      executionOutcome = 'success';
      if (outcome.summary.type === TransactionSummaryType.AccountTransaction) {
        const accountSummary = outcome.summary;
        transactionType = accountSummary.transactionType;
        sender = accountSummary.sender.toString();
        if (accountSummary.transactionType === TransactionKindString.Failed) {
          executionOutcome = 'rejected';
          failedTransactionType = accountSummary.failedTransactionType ?? null;
          rejectReason = accountSummary.rejectReason?.tag ?? null;
          const failedReceive = accountSummary.rejectReason;
          if (failedReceive?.tag === RejectReasonTag.RejectedReceive) {
            target = ContractAddress.toString(failedReceive.contractAddress);
            entrypoint = failedReceive.receiveName.toString();
          }
        } else if (accountSummary.transactionType === TransactionKindString.Update) {
          for (const trace of accountSummary.events) {
            if (!trace || trace.tag !== TransactionEventTag.Updated) continue;
            const contract = ContractAddress.toString(trace.address);
            target ??= contract;
            entrypoint ??= trace.receiveName.toString();
            for (const log of trace.events) {
              try {
                const event = deserializeCIS2Event(log);
                const eventBytes = ContractEvent.toBuffer(log);
                const tokenIdLength = eventBytes[1] ?? 0;
                const tokenId = Buffer.from(eventBytes.subarray(2, 2 + tokenIdLength)).toString('hex');
                const formatAddress = (value: unknown): string | null => {
                  if (AccountAddress.instanceOf(value)) return value.toString();
                  if (ContractAddress.instanceOf(value)) return ContractAddress.toString(value);
                  return null;
                };
                const eventType = ['Transfer', 'Mint', 'Burn', 'UpdateOperatorOf', 'TokenMetadata', 'Custom'][event.type] ?? String(event.type);
                tokenEvents.push({
                  standard: 'CIS-2',
                  contract,
                  eventType,
                  tokenId: 'tokenId' in event ? tokenId : null,
                  amount: 'tokenAmount' in event ? event.tokenAmount.toString() : null,
                  from: 'from' in event ? formatAddress(event.from) : null,
                  to: 'to' in event ? formatAddress(event.to) : null,
                  owner: 'owner' in event ? formatAddress(event.owner) : null,
                });
              } catch {
                // Non-CIS-2 contract events remain available in the finalized raw summary.
              }
            }
          }
        } else if (accountSummary.transactionType === TransactionKindString.Transfer) {
          target = accountSummary.transfer.to.toString();
        }
      }
    }
    const outcomeLabel = executionOutcome === 'rejected'
      ? `Finalized with rejected execution${rejectReason ? ` (${rejectReason})` : ''}`
      : executionOutcome === 'success'
        ? 'Finalized successfully'
        : 'Finalized with an outcome unknown to this SDK';
    return {
      foundOnChain: true,
      txHash: clean,
      status: 'finalized',
      executionOutcome,
      rejectReason,
      transactionType,
      failedTransactionType,
      sender,
      target,
      entrypoint,
      tokenEvents,
      blockHashes: [outcome.blockHash.toString()],
      costMicroCcd,
      feePayerAccount: outcome.summary?.type === TransactionSummaryType.AccountTransaction
        ? (outcome.summary.sponsor?.sponsor ?? outcome.summary.sender).toString()
        : null,
      sponsorFeeMicroCcd: outcome.summary?.type === TransactionSummaryType.AccountTransaction
        ? outcome.summary.sponsor?.cost.microCcdAmount.toString() ?? null
        : null,
      summary: `${outcomeLabel} in block ${outcome.blockHash.toString().slice(0, 14)}...`,
      ccdscanUrl,
    };
  }

  async prepareTransaction(input: PrepareConcordiumTxInput): Promise<PreparedConcordiumTx> {
    let sender: AccountAddress.Type;
    try {
      sender = AccountAddress.fromBase58(input.senderAddress.trim());
    } catch {
      throw new ClearanceError(
        'INVALID_CONCORDIUM_ADDRESS',
        'Invalid sender Concordium Base58Check address',
        400,
      );
    }

    let sponsorAddr: AccountAddress.Type | undefined;
    if (input.sponsorAddress?.trim()) {
      try {
        sponsorAddr = AccountAddress.fromBase58(input.sponsorAddress.trim());
      } catch {
        throw new ClearanceError(
          'INVALID_SPONSOR_ADDRESS',
          'Invalid sponsor Concordium Base58Check address',
          400,
        );
      }
      if (input.sponsorPrivateKeyHex?.trim() && !/^[0-9a-fA-F]{64}$/.test(input.sponsorPrivateKeyHex.trim())) {
        throw new ClearanceError(
          'INVALID_SPONSOR_KEY',
          'Sponsor private key must be a 64-character hex Ed25519 key',
          400,
        );
      }
    }

    let validatedUpdate: {
      contractIndex: number;
      subindexNum: number;
      parsedReceiveName: ReceiveName.Type;
      cleanParamHex: string;
      parsedParam: Parameter.Type;
      amountMicro: number;
      maxEnergyNum: number;
    } | null = null;

    if (input.kind === 'update_contract') {
      if (
        input.contractIndex === undefined ||
        !Number.isInteger(input.contractIndex) ||
        input.contractIndex < 0
      ) {
        throw new ClearanceError(
          'INVALID_CONTRACT_INDEX',
          'contractIndex must be a non-negative integer for update_contract transactions',
          400,
        );
      }
      const subindexNum = input.contractSubindex ?? 0;
      if (!Number.isInteger(subindexNum) || subindexNum < 0) {
        throw new ClearanceError(
          'INVALID_CONTRACT_SUBINDEX',
          'contractSubindex must be a non-negative integer',
          400,
        );
      }
      if (!input.receiveName?.trim()) {
        throw new ClearanceError(
          'INVALID_RECEIVE_NAME',
          'receiveName is required in <contract_name>.<entrypoint> format',
          400,
        );
      }
      let parsedReceiveName: ReceiveName.Type;
      try {
        parsedReceiveName = ReceiveName.fromString(input.receiveName.trim());
      } catch {
        throw new ClearanceError(
          'INVALID_RECEIVE_NAME',
          'receiveName must follow Concordium <contract_name>.<entrypoint> format',
          400,
        );
      }

      const cleanParamHex = (input.parameterHex ?? '').trim().replace(/^0x/i, '').toLowerCase();
      if (!/^([0-9a-f]{2})*$/.test(cleanParamHex)) {
        throw new ClearanceError(
          'INVALID_PARAMETER_HEX',
          'parameterHex must be an even-length hexadecimal string',
          400,
        );
      }
      let parsedParam: Parameter.Type;
      try {
        parsedParam = Parameter.fromHexString(cleanParamHex);
      } catch {
        throw new ClearanceError(
          'INVALID_PARAMETER_HEX',
          'parameterHex exceeds maximum Concordium contract parameter size',
          400,
        );
      }

      const amountMicro = input.amountMicroCcd ?? 0;
      if (!Number.isFinite(amountMicro) || amountMicro < 0 || !Number.isInteger(amountMicro)) {
        throw new ClearanceError(
          'INVALID_CCD_AMOUNT',
          'amountMicroCcd must be a non-negative integer',
          400,
        );
      }
      const maxEnergyNum = input.maxEnergy ?? 25_000;
      if (!Number.isFinite(maxEnergyNum) || maxEnergyNum < 1 || !Number.isInteger(maxEnergyNum)) {
        throw new ClearanceError(
          'INVALID_ENERGY_LIMIT',
          'maxEnergy must be a positive integer',
          400,
        );
      }
      validatedUpdate = {
        contractIndex: input.contractIndex,
        subindexNum,
        parsedReceiveName,
        cleanParamHex,
        parsedParam,
        amountMicro,
        maxEnergyNum,
      };
    }

    let nonceVal = 1n;
    let onChainAccountFound = false;
    try {
      const client = this.createClient();
      const nonceInfo = await client.getNextAccountNonce(sender);
      nonceVal = nonceInfo.nonce.value;
      onChainAccountFound = true;
    } catch {
      nonceVal = 1n;
    }

    const expirySecs = Math.min(Math.max(15, input.expirySeconds ?? 55), 300);
    const expiry = TransactionExpiry.fromDate(new Date(Date.now() + expirySecs * 1000));
    const nonce = SequenceNumber.create(nonceVal);

    const canonicalAnchor = canonicalizeJson({
      tag: input.anchorTag ?? 'CLEARANCE_P10_ANCHOR',
      payload: input.anchorPayload ?? {},
    });
    const anchorDigestHex = sha256Hex(canonicalAnchor);
    // Max 256 bytes for Concordium RegisterData
    const compactBytes = Buffer.from(`CLR10:${input.anchorTag ?? 'AUDIT'}:${anchorDigestHex}`, 'utf8').subarray(0, 256);
    const dataHex = compactBytes.toString('hex');

    let signable: Transaction.Signable;
    let sponsored = false;
    let sponsorAddressOut: string | null = null;

    if (validatedUpdate) {
      const builder = Transaction.updateContract(
        {
          amount: CcdAmount.fromMicroCcd(BigInt(validatedUpdate.amountMicro)),
          address: ContractAddress.create(
            BigInt(validatedUpdate.contractIndex),
            BigInt(validatedUpdate.subindexNum),
          ),
          receiveName: validatedUpdate.parsedReceiveName,
          message: validatedUpdate.parsedParam,
        },
        Energy.create(BigInt(validatedUpdate.maxEnergyNum)),
      ).addMetadata({ sender, nonce, expiry });

      if (sponsorAddr && input.sponsorAddress) {
        sponsorAddressOut = input.sponsorAddress.trim();
        sponsored = true;
        let v1 = builder.addSponsor(sponsorAddr).build();
        if (input.sponsorPrivateKeyHex?.trim()) {
          v1 = (await Transaction.sponsor(
            v1,
            buildBasicAccountSigner(input.sponsorPrivateKeyHex.trim()),
          )) as typeof v1;
        }
        signable = v1;
      } else {
        signable = builder.build();
      }

      return {
        protocolVersion: '10',
        network: this.network,
        sponsored,
        senderAddress: input.senderAddress.trim(),
        sponsorAddress: sponsorAddressOut,
        nonce: Number(nonceVal),
        onChainAccountFound,
        anchorDigestHex,
        dataHex,
        signableJson: Transaction.toJSONString(signable),
        browserWalletRequest: {
          type: 'Update',
          payload: {
            amount: String(validatedUpdate.amountMicro),
            address: {
              index: validatedUpdate.contractIndex,
              subindex: validatedUpdate.subindexNum,
            },
            receiveName: input.receiveName!.trim(),
            maxContractExecutionEnergy: validatedUpdate.maxEnergyNum,
            message: validatedUpdate.cleanParamHex,
          },
        },
        ccdscanAccountUrl: `${this.ccdscanBaseUrl}/?dcount=1&dentity=account&daddress=${encodeURIComponent(input.senderAddress.trim())}`,
      };
    }

    const regBuilder = Transaction.registerData({
      data: new DataBlob(
        compactBytes.buffer.slice(
          compactBytes.byteOffset,
          compactBytes.byteOffset + compactBytes.byteLength,
        ) as ArrayBuffer,
      ),
    }).addMetadata({ sender, nonce, expiry });

    if (sponsorAddr && input.sponsorAddress) {
      sponsorAddressOut = input.sponsorAddress.trim();
      sponsored = true;
      let v1 = regBuilder.addSponsor(sponsorAddr).build();
      if (input.sponsorPrivateKeyHex?.trim()) {
        v1 = (await Transaction.sponsor(
          v1,
          buildBasicAccountSigner(input.sponsorPrivateKeyHex.trim()),
        )) as typeof v1;
      }
      signable = v1;
    } else {
      signable = regBuilder.build();
    }

    return {
      protocolVersion: '10',
      network: this.network,
      sponsored,
      senderAddress: input.senderAddress.trim(),
      sponsorAddress: sponsorAddressOut,
      nonce: Number(nonceVal),
      onChainAccountFound,
      anchorDigestHex,
      dataHex,
      signableJson: Transaction.toJSONString(signable),
      browserWalletRequest: {
        type: 'RegisterData',
        payload: {
          data: dataHex,
        },
      },
      ccdscanAccountUrl: `${this.ccdscanBaseUrl}/?dcount=1&dentity=account&daddress=${encodeURIComponent(input.senderAddress.trim())}`,
    };
  }

  async broadcastWithSignerKey(params: {
    signableJson: string;
    senderPrivateKeyHex?: string;
  }): Promise<{
    txHash: string;
    ccdscanUrl: string;
  }> {
    let rawParsed: Record<string, unknown>;
    let signable: Transaction.Signable;
    try {
      rawParsed = JSON.parse(params.signableJson) as Record<string, unknown>;
      signable = Transaction.fromJSONString(params.signableJson, Transaction.signableFromJSON);
    } catch {
      throw new ClearanceError(
        'INVALID_SIGNABLE_TRANSACTION',
        'Malformed Concordium signable transaction JSON',
        400,
      );
    }

    let finalized: Transaction.Finalized;
    const cleanKey = params.senderPrivateKeyHex?.trim().replace(/^0x/i, '');
    if (cleanKey) {
      if (!/^[0-9a-fA-F]{64}$/.test(cleanKey)) {
        throw new ClearanceError(
          'INVALID_SIGNER_KEY',
          'Sender private key must be a 64-character hex Ed25519 signing key',
          400,
        );
      }
      try {
        const signer = buildBasicAccountSigner(cleanKey);
        finalized = await Transaction.signAndFinalize(signable, signer);
      } catch (err) {
        throw new ClearanceError(
          'MISSING_TRANSACTION_SIGNATURE',
          err instanceof Error ? err.message : 'Unable to finalize transaction signatures',
          400,
        );
      }
    } else {
      const sigObj = rawParsed.signatures;
      const hasSignatures =
        typeof sigObj === 'object' && sigObj !== null && Object.keys(sigObj).length > 0;
      if (!hasSignatures) {
        throw new ClearanceError(
          'MISSING_TRANSACTION_SIGNATURE',
          'Transaction has no sender signature. Supply a funded 64-hex Ed25519 sender key or sign via Concordium Browser Wallet.',
          400,
        );
      }
      finalized = Transaction.finalize(signable);
    }

    const client = this.createClient();
    const txHashObj = await client.sendTransaction(finalized);
    const txHash = txHashObj.toString();
    return {
      txHash,
      ccdscanUrl: `${this.ccdscanBaseUrl}/?dcount=1&dentity=transaction&dhash=${txHash}`,
    };
  }

  async submitTimeoutRefund(params: {
    escrowContractIndex: bigint;
    operatorAccount: string;
    operatorSigningKeyHex: string;
    parameterHex: string;
    expiry: string;
  }): Promise<{ txHash: string; senderAccount: string }> {
    const cleanKey = params.operatorSigningKeyHex.trim().replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{64}$/.test(cleanKey)) {
      throw new ClearanceError('INVALID_SIGNER_KEY', 'Operator signing key must be 64 hex characters', 400);
    }
    const sender = AccountAddress.fromBase58(params.operatorAccount);
    const signer = buildBasicAccountSigner(cleanKey);
    const client = this.createClient();
    const { nonce } = await client.getNextAccountNonce(sender);

    const signable = Transaction.updateContract(
      {
        amount: CcdAmount.zero(),
        address: ContractAddress.create(params.escrowContractIndex, 0n),
        receiveName: ReceiveName.fromString('clearance_escrow.claim_timeout_refund'),
        message: Parameter.fromHexString(params.parameterHex),
      },
      Energy.create(12_000n),
    )
      .addMetadata({
        sender,
        nonce,
        expiry: TransactionExpiry.fromDate(new Date(params.expiry)),
      })
      .build();

    const finalized = await Transaction.signAndFinalize(signable, signer);
    const txHashObj = await client.sendTransaction(finalized);
    const txHash = txHashObj.toString();

    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const status = await client.getBlockItemStatus(txHashObj);
      if (status.status === 'finalized') {
        return { txHash, senderAccount: params.operatorAccount };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }

    throw new ClearanceError('ESCROW_AWAITING_FINALITY', 'Timeout refund did not finalize before poll deadline', 409);
  }

  async submitPinnedContractUpdate(params: {
    contractIndex: bigint;
    moduleReference: string;
    contractName: 'clearance_swarm_registry' | 'clearance_escrow';
    entrypoint: 'register_sub_agent' | 'approve_high_value_order' | 'lock_escrow' | 'commit_delivery' | 'reveal_delivery' | 'claim_timeout_refund';
    senderAccount: string;
    senderSigningKeyHex: string;
    sponsor?: { account: string; signingKeyHex: string };
    payload: Record<string, unknown>;
    energyLimit?: bigint;
    testnetGenesis?: string;
    beforeBroadcast?: (txHash: string) => Promise<void>;
  }): Promise<{
    txHash: string;
    blockHash: string;
    blockTime: string;
    feeMicroCcd: string;
    feePayerAccount: string;
    parameterHex: string;
    ccdscanUrl: string;
  }> {
    const cleanKey = params.senderSigningKeyHex.trim().replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{64}$/.test(cleanKey)) {
      throw new ClearanceError('INVALID_SIGNER_KEY', 'Signer key must be 64 hex characters', 400);
    }
    const sender = AccountAddress.fromBase58(params.senderAccount);
    const signer = buildBasicAccountSigner(cleanKey);
    const client = this.createClient();
    const { lastFinalizedBlock, genesisBlock } = await client.getConsensusStatus();
    if (this.network !== 'testnet' || (params.testnetGenesis && genesisBlock.toString() !== params.testnetGenesis)) {
      throw new ClearanceError('WRONG_CHAIN', 'Expected Concordium Testnet', 503);
    }
    const contract = ContractAddress.create(params.contractIndex, 0n);
    const modRef = ModuleReference.fromHexString(params.moduleReference);
    const [instance, schema, { blockSlotTime }] = await Promise.all([
      client.getInstanceInfo(contract, lastFinalizedBlock),
      client.getEmbeddedSchema(modRef, lastFinalizedBlock),
      client.getBlockInfo(lastFinalizedBlock),
    ]);
    if (instance.sourceModule.toString() !== modRef.toString() || schema?.type !== 'versioned') {
      throw new ClearanceError('WRONG_CONTRACT_DEPLOYMENT', 'Contract instance does not match pinned Testnet module', 503);
    }

    const receiveName = ReceiveName.fromString(`${params.contractName}.${params.entrypoint}`);
    const parameter = serializeUpdateContractParameters(
      ContractName.fromString(params.contractName),
      EntrypointName.fromString(params.entrypoint),
      params.payload,
      schema.buffer,
    );
    const sim = await client.invokeContract({ contract, invoker: sender, method: receiveName, parameter }, lastFinalizedBlock);
    if (sim.tag !== 'success') {
      const detail = sim.reason?.tag === RejectReasonTag.RejectedReceive ? `code ${sim.reason.rejectReason}` : sim.reason?.tag ?? 'rejected';
      throw new ClearanceError('CONTRACT_PREFLIGHT_REJECTED', `Testnet preflight rejected ${receiveName.toString()} (${detail})`, 422);
    }

    const { nonce } = await client.getNextAccountNonce(sender);
    const expiry = TransactionExpiry.fromDate(new Date(Math.max(Date.now(), blockSlotTime.getTime()) + 30_000));
    const maxEnergy = params.energyLimit ?? 12_000n;
    const neededEnergy = sim.usedEnergy.value + 1_500n;
    const desiredEnergy = neededEnergy < 4_000n ? 4_000n : neededEnergy;
    const energy = desiredEnergy > maxEnergy ? maxEnergy : desiredEnergy;
    const builder = Transaction.updateContract(
      {
        amount: CcdAmount.zero(),
        address: contract,
        receiveName,
        message: parameter,
      },
      Energy.create(energy),
    )
      .addMetadata({ sender, nonce, expiry });

    let signable: Transaction.Signable;
    let expectedSponsor: AccountAddress.Type | undefined;
    if (params.sponsor) {
      const sponsorKey = params.sponsor.signingKeyHex.trim().replace(/^0x/i, '');
      if (!/^[0-9a-fA-F]{64}$/.test(sponsorKey)) {
        throw new ClearanceError('INVALID_SPONSOR_KEY', 'Expected a 64-hex Concordium sponsor key', 503);
      }
      expectedSponsor = AccountAddress.fromBase58(params.sponsor.account);
      if (AccountAddress.equals(sender, expectedSponsor)) {
        throw new ClearanceError('SPONSOR_EQUALS_SENDER', 'The fee sponsor must be a separate Concordium account', 503);
      }
      const unsigned = builder.addSponsor(expectedSponsor).build();
      const sponsored = await Transaction.sponsor(unsigned, buildBasicAccountSigner(sponsorKey));
      const { sponsor: signature } = sponsored.version === 1 ? sponsored.signatures : {};
      const account = await client.getAccountInfo(expectedSponsor, lastFinalizedBlock);
      if (!signature || !(await Transaction.verifySignature(sponsored, signature, account))) {
        throw new ClearanceError('SPONSOR_KEY_MISMATCH', 'The configured sponsor key does not authorize that Testnet account', 503);
      }
      signable = sponsored;
    } else {
      signable = builder.build();
    }

    const finalized = await Transaction.signAndFinalize(signable, signer);
    if (params.beforeBroadcast) {
      await params.beforeBroadcast(createHash('sha256').update(Transaction.serializeBlockItem(finalized)).digest('hex'));
    }
    const txHashObj = await client.sendTransaction(finalized);
    const txHash = txHashObj.toString();

    const deadline = Date.now() + 50_000;
    while (Date.now() < deadline) {
      const status = await client.getBlockItemStatus(txHashObj);
      if (status.status === 'finalized') {
        const { summary, blockHash } = status.outcome;
        if (summary?.type !== TransactionSummaryType.AccountTransaction || summary.transactionType !== TransactionKindString.Update) {
          throw new ClearanceError('CONTRACT_EXECUTION_FAILED', `Transaction ${txHash} finalized without successful update`, 422);
        }
        if (expectedSponsor && (!summary.sponsor || !AccountAddress.equals(summary.sponsor.sponsor, expectedSponsor))) {
          throw new ClearanceError('SPONSOR_RECEIPT_MISMATCH', 'The finalized transaction reports a different fee payer', 502);
        }
        const block = await client.getBlockInfo(blockHash);
        return {
          txHash,
          blockHash: blockHash.toString(),
          blockTime: block.blockSlotTime.toISOString(),
          feeMicroCcd: (summary.sponsor?.cost.microCcdAmount ?? summary.cost).toString(),
          feePayerAccount: (summary.sponsor?.sponsor ?? summary.sender).toString(),
          parameterHex: Parameter.toHexString(parameter),
          ccdscanUrl: `${this.ccdscanBaseUrl}/?dcount=1&dentity=transaction&dhash=${txHash}`,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    throw new ClearanceError('ESCROW_AWAITING_FINALITY', `Transaction ${txHash} did not finalize before poll deadline`, 409);
  }
}


