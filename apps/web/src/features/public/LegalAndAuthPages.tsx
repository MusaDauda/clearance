import { useState } from 'react';
import { CheckCircle2, Fingerprint, KeyRound, ShieldCheck, Wallet } from 'lucide-react';
import type { PublicRoutePath, RoutePath } from '@/lib/api';
import { connectBrowserWallet, hasBrowserWalletExtension } from '@/lib/wallet';
import { shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Field, FieldLabel, Input } from '@/components/ui/field';

const LEGAL_DOCS: Record<
  string,
  {
    title: string;
    effectiveDate: string;
    plainSummary: string;
    clauses: Array<{ heading: string; text: string }>;
  }
> = {
  '/legal/terms': {
    title: 'Master Clearing Services Terms & Conditions',
    effectiveDate: 'Effective December 1, 2026',
    plainSummary:
      'You retain full non-custodial ownership of your Concordium Principal account. Clearance enforces your configured spend limits and commit-reveal escrow rules deterministically.',
    clauses: [
      {
        heading: '1. Scope of Institutional Clearing Services',
        text: 'Clearance provides pre-transaction origin verification, standing Web3ID eligibility verification, Protocol 10 gas sponsorship, and commit-reveal smart contract escrow routing on Concordium.',
      },
      {
        heading: '2. Principal Authority & Sub-Agent Delegation',
        text: 'Customer authorizes delegated EVM and Solana sub-agent keys solely up to the on-chain per-transaction and daily spending caps anchored under Customer ISO 17442 Corporate LEI.',
      },
      {
        heading: '3. Deterministic Settlement & Timeout Refunds',
        text: 'Funds locked in clearance_escrow release to a counterparty only upon valid SHA-256 preimage reveal prior to the configured SLA deadline, after which 100% refund rights vest in Customer.',
      },
    ],
  },
  '/legal/privacy': {
    title: 'Zero-PII Privacy Policy & Privacy Guardians Notice',
    effectiveDate: 'Effective December 1, 2026',
    plainSummary:
      'Clearance never stores names, birthdates, or national ID numbers. Age and jurisdiction checks use zero-knowledge proofs, and Sybil nullifiers wipe memory buffers immediately.',
    clauses: [
      {
        heading: '1. Zero Raw Personal Data Retention',
        text: 'Eligibility checks verify cryptographic Web3ID predicates (such as 18+ age and permitted residence country set) without transmitting or persisting underlying personal identity attributes.',
      },
      {
        heading: '2. Zeroized Sybil Nullifiers',
        text: 'When generating a one-human-one-review attestation, transient document identifiers are hashed with a domain-separated HMAC key and immediately overwritten in memory using Buffer.fill(0).',
      },
      {
        heading: '3. Judicial Anonymity Revocation Quorum',
        text: 'Protocol-level identity disclosure on Concordium is never accessible via self-serve API and requires a formal court order approved by a 2-of-3 independent Privacy Guardian quorum.',
      },
    ],
  },
  '/legal/dpa': {
    title: 'Data Processing Addendum (GDPR Article 28)',
    effectiveDate: 'Effective December 1, 2026',
    plainSummary:
      'Covers corporate operator emails, SAML SSO metadata, and optional Frankfurt PostgreSQL audit mirrors.',
    clauses: [
      {
        heading: '1. Categories of Processed Metadata',
        text: 'Processing is strictly limited to corporate Legal Entity Identifiers (LEI), public cryptographic keys, business operator contact emails, and RFC 8785 canonical clearing logs.',
      },
      {
        heading: '2. European Economic Area Residency',
        text: 'Primary clearing gateways and PostgreSQL Row-Level Security mirrors operate in Frankfurt (eu-central-1) and Stockholm (eu-north-1) under TLS 1.3 and AES-256 encryption at rest.',
      },
    ],
  },
  '/legal/compliance': {
    title: 'EU AI Act Article 12 & UK Online Safety Act Disclosure',
    effectiveDate: 'Effective December 1, 2026',
    plainSummary:
      'Maps every Clearance technical control directly to statutory record-keeping, human oversight, and age-assurance duties.',
    clauses: [
      {
        heading: '1. EU AI Act Article 12 Automatic Record-Keeping',
        text: 'Every delegation, spend-cap update, HTTP 402 human principal co-signature, and O(1) emergency swarm freeze emits a chained, Ed25519-signed forensic record.',
      },
      {
        heading: '2. UK Online Safety Act Age Assurance',
        text: 'Standing session receipts enforce cryptographic 18+ age verification pinned to recent Concordium blocks before regulated digital content or data feeds can be purchased.',
      },
    ],
  },
  '/legal/sla': {
    title: '99.99% Clearing Availability & Gas Sponsor SLA',
    effectiveDate: 'Effective December 1, 2026',
    plainSummary:
      'Guaranteed dual-path failover from hosted MCP registries to direct gRPC TLS Concordium nodes in under 1,500ms.',
    clauses: [
      {
        heading: '1. Availability Commitment',
        text: 'Clearance commits to 99.99% monthly uptime across the x402 verification gateway, Protocol 10 sponsor co-signer, and SlaWatcher timeout refund service.',
      },
      {
        heading: '2. Circuit-Breaker Failover Guarantee',
        text: 'If primary badge indexing experiences rate-limiting or latency above 1,500ms, resolution fails over automatically to direct Concordium gRPC TLS nodes.',
      },
    ],
  },
  '/legal/aup': {
    title: 'Autonomous Agent Acceptable Use Policy',
    effectiveDate: 'Effective December 1, 2026',
    plainSummary:
      'Prohibits sanctioned-entity transacting, domain spoofing, and Sybil review manipulation.',
    clauses: [
      {
        heading: '1. Prohibited Counterparty & Origin Spoofing',
        text: 'Deploying cloned CIS-8004 agent cards on unauthorized domains or attempting to bypass /.well-known/concordium-domain.json origin checks results in immediate badge quarantine.',
      },
      {
        heading: '2. Automated Rate & Gas Quotas',
        text: 'Agents must respect Protocol 10 sponsor expiry windows (<= 60 seconds) and per-principal hourly transaction quotas.',
      },
    ],
  },
};

export function LegalAndAuthPages({
  route,
  onNavigate,
}: {
  route: PublicRoutePath;
  onNavigate: (next: RoutePath) => void;
}) {
  if (route === '/signin') {
    return <SignInPage onNavigate={onNavigate} />;
  }

  const doc = LEGAL_DOCS[route] ?? LEGAL_DOCS['/legal/terms']!;
  const navItems: ReadonlyArray<{ label: string; path: PublicRoutePath }> = [
    { label: 'Terms of Service', path: '/legal/terms' },
    { label: 'Zero-PII Privacy', path: '/legal/privacy' },
    { label: 'Data Processing (DPA)', path: '/legal/dpa' },
    { label: 'EU AI Act & UK OSA', path: '/legal/compliance' },
    { label: '99.99% Clearing SLA', path: '/legal/sla' },
    { label: 'Acceptable Use Policy', path: '/legal/aup' },
  ];

  return (
    <div className="mx-auto max-w-[1140px] grid gap-8 px-4 py-14 sm:px-8 lg:grid-cols-12">
      <aside className="space-y-1.5 lg:col-span-3">
        <div className="px-2 pb-1 font-mono-tabular text-[11px] uppercase tracking-wider text-muted-foreground">
          Legal & Regulatory
        </div>
        {navItems.map((item) => (
          <button
            key={item.path}
            type="button"
            onClick={() => onNavigate(item.path)}
            className={`flex w-full cursor-pointer items-center rounded-[2px] border px-3 py-2 text-left text-xs font-medium ${
              route === item.path
                ? 'border-border-strong bg-secondary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {item.label}
          </button>
        ))}
      </aside>

      <article className="space-y-6 lg:col-span-9">
        <div className="space-y-2 border-b border-border pb-5">
          <div className="font-mono-tabular text-xs text-muted-foreground">{doc.effectiveDate}</div>
          <h1 className="font-serif-editorial text-3xl text-foreground sm:text-4xl">{doc.title}</h1>
        </div>

        <Alert variant="info">
          <AlertTitle>Plain-English Summary</AlertTitle>
          <AlertDescription>{doc.plainSummary}</AlertDescription>
        </Alert>

        <div className="space-y-5">
          {doc.clauses.map((c) => (
            <Card key={c.heading}>
              <CardHeader>
                <CardTitle>{c.heading}</CardTitle>
              </CardHeader>
              <CardPanel className="text-xs leading-relaxed text-muted-foreground">
                {c.text}
              </CardPanel>
            </Card>
          ))}
        </div>
      </article>
    </div>
  );
}

function SignInPage({ onNavigate }: { onNavigate: (next: RoutePath) => void }) {
  const [ssoDomain, setSsoDomain] = useState('acme-capital.example');
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletNotice, setWalletNotice] = useState<string | null>(null);
  const hasExt = hasBrowserWalletExtension();

  async function handleWalletSignIn() {
    setWalletBusy(true);
    try {
      const res = await connectBrowserWallet();
      if (res.connected && res.accountAddress) {
        setWalletNotice(`Connected Concordium account ${shortHash(res.accountAddress, 10, 8)}`);
        onNavigate('/overview');
      } else {
        setWalletNotice(
          'Concordium Browser Wallet extension not detected in this browser. Opening console with pre-configured Testnet Principal signer.',
        );
        window.setTimeout(() => onNavigate('/overview'), 900);
      }
    } finally {
      setWalletBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[520px] space-y-6 px-4 py-16 sm:px-8">
      <div className="space-y-2 text-center">
        <Badge variant="outline">Principal Authentication</Badge>
        <h1 className="font-serif-editorial text-3xl text-foreground">Sign in to Clearance</h1>
        <p className="text-xs text-muted-foreground">
          Authenticate with your Concordium Browser Wallet, hardware passkey, or enterprise SAML 2.0 identity provider.
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>1. Concordium Wallet (Recommended)</CardTitle>
            <Badge variant={hasExt ? 'success' : 'secondary'}>
              {hasExt ? 'Extension Detected' : 'Browser Extension'}
            </Badge>
          </div>
          <CardDescription>
            Sign real Protocol 10 transactions and co-sign HTTP 402 escalations directly from your hardware-backed Concordium account.
          </CardDescription>
        </CardHeader>
        <CardPanel className="space-y-3">
          <Button className="w-full" size="lg" loading={walletBusy} onClick={handleWalletSignIn}>
            <Wallet className="h-4 w-4" aria-hidden="true" />
            Connect Concordium Browser Wallet
          </Button>
          {walletNotice && (
            <Alert variant="info">
              <AlertTitle className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Session Handoff
              </AlertTitle>
              <AlertDescription>{walletNotice}</AlertDescription>
            </Alert>
          )}
        </CardPanel>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. Enterprise SAML 2.0 & Hardware Passkey</CardTitle>
          <CardDescription>Okta, Entra ID, or YubiKey FIDO2 WebAuthn</CardDescription>
        </CardHeader>
        <CardPanel className="space-y-4">
          <Field>
            <FieldLabel htmlFor="sso-domain">Corporate Workspace Domain</FieldLabel>
            <Input
              id="sso-domain"
              value={ssoDomain}
              onChange={(e) => setSsoDomain(e.target.value)}
              placeholder="company.eu"
            />
          </Field>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button variant="outline" onClick={() => onNavigate('/overview')}>
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              Continue with SAML SSO
            </Button>
            <Button variant="outline" onClick={() => onNavigate('/overview')}>
              <Fingerprint className="h-3.5 w-3.5" aria-hidden="true" />
              Verify Passkey / YubiKey
            </Button>
          </div>
          <div className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-success-foreground" aria-hidden="true" />
              New legal entity?
            </span>
            <button
              type="button"
              onClick={() => onNavigate('/onboarding')}
              className="cursor-pointer font-medium text-foreground underline"
            >
              Start ISO 17442 LEI Onboarding
            </button>
          </div>
        </CardPanel>
      </Card>
    </div>
  );
}
