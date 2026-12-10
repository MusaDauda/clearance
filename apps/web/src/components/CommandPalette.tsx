import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckSquare,
  Code2,
  Coins,
  FileCheck2,
  Flame,
  Globe,
  LayoutGrid,
  OctagonAlert,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Terminal,
  Vault,
  Wallet,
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
  readonly group: 'Console' | 'Company' | 'Actions';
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
  onResetDemo?: () => void;
  onQuickFaucet?: () => void;
  onQuickDelegate?: () => void;
}) {
  const [query, setQuery] = useState('');

  const actions = useMemo<PaletteAction[]>(() => {
    const items: PaletteAction[] = [
      { id: 'nav-overview', label: 'Executive Overview', group: 'Console', hint: '/overview', icon: LayoutGrid, run: () => onNavigate('/overview') },
      { id: 'nav-treasury', label: 'Multi-Currency Treasury & Spend Instruments', group: 'Console', hint: '/treasury', icon: Wallet, run: () => onNavigate('/treasury') },
      { id: 'nav-command', label: 'Swarm Command Center & CIS-8 Delegation', group: 'Console', hint: '/command', icon: Terminal, run: () => onNavigate('/command') },
      { id: 'nav-approvals', label: '402 Approvals Inbox & Spend Rules', group: 'Console', hint: '/approvals', icon: CheckSquare, run: () => onNavigate('/approvals') },
      { id: 'nav-gateway', label: 'x402 Gateway & Verified Merchants', group: 'Console', hint: '/gateway', icon: ArrowLeftRight, run: () => onNavigate('/gateway') },
      { id: 'nav-escrow', label: 'Commit-Reveal Escrow Vault', group: 'Console', hint: '/escrow', icon: Vault, run: () => onNavigate('/escrow') },
      { id: 'nav-reputation', label: 'Sybil-Proof Reputation Ledger', group: 'Console', hint: '/reputation', icon: ShieldCheck, run: () => onNavigate('/reputation') },
      { id: 'nav-red-team', label: 'Red-Team Firewall Arena', group: 'Console', hint: '/red-team', icon: Flame, run: () => onNavigate('/red-team') },
      { id: 'nav-developers', label: 'Developer Workbench, Gas Sponsor & Keys', group: 'Console', hint: '/developers', icon: Code2, run: () => onNavigate('/developers') },
      { id: 'nav-compliance', label: 'Article 12 Regulator Dossier', group: 'Console', hint: '/compliance', icon: FileCheck2, run: () => onNavigate('/compliance') },
      { id: 'nav-onboarding', label: 'Corporate LEI Onboarding & Faucet', group: 'Console', hint: '/onboarding', icon: Wand2, run: () => onNavigate('/onboarding') },
      { id: 'nav-settings', label: 'Organization, RBAC & Billing', group: 'Console', hint: '/settings', icon: Settings, run: () => onNavigate('/settings') },
      { id: 'pub-home', label: 'Company Home & Clearing Architecture', group: 'Company', hint: '/', icon: Globe, run: () => onNavigate('/') },
      { id: 'pub-pricing', label: 'Pricing & Clearing Fee Estimator', group: 'Company', hint: '/pricing', icon: Globe, run: () => onNavigate('/pricing') },
      { id: 'pub-docs', label: 'Developer Docs & .well-known Validator', group: 'Company', hint: '/docs', icon: Code2, run: () => onNavigate('/docs') },
      { id: 'pub-trust', label: 'Security Trust Center & Wasm Audits', group: 'Company', hint: '/trust', icon: ShieldCheck, run: () => onNavigate('/trust') },
      { id: 'pub-status', label: 'Live System Status', group: 'Company', hint: '/status', icon: Globe, run: () => onNavigate('/status') },
      { id: 'pub-support', label: 'Institutional Support & SLA Desk', group: 'Company', hint: '/support', icon: Globe, run: () => onNavigate('/support') },
      { id: 'pub-terms', label: 'Terms, Zero-PII Privacy & Legal Policies', group: 'Company', hint: '/legal/terms', icon: FileCheck2, run: () => onNavigate('/legal/terms') },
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
    items.push({
      id: 'act-kill',
      label: 'Trigger Emergency Swarm Kill Switch',
      group: 'Actions',
      hint: 'Cmd+Shift+K',
      icon: OctagonAlert,
      run: onOpenKillSwitch,
    });
    if (onResetDemo) {
      items.push({
        id: 'act-reset',
        label: 'Reset Demo Fixtures & Restore Swarm',
        group: 'Actions',
        hint: 'Seed state',
        icon: RefreshCw,
        run: onResetDemo,
      });
    }
    return items;
  }, [onNavigate, onOpenKillSwitch, onResetDemo, onQuickFaucet, onQuickDelegate]);

  const filtered = actions.filter((a) =>
    `${a.label} ${a.hint} ${a.group}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const groups: ReadonlyArray<PaletteAction['group']> = ['Console', 'Company', 'Actions'];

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
          <DialogDescription>Jump to any console module, public document, or operator control.</DialogDescription>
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
              placeholder="Search workspaces, docs, policies, or actions..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="max-h-80 space-y-3 overflow-y-auto">
            {groups.map((grp) => {
              const items = filtered.filter((i) => i.group === grp);
              if (items.length === 0) return null;
              return (
                <div key={grp} className="space-y-0.5">
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {grp}
                  </div>
                  {items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => runItem(item)}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-[2px] px-2.5 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
