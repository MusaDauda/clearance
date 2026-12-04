import * as React from 'react';
import {
  FileCheck2,
  Flame,
  Moon,
  Search,
  Shield,
  ShieldCheck,
  Sun,
  Terminal,
  Vault,
  Wand2,
} from 'lucide-react';
import type { OperationalState, RoutePath, TelemetryResponse } from '@/lib/api';
import { cn, formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/feedback';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from '@/components/ui/preview-card';
import { Select, type SelectOption } from '@/components/ui/select';
import { KillSwitchDialog } from '@/components/KillSwitchDialog';

const NAV_ITEMS: ReadonlyArray<{
  path: RoutePath;
  label: string;
  icon: typeof Terminal;
}> = [
  { path: '/onboarding', label: 'Onboarding', icon: Wand2 },
  { path: '/command', label: 'Command Center', icon: Terminal },
  { path: '/escrow', label: 'Escrow Vault', icon: Vault },
  { path: '/reputation', label: 'Reputation', icon: ShieldCheck },
  { path: '/red-team', label: 'Red-Team Arena', icon: Flame },
  { path: '/compliance', label: 'Article 12 Dossier', icon: FileCheck2 },
];

const OP_STATE_ITEMS: readonly SelectOption<OperationalState>[] = [
  { value: 'live', label: 'State: Live' },
  { value: 'loading', label: 'State: Loading' },
  { value: 'empty', label: 'State: Empty' },
  { value: 'partial', label: 'State: Partial (Failover)' },
  { value: 'stale', label: 'State: Stale Hash' },
  { value: 'unknown', label: 'State: Awaiting Finality' },
  { value: 'error', label: 'State: Error' },
  { value: 'conflict', label: 'State: Conflict (409)' },
  { value: 'forbidden', label: 'State: Forbidden (403)' },
];

export function AppShell({
  route,
  onNavigate,
  telemetry,
  activePrincipal,
  onSwitchPrincipal,
  opState,
  onChangeOpState,
  theme,
  onToggleTheme,
  killSwitchOpen,
  onKillSwitchOpenChange,
  onConfirmKillSwitch,
  onOpenPalette,
  children,
}: {
  route: RoutePath;
  onNavigate: (path: RoutePath) => void;
  telemetry?: TelemetryResponse;
  activePrincipal: string;
  onSwitchPrincipal: (account: string) => void;
  opState: OperationalState;
  onChangeOpState: (next: OperationalState) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  killSwitchOpen: boolean;
  onKillSwitchOpenChange: (open: boolean) => void;
  onConfirmKillSwitch: (reason: string) => Promise<void>;
  onOpenPalette: () => void;
  children: React.ReactNode;
}) {
  const principalItems: SelectOption<string>[] =
    telemetry?.principals.map((p) => ({
      value: p.principalAccount,
      label: `${p.entityName.split(' ')[0]} (${p.jurisdiction})`,
    })) ?? [{ value: activePrincipal || 'default', label: 'Acme (GB)' }];

  const currentNav = NAV_ITEMS.find((n) => n.path === route) ?? NAV_ITEMS[1]!;
  const sponsorPct = telemetry
    ? Math.round(
        (telemetry.sponsorTank.remainingCcd / Math.max(1, telemetry.sponsorTank.capacityCcd)) * 100,
      )
    : 100;

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground lg:flex-row">
      <a
        href="#main-workspace"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <aside className="flex shrink-0 flex-col border-b border-border bg-card/70 lg:w-60 lg:border-b-0 lg:border-r">
        <div className="flex h-14 items-center justify-between border-b border-border px-4">
          <button
            type="button"
            onClick={() => onNavigate('/command')}
            className="flex cursor-pointer items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Shield className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <div className="text-sm font-semibold tracking-tight leading-none">Clearance</div>
              <div className="mt-0.5 font-mono-tabular text-[10px] text-muted-foreground">
                Concordium P10
              </div>
            </div>
          </button>
          <Badge variant="outline" className="font-mono-tabular text-[10px]">
            {telemetry?.network ?? 'testnet'}
          </Badge>
        </div>

        <nav aria-label="Workspace sections" className="flex gap-1 overflow-x-auto p-2.5 lg:flex-1 lg:flex-col">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = route === item.path;
            return (
              <button
                key={item.path}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(item.path)}
                className={cn(
                  'flex shrink-0 cursor-pointer items-center justify-between gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'bg-accent text-foreground shadow-2xs border border-border/80'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground border border-transparent',
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                {item.path === '/command' && (telemetry?.pendingApprovals ?? 0) > 0 && (
                  <Badge variant="warning" className="font-mono-tabular px-1.5 py-0 text-[10px]">
                    {telemetry!.pendingApprovals}
                  </Badge>
                )}
              </button>
            );
          })}
        </nav>

        <div className="hidden border-t border-border p-3.5 lg:block space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Sponsor Gas Tank</span>
              <span className="font-mono-tabular font-medium">
                {telemetry ? `${telemetry.sponsorTank.remainingCcd.toFixed(1)} CCD` : '20,000 CCD'}
              </span>
            </div>
            <Meter
              value={sponsorPct}
              min={0}
              max={100}
              aria-label="Protocol 10 sponsor gas tank remaining"
            >
              <MeterTrack>
                <MeterIndicator />
              </MeterTrack>
            </Meter>
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>Finality</span>
            <span className="font-mono-tabular text-foreground">
              {telemetry?.finalitySeconds ?? 2.2}s BFT
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>Treasury</span>
            <span data-slot="monetary-amount" className="font-mono-tabular font-medium text-foreground">
              {telemetry ? formatEurMinor(telemetry.principal.teurqBalanceMinor) : '€10,000.00 tEURQ'}
            </span>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-border bg-background/90 px-4 py-2 backdrop-blur-md">
          <div className="flex items-center gap-2.5">
            <h1 className="text-sm font-semibold tracking-tight">{currentNav.label}</h1>
            {telemetry && (
              <PreviewCard>
                <PreviewCardTrigger
                  data-slot="trust-pill"
                  render={
                    <button
                      type="button"
                      className="hidden cursor-pointer items-center gap-1 rounded-full border border-success-foreground/20 bg-success px-2.5 py-0.5 text-[11px] font-medium text-success-foreground md:inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  Verified LEI · {telemetry.principal.jurisdiction} 18+
                </PreviewCardTrigger>
                <PreviewCardPopup>
                  <div className="space-y-2">
                    <div className="font-semibold text-foreground">{telemetry.principal.entityName}</div>
                    <dl className="space-y-1 text-[11px]">
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Corporate LEI</dt>
                        <dd className="font-mono-tabular">{telemetry.principal.corporateLei}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Principal</dt>
                        <dd className="font-mono-tabular">
                          {shortHash(telemetry.principal.principalAccount, 8, 6)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">CIS-8004 Badge</dt>
                        <dd className="font-mono-tabular">{telemetry.principal.badgeId}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Swarm Epoch</dt>
                        <dd className="font-mono-tabular">
                          #{telemetry.principal.swarmEpoch} ({telemetry.activeSubAgents}/2,000)
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Resolver</dt>
                        <dd className="font-mono-tabular">{telemetry.resolverMode}</dd>
                      </div>
                    </dl>
                  </div>
                </PreviewCardPopup>
              </PreviewCard>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onOpenPalette}
              aria-label="Open command palette"
              className="hidden sm:inline-flex text-muted-foreground"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="text-xs">Search…</span>
              <Kbd>⌘K</Kbd>
            </Button>

            {telemetry && (
              <Select
                items={principalItems}
                value={activePrincipal || telemetry.principal.principalAccount}
                onValueChange={onSwitchPrincipal}
                ariaLabel="Active principal account"
                className="w-32"
              />
            )}

            <Select
              items={OP_STATE_ITEMS}
              value={opState}
              onValueChange={onChangeOpState}
              ariaLabel="Operational UI state preview"
              className="w-40"
            />

            <Button
              variant="outline"
              size="icon"
              onClick={onToggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </Button>

            <KillSwitchDialog
              open={killSwitchOpen}
              onOpenChange={onKillSwitchOpenChange}
              principalAccount={telemetry?.principal.principalAccount ?? ''}
              activeSubAgents={telemetry?.activeSubAgents ?? 0}
              swarmEpoch={telemetry?.principal.swarmEpoch ?? 1}
              alreadyFrozen={telemetry?.principal.globalKillSwitch ?? false}
              onConfirm={onConfirmKillSwitch}
            />
          </div>
        </header>

        <main id="main-workspace" className="mx-auto w-full max-w-[1400px] flex-1 p-4 sm:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
