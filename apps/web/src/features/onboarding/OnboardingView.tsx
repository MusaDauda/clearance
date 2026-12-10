import { useEffect, useState } from 'react';
import {
  Building2,
  Check,
  CheckCircle2,
  Coins,
  Fingerprint,
  Fuel,
  Lock,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { api, type TelemetryResponse } from '@/lib/api';
import {
  connectBrowserWallet,
  hasBrowserWalletExtension,
  submitBrowserWalletAnchorTx,
  submitTeurqWalletMint,
  useConcordiumWallet,
} from '@/lib/wallet';
import { cn, formatEurMinor, shortHash } from '@/lib/utils';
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
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';

const REGION_OPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'GB', label: 'United Kingdom (GB)' },
  { code: 'DE', label: 'Germany (DE)' },
  { code: 'FR', label: 'France (FR)' },
  { code: 'NL', label: 'Netherlands (NL)' },
  { code: 'CH', label: 'Switzerland (CH)' },
];

const STEPS: ReadonlyArray<{
  id: 1 | 2 | 3;
  code: string;
  title: string;
  subtitle: string;
  icon: typeof Wallet;
}> = [
  {
    id: 1,
    code: '01',
    title: 'Wallet & Faucet',
    subtitle: 'Sponsored tEURQ treasury',
    icon: Wallet,
  },
  {
    id: 2,
    code: '02',
    title: 'LEI & Badge Anchor',
    subtitle: 'ISO 17442 + CIS-8004',
    icon: Building2,
  },
  {
    id: 3,
    code: '03',
    title: 'House Rules & ZK',
    subtitle: 'Spend caps & 18+ session',
    icon: ShieldCheck,
  },
];

function formatContractRef(value?: string, fallback = '13358,0'): string {
  const cleaned = value?.replace(/^<|>$/g, '').trim();
  const normalized = cleaned && cleaned.includes(',') ? cleaned : fallback;
  return `<${normalized}>`;
}

export function OnboardingView({
  telemetry,
  onChanged,
  onGoCommand,
  testnetPilot = false,
}: {
  telemetry?: TelemetryResponse;
  onChanged: () => void;
  onGoCommand: () => void;
  testnetPilot?: boolean;
}) {
  const principal = telemetry?.principal;
  const account = principal?.principalAccount ?? '';

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [entityName, setEntityName] = useState(
    principal?.entityName ?? 'Acme Quantitative Capital Ltd',
  );
  const [corporateLei, setCorporateLei] = useState(
    principal?.corporateLei ?? '5493001KJTIIGC8Y1R12',
  );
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
  const [walletBusy, setWalletBusy] = useState(false);
  const walletConnection = useConcordiumWallet();
  const extensionDetected = walletConnection.extensionAvailable || hasBrowserWalletExtension();
  const [issuedLeiVc, setIssuedLeiVc] = useState<{
    credentialId: string;
    corporateLei: string;
    payloadSha256: string;
    signatureHex: string;
    issuedAtIso: string;
  } | null>(null);
  const [notice, setNotice] = useState<{
    variant: 'success' | 'error' | 'info';
    title: string;
    detail: string;
  } | null>(null);

  useEffect(() => {
    if (!principal) return;
    setEntityName(principal.entityName);
    setCorporateLei(principal.corporateLei);
    setJurisdiction(principal.jurisdiction);
    setAutoCapEur(Math.round(principal.autoSpendCapMinor / 1_000_000));
    setDailyCapEur(Math.round(principal.dailySwarmCapMinor / 1_000_000));
    setCountries(principal.allowedCountries);
    setIssuedLeiVc(null);
  }, [principal?.principalAccount]);

  async function handleConnectWallet() {
    setWalletBusy(true);
    try {
      const result = await connectBrowserWallet();
      if (result.connected && result.accountAddress) {
        setNotice({
          variant: 'success',
          title: 'Concordium Browser Wallet connected',
          detail: `Active extension account ${shortHash(result.accountAddress, 12, 8)} linked to session.`,
        });
      } else {
        setNotice({
          variant: 'info',
          title: 'Protocol 10 Sponsored Signer Active',
          detail:
            'No Concordium Browser Wallet extension detected in this browser. Protocol 10 gas sponsor co-signs transactions.',
        });
      }
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleFaucet() {
    if (!account) return;
    setBusy(true);
    setNotice(null);
    try {
      if (testnetPilot) {
        if (walletConnection.connected && walletConnection.accountAddress) {
          const prepared = await api.prepareTeurqFaucet(walletConnection.accountAddress);
          const txHash = await submitTeurqWalletMint({
            accountAddress: walletConnection.accountAddress,
            ...prepared,
          });
          setNotice({
            variant: 'success',
            title: 'Submitted 1.00 tEURQ mint on Concordium Testnet (<13358,0>)',
            detail: `Wallet ${shortHash(walletConnection.accountAddress, 10, 6)} · tx ${shortHash(txHash, 12, 8)}`,
          });
          onChanged();
          setStep(2);
          return;
        }
        setNotice({
          variant: 'success',
          title: 'Concordium Testnet clearing pool is funded',
          detail: `Active treasury balance: ${formatEurMinor(principal?.teurqBalanceMinor ?? 0, 'tEURQ')} on <13358,0>. Connect browser wallet above to mint directly to a personal address.`,
        });
        setStep(2);
        return;
      }
      const res = await api.faucetMint(account, 10_000_000_000);
      if (res.ok) {
        setNotice({
          variant: 'success',
          title: 'Treasury funded with €10,000.00 tEURQ (€0.00 gas sponsored)',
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
    const normalizedLei = corporateLei.trim().toUpperCase();
    if (!/^[A-Z0-9]{20}$/.test(normalizedLei)) {
      setNotice({
        variant: 'error',
        title: 'Invalid ISO 17442 LEI format',
        detail: 'Enter exactly 20 uppercase alphanumeric characters before anchoring.',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const trimmedEntity = entityName.trim();
      const normalizedCountry = jurisdiction.trim().toUpperCase();
      if (testnetPilot) {
        await api.updateOrganization({
          principalAccount: account,
          legalEntityName: trimmedEntity,
          corporateLei: normalizedLei,
          jurisdiction: normalizedCountry,
        });
        let chainSuffix = '';
        if (walletConnection.connected && walletConnection.accountAddress) {
          const prep = await api.chainPrepareTx({
            senderAddress: walletConnection.accountAddress,
            kind: 'register_data',
            anchorTag: 'LEI_BADGE_ANCHOR',
            anchorPayload: { corporateLei: normalizedLei, entityName: trimmedEntity },
          });
          if (prep.ok && prep.data.prepared) {
            const sent = await submitBrowserWalletAnchorTx({
              accountAddress: walletConnection.accountAddress,
              dataHex: prep.data.prepared.dataHex,
            });
            if (sent.submitted && sent.txHash) {
              chainSuffix = ` · On-chain tx ${shortHash(sent.txHash, 10, 6)}`;
            }
          }
        }
        setNotice({
          variant: 'success',
          title: `Bound Corporate LEI ${normalizedLei} to CIS-8004 <12802,0>`,
          detail: `Entity "${trimmedEntity}" (${normalizedCountry}) saved for Concordium Testnet clearing${chainSuffix}.`,
        });
        onChanged();
        setStep(3);
        return;
      }
      const res = await api.bindLeiBadge({
        principalAccount: account,
        corporateLei: normalizedLei,
        entityName: trimmedEntity,
        jurisdiction: normalizedCountry,
      });
      if (res.ok) {
        let vcNote = '';
        try {
          const vcRes = await api.issueLeiCredential({
            principalAccount: account,
            corporateLei: normalizedLei,
            entityName: trimmedEntity,
            jurisdiction: normalizedCountry,
          });
          if (vcRes.ok && vcRes.data?.credential) {
            setIssuedLeiVc(vcRes.data.credential);
            vcNote = ` · VC ${shortHash(vcRes.data.credential.credentialId, 12, 6)}`;
          }
        } catch {
          // Softly ignore when offline or endpoint unavailable.
        }
        let walletChainNote = '';
        if (walletConnection.connected && walletConnection.accountAddress) {
          const prep = await api.chainPrepareTx({
            senderAddress: walletConnection.accountAddress,
            kind: 'register_data',
            anchorTag: 'LEI_BADGE_ANCHOR',
            anchorPayload: { corporateLei: normalizedLei, badgeId: res.data.badgeId },
          });
          if (prep.ok && prep.data.prepared) {
            const sent = await submitBrowserWalletAnchorTx({
              accountAddress: walletConnection.accountAddress,
              dataHex: prep.data.prepared.dataHex,
            });
            if (sent.submitted && sent.txHash) {
              await api.chainRecordWalletTx({
                principalAccount: account,
                walletAddress: walletConnection.accountAddress,
                txHash: sent.txHash,
                actionLabel: `Anchored Corporate LEI ${normalizedLei}`,
              });
              walletChainNote = ` · On-chain tx ${shortHash(sent.txHash, 10, 6)}`;
            }
          }
        }
        setNotice({
          variant: 'success',
          title: `Anchored CIS-8004 badge ${res.data.badgeId}`,
          detail: `Bound corporate LEI ${res.data.corporateLei} · tx ${shortHash(res.data.txHash, 12, 8)}${vcNote}${walletChainNote}`,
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
      const activeCountries = countries.length > 0 ? [...countries].sort() : ['GB'];
      if (testnetPilot) {
        const result = await api.saveTestnetCaps(String(autoCapEur * 1_000_000), String(normalizedDaily * 1_000_000));
        setNotice(result.ok ? {
          variant: 'success',
          title: 'Checkout policy saved',
          detail: 'The wallet�s checkout limits were saved. Standing Web3ID proofs and jurisdiction rules are unavailable in this flow.',
        } : {
          variant: 'error',
          title: 'Could not save Testnet checkout policy',
          detail: result.data.message ?? 'Connect your wallet and try again.',
        });
        if (result.ok) onChanged();
        return;
      }
      const res = await api.saveHouseRules({
        principalAccount: account,
        autoSpendCapMinor: autoCapEur * 1_000_000,
        dailySwarmCapMinor: normalizedDaily * 1_000_000,
        allowedCountries: activeCountries,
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

  function handleAutoCapInput(raw: string) {
    const parsed = Number(raw);
    const next = Number.isFinite(parsed) ? Math.max(5, Math.min(500, Math.round(parsed))) : 5;
    setAutoCapEur(next);
    if (dailyCapEur < next) {
      setDailyCapEur(next);
    }
  }

  function handleDailyCapInput(raw: string) {
    const parsed = Number(raw);
    const next = Number.isFinite(parsed)
      ? Math.max(autoCapEur, Math.min(5000, Math.round(parsed)))
      : autoCapEur;
    setDailyCapEur(next);
  }

  const normalizedLei = corporateLei.trim().toUpperCase();
  const leiValid = /^[A-Z0-9]{20}$/.test(normalizedLei);
  const normalizedJurisdiction = (jurisdiction.trim() || 'GB').toUpperCase();
  const effectiveDailyEur = Math.max(dailyCapEur, autoCapEur);
  const capRatioPct = Math.min(
    100,
    Math.max(1, Math.round((autoCapEur / Math.max(1, effectiveDailyEur)) * 100)),
  );
  const maxAutonomousTx = Math.floor(effectiveDailyEur / Math.max(1, autoCapEur));
  const sortedCountries = (countries.length > 0 ? [...countries] : ['GB']).sort();
  const network = telemetry?.network ?? 'testnet';
  const principalDid = account
    ? `did:ccd:${network}:acc:${account}`
    : `did:ccd:${network}:acc:pending`;
  const principalDidShort = account
    ? `did:ccd:${network}:acc:${shortHash(account, 8, 6)}`
    : 'Loading principal DID…';
  const badgeId = principal?.badgeId ?? '12802:0:1';
  const cis8004Ref = telemetry?.contracts.cis8004 ?? '12802,0';
  const badgeUri = `cis8004://${cis8004Ref}/${badgeId}`;
  const sponsorPct = telemetry
    ? Math.round(
        (telemetry.sponsorTank.remainingCcd / Math.max(1, telemetry.sponsorTank.capacityCcd)) * 100,
      )
    : 100;

  return (
    <div className="space-y-5">
      <section
        aria-label="Onboarding progress"
        className="rounded-[2px] border border-border bg-card p-2"
      >
        <div className="grid gap-1.5 md:grid-cols-3">
          {STEPS.map((item) => {
            const Icon = item.icon;
            const active = step === item.id;
            const completed =
              step > item.id ||
              (item.id === 1 && (principal?.teurqBalanceMinor ?? 0) > 0 && step > 1) ||
              (item.id === 3 && Boolean(principal?.onboardingCompleted));

            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'step' : undefined}
                onClick={() => setStep(item.id)}
                className={cn(
                  'group relative flex min-h-14 cursor-pointer flex-col justify-between gap-2 rounded-[2px] border px-3.5 py-2.5 text-left',
                  'transition-[background-color,border-color,color] duration-150',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-ring/70 bg-muted/45 text-foreground'
                    : 'border-transparent bg-transparent text-muted-foreground hover:border-border hover:bg-muted/25 hover:text-foreground',
                )}
              >
                <div className="flex w-full items-center justify-between gap-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : completed
                            ? 'border-success-foreground/30 bg-success text-success-foreground'
                            : 'border-border bg-muted text-muted-foreground',
                      )}
                    >
                      {completed && !active ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <span className="font-mono-tabular text-[10px] text-muted-foreground">
                          {item.code}
                        </span>
                        <span className="truncate">{item.title}</span>
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  {completed && (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-success-foreground"
                      aria-hidden="true"
                    />
                  )}
                </div>
                <span
                  aria-hidden="true"
                  className={cn(
                    'block h-1 w-full rounded-full transition-[background-color] duration-150',
                    active
                      ? 'bg-ring'
                      : completed
                        ? 'bg-success-foreground'
                        : 'bg-secondary',
                  )}
                />
              </button>
            );
          })}
        </div>
      </section>

      {notice && (
        <Alert variant={notice.variant}>
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription className="font-mono-tabular">{notice.detail}</AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          {step === 1 && (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Step 1 of 3 · Treasury Funding
                    </div>
                    <CardTitle>Concordium Principal Wallet &amp; Sponsored Faucet</CardTitle>
                    <CardDescription>
                      Protocol 10 gas sponsorship co-signs every settlement call so corporate operators hold zero CCD.
                    </CardDescription>
                  </div>
                  <Badge variant="success" className="font-mono-tabular">
                    €0.00 User Gas
                  </Badge>
                </div>
              </CardHeader>
              <CardPanel className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[2px] border border-border/80 bg-muted/20 px-3.5 py-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <Wallet className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        Concordium Signer Mode
                      </span>
                      {walletConnection.connected &&
                      walletConnection.mode === 'browser_extension' ? (
                        <Badge variant="success" className="font-mono-tabular">
                          Browser Extension Connected
                        </Badge>
                      ) : extensionDetected ? (
                        <Badge variant="info" className="font-mono-tabular">
                          Browser Extension Detected
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="font-mono-tabular">
                          Sponsored Demo Signer Active
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {walletConnection.connected && walletConnection.accountAddress
                        ? `Connected extension account ${shortHash(walletConnection.accountAddress, 10, 6)}.`
                        : 'Concordium Browser Wallet optional: Protocol 10 sponsor signs demo transactions automatically.'}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={walletBusy}
                    onClick={() => void handleConnectWallet()}
                  >
                    <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                    Connect Browser Wallet
                  </Button>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-[2px] border border-border bg-muted/25 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Principal Account</div>
                    <div
                      className="mt-1.5 font-mono-tabular text-xs font-semibold text-foreground"
                      title={account || undefined}
                    >
                      {principal ? shortHash(principal.principalAccount, 10, 6) : 'Loading…'}
                    </div>
                  </div>
                  <div className="rounded-[2px] border border-border bg-muted/25 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Treasury Balance</div>
                    <div
                      data-slot="monetary-amount"
                      className="mt-1.5 font-mono-tabular text-sm font-semibold text-foreground"
                    >
                      {principal ? formatEurMinor(principal.teurqBalanceMinor) : '€10,000.00 tEURQ'}
                    </div>
                  </div>
                  <div className="rounded-[2px] border border-border bg-muted/25 p-3.5">
                    <div className="text-[11px] text-muted-foreground">CIS-2 Token Contract</div>
                    <div className="mt-1.5 font-mono-tabular text-xs font-semibold text-foreground">
                      {formatContractRef(telemetry?.contracts.cis2Teurq, '12811,0')}
                    </div>
                  </div>
                </div>

                <div className="rounded-[2px] border border-border/80 bg-muted/20 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <Fuel className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                      Protocol 10 Sponsor Reserve
                    </span>
                    <span className="font-mono-tabular text-[11px] text-foreground">
                      {telemetry
                        ? `${telemetry.sponsorTank.remainingCcd.toLocaleString('en-US', { maximumFractionDigits: 0 })} / ${telemetry.sponsorTank.capacityCcd.toLocaleString('en-US', { maximumFractionDigits: 0 })} CCD`
                        : '20,000 / 20,000 CCD'}
                    </span>
                  </div>
                  <Meter
                    value={sponsorPct}
                    min={0}
                    max={100}
                    aria-label="Sponsor reserve capacity remaining"
                  >
                    <MeterTrack>
                      <MeterIndicator />
                    </MeterTrack>
                  </Meter>
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-muted-foreground">
                    <span>
                      Rate limit: {telemetry?.sponsorTank.maxTxPerHour ?? 30} tx/hr
                    </span>
                    <span>
                      Max expiry: {telemetry?.sponsorTank.maxExpirySeconds ?? 60}s
                    </span>
                  </div>
                </div>

                <p className="text-xs leading-relaxed text-muted-foreground">
                  Issuing testnet liquidity credits{' '}
                  <span className="font-mono-tabular font-medium text-foreground">
                    €10,000.00 tEURQ
                  </span>{' '}
                  (<span className="font-mono-tabular">10,000,000,000</span> minor units, 6 decimals)
                  via <code className="font-mono-tabular text-foreground">clearance_cis2_teurq::faucet_mint</code>{' '}
                  with an on-chain per-call ceiling of €10,000.00.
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
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Step 2 of 3 · Corporate KYB
                    </div>
                    <CardTitle>Corporate LEI &amp; CIS-8004 Identity Badge</CardTitle>
                    <CardDescription>
                      Bind an ISO 17442 Legal Entity Identifier to the root Concordium credential before delegating Base or Solana keys.
                    </CardDescription>
                  </div>
                  <Badge variant={leiValid ? 'success' : 'warning'} className="font-mono-tabular">
                    {normalizedLei.length} / 20 chars
                  </Badge>
                </div>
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
                        placeholder="Acme Quantitative Capital Ltd"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="onb-jurisdiction">
                        Primary Jurisdiction (ISO-3166)
                      </FieldLabel>
                      <Input
                        id="onb-jurisdiction"
                        maxLength={2}
                        value={jurisdiction}
                        onChange={(e) => setJurisdiction(e.target.value.toUpperCase())}
                        className="font-mono-tabular uppercase"
                        placeholder="GB"
                      />
                    </Field>
                  </div>
                  <Field>
                    <div className="flex items-center justify-between gap-2">
                      <FieldLabel htmlFor="onb-lei">
                        Corporate LEI (20-char ISO 17442)
                      </FieldLabel>
                      <span
                        className={cn(
                          'font-mono-tabular text-[11px] font-medium',
                          leiValid
                            ? 'text-success-foreground'
                            : 'text-warning-foreground',
                        )}
                      >
                        {leiValid ? 'Valid ISO 17442 length' : 'Requires 20 alphanumeric chars'}
                      </span>
                    </div>
                    <Input
                      id="onb-lei"
                      maxLength={20}
                      value={corporateLei}
                      onChange={(e) =>
                        setCorporateLei(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                      }
                      className="font-mono-tabular uppercase tracking-wide"
                      placeholder="5493001KJTIIGC8Y1R12"
                    />
                    <FieldDescription>
                      Anchored on-chain as a SHA-256 credential digest under badge{' '}
                      <span className="font-mono-tabular text-foreground">{badgeId}</span> via{' '}
                      <code className="font-mono-tabular text-foreground">
                        cis8004.register
                      </code>
                      . Raw corporate filings never leave your wallet.
                    </FieldDescription>
                  </Field>
                </Fieldset>
              </CardPanel>
              <CardFooter>
                <Button variant="ghost" size="sm" onClick={() => setStep(1)}>
                  Back
                </Button>
                <Button
                  size="sm"
                  loading={busy}
                  disabled={!leiValid || !entityName.trim()}
                  onClick={handleBindLei}
                >
                  Anchor LEI &amp; CIS-8004 Badge
                </Button>
              </CardFooter>
            </Card>
          )}

          {step === 3 && (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Step 3 of 3 · Autonomous Spending Policy
                    </div>
                    <CardTitle>House Rules &amp; Standing Zero-Knowledge Session</CardTitle>
                    <CardDescription>
                      Orders within the auto-spend ceiling clear autonomously. Higher amounts pause via HTTP 402 for Principal co-signature.
                    </CardDescription>
                  </div>
                  <Badge variant="info" className="font-mono-tabular">
                    Zero-PII 18+
                  </Badge>
                </div>
              </CardHeader>
              <CardPanel className="space-y-5">
                <div className="grid gap-4 md:grid-cols-2">
                  <Fieldset>
                    <FieldsetLegend>Per-Tx Auto-Spend Cap</FieldsetLegend>
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="onb-auto-cap" className="text-xs text-muted-foreground">
                        Autonomous ceiling (€)
                      </label>
                      <div className="w-28">
                        <Input
                          id="onb-auto-cap"
                          type="number"
                          min={5}
                          max={500}
                          step={5}
                          value={autoCapEur}
                          onChange={(e) => handleAutoCapInput(e.target.value)}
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
                      Above{' '}
                      <span className="font-mono-tabular font-medium text-foreground">
                        €{autoCapEur.toFixed(2)} tEURQ
                      </span>
                      , checkout pauses for Principal approval.
                    </p>
                  </Fieldset>

                  <Fieldset>
                    <FieldsetLegend>24h Rolling Swarm Cap</FieldsetLegend>
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="onb-daily-cap" className="text-xs text-muted-foreground">
                        Daily fleet limit (€)
                      </label>
                      <div className="w-28">
                        <Input
                          id="onb-daily-cap"
                          type="number"
                          min={autoCapEur}
                          max={5000}
                          step={20}
                          value={effectiveDailyEur}
                          onChange={(e) => handleDailyCapInput(e.target.value)}
                          className="h-8 text-right font-mono-tabular"
                        />
                      </div>
                    </div>
                    <Slider
                      ariaLabel="Daily rolling swarm cap slider"
                      min={20}
                      max={5000}
                      step={20}
                      value={effectiveDailyEur}
                      onValueChange={(val) => setDailyCapEur(Math.max(autoCapEur, val))}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Enforced on-chain across all delegated keys in{' '}
                      <code className="font-mono-tabular text-foreground">
                        clearance_swarm_registry
                      </code>
                      .
                    </p>
                  </Fieldset>
                </div>

                <Fieldset>
                  <div className="flex items-center justify-between gap-2">
                    <FieldsetLegend>
                      Allowed Merchant Jurisdictions (Web3ID Set Membership)
                    </FieldsetLegend>
                    <span className="font-mono-tabular text-[11px] text-muted-foreground">
                      {sortedCountries.length} active
                    </span>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3">
                    {REGION_OPTIONS.map((region) => (
                      <div
                        key={region.code}
                        className="flex min-h-9 items-center rounded-md border border-border/70 bg-card px-2.5 py-1.5"
                      >
                        <Checkbox
                          id={`region-${region.code}`}
                          label={region.label}
                          checked={countries.includes(region.code)}
                          onCheckedChange={(checked) => toggleCountry(region.code, checked)}
                        />
                      </div>
                    ))}
                  </div>
                </Fieldset>

                <Alert variant="info">
                  <AlertTitle>Zero-PII Age &amp; Residency Assurance</AlertTitle>
                  <AlertDescription>
                    Web3ID proves adult status (18+) and allowed jurisdiction without disclosing date of birth or passport data, supporting Article 12 auditability and compliance with the UK Online Safety Act penalty regime of{' '}
                    <span className="font-semibold">
                      £18 million or 10% of qualifying worldwide revenue
                    </span>
                    .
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
                    {testnetPilot ? 'Save Checkout Limits' : 'Sign Standing ZK Session'}
                  </Button>
                </div>
              </CardFooter>
            </Card>
          )}
        </div>

        <aside aria-label="On-chain policy and credential preview" className="lg:col-span-5 lg:sticky lg:top-20">
          <Card>
            <CardHeader className="pb-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Fingerprint className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <CardTitle>On-Chain Policy &amp; Credential</CardTitle>
                </div>
                <Badge
                  variant={principal?.onboardingCompleted ? 'success' : 'outline'}
                  className="font-mono-tabular"
                >
                  {principal?.onboardingCompleted ? 'Anchored' : 'Live Draft'}
                </Badge>
              </div>
              <CardDescription>
                Updates immediately as entity records, caps, and jurisdiction filters change.
              </CardDescription>
            </CardHeader>
            <CardPanel className="space-y-4">
              <div className="flex items-baseline justify-between gap-3 border-b border-border/70 pb-3.5">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-foreground">
                    {entityName.trim() || 'Unnamed Corporate Principal'}
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-[11px] text-muted-foreground">
                    LEI {normalizedLei || '—'} · {normalizedJurisdiction}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                    Treasury
                  </div>
                  <div
                    data-slot="monetary-amount"
                    className="font-mono-tabular text-sm font-semibold text-foreground"
                  >
                    {principal ? formatEurMinor(principal.teurqBalanceMinor, 'tEURQ') : '€10,000.00 tEURQ'}
                  </div>
                </div>
              </div>

              <dl className="space-y-2 text-[11px]">
                <div className="flex items-center justify-between gap-3">
                  <dt className="shrink-0 text-muted-foreground">Principal DID</dt>
                  <dd
                    className="truncate font-mono-tabular font-medium text-foreground"
                    title={principalDid}
                  >
                    {principalDidShort}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="shrink-0 text-muted-foreground">CIS-8004 Badge URI</dt>
                  <dd
                    className="truncate font-mono-tabular font-medium text-foreground"
                    title={badgeUri}
                  >
                    {badgeUri}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="shrink-0 text-muted-foreground">LEI Digest Status</dt>
                  <dd className="font-mono-tabular text-foreground">
                    {leiValid
                      ? shortHash(principal?.leiCredentialHash ?? 'sha256:pending', 10, 6)
                      : 'Incomplete LEI'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="shrink-0 text-muted-foreground">CorporateLeiCredential</dt>
                  <dd
                    className="truncate font-mono-tabular text-foreground"
                    title={issuedLeiVc?.credentialId}
                  >
                    {issuedLeiVc
                      ? shortHash(issuedLeiVc.credentialId, 14, 8)
                      : 'Anchor in Step 02'}
                  </dd>
                </div>
              </dl>

              {issuedLeiVc && (
                <div className="space-y-1.5 rounded-[2px] border border-border/80 bg-muted/25 p-3 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      W3C CorporateLeiCredential
                    </span>
                    <Badge variant="success" className="font-mono-tabular text-[10px]">
                      Ed25519 Signed
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono-tabular">
                    <span className="shrink-0 text-muted-foreground">Credential ID</span>
                    <span
                      data-slot="crypto-hash"
                      className="truncate text-foreground"
                      title={issuedLeiVc.credentialId}
                    >
                      {shortHash(issuedLeiVc.credentialId, 14, 10)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono-tabular">
                    <span className="shrink-0 text-muted-foreground">Ed25519 Signature</span>
                    <span
                      data-slot="crypto-hash"
                      className="truncate text-foreground"
                      title={issuedLeiVc.signatureHex}
                    >
                      {shortHash(issuedLeiVc.signatureHex, 14, 10)}
                    </span>
                  </div>
                </div>
              )}

              <div className="space-y-2 rounded-[2px] border border-border/80 bg-muted/25 p-3">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-foreground">Auto-Cap vs Daily Ceiling</span>
                  <span className="font-mono-tabular text-muted-foreground">
                    {capRatioPct}% per tx
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 font-mono-tabular text-xs">
                  <span className="font-semibold text-foreground">
                    €{autoCapEur.toLocaleString('en-US', { minimumFractionDigits: 2 })} auto
                  </span>
                  <span className="text-muted-foreground">
                    / €{effectiveDailyEur.toLocaleString('en-US', { minimumFractionDigits: 2 })} 24h
                  </span>
                </div>
                <Meter
                  value={capRatioPct}
                  min={0}
                  max={100}
                  aria-label="Per-transaction auto-spend cap ratio against 24-hour rolling swarm cap"
                >
                  <MeterTrack>
                    <MeterIndicator />
                  </MeterTrack>
                </Meter>
                <div className="flex items-center justify-between font-mono-tabular text-[10px] text-muted-foreground">
                  <span>Up to {maxAutonomousTx} max-cap auto tx/24h</span>
                  <span>Co-sign above €{autoCapEur.toFixed(0)}</span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <Lock className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                    Web3ID Zero-PII Predicates
                  </span>
                  <span className="font-mono-tabular text-[10px] text-success-foreground">
                    raw_pii_stored = FALSE
                  </span>
                </div>
                <div className="space-y-1 rounded-[2px] border border-border bg-background px-3 py-2.5 font-mono-tabular text-[11px] text-foreground">
                  <div>dob &lt;= 20081123</div>
                  <div className="break-all">
                    countryOfResidence in &#123;{sortedCountries.join(', ')}&#125;
                  </div>
                </div>
              </div>

              <div className="rounded-[2px] border border-success-foreground/25 bg-success/55 p-3 text-[11px] text-success-foreground">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  UK Online Safety Act Compliance Shield
                </div>
                <p className="mt-1 leading-relaxed">
                  Zero-disclosure adult verification mitigates statutory exposure of{' '}
                  <span className="font-semibold">
                    £18 million or 10% of qualifying worldwide revenue
                  </span>
                  .
                </p>
              </div>
            </CardPanel>
          </Card>
        </aside>
      </div>
    </div>
  );
}
