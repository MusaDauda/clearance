import type {
  ChainType,
  ManagedEscrowRecord,
  StandingSessionReceipt,
  ZkVerificationReceipt,
} from '@clearance/sdk';
import { Pool } from 'pg';

export interface PrincipalRecord {
  principalAccount: string;
  entityName: string;
  jurisdiction: string;
  network: 'testnet' | 'mainnet';
  corporateLei: string;
  leiCredentialHash: string;
  badgeId: string;
  credentialRegistrationId: string;
  identityProviderIndex: number;
  teurqBalanceMinor: number;
  autoSpendCapMinor: number;
  dailySwarmCapMinor: number;
  allowedCountries: string[];
  minimumAgeYears: number;
  swarmEpoch: number;
  globalKillSwitch: boolean;
  lastKillSwitchAtIso: string | null;
  onboardingCompleted: boolean;
}

export interface SubAgentRecord {
  agentId: string;
  principalAccount: string;
  handle: string;
  label: string;
  badgeId: string;
  chainType: ChainType;
  chainNamespace: string;
  publicKeyHex: string;
  derivedAddress: string;
  agentCardUrl: string;
  agentCardHash: string;
  perTxCapMinor: number;
  dailyCapMinor: number;
  spentTodayMinor: number;
  allowedCategories: number;
  categories: string[];
  status: 'Active' | 'Paused' | 'Revoked';
  swarmEpoch: number;
  expiresAtIso: string;
  revocationReason?: string;
  cis8TxHash?: string;
  cis8004TxHash?: string;
  policyTxHash?: string;
}

export interface ConsentEscalationRecord {
  escalationId: string;
  orderId: number;
  orderRef: string;
  principalAccount: string;
  agentId: string;
  agentHandle: string;
  sellerDomain: string;
  sellerBadgeId: string;
  sellerAccount: string;
  skuId: string;
  amountMinor: number;
  thresholdMinor: number;
  reason: string;
  status: 'AWAITING_HUMAN_CONSENT' | 'APPROVED' | 'REJECTED';
  approvalTxHash: string | null;
  reviewerNote: string | null;
  createdAtIso: string;
  resolvedAtIso: string | null;
}

export interface ReputationReviewRecord {
  reviewId: string;
  orderId: number;
  sellerBadgeId: string;
  sellerDomain: string;
  principalAccount: string;
  identityNullifierHex: string;
  ratingBps: number;
  comment: string;
  attestationSignatureHex: string;
  createdAtIso: string;
}

export interface SellerReputationView {
  sellerBadgeId: string;
  sellerDomain: string;
  sellerAccount: string;
  uniquePrincipals: number;
  blockedSybilAttempts: number;
  totalSettledVolumeMinor: number;
  averageRatingBps: number;
  releasedCount: number;
  refundedTimeoutCount: number;
  reviews: ReputationReviewRecord[];
}

export interface AuditEventRecord {
  eventId: string;
  principalAccount: string;
  category: 'DELEGATION' | 'KILL_SWITCH' | 'DOMAIN' | 'ZK_PROOF' | 'CONSENT' | 'ESCROW' | 'REPUTATION' | 'SPONSOR';
  summary: string;
  txHash: string | null;
  payload: Record<string, unknown>;
  actor?: string;
  resource?: string;
  network?: string;
  createdAtIso: string;
}

export interface HandshakeTraceRecord {
  traceId: string;
  orderRef: string;
  orderId: number;
  principalAccount: string;
  agentHandle: string;
  merchantDomain: string;
  amountMinor: number;
  currency: 'tEURQ' | 'CCD' | 'EURQ';
  status: 'SETTLED' | 'AWAITING_HUMAN_CONSENT' | 'LOCKED' | 'BLOCKED';
  steps: Array<{
    step: 'domain' | 'eligibility' | 'escrow' | 'reveal';
    label: string;
    status: 'passed' | 'pending' | 'paused' | 'blocked';
    detail: string;
    proof?: Record<string, string>;
  }>;
  createdAtIso: string;
}

export interface CorporateLeiVcCore {
  '@context': readonly ['https://www.w3.org/2018/credentials/v1'];
  id: string;
  type: readonly ['VerifiableCredential', 'CorporateLeiCredential'];
  issuer: string;
  issuanceDate: string;
  expirationDate: string;
  credentialSubject: {
    id: string;
    principalAccount: string;
    corporateLei: string;
    entityName: string;
    jurisdiction: string;
    maxAutoSpendMinor: number;
  };
}

export interface CorporateLeiVcRecord {
  credentialId: string;
  principalAccount: string;
  corporateLei: string;
  entityName: string;
  jurisdiction: string;
  issuedAtIso: string;
  expiresAtIso: string;
  payloadSha256: string;
  signatureHex: string;
  issuerPublicKeyHex: string;
  verifiableCredential: CorporateLeiVcCore & {
    proof: {
      type: 'Ed25519Signature2020';
      created: string;
      verificationMethod: string;
      proofPurpose: 'assertionMethod';
      payloadSha256Hex: string;
      ed25519SignatureHex: string;
      issuerPublicKeyHex: string;
    };
  };
}

export interface WebhookOutboxRecord {
  outboxId: string;
  principalAccount: string;
  eventType: string;
  deliveryStatus: 'DELIVERED' | 'PENDING';
  payloadSha256: string;
  summary: string;
  createdAtIso: string;
  replayedCount?: number;
  lastAttemptIso?: string;
}

export interface SpendInstrumentRecord {
  instrumentId: string;
  principalAccount: string;
  label: string;
  assignedAgentHandle: string;
  rail: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
  perTxLimitMinor: number;
  monthlyLimitMinor: number;
  spentMonthMinor: number;
  allowedCategories: string[];
  status: 'Active' | 'Frozen';
  createdAtIso: string;
}

export interface CustodianSweepPolicy {
  principalAccount: string;
  enabled: boolean;
  targetReserveMinor: number;
  sweepThresholdMinor: number;
  custodianName: string;
  custodianIbanMasked: string;
  settlementRail: 'EURQ_PLT' | 'SEPA_INSTANT';
  schedule: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL';
  lastSweepAtIso: string;
}

export interface SpendPolicyRuleRecord {
  ruleId: string;
  principalAccount: string;
  name: string;
  priority: number;
  minAmountMinor: number;
  maxAmountMinor: number | null;
  categories: string[];
  action: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
  approverRole: string;
  enabled: boolean;
  updatedAtIso: string;
}

export interface FirewallRuleRecord {
  ruleId: string;
  title: string;
  category: 'ORIGIN' | 'ZK_SESSION' | 'EPOCH' | 'ESCROW_SCHEMA' | 'SYBIL';
  expression: string;
  httpRejectionCode: string;
  enforcement: 'ENFORCED' | 'SHADOW';
  hits30d: number;
  lastTriggeredIso: string;
}

export interface MerchantSkuItem {
  skuId: string;
  title: string;
  unitPriceMinor: number;
  currency: 'tEURQ' | 'EURQ';
  settlementRail: 'cis2_teurq_escrow' | 'plt_direct';
  slaSeconds: number;
  schemaMarker: string;
}

export interface MerchantCatalogProfile {
  domain: string;
  displayName: string;
  category: 'Market Data' | 'Cloud Compute' | 'Energy Grid' | 'Telemetry API' | 'Quarantined';
  jurisdiction: string;
  corporateLei: string;
  badgeId: string;
  verified: boolean;
  uptime90dPct: number;
  medianRevealMs: number;
  settled30dMinor: number;
  skus: MerchantSkuItem[];
}

export interface DeveloperApiKeyRecord {
  keyId: string;
  principalAccount: string;
  name: string;
  prefix: string;
  environment: 'live' | 'test';
  scopes: string[];
  status: 'Active' | 'Revoked';
  lastUsedIso: string | null;
  createdAtIso: string;
}

export interface WebhookEndpointRecord {
  endpointId: string;
  principalAccount: string;
  url: string;
  signingSecretMasked: string;
  subscribedEvents: string[];
  status: 'Active' | 'Paused';
  successRatePct: number;
  createdAtIso: string;
}

export interface ApiRequestLogRecord {
  logId: string;
  method: string;
  path: string;
  statusCode: number;
  latencyMs: number;
  principalAccount: string;
  traceRef: string;
  summary: string;
  createdAtIso: string;
}

export interface SupportCaseRecord {
  caseId: string;
  principalAccount: string;
  severity: 'P1' | 'P2' | 'P3' | 'P4';
  category: 'Domain Verification' | '402 Escalation' | 'Escrow SLA' | 'Protocol 10 Sponsor' | 'Compliance Dossier';
  subject: string;
  description: string;
  requesterEmail: string;
  diagnosticRef: string;
  status: 'Open' | 'Investigating' | 'Resolved';
  slaTargetMinutes: number;
  createdAtIso: string;
}

export interface ContactInquiryRecord {
  inquiryId: string;
  fullName: string;
  workEmail: string;
  companyName: string;
  corporateLei: string;
  monthlyVolumeBand: string;
  message: string;
  createdAtIso: string;
}

export interface OrganizationSettingsRecord {
  principalAccount: string;
  legalEntityName: string;
  corporateLei: string;
  jurisdiction: string;
  samlSsoEnabled: boolean;
  samlIdpEntityId: string;
  scimDirectorySync: boolean;
  hardwarePasskeyRequired: boolean;
  dualControlThresholdMinor: number;
  dossierRetentionYears: number;
  updatedAtIso: string;
}

export interface TeamMemberRecord {
  memberId: string;
  principalAccount: string;
  fullName: string;
  email: string;
  role: 'Treasury Principal' | 'Policy Architect' | 'Security Auditor' | 'Developer';
  mfaMethod: 'YubiKey WebAuthn' | 'Passkey Enclave' | 'SAML Hardware MFA';
  status: 'Active' | 'Invited';
  joinedAtIso: string;
}

export interface BillingInvoiceRecord {
  invoiceId: string;
  principalAccount: string;
  periodLabel: string;
  planName: string;
  baseFeeMinor: number;
  meteredClearingFeeMinor: number;
  sponsoredGasCreditMinor: number;
  totalMinor: number;
  status: 'Paid' | 'Open';
  issuedAtIso: string;
}

export class InMemoryStore {
  public readonly principals = new Map<string, PrincipalRecord>();
  public readonly subAgents = new Map<string, SubAgentRecord>();
  public readonly sessions = new Map<string, StandingSessionReceipt>();
  public readonly zkReceipts: ZkVerificationReceipt[] = [];
  public readonly escalations = new Map<number, ConsentEscalationRecord>();
  public readonly escrows = new Map<number, ManagedEscrowRecord>();
  public readonly reviews: ReputationReviewRecord[] = [];
  public readonly reviewedByAccount = new Set<string>();
  public readonly reviewedByNullifier = new Set<string>();
  public readonly blockedSybilByBadge = new Map<string, number>();
  public readonly auditEvents: AuditEventRecord[] = [];
  public readonly handshakes: HandshakeTraceRecord[] = [];
  public readonly leiCredentials = new Map<string, CorporateLeiVcRecord>();
  public readonly webhookOutbox: WebhookOutboxRecord[] = [];
  public readonly spendInstruments = new Map<string, SpendInstrumentRecord>();
  public readonly sweepPolicies = new Map<string, CustodianSweepPolicy>();
  public readonly spendPolicyRules = new Map<string, SpendPolicyRuleRecord>();
  public readonly firewallRules = new Map<string, FirewallRuleRecord>();
  public readonly merchantProfiles = new Map<string, MerchantCatalogProfile>();
  public readonly apiKeys = new Map<string, DeveloperApiKeyRecord>();
  public readonly webhookEndpoints = new Map<string, WebhookEndpointRecord>();
  public readonly requestLogs: ApiRequestLogRecord[] = [];
  public readonly supportCases: SupportCaseRecord[] = [];
  public readonly contactInquiries: ContactInquiryRecord[] = [];
  public readonly orgSettings = new Map<string, OrganizationSettingsRecord>();
  public readonly teamMembers = new Map<string, TeamMemberRecord>();
  public readonly billingInvoices: BillingInvoiceRecord[] = [];
  public nextOrderId = 4100;

  allocateOrderId(): number {
    return this.nextOrderId++;
  }

  getSubAgentsByPrincipal(principalAccount: string): SubAgentRecord[] {
    return [...this.subAgents.values()].filter((a) => a.principalAccount === principalAccount);
  }

  getEscrowsByPrincipal(principalAccount: string): ManagedEscrowRecord[] {
    return [...this.escrows.values()]
      .filter((e) => e.buyerPrincipal === principalAccount)
      .sort((a, b) => b.orderId - a.orderId);
  }

  getEscalationsByPrincipal(principalAccount: string): ConsentEscalationRecord[] {
    return [...this.escalations.values()]
      .filter((e) => e.principalAccount === principalAccount)
      .sort((a, b) => Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso));
  }

  getAuditEvents(principalAccount: string): AuditEventRecord[] {
    return this.auditEvents
      .filter((e) => e.principalAccount === principalAccount)
      .sort((a, b) => Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso));
  }

  recordAudit(event: AuditEventRecord): void {
    this.auditEvents.unshift(event);
  }

  getWebhookOutbox(principalAccount: string): WebhookOutboxRecord[] {
    return this.webhookOutbox
      .filter((item) => item.principalAccount === principalAccount)
      .sort((a, b) => Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso));
  }

  recordOutbox(entry: WebhookOutboxRecord): void {
    this.webhookOutbox.unshift(entry);
  }
}

/**
 * Optional PostgreSQL 18 mirror executing inside transactions scoped by
 * `SET LOCAL clearance.principal_account` to satisfy FORCE ROW LEVEL SECURITY.
 */
export class PostgresMirror {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 2000 });
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async appendAuditEvent(event: AuditEventRecord, outbox?: WebhookOutboxRecord): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('clearance.principal_account', $1, true)`, [
        event.principalAccount,
      ]);
      await client.query(
        `INSERT INTO cl.audit_events (event_id, principal_account, category, summary, tx_hash, payload, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         ON CONFLICT (event_id) DO NOTHING`,
        [
          event.eventId,
          event.principalAccount,
          event.category,
          event.summary,
          event.txHash,
          JSON.stringify(event.payload),
          event.createdAtIso,
        ],
      );
      if (outbox) {
        await client.query(
          `INSERT INTO cl.webhook_outbox (outbox_id, principal_account, event_type, delivery_status, payload_sha256, summary, payload, created_at, delivered_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
           ON CONFLICT (outbox_id) DO NOTHING`,
          [
            outbox.outboxId,
            outbox.principalAccount,
            outbox.eventType,
            outbox.deliveryStatus,
            outbox.payloadSha256,
            outbox.summary,
            JSON.stringify(event.payload),
            outbox.createdAtIso,
            outbox.deliveryStatus === 'DELIVERED' ? outbox.createdAtIso : null,
          ],
        );
      }
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => undefined);
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
