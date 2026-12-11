import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Plus, Send, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, type HandshakeTrace, type ManifestValidationResult } from '@/lib/api';
import { formatEurMinor } from '@/lib/utils';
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
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function GatewayView({
  principalAccount,
  handshakes,
  onChanged,
  testnetPilot = false,
}: {
  principalAccount: string;
  handshakes: HandshakeTrace[];
  onChanged: () => void;
  testnetPilot?: boolean;
}) {
  const merchantsQuery = useQuery({
    queryKey: ['global', 'merchants-catalog'],
    queryFn: () => api.merchants(),
    enabled: !testnetPilot,
  });

  const [selectedTrace, setSelectedTrace] = useState<HandshakeTrace | null>(null);
  const [regOpen, setRegOpen] = useState(false);
  const [regDomain, setRegDomain] = useState('');
  const [regName, setRegName] = useState('');
  const [regLei, setRegLei] = useState('5493007MISTRALFR8821');
  const [regCategory, setRegCategory] = useState<'Market Data' | 'Cloud Compute' | 'Energy Grid' | 'Telemetry API'>('Cloud Compute');
  const [regPriceEur, setRegPriceEur] = useState('30');
  const [regBusy, setRegBusy] = useState(false);

  const fleet = useQuery({ queryKey: ['hosted', 'overview'], queryFn: api.hostedOverview, enabled: testnetPilot });
  const [checkoutAlias, setCheckoutAlias] = useState('');
  const activeAgents = fleet.data?.agents.filter(a => !a.revoked) ?? [];
  const checkoutAgent = activeAgents.find(a => a.alias === checkoutAlias) ?? activeAgents[0];
  const [orderDomain, setOrderDomain] = useState(testnetPilot ? 'clearance.cv' : 'bloomberg-feed.io');
  const [orderEur, setOrderEur] = useState('42.50');
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderNotice, setOrderNotice] = useState<{
    variant: 'success' | 'warning' | 'error';
    text: string;
    receipt?: string;
  } | null>(null);

  const [verifyHost, setVerifyHost] = useState(testnetPilot ? 'clearance.cv' : 'bloomberg-feed.io');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyRes, setVerifyRes] = useState<ManifestValidationResult | null>(null);

  const merchants = merchantsQuery.data?.merchants ?? [];

  async function handleExecuteCheckout(e: React.FormEvent) {
    e.preventDefault();
    setOrderBusy(true);
    try {
      const amountMinor = Math.round(Number(orderEur) * 1_000_000);
      if (testnetPilot) {
        if (!checkoutAgent) throw new Error('Select an active agent');
        if (amountMinor > Number(checkoutAgent.perTxCapMinor)) {
          const res = await api.hostedOverCapOrder({ agentAlias: checkoutAgent.alias, merchantDomain: orderDomain, amountMinor: String(amountMinor) });
          if (res.ok && res.data.run) {
            setOrderNotice({
              variant: 'warning',
              text: `Order #${res.data.run.orderId} exceeds the €0.10 Testnet auto-cap and is held in Approvals for human co-sign.`,
            });
          } else {
            setOrderNotice({
              variant: 'error',
              text: res.data.message ?? 'Blocked by Concordium Testnet spending policy.',
            });
          }
        } else {
          const res = await api.hostedUnderCapOrder({ agentAlias: checkoutAgent.alias, merchantDomain: orderDomain, amountMinor: String(amountMinor) });
          if (res.ok && res.data.run) {
            setOrderNotice({
              variant: 'success',
              receipt: String(res.data.run.details.ccdscanUrl ?? ''),
              text: `Order #${res.data.run.orderId} settled on Concordium Testnet (${(Number(res.data.run.amountMinor) / 1_000_000).toFixed(6)} tEURQ released to seller).`,
            });
          } else {
            setOrderNotice({
              variant: 'error',
              text: res.data.message ?? 'Testnet escrow settlement failed.',
            });
          }
        }
        onChanged();
        return;
      }
      const res = await api.checkout({
        ...(principalAccount ? { principalAccount } : {}),
        agentId: 'sub-agent-base-01',
        merchantDomain: orderDomain,
        amountMinor,
        useStandingSession: true,
        autoCompleteReveal: true,
      });
      if (res.status === 200) {
        const isSettled = res.data.status !== 'authorized';
        setOrderNotice({
          variant: 'success',
          text: isSettled
            ? `Settled €${Number(orderEur).toFixed(2)} order with ${orderDomain} after domain verification and SHA-256 payload reveal.`
            : `Authorized €${Number(orderEur).toFixed(2)} order with ${orderDomain}. Proceed to Escrow Vault to lock funds.`,
        });
      } else if (res.status === 402 || res.status === 202) {
        setOrderNotice({
          variant: 'warning',
          text: `Order above automatic cap paused safely (${res.status}). Open Approvals to co-sign.`,
        });
      } else {
        const msg = typeof res.data.message === 'string' ? res.data.message : 'Blocked by domain firewall.';
        setOrderNotice({
          variant: 'error',
          text: `Blocked (${res.status}): ${msg} (€0.00 spent).`,
        });
      }
      onChanged();
    } finally {
      setOrderBusy(false);
    }
  }

  async function handleValidateOrigin() {
    setVerifyBusy(true);
    try {
      const res = await api.validateManifest({ domain: verifyHost });
      setVerifyRes(res.data);
    } finally {
      setVerifyBusy(false);
    }
  }

  async function handleRegisterMerchant(e: React.FormEvent) {
    e.preventDefault();
    setRegBusy(true);
    try {
      const res = await api.registerMerchant({
        domain: regDomain,
        displayName: regName,
        category: regCategory,
        corporateLei: regLei,
        defaultSkuPriceMinor: Math.round(Number(regPriceEur) * 1_000_000),
      });
      if (res.ok) {
        setRegOpen(false);
        setRegDomain('');
        setRegName('');
        await merchantsQuery.refetch();
      }
    } finally {
      setRegBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <h2 className="font-serif-editorial text-2xl text-foreground">
            Domain-Bound x402 Clearing Gateway & Verified Counterparties
          </h2>
          <p className="max-w-2xl text-xs text-muted-foreground">
            Every seller must prove its website domain matches its on-chain CIS-8004 identity badge before Clearance locks payment. Click any handshake row to inspect its 4-stage proof pipeline.
          </p>
        </div>
        <Button size="sm" onClick={() => setRegOpen(true)}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Register Counterparty
        </Button>
      </div>

      {orderNotice && (
        <Alert variant={orderNotice.variant}>
          <AlertTitle>x402 Gateway Execution</AlertTitle>
          <AlertDescription>{orderNotice.text} {orderNotice.receipt && <a href={orderNotice.receipt} target="_blank" rel="noreferrer">View receipt</a>}</AlertDescription>
        </Alert>
      )}

      {/* Manual Order Dispatch + Origin Manifest Check */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Execute x402 Order</CardTitle>
            <CardDescription>
              Run a real 4-stage domain check, Web3ID check, and commit-reveal escrow order against any registered or spoofed domain.
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <form onSubmit={handleExecuteCheckout} className="grid gap-3 sm:grid-cols-12">
{testnetPilot && <label>Delegated agent <select value={checkoutAgent?.alias ?? ''} onChange={e => setCheckoutAlias(e.target.value)}>
                {activeAgents.map(a => <option key={a.alias} value={a.alias}>{a.label} ({a.alias})</option>)}
              </select></label>}
              <div className="sm:col-span-6">
                <Select
                  ariaLabel="Select target merchant domain"
                  value={orderDomain}
                  onValueChange={setOrderDomain}
                  className="h-9 w-full"
                  items={testnetPilot ? [{ value: 'clearance.cv', label: 'clearance.cv (Testnet seller)' }] : merchants.map((m) => ({
                    value: m.domain,
                    label: `${m.domain} (${m.verified ? 'Verified' : 'Spoof Twin'})`,
                  }))}
                />
              </div>
              <div className="sm:col-span-3">
                <Input
                  aria-label="Order amount in Euros"
                  type="number"
                  step="0.5"
                  min="1"
                  value={orderEur}
                  onChange={(e) => setOrderEur(e.target.value)}
                  className="font-mono-tabular"
                />
              </div>
              <div className="sm:col-span-3">
                <Button type="submit" loading={orderBusy} className="w-full">
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  Execute Order
                </Button>
              </div>
            </form>
          </CardPanel>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Verify /.well-known/concordium-domain.json</CardTitle>
            <CardDescription>Check origin hostname and Ed25519 owner signature before transacting</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-3">
            <div className="flex gap-2">
              <Input
                aria-label="Hostname to verify"
                value={verifyHost}
                onChange={(e) => setVerifyHost(e.target.value)}
                className="font-mono-tabular"
              />
              <Button variant="outline" loading={verifyBusy} onClick={handleValidateOrigin}>
                Verify Origin
              </Button>
            </div>
            {verifyRes && (
              <div className="flex items-center justify-between rounded-[2px] border border-border bg-secondary/50 px-3 py-2 text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  {verifyRes.valid ? (
                    <ShieldCheck className="h-3.5 w-3.5 text-success-foreground" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5 text-critical-fg" aria-hidden="true" />
                  )}
                  {verifyRes.code}
                </span>
                <span className="font-mono-tabular text-muted-foreground">{verifyRes.latencyMs}ms</span>
              </div>
            )}
          </CardPanel>
        </Card>
      </div>

      {/* Verified Merchant Directory */}
      <Card>
        <CardHeader>
          <CardTitle>Counterparty & Merchant Directory</CardTitle>
          <CardDescription>Verified CIS-8004 vendors and quarantined lookalike domains</CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Domain</TableHead>
              <TableHead>Counterparty</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>CIS-8004 Badge</TableHead>
              <TableHead>Median Reveal</TableHead>
              <TableHead>30d Volume</TableHead>
              <TableHead>Verification</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {merchants.map((m) => (
              <TableRow key={m.domain}>
                <TableCell className="font-mono-tabular font-semibold text-foreground">{m.domain}</TableCell>
                <TableCell>{m.displayName}</TableCell>
                <TableCell>{m.category}</TableCell>
                <TableCell className="font-mono-tabular">{m.badgeId}</TableCell>
                <TableCell className="font-mono-tabular">
                  {m.verified ? `${m.medianRevealMs}ms` : 'N/A'}
                </TableCell>
                <TableCell data-slot="monetary-amount">
                  {m.verified ? formatEurMinor(m.settled30dMinor, '') : '€0.00'}
                </TableCell>
                <TableCell>
                  <Badge variant={m.verified ? 'success' : 'destructive'}>
                    {m.verified ? `Verified · ${m.jurisdiction}` : 'Quarantined Spoof'}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {/* Handshake Ledger */}
      <Card>
        <CardHeader>
          <CardTitle>x402 Handshake Trace Ledger</CardTitle>
          <CardDescription>Click any row to inspect cryptographic proofs across all four clearing stages</CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Agent</TableHead>
              <TableHead>Vendor Domain</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Stages Passed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {handshakes.map((h) => {
              const passed = h.steps.filter((s) => s.status === 'passed').length;
              return (
                <TableRow
                  key={h.traceId}
                  onClick={() => setSelectedTrace(h)}
                  className="cursor-pointer"
                >
                  <TableCell className="font-mono-tabular font-semibold">#{h.orderId}</TableCell>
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
                      {h.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono-tabular">{passed} / 4</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      {/* Handshake 4-Stage Drawer */}
      <Drawer open={Boolean(selectedTrace)} onOpenChange={(o) => !o && setSelectedTrace(null)}>
        <DrawerPopup>
          {selectedTrace && (
            <>
              <DrawerHeader>
                <DrawerTitle>
                  Order #{selectedTrace.orderId} · {selectedTrace.merchantDomain}
                </DrawerTitle>
                <DrawerDescription>
                  {formatEurMinor(selectedTrace.amountMinor, selectedTrace.currency)} via {selectedTrace.agentHandle}
                </DrawerDescription>
              </DrawerHeader>
              <DrawerPanel className="space-y-3">
                {selectedTrace.steps.map((st, idx) => (
                  <div
                    key={st.step}
                    className="space-y-1.5 rounded-[2px] border border-border bg-secondary/40 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-foreground">
                        {idx + 1}. {st.label}
                      </span>
                      <Badge
                        variant={
                          st.status === 'passed'
                            ? 'success'
                            : st.status === 'paused'
                              ? 'warning'
                              : st.status === 'blocked'
                                ? 'destructive'
                                : 'secondary'
                        }
                      >
                        {st.status.toUpperCase()}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{st.detail}</p>
                    {st.proof && (
                      <pre className="overflow-x-auto rounded-[2px] border border-border bg-card p-2 font-mono-tabular text-[10px]">
                        {JSON.stringify(st.proof, null, 2)}
                      </pre>
                    )}
                  </div>
                ))}
              </DrawerPanel>
              <DrawerFooter>
                <DrawerClose render={<Button variant="outline" size="sm" />}>Close</DrawerClose>
              </DrawerFooter>
            </>
          )}
        </DrawerPopup>
      </Drawer>

      {/* Register Counterparty Modal */}
      <Dialog open={regOpen} onOpenChange={setRegOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>Register Verified Merchant Counterparty</DialogTitle>
            <DialogDescription>
              Mints a CIS-8004 merchant badge and issues an Ed25519-signed /.well-known/concordium-domain.json manifest.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRegisterMerchant}>
            <DialogPanel className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="reg-domain">DNS Hostname</FieldLabel>
                  <Input
                    id="reg-domain"
                    required
                    value={regDomain}
                    onChange={(e) => setRegDomain(e.target.value)}
                    placeholder="mistral-enterprise.fr"
                    className="font-mono-tabular"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="reg-name">Legal Display Name</FieldLabel>
                  <Input
                    id="reg-name"
                    required
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="Mistral Enterprise SAS"
                  />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="reg-lei">20-Char Corporate LEI</FieldLabel>
                  <Input
                    id="reg-lei"
                    required
                    value={regLei}
                    onChange={(e) => setRegLei(e.target.value)}
                    className="font-mono-tabular"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="reg-price">Default Feed Price (EUR)</FieldLabel>
                  <Input
                    id="reg-price"
                    type="number"
                    min="1"
                    value={regPriceEur}
                    onChange={(e) => setRegPriceEur(e.target.value)}
                    className="font-mono-tabular"
                  />
                </Field>
              </div>
              <Field>
                <FieldLabel>Category</FieldLabel>
                <Select
                  ariaLabel="Merchant category"
                  value={regCategory}
                  onValueChange={setRegCategory}
                  className="h-9 w-full"
                  items={[
                    { value: 'Market Data', label: 'Market Data' },
                    { value: 'Cloud Compute', label: 'Cloud Compute' },
                    { value: 'Energy Grid', label: 'Energy Grid' },
                    { value: 'Telemetry API', label: 'Telemetry API' },
                  ]}
                />
              </Field>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
              <Button type="submit" size="sm" loading={regBusy}>
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Anchor Counterparty
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
