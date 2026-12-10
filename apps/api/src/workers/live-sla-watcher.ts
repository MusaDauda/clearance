import { randomUUID } from 'node:crypto';
import type { TestnetEscrowVerifier } from '@clearance/sdk';
import type { LiveEscrowOrderRecord, LiveEscrowOrderStore } from '../db/live-escrow-orders.js';

export type RefundSubmitter = (input: {
  order: LiveEscrowOrderRecord;
  contractIndex: string;
  receiveName: string;
  parameterHex: string;
  expiry: string;
}) => Promise<{ txHash: string; senderAccount: string }>;

export interface LiveSlaWatcherOptions {
  workerId?: string;
  batchSize?: number;
  submitRefund?: RefundSubmitter;
  onError?: (error: unknown) => void;
}

export class LiveSlaWatcher {
  private readonly workerId: string;
  private readonly batchSize: number;
  private readonly submitRefund?: RefundSubmitter;
  private readonly onError?: (error: unknown) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<number> | null = null;

  constructor(
    private readonly orderStore: LiveEscrowOrderStore,
    private readonly chain: TestnetEscrowVerifier,
    options: LiveSlaWatcherOptions = {},
  ) {
    this.workerId = options.workerId ?? `sla-watcher-${randomUUID()}`;
    this.batchSize = options.batchSize ?? 10;
    this.submitRefund = options.submitRefund;
    this.onError = options.onError;
  }

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => this.onError?.(err));
    }, intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  async tick(): Promise<number> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runTick().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runTick(): Promise<number> {
    if (!this.submitRefund) return 0;
    const nodeSlotTime = await this.chain.getNodeSlotTime();
    const claimed = await this.orderStore.claimExpiredForRefund(this.workerId, nodeSlotTime, this.batchSize);
    let settled = 0;

    for (const order of claimed) {
      try {
        const expiresAt = new Date(Math.max(Date.now(), nodeSlotTime.getTime()) + 25_000).toISOString();
        const prepared = await this.chain.prepareRefund({
          orderId: order.order_id,
          caller: order.buyer_account,
          expiresAt,
        });
        const submitted = await this.submitRefund({
          order,
          contractIndex: prepared.contractIndex,
          receiveName: prepared.receiveName,
          parameterHex: prepared.parameterHex,
          expiry: prepared.expiry,
        });
        const receipt = await this.chain.verifyMovement({
          phase: 'refund',
          txHash: submitted.txHash,
          orderId: order.order_id,
          buyer: order.buyer_account,
          seller: order.seller_account,
          sender: submitted.senderAccount,
          sellerBadgeId: order.seller_badge_id,
          amountMinor: order.amount_minor,
          parameterHex: prepared.parameterHex,
        });
        await this.orderStore.recordSettled(
          order.principal_account,
          order.order_id,
          'refunded',
          submitted.txHash,
          receipt,
        );
        settled += 1;
      } catch (error) {
        await this.orderStore.releaseClaim(order.order_id, this.workerId).catch(() => undefined);
        this.onError?.(error);
      }
    }

    return settled;
  }
}
