import { useState } from 'react';
import { ArrowRight, Check, CheckCircle2 } from 'lucide-react';
import { api, type PublicRoutePath, type RoutePath } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardFooter, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Field, FieldDescription, FieldLabel, Input, Slider } from '@/components/ui/field';

export function PricingCompanyAndContactPages({
  route,
  onNavigate,
}: {
  route: PublicRoutePath;
  onNavigate: (next: RoutePath) => void;
}) {
  if (route === '/customers/nordic-clearing') {
    return <NordicCaseStudyPage onNavigate={onNavigate} />;
  }
  if (route === '/company') {
    return <CompanyAboutPage onNavigate={onNavigate} />;
  }
  if (route === '/contact') {
    return <InstitutionalContactPage onNavigate={onNavigate} />;
  }
  return <PricingPage onNavigate={onNavigate} />;
}

function PricingPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  const [monthlyVolumeEur, setMonthlyVolumeEur] = useState(250_000);
  const [monthlyOrders, setMonthlyOrders] = useState(8_000);

  const clearingFeeEur = Math.round(monthlyVolumeEur * 0.0008);
  const sponsoredGasSavedEur = Math.round(monthlyOrders * 0.035);
  const totalDeskEur = 950 + clearingFeeEur;

  const tiers = [
    {
      name: 'Developer Sandbox',
      price: '€0',
      cadence: 'forever on Concordium Testnet',
      summary: 'Full protocol access for building and testing autonomous agent checkouts and .well-known manifests.',
      features: [
        'Up to 25 delegated Base & Solana sub-agents',
        'Testnet tEURQ faucet & Protocol 10 gas sponsorship',
        'Interactive .well-known manifest & red-team suite',
        'Signed EU AI Act Article 12 JSON & PDF export',
      ],
      cta: 'Start Free on Testnet',
      target: '/onboarding' as RoutePath,
      featured: false,
    },
    {
      name: 'Clearing Desk',
      price: '€950',
      cadence: 'per month + 8 bps cleared volume',
      summary: 'Production clearinghouse for regulated trading, data procurement, and AI engineering teams.',
      features: [
        'Up to 2,000 sub-agents with O(1) emergency freeze',
        '50,000 sponsored Protocol 10 transactions / month',
        'Multi-currency EURQ PLT & tEURQ safe-deposit escrow',
        'SAML 2.0 SSO, YubiKey co-sign & 10-year dossier archive',
      ],
      cta: 'Open Clearing Console',
      target: '/overview' as RoutePath,
      featured: true,
    },
    {
      name: 'Enterprise Clearinghouse',
      price: 'Custom',
      cadence: 'volume tiered down to 2 bps',
      summary: 'Dedicated sponsor relayers, multi-LEI subsidiary isolation, and custom custodian auto-sweeps.',
      features: [
        'Unlimited sub-agent fleets & dedicated gRPC nodes',
        'Custom SEPA Instant & EURQ custodian sweep rules',
        '15-minute P1 engineering SLA & dedicated audit support',
        'On-premise PostgreSQL RLS mirror & SIEM webhooks',
      ],
      cta: 'Contact Institutional Sales',
      target: '/contact' as RoutePath,
      featured: false,
    },
  ];

  return (
    <div className="mx-auto max-w-[1240px] space-y-14 px-4 py-14 sm:px-8">
      <div className="max-w-2xl space-y-3">
        <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
          Transparent Institutional Pricing
        </div>
        <h1 className="font-serif-editorial text-4xl text-foreground sm:text-5xl">
          Predictable clearing fees. Zero agent gas management.
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          You never buy or distribute gas tokens to individual worker agents. Clearance sponsors Concordium Protocol 10 execution fees directly and bills one clean Euro invoice.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        {tiers.map((tier) => (
          <Card
            key={tier.name}
            className={tier.featured ? 'border-foreground flex flex-col justify-between' : 'flex flex-col justify-between'}
          >
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle>{tier.name}</CardTitle>
                {tier.featured && <Badge variant="default">Most Adopted</Badge>}
              </div>
              <div className="pt-2">
                <span className="font-serif-editorial text-3xl text-foreground">{tier.price}</span>
                <span className="ml-2 text-xs text-muted-foreground">{tier.cadence}</span>
              </div>
              <CardDescription className="pt-1">{tier.summary}</CardDescription>
            </CardHeader>
            <CardPanel className="space-y-2.5">
              {tier.features.map((feat) => (
                <div key={feat} className="flex items-start gap-2 text-xs text-foreground">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
                  <span>{feat}</span>
                </div>
              ))}
            </CardPanel>
            <CardFooter>
              <Button
                variant={tier.featured ? 'default' : 'outline'}
                className="w-full"
                onClick={() => onNavigate(tier.target)}
              >
                {tier.cta}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </CardFooter>
          </Card>
        ))}
      </div>

      {/* Interactive Fee & Sponsored Gas Estimator */}
      <Card>
        <CardHeader>
          <CardTitle>Interactive Monthly Clearing Fee Estimator</CardTitle>
          <CardDescription>
            Estimate your Clearing Desk monthly statement and sponsored Protocol 10 gas savings.
          </CardDescription>
        </CardHeader>
        <CardPanel className="grid gap-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <Field>
              <div className="flex items-center justify-between">
                <FieldLabel>Monthly Settled Agent Volume (EUR)</FieldLabel>
                <span className="font-mono-tabular text-sm font-semibold">
                  €{monthlyVolumeEur.toLocaleString('en-US')}
                </span>
              </div>
              <Slider
                ariaLabel="Monthly settled agent volume in Euros"
                value={monthlyVolumeEur}
                min={10_000}
                max={2_000_000}
                step={10_000}
                onValueChange={setMonthlyVolumeEur}
              />
              <FieldDescription>Failed or refunded SLA timeouts incur €0.00 clearing fee.</FieldDescription>
            </Field>

            <Field>
              <div className="flex items-center justify-between">
                <FieldLabel>Monthly Sponsored On-Chain Transactions</FieldLabel>
                <span className="font-mono-tabular text-sm font-semibold">
                  {monthlyOrders.toLocaleString('en-US')} tx
                </span>
              </div>
              <Slider
                ariaLabel="Monthly sponsored on-chain transactions"
                value={monthlyOrders}
                min={500}
                max={50_000}
                step={500}
                onValueChange={setMonthlyOrders}
              />
              <FieldDescription>Includes CIS-8 delegations, escrow locks, SHA-256 reveals, and 402 co-signs.</FieldDescription>
            </Field>
          </div>

          <div className="flex flex-col justify-between rounded-[2px] border border-border bg-secondary/60 p-5 lg:col-span-5">
            <div className="space-y-3 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Clearing Desk Platform Base</span>
                <span className="font-mono-tabular font-medium">€950.00</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Metered Settlement Fee (8 bps)</span>
                <span className="font-mono-tabular font-medium">
                  €{clearingFeeEur.toLocaleString('en-US')}.00
                </span>
              </div>
              <div className="flex justify-between text-success-foreground">
                <span>Agent Gas Paid by Your Workers</span>
                <span className="font-mono-tabular font-semibold">€0.00 (Saved ~€{sponsoredGasSavedEur})</span>
              </div>
              <div className="flex items-baseline justify-between border-t border-border pt-3">
                <span className="font-semibold text-foreground">Estimated Monthly Total</span>
                <span className="font-serif-editorial text-2xl text-foreground">
                  €{totalDeskEur.toLocaleString('en-US')}.00
                </span>
              </div>
            </div>
            <Button className="mt-5 w-full" onClick={() => onNavigate('/onboarding')}>
              Provision Clearing Desk
            </Button>
          </div>
        </CardPanel>
      </Card>
    </div>
  );
}

function NordicCaseStudyPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  return (
    <div className="mx-auto max-w-[1040px] space-y-10 px-4 py-14 sm:px-8">
      <div className="space-y-3">
        <Badge variant="outline">Customer Case Study · Quantitative Treasury</Badge>
        <h1 className="font-serif-editorial text-4xl text-foreground sm:text-5xl">
          How Nordic Clearing AB automated 48 procurement agents with zero unauthorized spend.
        </h1>
        <p className="text-base text-muted-foreground">
          Stockholm and Frankfurt desks replaced shared corporate cards with CIS-8 sub-agent delegation, HTTP 402 human co-sign rules, and commit-reveal escrow.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardPanel className="space-y-1 py-5">
            <div className="font-serif-editorial text-3xl text-foreground">€0.00</div>
            <div className="text-xs text-muted-foreground">Lost to spoofed endpoints or empty API payloads</div>
          </CardPanel>
        </Card>
        <Card>
          <CardPanel className="space-y-1 py-5">
            <div className="font-serif-editorial text-3xl text-foreground">1.8s</div>
            <div className="text-xs text-muted-foreground">Median end-to-end x402 verification & lock</div>
          </CardPanel>
        </Card>
        <Card>
          <CardPanel className="space-y-1 py-5">
            <div className="font-serif-editorial text-3xl text-foreground">100%</div>
            <div className="text-xs text-muted-foreground">EU AI Act Article 12 audit readiness</div>
          </CardPanel>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Operational Blueprint</CardTitle>
        </CardHeader>
        <CardPanel className="space-y-4 text-sm leading-relaxed text-muted-foreground">
          <p>
            Before Clearance, Nordic Clearing AB gave autonomous research workers shared API keys backed by high-limit corporate credit cards. A single misconfigured retry loop could drain thousands of Euros before accounting noticed, and compliance officers had no cryptographic record linking individual agent actions to human supervisors.
          </p>
          <p>
            By anchoring their ISO 17442 Corporate LEI on Concordium Protocol 10, Nordic delegated 48 distinct worker keys across Base and Solana with a €50.00 automatic cap. Routine FX and energy telemetry ticks settle autonomously in 2.2 seconds, while quarterly H200 compute reservations (€500.00+) route cleanly to the Treasury Principal HTTP 402 inbox for hardware passkey sign-off.
          </p>
        </CardPanel>
        <CardFooter>
          <span className="text-xs text-muted-foreground">Inspect the exact workflow in the live console</span>
          <Button size="sm" onClick={() => onNavigate('/command')}>
            Open Swarm Command Center
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

function CompanyAboutPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  const releases = [
    {
      version: 'v2.4 · Protocol 10 Live Bridge',
      date: 'Dec 2026',
      notes: 'Native @concordium/web-sdk v12 Protocol 10 sponsored transaction builder, live gRPC consensus & PLT discovery, and Browser Wallet RegisterData anchoring.',
    },
    {
      version: 'v2.3 · Policy Backtest & Spend Instruments',
      date: 'Nov 2026',
      notes: 'Added virtual Euro spend instruments, custodian auto-sweep schedules, and 30-day historical policy backtesting.',
    },
    {
      version: 'v2.2 · Two-Tier Nullifier Reputation & Article 12 PDF',
      date: 'Oct 2026',
      notes: 'Zeroized HMAC-SHA256 Sybil deduplication across sibling wallets and offline-verifiable RFC 8785 + Ed25519 regulator dossiers.',
    },
  ];

  return (
    <div className="mx-auto max-w-[1040px] space-y-12 px-4 py-14 sm:px-8">
      <div className="space-y-3">
        <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
          About Clearance
        </div>
        <h1 className="font-serif-editorial text-4xl text-foreground sm:text-5xl">
          Financial market infrastructure for machine-to-machine commerce.
        </h1>
        <p className="max-w-3xl text-base leading-relaxed text-muted-foreground">
          Clearance builds regulated clearing, pre-payment firewalling, and cryptographic audit infrastructure on Concordium Protocol 10 so enterprises can deploy autonomous agents with institutional confidence.
        </p>
      </div>

      <div className="space-y-4">
        <h2 className="text-base font-semibold text-foreground">Platform Changelog</h2>
        <div className="grid gap-4">
          {releases.map((rel) => (
            <Card key={rel.version}>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>{rel.version}</CardTitle>
                <span className="font-mono-tabular text-xs text-muted-foreground">{rel.date}</span>
              </CardHeader>
              <CardPanel className="text-xs leading-relaxed text-muted-foreground">
                {rel.notes}
              </CardPanel>
            </Card>
          ))}
        </div>
      </div>

      <div className="flex gap-3">
        <Button onClick={() => onNavigate('/contact')}>Contact Institutional Sales</Button>
        <Button variant="outline" onClick={() => onNavigate('/trust')}>View Security Audits</Button>
      </div>
    </div>
  );
}

function InstitutionalContactPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  const [fullName, setFullName] = useState('');
  const [workEmail, setWorkEmail] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [corporateLei, setCorporateLei] = useState('');
  const [monthlyVolumeBand, setMonthlyVolumeBand] = useState('EUR 1M to EUR 10M');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.submitContact({
        fullName,
        workEmail,
        companyName,
        corporateLei,
        monthlyVolumeBand,
        message,
      });
      if (res.ok && res.data.inquiry) {
        setTicketId(res.data.inquiry.inquiryId);
      } else {
        setError(res.data.message ?? 'Please complete your name, work email, and company name.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[960px] grid gap-10 px-4 py-14 sm:px-8 lg:grid-cols-12">
      <div className="space-y-4 lg:col-span-5">
        <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
          Institutional Onboarding Desk
        </div>
        <h1 className="font-serif-editorial text-3xl text-foreground sm:text-4xl">
          Connect your treasury & compliance team.
        </h1>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Speak directly with our clearing engineers about dedicated Protocol 10 sponsor pools, custom EURQ custodian sweeps, and EU AI Act Article 12 audit reviews.
        </p>
        <div className="space-y-2 border-t border-border pt-4 text-xs text-muted-foreground">
          <div>Response target: Within 2 business hours (CET / GMT)</div>
          <div>Direct self-serve onboarding is also available immediately on Testnet.</div>
          <Button variant="outline" size="sm" onClick={() => onNavigate('/onboarding')}>
            Self-Serve Testnet Onboarding
          </Button>
        </div>
      </div>

      <div className="lg:col-span-7">
        <Card>
          <CardHeader>
            <CardTitle>Request Institutional Briefing</CardTitle>
            <CardDescription>All submissions create a tracked onboarding reference immediately.</CardDescription>
          </CardHeader>
          <CardPanel>
            {ticketId ? (
              <Alert variant="success">
                <AlertTitle className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Inquiry Registered · Reference {ticketId}
                </AlertTitle>
                <AlertDescription>
                  Our institutional desk received your request for {companyName}. You can proceed straight into the Clearing Console while we prepare your dedicated sponsor parameters.
                </AlertDescription>
                <div className="pt-3">
                  <Button size="sm" onClick={() => onNavigate('/overview')}>
                    Enter Clearing Console
                  </Button>
                </div>
              </Alert>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {error && (
                  <Alert variant="error">
                    <AlertTitle>Unable to submit inquiry</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="contact-name">Full Name</FieldLabel>
                    <Input
                      id="contact-name"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Maja Lindqvist"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="contact-email">Work Email</FieldLabel>
                    <Input
                      id="contact-email"
                      type="email"
                      required
                      value={workEmail}
                      onChange={(e) => setWorkEmail(e.target.value)}
                      placeholder="m.lindqvist@firm.eu"
                    />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="contact-company">Legal Entity Name</FieldLabel>
                    <Input
                      id="contact-company"
                      required
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      placeholder="Nordic Clearing AB"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="contact-lei">Corporate LEI (Optional)</FieldLabel>
                    <Input
                      id="contact-lei"
                      value={corporateLei}
                      onChange={(e) => setCorporateLei(e.target.value)}
                      placeholder="5493001KJTIIGC8Y1R12"
                      className="font-mono-tabular"
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="contact-volume">Expected Monthly Clearing Volume</FieldLabel>
                  <Input
                    id="contact-volume"
                    value={monthlyVolumeBand}
                    onChange={(e) => setMonthlyVolumeBand(e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="contact-notes">Architecture & Settlement Requirements</FieldLabel>
                  <Input
                    id="contact-notes"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Base + Solana worker count, SAML IdP, custodian sweep preferences..."
                  />
                </Field>
                <Button type="submit" loading={busy} className="w-full">
                  Submit Institutional Inquiry
                </Button>
              </form>
            )}
          </CardPanel>
        </Card>
      </div>
    </div>
  );
}
