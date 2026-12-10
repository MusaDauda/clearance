import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ClearanceError, type ConcordiumLiveBridge, type TestnetTeurqDeployment } from '@clearance/sdk';
import type { LiveEscrowOrderStore } from '../db/live-escrow-orders.js';
import type { LiveSpendInstrumentRecord, LiveSweepPolicyRecord, LiveTreasuryStore } from '../db/live-treasury.js';

const uint64Pattern = /^(?:0|[1-9][0-9]{0,19})$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function parseMinor(value: unknown, field: string): string {
  const str = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : '';
  if (!uint64Pattern.test(str)) {
    throw new ClearanceError('INVALID_INSTRUMENT_LIMITS', `${field} must be an unsigned integer minor amount`, 400);
  }
  return str;
}

function serializeInstrument(r: LiveSpendInstrumentRecord) {
  return {
    instrumentId: r.instrument_id,
    principalAccount: r.principal_account,
    label: r.label,
    assignedAgentHandle: r.assigned_agent_handle,
    rail: r.rail,
    perTxLimitMinor: r.per_tx_limit_minor,
    monthlyLimitMinor: r.monthly_limit_minor,
    spentMonthMinor: r.spent_month_minor,
    allowedCategories: r.allowed_categories,
    status: r.status,
    createdAtIso: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  };
}

function serializeSweep(s: LiveSweepPolicyRecord) {
  return {
    principalAccount: s.principal_account,
    enabled: s.enabled,
    targetReserveMinor: s.target_reserve_minor,
    sweepThresholdMinor: s.sweep_threshold_minor,
    schedule: s.schedule,
    lastSweepAtIso: s.last_sweep_at instanceof Date ? s.last_sweep_at.toISOString() : s.last_sweep_at,
  };
}

export function registerLiveTreasuryRoutes(
  app: FastifyInstance,
  store: LiveTreasuryStore,
  liveChain: ConcordiumLiveBridge,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
  tokenDeployment: () => TestnetTeurqDeployment,
  escrowOrders: LiveEscrowOrderStore | null,
) {
  app.get('/api/v1/treasury', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const [instruments, sweepPolicy, orders] = await Promise.all([
      store.listInstruments(account),
      store.getOrInitSweepPolicy(account),
      escrowOrders ? escrowOrders.listByPrincipal(account) : Promise.resolve([]),
    ]);

    let ccdBalanceMicro: string | null = null;
    let eurqPltReserveMinor: string | null = null;
    let teurqCis2AvailableMinor: string | null = null;

    try {
      const acc = await liveChain.lookupAccount(account);
      if (acc.foundOnChain) {
        ccdBalanceMicro = acc.availableMicroCcd ?? acc.totalMicroCcd ?? '0';
      }
    } catch {
      ccdBalanceMicro = null;
    }

    try {
      const teurq = await liveChain.getTeurqBalance(tokenDeployment(), account);
      teurqCis2AvailableMinor = teurq.balanceMinor;
    } catch {
      teurqCis2AvailableMinor = null;
    }

    let lockedEscrowMinor = 0n;
    let settledVolumeMinor = 0n;
    let refundedVolumeMinor = 0n;
    for (const order of orders) {
      const amt = BigInt(order.amount_minor);
      if (order.state === 'locked' || order.state === 'committed') lockedEscrowMinor += amt;
      else if (order.state === 'released') settledVolumeMinor += amt;
      else if (order.state === 'refunded') refundedVolumeMinor += amt;
    }

    const movements = orders.map((order) => ({
      movementId: `mov_esc_${order.order_id}`,
      orderId: order.order_id,
      direction: order.state === 'refunded' ? ('INFLOW' as const) : ('OUTFLOW' as const),
      rail: 'cis2_teurq_escrow' as const,
      counterparty: order.seller_account,
      amountMinor: order.amount_minor,
      currency: 'tEURQ' as const,
      status: order.state,
      txHash: order.settlement_tx_hash ?? order.commit_tx_hash ?? order.lock_tx_hash,
      timestampIso: (order.updated_at instanceof Date ? order.updated_at : new Date(order.updated_at)).toISOString(),
    }));

    return reply.header('Cache-Control', 'no-store').send({
      principalAccount: account,
      balances: {
        ccdBalanceMicro,
        eurqPltReserveMinor,
        teurqCis2AvailableMinor,
        lockedEscrowMinor: lockedEscrowMinor.toString(),
        settledVolumeMinor: settledVolumeMinor.toString(),
        refundedVolumeMinor: refundedVolumeMinor.toString(),
      },
      instruments: instruments.map(serializeInstrument),
      sweepPolicy: serializeSweep(sweepPolicy),
      movements,
    });
  });

  app.post<{
    Body: {
      label?: string;
      assignedAgentHandle?: string;
      rail?: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
      perTxLimitMinor?: unknown;
      monthlyLimitMinor?: unknown;
      allowedCategories?: string[];
    };
  }>('/api/v1/treasury/instruments', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const label = (req.body?.label ?? '').trim();
    if (!label) {
      throw new ClearanceError('INVALID_INSTRUMENT_LABEL', 'Spend instrument label is required', 400);
    }
    const perTxLimitMinor = parseMinor(req.body?.perTxLimitMinor, 'perTxLimitMinor');
    const monthlyLimitMinor = parseMinor(req.body?.monthlyLimitMinor, 'monthlyLimitMinor');
    if (BigInt(perTxLimitMinor) <= 0n || BigInt(monthlyLimitMinor) < BigInt(perTxLimitMinor)) {
      throw new ClearanceError('INVALID_INSTRUMENT_LIMITS', 'monthlyLimitMinor must be >= perTxLimitMinor and > 0', 400);
    }
    const rail = req.body?.rail ?? 'cis2_teurq_escrow';
    if (rail !== 'cis2_teurq_escrow' && rail !== 'plt_direct' && rail !== 'native_ccd_escrow') {
      throw new ClearanceError('INVALID_INSTRUMENT_RAIL', 'Unsupported settlement rail', 400);
    }
    const created = await store.createInstrument(account, {
      label,
      assignedAgentHandle: req.body?.assignedAgentHandle?.trim() || '@sub-agent-base-01',
      rail,
      perTxLimitMinor,
      monthlyLimitMinor,
      allowedCategories: req.body?.allowedCategories?.length ? req.body.allowedCategories : ['Market Data'],
    });
    return reply.status(201).header('Cache-Control', 'no-store').send({ instrument: serializeInstrument(created) });
  });

  app.patch<{
    Params: { instrumentId: string };
    Body: { status?: 'Active' | 'Frozen'; perTxLimitMinor?: unknown; monthlyLimitMinor?: unknown };
  }>('/api/v1/treasury/instruments/:instrumentId', async (req, reply) => {
    const account = await authenticatedAccount(req);
    if (!uuidPattern.test(req.params.instrumentId)) {
      throw new ClearanceError('INVALID_INSTRUMENT_ID', 'Expected a UUID v4 instrument ID', 400);
    }
    const updated = await store.updateInstrument(account, req.params.instrumentId, {
      status: req.body?.status === 'Active' || req.body?.status === 'Frozen' ? req.body.status : undefined,
      perTxLimitMinor: req.body?.perTxLimitMinor !== undefined ? parseMinor(req.body.perTxLimitMinor, 'perTxLimitMinor') : undefined,
      monthlyLimitMinor: req.body?.monthlyLimitMinor !== undefined ? parseMinor(req.body.monthlyLimitMinor, 'monthlyLimitMinor') : undefined,
    });
    return reply.header('Cache-Control', 'no-store').send({ instrument: serializeInstrument(updated) });
  });

  app.patch<{
    Body: {
      enabled?: boolean;
      targetReserveMinor?: unknown;
      sweepThresholdMinor?: unknown;
      schedule?: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL';
    };
  }>('/api/v1/treasury/sweep', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const schedule = req.body?.schedule;
    if (schedule !== undefined && schedule !== 'HOURLY' && schedule !== 'EOD_1700_CET' && schedule !== 'MANUAL') {
      throw new ClearanceError('INVALID_SWEEP_SCHEDULE', 'Unsupported sweep schedule', 400);
    }
    const targetReserveMinor = req.body?.targetReserveMinor !== undefined
      ? parseMinor(req.body.targetReserveMinor, 'targetReserveMinor')
      : undefined;
    const sweepThresholdMinor = req.body?.sweepThresholdMinor !== undefined
      ? parseMinor(req.body.sweepThresholdMinor, 'sweepThresholdMinor')
      : undefined;
    if (sweepThresholdMinor !== undefined && BigInt(sweepThresholdMinor) <= 0n) {
      throw new ClearanceError('INVALID_SWEEP_THRESHOLD', 'sweepThresholdMinor must be > 0', 400);
    }
    const updated = await store.updateSweepPolicy(account, {
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
      targetReserveMinor,
      sweepThresholdMinor,
      schedule,
    });
    return reply.header('Cache-Control', 'no-store').send({ sweepPolicy: serializeSweep(updated) });
  });
}
