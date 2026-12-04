import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, RefreshCw } from 'lucide-react';
import { api, type SubAgentItem } from '@/lib/api';
import { cn, shortHash } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Alert, AlertDescription, AlertTitle, SegmentedControl } from '@/components/ui/feedback';
import { Field, FieldDescription, FieldLabel, Input } from '@/components/ui/field';

type ChainOption = 'evm-secp256k1' | 'solana-ed25519';

interface Cis8Preview {
  domainTag: string;
  canonicalMessageHex: string;
  byteLength: number;
  cis8ContractUri: string;
}

const CHAIN_ITEMS: ReadonlyArray<{ value: ChainOption; label: string }> = [
  { value: 'evm-secp256k1', label: 'Base (eip155:8453)' },
  { value: 'solana-ed25519', label: 'Solana (solana:devnet)' },
];

function generateDeterministicKeyHex(chain: ChainOption, seedLabel: string, nonce: number): string {
  const input = `${chain}:${seedLabel}:${nonce}:clearance-cis8`;
  let state = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    state ^= input.charCodeAt(i);
    state = Math.imul(state, 0x01000193) >>> 0;
  }

  const bodyHexChars = 64;
  let body = '';
  for (let i = 0; i < bodyHexChars / 8; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state = (state + Math.imul(i + 1, 0x9e3779b9)) >>> 0;
    body += state.toString(16).padStart(8, '0');
  }

  return chain === 'evm-secp256k1' ? `02${body}` : body;
}

export function DelegateAgentDialog({
  open,
  onOpenChange,
  principalAccount,
  defaultPerTxMinor = 50_000_000,
  defaultDailyMinor = 200_000_000,
  onChanged,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  principalAccount: string;
  defaultPerTxMinor?: number;
  defaultDailyMinor?: number;
  onChanged: () => void;
  onCreated?: (agent: SubAgentItem, txHash?: string) => void;
}) {
  const [chainType, setChainType] = useState<ChainOption>('evm-secp256k1');
  const [handle, setHandle] = useState('sub-agent-base-03');
  const [label, setLabel] = useState('Base Market Data Buyer');
  const [keyNonce, setKeyNonce] = useState(1);
  const [publicKeyHex, setPublicKeyHex] = useState(() =>
    generateDeterministicKeyHex('evm-secp256k1', 'sub-agent-base-03', 1),
  );
  const [perTxEur, setPerTxEur] = useState(() =>
    Math.max(1, Math.round(defaultPerTxMinor / 1_000_000)),
  );
  const [dailyEur, setDailyEur] = useState(() =>
    Math.max(1, Math.round(defaultDailyMinor / 1_000_000)),
  );

  const [preview, setPreview] = useState<Cis8Preview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [copiedHex, setCopiedHex] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);

  const chainNamespace = chainType === 'solana-ed25519' ? 'solana:devnet' : 'eip155:8453';
  const keyType = chainType === 'solana-ed25519' ? 'ed25519' : 'secp256k1-compressed';
  const expectedLength = chainType === 'solana-ed25519' ? 64 : 66;
  const cleanHandle = handle.replace(/^@/, '').trim();
  const cleanKey = publicKeyHex.replace(/^0x/i, '').trim().toLowerCase();
  const isKeyValid =
    chainType === 'solana-ed25519'
      ? /^[0-9a-f]{64}$/.test(cleanKey)
      : /^(02|03)[0-9a-f]{64}$/.test(cleanKey);
  const capsValid =
    Number.isFinite(perTxEur) &&
    Number.isFinite(dailyEur) &&
    perTxEur > 0 &&
    dailyEur >= perTxEur;
  const canSubmit = Boolean(principalAccount && cleanHandle && isKeyValid && capsValid && !busy);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPerTxEur(Math.max(1, Math.round(defaultPerTxMinor / 1_000_000)));
    setDailyEur(Math.max(1, Math.round(defaultDailyMinor / 1_000_000)));
  }, [open, defaultPerTxMinor, defaultDailyMinor]);

  useEffect(() => {
    if (!open || !isKeyValid) {
      setPreview(null);
      setPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      void api
        .previewCis8Payload({
          principalAccount: principalAccount || undefined,
          chainNamespace,
          keyType,
          publicKeyHex: cleanKey,
        })
        .then((res) => {
          if (cancelled) return;
          if (res.ok) {
            setPreview(res.data);
          } else {
            setPreview(null);
          }
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, principalAccount, chainNamespace, keyType, cleanKey, isKeyValid]);

  function handleChainChange(next: ChainOption) {
    setChainType(next);
    setError(null);
    const nextHandle =
      next === 'solana-ed25519'
        ? handle.replace('base', 'sol')
        : handle.replace('sol', 'base');
    setHandle(nextHandle);
    setLabel(
      next === 'solana-ed25519' ? 'Solana Telemetry Collector' : 'Base Market Data Buyer',
    );
    const nextNonce = keyNonce + 1;
    setKeyNonce(nextNonce);
    setPublicKeyHex(generateDeterministicKeyHex(next, nextHandle, nextNonce));
  }

  function handleGenerateKey() {
    const nextNonce = keyNonce + 1;
    setKeyNonce(nextNonce);
    setError(null);
    setPublicKeyHex(generateDeterministicKeyHex(chainType, cleanHandle || 'agent', nextNonce));
  }

  async function handleCopyHex() {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview.canonicalMessageHex);
      setCopiedHex(true);
      window.setTimeout(() => setCopiedHex(false), 1600);
    } catch {
      setCopiedHex(false);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!principalAccount) return;

    if (!cleanHandle) {
      setError({ title: 'Handle required', detail: 'Provide a unique sub-agent handle slug.' });
      return;
    }
    if (!isKeyValid) {
      setError({
        title: 'Invalid external public key',
        detail:
          chainType === 'solana-ed25519'
            ? 'Solana ed25519 keys must be 64 lowercase hexadecimal characters.'
            : 'Base compressed secp256k1 keys must be 66 hexadecimal characters starting with 02 or 03.',
      });
      return;
    }
    if (!capsValid) {
      setError({
        title: 'Invalid spending limits',
        detail: 'Daily cap must be greater than or equal to the per-transaction cap (both > €0).',
      });
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await api.createSubAgent({
        principalAccount,
        handle: cleanHandle,
        label: label.trim() || undefined,
        chainType,
        chainNamespace,
        publicKeyHex: cleanKey,
        perTxCapMinor: Math.round(perTxEur * 1_000_000),
        dailyCapMinor: Math.round(dailyEur * 1_000_000),
      });

      if (res.ok && res.data.agent) {
        const nextNonce = keyNonce + 1;
        const nextSlug = `sub-agent-${chainType === 'solana-ed25519' ? 'sol' : 'base'}-${String(nextNonce + 2).padStart(2, '0')}`;
        setKeyNonce(nextNonce);
        setHandle(nextSlug);
        setPublicKeyHex(generateDeterministicKeyHex(chainType, nextSlug, nextNonce));
        onOpenChange(false);
        onCreated?.(res.data.agent, res.data.txHash);
        onChanged();
      } else {
        const code = res.data.code ?? `HTTP_${res.status}`;
        const detail =
          res.status === 409 && code === 'EXTERNAL_KEY_ALREADY_BOUND'
            ? (res.data.message ??
              'This public key is already anchored under another Concordium Principal.')
            : (res.data.message ?? `Registration rejected with status ${res.status}.`);
        setError({
          title: `${code} (HTTP ${res.status})`,
          detail,
        });
      }
    } catch {
      setError({
        title: 'Network error',
        detail: 'Could not reach the Clearance API to register the sub-agent.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono-tabular">
              CIS-8 Delegation
            </Badge>
            <Badge variant="success" className="font-mono-tabular">
              €0.00 Gas
            </Badge>
          </div>
          <DialogTitle className="mt-1">Delegate Cross-Chain Sub-Agent</DialogTitle>
          <DialogDescription>
            Bind an external Base or Solana public key under this Principal&apos;s CIS-8004 badge and enforce per-transaction and 24-hour spending caps.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form id="delegate-agent-form" onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <Alert variant="error">
                <AlertTitle>{error.title}</AlertTitle>
                <AlertDescription>{error.detail}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-foreground">Target Chain &amp; Curve</span>
              <div>
                <SegmentedControl
                  items={CHAIN_ITEMS}
                  value={chainType}
                  onValueChange={handleChainChange}
                  ariaLabel="Target chain namespace"
                />
              </div>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="delegate-handle">Sub-Agent Handle</FieldLabel>
                <div className="relative">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-2 font-mono-tabular text-sm text-muted-foreground"
                  >
                    @
                  </span>
                  <Input
                    id="delegate-handle"
                    value={handle.replace(/^@/, '')}
                    onChange={(e) =>
                      setHandle(e.target.value.replace(/^@/, '').replace(/[^a-zA-Z0-9_-]/g, ''))
                    }
                    className="pl-7 font-mono-tabular text-xs"
                    placeholder="sub-agent-base-03"
                  />
                </div>
              </Field>

              <Field>
                <FieldLabel htmlFor="delegate-label">Operator Label</FieldLabel>
                <Input
                  id="delegate-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className="text-xs"
                  placeholder="Base Market Data Buyer"
                />
              </Field>
            </div>

            <Field>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <FieldLabel htmlFor="delegate-pubkey">
                  Public Key Hex ({keyType})
                </FieldLabel>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleGenerateKey}
                  className="h-7 px-2.5 text-[11px]"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Generate Key
                </Button>
              </div>
              <Input
                id="delegate-pubkey"
                value={publicKeyHex}
                onChange={(e) => setPublicKeyHex(e.target.value.trim())}
                className="font-mono-tabular text-xs"
                placeholder={
                  chainType === 'solana-ed25519'
                    ? '64 hex chars (ed25519)'
                    : '02... (66 hex chars compressed secp256k1)'
                }
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <FieldDescription>
                  {chainType === 'solana-ed25519'
                    ? 'Requires 64 hexadecimal characters (32-byte Ed25519 key).'
                    : 'Requires 66 hexadecimal characters starting with 02 or 03.'}
                </FieldDescription>
                <span
                  className={cn(
                    'font-mono-tabular font-medium',
                    isKeyValid
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-800 dark:text-amber-300',
                  )}
                >
                  {cleanKey.length} / {expectedLength}
                </span>
              </div>
            </Field>

            <div className="rounded-lg border border-border bg-muted/25 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <KeyRound className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  CIS-8 Canonical Payload Preview
                </span>
                {preview && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleCopyHex()}
                    className="h-6 px-2 text-[11px]"
                  >
                    {copiedHex ? (
                      <>
                        <Check className="h-3 w-3" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        Copy hex
                      </>
                    )}
                  </Button>
                )}
              </div>

              {!isKeyValid ? (
                <p className="text-[11px] text-muted-foreground">
                  Enter or generate a valid {expectedLength}-character public key to compute the signed CIS-8 binding message.
                </p>
              ) : previewLoading && !preview ? (
                <p className="font-mono-tabular text-[11px] text-muted-foreground">
                  Computing canonical CIS-8 payload…
                </p>
              ) : preview ? (
                <dl className="space-y-1.5 font-mono-tabular text-[11px]">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Domain Tag</dt>
                    <dd className="truncate text-foreground">{preview.domainTag}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Byte Length</dt>
                    <dd className="text-foreground">{preview.byteLength} bytes</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Contract URI</dt>
                    <dd className="truncate text-foreground" title={preview.cis8ContractUri}>
                      {shortHash(preview.cis8ContractUri, 18, 12)}
                    </dd>
                  </div>
                  <div className="rounded-md border border-border/80 bg-background px-2.5 py-2 text-[10px] text-foreground break-all">
                    {shortHash(preview.canonicalMessageHex, 44, 24)}
                  </div>
                </dl>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Canonical payload preview unavailable right now.
                </p>
              )}
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="delegate-per-tx">Per-Tx Auto-Spend Cap (€)</FieldLabel>
                <Input
                  id="delegate-per-tx"
                  type="number"
                  min={1}
                  max={10000}
                  step="0.01"
                  value={perTxEur}
                  onChange={(e) => setPerTxEur(Number(e.target.value))}
                  className="font-mono-tabular text-xs"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="delegate-daily">24h Daily Cap (€)</FieldLabel>
                <Input
                  id="delegate-daily"
                  type="number"
                  min={Math.max(1, perTxEur || 1)}
                  max={100000}
                  step="0.01"
                  value={dailyEur}
                  onChange={(e) => setDailyEur(Number(e.target.value))}
                  className="font-mono-tabular text-xs"
                />
              </Field>
            </div>
            {!capsValid && (
              <p className="text-[11px] font-medium text-red-700 dark:text-red-300">
                Daily cap must be greater than or equal to the per-transaction cap (minimum €1.00).
              </p>
            )}
          </form>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="ghost" size="sm" />}>Cancel</DialogClose>
          <Button
            type="submit"
            form="delegate-agent-form"
            variant="default"
            size="sm"
            loading={busy}
            disabled={!canSubmit}
          >
            Delegate Sub-Agent (€0.00 Gas)
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
