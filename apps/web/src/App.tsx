import { useCallback, useEffect, useState } from 'react';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type ConsoleRoutePath,
  type OperationalState,
  type PublicRoutePath,
  type RoutePath,
} from '@/lib/api';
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

  useEffect(() => {
    if (!inConsole || typeof EventSource === 'undefined') return;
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
  }, [queryClient, inConsole]);

  const scopeKey = activePrincipal || 'default';

  const telemetryQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'telemetry'),
    queryFn: () => api.telemetry(activePrincipal || undefined),
    enabled: inConsole,
  });
  const serviceHealth = useQuery({
    queryKey: ['service-health'],
    queryFn: api.serviceHealth,
    enabled: inConsole,
    staleTime: 60_000,
  });
  const isTestnetPilot = serviceHealth.data?.mode === 'testnet';
  useEffect(() => {
    if (isTestnetPilot && route === '/overview') navigate('/treasury');
  }, [isTestnetPilot, navigate, route]);

  const resolvedPrincipal =
    activePrincipal || telemetryQuery.data?.principal.principalAccount || '';

  const topologyQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'swarm'),
    queryFn: () => api.topology(resolvedPrincipal || undefined),
    enabled:
      route === '/overview' ||
      route === '/command' ||
      route === '/onboarding' ||
      route === '/gateway',
  });

  const escalationsQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'consent'),
    queryFn: () => api.escalations(resolvedPrincipal || undefined),
    enabled: route === '/overview' || route === '/command' || route === '/approvals',
  });

  const escrowsQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'escrow'),
    queryFn: () => api.escrows(resolvedPrincipal || undefined),
    enabled: route === '/escrow',
  });

  const reputationQuery = useQuery({
    queryKey: principalQueryKey('global', 'reputation'),
    queryFn: () => api.reputation(),
    enabled: route === '/reputation',
  });

  const redTeamQuery = useQuery({
    queryKey: principalQueryKey('global', 'red-team'),
    queryFn: () => api.redTeamScenarios(),
    enabled: route === '/red-team',
  });

  const complianceQuery = useQuery({
    queryKey: [...principalQueryKey(scopeKey, 'compliance'), auditCategory],
    queryFn: () => api.complianceEvents(resolvedPrincipal || undefined, auditCategory),
    enabled: route === '/compliance' || route === '/overview',
  });

  const handleSwitchPrincipal = useCallback(
    (next: string) => {
      void switchPrincipalSafely(queryClient, activePrincipal || null, next, setActivePrincipal);
    },
    [queryClient, activePrincipal],
  );

  const handleConfirmKillSwitch = useCallback(
    async (reason: string) => {
      if (!resolvedPrincipal) return;
      await api.triggerKillSwitch(resolvedPrincipal, reason);
      invalidateAll();
    },
    [resolvedPrincipal, invalidateAll],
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
  const pilotTreasury = consoleRoute === '/treasury' && isTestnetPilot;
  const effectiveOpState: OperationalState =
    opState !== 'live'
      ? opState
      : pilotTreasury
        ? 'live'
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
        telemetry={telemetryQuery.data}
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
          onResetDemo={handleResetDemo}
        >
          {consoleRoute === '/overview' && (
            <OverviewView
              telemetry={telemetryQuery.data}
              handshakes={topologyQuery.data?.recentHandshakes ?? []}
              escalations={escalationsQuery.data?.escalations ?? []}
              auditEvents={complianceQuery.data?.events ?? []}
              onNavigate={navigate}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/treasury' && (
            <TreasuryView principalAccount={resolvedPrincipal} onChanged={invalidateAll} />
          )}
          {consoleRoute === '/onboarding' && (
            <OnboardingView
              telemetry={telemetryQuery.data}
              onChanged={invalidateAll}
              onGoCommand={() => navigate('/command')}
            />
          )}
          {consoleRoute === '/command' && (
            <CommandCenterView
              principal={topologyQuery.data?.principal ?? telemetryQuery.data?.principal}
              telemetry={telemetryQuery.data}
              agents={topologyQuery.data?.agents ?? []}
              handshakes={topologyQuery.data?.recentHandshakes ?? []}
              escalations={escalationsQuery.data?.escalations ?? []}
              delegateOpenRequest={delegateOpenRequest}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/approvals' && (
            <ApprovalsView
              principalAccount={resolvedPrincipal}
              escalations={escalationsQuery.data?.escalations ?? []}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/gateway' && (
            <GatewayView
              principalAccount={resolvedPrincipal}
              handshakes={topologyQuery.data?.recentHandshakes ?? []}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/escrow' && (
            <EscrowVaultView
              escrows={escrowsQuery.data?.escrows ?? []}
              contract={escrowsQuery.data?.contract}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/reputation' && (
            <ReputationView
              sellers={reputationQuery.data?.sellers ?? []}
              contract={reputationQuery.data?.contract}
              principalAccount={resolvedPrincipal}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/red-team' && (
            <RedTeamArenaView
              scenarios={redTeamQuery.data?.scenarios ?? []}
              principalAccount={resolvedPrincipal}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/developers' && (
            <DevelopersView
              principalAccount={resolvedPrincipal}
              telemetry={telemetryQuery.data}
              onChanged={invalidateAll}
            />
          )}
          {consoleRoute === '/compliance' && (
            <ComplianceStudioView
              principalAccount={resolvedPrincipal}
              events={complianceQuery.data?.events ?? []}
              category={auditCategory}
              onChangeCategory={setAuditCategory}
              zkReceiptCount={complianceQuery.data?.zkReceipts.length ?? 0}
            />
          )}
          {consoleRoute === '/settings' && (
            <SettingsView principalAccount={resolvedPrincipal} onChanged={invalidateAll} />
          )}
        </OperationalBoundary>
      </AppShell>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onNavigate={navigate}
        onOpenKillSwitch={() => setKillSwitchOpen(true)}
        onResetDemo={handleResetDemo}
        onQuickFaucet={handleQuickFaucet}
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
