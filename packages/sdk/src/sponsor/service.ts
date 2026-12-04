import { createPrivateKey, sign } from 'node:crypto';
import { canonicalizeJson, sha256Hex } from '../crypto/jcs.js';
import { ClearanceError, type ContractAddressRef } from '../types.js';

export const DEFAULT_SPONSOR_EXPIRY_SECONDS = 35;
export const MAX_SPONSOR_EXPIRY_SECONDS = 60;
export const DEFAULT_MAX_TX_PER_HOUR = 30;
export const DEFAULT_DAILY_GAS_CAP_MICRO_CCD = 5_000_000n;
export const ESTIMATED_CONTRACT_TX_MICRO_CCD = 120_000n;

export class TransactionExpiryWindow {
  private constructor(public readonly expiryDate: Date) {}

  static fromDate(date: Date): TransactionExpiryWindow {
    if (Number.isNaN(date.getTime())) {
      throw new ClearanceError('INVALID_EXPIRY', 'Invalid transaction expiry date', 422);
    }
    return new TransactionExpiryWindow(date);
  }

  static secondsFromNow(seconds = DEFAULT_SPONSOR_EXPIRY_SECONDS, now = new Date()): TransactionExpiryWindow {
    return new TransactionExpiryWindow(new Date(now.getTime() + seconds * 1000));
  }

  toEpochSeconds(): number {
    return Math.floor(this.expiryDate.getTime() / 1000);
  }
}

export interface UpdateContractSponsorRequest {
  readonly txType: 'updateContract';
  readonly sender: string;
  readonly nonce: bigint;
  readonly expiry: TransactionExpiryWindow;
  readonly contract: ContractAddressRef;
  readonly entrypoint: string;
  readonly parameterHex: string;
  readonly energy: bigint;
  readonly estimatedFeeMicroCcd?: bigint;
}

export interface TokenUpdateSponsorRequest {
  readonly txType: 'tokenUpdate';
  readonly sender: string;
  readonly nonce: bigint;
  readonly expiry: TransactionExpiryWindow;
  readonly tokenId: string;
  readonly recipient: string;
  readonly amountMinor: bigint;
  readonly memoHex?: string;
  readonly estimatedFeeMicroCcd?: bigint;
}

export type SponsorRequest = UpdateContractSponsorRequest | TokenUpdateSponsorRequest;

export interface SponsoredTxReceipt {
  readonly txType: 'updateContract' | 'tokenUpdate';
  readonly sender: string;
  readonly sponsorAccount: string;
  readonly nonce: string;
  readonly expiryIso: string;
  readonly payloadDigestHex: string;
  readonly sponsorSignatureHex: string;
  readonly transactionHash: string;
  readonly feePaidBySponsorMicroCcd: string;
  readonly userGasCostMicroCcd: '0';
  readonly sponsoredAtIso: string;
}

export interface SponsorServiceConfig {
  readonly sponsorAccount: string;
  readonly sponsorPrivateKeyPem: string;
  readonly allowedContractIndices: readonly bigint[];
  readonly maxExpirySeconds?: number;
  readonly maxTxPerHour?: number;
  readonly dailyGasCapMicroCcd?: bigint;
  readonly initialTankBalanceMicroCcd?: bigint;
}

/**
 * Protocol 10 sponsored transaction co-signer with expiry clamping, contract allowlist,
 * hourly rate limiting, and per-owner daily gas quota enforcement.
 */
export class SponsorService {
  public readonly sponsorAccount: string;
  private readonly privateKeyPem: string;
  private readonly allowedContracts: Set<string>;
  private readonly maxExpirySeconds: number;
  private readonly maxTxPerHour: number;
  private readonly dailyGasCapMicroCcd: bigint;
  private tankBalanceMicroCcd: bigint;
  private readonly initialTankMicroCcd: bigint;

  private readonly txTimestampsBySender = new Map<string, number[]>();
  private readonly dailyGasBySender = new Map<string, { dayKey: string; spent: bigint }>();

  constructor(config: SponsorServiceConfig) {
    this.sponsorAccount = config.sponsorAccount;
    this.privateKeyPem = config.sponsorPrivateKeyPem;
    this.allowedContracts = new Set(config.allowedContractIndices.map((i) => i.toString()));
    this.maxExpirySeconds = config.maxExpirySeconds ?? MAX_SPONSOR_EXPIRY_SECONDS;
    this.maxTxPerHour = config.maxTxPerHour ?? DEFAULT_MAX_TX_PER_HOUR;
    this.dailyGasCapMicroCcd = config.dailyGasCapMicroCcd ?? DEFAULT_DAILY_GAS_CAP_MICRO_CCD;
    this.initialTankMicroCcd = config.initialTankBalanceMicroCcd ?? 20_000_000_000n;
    this.tankBalanceMicroCcd = this.initialTankMicroCcd;
  }

  getTankStatus(): {
    sponsorAccount: string;
    remainingMicroCcd: string;
    capacityMicroCcd: string;
    remainingCcd: number;
    capacityCcd: number;
    maxTxPerHour: number;
    maxExpirySeconds: number;
  } {
    return {
      sponsorAccount: this.sponsorAccount,
      remainingMicroCcd: this.tankBalanceMicroCcd.toString(),
      capacityMicroCcd: this.initialTankMicroCcd.toString(),
      remainingCcd: Number(this.tankBalanceMicroCcd) / 1_000_000,
      capacityCcd: Number(this.initialTankMicroCcd) / 1_000_000,
      maxTxPerHour: this.maxTxPerHour,
      maxExpirySeconds: this.maxExpirySeconds,
    };
  }

  cosignTransaction(request: SponsorRequest, now = new Date()): SponsoredTxReceipt {
    const nowMs = now.getTime();
    const deltaSecs = (request.expiry.expiryDate.getTime() - nowMs) / 1000;
    if (deltaSecs <= 0) {
      throw new ClearanceError('SPONSOR_EXPIRY_PAST', 'Transaction expiry must be in the future', 422);
    }
    if (deltaSecs > this.maxExpirySeconds) {
      throw new ClearanceError(
        'SPONSOR_EXPIRY_TOO_LONG',
        `Transaction expiry (${Math.ceil(deltaSecs)}s) exceeds max allowed ${this.maxExpirySeconds}s`,
        422,
        `Use TransactionExpiry of ${DEFAULT_SPONSOR_EXPIRY_SECONDS}s (<= ${this.maxExpirySeconds}s).`,
      );
    }

    if (request.txType === 'updateContract') {
      if (!this.allowedContracts.has(request.contract.index.toString())) {
        throw new ClearanceError(
          'SPONSOR_CONTRACT_NOT_ALLOWED',
          `Contract <${request.contract.index},${request.contract.subindex}> is not allowlisted for sponsorship`,
          403,
        );
      }
    }

    const oneHourAgo = nowMs - 3_600_000;
    const recent = (this.txTimestampsBySender.get(request.sender) ?? []).filter(
      (ts) => ts > oneHourAgo,
    );
    if (recent.length >= this.maxTxPerHour) {
      throw new ClearanceError(
        'SPONSOR_RATE_LIMIT_EXCEEDED',
        `Sender exceeded ${this.maxTxPerHour} sponsored transactions per hour`,
        429,
      );
    }

    const fee = request.estimatedFeeMicroCcd ?? ESTIMATED_CONTRACT_TX_MICRO_CCD;
    const dayKey = now.toISOString().slice(0, 10);
    const currentDay = this.dailyGasBySender.get(request.sender);
    const spentToday = currentDay && currentDay.dayKey === dayKey ? currentDay.spent : 0n;
    if (spentToday + fee > this.dailyGasCapMicroCcd || fee > this.tankBalanceMicroCcd) {
      throw new ClearanceError(
        'SPONSOR_GAS_CAP_REACHED',
        'Daily sponsored gas quota or sponsor tank balance exhausted',
        402,
      );
    }

    const canonicalPayload = canonicalizeJson({
      expiryEpochSeconds: request.expiry.toEpochSeconds(),
      nonce: request.nonce.toString(),
      payload:
        request.txType === 'updateContract'
          ? {
              contractIndex: request.contract.index.toString(),
              contractSubindex: request.contract.subindex.toString(),
              energy: request.energy.toString(),
              entrypoint: request.entrypoint,
              parameterHex: request.parameterHex,
            }
          : {
              amountMinor: request.amountMinor.toString(),
              memoHex: request.memoHex ?? '',
              recipient: request.recipient,
              tokenId: request.tokenId,
            },
      sender: request.sender,
      sponsorAccount: this.sponsorAccount,
      txType: request.txType,
    });

    const payloadDigestHex = sha256Hex(canonicalPayload);
    const sponsorSignatureHex = sign(
      null,
      Buffer.from(`CONCORDIUM_P10_SPONSOR:${payloadDigestHex}`, 'utf8'),
      createPrivateKey(this.privateKeyPem),
    ).toString('hex');
    const transactionHash = sha256Hex(`${payloadDigestHex}:${sponsorSignatureHex}`);

    recent.push(nowMs);
    this.txTimestampsBySender.set(request.sender, recent);
    this.dailyGasBySender.set(request.sender, { dayKey, spent: spentToday + fee });
    this.tankBalanceMicroCcd -= fee;

    return {
      txType: request.txType,
      sender: request.sender,
      sponsorAccount: this.sponsorAccount,
      nonce: request.nonce.toString(),
      expiryIso: request.expiry.expiryDate.toISOString(),
      payloadDigestHex,
      sponsorSignatureHex,
      transactionHash,
      feePaidBySponsorMicroCcd: fee.toString(),
      userGasCostMicroCcd: '0',
      sponsoredAtIso: now.toISOString(),
    };
  }
}
