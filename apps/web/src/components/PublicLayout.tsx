import * as React from 'react';
import { Moon, Search, Sun } from 'lucide-react';
import type { RoutePath } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BrandMark } from '@/components/BrandMark';
import { Button } from '@/components/ui/button';

const HEADER_LINKS: ReadonlyArray<{ label: string; path: RoutePath; matchPrefix?: string }> = [
  { label: 'Product', path: '/product', matchPrefix: '/product' },
  { label: 'Enterprise', path: '/enterprise' },
  { label: 'Pricing', path: '/pricing' },
  { label: 'Developers', path: '/docs' },
  { label: 'Trust', path: '/trust' },
  { label: 'Support', path: '/support' },
];

const FOOTER_COLUMNS: ReadonlyArray<{
  heading: string;
  links: ReadonlyArray<{ label: string; path: RoutePath }>;
}> = [
  {
    heading: 'Platform',
    links: [
      { label: 'Architecture Overview', path: '/product' },
      { label: 'Agent Firewall & CIS-8', path: '/product/firewall' },
      { label: 'x402 Clearing Gateway', path: '/product/gateway' },
      { label: 'Web3ID Zero-PII Router', path: '/product/web3id' },
      { label: 'Enterprise Treasury', path: '/enterprise' },
    ],
  },
  {
    heading: 'Console',
    links: [
      { label: 'Executive Overview', path: '/overview' },
      { label: 'Multi-Currency Treasury', path: '/treasury' },
      { label: 'Swarm Command Center', path: '/command' },
      { label: '402 Co-Sign Inbox', path: '/approvals' },
      { label: 'Safe-Deposit Escrow', path: '/escrow' },
    ],
  },
  {
    heading: 'Developers',
    links: [
      { label: 'Documentation & SDK', path: '/docs' },
      { label: '.well-known Validator', path: '/docs' },
      { label: 'Protocol 10 Gas Sponsor', path: '/developers' },
      { label: 'Red-Team Firewall Arena', path: '/red-team' },
      { label: 'System Status', path: '/status' },
    ],
  },
  {
    heading: 'Company',
    links: [
      { label: 'Pricing & Estimator', path: '/pricing' },
      { label: 'Nordic Clearing Study', path: '/customers/nordic-clearing' },
      { label: 'Security Trust Center', path: '/trust' },
      { label: 'About & Changelog', path: '/company' },
      { label: 'Institutional Sales', path: '/contact' },
    ],
  },
  {
    heading: 'Legal & Regulatory',
    links: [
      { label: 'Terms of Service', path: '/legal/terms' },
      { label: 'Zero-PII Privacy Policy', path: '/legal/privacy' },
      { label: 'Data Processing Addendum', path: '/legal/dpa' },
      { label: 'EU AI Act Art. 12 Notice', path: '/legal/compliance' },
      { label: 'Service Level Agreement', path: '/legal/sla' },
      { label: 'Acceptable Use Policy', path: '/legal/aup' },
    ],
  },
];

export function PublicLayout({
  route,
  onNavigate,
  theme,
  onToggleTheme,
  onOpenPalette,
  children,
}: {
  route: RoutePath;
  onNavigate: (next: RoutePath) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenPalette: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <a
        href="#public-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-[2px] focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-primary-foreground"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1240px] items-center justify-between gap-4 px-4 sm:px-8">
          <div className="flex items-center gap-8">
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <BrandMark />
            </button>

            <nav aria-label="Primary site navigation" className="hidden items-center gap-1 md:flex">
              {HEADER_LINKS.map((item) => {
                const active =
                  route === item.path ||
                  (item.matchPrefix !== undefined && route.startsWith(item.matchPrefix));
                return (
                  <button
                    key={item.path}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onNavigate(item.path)}
                    className={cn(
                      'cursor-pointer rounded-[2px] px-2.5 py-1.5 text-[13px] font-medium',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-secondary text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={onOpenPalette}
              aria-label="Open quick navigation"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>

            <Button
              variant="outline"
              size="icon"
              onClick={onToggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigate('/signin')}
              className="hidden sm:inline-flex"
            >
              Sign in
            </Button>

            <Button variant="default" size="sm" onClick={() => onNavigate('/overview')}>
              Open Console
            </Button>
          </div>
        </div>

        <nav
          aria-label="Mobile site navigation"
          className="flex items-center gap-1 overflow-x-auto border-t border-border px-4 py-1.5 md:hidden"
        >
          {HEADER_LINKS.map((item) => {
            const active =
              route === item.path ||
              (item.matchPrefix !== undefined && route.startsWith(item.matchPrefix));
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => onNavigate(item.path)}
                className={cn(
                  'shrink-0 cursor-pointer rounded-[2px] px-2.5 py-1 text-xs font-medium',
                  active ? 'bg-secondary text-foreground' : 'text-muted-foreground',
                )}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main id="public-main" className="flex-1">
        {children}
      </main>

      <footer className="border-t border-border bg-card">
        <div className="mx-auto max-w-[1240px] px-4 py-14 sm:px-8">
          <div className="grid gap-10 pb-12 sm:grid-cols-2 lg:grid-cols-6">
            <div className="space-y-3 lg:col-span-1">
              <BrandMark />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Identity-anchored clearing, spend firewall, and commit-reveal settlement on Concordium Protocol 10.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/status')}
                className="inline-flex cursor-pointer items-center gap-2 rounded-[2px] border border-border bg-secondary px-2.5 py-1 font-mono-tabular text-[11px] text-foreground hover:bg-accent"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-success-foreground" aria-hidden="true" />
                Protocol 10 · Operational
              </button>
            </div>

            {FOOTER_COLUMNS.map((col) => (
              <div key={col.heading} className="space-y-3">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-foreground">
                  {col.heading}
                </h2>
                <ul className="space-y-2">
                  {col.links.map((lnk) => (
                    <li key={`${col.heading}-${lnk.label}`}>
                      <button
                        type="button"
                        onClick={() => onNavigate(lnk.path)}
                        className="cursor-pointer text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {lnk.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-6 text-[11px] text-muted-foreground">
            <span>Clearance Clearinghouse Ltd · ISO 17442 LEI Verified Infrastructure</span>
            <span className="font-mono-tabular">
              EU AI Act Art. 12 · UK Online Safety Act · CIS-8 / CIS-8004
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
