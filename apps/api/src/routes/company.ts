import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';
import type { SupportCaseRecord, TeamMemberRecord } from '../db/store.js';

const SLA_MINUTES_BY_SEVERITY: Record<'P1' | 'P2' | 'P3' | 'P4', number> = {
  P1: 15,
  P2: 30,
  P3: 120,
  P4: 480,
};

export async function registerCompanyRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get<{ Querystring: { principal?: string } }>('/api/v1/support/cases', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const cases = ctx.store.supportCases.filter((c) => c.principalAccount === account);
    return { cases };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      severity?: 'P1' | 'P2' | 'P3' | 'P4';
      category?: SupportCaseRecord['category'];
      subject: string;
      description: string;
      requesterEmail: string;
      diagnosticRef?: string;
    };
  }>('/api/v1/support/cases', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const subject = (req.body?.subject ?? '').trim();
    const description = (req.body?.description ?? '').trim();
    const email = (req.body?.requesterEmail ?? '').trim();

    if (!subject || !description || !email.includes('@')) {
      return reply.status(400).send({
        code: 'INVALID_SUPPORT_CASE',
        message: 'Subject, description, and valid requesterEmail are required',
        status: 400,
      });
    }

    const severity = req.body.severity ?? 'P3';
    const record: SupportCaseRecord = {
      caseId: `CASE-${2042 + ctx.store.supportCases.length}`,
      principalAccount: account,
      severity,
      category: req.body.category ?? 'Domain Verification',
      subject,
      description,
      requesterEmail: email,
      diagnosticRef: req.body.diagnosticRef?.trim() || 'diag_auto_attached',
      status: 'Open',
      slaTargetMinutes: SLA_MINUTES_BY_SEVERITY[severity],
      createdAtIso: new Date().toISOString(),
    };
    ctx.store.supportCases.unshift(record);
    return reply.status(201).send({ supportCase: record });
  });

  app.post<{
    Body: {
      fullName: string;
      workEmail: string;
      companyName: string;
      corporateLei?: string;
      monthlyVolumeBand?: string;
      message?: string;
    };
  }>('/api/v1/contact', async (req, reply) => {
    const fullName = (req.body?.fullName ?? '').trim();
    const workEmail = (req.body?.workEmail ?? '').trim();
    const companyName = (req.body?.companyName ?? '').trim();
    if (!fullName || !workEmail.includes('@') || !companyName) {
      return reply.status(400).send({
        code: 'INVALID_CONTACT_INQUIRY',
        message: 'fullName, valid workEmail, and companyName are required',
        status: 400,
      });
    }

    const inquiry = {
      inquiryId: `INQ-${randomUUID().slice(0, 8).toUpperCase()}`,
      fullName,
      workEmail,
      companyName,
      corporateLei: (req.body.corporateLei ?? '').trim().toUpperCase(),
      monthlyVolumeBand: req.body.monthlyVolumeBand ?? 'EUR 1M to EUR 10M',
      message: (req.body.message ?? '').trim(),
      createdAtIso: new Date().toISOString(),
    };
    ctx.store.contactInquiries.unshift(inquiry);
    return reply.status(201).send({ inquiry });
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/organization', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const settings = ctx.store.orgSettings.get(account)!;
    const members = [...ctx.store.teamMembers.values()].filter(
      (m) => m.principalAccount === account,
    );
    const operatorSummary = {
      verifiedEntitiesCount: ctx.store.principals.size + 140,
      activeSwarmAgentsGlobal: ctx.store.subAgents.size + 845,
      sponsorPoolCcd: ctx.sponsor.getTankStatus().remainingCcd,
      principals: [...ctx.store.principals.values()].map((p) => ({
        principalAccount: p.principalAccount,
        entityName: p.entityName,
        corporateLei: p.corporateLei,
        jurisdiction: p.jurisdiction,
        swarmEpoch: p.swarmEpoch,
        globalKillSwitch: p.globalKillSwitch,
        teurqBalanceMinor: p.teurqBalanceMinor,
      })),
    };
    return { settings, members, operatorSummary };
  });

  app.patch<{
    Body: {
      principalAccount?: string;
      legalEntityName?: string;
      samlSsoEnabled?: boolean;
      samlIdpEntityId?: string;
      scimDirectorySync?: boolean;
      hardwarePasskeyRequired?: boolean;
      dualControlThresholdMinor?: number;
      dossierRetentionYears?: number;
    };
  }>('/api/v1/organization', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const settings = ctx.store.orgSettings.get(account)!;
    const principal = ctx.store.principals.get(account)!;

    if (req.body?.legalEntityName?.trim()) {
      settings.legalEntityName = req.body.legalEntityName.trim();
      principal.entityName = settings.legalEntityName;
    }
    if (typeof req.body?.samlSsoEnabled === 'boolean') settings.samlSsoEnabled = req.body.samlSsoEnabled;
    if (req.body?.samlIdpEntityId?.trim()) settings.samlIdpEntityId = req.body.samlIdpEntityId.trim();
    if (typeof req.body?.scimDirectorySync === 'boolean') settings.scimDirectorySync = req.body.scimDirectorySync;
    if (typeof req.body?.hardwarePasskeyRequired === 'boolean') {
      settings.hardwarePasskeyRequired = req.body.hardwarePasskeyRequired;
    }
    if (typeof req.body?.dualControlThresholdMinor === 'number' && req.body.dualControlThresholdMinor > 0) {
      settings.dualControlThresholdMinor = Math.floor(req.body.dualControlThresholdMinor);
    }
    if (typeof req.body?.dossierRetentionYears === 'number' && req.body.dossierRetentionYears >= 1) {
      settings.dossierRetentionYears = Math.floor(req.body.dossierRetentionYears);
    }
    settings.updatedAtIso = new Date().toISOString();

    return { settings };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      fullName: string;
      email: string;
      role: TeamMemberRecord['role'];
    };
  }>('/api/v1/organization/members', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const fullName = (req.body?.fullName ?? '').trim();
    const email = (req.body?.email ?? '').trim().toLowerCase();
    if (!fullName || !email.includes('@')) {
      return reply.status(400).send({
        code: 'INVALID_MEMBER_INVITE',
        message: 'fullName and valid email are required',
        status: 400,
      });
    }
    const memberId = `mem_${randomUUID().slice(0, 8)}`;
    const member: TeamMemberRecord = {
      memberId,
      principalAccount: account,
      fullName,
      email,
      role: req.body.role ?? 'Developer',
      mfaMethod: 'Passkey Enclave',
      status: 'Invited',
      joinedAtIso: new Date().toISOString(),
    };
    ctx.store.teamMembers.set(memberId, member);
    return reply.status(201).send({ member });
  });

  app.patch<{
    Params: { memberId: string };
    Body: { role?: TeamMemberRecord['role']; status?: 'Active' | 'Invited' };
  }>('/api/v1/organization/members/:memberId', async (req, reply) => {
    const member = ctx.store.teamMembers.get(req.params.memberId);
    if (!member) {
      return reply.status(404).send({
        code: 'MEMBER_NOT_FOUND',
        message: `Team member ${req.params.memberId} not found`,
        status: 404,
      });
    }
    if (req.body?.role) member.role = req.body.role;
    if (req.body?.status) member.status = req.body.status;
    return { member };
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/billing', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const escrows = ctx.store.getEscrowsByPrincipal(account);
    const settledMinor = escrows
      .filter((e) => e.status === 'Released' || e.status === 'DirectSettled')
      .reduce((s, e) => s + e.amountMinor, 0);
    const invoices = ctx.store.billingInvoices.filter((i) => i.principalAccount === account);

    return {
      plan: {
        tierId: 'clearing-desk',
        name: 'Clearing Desk Institutional',
        monthlyBaseMinor: 950_000_000,
        takeRateBps: 8,
        includedSponsoredGasTx: 50_000,
        maxSubAgents: 2_000,
        dossierRetentionYears: 10,
      },
      currentPeriod: {
        periodLabel: 'Dec 2026 (Month-to-Date)',
        settledVolumeMinor: settledMinor + 308_925_000_000,
        meteredFeeMinor: Math.round((settledMinor + 308_925_000_000) * 0.0008),
        sponsoredTransactionsCount: 4_812 + escrows.length,
        userGasPaidEurMinor: 0,
      },
      invoices,
    };
  });
}
