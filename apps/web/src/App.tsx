import { useCallback, useEffect, useState } from 'react';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type OperationalState, type RoutePath } from '@/lib/api';
import { appQueryClient, principalQueryKey, switchPrincipalSafely } from '@/lib/query-client';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { OperationalBoundary } from '@/components/OperationalBoundary';
import { OnboardingView } from '@/features/onboarding/OnboardingView';
import { CommandCenterView } from '@/features/command-center/CommandCenterView';
import { EscrowVaultView } from '@/features/escrow-vault/EscrowVaultView';
import { ReputationView } from '@/features/reputation/ReputationView';
import { RedTeamArenaView } from '@/features/red-team/RedTeamArenaView';
import { ComplianceStudioView } from '@/features/compliance/ComplianceStudioView';

const VALID_ROUTES: readonly RoutePath[] = [
  '/onboarding',
  '/command',
  '/escrow',
  '/reputation',
  '/red-team',
  '/compliance',
];

const ROUTE_TITLES: Record<RoutePath, string> = {
  '/onboarding': 'Onboarding & House Rules',
  '/command': 'Command Center',
  '/escrow': 'Escrow Vault',
  '/reputation': 'Reputation Ledger',
  '/red-team': 'Red-Team Arena',
  '/compliance': 'Article 12 Dossier',
};

function readRouteFromLocation(): RoutePath {
  const path = window.location.pathname as RoutePath;
  return VALID_ROUTES.includes(path) ? path : '/command';
}

function ClearanceConsole() {
  const queryClient = useQueryClient();
  const [route, setRoute] = useState<RoutePath>(() => {
    const initial = readRouteFromLocation();
    if (window.location.pathname === '/') {
      window.history.replaceState(null, '', '/command');
    }
    return initial;
  });
  const [activePrincipal, setActivePrincipal] = useState<string>('');
  const [opState, setOpState] = useState<OperationalState>('live');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [killSwitchOpen, setKillSwitchOpen] = useState(false);
  const [delegateOpenRequest, setDelegateOpenRequest] = useState(0);
  const [auditCategory, setAuditCategory] = useState('ALL');

  const navigate = useCallback((next: RoutePath) => {
    setRoute(next);
    if (window.location.pathname !== next) {
      window.history.pushState(null, '', next);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(readRouteFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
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

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/v1/events/stream');
    source.onmessage = () => {
      void queryClient.invalidateQueries();
    };
    return () => source.close();
  }, [queryClient]);

  const scopeKey = activePrincipal || 'default';

  const telemetryQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'telemetry'),
    queryFn: () => api.telemetry(activePrincipal || undefined),
  });

  const resolvedPrincipal =
    activePrincipal || telemetryQuery.data?.principal.principalAccount || '';

  const topologyQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'swarm'),
    queryFn: () => api.topology(resolvedPrincipal || undefined),
    enabled: route === '/command' || route === '/onboarding',
  });

  const escalationsQuery = useQuery({
    queryKey: principalQueryKey(scopeKey, 'consent'),
    queryFn: () => api.escalations(resolvedPrincipal || undefined),
    enabled: route === '/command',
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
    enabled: route === '/compliance',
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

  const effectiveOpState: OperationalState =
    opState !== 'live'
      ? opState
      : telemetryQuery.isError
        ? 'error'
        : telemetryQuery.isLoading && !telemetryQuery.data
          ? 'loading'
          : 'live';

  return (
    <>
      <AppShell
        route={route}
        onNavigate={navigate}
        telemetry={telemetryQuery.data}
        activePrincipal={resolvedPrincipal}
        onSwitchPrincipal={handleSwitchPrincipal}
        opState={opState}
        onChangeOpState={setOpState}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        killSwitchOpen={killSwitchOpen}
        onKillSwitchOpenChange={setKillSwitchOpen}
        onConfirmKillSwitch={handleConfirmKillSwitch}
        onOpenPalette={() => setPaletteOpen(true)}
      >
        <OperationalBoundary
          state={effectiveOpState}
          sectionTitle={ROUTE_TITLES[route]}
          onRecover={() => {
            setOpState('live');
            invalidateAll();
          }}
          onResetDemo={handleResetDemo}
        >
          {route === '/onboarding' && (
            <OnboardingView
              telemetry={telemetryQuery.data}
              onChanged={invalidateAll}
              onGoCommand={() => navigate('/command')}
            />
          )}
          {route === '/command' && (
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
          {route === '/escrow' && (
            <EscrowVaultView
              escrows={escrowsQuery.data?.escrows ?? []}
              contract={escrowsQuery.data?.contract}
              onChanged={invalidateAll}
            />
          )}
          {route === '/reputation' && (
            <ReputationView
              sellers={reputationQuery.data?.sellers ?? []}
              contract={reputationQuery.data?.contract}
              principalAccount={resolvedPrincipal}
              onChanged={invalidateAll}
            />
          )}
          {route === '/red-team' && (
            <RedTeamArenaView
              scenarios={redTeamQuery.data?.scenarios ?? []}
              principalAccount={resolvedPrincipal}
              onChanged={invalidateAll}
            />
          )}
          {route === '/compliance' && (
            <ComplianceStudioView
              principalAccount={resolvedPrincipal}
              events={complianceQuery.data?.events ?? []}
              category={auditCategory}
              onChangeCategory={setAuditCategory}
              zkReceiptCount={complianceQuery.data?.zkReceipts.length ?? 0}
            />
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
      <ClearanceConsole />
    </QueryClientProvider>
  );
}
