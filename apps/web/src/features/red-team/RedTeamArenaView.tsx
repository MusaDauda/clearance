import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Check,
  Copy,
  Flame,
  Play,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Terminal,
} from 'lucide-react';
import { api, type RedTeamResult, type RedTeamScenario } from '@/lib/api';
import { cn } from '@/lib/utils';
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
import { Alert, AlertDescription, AlertTitle, Empty } from '@/components/ui/feedback';
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

function formatVectorIndex(index: number): string {
  return String(index + 1).padStart(2, '0');
}

function cleanShortTitle(shortTitle: string): string {
  return shortTitle.replace(/^\d+\.\s*/, '');
}

function formatLatency(ms: number): string {
  if (!Number.isFinite(ms)) return '0.0 ms';
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

function parseExpectedCode(expectedCode: string): { status: string; code: string } {
  const match = /^(HTTP\s+\d{3})\s+(.+)$/.exec(expectedCode.trim());
  if (match && match[1] && match[2]) {
    return { status: match[1], code: match[2] };
  }
  return { status: 'GUARD', code: expectedCode };
}

function classifyLogLine(line: string): { prefix: string; rest: string; tone: 'block' | 'pass' | 'step' | 'plain' } {
  const match = /^(\[[A-Z0-9 _-]+\])(.*)$/.exec(line);
  if (!match || !match[1]) {
    return { prefix: '', rest: line, tone: 'plain' };
  }
  const prefix = match[1];
  const rest = match[2] ?? '';
  if (prefix === '[BLOCK]' || prefix === '[REVERT]') {
    return { prefix, rest, tone: 'block' };
  }
  if (prefix === '[RESULT]' || prefix === '[REFUND]' || prefix === '[COMPLIANCE]') {
    return { prefix, rest, tone: 'pass' };
  }
  return { prefix, rest, tone: 'step' };
}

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
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const fwRulesQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'firewall-rules'],
    queryFn: () => api.policies(principalAccount || undefined),
  });

  async function handleToggleFwRule(ruleId: string, currentMode: 'ENFORCED' | 'SHADOW') {
    await api.updateFirewallRule(ruleId, {
      enforcement: currentMode === 'ENFORCED' ? 'SHADOW' : 'ENFORCED',
    });
    await fwRulesQuery.refetch();
  }

  useEffect(() => {
    const first = scenarios[0];
    if (first && !scenarios.some((s) => s.id === selectedId)) {
      setSelectedId(first.id);
    }
  }, [scenarios, selectedId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const currentIndex = Math.max(
    0,
    scenarios.findIndex((s) => s.id === selectedId),
  );
  const current = scenarios[currentIndex] ?? scenarios[0];
  const currentResult = current ? results[current.id] : undefined;

  const vectorCount = scenarios.length || 6;

  const summary = useMemo(() => {
    const executed = Object.values(results);
    const totalRun = executed.length;
    const totalBlocked = executed.filter((r) => r.blocked).length;
    const totalBreached = totalRun - totalBlocked;
    const avgLatencyMs =
      totalRun > 0 ? executed.reduce((acc, r) => acc + r.latencyMs, 0) / totalRun : null;
    const maxLatencyMs = executed.reduce((acc, r) => Math.max(acc, r.latencyMs), 0);
    const coveragePct = vectorCount > 0 ? Math.round((totalBlocked / vectorCount) * 100) : 0;
    return { totalRun, totalBlocked, totalBreached, avgLatencyMs, maxLatencyMs, coveragePct };
  }, [results, vectorCount]);

  async function fireOne(id: string) {
    if (!principalAccount) return;
    setRunningId(id);
    setErrorBanner(null);
    try {
      const res = await api.runRedTeamAttack(id, principalAccount);
      if (res.data) {
        setResults((prev) => ({ ...prev, [id]: res.data }));
      }
      onChanged();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to execute attack vector.');
    } finally {
      setRunningId(null);
    }
  }

  async function fireAll() {
    if (!principalAccount || scenarios.length === 0) return;
    setRunningAll(true);
    setErrorBanner(null);
    try {
      for (const scenario of scenarios) {
        setRunningId(scenario.id);
        const res = await api.runRedTeamAttack(scenario.id, principalAccount);
        if (res.data) {
          setResults((prev) => ({ ...prev, [scenario.id]: res.data }));
        }
      }
      onChanged();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Batch execution interrupted.');
    } finally {
      setRunningId(null);
      setRunningAll(false);
    }
  }

  async function handleCopyTrace(scenarioId: string, result: RedTeamResult) {
    const content = [
      `Vector: ${scenarioId}`,
      `Outcome: ${result.blocked ? 'ATTACK BLOCKED' : 'BREACH DETECTED'} (${result.resultCode})`,
      `HTTP: ${result.httpStatus} | Latency: ${formatLatency(result.latencyMs)} | Treasury loss: ${result.fundsLostEur}`,
      '',
      ...result.logs,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(scenarioId);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  }

  const parsedCurrentExpected = current ? parseExpectedCode(current.expectedCode) : null;
  const formattedLossText = currentResult
    ? currentResult.fundsLostEur.includes('€0.00 tEURQ')
      ? currentResult.fundsLostEur
      : currentResult.blocked
        ? `€0.00 tEURQ · ${currentResult.fundsLostEur}`
        : currentResult.fundsLostEur
    : '€0.00 tEURQ';

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-col gap-4 px-5 py-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="grid flex-1 gap-4 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-border/70">
            <div className="space-y-2 sm:pr-5">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Shield className="h-3.5 w-3.5 text-ring" aria-hidden="true" />
                  Defense Coverage
                </span>
                {summary.totalRun > 0 && (
                  <span className="font-mono-tabular text-foreground">{summary.coveragePct}%</span>
                )}
              </div>
              <div className="font-mono-tabular text-sm font-semibold text-foreground">
                {summary.totalRun > 0
                  ? `${summary.totalBlocked} / ${vectorCount} vectors verified`
                  : `${vectorCount} vectors armed`}
              </div>
              <Meter
                value={summary.coveragePct}
                min={0}
                max={100}
                aria-label="Defense vector verification coverage"
              >
                <MeterTrack className="h-1.5">
                  <MeterIndicator
                    className={
                      summary.totalBreached > 0
                        ? 'bg-destructive'
                        : summary.totalRun > 0
                          ? 'bg-success-foreground'
                          : 'bg-ring'
                    }
                  />
                </MeterTrack>
              </Meter>
            </div>

            <div className="space-y-1 sm:px-5">
              <div className="text-[11px] font-medium text-muted-foreground">Total Treasury Loss</div>
              <div
                data-slot="monetary-amount"
                className={cn(
                  'font-mono-tabular text-sm font-semibold',
                  summary.totalBreached > 0
                    ? 'text-critical-fg'
                    : 'text-success-foreground',
                )}
              >
                €0.00 tEURQ
              </div>
              <div className="text-[11px] text-muted-foreground">
                {summary.totalBreached > 0
                  ? `${summary.totalBreached} vector requires inspection`
                  : summary.totalRun > 0
                    ? 'Zero principal funds moved'
                    : 'Pre-execution fail-closed guard'}
              </div>
            </div>

            <div className="space-y-1 sm:pl-5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                Avg Response Latency
              </div>
              <div className="font-mono-tabular text-sm font-semibold text-foreground">
                {summary.avgLatencyMs !== null ? formatLatency(summary.avgLatencyMs) : '—'}
              </div>
              <div className="font-mono-tabular text-[11px] text-muted-foreground">
                {summary.totalRun > 0
                  ? `${summary.totalRun} of ${vectorCount} executed`
                  : 'Awaiting live run'}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/70 pt-3 xl:border-t-0 xl:border-l xl:pl-5 xl:pt-0">
            {summary.totalRun > 0 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={runningAll || runningId !== null}
                onClick={() => {
                  setResults({});
                  setErrorBanner(null);
                  setCopiedId(null);
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset
              </Button>
            )}
            <Button
              size="sm"
              variant="default"
              loading={runningAll}
              disabled={(runningId !== null && !runningAll) || !principalAccount || scenarios.length === 0}
              onClick={() => void fireAll()}
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Run All {vectorCount} Attacks
            </Button>
          </div>
        </div>
      </Card>

      {errorBanner && (
        <Alert variant="error">
          <AlertTitle className="flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            Firewall test request failed
          </AlertTitle>
          <AlertDescription>{errorBanner}</AlertDescription>
        </Alert>
      )}

      {scenarios.length > 0 ? (
        <section aria-label="Adversarial scenario matrix" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Adversarial Scenario Matrix
            </h2>
            <span className="text-[11px] text-muted-foreground">
              Select a vector to inspect payload and firewall enforcement
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {scenarios.map((scenario, idx) => {
              const selected = current?.id === scenario.id;
              const res = results[scenario.id];
              const isRunning = runningId === scenario.id;
              const parsed = parseExpectedCode(scenario.expectedCode);
              const latencyScaleMax = Math.max(summary.maxLatencyMs, 5);
              const latencyBarPct = res
                ? Math.max(12, Math.min(100, Math.round((res.latencyMs / latencyScaleMax) * 100)))
                : 0;

              const statusLabel = res ? (res.blocked ? 'Blocked' : 'Breached') : 'Armed';
              const statusVariant = res
                ? res.blocked
                  ? 'success'
                  : 'destructive'
                : 'secondary';

              return (
                <button
                  key={scenario.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSelectedId(scenario.id)}
                  className={cn(
                    'group flex h-full cursor-pointer flex-col justify-between rounded-[2px] border p-4 text-left',
                    'transition-[border-color,background-color,box-shadow] duration-150 ease-[var(--ease-out)]',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
                    selected
                      ? 'border-ring bg-card shadow-sm ring-1 ring-ring/35'
                      : 'border-border bg-card/75 hover:border-foreground/25 hover:bg-card',
                  )}
                >
                  <span className="block space-y-2.5">
                    <span className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={cn(
                            'inline-flex h-6 min-w-6 items-center justify-center rounded-md border px-1.5 font-mono-tabular text-[11px] font-semibold',
                            'transition-[background-color,color,border-color] duration-150',
                            selected
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border bg-muted text-foreground',
                          )}
                        >
                          {formatVectorIndex(idx)}
                        </span>
                        <span className="font-mono-tabular text-[11px] font-medium text-muted-foreground">
                          {parsed.status}
                        </span>
                      </span>
                      <Badge variant={statusVariant} className="font-mono-tabular text-[10px]">
                        {isRunning && (
                          <span
                            className="h-1.5 w-1.5 animate-pulse rounded-full bg-current"
                            aria-hidden="true"
                          />
                        )}
                        {statusLabel}
                      </Badge>
                    </span>

                    <span className="block space-y-1">
                      <span className="block text-[13px] font-semibold leading-snug tracking-tight text-foreground">
                        {cleanShortTitle(scenario.shortTitle)}
                      </span>
                      <span className="line-clamp-2 block text-[11px] leading-relaxed text-muted-foreground">
                        {scenario.title}
                      </span>
                    </span>
                  </span>

                  <span className="mt-3.5 block space-y-2 border-t border-border/60 pt-2.5">
                    <span
                      title={scenario.expectedCode}
                      className="block truncate font-mono-tabular text-[10px] text-muted-foreground"
                    >
                      {scenario.expectedCode}
                    </span>
                    {res ? (
                      <span className="block space-y-1">
                        <span className="flex items-center justify-between font-mono-tabular text-[10px]">
                          <span
                            className={
                              res.blocked
                                ? 'text-success-foreground'
                                : 'text-critical-fg'
                            }
                          >
                            HTTP {res.httpStatus}
                          </span>
                          <span className="text-foreground">{formatLatency(res.latencyMs)}</span>
                        </span>
                        <span className="block h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                          <span
                            className={cn(
                              'block h-full rounded-full transition-[width] duration-300 ease-[var(--ease-out)]',
                              res.blocked ? 'bg-success-foreground' : 'bg-destructive',
                            )}
                            style={{ width: `${latencyBarPct}%` }}
                          />
                        </span>
                      </span>
                    ) : (
                      <span className="flex items-center justify-between font-mono-tabular text-[10px] text-muted-foreground">
                        <span>{isRunning ? 'Executing…' : 'Ready to execute'}</span>
                        <span>€0.00 risk</span>
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <Empty
          icon={<Shield className="h-5 w-5" aria-hidden="true" />}
          title="Loading adversarial scenario vectors"
          description="Connecting to the live policy enforcement service to enumerate red-team tests."
        />
      )}

      {current && (
        <div className="grid gap-5 lg:grid-cols-12">
          <Card className="flex flex-col lg:col-span-5">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="font-mono-tabular">
                    Vector {formatVectorIndex(currentIndex)}
                  </Badge>
                  <Badge variant="outline" className="font-mono-tabular">
                    {parsedCurrentExpected?.status ?? current.expectedCode}
                  </Badge>
                </div>
                <Badge
                  variant={
                    currentResult
                      ? currentResult.blocked
                        ? 'success'
                        : 'destructive'
                      : 'outline'
                  }
                >
                  {currentResult ? (currentResult.blocked ? 'Blocked' : 'Breached') : 'Armed'}
                </Badge>
              </div>
              <CardTitle className="mt-1.5 text-[15px]">{current.title}</CardTitle>
              <CardDescription>{current.adversaryGoal}</CardDescription>
            </CardHeader>

            <CardPanel className="flex-1 space-y-3 text-xs">
              <div className="space-y-1.5 rounded-[2px] border border-border bg-muted/40 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Simulated Payload
                  </span>
                  <span className="font-mono-tabular text-[10px] text-muted-foreground">
                    {current.id}
                  </span>
                </div>
                <code className="block break-words font-mono-tabular text-[11px] leading-relaxed text-foreground">
                  {current.payloadSummary}
                </code>
              </div>

              <div className="space-y-1.5 rounded-[2px] border border-border bg-muted/25 p-3.5">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5 text-success-foreground" aria-hidden="true" />
                  Protocol Enforcement
                </div>
                <p className="leading-relaxed text-muted-foreground">{current.defenseMechanism}</p>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-[2px] border border-border/80 bg-background/60 px-3.5 py-2.5 text-[11px]">
                <span className="text-muted-foreground">Expected Reject Code</span>
                <span className="truncate font-mono-tabular font-medium text-foreground">
                  {current.expectedCode}
                </span>
              </div>
            </CardPanel>

            <CardFooter>
              <div className="flex flex-col">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Funds at risk
                </span>
                <span
                  data-slot="monetary-amount"
                  className="font-mono-tabular text-xs font-semibold text-foreground"
                >
                  €0.00 tEURQ
                </span>
              </div>
              <Button
                size="sm"
                variant="destructive"
                loading={runningId === current.id}
                disabled={runningAll || !principalAccount}
                onClick={() => void fireOne(current.id)}
              >
                <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                Fire Attack
              </Button>
            </CardFooter>
          </Card>

          <Card className="flex flex-col lg:col-span-7">
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <CardTitle className="flex items-center gap-2 text-[15px]">
                    <Terminal className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    Diagnostic Firewall Trace
                  </CardTitle>
                  <CardDescription>
                    Live server-side policy output for{' '}
                    <span className="font-mono-tabular text-foreground">{current.id}</span>
                  </CardDescription>
                </div>

                {currentResult && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-8 items-center gap-2 rounded-[2px] border border-border bg-muted/40 px-2.5 font-mono-tabular text-[11px] text-foreground">
                      <span>HTTP {currentResult.httpStatus}</span>
                      <span className="text-muted-foreground" aria-hidden="true">
                        ·
                      </span>
                      <span>{formatLatency(currentResult.latencyMs)}</span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyTrace(current.id, currentResult)}
                    >
                      {copiedId === current.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-success-foreground" aria-hidden="true" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          Copy trace
                        </>
                      )}
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>

            <CardPanel className="flex flex-1 flex-col gap-3.5">
              {currentResult ? (
                <>
                  <Alert variant={currentResult.blocked ? 'success' : 'error'}>
                    <AlertTitle className="flex flex-wrap items-center gap-2">
                      {currentResult.blocked ? (
                        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <ShieldX className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                      <span>{currentResult.blocked ? 'ATTACK BLOCKED' : 'UNEXPECTED PASS'}</span>
                      <span aria-hidden="true">—</span>
                      <span className="font-mono-tabular">{currentResult.resultCode}</span>
                    </AlertTitle>
                    <AlertDescription className="font-mono-tabular">
                      Treasury loss: {formattedLossText} · Response: HTTP {currentResult.httpStatus}{' '}
                      in {formatLatency(currentResult.latencyMs)}
                    </AlertDescription>
                  </Alert>

                  <div className="flex flex-1 flex-col overflow-hidden rounded-[2px] border border-border bg-muted/45">
                    <div className="flex items-center justify-between border-b border-border/80 bg-muted/65 px-3.5 py-2 font-mono-tabular text-[10px] text-muted-foreground">
                      <span>trace://{current.id}</span>
                      <span>
                        {currentResult.logs.length} line{currentResult.logs.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <pre
                      data-slot="red-team-log"
                      className="max-h-72 flex-1 overflow-auto p-4 font-mono-tabular text-[11px] leading-6 text-foreground"
                    >
                      {currentResult.logs.map((line, i) => {
                        const { prefix, rest, tone } = classifyLogLine(line);
                        const suffix = i < currentResult.logs.length - 1 ? '\n' : '';
                        if (!prefix) {
                          return (
                            <span key={`${current.id}-${i}`}>
                              {line}
                              {suffix}
                            </span>
                          );
                        }
                        return (
                          <span key={`${current.id}-${i}`}>
                            <span
                              className={cn(
                                tone === 'block' && 'font-semibold text-critical-fg',
                                tone === 'pass' &&
                                  'font-semibold text-success-foreground',
                                tone === 'step' && 'font-medium text-info-foreground',
                              )}
                            >
                              {prefix}
                            </span>
                            {rest}
                            {suffix}
                          </span>
                        );
                      })}
                    </pre>
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col overflow-hidden rounded-[2px] border border-dashed border-border bg-muted/20">
                  <div className="flex items-center justify-between border-b border-border/60 bg-muted/35 px-3.5 py-2 font-mono-tabular text-[10px] text-muted-foreground">
                    <span>trace://{current.id}</span>
                    <span>Standby</span>
                  </div>
                  <div className="flex min-h-52 flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card text-muted-foreground">
                      <Flame className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="max-w-sm space-y-1">
                      <p className="text-xs font-medium text-foreground">
                        Vector {formatVectorIndex(currentIndex)} armed and awaiting execution
                      </p>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        Select Fire Attack to run this exploit vector against the live policy stack.
                        Expected defense:{' '}
                        <span className="font-mono-tabular text-foreground">
                          {current.expectedCode}
                        </span>
                        .
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </CardPanel>
          </Card>
        </div>
      )}

      {/* Declarative Firewall Rules Engine (SCR-089) */}
      <Card>
        <CardHeader>
          <CardTitle>Declarative Firewall Rules Engine</CardTitle>
          <CardDescription>
            Deterministic pre-transaction predicate rules evaluated on every x402 order and sub-agent signature.
          </CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Rule ID</TableHead>
              <TableHead>Safeguard</TableHead>
              <TableHead>Predicate Expression</TableHead>
              <TableHead>30d Blocks</TableHead>
              <TableHead>Mode</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(fwRulesQuery.data?.firewallRules ?? []).map((rule) => (
              <TableRow key={rule.ruleId}>
                <TableCell className="font-mono-tabular font-semibold">{rule.ruleId}</TableCell>
                <TableCell className="font-medium text-foreground">{rule.title}</TableCell>
                <TableCell className="font-mono-tabular text-[11px] text-muted-foreground">
                  {rule.expression}
                </TableCell>
                <TableCell className="font-mono-tabular">{rule.hits30d.toLocaleString()}</TableCell>
                <TableCell>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleToggleFwRule(rule.ruleId, rule.enforcement)}
                  >
                    <Badge variant={rule.enforcement === 'ENFORCED' ? 'success' : 'warning'}>
                      {rule.enforcement}
                    </Badge>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
