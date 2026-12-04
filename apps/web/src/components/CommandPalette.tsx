import { useMemo, useState } from 'react';
import {
  FileCheck2,
  Flame,
  OctagonAlert,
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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (route: RoutePath) => void;
  onOpenKillSwitch: () => void;
  onResetDemo: () => void;
}) {
  const [query, setQuery] = useState('');

  const actions = useMemo<PaletteAction[]>(
    () => [
      {
        id: 'nav-command',
        label: 'Open Command Center & x402 Inspector',
        group: 'Navigate',
        hint: '/command',
        icon: Terminal,
        run: () => onNavigate('/command'),
      },
      {
        id: 'nav-onboarding',
        label: 'Open Onboarding & House Rules Wizard',
        group: 'Navigate',
        hint: '/onboarding',
        icon: Wand2,
        run: () => onNavigate('/onboarding'),
      },
      {
        id: 'nav-escrow',
        label: 'Open Commit-Reveal Escrow Vault',
        group: 'Navigate',
        hint: '/escrow',
        icon: Vault,
        run: () => onNavigate('/escrow'),
      },
      {
        id: 'nav-reputation',
        label: 'Open Sybil-Proof Reputation Ledger',
        group: 'Navigate',
        hint: '/reputation',
        icon: ShieldCheck,
        run: () => onNavigate('/reputation'),
      },
      {
        id: 'nav-red-team',
        label: 'Open Red-Team Scam-Blocker Arena',
        group: 'Navigate',
        hint: '/red-team',
        icon: Flame,
        run: () => onNavigate('/red-team'),
      },
      {
        id: 'nav-compliance',
        label: 'Open Article 12 Regulator Dossier Studio',
        group: 'Navigate',
        hint: '/compliance',
        icon: FileCheck2,
        run: () => onNavigate('/compliance'),
      },
      {
        id: 'act-kill',
        label: 'Trigger Emergency Swarm Kill Switch',
        group: 'Actions',
        hint: '⌘⇧K',
        icon: OctagonAlert,
        run: () => onOpenKillSwitch(),
      },
      {
        id: 'act-reset',
        label: 'Reset Demo Fixtures & Restore Swarm',
        group: 'Actions',
        hint: 'Restore seed data',
        icon: RefreshCw,
        run: () => onResetDemo(),
      },
    ],
    [onNavigate, onOpenKillSwitch, onResetDemo],
  );

  const filtered = actions.filter((a) =>
    `${a.label} ${a.hint} ${a.group}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Command Palette</DialogTitle>
          <DialogDescription>Jump to any workspace view or run an operator safeguard.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <Input
              autoFocus
              aria-label="Filter commands"
              className="pl-9"
              placeholder="Search routes or actions..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="max-h-72 space-y-1 overflow-y-auto">
            {filtered.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    setQuery('');
                    item.run();
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            {filtered.length === 0 && (
              <p className="py-6 text-center text-xs text-muted-foreground">No matching commands.</p>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
