import {
  AccountAddress,
  buildBasicAccountSigner,
  CcdAmount,
  ContractAddress,
  DataBlob,
  Energy,
  Parameter,
  ReceiveName,
  SequenceNumber,
  Transaction,
  TransactionExpiry,
  TransactionHash,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { canonicalizeJson, sha256Hex } from '../crypto/jcs.js';
import { ClearanceError } from '../types.js';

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
  readonly blockHashes: string[];
  readonly costMicroCcd: string | null;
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
      const msg = err instanceof Error ? err.message : 'Account not found on node';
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
        note: msg.includes('NOT_FOUND') || msg.includes('not found')
          ? `Account has not been initialized on Concordium ${this.network} yet. Fund it via Concordium Browser Wallet to broadcast live transactions.`
          : msg,
      };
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

    try {
      const client = this.createClient();
      const status = await client.getBlockItemStatus(TransactionHash.fromHexString(clean));
      if (status.status === 'received') {
        return {
          foundOnChain: true,
          txHash: clean,
          status: 'received',
          blockHashes: [],
          costMicroCcd: null,
          summary: 'Received in Concordium node mempool; awaiting block inclusion',
          ccdscanUrl,
        };
      }
      if (status.status === 'committed') {
        const hashes = Object.keys(status.outcomes);
        return {
          foundOnChain: true,
          txHash: clean,
          status: 'committed',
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
      return {
        foundOnChain: true,
        txHash: clean,
        status: 'finalized',
        blockHashes: [outcome.blockHash.toString()],
        costMicroCcd,
        summary: `Finalized in block ${outcome.blockHash.toString().slice(0, 14)}...`,
        ccdscanUrl,
      };
    } catch {
      return {
        foundOnChain: false,
        txHash: clean,
        status: 'not_found',
        blockHashes: [],
        costMicroCcd: null,
        summary: 'Not found on public Concordium node (local deterministic receipt or pending broadcast)',
        ccdscanUrl,
      };
    }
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
}
