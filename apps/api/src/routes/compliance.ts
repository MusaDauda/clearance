import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  REGULATORY_CITATIONS,
  verifySignedDossier,
  type Article12Dossier,
  type SignedArticle12Dossier,
} from '@clearance/sdk';
import type { ApiContext } from '../context.js';

function buildDossierForPrincipal(ctx: ApiContext, principalAcc: string): Article12Dossier {
  const principal = ctx.store.principals.get(principalAcc)!;
  const agents = ctx.store.getSubAgentsByPrincipal(principalAcc);
  const escrows = ctx.store.getEscrowsByPrincipal(principalAcc);
  const escalations = ctx.store.getEscalationsByPrincipal(principalAcc);
  const audits = ctx.store.getAuditEvents(principalAcc);

  const explorerBase = 'https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=';

  const delegationTimeline = audits
    .filter((a) => a.category === 'DELEGATION' || a.category === 'KILL_SWITCH')
    .map((a) => ({
      eventId: a.eventId,
      eventType: (a.category === 'KILL_SWITCH'
        ? a.summary.includes('Emergency kill switch')
          ? 'GLOBAL_KILL_SWITCH'
          : 'REVOKE_SUB_AGENT'
        : 'REGISTER_SUB_AGENT') as 'REGISTER_SUB_AGENT' | 'REVOKE_SUB_AGENT' | 'GLOBAL_KILL_SWITCH',
      subAgentKeyHex: agents[0]?.publicKeyHex ?? '00'.repeat(32),
      chainType: agents[0]?.chainType ?? ('evm-secp256k1' as const),
      perTxCapMinor: principal.autoSpendCapMinor,
      dailyCapMinor: principal.dailySwarmCapMinor,
      txHash: a.txHash ?? '0'.repeat(64),
      explorerUrl: `${explorerBase}${a.txHash ?? '0'.repeat(64)}`,
      finalizedAtIso: a.createdAtIso,
    }));

  const humanConsentReceipts = escalations
    .filter((e) => e.status === 'APPROVED')
    .map((e) => ({
      orderId: e.orderId,
      consentTier: 'ONCHAIN_HUMAN_COSIGN' as const,
      amountMinor: e.amountMinor,
      thresholdMinor: e.thresholdMinor,
      verifiedSellerDomain: e.sellerDomain,
      sellerBadgeId: e.sellerBadgeId,
      humanApproverAccount: principalAcc,
      sponsoredTxHash: e.approvalTxHash ?? '0'.repeat(64),
      explorerUrl: `${explorerBase}${e.approvalTxHash ?? '0'.repeat(64)}`,
      approvedAtIso: e.resolvedAtIso ?? e.createdAtIso,
    }));

  const escrowAndSybilAudit = escrows.map((e) => {
    const rev = ctx.store.reviews.find((r) => r.orderId === e.orderId);
    const outcome =
      e.status === 'Released'
        ? ('RELEASED' as const)
        : e.status === 'Refunded'
          ? ('REFUNDED_TIMEOUT' as const)
          : e.status === 'DirectSettled'
            ? ('DIRECT_SETTLED' as const)
            : ('BLOCKED_KILL_SWITCH' as const);
    return {
      orderId: e.orderId,
      escrowReceiptId: e.receiptId,
      settlementRail: e.rail,
      amountMinor: e.amountMinor,
      expectedSchemaHash: e.expectedSchemaHash,
      revealedPayloadSha256: e.revealedPayloadSha256 ?? '0'.repeat(64),
      outcome,
      settlementTxHash: e.settleTxHash ?? e.lockTxHash,
      ...(rev ? { identityNullifierHex: rev.identityNullifierHex } : {}),
    };
  });

  return {
    schemaVersion: 'CLEARANCE-EU-AI-ACT-ART12-V1',
    dossierId: `dos_${randomUUID().slice(0, 12)}`,
    generatedAtIso: new Date().toISOString(),
    swarmSessionId: `ses_epoch_${principal.swarmEpoch}`,
    regulationRefs: [
      REGULATORY_CITATIONS.euAiActArticle12,
      REGULATORY_CITATIONS.ukOnlineSafetyAct,
    ],
    principalIdentity: {
      principalBadgeId: principal.badgeId,
      principalDid: `did:ccd:${principal.network}:acc:${principal.principalAccount}`,
      ownerAccount: principal.principalAccount,
      corporateLeiCode: principal.corporateLei,
      leiCredentialHash: principal.leiCredentialHash,
      cis8004ContractIndex: `${ctx.config.contracts.cis8004},0`,
    },
    delegationTimeline,
    zkVerificationReceipts: ctx.store.zkReceipts.map((r) => ({
      receiptId: r.receiptId,
      verifierEndpoint: r.verifierEndpoint,
      challengeBlockHash: r.challengeBlockHash,
      statementHash: r.statementHash,
      predicatesVerified: r.predicatesVerified,
      rawPiiStored: false,
      verifiedAtIso: r.verifiedAtIso,
    })),
    humanConsentReceipts,
    escrowAndSybilAudit,
    privacyGuardianEscalation: {
      legalNotice:
        'Concordium identity disclosure requires a formal judicial court order and is never a self-serve API.',
      statutoryBasis: [
        REGULATORY_CITATIONS.euAiActArticle12,
        REGULATORY_CITATIONS.ukOnlineSafetyAct,
      ],
      subjectOwnerAccount: principal.principalAccount,
      subjectDid: `did:ccd:${principal.network}:acc:${principal.principalAccount}`,
      credentialRegistrationId: principal.credentialRegistrationId,
      identityProviderIndex: principal.identityProviderIndex,
      requiredCourtOrderJurisdictions: 2,
      anonymityRevokerQuorum:
        '2-of-3 Independent Privacy Guardian Law Firms + Issuing Identity Provider',
      privacyGuardiansUrl: 'https://www.concordium.com/privacy-guardians',
    },
  };
}

export async function registerComplianceRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get<{ Querystring: { principal?: string; category?: string } }>(
    '/api/v1/compliance/events',
    async (req) => {
      const account = ctx.getPrincipalOrDefault(req.query.principal);
      const events = ctx.store.getAuditEvents(account);
      const filtered = req.query.category
        ? events.filter((e) => e.category === req.query.category?.toUpperCase())
        : events;
      return {
        events: filtered,
        zkReceipts: ctx.store.zkReceipts,
        citations: REGULATORY_CITATIONS,
      };
    },
  );

  app.post<{ Body: { principalAccount?: string } }>(
    '/api/v1/compliance/export',
    async (req) => {
      const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
      const dossier = buildDossierForPrincipal(ctx, account);
      const bundle = ctx.dossierExporter.exportSigned(dossier);
      const pdf = ctx.dossierExporter.renderPdfBuffer(bundle);
      return {
        bundle,
        pdfBase64: pdf.toString('base64'),
        pdfByteLength: pdf.byteLength,
      };
    },
  );

  app.get<{ Querystring: { principal?: string } }>(
    '/api/v1/compliance/export.pdf',
    async (req, reply) => {
      const account = ctx.getPrincipalOrDefault(req.query.principal);
      const dossier = buildDossierForPrincipal(ctx, account);
      const bundle = ctx.dossierExporter.exportSigned(dossier);
      const pdf = ctx.dossierExporter.renderPdfBuffer(bundle);
      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', `attachment; filename="${dossier.dossierId}.pdf"`)
        .send(pdf);
    },
  );

  app.post<{ Body: SignedArticle12Dossier }>('/api/v1/compliance/verify', async (req) => {
    return verifySignedDossier(req.body);
  });
}
