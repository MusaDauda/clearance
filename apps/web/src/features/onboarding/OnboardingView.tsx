import { useEffect, useState } from 'react';
import { Building2, CheckCircle2, Coins, ShieldCheck, Wallet } from 'lucide-react';
import { api, type TelemetryResponse } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
} from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import {
  Checkbox,
  Field,
  FieldDescription,
  FieldLabel,
  Fieldset,
  FieldsetLegend,
  Input,
  Slider,
} from '@/components/ui/field';

const REGION_OPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'GB', label: 'United Kingdom (GB)' },
  { code: 'DE', label: 'Germany (DE)' },
  { code: 'FR', label: 'France (FR)' },
  { code: 'NL', label: 'Netherlands (NL)' },
  { code: 'CH', label: 'Switzerland (CH)' },
];

export function OnboardingView({
  telemetry,
  onChanged,
  onGoCommand,
}: {
  telemetry?: TelemetryResponse;
  onChanged: () => void;
  onGoCommand: () => void;
}) {
  const principal = telemetry?.principal;
  const account = principal?.principalAccount ?? '';

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [entityName, setEntityName] = useState(principal?.entityName ?? 'Acme Quantitative Capital Ltd');
  const [corporateLei, setCorporateLei] = useState(principal?.corporateLei ?? '5493001KJTIIGC8Y1R12');
  const [jurisdiction, setJurisdiction] = useState(principal?.jurisdiction ?? 'GB');
  const [autoCapEur, setAutoCapEur] = useState(
    principal ? Math.round(principal.autoSpendCapMinor / 1_000_000) : 50,
  );
  const [dailyCapEur, setDailyCapEur] = useState(
    principal ? Math.round(principal.dailySwarmCapMinor / 1_000_000) : 200,
  );
  const [countries, setCountries] = useState<string[]>(
    principal?.allowedCountries ?? ['GB', 'DE', 'FR', 'NL', 'CH'],
  );

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ variant: 'success' | 'error'; title: string; detail: string } | null>(
    null,
  );

  useEffect(() => {
    if (!principal) return;
    setEntityName(principal.entityName);
    setCorporateLei(principal.corporateLei);
    setJurisdiction(principal.jurisdiction);
    setAutoCapEur(Math.round(principal.autoSpendCapMinor / 1_000_000));
    setDailyCapEur(Math.round(principal.dailySwarmCapMinor / 1_000_000));
    setCountries(principal.allowedCountries);
  }, [principal?.principalAccount]);

  async function handleFaucet() {
    if (!account) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.faucetMint(account, 10_000_000_000);
      if (res.ok) {
        setNotice({
          variant: 'success',
          title: 'Minted €10,000.00 tEURQ (€0.00 gas sponsored)',
          detail: `Balance is now ${formatEurMinor(res.data.balanceMinor)} · tx ${shortHash(res.data.txHash, 12, 8)}`,
        });
        onChanged();
      } else {
        setNotice({
          variant: 'error',
          title: 'Faucet request rejected',
          detail: 'Verify the Principal account is active on Concordium Testnet.',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleBindLei() {
    if (!account) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.bindLeiBadge({
        principalAccount: account,
        corporateLei: corporateLei.trim().toUpperCase(),
        entityName: entityName.trim(),
        jurisdiction: jurisdiction.trim().toUpperCase(),
      });
      if (res.ok) {
        setNotice({
          variant: 'success',
          title: `Anchored CIS-8004 badge ${res.data.badgeId}`,
          detail: `Bound corporate LEI ${res.data.corporateLei} · tx ${shortHash(res.data.txHash, 12, 8)}`,
        });
        onChanged();
        setStep(3);
      } else {
        setNotice({
          variant: 'error',
          title: 'LEI binding failed',
          detail: 'LEI must be a valid 20-character ISO 17442 identifier.',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRules() {
    if (!account) return;
    setBusy(true);
    setNotice(null);
    try {
      const normalizedDaily = Math.max(dailyCapEur, autoCapEur);
      const res = await api.saveHouseRules({
        principalAccount: account,
        autoSpendCapMinor: autoCapEur * 1_000_000,
        dailySwarmCapMinor: normalizedDaily * 1_000_000,
        allowedCountries: countries.length > 0 ? countries : ['GB'],
        minimumAgeYears: 18,
      });
      if (res.ok) {
        setNotice({
          variant: 'success',
          title: 'Standing ZK session signed (zero PII stored)',
          detail: `Issued ${res.data.sessionsIssued} delegated session receipt(s) · proof ${shortHash(res.data.proofHash, 12, 8)}`,
        });
        onChanged();
      } else {
        setNotice({
          variant: 'error',
          title: 'Could not save house rules',
          detail: 'Check spending limits and selected jurisdictions.',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  function toggleCountry(code: string, checked: boolean) {
    setCountries((prev) =>
      checked ? Array.from(new Set([...prev, code])) : prev.filter((c) => c !== code),
    );
  }

  const steps: ReadonlyArray<{ id: 1 | 2 | 3; title: string; subtitle: string; icon: typeof Wallet }> = [
    { id: 1, title: '1. Wallet & Faucet', subtitle: 'Sponsored tEURQ treasury', icon: Wallet },
    { id: 2, title: '2. LEI & Badge Anchor', subtitle: 'ISO 17442 + CIS-8004', icon: Building2 },
    { id: 3, title: '3. House Rules & ZK', subtitle: 'Spend caps & 18+ session', icon: ShieldCheck },
  ];

  return (
    <div className="space-y-6">
      <div className="grid gap-3 md:grid-cols-3">
        {steps.map((item) => {
          const Icon = item.icon;
          const active = step === item.id;
          const completed = step > item.id || (item.id === 3 && principal?.onboardingCompleted);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setStep(item.id)}
              className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                active
                  ? 'border-ring bg-card shadow-2xs'
                  : 'border-border bg-card/60 hover:bg-muted/40'
              }`}
            >
              <div className="flex items-center gap-3">
                <span
                  className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                    active
                      ? 'border-ring/40 bg-ring/12 text-foreground'
                      : 'border-border bg-muted text-muted-foreground'
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <div className="text-xs font-semibold text-foreground">{item.title}</div>
                  <div className="text-[11px] text-muted-foreground">{item.subtitle}</div>
                </div>
              </div>
              {completed && (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      {notice && (
        <Alert variant={notice.variant}>
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription className="font-mono-tabular">{notice.detail}</AlertDescription>
        </Alert>
      )}

      {step === 1 && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Concordium Principal Wallet & Sponsored Faucet</CardTitle>
                <CardDescription>
                  Every transaction runs through Protocol 10 gas sponsorship so operators hold zero CCD.
                </CardDescription>
              </div>
              <Badge variant="success" className="font-mono-tabular">
                €0.00 User Gas
              </Badge>
            </div>
          </CardHeader>
          <CardPanel className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-border bg-muted/25 p-3.5">
                <div className="text-[11px] text-muted-foreground">Principal Account</div>
                <div className="mt-1 font-mono-tabular text-xs font-semibold">
                  {principal ? shortHash(principal.principalAccount, 12, 8) : 'Loading…'}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3.5">
                <div className="text-[11px] text-muted-foreground">Treasury Balance</div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold">
                  {principal ? formatEurMinor(principal.teurqBalanceMinor) : '€10,000.00 tEURQ'}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3.5">
                <div className="text-[11px] text-muted-foreground">CIS-2 Token Contract</div>
                <div className="mt-1 font-mono-tabular text-xs font-semibold">
                  {telemetry ? `<${telemetry.contracts.cis2Teurq},0>` : '<12811,0>'}
                </div>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Minting issues <span className="font-mono-tabular text-foreground">10,000.00 tEURQ</span>{' '}
              (10,000,000,000 minor units, 6 decimals) from <code className="font-mono-tabular">clearance_cis2_teurq::faucet_mint</code>{' '}
              with a per-call cap of 10,000.00 tEURQ.
            </p>
          </CardPanel>
          <CardFooter>
            <Button variant="outline" size="sm" loading={busy} onClick={handleFaucet}>
              <Coins className="h-3.5 w-3.5" aria-hidden="true" />
              Mint 10,000.00 tEURQ (Sponsored)
            </Button>
            <Button size="sm" onClick={() => setStep(2)}>
              Continue to LEI Anchor
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === 2 && (
        <Card>
          <CardHeader>
            <CardTitle>Corporate LEI & CIS-8004 Identity Badge</CardTitle>
            <CardDescription>
              Bind an ISO 17442 Legal Entity Identifier to the root Concordium credential before delegating Base or Solana keys.
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <Fieldset>
              <FieldsetLegend>Corporate Principal Record</FieldsetLegend>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="onb-entity">Legal Entity Name</FieldLabel>
                  <Input
                    id="onb-entity"
                    value={entityName}
                    onChange={(e) => setEntityName(e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="onb-jurisdiction">Primary Jurisdiction (ISO-3166)</FieldLabel>
                  <Input
                    id="onb-jurisdiction"
                    maxLength={2}
                    value={jurisdiction}
                    onChange={(e) => setJurisdiction(e.target.value.toUpperCase())}
                    className="font-mono-tabular uppercase"
                  />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="onb-lei">Corporate LEI (20-char ISO 17442)</FieldLabel>
                <Input
                  id="onb-lei"
                  value={corporateLei}
                  onChange={(e) => setCorporateLei(e.target.value.toUpperCase())}
                  className="font-mono-tabular uppercase"
                />
                <FieldDescription>
                  Anchored on-chain as a SHA-256 credential hash under badge{' '}
                  <span className="font-mono-tabular">{principal?.badgeId ?? '12802:0:1'}</span>. No raw identity documents leave your wallet.
                </FieldDescription>
              </Field>
            </Fieldset>
          </CardPanel>
          <CardFooter>
            <Button variant="ghost" size="sm" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button size="sm" loading={busy} onClick={handleBindLei}>
              Anchor LEI & CIS-8004 Badge
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === 3 && (
        <Card>
          <CardHeader>
            <CardTitle>House Rules & Standing Zero-Knowledge Session</CardTitle>
            <CardDescription>
              Orders within the auto-spend cap clear autonomously. Anything higher pauses for Principal co-signature via HTTP 402.
            </CardDescription>
          </CardHeader>
          <CardPanel className="space-y-5">
            <div className="grid gap-5 md:grid-cols-2">
              <Fieldset>
                <FieldsetLegend>Per-Transaction Auto-Spend Cap</FieldsetLegend>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground">Autonomous ceiling</span>
                  <div className="w-32">
                    <Input
                      aria-label="Per-transaction auto-spend cap in euros"
                      type="number"
                      min={5}
                      max={500}
                      value={autoCapEur}
                      onChange={(e) => setAutoCapEur(Math.max(5, Math.min(500, Number(e.target.value) || 5)))}
                      className="h-8 text-right font-mono-tabular"
                    />
                  </div>
                </div>
                <Slider
                  ariaLabel="Per-transaction auto-spend cap slider"
                  min={5}
                  max={500}
                  step={5}
                  value={autoCapEur}
                  onValueChange={(val) => {
                    setAutoCapEur(val);
                    if (dailyCapEur < val) setDailyCapEur(val);
                  }}
                />
                <p className="text-[11px] text-muted-foreground">
                  Above <span className="font-mono-tabular text-foreground">€{autoCapEur.toFixed(2)} tEURQ</span>, checkout requires Principal co-sign.
                </p>
              </Fieldset>

              <Fieldset>
                <FieldsetLegend>24-Hour Rolling Swarm Cap</FieldsetLegend>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground">Daily fleet limit</span>
                  <div className="w-32">
                    <Input
                      aria-label="Daily rolling swarm cap in euros"
                      type="number"
                      min={autoCapEur}
                      max={5000}
                      value={dailyCapEur}
                      onChange={(e) =>
                        setDailyCapEur(Math.max(autoCapEur, Math.min(5000, Number(e.target.value) || autoCapEur)))
                      }
                      className="h-8 text-right font-mono-tabular"
                    />
                  </div>
                </div>
                <Slider
                  ariaLabel="Daily rolling swarm cap slider"
                  min={20}
                  max={5000}
                  step={20}
                  value={dailyCapEur}
                  onValueChange={(val) => setDailyCapEur(Math.max(autoCapEur, val))}
                />
                <p className="text-[11px] text-muted-foreground">
                  Enforced on-chain across all Base and Solana sub-agents in{' '}
                  <code className="font-mono-tabular">clearance_swarm_registry</code>.
                </p>
              </Fieldset>
            </div>

            <Fieldset>
              <FieldsetLegend>Allowed Merchant Jurisdictions (Web3ID Set Membership)</FieldsetLegend>
              <div className="grid gap-2.5 sm:grid-cols-3">
                {REGION_OPTIONS.map((region) => (
                  <Checkbox
                    key={region.code}
                    id={`region-${region.code}`}
                    label={region.label}
                    checked={countries.includes(region.code)}
                    onCheckedChange={(checked) => toggleCountry(region.code, checked)}
                  />
                ))}
              </div>
            </Fieldset>

            <Alert variant="info">
              <AlertTitle>Zero-PII Age & Residency Assurance</AlertTitle>
              <AlertDescription>
                Web3ID proves adult status (18+) and allowed jurisdiction without disclosing date of birth or passport data, aligned with the UK Online Safety Act penalty threshold of{' '}
                <span className="font-semibold">£18 million or 10% of qualifying worldwide revenue</span> and EU AI Act Article 12 logging obligations.
              </AlertDescription>
            </Alert>
          </CardPanel>
          <CardFooter>
            <Button variant="ghost" size="sm" onClick={() => setStep(2)}>
              Back
            </Button>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={onGoCommand}>
                Open Command Center
              </Button>
              <Button size="sm" loading={busy} onClick={handleSaveRules}>
                Sign Standing ZK Session
              </Button>
            </div>
          </CardFooter>
        </Card>
      )}
    </div>
  );
}
