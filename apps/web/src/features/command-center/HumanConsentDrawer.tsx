import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, PauseCircle, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { ConsentEscalation } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Field, FieldDescription, FieldLabel, Input } from '@/components/ui/field';

export function HumanConsentDrawer({
  escalation,
  open,
  onOpenChange,
  onApprove,
  onReject,
}: {
  escalation: ConsentEscalation | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApprove: (orderId: number, reviewerNote?: string) => Promise<void>;
  onReject: (orderId: number, reviewerNote?: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [reviewerNote, setReviewerNote] = useState('');

  useEffect(() => {
    setReviewerNote(escalation?.reviewerNote ?? '');
  }, [escalation?.orderId, open]);

  if (!escalation) return null;

  const deltaMinor = Math.max(0, escalation.amountMinor - escalation.thresholdMinor);
  const timelineSteps = [
    {
      index: '1',
      title: `1. Initiated by ${escalation.agentHandle}`,
      detail: `Requested ${formatEurMinor(escalation.amountMinor)} checkout to ${escalation.sellerDomain}.`,
      state: 'done' as const,
    },
    {
      index: '2',
      title: '2. Auto-cap threshold paused',
      detail: `Exceeds standing ${formatEurMinor(escalation.thresholdMinor)} ceiling; halted via HTTP 402.`,
      state: 'paused' as const,
    },
    {
      index: '3',
      title: '3. Principal co-sign required',
      detail: 'Awaiting single-order approve_high_value_order authorization (€0.00 gas).',
      state: 'pending' as const,
    },
  ];

  async function handleApprove() {
    setBusy('approve');
    try {
      const note = reviewerNote.trim() || undefined;
      await onApprove(escalation!.orderId, note);
      setReviewerNote('');
      onOpenChange(false);
    } finally {
      setBusy(null);
    }
  }

  async function handleReject() {
    setBusy('reject');
    try {
      const note = reviewerNote.trim() || undefined;
      await onReject(escalation!.orderId, note);
      setReviewerNote('');
      onOpenChange(false);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerPopup>
        <DrawerHeader>
          <div className="flex items-center gap-2">
            <Badge variant="warning" className="font-mono-tabular">
              HTTP 402
            </Badge>
            <Badge variant="outline" className="font-mono-tabular">
              Order #{escalation.orderId}
            </Badge>
          </div>
          <DrawerTitle className="mt-1">Human Principal Approval Required</DrawerTitle>
          <DrawerDescription>
            This delegated checkout exceeded the sub-agent auto-spend ceiling and paused before moving funds.
          </DrawerDescription>
        </DrawerHeader>

        <DrawerPanel className="space-y-4">
          <Alert variant="warning">
            <AlertTitle className="flex items-center gap-1.5">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Exceeds auto-spend cap by {formatEurMinor(deltaMinor)}
            </AlertTitle>
            <AlertDescription>{escalation.reason}</AlertDescription>
          </Alert>

          <div className="rounded-lg border border-border/80 bg-card p-3.5">
            <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Approval Timeline
            </h3>
            <ol className="space-y-3">
              {timelineSteps.map((item, idx) => (
                <li key={item.index} className="relative flex items-start gap-2.5">
                  {idx < timelineSteps.length - 1 && (
                    <span
                      aria-hidden="true"
                      className="absolute left-[7px] top-5 h-[calc(100%-0.25rem)] w-px bg-border"
                    />
                  )}
                  <span className="mt-0.5 shrink-0 bg-card">
                    {item.state === 'done' ? (
                      <CheckCircle2
                        className="h-4 w-4 text-emerald-700 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : item.state === 'paused' ? (
                      <PauseCircle
                        className="h-4 w-4 text-amber-800 dark:text-amber-300"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-foreground">{item.title}</div>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {item.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <dl className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-4 text-xs">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Requested Amount</dt>
              <dd
                data-slot="monetary-amount"
                className="font-mono-tabular text-sm font-semibold text-foreground"
              >
                {formatEurMinor(escalation.amountMinor)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Auto-Spend Threshold</dt>
              <dd className="font-mono-tabular text-foreground">
                {formatEurMinor(escalation.thresholdMinor)}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-t border-border/70 pt-2.5">
              <dt className="text-muted-foreground">Sub-Agent</dt>
              <dd className="font-mono-tabular font-medium text-foreground">
                {escalation.agentHandle}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Verified Merchant</dt>
              <dd className="font-mono-tabular font-medium text-foreground">
                {escalation.sellerDomain}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">CIS-8004 Badge</dt>
              <dd className="font-mono-tabular text-foreground">{escalation.sellerBadgeId}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Seller Account</dt>
              <dd
                className="font-mono-tabular text-foreground"
                title={escalation.sellerAccount}
              >
                {shortHash(escalation.sellerAccount, 10, 6)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">SKU Reference</dt>
              <dd className="font-mono-tabular text-foreground">{escalation.skuId}</dd>
            </div>
          </dl>

          <Field>
            <FieldLabel htmlFor="consent-reviewer-note">
              Reviewer justification note (optional)
            </FieldLabel>
            <Input
              id="consent-reviewer-note"
              value={reviewerNote}
              onChange={(e) => setReviewerNote(e.target.value)}
              disabled={busy !== null}
              placeholder="e.g. Verified quarterly data feed invoice under dual control"
              className="text-xs"
            />
            <FieldDescription>
              Recorded verbatim in the signed Article 12 audit dossier for Order #{escalation.orderId}.
            </FieldDescription>
          </Field>

          <div className="rounded-lg border border-border/80 bg-card p-3.5 text-[11px] leading-relaxed text-muted-foreground">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheck
                className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400"
                aria-hidden="true"
              />
              Single-Order On-Chain Authorization
            </div>
            Co-signing invokes{' '}
            <code className="font-mono-tabular text-foreground">approve_high_value_order</code> for
            Order #{escalation.orderId} only, without raising the sub-agent standing cap.
          </div>
        </DrawerPanel>

        <DrawerFooter>
          <DrawerClose render={<Button variant="ghost" size="sm" />}>Cancel</DrawerClose>
          <Button
            variant="destructive-outline"
            size="sm"
            loading={busy === 'reject'}
            disabled={busy === 'approve'}
            onClick={() => void handleReject()}
          >
            Reject
          </Button>
          <Button
            variant="default"
            size="sm"
            loading={busy === 'approve'}
            disabled={busy === 'reject'}
            onClick={() => void handleApprove()}
          >
            Co-Sign &amp; Approve (€0.00 Gas)
          </Button>
        </DrawerFooter>
      </DrawerPopup>
    </Drawer>
  );
}
