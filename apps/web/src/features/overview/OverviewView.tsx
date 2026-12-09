import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Link2,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  api,
  type AuditEventItem,
  type ConsentEscalation,
  type HandshakeTrace,
  type RoutePath,
  type TelemetryResponse,
} from '@/lib/api';
import {
  connectBrowserWallet,
  submitBrowserWalletTransaction,
  useConcordiumWallet,
} from '@/lib/wallet';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { MonoSplineChart } from '@/components/BrandMark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function OverviewView({
  telemetry,
  handshakes,
  escalations,
  auditEvents,
  onNavigate,
  onChanged,
  testnetPilot = false,
}: {
  telemetry?: TelemetryResponse;
  handshakes: HandshakeTrace[];
  escalations: ConsentEscalation[];
  auditEvents: AuditEventItem[];
  onNavigate: (next: RoutePath) => void;
  onChanged: () => void;
  testnetPilot?: boolean;
}) {
  const consensusQuery = useQuery({
    queryKey: ['console', 'chain-consensus'],
    queryFn: () => api.chainConsensus(),
  });

  const wallet = useConcordiumWallet();
  const walletAddress = wallet.accountAddress;
  const testnetBalance = useQuery({
    queryKey: ['overview', 'testnet-teurq', walletAddress],
    queryFn: () => api.teurqBalance(walletAddress!),
    enabled: testnetPilot && Boolean(walletAddress),
  });
  const [anchorBusy, setAnchorBusy] = useState(false);
  const [anchorStatus, setAnchorStatus] = useState<{
    variant: 'success' | 'info' | 'error';
    title: string;
    detail: string;
    ccdscanUrl?: string;
    signableJson?: string;
  } | null>(null);

  const principal = telemetry?.principal;
  const metrics = telemetry?.treasuryMetrics;
  const consensus = consensusQuery.data;
  const pendingCount = escalations.filter((e) => e.status === 'AWAITING_HUMAN_CONSENT').length;

  async function handleConnectWallet() {
    const res = await connectBrowserWallet();
    if (res.connected && res.accountAddress) {
      setAnchorStatus({
        variant: 'success',
        title: 'Concordium Browser Wallet Connected',
        detail: `Connected account ${shortHash(res.accountAddress, 12, 8)}. Live on-chain transactions will prompt your Browser Wallet directly.`,
      });
    } else {
      setAnchorStatus({
        variant: 'info',
        title: 'Browser Wallet Extension Not Detected',
        detail: 'Install the Concordium Browser Wallet extension to sign with your personal account, or inspect real @concordium/web-sdk v12 Protocol 10 transactions in Developer Workbench.',
      });
    }
  }

  async function handleAnchorCheckpoint() {
    const senderAddress = wallet.accountAddress ?? principal?.principalAccount;
    if (!senderAddress) return;
    setAnchorBusy(true);
    try {
      const prep = await api.chainPrepareTx({
        senderAddress,
        useServerSponsor: true,
        kind: 'register_data',
        anchorTag: 'TREASURY_CHECKPOINT',
        anchorPayload: {
          corporateLei: principal?.corporateLei ?? '',
          swarmEpoch: principal?.swarmEpoch ?? 1,
          availableMinor: principal?.teurqBalanceMinor ?? 0,
        },
      });
      if (!prep.ok || !prep.data.prepared) {
        setAnchorStatus({
          variant: 'error',
          title: 'Failed to prepare Protocol 10 transaction',
          detail: prep.data.message ?? 'Check Concordium address format.',
        });
        return;
      }

      const prepared = prep.data.prepared;
      if (wallet.connected && wallet.accountAddress) {
        const sent = await submitBrowserWalletTransaction({
          accountAddress: wallet.accountAddress,
          request: prepared.browserWalletRequest,
        });
        if (sent.submitted && sent.txHash) {
          const rec = await api.chainRecordWalletTx({
            principalAccount: principal?.principalAccount,
            walletAddress: wallet.accountAddress,
            txHash: sent.txHash,
            txType: prepared.browserWalletRequest.type,
            actionLabel: 'Anchored live Concordium treasury checkpoint',
          });
          setAnchorStatus({
            variant: 'success',
            title: `Broadcast to Concordium ${prepared.network} (${shortHash(sent.txHash, 10, 8)})`,
            detail: 'Transaction signed by Concordium Browser Wallet and recorded in Article 12 audit log.',
            ccdscanUrl: rec.data.ccdscanUrl,
          });
          onChanged();
          return;
        }
      }

      setAnchorStatus({
        variant: 'info',
        title: `Prepared Real Concordium Protocol 10 RegisterData (Nonce #${prepared.nonce})`,
        detail: `SHA-256 checkpoint ${shortHash(prepared.anchorDigestHex, 12, 8)} ready. Connect Concordium Browser Wallet or supply a Testnet key in Developer Workbench to broadcast on-chain.`,
        ccdscanUrl: prepared.ccdscanAccountUrl,
        signableJson: prepared.signableJson,
      });
    } finally {
      setAnchorBusy(false);
    }
  }

  if (testnetPilot) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
          <div className="space-y-1.5">
            <Badge variant={consensus?.live ? 'success' : 'info'}>Concordium Testnet</Badge>
            <h2 className="font-serif-editorial text-3xl text-foreground">Executive Overview</h2>
          </div>
          <div className="flex gap-2">
            {!walletAddress && <Button variant="outline" onClick={handleConnectWallet}>Connect Testnet wallet</Button>}
            <Button onClick={() => onNavigate('/treasury')}>Open Treasury</Button>
          </div>
        </div>
        {anchorStatus && (
          <Alert variant={anchorStatus.variant}>
            <AlertTitle>{anchorStatus.title}</AlertTitle>
            <AlertDescription>{anchorStatus.detail}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Latest finalized block</CardTitle></CardHeader>
            <CardPanel>
              <p className="text-xl text-foreground">
                {consensus?.live ? `#${consensus.lastFinalizedBlockHeight.toLocaleString()}` : consensusQuery.isPending ? 'Checking Testnet…' : 'Testnet node unavailable'}
              </p>
              {consensus?.live && <p className="mt-2 break-all font-mono text-xs text-muted-foreground">{consensus.lastFinalizedBlock}</p>}
            </CardPanel>
          </Card>
          <Card>
            <CardHeader><CardTitle>Wallet tEURQ balance</CardTitle></CardHeader>
            <CardPanel className="text-xl text-foreground">
              {!walletAddress ? 'Connect a wallet to see its balance' : testnetBalance.data
                ? formatEurMinor(Number(testnetBalance.data.balanceMinor), 'tEURQ')
                : testnetBalance.isPending ? 'Checking balance…' : 'Balance unavailable'}
            </CardPanel>
          </Card>
        </div>
        <p className="text-sm text-muted-foreground">Agent activity, approvals, and settlement totals are still being connected to Testnet.</p>
      </div>
    );
  }

  const cashflowVals =
    metrics && metrics.cashflowSeries.length >= 2
      ? metrics.cashflowSeries.map((p) => p.balanceEur)
      : [10000, 9975, 9957];
  const cashflowLabels =
    metrics && metrics.cashflowSeries.length >= 2
      ? metrics.cashflowSeries.map((p) => p.label)
      : ['Open', '#4091', 'Now'];

  return (
    <div className="space-y-6">
      {/* Plain-English Orientation & Live Concordium Connection Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-border pb-5 lg:flex-row lg:items-end">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={consensus?.live ? 'success' : 'info'} className="font-mono-tabular">
              {consensus?.live
                ? `LIVE CONCORDIUM P${consensus.protocolVersion} · BLOCK #${consensus.lastFinalizedBlockHeight.toLocaleString()}`
                : 'CONCORDIUM TESTNET'}
            </Badge>
            {principal?.globalKillSwitch && (
              <Badge variant="destructive">SWARM FROZEN · EPOCH #{principal.swarmEpoch}</Badge>
            )}
          </div>
          <h2 className="font-serif-editorial text-3xl text-foreground">
            {principal?.entityName ?? 'Acme Quantitative Capital Ltd'}
          </h2>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            Your clearinghouse summary at a glance: see how much Euro liquidity is available, which autonomous agents are active on Base and Solana, whether any large orders are waiting for your sign-off, and live Concordium blockchain status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleConnectWallet}>
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            {wallet.connected && wallet.accountAddress
              ? `Wallet ${shortHash(wallet.accountAddress, 6, 4)}`
              : 'Connect Concordium Wallet'}
          </Button>
          <Button size="sm" loading={anchorBusy} onClick={handleAnchorCheckpoint}>
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            Anchor Checkpoint On-Chain
          </Button>
        </div>
      </div>

      {anchorStatus && (
        <Alert variant={anchorStatus.variant}>
          <AlertTitle className="flex items-center justify-between gap-2">
            <span>{anchorStatus.title}</span>
            {anchorStatus.ccdscanUrl && (
              <a
                href={anchorStatus.ccdscanUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono-tabular text-[11px] underline"
              >
                CCDScan
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </AlertTitle>
          <AlertDescription>{anchorStatus.detail}</AlertDescription>
        </Alert>
      )}

      {/* Key Clearinghouse Metrics */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Available Clearing Pool</span>
              <Badge variant="success">tEURQ</Badge>
            </div>
            <div data-slot="monetary-amount" className="font-serif-editorial text-2xl text-foreground">
              {formatEurMinor(metrics?.availableMinor ?? 10_000_000_000, '')}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/treasury')}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              Manage Treasury & Instruments
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Locked in Safe-Deposit Escrow</span>
              <Badge variant="info">SLA Protected</Badge>
            </div>
            <div data-slot="monetary-amount" className="font-serif-editorial text-2xl text-foreground">
              {formatEurMinor(metrics?.lockedEscrowMinor ?? 58_000_000, '')}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/escrow')}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              Inspect Active Vault Locks
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Delegated Swarm Workers</span>
              <Badge variant="outline">Epoch #{principal?.swarmEpoch ?? 1}</Badge>
            </div>
            <div className="font-serif-editorial text-2xl text-foreground">
              {telemetry?.activeSubAgents ?? 2} <span className="text-sm text-muted-foreground">active</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/command')}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              Delegate or Freeze Agents
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Pending Human 402 Approvals</span>
              <Badge variant={pendingCount > 0 ? 'warning' : 'secondary'}>
                {pendingCount > 0 ? 'Action Needed' : 'Clear'}
              </Badge>
            </div>
            <div className="font-serif-editorial text-2xl text-foreground">
              {pendingCount} <span className="text-sm text-muted-foreground">orders waiting</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/approvals')}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              Open 402 Approvals Inbox
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </CardPanel>
        </Card>
      </div>

      {/* Cashflow Curve + Guided Next Actions */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-8">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Clearing Pool Trajectory</CardTitle>
              <CardDescription>
                Real-time Euro liquidity across settled orders, active locks, and timeout refunds
              </CardDescription>
            </div>
            <span className="font-mono-tabular text-xs text-muted-foreground">
              Settled: {formatEurMinor(metrics?.settledVolumeMinor ?? 25_000_000)}
            </span>
          </CardHeader>
          <CardPanel>
            <MonoSplineChart
              ariaLabel="Treasury clearing pool balance curve"
              values={cashflowVals}
              labels={cashflowLabels}
              height={168}
            />
          </CardPanel>
        </Card>

        <Card className="lg:col-span-4">
          <CardHeader>
            <CardTitle>Quick Operator Guide</CardTitle>
            <CardDescription>Jump directly to common real workflows</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-2.5 text-xs">
            {[
              {
                title: '1. Onboard or link Concordium Wallet',
                desc: 'Verify your 20-char LEI and set your €50 auto-spend cap.',
                path: '/onboarding' as RoutePath,
              },
              {
                title: '2. Dispatch or co-sign an agent order',
                desc: 'Test a €15 automatic order or a €500 human co-sign.',
                path: '/command' as RoutePath,
              },
              {
                title: '3. Broadcast a live Protocol 10 tx',
                desc: 'Build & send real transactions to Concordium Testnet.',
                path: '/developers' as RoutePath,
              },
              {
                title: '4. Export EU AI Act Article 12 PDF',
                desc: 'Download signed audit proofs for compliance review.',
                path: '/compliance' as RoutePath,
              },
            ].map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => onNavigate(item.path)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-[2px] border border-border bg-secondary/40 p-2.5 text-left transition-colors hover:bg-accent"
              >
                <div>
                  <div className="font-semibold text-foreground">{item.title}</div>
                  <div className="text-[11px] text-muted-foreground">{item.desc}</div>
                </div>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            ))}
          </CardPanel>
        </Card>
      </div>

      {/* Recent Clearing & Audit Ledger */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Recent x402 Clearing Handshakes</CardTitle>
              <CardDescription>Every vendor verification, escrow lock, and SHA-256 settlement</CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => onNavigate('/gateway')}>
              Full Gateway Ledger
            </Button>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Agent</TableHead>
                <TableHead>Vendor Domain</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Outcome</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {handshakes.slice(0, 6).map((h) => (
                <TableRow key={h.traceId}>
                  <TableCell className="font-mono-tabular font-medium">#{h.orderId}</TableCell>
                  <TableCell className="font-mono-tabular">{h.agentHandle}</TableCell>
                  <TableCell className="font-mono-tabular">{h.merchantDomain}</TableCell>
                  <TableCell data-slot="monetary-amount">
                    {formatEurMinor(h.amountMinor, h.currency)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        h.status === 'SETTLED'
                          ? 'success'
                          : h.status === 'AWAITING_HUMAN_CONSENT'
                            ? 'warning'
                            : h.status === 'BLOCKED'
                              ? 'destructive'
                              : 'info'
                      }
                    >
                      {h.status === 'AWAITING_HUMAN_CONSENT' ? '402 HOLD' : h.status}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Latest Article 12 Audit Trail</CardTitle>
              <CardDescription>Chained governance & settlement events</CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => onNavigate('/compliance')}>
              Dossier
            </Button>
          </CardHeader>
          <CardPanel className="space-y-2.5">
            {auditEvents.slice(0, 4).map((evt) => (
              <div
                key={evt.eventId}
                className="space-y-1 rounded-[2px] border border-border bg-secondary/35 p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline" className="font-mono-tabular text-[10px]">
                    {evt.category}
                  </Badge>
                  <span className="font-mono-tabular text-[10px] text-muted-foreground">
                    {evt.eventId}
                  </span>
                </div>
                <p className="text-foreground">{evt.summary}</p>
                {evt.txHash && (
                  <div className="flex items-center gap-1 font-mono-tabular text-[10px] text-muted-foreground">
                    <CheckCircle2 className="h-3 w-3 text-success-foreground" aria-hidden="true" />
                    tx {shortHash(evt.txHash, 10, 8)}
                  </div>
                )}
              </div>
            ))}
          </CardPanel>
        </Card>
      </div>
    </div>
  );
}
