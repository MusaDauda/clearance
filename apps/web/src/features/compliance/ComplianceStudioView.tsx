import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileJson,
  Scale,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { api, type AuditEventItem } from '@/lib/api';
import { shortHash } from '@/lib/utils';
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
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const CATEGORIES = ['ALL', 'ONBOARDING', 'DELEGATION', 'DOMAIN', 'CONSENT', 'ESCROW', 'REPUTATION', 'RED_TEAM', 'KILL_SWITCH'] as const;

export function ComplianceStudioView({
  principalAccount,
  events,
  category,
  onChangeCategory,
  zkReceiptCount,
}: {
  principalAccount: string;
  events: AuditEventItem[];
  category: string;
  onChangeCategory: (next: string) => void;
  zkReceiptCount: number;
}) {
  const [busy, setBusy] = useState<'export' | 'verify' | 'tamper' | null>(null);
  const [exportedBundle, setExportedBundle] = useState<Record<string, unknown> | null>(null);
  const [verifyNotice, setVerifyNotice] = useState<{
    variant: 'success' | 'error';
    title: string;
    detail: string;
  } | null>(null);
  const [guardianOpen, setGuardianOpen] = useState(false);

  async function handleExportJson() {
    if (!principalAccount) return;
    setBusy('export');
    setVerifyNotice(null);
    try {
      const res = await api.exportDossier(principalAccount);
      if (res.ok) {
        setExportedBundle(res.data.bundle);
        const blob = new Blob([JSON.stringify(res.data.bundle, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `clearance-article12-dossier.json`;
        a.click();
        URL.revokeObjectURL(url);
        setVerifyNotice({
          variant: 'success',
          title: 'Signed Article 12 JSON dossier exported',
          detail: `Ed25519 + RFC 8785 canonical bundle ready for offline verification (PDF size: ${res.data.pdfByteLength.toLocaleString()} bytes).`,
        });
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleVerify(tamper: boolean) {
    setBusy(tamper ? 'tamper' : 'verify');
    try {
      let target = exportedBundle;
      if (!target && principalAccount) {
        const fresh = await api.exportDossier(principalAccount);
        if (fresh.ok) {
          target = fresh.data.bundle;
          setExportedBundle(target);
        }
      }
      if (!target) return;

      const innerDossier =
        typeof target.dossier === 'object' && target.dossier !== null
          ? (target.dossier as Record<string, unknown>)
          : {};
      const payload = tamper
        ? { ...target, dossier: { ...innerDossier, generatedAtIso: '2099-01-01T00:00:00.000Z' } }
        : target;
      const res = await api.verifyDossier(payload);
      if (res.data.valid) {
        setVerifyNotice({
          variant: 'success',
          title: 'Ed25519 signature & SHA-256 hash verified',
          detail: `Recomputed digest ${shortHash(res.data.recomputedSha256Hex, 16, 12)} matches signed header.`,
        });
      } else {
        setVerifyNotice({
          variant: 'error',
          title: 'Tampering detected — signature mismatch',
          detail: res.data.reason ?? `Recomputed digest ${shortHash(res.data.recomputedSha256Hex, 16, 12)} failed verification.`,
        });
      }
    } finally {
      setBusy(null);
    }
  }

  const pdfHref = `/api/v1/compliance/export.pdf${
    principalAccount ? `?principal=${encodeURIComponent(principalAccount)}` : ''
  }`;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>EU AI Act Article 12 Regulator Dossier</CardTitle>
                <CardDescription>
                  Canonical RFC 8785 JSON and PDF evidence packets signed with Ed25519. Zero raw PII leaves Concordium identity credentials.
                </CardDescription>
              </div>
              <Badge variant="success" className="font-mono-tabular">
                {zkReceiptCount} Zero-PII ZK Receipt{zkReceiptCount === 1 ? '' : 's'}
              </Badge>
            </div>
          </CardHeader>
          <CardPanel className="flex flex-wrap items-center gap-2">
            <Button size="sm" loading={busy === 'export'} onClick={() => void handleExportJson()}>
              <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
              Export Signed JSON
            </Button>
            <a
              href={pdfHref}
              download="clearance-article12-dossier.pdf"
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download PDF
            </a>
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'verify'}
              onClick={() => void handleVerify(false)}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Verify Signature
            </Button>
            <Button
              size="sm"
              variant="destructive-outline"
              loading={busy === 'tamper'}
              onClick={() => void handleVerify(true)}
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              Test Tamper Detection
            </Button>
          </CardPanel>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-ring" aria-hidden="true" />
              Regulatory Thresholds
            </CardTitle>
            <CardDescription>
              UK Online Safety Act penalty exposure up to{' '}
              <strong className="text-foreground">
                £18 million or 10% of qualifying worldwide revenue
              </strong>
              .
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <Dialog open={guardianOpen} onOpenChange={setGuardianOpen}>
              <DialogTrigger render={<Button variant="outline" size="sm" className="w-full" />}>
                Privacy Guardian Escalation Packet
              </DialogTrigger>
              <DialogPopup>
                <DialogHeader>
                  <DialogTitle>Privacy Guardian Judicial Escalation Packet</DialogTitle>
                  <DialogDescription>
                    Concordium Anonymity Revokers never decrypt credentials without dual-jurisdiction legal compulsion.
                  </DialogDescription>
                </DialogHeader>
                <DialogPanel className="space-y-3 text-xs">
                  <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-foreground">Quorum Threshold</span>
                      <Badge variant="info" className="font-mono-tabular">
                        2-of-3 Independent Law Firms
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-foreground">Court Mandate</span>
                      <span className="font-mono-tabular text-muted-foreground">
                        2-Jurisdiction Signed Order
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-foreground">Raw PII in Clearance DB</span>
                      <span className="font-mono-tabular text-emerald-500">
                        FALSE (CHECK constraint)
                      </span>
                    </div>
                  </div>
                  <p className="leading-relaxed text-muted-foreground">
                    This packet packages only public credential registration IDs, finalized Concordium block hashes, and the Ed25519-signed Article 12 timeline for submission to authorized Anonymity Revokers.
                  </p>
                </DialogPanel>
                <DialogFooter>
                  <DialogClose render={<Button variant="ghost" size="sm" />}>Cancel</DialogClose>
                  <Button
                    size="sm"
                    onClick={() => {
                      setGuardianOpen(false);
                      void handleExportJson();
                    }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Generate Evidence Bundle
                  </Button>
                </DialogFooter>
              </DialogPopup>
            </Dialog>
          </CardPanel>
        </Card>
      </div>

      {verifyNotice && (
        <Alert variant={verifyNotice.variant}>
          <AlertTitle>{verifyNotice.title}</AlertTitle>
          <AlertDescription className="font-mono-tabular">{verifyNotice.detail}</AlertDescription>
        </Alert>
      )}

      <Frame>
        <FramePanel>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Immutable Audit Timeline</h2>
              <p className="text-[11px] text-muted-foreground">
                Every delegation, checkout, kill-switch epoch bump, and blocked attack recorded with principal isolation.
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => onChangeCategory(cat)}
                  className={`cursor-pointer rounded-md border px-2 py-1 font-mono-tabular text-[10px] font-medium transition-colors ${
                    category === cat
                      ? 'border-ring bg-accent text-foreground'
                      : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Event ID</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Summary</TableHead>
                <TableHead>Tx Hash</TableHead>
                <TableHead>Timestamp</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((evt) => (
                <TableRow key={evt.eventId}>
                  <TableCell className="font-mono-tabular text-[11px]">{evt.eventId}</TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        evt.category === 'KILL_SWITCH' || evt.category === 'RED_TEAM'
                          ? 'destructive'
                          : evt.category === 'ESCROW'
                            ? 'success'
                            : 'outline'
                      }
                      className="font-mono-tabular text-[10px]"
                    >
                      {evt.category}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-foreground">{evt.summary}</TableCell>
                  <TableCell className="font-mono-tabular text-[11px] text-muted-foreground">
                    {evt.txHash ? shortHash(evt.txHash, 8, 6) : '—'}
                  </TableCell>
                  <TableCell className="font-mono-tabular text-[11px] text-muted-foreground whitespace-nowrap">
                    {new Date(evt.createdAtIso).toLocaleTimeString()}
                  </TableCell>
                </TableRow>
              ))}
              {events.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-xs text-muted-foreground">
                    No audit events in category {category}.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </FramePanel>
      </Frame>
    </div>
  );
}
