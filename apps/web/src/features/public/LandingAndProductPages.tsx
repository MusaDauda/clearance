import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  Lock,
  Search,
  ShieldCheck,
  Terminal,
  Vault,
  Wallet,
} from 'lucide-react';
import { api, type PublicRoutePath, type RoutePath } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { MonoSplineChart } from '@/components/BrandMark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/field';
import { SegmentedControl } from '@/components/ui/feedback';

const PLAIN_STEPS = [
  {
    step: '01',
    title: 'Verify your company once',
    summary:
      'Connect your Concordium wallet and link your 20-character company LEI code. Every agent you run inherits verifiable corporate accountability without exposing personal employee data.',
    actionLabel: 'Try LEI Onboarding',
    target: '/onboarding' as RoutePath,
  },
  {
    step: '02',
    title: 'Give each agent a clear spending limit',
    summary:
      'Set automatic per-order and daily Euro caps for workers on Base or Solana. Small purchases clear automatically; larger orders pause and wait for your human approval.',
    actionLabel: 'Inspect Spend Rules',
    target: '/approvals' as RoutePath,
  },
  {
    step: '03',
    title: 'Verify the seller and lock funds in escrow',
    summary:
      'Before a single cent moves, Clearance checks that the website domain matches the seller on-chain badge. Payment locks in a safe-deposit vault and only releases when valid data arrives.',
    actionLabel: 'Open Escrow Vault',
    target: '/escrow' as RoutePath,
  },
  {
    step: '04',
    title: 'Export signed regulator receipts anytime',
    summary:
      'Every payment, human sign-off, blocked phishing attempt, and emergency freeze is recorded in a tamper-evident EU AI Act Article 12 audit dossier.',
    actionLabel: 'View Audit Dossier',
    target: '/compliance' as RoutePath,
  },
] as const;

export function LandingAndProductPages({
  route,
  onNavigate,
}: {
  route: PublicRoutePath;
  onNavigate: (next: RoutePath) => void;
}) {
  const consensusQuery = useQuery({
    queryKey: ['public', 'chain-consensus'],
    queryFn: () => api.chainConsensus(),
  });

  const [railTab, setRailTab] = useState<'firewall' | 'escrow' | 'web3id'>('firewall');
  const [lookupInput, setLookupInput] = useState('3GKDbmee6YMkugwU865iv3yQejHSVTuL3EeyjsZaiYA9AnBC2p');
  const [lookupMode, setLookupMode] = useState<'account' | 'tx'>('account');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupOutput, setLookupOutput] = useState<{
    ok: boolean;
    headline: string;
    detail: string;
    ccdscanUrl?: string;
  } | null>(null);

  async function handleLiveChainLookup(e: React.FormEvent) {
    e.preventDefault();
    const q = lookupInput.trim();
    if (!q) return;
    setLookupBusy(true);
    try {
      if (lookupMode === 'tx' || /^[0-9a-fA-F]{64}$/.test(q.replace(/^0x/, ''))) {
        const tx = await api.chainTx(q);
        setLookupOutput({
          ok: tx.foundOnChain,
          headline: tx.foundOnChain ? `On-chain status: ${tx.status.toUpperCase()}` : 'Transaction hash checked against Concordium Testnet',
          detail: tx.summary,
          ccdscanUrl: tx.ccdscanUrl,
        });
      } else {
        const acc = await api.chainAccount(q);
        const ccd = (Number(acc.availableMicroCcd) / 1_000_000).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 4,
        });
        setLookupOutput({
          ok: acc.validFormat,
          headline: acc.foundOnChain
            ? `Live Testnet Balance: ${ccd} CCD · Next Nonce #${acc.nextNonce}`
            : 'Valid Concordium Base58Check Account Address',
          detail:
            acc.note ??
            `Verified directly on ${consensusQuery.data?.grpcEndpoint ?? 'grpc.testnet.concordium.com:20000'} (${acc.credentialsCount} active credential).`,
          ccdscanUrl: acc.ccdscanUrl,
        });
      }
    } catch (err) {
      setLookupOutput({
        ok: false,
        headline: 'Address or hash validation failed',
        detail: err instanceof Error ? err.message : 'Enter a valid Concordium Base58 address or 64-hex transaction hash.',
      });
    } finally {
      setLookupBusy(false);
    }
  }

  if (route === '/product' || route === '/product/firewall' || route === '/product/gateway' || route === '/product/web3id' || route === '/enterprise') {
    return <ProductDetailSurface route={route} onNavigate={onNavigate} consensus={consensusQuery.data} />;
  }

  const consensus = consensusQuery.data;

  return (
    <div className="divide-y divide-border">
      {/* Live Concordium Protocol 10 Network Strip */}
      <div className="bg-secondary/70">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-3 px-4 py-2 text-xs sm:px-8">
          <div className="flex flex-wrap items-center gap-2.5">
            <Badge variant={consensus?.live ? 'success' : 'info'} className="font-mono-tabular">
              {consensus?.live ? 'LIVE CONCORDIUM PROTOCOL 10' : 'CONCORDIUM TESTNET STANDBY'}
            </Badge>
            <span className="text-muted-foreground">
              Finalized Block{' '}
              <span className="font-mono-tabular font-medium text-foreground">
                #{consensus ? consensus.lastFinalizedBlockHeight.toLocaleString() : '51,872,478'}
              </span>
            </span>
            {consensus?.lastFinalizedBlock && (
              <span className="hidden font-mono-tabular text-muted-foreground md:inline">
                ({shortHash(consensus.lastFinalizedBlock, 10, 8)})
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/status')}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground hover:underline"
          >
            Inspect live node & PLT tokens
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Editorial Hero */}
      <section className="mx-auto max-w-[1240px] px-4 py-16 sm:px-8 sm:py-24">
        <div className="grid items-start gap-12 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-[2px] border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
              <span>Identity-anchored clearinghouse for autonomous software agents</span>
            </div>
            <h1 className="font-serif-editorial text-4xl leading-[1.08] font-normal text-foreground sm:text-5xl lg:text-[54px]">
              Let software agents pay for APIs and compute without risking your treasury.
            </h1>
            <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
              Clearance sits between your AI or trading agents and external vendors. It verifies who every seller actually is, enforces automatic Euro spending caps, holds large orders for human sign-off, and locks payments in safe-deposit escrow until valid data is delivered.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button size="lg" onClick={() => onNavigate('/overview')}>
                Open Clearing Console
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button variant="outline" size="lg" onClick={() => onNavigate('/onboarding')}>
                Connect Concordium Wallet
              </Button>
              <Button variant="ghost" size="lg" onClick={() => onNavigate('/docs')}>
                Read Developer Docs
              </Button>
            </div>
            <div className="grid grid-cols-3 gap-4 border-t border-border pt-6 sm:max-w-xl">
              <div>
                <div className="font-serif-editorial text-2xl text-foreground">2.2s</div>
                <div className="text-xs text-muted-foreground">Single-block Concordium finality</div>
              </div>
              <div>
                <div className="font-serif-editorial text-2xl text-foreground">€0.00</div>
                <div className="text-xs text-muted-foreground">Agent gas fees via Protocol 10 sponsor</div>
              </div>
              <div>
                <div className="font-serif-editorial text-2xl text-foreground">O(1)</div>
                <div className="text-xs text-muted-foreground">One-click freeze across 2,000 agents</div>
              </div>
            </div>
          </div>

          {/* Live Clearing Preview Ledger Card */}
          <div className="lg:col-span-5">
            <Card className="overflow-hidden">
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Live Clearing Flow Preview</CardTitle>
                  <CardDescription>Real-time order guardrails in plain English</CardDescription>
                </div>
                <Badge variant="success">Protocol 10</Badge>
              </CardHeader>
              <CardPanel className="space-y-4">
                <div className="space-y-2 rounded-[2px] border border-border bg-secondary/50 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-foreground">Order #4091 · acme-data.io</span>
                    <Badge variant="success">Settled · €25.00</Badge>
                  </div>
                  <p className="text-muted-foreground">
                    Under €50.00 auto-limit. Seller domain verified, escrow locked, SHA-256 payload matched, funds released automatically.
                  </p>
                </div>

                <div className="space-y-2 rounded-[2px] border border-warning-border bg-warning p-3 text-xs text-warning-foreground">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Order #4102 · anthropic-compute.eu</span>
                    <Badge variant="warning">402 Hold · €500.00</Badge>
                  </div>
                  <p>
                    Above €50.00 auto-limit. Paused safely before moving funds; waiting for human principal co-sign.
                  </p>
                </div>

                <div className="space-y-2 rounded-[2px] border border-critical-border bg-critical-bg p-3 text-xs text-critical-fg">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Probe · acme-data-verify.io</span>
                    <Badge variant="destructive">Blocked · €0.00 Lost</Badge>
                  </div>
                  <p>
                    Lookalike phishing domain caught before payment. Cloned badge did not match website hostname.
                  </p>
                </div>

                <div className="pt-1">
                  <MonoSplineChart
                    ariaLabel="30-day cumulative cleared volume curve"
                    height={108}
                    values={[82, 96, 94, 118, 134, 148, 162, 189]}
                    labels={['W1', 'W2', 'W3', 'Now']}
                  />
                </div>
              </CardPanel>
            </Card>
          </div>
        </div>
      </section>

      {/* Plain-English 4-Step Guide */}
      <section className="bg-card">
        <div className="mx-auto max-w-[1240px] px-4 py-16 sm:px-8">
          <div className="max-w-2xl space-y-2 pb-10">
            <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
              How it works
            </div>
            <h2 className="font-serif-editorial text-3xl text-foreground">
              Four clear steps from agent request to audited settlement.
            </h2>
            <p className="text-sm text-muted-foreground">
              No opaque black boxes. Every participant can see who authorized an agent, why a payment cleared or paused, and where funds sit at every second.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {PLAIN_STEPS.map((item) => (
              <div
                key={item.step}
                className="flex flex-col justify-between gap-5 rounded-[2px] border border-border bg-background p-5"
              >
                <div className="space-y-3">
                  <span className="font-mono-tabular text-xs font-semibold text-muted-foreground">
                    STEP {item.step}
                  </span>
                  <h3 className="text-base font-semibold text-foreground">{item.title}</h3>
                  <p className="text-xs leading-relaxed text-muted-foreground">{item.summary}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full justify-between"
                  onClick={() => onNavigate(item.target)}
                >
                  {item.actionLabel}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Interactive Pillar Explorer + Live On-Chain Concordium Inspector */}
      <section className="mx-auto max-w-[1240px] px-4 py-16 sm:px-8">
        <div className="grid gap-10 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <div className="space-y-2">
              <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
                Core Safeguards
              </div>
              <h2 className="font-serif-editorial text-3xl text-foreground">
                Built for real treasury teams, not toy demos.
              </h2>
            </div>

            <SegmentedControl
              ariaLabel="Explore platform safeguards"
              value={railTab}
              onValueChange={setRailTab}
              items={[
                { value: 'firewall', label: '1. Spend Firewall & Freeze' },
                { value: 'escrow', label: '2. Safe-Deposit Escrow' },
                { value: 'web3id', label: '3. Zero-PII Compliance' },
              ]}
            />

            {railTab === 'firewall' && (
              <Card>
                <CardHeader>
                  <CardTitle>Cross-Chain Agent Delegation & O(1) Emergency Freeze</CardTitle>
                  <CardDescription>
                    Anchor Base (secp256k1) and Solana (Ed25519) worker keys to one Concordium corporate account via CIS-8.
                  </CardDescription>
                </CardHeader>
                <CardPanel className="space-y-4 text-xs">
                  <p className="leading-relaxed text-muted-foreground">
                    If a sub-agent is prompt-injected or behaves abnormally, your operator clicks Emergency Freeze once. Clearance increments your on-chain swarm epoch in a single Concordium block, invalidating up to 2,000 delegated worker keys simultaneously.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => onNavigate('/product/firewall')}>
                      Explore Firewall Architecture
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onNavigate('/command')}>
                      Open Live Command Center
                    </Button>
                  </div>
                </CardPanel>
              </Card>
            )}

            {railTab === 'escrow' && (
              <Card>
                <CardHeader>
                  <CardTitle>Domain-Bound x402 Gateway & Commit-Reveal Vault</CardTitle>
                  <CardDescription>
                    Eliminate phishing twins and empty API responses with deterministic SHA-256 settlement.
                  </CardDescription>
                </CardHeader>
                <CardPanel className="space-y-4 text-xs">
                  <p className="leading-relaxed text-muted-foreground">
                    Funds lock in the Concordium <code className="font-mono-tabular">clearance_escrow</code> contract under a strict SLA timer. If the vendor fails to reveal a payload matching the committed SHA-256 digest and schema before the timer expires, 100% of the principal returns to your treasury.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => onNavigate('/product/gateway')}>
                      Explore x402 Gateway
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onNavigate('/escrow')}>
                      Inspect Escrow Vault
                    </Button>
                  </div>
                </CardPanel>
              </Card>
            )}

            {railTab === 'web3id' && (
              <Card>
                <CardHeader>
                  <CardTitle>Zero-PII Eligibility & EU AI Act Article 12 Dossiers</CardTitle>
                  <CardDescription>
                    Prove 18+ age and UK/EU jurisdiction eligibility mathematically without storing passports or names.
                  </CardDescription>
                </CardHeader>
                <CardPanel className="space-y-4 text-xs">
                  <p className="leading-relaxed text-muted-foreground">
                    Satisfy UK Online Safety Act age-assurance rules and EU AI Act Article 12 logging mandates at the same time. Regulators receive an offline-verifiable RFC 8785 + Ed25519 signed bundle, while raw personal identity remains protected behind Concordium Privacy Guardians.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => onNavigate('/product/web3id')}>
                      Explore Web3ID & Compliance
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onNavigate('/trust')}>
                      Visit Security Trust Center
                    </Button>
                  </div>
                </CardPanel>
              </Card>
            )}
          </div>

          {/* Real Live Concordium Blockchain Lookup Widget */}
          <div className="lg:col-span-5">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle>Verify Live on Concordium Node</CardTitle>
                  <Badge variant="outline" className="font-mono-tabular">gRPC TLS :20000</Badge>
                </div>
                <CardDescription>
                  Query any real Concordium Testnet account or 64-hex transaction hash directly against{' '}
                  <span className="font-mono-tabular">grpc.testnet.concordium.com</span>.
                </CardDescription>
              </CardHeader>
              <CardPanel className="space-y-4">
                <SegmentedControl
                  ariaLabel="Concordium lookup type"
                  value={lookupMode}
                  onValueChange={setLookupMode}
                  items={[
                    { value: 'account', label: 'Account Address' },
                    { value: 'tx', label: 'Transaction Hash' },
                  ]}
                />
                <form onSubmit={handleLiveChainLookup} className="flex gap-2">
                  <Input
                    value={lookupInput}
                    onChange={(e) => setLookupInput(e.target.value)}
                    aria-label="Concordium address or transaction hash"
                    placeholder={
                      lookupMode === 'account'
                        ? 'Paste Concordium Base58 account address...'
                        : 'Paste 64-character hex transaction hash...'
                    }
                    className="font-mono-tabular text-xs"
                  />
                  <Button type="submit" size="md" loading={lookupBusy}>
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    Query
                  </Button>
                </form>

                {lookupOutput && (
                  <div className="space-y-1.5 rounded-[2px] border border-border bg-secondary/60 p-3 text-xs">
                    <div className="font-semibold text-foreground">{lookupOutput.headline}</div>
                    <p className="text-muted-foreground">{lookupOutput.detail}</p>
                    {lookupOutput.ccdscanUrl && (
                      <a
                        href={lookupOutput.ccdscanUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-foreground underline"
                      >
                        Open on CCDScan Explorer
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                )}

                {consensus && consensus.pltTokens.length > 0 && (
                  <div className="space-y-1.5 border-t border-border pt-3 text-xs">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      Active Protocol 10 Tokens Discovered on Testnet
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {consensus.pltTokens.map((tok) => (
                        <Badge key={tok} variant="secondary" className="font-mono-tabular">
                          {tok}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </CardPanel>
            </Card>
          </div>
        </div>
      </section>

      {/* Customer Proof & Bottom CTA */}
      <section className="bg-card">
        <div className="mx-auto flex max-w-[1240px] flex-col items-start justify-between gap-8 px-4 py-14 sm:px-8 lg:flex-row lg:items-center">
          <div className="max-w-2xl space-y-2">
            <Badge variant="outline">Institutional Case Study · Nordic Clearing AB</Badge>
            <h2 className="font-serif-editorial text-2xl text-foreground sm:text-3xl">
              &ldquo;We delegated 48 autonomous data-buying agents across Base and Solana with zero unauthorized spend and one-click EU AI Act dossiers.&rdquo;
            </h2>
            <p className="text-xs text-muted-foreground">
              Read how Nordic Clearing AB replaced shared API card numbers with identity-anchored x402 escrow.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" onClick={() => onNavigate('/customers/nordic-clearing')}>
              Read Case Study
            </Button>
            <Button onClick={() => onNavigate('/pricing')}>
              View Pricing & Fee Estimator
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

function ProductDetailSurface({
  route,
  onNavigate,
  consensus,
}: {
  route: PublicRoutePath;
  onNavigate: (next: RoutePath) => void;
  consensus?: { live: boolean; lastFinalizedBlockHeight: number; grpcEndpoint: string };
}) {
  const catalog: Record<
    string,
    {
      eyebrow: string;
      title: string;
      subtitle: string;
      consoleTarget: RoutePath;
      consoleCta: string;
      highlights: Array<{ title: string; body: string; code: string }>;
    }
  > = {
    '/product': {
      eyebrow: 'Platform Architecture',
      title: 'One clearing layer for corporate identity, agent spend rules, and safe-deposit settlement.',
      subtitle:
        'Clearance connects cross-chain worker agents on Base and Solana to regulated Euro settlement on Concordium Protocol 10.',
      consoleTarget: '/overview',
      consoleCta: 'Open Executive Overview',
      highlights: [
        {
          title: 'CIS-8 & CIS-8004 Identity Binding',
          body: 'Every external EVM or Solana agent key is signed and anchored to a verified ISO 17442 Corporate LEI principal.',
          code: 'Contract <12801, 0> · <12802, 0>',
        },
        {
          title: 'Pre-Payment Domain & ZK Firewall',
          body: 'Origin manifests and Web3ID 18+ jurisdiction predicates run before a single cent is locked.',
          code: '/.well-known/concordium-domain.json',
        },
        {
          title: 'Dual-Rail Euro Settlement',
          body: 'Choose commit-reveal CIS-2 tEURQ escrow for untrusted APIs or direct Protocol-Level Token transfers for trusted partners.',
          code: formatEurMinor(10_000_000_000) + ' Treasury Pool',
        },
      ],
    },
    '/product/firewall': {
      eyebrow: 'Agent Firewall & CIS-8 Kill Switch',
      title: 'Stop prompt-injected overspend and freeze 2,000 agents in one block.',
      subtitle:
        'Enforce hard per-order caps, merchant category allowlists, and an O(1) epoch kill switch backed by smart contract state.',
      consoleTarget: '/command',
      consoleCta: 'Launch Command Center',
      highlights: [
        {
          title: 'Cross-Chain Key Ownership Proofs',
          body: 'Verify compressed secp256k1 (Base) and Ed25519 (Solana) signatures against canonical CIS-8 payloads.',
          code: 'CIS-8/v1/canonical',
        },
        {
          title: 'HTTP 402 Human Principal Escalation',
          body: 'Orders exceeding your automatic threshold pause cleanly and alert a human signer with zero gas fees.',
          code: 'approve_high_value_order',
        },
        {
          title: 'O(1) Global Swarm Freeze',
          body: 'Incrementing the principal swarm epoch invalidates every active worker session across every chain immediately.',
          code: 'revoke_all_swarm · 2.2s BFT',
        },
      ],
    },
    '/product/gateway': {
      eyebrow: 'Domain-Bound x402 Gateway & Escrow',
      title: 'Pay external APIs only when authentic, schema-valid data arrives.',
      subtitle:
        'Eliminate lookalike phishing domains and garbage API responses using Ed25519 origin binding and SHA-256 commit-reveal escrow.',
      consoleTarget: '/gateway',
      consoleCta: 'Inspect x402 Gateway',
      highlights: [
        {
          title: 'Strict Origin-to-Badge Verification',
          body: 'Blocks cloned agent cards hosted on lookalike domains before generating any proof or locking treasury funds.',
          code: 'HTTP 403 DOMAIN_IDENTITY_MISMATCH',
        },
        {
          title: 'Commit-Reveal Safe-Deposit Lock',
          body: 'Funds remain in smart contract custody until the seller reveals a payload matching the committed SHA-256 hash.',
          code: 'clearance_escrow.reveal_delivery',
        },
        {
          title: 'Automated SLA Timeout Refunds',
          body: 'If a vendor misses the SLA deadline, SlaWatcher reaps the expired lock and returns 100% of funds to the buyer.',
          code: 'claim_timeout_refund',
        },
      ],
    },
    '/product/web3id': {
      eyebrow: 'Web3ID Zero-PII & Article 12 Compliance',
      title: 'Prove age and jurisdiction eligibility without collecting personal data.',
      subtitle:
        'Meet UK Online Safety Act and EU AI Act Article 12 requirements with standing zero-knowledge session receipts and signed dossiers.',
      consoleTarget: '/compliance',
      consoleCta: 'Open Article 12 Dossier',
      highlights: [
        {
          title: '15-Block Freshness Challenge',
          body: 'Every Web3ID proof is pinned to a recent Concordium block hash so stale or replayed credentials fail closed.',
          code: 'HTTP 401 ZK_PROOF_STALE_OR_REPLAYED',
        },
        {
          title: 'Two-Tier Sybil-Resistant Reputation',
          body: 'Collapses 2,000 sub-agents and sibling wallet accounts to one human rating weight using zeroized HMAC nullifiers.',
          code: 'Buffer.fill(0) PII wipe',
        },
        {
          title: 'Offline-Verifiable Regulator Export',
          body: 'Export canonical RFC 8785 JSON and PDF dossiers signed with Ed25519 plus judicial Privacy Guardian metadata.',
          code: 'CLEARANCE-EU-AI-ACT-ART12-V1',
        },
      ],
    },
    '/enterprise': {
      eyebrow: 'Institutional Treasury & Governance',
      title: 'Multi-entity clearing, SAML hardware controls, and custodian auto-sweeps.',
      subtitle:
        'Operate autonomous procurement desks under the same dual-control governance expected by regulated European financial institutions.',
      consoleTarget: '/treasury',
      consoleCta: 'Open Institutional Treasury',
      highlights: [
        {
          title: 'Virtual Spend Instruments',
          body: 'Allocate dedicated monthly Euro budgets per trading desk or compute cluster with instant freeze controls.',
          code: 'EURQ PLT + tEURQ CIS-2',
        },
        {
          title: 'SAML 2.0, SCIM & Hardware Passkeys',
          body: 'Require YubiKey or Passkey hardware co-signatures for high-value HTTP 402 order approvals and policy changes.',
          code: '4 RBAC Operator Roles',
        },
        {
          title: 'Protocol 10 Gas Sponsorship',
          body: 'Agents and treasury reviewers never hold volatile gas tokens; sponsored relayers pay CCD execution fees under strict quotas.',
          code: `${consensus ? consensus.lastFinalizedBlockHeight.toLocaleString() : '51,872,478'} Head Block`,
        },
      ],
    },
  };

  const meta = catalog[route] ?? catalog['/product']!;

  const subNav: ReadonlyArray<{ label: string; path: PublicRoutePath }> = [
    { label: 'Overview', path: '/product' },
    { label: 'Firewall & CIS-8', path: '/product/firewall' },
    { label: 'x402 & Escrow', path: '/product/gateway' },
    { label: 'Web3ID & Compliance', path: '/product/web3id' },
    { label: 'Enterprise Treasury', path: '/enterprise' },
  ];

  return (
    <div className="mx-auto max-w-[1240px] space-y-12 px-4 py-12 sm:px-8 sm:py-16">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-4">
        {subNav.map((tab) => (
          <Button
            key={tab.path}
            variant={route === tab.path ? 'default' : 'outline'}
            size="sm"
            onClick={() => onNavigate(tab.path)}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      <div className="max-w-3xl space-y-4">
        <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
          {meta.eyebrow}
        </div>
        <h1 className="font-serif-editorial text-4xl leading-tight text-foreground sm:text-5xl">
          {meta.title}
        </h1>
        <p className="text-base leading-relaxed text-muted-foreground">{meta.subtitle}</p>
        <div className="flex flex-wrap gap-3 pt-2">
          <Button size="lg" onClick={() => onNavigate(meta.consoleTarget)}>
            {meta.consoleCta}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="outline" size="lg" onClick={() => onNavigate('/contact')}>
            Talk to Institutional Sales
          </Button>
        </div>
      </div>

      <div className="grid gap-5 md:grid-cols-3">
        {meta.highlights.map((h) => (
          <Card key={h.title} className="flex flex-col justify-between">
            <CardHeader>
              <CardTitle>{h.title}</CardTitle>
            </CardHeader>
            <CardPanel className="space-y-4">
              <p className="text-xs leading-relaxed text-muted-foreground">{h.body}</p>
              <div className="rounded-[2px] border border-border bg-secondary px-2.5 py-1.5 font-mono-tabular text-[11px] text-foreground">
                {h.code}
              </div>
            </CardPanel>
          </Card>
        ))}
      </div>

      <Card>
        <CardPanel className="flex flex-wrap items-center justify-between gap-4 py-5">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-5 w-5 text-success-foreground" aria-hidden="true" />
            <div className="text-xs">
              <div className="font-semibold text-foreground">Try every capability live in the console</div>
              <div className="text-muted-foreground">
                Connect your Concordium Browser Wallet or use the pre-seeded corporate LEI account to test real workflows.
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => onNavigate('/docs')}>
              <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
              API Reference
            </Button>
            <Button size="sm" onClick={() => onNavigate('/onboarding')}>
              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
              Start Onboarding
            </Button>
          </div>
        </CardPanel>
      </Card>
    </div>
  );
}
