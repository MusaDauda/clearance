import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Play, Plus, ShieldCheck, XCircle } from 'lucide-react';
import { api, type ConsentEscalation, type PolicyBacktestResult } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Field, FieldLabel, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function ApprovalsView({
  principalAccount,
  escalations,
  onChanged,
  testnetPilot = false,
}: {
  principalAccount: string;
  escalations: ConsentEscalation[];
  onChanged: () => void;
  testnetPilot?: boolean;
}) {
  const policiesQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'policies'],
    queryFn: () => api.policies(principalAccount || undefined),
    enabled: !testnetPilot,
  });

  const [reviewerNote, setReviewerNote] = useState('Verified vendor contract and budget allocation.');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ variant: 'success' | 'info' | 'error'; text: string; receipt?: string } | null>(null);

  const [ruleName, setRuleName] = useState('');
  const [ruleMaxEur, setRuleMaxEur] = useState('75');
  const [ruleAction, setRuleAction] = useState<'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK'>('REQUIRE_HUMAN_402');
  const [ruleBusy, setRuleBusy] = useState(false);

  const [btAutoEur, setBtAutoEur] = useState('50');
  const [btDailyEur, setBtDailyEur] = useState('500');
  const [btBusy, setBtBusy] = useState(false);
  const [backtest, setBacktest] = useState<PolicyBacktestResult | null>(null);

  const pending = escalations.filter((e) => e.status === 'AWAITING_HUMAN_CONSENT');
  const resolved = escalations.filter((e) => e.status !== 'AWAITING_HUMAN_CONSENT');

  async function handleQueueManualEscalation() {
    setBusyId(-1);
    try {
      if (testnetPilot) {
        const res = await api.hostedOverCapOrder();
        if (res.ok && res.data.run) {
          setNotice({
            variant: 'info',
            text: `Submitted live Testnet Solana order #${res.data.run.orderId} (0.15 tEURQ) above the 0.10 tEURQ auto-cap. Approve below to settle on-chain.`,
          });
          onChanged();
        } else {
          setNotice({ variant: 'error', text: res.data.message ?? 'Could not queue over-cap Testnet order.' });
        }
        return;
      }
      const res = await api.checkout({
        ...(principalAccount ? { principalAccount } : {}),
        agentId: 'sub-agent-base-01',
        merchantDomain: 'anthropic-compute.eu',
        skuId: 'sku_h200_batch_10m',
        amountMinor: 500_000_000,
        useStandingSession: true,
      });
      if (res.status === 402) {
        setNotice({
          variant: 'info',
          text: 'Submitted €500.00 H200 compute order above the €50.00 auto-limit. Paused safely in your HTTP 402 inbox below.',
        });
        onChanged();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleApprove(orderId: number) {
    setBusyId(orderId);
    try {
      if (testnetPilot) {
        const res = await api.hostedApproveOrder(String(orderId));
        if (res.ok && res.data.run) {
          const tx = String(res.data.run.details.releaseTxHash ?? res.data.run.details.approvalTxHash ?? '');
          setNotice({
            variant: 'success',
            receipt: String(res.data.run.details.ccdscanUrl ?? ''),
            text: `Approved & settled Order #${orderId} on Concordium Testnet (tx ${shortHash(tx, 10, 8)}).`,
          });
          onChanged();
        } else {
          setNotice({ variant: 'error', text: res.data.message ?? 'On-chain approval failed.' });
        }
        return;
      }
      const res = await api.approveConsent(orderId, reviewerNote);
      if (res.ok) {
        setNotice({
          variant: 'success',
          text: `Co-signed Order #${orderId} (€0.00 gas sponsored · tx ${shortHash(res.data.approvalTx.transactionHash, 10, 8)}). Funds locked in safe-deposit escrow.`,
        });
        onChanged();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(orderId: number) {
    setBusyId(orderId);
    try {
      const res = await api.rejectConsent(orderId, reviewerNote);
      if (res.ok) {
        setNotice({
          variant: 'info',
          text: `Rejected Order #${orderId}. €0.00 moved from treasury.`,
        });
        onChanged();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddRule(e: React.FormEvent) {
    e.preventDefault();
    if (!ruleName.trim()) return;
    setRuleBusy(true);
    try {
      const res = await api.createPolicyRule({
        principalAccount,
        name: ruleName,
        minAmountMinor: 0,
        maxAmountMinor: Math.round(Number(ruleMaxEur) * 1_000_000),
        action: ruleAction,
      });
      if (res.ok) {
        setRuleName('');
        await policiesQuery.refetch();
      }
    } finally {
      setRuleBusy(false);
    }
  }

  async function handleRunManualBacktest() {
    setBtBusy(true);
    try {
      const res = await api.backtestPolicies({
        principalAccount,
        candidateAutoSpendCapMinor: Math.round(Number(btAutoEur) * 1_000_000),
        candidateDailyCapMinor: Math.round(Number(btDailyEur) * 1_000_000),
      });
      if (res.ok) setBacktest(res.data);
    } finally {
      setBtBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <h2 className="font-serif-editorial text-2xl text-foreground">
            HTTP 402 Human Co-Sign Inbox & Spend Policy Engine
          </h2>
          <p className="max-w-2xl text-xs text-muted-foreground">
            Whenever a software agent tries to spend more than its automatic Euro limit, Clearance pauses the order here before locking funds. Review the verified vendor and approve or reject with zero gas cost.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          loading={busyId === -1}
          onClick={handleQueueManualEscalation}
        >
          Manual Test: Submit €500 Order
        </Button>
      </div>

      {notice && (
        <Alert variant={notice.variant}>
          <AlertTitle>Approval Decision Recorded</AlertTitle>
          <AlertDescription>{notice.text} {notice.receipt && <a href={notice.receipt} target="_blank" rel="noreferrer">View receipt</a>}</AlertDescription>
        </Alert>
      )}

      {/* Pending HTTP 402 Escalations */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Pending Principal Approvals ({pending.length})</CardTitle>
            <CardDescription>Dual-control oversight recorded immutably in EU AI Act Article 12 dossier</CardDescription>
          </div>
          <Badge variant={pending.length > 0 ? 'warning' : 'success'}>
            {pending.length > 0 ? `${pending.length} Awaiting Co-Sign` : 'Inbox Clear'}
          </Badge>
        </CardHeader>
        <CardPanel className="space-y-4">
          {pending.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[2px] border border-dashed border-border-strong bg-secondary/35 p-4 text-xs">
              <div className="flex items-center gap-2.5 text-muted-foreground">
                <ShieldCheck className="h-4 w-4 text-success-foreground" aria-hidden="true" />
                <span>No high-value agent orders are currently paused for human review.</span>
              </div>
              <Button variant="outline" size="sm" onClick={handleQueueManualEscalation}>
                Trigger €500 H200 Order to Inspect Flow
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <Field>
                <FieldLabel htmlFor="approvals-note">Audit Note Attached to Co-Signature</FieldLabel>
                <Input
                  id="approvals-note"
                  value={reviewerNote}
                  onChange={(e) => setReviewerNote(e.target.value)}
                />
              </Field>
              {pending.map((esc) => (
                <div
                  key={esc.escalationId}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-[2px] border border-warning-border bg-warning/60 p-4 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular font-semibold text-foreground">
                        Order #{esc.orderId} · {esc.sellerDomain}
                      </span>
                      <Badge variant="warning">HTTP 402 HOLD</Badge>
                    </div>
                    <div className="text-muted-foreground">
                      Requested by <span className="font-mono-tabular text-foreground">{esc.agentHandle}</span> · SKU{' '}
                      <span className="font-mono-tabular">{esc.skuId}</span> · Threshold{' '}
                      {formatEurMinor(esc.thresholdMinor)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span data-slot="monetary-amount" className="font-serif-editorial text-xl text-foreground">
                      {formatEurMinor(esc.amountMinor)}
                    </span>
                    <Button
                      size="sm"
                      loading={busyId === esc.orderId}
                      onClick={() => void handleApprove(esc.orderId)}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Co-Sign & Approve (€0.00 Gas)
                    </Button>
                    <Button
                      variant="destructive-outline"
                      size="sm"
                      loading={busyId === esc.orderId}
                      onClick={() => void handleReject(esc.orderId)}
                    >
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      Reject
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardPanel>
      </Card>

      {/* Tiered Spend Rules + Jurisdiction Matrix */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle>Tiered Spend Policy Rules</CardTitle>
            <CardDescription>Evaluated deterministically on every agent x402 checkout</CardDescription>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Priority</TableHead>
                <TableHead>Policy Rule</TableHead>
                <TableHead>Ceiling</TableHead>
                <TableHead>Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(policiesQuery.data?.spendRules ?? []).map((r) => (
                <TableRow key={r.ruleId}>
                  <TableCell className="font-mono-tabular">#{r.priority}</TableCell>
                  <TableCell className="font-medium text-foreground">{r.name}</TableCell>
                  <TableCell className="font-mono-tabular">
                    {r.maxAmountMinor ? formatEurMinor(r.maxAmountMinor, '') : 'Uncapped Ceiling'}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        r.action === 'AUTO_APPROVE_ZK'
                          ? 'success'
                          : r.action === 'REQUIRE_HUMAN_402'
                            ? 'warning'
                            : 'destructive'
                      }
                    >
                      {r.action}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <CardPanel className="border-t border-border">
            <form onSubmit={handleAddRule} className="grid gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <Input
                  aria-label="New spend policy rule name"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="Add rule (e.g. Intraday Grid Feed Cap)"
                />
              </div>
              <div className="sm:col-span-3">
                <Input
                  aria-label="Max Euro threshold"
                  type="number"
                  min="1"
                  value={ruleMaxEur}
                  onChange={(e) => setRuleMaxEur(e.target.value)}
                  className="font-mono-tabular"
                />
              </div>
              <div className="sm:col-span-4 flex gap-2">
                <Select
                  ariaLabel="Rule decision action"
                  value={ruleAction}
                  onValueChange={setRuleAction}
                  className="h-9 flex-1"
                  items={[
                    { value: 'AUTO_APPROVE_ZK', label: 'Auto ZK' },
                    { value: 'REQUIRE_HUMAN_402', label: 'Human 402' },
                    { value: 'HARD_BLOCK', label: 'Hard Block' },
                  ]}
                />
                <Button type="submit" size="md" loading={ruleBusy}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add
                </Button>
              </div>
            </form>
          </CardPanel>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle>Web3ID Jurisdiction & 18+ Matrix</CardTitle>
            <CardDescription>Zero-PII country allowlist enforced on sessions</CardDescription>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Country</TableHead>
                <TableHead>Regulatory Regime</TableHead>
                <TableHead>Gate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(policiesQuery.data?.jurisdictionMatrix ?? []).slice(0, 6).map((j) => (
                <TableRow key={j.code}>
                  <TableCell className="font-medium text-foreground">
                    {j.code} · {j.name}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{j.regime}</TableCell>
                  <TableCell>
                    <Badge variant={j.allowed ? 'success' : 'secondary'}>
                      {j.allowed ? 'Allowed 18+' : 'Blocked'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </div>

      {/* Manual 30-Day Historical Policy Backtest */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Manual 30-Day Policy Backtest</CardTitle>
            <CardDescription>
              Test how changing your automatic Euro threshold would affect historical orders before applying it live.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Candidate auto-spend cap in Euros"
              type="number"
              value={btAutoEur}
              onChange={(e) => setBtAutoEur(e.target.value)}
              className="h-8 w-24 font-mono-tabular text-xs"
            />
            <Input
              aria-label="Candidate daily cap in Euros"
              type="number"
              value={btDailyEur}
              onChange={(e) => setBtDailyEur(e.target.value)}
              className="h-8 w-28 font-mono-tabular text-xs"
            />
            <Button size="sm" variant="outline" loading={btBusy} onClick={handleRunManualBacktest}>
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Run Manual Backtest
            </Button>
          </div>
        </CardHeader>
        {backtest && (
          <CardPanel className="space-y-3 border-t border-border text-xs">
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-[2px] border border-border bg-secondary/40 p-3">
                <div className="text-muted-foreground">Orders Evaluated</div>
                <div className="font-mono-tabular text-base font-semibold">{backtest.sampleSize}</div>
              </div>
              <div className="rounded-[2px] border border-border bg-secondary/40 p-3">
                <div className="text-muted-foreground">Auto-Cleared (ZK)</div>
                <div className="font-mono-tabular text-base font-semibold text-success-foreground">
                  {backtest.autoApprovedCount} ({backtest.autoApprovalRatePct}%)
                </div>
              </div>
              <div className="rounded-[2px] border border-border bg-secondary/40 p-3">
                <div className="text-muted-foreground">Paused for Human 402</div>
                <div className="font-mono-tabular text-base font-semibold text-warning-foreground">
                  {backtest.escalatedToHumanCount}
                </div>
              </div>
              <div className="rounded-[2px] border border-border bg-secondary/40 p-3">
                <div className="text-muted-foreground">Blocked Spoof / Geo</div>
                <div className="font-mono-tabular text-base font-semibold text-critical-fg">
                  {backtest.blockedCount}
                </div>
              </div>
            </div>
          </CardPanel>
        )}
      </Card>

      {resolved.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Resolved Principal Co-Signatures</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Vendor</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Reviewer Note</TableHead>
                <TableHead>Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {resolved.map((r) => (
                <TableRow key={r.escalationId}>
                  <TableCell className="font-mono-tabular">#{r.orderId}</TableCell>
                  <TableCell className="font-mono-tabular">{r.sellerDomain}</TableCell>
                  <TableCell>{formatEurMinor(r.amountMinor)}</TableCell>
                  <TableCell className="text-muted-foreground">{r.reviewerNote ?? 'Recorded'}</TableCell>
                  <TableCell>
                    <Badge variant={r.status === 'APPROVED' ? 'success' : 'destructive'}>
                      {r.status}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
