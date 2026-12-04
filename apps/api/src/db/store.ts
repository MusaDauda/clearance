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

  async appendAuditEvent(event: AuditEventRecord): Promise<void> {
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
