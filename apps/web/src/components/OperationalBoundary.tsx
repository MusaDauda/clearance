import * as React from 'react';
import {
  AlertTriangle,
  Clock,
  GitCompare,
  Inbox,
  Lock,
  RefreshCw,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import type { OperationalState } from '@/lib/api';
import { Alert, AlertDescription, AlertTitle, Empty, Skeleton } from '@/components/ui/feedback';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export function OperationalBoundary({
  state,
  sectionTitle,
  onRecover,
  onResetDemo,
  children,
}: {
  state: OperationalState;
  sectionTitle: string;
  onRecover: () => void;
  onResetDemo: () => void;
  children: React.ReactNode;
}) {
  if (state === 'loading') {
    return (
      <div data-slot="op-state-loading" className="space-y-4" aria-busy="true" aria-label={`Loading ${sectionTitle}`}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
        <div className="rounded-xl border border-border bg-card p-5 space-y-3">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>
    );
  }

  if (state === 'empty') {
    return (
      <div data-slot="op-state-empty">
        <Empty
          icon={<Inbox className="h-5 w-5" />}
          title={`No ${sectionTitle.toLowerCase()} records yet`}
          description="Connect a Concordium Testnet Principal account and mint 10,000.00 tEURQ or load the verified Base + Solana demo swarm fixture."
          actions={
            <>
              <Button variant="default" size="sm" onClick={onResetDemo}>
                Load Verified Demo Fixture
              </Button>
              <Button variant="outline" size="sm" onClick={onRecover}>
                Return to Live View
              </Button>
            </>
          }
        />
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div data-slot="op-state-error" className="space-y-4">
        <Alert variant="error">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <AlertTitle className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                Verification Node Error — InvalidExternalReference (-7206)
              </AlertTitle>
              <AlertDescription>
                CIS-8 external key registration must finalize before minting a CIS-8004 badge.
                Request ID <span className="font-mono-tabular">req_9c4e7a12</span>. Wait one Concordium block (2–4s) and retry safely.
              </AlertDescription>
            </div>
            <Button variant="outline" size="sm" onClick={onRecover}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </Button>
          </div>
        </Alert>
      </div>
    );
  }

  if (state === 'conflict') {
    return (
      <div data-slot="op-state-conflict" className="space-y-4">
        <Alert variant="warning">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <AlertTitle className="flex items-center gap-2">
                <GitCompare className="h-4 w-4" aria-hidden="true" />
                External Key Already Bound (HTTP 409 EXTERNAL_KEY_ALREADY_BOUND)
              </AlertTitle>
              <AlertDescription>
                The submitted Base <span className="font-mono-tabular">secp256k1</span> public key is
                already anchored in CIS-8 (<span className="font-mono-tabular">&lt;12801,0&gt;</span>) under another Principal account. Generate a fresh sub-agent keypair or displace the prior binding first.
              </AlertDescription>
            </div>
            <Button variant="outline" size="sm" onClick={onRecover}>
              Resolve Conflict
            </Button>
          </div>
        </Alert>
        {children}
      </div>
    );
  }

  if (state === 'forbidden') {
    return (
      <div data-slot="op-state-forbidden" className="space-y-4">
        <Alert variant="error">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <AlertTitle className="flex items-center gap-2">
                <Lock className="h-4 w-4" aria-hidden="true" />
                Access Blocked (HTTP 403 SWARM_KILL_SWITCH_ACTIVE)
              </AlertTitle>
              <AlertDescription>
                Policy edits and autonomous x402 checkouts are locked because the connected wallet
                does not match the Principal owner or the emergency kill switch froze the active epoch.
              </AlertDescription>
            </div>
            <Button variant="outline" size="sm" onClick={onResetDemo}>
              Restore Active Session
            </Button>
          </div>
        </Alert>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {state === 'partial' && (
        <div data-slot="op-state-partial">
          <Alert variant="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <AlertTitle className="flex items-center gap-2">
                  <WifiOff className="h-4 w-4" aria-hidden="true" />
                  Hosted Registry Rate-Limited — Direct gRPC Failover Active
                </AlertTitle>
                <AlertDescription>
                  Automatically switched from <span className="font-mono-tabular">agent-registry-mcp.concordium.com</span> (HTTP 429) to direct TLS node <span className="font-mono-tabular">grpc.testnet.concordium.com:20000</span>. All badge checks remain live.
                </AlertDescription>
              </div>
              <Badge variant="warning" className="font-mono-tabular">FAILOVER &lt;1500ms</Badge>
            </div>
          </Alert>
        </div>
      )}

      {state === 'stale' && (
        <div data-slot="op-state-stale">
          <Alert variant="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <AlertTitle className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  Agent Card Hash Mismatch Detected (Stale Metadata)
                </AlertTitle>
                <AlertDescription>
                  Off-chain <span className="font-mono-tabular">agent-card.json</span> SHA-256 differs from on-chain CIS-8004 <span className="font-mono-tabular">metadata_hash</span>. Affected sub-agent is paused fail-closed until re-anchored via <span className="font-mono-tabular">setAgentURI</span>.
                </AlertDescription>
              </div>
              <Button variant="outline" size="sm" onClick={onRecover}>
                Re-Anchor Hash
              </Button>
            </div>
          </Alert>
        </div>
      )}

      {state === 'unknown' && (
        <div data-slot="op-state-unknown">
          <Alert variant="info">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <AlertTitle className="flex items-center gap-2">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  Awaiting Finality on Concordium Testnet
                </AlertTitle>
                <AlertDescription>
                  Transaction <span className="font-mono-tabular">0x8a3f…91c2</span> was submitted and locked against duplicate nonce submission while polling <span className="font-mono-tabular">getTransactionStatus</span> (typical finality 2–4s).
                </AlertDescription>
              </div>
              <Badge variant="info" className="font-mono-tabular">POLLING BFT</Badge>
            </div>
          </Alert>
        </div>
      )}

      {children}
    </div>
  );
}
