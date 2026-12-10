import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, type ConcordiumLiveBridge } from '@clearance/sdk';
import type { LiveEscrowOrderRecord, LiveEscrowOrderStore } from '../src/db/live-escrow-orders.js';
import type {
  LiveSpendInstrumentRecord,
  LiveSweepPolicyRecord,
  LiveTreasuryStore,
} from '../src/db/live-treasury.js';
import { registerLiveTreasuryRoutes } from '../src/routes/live-treasury.js';

const principal = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const seller = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';

let app: ReturnType<typeof Fastify> | null = null;

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

describe('live treasury routes', () => {
  it('serves live CCD/EURQ/tEURQ balances, persisted escrow movements, instruments, and sweep policy', async () => {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });

    const instruments = new Map<string, LiveSpendInstrumentRecord>();
    let sweep: LiveSweepPolicyRecord = {
      principal_account: principal,
      enabled: false,
      target_reserve_minor: '0',
      sweep_threshold_minor: '1000000',
      schedule: 'MANUAL',
      last_sweep_at: null,
      updated_at: new Date(),
    };

    const store = {
      async listInstruments() {
        return [...instruments.values()];
      },
      async createInstrument(_p: string, input: {
        label: string;
        assignedAgentHandle: string;
        rail: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
        perTxLimitMinor: string;
        monthlyLimitMinor: string;
        allowedCategories: string[];
      }) {
        const rec: LiveSpendInstrumentRecord = {
          instrument_id: randomUUID(),
          principal_account: principal,
          label: input.label,
          assigned_agent_handle: input.assignedAgentHandle,
          rail: input.rail,
          per_tx_limit_minor: input.perTxLimitMinor,
          monthly_limit_minor: input.monthlyLimitMinor,
          spent_month_minor: '0',
          allowed_categories: input.allowedCategories,
          status: 'Active',
          created_at: new Date(),
          updated_at: new Date(),
        };
        instruments.set(rec.instrument_id, rec);
        return rec;
      },
      async updateInstrument(
        _p: string,
        instrumentId: string,
        patch: Partial<{ status: 'Active' | 'Frozen'; perTxLimitMinor: string; monthlyLimitMinor: string }>,
      ) {
        const cur = instruments.get(instrumentId);
        if (!cur) throw new ClearanceError('INSTRUMENT_NOT_FOUND', 'Not found', 404);
        const updated: LiveSpendInstrumentRecord = {
          ...cur,
          status: patch.status ?? cur.status,
          per_tx_limit_minor: patch.perTxLimitMinor ?? cur.per_tx_limit_minor,
          monthly_limit_minor: patch.monthlyLimitMinor ?? cur.monthly_limit_minor,
          updated_at: new Date(),
        };
        instruments.set(instrumentId, updated);
        return updated;
      },
      async getOrInitSweepPolicy() {
        return sweep;
      },
      async updateSweepPolicy(_p: string, patch: Partial<{ enabled: boolean; targetReserveMinor: string; sweepThresholdMinor: string; schedule: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL' }>) {
        sweep = {
          ...sweep,
          enabled: patch.enabled ?? sweep.enabled,
          target_reserve_minor: patch.targetReserveMinor ?? sweep.target_reserve_minor,
          sweep_threshold_minor: patch.sweepThresholdMinor ?? sweep.sweep_threshold_minor,
          schedule: patch.schedule ?? sweep.schedule,
          updated_at: new Date(),
        };
        return sweep;
      },
    } as unknown as LiveTreasuryStore;

    const escrowOrders = {
      async listByPrincipal(): Promise<LiveEscrowOrderRecord[]> {
        return [
          {
            order_id: '101',
            principal_account: principal,
            buyer_account: principal,
            seller_account: seller,
            seller_badge_id: '8b08000000000000',
            amount_minor: '90000',
            sla_deadline_at: new Date(),
            state: 'released',
            lock_operation_id: randomUUID(),
            lock_tx_hash: '11'.repeat(32),
            commit_tx_hash: '22'.repeat(32),
            settlement_tx_hash: '33'.repeat(32),
            committed_payload_sha256: '44'.repeat(32),
            receipt: {},
            refund_claimed_at: null,
            refund_worker_id: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ];
      },
    } as unknown as LiveEscrowOrderStore;

    const liveChain = {
      lookupAccount: vi.fn().mockResolvedValue({
        foundOnChain: true,
        availableMicroCcd: '18395000000',
        totalMicroCcd: '18395000000',
      }),
      getTeurqBalance: vi.fn().mockResolvedValue({ balanceMinor: '1250000' }),
    } as unknown as ConcordiumLiveBridge;

    registerLiveTreasuryRoutes(
      app,
      store,
      liveChain,
      async () => principal,
      () => ({ index: 13358n, moduleReference: 'aa'.repeat(32) }),
      escrowOrders,
    );

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/treasury/instruments',
      payload: { label: 'Base Agent Card', perTxLimitMinor: '100000', monthlyLimitMinor: '500000' },
    });
    expect(created.statusCode).toBe(201);
    const instrumentId = created.json().instrument.instrumentId;

    const frozen = await app.inject({
      method: 'PATCH',
      url: `/api/v1/treasury/instruments/${instrumentId}`,
      payload: { status: 'Frozen' },
    });
    expect(frozen.statusCode).toBe(200);
    expect(frozen.json().instrument.status).toBe('Frozen');

    const sweepRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/treasury/sweep',
      payload: { enabled: true, targetReserveMinor: '250000', schedule: 'EOD_1700_CET' },
    });
    expect(sweepRes.statusCode).toBe(200);
    expect(sweepRes.json().sweepPolicy.enabled).toBe(true);

    const summary = await app.inject({ method: 'GET', url: '/api/v1/treasury' });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().balances).toMatchObject({
      ccdBalanceMicro: '18395000000',
      eurqPltReserveMinor: null,
      teurqCis2AvailableMinor: '1250000',
      settledVolumeMinor: '90000',
    });
    expect(summary.json().movements).toHaveLength(1);
    expect(summary.json().movements[0].txHash).toBe('33'.repeat(32));
    expect(summary.json().instruments).toHaveLength(1);
  });
});
