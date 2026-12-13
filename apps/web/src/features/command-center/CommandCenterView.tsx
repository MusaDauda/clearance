import { useConcordiumWallet } from '@/lib/wallet';
import { WalletAgentPanel } from './WalletAgentPanel';
import { useEffect, useId, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Pause,
  PauseCircle,
  Play,
  Send,
  ShieldAlert,
  ShieldX,
  SlidersHorizontal,
  UserCheck,
} from 'lucide-react';
import {
  api,
  type ConsentEscalation,
  type HandshakeTrace,
  type PrincipalState,
  type SubAgentItem,
  type TelemetryResponse,
  type TreasuryCashflowPoint,
} from '@/lib/api';
import { cn, formatEurMinor, shortHash } from '@/lib/utils';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DelegateAgentDialog } from '@/features/command-center/DelegateAgentDialog';
import { HumanConsentDrawer } from '@/features/command-center/HumanConsentDrawer';
import { SubAgentDrawer } from '@/features/command-center/SubAgentDrawer';

let lastConsumedDelegateRequest = 0;

const PRESET_COMMANDS: ReadonlyArray<{ label: string; command: string }> = [
  {
    label: '€15 Autonomous Buy',
    command: '/buy @sub-agent-base-01 from acme-data.io for 15.00 tEURQ',
  },
  {
    label: '€500 Co-Sign Required',
    command: '/buy @sub-agent-base-01 from acme-data.io for 500.00 tEURQ',
  },
  {
    label: 'Spoofed Twin Domain',
    command: '/buy @sub-agent-base-01 from acme-data-verify.io for 25.00 tEURQ',
  },
  {
    label: 'Revoke Solana Agent',
    command: '/revoke @sub-agent-sol-02',
  },
];

const TESTNET_COMMANDS = [
  { label: '75 tEURQ purchase', command: '/buy @base-budget-500 from clearance.cv for 75 tEURQ' },
  { label: '125 tEURQ approval', command: '/buy @solana-budget-500 from clearance.cv for 125 tEURQ' },
];

function stepIcon(status: 'passed' | 'pending' | 'paused' | 'blocked') {
  switch (status) {
    case 'passed':
      return (
        <CheckCircle2
          className="h-4 w-4 shrink-0 text-success-foreground"
          aria-hidden="true"
        />
      );
    case 'paused':
      return (
        <PauseCircle
          className="h-4 w-4 shrink-0 text-warning-foreground"
          aria-hidden="true"
        />
      );
    case 'blocked':
      return (
        <ShieldX
          className="h-4 w-4 shrink-0 text-critical-fg"
          aria-hidden="true"
        />
      );
    default:
      return <Clock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
}

function traceStatusMeta(status: HandshakeTrace['status']): {
  label: string;
  variant: 'success' | 'warning' | 'destructive' | 'info';
} {
  switch (status) {
    case 'SETTLED':
      return { label: 'SETTLED', variant: 'success' };
    case 'AWAITING_HUMAN_CONSENT':
      return { label: 'CO-SIGN', variant: 'warning' };
    case 'BLOCKED':
      return { label: 'BLOCKED', variant: 'destructive' };
    default:
      return { label: 'LOCKED', variant: 'info' };
  }
}

function progressForTrace(trace?: HandshakeTrace): number {
  if (!trace) return 0;
  const passed = trace.steps.filter((s) => s.status === 'passed').length;
  return Math.round((passed / Math.max(1, trace.steps.length)) * 100);
}

function formatEurValue(value: number): string {
  return `€${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function TreasuryCashflowChart({
  series,
  currentBalanceEur,
}: {
  series: readonly TreasuryCashflowPoint[];
  currentBalanceEur: number;
}) {
  const gradientId = useId();
  const width = 460;
  const height = 108;
  const padX = 12;
  const padTop = 12;
  const padBottom = 14;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const first = series[0];
  const last = series[series.length - 1];
  const startEur = first ? first.balanceEur : currentBalanceEur;
  const endEur = last ? last.balanceEur : currentBalanceEur;
  const settledEur = last ? last.settledEur : 0;
  const deltaEur = endEur - startEur;

  let coords: Array<{ x: number; y: number; point: TreasuryCashflowPoint }> = [];
  if (series.length >= 2) {
    const values = series.map((p) => p.balanceEur);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const span = maxVal - minVal;
    const low = span === 0 ? minVal - 10 : minVal - span * 0.16;
    const high = span === 0 ? maxVal + 10 : maxVal + span * 0.14;
    const denom = Math.max(0.01, high - low);

    coords = series.map((point, index) => ({
      x: padX + (index / (series.length - 1)) * plotW,
      y: padTop + (1 - (point.balanceEur - low) / denom) * plotH,
      point,
    }));
  } else if (series.length === 1 && first) {
    coords = [{ x: padX + plotW / 2, y: padTop + plotH / 2, point: first }];
  }

  const linePath =
    coords.length >= 2
      ? coords
          .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
          .join(' ')
      : `M${padX},${(padTop + plotH / 2).toFixed(1)} L${padX + plotW},${(padTop + plotH / 2).toFixed(1)}`;

  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const baselineY = padTop + plotH;
  const areaPath =
    coords.length >= 2 && firstCoord && lastCoord
      ? `${linePath} L${lastCoord.x.toFixed(1)},${baselineY.toFixed(1)} L${firstCoord.x.toFixed(1)},${baselineY.toFixed(1)} Z`
      : `${linePath} L${padX + plotW},${baselineY.toFixed(1)} L${padX},${baselineY.toFixed(1)} Z`;

  const xLabels: TreasuryCashflowPoint[] =
    series.length <= 5
      ? [...series]
      : [
          series[0]!,
          series[Math.floor((series.length - 1) / 2)]!,
          series[series.length - 1]!,
        ];

  return (
    <div className="flex h-full flex-col justify-between gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px]">
        <span className="font-medium text-muted-foreground">Treasury Cashflow Trajectory</span>
        <div className="flex flex-wrap items-center gap-3 font-mono-tabular">
          <span className="text-muted-foreground">
            Open <span className="text-foreground">{formatEurValue(startEur)}</span>
          </span>
          <span
            className={cn(
              'font-medium',
              deltaEur < 0
                ? 'text-warning-foreground'
                : 'text-success-foreground',
            )}
          >
            {deltaEur >= 0 ? '+' : '-'}
            {formatEurValue(Math.abs(deltaEur))}
          </span>
          <span className="text-muted-foreground">
            Settled <span className="text-foreground">{formatEurValue(settledEur)}</span>
          </span>
        </div>
      </div>

      <div className="rounded-[2px] border border-border/70 bg-muted/20 px-2 pt-1.5 pb-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-24 w-full overflow-visible"
          aria-hidden="true"
          focusable="false"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--ring)" stopOpacity="0.26" />
              <stop offset="100%" stopColor="var(--ring)" stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <line
            x1={padX}
            y1={padTop}
            x2={padX + plotW}
            y2={padTop}
            stroke="var(--border)"
            strokeDasharray="3 4"
            strokeWidth="1"
          />
          <line
            x1={padX}
            y1={padTop + plotH / 2}
            x2={padX + plotW}
            y2={padTop + plotH / 2}
            stroke="var(--border)"
            strokeDasharray="3 4"
            strokeWidth="1"
          />
          <line
            x1={padX}
            y1={baselineY}
            x2={padX + plotW}
            y2={baselineY}
            stroke="var(--border)"
            strokeWidth="1"
          />
          <path d={areaPath} fill={`url(#${gradientId})`} />
          <path
            d={linePath}
            fill="none"
            stroke="var(--ring)"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {coords.map((c, idx) => (
            <circle
              key={`${c.point.label}-${idx}`}
              cx={c.x}
              cy={c.y}
              r={idx === coords.length - 1 ? 3.5 : 2.2}
              fill="var(--card)"
              stroke="var(--ring)"
              strokeWidth="1.75"
            />
          ))}
        </svg>

        <div className="mt-0.5 flex items-center justify-between px-1 font-mono-tabular text-[10px] text-muted-foreground">
          {xLabels.length > 0 ? (
            xLabels.map((pt, idx) => (
              <span key={`${pt.label}-${idx}`}>{pt.label}</span>
            ))
          ) : (
            <span>Awaiting settlement events · Current {formatEurValue(currentBalanceEur)}</span>
          )}
        </div>
      </div>

      <p className="sr-only">
        Treasury balance moved from {formatEurValue(startEur)} to {formatEurValue(endEur)} with{' '}
        {formatEurValue(settledEur)} settled across {series.length} snapshot point
        {series.length === 1 ? '' : 's'}.
      </p>
    </div>
  );
}

export function CommandCenterView({
  principal,
  telemetry,
  agents,
  handshakes,
  escalations,
  delegateOpenRequest = 0,
  onChanged,
  hostedBuyer,
  testnetPilot = false,
}: {
  principal?: PrincipalState;
  telemetry?: TelemetryResponse;
  agents: SubAgentItem[];
  handshakes: HandshakeTrace[];
  escalations: ConsentEscalation[];
  delegateOpenRequest?: number;
  onChanged: () => void;
  hostedBuyer?: string;
  testnetPilot?: boolean;
}) {
  const connectedWallet = useConcordiumWallet();
  const walletOnly = testnetPilot && (!hostedBuyer || connectedWallet.accountAddress !== hostedBuyer);
  function showWalletAgents() {
    const panel = document.getElementById('wallet-agents');
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: 'center' });
  }
  const [command, setCommand] = useState((testnetPilot ? TESTNET_COMMANDS : PRESET_COMMANDS)[0]!.command);
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    receipt?: string;
    variant: 'success' | 'warning' | 'error' | 'info';
    title: string;
    detail: string;
  } | null>(null);

  const [delegateOpen, setDelegateOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [subAgentDrawerOpen, setSubAgentDrawerOpen] = useState(false);
  const [activeEscalation, setActiveEscalation] = useState<ConsentEscalation | null>(null);
  const [consentDrawerOpen, setConsentDrawerOpen] = useState(false);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [copiedProofKey, setCopiedProofKey] = useState<string | null>(null);

  useEffect(() => {
    if (delegateOpenRequest > lastConsumedDelegateRequest) {
      lastConsumedDelegateRequest = delegateOpenRequest;
      setSubAgentDrawerOpen(false);
      setConsentDrawerOpen(false);
      if (walletOnly) showWalletAgents();
      else setDelegateOpen(true);
    }
  }, [delegateOpenRequest, walletOnly]);

  const pendingEscalations = escalations.filter((e) => e.status === 'AWAITING_HUMAN_CONSENT');
  const activeTrace = handshakes.find((t) => t.traceId === selectedTraceId) ?? handshakes[0];
  const selectedAgent = agents.find((a) => a.agentId === selectedAgentId) ?? null;
  const liveEscalation = activeEscalation
    ? (escalations.find((e) => e.orderId === activeEscalation.orderId) ?? activeEscalation)
    : null;

  const activeCount = agents.filter((a) => a.status === 'Active').length;
  const balanceMinor = principal?.teurqBalanceMinor ?? 0;
  const metrics = telemetry?.treasuryMetrics;
  const lockedEscrowMinor = metrics?.lockedEscrowMinor ?? 0;
  const settledVolumeMinor = metrics?.settledVolumeMinor ?? 0;
  const spentTodayMinor =
    metrics?.spentTodayMinor ?? agents.reduce((sum, a) => sum + a.spentTodayMinor, 0);
  const dailySwarmCapMinor = principal?.dailySwarmCapMinor ?? 200_000_000;
  const swarmSpendPct = Math.min(
    100,
    Math.round((spentTodayMinor / Math.max(1, dailySwarmCapMinor)) * 100),
  );
  const blockedThreatsCount = metrics?.blockedThreatsCount ?? 0;
  const cashflowSeries = metrics?.cashflowSeries ?? [];

  function openSubAgentDrawer(agent: SubAgentItem) {
    setConsentDrawerOpen(false);
    setSelectedAgentId(agent.agentId);
    setSubAgentDrawerOpen(true);
  }

  function openConsentDrawer(escalation: ConsentEscalation) {
    setSubAgentDrawerOpen(false);
    setActiveEscalation(escalation);
    setConsentDrawerOpen(true);
  }

  async function runCommand(cmdText: string) {
    if (!principal || !cmdText.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      if (testnetPilot) {
        const lower = cmdText.trim().toLowerCase();
        if (lower.startsWith('/revoke')) {
          const alias = lower.replace(/^\/revoke\s+@/, '');
          const res = await api.hostedRevokeAgent(alias, 'Revoked via Command Center');
          setFeedback(
            res.ok
              ? {
                  variant: 'info',
                  title: `Revoked ${alias}`,
                  detail: 'Hosted Testnet worker blocked from signing new orders.',
                }
              : {
                  variant: 'error',
                  title: 'Revocation failed',
                  detail: res.data.message ?? `HTTP ${res.status}`,
                },
          );
        } else {
          const match = /^\/buy @([a-z0-9-]+) from ([a-z0-9.-]+) for (\d{1,9}(?:\.\d{1,6})?) teurq$/.exec(lower);
          if (!match) throw new Error('Use /buy @agent from clearance.cv for 75 tEURQ');
          const fleet = await api.hostedOverview();
          const agent = fleet.agents.find(a => a.alias === match[1] && !a.revoked);
          if (!agent) throw new Error('Select an active delegated agent');
          const amount = Math.round(Number(match[3]) * 1_000_000);
          const terms = { agentAlias: agent.alias, amountMinor: String(amount), merchantDomain: match[2]! };
          const res = amount > Number(agent.perTxCapMinor) ? await api.hostedOverCapOrder(terms) : await api.hostedUnderCapOrder(terms);
          if (!res.ok || !res.data.run) throw new Error(res.data.message ?? 'Checkout failed');
          const run = res.data.run;
          setFeedback({ variant: run.state === 'pending_approval' ? 'warning' : 'success',
            title: `Order #${run.orderId}`, detail: `${match[3]} tEURQ · ${run.state}`,
            receipt: String(run.details.ccdscanUrl ?? '') });
        }
        onChanged();
        return;
      }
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
        openConsentDrawer(esc);
        setFeedback({
          variant: 'warning',
          title: 'HTTP 402 HUMAN_CONSENT_REQUIRED',
          detail: `Order #${esc.orderId} paused for Principal approval (${formatEurMinor(esc.amountMinor)}).`,
        });
      } else if (res.ok) {
        setFeedback({
          variant: 'success',
          title:
            typeof body.status === 'string'
              ? `Command succeeded (${body.status})`
              : 'Command executed',
          detail: message ?? 'Transaction anchored and logged in the Article 12 audit stream.',
        });
      } else {
        setFeedback({
          variant: 'error',
          title: code ? `Blocked: ${code} (HTTP ${res.status})` : `Blocked (HTTP ${res.status})`,
          detail: message ?? 'Request rejected fail-closed with €0.00 tEURQ moved.',
        });
      }
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePause(agent: SubAgentItem) {
    if (!principal) return;
    if (testnetPilot) {
      setTogglingId(agent.agentId);
      try {
        const res =
          agent.status === 'Active'
            ? await api.hostedRevokeAgent(agent.agentId, 'Paused from Command Center')
            : await api.hostedRestoreAgent(agent.agentId);
        if (res.ok) {
          setFeedback({
            variant: agent.status === 'Active' ? 'warning' : 'success',
            title: agent.status === 'Active' ? `Revoked ${agent.handle}` : `Restored ${agent.handle}`,
            detail:
              agent.status === 'Active'
                ? 'Hosted Testnet agent blocked from executing purchases.'
                : 'Hosted Testnet agent restored for sponsored execution.',
          });
          onChanged();
        }
      } finally {
        setTogglingId(null);
      }
      return;
    }
    if (agent.status === 'Revoked') return;
    const nextStatus: 'Active' | 'Paused' = agent.status === 'Paused' ? 'Active' : 'Paused';
    setTogglingId(agent.agentId);
    try {
      const res = await api.updateSubAgent(agent.agentId, {
        principalAccount: principal.principalAccount,
        status: nextStatus,
      });
      if (res.ok) {
        setFeedback({
          variant: nextStatus === 'Paused' ? 'warning' : 'success',
          title:
            nextStatus === 'Paused'
              ? `Paused ${agent.handle}`
              : `Resumed ${agent.handle}`,
          detail:
            nextStatus === 'Paused'
              ? 'Delegated checkout clearance is temporarily frozen.'
              : 'Standing session re-issued; autonomous clearance resumed.',
        });
        onChanged();
      } else {
        setFeedback({
          variant: 'error',
          title: `Could not update ${agent.handle}`,
          detail: res.data.message ?? `Request failed (HTTP ${res.status}).`,
        });
      }
    } finally {
      setTogglingId(null);
    }
  }

  async function handleRevoke(agent: SubAgentItem) {
    if (!principal || agent.status === 'Revoked') return;
    setRevokingId(agent.agentId);
    try {
      if (testnetPilot) {
        const res = await api.hostedRevokeAgent(agent.agentId, 'Operator manual revocation');
        if (res.ok) {
          setFeedback({
            variant: 'info',
            title: `Revoked ${agent.handle}`,
            detail: 'Hosted Testnet worker key is blocked from future execution clearances.',
          });
          onChanged();
        } else {
          setFeedback({
            variant: 'error',
            title: `Could not revoke ${agent.handle}`,
            detail: res.data.message ?? `Request failed (HTTP ${res.status}).`,
          });
        }
        return;
      }
      const res = await api.revokeOne(
        agent.agentId,
        principal.principalAccount,
        'Operator manual revocation',
      );
      if (res.ok) {
        setFeedback({
          variant: 'info',
          title: `Revoked ${agent.handle}`,
          detail: 'Sub-agent key is blocked from future execution clearances.',
        });
        onChanged();
      } else {
        setFeedback({
          variant: 'error',
          title: `Could not revoke ${agent.handle}`,
          detail: `Request failed (HTTP ${res.status}).`,
        });
      }
    } finally {
      setRevokingId(null);
    }
  }

  async function handleApprove(orderId: number, reviewerNote?: string) {
    if (testnetPilot) {
      const res = await api.hostedApproveOrder(String(orderId));
      if (res.ok && res.data.run) {
        const tx = String(res.data.run.details.releaseTxHash ?? res.data.run.details.approvalTxHash ?? '');
        setFeedback({
          variant: 'success',
          title: `Co-signed & settled Order #${orderId} on Concordium Testnet`,
          detail: `Finalized settlement tx ${shortHash(tx, 12, 8)}`,
        });
      } else {
        setFeedback({
          variant: 'error',
          title: `Approval failed for Order #${orderId}`,
          detail: res.data.message ?? `Server returned HTTP ${res.status}.`,
        });
      }
      onChanged();
      return;
    }
    const res = await api.approveConsent(orderId, reviewerNote);
    if (res.ok) {
      const noteSuffix = reviewerNote ? ` · Note: "${reviewerNote}"` : '';
      setFeedback({
        variant: 'success',
        title: `Co-signed & settled Order #${orderId}`,
        detail: `Sponsored approval tx ${shortHash(res.data.approvalTx.transactionHash, 12, 8)}${noteSuffix}`,
      });
    } else {
      setFeedback({
        variant: 'error',
        title: `Approval failed for Order #${orderId}`,
        detail: `Server returned HTTP ${res.status}.`,
      });
    }
    onChanged();
  }

  async function handleReject(orderId: number, reviewerNote?: string) {
    await api.rejectConsent(orderId, reviewerNote);
    setFeedback({
      variant: 'info',
      title: `Rejected Order #${orderId}`,
      detail: reviewerNote
        ? `No tEURQ moved · Note recorded: "${reviewerNote}"`
        : 'No tEURQ left the Principal treasury.',
    });
    onChanged();
  }

  async function handleCopyProof(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedProofKey(id);
      window.setTimeout(() => setCopiedProofKey(null), 1500);
    } catch {
      setCopiedProofKey(null);
    }
  }

  return (
    <div className="space-y-5">
      {testnetPilot && <WalletAgentPanel key={connectedWallet.accountAddress} />}
      {walletOnly && <p className="rounded border border-border p-4">Only the operator can spend from the hosted treasury below. Use My wallet agents above to register an agent, place orders and approve purchases.</p>}
      <Card>
        <CardPanel className="grid gap-5 py-4 lg:grid-cols-12 lg:items-center">
          <div className="flex flex-col justify-between gap-3.5 lg:col-span-5 lg:border-r lg:border-border/70 lg:pr-5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Principal Treasury Balance
                </span>
                <Badge variant={principal?.globalKillSwitch ? 'destructive' : 'success'}>
                  {principal?.globalKillSwitch ? 'Swarm Frozen' : `Epoch #${principal?.swarmEpoch ?? 1}`}
                </Badge>
              </div>
              <div
                data-slot="monetary-amount"
                className="font-mono-tabular text-2xl font-semibold tracking-tight text-foreground sm:text-3xl"
              >
                {principal ? formatEurMinor(balanceMinor) : '€10,000.00 tEURQ'}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono-tabular text-[11px] text-muted-foreground">
                <span>
                  Auto cap{' '}
                  <span className="text-foreground">
                    {principal ? formatEurMinor(principal.autoSpendCapMinor, '').trim() : '€50.00'}
                  </span>
                </span>
                <span>
                  Settled{' '}
                  <span className="text-foreground">
                    {formatEurMinor(settledVolumeMinor, '').trim()}
                  </span>
                </span>
                <span>€0.00 user gas</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="default"
                disabled={Boolean(principal?.globalKillSwitch)}
                onClick={() => walletOnly ? showWalletAgents() : setDelegateOpen(true)}
              >
                {walletOnly ? 'Manage my wallet agents' : '+ Delegate Sub-Agent'}
              </Button>
              {pendingEscalations.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openConsentDrawer(pendingEscalations[0]!)}
                >
                  <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Review Co-Signs ({pendingEscalations.length})
                </Button>
              )}
            </div>
          </div>

          <div className="lg:col-span-7">
            <TreasuryCashflowChart
              series={cashflowSeries}
              currentBalanceEur={balanceMinor / 1_000_000}
            />
          </div>
        </CardPanel>
      </Card>

      <section
        aria-label="Treasury and swarm telemetry"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] font-medium text-muted-foreground">Locked in Escrow</div>
            <div
              data-slot="monetary-amount"
              className="mt-1 font-mono-tabular text-lg font-semibold text-foreground"
            >
              {formatEurMinor(lockedEscrowMinor, '').trim()}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Active commit-reveal holds
            </div>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="space-y-1.5 py-3.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-muted-foreground">24h Swarm Spend</span>
              <span className="font-mono-tabular text-muted-foreground">{swarmSpendPct}%</span>
            </div>
            <div className="flex items-baseline gap-1 font-mono-tabular">
              <span className="text-lg font-semibold text-foreground">
                {formatEurMinor(spentTodayMinor, '').trim()}
              </span>
              <span className="text-[11px] text-muted-foreground">
                / {formatEurMinor(dailySwarmCapMinor, '').trim()}
              </span>
            </div>
            <Meter
              value={swarmSpendPct}
              min={0}
              max={100}
              aria-label="24-hour rolling swarm spend against daily cap"
            >
              <MeterTrack>
                <MeterIndicator />
              </MeterTrack>
            </Meter>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] font-medium text-muted-foreground">Active Fleet</div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="font-mono-tabular text-lg font-semibold text-foreground">
                {activeCount}
                <span className="text-xs font-normal text-muted-foreground"> / 2,000</span>
              </span>
              <Badge variant={principal?.globalKillSwitch ? 'destructive' : 'secondary'} className="font-mono-tabular">
                {principal?.globalKillSwitch ? 'Frozen' : `Epoch #${principal?.swarmEpoch ?? 1}`}
              </Badge>
            </div>
            <div className="mt-0.5 font-mono-tabular text-[11px] text-muted-foreground">
              {agents.length} total registered
            </div>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="py-3.5">
            <div className="text-[11px] font-medium text-muted-foreground">Threats Blocked</div>
            <div className="mt-1 font-mono-tabular text-lg font-semibold text-foreground">
              {blockedThreatsCount.toLocaleString('en-US')}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              €0.00 tEURQ lost fail-closed
            </div>
          </CardPanel>
        </Card>
      </section>

      {pendingEscalations.length > 0 && (
        <Alert variant="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <AlertTitle className="flex items-center gap-1.5">
                <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                {pendingEscalations.length} High-Value Order
                {pendingEscalations.length === 1 ? '' : 's'} Awaiting Principal Co-Sign
              </AlertTitle>
              <AlertDescription>
                Latest: Order #{pendingEscalations[0]!.orderId} (
                <span className="font-mono-tabular">
                  {formatEurMinor(pendingEscalations[0]!.amountMinor)}
                </span>
                ) to{' '}
                <span className="font-mono-tabular">{pendingEscalations[0]!.sellerDomain}</span>.
              </AlertDescription>
            </div>
            <Button
              size="sm"
              variant="default"
              onClick={() => openConsentDrawer(pendingEscalations[0]!)}
            >
              Open Consent Drawer
            </Button>
          </div>
        </Alert>
      )}

      <Frame>
        <FramePanel>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Delegated Sub-Agent Fleet
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Select any row to inspect keys, freeze execution, or adjust live spending caps.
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
                <TableHead>Per-Tx Cap</TableHead>
                <TableHead>Daily Spend</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agents.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-xs text-muted-foreground">
                    No sub-agents registered under this Principal yet.
                  </TableCell>
                </TableRow>
              ) : (
                agents.map((agent) => {
                  const pct = Math.min(
                    100,
                    Math.round((agent.spentTodayMinor / Math.max(1, agent.dailyCapMinor)) * 100),
                  );
                  const isRevoked = agent.status === 'Revoked';
                  const isPaused = agent.status === 'Paused';
                  return (
                    <TableRow
                      key={agent.agentId}
                      onClick={() => openSubAgentDrawer(agent)}
                      className="cursor-pointer transition-[background-color] duration-150"
                    >
                      <TableCell>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openSubAgentDrawer(agent);
                          }}
                          className="inline-flex min-h-6 cursor-pointer items-center text-left font-mono-tabular text-xs font-medium text-foreground underline decoration-border underline-offset-4 transition-[color,text-decoration-color] duration-150 hover:decoration-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {agent.handle}
                        </button>
                        <div className="text-[11px] text-muted-foreground">
                          {agent.label} · <span className="font-mono-tabular">{agent.badgeId}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="font-mono-tabular text-[11px] text-foreground">
                          {agent.chainNamespace}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="font-mono-tabular text-[11px] text-foreground">
                          {formatEurMinor(agent.perTxCapMinor, '').trim()}
                        </span>
                      </TableCell>
                      <TableCell className="min-w-[155px]">
                        <div className="space-y-1">
                          <div className="flex justify-between gap-2 font-mono-tabular text-[11px]">
                            <span className="text-foreground">
                              {formatEurMinor(agent.spentTodayMinor, '').trim()}
                            </span>
                            <span className="text-muted-foreground">
                              / {formatEurMinor(agent.dailyCapMinor, '').trim()}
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
                        <div
                          className="inline-flex items-center justify-end gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Inspect ${agent.handle}`}
                            onClick={() => openSubAgentDrawer(agent)}
                            className="h-7 px-2 text-[11px]"
                          >
                            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                            Inspect
                          </Button>
                          {!isRevoked && (
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={togglingId === agent.agentId}
                              disabled={walletOnly ||
                                revokingId === agent.agentId ||
                                (isPaused && Boolean(principal?.globalKillSwitch))
                              }
                              onClick={() => void handleTogglePause(agent)}
                              className="h-7 px-2 text-[11px]"
                            >
                              {isPaused ? (
                                <>
                                  <Play className="h-3 w-3" aria-hidden="true" />
                                  Resume
                                </>
                              ) : (
                                <>
                                  <Pause className="h-3 w-3" aria-hidden="true" />
                                  Pause
                                </>
                              )}
                            </Button>
                          )}
                          <Button
                            variant="destructive-outline"
                            size="sm"
                            disabled={walletOnly || isRevoked || togglingId === agent.agentId}
                            loading={revokingId === agent.agentId}
                            onClick={() => void handleRevoke(agent)}
                            className="h-7 px-2.5 text-[11px]"
                          >
                            Revoke
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </FramePanel>
      </Frame>

      <section aria-label="Execution workbench" className="space-y-4">
        <Card>
          <CardHeader className="py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Slash-Command Swarm Composer</CardTitle>
                <CardDescription>
                  Dispatch live x402 purchases or revoke delegated keys through the Concordium policy firewall.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(testnetPilot ? TESTNET_COMMANDS : PRESET_COMMANDS).map((preset) => (
                  <button
                    key={preset.label} disabled={walletOnly}
                    type="button"
                    onClick={() => {
                      setCommand(preset.command);
                      void runCommand(preset.command);
                    }}
                    className="min-h-7 cursor-pointer rounded-md border border-border bg-muted/45 px-2.5 py-1 text-[11px] font-medium text-foreground transition-[background-color,border-color] duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardPanel className="space-y-3 py-3.5">
            <form
              className="flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!walletOnly) void runCommand(command);
              }}
            >
              <div className="relative flex-1">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-2 font-mono-tabular text-xs font-semibold text-muted-foreground"
                >
                  $
                </span>
                <Input
                  aria-label="Swarm slash command"
                  className="pl-7 font-mono-tabular text-xs"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="/buy @sub-agent-base-01 from acme-data.io for 15.00 tEURQ"
                />
              </div>
              <Button type="submit" disabled={walletOnly} size="sm" loading={busy} className="h-9 shrink-0 px-4">
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Dispatch
              </Button>
            </form>

            {feedback && (
              <Alert variant={feedback.variant}>
                <AlertTitle>{feedback.title}</AlertTitle>
                <AlertDescription>{feedback.detail} {feedback.receipt && <a href={feedback.receipt} target="_blank" rel="noreferrer">View receipt</a>}</AlertDescription>
              </Alert>
            )}
          </CardPanel>
        </Card>

        <Card>
          <CardHeader className="py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Live x402 + ZK Handshake Inspector</CardTitle>
                <CardDescription>
                  Select any request trace on the left to inspect its four-stage cryptographic verification proof.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-mono-tabular">
                  {handshakes.length} trace{handshakes.length === 1 ? '' : 's'}
                </Badge>
                {activeTrace && (
                  <Badge variant={traceStatusMeta(activeTrace.status).variant} className="font-mono-tabular">
                    {traceStatusMeta(activeTrace.status).label}
                  </Badge>
                )}
              </div>
            </div>
          </CardHeader>

          {activeTrace ? (
            <div className="grid divide-y divide-border/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              <div className="max-h-[430px] overflow-y-auto p-2.5 lg:col-span-5">
                <div className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Request Log
                </div>
                <div className="space-y-1">
                  {handshakes.map((trace) => {
                    const selected = trace.traceId === activeTrace.traceId;
                    const meta = traceStatusMeta(trace.status);
                    return (
                      <button
                        key={trace.traceId}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedTraceId(trace.traceId)}
                        className={cn(
                          'flex w-full min-h-12 cursor-pointer flex-col gap-1.5 rounded-[2px] border px-3 py-2.5 text-left',
                          'transition-[background-color,border-color] duration-150',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          selected
                            ? 'border-ring/70 bg-muted/55'
                            : 'border-transparent bg-transparent hover:border-border/80 hover:bg-muted/30',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <Badge variant={meta.variant} className="font-mono-tabular px-1.5 py-0 text-[10px]">
                              {meta.label}
                            </Badge>
                            <span className="truncate font-mono-tabular text-xs font-semibold text-foreground">
                              #{trace.orderId}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono-tabular text-xs font-semibold text-foreground">
                            {formatEurMinor(trace.amountMinor, '').trim()}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono-tabular text-[11px] text-muted-foreground">
                          <span className="truncate">{trace.merchantDomain}</span>
                          <span className="shrink-0 truncate">{trace.agentHandle}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-4 p-4 lg:col-span-7">
                <div className="space-y-2 rounded-[2px] border border-border bg-muted/25 p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-tabular font-semibold text-foreground">
                      Order #{activeTrace.orderId} · {activeTrace.merchantDomain}
                    </span>
                    <span
                      data-slot="monetary-amount"
                      className="font-mono-tabular font-semibold text-foreground"
                    >
                      {formatEurMinor(activeTrace.amountMinor, activeTrace.currency)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-mono-tabular">
                      {activeTrace.agentHandle} · {activeTrace.orderRef}
                    </span>
                    <span className="font-mono-tabular font-medium text-foreground">
                      {progressForTrace(activeTrace)}% verified
                    </span>
                  </div>
                  <Progress
                    value={progressForTrace(activeTrace)}
                    aria-label="Handshake verification progress"
                  />
                </div>

                <ol className="space-y-2.5">
                  {activeTrace.steps.map((s, idx) => (
                    <li
                      key={s.step}
                      className="relative rounded-[2px] border border-border/80 bg-card p-3"
                    >
                      <div className="flex items-start gap-2.5">
                        <div className="mt-0.5 flex flex-col items-center">
                          {stepIcon(s.status)}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-foreground">
                              <span className="mr-1.5 font-mono-tabular text-[10px] text-muted-foreground">
                                0{idx + 1}
                              </span>
                              {s.label}
                            </span>
                            <span className="font-mono-tabular text-[10px] font-medium uppercase text-muted-foreground">
                              {s.status}
                            </span>
                          </div>
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            {s.detail}
                          </p>
                          {s.proof && Object.keys(s.proof).length > 0 && (
                            <Collapsible>
                              <CollapsibleTrigger className="mt-1 inline-flex min-h-6 cursor-pointer items-center gap-1 rounded px-1 text-[11px] font-medium text-info-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                                Inspect cryptographic proof
                              </CollapsibleTrigger>
                              <CollapsiblePanel>
                                <dl className="mt-2 space-y-1.5 rounded-md border border-border bg-muted/35 p-2.5 font-mono-tabular text-[10px]">
                                  {Object.entries(s.proof).map(([k, v]) => {
                                    const copyId = `${activeTrace.traceId}:${s.step}:${k}`;
                                    return (
                                      <div
                                        key={k}
                                        className="flex items-center justify-between gap-2"
                                      >
                                        <dt className="shrink-0 text-muted-foreground">{k}</dt>
                                        <dd className="flex min-w-0 items-center gap-1.5">
                                          <span className="truncate text-foreground" title={v}>
                                            {v}
                                          </span>
                                          {v.length >= 12 && (
                                            <button
                                              type="button"
                                              aria-label={`Copy ${k}`}
                                              onClick={() => void handleCopyProof(copyId, v)}
                                              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border border-border bg-card text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            >
                                              {copiedProofKey === copyId ? (
                                                <Check className="h-3 w-3" aria-hidden="true" />
                                              ) : (
                                                <Copy className="h-3 w-3" aria-hidden="true" />
                                              )}
                                            </button>
                                          )}
                                        </dd>
                                      </div>
                                    );
                                  })}
                                </dl>
                              </CollapsiblePanel>
                            </Collapsible>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          ) : (
            <CardPanel className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              Dispatch a slash command above to inspect a live cryptographic handshake.
            </CardPanel>
          )}
        </Card>
      </section>

      <DelegateAgentDialog
        testnetPilot={testnetPilot}
        open={delegateOpen && !walletOnly}
        onOpenChange={setDelegateOpen}
        principalAccount={principal?.principalAccount ?? ''}
        defaultPerTxMinor={testnetPilot ? 100_000_000 : principal?.autoSpendCapMinor}
        defaultDailyMinor={testnetPilot ? 500_000_000 : principal?.dailySwarmCapMinor}
        onChanged={onChanged}
        onCreated={(agent, txHash) => {
          setFeedback({
            variant: 'success',
            title: `Delegated ${agent.handle} (${agent.chainNamespace})`,
            receipt: testnetPilot && txHash ? `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${txHash}` : undefined,
            detail: testnetPilot && txHash
              ? `Concordium swarm delegation finalized · tx ${shortHash(txHash, 12, 8)}`
              : txHash
              ? `CIS-8004 badge ${agent.badgeId} · sponsored tx ${shortHash(txHash, 12, 8)}`
              : `CIS-8004 badge ${agent.badgeId} anchored with €0.00 user gas.`,
          });
        }}
      />

      <SubAgentDrawer
        agent={selectedAgent}
        open={subAgentDrawerOpen}
        onOpenChange={setSubAgentDrawerOpen}
        principalAccount={principal?.principalAccount ?? ''}
        globalKillSwitch={principal?.globalKillSwitch ?? false}
        onChanged={onChanged}
        onNotice={setFeedback}
      />

      <HumanConsentDrawer
        escalation={liveEscalation}
        open={consentDrawerOpen}
        onOpenChange={setConsentDrawerOpen}
        onApprove={handleApprove}
        onReject={handleReject}
      />
    </div>
  );
}
