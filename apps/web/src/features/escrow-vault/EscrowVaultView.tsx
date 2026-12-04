import { useState } from 'react';
import { ChevronDown, RotateCcw, ShieldCheck, ShieldX } from 'lucide-react';
import { api, type EscrowItem } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Frame, FramePanel } from '@/components/ui/card';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const SAMPLE_VALID_PAYLOAD =
  '{"telemetry_records":[{"station":"EGLL","visibilityM":9950,"qnhHpa":1016}]}';

function railLabel(rail: EscrowItem['rail']): string {
  switch (rail) {
    case 'plt_direct':
      return 'PLT Direct';
    case 'native_ccd_escrow':
      return 'CCD Escrow';
    default:
      return 'tEURQ CIS-2 Escrow';
  }
}

export function EscrowVaultView({
  escrows,
  contract,
  onChanged,
}: {
  escrows: EscrowItem[];
  contract?: string;
  onChanged: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    variant: 'success' | 'error' | 'info';
    title: string;
    detail: string;
  } | null>(null);

  async function handleReveal(orderId: number, payload: string, label: string) {
    setBusyKey(`${orderId}:${label}`);
    setNotice(null);
    try {
      const res = await api.revealEscrow(orderId, payload);
      if (res.ok && res.data.escrow) {
        setNotice({
          variant: 'success',
          title: `Released Order #${orderId} after on-chain SHA-256 check`,
          detail: `Verified preimage digest ${shortHash(res.data.escrow.revealedPayloadSha256 ?? '', 14, 10)}.`,
        });
      } else {
        setNotice({
          variant: 'error',
          title: `Reverted Order #${orderId} — ${res.data.code ?? 'ESCROW_PREIMAGE_MISMATCH'}`,
          detail: res.data.message ?? 'Payload failed length, required marker, or SHA-256 verification. Funds remain locked.',
        });
      }
      onChanged();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRefund(orderId: number) {
    setBusyKey(`${orderId}:refund`);
    setNotice(null);
    try {
      const res = await api.refundEscrow(orderId);
      if (res.ok && res.data.escrow) {
        setNotice({
          variant: 'success',
          title: `Claimed 100% SLA timeout refund for Order #${orderId}`,
          detail: `Returned ${formatEurMinor(res.data.escrow.amountMinor)} to Principal treasury.`,
        });
      } else {
        setNotice({
          variant: 'error',
          title: `Refund rejected for Order #${orderId}`,
          detail: res.data.message ?? 'SLA window has not yet expired.',
        });
      }
      onChanged();
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-5">
      {notice && (
        <Alert variant={notice.variant}>
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>{notice.detail}</AlertDescription>
        </Alert>
      )}

      <Frame>
        <FramePanel>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold tracking-tight">
                Commit-Reveal Safe-Deposit Escrow Vault
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Sellers receive payment only after revealing a payload matching the expected schema hash, field marker, and SHA-256 commitment.
              </p>
            </div>
            <Badge variant="outline" className="font-mono-tabular">
              Contract &lt;{contract ?? '12812,0'}&gt;
            </Badge>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Merchant &amp; Rail</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>SLA Window</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Controls</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {escrows.map((item) => {
                const slaPct =
                  item.status === 'Locked' || item.status === 'Committed'
                    ? Math.round((item.slaRemainingSeconds / Math.max(1, item.slaTotalSeconds)) * 100)
                    : 0;
                const activeUnexpired =
                  (item.status === 'Locked' || item.status === 'Committed') && !item.refundable;

                return (
                  <TableRow key={item.orderId}>
                    <TableCell>
                      <div className="font-mono-tabular font-semibold">#{item.orderId}</div>
                      <Collapsible>
                        <CollapsibleTrigger className="mt-0.5 inline-flex cursor-pointer items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground">
                          <ChevronDown className="h-3 w-3" aria-hidden="true" />
                          SHA-256 proofs
                        </CollapsibleTrigger>
                        <CollapsiblePanel>
                          <dl className="mt-1.5 space-y-0.5 rounded border border-border bg-muted/40 p-2 font-mono-tabular text-[10px]">
                            <div>schema: {shortHash(item.expectedSchemaHash, 10, 6)}</div>
                            <div>marker: {item.requiredFieldMarker}</div>
                            <div>lockTx: {shortHash(item.lockTxHash, 10, 6)}</div>
                            {item.revealedPayloadSha256 && (
                              <div>reveal: {shortHash(item.revealedPayloadSha256, 10, 6)}</div>
                            )}
                          </dl>
                        </CollapsiblePanel>
                      </Collapsible>
                    </TableCell>
                    <TableCell>
                      <div className="font-mono-tabular font-medium">{item.sellerDomain}</div>
                      <Badge variant="secondary" className="mt-1 text-[10px]">
                        {railLabel(item.rail)}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono-tabular font-semibold">
                      {formatEurMinor(item.amountMinor)}
                    </TableCell>
                    <TableCell className="min-w-[140px]">
                      {item.status === 'Locked' || item.status === 'Committed' ? (
                        <div className="space-y-1">
                          <div className="font-mono-tabular text-[11px]">
                            {item.refundable ? 'Expired (0s left)' : `${item.slaRemainingSeconds}s remaining`}
                          </div>
                          <Meter
                            value={slaPct}
                            min={0}
                            max={100}
                            aria-label={`Order #${item.orderId} SLA time remaining`}
                          >
                            <MeterTrack>
                              <MeterIndicator
                                className={item.refundable ? 'bg-red-500' : 'bg-emerald-500'}
                              />
                            </MeterTrack>
                          </Meter>
                        </div>
                      ) : (
                        <span className="font-mono-tabular text-[11px] text-muted-foreground">
                          Finalized
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          item.status === 'Released' || item.status === 'DirectSettled'
                            ? 'success'
                            : item.status === 'Refunded'
                              ? 'info'
                              : item.refundable
                                ? 'destructive'
                                : 'warning'
                        }
                      >
                        {item.refundable ? 'Timeout Ready' : item.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {activeUnexpired && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2.5 text-[11px]"
                              loading={busyKey === `${item.orderId}:valid`}
                              onClick={() =>
                                void handleReveal(item.orderId, SAMPLE_VALID_PAYLOAD, 'valid')
                              }
                            >
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              Reveal Valid
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive-outline"
                              className="h-7 px-2.5 text-[11px]"
                              loading={busyKey === `${item.orderId}:garbage`}
                              onClick={() => void handleReveal(item.orderId, '{}', 'garbage')}
                            >
                              <ShieldX className="h-3.5 w-3.5" aria-hidden="true" />
                              Test &ldquo;&#123;&#125;&rdquo;
                            </Button>
                          </>
                        )}
                        {item.refundable && (
                          <Button
                            size="sm"
                            variant="default"
                            className="h-7 px-2.5 text-[11px]"
                            loading={busyKey === `${item.orderId}:refund`}
                            onClick={() => void handleRefund(item.orderId)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Claim 100% Refund
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </FramePanel>
      </Frame>
    </div>
  );
}
