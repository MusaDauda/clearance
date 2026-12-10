import * as React from 'react';
import {
  ArrowLeftRight,
  CheckSquare,
  Code2,
  FileCheck2,
  Flame,
  Globe,
  LayoutGrid,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  Vault,
  Wallet,
  Wand2,
} from 'lucide-react';
import type { ConsoleRoutePath, OperationalState, RoutePath, TelemetryResponse } from '@/lib/api';
import { useConcordiumWallet } from '@/lib/wallet';
import { cn, formatEurMinor, shortHash } from '@/lib/utils';
import { BrandMark } from '@/components/BrandMark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/feedback';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from '@/components/ui/preview-card';
import { Select, type SelectOption } from '@/components/ui/select';
import { KillSwitchDialog } from '@/components/KillSwitchDialog';

interface NavEntry {
  path: ConsoleRoutePath;
  label: string;
  heading: string;
  icon: typeof Terminal;
}

const NAV_GROUPS: ReadonlyArray<{ title: string; items: readonly NavEntry[] }> = [
  {
    title: 'Treasury',
    items: [
      { path: '/overview', label: 'Overview', heading: 'Executive Overview', icon: LayoutGrid },
      { path: '/treasury', label: 'Treasury', heading: 'Treasury & Spend Instruments', icon: Wallet },
      { path: '/onboarding', label: 'Onboarding', heading: 'Onboarding', icon: Wand2 },
    ],
  },
  {
    title: 'Swarm & Policy',
    items: [
      { path: '/command', label: 'Command Center', heading: 'Command Center', icon: Terminal },
      { path: '/approvals', label: 'Approvals', heading: '402 Approvals & Spend Rules', icon: CheckSquare },
      { path: '/gateway', label: 'x402 Gateway', heading: 'x402 Gateway & Merchants', icon: ArrowLeftRight },
    ],
  },
  {
    title: 'Clearing & Vault',
    items: [
      { path: '/escrow', label: 'Escrow Vault', heading: 'Escrow Vault', icon: Vault },
      { path: '/reputation', label: 'Reputation', heading: 'Reputation', icon: ShieldCheck },
      { path: '/red-team', label: 'Red-Team Arena', heading: 'Red-Team Arena', icon: Flame },
    ],
  },
  {
    title: 'Governance',
    items: [
      { path: '/developers', label: 'Developers', heading: 'Developer Workbench', icon: Code2 },
      { path: '/compliance', label: 'Article 12 Dossier', heading: 'Article 12 Dossier', icon: FileCheck2 },
      { path: '/settings', label: 'Settings', heading: 'Organization & Billing', icon: Settings },
    ],
  },
];

const FLAT_NAV = NAV_GROUPS.flatMap((g) => g.items);

const MOBILE_DOCK_ITEMS: readonly NavEntry[] = [
  FLAT_NAV.find((i) => i.path === '/overview')!,
  FLAT_NAV.find((i) => i.path === '/approvals')!,
  FLAT_NAV.find((i) => i.path === '/command')!,
  FLAT_NAV.find((i) => i.path === '/escrow')!,
  FLAT_NAV.find((i) => i.path === '/compliance')!,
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
  route: ConsoleRoutePath;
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
  const wallet = useConcordiumWallet();
  const principalItems: SelectOption<string>[] =
    telemetry?.principals.map((p) => ({
      value: p.principalAccount,
      label: p.jurisdiction ? `${p.entityName.split(' ')[0]} · ${p.jurisdiction}` : p.entityName,
    })) ?? [{ value: activePrincipal || 'testnet', label: 'Concordium Testnet' }];

  const currentNav = FLAT_NAV.find((n) => n.path === route) ?? FLAT_NAV[0]!;
  const sponsorPct = telemetry
    ? Math.round(
        (telemetry.sponsorTank.remainingCcd / Math.max(1, telemetry.sponsorTank.capacityCcd)) * 100,
      )
    : 0;

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground lg:flex-row">
      <a
        href="#main-workspace"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[2px] focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <aside className="flex shrink-0 flex-col border-b border-border bg-card lg:sticky lg:top-0 lg:h-screen lg:w-60 lg:border-b-0 lg:border-r">
        <div className="flex h-14 items-center justify-between border-b border-border px-4">
          <button
            type="button"
            onClick={() => onNavigate('/overview')}
            className="cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BrandMark />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            title="Public Company Site"
            className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] border border-border bg-secondary px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Globe className="h-3 w-3" aria-hidden="true" />
            Site
          </button>
        </div>

        <div className="border-b border-border p-3">
          <Select
            items={principalItems}
            value={activePrincipal || telemetry?.principal.principalAccount || 'default'}
            onValueChange={onSwitchPrincipal}
            ariaLabel="Active principal account"
            className="h-8 w-full justify-between bg-background px-2.5"
          />
          {telemetry && (
            <div className="mt-1.5 flex items-center justify-between px-0.5 font-mono-tabular text-[10px] text-muted-foreground">
              <span>LEI {telemetry.principal.corporateLei.slice(0, 8)}...</span>
              <span>Epoch #{telemetry.principal.swarmEpoch}</span>
            </div>
          )}
        </div>

        <nav
          aria-label="Workspace sections"
          className="flex gap-1 overflow-x-auto px-3 py-2 lg:flex-1 lg:flex-col lg:gap-4 lg:overflow-y-auto lg:py-3"
        >
          {NAV_GROUPS.map((group) => (
            <div
              key={group.title}
              className="flex shrink-0 items-center gap-1 lg:flex-col lg:items-stretch lg:gap-0.5"
            >
              <div className="hidden px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground lg:block">
                {group.title}
              </div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = route === item.path;
                const showApprovalCount =
                  (item.path === '/command' || item.path === '/approvals') &&
                  (telemetry?.pendingApprovals ?? 0) > 0;
                return (
                  <button
                    key={item.path}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onNavigate(item.path)}
                    className={cn(
                      'flex shrink-0 cursor-pointer items-center justify-between gap-2 rounded-[2px] px-2.5 py-1.5 text-[13px] font-medium',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-secondary text-foreground border border-border-strong'
                        : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground border border-transparent',
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-foreground' : 'text-muted-foreground')}
                        strokeWidth={1.6}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </span>
                    {showApprovalCount && (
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

        <div className="hidden border-t border-border p-3 lg:block">
          <div className="space-y-2.5 rounded-[2px] border border-border bg-background p-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Clearing Pool</span>
              <span data-slot="monetary-amount" className="font-mono-tabular font-semibold text-foreground">
                {telemetry ? formatEurMinor(telemetry.principal.teurqBalanceMinor, '') : '—'}
              </span>
            </div>
            <div className="space-y-1.5 border-t border-border pt-2">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-muted-foreground">Sponsor Tank</span>
                <span className="font-mono-tabular text-foreground">
                  {telemetry ? `${telemetry.sponsorTank.remainingCcd.toFixed(0)} CCD` : '—'}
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
              <span>Protocol 10</span>
              <span className="font-mono-tabular">
                {telemetry ? `#${telemetry.latestBlockHeight.toLocaleString()} · ${telemetry.finalitySeconds}s` : 'Concordium Testnet'}
              </span>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col bg-background pb-16 md:pb-0">
        <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-2.5 border-b border-border bg-card/95 px-4 py-2 backdrop-blur-sm lg:px-7">
          <div className="flex items-center gap-3">
            <h1 className="text-[15px] font-semibold tracking-tight text-foreground">
              {currentNav.heading}
            </h1>
            {telemetry && (
              <PreviewCard>
                <PreviewCardTrigger
                  data-slot="trust-pill"
                  render={
                    <button
                      type="button"
                      className="hidden cursor-pointer items-center gap-1.5 rounded-[2px] border border-success-border bg-success px-2 py-0.5 text-[11px] font-medium text-success-foreground md:inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                  Protocol 10 · LEI {telemetry.principal.jurisdiction} 18+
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
                    <dl className="space-y-1.5 border-t border-border pt-2 text-[11px]">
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
            {wallet.connected && wallet.accountAddress && (
              <Badge
                variant="outline"
                data-slot="connected-wallet-pill"
                className="hidden items-center gap-1.5 font-mono-tabular md:inline-flex"
              >
                <Wallet className="h-3 w-3 text-success-foreground" aria-hidden="true" />
                {shortHash(wallet.accountAddress, 6, 4)}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="Open command palette"
              className="hidden h-8 w-52 cursor-pointer items-center justify-between gap-2 rounded-[2px] border border-border-strong bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:inline-flex"
            >
              <span className="flex items-center gap-2 truncate">
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">Find anything...</span>
              </span>
              <Kbd>Cmd K</Kbd>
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

        <main id="main-workspace" className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-6 sm:px-7">
          {children}
        </main>
      </div>

      <nav
        aria-label="Mobile workspace dock"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-border bg-card md:hidden"
      >
        {MOBILE_DOCK_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = route === item.path;
          return (
            <button
              key={item.path}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onNavigate(item.path)}
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center gap-1 py-2 text-[10px] font-medium',
                active ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              <Icon className="h-4 w-4" strokeWidth={active ? 2 : 1.5} aria-hidden="true" />
              <span>{item.label.split(' ')[0]}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
