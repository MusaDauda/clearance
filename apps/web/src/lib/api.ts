import { getWalletSnapshot } from './wallet';
import { clearLiveSession, ensureLiveSession, getLiveSessionToken } from './live-session';

export type PublicRoutePath =
  | '/'
  | '/home'
  | '/product'
  | '/product/firewall'
  | '/product/gateway'
  | '/product/web3id'
  | '/enterprise'
  | '/pricing'
  | '/customers/nordic-clearing'
  | '/company'
  | '/contact'
  | '/trust'
  | '/status'
  | '/docs'
  | '/support'
  | '/legal/terms'
  | '/legal/privacy'
  | '/legal/dpa'
  | '/legal/compliance'
  | '/legal/sla'
  | '/legal/aup'
  | '/signin';

export type ConsoleRoutePath =
  | '/overview'
  | '/treasury'
  | '/onboarding'
  | '/command'
  | '/approvals'
  | '/gateway'
  | '/escrow'
  | '/reputation'
  | '/red-team'
  | '/developers'
  | '/compliance'
  | '/settings';

export type RoutePath = PublicRoutePath | ConsoleRoutePath;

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

export interface HostedAgentItem {
  policyTxHash?: string;
  alias: string;
  namespace: 'eip155:84532' | 'solana:devnet';
  label: string;
  badgeId: string;
  publicKeyHex: string;
  perTxCapMinor: string;
  dailyCapMinor: string;
  revoked: boolean;
  revokedReason: string | null;
  expiresAt?: string;
  policyTxHash?: string;
  nativeProof: { txHash?: string; signature?: string; agentAddress: string; explorerUrl?: string } | null;
}

export interface HostedRunItem {
  runId: string;
  action: string;
  agentAlias: string;
  orderId: string;
  amountMinor: string;
  state: 'processing' | 'pending_approval' | 'released' | 'refunded' | 'blocked';
  details: Record<string, unknown>;
  createdAtIso: string;
}

export interface HostedManifestReceipt {
  label: string;
  agentAlias: string;
  orderId: string;
  amountMinor: string;
  outcome: string;
  approvalTxHash: string | null;
  lockTxHash: string;
  commitTxHash: string | null;
  terminalTxHash: string;
  ccdscanUrl: string;
}

export interface HostedOverviewResponse {
  network: string;
  hostedExecutionEnabled: boolean;
  sponsorAccount?: string | null;
  dossierSignerEnabled: boolean;
  buyerAccount: string;
  sellerAccount: string;
  sellerBadgeId: string;
  balances: { buyerTeurqMinor: string | null; sellerTeurqMinor: string | null; buyerCcdMicro?: string | null; sponsorCcdMicro?: string | null };
  chain: { live: boolean; lastFinalizedBlock: string; lastFinalizedBlockHeight: number };
  contracts: { teurq: string; swarm: string; escrow: string; cis8004: string };
  agents: HostedAgentItem[];
  runs: HostedRunItem[];
  verifiedManifestReceipts: HostedManifestReceipt[];
}

export interface ApiFetchResult<T> {
  status: number;
  ok: boolean;
  data: T;
}

async function request<T>(path: string, init?: RequestInit): Promise<ApiFetchResult<T>> {
  const needsWalletSession = !['GET', undefined].includes(init?.method) &&
    (path.startsWith('/api/v1/hosted/orders/') || path.startsWith('/api/v1/hosted/agents/') ||
      path === '/api/v1/hosted/delegations' || path === '/api/v1/policies');
  if (needsWalletSession) {
    const wallet = getWalletSnapshot();
    if (!wallet.accountAddress) throw new Error('Connect a Concordium Testnet wallet first.');
    await ensureLiveSession(wallet.accountAddress);
  }
  const token = getLiveSessionToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, {
    ...init,
    headers,
  });
  if (res.status === 401 && token) {
    clearLiveSession();
  }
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
  serviceHealth: () => getJson<{ mode?: string }>('/health/live'),
  teurqFaucet: () => getJson<{ enabled: boolean; contractIndex: string | null; authenticatedOperations?: boolean }>('/api/v1/chain/teurq/faucet'),
  walletChallenge: (address: string) => postJson<{ challengeId: string; message: string }>('/api/v1/wallet/challenge', { address }),
  walletSession: (challengeId: string, signature: Record<string, Record<string, string>>) =>
    postJson<{ token: string; account: string; expiresAt: string; message?: string }>('/api/v1/wallet/session', { challengeId, signature }),
  createTeurqIntent: (token: string, key: string) => request<{
    operationId: string; contractIndex: string; receiveName: string; amountMinor: string; maxEnergy: string; schema: string; message?: string;
  }>('/api/v1/wallet/teurq-intents', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key }, body: '{}' }),
  recordTeurqMint: (token: string, operationId: string, txHash: string) => request<{
    mintedMinor: string; userGasMicroCcd: string; ccdscanUrl: string; txHash: string; blockTime: string; message?: string; code?: string;
  }>('/api/v1/chain/record-wallet-tx', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ operationId, txHash }) }),
  teurqBalance: (address: string) =>
    getJson<{ balanceMinor: string; blockHash: string }>(`/api/v1/chain/teurq/${encodeURIComponent(address)}`),
  prepareTeurqFaucet: (address: string) => getJson<{
    contractIndex: string;
    receiveName: string;
    amountMinor: string;
    maxEnergy: string;
    schema: string;
  }>(`/api/v1/chain/teurq/faucet/${encodeURIComponent(address)}`),
  teurqMintReceipt: (address: string, txHash: string) => request<{
    mintedMinor: string;
    userGasMicroCcd: string;
    ccdscanUrl: string;
    txHash: string;
    blockTime: string;
    message?: string;
  }>(`/api/v1/chain/teurq/mint/${encodeURIComponent(txHash)}?address=${encodeURIComponent(address)}&amountMinor=1000000`),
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
  liveEscrows: () => getJson<{ orders: Array<Record<string, unknown>> }>('/api/v1/wallet/escrow-locks'),
  hostedOverview: () => getJson<HostedOverviewResponse>('/api/v1/hosted/overview'),
  delegateHostedAgent: (body: {
    handle: string; label?: string; chainType: string; publicKeyHex: string;
    perTxCapMinor: number; dailyCapMinor: number;
  }) => postJson<{ agent?: HostedAgentItem; txHash?: string; code?: string; message?: string }>('/api/v1/hosted/delegations', body),
  saveTestnetCaps: (autoSpendCapMinor: string, dailySwarmCapMinor: string) =>
    patchJson<{ message?: string }>('/api/v1/policies', { autoSpendCapMinor, dailySwarmCapMinor }),
  hostedUnderCapOrder: (terms?: { agentAlias?: string; merchantDomain: string; amountMinor: string }) => postJson<{ run?: HostedRunItem; message?: string; code?: string }>('/api/v1/hosted/orders/under-cap', terms ?? {}),
  hostedOverCapOrder: (terms?: { agentAlias?: string; merchantDomain: string; amountMinor: string }) => postJson<{ run?: HostedRunItem; message?: string; code?: string }>('/api/v1/hosted/orders/over-cap', terms ?? {}),
  hostedApproveOrder: (orderId: string) =>
    postJson<{ run?: HostedRunItem; message?: string; code?: string }>(`/api/v1/hosted/orders/${encodeURIComponent(orderId)}/approve`, {}),
  hostedTimeoutRefund: (resumeOnly = false, orderId?: string) => postJson<{ run?: HostedRunItem; message?: string; code?: string }>('/api/v1/hosted/orders/timeout-refund', { resumeOnly, orderId }),
  hostedRevokeAgent: (alias: string, reason?: string) =>
    postJson<{ alias: string; revoked: boolean; message?: string }>(`/api/v1/hosted/agents/${encodeURIComponent(alias)}/revoke`, { reason }),
  hostedRestoreAgent: (alias: string) =>
    postJson<{ alias: string; revoked: boolean; message?: string }>(`/api/v1/hosted/agents/${encodeURIComponent(alias)}/restore`, {}),
  hostedExportDossier: () =>
    postJson<{ bundle?: Record<string, unknown>; pdfBase64?: string; pdfByteLength?: number; message?: string; code?: string }>('/api/v1/hosted/dossier/export', {}),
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
  leiCredentials: (principal?: string) =>
    getJson<{
      credential: {
        credentialId: string;
        corporateLei: string;
        entityName: string;
        jurisdiction: string;
        issuedAtIso: string;
        expiresAtIso: string;
        payloadSha256: string;
        signatureHex: string;
        verifiableCredential: Record<string, unknown>;
      } | null;
    }>(`/api/v1/lei/credentials${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`),
  treasury: (principal?: string) =>
    getJson<TreasuryOverviewResponse>(
      `/api/v1/treasury${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  createInstrument: (body: {
    principalAccount?: string;
    label: string;
    assignedAgentHandle?: string;
    rail?: 'cis2_teurq_escrow' | 'plt_direct' | 'native_ccd_escrow';
    perTxLimitMinor: number;
    monthlyLimitMinor: number;
    allowedCategories?: string[];
  }) => postJson<{ instrument?: SpendInstrumentItem; message?: string }>('/api/v1/treasury/instruments', body),
  updateInstrument: (
    instrumentId: string,
    body: { status?: 'Active' | 'Frozen'; perTxLimitMinor?: number; monthlyLimitMinor?: number },
  ) =>
    patchJson<{ instrument?: SpendInstrumentItem; message?: string }>(
      `/api/v1/treasury/instruments/${encodeURIComponent(instrumentId)}`,
      body,
    ),
  updateSweepPolicy: (body: {
    principalAccount?: string;
    enabled?: boolean;
    targetReserveMinor?: number;
    sweepThresholdMinor?: number;
    schedule?: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL';
  }) => patchJson<{ sweepPolicy: SweepPolicyItem }>('/api/v1/treasury/sweep', body),
  policies: (principal?: string) =>
    getJson<PoliciesResponse>(
      `/api/v1/policies${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  createPolicyRule: (body: {
    principalAccount?: string;
    name: string;
    minAmountMinor: number;
    maxAmountMinor?: number | null;
    categories?: string[];
    action: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
    approverRole?: string;
  }) => postJson<{ rule?: SpendPolicyRuleItem; message?: string }>('/api/v1/policies/rules', body),
  updateFirewallRule: (
    ruleId: string,
    body: { enforcement?: 'ENFORCED' | 'SHADOW'; expression?: string },
  ) =>
    patchJson<{ rule: FirewallRuleItem }>(
      `/api/v1/policies/firewall/${encodeURIComponent(ruleId)}`,
      body,
    ),
  backtestPolicies: (body: {
    principalAccount?: string;
    candidateAutoSpendCapMinor: number;
    candidateDailyCapMinor: number;
    allowedCountries?: string[];
  }) => postJson<PolicyBacktestResult>('/api/v1/policies/backtest', body),
  merchants: () => getJson<{ merchants: MerchantCatalogItem[] }>('/api/v1/merchants'),
  registerMerchant: (body: {
    domain: string;
    displayName: string;
    category?: 'Market Data' | 'Cloud Compute' | 'Energy Grid' | 'Telemetry API';
    jurisdiction?: string;
    corporateLei: string;
    defaultSkuTitle?: string;
    defaultSkuPriceMinor?: number;
  }) => postJson<{ profile?: MerchantCatalogItem; message?: string }>('/api/v1/merchants/register', body),
  validateManifest: (body: { domain: string; manifestJson?: string }) =>
    postJson<ManifestValidationResult>('/api/v1/merchants/validate-manifest', body),
  systemStatus: () => getJson<SystemStatusResponse>('/api/v1/status'),
  developerKeys: (principal?: string) =>
    getJson<{ keys: DeveloperApiKeyItem[] }>(
      `/api/v1/developers/keys${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  createDeveloperKey: (body: {
    principalAccount?: string;
    name: string;
    environment?: 'live' | 'test';
    scopes?: string[];
  }) =>
    postJson<{ key?: DeveloperApiKeyItem; secretKey?: string; message?: string }>(
      '/api/v1/developers/keys',
      body,
    ),
  revokeDeveloperKey: (keyId: string) =>
    postJson<{ key: DeveloperApiKeyItem }>(`/api/v1/developers/keys/${encodeURIComponent(keyId)}/revoke`),
  developerLogs: (principal?: string) =>
    getJson<{ logs: ApiRequestLogItem[] }>(
      `/api/v1/developers/logs${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  developerWebhooks: (principal?: string) =>
    getJson<{ endpoints: WebhookEndpointItem[]; outbox: WebhookOutboxItem[] }>(
      `/api/v1/developers/webhooks${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  replayWebhook: (outboxId: string) =>
    postJson<{ replayed: boolean; httpStatus: number; outbox: WebhookOutboxItem }>(
      `/api/v1/developers/webhooks/${encodeURIComponent(outboxId)}/replay`,
    ),
  supportCases: (principal?: string) =>
    getJson<{ cases: SupportCaseItem[] }>(
      `/api/v1/support/cases${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  createSupportCase: (body: {
    principalAccount?: string;
    severity?: 'P1' | 'P2' | 'P3' | 'P4';
    category?: SupportCaseItem['category'];
    subject: string;
    description: string;
    requesterEmail: string;
    diagnosticRef?: string;
  }) => postJson<{ supportCase?: SupportCaseItem; message?: string }>('/api/v1/support/cases', body),
  submitContact: (body: {
    fullName: string;
    workEmail: string;
    companyName: string;
    corporateLei?: string;
    monthlyVolumeBand?: string;
    message?: string;
  }) => postJson<{ inquiry?: { inquiryId: string }; message?: string }>('/api/v1/contact', body),
  organization: (principal?: string) =>
    getJson<OrganizationResponse>(
      `/api/v1/organization${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  updateOrganization: (body: Partial<OrganizationResponse['settings']> & { principalAccount?: string }) =>
    patchJson<{ settings: OrganizationResponse['settings'] }>('/api/v1/organization', body),
  inviteTeamMember: (body: {
    principalAccount?: string;
    fullName: string;
    email: string;
    role: TeamMemberItem['role'];
  }) => postJson<{ member?: TeamMemberItem; message?: string }>('/api/v1/organization/members', body),
  billing: (principal?: string) =>
    getJson<BillingResponse>(
      `/api/v1/billing${principal ? `?principal=${encodeURIComponent(principal)}` : ''}`,
    ),
  chainConsensus: () => getJson<LiveConsensusInfo>('/api/v1/chain/consensus'),
  chainAccount: (address: string) =>
    getJson<LiveAccountInfo>(`/api/v1/chain/account/${encodeURIComponent(address)}`),
  chainTx: (txHash: string) =>
    getJson<LiveTxInfo>(`/api/v1/chain/tx/${encodeURIComponent(txHash)}`),
  chainPrepareTx: (body: {
    senderAddress: string;
    sponsorAddress?: string;
    useServerSponsor?: boolean;
    kind: 'register_data' | 'update_contract';
    anchorTag?: string;
    anchorPayload?: Record<string, unknown>;
    contractIndex?: number;
    contractSubindex?: number;
    receiveName?: string;
    parameterHex?: string;
    amountMicroCcd?: number;
    maxEnergy?: number;
  }) => postJson<{ prepared?: PreparedChainTx; message?: string }>('/api/v1/chain/prepare-tx', body),
  chainBroadcast: (body: {
    principalAccount?: string;
    signableJson: string;
    senderPrivateKeyHex?: string;
    summary?: string;
  }) =>
    postJson<{ txHash?: string; ccdscanUrl?: string; code?: string; message?: string }>(
      '/api/v1/chain/broadcast',
      body,
    ),
  chainRecordWalletTx: (body: {
    principalAccount?: string;
    walletAddress: string;
    txHash: string;
    actionLabel: string;
    txType?: 'RegisterData' | 'Update';
    contractAddress?: string;
  }) => postJson<{ ccdscanUrl?: string; message?: string }>('/api/v1/chain/record-wallet-tx', body),
};

export interface LiveConsensusInfo {
  live: boolean;
  network: 'testnet' | 'mainnet';
  grpcEndpoint: string;
  protocolVersion: string;
  genesisBlock: string;
  lastFinalizedBlock: string;
  lastFinalizedBlockHeight: number;
  bestBlock: string;
  pltTokens: string[];
  identityProviders: Array<{ id: number; name: string }>;
  ccdscanBaseUrl: string;
  fetchedAtIso: string;
  fallbackReason?: string;
}

export interface LiveAccountInfo {
  validFormat: boolean;
  foundOnChain: boolean;
  address: string;
  network: 'testnet' | 'mainnet';
  totalMicroCcd: string;
  availableMicroCcd: string;
  stakedMicroCcd: string;
  nextNonce: number;
  credentialsCount: number;
  ccdscanUrl: string;
  note?: string;
}

export interface LiveTxInfo {
  foundOnChain: boolean;
  txHash: string;
  status: 'received' | 'committed' | 'finalized' | 'not_found';
  executionOutcome: 'success' | 'rejected' | 'unknown' | null;
  rejectReason: string | null;
  transactionType: string | null;
  failedTransactionType: string | null;
  sender: string | null;
  target: string | null;
  entrypoint: string | null;
  tokenEvents: Array<{
    standard: 'CIS-2';
    contract: string;
    eventType: string;
    tokenId: string | null;
    amount: string | null;
    from: string | null;
    to: string | null;
    owner: string | null;
  }>;
  blockHashes: string[];
  costMicroCcd: string | null;
  summary: string;
  ccdscanUrl: string;
}

export interface PreparedChainTx {
  protocolVersion: '10';
  network: 'testnet' | 'mainnet';
  sponsored: boolean;
  senderAddress: string;
  sponsorAddress: string | null;
  nonce: number;
  onChainAccountFound: boolean;
  anchorDigestHex: string;
  dataHex: string;
  signableJson: string;
  browserWalletRequest: {
    type: 'RegisterData' | 'Update';
    payload: Record<string, unknown>;
  };
  ccdscanAccountUrl: string;
}

export interface SpendInstrumentItem {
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

export interface SweepPolicyItem {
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

export interface TreasuryOverviewResponse {
  principalAccount: string;
  entityName: string;
  corporateLei: string;
  balances: {
    eurqPltReserveMinor: number;
    teurqCis2AvailableMinor: number;
    totalTreasuryEurMinor: number;
    lockedEscrowMinor: number;
    settledVolumeMinor: number;
    refundedVolumeMinor: number;
    sponsorRemainingCcd: number;
    sponsorCapacityCcd: number;
  };
  instruments: SpendInstrumentItem[];
  sweepPolicy: SweepPolicyItem | null;
  movements: Array<{
    movementId: string;
    orderId: number | null;
    direction: 'INFLOW' | 'OUTFLOW';
    rail: string;
    counterparty: string;
    amountMinor: number;
    currency: 'tEURQ' | 'EURQ';
    status: string;
    txHash: string | null;
    timestampIso: string;
  }>;
  statements: Array<{
    statementId: string;
    periodLabel: string;
    openingMinor: number;
    inflowsMinor: number;
    outflowsMinor: number;
    closingMinor: number;
    merkleRootHex: string;
    reconciled: boolean;
  }>;
}

export interface SpendPolicyRuleItem {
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

export interface FirewallRuleItem {
  ruleId: string;
  title: string;
  category: string;
  expression: string;
  httpRejectionCode: string;
  enforcement: 'ENFORCED' | 'SHADOW';
  hits30d: number;
  lastTriggeredIso: string;
}

export interface PoliciesResponse {
  principalAccount: string;
  autoSpendCapMinor: number;
  dailySwarmCapMinor: number;
  minimumAgeYears: number;
  allowedCountries: string[];
  spendRules: SpendPolicyRuleItem[];
  jurisdictionMatrix: Array<{
    code: string;
    name: string;
    regime: string;
    allowed: boolean;
    requiresAge18Zk: boolean;
  }>;
  firewallRules: FirewallRuleItem[];
}

export interface PolicyBacktestResult {
  windowDays: number;
  candidateAutoSpendCapMinor: number;
  candidateDailyCapMinor: number;
  sampleSize: number;
  autoApprovedCount: number;
  escalatedToHumanCount: number;
  blockedCount: number;
  autoApprovalRatePct: number;
  simulatedLatencyP99Ms: number;
  breakdown: Array<{
    label: string;
    domain: string;
    jurisdiction: string;
    amountMinor: number;
    occurrences: number;
    outcome: 'AUTO_APPROVED' | 'ESCALATED_402' | 'BLOCKED';
  }>;
}

export interface MerchantCatalogItem {
  domain: string;
  displayName: string;
  category: string;
  jurisdiction: string;
  corporateLei: string;
  badgeId: string;
  verified: boolean;
  uptime90dPct: number;
  medianRevealMs: number;
  settled30dMinor: number;
  manifestExpiresAt: string | null;
  publicKeyHex: string | null;
  skus: Array<{
    skuId: string;
    title: string;
    unitPriceMinor: number;
    currency: 'tEURQ' | 'EURQ';
    settlementRail: 'cis2_teurq_escrow' | 'plt_direct';
    slaSeconds: number;
    schemaMarker: string;
  }>;
}

export interface ManifestValidationResult {
  valid: boolean;
  domain: string;
  code: string;
  latencyMs: number;
  manifestPreimageSha256?: string;
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    detail: string;
  }>;
}

export interface SystemStatusResponse {
  overallStatus: string;
  network: string;
  latestBlockHeight: number;
  latestBlockHash: string;
  finalitySeconds: number;
  updatedAtIso: string;
  subsystems: Array<{
    id: string;
    name: string;
    status: string;
    uptime90dPct: number;
    latencyMs: number;
    detail: string;
  }>;
  contracts: Array<{
    name: string;
    address: string;
    standard: string;
    wasmModuleSha256: string;
    auditFirm: string;
    status: string;
  }>;
}

export interface DeveloperApiKeyItem {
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

export interface WebhookEndpointItem {
  endpointId: string;
  principalAccount: string;
  url: string;
  signingSecretMasked: string;
  subscribedEvents: string[];
  status: 'Active' | 'Paused';
  successRatePct: number;
  createdAtIso: string;
}

export interface WebhookOutboxItem {
  outboxId: string;
  eventType: string;
  deliveryStatus: string;
  payloadSha256: string;
  summary: string;
  createdAtIso: string;
  replayedCount?: number;
  lastAttemptIso?: string;
}

export interface ApiRequestLogItem {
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

export interface SupportCaseItem {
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

export interface TeamMemberItem {
  memberId: string;
  principalAccount: string;
  fullName: string;
  email: string;
  role: 'Treasury Principal' | 'Policy Architect' | 'Security Auditor' | 'Developer';
  mfaMethod: string;
  status: 'Active' | 'Invited';
  joinedAtIso: string;
}

export interface OrganizationResponse {
  settings: {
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
  };
  members: TeamMemberItem[];
  operatorSummary: {
    verifiedEntitiesCount: number;
    activeSwarmAgentsGlobal: number;
    sponsorPoolCcd: number;
    principals: Array<{
      principalAccount: string;
      entityName: string;
      corporateLei: string;
      jurisdiction: string;
      swarmEpoch: number;
      globalKillSwitch: boolean;
      teurqBalanceMinor: number;
    }>;
  };
}

export interface BillingResponse {
  plan: {
    tierId: string;
    name: string;
    monthlyBaseMinor: number;
    takeRateBps: number;
    includedSponsoredGasTx: number;
    maxSubAgents: number;
    dossierRetentionYears: number;
  };
  currentPeriod: {
    periodLabel: string;
    settledVolumeMinor: number;
    meteredFeeMinor: number;
    sponsoredTransactionsCount: number;
    userGasPaidEurMinor: number;
  };
  invoices: Array<{
    invoiceId: string;
    periodLabel: string;
    planName: string;
    baseFeeMinor: number;
    meteredClearingFeeMinor: number;
    sponsoredGasCreditMinor: number;
    totalMinor: number;
    status: 'Paid' | 'Open';
    issuedAtIso: string;
  }>;
}
