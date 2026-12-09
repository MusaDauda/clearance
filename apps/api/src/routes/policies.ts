import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';
import type { SpendPolicyRuleRecord } from '../db/store.js';

const JURISDICTION_CATALOG: ReadonlyArray<{
  code: string;
  name: string;
  regime: string;
}> = [
  { code: 'GB', name: 'United Kingdom', regime: 'UK Online Safety Act + FCA' },
  { code: 'DE', name: 'Germany', regime: 'EU AI Act Art. 12 + BaFin' },
  { code: 'FR', name: 'France', regime: 'EU AI Act Art. 12 + ACPR' },
  { code: 'NL', name: 'Netherlands', regime: 'EU AI Act Art. 12 + DNB' },
  { code: 'CH', name: 'Switzerland', regime: 'FINMA DLT Clearing' },
  { code: 'SE', name: 'Sweden', regime: 'EU AI Act Art. 12 + Finansinspektionen' },
  { code: 'NO', name: 'Norway', regime: 'EEA MiCA / AI Act Alignment' },
  { code: 'FI', name: 'Finland', regime: 'EU AI Act Art. 12 + FIN-FSA' },
];

export async function registerPolicyRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get<{ Querystring: { principal?: string } }>('/api/v1/policies', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const principal = ctx.store.principals.get(account)!;
    const spendRules = [...ctx.store.spendPolicyRules.values()]
      .filter((r) => r.principalAccount === account)
      .sort((a, b) => a.priority - b.priority);

    const jurisdictionMatrix = JURISDICTION_CATALOG.map((j) => ({
      code: j.code,
      name: j.name,
      regime: j.regime,
      allowed: principal.allowedCountries.includes(j.code),
      requiresAge18Zk: principal.minimumAgeYears >= 18,
    }));

    return {
      principalAccount: account,
      autoSpendCapMinor: principal.autoSpendCapMinor,
      dailySwarmCapMinor: principal.dailySwarmCapMinor,
      minimumAgeYears: principal.minimumAgeYears,
      allowedCountries: principal.allowedCountries,
      spendRules,
      jurisdictionMatrix,
      firewallRules: [...ctx.store.firewallRules.values()],
    };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      name: string;
      minAmountMinor: number;
      maxAmountMinor?: number | null;
      categories?: string[];
      action: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
      approverRole?: string;
    };
  }>('/api/v1/policies/rules', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const name = (req.body?.name ?? '').trim();
    if (!name) {
      return reply.status(400).send({
        code: 'INVALID_RULE_NAME',
        message: 'Policy rule name is required',
        status: 400,
      });
    }
    const minAmount = Math.max(0, Math.floor(req.body.minAmountMinor ?? 0));
    const maxAmount =
      req.body.maxAmountMinor === null || req.body.maxAmountMinor === undefined
        ? null
        : Math.floor(req.body.maxAmountMinor);
    if (maxAmount !== null && maxAmount < minAmount) {
      return reply.status(400).send({
        code: 'INVALID_RULE_RANGE',
        message: 'maxAmountMinor must be greater than or equal to minAmountMinor',
        status: 400,
      });
    }

    const ruleId = `pol_${randomUUID().slice(0, 8)}`;
    const record: SpendPolicyRuleRecord = {
      ruleId,
      principalAccount: account,
      name,
      priority: ctx.store.spendPolicyRules.size + 1,
      minAmountMinor: minAmount,
      maxAmountMinor: maxAmount,
      categories: req.body.categories?.length ? req.body.categories : ['Market Data', 'Cloud Compute'],
      action: req.body.action,
      approverRole: req.body.approverRole?.trim() || 'Treasury Principal',
      enabled: true,
      updatedAtIso: new Date().toISOString(),
    };
    ctx.store.spendPolicyRules.set(ruleId, record);

    ctx.logAudit({
      principalAccount: account,
      category: 'CONSENT',
      summary: `Created spend policy rule "${name}" (${record.action})`,
      txHash: null,
      payload: { ...record },
    });

    return reply.status(201).send({ rule: record });
  });

  app.patch<{
    Params: { ruleId: string };
    Body: { enforcement?: 'ENFORCED' | 'SHADOW'; expression?: string };
  }>('/api/v1/policies/firewall/:ruleId', async (req, reply) => {
    const existing = ctx.store.firewallRules.get(req.params.ruleId);
    if (!existing) {
      return reply.status(404).send({
        code: 'FIREWALL_RULE_NOT_FOUND',
        message: `Firewall rule ${req.params.ruleId} not found`,
        status: 404,
      });
    }
    if (req.body?.enforcement === 'ENFORCED' || req.body?.enforcement === 'SHADOW') {
      existing.enforcement = req.body.enforcement;
    }
    if (req.body?.expression?.trim()) {
      existing.expression = req.body.expression.trim();
    }
    return { rule: existing };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      candidateAutoSpendCapMinor: number;
      candidateDailyCapMinor: number;
      allowedCountries?: string[];
    };
  }>('/api/v1/policies/backtest', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const autoCap = Math.floor(req.body?.candidateAutoSpendCapMinor ?? principal.autoSpendCapMinor);
    const dailyCap = Math.floor(req.body?.candidateDailyCapMinor ?? principal.dailySwarmCapMinor);
    if (autoCap <= 0 || dailyCap < autoCap) {
      return reply.status(400).send({
        code: 'INVALID_BACKTEST_CAPS',
        message: 'candidateDailyCapMinor must be >= candidateAutoSpendCapMinor and > 0',
        status: 400,
      });
    }

    const allowed = new Set(
      (req.body?.allowedCountries?.length ? req.body.allowedCountries : principal.allowedCountries).map((c) =>
        c.toUpperCase(),
      ),
    );

    // Deterministic 30-day synthetic replay basket derived from real counterparties.
    const historicalSample: ReadonlyArray<{
      label: string;
      domain: string;
      jurisdiction: string;
      amountMinor: number;
      occurrences: number;
      spoofed: boolean;
    }> = [
      { label: 'Aviation & FX micro-feeds', domain: 'acme-data.io', jurisdiction: 'GB', amountMinor: 25_000_000, occurrences: 184, spoofed: false },
      { label: 'G10 FX depth snapshots', domain: 'bloomberg-feed.io', jurisdiction: 'GB', amountMinor: 42_500_000, occurrences: 126, spoofed: false },
      { label: 'SE3 intraday grid ticks', domain: 'nordpool-energy.se', jurisdiction: 'SE', amountMinor: 28_000_000, occurrences: 92, spoofed: false },
      { label: 'EUR swap curve strips', domain: 'bloomberg-feed.io', jurisdiction: 'GB', amountMinor: 380_000_000, occurrences: 18, spoofed: false },
      { label: 'H200 10M token inference batches', domain: 'anthropic-compute.eu', jurisdiction: 'DE', amountMinor: 500_000_000, occurrences: 14, spoofed: false },
      { label: 'Lookalike origin probes', domain: 'acme-data-verify.io', jurisdiction: 'UNVERIFIED', amountMinor: 95_000_000, occurrences: 11, spoofed: true },
    ];

    let sampleSize = 0;
    let autoApprovedCount = 0;
    let escalatedToHumanCount = 0;
    let blockedCount = 0;

    const breakdown = historicalSample.map((row) => {
      sampleSize += row.occurrences;
      let outcome: 'AUTO_APPROVED' | 'ESCALATED_402' | 'BLOCKED';
      if (row.spoofed || !allowed.has(row.jurisdiction)) {
        outcome = 'BLOCKED';
        blockedCount += row.occurrences;
      } else if (row.amountMinor <= autoCap && row.amountMinor <= dailyCap) {
        outcome = 'AUTO_APPROVED';
        autoApprovedCount += row.occurrences;
      } else {
        outcome = 'ESCALATED_402';
        escalatedToHumanCount += row.occurrences;
      }
      return {
        label: row.label,
        domain: row.domain,
        jurisdiction: row.jurisdiction,
        amountMinor: row.amountMinor,
        occurrences: row.occurrences,
        outcome,
      };
    });

    return {
      windowDays: 30,
      candidateAutoSpendCapMinor: autoCap,
      candidateDailyCapMinor: dailyCap,
      sampleSize,
      autoApprovedCount,
      escalatedToHumanCount,
      blockedCount,
      autoApprovalRatePct: Math.round((autoApprovedCount / Math.max(1, sampleSize)) * 1000) / 10,
      simulatedLatencyP99Ms: 19.2,
      breakdown,
    };
  });
}
