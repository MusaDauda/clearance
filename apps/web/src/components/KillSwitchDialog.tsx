import { useState } from 'react';
import { OctagonAlert } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, FieldDescription, FieldLabel, Input } from '@/components/ui/field';
import { shortHash } from '@/lib/utils';

export function KillSwitchDialog({
  open,
  onOpenChange,
  principalAccount,
  activeSubAgents,
  swarmEpoch,
  alreadyFrozen,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  principalAccount: string;
  activeSubAgents: number;
  swarmEpoch: number;
  alreadyFrozen: boolean;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('Anomalous sub-agent spend velocity detected on Base');
  const [pending, setPending] = useState(false);

  async function handleConfirm() {
    setPending(true);
    try {
      await onConfirm(reason.trim() || 'Emergency swarm revocation');
      onOpenChange(false);
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogTrigger
        data-slot="kill-switch-trigger"
        render={
          <Button
            variant={alreadyFrozen ? 'destructive-outline' : 'destructive'}
            size="sm"
            className="gap-1.5"
          />
        }
      >
        <OctagonAlert className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">{alreadyFrozen ? 'Swarm Frozen' : 'Emergency freeze'}</span>
      </AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <div className="flex items-center justify-between gap-2">
            <AlertDialogTitle>Revoke Entire Sub-Agent Swarm</AlertDialogTitle>
            <Badge variant="destructive" className="font-mono-tabular">
              Epoch #{swarmEpoch} to #{swarmEpoch + 1}
            </Badge>
          </div>
          <AlertDialogDescription>
            Submits one sponsored <code className="font-mono-tabular">revoke_all_swarm</code> update
            for Principal <span className="font-mono-tabular">{shortHash(principalAccount, 8, 6)}</span>.
            Every delegated EVM and Solana sub-agent stops clearing within one finalized block (2.2s).
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-4 px-5 py-4">
          <div className="grid grid-cols-3 gap-2 rounded-[2px] border border-critical-border bg-critical-bg p-3 text-xs text-critical-fg">
            <div>
              <div className="text-[10px] uppercase tracking-wider opacity-85">Active Agents</div>
              <div className="font-mono-tabular font-semibold">{activeSubAgents} to 0</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider opacity-85">Complexity</div>
              <div className="font-mono-tabular font-semibold">O(1) Epoch</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider opacity-85">User Gas</div>
              <div className="font-mono-tabular font-semibold">€0.00 (Sponsored)</div>
            </div>
          </div>
          <Field>
            <FieldLabel htmlFor="kill-switch-reason">EU AI Act Article 12 Revocation Reason</FieldLabel>
            <Input
              id="kill-switch-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Describe why the swarm is being frozen"
            />
            <FieldDescription>
              Logged immutably on-chain and exported in the signed Article 12 audit dossier.
            </FieldDescription>
          </Field>
        </div>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>Cancel</AlertDialogClose>
          <Button variant="destructive" size="sm" loading={pending} onClick={handleConfirm}>
            Revoke {activeSubAgents} Sub-Agent{activeSubAgents === 1 ? '' : 's'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
