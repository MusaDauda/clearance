export type RoutePath =
  | '/onboarding'
  | '/command'
  | '/escrow'
  | '/reputation'
  | '/red-team'
  | '/compliance';

export type OperationalState =
  | 'live'
  | 'loading'
  | 'empty'
  | 'partial'
  | 'stale'
  | 'unknown'
  | 'error'
  | 'conflict'
  | 'forbidden';

export interface PrincipalSummary {
  principalAccount: string;
  entityName: string;
  corporateLei: string;
  jurisdiction: string;
}

export interface PrincipalState extends PrincipalSummary {
  network: 'testnet' | 'mainnet';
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

export interface TreasuryCashflowPoint {
  label: string;
  balanceEur: number;
  settledEur: number;
}

export interface TreasuryMetrics {
  availableMinor: number;
  lockedEscrowMinor: number;
  settledVolumeMinor: number;
  refundedVolumeMinor: number;
  spentTodayMinor: number;
  blockedThreatsCount: number;
  cashflowSeries: TreasuryCashflowPoint[];
}

export interface TelemetryResponse {
  network: 'testnet' | 'mainnet';
  offlineMode: boolean;
  finalitySeconds: number;
  latestBlockHeight: number;
  latestBlockHash: string;
  resolverMode: 'mcp_primary' | 'grpc_direct_fallback';
  mcpFailoverCount: number;
  grpcEndpoint: string;
  principal: PrincipalState;
  principals: PrincipalSummary[];
  activeSubAgents: number;
  totalSubAgents: number;
  maxSubAgents: number;
  pendingApprovals: number;
  sponsorTank: {
    sponsorAccount: string;
    remainingCcd: number;
    capacityCcd: number;
    maxTxPerHour: number;
    maxExpirySeconds: number;
  };
  treasuryMetrics: TreasuryMetrics;
  contracts: {
    cis8: string;
    cis8004: string;
    swarmRegistry: string;
    cis2Teurq: string;
    escrow: string;
    reputation: string;
  };
}

export interface SubAgentItem {
  agentId: string;
  principalAccount: string;
  handle: string;
  label: string;
  badgeId: string;
  chainType: 'evm-secp256k1' | 'solana-ed25519';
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

export interface HandshakeTrace {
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

export interface ConsentEscalation {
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

export interface EscrowItem {
  orderId: number;
  receiptId: number;
  buyerPrincipal: string;
  subAgentKeyHex: string;
  sellerAccount: string;
  sellerBadgeId: string;
  sellerDomain: string;
  amountMinor: number;
  rail: 'cis2_teurq_escrow' | 'native_ccd_escrow' | 'plt_direct';
  expectedSchemaHash: string;
  requiredFieldMarker: string;
  committedPayloadSha256: string | null;
  revealedPayloadSha256: string | null;
  lockedAtIso: string;
  deadlineIso: string;
  status: 'Locked' | 'Committed' | 'Released' | 'Refunded' | 'DirectSettled';
  lockTxHash: string;
  settleTxHash: string | null;
  settledAtIso: string | null;
  slaTotalSeconds: number;
  slaRemainingSeconds: number;
  refundable: boolean;
}

export interface SellerReputationItem {
  sellerBadgeId: string;
  sellerDomain: string;
  sellerAccount: string;
  uniquePrincipals: number;
  blockedSybilAttempts: number;
  totalSettledVolumeMinor: number;
  averageRatingBps: number;
  releasedCount: number;
  refundedTimeoutCount: number;
  reviews: Array<{
    reviewId: string;
    orderId: number;
    principalAccount: string;
    identityNullifierHex: string;
    ratingBps: number;
    comment: string;
    createdAtIso: string;
  }>;
}

export interface RedTeamScenario {
  id: string;
  shortTitle: string;
  title: string;
  adversaryGoal: string;
  payloadSummary: string;
  defenseMechanism: string;
  expectedCode: string;
}

export interface RedTeamResult {
  attackId: string;
  blocked: boolean;
  httpStatus: number;
  resultCode: string;
  fundsLostEur: string;
  latencyMs: number;
  logs: string[];
}

export interface AuditEventItem {
  eventId: string;
  principalAccount: string;
  category: string;
  summary: string;
  txHash: string | null;
  actor?: string;
  resource?: string;
  network?: string;
  payload: Record<string, unknown>;
  createdAtIso: string;
}

export interface ApiFetchResult<T> {
  status: number;
  ok: boolean;
  data: T;
}

async function request<T>(path: string, init?: RequestInit): Promise<ApiFetchResult<T>> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json()) as T;
  return { status: res.status, ok: res.ok, data };
}

export async function getJson<T>(path: string): Promise<T> {
  const { ok, data, status } = await request<T & { message?: string }>(path);
  if (!ok) {
    throw new Error(data.message ?? `Request failed with HTTP ${status}`);
  }
  return data;
}

export function postJson<T>(path: string, body?: unknown): Promise<ApiFetchResult<T>> {
  return request<T>(path, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });
}

export function patchJson<T>(path: string, body?: unknown): Promise<ApiFetchResult<T>> {
  return request<T>(path, {
    method: 'PATCH',
    body: JSON.stringify(body ?? {}),
  });
}

export const api = {
  telemetry: (principal?: string) =>
    getJson<TelemetryResponse>(`/api/v1/telemetry${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`),
  topology: (principal?: string) =>
    getJson<{
      principal: PrincipalState;
      agents: SubAgentItem[];
      activeCount: number;
      maxCapacity: number;
      recentHandshakes: HandshakeTrace[];
    }>(`/api/v1/swarm/topology${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`),
  escalations: (principal?: string) =>
    getJson<{ escalations: ConsentEscalation[] }>(
      `/api/v1/x402/consent${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  escrows: (principal?: string) =>
    getJson<{ escrows: EscrowItem[]; contract: string; tokenContract: string }>(
      `/api/v1/escrow${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  reputation: () =>
    getJson<{ contract: string; sellers: SellerReputationItem[]; totalReviews: number }>(
      '/api/v1/reputation',
    ),
  redTeamScenarios: () =>
    getJson<{ scenarios: RedTeamScenario[] }>('/api/v1/red-team/scenarios'),
  complianceEvents: (principal?: string, category?: string) => {
    const q = new URLSearchParams();
    if (principal) q.set('principal', principal);
    if (category && category !== 'ALL') q.set('category', category);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return getJson<{
      events: AuditEventItem[];
      zkReceipts: Array<{
        receiptId: string;
        challengeBlockHash: string;
        predicatesVerified: string[];
        rawPiiStored: false;
        verifiedAtIso: string;
      }>;
      citations: { euAiActArticle12: string; ukOnlineSafetyAct: string };
    }>(`/api/v1/compliance/events${suffix}`);
  },
  faucetMint: (principalAccount: string, amountMinor = 10_000_000_000) =>
    postJson<{ mintedMinor: number; balanceMinor: number; txHash: string }>(
      '/api/v1/onboarding/faucet',
      { principalAccount, amountMinor },
    ),
  bindLeiBadge: (body: { principalAccount: string; corporateLei: string; entityName: string; jurisdiction: string }) =>
    postJson<{ badgeId: string; corporateLei: string; txHash: string }>(
      '/api/v1/onboarding/lei-badge',
      body,
    ),
  saveHouseRules: (body: {
    principalAccount: string;
    autoSpendCapMinor: number;
    dailySwarmCapMinor: number;
    allowedCountries: string[];
    minimumAgeYears: number;
  }) =>
    postJson<{ proofHash: string; sessionsIssued: number; rawPiiStored: false }>(
      '/api/v1/onboarding/house-rules',
      body,
    ),
  previewCis8Payload: (body: {
    principalAccount?: string;
    chainNamespace: string;
    keyType: 'secp256k1-compressed' | 'ed25519';
    publicKeyHex: string;
  }) =>
    postJson<{
      domainTag: string;
      canonicalMessageHex: string;
      byteLength: number;
      cis8ContractUri: string;
    }>('/api/v1/swarm/cis8/canonical-payload', body),
  signCis8Demo: (body: {
    principalAccount?: string;
    chainType: 'evm-secp256k1' | 'solana-ed25519';
    chainNamespace?: string;
  }) =>
    postJson<{
      publicKeyHex: string;
      derivedAddress: string;
      cis8SignatureHex: string;
      canonicalMessageHex: string;
      domainTag: string;
    }>('/api/v1/swarm/cis8/sign-demo', body),
  issueLeiCredential: (body: {
    principalAccount: string;
    corporateLei: string;
    entityName: string;
    jurisdiction: string;
  }) =>
    postJson<{
      credential: {
        credentialId: string;
        corporateLei: string;
        payloadSha256: string;
        signatureHex: string;
        issuedAtIso: string;
      };
    }>('/api/v1/lei/issue', body),
  createSubAgent: (body: {
    principalAccount: string;
    handle: string;
    label?: string;
    chainType: 'evm-secp256k1' | 'solana-ed25519';
    chainNamespace?: string;
    publicKeyHex: string;
    cis8SignatureHex?: string;
    perTxCapMinor: number;
    dailyCapMinor: number;
    categories?: string[];
  }) =>
    postJson<{
      agent?: SubAgentItem;
      txHash?: string;
      cis8TxHash?: string;
      cis8004TxHash?: string;
      policyTxHash?: string;
      code?: string;
      message?: string;
    }>(
      '/api/v1/swarm/agents',
      body,
    ),
  updateSubAgent: (
    agentId: string,
    body: {
      principalAccount: string;
      status?: 'Active' | 'Paused';
      perTxCapMinor?: number;
      dailyCapMinor?: number;
      label?: string;
      reason?: string;
    },
  ) =>
    patchJson<{ agent?: SubAgentItem; txHash?: string; code?: string; message?: string }>(
      `/api/v1/swarm/agents/${encodeURIComponent(agentId)}`,
      body,
    ),
  dispatchCommand: (principalAccount: string, command: string) =>
    postJson<Record<string, unknown>>('/api/v1/swarm/dispatch', { principalAccount, command }),
  checkout: (body: Record<string, unknown>) =>
    postJson<Record<string, unknown>>('/api/v1/x402/checkout', body),
  approveConsent: (orderId: number, reviewerNote?: string) =>
    postJson<{ status: string; approvalTx: { transactionHash: string }; escalation: ConsentEscalation }>(
      `/api/v1/x402/consent/${orderId}/approve`,
      { reviewerNote },
    ),
  rejectConsent: (orderId: number, reviewerNote?: string) =>
    postJson<{ status: string; escalation: ConsentEscalation }>(
      `/api/v1/x402/consent/${orderId}/reject`,
      { reviewerNote },
    ),
  revokeOne: (agentId: string, principalAccount: string, reason: string) =>
    postJson(`/api/v1/swarm/agents/${encodeURIComponent(agentId)}/revoke`, {
      principalAccount,
      reason,
    }),
  triggerKillSwitch: (principalAccount: string, reason: string) =>
    postJson<{ previousEpoch: number; newEpoch: number; revokedCount: number; txHash: string }>(
      '/api/v1/swarm/kill-switch',
      { principalAccount, reason },
    ),
  resetDemo: () => postJson('/api/v1/swarm/reset-demo', {}),
  lockEscrow: (body: {
    principalAccount: string;
    agentId?: string;
    sellerDomain: string;
    amountMinor: number;
    rail: 'cis2_teurq_escrow' | 'native_ccd_escrow' | 'plt_direct';
    slaDurationSecs: number;
  }) =>
    postJson<{ escrow?: EscrowItem; code?: string; message?: string }>(
      '/api/v1/escrow/lock',
      body,
    ),
  commitEscrow: (orderId: number, payloadSha256: string) =>
    postJson<{ escrow?: EscrowItem; code?: string; message?: string }>(
      `/api/v1/escrow/${orderId}/commit`,
      { payloadSha256 },
    ),
  revealEscrow: (orderId: number, payloadPreimage: string) =>
    postJson<{ escrow?: EscrowItem; code?: string; message?: string }>(
      `/api/v1/escrow/${orderId}/reveal`,
      { payloadPreimage },
    ),
  refundEscrow: (orderId: number) =>
    postJson<{ escrow?: EscrowItem; code?: string; message?: string }>(
      `/api/v1/escrow/${orderId}/refund`,
      {},
    ),
  reapExpiredEscrows: (principalAccount?: string) =>
    postJson<{
      refundedCount: number;
      refundedMinor: number;
      refundedOrderIds: number[];
      code?: string;
      message?: string;
    }>('/api/v1/escrow/reap-expired', principalAccount ? { principalAccount } : {}),
  webhookOutbox: (principal?: string) =>
    getJson<{
      outbox: Array<{
        outboxId: string;
        eventType?: string;
        deliveryStatus: string;
        payloadSha256: string;
        summary?: string;
        createdAtIso: string;
      }>;
      deliveredCount: number;
    }>(`/api/v1/webhooks/outbox${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`),
  issueNullifier: (body: {
    sellerBadgeId: string;
    buyerOwnerAccount: string;
    orderId: number;
    idDocIssuer: string;
    nationalIdNo: string;
  }) =>
    postJson<{
      identityNullifierHex: string;
      ed25519SignatureHex: string;
      piiZeroized: boolean;
    }>('/api/v1/reputation/nullifier', body),
  submitFeedback: (body: {
    orderId: number;
    principalAccount: string;
    ratingBps: number;
    comment: string;
    identityNullifierHex: string;
    attestationSignatureHex: string;
  }) =>
    postJson<{ review?: SellerReputationItem['reviews'][number]; code?: string; message?: string }>(
      '/api/v1/reputation/feedback',
      body,
    ),
  simulateSybil: (subAgentCount = 2000, siblingAccountCount = 26) =>
    postJson<{
      tier1Accepted: number;
      tier1Rejected: number;
      tier2Accepted: number;
      tier2Rejected: number;
      totalCollapsedToOneHuman: number;
      identityNullifierHex: string;
      elapsedMs: number;
    }>('/api/v1/reputation/simulate-sybil', { subAgentCount, siblingAccountCount }),
  runRedTeamAttack: (attackId: string, principalAccount: string) =>
    postJson<RedTeamResult>(`/api/v1/red-team/attack/${encodeURIComponent(attackId)}`, {
      principalAccount,
    }),
  exportDossier: (principalAccount: string) =>
    postJson<{
      bundle: Record<string, unknown>;
      pdfBase64: string;
      pdfByteLength: number;
    }>('/api/v1/compliance/export', { principalAccount }),
  verifyDossier: (bundle: unknown) =>
    postJson<{ valid: boolean; recomputedSha256Hex: string; reason?: string }>(
      '/api/v1/compliance/verify',
      bundle,
    ),
};
