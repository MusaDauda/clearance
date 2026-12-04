import {
  ClearanceAgentClient,
  sha256Hex,
  verifySignedDossier,
  type SignedArticle12Dossier,
} from '../packages/sdk/src/index.js';
import { buildServer } from '../apps/api/src/server.js';

interface DemoRow {
  readonly step: string;
  readonly scenario: string;
  readonly outcome: string;
  readonly evidence: string;
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Verification assertion failed: ${message}`);
  }
}

function padCell(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : value + ' '.repeat(width - value.length);
}

function formatAsciiTable(rows: readonly DemoRow[]): string {
  const headers: DemoRow = {
    step: 'Step',
    scenario: 'Scenario',
    outcome: 'Outcome',
    evidence: 'Cryptographic Evidence',
  };
  const all = [headers, ...rows];
  const wStep = Math.max(...all.map((r) => r.step.length));
  const wScenario = Math.max(...all.map((r) => r.scenario.length));
  const wOutcome = Math.max(...all.map((r) => r.outcome.length));
  const wEvidence = Math.max(...all.map((r) => r.evidence.length));

  const divider = `+-${'-'.repeat(wStep)}-+-${'-'.repeat(wScenario)}-+-${'-'.repeat(wOutcome)}-+-${'-'.repeat(wEvidence)}-+`;
  const renderRow = (r: DemoRow) =>
    `| ${padCell(r.step, wStep)} | ${padCell(r.scenario, wScenario)} | ${padCell(r.outcome, wOutcome)} | ${padCell(r.evidence, wEvidence)} |`;

  return [
    divider,
    renderRow(headers),
    divider,
    ...rows.map(renderRow),
    divider,
  ].join('\n');
}

async function postJson<T>(url: string, payload: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function main(): Promise<void> {
  const { app, ctx } = await buildServer({ offlineMode: true });
  const summaryRows: DemoRow[] = [];

  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const principalAccount = ctx.getPrincipalOrDefault();
    const client = new ClearanceAgentClient({
      baseUrl,
      principalAccount,
      defaultAgentId: 'sub-agent-base-01',
    });

    // 1. Autonomous EUR 15.00 tEURQ purchase from acme-data.io -> SETTLED (Released).
    const step1 = await client.purchase({
      merchantDomain: 'acme-data.io',
      amountMinor: 15_000_000,
      verifyOriginManifest: true,
    });
    assertCondition(
      step1.outcome === 'SETTLED',
      `Expected Step 1 outcome SETTLED, got ${step1.outcome}`,
    );
    assertCondition(
      step1.status === 'Released',
      `Expected Step 1 escrow status Released, got ${step1.status}`,
    );
    assertCondition(
      Boolean(step1.payloadSha256 && step1.txHash),
      'Expected non-empty payloadSha256 and settlement txHash on Step 1',
    );
    summaryRows.push({
      step: '1',
      scenario: 'Autonomous 15.00 tEURQ buy (acme-data.io)',
      outcome: `SETTLED (${step1.status})`,
      evidence: `Order #${step1.orderId} | sha256:${step1.payloadSha256!.slice(0, 16)}...`,
    });

    // 2. Phishing twin acme-data-verify.io purchase attempt -> BLOCKED (403 DOMAIN_IDENTITY_MISMATCH, 0.00 lost).
    const balanceBeforePhish = ctx.store.principals.get(principalAccount)!.teurqBalanceMinor;
    const step2 = await client.purchase({
      merchantDomain: 'acme-data-verify.io',
      amountMinor: 25_000_000,
    });
    const balanceAfterPhish = ctx.store.principals.get(principalAccount)!.teurqBalanceMinor;
    assertCondition(
      step2.outcome === 'BLOCKED',
      `Expected Step 2 outcome BLOCKED, got ${step2.outcome}`,
    );
    assertCondition(
      step2.httpStatus === 403 && step2.code === 'DOMAIN_IDENTITY_MISMATCH',
      `Expected 403 DOMAIN_IDENTITY_MISMATCH, got ${step2.httpStatus} ${step2.code}`,
    );
    assertCondition(
      balanceAfterPhish === balanceBeforePhish,
      'Principal tEURQ balance changed during blocked phishing attempt',
    );
    summaryRows.push({
      step: '2',
      scenario: 'Phishing twin (acme-data-verify.io)',
      outcome: `BLOCKED (${step2.httpStatus})`,
      evidence: `${step2.code} | 0.00 tEURQ lost`,
    });

    // 3. High-value EUR 500.00 tEURQ purchase -> HUMAN_CONSENT_REQUIRED (402) -> Principal co-sign -> SHA-256 reveal.
    const step3 = await client.purchase({
      merchantDomain: 'acme-data.io',
      amountMinor: 500_000_000,
    });
    assertCondition(
      step3.outcome === 'HUMAN_CONSENT_REQUIRED',
      `Expected Step 3 outcome HUMAN_CONSENT_REQUIRED, got ${step3.outcome}`,
    );

    const approval = await postJson<{
      status: string;
      approvalTx: { transactionHash: string };
    }>(`${baseUrl}/api/v1/x402/consent/${step3.orderId}/approve`, {
      principalAccount,
      reviewerNote: 'Principal co-signed high-value order during CLI verification',
    });
    assertCondition(
      approval.status === 200 && approval.body.status === 'APPROVED',
      `Expected consent approval 200 APPROVED, got ${approval.status}`,
    );

    const deliveryPreimage = JSON.stringify({
      telemetry_records: [
        { station: 'EGLL', orderId: step3.orderId, visibilityM: 9950, verified: true },
      ],
    });
    const deliveryDigest = sha256Hex(deliveryPreimage);

    const commitRes = await postJson<{ escrow: { status: string } }>(
      `${baseUrl}/api/v1/escrow/${step3.orderId}/commit`,
      { payloadSha256: deliveryDigest },
    );
    assertCondition(
      commitRes.status === 200 && commitRes.body.escrow.status === 'Committed',
      `Expected escrow commit 200 Committed, got ${commitRes.status}`,
    );

    const revealRes = await postJson<{
      escrow: { status: string; revealedPayloadSha256: string | null; settleTxHash: string | null };
    }>(`${baseUrl}/api/v1/escrow/${step3.orderId}/reveal`, {
      payloadPreimage: deliveryPreimage,
    });
    assertCondition(
      revealRes.status === 200 && revealRes.body.escrow.status === 'Released',
      `Expected escrow reveal 200 Released, got ${revealRes.status}`,
    );
    summaryRows.push({
      step: '3',
      scenario: 'High-value 500.00 tEURQ + co-sign + reveal',
      outcome: `CO-SIGNED (${revealRes.body.escrow.status})`,
      evidence: `Order #${step3.orderId} | tx:${approval.body.approvalTx.transactionHash.slice(0, 16)}...`,
    });

    // 4. Verified buyer review (201) + Article 12 dossier export & verification (valid: true).
    const reviewOut = await client.submitVerifiedReview({
      orderId: step1.orderId,
      sellerBadgeId: step1.sellerBadgeId,
      ratingBps: 9_800,
      comment: 'Deterministic SHA-256 telemetry feed settled on first commit-reveal',
      idDocIssuer: 'GB',
      nationalIdNo: 'CLI-DEMO-77810',
    });
    assertCondition(
      reviewOut.status === 201 && reviewOut.attestation.piiZeroized === true,
      `Expected verified review HTTP 201 with zeroized PII, got ${reviewOut.status}`,
    );

    const exported = await postJson<{
      bundle: SignedArticle12Dossier;
      pdfByteLength: number;
    }>(`${baseUrl}/api/v1/compliance/export`, { principalAccount });
    assertCondition(
      exported.status === 200 && exported.body.pdfByteLength > 0,
      `Expected compliance export HTTP 200, got ${exported.status}`,
    );

    const localVerify = verifySignedDossier(exported.body.bundle);
    assertCondition(localVerify.valid === true, 'Local Ed25519 dossier verification failed');

    const remoteVerify = await postJson<{ valid: boolean; recomputedSha256Hex: string }>(
      `${baseUrl}/api/v1/compliance/verify`,
      exported.body.bundle,
    );
    assertCondition(
      remoteVerify.status === 200 && remoteVerify.body.valid === true,
      'API dossier verification endpoint returned invalid',
    );
    summaryRows.push({
      step: '4',
      scenario: 'Sybil-resistant review + Article 12 dossier',
      outcome: 'VERIFIED (valid=true)',
      evidence: `${reviewOut.review.reviewId} | dossier:${remoteVerify.body.recomputedSha256Hex.slice(0, 16)}...`,
    });

    process.stdout.write(
      `\nCLEARANCE AUTONOMOUS X402 AGENT DEMO (${baseUrl})\n${formatAsciiTable(summaryRows)}\n`,
    );
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`Agent demo failed: ${msg}\n`);
  process.exit(1);
});
