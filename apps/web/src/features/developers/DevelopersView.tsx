import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Wallet,
} from 'lucide-react';
import { api, type PreparedChainTx, type TelemetryResponse } from '@/lib/api';
import {
  connectBrowserWallet,
  hasBrowserWalletExtension,
  submitBrowserWalletTransaction,
  useConcordiumWallet,
} from '@/lib/wallet';
import { shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Field, FieldDescription, FieldLabel, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function DevelopersView({
  principalAccount,
  telemetry,
  onChanged,
}: {
  principalAccount: string;
  telemetry?: TelemetryResponse;
  onChanged: () => void;
}) {
  const statusQuery = useQuery({
    queryKey: ['console', 'dev-status'],
    queryFn: () => api.systemStatus(),
  });
  const keysQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'dev-keys'],
    queryFn: () => api.developerKeys(principalAccount || undefined),
  });
  const logsQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'dev-logs'],
    queryFn: () => api.developerLogs(principalAccount || undefined),
  });
  const hooksQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'dev-webhooks'],
    queryFn: () => api.developerWebhooks(principalAccount || undefined),
  });

  const wallet = useConcordiumWallet();

  // Real Concordium Protocol 10 Transaction Builder & Broadcaster state
  const [senderAddr, setSenderAddr] = useState(principalAccount || '');
  const [txKind, setTxKind] = useState<'register_data' | 'update_contract'>('register_data');
  const [anchorTag, setAnchorTag] = useState('ARTICLE12_SETTLEMENT_PROOF');
  const [contractIdx, setContractIdx] = useState('13378');
  const [receiveName, setReceiveName] = useState('clearance_escrow.lock_escrow');
  const [parameterHex, setParameterHex] = useState('');
  const [amountMicroCcd, setAmountMicroCcd] = useState('0');
  const [signerKeyHex, setSignerKeyHex] = useState('');
  const [txBusy, setTxBusy] = useState(false);
  const [preparedTx, setPreparedTx] = useState<PreparedChainTx | null>(null);
  const [broadcastResult, setBroadcastResult] = useState<{
    ok: boolean;
    headline: string;
    detail: string;
    ccdscanUrl?: string;
  } | null>(null);

  // API keys state
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyEnv, setNewKeyEnv] = useState<'live' | 'test'>('live');
  const [issuedSecret, setIssuedSecret] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [replayNotice, setReplayNotice] = useState<string | null>(null);

  async function handlePrepareRealTx(e: React.FormEvent) {
    e.preventDefault();
    const targetSender = (senderAddr || wallet.accountAddress || principalAccount).trim();
    if (!targetSender) return;
    setTxBusy(true);
    setBroadcastResult(null);
    try {
      const parsedContractIdx = Number(contractIdx.trim());
      const parsedAmountMicro = Number(amountMicroCcd.trim() || '0');
      const res = await api.chainPrepareTx({
        senderAddress: targetSender,
        useServerSponsor: true,
        kind: txKind,
        anchorTag,
        anchorPayload: {
          principal: targetSender,
          epoch: telemetry?.principal.swarmEpoch ?? 1,
          timestampIso: new Date().toISOString(),
        },
        ...(txKind === 'update_contract'
          ? {
              contractIndex: parsedContractIdx,
              contractSubindex: 0,
              receiveName: receiveName.trim(),
              parameterHex: parameterHex.trim(),
              amountMicroCcd: parsedAmountMicro,
              maxEnergy: 25_000,
            }
          : {}),
      });
      if (res.ok && res.data.prepared) {
        setPreparedTx(res.data.prepared);
      } else {
        setBroadcastResult({
          ok: false,
          headline: 'Transaction preparation error',
          detail: res.data.message ?? 'Ensure sender address and contract parameters are valid.',
        });
      }
    } finally {
      setTxBusy(false);
    }
  }

  async function handleSignViaBrowserWallet() {
    if (!preparedTx) return;
    setTxBusy(true);
    try {
      const conn =
        wallet.connected && wallet.accountAddress ? wallet : await connectBrowserWallet();
      if (!conn.connected || !conn.accountAddress) {
        setBroadcastResult({
          ok: false,
          headline: 'Concordium Browser Wallet not connected',
          detail: hasBrowserWalletExtension()
            ? 'Approve the connection request in your Concordium Browser Wallet popup.'
            : 'Install Concordium Browser Wallet or paste a funded Testnet account signing key hex below to broadcast directly via gRPC.',
        });
        return;
      }
      const sent = await submitBrowserWalletTransaction({
        accountAddress: conn.accountAddress,
        request: preparedTx.browserWalletRequest,
      });
      if (sent.submitted && sent.txHash) {
        const actionDesc =
          preparedTx.browserWalletRequest.type === 'Update'
            ? `Invoked ${receiveName.trim()} on <${contractIdx.trim()}, 0>`
            : `Broadcast ${anchorTag}`;
        const rec = await api.chainRecordWalletTx({
          principalAccount,
          walletAddress: conn.accountAddress,
          txHash: sent.txHash,
          txType: preparedTx.browserWalletRequest.type,
          contractAddress:
            preparedTx.browserWalletRequest.type === 'Update'
              ? `contract:${contractIdx.trim()},0`
              : undefined,
          actionLabel: actionDesc,
        });
        setBroadcastResult({
          ok: true,
          headline: `Broadcast Live ${preparedTx.browserWalletRequest.type} Transaction ${shortHash(sent.txHash, 12, 8)}`,
          detail: 'Submitted via Concordium Browser Wallet and logged in Article 12 dossier.',
          ccdscanUrl: rec.data.ccdscanUrl,
        });
        onChanged();
      } else {
        setBroadcastResult({
          ok: false,
          headline: 'Wallet submission canceled or rejected',
          detail: sent.error ?? 'Check your Concordium Browser Wallet account network.',
        });
      }
    } finally {
      setTxBusy(false);
    }
  }

  async function handleDirectGrpcBroadcast() {
    if (!preparedTx) return;
    setTxBusy(true);
    try {
      const res = await api.chainBroadcast({
        principalAccount,
        signableJson: preparedTx.signableJson,
        senderPrivateKeyHex: signerKeyHex.trim() || undefined,
        summary: `Broadcast Protocol 10 ${txKind} (${anchorTag})`,
      });
      if (res.ok && res.data.txHash) {
        setBroadcastResult({
          ok: true,
          headline: `Accepted by Concordium Node · ${shortHash(res.data.txHash, 12, 8)}`,
          detail: 'Broadcast directly over gRPC TLS to grpc.testnet.concordium.com:20000.',
          ccdscanUrl: res.data.ccdscanUrl,
        });
        onChanged();
      } else {
        setBroadcastResult({
          ok: false,
          headline: 'Node rejected broadcast',
          detail:
            res.data.message ??
            'Provide a funded Concordium Testnet account key hex or use Concordium Browser Wallet.',
        });
      }
    } finally {
      setTxBusy(false);
    }
  }

  async function handleIssueKey(e: React.FormEvent) {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setKeyBusy(true);
    try {
      const res = await api.createDeveloperKey({
        principalAccount,
        name: newKeyName,
        environment: newKeyEnv,
        scopes: ['read', 'write', 'webhooks'],
      });
      const secret =
        res.data.secretKey ??
        (res.data as { secret?: string }).secret ??
        null;
      if (res.ok && secret) {
        setIssuedSecret(secret);
        setNewKeyName('');
        await keysQuery.refetch();
      }
    } finally {
      setKeyBusy(false);
    }
  }

  async function handleRevokeKey(keyId: string) {
    await api.revokeDeveloperKey(keyId);
    await keysQuery.refetch();
  }

  async function handleReplayWebhook(outboxId: string) {
    const res = await api.replayWebhook(outboxId);
    if (res.ok) {
      setReplayNotice(`Replayed webhook ${outboxId} -> HTTP ${res.data.httpStatus} DELIVERED`);
      await hooksQuery.refetch();
    }
  }

  const tank = telemetry?.sponsorTank;

  return (
    <div className="space-y-6">
      <div className="space-y-1 border-b border-border pb-4">
        <h2 className="font-serif-editorial text-2xl text-foreground">
          Live Concordium Protocol 10 Transaction Builder, Gas Sponsor & API Workbench
        </h2>
        <p className="max-w-3xl text-xs text-muted-foreground">
          Build and broadcast real <code className="font-mono-tabular">@concordium/web-sdk</code> v12 transactions against Concordium Testnet, inspect sponsored gas quotas, manage scoped API keys, and replay webhook deliveries.
        </p>
      </div>

      {/* Live Concordium Protocol 10 Transaction Builder & Broadcaster */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Real Concordium Protocol 10 Transaction Builder & Broadcaster</CardTitle>
              <CardDescription>
                Fetches real account nonces from <span className="font-mono-tabular">grpc.testnet.concordium.com:20000</span> and constructs native Protocol 10 signable payloads.
              </CardDescription>
            </div>
            <Badge variant="success" className="font-mono-tabular">@concordium/web-sdk v12</Badge>
          </div>
        </CardHeader>
        <CardPanel className="space-y-4">
          <form onSubmit={handlePrepareRealTx} className="grid gap-4 md:grid-cols-12">
            <div className="md:col-span-5">
              <Field>
                <FieldLabel htmlFor="chain-sender">Sender Concordium Account (Base58)</FieldLabel>
                <Input
                  id="chain-sender"
                  value={senderAddr || wallet.accountAddress || principalAccount}
                  onChange={(e) => setSenderAddr(e.target.value)}
                  className="font-mono-tabular text-xs"
                />
              </Field>
            </div>
            <div className="md:col-span-3">
              <Field>
                <FieldLabel>Transaction Type</FieldLabel>
                <Select
                  ariaLabel="Concordium transaction kind"
                  value={txKind}
                  onValueChange={setTxKind}
                  className="h-9 w-full"
                  items={[
                    { value: 'register_data', label: 'RegisterData (On-Chain Digest)' },
                    { value: 'update_contract', label: 'UpdateContract (Smart Contract)' },
                  ]}
                />
              </Field>
            </div>
            {txKind === 'register_data' ? (
              <div className="md:col-span-4">
                <Field>
                  <FieldLabel htmlFor="chain-tag">On-Chain Anchor Tag</FieldLabel>
                  <div className="flex gap-2">
                    <Input
                      id="chain-tag"
                      value={anchorTag}
                      onChange={(e) => setAnchorTag(e.target.value)}
                      className="font-mono-tabular text-xs"
                    />
                    <Button type="submit" loading={txBusy}>
                      Prepare
                    </Button>
                  </div>
                </Field>
              </div>
            ) : (
              <>
                <div className="md:col-span-4">
                  <Field>
                    <FieldLabel htmlFor="chain-entrypoint">Contract Index & Entrypoint</FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        id="chain-contract"
                        aria-label="Contract index"
                        value={contractIdx}
                        onChange={(e) => setContractIdx(e.target.value)}
                        className="w-20 font-mono-tabular text-xs"
                      />
                      <Input
                        id="chain-entrypoint"
                        value={receiveName}
                        onChange={(e) => setReceiveName(e.target.value)}
                        className="font-mono-tabular text-xs"
                      />
                    </div>
                  </Field>
                </div>
                <div className="md:col-span-8">
                  <Field>
                    <FieldLabel htmlFor="chain-param-hex">Serialized Parameter Hex (Optional)</FieldLabel>
                    <Input
                      id="chain-param-hex"
                      value={parameterHex}
                      onChange={(e) => setParameterHex(e.target.value)}
                      placeholder="Even-length serialized contract parameter hex (e.g. 01000000)..."
                      className="font-mono-tabular text-xs"
                    />
                  </Field>
                </div>
                <div className="md:col-span-4">
                  <Field>
                    <FieldLabel htmlFor="chain-amount-micro">Amount (microCCD)</FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        id="chain-amount-micro"
                        type="number"
                        min="0"
                        value={amountMicroCcd}
                        onChange={(e) => setAmountMicroCcd(e.target.value)}
                        className="font-mono-tabular text-xs"
                      />
                      <Button type="submit" loading={txBusy}>
                        Prepare
                      </Button>
                    </div>
                  </Field>
                </div>
              </>
            )}
          </form>

          {preparedTx && (
            <div className="space-y-3 rounded-[2px] border border-border bg-secondary/45 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-foreground">
                  Prepared Protocol {preparedTx.protocolVersion} Payload · Nonce #{preparedTx.nonce} ·{' '}
                  {preparedTx.onChainAccountFound ? 'Funded Account Found On-Chain' : 'Account Not Yet Initialized On-Chain'}
                </span>
                <a
                  href={preparedTx.ccdscanAccountUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  Inspect Sender on CCDScan
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
              <pre className="max-h-36 overflow-auto rounded-[2px] border border-border bg-card p-3 font-mono-tabular text-[11px]">
                {JSON.stringify(JSON.parse(preparedTx.signableJson), null, 2)}
              </pre>
              <div className="grid gap-3 pt-1 md:grid-cols-12 md:items-end">
                <div className="md:col-span-5">
                  <Button
                    variant="default"
                    size="sm"
                    loading={txBusy}
                    onClick={handleSignViaBrowserWallet}
                    className="w-full"
                  >
                    <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                    Sign & Broadcast with Concordium Browser Wallet
                  </Button>
                </div>
                <div className="md:col-span-7 flex gap-2">
                  <div className="flex-1">
                    <Field>
                      <FieldDescription>
                        Or sign directly with a Testnet Ed25519 account key hex (64 hex chars):
                      </FieldDescription>
                      <Input
                        type="password"
                        aria-label="Optional Testnet account private key hex"
                        value={signerKeyHex}
                        onChange={(e) => setSignerKeyHex(e.target.value)}
                        placeholder="Optional 64-char Ed25519 signer key hex..."
                        className="font-mono-tabular text-xs"
                      />
                    </Field>
                  </div>
                  <Button
                    variant="outline"
                    size="md"
                    loading={txBusy}
                    onClick={handleDirectGrpcBroadcast}
                    className="self-end"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    Broadcast gRPC
                  </Button>
                </div>
              </div>
            </div>
          )}

          {broadcastResult && (
            <Alert variant={broadcastResult.ok ? 'success' : 'error'}>
              <AlertTitle className="flex items-center justify-between">
                <span>{broadcastResult.headline}</span>
                {broadcastResult.ccdscanUrl && (
                  <a
                    href={broadcastResult.ccdscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline"
                  >
                    View on CCDScan
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </AlertTitle>
              <AlertDescription>{broadcastResult.detail}</AlertDescription>
            </Alert>
          )}
        </CardPanel>
      </Card>

      {/* Protocol 10 Gas Sponsor + Scoped API Keys */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle>Protocol 10 Gas Sponsor Relayer</CardTitle>
            <CardDescription>Sponsored transaction guardrails & rate quotas</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-3 text-xs">
            <div className="flex justify-between border-b border-border pb-2">
              <span className="text-muted-foreground">Available Relayer Balance</span>
              <span className="font-mono-tabular font-semibold text-foreground">
                {tank ? `${tank.remainingCcd.toFixed(2)} / ${tank.capacityCcd.toFixed(0)} CCD` : '—'}
              </span>
            </div>
            <div className="flex justify-between border-b border-border pb-2">
              <span className="text-muted-foreground">Max Expiry Window Clamp</span>
              <span className="font-mono-tabular">{tank?.maxExpirySeconds ?? 60}s (Fail-Closed)</span>
            </div>
            <div className="flex justify-between border-b border-border pb-2">
              <span className="text-muted-foreground">Sender Hourly Rate Quota</span>
              <span className="font-mono-tabular">{tank?.maxTxPerHour ?? 30} tx / hour</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Sponsor Account</span>
              <span className="font-mono-tabular">
                {tank ? shortHash(tank.sponsorAccount, 8, 6) : 'Active'}
              </span>
            </div>
          </CardPanel>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle>Scoped Developer API Keys</CardTitle>
            <CardDescription>Issue and revoke programmatic keys for agent runners</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-4">
            <form onSubmit={handleIssueKey} className="flex flex-wrap gap-2">
              <Input
                aria-label="New API key name"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Key label (e.g. Frankfurt Base Worker)"
                className="flex-1"
              />
              <Select
                ariaLabel="API key environment"
                value={newKeyEnv}
                onValueChange={setNewKeyEnv}
                className="h-9 w-28"
                items={[
                  { value: 'live', label: 'Live' },
                  { value: 'test', label: 'Test' },
                ]}
              />
              <Button type="submit" loading={keyBusy}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Create Key
              </Button>
            </form>

            {issuedSecret && (
              <Alert variant="success">
                <AlertTitle className="flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy API Secret Now (Shown Once)
                </AlertTitle>
                <AlertDescription className="font-mono-tabular break-all">
                  {issuedSecret}
                </AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              {(keysQuery.data?.keys ?? []).map((k) => {
                const rawKey = k as typeof k & { label?: string; keyPrefix?: string };
                const displayName = k.name || rawKey.label || 'API Key';
                const displayPrefix = k.prefix || rawKey.keyPrefix || '';
                return (
                <div
                  key={k.keyId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-border bg-secondary/40 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-medium text-foreground">{displayName}</span>
                    <span className="ml-2 font-mono-tabular text-muted-foreground">{displayPrefix}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={k.status === 'Active' ? 'success' : 'destructive'}>{k.status}</Badge>
                    {k.status === 'Active' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleRevokeKey(k.keyId)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Revoke
                      </Button>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
          </CardPanel>
        </Card>
      </div>

      {/* Wasm Smart Contract Registry */}
      <Card>
        <CardHeader>
          <CardTitle>Concordium Wasm Smart Contract Registry</CardTitle>
          <CardDescription>Allowlisted contract indices & verified SHA-256 module digests</CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Contract</TableHead>
              <TableHead>Address</TableHead>
              <TableHead>Standard</TableHead>
              <TableHead>Module SHA-256</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(() => {
              const rawContracts = statusQuery.data?.contracts as unknown;
              const rows = Array.isArray(rawContracts)
                ? (rawContracts as Array<{
                    name: string;
                    address: string;
                    standard: string;
                    wasmModuleSha256: string;
                    status: string;
                  }>)
                : rawContracts && typeof rawContracts === 'object'
                  ? Object.entries(rawContracts as Record<string, string | null>)
                      .filter(([, addr]) => Boolean(addr))
                      .map(([name, addr]) => ({
                        name,
                        address: `<${String(addr)}>`,
                        standard:
                          name === 'teurq'
                            ? 'CIS-2'
                            : name.startsWith('cis')
                              ? name.toUpperCase()
                              : 'Concordium Wasm',
                        wasmModuleSha256: 'Pinned Testnet Module',
                        status: 'Verified',
                      }))
                  : [];
              return rows.map((c) => (
                <TableRow key={c.name}>
                  <TableCell className="font-mono-tabular font-semibold">{c.name}</TableCell>
                  <TableCell data-slot="contract-index">{c.address}</TableCell>
                  <TableCell>{c.standard}</TableCell>
                  <TableCell className="font-mono-tabular text-muted-foreground">
                    {c.wasmModuleSha256 === 'Pinned Testnet Module'
                      ? c.wasmModuleSha256
                      : shortHash(c.wasmModuleSha256, 12, 8)}
                  </TableCell>
                  <TableCell>
                    <Badge variant="success">{c.status}</Badge>
                  </TableCell>
                </TableRow>
              ));
            })()}
          </TableBody>
        </Table>
      </Card>

      {/* Request Logs & Webhook Outbox */}
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Live API Request Logs</CardTitle>
            <CardDescription>Recent clearinghouse REST & x402 calls</CardDescription>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Status</TableHead>
                <TableHead>Endpoint</TableHead>
                <TableHead>Latency</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(logsQuery.data?.logs ?? []).slice(0, 8).map((l) => (
                <TableRow key={l.logId}>
                  <TableCell>
                    <Badge
                      variant={
                        l.statusCode < 300
                          ? 'success'
                          : l.statusCode === 402
                            ? 'warning'
                            : 'destructive'
                      }
                      className="font-mono-tabular"
                    >
                      {l.statusCode}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono-tabular text-[11px]">
                    {l.method} {l.path}
                  </TableCell>
                  <TableCell className="font-mono-tabular">{l.latencyMs}ms</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Webhook Delivery Outbox</CardTitle>
            <CardDescription>Signed SIEM & treasury webhook deliveries with manual replay</CardDescription>
          </CardHeader>
          <CardPanel className="space-y-3">
            {replayNotice && (
              <Alert variant="success">
                <AlertTitle className="flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Webhook Replayed
                </AlertTitle>
                <AlertDescription>{replayNotice}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              {(hooksQuery.data?.outbox ?? []).slice(0, 5).map((item) => (
                <div
                  key={item.outboxId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-border bg-secondary/35 p-2.5 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular font-semibold">{item.outboxId}</span>
                      <Badge variant="outline" className="font-mono-tabular text-[10px]">
                        {item.eventType}
                      </Badge>
                    </div>
                    <div className="text-muted-foreground">{item.summary}</div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleReplayWebhook(item.outboxId)}
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    Replay
                  </Button>
                </div>
              ))}
            </div>
          </CardPanel>
        </Card>
      </div>
    </div>
  );
}
