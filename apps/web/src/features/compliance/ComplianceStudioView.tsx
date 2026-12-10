import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileJson,
  FileText,
  Globe,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { api, type AuditEventItem } from '@/lib/api';
import { cn, shortHash } from '@/lib/utils';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  Frame,
  FramePanel,
} from '@/components/ui/card';
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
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
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Input } from '@/components/ui/field';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const CATEGORIES = [
  'ALL',
  'ONBOARDING',
  'DELEGATION',
  'DOMAIN',
  'CONSENT',
  'ESCROW',
  'REPUTATION',
  'RED_TEAM',
  'KILL_SWITCH',
] as const;

function categoryBadgeVariant(category: string): NonNullable<BadgeProps['variant']> {
  switch (category) {
    case 'KILL_SWITCH':
    case 'RED_TEAM':
      return 'destructive';
    case 'ESCROW':
      return 'success';
    case 'CONSENT':
      return 'warning';
    case 'DELEGATION':
    case 'ONBOARDING':
    case 'DOMAIN':
      return 'info';
    default:
      return 'outline';
  }
}

function formatTimestamps(iso: string): { local: string; utc: string; iso: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { local: iso, utc: iso, iso };
  }
  return {
    local: date.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    utc: date.toUTCString(),
    iso,
  };
}

function formatRowTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function ComplianceStudioView({
  principalAccount,
  events,
  category,
  onChangeCategory,
  zkReceiptCount,
  testnetPilot = false,
}: {
  principalAccount: string;
  events: AuditEventItem[];
  category: string;
  onChangeCategory: (next: string) => void;
  zkReceiptCount: number;
  testnetPilot?: boolean;
}) {
  const [busy, setBusy] = useState<'export' | 'verify' | 'tamper' | null>(null);
  const [exportedBundle, setExportedBundle] = useState<Record<string, unknown> | null>(null);
  const [verifyNotice, setVerifyNotice] = useState<{
    variant: 'success' | 'error';
    title: string;
    detail: string;
  } | null>(null);
  const [guardianOpen, setGuardianOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<AuditEventItem | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const outboxQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'webhook-outbox', events.length],
    queryFn: async () => {
      try {
        return await api.webhookOutbox(principalAccount || undefined);
      } catch {
        return { outbox: [], deliveredCount: 0 };
      }
    },
    retry: false,
  });

  const outboxItems = outboxQuery.data?.outbox ?? [];
  const outboxDeliveredCount = outboxQuery.data?.deliveredCount ?? 0;
  const latestOutboxItem = outboxItems[0];

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const filteredEvents = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return events;
    return events.filter((evt) => {
      if (evt.eventId.toLowerCase().includes(query)) return true;
      if (evt.summary.toLowerCase().includes(query)) return true;
      if (evt.category.toLowerCase().includes(query)) return true;
      if (evt.txHash && evt.txHash.toLowerCase().includes(query)) return true;
      return false;
    });
  }, [events, searchQuery]);

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  }

  async function fetchFreshDossier() {
    if (testnetPilot) {
      const hosted = await api.hostedExportDossier();
      if (hosted.ok && hosted.data.bundle) {
        return {
          bundle: hosted.data.bundle,
          pdfByteLength: hosted.data.pdfByteLength ?? 0,
        };
      }
    }
    if (!principalAccount) {
      const hosted = await api.hostedExportDossier();
      if (hosted.ok && hosted.data.bundle) {
        return {
          bundle: hosted.data.bundle,
          pdfByteLength: hosted.data.pdfByteLength ?? 0,
        };
      }
      return null;
    }
    const res = await api.exportDossier(principalAccount);
    if (res.ok) {
      return { bundle: res.data.bundle, pdfByteLength: res.data.pdfByteLength };
    }
    if (res.status === 401 || res.status === 404) {
      const hosted = await api.hostedExportDossier();
      if (hosted.ok && hosted.data.bundle) {
        return {
          bundle: hosted.data.bundle,
          pdfByteLength: hosted.data.pdfByteLength ?? 0,
        };
      }
    }
    return null;
  }

  async function handleExportJson() {
    setBusy('export');
    setVerifyNotice(null);
    try {
      const exported = await fetchFreshDossier();
      if (exported) {
        setExportedBundle(exported.bundle);
        const blob = new Blob([JSON.stringify(exported.bundle, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'clearance-article12-dossier.json';
        a.click();
        URL.revokeObjectURL(url);
        setVerifyNotice({
          variant: 'success',
          title: 'Signed Article 12 JSON dossier exported',
          detail: `Ed25519 + RFC 8785 canonical bundle ready for offline verification (PDF size: ${exported.pdfByteLength.toLocaleString()} bytes).`,
        });
      } else {
        setVerifyNotice({
          variant: 'error',
          title: 'Dossier export unavailable',
          detail: 'Could not generate a signed Article 12 dossier bundle.',
        });
      }
    } catch (err) {
      setVerifyNotice({
        variant: 'error',
        title: 'Dossier export failed',
        detail: err instanceof Error ? err.message : 'Unable to export signed dossier bundle.',
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleVerify(tamper: boolean) {
    setBusy(tamper ? 'tamper' : 'verify');
    try {
      let target = exportedBundle;
      if (!target) {
        const fresh = await fetchFreshDossier();
        if (fresh) {
          target = fresh.bundle;
          setExportedBundle(target);
        }
      }
      if (!target) return;

      const innerDossier =
        typeof target.dossier === 'object' && target.dossier !== null
          ? (target.dossier as Record<string, unknown>)
          : {};
      const payload = tamper
        ? { ...target, dossier: { ...innerDossier, generatedAtIso: '2099-01-01T00:00:00.000Z' } }
        : target;
      const res = await api.verifyDossier(payload);
      if (res.data.valid) {
        setVerifyNotice({
          variant: 'success',
          title: 'Ed25519 signature & SHA-256 hash verified',
          detail: `Recomputed digest ${shortHash(res.data.recomputedSha256Hex, 16, 12)} matches signed header.`,
        });
      } else {
        setVerifyNotice({
          variant: 'error',
          title: 'Tampering detected: signature mismatch',
          detail:
            res.data.reason ??
            `Recomputed digest ${shortHash(res.data.recomputedSha256Hex, 16, 12)} failed verification.`,
        });
      }
    } catch (err) {
      setVerifyNotice({
        variant: 'error',
        title: 'Signature verification request failed',
        detail: err instanceof Error ? err.message : 'Unable to verify dossier signature.',
      });
    } finally {
      setBusy(null);
    }
  }

  const pdfHref = `/api/v1/compliance/export.pdf${
    principalAccount ? `?principal=${encodeURIComponent(principalAccount)}` : ''
  }`;

  const selectedPrincipal = selectedEvent?.principalAccount || principalAccount;
  const selectedTimestamps = selectedEvent ? formatTimestamps(selectedEvent.createdAtIso) : null;
  const selectedPayloadJson = selectedEvent
    ? JSON.stringify(selectedEvent.payload, null, 2)
    : '';

  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="flex flex-col lg:col-span-8">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2.5">
              <div className="space-y-1">
                <CardTitle className="text-[15px]">EU AI Act Article 12 Regulator Dossier</CardTitle>
                <CardDescription>
                  Canonical RFC 8785 JSON and PDF evidence packets signed with Ed25519. Zero raw PII
                  leaves Concordium identity credentials.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="success" className="font-mono-tabular">
                  {zkReceiptCount} Zero-PII ZK Receipt{zkReceiptCount === 1 ? '' : 's'}
                </Badge>
                <Badge variant="info" className="font-mono-tabular">
                  Outbox Delivered · {outboxDeliveredCount}
                </Badge>
              </div>
            </div>
          </CardHeader>

          <CardPanel className="grid flex-1 gap-3 sm:grid-cols-2">
            <div className="rounded-[2px] border border-border/80 bg-muted/25 px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Signed Format
              </div>
              <div className="mt-1 font-mono-tabular text-xs font-semibold text-foreground">
                Ed25519 · RFC 8785
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                Deterministic SHA-256 hash
              </div>
            </div>

            <div className="rounded-[2px] border border-border/80 bg-muted/25 px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Timeline Records
              </div>
              <div className="mt-1 font-mono-tabular text-xs font-semibold text-foreground">
                {events.length} event{events.length === 1 ? '' : 's'}
              </div>
              <div className="mt-0.5 font-mono-tabular text-[11px] text-muted-foreground">
                Scope: {category}
              </div>
            </div>

            <div className="rounded-[2px] border border-border/80 bg-muted/25 px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                PII Invariant
              </div>
              <div className="mt-1 font-mono-tabular text-xs font-semibold text-success-foreground">
                raw_pii_stored = FALSE
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                PostgreSQL CHECK constraint
              </div>
            </div>

            <div className="rounded-[2px] border border-border/80 bg-muted/25 px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Outbox Delivered
              </div>
              <div className="mt-1 font-mono-tabular text-xs font-semibold text-foreground">
                {outboxDeliveredCount} / {outboxItems.length} receipt
                {outboxItems.length === 1 ? '' : 's'}
              </div>
              <div
                className="mt-0.5 truncate font-mono-tabular text-[11px] text-muted-foreground"
                title={latestOutboxItem?.payloadSha256}
              >
                {latestOutboxItem
                  ? `SHA-256 ${shortHash(latestOutboxItem.payloadSha256, 8, 6)}`
                  : 'Transactional webhook log'}
              </div>
            </div>
          </CardPanel>

          <CardFooter className="justify-start gap-2">
            <Button
              size="sm"
              loading={busy === 'export'}
              disabled={!principalAccount || (busy !== null && busy !== 'export')}
              onClick={() => void handleExportJson()}
            >
              <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
              Export Signed JSON
            </Button>
            <a
              href={pdfHref}
              download="clearance-article12-dossier.pdf"
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-border-strong bg-card px-3 text-xs font-medium text-foreground transition-[transform,background-color,border-color,color,opacity] duration-150 ease-[var(--ease-out)] hover:bg-accent active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download PDF
            </a>
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'verify'}
              disabled={!principalAccount || (busy !== null && busy !== 'verify')}
              onClick={() => void handleVerify(false)}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Verify Signature
            </Button>
            <Button
              size="sm"
              variant="destructive-outline"
              loading={busy === 'tamper'}
              disabled={!principalAccount || (busy !== null && busy !== 'tamper')}
              onClick={() => void handleVerify(true)}
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              Test Tamper Detection
            </Button>
          </CardFooter>
        </Card>

        <Card className="flex flex-col lg:col-span-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]">
              <Scale className="h-4 w-4 text-ring" aria-hidden="true" />
              Regulatory Thresholds
            </CardTitle>
            <CardDescription>
              UK Online Safety Act penalty exposure up to{' '}
              <strong className="font-semibold text-foreground">
                £18 million or 10% of qualifying worldwide revenue
              </strong>
              .
            </CardDescription>
          </CardHeader>

          <CardPanel className="flex-1">
            <dl className="space-y-2 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">Court Order Mandate</dt>
                <dd className="font-mono-tabular font-medium text-foreground">2 Jurisdictions</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">Revoker Quorum</dt>
                <dd className="font-mono-tabular font-medium text-foreground">2-of-3 Law Firms</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">Statutory Record</dt>
                <dd className="font-mono-tabular font-medium text-foreground">Art. 12 Event Log</dd>
              </div>
            </dl>
          </CardPanel>

          <CardFooter>
            <Dialog open={guardianOpen} onOpenChange={setGuardianOpen}>
              <DialogTrigger render={<Button variant="outline" size="sm" className="w-full" />}>
                Privacy Guardian Escalation Packet
              </DialogTrigger>
              <DialogPopup>
                <DialogHeader>
                  <DialogTitle>Privacy Guardian Judicial Escalation Packet</DialogTitle>
                  <DialogDescription>
                    Concordium Anonymity Revokers never decrypt credentials without dual-jurisdiction
                    legal compulsion.
                  </DialogDescription>
                </DialogHeader>
                <DialogPanel className="space-y-3 text-xs">
                  <div className="space-y-2.5 rounded-[2px] border border-border bg-muted/30 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">Quorum Threshold</span>
                      <Badge variant="info" className="font-mono-tabular">
                        2-of-3 Independent Law Firms
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">Court Mandate</span>
                      <span className="font-mono-tabular text-foreground">
                        2-Jurisdiction Signed Court Order
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">Storage Constraint</span>
                      <span className="font-mono-tabular font-medium text-success-foreground">
                        raw_pii_stored = FALSE (CHECK)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
                      <span className="font-medium text-foreground">UK Statutory Penalty</span>
                      <span className="font-mono-tabular text-muted-foreground">
                        £18 million or 10% of qualifying worldwide revenue
                      </span>
                    </div>
                  </div>
                  <p className="leading-relaxed text-muted-foreground">
                    This packet exports only public credential registration IDs, finalized
                    Concordium block hashes, and the Ed25519-signed Article 12 timeline for
                    submission to authorized Anonymity Revokers.
                  </p>
                </DialogPanel>
                <DialogFooter>
                  <DialogClose render={<Button variant="ghost" size="sm" />}>Cancel</DialogClose>
                  <Button
                    size="sm"
                    disabled={!principalAccount}
                    onClick={() => {
                      setGuardianOpen(false);
                      void handleExportJson();
                    }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Generate Evidence Bundle
                  </Button>
                </DialogFooter>
              </DialogPopup>
            </Dialog>
          </CardFooter>
        </Card>
      </div>

      {verifyNotice && (
        <Alert variant={verifyNotice.variant} className="flex-row items-start justify-between gap-3">
          <div className="space-y-1">
            <AlertTitle className="flex items-center gap-2">
              {verifyNotice.variant === 'success' ? (
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              {verifyNotice.title}
            </AlertTitle>
            <AlertDescription className="font-mono-tabular">{verifyNotice.detail}</AlertDescription>
          </div>
          <button
            type="button"
            aria-label="Dismiss verification notice"
            onClick={() => setVerifyNotice(null)}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-80 transition-[opacity,background-color] duration-150 hover:bg-background/30 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </Alert>
      )}

      <Frame>
        <FramePanel>
          <div className="flex flex-col gap-3 border-b border-border/70 px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  Immutable Audit Timeline
                </h2>
                <Badge variant="secondary" className="font-mono-tabular text-[10px]">
                  {searchQuery.trim()
                    ? `${filteredEvents.length} of ${events.length}`
                    : `${events.length} total`}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Every delegation, checkout, kill-switch epoch bump, and blocked attack. Select any
                row to inspect forensic metadata.
              </p>
            </div>

            <div className="relative w-full lg:w-72">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search audit events"
                placeholder="Filter by ID, summary, tx, category…"
                className="h-8 pl-8 pr-8 text-xs placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear audit search"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div
            role="group"
            aria-label="Audit category filters"
            className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-muted/20 px-4 py-2.5"
          >
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeCategory(cat)}
                  className={cn(
                    'cursor-pointer rounded-md border px-2.5 py-1 font-mono-tabular text-[10px] font-medium',
                    'transition-[background-color,border-color,color] duration-150',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'border-border-strong bg-card text-foreground'
                      : 'border-border bg-muted/40 text-muted-foreground hover:bg-card/80 hover:text-foreground',
                  )}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Event ID</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Summary</TableHead>
                <TableHead>Tx Hash</TableHead>
                <TableHead>Timestamp</TableHead>
                <TableHead className="w-8 text-right">
                  <span className="sr-only">Inspect</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredEvents.map((evt) => {
                const isSelected = selectedEvent?.eventId === evt.eventId;
                return (
                  <TableRow
                    key={evt.eventId}
                    onClick={() => setSelectedEvent(evt)}
                    className={cn(
                      'cursor-pointer',
                      isSelected && 'bg-accent/60 hover:bg-accent/70',
                    )}
                  >
                    <TableCell className="whitespace-nowrap">
                      <button
                        type="button"
                        aria-label={`Inspect audit event ${evt.eventId}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedEvent(evt);
                        }}
                        className="cursor-pointer rounded font-mono-tabular text-[11px] font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {evt.eventId}
                      </button>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={categoryBadgeVariant(evt.category)}
                        className="font-mono-tabular text-[10px]"
                      >
                        {evt.category}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-foreground">{evt.summary}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono-tabular text-[11px] text-muted-foreground">
                      {evt.txHash ? shortHash(evt.txHash, 8, 6) : 'Off-chain'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono-tabular text-[11px] text-muted-foreground">
                      {formatRowTime(evt.createdAtIso)}
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      <ChevronRight className="ml-auto h-3.5 w-3.5" aria-hidden="true" />
                    </TableCell>
                  </TableRow>
                );
              })}

              {filteredEvents.length === 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="py-10 text-center">
                    <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
                      <span>
                        {searchQuery.trim()
                          ? `No audit events match "${searchQuery.trim()}" in ${category}.`
                          : `No audit events recorded in category ${category}.`}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {searchQuery.trim() && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setSearchQuery('')}
                          >
                            Clear search
                          </Button>
                        )}
                        {category !== 'ALL' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => onChangeCategory('ALL')}
                          >
                            Show all categories
                          </Button>
                        )}
                      </div>
                    </div>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </FramePanel>
      </Frame>

      <Drawer
        open={selectedEvent !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedEvent(null);
            setCopiedKey(null);
          }
        }}
      >
        {selectedEvent && selectedTimestamps && (
          <DrawerPopup className="max-w-lg">
            <div data-slot="forensic-drawer" className="flex min-h-0 flex-1 flex-col">
              <DrawerHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={categoryBadgeVariant(selectedEvent.category)}
                    className="font-mono-tabular text-[10px]"
                  >
                    {selectedEvent.category}
                  </Badge>
                  <Badge variant="outline" className="font-mono-tabular text-[10px]">
                    {selectedEvent.eventId}
                  </Badge>
                </div>
                <DrawerTitle className="mt-1">Forensic Audit Event</DrawerTitle>
                <DrawerDescription>{selectedEvent.summary}</DrawerDescription>
              </DrawerHeader>

              <DrawerPanel className="space-y-4 text-xs">
                <section
                  aria-labelledby="forensic-timestamps-heading"
                  className="space-y-2 rounded-[2px] border border-border bg-muted/25 p-3.5"
                >
                  <h3
                    id="forensic-timestamps-heading"
                    className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    <Clock className="h-3.5 w-3.5 text-ring" aria-hidden="true" />
                    Timestamps
                  </h3>
                  <dl className="space-y-2 text-[11px]">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">Local</dt>
                      <dd className="font-mono-tabular text-foreground">
                        {selectedTimestamps.local}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">UTC</dt>
                      <dd className="font-mono-tabular text-foreground">
                        {selectedTimestamps.utc}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/60 pt-2">
                      <dt className="text-muted-foreground">ISO-8601</dt>
                      <dd className="break-all font-mono-tabular font-medium text-foreground">
                        {selectedTimestamps.iso}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section
                  aria-labelledby="forensic-who-heading"
                  className="space-y-2 rounded-[2px] border border-border bg-muted/25 p-3.5"
                >
                  <h3
                    id="forensic-who-heading"
                    className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    <UserCheck className="h-3.5 w-3.5 text-ring" aria-hidden="true" />
                    Who
                  </h3>
                  <dl className="space-y-2.5 text-[11px]">
                    <div className="space-y-0.5">
                      <dt className="text-muted-foreground">Actor</dt>
                      <dd className="break-all font-mono-tabular text-foreground">
                        {selectedEvent.actor ?? selectedPrincipal}
                      </dd>
                    </div>
                    <div className="space-y-0.5">
                      <dt className="text-muted-foreground">Principal Account</dt>
                      <dd className="break-all font-mono-tabular text-foreground">
                        {selectedPrincipal}
                      </dd>
                    </div>
                    <div className="space-y-0.5 border-t border-border/60 pt-2">
                      <dt className="text-muted-foreground">Principal DID</dt>
                      <dd className="break-all font-mono-tabular text-foreground">
                        {`did:ccd:testnet:acc:${selectedPrincipal}`}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section
                  aria-labelledby="forensic-what-heading"
                  className="space-y-2.5 rounded-[2px] border border-border bg-muted/25 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3
                      id="forensic-what-heading"
                      className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      <FileText className="h-3.5 w-3.5 text-ring" aria-hidden="true" />
                      What
                    </h3>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => void copyText('payload', selectedPayloadJson)}
                    >
                      {copiedKey === 'payload' ? (
                        <>
                          <Check className="h-3 w-3 text-success-foreground" aria-hidden="true" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Copy JSON
                        </>
                      )}
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={categoryBadgeVariant(selectedEvent.category)}
                      className="font-mono-tabular text-[10px]"
                    >
                      {selectedEvent.category}
                    </Badge>
                    <span className="text-xs text-foreground">{selectedEvent.summary}</span>
                  </div>

                  <pre className="max-h-56 overflow-auto rounded-[2px] border border-border bg-background/80 p-3 font-mono-tabular text-[11px] leading-relaxed text-foreground">
                    {selectedPayloadJson}
                  </pre>
                </section>

                <section
                  aria-labelledby="forensic-where-heading"
                  className="space-y-2 rounded-[2px] border border-border bg-muted/25 p-3.5"
                >
                  <h3
                    id="forensic-where-heading"
                    className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    <Globe className="h-3.5 w-3.5 text-ring" aria-hidden="true" />
                    Where
                  </h3>
                  <dl className="space-y-2.5 text-[11px]">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">Network</dt>
                      <dd className="font-mono-tabular text-foreground">
                        {selectedEvent.network ?? 'concordium:testnet'}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">Resource</dt>
                      <dd className="break-all font-mono-tabular text-foreground">
                        {selectedEvent.resource ?? '—'}
                      </dd>
                    </div>
                    <div className="space-y-0.5 border-t border-border/60 pt-2">
                      <dt className="text-muted-foreground">Transaction Hash</dt>
                      <dd className="break-all font-mono-tabular text-foreground">
                        {selectedEvent.txHash ?? 'Off-chain / Pre-tx block'}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                      <dt className="text-muted-foreground">PII Check</dt>
                      <dd className="font-mono-tabular font-medium text-success-foreground">
                        raw_pii_stored: false
                      </dd>
                    </div>
                  </dl>
                </section>
              </DrawerPanel>

              <DrawerFooter>
                <DrawerClose render={<Button variant="ghost" size="sm" />}>Cancel</DrawerClose>
                <Button
                  size="sm"
                  onClick={() =>
                    void copyText('event', JSON.stringify(selectedEvent, null, 2))
                  }
                >
                  {copiedKey === 'event' ? (
                    <>
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Copied Record
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy Full Record
                    </>
                  )}
                </Button>
              </DrawerFooter>
            </div>
          </DrawerPopup>
        )}
      </Drawer>
    </div>
  );
}
