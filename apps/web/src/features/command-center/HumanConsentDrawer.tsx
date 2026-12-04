import { useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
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
  onApprove: (orderId: number) => Promise<void>;
  onReject: (orderId: number) => Promise<void>;
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  if (!escalation) return null;

  const deltaMinor = Math.max(0, escalation.amountMinor - escalation.thresholdMinor);

  async function handleApprove() {
    setBusy('approve');
    try {
      await onApprove(escalation!.orderId);
      onOpenChange(false);
    } finally {
      setBusy(null);
    }
  }

  async function handleReject() {
    setBusy('reject');
    try {
      await onReject(escalation!.orderId);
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
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              Exceeds auto-spend cap by {formatEurMinor(deltaMinor)}
            </AlertTitle>
            <AlertDescription>{escalation.reason}</AlertDescription>
          </Alert>

          <div className="rounded-lg border border-border bg-muted/25 p-4 space-y-2.5 text-xs">
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Requested Amount</span>
              <span className="font-mono-tabular text-sm font-semibold text-foreground">
                {formatEurMinor(escalation.amountMinor)}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Sub-Agent Cap</span>
              <span className="font-mono-tabular">{formatEurMinor(escalation.thresholdMinor)}</span>
            </div>
            <div className="flex justify-between gap-3 border-t border-border/70 pt-2.5">
              <span className="text-muted-foreground">Sub-Agent</span>
              <span className="font-mono-tabular font-medium">{escalation.agentHandle}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Verified Merchant</span>
              <span className="font-mono-tabular font-medium">{escalation.sellerDomain}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Merchant Badge</span>
              <span className="font-mono-tabular">{escalation.sellerBadgeId}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">Seller Account</span>
              <span className="font-mono-tabular">
                {shortHash(escalation.sellerAccount, 10, 6)}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted-foreground">SKU Reference</span>
              <span className="font-mono-tabular">{escalation.skuId}</span>
            </div>
          </div>

          <div className="rounded-lg border border-border/80 bg-card p-3.5 text-[11px] leading-relaxed text-muted-foreground">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
              Single-Order On-Chain Authorization
            </div>
            Co-signing invokes <code className="font-mono-tabular">approve_high_value_order</code>{' '}
            for Order #{escalation.orderId} only, without raising the sub-agent standing cap.
          </div>
        </DrawerPanel>

        <DrawerFooter>
          <DrawerClose render={<Button variant="ghost" size="sm" />}>Cancel</DrawerClose>
          <Button
            variant="destructive-outline"
            size="sm"
            loading={busy === 'reject'}
            disabled={busy === 'approve'}
            onClick={handleReject}
          >
            Reject
          </Button>
          <Button
            variant="default"
            size="sm"
            loading={busy === 'approve'}
            disabled={busy === 'reject'}
            onClick={handleApprove}
          >
            Co-Sign &amp; Approve (€0.00 Gas)
          </Button>
        </DrawerFooter>
      </DrawerPopup>
    </Drawer>
  );
}
