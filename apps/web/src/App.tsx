import { useCallback, useEffect, useMemo, useState } from 'react';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type AuditEventItem,
  type ConsentEscalation,
  type ConsoleRoutePath,
  type EscrowItem,
  type HandshakeTrace,
  type OperationalState,
  type PublicRoutePath,
  type RoutePath,
  type SellerReputationItem,
  type SubAgentItem,
  type TelemetryResponse,
} from '@/lib/api';
import { getLiveSessionToken } from '@/lib/live-session';
import { appQueryClient, principalQueryKey, switchPrincipalSafely } from '@/lib/query-client';
import { AppShell } from '@/components/AppShell';
import { PublicLayout } from '@/components/PublicLayout';
import { CommandPalette } from '@/components/CommandPalette';
import { OperationalBoundary } from '@/components/OperationalBoundary';
import { LandingAndProductPages } from '@/features/public/LandingAndProductPages';
import { PricingCompanyAndContactPages } from '@/features/public/PricingCompanyAndContactPages';
import { TrustDocsAndSupportPages } from '@/features/public/TrustDocsAndSupportPages';
import { LegalAndAuthPages } from '@/features/public/LegalAndAuthPages';
import { OverviewView } from '@/features/overview/OverviewView';
import { TreasuryView } from '@/features/treasury/TreasuryView';
import { OnboardingView } from '@/features/onboarding/OnboardingView';
import { CommandCenterView } from '@/features/command-center/CommandCenterView';
import { ApprovalsView } from '@/features/approvals/ApprovalsView';
import { GatewayView } from '@/features/gateway/GatewayView';
import { EscrowVaultView } from '@/features/escrow-vault/EscrowVaultView';
import { ReputationView } from '@/features/reputation/ReputationView';
import { RedTeamArenaView } from '@/features/red-team/RedTeamArenaView';
import { DevelopersView } from '@/features/developers/DevelopersView';
import { ComplianceStudioView } from '@/features/compliance/ComplianceStudioView';
import { SettingsView } from '@/features/settings/SettingsView';

const PUBLIC_ROUTES: readonly PublicRoutePath[] = [
  '/',
  '/home',
  '/product',
  '/product/firewall',
  '/product/gateway',
  '/product/web3id',
  '/enterprise',
  '/pricing',
  '/customers/nordic-clearing',
  '/company',
  '/contact',
  '/trust',
  '/status',
  '/docs',
  '/support',
  '/legal/terms',
  '/legal/privacy',
  '/legal/dpa',
  '/legal/compliance',
  '/legal/sla',
  '/legal/aup',
  '/signin',
];

const CONSOLE_ROUTES: readonly ConsoleRoutePath[] = [
  '/overview',
  '/treasury',
  '/onboarding',
  '/command',
  '/approvals',
  '/gateway',
  '/escrow',
  '/reputation',
  '/red-team',
  '/developers',
  '/compliance',
  '/settings',
];

const CONSOLE_TITLES: Record<ConsoleRoutePath, string> = {
  '/overview': 'Executive Overview',
  '/treasury': 'Treasury & Spend Instruments',
  '/onboarding': 'Onboarding',
  '/command': 'Command Center',
  '/approvals': '402 Approvals & Spend Rules',
  '/gateway': 'x402 Gateway & Merchants',
  '/escrow': 'Escrow Vault',
  '/reputation': 'Reputation Ledger',
  '/red-team': 'Red-Team Arena',
  '/developers': 'Developer Workbench',
  '/compliance': 'Article 12 Dossier',
  '/settings': 'Organization & Billing',
};

function isPublicRoute(path: RoutePath): path is PublicRoutePath {
  return (PUBLIC_ROUTES as readonly string[]).includes(path);
}

function readRouteFromLocation(): RoutePath {
  const raw = window.location.pathname.replace(/\/+$/, '') || '/';
  if ((PUBLIC_ROUTES as readonly string[]).includes(raw)) {
    return raw as PublicRoutePath;
  }
  if ((CONSOLE_ROUTES as readonly string[]).includes(raw)) {
    return raw as ConsoleRoutePath;
  }
  return '/';
}

function ClearanceApplication() {
  const queryClient = useQueryClient();
  const [route, setRoute] = useState<RoutePath>(() => readRouteFromLocation());
  const [activePrincipal, setActivePrincipal] = useState<string>('');
  const [opState, setOpState] = useState<OperationalState>('live');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.sessionStorage.getItem('clearance.theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [killSwitchOpen, setKillSwitchOpen] = useState(false);
  const [delegateOpenRequest, setDelegateOpenRequest] = useState(0);
  const [auditCategory, setAuditCategory] = useState('ALL');

  const navigate = useCallback((next: RoutePath) => {
    setRoute(next);
    if (window.location.pathname !== next) {
      window.history.pushState(null, '', next);
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(readRouteFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    try {
      window.sessionStorage.setItem('clearance.theme', theme);
    } catch {
      // Ignore storage restrictions.
    }
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (e.shiftKey) {
          setKillSwitchOpen((open) => !open);
        } else {
          setPaletteOpen((open) => !open);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const invalidateAll = useCallback(() => {
    void queryClient.invalidateQueries();
  }, [queryClient]);

  const inConsole = !isPublicRoute(route);
  const serviceHealth = useQuery({
    queryKey: ['service-health'],
    queryFn: api.serviceHealth,
    enabled: inConsole,
    staleTime: 60_000,
  });
  const isTestnetPilot = serviceHealth.data?.mode === 'testnet';
  const liveSessionToken = getLiveSessionToken();

  useEffect(() => {
    if (!inConsole || !serviceHealth.isSuccess || isTestnetPilot || typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/v1/events/stream');
    source.onmessage = () => {
      void queryClient.invalidateQueries();
    };
    const closeStream = () => source.close();
    window.addEventListener('pagehide', closeStream);
    window.addEventListener('beforeunload', closeStream);
    return () => {
      window.removeEventListener('pagehide', closeStream);
      window.removeEventListener('beforeunload', closeStream);
      source.close();
    };
  }, [queryClient, inConsole, serviceHealth.isSuccess, isTestnetPilot]);

  const scopeKey = activePrincipal || 'default';

  const hostedOverviewQuery = useQuery({
    queryKey: ['hosted', 'overview'],
    queryFn: api.hostedOverview,
    enabled: inConsole && serviceHealth.isSuccess && isTestnetPilot,
    refetchInterval: 15_000,
  });

  const telemetryQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'telemetry'),
    queryFn: () => api.telemetry(activePrincipal || undefined),
    enabled: inConsole && serviceHealth.isSuccess && (!isTestnetPilot || Boolean(liveSessionToken)),
  });

  const ho = hostedOverviewQuery.data;

  const effectiveTelemetry = useMemo<TelemetryResponse | undefined>(() => {
    if (telemetryQuery.data) return telemetryQuery.data;
    if (!isTestnetPilot || !ho) return undefined;
    const buyerTeurq = Number(ho.balances.buyerTeurqMinor ?? '0');
    const sponsorCcd = Number(ho.balances.sponsorCcdMicro ?? '0') / 1_000_000;
    const settledRunsMinor = ho.runs
      .filter((r) => r.state === 'released')
      .reduce((s, r) => s + Number(r.amountMinor || '0'), 0);
    const settledManifestMinor = ho.verifiedManifestReceipts
      .filter((m) => !m.outcome.toLowerCase().includes('refund'))
      .reduce((s, m) => s + Number(m.amountMinor || '0'), 0);
    const refundedRunsMinor = ho.runs
      .filter((r) => r.state === 'refunded')
      .reduce((s, r) => s + Number(r.amountMinor || '0'), 0);
    const refundedManifestMinor = ho.verifiedManifestReceipts
      .filter((m) => m.outcome.toLowerCase().includes('refund'))
      .reduce((s, m) => s + Number(m.amountMinor || '0'), 0);
    const activeAgents = ho.agents.filter((a) => !a.revoked).length;
    const pendingCount = ho.runs.filter((r) => r.state === 'pending_approval').length;

    return {
      network: 'testnet',
      offlineMode: false,
      finalitySeconds: 2.2,
      latestBlockHeight: ho.chain.lastFinalizedBlockHeight,
      latestBlockHash: ho.chain.lastFinalizedBlock,
      resolverMode: 'grpc_direct_fallback',
      mcpFailoverCount: 0,
      grpcEndpoint: 'grpc.testnet.concordium.com:20000',
      principal: {
        principalAccount: ho.buyerAccount,
        entityName: 'Clearance Testnet',
        corporateLei: '',
        jurisdiction: 'Testnet',
        network: 'testnet',
        leiCredentialHash: '',
        badgeId: `${ho.contracts.cis8004.replace(',0', '')}:0`,
        credentialRegistrationId: '',
        identityProviderIndex: 0,
        teurqBalanceMinor: buyerTeurq,
        autoSpendCapMinor: 100_000,
        dailySwarmCapMinor: 500_000,
        allowedCountries: ['DE', 'GB', 'CH', 'NL', 'FR'],
        minimumAgeYears: 18,
        swarmEpoch: 1,
        globalKillSwitch: activeAgents === 0,
        lastKillSwitchAtIso: null,
        onboardingCompleted: true,
      },
      principals: [
        {
          principalAccount: ho.buyerAccount,
          entityName: 'Clearance Testnet',
          corporateLei: '',
          jurisdiction: 'Testnet',
        },
      ],
      activeSubAgents: activeAgents,
      totalSubAgents: ho.agents.length,
      maxSubAgents: 16,
      pendingApprovals: pendingCount,
      sponsorTank: {
        sponsorAccount: ho.sponsorAccount ?? 'Unconfigured',
        remainingCcd: sponsorCcd,
        capacityCcd: sponsorCcd,
        maxTxPerHour: 20,
        maxExpirySeconds: 30,
      },
      treasuryMetrics: {
        availableMinor: buyerTeurq,
        lockedEscrowMinor: 0,
        settledVolumeMinor: settledRunsMinor + settledManifestMinor,
        refundedVolumeMinor: refundedRunsMinor + refundedManifestMinor,
        spentTodayMinor: settledRunsMinor,
        blockedThreatsCount: ho.runs.filter((r) => r.state === 'blocked').length,
        cashflowSeries: [],
      },
      contracts: {
        cis8: '<12801,0>',
        cis8004: `<${ho.contracts.cis8004}>`,
        swarmRegistry: `<${ho.contracts.swarm}>`,
        cis2Teurq: `<${ho.contracts.teurq}>`,
        escrow: `<${ho.contracts.escrow}>`,
        reputation: '<13379,0>',
      },
    };
  }, [telemetryQuery.data, isTestnetPilot, ho]);

  const resolvedPrincipal =
    activePrincipal || effectiveTelemetry?.principal.principalAccount || '';

  const topologyQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'swarm'),
    queryFn: () => api.topology(resolvedPrincipal || undefined),
    enabled:
      serviceHealth.isSuccess &&
      !isTestnetPilot &&
      (route === '/overview' ||
        route === '/command' ||
        route === '/onboarding' ||
        route === '/gateway'),
  });

  const escalationsQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'consent'),
    queryFn: () => api.escalations(resolvedPrincipal || undefined),
    enabled:
      serviceHealth.isSuccess &&
      !isTestnetPilot &&
      (route === '/overview' || route === '/command' || route === '/approvals'),
  });

  const escrowsQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'escrow'),
    queryFn: async () => {
      if (!isTestnetPilot) return api.escrows(resolvedPrincipal || undefined);
      const { orders } = await api.liveEscrows();
      return {
        contract: telemetryQuery.data?.contracts.escrow ?? '',
        tokenContract: telemetryQuery.data?.contracts.cis2Teurq ?? '',
        escrows: orders.map((o): EscrowItem => {
          const state = String(o.state ?? 'locked');
          const status =
            state === 'committed'
              ? 'Committed'
              : state === 'released'
                ? 'Released'
                : state === 'refunded'
                  ? 'Refunded'
                  : 'Locked';
          const createdMs = Date.parse(String(o.created_at ?? '')) || Date.now();
          const deadlineMs = Date.parse(String(o.sla_deadline_at ?? '')) || createdMs;
          const slaTotalSeconds = Math.max(0, Math.round((deadlineMs - createdMs) / 1000));
          const slaRemainingSeconds = Math.max(0, Math.round((deadlineMs - Date.now()) / 1000));
          return {
            orderId: Number(o.order_id ?? 0),
            receiptId: Number(o.order_id ?? 0),
            buyerPrincipal: String(o.buyer_account ?? o.principal_account ?? ''),
            subAgentKeyHex: '',
            sellerAccount: String(o.seller_account ?? ''),
            sellerBadgeId: String(o.seller_badge_id ?? ''),
            sellerDomain: '',
            rail: 'cis2_teurq_escrow',
            amountMinor: Number(o.amount_minor ?? 0),
            status,
            expectedSchemaHash: String(o.committed_payload_sha256 ?? ''),
            requiredFieldMarker: '',
            committedPayloadSha256: o.committed_payload_sha256 ? String(o.committed_payload_sha256) : null,
            revealedPayloadSha256: o.committed_payload_sha256 ? String(o.committed_payload_sha256) : null,
            deadlineIso: String(o.sla_deadline_at ?? ''),
            lockTxHash: String(o.lock_tx_hash ?? ''),
            settleTxHash: o.settlement_tx_hash ? String(o.settlement_tx_hash) : null,
            lockedAtIso: String(o.created_at ?? ''),
            settledAtIso: o.settlement_tx_hash ? String(o.updated_at ?? '') : null,
            slaTotalSeconds,
            slaRemainingSeconds,
            refundable: (status === 'Locked' || status === 'Committed') && slaRemainingSeconds === 0,
          };
        }),
      };
    },
    enabled:
      serviceHealth.isSuccess &&
      route === '/escrow' &&
      (!isTestnetPilot || Boolean(liveSessionToken)),
  });

  const reputationQuery = useQuery({
    queryKey: principalQueryKey('global', 'reputation'),
    queryFn: () => api.reputation(),
    enabled:
      serviceHealth.isSuccess &&
      route === '/reputation' &&
      (!isTestnetPilot || Boolean(liveSessionToken)),
  });

  const redTeamQuery = useQuery({
    queryKey: principalQueryKey('global', 'red-team'),
    queryFn: () => api.redTeamScenarios(),
    enabled: serviceHealth.isSuccess && !isTestnetPilot && route === '/red-team',
  });

  const complianceQuery = useQuery({
    queryKey: [...principalQueryKey(scopeKey, 'compliance'), auditCategory],
    queryFn: () => api.complianceEvents(resolvedPrincipal || undefined, auditCategory),
    enabled:
      serviceHealth.isSuccess &&
      !isTestnetPilot &&
      (route === '/compliance' || route === '/overview'),
  });

  const handleSwitchPrincipal = useCallback(
    (next: string) => {
      void switchPrincipalSafely(queryClient, activePrincipal || null, next, setActivePrincipal);
    },
    [queryClient, activePrincipal],
  );

  const handleConfirmKillSwitch = useCallback(
    async (reason: string) => {
      if (isTestnetPilot) {
        await Promise.all([
          api.hostedRevokeAgent('base-settlement-demo', reason),
          api.hostedRevokeAgent('solana-settlement-demo', reason),
        ]);
        invalidateAll();
        return;
      }
      if (!resolvedPrincipal) return;
      await api.triggerKillSwitch(resolvedPrincipal, reason);
      invalidateAll();
    },
    [isTestnetPilot, resolvedPrincipal, invalidateAll],
  );

  const handleResetDemo = useCallback(() => {
    void api.resetDemo().then(() => {
      setOpState('live');
      invalidateAll();
    });
  }, [invalidateAll]);

  const handleQuickFaucet = useCallback(() => {
    if (!resolvedPrincipal) return;
    void api.faucetMint(resolvedPrincipal, 10_000_000_000).then(() => {
      invalidateAll();
    });
  }, [resolvedPrincipal, invalidateAll]);

  const handleQuickDelegate = useCallback(() => {
    navigate('/command');
    setDelegateOpenRequest((count) => count + 1);
  }, [navigate]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const testnetAgents = useMemo<SubAgentItem[]>(() => {
    if (!isTestnetPilot || !ho) return [];
    return ho.agents.map((a) => ({
      agentId: a.alias,
      principalAccount: ho.buyerAccount,
      handle: `@${a.alias}`,
      label: a.label,
      badgeId: a.badgeId,
      chainType: a.namespace.startsWith('eip155') ? 'evm-secp256k1' : 'solana-ed25519',
      chainNamespace: a.namespace,
      publicKeyHex: a.publicKeyHex,
      derivedAddress: a.nativeProof?.agentAddress ?? a.publicKeyHex,
      agentCardUrl: 'https://clearance.cv/.well-known/agent.json',
      agentCardHash: '',
      perTxCapMinor: Number(a.perTxCapMinor),
      dailyCapMinor: Number(a.dailyCapMinor),
      spentTodayMinor: ho.runs
        .filter((r) => r.agentAlias === a.alias && r.state === 'released')
        .reduce((s, r) => s + Number(r.amountMinor || '0'), 0),
      allowedCategories: a.policyTxHash ? 1 : 15,
      categories: ['Telemetry API', 'Market Data'],
      status: a.revoked ? 'Revoked' : 'Active',
      swarmEpoch: 1,
      expiresAtIso: a.expiresAt ?? new Date(Date.now() + 86_400_000 * 30).toISOString(),
      policyTxHash: a.policyTxHash,
      revocationReason: a.revokedReason ?? undefined,
    }));
  }, [isTestnetPilot, ho]);

  const testnetEscalations = useMemo<ConsentEscalation[]>(() => {
    if (!isTestnetPilot || !ho) return [];
    return ho.runs
      .filter((r) => r.state === 'pending_approval' || Boolean(r.details.approvalTxHash))
      .map((r) => ({
        escalationId: `esc_${r.orderId}`,
        orderId: Number(r.orderId || 0),
        orderRef: `ORD-${r.orderId}`,
        principalAccount: ho.buyerAccount,
        agentId: r.agentAlias,
        agentHandle: `@${r.agentAlias}`,
        sellerDomain: 'clearance.cv',
        sellerBadgeId: ho.sellerBadgeId,
        sellerAccount: ho.sellerAccount,
        skuId: 'testnet_telemetry_feed',
        amountMinor: Number(r.amountMinor || '150000'),
        thresholdMinor: 100_000,
        reason: 'Exceeds 0.10 tEURQ autonomous per-transaction cap on <13377,0>',
        status: r.state === 'pending_approval' ? 'AWAITING_HUMAN_CONSENT' : 'APPROVED',
        approvalTxHash: r.details.approvalTxHash ? String(r.details.approvalTxHash) : null,
        reviewerNote: r.state === 'pending_approval' ? null : 'Approved on Concordium Testnet',
        createdAtIso: r.createdAtIso,
        resolvedAtIso: r.state === 'pending_approval' ? null : r.createdAtIso,
      }));
  }, [isTestnetPilot, ho]);

  const testnetHandshakes = useMemo<HandshakeTrace[]>(() => {
    if (!isTestnetPilot || !ho) return [];
    const fromRuns: HandshakeTrace[] = ho.runs.map((r) => {
      const status: HandshakeTrace['status'] =
        r.state === 'released'
          ? 'SETTLED'
          : r.state === 'pending_approval'
            ? 'AWAITING_HUMAN_CONSENT'
            : r.state === 'blocked'
              ? 'BLOCKED'
              : 'LOCKED';
      return {
        traceId: `tr_${r.runId}`,
        orderRef: `ORD-${r.orderId || r.runId.slice(0, 8)}`,
        orderId: Number(r.orderId || 0),
        principalAccount: ho.buyerAccount,
        agentHandle: `@${r.agentAlias}`,
        merchantDomain: 'clearance.cv',
        amountMinor: Number(r.amountMinor || '0'),
        currency: 'tEURQ',
        status,
        steps: [
          {
            step: 'domain',
            label: 'CIS-8004 Merchant Badge',
            status: 'passed',
            detail: `Verified seller badge ${ho.sellerBadgeId}`,
          },
          {
            step: 'eligibility',
            label: 'Swarm Policy Check (<13377,0>)',
            status:
              r.state === 'blocked'
                ? 'blocked'
                : r.state === 'pending_approval'
                  ? 'paused'
                  : 'passed',
            detail:
              r.state === 'pending_approval'
                ? 'Paused above 0.10 tEURQ auto-cap awaiting approve_high_value_order'
                : 'Authorized on Concordium Testnet',
          },
          {
            step: 'escrow',
            label: 'CIS-2 Safe-Deposit Lock (<13378,0>)',
            status: r.details.lockTxHash ? 'passed' : 'pending',
            detail: r.details.lockTxHash
              ? `Finalized lock tx ${String(r.details.lockTxHash).slice(0, 14)}…`
              : 'Awaiting lock_escrow',
          },
          {
            step: 'reveal',
            label: r.state === 'refunded' ? 'SLA Timeout Refund' : 'Commit-Reveal Release',
            status: r.state === 'released' || r.state === 'refunded' ? 'passed' : 'pending',
            detail: r.details.releaseTxHash
              ? `Finalized release tx ${String(r.details.releaseTxHash).slice(0, 14)}…`
              : r.details.refundTxHash
                ? `Finalized refund tx ${String(r.details.refundTxHash).slice(0, 14)}…`
                : 'Awaiting settlement',
          },
        ],
        createdAtIso: r.createdAtIso,
      };
    });
    const fromManifest: HandshakeTrace[] = ho.verifiedManifestReceipts.map((m) => ({
      traceId: `tr_manifest_${m.orderId}`,
      orderRef: `ORD-${m.orderId}`,
      orderId: Number(m.orderId),
      principalAccount: ho.buyerAccount,
      agentHandle: `@${m.agentAlias}`,
      merchantDomain: 'clearance.cv',
      amountMinor: Number(m.amountMinor),
      currency: 'tEURQ',
      status: 'SETTLED',
      steps: [
        { step: 'domain', label: 'CIS-8004 Merchant Badge', status: 'passed', detail: ho.sellerBadgeId },
        { step: 'eligibility', label: 'Swarm Policy Check', status: 'passed', detail: m.label },
        { step: 'escrow', label: 'CIS-2 Escrow Lock', status: 'passed', detail: m.lockTxHash },
        { step: 'reveal', label: 'Finalized Settlement', status: 'passed', detail: m.terminalTxHash },
      ],
      createdAtIso: new Date().toISOString(),
    }));
    return [...fromRuns, ...fromManifest];
  }, [isTestnetPilot, ho]);

  const testnetEscrows = useMemo<EscrowItem[]>(() => {
    if (!isTestnetPilot || !ho) return [];
    const seen = new Set<number>();
    const items: EscrowItem[] = [];
    for (const e of escrowsQuery.data?.escrows ?? []) {
      seen.add(e.orderId);
      items.push(e);
    }
    for (const r of ho.runs) {
      const id = Number(r.orderId || 0);
      if (!id || seen.has(id) || ((!r.details.lockTxHash || r.details.phase === 'locking') && r.state !== 'released' && r.state !== 'refunded')) {
        continue;
      }
      seen.add(id);
      const digest = r.details.deliveredPayloadSha256 ? String(r.details.deliveredPayloadSha256) : null;
      items.push({
        orderId: id,
        receiptId: id,
        buyerPrincipal: ho.buyerAccount,
        subAgentKeyHex: '',
        sellerAccount: ho.sellerAccount,
        sellerBadgeId: ho.sellerBadgeId,
        sellerDomain: 'clearance.cv',
        amountMinor: Number(r.amountMinor || '0'),
        rail: 'cis2_teurq_escrow',
        expectedSchemaHash: digest ?? '',
        requiredFieldMarker: '"telemetry"',
        committedPayloadSha256: digest,
        revealedPayloadSha256: r.state === 'released' ? digest : null,
        lockedAtIso: r.createdAtIso,
        deadlineIso: r.createdAtIso,
        status: r.state === 'refunded' ? 'Refunded' : r.state === 'released' ? 'Released' : 'Locked',
        lockTxHash: String(r.details.lockTxHash ?? ''),
        settleTxHash: String(r.details.releaseTxHash ?? r.details.refundTxHash ?? '') || null,
        settledAtIso: r.state === 'released' || r.state === 'refunded' ? r.createdAtIso : null,
        slaTotalSeconds: 30,
        slaRemainingSeconds: 0,
        refundable: false,
      });
    }
    for (const m of ho.verifiedManifestReceipts) {
      const id = Number(m.orderId);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const isRefund = m.outcome.toLowerCase().includes('refund');
      items.push({
        orderId: id,
        receiptId: id,
        buyerPrincipal: ho.buyerAccount,
        subAgentKeyHex: '',
        sellerAccount: ho.sellerAccount,
        sellerBadgeId: ho.sellerBadgeId,
        sellerDomain: 'clearance.cv',
        amountMinor: Number(m.amountMinor),
        rail: 'cis2_teurq_escrow',
        expectedSchemaHash: '',
        requiredFieldMarker: '"telemetry"',
        committedPayloadSha256: null,
        revealedPayloadSha256: null,
        lockedAtIso: '2026-12-09T00:00:00.000Z',
        deadlineIso: '2026-12-09T00:01:00.000Z',
        status: isRefund ? 'Refunded' : 'Released',
        lockTxHash: m.lockTxHash,
        settleTxHash: m.terminalTxHash,
        settledAtIso: '2026-12-09T00:00:30.000Z',
        slaTotalSeconds: 60,
        slaRemainingSeconds: 0,
        refundable: false,
      });
    }
    return items;
  }, [isTestnetPilot, ho, escrowsQuery.data?.escrows]);

  const testnetSellers = useMemo<SellerReputationItem[]>(() => {
    if (!isTestnetPilot) return [];
    if (reputationQuery.data?.sellers?.length) return reputationQuery.data.sellers;
    if (!ho) return [];
    const releasedRuns = ho.runs.filter((r) => r.state === 'released');
    const refundedRuns = ho.runs.filter((r) => r.state === 'refunded');
    const releasedManifest = ho.verifiedManifestReceipts.filter((m) => !m.outcome.toLowerCase().includes('refund'));
    const refundedManifest = ho.verifiedManifestReceipts.filter((m) => m.outcome.toLowerCase().includes('refund'));
    const settledMinor =
      releasedRuns.reduce((s, r) => s + Number(r.amountMinor || '0'), 0) +
      releasedManifest.reduce((s, m) => s + Number(m.amountMinor || '0'), 0);
    return [
      {
        sellerBadgeId: ho.sellerBadgeId,
        sellerDomain: 'clearance.cv',
        sellerAccount: ho.sellerAccount,
        uniquePrincipals: 1,
        blockedSybilAttempts: 0,
        totalSettledVolumeMinor: settledMinor,
        averageRatingBps: 9800,
        releasedCount: releasedRuns.length + releasedManifest.length,
        refundedTimeoutCount: refundedRuns.length + refundedManifest.length,
        reviews: [],
      },
    ];
  }, [isTestnetPilot, ho, reputationQuery.data?.sellers]);

  const testnetAuditEvents = useMemo<AuditEventItem[]>(() => {
    if (!isTestnetPilot || !ho) return [];
    const events: AuditEventItem[] = [
      ...ho.runs.map((r) => ({
        eventId: `evt_${r.runId}`,
        principalAccount: ho.buyerAccount,
        category: r.state === 'pending_approval' ? 'CONSENT' : 'ESCROW',
        summary: `Order #${r.orderId || '—'} (${r.agentAlias}) · ${r.state.toUpperCase()}`,
        txHash:
          String(
            r.details.releaseTxHash ??
              r.details.refundTxHash ??
              r.details.approvalTxHash ??
              r.details.lockTxHash ??
              '',
          ) || null,
        actor: r.agentAlias,
        resource: `order:${r.orderId}`,
        network: 'concordium-testnet',
        payload: r.details,
        createdAtIso: r.createdAtIso,
      })),
      ...ho.verifiedManifestReceipts.map((m) => ({
        eventId: `evt_manifest_${m.orderId}`,
        principalAccount: ho.buyerAccount,
        category: m.approvalTxHash ? 'CONSENT' : 'ESCROW',
        summary: `Verified Testnet Receipt #${m.orderId} (${m.agentAlias}) · ${m.outcome}`,
        txHash: m.terminalTxHash,
        actor: m.agentAlias,
        resource: `order:${m.orderId}`,
        network: 'concordium-testnet',
        payload: {
          orderId: m.orderId,
          amountMinor: m.amountMinor,
          lockTxHash: m.lockTxHash,
          commitTxHash: m.commitTxHash,
          approvalTxHash: m.approvalTxHash,
          terminalTxHash: m.terminalTxHash,
          ccdscanUrl: m.ccdscanUrl,
        },
        createdAtIso: '2026-12-09T00:00:00.000Z',
      })),
    ];
    return auditCategory === 'ALL' ? events : events.filter((e) => e.category === auditCategory);
  }, [isTestnetPilot, ho, auditCategory]);

  if (isPublicRoute(route)) {
    return (
      <>
        <PublicLayout
          route={route}
          onNavigate={navigate}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpenPalette={() => setPaletteOpen(true)}
        >
          {(route === '/' ||
            route === '/home' ||
            route === '/product' ||
            route === '/product/firewall' ||
            route === '/product/gateway' ||
            route === '/product/web3id' ||
            route === '/enterprise') && (
            <LandingAndProductPages route={route} onNavigate={navigate} />
          )}
          {(route === '/pricing' ||
            route === '/customers/nordic-clearing' ||
            route === '/company' ||
            route === '/contact') && (
            <PricingCompanyAndContactPages route={route} onNavigate={navigate} />
          )}
          {(route === '/trust' ||
            route === '/status' ||
            route === '/docs' ||
            route === '/support') && (
            <TrustDocsAndSupportPages route={route} onNavigate={navigate} />
          )}
          {(route.startsWith('/legal/') || route === '/signin') && (
            <LegalAndAuthPages route={route} onNavigate={navigate} />
          )}
        </PublicLayout>

        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          onNavigate={navigate}
          onOpenKillSwitch={() => {
            navigate('/command');
            setKillSwitchOpen(true);
          }}
          onResetDemo={handleResetDemo}
          onQuickFaucet={handleQuickFaucet}
          onQuickDelegate={handleQuickDelegate}
        />
      </>
    );
  }

  const consoleRoute = route as ConsoleRoutePath;
  const effectiveOpState: OperationalState =
    opState !== 'live'
      ? opState
      : isTestnetPilot
        ? hostedOverviewQuery.isError && !hostedOverviewQuery.data
          ? 'error'
          : hostedOverviewQuery.isLoading && !hostedOverviewQuery.data
            ? 'loading'
            : 'live'
        : telemetryQuery.isError
          ? 'error'
          : telemetryQuery.isLoading && !telemetryQuery.data
            ? 'loading'
            : 'live';

  return (
    <>
      <AppShell
        route={consoleRoute}
        onNavigate={navigate}
        telemetry={effectiveTelemetry}
        activePrincipal={resolvedPrincipal}
        onSwitchPrincipal={handleSwitchPrincipal}
        opState={opState}
        onChangeOpState={setOpState}
        theme={theme}
        onToggleTheme={toggleTheme}
        killSwitchOpen={killSwitchOpen}
        onKillSwitchOpenChange={setKillSwitchOpen}
        onConfirmKillSwitch={handleConfirmKillSwitch}
        onOpenPalette={() => setPaletteOpen(true)}
      >
        <OperationalBoundary
          state={effectiveOpState}
          sectionTitle={CONSOLE_TITLES[consoleRoute]}
          onRecover={() => {
            setOpState('live');
            invalidateAll();
          }}
          onResetDemo={isTestnetPilot ? undefined : handleResetDemo}
        >
          <>
          {consoleRoute === '/overview' && (
            <OverviewView
              testnetPilot={isTestnetPilot}
              telemetry={effectiveTelemetry}
              handshakes={isTestnetPilot ? testnetHandshakes : (topologyQuery.data?.recentHandshakes ?? [])}
              escalations={isTestnetPilot ? testnetEscalations : (escalationsQuery.data?.escalations ?? [])}
              auditEvents={isTestnetPilot ? testnetAuditEvents : (complianceQuery.data?.events ?? [])}
              onNavigate={navigate}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/treasury' && (
            <TreasuryView principalAccount={resolvedPrincipal} onChanged={invalidateAll} />
          )}
          {consoleRoute === '/onboarding' && (
            <OnboardingView
              testnetPilot={isTestnetPilot}
              telemetry={effectiveTelemetry}
              onChanged={invalidateAll}
              onGoCommand={() => navigate('/command')}
            />
          )}
          {consoleRoute === '/command' && (
            <CommandCenterView
              hostedBuyer={ho?.buyerAccount}
              testnetPilot={isTestnetPilot}
              principal={topologyQuery.data?.principal ?? effectiveTelemetry?.principal}
              telemetry={effectiveTelemetry}
              agents={isTestnetPilot ? testnetAgents : (topologyQuery.data?.agents ?? [])}
              handshakes={isTestnetPilot ? testnetHandshakes : (topologyQuery.data?.recentHandshakes ?? [])}
              escalations={isTestnetPilot ? testnetEscalations : (escalationsQuery.data?.escalations ?? [])}
              delegateOpenRequest={delegateOpenRequest}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/approvals' && (
            <ApprovalsView
              testnetPilot={isTestnetPilot}
              principalAccount={resolvedPrincipal}
              escalations={isTestnetPilot ? testnetEscalations : (escalationsQuery.data?.escalations ?? [])}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/gateway' && (
            <GatewayView
              testnetPilot={isTestnetPilot}
              principalAccount={resolvedPrincipal}
              handshakes={isTestnetPilot ? testnetHandshakes : (topologyQuery.data?.recentHandshakes ?? [])}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/escrow' && (
            <EscrowVaultView
              testnetPilot={isTestnetPilot}
              escrows={isTestnetPilot ? testnetEscrows : (escrowsQuery.data?.escrows ?? [])}
              contract={isTestnetPilot ? ho?.contracts.escrow : escrowsQuery.data?.contract}
              principalAccount={resolvedPrincipal}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/reputation' && (
            <ReputationView
              sellers={isTestnetPilot ? testnetSellers : (reputationQuery.data?.sellers ?? [])}
              contract={isTestnetPilot ? '13379,0' : reputationQuery.data?.contract}
              principalAccount={resolvedPrincipal}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/red-team' &&
            (isTestnetPilot ? (
              <div className="rounded-xl border border-border bg-surface p-6 max-w-lg">
                <h2 className="text-lg font-medium text-foreground">Not available on Testnet</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  The interactive Red-Team simulator uses deterministic sandbox fixtures and is disabled in live Concordium Testnet mode.
                </p>
              </div>
            ) : (
              <RedTeamArenaView
                scenarios={redTeamQuery.data?.scenarios ?? []}
                principalAccount={resolvedPrincipal}
                onChanged={invalidateAll}
              />
            ))}
          {consoleRoute === '/developers' && (
            <DevelopersView
              principalAccount={resolvedPrincipal}
              telemetry={effectiveTelemetry}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/compliance' && (
            <ComplianceStudioView
              testnetPilot={isTestnetPilot}
              principalAccount={resolvedPrincipal}
              events={isTestnetPilot ? testnetAuditEvents : (complianceQuery.data?.events ?? [])}
              category={auditCategory}
              onChangeCategory={setAuditCategory}
              zkReceiptCount={complianceQuery.data?.zkReceipts.length ?? 0}
            />
          )}
          {consoleRoute === '/settings' && (
            <SettingsView principalAccount={resolvedPrincipal} onChanged={invalidateAll} />
          )}
          </>
        </OperationalBoundary>
      </AppShell>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onNavigate={navigate}
        onOpenKillSwitch={() => setKillSwitchOpen(true)}
        onResetDemo={isTestnetPilot ? undefined : handleResetDemo}
        onQuickFaucet={isTestnetPilot ? undefined : handleQuickFaucet}
        onQuickDelegate={handleQuickDelegate}
      />
    </>
  );
}

export function App() {
  return (
    <QueryClientProvider client={appQueryClient}>
      <ClearanceApplication />
    </QueryClientProvider>
  );
}
