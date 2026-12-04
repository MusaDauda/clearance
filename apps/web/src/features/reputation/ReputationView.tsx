import { useState } from 'react';
import { Fingerprint, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { api, type SellerReputationItem } from '@/lib/api';
import { formatEurMinor, shortHash } from '@/lib/utils';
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
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from '@/components/ui/preview-card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export function ReputationView({
  sellers,
  contract,
  onChanged,
}: {
  sellers: SellerReputationItem[];
  contract?: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [simResult, setSimResult] = useState<{
    tier1Accepted: number;
    tier1Rejected: number;
    tier2Accepted: number;
    tier2Rejected: number;
    identityNullifierHex: string;
    elapsedMs: number;
  } | null>(null);

  async function handleSimulate() {
    setBusy(true);
    try {
      const res = await api.simulateSybil(2000, 26);
      if (res.ok) {
        setSimResult(res.data);
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <Users className="h-4 w-4 text-ring" aria-hidden="true" />
                Tier 1: Sub-Agent Collapsing
              </CardTitle>
              <Badge variant="outline" className="font-mono-tabular">
                (badge, buyer_principal)
              </Badge>
            </div>
            <CardDescription>
              All 2,000 delegated Base and Solana keys share one Concordium Principal owner account, collapsing swarm self-reviews to a single vote.
            </CardDescription>
          </CardHeader>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <Fingerprint className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                Tier 2: Identity Nullifier Shield
              </CardTitle>
              <Badge variant="outline" className="font-mono-tabular">
                HMAC-SHA256 + Ed25519
              </Badge>
            </div>
            <CardDescription>
              Multiple sibling Concordium accounts from one human identity derive the same domain-scoped nullifier; source attributes are zeroized immediately in memory.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardPanel className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="space-y-1">
            <div className="text-sm font-semibold">Live Sybil Stress Demonstration</div>
            <p className="text-xs text-muted-foreground">
              Fire 2,000 sub-agent votes from one account plus 26 sibling accounts from one verified identity against <code className="font-mono-tabular">clearance_reputation</code>.
            </p>
          </div>
          <Button size="sm" loading={busy} onClick={() => void handleSimulate()}>
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            Simulate 2,000-Agent + 26-Account Sybil Attack
          </Button>
        </CardPanel>
      </Card>

      {simResult && (
        <Alert variant="success">
          <AlertTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Sybil Brigade Collapsed in {simResult.elapsedMs}ms
          </AlertTitle>
          <AlertDescription className="font-mono-tabular">
            Tier 1: {simResult.tier1Accepted} accepted / {simResult.tier1Rejected.toLocaleString()} rejected · Tier 2: {simResult.tier2Accepted} accepted / {simResult.tier2Rejected} rejected · nullifier {shortHash(simResult.identityNullifierHex, 12, 8)}
          </AlertDescription>
        </Alert>
      )}

      <Frame>
        <FramePanel>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold tracking-tight">
                Two-Tier Verified Merchant Reputation Ledger
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Every score links to a finalized escrow receipt in <code className="font-mono-tabular">clearance_escrow</code>.
              </p>
            </div>
            <Badge variant="outline" className="font-mono-tabular">
              Contract &lt;{contract ?? '12813,0'}&gt;
            </Badge>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Merchant</TableHead>
                <TableHead>Rating</TableHead>
                <TableHead>Unique Principals</TableHead>
                <TableHead>Blocked Sybils</TableHead>
                <TableHead>Settled Volume</TableHead>
                <TableHead>SLA Record</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sellers.map((seller) => {
                const stars = (seller.averageRatingBps / 2000).toFixed(2);
                return (
                  <TableRow key={seller.sellerBadgeId}>
                    <TableCell>
                      <PreviewCard>
                        <PreviewCardTrigger
                          render={
                            <button
                              type="button"
                              className="cursor-pointer font-mono-tabular font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-ring"
                            />
                          }
                        >
                          {seller.sellerDomain}
                        </PreviewCardTrigger>
                        <PreviewCardPopup>
                          <div className="space-y-1.5 text-[11px]">
                            <div className="font-semibold text-foreground">
                              {seller.sellerDomain}
                            </div>
                            <div className="flex justify-between gap-2">
                              <span className="text-muted-foreground">CIS-8004 Badge</span>
                              <span className="font-mono-tabular">{seller.sellerBadgeId}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                              <span className="text-muted-foreground">Seller Account</span>
                              <span className="font-mono-tabular">
                                {shortHash(seller.sellerAccount, 8, 6)}
                              </span>
                            </div>
                            <div className="flex justify-between gap-2">
                              <span className="text-muted-foreground">Verified Reviews</span>
                              <span className="font-mono-tabular">{seller.reviews.length}</span>
                            </div>
                          </div>
                        </PreviewCardPopup>
                      </PreviewCard>
                      <div className="font-mono-tabular text-[10px] text-muted-foreground">
                        {seller.sellerBadgeId}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono-tabular font-semibold">
                      {seller.uniquePrincipals > 0 ? `${stars} / 5.00` : 'Unrated'}
                    </TableCell>
                    <TableCell className="font-mono-tabular">{seller.uniquePrincipals}</TableCell>
                    <TableCell>
                      <Badge
                        variant={seller.blockedSybilAttempts > 0 ? 'warning' : 'outline'}
                        className="font-mono-tabular"
                      >
                        {seller.blockedSybilAttempts.toLocaleString()} blocked
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono-tabular">
                      {formatEurMinor(seller.totalSettledVolumeMinor)}
                    </TableCell>
                    <TableCell className="font-mono-tabular text-[11px]">
                      <span className="text-emerald-500">{seller.releasedCount} released</span>
                      {' · '}
                      <span className="text-muted-foreground">
                        {seller.refundedTimeoutCount} refunded
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </FramePanel>
      </Frame>
    </div>
  );
}
