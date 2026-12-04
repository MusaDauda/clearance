import { useEffect, useState } from 'react';
import { Ban, Check, Copy, Pause, Play, ShieldAlert } from 'lucide-react';
import { api, type SubAgentItem } from '@/lib/api';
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
import { Field, FieldLabel, Input } from '@/components/ui/field';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';

export function SubAgentDrawer({
  agent,
  open,
  onOpenChange,
  principalAccount,
  globalKillSwitch = false,
  onChanged,
  onNotice,
}: {
  agent: SubAgentItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  principalAccount: string;
  globalKillSwitch?: boolean;
  onChanged: () => void;
  onNotice?: (notice: {
    variant: 'success' | 'info' | 'warning' | 'error';
    title: string;
    detail: string;
  }) => void;
}) {
  const [perTxEur, setPerTxEur] = useState(50);
  const [dailyEur, setDailyEur] = useState(200);
  const [busy, setBusy] = useState<'toggle' | 'save' | 'revoke' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'pubkey' | 'card' | null>(null);

  useEffect(() => {
    if (!agent) return;
    setPerTxEur(Math.round((agent.perTxCapMinor / 1_000_000) * 100) / 100);
    setDailyEur(Math.round((agent.dailyCapMinor / 1_000_000) * 100) / 100);
    setError(null);
  }, [agent?.agentId, agent?.perTxCapMinor, agent?.dailyCapMinor, open]);

  if (!agent) return null;

  const currentAgent = agent;
  const isRevoked = currentAgent.status === 'Revoked';
  const isPaused = currentAgent.status === 'Paused';
  const spendPct = Math.min(
    100,
    Math.round((currentAgent.spentTodayMinor / Math.max(1, currentAgent.dailyCapMinor)) * 100),
  );
  const capsValid =
    Number.isFinite(perTxEur) &&
    Number.isFinite(dailyEur) &&
    perTxEur > 0 &&
    dailyEur >= perTxEur;
  const resumeBlockedByKillSwitch = isPaused && globalKillSwitch;

  async function handleCopy(field: 'pubkey' | 'card', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1500);
    } catch {
      setCopiedField(null);
    }
  }

  async function handleToggleStatus() {
    if (isRevoked || !principalAccount) return;
    const nextStatus: 'Active' | 'Paused' = isPaused ? 'Active' : 'Paused';
    setBusy('toggle');
    setError(null);
    try {
      const res = await api.updateSubAgent(currentAgent.agentId, {
        principalAccount,
        status: nextStatus,
      });
      if (res.ok) {
        onNotice?.({
          variant: nextStatus === 'Paused' ? 'warning' : 'success',
          title:
            nextStatus === 'Paused'
              ? `Frozen ${currentAgent.handle}`
              : `Resumed ${currentAgent.handle}`,
          detail:
            nextStatus === 'Paused'
              ? 'Sub-agent is paused from initiating autonomous checkouts until resumed.'
              : 'Standing session re-issued and autonomous checkouts restored.',
        });
        onChanged();
      } else {
        setError(res.data.message ?? `Status update failed (HTTP ${res.status}).`);
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleSavePolicy() {
    if (isRevoked || !principalAccount || !capsValid) return;
    setBusy('save');
    setError(null);
    try {
      const nextPerTxMinor = Math.round(perTxEur * 1_000_000);
      const nextDailyMinor = Math.round(dailyEur * 1_000_000);
      const res = await api.updateSubAgent(currentAgent.agentId, {
        principalAccount,
        perTxCapMinor: nextPerTxMinor,
        dailyCapMinor: nextDailyMinor,
      });
      if (res.ok) {
        onNotice?.({
          variant: 'success',
          title: `Updated policy for ${currentAgent.handle}`,
          detail: `Per-tx cap ${formatEurMinor(nextPerTxMinor)} · 24h cap ${formatEurMinor(nextDailyMinor)} (€0.00 gas).`,
        });
        onChanged();
        onOpenChange(false);
      } else {
        setError(res.data.message ?? `Policy update failed (HTTP ${res.status}).`);
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleRevoke() {
    if (isRevoked || !principalAccount) return;
    setBusy('revoke');
    setError(null);
    try {
      const res = await api.revokeOne(
        currentAgent.agentId,
        principalAccount,
        'Operator permanent revocation from policy drawer',
      );
      if (res.ok) {
        onNotice?.({
          variant: 'info',
          title: `Revoked ${currentAgent.handle}`,
          detail: 'Key is permanently invalidated and blocked from future checkouts.',
        });
        onChanged();
        onOpenChange(false);
      } else {
        setError(`Revocation failed (HTTP ${res.status}).`);
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerPopup>
        <div data-slot="sub-agent-drawer" className="flex h-full min-h-0 flex-col">
          <DrawerHeader>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  currentAgent.status === 'Active'
                    ? 'success'
                    : currentAgent.status === 'Paused'
                      ? 'warning'
                      : 'destructive'
                }
              >
                {currentAgent.status}
              </Badge>
              <Badge variant="outline" className="font-mono-tabular">
                {currentAgent.chainNamespace}
              </Badge>
            </div>
            <DrawerTitle className="mt-1 font-mono-tabular">{currentAgent.handle}</DrawerTitle>
            <DrawerDescription>{currentAgent.label}</DrawerDescription>
          </DrawerHeader>

          <DrawerPanel className="space-y-4">
            {error && (
              <Alert variant="error">
                <AlertTitle>Policy Update Rejected</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {isRevoked && (
              <Alert variant="error">
                <AlertTitle className="flex items-center gap-1.5">
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  Permanently Revoked
                </AlertTitle>
                <AlertDescription>
                  {currentAgent.revocationReason ??
                    'This delegated key was revoked and cannot be re-enabled.'}
                </AlertDescription>
              </Alert>
            )}

            <div className="rounded-lg border border-border bg-muted/25 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">24h Daily Spend Utilization</span>
                <span className="font-mono-tabular text-[11px] text-muted-foreground">
                  {spendPct}%
                </span>
              </div>
              <div className="flex items-baseline justify-between font-mono-tabular text-xs">
                <span className="text-sm font-semibold text-foreground">
                  {formatEurMinor(currentAgent.spentTodayMinor, '')}
                </span>
                <span className="text-muted-foreground">
                  of {formatEurMinor(currentAgent.dailyCapMinor)}
                </span>
              </div>
              <Meter
                value={spendPct}
                min={0}
                max={100}
                aria-label={`${currentAgent.handle} daily spend meter`}
              >
                <MeterTrack>
                  <MeterIndicator />
                </MeterTrack>
              </Meter>
            </div>

            <dl className="space-y-2.5 rounded-lg border border-border/80 bg-card p-3.5 text-xs">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">CIS-8004 Badge</dt>
                <dd className="font-mono-tabular font-medium text-foreground">
                  {currentAgent.badgeId}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Key Curve</dt>
                <dd className="font-mono-tabular text-foreground">{currentAgent.chainType}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Swarm Epoch</dt>
                <dd className="font-mono-tabular text-foreground">#{currentAgent.swarmEpoch}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-2.5">
                <dt className="text-muted-foreground">Public Key</dt>
                <dd className="flex items-center gap-1.5">
                  <span
                    className="font-mono-tabular text-[11px] text-foreground"
                    title={currentAgent.publicKeyHex}
                  >
                    {shortHash(currentAgent.publicKeyHex, 10, 8)}
                  </span>
                  <button
                    type="button"
                    aria-label="Copy public key hex"
                    onClick={() => void handleCopy('pubkey', currentAgent.publicKeyHex)}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {copiedField === 'pubkey' ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Agent Card SHA-256</dt>
                <dd className="flex items-center gap-1.5">
                  <span
                    className="font-mono-tabular text-[11px] text-foreground"
                    title={currentAgent.agentCardHash}
                  >
                    {shortHash(currentAgent.agentCardHash, 10, 8)}
                  </span>
                  <button
                    type="button"
                    aria-label="Copy agent card SHA-256 hash"
                    onClick={() => void handleCopy('card', currentAgent.agentCardHash)}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {copiedField === 'card' ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                </dd>
              </div>
            </dl>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/20 p-3.5">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-foreground">
                  {isPaused ? 'Sub-Agent Frozen' : 'Autonomous Execution'}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {isRevoked
                    ? 'Revoked keys cannot be paused or resumed.'
                    : resumeBlockedByKillSwitch
                      ? 'Global kill switch is active; reset before resuming.'
                      : isPaused
                        ? 'Resume to restore delegated x402 checkout clearance.'
                        : 'Temporarily freeze checkouts without losing delegation.'}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                loading={busy === 'toggle'}
                disabled={isRevoked || resumeBlockedByKillSwitch || busy !== null}
                onClick={() => void handleToggleStatus()}
              >
                {isPaused ? (
                  <>
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    Freeze
                  </>
                )}
              </Button>
            </div>

            <div className="space-y-3 rounded-lg border border-border/80 bg-card p-3.5">
              <div>
                <h3 className="text-xs font-semibold text-foreground">Spending Limit Policy</h3>
                <p className="text-[11px] text-muted-foreground">
                  Re-issues the standing ZK session receipt on-chain with €0.00 sponsored gas.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="sub-agent-per-tx">Per-Tx Cap €</FieldLabel>
                  <Input
                    id="sub-agent-per-tx"
                    type="number"
                    min={1}
                    max={10000}
                    step="0.01"
                    disabled={isRevoked || busy !== null}
                    value={perTxEur}
                    onChange={(e) => setPerTxEur(Number(e.target.value))}
                    className="font-mono-tabular text-xs"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="sub-agent-daily">Daily Cap €</FieldLabel>
                  <Input
                    id="sub-agent-daily"
                    type="number"
                    min={Math.max(1, perTxEur || 1)}
                    max={100000}
                    step="0.01"
                    disabled={isRevoked || busy !== null}
                    value={dailyEur}
                    onChange={(e) => setDailyEur(Number(e.target.value))}
                    className="font-mono-tabular text-xs"
                  />
                </Field>
              </div>
              {!capsValid ? (
                <p className="text-[11px] font-medium text-red-700 dark:text-red-300">
                  Daily cap must be greater than or equal to the per-transaction cap (both &gt; €0).
                </p>
              ) : (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Orders above €{perTxEur.toFixed(2)} pause via HTTP 402 for Principal co-sign.
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/35 bg-destructive/8 p-3.5">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-red-700 dark:text-red-300">
                  Permanent Revocation
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Irreversibly invalidates this key in{' '}
                  <code className="font-mono-tabular">clearance_swarm_registry</code>.
                </p>
              </div>
              <Button
                variant="destructive-outline"
                size="sm"
                loading={busy === 'revoke'}
                disabled={isRevoked || busy !== null}
                onClick={() => void handleRevoke()}
              >
                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                Revoke Sub-Agent
              </Button>
            </div>
          </DrawerPanel>

          <DrawerFooter>
            <DrawerClose render={<Button variant="ghost" size="sm" />}>Cancel</DrawerClose>
            <Button
              variant="default"
              size="sm"
              loading={busy === 'save'}
              disabled={isRevoked || !capsValid || busy !== null}
              onClick={() => void handleSavePolicy()}
            >
              Save Policy
            </Button>
          </DrawerFooter>
        </div>
      </DrawerPopup>
    </Drawer>
  );
}
