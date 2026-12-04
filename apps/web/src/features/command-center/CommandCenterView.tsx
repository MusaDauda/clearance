import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  PauseCircle,
  Send,
  ShieldAlert,
  ShieldX,
  UserCheck,
} from 'lucide-react';
import {
  api,
  type ConsentEscalation,
  type HandshakeTrace,
  type PrincipalState,
  type SubAgentItem,
} from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  Frame,
  FramePanel,
} from '@/components/ui/card';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Input } from '@/components/ui/field';
import { Meter, MeterIndicator, MeterTrack, Progress } from '@/components/ui/meter';
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from '@/components/ui/preview-card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { HumanConsentDrawer } from '@/features/command-center/HumanConsentDrawer';

const PRESET_COMMANDS: ReadonlyArray<{ label: string; command: string; tone: string }> = [
  {
    label: '€15 Autonomous Buy',
    command: '/buy @sub-agent-base-01 from acme-data.io for 15.00 tEURQ',
    tone: 'auto',
  },
  {
    label: '€500 Co-Sign Required',
    command: '/buy @sub-agent-base-01 from acme-data.io for 500.00 tEURQ',
    tone: 'escalate',
  },
  {
    label: 'Spoofed Twin Domain',
    command: '/buy @sub-agent-base-01 from acme-data-verify.io for 25.00 tEURQ',
    tone: 'block',
  },
  {
    label: 'Revoke Solana Agent',
    command: '/revoke @sub-agent-sol-02',
    tone: 'revoke',
  },
];

function stepIcon(status: 'passed' | 'pending' | 'paused' | 'blocked') {
  switch (status) {
    case 'passed':
      return <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" aria-hidden="true" />;
    case 'paused':
      return <PauseCircle className="h-4 w-4 text-amber-500 shrink-0" aria-hidden="true" />;
    case 'blocked':
      return <ShieldX className="h-4 w-4 text-red-500 shrink-0" aria-hidden="true" />;
    default:
      return <Clock className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />;
  }
}

function progressForTrace(trace?: HandshakeTrace): number {
  if (!trace) return 0;
  const passed = trace.steps.filter((s) => s.status === 'passed').length;
  return Math.round((passed / Math.max(1, trace.steps.length)) * 100);
}

export function CommandCenterView({
  principal,
  agents,
  handshakes,
  escalations,
  onChanged,
}: {
  principal?: PrincipalState;
  agents: SubAgentItem[];
  handshakes: HandshakeTrace[];
  escalations: ConsentEscalation[];
  onChanged: () => void;
}) {
  const [command, setCommand] = useState(PRESET_COMMANDS[0]!.command);
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    variant: 'success' | 'warning' | 'error' | 'info';
    title: string;
    detail: string;
  } | null>(null);
  const [activeEscalation, setActiveEscalation] = useState<ConsentEscalation | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);

  const pendingEscalations = escalations.filter((e) => e.status === 'AWAITING_HUMAN_CONSENT');
  const activeTrace =
    handshakes.find((t) => t.traceId === selectedTraceId) ?? handshakes[0];

  async function runCommand(cmdText: string) {
    if (!principal || !cmdText.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.dispatchCommand(principal.principalAccount, cmdText.trim());
      const body = res.data;
      const code = typeof body.code === 'string' ? body.code : undefined;
      const message = typeof body.message === 'string' ? body.message : undefined;
      const trace = body.trace as HandshakeTrace | undefined;
      if (trace?.traceId) {
        setSelectedTraceId(trace.traceId);
      }

      if (res.status === 402 && body.escalation) {
        const esc = body.escalation as ConsentEscalation;
        setActiveEscalation(esc);
        setDrawerOpen(true);
        setFeedback({
          variant: 'warning',
          title: 'HTTP 402 HUMAN_CONSENT_REQUIRED',
          detail: `Order #${esc.orderId} paused for Principal approval (${formatEurMinor(esc.amountMinor)}).`,
        });
      } else if (res.ok) {
        setFeedback({
          variant: 'success',
          title: typeof body.status === 'string' ? `Command succeeded (${body.status})` : 'Command executed',
          detail: message ?? 'Transaction anchored and logged in the Article 12 audit stream.',
        });
      } else {
        setFeedback({
          variant: 'error',
          title: code ? `Blocked — ${code} (HTTP ${res.status})` : `Blocked (HTTP ${res.status})`,
          detail: message ?? 'Request rejected fail-closed with €0.00 tEURQ moved.',
        });
      }
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(agent: SubAgentItem) {
    if (!principal) return;
    setRevokingId(agent.agentId);
    try {
      await api.revokeOne(agent.agentId, principal.principalAccount, 'Operator manual revocation');
      setFeedback({
        variant: 'info',
        title: `Revoked ${agent.handle}`,
        detail: 'Sub-agent key is blocked from future execution clearances.',
      });
      onChanged();
    } finally {
      setRevokingId(null);
    }
  }

  async function handleApprove(orderId: number) {
    const res = await api.approveConsent(orderId);
    if (res.ok) {
      setFeedback({
        variant: 'success',
        title: `Co-signed & settled Order #${orderId}`,
        detail: `Sponsored approval tx ${shortHash(res.data.approvalTx.transactionHash, 12, 8)}`,
      });
    }
    onChanged();
  }

  async function handleReject(orderId: number) {
    await api.rejectConsent(orderId);
    setFeedback({
      variant: 'info',
      title: `Rejected Order #${orderId}`,
      detail: 'No tEURQ left the Principal treasury.',
    });
    onChanged();
  }

  const activeCount = agents.filter((a) => a.status === 'Active').length;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] text-muted-foreground">Active Sub-Agents</div>
            <div className="mt-1 flex items-baseline justify-between">
              <span className="font-mono-tabular text-xl font-semibold">
                {activeCount}
                <span className="text-xs font-normal text-muted-foreground"> / 2,000</span>
              </span>
              <Badge variant={principal?.globalKillSwitch ? 'destructive' : 'success'}>
                {principal?.globalKillSwitch ? 'Frozen' : `Epoch #${principal?.swarmEpoch ?? 1}`}
              </Badge>
            </div>
          </CardPanel>
        </Card>
        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] text-muted-foreground">Auto-Spend Cap</div>
            <div className="mt-1 font-mono-tabular text-xl font-semibold">
              {principal ? formatEurMinor(principal.autoSpendCapMinor, '') : '€50.00'}
            </div>
          </CardPanel>
        </Card>
        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] text-muted-foreground">Daily Swarm Cap</div>
            <div className="mt-1 font-mono-tabular text-xl font-semibold">
              {principal ? formatEurMinor(principal.dailySwarmCapMinor, '') : '€200.00'}
            </div>
          </CardPanel>
        </Card>
        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] text-muted-foreground">Pending Co-Signs</div>
            <div className="mt-1 flex items-baseline justify-between">
              <span className="font-mono-tabular text-xl font-semibold">
                {pendingEscalations.length}
              </span>
              {pendingEscalations.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px]"
                  onClick={() => {
                    setActiveEscalation(pendingEscalations[0]!);
                    setDrawerOpen(true);
                  }}
                >
                  Review
                </Button>
              )}
            </div>
          </CardPanel>
        </Card>
      </div>

      {pendingEscalations.length > 0 && (
        <Alert variant="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <AlertTitle className="flex items-center gap-1.5">
                <UserCheck className="h-4 w-4" aria-hidden="true" />
                {pendingEscalations.length} High-Value Order
                {pendingEscalations.length === 1 ? '' : 's'} Awaiting Principal Co-Sign
              </AlertTitle>
              <AlertDescription>
                Latest: Order #{pendingEscalations[0]!.orderId} ({formatEurMinor(pendingEscalations[0]!.amountMinor)}) to{' '}
                <span className="font-mono-tabular">{pendingEscalations[0]!.sellerDomain}</span>.
              </AlertDescription>
            </div>
            <Button
              size="sm"
              variant="default"
              onClick={() => {
                setActiveEscalation(pendingEscalations[0]!);
                setDrawerOpen(true);
              }}
            >
              Open Consent Drawer
            </Button>
          </div>
        </Alert>
      )}

      <div className="grid gap-5 xl:grid-cols-12">
        <div className="space-y-5 xl:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle>Slash-Command Swarm Composer</CardTitle>
              <CardDescription>
                Dispatch live x402 purchases or revoke delegated keys through the Concordium policy firewall.
              </CardDescription>
            </CardHeader>
            <CardPanel className="space-y-3">
              <form
                className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runCommand(command);
                }}
              >
                <Input
                  aria-label="Swarm slash command"
                  className="font-mono-tabular text-xs"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="/buy @sub-agent-base-01 from acme-data.io for 15.00 tEURQ"
                />
                <Button type="submit" size="sm" loading={busy} className="shrink-0">
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  Dispatch
                </Button>
              </form>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_COMMANDS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setCommand(preset.command);
                      void runCommand(preset.command);
                    }}
                    className="cursor-pointer rounded-md border border-border bg-muted/45 px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {feedback && (
                <Alert variant={feedback.variant}>
                  <AlertTitle>{feedback.title}</AlertTitle>
                  <AlertDescription>{feedback.detail}</AlertDescription>
                </Alert>
              )}
            </CardPanel>
          </Card>

          <Frame>
            <FramePanel>
              <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight">Delegated Sub-Agent Fleet</h2>
                  <p className="text-[11px] text-muted-foreground">
                    Cross-chain Base (secp256k1) and Solana (ed25519) keys anchored under one Principal.
                  </p>
                </div>
                <Badge variant="outline" className="font-mono-tabular">
                  {agents.length} registered
                </Badge>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Agent</TableHead>
                    <TableHead>Chain</TableHead>
                    <TableHead>Daily Spend</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {agents.map((agent) => {
                    const pct = Math.min(
                      100,
                      Math.round((agent.spentTodayMinor / Math.max(1, agent.dailyCapMinor)) * 100),
                    );
                    return (
                      <TableRow key={agent.agentId}>
                        <TableCell>
                          <PreviewCard>
                            <PreviewCardTrigger
                              render={
                                <button
                                  type="button"
                                  className="cursor-pointer text-left font-mono-tabular font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-ring"
                                />
                              }
                            >
                              {agent.handle}
                            </PreviewCardTrigger>
                            <PreviewCardPopup>
                              <div className="space-y-1.5 text-[11px]">
                                <div className="font-semibold text-foreground">{agent.label}</div>
                                <div className="flex justify-between gap-2">
                                  <span className="text-muted-foreground">Badge</span>
                                  <span className="font-mono-tabular">{agent.badgeId}</span>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <span className="text-muted-foreground">Public Key</span>
                                  <span className="font-mono-tabular">
                                    {shortHash(agent.publicKeyHex, 8, 6)}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <span className="text-muted-foreground">Card SHA-256</span>
                                  <span className="font-mono-tabular">
                                    {shortHash(agent.agentCardHash, 8, 6)}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <span className="text-muted-foreground">Per-Tx Cap</span>
                                  <span className="font-mono-tabular">
                                    {formatEurMinor(agent.perTxCapMinor)}
                                  </span>
                                </div>
                              </div>
                            </PreviewCardPopup>
                          </PreviewCard>
                          <div className="text-[11px] text-muted-foreground">{agent.label}</div>
                        </TableCell>
                        <TableCell>
                          <span className="font-mono-tabular text-[11px]">{agent.chainNamespace}</span>
                        </TableCell>
                        <TableCell className="min-w-[140px]">
                          <div className="space-y-1">
                            <div className="flex justify-between font-mono-tabular text-[11px]">
                              <span>{formatEurMinor(agent.spentTodayMinor, '')}</span>
                              <span className="text-muted-foreground">
                                / {formatEurMinor(agent.dailyCapMinor, '')}
                              </span>
                            </div>
                            <Meter
                              value={pct}
                              min={0}
                              max={100}
                              aria-label={`${agent.handle} daily spend utilization`}
                            >
                              <MeterTrack>
                                <MeterIndicator />
                              </MeterTrack>
                            </Meter>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              agent.status === 'Active'
                                ? 'success'
                                : agent.status === 'Paused'
                                  ? 'warning'
                                  : 'destructive'
                            }
                          >
                            {agent.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="destructive-outline"
                            size="sm"
                            disabled={agent.status === 'Revoked'}
                            loading={revokingId === agent.agentId}
                            onClick={() => void handleRevoke(agent)}
                            className="h-7 px-2.5 text-[11px]"
                          >
                            Revoke
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </FramePanel>
          </Frame>
        </div>

        <div className="space-y-4 xl:col-span-5">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <CardTitle>Live x402 + ZK Handshake Inspector</CardTitle>
                  <CardDescription>
                    Four-stage cryptographic verification trace per checkout.
                  </CardDescription>
                </div>
                {activeTrace && (
                  <Badge
                    variant={
                      activeTrace.status === 'SETTLED'
                        ? 'success'
                        : activeTrace.status === 'AWAITING_HUMAN_CONSENT'
                          ? 'warning'
                          : activeTrace.status === 'BLOCKED'
                            ? 'destructive'
                            : 'info'
                    }
                  >
                    {activeTrace.status}
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardPanel className="space-y-4">
              {activeTrace ? (
                <>
                  <div className="rounded-lg border border-border bg-muted/25 p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono-tabular font-semibold">
                        Order #{activeTrace.orderId} · {activeTrace.merchantDomain}
                      </span>
                      <span className="font-mono-tabular font-semibold">
                        {formatEurMinor(activeTrace.amountMinor, activeTrace.currency)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span className="font-mono-tabular">{activeTrace.agentHandle}</span>
                      <span className="font-mono-tabular">{progressForTrace(activeTrace)}% verified</span>
                    </div>
                    <Progress
                      value={progressForTrace(activeTrace)}
                      aria-label="Handshake verification progress"
                    />
                  </div>

                  <div className="space-y-2.5">
                    {activeTrace.steps.map((s) => (
                      <div key={s.step} className="rounded-lg border border-border/80 bg-card p-3">
                        <div className="flex items-start gap-2.5">
                          {stepIcon(s.status)}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-foreground">{s.label}</span>
                              <span className="font-mono-tabular text-[10px] uppercase text-muted-foreground">
                                {s.status}
                              </span>
                            </div>
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              {s.detail}
                            </p>
                            {s.proof && Object.keys(s.proof).length > 0 && (
                              <Collapsible>
                                <CollapsibleTrigger className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-ring hover:underline">
                                  <ChevronDown className="h-3 w-3" aria-hidden="true" />
                                  Inspect cryptographic proof
                                </CollapsibleTrigger>
                                <CollapsiblePanel>
                                  <dl className="mt-2 space-y-1 rounded-md border border-border bg-muted/40 p-2 font-mono-tabular text-[10px]">
                                    {Object.entries(s.proof).map(([k, v]) => (
                                      <div key={k} className="flex justify-between gap-2">
                                        <dt className="text-muted-foreground">{k}</dt>
                                        <dd className="truncate text-foreground">{v}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                </CollapsiblePanel>
                              </Collapsible>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {handshakes.length > 1 && (
                    <div className="space-y-1.5 border-t border-border/70 pt-3">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        Recent Traces
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {handshakes.slice(0, 6).map((t) => (
                          <button
                            key={t.traceId}
                            type="button"
                            onClick={() => setSelectedTraceId(t.traceId)}
                            className={`cursor-pointer rounded-md border px-2 py-1 font-mono-tabular text-[10px] transition-colors ${
                              t.traceId === activeTrace.traceId
                                ? 'border-ring bg-accent text-foreground'
                                : 'border-border bg-muted/35 text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            #{t.orderId} · {t.merchantDomain}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-2 text-xs text-muted-foreground py-6 justify-center">
                  <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                  Dispatch a slash command to inspect a live handshake.
                </div>
              )}
            </CardPanel>
          </Card>
        </div>
      </div>

      <HumanConsentDrawer
        escalation={activeEscalation}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        onApprove={handleApprove}
        onReject={handleReject}
      />
    </div>
  );
}
