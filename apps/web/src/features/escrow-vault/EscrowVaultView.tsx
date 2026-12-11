import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Clock,
  Copy,
  Lock,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldX,
  Vault,
  X,
} from 'lucide-react';
import { api, type EscrowItem } from '@/lib/api';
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
import { Alert, AlertDescription, AlertTitle, Empty, Kbd } from '@/components/ui/feedback';
import { Field, FieldDescription, FieldLabel, Input, Slider } from '@/components/ui/field';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import { Select, type SelectOption } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

type StatusFilter = 'all' | 'locked' | 'timeout_ready' | 'released' | 'refunded' | 'direct_plt';
type MerchantOption = 'acme-data.io' | 'bad-feed.io' | 'clearance.cv';

interface NoticeState {
  receipt?: string;
  variant: 'success' | 'error' | 'info';
  title: string;
  detail: string;
}

interface ComputedEscrow {
  item: EscrowItem;
  isActive: boolean;
  totalSecs: number;
  remainingSecs: number;
  isRefundable: boolean;
  slaPct: number;
}

const SAMPLE_VALID_PAYLOAD =
  '{"telemetry_records":[{"station":"EGLL","visibilityM":9950,"qnhHpa":1016}]}';

const AMOUNT_PRESETS_EUR: readonly number[] = [15, 25, 50, 100];

const MERCHANT_OPTIONS: readonly SelectOption<MerchantOption>[] = [
  { value: 'acme-data.io', label: 'acme-data.io · Verified Telemetry Feed' },
  { value: 'bad-feed.io', label: 'bad-feed.io · SLA Timeout Test Merchant' },
];

const RAIL_OPTIONS: readonly SelectOption<EscrowItem['rail']>[] = [
  { value: 'cis2_teurq_escrow', label: 'tEURQ CIS-2 Escrow (cis2_teurq_escrow)' },
  { value: 'native_ccd_escrow', label: 'Native CCD Escrow (native_ccd_escrow)' },
  { value: 'plt_direct', label: 'Direct PLT EURQ (plt_direct)' },
];

const FILTER_DEFS: ReadonlyArray<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'locked', label: 'Locked' },
  { id: 'timeout_ready', label: 'Timeout Ready' },
  { id: 'released', label: 'Released' },
  { id: 'refunded', label: 'Refunded' },
  { id: 'direct_plt', label: 'Direct PLT' },
];

function railLabel(rail: EscrowItem['rail']): string {
  switch (rail) {
    case 'plt_direct':
      return 'PLT Direct';
    case 'native_ccd_escrow':
      return 'CCD Escrow';
    default:
      return 'tEURQ CIS-2';
  }
}

function railCurrency(rail: EscrowItem['rail']): string {
  switch (rail) {
    case 'plt_direct':
      return 'EURQ';
    case 'native_ccd_escrow':
      return 'CCD';
    default:
      return 'tEURQ';
  }
}

function formatCountdown(secs: number): string {
  if (secs <= 0) return '0s';
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

function formatUtcTimestamp(iso: string | null): string {
  if (!iso) return 'Pending';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

async function computeSha256Hex(value: string): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const bytes = new TextEncoder().encode(value);
  const buffer = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

function deriveEscrowState(item: EscrowItem, nowMs: number): ComputedEscrow {
  const isActive = item.status === 'Locked' || item.status === 'Committed';
  const deadlineMs = Date.parse(item.deadlineIso);
  const lockedMs = Date.parse(item.lockedAtIso);
  const totalSecs =
    !Number.isNaN(deadlineMs) && !Number.isNaN(lockedMs)
      ? Math.max(1, Math.round((deadlineMs - lockedMs) / 1000))
      : Math.max(1, item.slaTotalSeconds);
  const remainingSecs = isActive
    ? Number.isNaN(deadlineMs)
      ? Math.max(0, item.slaRemainingSeconds)
      : Math.max(0, Math.round((deadlineMs - nowMs) / 1000))
    : 0;
  const isRefundable = isActive && (item.refundable || remainingSecs === 0);
  const slaPct = isActive
    ? Math.min(100, Math.max(0, Math.round((remainingSecs / totalSecs) * 100)))
    : 0;

  return { item, isActive, totalSecs, remainingSecs, isRefundable, slaPct };
}

function statusBadgeVariant(
  entry: ComputedEscrow,
): 'success' | 'info' | 'destructive' | 'warning' {
  const { status } = entry.item;
  if (status === 'Released' || status === 'DirectSettled') return 'success';
  if (status === 'Refunded') return 'info';
  if (entry.isRefundable) return 'destructive';
  if (status === 'Committed') return 'info';
  return 'warning';
}

function statusLabel(entry: ComputedEscrow): string {
  if (entry.isRefundable) return 'Timeout Ready';
  if (entry.item.status === 'DirectSettled') return 'Direct PLT';
  return entry.item.status;
}

function matchesFilter(entry: ComputedEscrow, filter: StatusFilter): boolean {
  switch (filter) {
    case 'locked':
      return entry.isActive && !entry.isRefundable;
    case 'timeout_ready':
      return entry.isRefundable;
    case 'released':
      return entry.item.status === 'Released';
    case 'refunded':
      return entry.item.status === 'Refunded';
    case 'direct_plt':
      return entry.item.status === 'DirectSettled' || entry.item.rail === 'plt_direct';
    default:
      return true;
  }
}

function DigestRow({
  label,
  value,
  emptyLabel = 'Not recorded',
  monoFull = false,
  copiedKey,
  copyId,
  onCopy,
}: {
  label: string;
  value: string | null;
  emptyLabel?: string;
  monoFull?: boolean;
  copiedKey: string | null;
  copyId: string;
  onCopy: (id: string, text: string) => void;
}) {
  const copied = copiedKey === copyId;
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-xs">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5">
        {value ? (
          <>
            <span
              data-slot="crypto-hash"
              title={value}
              className="truncate font-mono-tabular text-[11px] text-foreground"
            >
              {monoFull ? value : shortHash(value, 12, 8)}
            </span>
            <button
              type="button"
              onClick={() => onCopy(copyId, value)}
              aria-label={`Copy ${label}`}
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {copied ? (
                <Check className="h-3 w-3 text-success-foreground" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
          </>
        ) : (
          <span className="font-mono-tabular text-[11px] text-muted-foreground">{emptyLabel}</span>
        )}
      </dd>
    </div>
  );
}

export function EscrowVaultView({
  escrows,
  contract,
  principalAccount,
  onChanged,
  testnetPilot = false,
}: {
  escrows: EscrowItem[];
  contract?: string;
  principalAccount?: string;
  onChanged: () => void;
  testnetPilot?: boolean;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [customPayload, setCustomPayload] = useState(SAMPLE_VALID_PAYLOAD);
  const [payloadDigestPreview, setPayloadDigestPreview] = useState<string | null>(null);
  const [drawerNotice, setDrawerNotice] = useState<NoticeState | null>(null);

  const [lockOpen, setLockOpen] = useState(false);
  const fleet = useQuery({ queryKey: ['hosted', 'overview'], queryFn: api.hostedOverview, enabled: testnetPilot });
  const [checkoutAlias, setCheckoutAlias] = useState('');
  const activeAgents = fleet.data?.agents.filter(a => !a.revoked) ?? [];
  const checkoutAgent = activeAgents.find(a => a.alias === checkoutAlias) ?? activeAgents[0];
  const [lockDomain, setLockDomain] = useState<MerchantOption>(testnetPilot ? 'clearance.cv' : 'acme-data.io');
  const [lockAmountEur, setLockAmountEur] = useState('25');
  const [lockSlaSecs, setLockSlaSecs] = useState(60);
  const [lockRail, setLockRail] = useState<EscrowItem['rail']>('cis2_teurq_escrow');
  const [lockError, setLockError] = useState<string | null>(null);
  const [lockPending, setLockPending] = useState(false);

  const resolvedPrincipal = principalAccount || escrows[0]?.buyerPrincipal || '';
  const contractLabel = contract ?? (testnetPilot ? '13378,0' : '12852,0');

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const computedEscrows = useMemo(
    () => escrows.map((item) => deriveEscrowState(item, nowMs)),
    [escrows, nowMs],
  );

  const metrics = useMemo(() => {
    let lockedMinor = 0;
    let lockedCount = 0;
    let releasedMinor = 0;
    let releasedCount = 0;
    let refundableMinor = 0;
    let refundableCount = 0;

    for (const entry of computedEscrows) {
      if (entry.isRefundable) {
        refundableMinor += entry.item.amountMinor;
        refundableCount += 1;
      } else if (entry.isActive) {
        lockedMinor += entry.item.amountMinor;
        lockedCount += 1;
      } else if (
        entry.item.status === 'Released' ||
        entry.item.status === 'DirectSettled'
      ) {
        releasedMinor += entry.item.amountMinor;
        releasedCount += 1;
      }
    }

    return {
      lockedMinor,
      lockedCount,
      releasedMinor,
      releasedCount,
      refundableMinor,
      refundableCount,
    };
  }, [computedEscrows]);

  const filterCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      all: computedEscrows.length,
      locked: 0,
      timeout_ready: 0,
      released: 0,
      refunded: 0,
      direct_plt: 0,
    };
    for (const entry of computedEscrows) {
      if (entry.isActive && !entry.isRefundable) counts.locked += 1;
      if (entry.isRefundable) counts.timeout_ready += 1;
      if (entry.item.status === 'Released') counts.released += 1;
      if (entry.item.status === 'Refunded') counts.refunded += 1;
      if (entry.item.status === 'DirectSettled' || entry.item.rail === 'plt_direct') {
        counts.direct_plt += 1;
      }
    }
    return counts;
  }, [computedEscrows]);

  const filteredEscrows = useMemo(() => {
    const raw = searchQuery.trim().toLowerCase();
    const numericTerm = raw.startsWith('#') ? raw.slice(1) : raw;
    return computedEscrows.filter((entry) => {
      if (!matchesFilter(entry, statusFilter)) return false;
      if (!raw) return true;
      const orderStr = String(entry.item.orderId);
      const hashOrder = `#${orderStr}`;
      return (
        orderStr.includes(numericTerm) ||
        hashOrder.includes(raw) ||
        entry.item.sellerDomain.toLowerCase().includes(raw)
      );
    });
  }, [computedEscrows, statusFilter, searchQuery]);

  const selectedEntry = useMemo(
    () =>
      selectedOrderId === null
        ? null
        : (computedEscrows.find((e) => e.item.orderId === selectedOrderId) ?? null),
    [computedEscrows, selectedOrderId],
  );

  const selectedFilteredIndex = useMemo(
    () =>
      selectedOrderId === null
        ? -1
        : filteredEscrows.findIndex((e) => e.item.orderId === selectedOrderId),
    [filteredEscrows, selectedOrderId],
  );

  useEffect(() => {
    if (selectedOrderId === null) return;
    let cancelled = false;
    void computeSha256Hex(customPayload).then((hex) => {
      if (!cancelled) setPayloadDigestPreview(hex);
    });
    return () => {
      cancelled = true;
    };
  }, [customPayload, selectedOrderId]);

  useEffect(() => {
    if (selectedOrderId === null || filteredEscrows.length === 0) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (isEditableTarget(event.target)) return;

      const currentIdx = filteredEscrows.findIndex((e) => e.item.orderId === selectedOrderId);
      if (currentIdx === -1) return;

      const nextIdx =
        event.key === 'ArrowDown'
          ? Math.min(filteredEscrows.length - 1, currentIdx + 1)
          : Math.max(0, currentIdx - 1);

      const target = filteredEscrows[nextIdx];
      if (target && target.item.orderId !== selectedOrderId) {
        event.preventDefault();
        setSelectedOrderId(target.item.orderId);
        setDrawerNotice(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedOrderId, filteredEscrows]);

  const handleCopy = useCallback((id: string, text: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(id);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === id ? null : current));
      }, 1500);
    });
  }, []);

  const openReceiptDrawer = useCallback((orderId: number) => {
    setSelectedOrderId(orderId);
    setDrawerNotice(null);
    setCustomPayload(SAMPLE_VALID_PAYLOAD);
  }, []);

  async function handleReveal(
    orderId: number,
    payload: string,
    label: string,
    options?: { commitFirst?: boolean; fromDrawer?: boolean; currentItem?: EscrowItem },
  ) {
    setBusyKey(`${orderId}:${label}`);
    setNotice(null);
    if (options?.fromDrawer) {
      setDrawerNotice(null);
    }

    try {
      const targetItem = options?.currentItem;
      const payloadByteLen = new TextEncoder().encode(payload).byteLength;
      const hasRequiredMarker =
        !targetItem?.requiredFieldMarker || payload.includes(targetItem.requiredFieldMarker);

      if (
        options?.commitFirst &&
        targetItem?.status === 'Locked' &&
        !targetItem.committedPayloadSha256 &&
        payloadByteLen >= 16 &&
        hasRequiredMarker
      ) {
        const digest = await computeSha256Hex(payload);
        if (digest) {
          const commitRes = await api.commitEscrow(orderId, digest);
          if (!commitRes.ok) {
            const errNotice: NoticeState = {
              variant: 'error',
              title: `Commit rejected for Order #${orderId}: ${commitRes.data.code ?? 'COMMIT_FAILED'}`,
              detail: commitRes.data.message ?? 'Unable to record SHA-256 commitment on-chain.',
            };
            setNotice(errNotice);
            if (options.fromDrawer) setDrawerNotice(errNotice);
            onChanged();
            return;
          }
        }
      }

      const res = await api.revealEscrow(orderId, payload);
      if (res.ok && res.data.escrow) {
        const okNotice: NoticeState = {
          variant: 'success',
          title: `Released Order #${orderId} after on-chain SHA-256 check`,
          detail: `Verified preimage digest ${shortHash(res.data.escrow.revealedPayloadSha256 ?? '', 14, 10)}.`,
        };
        setNotice(okNotice);
        if (options?.fromDrawer) setDrawerNotice(okNotice);
      } else {
        const failNotice: NoticeState = {
          variant: 'error',
          title: `Reverted Order #${orderId}: ${res.data.code ?? 'ESCROW_PREIMAGE_MISMATCH'}`,
          detail:
            res.data.message ??
            'Payload failed length, required marker, or SHA-256 verification. Funds remain locked.',
        };
        setNotice(failNotice);
        if (options?.fromDrawer) setDrawerNotice(failNotice);
      }
      onChanged();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRefund(orderId: number, fromDrawer = false) {
    setBusyKey(`${orderId}:refund`);
    setNotice(null);
    if (fromDrawer) {
      setDrawerNotice(null);
    }

    try {
      if (testnetPilot) {
        const res = await api.hostedTimeoutRefund(true, String(orderId));
        if (res.ok && res.data.run?.state === 'refunded') {
          const tx = String(res.data.run.details.refundTxHash ?? res.data.run.details.lockTxHash ?? '');
          const okNotice: NoticeState = {
            variant: 'success',
            title: `Claimed 100% SLA timeout refund on Concordium Testnet (Order #${res.data.run.orderId})`,
            detail: `Returned ${formatEurMinor(Number(res.data.run.amountMinor))} · tx ${shortHash(tx, 10, 8)}.`,
          };
          setNotice(okNotice);
          if (fromDrawer) setDrawerNotice(okNotice);
        } else {
          const failNotice: NoticeState = {
            variant: 'error',
            title: `Testnet refund rejected for Order #${orderId}`,
            detail: res.data.message ?? 'SLA window has not yet expired.',
          };
          setNotice(failNotice);
          if (fromDrawer) setDrawerNotice(failNotice);
        }
        onChanged();
        return;
      }
      const res = await api.refundEscrow(orderId);
      if (res.ok && res.data.escrow) {
        const okNotice: NoticeState = {
          variant: 'success',
          title: `Claimed 100% SLA timeout refund for Order #${orderId}`,
          detail: `Returned ${formatEurMinor(res.data.escrow.amountMinor)} to Principal treasury.`,
        };
        setNotice(okNotice);
        if (fromDrawer) setDrawerNotice(okNotice);
      } else {
        const failNotice: NoticeState = {
          variant: 'error',
          title: `Refund rejected for Order #${orderId}`,
          detail: res.data.message ?? 'SLA window has not yet expired.',
        };
        setNotice(failNotice);
        if (fromDrawer) setDrawerNotice(failNotice);
      }
      onChanged();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReapExpired() {
    setBusyKey('reap-expired');
    setNotice(null);
    try {
      if (testnetPilot) {
        const res = await api.hostedTimeoutRefund(true);
        if (res.ok && res.data.run?.state === 'refunded') {
          const tx = String(res.data.run.details.refundTxHash ?? '');
          setNotice({
            variant: 'success',
            title: `Executed Concordium Testnet SLA timeout refund (Order #${res.data.run.orderId})`,
            detail: `Reclaimed ${formatEurMinor(Number(res.data.run.amountMinor))} on-chain · tx ${shortHash(tx, 10, 8)}.`,
          });
        } else {
          setNotice({
            variant: 'error',
            title: 'Testnet timeout reclaim rejected',
            detail: res.data.message ?? 'Unable to reclaim Testnet escrow.',
          });
        }
        onChanged();
        return;
      }
      const targetPrincipal = principalAccount || resolvedPrincipal || undefined;
      const res = await api.reapExpiredEscrows(targetPrincipal);
      if (res.ok) {
        const count = res.data.refundedCount;
        setNotice({
          variant: count > 0 ? 'success' : 'info',
          title:
            count > 0
              ? `Reclaimed ${count} expired order(s): ${formatEurMinor(res.data.refundedMinor)} returned to treasury`
              : 'No expired escrow locks ready for reclamation',
          detail:
            count > 0
              ? `Refunded ${res.data.refundedOrderIds.map((id) => `#${id}`).join(', ')} · €0.00 user gas.`
              : 'All active locks remain within their SLA delivery window.',
        });
      } else {
        setNotice({
          variant: 'error',
          title: 'Batch timeout reclaim rejected',
          detail: res.data.message ?? `Unable to reap expired escrows (HTTP ${res.status}).`,
        });
      }
      onChanged();
    } catch {
      setNotice({
        variant: 'error',
        title: 'Network error',
        detail: 'Could not reach the Clearance API to reclaim expired escrows.',
      });
    } finally {
      setBusyKey(null);
    }
  }

  function handleLockOpenChange(open: boolean) {
    setLockOpen(open);
    if (open) {
      setLockError(null);
    }
  }

  async function handleLockSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLockError(null);

    const parsedEur = Number(lockAmountEur);
    if (!Number.isFinite(parsedEur) || parsedEur <= 0) {
      setLockError('Enter a positive EUR amount greater than 0.');
      return;
    }

    const clampedSla = Math.min(300, Math.max(30, Math.round(lockSlaSecs)));
    const amountMinor = Math.round(parsedEur * 1_000_000);

    setLockPending(true);
    try {
      if (testnetPilot) {
        if (!checkoutAgent) throw new Error('Select an active agent');
        const terms = { agentAlias: checkoutAgent.alias, merchantDomain: lockDomain, amountMinor: String(amountMinor) };
        const res = amountMinor > Number(checkoutAgent.perTxCapMinor)
          ? await api.hostedOverCapOrder(terms)
          : await api.hostedUnderCapOrder(terms);
        if (res.ok && res.data.run) {
          setLockOpen(false);
          setNotice({
            variant: 'success',
            title:
              res.data.run.state === 'refunded'
                ? `Locked & Reclaimed Timeout Order #${res.data.run.orderId} on Testnet`
                : res.data.run.state === 'pending_approval'
                  ? `Order #${res.data.run.orderId} Held in Approvals (above the agent spending limit)`
                  : `Locked, Committed & Released Order #${res.data.run.orderId} on Testnet`,
            receipt: String(res.data.run.details.ccdscanUrl ?? ''),
            detail: `${formatEurMinor(Number(res.data.run.amountMinor), 'tEURQ')} · <13378,0> clearance_escrow.`,
          });
          onChanged();
        } else {
          setLockError(res.data.message ?? 'Unable to execute Testnet escrow transaction.');
        }
        return;
      }
      const res = await api.lockEscrow({
        principalAccount: resolvedPrincipal,
        sellerDomain: lockDomain,
        amountMinor,
        rail: lockRail,
        slaDurationSecs: clampedSla,
      });

      if (res.ok && res.data.escrow) {
        const created = res.data.escrow;
        setLockOpen(false);
        setNotice({
          variant: 'success',
          title:
            created.status === 'DirectSettled'
              ? `Settled Direct PLT Order #${created.orderId}`
              : `Locked Safe-Deposit Order #${created.orderId} (${clampedSla}s SLA)`,
          detail: `${formatEurMinor(created.amountMinor, railCurrency(created.rail))} · ${created.sellerDomain} · ${railLabel(created.rail)} · €0.00 user gas.`,
        });
        onChanged();
      } else {
        setLockError(
          res.data.message ??
            `Unable to lock escrow (${res.data.code ?? `HTTP ${res.status}`}).`,
        );
      }
    } finally {
      setLockPending(false);
    }
  }

  const customPayloadBytes = useMemo(
    () => new TextEncoder().encode(customPayload).byteLength,
    [customPayload],
  );
  const customMarkerOk = selectedEntry
    ? !selectedEntry.item.requiredFieldMarker ||
      customPayload.includes(selectedEntry.item.requiredFieldMarker)
    : false;
  const parsedLockEur = Number(lockAmountEur);
  const validLockEur = Number.isFinite(parsedLockEur) && parsedLockEur > 0 ? parsedLockEur : 0;

  return (
    <div className="space-y-5">
      {notice && (
        <Alert variant={notice.variant} className="relative pr-10">
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>{notice.detail} {notice.receipt && <a href={notice.receipt} target="_blank" rel="noreferrer">View receipt</a>}</AlertDescription>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notification"
            className="absolute right-2.5 top-2.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </Alert>
      )}

      <section
        aria-label="Escrow vault metrics"
        className="grid grid-cols-1 divide-y divide-border rounded-[2px] border border-border bg-card sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x"
      >
        <div className="flex flex-col justify-between gap-1 px-5 py-4 sm:border-b sm:border-r sm:border-border/70 lg:border-b-0 lg:border-r-0">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Locked in Vault
          </span>
          <span
            data-slot="monetary-amount"
            className="font-mono-tabular text-lg font-semibold tracking-tight text-foreground"
          >
            {formatEurMinor(metrics.lockedMinor, 'tEURQ')}
          </span>
          <span className="font-mono-tabular text-[11px] text-muted-foreground">
            {metrics.lockedCount} active {metrics.lockedCount === 1 ? 'order' : 'orders'}
          </span>
        </div>

        <div className="flex flex-col justify-between gap-1 px-5 py-4 sm:border-b sm:border-border/70 lg:border-b-0">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Released Volume
          </span>
          <span
            data-slot="monetary-amount"
            className="font-mono-tabular text-lg font-semibold tracking-tight text-foreground"
          >
            {formatEurMinor(metrics.releasedMinor, 'tEURQ')}
          </span>
          <span className="font-mono-tabular text-[11px] text-success-foreground">
            {metrics.releasedCount} settled {metrics.releasedCount === 1 ? 'receipt' : 'receipts'}
          </span>
        </div>

        <div className="flex flex-col justify-between gap-1 px-5 py-4 sm:border-r sm:border-border/70 lg:border-r-0">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Timeout Refundable
          </span>
          <span
            data-slot="monetary-amount"
            className={cn(
              'font-mono-tabular text-lg font-semibold tracking-tight',
              metrics.refundableCount > 0
                ? 'text-critical-fg'
                : 'text-foreground',
            )}
          >
            {formatEurMinor(metrics.refundableMinor, 'tEURQ')}
          </span>
          <span className="font-mono-tabular text-[11px] text-muted-foreground">
            {metrics.refundableCount > 0
              ? `${metrics.refundableCount} eligible for 100% reclaim`
              : 'No expired locks'}
          </span>
        </div>

        <div className="flex flex-col justify-between gap-1 px-5 py-4">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Settlement Contract
          </span>
          <span
            data-slot="contract-index"
            className="font-mono-tabular text-lg font-semibold tracking-tight text-foreground"
          >
            Contract &lt;{contractLabel}&gt;
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-success-foreground" aria-hidden="true" />
            1s SLA ticker · €0.00 gas
          </span>
        </div>
      </section>

      <Frame>
        <FramePanel className="overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 px-5 py-4">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Commit-Reveal Safe-Deposit Escrow Vault
              </h2>
              <p className="text-xs text-muted-foreground">
                Sellers unlock funds only after revealing a payload matching the expected schema hash, field marker, and SHA-256 commitment.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={metrics.refundableCount > 0 ? 'destructive-outline' : 'outline'}
                loading={busyKey === 'reap-expired'}
                disabled={metrics.refundableCount === 0}
                onClick={() => void handleReapExpired()}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reap Expired
                {metrics.refundableCount > 0 && (
                  <span className="font-mono-tabular text-[11px]">
                    ({metrics.refundableCount})
                  </span>
                )}
              </Button>
              <Button size="sm" onClick={() => handleLockOpenChange(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Lock New Escrow
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-muted/20 px-4 py-2.5">
            <div
              role="group"
              aria-label="Filter escrows by status"
              className="flex flex-wrap items-center gap-1.5"
            >
              {FILTER_DEFS.map((pill) => {
                const active = statusFilter === pill.id;
                const count = filterCounts[pill.id];
                return (
                  <button
                    key={pill.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(pill.id)}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-[background-color,border-color,color] duration-150',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'border-foreground/20 bg-primary text-primary-foreground'
                        : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    <span>{pill.label}</span>
                    <span
                      className={cn(
                        'font-mono-tabular text-[10px]',
                        active ? 'text-primary-foreground/85' : 'text-muted-foreground',
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by #orderId or domain…"
                aria-label="Search escrows by order ID or merchant domain"
                className="h-8 pl-8 pr-7 text-xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear escrow search"
                  className="absolute right-2 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {filteredEscrows.length === 0 ? (
            <div className="p-6">
              <Empty
                icon={<Vault className="h-5 w-5" aria-hidden="true" />}
                title={
                  escrows.length === 0
                    ? 'No escrow orders locked yet'
                    : 'No escrow orders match your filter'
                }
                description={
                  escrows.length === 0
                    ? 'Lock a safe-deposit tEURQ, native CCD, or direct PLT order to inspect live SLA countdowns and SHA-256 reveal proofs.'
                    : 'Adjust the status filter or search query to inspect other orders in this vault.'
                }
                actions={
                  escrows.length === 0 ? (
                    <Button size="sm" onClick={() => handleLockOpenChange(true)}>
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Lock New Escrow
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setStatusFilter('all');
                        setSearchQuery('');
                      }}
                    >
                      Reset filters
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Order</TableHead>
                  <TableHead>Merchant &amp; Rail</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>SLA Window</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Controls</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredEscrows.map((entry) => {
                  const { item, isActive, isRefundable, remainingSecs, totalSecs, slaPct } = entry;
                  const activeUnexpired = isActive && !isRefundable;
                  const isSelected = selectedOrderId === item.orderId;
                  const urgent = activeUnexpired && slaPct <= 30;

                  return (
                    <TableRow
                      key={item.orderId}
                      onClick={(event) => {
                        const target = event.target as HTMLElement;
                        if (target.closest('button, a, input, textarea, select')) return;
                        openReceiptDrawer(item.orderId);
                      }}
                      className={cn(
                        'cursor-pointer',
                        isSelected && 'bg-accent/55 hover:bg-accent/65',
                      )}
                    >
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => openReceiptDrawer(item.orderId)}
                          className="group inline-flex cursor-pointer items-center gap-1 font-mono-tabular font-semibold text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:rounded-sm"
                        >
                          <span>#{item.orderId}</span>
                          <ChevronRight
                            className="h-3 w-3 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5"
                            aria-hidden="true"
                          />
                        </button>
                        <div className="mt-0.5 font-mono-tabular text-[10px] text-muted-foreground">
                          Receipt #{item.receiptId} · {shortHash(item.lockTxHash, 6, 4)}
                        </div>
                      </TableCell>

                      <TableCell>
                        <div className="font-mono-tabular font-medium text-foreground">
                          {item.sellerDomain}
                        </div>
                        <Badge variant="secondary" className="mt-1 text-[10px]">
                          {railLabel(item.rail)}
                        </Badge>
                      </TableCell>

                      <TableCell>
                        <div
                          data-slot="monetary-amount"
                          className="font-mono-tabular font-semibold text-foreground"
                        >
                          {formatEurMinor(item.amountMinor, railCurrency(item.rail))}
                        </div>
                      </TableCell>

                      <TableCell className="min-w-[168px]">
                        {isActive ? (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span
                                data-slot="countdown-timer"
                                className={cn(
                                  'font-mono-tabular font-medium',
                                  isRefundable
                                    ? 'text-critical-fg'
                                    : urgent
                                      ? 'text-warning-foreground'
                                      : 'text-foreground',
                                )}
                              >
                                {isRefundable
                                  ? 'Expired (0s left)'
                                  : `${formatCountdown(remainingSecs)} left`}
                              </span>
                              <span className="font-mono-tabular text-[10px] text-muted-foreground">
                                {totalSecs}s SLA
                              </span>
                            </div>
                            <Meter
                              value={slaPct}
                              min={0}
                              max={100}
                              aria-label={`Order #${item.orderId} SLA time remaining`}
                            >
                              <MeterTrack>
                                <MeterIndicator
                                  className={
                                    isRefundable
                                      ? 'bg-destructive'
                                      : urgent
                                        ? 'bg-warning-foreground'
                                        : 'bg-success-foreground'
                                  }
                                />
                              </MeterTrack>
                            </Meter>
                          </div>
                        ) : (
                          <div className="space-y-0.5">
                            <span className="font-mono-tabular text-[11px] text-foreground">
                              Finalized
                            </span>
                            <div className="font-mono-tabular text-[10px] text-muted-foreground">
                              {item.settledAtIso
                                ? new Date(item.settledAtIso).toISOString().slice(11, 19) + ' UTC'
                                : 'Settled'}
                            </div>
                          </div>
                        )}
                      </TableCell>

                      <TableCell>
                        <Badge variant={statusBadgeVariant(entry)}>{statusLabel(entry)}</Badge>
                      </TableCell>

                      <TableCell className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {activeUnexpired && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px]"
                                loading={busyKey === `${item.orderId}:valid`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void handleReveal(item.orderId, SAMPLE_VALID_PAYLOAD, 'valid');
                                }}
                              >
                                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                Reveal Valid
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive-outline"
                                className="h-7 px-2.5 text-[11px]"
                                loading={busyKey === `${item.orderId}:garbage`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void handleReveal(item.orderId, '{}', 'garbage');
                                }}
                              >
                                <ShieldX className="h-3.5 w-3.5" aria-hidden="true" />
                                Test &ldquo;&#123;&#125;&rdquo;
                              </Button>
                            </>
                          )}
                          {isRefundable && (
                            <Button
                              size="sm"
                              variant="default"
                              className="h-7 px-2.5 text-[11px]"
                              loading={busyKey === `${item.orderId}:refund`}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleRefund(item.orderId);
                              }}
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              Claim 100% Refund
                            </Button>
                          )}
                          {!isActive && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-[11px]"
                              onClick={(event) => {
                                event.stopPropagation();
                                openReceiptDrawer(item.orderId);
                              }}
                            >
                              Receipt
                              <ChevronRight className="h-3 w-3" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </FramePanel>
      </Frame>

      <Dialog open={lockOpen} onOpenChange={handleLockOpenChange}>
        <DialogPopup className="w-[min(94vw,32rem)]">
          <DialogHeader>
            <DialogTitle>Lock New Safe-Deposit Escrow</DialogTitle>
            <DialogDescription>
              Fund an on-chain commit-reveal lock or direct Protocol-Level Token settlement via sponsored transaction (€0.00 user gas).
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(event) => void handleLockSubmit(event)} className="flex flex-1 flex-col overflow-hidden">
            <DialogPanel className="space-y-4">
              {lockError && (
                <Alert variant="error">
                  <AlertTitle>Unable to lock escrow</AlertTitle>
                  <AlertDescription>{lockError}</AlertDescription>
                </Alert>
              )}

{testnetPilot && <label>Delegated agent <select value={checkoutAgent?.alias ?? ''} onChange={e => setCheckoutAlias(e.target.value)}>
                {activeAgents.map(a => <option key={a.alias} value={a.alias}>{a.label} ({a.alias})</option>)}
              </select></label>}
              <Field>
                <FieldLabel>Merchant Domain</FieldLabel>
                <Select
                  items={testnetPilot ? [{ value: 'clearance.cv', label: 'clearance.cv (Testnet seller)' }] : MERCHANT_OPTIONS}
                  value={lockDomain}
                  onValueChange={setLockDomain}
                  ariaLabel="Merchant domain"
                  className="h-9 w-full justify-between"
                />
                <FieldDescription>
                  Verified merchant bound to a CIS-8004 badge and schema commitment.
                </FieldDescription>
              </Field>

              <Field>
                <FieldLabel>Settlement Rail</FieldLabel>
                <Select
                  items={RAIL_OPTIONS}
                  value={lockRail}
                  onValueChange={setLockRail}
                  ariaLabel="Settlement rail"
                  className="h-9 w-full justify-between"
                />
                <FieldDescription>
                  {lockRail === 'plt_direct'
                    ? 'Direct PLT executes an immediate memo-bound EURQ transfer without an SLA lock window.'
                    : 'Holds funds in clearance_escrow until the seller reveals a valid SHA-256 payload preimage.'}
                </FieldDescription>
              </Field>

              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="lock-escrow-amount">Amount (EUR)</FieldLabel>
                  <div className="flex items-center gap-1">
                    {AMOUNT_PRESETS_EUR.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setLockAmountEur(String(preset))}
                        className={cn(
                          'cursor-pointer rounded-md border px-1.5 py-0.5 font-mono-tabular text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          Number(lockAmountEur) === preset
                            ? 'border-ring bg-accent text-foreground'
                            : 'border-border bg-card text-muted-foreground hover:text-foreground',
                        )}
                      >
                        €{preset}
                      </button>
                    ))}
                  </div>
                </div>
                <Input
                  id="lock-escrow-amount"
                  type="number"
                  min="1"
                  max="10000"
                  step="0.5"
                  required
                  value={lockAmountEur}
                  onChange={(e) => setLockAmountEur(e.target.value)}
                  className="font-mono-tabular"
                />
                <FieldDescription className="font-mono-tabular">
                  {Math.round(validLockEur * 1_000_000).toLocaleString()} minor units ({railCurrency(lockRail)})
                </FieldDescription>
              </Field>

              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="lock-escrow-sla">SLA Delivery Window (seconds)</FieldLabel>
                  <span className="font-mono-tabular text-xs font-semibold text-foreground">
                    {lockRail === 'plt_direct' ? 'Instant' : `${lockSlaSecs}s`}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <Slider
                    value={lockSlaSecs}
                    min={30}
                    max={300}
                    step={10}
                    onValueChange={setLockSlaSecs}
                    ariaLabel="SLA duration in seconds"
                    className={cn(lockRail === 'plt_direct' && 'pointer-events-none opacity-45')}
                  />
                  <Input
                    id="lock-escrow-sla"
                    type="number"
                    min={30}
                    max={300}
                    step={5}
                    disabled={lockRail === 'plt_direct'}
                    value={lockSlaSecs}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      if (Number.isFinite(next)) {
                        setLockSlaSecs(Math.min(300, Math.max(30, next)));
                      }
                    }}
                    className="h-8 w-20 shrink-0 font-mono-tabular text-xs"
                  />
                </div>
                <FieldDescription>
                  Range 30–300 seconds. Full buyer refund becomes claimable at 0s remaining.
                </FieldDescription>
              </Field>

              <div className="flex items-center justify-between border-t border-border/70 pt-3 text-xs">
                <span className="text-muted-foreground">Required payload marker</span>
                <code className="font-mono-tabular text-[11px] text-foreground">
                  &quot;telemetry_records&quot;:
                </code>
              </div>
            </DialogPanel>

            <DialogFooter>
              <DialogClose render={<Button variant="ghost" size="sm" />}>Cancel</DialogClose>
              <Button type="submit" size="sm" loading={lockPending}>
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                {lockRail === 'plt_direct'
                  ? 'Settle Direct PLT (€0.00 Gas)'
                  : 'Lock Escrow (€0.00 Gas)'}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      <Drawer
        open={selectedEntry !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedOrderId(null);
            setDrawerNotice(null);
          }
        }}
      >
        <DrawerPopup className="max-w-lg">
          {selectedEntry && (
            <>
              <DrawerHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DrawerTitle className="font-mono-tabular">
                    Order #{selectedEntry.item.orderId}
                  </DrawerTitle>
                  <Badge variant={statusBadgeVariant(selectedEntry)}>
                    {statusLabel(selectedEntry)}
                  </Badge>
                  <Badge variant="secondary">{railLabel(selectedEntry.item.rail)}</Badge>
                </div>
                <DrawerDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono-tabular text-[11px]">
                  <span>{selectedEntry.item.sellerDomain}</span>
                  <span aria-hidden="true">·</span>
                  <span>Badge {selectedEntry.item.sellerBadgeId}</span>
                  {selectedFilteredIndex >= 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        Row {selectedFilteredIndex + 1} of {filteredEscrows.length}
                      </span>
                    </>
                  )}
                </DrawerDescription>
              </DrawerHeader>

              <DrawerPanel className="divide-y divide-border/70 space-y-5">
                {drawerNotice && (
                  <div className="pb-4">
                    <Alert variant={drawerNotice.variant}>
                      <AlertTitle>{drawerNotice.title}</AlertTitle>
                      <AlertDescription>{drawerNotice.detail}</AlertDescription>
                    </Alert>
                  </div>
                )}

                <div className="space-y-3 pb-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Escrow Value
                    </span>
                    <span
                      data-slot="monetary-amount"
                      className="font-mono-tabular text-xl font-semibold tracking-tight text-foreground"
                    >
                      {formatEurMinor(
                        selectedEntry.item.amountMinor,
                        railCurrency(selectedEntry.item.rail),
                      )}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        Live SLA Window
                      </span>
                      <span
                        data-slot="countdown-timer"
                        className={cn(
                          'font-mono-tabular font-medium',
                          selectedEntry.isRefundable
                            ? 'text-critical-fg'
                            : selectedEntry.isActive
                              ? 'text-foreground'
                              : 'text-success-foreground',
                        )}
                      >
                        {selectedEntry.isActive
                          ? selectedEntry.isRefundable
                            ? `Expired · 0s / ${selectedEntry.totalSecs}s`
                            : `${formatCountdown(selectedEntry.remainingSecs)} / ${selectedEntry.totalSecs}s`
                          : 'Finalized'}
                      </span>
                    </div>
                    <Meter
                      value={selectedEntry.isActive ? selectedEntry.slaPct : 100}
                      min={0}
                      max={100}
                      aria-label={`Order #${selectedEntry.item.orderId} SLA progress`}
                    >
                      <MeterTrack>
                        <MeterIndicator
                          className={
                            selectedEntry.isRefundable
                              ? 'bg-destructive'
                              : selectedEntry.isActive && selectedEntry.slaPct <= 30
                                ? 'bg-warning-foreground'
                                : 'bg-success-foreground'
                          }
                        />
                      </MeterTrack>
                    </Meter>
                  </div>

                  <dl className="grid grid-cols-1 gap-1.5 pt-1 text-[11px] sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">Locked At</dt>
                      <dd className="font-mono-tabular text-foreground">
                        {formatUtcTimestamp(selectedEntry.item.lockedAtIso)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">
                        {selectedEntry.item.settledAtIso ? 'Settled At' : 'SLA Deadline'}
                      </dt>
                      <dd className="font-mono-tabular text-foreground">
                        {formatUtcTimestamp(
                          selectedEntry.item.settledAtIso ?? selectedEntry.item.deadlineIso,
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="pb-4 pt-1">
                  <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Counterparties
                  </h3>
                  <dl className="divide-y divide-border/50">
                    <DigestRow
                      label="Buyer Principal"
                      value={selectedEntry.item.buyerPrincipal}
                      copiedKey={copiedKey}
                      copyId="buyer"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="Seller Account"
                      value={selectedEntry.item.sellerAccount}
                      copiedKey={copiedKey}
                      copyId="seller"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="Sub-Agent Key"
                      value={selectedEntry.item.subAgentKeyHex}
                      copiedKey={copiedKey}
                      copyId="subagent"
                      onCopy={handleCopy}
                    />
                  </dl>
                </div>

                <div className="pb-4 pt-1">
                  <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    SHA-256 Verification Digests
                  </h3>
                  <dl className="divide-y divide-border/50">
                    <DigestRow
                      label="expectedSchemaHash"
                      value={selectedEntry.item.expectedSchemaHash}
                      copiedKey={copiedKey}
                      copyId="schema"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="requiredFieldMarker"
                      value={selectedEntry.item.requiredFieldMarker || null}
                      emptyLabel="None (Direct PLT)"
                      monoFull
                      copiedKey={copiedKey}
                      copyId="marker"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="committedPayloadSha256"
                      value={selectedEntry.item.committedPayloadSha256}
                      emptyLabel="Awaiting commit"
                      copiedKey={copiedKey}
                      copyId="committed"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="revealedPayloadSha256"
                      value={selectedEntry.item.revealedPayloadSha256}
                      emptyLabel="Awaiting reveal"
                      copiedKey={copiedKey}
                      copyId="revealed"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="lockTxHash"
                      value={selectedEntry.item.lockTxHash}
                      copiedKey={copiedKey}
                      copyId="lockTx"
                      onCopy={handleCopy}
                    />
                    <DigestRow
                      label="settleTxHash"
                      value={selectedEntry.item.settleTxHash}
                      emptyLabel="Pending settlement"
                      copiedKey={copiedKey}
                      copyId="settleTx"
                      onCopy={handleCopy}
                    />
                  </dl>
                </div>

                {selectedEntry.isActive && !selectedEntry.isRefundable && (
                  <div className="space-y-3 pt-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="escrow-custom-preimage"
                        className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        Custom Payload Preimage
                      </label>
                      <div className="flex items-center gap-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setCustomPayload(SAMPLE_VALID_PAYLOAD)}
                          className="cursor-pointer font-medium text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Valid sample
                        </button>
                        <button
                          type="button"
                          onClick={() => setCustomPayload('{}')}
                          className="cursor-pointer font-medium text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Fill &ldquo;&#123;&#125;&rdquo;
                        </button>
                      </div>
                    </div>
                    <textarea
                      id="escrow-custom-preimage"
                      rows={3}
                      value={customPayload}
                      onChange={(e) => setCustomPayload(e.target.value)}
                      placeholder='{"telemetry_records":[{"station":"EGLL"}]}'
                      className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono-tabular text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-3 font-mono-tabular">
                        <span
                          className={
                            customPayloadBytes >= 16
                              ? 'text-success-foreground'
                              : 'text-critical-fg'
                          }
                        >
                          {customPayloadBytes} bytes {customPayloadBytes >= 16 ? '(ok)' : '(min 16)'}
                        </span>
                        <span
                          className={
                            customMarkerOk
                              ? 'text-success-foreground'
                              : 'text-critical-fg'
                          }
                        >
                          marker {customMarkerOk ? 'matched' : 'missing'}
                        </span>
                      </div>
                      {payloadDigestPreview && (
                        <span
                          title={payloadDigestPreview}
                          className="font-mono-tabular text-[10px] text-muted-foreground"
                        >
                          sha256: {shortHash(payloadDigestPreview, 8, 6)}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </DrawerPanel>

              <DrawerFooter className="sm:items-center sm:justify-between">
                <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground sm:justify-start">
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd>
                  <span>row</span>
                  <span aria-hidden="true" className="px-0.5">
                    ·
                  </span>
                  <Kbd>Esc</Kbd>
                  <span>close</span>
                </div>

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                  <DrawerClose render={<Button variant="ghost" size="sm" />}>Cancel</DrawerClose>

                  {selectedEntry.isActive && !selectedEntry.isRefundable && (
                    <>
                      <Button
                        size="sm"
                        variant="destructive-outline"
                        loading={busyKey === `${selectedEntry.item.orderId}:drawer-garbage`}
                        onClick={() =>
                          void handleReveal(selectedEntry.item.orderId, '{}', 'drawer-garbage', {
                            fromDrawer: true,
                          })
                        }
                      >
                        <ShieldX className="h-3.5 w-3.5" aria-hidden="true" />
                        Test &ldquo;&#123;&#125;&rdquo;
                      </Button>
                      <Button
                        size="sm"
                        variant="default"
                        loading={busyKey === `${selectedEntry.item.orderId}:drawer-custom`}
                        onClick={() =>
                          void handleReveal(
                            selectedEntry.item.orderId,
                            customPayload,
                            'drawer-custom',
                            {
                              commitFirst: selectedEntry.item.status === 'Locked',
                              fromDrawer: true,
                              currentItem: selectedEntry.item,
                            },
                          )
                        }
                      >
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        {selectedEntry.item.status === 'Locked'
                          ? 'Commit & Reveal'
                          : 'Reveal & Settle'}
                      </Button>
                    </>
                  )}

                  {selectedEntry.isRefundable && (
                    <Button
                      size="sm"
                      variant="default"
                      loading={busyKey === `${selectedEntry.item.orderId}:refund`}
                      onClick={() => void handleRefund(selectedEntry.item.orderId, true)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Claim 100% Refund
                    </Button>
                  )}
                </div>
              </DrawerFooter>
            </>
          )}
        </DrawerPopup>
      </Drawer>
    </div>
  );
}
