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

interface NavEntry {
  path: RoutePath;
  label: string;
  icon: typeof Terminal;
}

const NAV_GROUPS: ReadonlyArray<{ title: string; items: readonly NavEntry[] }> = [
  {
    title: 'Workspace',
    items: [
      { path: '/command', label: 'Command Center', icon: Terminal },
      { path: '/onboarding', label: 'Onboarding', icon: Wand2 },
    ],
  },
  {
    title: 'Settlement',
    items: [
      { path: '/escrow', label: 'Escrow Vault', icon: Vault },
      { path: '/reputation', label: 'Reputation', icon: ShieldCheck },
    ],
  },
  {
    title: 'Assurance',
    items: [
      { path: '/red-team', label: 'Red-Team Arena', icon: Flame },
      { path: '/compliance', label: 'Article 12 Dossier', icon: FileCheck2 },
    ],
  },
];

const FLAT_NAV = NAV_GROUPS.flatMap((g) => g.items);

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
      label: `${p.entityName.split(' ')[0]} · ${p.jurisdiction}`,
    })) ?? [{ value: activePrincipal || 'default', label: 'Acme · GB' }];

  const currentNav = FLAT_NAV.find((n) => n.path === route) ?? FLAT_NAV[0]!;
  const sponsorPct = telemetry
    ? Math.round(
        (telemetry.sponsorTank.remainingCcd / Math.max(1, telemetry.sponsorTank.capacityCcd)) * 100,
      )
    : 100;

  return (
    <div className="flex min-h-screen flex-col bg-shell text-foreground lg:flex-row">
      <a
        href="#main-workspace"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 py-2 text-xs font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <aside className="flex shrink-0 flex-col bg-shell lg:w-64 lg:sticky lg:top-0 lg:h-screen">
        <div className="flex h-14 items-center justify-between px-4">
          <button
            type="button"
            onClick={() => onNavigate('/command')}
            className="flex cursor-pointer items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-2xs">
              <Shield className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
            </span>
            <span className="text-sm font-semibold tracking-tight">Clearance</span>
          </button>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-muted-foreground">
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                telemetry?.principal.globalKillSwitch ? 'bg-destructive' : 'bg-emerald-500',
              )}
              aria-hidden="true"
            />
            {telemetry?.network ?? 'testnet'}
          </span>
        </div>

        <div className="px-3 pb-3">
          <Select
            items={principalItems}
            value={activePrincipal || telemetry?.principal.principalAccount || 'default'}
            onValueChange={onSwitchPrincipal}
            ariaLabel="Active principal account"
            className="h-9 w-full justify-between rounded-lg border-border/80 bg-card px-2.5 shadow-2xs"
          />
          {telemetry && (
            <div className="mt-1.5 flex items-center justify-between px-1 font-mono-tabular text-[10px] text-muted-foreground">
              <span>LEI {telemetry.principal.corporateLei.slice(0, 8)}…</span>
              <span>Epoch #{telemetry.principal.swarmEpoch}</span>
            </div>
          )}
        </div>

        <nav
          aria-label="Workspace sections"
          className="flex gap-1 overflow-x-auto border-y border-border/60 px-3 py-2 lg:flex-1 lg:flex-col lg:gap-4 lg:overflow-y-auto lg:border-y-0 lg:py-1"
        >
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="flex shrink-0 items-center gap-1 lg:flex-col lg:items-stretch lg:gap-0.5">
              <div className="hidden px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80 lg:block">
                {group.title}
              </div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = route === item.path;
                return (
                  <button
                    key={item.path}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onNavigate(item.path)}
                    className={cn(
                      'flex shrink-0 cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium',
                      'transition-[background-color,color,border-color] duration-150',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-card text-foreground shadow-2xs border border-border/80'
                        : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground border border-transparent',
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={cn('h-4 w-4 shrink-0', active ? 'text-foreground' : 'text-muted-foreground')}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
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
            </div>
          ))}
        </nav>

        <div className="hidden p-3 lg:block">
          <div className="rounded-xl border border-border/80 bg-card p-3 space-y-2.5 shadow-2xs">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Treasury</span>
              <span data-slot="monetary-amount" className="font-mono-tabular font-semibold text-foreground">
                {telemetry ? formatEurMinor(telemetry.principal.teurqBalanceMinor, '') : '€10,000.00'}
              </span>
            </div>
            <div className="space-y-1.5 border-t border-border/60 pt-2">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-muted-foreground">Sponsor Tank</span>
                <span className="font-mono-tabular text-foreground">
                  {telemetry ? `${telemetry.sponsorTank.remainingCcd.toFixed(0)} CCD` : '20,000 CCD'}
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
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span>Block</span>
              <span className="font-mono-tabular">
                #{telemetry ? telemetry.latestBlockHeight.toLocaleString() : '—'} · {telemetry?.finalitySeconds ?? 2.2}s
              </span>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col bg-background lg:mt-2 lg:rounded-tl-2xl lg:border-l lg:border-t lg:border-border/80">
        <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-2.5 border-b border-border/70 bg-background/90 px-4 py-2 backdrop-blur-md lg:rounded-tl-2xl lg:px-7">
          <div className="flex items-center gap-3">
            <h1 className="text-[15px] font-semibold tracking-tight text-foreground">
              {currentNav.label}
            </h1>
            {telemetry && (
              <PreviewCard>
                <PreviewCardTrigger
                  data-slot="trust-pill"
                  render={
                    <button
                      type="button"
                      className="hidden cursor-pointer items-center gap-1.5 rounded-full border border-success-foreground/20 bg-success px-2.5 py-0.5 text-[11px] font-medium text-success-foreground md:inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                  Verified LEI · {telemetry.principal.jurisdiction} 18+
                </PreviewCardTrigger>
                <PreviewCardPopup>
                  <div className="space-y-2.5">
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        {telemetry.principal.entityName}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        Concordium Protocol 10 Principal
                      </div>
                    </div>
                    <dl className="space-y-1.5 border-t border-border/70 pt-2 text-[11px]">
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Corporate LEI</dt>
                        <dd className="font-mono-tabular">{telemetry.principal.corporateLei}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Account</dt>
                        <dd className="font-mono-tabular">
                          {shortHash(telemetry.principal.principalAccount, 8, 6)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">CIS-8004 Badge</dt>
                        <dd className="font-mono-tabular">{telemetry.principal.badgeId}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">Swarm Capacity</dt>
                        <dd className="font-mono-tabular">
                          {telemetry.activeSubAgents} / 2,000 active
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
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
            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="Open command palette"
              className="hidden h-8 w-52 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-2.5 text-xs text-muted-foreground shadow-2xs transition-[background-color,border-color] duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:inline-flex"
            >
              <span className="flex items-center gap-2 truncate">
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">Search or run action…</span>
              </span>
              <Kbd>⌘K</Kbd>
            </button>

            <Button
              variant="outline"
              size="icon"
              onClick={onOpenPalette}
              aria-label="Search commands"
              className="xl:hidden"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>

            <Select
              items={OP_STATE_ITEMS}
              value={opState}
              onValueChange={onChangeOpState}
              ariaLabel="Operational UI state preview"
              className="w-40 rounded-lg border-border/80 bg-card shadow-2xs"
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

        <main id="main-workspace" className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-6 sm:px-7">
          {children}
        </main>
      </div>
    </div>
  );
}
