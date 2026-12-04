import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  Fingerprint,
  Lock,
  MessageSquarePlus,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Star,
  Users,
  X,
} from 'lucide-react';
import { api, type EscrowItem, type SellerReputationItem } from '@/lib/api';
import { cn, formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Frame, FramePanel } from '@/components/ui/card';
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Drawer,
  DrawerClose,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
} from '@/components/ui/drawer';
import { Alert, AlertDescription, AlertTitle, Empty, Skeleton } from '@/components/ui/feedback';
import {
  Field,
  FieldDescription,
  FieldLabel,
  Fieldset,
  FieldsetLegend,
  Input,
} from '@/components/ui/field';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from '@/components/ui/preview-card';
import { Select, type SelectOption } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface SybilSimulationResult {
  tier1Accepted: number;
  tier1Rejected: number;
  tier2Accepted: number;
  tier2Rejected: number;
  totalCollapsedToOneHuman: number;
  identityNullifierHex: string;
  elapsedMs: number;
}

interface ReviewFeedbackState {
  variant: 'success' | 'error';
  title: string;
  detail: string;
  hint?: string;
}

const STAR_VALUES: readonly number[] = [1, 2, 3, 4, 5];

function formatRatingFromBps(bps: number): string {
  return (bps / 2000).toFixed(2);
}

function formatUtcDateTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function readApiError(payload: unknown): { code?: string; message?: string } {
  if (typeof payload !== 'object' || payload === null) return {};
  const record = payload as Record<string, unknown>;
  const code = typeof record.code === 'string' ? record.code : undefined;
  const message = typeof record.message === 'string' ? record.message : undefined;
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  };
}

function isSettledEscrow(item: EscrowItem): boolean {
  return (
    item.status === 'Released' ||
    item.status === 'Refunded' ||
    item.status === 'DirectSettled'
  );
}

export function ReputationView({
  sellers,
  contract,
  principalAccount,
  onChanged,
}: {
  sellers: SellerReputationItem[];
  contract?: string;
  principalAccount?: string;
  onChanged: () => void;
}) {
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<SybilSimulationResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [selectedBadgeId, setSelectedBadgeId] = useState<string | null>(null);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [preferredBadgeId, setPreferredBadgeId] = useState<string | null>(null);
  const [settledEscrows, setSettledEscrows] = useState<EscrowItem[]>([]);
  const [escrowsLoading, setEscrowsLoading] = useState(false);
  const [escrowsLoadError, setEscrowsLoadError] = useState<string | null>(null);
  const [selectedOrderValue, setSelectedOrderValue] = useState<string>('');
  const [ratingStars, setRatingStars] = useState<number>(5);
  const [comment, setComment] = useState(
    'Verified telemetry schema compliance and on-time SLA reveal.',
  );
  const [idDocIssuer, setIdDocIssuer] = useState('GB');
  const [nationalIdNo, setNationalIdNo] = useState('DOC-2026-001');
  const [submitBusy, setSubmitBusy] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<ReviewFeedbackState | null>(null);

  const contractLabel = contract ?? '12853,0';

  const selectedSeller = useMemo(
    () =>
      selectedBadgeId === null
        ? null
        : (sellers.find((s) => s.sellerBadgeId === selectedBadgeId) ?? null),
    [sellers, selectedBadgeId],
  );

  const ledgerTotals = useMemo(() => {
    let totalReviews = 0;
    let totalBlocked = 0;
    let totalVolumeMinor = 0;
    for (const seller of sellers) {
      totalReviews += seller.reviews.length;
      totalBlocked += seller.blockedSybilAttempts;
      totalVolumeMinor += seller.totalSettledVolumeMinor;
    }
    return { totalReviews, totalBlocked, totalVolumeMinor };
  }, [sellers]);

  const orderSelectItems: SelectOption<string>[] = useMemo(
    () =>
      settledEscrows.map((esc) => ({
        value: String(esc.orderId),
        label: `#${esc.orderId} · ${esc.sellerDomain} · ${formatEurMinor(esc.amountMinor)} · ${esc.status}`,
      })),
    [settledEscrows],
  );

  const activeOrder = useMemo(
    () => settledEscrows.find((e) => String(e.orderId) === selectedOrderValue) ?? null,
    [settledEscrows, selectedOrderValue],
  );

  useEffect(() => {
    if (!reviewOpen) return;
    let cancelled = false;
    setEscrowsLoading(true);
    setEscrowsLoadError(null);

    void api
      .escrows(principalAccount || undefined)
      .then((res) => {
        if (cancelled) return;
        const settled = res.escrows.filter(isSettledEscrow);
        setSettledEscrows(settled);
        const preferred = preferredBadgeId
          ? settled.find((e) => e.sellerBadgeId === preferredBadgeId)
          : undefined;
        const fallback = preferred ?? settled[0];
        setSelectedOrderValue(fallback ? String(fallback.orderId) : '');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSettledEscrows([]);
        setSelectedOrderValue('');
        setEscrowsLoadError(
          err instanceof Error ? err.message : 'Failed to load settled escrow orders.',
        );
      })
      .finally(() => {
        if (!cancelled) setEscrowsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reviewOpen, principalAccount, preferredBadgeId]);

  const handleCopy = useCallback((id: string, value: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedKey(id);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === id ? null : current));
      }, 1500);
    });
  }, []);

  function openReviewDialog(badgeId?: string) {
    setPreferredBadgeId(badgeId ?? null);
    setReviewFeedback(null);
    setReviewOpen(true);
  }

  async function handleSimulate() {
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await api.simulateSybil(2000, 26);
      if (res.ok) {
        setSimResult(res.data);
        onChanged();
      } else {
        const err = readApiError(res.data);
        setSimError(err.message ?? `Simulation failed with HTTP ${res.status}.`);
      }
    } finally {
      setSimBusy(false);
    }
  }

  async function handleSubmitReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeOrder) return;

    const cleanIssuer = idDocIssuer.trim().toUpperCase();
    const cleanDocNo = nationalIdNo.trim();
    if (!cleanIssuer || !cleanDocNo) {
      setReviewFeedback({
        variant: 'error',
        title: 'Identity document fields required',
        detail: 'Provide both an issuer country code and document identifier to derive the domain-scoped nullifier.',
      });
      return;
    }

    const buyerAccount = principalAccount || activeOrder.buyerPrincipal;
    const ratingBps = ratingStars * 2000;

    setSubmitBusy(true);
    setReviewFeedback(null);
    try {
      const nullifierRes = await api.issueNullifier({
        sellerBadgeId: activeOrder.sellerBadgeId,
        buyerOwnerAccount: buyerAccount,
        orderId: activeOrder.orderId,
        idDocIssuer: cleanIssuer,
        nationalIdNo: cleanDocNo,
      });

      if (!nullifierRes.ok) {
        const err = readApiError(nullifierRes.data);
        setReviewFeedback({
          variant: 'error',
          title: `HTTP ${nullifierRes.status} ${err.code ?? 'NULLIFIER_ATTESTATION_FAILED'}`,
          detail: err.message ?? 'Could not issue Ed25519 nullifier attestation.',
        });
        return;
      }

      const { identityNullifierHex, ed25519SignatureHex, piiZeroized } = nullifierRes.data;
      const fbRes = await api.submitFeedback({
        orderId: activeOrder.orderId,
        principalAccount: buyerAccount,
        ratingBps,
        comment: comment.trim() || 'Verified settled delivery',
        identityNullifierHex,
        attestationSignatureHex: ed25519SignatureHex,
      });

      if (fbRes.ok && fbRes.data.review) {
        setReviewFeedback({
          variant: 'success',
          title: `Verified review recorded for Order #${activeOrder.orderId} (${formatRatingFromBps(ratingBps)} / 5.00)`,
          detail: `Nullifier ${shortHash(identityNullifierHex, 12, 8)} · source attributes zeroized: ${piiZeroized ? 'yes' : 'no'}.`,
          hint: 'Click Attest Nullifier & Submit again to verify HTTP 409 duplicate protection live.',
        });
        onChanged();
      } else {
        const code = fbRes.data.code ?? 'SUBMISSION_REJECTED';
        setReviewFeedback({
          variant: 'error',
          title: `HTTP ${fbRes.status} ${code}`,
          detail:
            fbRes.data.message ??
            'Duplicate owner account or identity nullifier blocked by clearance_reputation.',
        });
        onChanged();
      }
    } finally {
      setSubmitBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <section
        aria-label="Two-tier Sybil protection architecture"
        className="grid divide-y divide-border/70 rounded-xl border border-border bg-card shadow-2xs md:grid-cols-2 md:divide-x md:divide-y-0"
      >
        <div className="space-y-2 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
              <Users className="h-4 w-4 text-ring" aria-hidden="true" />
              Tier 1: Sub-Agent Collapsing
            </h2>
            <Badge variant="outline" className="font-mono-tabular text-[10px]">
              (badge, buyer_principal)
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            All 2,000 delegated Base and Solana keys share one Concordium Principal owner account, collapsing swarm self-reviews to a single verified vote per merchant.
          </p>
        </div>

        <div className="space-y-2 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
              <Fingerprint
                className="h-4 w-4 text-emerald-700 dark:text-emerald-400"
                aria-hidden="true"
              />
              Tier 2: Identity Nullifier Shield
            </h2>
            <Badge variant="outline" className="font-mono-tabular text-[10px]">
              HMAC-SHA256 + Ed25519
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Sibling Concordium accounts derived from one human identity yield the same domain-scoped nullifier; source document attributes are zeroized immediately in memory.
          </p>
        </div>
      </section>

      <section
        aria-label="Live Sybil stress runner"
        className="overflow-hidden rounded-xl border border-border bg-card shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              Live Sybil Stress Demonstration
            </h2>
            <p className="text-xs text-muted-foreground">
              Fire 2,000 sub-agent votes from one account plus 26 sibling accounts from one verified identity against{' '}
              <code className="font-mono-tabular text-foreground">clearance_reputation</code>.
            </p>
          </div>
          <Button size="sm" loading={simBusy} onClick={() => void handleSimulate()}>
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            Simulate 2,000-Agent + 26-Account Sybil Attack
          </Button>
        </div>

        {simError && (
          <div className="border-t border-border/70 px-5 py-3">
            <Alert variant="error">
              <AlertTitle>Sybil simulation error</AlertTitle>
              <AlertDescription>{simError}</AlertDescription>
            </Alert>
          </div>
        )}

        {simResult && (
          <div className="space-y-4 border-t border-border/70 bg-muted/20 px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Sybil Brigade Collapsed in{' '}
                  <span className="font-mono-tabular">{simResult.elapsedMs}ms</span>
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span>Nullifier:</span>
                <span
                  data-slot="crypto-hash"
                  title={simResult.identityNullifierHex}
                  className="font-mono-tabular text-foreground"
                >
                  {shortHash(simResult.identityNullifierHex, 12, 8)}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('sim-nullifier', simResult.identityNullifierHex)}
                  aria-label="Copy simulation identity nullifier"
                  className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {copiedKey === 'sim-nullifier' ? (
                    <Check
                      className="h-3 w-3 text-emerald-700 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative space-y-2 rounded-lg border border-border/80 bg-card px-3.5 py-3">
                <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  <span>1. Raw Volume</span>
                  <span className="font-mono-tabular">100%</span>
                </div>
                <div className="font-mono-tabular text-sm font-semibold text-foreground">
                  {simResult.totalCollapsedToOneHuman.toLocaleString()} raw attempts
                </div>
                <div className="font-mono-tabular text-[11px] text-muted-foreground">
                  2,000 agents × 26 accounts
                </div>
                <Meter value={100} min={0} max={100} aria-label="Raw Sybil vote attempts">
                  <MeterTrack>
                    <MeterIndicator className="bg-destructive" />
                  </MeterTrack>
                </Meter>
                <ArrowRight
                  className="pointer-events-none absolute -right-2.5 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 rounded-full border border-border bg-card p-0.5 text-muted-foreground lg:block"
                  aria-hidden="true"
                />
              </div>

              <div className="relative space-y-2 rounded-lg border border-border/80 bg-card px-3.5 py-3">
                <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  <span>2. Tier 1 Filter</span>
                  <span className="font-mono-tabular">99.95% cut</span>
                </div>
                <div className="font-mono-tabular text-sm font-semibold text-foreground">
                  {simResult.tier1Accepted} accepted / {simResult.tier1Rejected.toLocaleString()} blocked
                </div>
                <div className="font-mono-tabular text-[11px] text-muted-foreground">
                  (badge, buyer_principal)
                </div>
                <Meter value={18} min={0} max={100} aria-label="Tier 1 remaining votes ratio">
                  <MeterTrack>
                    <MeterIndicator className="bg-amber-500" />
                  </MeterTrack>
                </Meter>
                <ArrowRight
                  className="pointer-events-none absolute -right-2.5 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 rounded-full border border-border bg-card p-0.5 text-muted-foreground lg:block"
                  aria-hidden="true"
                />
              </div>

              <div className="relative space-y-2 rounded-lg border border-border/80 bg-card px-3.5 py-3">
                <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  <span>3. Tier 2 Shield</span>
                  <span className="font-mono-tabular">96.15% cut</span>
                </div>
                <div className="font-mono-tabular text-sm font-semibold text-foreground">
                  {simResult.tier2Accepted} accepted / {simResult.tier2Rejected.toLocaleString()} blocked
                </div>
                <div className="font-mono-tabular text-[11px] text-muted-foreground">
                  Identity nullifier key
                </div>
                <Meter value={6} min={0} max={100} aria-label="Tier 2 remaining votes ratio">
                  <MeterTrack>
                    <MeterIndicator className="bg-ring" />
                  </MeterTrack>
                </Meter>
                <ArrowRight
                  className="pointer-events-none absolute -right-2.5 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 rounded-full border border-border bg-card p-0.5 text-muted-foreground lg:block"
                  aria-hidden="true"
                />
              </div>

              <div className="space-y-2 rounded-lg border border-success-foreground/25 bg-success/60 px-3.5 py-3">
                <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-success-foreground">
                  <span>4. Final Tally</span>
                  <span className="font-mono-tabular">0.00% drift</span>
                </div>
                <div className="font-mono-tabular text-sm font-semibold text-success-foreground">
                  1 verified human vote
                </div>
                <div className="font-mono-tabular text-[11px] text-success-foreground">
                  Source PII zeroized
                </div>
                <Meter value={2} min={0} max={100} aria-label="Collapsed final vote count">
                  <MeterTrack>
                    <MeterIndicator className="bg-emerald-500" />
                  </MeterTrack>
                </Meter>
              </div>
            </div>
          </div>
        )}
      </section>

      <Frame>
        <FramePanel className="overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 px-5 py-4">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Two-Tier Verified Merchant Reputation Ledger
              </h2>
              <p className="text-xs text-muted-foreground">
                Every score links to a finalized escrow receipt in{' '}
                <code className="font-mono-tabular text-foreground">clearance_escrow</code> and an Ed25519 nullifier attestation.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-mono-tabular">
                Contract &lt;{contractLabel}&gt;
              </Badge>
              <Button size="sm" onClick={() => openReviewDialog()}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Submit Verified Review
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 border-b border-border/70 bg-muted/20 px-5 py-2 text-[11px] text-muted-foreground">
            <span>
              Merchants:{' '}
              <strong className="font-mono-tabular font-semibold text-foreground">
                {sellers.length}
              </strong>
            </span>
            <span>
              Verified Reviews:{' '}
              <strong className="font-mono-tabular font-semibold text-foreground">
                {ledgerTotals.totalReviews}
              </strong>
            </span>
            <span>
              Blocked Sybils:{' '}
              <strong className="font-mono-tabular font-semibold text-foreground">
                {ledgerTotals.totalBlocked.toLocaleString()}
              </strong>
            </span>
            <span>
              Settled Volume:{' '}
              <strong className="font-mono-tabular font-semibold text-foreground">
                {formatEurMinor(ledgerTotals.totalVolumeMinor)}
              </strong>
            </span>
          </div>

          {sellers.length === 0 ? (
            <div className="p-6">
              <Empty
                icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
                title="No verified merchants indexed yet"
                description="Merchants appear automatically once registered with a CIS-8004 badge or linked to a finalized escrow order."
              />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Merchant</TableHead>
                  <TableHead>Rating</TableHead>
                  <TableHead>Unique Principals</TableHead>
                  <TableHead>Blocked Sybils</TableHead>
                  <TableHead>Settled Volume</TableHead>
                  <TableHead>SLA Record</TableHead>
                  <TableHead className="text-right">Reviews</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sellers.map((seller) => {
                  const ratingText = formatRatingFromBps(seller.averageRatingBps);
                  const ratingPct = Math.min(
                    100,
                    Math.max(0, Math.round((seller.averageRatingBps / 10_000) * 100)),
                  );
                  const totalSla = seller.releasedCount + seller.refundedTimeoutCount;
                  const releaseRate =
                    totalSla > 0 ? Math.round((seller.releasedCount / totalSla) * 100) : null;
                  const isSelected = selectedBadgeId === seller.sellerBadgeId;

                  return (
                    <TableRow
                      key={seller.sellerBadgeId}
                      onClick={(event) => {
                        const target = event.target as HTMLElement;
                        if (target.closest('button, a')) return;
                        setSelectedBadgeId(seller.sellerBadgeId);
                      }}
                      className={cn(
                        'cursor-pointer',
                        isSelected && 'bg-accent/55 hover:bg-accent/65',
                      )}
                    >
                      <TableCell>
                        <PreviewCard>
                          <PreviewCardTrigger
                            render={
                              <button
                                type="button"
                                onClick={() => setSelectedBadgeId(seller.sellerBadgeId)}
                                className="cursor-pointer font-mono-tabular font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:rounded-sm"
                              />
                            }
                          >
                            {seller.sellerDomain}
                          </PreviewCardTrigger>
                          <PreviewCardPopup>
                            <div className="space-y-2 text-[11px]">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-foreground">
                                  {seller.sellerDomain}
                                </span>
                                <Badge variant="success" className="text-[10px]">
                                  CIS-8004
                                </Badge>
                              </div>
                              <dl className="space-y-1.5 border-t border-border/70 pt-2">
                                <div className="flex justify-between gap-3">
                                  <dt className="text-muted-foreground">Badge ID</dt>
                                  <dd className="font-mono-tabular text-foreground">
                                    {seller.sellerBadgeId}
                                  </dd>
                                </div>
                                <div className="flex justify-between gap-3">
                                  <dt className="text-muted-foreground">Seller Account</dt>
                                  <dd className="font-mono-tabular text-foreground">
                                    {shortHash(seller.sellerAccount, 8, 6)}
                                  </dd>
                                </div>
                                <div className="flex justify-between gap-3">
                                  <dt className="text-muted-foreground">Verified Reviews</dt>
                                  <dd className="font-mono-tabular text-foreground">
                                    {seller.reviews.length}
                                  </dd>
                                </div>
                                <div className="flex justify-between gap-3">
                                  <dt className="text-muted-foreground">SLA Release Rate</dt>
                                  <dd className="font-mono-tabular text-foreground">
                                    {releaseRate !== null ? `${releaseRate}%` : 'No finalized orders'}
                                  </dd>
                                </div>
                              </dl>
                            </div>
                          </PreviewCardPopup>
                        </PreviewCard>
                        <div className="mt-0.5 font-mono-tabular text-[10px] text-muted-foreground">
                          {seller.sellerBadgeId}
                        </div>
                      </TableCell>

                      <TableCell className="min-w-[140px]">
                        {seller.uniquePrincipals > 0 ? (
                          <div className="space-y-1">
                            <div className="inline-flex items-center gap-1.5 font-mono-tabular font-semibold text-foreground">
                              <Star
                                className="h-3.5 w-3.5 fill-amber-500 text-amber-500"
                                aria-hidden="true"
                              />
                              <span>{ratingText} / 5.00</span>
                            </div>
                            <Meter
                              value={ratingPct}
                              min={0}
                              max={100}
                              aria-label={`${seller.sellerDomain} average rating ${ratingText} out of 5`}
                            >
                              <MeterTrack>
                                <MeterIndicator className="bg-amber-500" />
                              </MeterTrack>
                            </Meter>
                          </div>
                        ) : (
                          <span className="font-mono-tabular text-muted-foreground">Unrated</span>
                        )}
                      </TableCell>

                      <TableCell className="font-mono-tabular font-medium text-foreground">
                        {seller.uniquePrincipals}
                      </TableCell>

                      <TableCell>
                        <Badge
                          variant={seller.blockedSybilAttempts > 0 ? 'warning' : 'outline'}
                          className="font-mono-tabular"
                        >
                          {seller.blockedSybilAttempts.toLocaleString()} blocked
                        </Badge>
                      </TableCell>

                      <TableCell
                        data-slot="monetary-amount"
                        className="font-mono-tabular font-medium text-foreground"
                      >
                        {formatEurMinor(seller.totalSettledVolumeMinor)}
                      </TableCell>

                      <TableCell className="font-mono-tabular text-[11px]">
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {seller.releasedCount} released
                        </span>
                        <span className="text-muted-foreground"> · </span>
                        <span
                          className={
                            seller.refundedTimeoutCount > 0
                              ? 'text-amber-700 dark:text-amber-300'
                              : 'text-muted-foreground'
                          }
                        >
                          {seller.refundedTimeoutCount} refunded
                        </span>
                      </TableCell>

                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 font-mono-tabular text-[11px]"
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedBadgeId(seller.sellerBadgeId);
                          }}
                        >
                          {seller.reviews.length}
                          <ChevronRight className="h-3 w-3" aria-hidden="true" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </FramePanel>
      </Frame>

      <Dialog
        open={reviewOpen}
        onOpenChange={(open) => {
          setReviewOpen(open);
          if (!open) {
            setReviewFeedback(null);
          }
        }}
      >
        <DialogPopup className="w-[min(94vw,35rem)]">
          <DialogHeader>
            <DialogTitle>Submit Verified Merchant Review</DialogTitle>
            <DialogDescription>
              Bind a rating to a settled escrow receipt with a domain-scoped Tier 2 identity nullifier signed via Ed25519.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(event) => void handleSubmitReview(event)}
            className="flex flex-1 flex-col overflow-hidden"
          >
            <DialogPanel className="space-y-4">
              {reviewFeedback && (
                <Alert variant={reviewFeedback.variant} className="relative pr-9">
                  <AlertTitle className="font-mono-tabular">{reviewFeedback.title}</AlertTitle>
                  <AlertDescription>
                    <span className="block font-mono-tabular text-[11px]">
                      {reviewFeedback.detail}
                    </span>
                    {reviewFeedback.hint && (
                      <span className="mt-1 block text-[11px]">{reviewFeedback.hint}</span>
                    )}
                  </AlertDescription>
                  <button
                    type="button"
                    onClick={() => setReviewFeedback(null)}
                    aria-label="Dismiss review feedback"
                    className="absolute right-2.5 top-2.5 inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </Alert>
              )}

              <Field>
                <FieldLabel>Settled Escrow Order</FieldLabel>
                {escrowsLoading ? (
                  <Skeleton className="h-9 w-full" />
                ) : escrowsLoadError ? (
                  <Alert variant="error">
                    <AlertTitle>Unable to load settled escrows</AlertTitle>
                    <AlertDescription>{escrowsLoadError}</AlertDescription>
                  </Alert>
                ) : orderSelectItems.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground">
                    No finalized escrow orders (Released, Refunded, or DirectSettled) found for this principal. Settle an order in the Escrow Vault first.
                  </div>
                ) : (
                  <Select
                    items={orderSelectItems}
                    value={selectedOrderValue}
                    onValueChange={(next) => {
                      setSelectedOrderValue(next);
                      setReviewFeedback(null);
                    }}
                    ariaLabel="Settled escrow order"
                    className="h-9 w-full justify-between font-mono-tabular"
                  />
                )}
                {activeOrder && (
                  <FieldDescription className="font-mono-tabular">
                    CIS-8004 badge {activeOrder.sellerBadgeId} · buyer{' '}
                    {shortHash(principalAccount || activeOrder.buyerPrincipal, 8, 6)}
                  </FieldDescription>
                )}
              </Field>

              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel>Rating</FieldLabel>
                  <span className="font-mono-tabular text-xs font-semibold text-foreground">
                    {formatRatingFromBps(ratingStars * 2000)} / 5.00 ·{' '}
                    {(ratingStars * 2000).toLocaleString()} bps
                  </span>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Star rating"
                  className="flex items-center gap-1.5"
                >
                  {STAR_VALUES.map((star) => {
                    const selected = star === ratingStars;
                    const filled = star <= ratingStars;
                    return (
                      <button
                        key={star}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={`${star} ${star === 1 ? 'star' : 'stars'} (${(star * 2000).toLocaleString()} bps)`}
                        onClick={() => setRatingStars(star)}
                        className={cn(
                          'inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border text-xs font-medium transition-[background-color,border-color,color] duration-150',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          selected
                            ? 'border-ring bg-accent text-foreground'
                            : 'border-border bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                        )}
                      >
                        <Star
                          className={cn(
                            'h-3.5 w-3.5',
                            filled ? 'fill-amber-500 text-amber-500' : 'text-muted-foreground',
                          )}
                          aria-hidden="true"
                        />
                        <span className="font-mono-tabular">{star}</span>
                      </button>
                    );
                  })}
                </div>
              </Field>

              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="review-comment">Comment</FieldLabel>
                  <span className="font-mono-tabular text-[10px] text-muted-foreground">
                    {comment.length} / 280
                  </span>
                </div>
                <textarea
                  id="review-comment"
                  rows={2}
                  maxLength={280}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Summarize delivery latency, payload integrity, or SLA timeout outcome"
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </Field>

              <Fieldset className="gap-3 p-3.5">
                <FieldsetLegend>Tier 2 Identity Nullifier Input</FieldsetLegend>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="nullifier-issuer">ID Doc Issuer</FieldLabel>
                    <Input
                      id="nullifier-issuer"
                      value={idDocIssuer}
                      onChange={(e) => setIdDocIssuer(e.target.value)}
                      maxLength={8}
                      required
                      placeholder="GB"
                      className="h-8 font-mono-tabular text-xs uppercase"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="nullifier-doc-no">National ID Number</FieldLabel>
                    <Input
                      id="nullifier-doc-no"
                      value={nationalIdNo}
                      onChange={(e) => setNationalIdNo(e.target.value)}
                      maxLength={64}
                      required
                      placeholder="DOC-2026-001"
                      className="h-8 font-mono-tabular text-xs"
                    />
                  </Field>
                </div>
                <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                  <span>
                    Document attributes are HMAC-SHA256 hashed inside the nullifier verifier and zeroized in memory immediately after signing. No raw identity values are stored.
                  </span>
                </p>
              </Fieldset>
            </DialogPanel>

            <DialogFooter>
              <DialogClose render={<Button variant="ghost" size="sm" />}>Cancel</DialogClose>
              <Button
                type="submit"
                size="sm"
                loading={submitBusy}
                disabled={escrowsLoading || !activeOrder}
              >
                <Fingerprint className="h-3.5 w-3.5" aria-hidden="true" />
                Attest Nullifier &amp; Submit
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      <Drawer
        open={selectedSeller !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedBadgeId(null);
        }}
      >
        <DrawerPopup className="max-w-lg">
          {selectedSeller && (
            <>
              <DrawerHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DrawerTitle className="font-mono-tabular">
                    {selectedSeller.sellerDomain}
                  </DrawerTitle>
                  <Badge variant="success" className="text-[10px]">
                    CIS-8004
                  </Badge>
                </div>
                <DrawerDescription className="font-mono-tabular text-[11px]">
                  Badge {selectedSeller.sellerBadgeId} · Account{' '}
                  {shortHash(selectedSeller.sellerAccount, 10, 6)}
                </DrawerDescription>
              </DrawerHeader>

              <DrawerPanel className="space-y-5">
                <div className="grid grid-cols-2 divide-y divide-border/70 rounded-lg border border-border bg-muted/20 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                  <div className="px-3 py-2.5 sm:border-r-0">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      Rating
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-sm font-semibold text-foreground">
                      {selectedSeller.uniquePrincipals > 0
                        ? `${formatRatingFromBps(selectedSeller.averageRatingBps)} / 5.00`
                        : 'Unrated'}
                    </div>
                  </div>
                  <div className="border-l border-border/70 px-3 py-2.5 sm:border-l-0">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      Principals
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-sm font-semibold text-foreground">
                      {selectedSeller.uniquePrincipals}
                    </div>
                  </div>
                  <div className="px-3 py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      Blocked
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-sm font-semibold text-foreground">
                      {selectedSeller.blockedSybilAttempts.toLocaleString()}
                    </div>
                  </div>
                  <div className="border-l border-border/70 px-3 py-2.5 sm:border-l-0">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      Volume
                    </div>
                    <div className="mt-0.5 truncate font-mono-tabular text-sm font-semibold text-foreground">
                      {formatEurMinor(selectedSeller.totalSettledVolumeMinor, '').trim()}
                    </div>
                  </div>
                </div>

                {(() => {
                  const total =
                    selectedSeller.releasedCount + selectedSeller.refundedTimeoutCount;
                  const pct =
                    total > 0 ? Math.round((selectedSeller.releasedCount / total) * 100) : 0;
                  return (
                    <div className="space-y-1.5 border-b border-border/70 pb-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">SLA Settlement Ratio</span>
                        <span className="font-mono-tabular text-[11px] text-foreground">
                          {selectedSeller.releasedCount} released ·{' '}
                          {selectedSeller.refundedTimeoutCount} refunded
                          {total > 0 ? ` (${pct}%)` : ''}
                        </span>
                      </div>
                      <Meter
                        value={pct}
                        min={0}
                        max={100}
                        aria-label={`${selectedSeller.sellerDomain} SLA release ratio`}
                      >
                        <MeterTrack>
                          <MeterIndicator className="bg-emerald-500" />
                        </MeterTrack>
                      </Meter>
                    </div>
                  );
                })()}

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Verified Reviews ({selectedSeller.reviews.length})
                    </h3>
                  </div>

                  {selectedSeller.reviews.length === 0 ? (
                    <Empty
                      icon={<MessageSquarePlus className="h-5 w-5" aria-hidden="true" />}
                      title="No verified reviews yet"
                      description="Submit a review linked to a settled escrow receipt to record the first nullifier-attested rating for this merchant."
                    />
                  ) : (
                    <ul className="divide-y divide-border/70 rounded-lg border border-border">
                      {selectedSeller.reviews.map((review) => {
                        const reviewStars = formatRatingFromBps(review.ratingBps);
                        const filledCount = Math.round(review.ratingBps / 2000);
                        const copyId = `rev-${review.reviewId}`;
                        return (
                          <li key={review.reviewId} className="space-y-2 px-4 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Badge variant="outline" className="font-mono-tabular text-[10px]">
                                  Order #{review.orderId}
                                </Badge>
                                <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                                  {STAR_VALUES.map((star) => (
                                    <Star
                                      key={star}
                                      className={cn(
                                        'h-3 w-3',
                                        star <= filledCount
                                          ? 'fill-amber-500 text-amber-500'
                                          : 'text-border',
                                      )}
                                      aria-hidden="true"
                                    />
                                  ))}
                                </span>
                                <span className="font-mono-tabular text-xs font-semibold text-foreground">
                                  {reviewStars} / 5.00
                                </span>
                              </div>
                              <span className="font-mono-tabular text-[10px] text-muted-foreground">
                                {formatUtcDateTime(review.createdAtIso)}
                              </span>
                            </div>

                            <p className="text-xs leading-relaxed text-foreground">
                              {review.comment}
                            </p>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px] text-muted-foreground">
                              <span className="font-mono-tabular">
                                Principal {shortHash(review.principalAccount, 8, 6)}
                              </span>
                              <span className="inline-flex items-center gap-1 font-mono-tabular">
                                <span>nullifier:</span>
                                <span
                                  data-slot="crypto-hash"
                                  title={review.identityNullifierHex}
                                  className="text-foreground"
                                >
                                  {shortHash(review.identityNullifierHex, 10, 6)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleCopy(copyId, review.identityNullifierHex)}
                                  aria-label={`Copy nullifier for order #${review.orderId}`}
                                  className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {copiedKey === copyId ? (
                                    <Check
                                      className="h-2.5 w-2.5 text-emerald-700 dark:text-emerald-400"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                                  )}
                                </button>
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </DrawerPanel>

              <DrawerFooter>
                <DrawerClose render={<Button variant="ghost" size="sm" />}>Cancel</DrawerClose>
                <Button
                  size="sm"
                  onClick={() => {
                    const badge = selectedSeller.sellerBadgeId;
                    setSelectedBadgeId(null);
                    openReviewDialog(badge);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Submit Verified Review
                </Button>
              </DrawerFooter>
            </>
          )}
        </DrawerPopup>
      </Drawer>
    </div>
  );
}
