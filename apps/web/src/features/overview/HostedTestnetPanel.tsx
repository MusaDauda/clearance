import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, ExternalLink, FileDown, ShieldAlert, ShieldCheck, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function HostedTestnetPanel() {
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: ['hosted', 'overview'],
    queryFn: api.hostedOverview,
    refetchInterval: 30_000,
  });

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ variant: 'success' | 'info' | 'error'; title: string; detail: string; link?: string } | null>(null);

  const data = overview.data;

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ['hosted', 'overview'] });
  }

  async function runUnderCap() {
    setBusyAction('under-cap');
    setNotice({ variant: 'info', title: 'Submitting Base Under-Cap Order', detail: 'Locking 0.09 tEURQ in Concordium Testnet escrow, committing delivery, and releasing to seller…' });
    try {
      const res = await api.hostedUnderCapOrder();
      if (!res.ok || !res.data.run) throw new Error(res.data.message ?? 'Under-cap order failed');
      const link = typeof res.data.run.details.ccdscanUrl === 'string' ? res.data.run.details.ccdscanUrl : undefined;
      setNotice({
        variant: 'success',
        title: `Order #${res.data.run.orderId} Released on Concordium Testnet`,
        detail: `Base agent paid 0.09 tEURQ via commit-reveal escrow.`,
        link,
      });
      await refresh();
    } catch (err) {
      setNotice({ variant: 'error', title: 'Under-Cap Order Failed', detail: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function runOverCap() {
    setBusyAction('over-cap');
    setNotice(null);
    try {
      const res = await api.hostedOverCapOrder();
      if (!res.ok || !res.data.run) throw new Error(res.data.message ?? 'Over-cap hold failed');
      setNotice({
        variant: 'info',
        title: `Solana Order #${res.data.run.orderId} Held for Approval`,
        detail: 'Amount 0.15 tEURQ exceeds the 0.10 tEURQ per-transaction cap. Review and approve below to settle on-chain.',
      });
      await refresh();
    } catch (err) {
      setNotice({ variant: 'error', title: 'Over-Cap Request Blocked', detail: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function approveOrder(orderId: string) {
    setBusyAction(`approve-${orderId}`);
    setNotice({ variant: 'info', title: `Approving Order #${orderId}`, detail: 'Submitting approve_high_value_order on <13377,0>, locking escrow, committing, and releasing…' });
    try {
      const res = await api.hostedApproveOrder(orderId);
      if (!res.ok || !res.data.run) throw new Error(res.data.message ?? 'Approval failed');
      const link = typeof res.data.run.details.ccdscanUrl === 'string' ? res.data.run.details.ccdscanUrl : undefined;
      setNotice({
        variant: 'success',
        title: `Approved & Released Order #${orderId}`,
        detail: 'On-chain owner approval finalized and 0.15 tEURQ released to the verified seller.',
        link,
      });
      await refresh();
    } catch (err) {
      setNotice({ variant: 'error', title: 'Approval Failed', detail: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function runTimeoutRefund() {
    setBusyAction('timeout');
    setNotice({ variant: 'info', title: 'Running Timeout Refund', detail: 'Locking 0.075 tEURQ with a 10-second SLA, waiting for Concordium node expiry, and claiming refund…' });
    try {
      const res = await api.hostedTimeoutRefund();
      if (!res.ok || !res.data.run) throw new Error(res.data.message ?? 'Timeout refund failed');
      if (res.data.run.state !== 'refunded') {
        setNotice({
          variant: res.data.run.state === 'processing' ? 'info' : 'error',
          title: res.data.run.state === 'processing' ? 'Refund is awaiting finality' : 'Refund could not proceed',
          detail: `Order #${res.data.run.orderId}. Refresh the refund status with the same action.`,
        });
        await refresh();
        return;
      }
      const link = typeof res.data.run.details.ccdscanUrl === 'string' ? res.data.run.details.ccdscanUrl : undefined;
      setNotice({
        variant: 'success',
        title: `Order #${res.data.run.orderId} Refunded After SLA Timeout`,
        detail: 'Seller missed delivery deadline; escrow returned 0.075 tEURQ to the buyer on Concordium Testnet.',
        link,
      });
      await refresh();
    } catch (err) {
      setNotice({ variant: 'error', title: 'Timeout Refund Failed', detail: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function toggleAgent(alias: string, revoked: boolean) {
    setBusyAction(`agent-${alias}`);
    try {
      const res = revoked ? await api.hostedRestoreAgent(alias) : await api.hostedRevokeAgent(alias);
      if (!res.ok) throw new Error(res.data.message ?? 'Authority update failed');
      setNotice({
        variant: revoked ? 'success' : 'info',
        title: revoked ? `Restored ${alias}` : `Revoked ${alias}`,
        detail: revoked
          ? 'Agent spending authority is active again.'
          : 'Spending authority revoked. Subsequent checkout requests from this agent will be blocked while order history stays auditable.',
      });
      await refresh();
    } catch (err) {
      setNotice({ variant: 'error', title: 'Authority Update Failed', detail: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function exportDossier() {
    setBusyAction('dossier');
    try {
      const res = await api.hostedExportDossier();
      if (!res.ok || !res.data.pdfBase64) throw new Error(res.data.message ?? 'Dossier export failed');
      const bytes = Uint8Array.from(atob(res.data.pdfBase64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `clearance-article12-testnet-dossier.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice({
        variant: 'success',
        title: 'EU AI Act Article 12 Dossier Exported',
        detail: `Signed PDF downloaded (${res.data.pdfByteLength?.toLocaleString() ?? bytes.length} bytes) covering finalized Concordium Testnet orders.`,
      });
    } catch (err) {
      setNotice({ variant: 'error', title: 'Dossier Export Failed', detail: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setBusyAction(null);
    }
  }

  if (overview.isPending) {
    return <p className="text-sm text-muted-foreground">Loading live Concordium Testnet agents and balances…</p>;
  }
  if (!data) {
    return null;
  }

  const pendingApprovals = data.runs.filter((r) => r.state === 'pending_approval');

  return (
    <div className="space-y-6">
      {notice && (
        <Alert variant={notice.variant}>
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{notice.detail}</span>
            {notice.link && (
              <a
                href={notice.link}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline font-mono text-xs"
              >
                Inspect on CCDScan <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Live Balances & Pinned Testnet Contracts */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Hosted Buyer Treasury</CardTitle>
            <CardDescription className="font-mono text-xs">{shortHash(data.buyerAccount, 10, 8)}</CardDescription>
          </CardHeader>
          <CardPanel className="text-xl text-foreground font-mono-tabular">
            {data.balances.buyerTeurqMinor !== null
              ? formatEurMinor(Number(data.balances.buyerTeurqMinor), 'tEURQ')
              : 'Balance unavailable'}
          </CardPanel>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Verified Seller Treasury</CardTitle>
            <CardDescription className="font-mono text-xs">{shortHash(data.sellerAccount, 10, 8)}</CardDescription>
          </CardHeader>
          <CardPanel className="text-xl text-foreground font-mono-tabular">
            {data.balances.sellerTeurqMinor !== null
              ? formatEurMinor(Number(data.balances.sellerTeurqMinor), 'tEURQ')
              : 'Balance unavailable'}
          </CardPanel>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Pinned Testnet Contracts</CardTitle>
            <CardDescription>Verified Concordium Testnet instances</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-1 font-mono text-xs text-muted-foreground">
            <div>tEURQ CIS-2: &lt;{data.contracts.teurq}&gt;</div>
            <div>Swarm Registry: &lt;{data.contracts.swarm}&gt;</div>
            <div>Commit-Reveal Escrow: &lt;{data.contracts.escrow}&gt;</div>
            <div>CIS-8004 Badges: &lt;{data.contracts.cis8004}&gt;</div>
          </CardPanel>
        </Card>
      </div>

      {/* Live Hosted Agent Controls */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Live Testnet Agent Settlement Workflow</CardTitle>
              <CardDescription>
                Execute real Base &amp; Solana agent orders settled in tEURQ on Concordium Testnet.
              </CardDescription>
            </div>
            <Badge variant={data.hostedExecutionEnabled ? 'success' : 'warning'}>
              {data.hostedExecutionEnabled ? 'Sponsored Relayer Active' : 'Read-Only (Signers Pending)'}
            </Badge>
          </div>
        </CardHeader>
        <CardPanel className="flex flex-wrap gap-2">
          <Button disabled={Boolean(busyAction) || !data.hostedExecutionEnabled} onClick={() => void runUnderCap()}>
            <Zap className="mr-1.5 h-4 w-4" />
            {busyAction === 'under-cap' ? 'Settling Base Order…' : 'Base Under-Cap Order (0.09 tEURQ)'}
          </Button>
          <Button variant="outline" disabled={Boolean(busyAction)} onClick={() => void runOverCap()}>
            <ShieldAlert className="mr-1.5 h-4 w-4" />
            {busyAction === 'over-cap' ? 'Holding Order…' : 'Solana Over-Cap Order (0.15 tEURQ)'}
          </Button>
          <Button variant="outline" disabled={Boolean(busyAction) || !data.hostedExecutionEnabled} onClick={() => void runTimeoutRefund()}>
            <Clock className="mr-1.5 h-4 w-4" />
            {busyAction === 'timeout' ? 'Waiting for SLA Refund…' : 'Base Timeout Refund (0.075 tEURQ)'}
          </Button>
          <Button variant="outline" disabled={Boolean(busyAction) || !data.dossierSignerEnabled} onClick={() => void exportDossier()}>
            <FileDown className="mr-1.5 h-4 w-4" />
            {busyAction === 'dossier' ? 'Signing PDF…' : 'Export Article 12 Dossier'}
          </Button>
        </CardPanel>
      </Card>

      {/* Pending Human Approvals */}
      {pendingApprovals.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Pending Human Approvals</CardTitle>
            <CardDescription>Orders exceeding per-transaction budget caps require explicit operator approval before on-chain escrow lock.</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-3">
            {pendingApprovals.map((item) => (
              <div key={item.orderId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge variant="warning">Awaiting Approval</Badge>
                    <span className="font-mono text-sm">Order #{item.orderId}</span>
                    <span className="font-mono text-sm font-medium">{formatEurMinor(Number(item.amountMinor), 'tEURQ')}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Agent: <span className="font-mono">{item.agentAlias}</span> · Seller: <span className="font-mono">{shortHash(String(item.details.sellerAccount ?? data.sellerAccount), 10, 6)}</span> · {String(item.details.holdReason ?? 'Exceeds cap')}
                  </p>
                </div>
                <Button
                  size="sm"
                  disabled={Boolean(busyAction) || !data.hostedExecutionEnabled}
                  onClick={() => void approveOrder(item.orderId)}
                >
                  <CheckCircle2 className="mr-1.5 h-4 w-4" />
                  {busyAction === `approve-${item.orderId}` ? 'Approving & Settling…' : 'Approve & Settle On-Chain'}
                </Button>
              </div>
            ))}
          </CardPanel>
        </Card>
      )}

      {/* Registered CIS-8 / CIS-8004 Agents */}
      <Card>
        <CardHeader>
          <CardTitle>Registered Cross-Chain Agents (CIS-8 &amp; CIS-8004)</CardTitle>
          <CardDescription>Base Sepolia and Solana Devnet keys bound to Concordium Testnet spending authority.</CardDescription>
        </CardHeader>
        <CardPanel>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Agent</TableHead>
                <TableHead>Network</TableHead>
                <TableHead>Badge ID</TableHead>
                <TableHead>Per-Tx Cap</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Authority</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.agents.map((agent) => (
                <TableRow key={agent.alias}>
                  <TableCell className="font-medium">
                    <div>{agent.label}</div>
                    <div className="font-mono text-xs text-muted-foreground">{agent.alias}</div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{agent.namespace}</TableCell>
                  <TableCell className="font-mono text-xs">{agent.badgeId}</TableCell>
                  <TableCell className="font-mono text-xs">{formatEurMinor(Number(agent.perTxCapMinor), 'tEURQ')}</TableCell>
                  <TableCell>
                    <Badge variant={agent.revoked ? 'destructive' : 'success'}>
                      {agent.revoked ? 'Revoked' : 'Active'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant={agent.revoked ? 'default' : 'outline'}
                      disabled={Boolean(busyAction)}
                      onClick={() => void toggleAgent(agent.alias, agent.revoked)}
                    >
                      <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                      {agent.revoked ? 'Restore Authority' : 'Revoke Authority'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardPanel>
      </Card>

      {/* Finalized Concordium Testnet Settlement Receipts */}
      <Card>
        <CardHeader>
          <CardTitle>Finalized Concordium Testnet Receipts</CardTitle>
          <CardDescription>Verified on-chain escrow releases and timeout refunds with direct CCDScan links.</CardDescription>
        </CardHeader>
        <CardPanel>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Agent</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Outcome</TableHead>
                <TableHead className="text-right">CCDScan Proof</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.runs
                .filter((r) => r.state === 'released' || r.state === 'refunded')
                .map((run) => (
                  <TableRow key={run.runId}>
                    <TableCell className="font-mono text-xs">#{run.orderId}</TableCell>
                    <TableCell className="font-mono text-xs">{run.agentAlias}</TableCell>
                    <TableCell className="font-mono text-xs">{formatEurMinor(Number(run.amountMinor), 'tEURQ')}</TableCell>
                    <TableCell>
                      <Badge variant={run.state === 'released' ? 'success' : 'info'}>{run.state}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {typeof run.details.ccdscanUrl === 'string' && (
                        <a
                          href={run.details.ccdscanUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-xs underline"
                        >
                          {shortHash(String(run.details.releaseTxHash ?? run.details.refundTxHash ?? ''), 8, 6)}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              {data.verifiedManifestReceipts.map((rec) => (
                <TableRow key={rec.terminalTxHash}>
                  <TableCell className="font-mono text-xs">#{rec.orderId}</TableCell>
                  <TableCell className="font-mono text-xs">{rec.agentAlias}</TableCell>
                  <TableCell className="font-mono text-xs">{formatEurMinor(Number(rec.amountMinor), 'tEURQ')}</TableCell>
                  <TableCell>
                    <Badge variant={rec.outcome.toLowerCase().includes('refund') ? 'info' : 'success'}>
                      {rec.outcome}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <a
                      href={rec.ccdscanUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-xs underline"
                    >
                      {shortHash(rec.terminalTxHash, 8, 6)}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardPanel>
      </Card>
    </div>
  );
}
