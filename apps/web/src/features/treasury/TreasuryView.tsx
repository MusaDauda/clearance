import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Coins, ExternalLink, Pause, Play, Plus, Search } from 'lucide-react';
import { api, type SpendInstrumentItem } from '@/lib/api';
import { connectBrowserWallet, submitTeurqWalletMint, useConcordiumWallet } from '@/lib/wallet';
import { ensureLiveSession } from '@/lib/live-session';
import { formatEurMinor, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Field, FieldLabel, Input } from '@/components/ui/field';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function TreasuryView({
  principalAccount,
  onChanged,
}: {
  principalAccount: string;
  onChanged: () => void;
}) {
  const treasuryQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'treasury-full'],
    queryFn: () => api.treasury(principalAccount || undefined),
  });
  const wallet = useConcordiumWallet();
  const queryClient = useQueryClient();
  const faucet = useQuery({ queryKey: ['teurq-faucet'], queryFn: api.teurqFaucet });
  const liveFaucet = faucet.data?.enabled === true;
  const walletAddress = wallet.accountAddress;
  const chainTeurq = useQuery({
    queryKey: ['teurq-balance', faucet.data?.contractIndex, walletAddress],
    queryFn: () => api.teurqBalance(walletAddress!),
    enabled: liveFaucet && Boolean(walletAddress && faucet.data?.contractIndex),
  });
  const contractIndex = faucet.data?.contractIndex;
  const receiptQuery = useQuery({
    queryKey: ['teurq-mint-receipt', contractIndex, walletAddress],
    enabled: liveFaucet && Boolean(contractIndex && walletAddress),
    queryFn: async () => {
      const txHash = sessionStorage.getItem(`clearance.teurq.finalized:${contractIndex}:${walletAddress}`);
      if (!txHash || !walletAddress) return null;
      const result = await api.teurqMintReceipt(walletAddress, txHash);
      if (!result.ok) throw new Error(result.data.message ?? 'Could not verify the saved mint receipt.');
      return result.data;
    },
  });
  const mintReceipt = receiptQuery.data;

  const [issueOpen, setIssueOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [agentHandle, setAgentHandle] = useState('@sub-agent-base-01');
  const [rail, setRail] = useState<SpendInstrumentItem['rail']>('cis2_teurq_escrow');
  const [perTxEur, setPerTxEur] = useState('50');
  const [monthlyEur, setMonthlyEur] = useState('1500');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ variant: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [chainAddr, setChainAddr] = useState(principalAccount || '');
  const [chainLookupBusy, setChainLookupBusy] = useState(false);
  const [chainBalanceResult, setChainBalanceResult] = useState<{
    found: boolean;
    availableCcd: string;
    nonce: number;
    ccdscanUrl: string;
    note?: string;
  } | null>(null);

  const data = treasuryQuery.data;

  async function handleIssueInstrument(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.createInstrument({
        principalAccount,
        label,
        assignedAgentHandle: agentHandle,
        rail,
        perTxLimitMinor: Math.round(Number(perTxEur) * 1_000_000),
        monthlyLimitMinor: Math.round(Number(monthlyEur) * 1_000_000),
      });
      if (res.ok && res.data.instrument) {
        setIssueOpen(false);
        setLabel('');
        setNotice({
          variant: 'success',
          text: `Issued virtual spend instrument "${res.data.instrument.label}".`,
        });
        await treasuryQuery.refetch();
        onChanged();
      } else {
        setNotice({
          variant: 'error',
          text: res.data.message ?? 'Ensure monthly limit is at least the per-transaction limit.',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleInstrument(inst: SpendInstrumentItem) {
    const nextStatus = inst.status === 'Active' ? 'Frozen' : 'Active';
    await api.updateInstrument(inst.instrumentId, { status: nextStatus });
    await treasuryQuery.refetch();
    onChanged();
  }

  async function handleTopUpFaucet() {
    if (!faucet.data || busy) return;
    setBusy(true);
    try {
      if (liveFaucet) {
        const address = walletAddress ?? (await connectBrowserWallet()).accountAddress;
        if (!address) throw new Error('Connect your Concordium Testnet wallet in Chrome.');
        const pendingKey = `clearance.teurq.pending:${faucet.data.contractIndex}:${address}`;
        let txHash = sessionStorage.getItem(pendingKey);
        const intentKey = `clearance.teurq.intent:${faucet.data.contractIndex}:${address}`;
        let intent = JSON.parse(sessionStorage.getItem(intentKey) ?? 'null') as { key: string; operationId?: string; txHash?: string } | null;
        let sessionToken: string | undefined;
        if (faucet.data.authenticatedOperations && !txHash) {
          const session = await ensureLiveSession(address);
          sessionToken = session.token;
          if (!intent) {
            intent = { key: crypto.randomUUID() };
            sessionStorage.setItem(intentKey, JSON.stringify(intent));
          }
          if (!intent.txHash) {
            const prepared = await api.createTeurqIntent(sessionToken, intent.key);
            if (!prepared.ok) throw new Error(prepared.data.message ?? 'Could not prepare the mint.');
            intent.operationId = prepared.data.operationId;
            sessionStorage.setItem(intentKey, JSON.stringify(intent));
            intent.txHash = await submitTeurqWalletMint({ accountAddress: address, ...prepared.data });
            sessionStorage.setItem(intentKey, JSON.stringify(intent));
          }
          txHash = intent.txHash;
        }
        if (!txHash) {
          const prepared = await api.prepareTeurqFaucet(address);
          txHash = await submitTeurqWalletMint({ accountAddress: address, ...prepared });
          sessionStorage.setItem(pendingKey, txHash);
        }

        setNotice({ variant: 'info', text: `Waiting for Testnet finality for ${shortHash(txHash, 10, 8)}.` });
        for (let attempt = 0; attempt < 10; attempt++) {
          const receipt = sessionToken && intent?.operationId
            ? await api.recordTeurqMint(sessionToken, intent.operationId, txHash)
            : await api.teurqMintReceipt(address, txHash);
          if (receipt.ok) {
            sessionStorage.setItem(`clearance.teurq.finalized:${faucet.data.contractIndex}:${address}`, txHash);
            sessionStorage.removeItem(pendingKey);
            sessionStorage.removeItem(intentKey);
            queryClient.setQueryData(['teurq-mint-receipt', faucet.data.contractIndex, address], receipt.data);
            setNotice({
              variant: 'success',
              text: `Minted 1 tEURQ on Concordium Testnet. Wallet fee: ${Number(receipt.data.userGasMicroCcd) / 1_000_000} CCD.`,
            });
            await queryClient.invalidateQueries({ queryKey: ['teurq-balance', faucet.data.contractIndex, address] });
            return;
          }
          if (receipt.status !== 409 || ('code' in receipt.data && receipt.data.code !== 'MINT_AWAITING_FINALITY')) {
            throw new Error(receipt.data.message ?? 'Could not verify the mint receipt.');
          }
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
        setNotice({ variant: 'info', text: 'Transaction submitted. Click Top Up again to resume verification.' });
        return;
      }

      if (!principalAccount) return;
      const res = await api.faucetMint(principalAccount, 10_000_000_000);
      if (res.ok) {
        setNotice({
          variant: 'success',
          text: `Minted €10,000.00 tEURQ into clearing pool (tx ${shortHash(res.data.txHash, 10, 8)}).`,
        });
        await treasuryQuery.refetch();
        onChanged();
      } else {
        throw new Error('Treasury top-up is unavailable.');
      }
    } catch (error) {
      setNotice({ variant: 'error', text: error instanceof Error ? error.message : 'Treasury top-up failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateSweepSchedule(schedule: 'HOURLY' | 'EOD_1700_CET' | 'MANUAL') {
    await api.updateSweepPolicy({ principalAccount, schedule });
    setNotice({ variant: 'info', text: `Updated custodian sweep schedule to ${schedule}.` });
    await treasuryQuery.refetch();
  }

  async function handleCheckLiveConcordiumBalance(e: React.FormEvent) {
    e.preventDefault();
    const target = (chainAddr || principalAccount).trim();
    if (!target) return;
    setChainLookupBusy(true);
    try {
      const info = await api.chainAccount(target);
      const ccd = (Number(info.availableMicroCcd) / 1_000_000).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      });
      setChainBalanceResult({
        found: info.foundOnChain,
        availableCcd: ccd,
        nonce: info.nextNonce,
        ccdscanUrl: info.ccdscanUrl,
        note: info.note,
      });
    } catch (err) {
      setNotice({
        variant: 'error',
        text: err instanceof Error ? err.message : 'Invalid Concordium Base58 address.',
      });
    } finally {
      setChainLookupBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <h2 className="font-serif-editorial text-2xl text-foreground">
            Multi-Currency Clearing Liquidity & Spend Allocations
          </h2>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {liveFaucet
              ? 'Balances, safe-deposit escrow movements, and faucet mint receipts are read directly from Concordium Testnet.'
              : 'Track your institutional EURQ reserve, active CIS-2 tEURQ clearing balance, virtual department budgets, and real-time on-chain Concordium CCD balances.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" loading={busy} disabled={!faucet.data} onClick={handleTopUpFaucet}>
            <Coins className="h-3.5 w-3.5" aria-hidden="true" />
            {liveFaucet ? 'Testnet Top-Up (+1 tEURQ)' : 'Manual Testnet Top-Up (+€10,000 tEURQ)'}
          </Button>
          <Button size="sm" onClick={() => setIssueOpen(true)}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Issue Spend Instrument
          </Button>
        </div>
      </div>

      {notice && (
        <Alert variant={notice.variant}>
          <AlertTitle>Treasury Update</AlertTitle>
          <AlertDescription>
            {notice.text}
            {mintReceipt && (
              <> <a className="underline" href={mintReceipt.ccdscanUrl} target="_blank" rel="noreferrer">View receipt {shortHash(mintReceipt.txHash, 10, 8)}</a></>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* 3 Multi-Currency Liquidity Pools */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>EURQ Protocol-Level Reserve</span>
              <Badge variant="outline">PLT Custodian</Badge>
            </div>
            <div data-slot="monetary-amount" className="font-serif-editorial text-2xl text-foreground">
              {formatEurMinor(Number(data?.balances.eurqPltReserveMinor ?? 0), 'EURQ')}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Direct account-to-account institutional settlement reserve
            </div>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Active CIS-2 Clearing Pool</span>
              <Badge variant="success">{liveFaucet ? 'Concordium Testnet' : 'Sandbox Escrow Rail'}</Badge>
            </div>
            <div data-slot="monetary-amount" className="font-serif-editorial text-2xl text-foreground">
              {liveFaucet
                ? chainTeurq.data
                  ? formatEurMinor(Number(chainTeurq.data.balanceMinor), 'tEURQ')
                  : data?.balances.teurqCis2AvailableMinor != null
                    ? formatEurMinor(Number(data.balances.teurqCis2AvailableMinor), 'tEURQ')
                    : walletAddress ? 'Balance unavailable' : 'Connect Testnet wallet'
                : formatEurMinor(Number(data?.balances.teurqCis2AvailableMinor ?? 0), 'tEURQ')}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {liveFaucet ? (
                chainTeurq.data
                  ? 'Connected browser wallet balance at the latest finalized block'
                  : 'Hosted Testnet clearing balance at the latest finalized block'
              ) : (
                <>Locked in active SLA escrows: {formatEurMinor(Number(data?.balances.lockedEscrowMinor ?? 0))}</>
              )}
            </div>
          </CardPanel>
        </Card>

        <Card>
          <CardPanel className="space-y-1.5 py-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Protocol 10 Gas Sponsor Tank</span>
              <Badge variant="info">€0.00 Agent Gas</Badge>
            </div>
            <div className="font-serif-editorial text-2xl text-foreground">
              {(() => {
                const rawBalances = data?.balances as
                  | (NonNullable<typeof data>['balances'] & { ccdBalanceMicro?: string | number | null })
                  | undefined;
                const ccdVal =
                  typeof rawBalances?.sponsorRemainingCcd === 'number'
                    ? rawBalances.sponsorRemainingCcd
                    : rawBalances?.ccdBalanceMicro != null
                      ? Number(rawBalances.ccdBalanceMicro) / 1_000_000
                      : null;
                return ccdVal !== null && Number.isFinite(ccdVal)
                  ? `${ccdVal.toLocaleString('en-US', { maximumFractionDigits: 2 })} CCD`
                  : '—';
              })()}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Covers all CIS-8, escrow lock, reveal, and 402 co-sign fees
            </div>
          </CardPanel>
        </Card>
      </div>

      {/* Virtual Spend Instruments */}
      <Card>
        <CardHeader>
          <CardTitle>Virtual Spend Instruments</CardTitle>
          <CardDescription>
            Dedicated monthly Euro envelopes assigned to individual worker agents or procurement desks. Freeze any allocation immediately without affecting sibling desks.
          </CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Allocation</TableHead>
              <TableHead>Assigned Worker</TableHead>
              <TableHead>Settlement Rail</TableHead>
              <TableHead>Per-Order Cap</TableHead>
              <TableHead>Monthly Utilization</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Control</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(data?.instruments ?? []).map((inst) => {
              const pct = Math.min(
                100,
                Math.round((inst.spentMonthMinor / Math.max(1, inst.monthlyLimitMinor)) * 100),
              );
              return (
                <TableRow key={inst.instrumentId}>
                  <TableCell className="font-medium text-foreground">{inst.label}</TableCell>
                  <TableCell className="font-mono-tabular">{inst.assignedAgentHandle}</TableCell>
                  <TableCell className="font-mono-tabular text-muted-foreground">{inst.rail}</TableCell>
                  <TableCell data-slot="monetary-amount">
                    {formatEurMinor(inst.perTxLimitMinor, '')}
                  </TableCell>
                  <TableCell className="min-w-[180px]">
                    <div className="space-y-1">
                      <div className="flex justify-between font-mono-tabular text-[11px]">
                        <span>{formatEurMinor(inst.spentMonthMinor, '')}</span>
                        <span className="text-muted-foreground">
                          / {formatEurMinor(inst.monthlyLimitMinor, '')}
                        </span>
                      </div>
                      <Meter value={pct} min={0} max={100} aria-label={`${inst.label} monthly utilization`}>
                        <MeterTrack>
                          <MeterIndicator />
                        </MeterTrack>
                      </Meter>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={inst.status === 'Active' ? 'success' : 'warning'}>
                      {inst.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleToggleInstrument(inst)}
                    >
                      {inst.status === 'Active' ? (
                        <>
                          <Pause className="h-3 w-3" aria-hidden="true" />
                          Freeze
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" aria-hidden="true" />
                          Resume
                        </>
                      )}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      {/* Live On-Chain Concordium Balance Verifier + Custodian Sweep */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Verify Real Concordium Account Balance</CardTitle>
            <CardDescription>
              Direct gRPC query against <span className="font-mono-tabular">grpc.testnet.concordium.com:20000</span>
            </CardDescription>
          </CardHeader>
          <CardPanel className="space-y-3">
            <form onSubmit={handleCheckLiveConcordiumBalance} className="flex gap-2">
              <Input
                aria-label="Concordium account address to query"
                value={chainAddr}
                onChange={(e) => setChainAddr(e.target.value)}
                placeholder="Paste any Concordium Base58 address..."
                className="font-mono-tabular text-xs"
              />
              <Button type="submit" loading={chainLookupBusy}>
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                Check Node
              </Button>
            </form>
            {chainBalanceResult && (
              <div className="space-y-1.5 rounded-[2px] border border-border bg-secondary/50 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-foreground">
                    {chainBalanceResult.found
                      ? `${chainBalanceResult.availableCcd} CCD Available · Next Nonce #${chainBalanceResult.nonce}`
                      : 'Unfunded Base58Check Account on Testnet'}
                  </span>
                  <a
                    href={chainBalanceResult.ccdscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline"
                  >
                    CCDScan
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
                {chainBalanceResult.note && (
                  <p className="text-muted-foreground">{chainBalanceResult.note}</p>
                )}
              </div>
            )}
          </CardPanel>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Custodian Auto-Sweep & Daily Reconciliation</CardTitle>
            <CardDescription>
              {data?.sweepPolicy?.custodianName ?? 'SEB Institutional Custody Frankfurt'} (
              {data?.sweepPolicy?.custodianIbanMasked ?? 'DE89 •••• 4410'})
            </CardDescription>
          </CardHeader>
          <CardPanel className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-medium text-foreground">Sweep Cadence</div>
                <div className="text-muted-foreground">
                  Excess liquidity above {formatEurMinor(data?.sweepPolicy?.sweepThresholdMinor ?? 25_000_000_000)} sweeps automatically
                </div>
              </div>
              <Select
                ariaLabel="Custodian sweep schedule"
                value={data?.sweepPolicy?.schedule ?? 'EOD_1700_CET'}
                onValueChange={handleUpdateSweepSchedule}
                items={[
                  { value: 'HOURLY', label: 'Hourly Sweep' },
                  { value: 'EOD_1700_CET', label: 'Daily 17:00 CET' },
                  { value: 'MANUAL', label: 'Manual Only' },
                ]}
              />
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              {(data?.statements ?? []).map((st) => (
                <div key={st.statementId} className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono-tabular font-medium text-foreground">{st.statementId}</span>
                    <span className="ml-2 text-muted-foreground">{st.periodLabel}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tabular">{formatEurMinor(st.closingMinor, '')}</span>
                    <Badge variant="success">Reconciled</Badge>
                  </div>
                </div>
              ))}
            </div>
          </CardPanel>
        </Card>
      </div>

      {/* Treasury Ledger Movements */}
      <Card>
        <CardHeader>
          <CardTitle>Treasury Ledger Movements</CardTitle>
          <CardDescription>
            Chronological record of finalized Testnet mints, safe-deposit locks, releases, and SLA timeout refunds
          </CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Direction</TableHead>
              <TableHead>Counterparty / Source</TableHead>
              <TableHead>Rail</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Tx Hash</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {liveFaucet && mintReceipt && (
              <TableRow>
                <TableCell><Badge variant="success">INFLOW</Badge></TableCell>
                <TableCell>Clearance Testnet faucet</TableCell>
                <TableCell>CIS-2</TableCell>
                <TableCell>+1 tEURQ</TableCell>
                <TableCell>Finalized</TableCell>
                <TableCell>
                  <a className="underline" href={mintReceipt.ccdscanUrl} target="_blank" rel="noreferrer">
                    {shortHash(mintReceipt.txHash, 10, 8)}
                  </a>
                </TableCell>
              </TableRow>
            )}
            {(data?.movements ?? []).map((mov) => (
              <TableRow key={mov.movementId}>
                <TableCell>
                  <Badge variant={mov.direction === 'INFLOW' ? 'success' : 'outline'}>
                    {mov.direction}
                  </Badge>
                </TableCell>
                <TableCell className="font-medium text-foreground">{mov.counterparty}</TableCell>
                <TableCell className="font-mono-tabular text-muted-foreground">{mov.rail}</TableCell>
                <TableCell data-slot="monetary-amount">
                  {mov.direction === 'INFLOW' ? '+' : '-'}
                  {formatEurMinor(Number(mov.amountMinor), mov.currency)}
                </TableCell>
                <TableCell>{mov.status}</TableCell>
                <TableCell className="font-mono-tabular text-muted-foreground">
                  {mov.txHash ? (
                    <a
                      className="underline"
                      href={`https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${mov.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {shortHash(mov.txHash, 10, 8)}
                    </a>
                  ) : (
                    'Pending'
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>Issue Virtual Spend Instrument</DialogTitle>
            <DialogDescription>
              Allocate a dedicated Euro budget envelope with automatic per-transaction and monthly limits.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleIssueInstrument}>
            <DialogPanel className="space-y-4">
              <Field>
                <FieldLabel htmlFor="inst-label">Allocation Name</FieldLabel>
                <Input
                  id="inst-label"
                  required
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Frankfurt Macro Research Desk"
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="inst-agent">Assigned Sub-Agent</FieldLabel>
                  <Input
                    id="inst-agent"
                    value={agentHandle}
                    onChange={(e) => setAgentHandle(e.target.value)}
                    className="font-mono-tabular"
                  />
                </Field>
                <Field>
                  <FieldLabel>Settlement Rail</FieldLabel>
                  <Select
                    ariaLabel="Instrument settlement rail"
                    value={rail}
                    onValueChange={setRail}
                    className="h-9 w-full"
                    items={[
                      { value: 'cis2_teurq_escrow', label: 'tEURQ CIS-2 Escrow' },
                      { value: 'plt_direct', label: 'EURQ PLT Direct' },
                      { value: 'native_ccd_escrow', label: 'Native CCD Escrow' },
                    ]}
                  />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="inst-pertx">Per-Order Limit (EUR)</FieldLabel>
                  <Input
                    id="inst-pertx"
                    type="number"
                    min="1"
                    required
                    value={perTxEur}
                    onChange={(e) => setPerTxEur(e.target.value)}
                    className="font-mono-tabular"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="inst-monthly">Monthly Limit (EUR)</FieldLabel>
                  <Input
                    id="inst-monthly"
                    type="number"
                    min="1"
                    required
                    value={monthlyEur}
                    onChange={(e) => setMonthlyEur(e.target.value)}
                    className="font-mono-tabular"
                  />
                </Field>
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
              <Button type="submit" size="sm" loading={busy}>
                Create Spend Instrument
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
