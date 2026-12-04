import type { DeterministicChainSimulator, LockProvider } from '@clearance/sdk';
import type { AuditEventRecord, InMemoryStore } from '../db/store.js';

export interface SlaWatcherStatus {
  readonly enabled: boolean;
  readonly intervalMs: number;
  readonly lastRunAtIso: string | null;
  readonly totalReapedCount: number;
  readonly totalRefundedMinor: number;
}

export interface SlaWatcherReapResult {
  readonly refundedCount: number;
  readonly refundedMinor: number;
  readonly refundedOrderIds: number[];
}

export interface SlaWatcherDeps {
  readonly store: InMemoryStore;
  readonly lockProvider: LockProvider;
  readonly simulator: DeterministicChainSimulator;
  readonly logAudit: (entry: Omit<AuditEventRecord, 'eventId' | 'createdAtIso'>) => AuditEventRecord;
  readonly emitSse: (type: string, data: Record<string, unknown>) => void;
}

export class SlaWatcher {
  private readonly deps: SlaWatcherDeps;
  private timer: NodeJS.Timeout | null = null;
  private enabled = false;
  private intervalMs = 5_000;
  private lastRunAtIso: string | null = null;
  private totalReapedCount = 0;
  private totalRefundedMinor = 0;
  private runningReap: Promise<SlaWatcherReapResult> | null = null;

  constructor(deps: SlaWatcherDeps) {
    this.deps = deps;
  }

  getStatus(): SlaWatcherStatus {
    return {
      enabled: this.enabled,
      intervalMs: this.intervalMs,
      lastRunAtIso: this.lastRunAtIso,
      totalReapedCount: this.totalReapedCount,
      totalRefundedMinor: this.totalRefundedMinor,
    };
  }

  configure(options: { enabled: boolean; intervalMs?: number }): SlaWatcherStatus {
    if (options.intervalMs !== undefined && Number.isFinite(options.intervalMs)) {
      this.intervalMs = Math.max(250, Math.floor(options.intervalMs));
    }

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    this.enabled = Boolean(options.enabled);
    if (this.enabled) {
      this.timer = setInterval(() => {
        void this.reapExpired().catch(() => undefined);
      }, this.intervalMs);
      this.timer.unref();
    }

    return this.getStatus();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.enabled = false;
  }

  resetStats(): void {
    this.stop();
    this.lastRunAtIso = null;
    this.totalReapedCount = 0;
    this.totalRefundedMinor = 0;
  }

  async reapExpired(principalAccount?: string): Promise<SlaWatcherReapResult> {
    if (this.runningReap && !principalAccount) {
      return this.runningReap;
    }

    const execute = async (): Promise<SlaWatcherReapResult> => {
      const nowMs = Date.now();
      const candidates = [...this.deps.store.escrows.values()]
        .filter(
          (rec) =>
            (rec.status === 'Locked' || rec.status === 'Committed') &&
            (!principalAccount || rec.buyerPrincipal === principalAccount) &&
            nowMs > Date.parse(rec.deadlineIso),
        )
        .sort((a, b) => a.orderId - b.orderId);

      let refundedCount = 0;
      let refundedMinor = 0;
      const refundedOrderIds: number[] = [];

      for (const candidate of candidates) {
        if (candidate.status !== 'Locked' && candidate.status !== 'Committed') {
          continue;
        }
        const result = await this.deps.lockProvider.cis2Escrow.claimTimeoutRefund({
          orderId: candidate.orderId,
          nonce: this.deps.simulator.nextAccountNonce(candidate.buyerPrincipal),
        });

        const principal = this.deps.store.principals.get(result.record.buyerPrincipal);
        if (principal) {
          principal.teurqBalanceMinor += result.record.amountMinor;
        }

        this.deps.logAudit({
          principalAccount: result.record.buyerPrincipal,
          category: 'ESCROW',
          summary: `Auto-refunded Order #${result.record.orderId} (€${(result.record.amountMinor / 1_000_000).toFixed(2)} tEURQ) after SLA timeout`,
          txHash: result.sponsoredTx.transactionHash,
          payload: {
            orderId: result.record.orderId,
            refundedMinor: result.record.amountMinor,
            trigger: 'sla_watcher',
          },
        });

        this.deps.emitSse('escrow.auto_refunded', {
          orderId: result.record.orderId,
          buyerPrincipal: result.record.buyerPrincipal,
          amountMinor: result.record.amountMinor,
          txHash: result.sponsoredTx.transactionHash,
        });

        refundedCount += 1;
        refundedMinor += result.record.amountMinor;
        refundedOrderIds.push(result.record.orderId);
      }

      this.lastRunAtIso = new Date().toISOString();
      this.totalReapedCount += refundedCount;
      this.totalRefundedMinor += refundedMinor;

      return {
        refundedCount,
        refundedMinor,
        refundedOrderIds,
      };
    };

    if (principalAccount) {
      return execute();
    }

    this.runningReap = execute().finally(() => {
      this.runningReap = null;
    });
    return this.runningReap;
  }
}
