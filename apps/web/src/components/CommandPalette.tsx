import { useMemo, useState } from 'react';
import {
  Coins,
  FileCheck2,
  Flame,
  OctagonAlert,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Vault,
  Wand2,
} from 'lucide-react';
import type { RoutePath } from '@/lib/api';
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/field';

interface PaletteAction {
  readonly id: string;
  readonly label: string;
  readonly group: 'Navigate' | 'Actions';
  readonly hint: string;
  readonly icon: typeof Terminal;
  readonly run: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  onNavigate,
  onOpenKillSwitch,
  onResetDemo,
  onQuickFaucet,
  onQuickDelegate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (route: RoutePath) => void;
  onOpenKillSwitch: () => void;
  onResetDemo: () => void;
  onQuickFaucet?: () => void;
  onQuickDelegate?: () => void;
}) {
  const [query, setQuery] = useState('');

  const actions = useMemo<PaletteAction[]>(() => {
    const items: PaletteAction[] = [
      {
        id: 'nav-command',
        label: 'Command Center & x402 Inspector',
        group: 'Navigate',
        hint: '/command',
        icon: Terminal,
        run: () => onNavigate('/command'),
      },
      {
        id: 'nav-onboarding',
        label: 'Onboarding & House Rules',
        group: 'Navigate',
        hint: '/onboarding',
        icon: Wand2,
        run: () => onNavigate('/onboarding'),
      },
      {
        id: 'nav-escrow',
        label: 'Commit-Reveal Escrow Vault',
        group: 'Navigate',
        hint: '/escrow',
        icon: Vault,
        run: () => onNavigate('/escrow'),
      },
      {
        id: 'nav-reputation',
        label: 'Sybil-Proof Reputation Ledger',
        group: 'Navigate',
        hint: '/reputation',
        icon: ShieldCheck,
        run: () => onNavigate('/reputation'),
      },
      {
        id: 'nav-red-team',
        label: 'Red-Team Firewall Arena',
        group: 'Navigate',
        hint: '/red-team',
        icon: Flame,
        run: () => onNavigate('/red-team'),
      },
      {
        id: 'nav-compliance',
        label: 'Article 12 Regulator Dossier',
        group: 'Navigate',
        hint: '/compliance',
        icon: FileCheck2,
        run: () => onNavigate('/compliance'),
      },
    ];

    if (onQuickDelegate) {
      items.push({
        id: 'act-delegate',
        label: 'Delegate New Cross-Chain Sub-Agent',
        group: 'Actions',
        hint: 'Base / Solana',
        icon: Plus,
        run: onQuickDelegate,
      });
    }
    if (onQuickFaucet) {
      items.push({
        id: 'act-faucet',
        label: 'Mint 10,000.00 tEURQ (Sponsored Faucet)',
        group: 'Actions',
        hint: '€0.00 gas',
        icon: Coins,
        run: onQuickFaucet,
      });
    }
    items.push(
      {
        id: 'act-kill',
        label: 'Trigger Emergency Swarm Kill Switch',
        group: 'Actions',
        hint: '⌘⇧K',
        icon: OctagonAlert,
        run: onOpenKillSwitch,
      },
      {
        id: 'act-reset',
        label: 'Reset Demo Fixtures & Restore Swarm',
        group: 'Actions',
        hint: 'Seed state',
        icon: RefreshCw,
        run: onResetDemo,
      },
    );
    return items;
  }, [onNavigate, onOpenKillSwitch, onResetDemo, onQuickFaucet, onQuickDelegate]);

  const filtered = actions.filter((a) =>
    `${a.label} ${a.hint} ${a.group}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const navItems = filtered.filter((i) => i.group === 'Navigate');
  const actionItems = filtered.filter((i) => i.group === 'Actions');

  function runItem(item: PaletteAction) {
    onOpenChange(false);
    setQuery('');
    item.run();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-instant="true" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Command Palette</DialogTitle>
          <DialogDescription>Jump to any workspace view or run an operator control.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              autoFocus
              aria-label="Filter commands"
              className="pl-9"
              placeholder="Search routes, agents, or actions..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="max-h-72 space-y-3 overflow-y-auto">
            {navItems.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Workspace
                </div>
                {navItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => runItem(item)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex items-center gap-2.5 font-medium text-foreground">
                        <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        {item.label}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-muted-foreground">
                        {item.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {actionItems.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Operator Actions
                </div>
                {actionItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => runItem(item)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex items-center gap-2.5 font-medium text-foreground">
                        <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        {item.label}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-muted-foreground">
                        {item.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {filtered.length === 0 && (
              <p className="py-6 text-center text-xs text-muted-foreground">No matching commands.</p>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
