import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, type ManifestValidationResult, type PublicRoutePath, type RoutePath } from '@/lib/api';
import { shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle, SegmentedControl } from '@/components/ui/feedback';
import { Field, FieldLabel, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function TrustDocsAndSupportPages({
  route,
  onNavigate,
}: {
  route: PublicRoutePath;
  onNavigate: (next: RoutePath) => void;
}) {
  if (route === '/trust') return <TrustCenterPage onNavigate={onNavigate} />;
  if (route === '/status') return <SystemStatusPage />;
  if (route === '/support') return <SupportDeskPage />;
  return <DeveloperDocsPage onNavigate={onNavigate} />;
}

function TrustCenterPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  const statusQuery = useQuery({
    queryKey: ['public', 'system-status'],
    queryFn: () => api.systemStatus(),
  });

  const controls = [
    {
      framework: 'EU AI Act Article 12',
      status: 'Enforced',
      detail: 'Automatic immutable event logging, human 402 oversight attribution, and RFC 8785 Ed25519 signed export.',
    },
    {
      framework: 'UK Online Safety Act',
      status: 'Enforced',
      detail: 'Zero-PII Web3ID 18+ age-assurance predicate verified on every session within a 15-block freshness window.',
    },
    {
      framework: 'GDPR Data Minimization',
      status: 'Zero Raw PII',
      detail: 'No names, birthdates, or passport numbers stored. Identity nullifiers wipe input buffers via Buffer.fill(0).',
    },
    {
      framework: 'Concordium Privacy Guardians',
      status: '2-of-3 Quorum',
      detail: 'Identity disclosure requires a formal judicial court order across 2-of-3 independent law-firm anonymity revokers.',
    },
  ];

  return (
    <div className="mx-auto max-w-[1240px] space-y-12 px-4 py-14 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-3xl space-y-3">
          <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
            Security & Regulatory Trust Center
          </div>
          <h1 className="font-serif-editorial text-4xl text-foreground sm:text-5xl">
            Cryptographic invariants, audited Rust Wasm contracts, and zero raw PII.
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Every smart contract index, SHA-256 module digest, and regulatory control is publicly verifiable on Concordium Protocol 10.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onNavigate('/status')}>
            Live Node Status
          </Button>
          <Button onClick={() => onNavigate('/compliance')}>
            Inspect Live Dossier
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {controls.map((c) => (
          <Card key={c.framework}>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle>{c.framework}</CardTitle>
                <Badge variant="success">{c.status}</Badge>
              </div>
            </CardHeader>
            <CardPanel className="text-xs leading-relaxed text-muted-foreground">
              {c.detail}
            </CardPanel>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Verified Concordium Wasm Smart Contract Registry</CardTitle>
          <CardDescription>
            Deterministic Rust smart contracts enforcing delegation, safe-deposit escrow, and Sybil-resistant reputation.
          </CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Contract</TableHead>
              <TableHead>On-Chain Index</TableHead>
              <TableHead>Standard</TableHead>
              <TableHead>Wasm SHA-256</TableHead>
              <TableHead>Independent Audit</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(statusQuery.data?.contracts ?? []).map((c) => (
              <TableRow key={c.name}>
                <TableCell className="font-mono-tabular font-semibold text-foreground">{c.name}</TableCell>
                <TableCell className="font-mono-tabular">{c.address}</TableCell>
                <TableCell>{c.standard}</TableCell>
                <TableCell className="font-mono-tabular text-muted-foreground">
                  {shortHash(c.wasmModuleSha256, 10, 8)}
                </TableCell>
                <TableCell>{c.auditFirm}</TableCell>
                <TableCell>
                  <Badge variant="success">{c.status}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

function SystemStatusPage() {
  const statusQuery = useQuery({
    queryKey: ['public', 'system-status'],
    queryFn: () => api.systemStatus(),
  });
  const consensusQuery = useQuery({
    queryKey: ['public', 'chain-consensus'],
    queryFn: () => api.chainConsensus(),
  });

  const consensus = consensusQuery.data;

  return (
    <div className="mx-auto max-w-[1140px] space-y-10 px-4 py-14 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-6">
        <div className="space-y-1">
          <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
            Live Telemetry & Consensus
          </div>
          <h1 className="font-serif-editorial text-4xl text-foreground">
            {statusQuery.data?.overallStatus ?? 'All Systems Operational'}
          </h1>
        </div>
        <Badge variant="success" className="font-mono-tabular px-3 py-1 text-xs">
          Protocol {consensus?.protocolVersion ?? '10'} · Block #{consensus ? consensus.lastFinalizedBlockHeight.toLocaleString() : '51,872,478'}
        </Badge>
      </div>

      {consensus && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Live Concordium Node Consensus ({consensus.grpcEndpoint})</CardTitle>
              <CardDescription>
                Real-time gRPC TLS query against Concordium {consensus.network}.
              </CardDescription>
            </div>
            <a
              href={consensus.ccdscanBaseUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline"
            >
              CCDScan Explorer
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </CardHeader>
          <CardPanel className="grid gap-4 text-xs sm:grid-cols-3">
            <div className="rounded-[2px] border border-border bg-secondary/50 p-3">
              <div className="text-muted-foreground">Genesis Block Hash</div>
              <div className="mt-1 font-mono-tabular font-medium">
                {shortHash(consensus.genesisBlock, 12, 10)}
              </div>
            </div>
            <div className="rounded-[2px] border border-border bg-secondary/50 p-3">
              <div className="text-muted-foreground">Last Finalized Block</div>
              <div className="mt-1 font-mono-tabular font-medium">
                {shortHash(consensus.lastFinalizedBlock, 12, 10)}
              </div>
            </div>
            <div className="rounded-[2px] border border-border bg-secondary/50 p-3">
              <div className="text-muted-foreground">Identity Providers Active</div>
              <div className="mt-1 font-mono-tabular font-medium">
                {consensus.identityProviders.length > 0
                  ? consensus.identityProviders.map((i) => i.name).slice(0, 2).join(', ')
                  : 'Concordium Testnet IP'}
              </div>
            </div>
          </CardPanel>
        </Card>
      )}

      <div className="grid gap-3">
        {(statusQuery.data?.subsystems ?? []).map((sub) => (
          <Card key={sub.id}>
            <CardPanel className="flex flex-wrap items-center justify-between gap-4 py-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2.5">
                  <span className="text-sm font-semibold text-foreground">{sub.name}</span>
                  <Badge variant="success">{sub.status}</Badge>
                </div>
                <div className="text-xs text-muted-foreground">{sub.detail}</div>
              </div>
              <div className="flex items-center gap-6 font-mono-tabular text-xs">
                <div>
                  <span className="text-muted-foreground">90d uptime </span>
                  <span className="font-semibold text-foreground">{sub.uptime90dPct}%</span>
                </div>
                <div>
                  <span className="text-muted-foreground">p50 </span>
                  <span className="font-semibold text-foreground">{sub.latencyMs}ms</span>
                </div>
              </div>
            </CardPanel>
          </Card>
        ))}
      </div>
    </div>
  );
}

function DeveloperDocsPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  const [section, setSection] = useState<'quickstart' | 'cis8' | 'x402' | 'validator'>('quickstart');
  const [domainInput, setDomainInput] = useState('bloomberg-feed.io');
  const [showCustomManifest, setShowCustomManifest] = useState(false);
  const [customManifestJson, setCustomManifestJson] = useState('');
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ManifestValidationResult | null>(null);

  async function runValidation(targetDomain?: string) {
    const host = (targetDomain ?? domainInput).trim();
    if (!host) return;
    setDomainInput(host);
    setValidating(true);
    try {
      const res = await api.validateManifest({
        domain: host,
        manifestJson:
          targetDomain === undefined && showCustomManifest && customManifestJson.trim()
            ? customManifestJson.trim()
            : undefined,
      });
      setValidation(res.data);
    } finally {
      setValidating(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1240px] grid gap-8 px-4 py-12 sm:px-8 lg:grid-cols-12">
      <aside className="space-y-2 lg:col-span-3">
        <div className="px-2 pb-1 font-mono-tabular text-[11px] uppercase tracking-wider text-muted-foreground">
          Developer Reference
        </div>
        {[
          { id: 'quickstart' as const, label: '1. 5-Minute Quickstart' },
          { id: 'cis8' as const, label: '2. CIS-8 Cross-Chain Keys' },
          { id: 'x402' as const, label: '3. x402 & Escrow API' },
          { id: 'validator' as const, label: '4. Live .well-known Validator' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setSection(item.id)}
            className={`flex w-full cursor-pointer items-center justify-between rounded-[2px] border px-3 py-2 text-left text-xs font-medium ${
              section === item.id
                ? 'border-border-strong bg-secondary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {item.label}
          </button>
        ))}
        <div className="pt-4">
          <Button variant="outline" size="sm" className="w-full" onClick={() => onNavigate('/developers')}>
            Open Console Workbench
          </Button>
        </div>
      </aside>

      <div className="space-y-6 lg:col-span-9">
        {section === 'quickstart' && (
          <Card>
            <CardHeader>
              <CardTitle>Clearance SDK & REST Quickstart</CardTitle>
              <CardDescription>
                Execute a domain-verified, zero-PII x402 checkout in three calls.
              </CardDescription>
            </CardHeader>
            <CardPanel className="space-y-4 text-xs">
              <p className="leading-relaxed text-muted-foreground">
                Every request passes through four deterministic stages: (1) HTTPS <code className="font-mono-tabular">/.well-known/concordium-domain.json</code> origin signature check, (2) standing Web3ID 18+ session verification, (3) tiered spend-cap check (automatic vs HTTP 402 human co-sign), and (4) commit-reveal safe-deposit escrow settlement.
              </p>
              <pre className="overflow-x-auto rounded-[2px] border border-border bg-secondary p-4 font-mono-tabular text-[11px] leading-relaxed text-foreground">
{`POST /api/v1/x402/checkout
Content-Type: application/json

{
  "agentId": "sub-agent-base-01",
  "merchantDomain": "bloomberg-feed.io",
  "skuId": "sku_fx_depth_tick",
  "amountMinor": 42500000,
  "settlementRail": "cis2_teurq_escrow",
  "useStandingSession": true
}`}
              </pre>
            </CardPanel>
          </Card>
        )}

        {section === 'cis8' && (
          <Card>
            <CardHeader>
              <CardTitle>CIS-8 External Key Delegation (Base & Solana)</CardTitle>
              <CardDescription>
                Bind compressed secp256k1 or Ed25519 sub-agent keys to a Concordium Principal account.
              </CardDescription>
            </CardHeader>
            <CardPanel className="space-y-4 text-xs">
              <p className="leading-relaxed text-muted-foreground">
                Sub-agents sign a canonical domain-separated payload (<code className="font-mono-tabular">CIS-8/v1/canonical</code>) containing your Concordium Principal account, network genesis hash, and target contract <code className="font-mono-tabular">&lt;12801, 0&gt;</code>.
              </p>
              <pre className="overflow-x-auto rounded-[2px] border border-border bg-secondary p-4 font-mono-tabular text-[11px] leading-relaxed text-foreground">
{`POST /api/v1/swarm/agents
{
  "handle": "sub-agent-base-09",
  "chainType": "evm-secp256k1",
  "chainNamespace": "eip155:8453",
  "publicKeyHex": "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
  "perTxCapMinor": 50000000,
  "dailyCapMinor": 200000000
}`}
              </pre>
            </CardPanel>
          </Card>
        )}

        {section === 'x402' && (
          <Card>
            <CardHeader>
              <CardTitle>HTTP 402 Escalation, Commit-Reveal & Live Chain Endpoints</CardTitle>
              <CardDescription>Production REST surface served by @clearance/api.</CardDescription>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Method & Path</TableHead>
                  <TableHead>Purpose</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[
                  ['GET /api/v1/chain/consensus', 'Live Concordium Protocol 10 block height, genesis hash, and PLT tokens'],
                  ['POST /api/v1/chain/prepare-tx', 'Build real @concordium/web-sdk v12 RegisterData or UpdateContract tx'],
                  ['POST /api/v1/x402/checkout', 'Execute pre-ZK domain guard, policy check, and safe-deposit lock'],
                  ['POST /api/v1/x402/consent/:orderId/approve', 'Co-sign paused high-value order with €0.00 user gas'],
                  ['POST /api/v1/escrow/:orderId/reveal', 'Verify SHA-256 payload preimage and release locked funds'],
                  ['POST /api/v1/compliance/export', 'Export Ed25519-signed EU AI Act Article 12 JSON & PDF dossier'],
                ].map(([ep, desc]) => (
                  <TableRow key={ep}>
                    <TableCell className="font-mono-tabular font-medium text-foreground">{ep}</TableCell>
                    <TableCell className="text-muted-foreground">{desc}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}

        {(section === 'validator' || section === 'quickstart') && (
          <Card>
            <CardHeader>
              <CardTitle>Interactive .well-known Domain Manifest Validator</CardTitle>
              <CardDescription>
                Test real Ed25519 origin verification against verified merchants or lookalike phishing twins.
              </CardDescription>
            </CardHeader>
            <CardPanel className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {['bloomberg-feed.io', 'acme-data.io', 'anthropic-compute.eu', 'acme-data-verify.io'].map((preset) => (
                  <Button
                    key={preset}
                    variant="outline"
                    size="sm"
                    onClick={() => void runValidation(preset)}
                    className="font-mono-tabular"
                  >
                    {preset}
                  </Button>
                ))}
              </div>
              <div className="flex gap-2">
                <Input
                  aria-label="Merchant domain to validate"
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  placeholder="Enter merchant hostname..."
                  className="font-mono-tabular"
                />
                <Button
                  variant="outline"
                  onClick={() => setShowCustomManifest((open) => !open)}
                >
                  {showCustomManifest ? 'Hide JSON' : 'Paste JSON'}
                </Button>
                <Button loading={validating} onClick={() => void runValidation()}>
                  Validate Origin
                </Button>
              </div>
              {showCustomManifest && (
                <Field>
                  <FieldLabel htmlFor="custom-manifest-json">
                    Custom concordium-domain.json Payload (Optional)
                  </FieldLabel>
                  <textarea
                    id="custom-manifest-json"
                    rows={5}
                    value={customManifestJson}
                    onChange={(e) => setCustomManifestJson(e.target.value)}
                    placeholder='{"schemaVersion":1,"domain":"example.eu","badgeId":"12802:0:104","expiresAt":"2027-06-01T00:00:00.000Z","publicKeyHex":"...","signatureHex":"..."}'
                    className="w-full rounded-[2px] border border-input bg-background px-3 py-2 font-mono-tabular text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </Field>
              )}

              {validation && (
                <div className="space-y-3 rounded-[2px] border border-border bg-secondary/50 p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-2 font-semibold text-foreground">
                      {validation.valid ? (
                        <ShieldCheck className="h-4 w-4 text-success-foreground" aria-hidden="true" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-critical-fg" aria-hidden="true" />
                      )}
                      {validation.domain} · {validation.code}
                    </span>
                    <Badge variant={validation.valid ? 'success' : 'destructive'} className="font-mono-tabular">
                      {validation.latencyMs}ms
                    </Badge>
                  </div>
                  <div className="space-y-1.5">
                    {validation.checks.map((chk) => (
                      <div key={chk.id} className="flex items-start justify-between gap-4 border-t border-border pt-1.5">
                        <span className="font-medium text-foreground">{chk.label}</span>
                        <span className={chk.passed ? 'text-success-foreground font-mono-tabular' : 'text-critical-fg font-mono-tabular'}>
                          {chk.passed ? 'PASS' : 'FAIL'} · {chk.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardPanel>
          </Card>
        )}
      </div>
    </div>
  );
}

function SupportDeskPage() {
  const queryClient = useQueryClient();
  const casesQuery = useQuery({
    queryKey: ['public', 'support-cases'],
    queryFn: () => api.supportCases(),
  });

  const [severity, setSeverity] = useState<'P1' | 'P2' | 'P3' | 'P4'>('P3');
  const [subject, setSubject] = useState('');
  const [requesterEmail, setRequesterEmail] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState<string | null>(null);

  async function handleCreateCase(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.createSupportCase({
        severity,
        category: 'Domain Verification',
        subject,
        description,
        requesterEmail,
      });
      if (res.ok && res.data.supportCase) {
        setCreatedId(res.data.supportCase.caseId);
        setSubject('');
        setDescription('');
        void queryClient.invalidateQueries({ queryKey: ['public', 'support-cases'] });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1240px] space-y-12 px-4 py-14 sm:px-8">
      <div className="max-w-2xl space-y-2">
        <div className="font-mono-tabular text-xs uppercase tracking-wider text-muted-foreground">
          Institutional Support & Runbooks
        </div>
        <h1 className="font-serif-editorial text-4xl text-foreground">
          Clear answers for operators, engineers, and auditors.
        </h1>
        <p className="text-sm text-muted-foreground">
          Plain-English resolution guides for common clearing status codes plus direct SLA case escalation.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {[
          {
            code: 'HTTP 402 HUMAN_CONSENT_REQUIRED',
            meaning: 'An agent tried to spend more than its automatic Euro limit.',
            fix: 'Open the Approvals Inbox in the console, review the verified seller domain, and click Co-Sign (€0.00 gas).',
          },
          {
            code: 'HTTP 403 DOMAIN_IDENTITY_MISMATCH',
            meaning: 'The website hostname did not match the seller signed .well-known manifest.',
            fix: 'Do not override. Clearance blocked a misconfigured or spoofed domain before any funds moved.',
          },
          {
            code: 'HTTP 422 ESCROW_PREIMAGE_MISMATCH',
            meaning: 'The seller delivered an incomplete or altered JSON payload.',
            fix: 'Your funds remain safe in the vault. Claim a 100% refund once the SLA timer expires.',
          },
        ].map((rb) => (
          <Card key={rb.code}>
            <CardHeader>
              <CardTitle className="font-mono-tabular text-xs">{rb.code}</CardTitle>
            </CardHeader>
            <CardPanel className="space-y-2 text-xs">
              <p className="font-medium text-foreground">{rb.meaning}</p>
              <p className="text-muted-foreground">{rb.fix}</p>
            </CardPanel>
          </Card>
        ))}
      </div>

      <div className="grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <Card>
            <CardHeader>
              <CardTitle>Open Institutional SLA Support Case</CardTitle>
              <CardDescription>P1 Critical: 15m response · P2 High: 30m · P3 Normal: 2h</CardDescription>
            </CardHeader>
            <CardPanel>
              <form onSubmit={handleCreateCase} className="space-y-4">
                {createdId && (
                  <Alert variant="success">
                    <AlertTitle className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Support Case {createdId} Logged
                    </AlertTitle>
                    <AlertDescription>Assigned to on-call clearing engineering.</AlertDescription>
                  </Alert>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>Severity</FieldLabel>
                    <Select
                      ariaLabel="Support case severity"
                      value={severity}
                      onValueChange={setSeverity}
                      className="h-9 w-full"
                      items={[
                        { value: 'P1', label: 'P1 · Critical Freeze (15m SLA)' },
                        { value: 'P2', label: 'P2 · High Settlement (30m SLA)' },
                        { value: 'P3', label: 'P3 · Normal Technical (2h SLA)' },
                        { value: 'P4', label: 'P4 · Guidance / Audit (8h SLA)' },
                      ]}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="sup-email">Operator Email</FieldLabel>
                    <Input
                      id="sup-email"
                      type="email"
                      required
                      value={requesterEmail}
                      onChange={(e) => setRequesterEmail(e.target.value)}
                      placeholder="ops@firm.eu"
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="sup-subject">Subject</FieldLabel>
                  <Input
                    id="sup-subject"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Manifest key rotation or escrow order inquiry"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="sup-desc">Technical Details / Order ID</FieldLabel>
                  <Input
                    id="sup-desc"
                    required
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Include order ID, domain, or Concordium tx hash..."
                  />
                </Field>
                <Button type="submit" loading={busy}>
                  Submit SLA Case
                </Button>
              </form>
            </CardPanel>
          </Card>
        </div>

        <div className="lg:col-span-6">
          <Card>
            <CardHeader>
              <CardTitle>Recent Workspace Support Cases</CardTitle>
              <CardDescription>Live case queue for your organization</CardDescription>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Case</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Subject</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(casesQuery.data?.cases ?? []).map((c) => (
                  <TableRow key={c.caseId}>
                    <TableCell className="font-mono-tabular font-medium">{c.caseId}</TableCell>
                    <TableCell>
                      <Badge variant={c.severity === 'P1' ? 'destructive' : 'outline'}>{c.severity}</Badge>
                    </TableCell>
                    <TableCell>{c.subject}</TableCell>
                    <TableCell>
                      <Badge variant={c.status === 'Resolved' ? 'success' : 'warning'}>{c.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </div>
      </div>
    </div>
  );
}
