import { useEffect, useState } from 'react';
import { Flame, Play, ShieldCheck, ShieldX } from 'lucide-react';
import { api, type RedTeamResult, type RedTeamScenario } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
} from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle, SegmentedControl } from '@/components/ui/feedback';

export function RedTeamArenaView({
  scenarios,
  principalAccount,
  onChanged,
}: {
  scenarios: RedTeamScenario[];
  principalAccount: string;
  onChanged: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string>(scenarios[0]?.id ?? 'phishing-domain');
  const [results, setResults] = useState<Record<string, RedTeamResult>>({});
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);

  useEffect(() => {
    if (scenarios.length > 0 && !scenarios.some((s) => s.id === selectedId)) {
      setSelectedId(scenarios[0]!.id);
    }
  }, [scenarios, selectedId]);

  const current = scenarios.find((s) => s.id === selectedId) ?? scenarios[0];
  const currentResult = current ? results[current.id] : undefined;

  async function fireOne(id: string) {
    if (!principalAccount) return;
    setRunningId(id);
    try {
      const res = await api.runRedTeamAttack(id, principalAccount);
      if (res.data) {
        setResults((prev) => ({ ...prev, [id]: res.data }));
      }
      onChanged();
    } finally {
      setRunningId(null);
    }
  }

  async function fireAll() {
    if (!principalAccount || scenarios.length === 0) return;
    setRunningAll(true);
    try {
      for (const s of scenarios) {
        const res = await api.runRedTeamAttack(s.id, principalAccount);
        if (res.data) {
          setResults((prev) => ({ ...prev, [s.id]: res.data }));
        }
      }
      onChanged();
    } finally {
      setRunningAll(false);
    }
  }

  const totalRun = Object.keys(results).length;
  const totalBlocked = Object.values(results).filter((r) => r.blocked).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {scenarios.length > 0 && (
          <SegmentedControl
            ariaLabel="Adversarial red-team attack scenarios"
            value={selectedId}
            onValueChange={setSelectedId}
            items={scenarios.map((s) => ({ value: s.id, label: s.shortTitle }))}
          />
        )}
        <div className="flex items-center gap-2">
          {totalRun > 0 && (
            <Badge variant="success" className="font-mono-tabular">
              {totalBlocked}/{totalRun} Blocked · €0.00 tEURQ Lost
            </Badge>
          )}
          <Button
            size="sm"
            variant="outline"
            loading={runningAll}
            disabled={runningId !== null}
            onClick={() => void fireAll()}
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Run All {scenarios.length || 6} Attacks
          </Button>
        </div>
      </div>

      {current && (
        <div className="grid gap-5 lg:grid-cols-12">
          <Card className="lg:col-span-5">
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline" className="font-mono-tabular">
                  {current.expectedCode}
                </Badge>
                {currentResult && (
                  <Badge variant={currentResult.blocked ? 'success' : 'destructive'}>
                    {currentResult.blocked ? 'Blocked' : 'Breached'}
                  </Badge>
                )}
              </div>
              <CardTitle className="mt-1">{current.title}</CardTitle>
              <CardDescription>{current.adversaryGoal}</CardDescription>
            </CardHeader>
            <CardPanel className="space-y-3 text-xs">
              <div className="rounded-lg border border-border bg-muted/25 p-3 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Simulated Payload
                </div>
                <p className="font-mono-tabular text-[11px] leading-relaxed text-foreground">
                  {current.payloadSummary}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Protocol Enforcement
                </div>
                <p className="leading-relaxed text-muted-foreground">{current.defenseMechanism}</p>
              </div>
            </CardPanel>
            <CardFooter>
              <span className="font-mono-tabular text-[11px] text-muted-foreground">
                Funds at risk: <strong className="text-foreground">€0.00 tEURQ</strong>
              </span>
              <Button
                size="sm"
                variant="destructive"
                loading={runningId === current.id}
                disabled={runningAll}
                onClick={() => void fireOne(current.id)}
              >
                <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                Fire Attack
              </Button>
            </CardFooter>
          </Card>

          <Card className="lg:col-span-7">
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <CardTitle>Diagnostic Firewall Trace</CardTitle>
                  <CardDescription>
                    Real server-side enforcement output for <span className="font-mono-tabular">{current.id}</span>.
                  </CardDescription>
                </div>
                {currentResult && (
                  <span className="font-mono-tabular text-xs text-muted-foreground">
                    {currentResult.latencyMs}ms · HTTP {currentResult.httpStatus}
                  </span>
                )}
              </div>
            </CardHeader>
            <CardPanel className="space-y-3">
              {currentResult ? (
                <>
                  <Alert variant={currentResult.blocked ? 'success' : 'error'}>
                    <AlertTitle className="flex items-center gap-2">
                      {currentResult.blocked ? (
                        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <ShieldX className="h-4 w-4" aria-hidden="true" />
                      )}
                      {currentResult.blocked ? 'ATTACK BLOCKED' : 'UNEXPECTED PASS'} —{' '}
                      <span className="font-mono-tabular">{currentResult.resultCode}</span>
                    </AlertTitle>
                    <AlertDescription className="font-mono-tabular">
                      Treasury loss: {currentResult.fundsLostEur} · Response: HTTP{' '}
                      {currentResult.httpStatus} in {currentResult.latencyMs}ms
                    </AlertDescription>
                  </Alert>
                  <pre
                    data-slot="red-team-log"
                    className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/50 p-3.5 font-mono-tabular text-[11px] leading-relaxed text-foreground"
                  >
                    {currentResult.logs.join('\n')}
                  </pre>
                </>
              ) : (
                <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
                  <Flame className="h-5 w-5" aria-hidden="true" />
                  Select Fire Attack to execute this exploit vector against the live policy stack.
                </div>
              )}
            </CardPanel>
          </Card>
        </div>
      )}
    </div>
  );
}
