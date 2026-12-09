import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sha256Hex } from '@clearance/sdk';
import type { ApiContext } from '../context.js';
import type { SpendInstrumentRecord } from '../db/store.js';

export async function registerTreasuryRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get<{ Querystring: { principal?: string } }>('/api/v1/treasury', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const principal = ctx.store.principals.get(account)!;
    const escrows = ctx.store.getEscrowsByPrincipal(account);
    const tank = ctx.sponsor.getTankStatus();

    let lockedEscrowMinor = 0;
    let settledVolumeMinor = 0;
    let refundedVolumeMinor = 0;
    for (const esc of escrows) {
      if (esc.status === 'Locked' || esc.status === 'Committed') lockedEscrowMinor += esc.amountMinor;
      else if (esc.status === 'Released' || esc.status === 'DirectSettled') settledVolumeMinor += esc.amountMinor;
      else if (esc.status === 'Refunded') refundedVolumeMinor += esc.amountMinor;
    }

    const eurqPltReserveMinor = 138_920_500_000;
    const instruments = [...ctx.store.spendInstruments.values()].filter(
      (i) => i.principalAccount === account,
    );
    const sweepPolicy = ctx.store.sweepPolicies.get(account) ?? null;

    const movements = [
      ...escrows.map((e) => ({
        movementId: `mov_esc_${e.orderId}`,
        orderId: e.orderId,
        direction: e.status === 'Refunded' ? ('INFLOW' as const) : ('OUTFLOW' as const),
        rail: e.rail,
        counterparty: e.sellerDomain,
        amountMinor: e.amountMinor,
        currency: e.rail === 'plt_direct' ? ('EURQ' as const) : ('tEURQ' as const),
        status: e.status,
        txHash: e.settleTxHash ?? e.lockTxHash,
        timestampIso: e.settledAtIso ?? e.lockedAtIso,
      })),
      {
        movementId: 'mov_mint_seed',
        orderId: null,
        direction: 'INFLOW' as const,
        rail: 'cis2_teurq_escrow' as const,
        counterparty: 'Concordium Protocol 10 Treasury Mint',
        amountMinor: 10_000_000_000,
        currency: 'tEURQ' as const,
        status: 'Finalized',
        txHash: sha256Hex(`treasury-seed-${account}`),
        timestampIso: new Date(Date.now() - 86_400_000).toISOString(),
      },
    ].sort((a, b) => Date.parse(b.timestampIso) - Date.parse(a.timestampIso));

    const statements = [
      {
        statementId: 'STMT-2026-12-09',
        periodLabel: 'Current Clearing Window',
        openingMinor: 10_083_000_000,
        inflowsMinor: refundedVolumeMinor,
        outflowsMinor: settledVolumeMinor + lockedEscrowMinor,
        closingMinor: principal.teurqBalanceMinor,
        merkleRootHex: sha256Hex(`${account}:${principal.teurqBalanceMinor}:${escrows.length}`),
        reconciled: true,
      },
      {
        statementId: 'STMT-2026-12-08',
        periodLabel: 'Prior Clearing Window',
        openingMinor: 12_400_000_000,
        inflowsMinor: 0,
        outflowsMinor: 2_317_000_000,
        closingMinor: 10_083_000_000,
        merkleRootHex: sha256Hex(`${account}:prior-day-merkle`),
        reconciled: true,
      },
    ];

    return {
      principalAccount: account,
      entityName: principal.entityName,
      corporateLei: principal.corporateLei,
      balances: {
        eurqPltReserveMinor,
        teurqCis2AvailableMinor: principal.teurqBalanceMinor,
        totalTreasuryEurMinor: eurqPltReserveMinor + principal.teurqBalanceMinor,
        lockedEscrowMinor,
        settledVolumeMinor,
        refundedVolumeMinor,
        sponsorRemainingCcd: tank.remainingCcd,
        sponsorCapacityCcd: tank.capacityCcd,
      },
      instruments,
      sweepPolicy,
      movements,
      statements,
    };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      label: string;
      assignedAgentHandle?: string;
      rail?: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
      perTxLimitMinor: number;
      monthlyLimitMinor: number;
      allowedCategories?: string[];
    };
  }>('/api/v1/treasury/instruments', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const label = (req.body?.label ?? '').trim();
    const perTx = Math.floor(req.body?.perTxLimitMinor ?? 0);
    const monthly = Math.floor(req.body?.monthlyLimitMinor ?? 0);

    if (!label) {
      return reply.status(400).send({
        code: 'INVALID_INSTRUMENT_LABEL',
        message: 'Spend instrument label is required',
        status: 400,
      });
    }
    if (perTx <= 0 || monthly < perTx) {
      return reply.status(400).send({
        code: 'INVALID_INSTRUMENT_LIMITS',
        message: 'monthlyLimitMinor must be greater than or equal to perTxLimitMinor and positive',
        status: 400,
      });
    }

    const instrumentId = `inst_${randomUUID().slice(0, 8)}`;
    const record: SpendInstrumentRecord = {
      instrumentId,
      principalAccount: account,
      label,
      assignedAgentHandle: req.body.assignedAgentHandle?.trim() || '@sub-agent-base-01',
      rail: req.body.rail ?? 'cis2_teurq_escrow',
      perTxLimitMinor: perTx,
      monthlyLimitMinor: monthly,
      spentMonthMinor: 0,
      allowedCategories: req.body.allowedCategories?.length
        ? req.body.allowedCategories
        : ['Market Data', 'Cloud Compute'],
      status: 'Active',
      createdAtIso: new Date().toISOString(),
    };
    ctx.store.spendInstruments.set(instrumentId, record);

    ctx.logAudit({
      principalAccount: account,
      category: 'DELEGATION',
      summary: `Issued spend instrument "${label}" (${record.assignedAgentHandle}, per-tx EUR ${(perTx / 1_000_000).toFixed(2)})`,
      txHash: sha256Hex(`instrument:${instrumentId}`),
      payload: { ...record },
    });
    ctx.emitSse('treasury.instrument.created', { instrument: record });

    return reply.status(201).send({ instrument: record });
  });

  app.patch<{
    Params: { instrumentId: string };
    Body: {
      status?: 'Active' | 'Frozen';
      perTxLimitMinor?: number;
      monthlyLimitMinor?: number;
    };
  }>('/api/v1/treasury/instruments/:instrumentId', async (req, reply) => {
    const existing = ctx.store.spendInstruments.get(req.params.instrumentId);
    if (!existing) {
      return reply.status(404).send({
        code: 'INSTRUMENT_NOT_FOUND',
        message: `Spend instrument ${req.params.instrumentId} not found`,
        status: 404,
      });
    }
    const nextPerTx =
      req.body?.perTxLimitMinor !== undefined ? Math.floor(req.body.perTxLimitMinor) : existing.perTxLimitMinor;
    const nextMonthly =
      req.body?.monthlyLimitMinor !== undefined ? Math.floor(req.body.monthlyLimitMinor) : existing.monthlyLimitMinor;
    if (nextPerTx <= 0 || nextMonthly < nextPerTx) {
      return reply.status(400).send({
        code: 'INVALID_INSTRUMENT_LIMITS',
        message: 'monthlyLimitMinor must be >= perTxLimitMinor and > 0',
        status: 400,
      });
    }
    existing.perTxLimitMinor = nextPerTx;
    existing.monthlyLimitMinor = nextMonthly;
    if (req.body?.status === 'Active' || req.body?.status === 'Frozen') {
      existing.status = req.body.status;
    }

    ctx.logAudit({
      principalAccount: existing.principalAccount,
      category: 'DELEGATION',
      summary: `Updated spend instrument "${existing.label}" (${existing.status})`,
      txHash: null,
      payload: { ...existing },
    });

    return { instrument: existing };
  });

  app.patch<{
    Body: {
      principalAccount?: string;
      enabled?: boolean;
      targetReserveMinor?: number;
      sweepThresholdMinor?: number;
      schedule?: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL';
    };
  }>('/api/v1/treasury/sweep', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const policy = ctx.store.sweepPolicies.get(account);
    if (!policy) {
      return reply.status(404).send({ code: 'SWEEP_POLICY_NOT_FOUND', message: 'Not found', status: 404 });
    }
    if (typeof req.body?.enabled === 'boolean') policy.enabled = req.body.enabled;
    if (typeof req.body?.targetReserveMinor === 'number' && req.body.targetReserveMinor >= 0) {
      policy.targetReserveMinor = Math.floor(req.body.targetReserveMinor);
    }
    if (typeof req.body?.sweepThresholdMinor === 'number' && req.body.sweepThresholdMinor > 0) {
      policy.sweepThresholdMinor = Math.floor(req.body.sweepThresholdMinor);
    }
    if (req.body?.schedule) {
      policy.schedule = req.body.schedule;
    }
    policy.lastSweepAtIso = new Date().toISOString();
    return { sweepPolicy: policy };
  });
}
