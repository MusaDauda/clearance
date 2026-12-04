import { sha256Hex } from '../crypto/jcs.js';
import {
  SponsorService,
  TransactionExpiryWindow,
  type SponsoredTxReceipt,
} from '../sponsor/service.js';
import { ClearanceError, type ContractAddressRef, type SettlementRailKind } from '../types.js';

export type EscrowOrderStatus = 'Locked' | 'Committed' | 'Released' | 'Refunded' | 'DirectSettled';

export interface EscrowLockInput {
  readonly orderId: number;
  readonly buyerPrincipal: string;
  readonly subAgentKeyHex: string;
  readonly sellerAccount: string;
  readonly sellerBadgeId: string;
  readonly sellerDomain: string;
  readonly amountMinor: number;
  readonly rail: SettlementRailKind;
  readonly expectedSchemaHash: string;
  readonly requiredFieldMarker?: string;
  readonly slaDurationSecs: number;
  readonly expirySecs?: number;
  readonly nonce: bigint;
  readonly now?: Date;
}

export interface ManagedEscrowRecord {
  readonly orderId: number;
  readonly receiptId: number;
  readonly buyerPrincipal: string;
  readonly subAgentKeyHex: string;
  readonly sellerAccount: string;
  readonly sellerBadgeId: string;
  readonly sellerDomain: string;
  readonly amountMinor: number;
  readonly rail: SettlementRailKind;
  readonly expectedSchemaHash: string;
  readonly requiredFieldMarker: string;
  committedPayloadSha256: string | null;
  revealedPayloadSha256: string | null;
  readonly lockedAtIso: string;
  readonly deadlineIso: string;
  status: EscrowOrderStatus;
  readonly lockTxHash: string;
  settleTxHash: string | null;
  settledAtIso: string | null;
}

export interface SettlementAdapter {
  readonly rail: SettlementRailKind;
  executeLock(input: EscrowLockInput): Promise<{
    record: ManagedEscrowRecord;
    sponsoredTx: SponsoredTxReceipt;
  }>;
  commitDelivery?(orderId: number, payloadSha256: string, now?: Date): ManagedEscrowRecord;
  revealAndSettle?(params: {
    readonly orderId: number;
    readonly payloadPreimage: string | Uint8Array;
    readonly schemaHash: string;
    readonly committedPayloadSha256?: string;
    readonly nonce: bigint;
    readonly now?: Date;
  }): Promise<{ record: ManagedEscrowRecord; sponsoredTx: SponsoredTxReceipt }>;
  claimTimeoutRefund?(params: {
    readonly orderId: number;
    readonly nonce: bigint;
    readonly now?: Date;
  }): Promise<{ record: ManagedEscrowRecord; sponsoredTx: SponsoredTxReceipt }>;
}

export interface Cis2EscrowRailConfig {
  readonly escrowContract: ContractAddressRef;
  readonly sponsor: SponsorService;
  readonly store?: Map<number, ManagedEscrowRecord>;
}

/**
 * Smart-contract commit-reveal escrow rail for CIS-2 tEURQ and native CCD.
 * Isolates contract custody behind SettlementAdapter until protocol-level locks ship.
 */
export class Cis2EscrowRail implements SettlementAdapter {
  public readonly rail: SettlementRailKind = 'cis2_teurq_escrow';
  private readonly escrowContract: ContractAddressRef;
  private readonly sponsor: SponsorService;
  private readonly records: Map<number, ManagedEscrowRecord>;
  private nextReceiptId = 1;

  constructor(config: Cis2EscrowRailConfig) {
    this.escrowContract = config.escrowContract;
    this.sponsor = config.sponsor;
    this.records = config.store ?? new Map();
  }

  getRecord(orderId: number): ManagedEscrowRecord | undefined {
    return this.records.get(orderId);
  }

  listRecords(): ManagedEscrowRecord[] {
    return [...this.records.values()];
  }

  async executeLock(input: EscrowLockInput): Promise<{
    record: ManagedEscrowRecord;
    sponsoredTx: SponsoredTxReceipt;
  }> {
    if (input.amountMinor <= 0) {
      throw new ClearanceError('INVALID_ESCROW_AMOUNT', 'Escrow amount must be positive', 400);
    }
    if (this.records.has(input.orderId)) {
      throw new ClearanceError('DUPLICATE_ORDER_ID', `Order ${input.orderId} already exists`, 409);
    }
    const now = input.now ?? new Date();
    const expirySecs = input.expirySecs ?? 35;
    const expiry = TransactionExpiryWindow.secondsFromNow(expirySecs, now);

    const sponsoredTx = this.sponsor.cosignTransaction(
      {
        txType: 'updateContract',
        sender: input.buyerPrincipal,
        nonce: input.nonce,
        expiry,
        contract: this.escrowContract,
        entrypoint: 'clearance_escrow.lock_escrow',
        parameterHex: Buffer.from(
          JSON.stringify({
            orderId: input.orderId,
            amountMinor: input.amountMinor,
            seller: input.sellerAccount,
            rail: input.rail,
          }),
          'utf8',
        ).toString('hex'),
        energy: 30_000n,
      },
      now,
    );

    const deadline = new Date(now.getTime() + input.slaDurationSecs * 1000);
    const record: ManagedEscrowRecord = {
      orderId: input.orderId,
      receiptId: this.nextReceiptId++,
      buyerPrincipal: input.buyerPrincipal,
      subAgentKeyHex: input.subAgentKeyHex,
      sellerAccount: input.sellerAccount,
      sellerBadgeId: input.sellerBadgeId,
      sellerDomain: input.sellerDomain,
      amountMinor: input.amountMinor,
      rail: input.rail,
      expectedSchemaHash: input.expectedSchemaHash,
      requiredFieldMarker: input.requiredFieldMarker ?? '',
      committedPayloadSha256: null,
      revealedPayloadSha256: null,
      lockedAtIso: now.toISOString(),
      deadlineIso: deadline.toISOString(),
      status: 'Locked',
      lockTxHash: sponsoredTx.transactionHash,
      settleTxHash: null,
      settledAtIso: null,
    };
    this.records.set(input.orderId, record);
    return { record, sponsoredTx };
  }

  commitDelivery(orderId: number, payloadSha256: string, now = new Date()): ManagedEscrowRecord {
    const rec = this.records.get(orderId);
    if (!rec) {
      throw new ClearanceError('ORDER_NOT_FOUND', `Escrow order ${orderId} not found`, 404);
    }
    if (rec.status !== 'Locked') {
      throw new ClearanceError('ESCROW_NOT_LOCKED', `Order ${orderId} is ${rec.status}`, 409);
    }
    if (now.getTime() > Date.parse(rec.deadlineIso)) {
      throw new ClearanceError('SLA_DEADLINE_EXPIRED', `Order ${orderId} SLA deadline passed`, 422);
    }
    rec.committedPayloadSha256 = payloadSha256.toLowerCase();
    rec.status = 'Committed';
    return rec;
  }

  async revealAndSettle(params: {
    readonly orderId: number;
    readonly payloadPreimage: string | Uint8Array;
    readonly schemaHash: string;
    readonly committedPayloadSha256?: string;
    readonly nonce: bigint;
    readonly now?: Date;
  }): Promise<{ record: ManagedEscrowRecord; sponsoredTx: SponsoredTxReceipt }> {
    const rec = this.records.get(params.orderId);
    if (!rec) {
      throw new ClearanceError('ORDER_NOT_FOUND', `Escrow order ${params.orderId} not found`, 404);
    }
    if (rec.status !== 'Locked' && rec.status !== 'Committed') {
      throw new ClearanceError('ESCROW_NOT_LOCKED', `Order ${params.orderId} is ${rec.status}`, 409);
    }

    const now = params.now ?? new Date();
    if (now.getTime() > Date.parse(rec.deadlineIso)) {
      throw new ClearanceError('SLA_DEADLINE_EXPIRED', 'SLA deadline has expired', 422);
    }

    const bytes =
      typeof params.payloadPreimage === 'string'
        ? Buffer.from(params.payloadPreimage, 'utf8')
        : Buffer.from(params.payloadPreimage);

    if (bytes.byteLength < 16) {
      throw new ClearanceError(
        'ESCROW_PREIMAGE_MISMATCH',
        'Delivery payload is shorter than the 16-byte minimum',
        422,
      );
    }
    if (params.schemaHash.toLowerCase() !== rec.expectedSchemaHash.toLowerCase()) {
      throw new ClearanceError(
        'ESCROW_PREIMAGE_MISMATCH',
        'Delivery schema hash does not match order commitment',
        422,
      );
    }
    if (rec.requiredFieldMarker && !bytes.includes(Buffer.from(rec.requiredFieldMarker, 'utf8'))) {
      throw new ClearanceError(
        'ESCROW_PREIMAGE_MISMATCH',
        `Delivery payload missing required field marker ${rec.requiredFieldMarker}`,
        422,
      );
    }

    const computedSha = sha256Hex(bytes);
    if (rec.committedPayloadSha256 && computedSha !== rec.committedPayloadSha256) {
      throw new ClearanceError(
        'ESCROW_PREIMAGE_MISMATCH',
        'Revealed SHA-256 does not match committed payload digest',
        422,
        'Funds remain locked; buyer may claim a full refund after the SLA window expires.',
        { computedSha, committedSha: rec.committedPayloadSha256 },
      );
    }
    if (
      params.committedPayloadSha256 &&
      computedSha !== params.committedPayloadSha256.toLowerCase()
    ) {
      throw new ClearanceError(
        'ESCROW_PREIMAGE_MISMATCH',
        'Revealed SHA-256 does not match expected digest',
        422,
      );
    }

    const sponsoredTx = this.sponsor.cosignTransaction(
      {
        txType: 'updateContract',
        sender: rec.sellerAccount,
        nonce: params.nonce,
        expiry: TransactionExpiryWindow.secondsFromNow(35, now),
        contract: this.escrowContract,
        entrypoint: 'clearance_escrow.reveal_delivery',
        parameterHex: Buffer.from(`${rec.orderId}:${computedSha}`, 'utf8').toString('hex'),
        energy: 25_000n,
      },
      now,
    );

    rec.revealedPayloadSha256 = computedSha;
    rec.status = 'Released';
    rec.settleTxHash = sponsoredTx.transactionHash;
    rec.settledAtIso = now.toISOString();
    return { record: rec, sponsoredTx };
  }

  async claimTimeoutRefund(params: {
    readonly orderId: number;
    readonly nonce: bigint;
    readonly now?: Date;
  }): Promise<{ record: ManagedEscrowRecord; sponsoredTx: SponsoredTxReceipt }> {
    const rec = this.records.get(params.orderId);
    if (!rec) {
      throw new ClearanceError('ORDER_NOT_FOUND', `Escrow order ${params.orderId} not found`, 404);
    }
    if (rec.status !== 'Locked' && rec.status !== 'Committed') {
      throw new ClearanceError('ESCROW_NOT_LOCKED', `Order ${params.orderId} is ${rec.status}`, 409);
    }
    const now = params.now ?? new Date();
    if (now.getTime() <= Date.parse(rec.deadlineIso)) {
      throw new ClearanceError(
        'SLA_DEADLINE_NOT_EXPIRED',
        'Cannot refund before the SLA delivery window expires',
        409,
      );
    }

    const sponsoredTx = this.sponsor.cosignTransaction(
      {
        txType: 'updateContract',
        sender: rec.buyerPrincipal,
        nonce: params.nonce,
        expiry: TransactionExpiryWindow.secondsFromNow(35, now),
        contract: this.escrowContract,
        entrypoint: 'clearance_escrow.claim_timeout_refund',
        parameterHex: Buffer.from(`${rec.orderId}`, 'utf8').toString('hex'),
        energy: 20_000n,
      },
      now,
    );

    rec.status = 'Refunded';
    rec.settleTxHash = sponsoredTx.transactionHash;
    rec.settledAtIso = now.toISOString();
    return { record: rec, sponsoredTx };
  }
}

/**
 * Account-to-account Protocol-Level Token (e.g. EURQ) fast settlement rail using
 * sponsored `tokenUpdate` transactions with memo binding (no smart-contract lock).
 */
export class PltDirectRail implements SettlementAdapter {
  public readonly rail: SettlementRailKind = 'plt_direct';
  private readonly tokenId: string;
  private readonly sponsor: SponsorService;
  private nextReceiptId = 10_000;

  constructor(config: { readonly tokenId?: string; readonly sponsor: SponsorService }) {
    this.tokenId = config.tokenId ?? 'EURQ';
    this.sponsor = config.sponsor;
  }

  async executeLock(input: EscrowLockInput): Promise<{
    record: ManagedEscrowRecord;
    sponsoredTx: SponsoredTxReceipt;
  }> {
    const now = input.now ?? new Date();
    const memo = `CLEARANCE:${input.orderId}:${input.expectedSchemaHash}`;
    const sponsoredTx = this.sponsor.cosignTransaction(
      {
        txType: 'tokenUpdate',
        sender: input.buyerPrincipal,
        nonce: input.nonce,
        expiry: TransactionExpiryWindow.secondsFromNow(input.expirySecs ?? 35, now),
        tokenId: this.tokenId,
        recipient: input.sellerAccount,
        amountMinor: BigInt(input.amountMinor),
        memoHex: Buffer.from(memo, 'utf8').toString('hex'),
      },
      now,
    );

    const record: ManagedEscrowRecord = {
      orderId: input.orderId,
      receiptId: this.nextReceiptId++,
      buyerPrincipal: input.buyerPrincipal,
      subAgentKeyHex: input.subAgentKeyHex,
      sellerAccount: input.sellerAccount,
      sellerBadgeId: input.sellerBadgeId,
      sellerDomain: input.sellerDomain,
      amountMinor: input.amountMinor,
      rail: 'plt_direct',
      expectedSchemaHash: input.expectedSchemaHash,
      requiredFieldMarker: '',
      committedPayloadSha256: null,
      revealedPayloadSha256: null,
      lockedAtIso: now.toISOString(),
      deadlineIso: now.toISOString(),
      status: 'DirectSettled',
      lockTxHash: sponsoredTx.transactionHash,
      settleTxHash: sponsoredTx.transactionHash,
      settledAtIso: now.toISOString(),
    };
    return { record, sponsoredTx };
  }
}

export class LockProvider {
  constructor(
    public readonly cis2Escrow: Cis2EscrowRail,
    public readonly pltDirect: PltDirectRail,
  ) {}

  select(rail: SettlementRailKind): SettlementAdapter {
    return rail === 'plt_direct' ? this.pltDirect : this.cis2Escrow;
  }
}
