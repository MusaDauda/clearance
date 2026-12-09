import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  buildComplianceZkStatement,
  buildScopedZkChallenge,
  ClearanceError,
  createLocalZkPresentation,
  REGULATORY_CITATIONS,
  sha256Hex,
  TransactionExpiryWindow,
  type LocalZkPresentation,
  type SettlementRailKind,
  type X402ChallengePayload,
} from '@clearance/sdk';
import type { ApiContext } from '../context.js';
import type { ConsentEscalationRecord, HandshakeTraceRecord } from '../db/store.js';

const pendingChallenges = new Map<string, X402ChallengePayload>();

export async function registerCheckoutRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.post<{
    Body: {
      principalAccount?: string;
      agentId?: string;
      merchantDomain?: string;
      skuId?: string;
      amountMinor?: number;
      settlementRail?: SettlementRailKind;
      categoryBit?: number;
      orderId?: string;
      autoCompleteReveal?: boolean;
      useStandingSession?: boolean;
      zkPresentation?: LocalZkPresentation;
      skipChallenge?: boolean;
      dobYyyymmdd?: string;
      countryCode?: string;
    };
  }>('/api/v1/x402/checkout', async (req, reply) => {
    const principalAcc = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const principal = ctx.store.principals.get(principalAcc)!;
    const merchantHost = (req.body?.merchantDomain ?? 'acme-data.io')
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '')
      .toLowerCase();
    const merchant = ctx.merchants.get(merchantHost);
    const badgeId = merchant?.badgeId ?? `${ctx.config.contracts.cis8004}:0:104`;
    const sellerAccount = merchant?.account ?? ctx.merchants.get('acme-data.io')!.account;
    const amountMinor = Math.floor(req.body?.amountMinor ?? 25_000_000);
    const rail: SettlementRailKind = req.body?.settlementRail ?? 'cis2_teurq_escrow';
    const agentKey = (req.body?.agentId ?? 'sub-agent-base-01').replace(/^@/, '');
    const skuId = req.body?.skuId ?? 'sku_market_telemetry_feed';
    const hasProofHeader =
      Boolean(req.headers['x-clearance-zk-proof']) ||
      Boolean(req.body?.zkPresentation) ||
      Boolean(req.body?.useStandingSession) ||
      Boolean(req.body?.skipChallenge);

    if (!hasProofHeader) {
      const numericOrderId = ctx.store.allocateOrderId();
      const orderRef = req.body?.orderId ?? `ord_${numericOrderId}`;
      const block = ctx.simulator.getLatestBlock();
      const statement = buildComplianceZkStatement({
        minimumAgeYears: principal.minimumAgeYears,
        allowedCountries: principal.allowedCountries,
      });
      const zkChallengeHash = buildScopedZkChallenge({
        recentBlockHash: block.blockHash,
        sellerBadgeId: badgeId,
        orderId: orderRef,
        amountMinor,
      });

      const challenge: X402ChallengePayload = {
        x402Version: '1.0',
        orderId: orderRef,
        numericOrderId,
        skuId,
        amountMinor,
        currency: rail === 'native_ccd_escrow' ? 'CCD' : rail === 'plt_direct' ? 'EURQ' : 'tEURQ',
        settlementRail: rail,
        sellerDomain: merchantHost,
        sellerBadgeId: badgeId,
        sellerAccount,
        escrowContract: `${ctx.config.contracts.escrow},0`,
        tokenContract: `${ctx.config.contracts.cis2Teurq},0`,
        domainManifestUrl: `https://${merchantHost}/.well-known/concordium-domain.json`,
        agentCardUrl: `https://${merchantHost}/.well-known/agent-card.json`,
        recentBlockHash: block.blockHash,
        recentBlockHeight: block.blockHeight,
        zkChallengeHash,
        requiredZkStatements: statement,
        expiresAtIso: new Date(Date.now() + 180_000).toISOString(),
      };
      pendingChallenges.set(orderRef, challenge);

      return reply
        .status(402)
        .header('WWW-Authenticate', 'X402-Concordium')
        .send({
          code: 'PAYMENT_AND_ZK_REQUIRED',
          message: 'Present domain verification signature and Web3ID eligibility proof to settle order.',
          status: 402,
          challenge,
          regulatoryNotice: REGULATORY_CITATIONS.ukOnlineSafetyAct,
        });
    }

    const numericOrderId =
      (req.body?.orderId ? pendingChallenges.get(req.body.orderId)?.numericOrderId : undefined) ??
      ctx.store.allocateOrderId();
    const orderRef = req.body?.orderId ?? `ord_${numericOrderId}`;

    // Step 0: Enforce active swarm / kill-switch status before processing.
    const agent = ctx.store.subAgents.get(agentKey);
    if (principal.globalKillSwitch) {
      throw new ClearanceError(
        'SWARM_KILL_SWITCH_ACTIVE',
        'Sub-agent swarm is frozen by the Principal emergency kill switch',
        403,
        'Reset or re-delegate swarm policies before retrying checkout.',
      );
    }
    if (!agent || agent.principalAccount !== principalAcc) {
      throw new ClearanceError('SUB_AGENT_NOT_FOUND', `Sub-agent @${agentKey} is not registered`, 404);
    }
    if (agent.status === 'Paused') {
      throw new ClearanceError(
        'SUB_AGENT_PAUSED',
        `Sub-agent ${agent.handle} is temporarily frozen by operator policy`,
        403,
        'Resume the sub-agent from the Command Center inspector drawer to re-enable checkout.',
      );
    }
    if (agent.status !== 'Active' || agent.swarmEpoch < principal.swarmEpoch) {
      throw new ClearanceError(
        'SUB_AGENT_REVOKED',
        `Sub-agent ${agent.handle} has been revoked and cannot initiate orders`,
        403,
      );
    }

    // Step 1: Pre-ZK merchant domain binding guard (must run before any ZK proof or escrow lock).
    let domainProof;
    try {
      domainProof = await ctx.domainVerifier.verifyMerchantDomain({
        expectedOrigin: `https://${merchantHost}`,
        expectedBadgeId: badgeId,
        manifest: merchant?.manifest,
        agentCard: merchant?.agentCard as unknown as Record<string, unknown> | undefined,
      });
    } catch (err) {
      const code = err instanceof ClearanceError ? err.code : 'DOMAIN_VERIFICATION_FAILED';
      const msg = err instanceof Error ? err.message : 'Domain verification failed';
      const trace: HandshakeTraceRecord = {
        traceId: `tr_${randomUUID().slice(0, 8)}`,
        orderRef,
        orderId: numericOrderId,
        principalAccount: principalAcc,
        agentHandle: agent.handle,
        merchantDomain: merchantHost,
        amountMinor,
        currency: 'tEURQ',
        status: 'BLOCKED',
        steps: [
          { step: 'domain', label: 'Merchant Domain Blocked', status: 'blocked', detail: `${code}: ${msg}` },
          { step: 'eligibility', label: 'Eligibility Skipped', status: 'pending', detail: 'Zero ZK proofs transmitted' },
          { step: 'escrow', label: 'Safe-Deposit Skipped', status: 'pending', detail: '€0.00 tEURQ locked' },
          { step: 'reveal', label: 'Settlement Aborted', status: 'pending', detail: 'Aborted before payment' },
        ],
        createdAtIso: new Date().toISOString(),
      };
      ctx.store.handshakes.unshift(trace);
      ctx.logAudit({
        principalAccount: principalAcc,
        category: 'DOMAIN',
        summary: `Blocked checkout to ${merchantHost}: ${code} (€0.00 tEURQ spent)`,
        txHash: null,
        payload: { merchantHost, code, message: msg },
      });
      throw err;
    }

    // Step 2: Verify either explicit Web3ID ZK proof or standing session receipt.
    const block = ctx.simulator.getLatestBlock();
    const challenge = pendingChallenges.get(orderRef);
    let zkDetail = 'Verified Adult 18+ · UK/EU Resident via Standing ZK Session Receipt';
    let zkProofSummary: Record<string, string> = {
      blockHash: block.blockHash,
      rawPiiStored: 'false',
    };

    const headerProofRaw = req.headers['x-clearance-zk-proof'];
    let parsedPresentation: LocalZkPresentation | undefined = req.body?.zkPresentation;
    if (!parsedPresentation && typeof headerProofRaw === 'string') {
      try {
        parsedPresentation = JSON.parse(
          Buffer.from(headerProofRaw, 'base64url').toString('utf8'),
        ) as LocalZkPresentation;
      } catch {
        parsedPresentation = JSON.parse(headerProofRaw) as LocalZkPresentation;
      }
    }

    if (parsedPresentation) {
      const expectedChallenge =
        challenge?.zkChallengeHash ??
        buildScopedZkChallenge({
          recentBlockHash: parsedPresentation.challengeBlockHash,
          sellerBadgeId: badgeId,
          orderId: orderRef,
          amountMinor,
        });
      const receipt = await ctx.zkVerifier.verifyPresentation({
        presentation: parsedPresentation,
        expectedChallengeHash: expectedChallenge,
        currentBlockHeight: block.blockHeight,
      });
      ctx.store.zkReceipts.unshift(receipt);
      zkDetail = `Verified live Web3ID proof (${receipt.predicatesVerified.join(' · ')})`;
      zkProofSummary = {
        receiptId: receipt.receiptId,
        challengeHash: receipt.challengeHash,
        blockHash: receipt.challengeBlockHash,
        rawPiiStored: 'false',
      };
    } else if (req.body?.dobYyyymmdd || req.body?.countryCode) {
      const statement = buildComplianceZkStatement({
        minimumAgeYears: principal.minimumAgeYears,
        allowedCountries: principal.allowedCountries,
      });
      const cHash = buildScopedZkChallenge({
        recentBlockHash: block.blockHash,
        sellerBadgeId: badgeId,
        orderId: orderRef,
        amountMinor,
      });
      const pres = createLocalZkPresentation({
        challengeHash: cHash,
        challengeBlockHash: block.blockHash,
        challengeBlockHeight: block.blockHeight,
        statement,
        dobYyyymmdd: req.body.dobYyyymmdd ?? '19940310',
        countryCode: req.body.countryCode ?? 'GB',
        proverPrivateKeyPem: ctx.keys.prover.privateKeyPem,
        proverPublicKeyHex: ctx.keys.prover.publicKeyHex,
      });
      const receipt = await ctx.zkVerifier.verifyPresentation({
        presentation: pres,
        expectedChallengeHash: cHash,
        currentBlockHeight: block.blockHeight,
      });
      ctx.store.zkReceipts.unshift(receipt);
      zkDetail = `Verified live Web3ID proof (${receipt.predicatesVerified.join(' · ')})`;
      zkProofSummary = {
        receiptId: receipt.receiptId,
        challengeHash: receipt.challengeHash,
        blockHash: receipt.challengeBlockHash,
        rawPiiStored: 'false',
      };
    }

    // Step 3: Enforce Virtual Spend Instruments, Tiered Spend Policy Rules, and standing consent policy.
    const session = ctx.store.sessions.get(agent.agentId);
    if (!session) {
      throw new ClearanceError(
        'SESSION_MISSING',
        'No standing eligibility session receipt found; complete onboarding step 3 first',
        401,
      );
    }

    const matchingInstruments = [...ctx.store.spendInstruments.values()].filter(
      (inst) =>
        inst.principalAccount === principalAcc &&
        inst.assignedAgentHandle.replace(/^@/, '') === agentKey &&
        inst.rail === rail,
    );
    const frozenInstrument = matchingInstruments.find((inst) => inst.status === 'Frozen');
    if (frozenInstrument) {
      const msg = `Spend instrument "${frozenInstrument.label}" assigned to ${agent.handle} is frozen`;
      const trace: HandshakeTraceRecord = {
        traceId: `tr_${randomUUID().slice(0, 8)}`,
        orderRef,
        orderId: numericOrderId,
        principalAccount: principalAcc,
        agentHandle: agent.handle,
        merchantDomain: merchantHost,
        amountMinor,
        currency: rail === 'native_ccd_escrow' ? 'CCD' : rail === 'plt_direct' ? 'EURQ' : 'tEURQ',
        status: 'BLOCKED',
        steps: [
          {
            step: 'domain',
            label: 'Merchant Domain Verified',
            status: 'passed',
            detail: `${merchantHost} matched Ed25519 manifest in ${domainProof.latencyMs}ms`,
          },
          {
            step: 'eligibility',
            label: 'Spend Instrument Frozen',
            status: 'blocked',
            detail: msg,
          },
          { step: 'escrow', label: 'Safe-Deposit Skipped', status: 'pending', detail: '€0.00 locked' },
          { step: 'reveal', label: 'Settlement Aborted', status: 'pending', detail: 'Aborted before payment' },
        ],
        createdAtIso: new Date().toISOString(),
      };
      ctx.store.handshakes.unshift(trace);
      ctx.logAudit({
        principalAccount: principalAcc,
        category: 'CONSENT',
        summary: `Blocked Order #${numericOrderId}: ${msg} (€0.00 spent)`,
        txHash: null,
        payload: { instrumentId: frozenInstrument.instrumentId, orderId: numericOrderId, amountMinor },
      });
      throw new ClearanceError('SPEND_INSTRUMENT_FROZEN', msg, 403);
    }

    const activeInstrument =
      matchingInstruments.length > 0
        ? matchingInstruments[matchingInstruments.length - 1]
        : undefined;
    if (
      activeInstrument &&
      activeInstrument.spentMonthMinor + amountMinor > activeInstrument.monthlyLimitMinor
    ) {
      const remainingEur = (
        Math.max(0, activeInstrument.monthlyLimitMinor - activeInstrument.spentMonthMinor) /
        1_000_000
      ).toFixed(2);
      const msg = `Order exceeds monthly allocation on "${activeInstrument.label}" (€${remainingEur} remaining)`;
      ctx.logAudit({
        principalAccount: principalAcc,
        category: 'CONSENT',
        summary: `Blocked Order #${numericOrderId}: ${msg}`,
        txHash: null,
        payload: { instrumentId: activeInstrument.instrumentId, orderId: numericOrderId, amountMinor },
      });
      throw new ClearanceError('SPEND_INSTRUMENT_MONTHLY_CAP_EXCEEDED', msg, 403);
    }

    const matchingRules = [...ctx.store.spendPolicyRules.values()]
      .filter(
        (r) =>
          r.principalAccount === principalAcc &&
          r.enabled &&
          amountMinor >= r.minAmountMinor &&
          (r.maxAmountMinor === null || amountMinor <= r.maxAmountMinor),
      )
      .sort((a, b) => a.priority - b.priority);

    const hardBlockRule = matchingRules.find((r) => r.action === 'HARD_BLOCK');
    if (hardBlockRule) {
      const msg = `Blocked by spend policy rule "${hardBlockRule.name}"`;
      const trace: HandshakeTraceRecord = {
        traceId: `tr_${randomUUID().slice(0, 8)}`,
        orderRef,
        orderId: numericOrderId,
        principalAccount: principalAcc,
        agentHandle: agent.handle,
        merchantDomain: merchantHost,
        amountMinor,
        currency: rail === 'native_ccd_escrow' ? 'CCD' : rail === 'plt_direct' ? 'EURQ' : 'tEURQ',
        status: 'BLOCKED',
        steps: [
          {
            step: 'domain',
            label: 'Merchant Domain Verified',
            status: 'passed',
            detail: `${merchantHost} matched Ed25519 manifest in ${domainProof.latencyMs}ms`,
          },
          {
            step: 'eligibility',
            label: 'Blocked by Spend Policy',
            status: 'blocked',
            detail: msg,
          },
          { step: 'escrow', label: 'Safe-Deposit Skipped', status: 'pending', detail: '€0.00 locked' },
          { step: 'reveal', label: 'Settlement Aborted', status: 'pending', detail: 'Aborted before payment' },
        ],
        createdAtIso: new Date().toISOString(),
      };
      ctx.store.handshakes.unshift(trace);
      ctx.logAudit({
        principalAccount: principalAcc,
        category: 'CONSENT',
        summary: `Blocked Order #${numericOrderId}: ${msg} (€0.00 spent)`,
        txHash: null,
        payload: { ruleId: hardBlockRule.ruleId, ruleName: hardBlockRule.name, amountMinor },
      });
      throw new ClearanceError('POLICY_RULE_HARD_BLOCK', msg, 403);
    }

    const humanRule = matchingRules.find(
      (r) => r.action === 'REQUIRE_HUMAN_402' && r.ruleId !== 'pol_tier2_cosign',
    );
    const exceedsInstrumentAutoCap = Boolean(
      activeInstrument && amountMinor > activeInstrument.perTxLimitMinor,
    );
    const forceHumanEscalation = Boolean(humanRule || exceedsInstrumentAutoCap);

    let decision = ctx.consentRouter.evaluateOrder({
      receipt: session,
      amountMinor,
      categoryBit: req.body?.categoryBit ?? 1,
      commitSpend: !forceHumanEscalation,
    });

    if (decision.decision !== 'HUMAN_CONSENT_REQUIRED' && forceHumanEscalation) {
      const threshold =
        exceedsInstrumentAutoCap && activeInstrument
          ? activeInstrument.perTxLimitMinor
          : humanRule
            ? Math.max(0, humanRule.minAmountMinor)
            : session.perTxAutoCapMinor;
      const reason =
        exceedsInstrumentAutoCap && activeInstrument
          ? `Order amount exceeds spend instrument "${activeInstrument.label}" per-order limit (€${(activeInstrument.perTxLimitMinor / 1_000_000).toFixed(2)})`
          : `Escalated by spend policy rule "${humanRule!.name}"`;
      decision = {
        decision: 'HUMAN_CONSENT_REQUIRED',
        tier: 2,
        escalationId: `esc_${randomUUID().slice(0, 10)}`,
        reason,
        requiredEntrypoint: 'approve_high_value_order',
        amountMinor,
        thresholdMinor: threshold,
      };
    }

    if (decision.decision === 'HUMAN_CONSENT_REQUIRED') {
      const escalation: ConsentEscalationRecord = {
        escalationId: decision.escalationId,
        orderId: numericOrderId,
        orderRef,
        principalAccount: principalAcc,
        agentId: agent.agentId,
        agentHandle: agent.handle,
        sellerDomain: merchantHost,
        sellerBadgeId: badgeId,
        sellerAccount,
        skuId,
        amountMinor,
        thresholdMinor: decision.thresholdMinor,
        reason: decision.reason,
        status: 'AWAITING_HUMAN_CONSENT',
        approvalTxHash: null,
        reviewerNote: null,
        createdAtIso: new Date().toISOString(),
        resolvedAtIso: null,
      };
      ctx.store.escalations.set(numericOrderId, escalation);

      const trace: HandshakeTraceRecord = {
        traceId: `tr_${randomUUID().slice(0, 8)}`,
        orderRef,
        orderId: numericOrderId,
        principalAccount: principalAcc,
        agentHandle: agent.handle,
        merchantDomain: merchantHost,
        amountMinor,
        currency: 'tEURQ',
        status: 'AWAITING_HUMAN_CONSENT',
        steps: [
          {
            step: 'domain',
            label: 'Merchant Domain Verified',
            status: 'passed',
            detail: `${merchantHost} matched Ed25519 manifest in ${domainProof.latencyMs}ms`,
            proof: { preimageSha256: domainProof.manifestPreimageSha256, badgeId },
          },
          {
            step: 'eligibility',
            label: 'Human Co-Sign Required',
            status: 'paused',
            detail: decision.reason,
            proof: { escalationId: decision.escalationId, entrypoint: 'approve_high_value_order' },
          },
          {
            step: 'escrow',
            label: 'Awaiting Principal Approval',
            status: 'pending',
            detail: `Paused before locking €${(amountMinor / 1_000_000).toFixed(2)} tEURQ`,
          },
          {
            step: 'reveal',
            label: 'Pending Delivery',
            status: 'pending',
            detail: 'Settles after human approval and SHA-256 reveal',
          },
        ],
        createdAtIso: new Date().toISOString(),
      };
      ctx.store.handshakes.unshift(trace);

      ctx.logAudit({
        principalAccount: principalAcc,
        category: 'CONSENT',
        summary: `Paused Order #${numericOrderId} (€${(amountMinor / 1_000_000).toFixed(2)} tEURQ) for human co-sign`,
        txHash: null,
        payload: { escalationId: decision.escalationId, orderId: numericOrderId, amountMinor },
      });
      ctx.emitSse('consent.required', { escalation });

      return reply
        .status(402)
        .header('X-Clearance-Escalation', 'HUMAN_CONSENT_REQUIRED')
        .header('WWW-Authenticate', 'X402-Concordium')
        .send({
          code: 'HUMAN_CONSENT_REQUIRED',
          message: decision.reason,
          status: 402,
          escalation,
          trace,
        });
    }

    // Step 4: Lock funds in dual-rail LockProvider and optionally reveal delivery immediately.
    if (principal.teurqBalanceMinor < amountMinor && rail !== 'native_ccd_escrow') {
      throw new ClearanceError(
        'INSUFFICIENT_BALANCE',
        'Principal tEURQ balance is lower than order amount; use the testnet faucet to top up',
        402,
      );
    }

    const schemaHash =
      merchant?.defaultSchemaHash ?? sha256Hex('{"type":"object","required":["telemetry_records"]}');
    const adapter = ctx.lockProvider.select(rail);
    const locked = await adapter.executeLock({
      orderId: numericOrderId,
      buyerPrincipal: principalAcc,
      subAgentKeyHex: agent.publicKeyHex,
      sellerAccount,
      sellerBadgeId: badgeId,
      sellerDomain: merchantHost,
      amountMinor,
      rail,
      expectedSchemaHash: schemaHash,
      requiredFieldMarker: merchant?.defaultFieldMarker ?? '"telemetry_records":',
      slaDurationSecs: 60,
      nonce: ctx.simulator.nextAccountNonce(principalAcc),
    });

    if (rail === 'plt_direct') {
      ctx.store.escrows.set(locked.record.orderId, locked.record);
    }
    principal.teurqBalanceMinor = Math.max(0, principal.teurqBalanceMinor - amountMinor);
    agent.spentTodayMinor += amountMinor;
    if (activeInstrument) {
      activeInstrument.spentMonthMinor += amountMinor;
    }

    let finalRecord = locked.record;
    let revealTxHash: string | null = null;
    if (req.body?.autoCompleteReveal !== false && rail !== 'plt_direct') {
      const payload = JSON.stringify({
        telemetry_records: [
          { station: 'EGLL', orderId: numericOrderId, sku: skuId, ts: new Date().toISOString() },
        ],
      });
      const digest = sha256Hex(payload);
      ctx.lockProvider.cis2Escrow.commitDelivery(numericOrderId, digest);
      const settled = await ctx.lockProvider.cis2Escrow.revealAndSettle({
        orderId: numericOrderId,
        payloadPreimage: payload,
        schemaHash,
        nonce: ctx.simulator.nextAccountNonce(sellerAccount),
      });
      finalRecord = settled.record;
      revealTxHash = settled.sponsoredTx.transactionHash;
    }

    pendingChallenges.delete(orderRef);

    const trace: HandshakeTraceRecord = {
      traceId: `tr_${randomUUID().slice(0, 8)}`,
      orderRef,
      orderId: numericOrderId,
      principalAccount: principalAcc,
      agentHandle: agent.handle,
      merchantDomain: merchantHost,
      amountMinor,
      currency: rail === 'native_ccd_escrow' ? 'CCD' : rail === 'plt_direct' ? 'EURQ' : 'tEURQ',
      status:
        finalRecord.status === 'Released' || finalRecord.status === 'DirectSettled'
          ? 'SETTLED'
          : 'LOCKED',
      steps: [
        {
          step: 'domain',
          label: 'Merchant Domain Verified',
          status: 'passed',
          detail: `${merchantHost} verified against CIS-8004 ${badgeId} (${domainProof.latencyMs}ms)`,
          proof: { badgeId, preimageSha256: domainProof.manifestPreimageSha256 },
        },
        {
          step: 'eligibility',
          label: 'Eligibility Verified (Zero PII)',
          status: 'passed',
          detail: zkDetail,
          proof: zkProofSummary,
        },
        {
          step: 'escrow',
          label: rail === 'plt_direct' ? 'Direct PLT Transfer' : 'Safe-Deposit Locked',
          status: 'passed',
          detail: `€${(amountMinor / 1_000_000).toFixed(2)} via ${rail} (€0.00 user gas, sponsored)`,
          proof: { lockTxHash: locked.sponsoredTx.transactionHash },
        },
        {
          step: 'reveal',
          label:
            finalRecord.status === 'Released'
              ? 'Payload Revealed & Settled'
              : finalRecord.status === 'DirectSettled'
                ? 'Settled Account-to-Account'
                : 'Awaiting Merchant Reveal',
          status:
            finalRecord.status === 'Released' || finalRecord.status === 'DirectSettled'
              ? 'passed'
              : 'pending',
          detail:
            finalRecord.status === 'Released'
              ? `SHA-256 matched on-chain; funds released to ${merchantHost}`
              : finalRecord.status === 'DirectSettled'
                ? 'Sponsored PLT tokenUpdate finalized'
                : '60s SLA timer active in safe-deposit vault',
          proof: finalRecord.revealedPayloadSha256
            ? { payloadSha256: finalRecord.revealedPayloadSha256, settleTxHash: revealTxHash ?? '' }
            : undefined,
        },
      ],
      createdAtIso: new Date().toISOString(),
    };
    ctx.store.handshakes.unshift(trace);

    ctx.logAudit({
      principalAccount: principalAcc,
      category: 'ESCROW',
      summary: `Order #${numericOrderId} (€${(amountMinor / 1_000_000).toFixed(2)}) ${finalRecord.status} with ${merchantHost}`,
      txHash: finalRecord.settleTxHash ?? finalRecord.lockTxHash,
      payload: { orderId: numericOrderId, rail, status: finalRecord.status, amountMinor },
    });
    ctx.emitSse('checkout.updated', { trace, escrow: finalRecord });

    return reply
      .status(200)
      .header('X-Payment-Response', finalRecord.settleTxHash ?? finalRecord.lockTxHash)
      .send({
        status: finalRecord.status,
        decision: 'AUTO_APPROVED_ZK_SESSION',
        orderId: numericOrderId,
        orderRef,
        domainProof,
        escrow: finalRecord,
        sponsoredTx: locked.sponsoredTx,
        trace,
        regulatoryShield: REGULATORY_CITATIONS.ukOnlineSafetyAct,
      });
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/x402/consent', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    return { escalations: ctx.store.getEscalationsByPrincipal(account) };
  });

  app.post<{ Params: { orderId: string }; Body: { principalAccount?: string; reviewerNote?: string } }>(
    '/api/v1/x402/consent/:orderId/approve',
    async (req, reply) => {
      const orderId = Number(req.params.orderId);
      const escalation = ctx.store.escalations.get(orderId);
      if (!escalation) {
        return reply.status(404).send({
          code: 'ESCALATION_NOT_FOUND',
          message: `Consent escalation for order ${orderId} not found`,
          status: 404,
        });
      }
      if (escalation.status !== 'AWAITING_HUMAN_CONSENT') {
        return reply.status(409).send({
          code: 'ESCALATION_ALREADY_RESOLVED',
          message: `Order ${orderId} is already ${escalation.status}`,
          status: 409,
        });
      }

      const principal = ctx.store.principals.get(escalation.principalAccount)!;
      if (principal.globalKillSwitch) {
        throw new ClearanceError(
          'SWARM_KILL_SWITCH_ACTIVE',
          'Cannot approve order while swarm kill switch is active',
          403,
        );
      }

      const approvalTx = ctx.sponsor.cosignTransaction({
        txType: 'updateContract',
        sender: escalation.principalAccount,
        nonce: ctx.simulator.nextAccountNonce(escalation.principalAccount),
        expiry: TransactionExpiryWindow.secondsFromNow(35),
        contract: { index: ctx.config.contracts.swarmRegistry, subindex: 0n },
        entrypoint: 'clearance_swarm_registry.approve_high_value_order',
        parameterHex: Buffer.from(
          JSON.stringify({ orderId, amountMinor: escalation.amountMinor }),
        ).toString('hex'),
        energy: 20_000n,
      });

      const agent = ctx.store.subAgents.get(escalation.agentId);
      const schemaHash = sha256Hex('{"type":"object","required":["telemetry_records"]}');
      const locked = await ctx.lockProvider.cis2Escrow.executeLock({
        orderId,
        buyerPrincipal: escalation.principalAccount,
        subAgentKeyHex: agent?.publicKeyHex ?? '00'.repeat(32),
        sellerAccount: escalation.sellerAccount,
        sellerBadgeId: escalation.sellerBadgeId,
        sellerDomain: escalation.sellerDomain,
        amountMinor: escalation.amountMinor,
        rail: 'cis2_teurq_escrow',
        expectedSchemaHash: schemaHash,
        requiredFieldMarker: '"telemetry_records":',
        slaDurationSecs: 90,
        nonce: ctx.simulator.nextAccountNonce(escalation.principalAccount),
      });

      principal.teurqBalanceMinor = Math.max(0, principal.teurqBalanceMinor - escalation.amountMinor);
      if (agent) {
        agent.spentTodayMinor += escalation.amountMinor;
        const matchingInsts = [...ctx.store.spendInstruments.values()].filter(
          (inst) =>
            inst.principalAccount === escalation.principalAccount &&
            inst.assignedAgentHandle.replace(/^@/, '') === agent.handle.replace(/^@/, '') &&
            inst.rail === 'cis2_teurq_escrow' &&
            inst.status === 'Active',
        );
        const latestInst = matchingInsts[matchingInsts.length - 1];
        if (latestInst) {
          latestInst.spentMonthMinor += escalation.amountMinor;
        }
      }
      const reviewerNote = req.body?.reviewerNote?.trim() || null;
      escalation.status = 'APPROVED';
      escalation.approvalTxHash = approvalTx.transactionHash;
      escalation.reviewerNote = reviewerNote;
      escalation.resolvedAtIso = new Date().toISOString();

      const matchingTrace = ctx.store.handshakes.find((h) => h.orderId === orderId);
      if (matchingTrace) {
        matchingTrace.status = 'LOCKED';
        matchingTrace.steps[1] = {
          step: 'eligibility',
          label: 'Principal Co-Signed (Sponsored)',
          status: 'passed',
          detail: 'Approved via sponsored approve_high_value_order (€0.00 user gas)',
          proof: { approvalTxHash: approvalTx.transactionHash },
        };
        matchingTrace.steps[2] = {
          step: 'escrow',
          label: 'Safe-Deposit Locked',
          status: 'passed',
          detail: `Locked €${(escalation.amountMinor / 1_000_000).toFixed(2)} tEURQ (90s SLA window)`,
          proof: { lockTxHash: locked.sponsoredTx.transactionHash },
        };
      }

      ctx.logAudit({
        principalAccount: escalation.principalAccount,
        category: 'CONSENT',
        summary: `Principal co-signed Order #${orderId} (€${(escalation.amountMinor / 1_000_000).toFixed(2)} tEURQ, €0.00 user gas)`,
        txHash: approvalTx.transactionHash,
        resource: `order:#${orderId}`,
        payload: { orderId, lockTxHash: locked.sponsoredTx.transactionHash, reviewerNote },
      });
      ctx.emitSse('consent.approved', { escalation, escrow: locked.record });

      return { status: 'APPROVED', escalation, approvalTx, escrow: locked.record };
    },
  );

  app.post<{ Params: { orderId: string }; Body: { reviewerNote?: string } }>(
    '/api/v1/x402/consent/:orderId/reject',
    async (req, reply) => {
      const orderId = Number(req.params.orderId);
      const escalation = ctx.store.escalations.get(orderId);
      if (!escalation) {
        return reply.status(404).send({ code: 'ESCALATION_NOT_FOUND', message: 'Not found', status: 404 });
      }
      const reviewerNote = req.body?.reviewerNote?.trim() || null;
      escalation.status = 'REJECTED';
      escalation.reviewerNote = reviewerNote;
      escalation.resolvedAtIso = new Date().toISOString();
      const trace = ctx.store.handshakes.find((h) => h.orderId === orderId);
      if (trace) {
        trace.status = 'BLOCKED';
        trace.steps[1] = {
          step: 'eligibility',
          label: 'Rejected by Principal',
          status: 'blocked',
          detail: reviewerNote
            ? `Rejected by operator: ${reviewerNote}`
            : 'Operator rejected high-value escalation (€0.00 tEURQ spent)',
        };
      }
      ctx.logAudit({
        principalAccount: escalation.principalAccount,
        category: 'CONSENT',
        summary: `Principal rejected Order #${orderId} (€0.00 tEURQ moved)`,
        txHash: null,
        resource: `order:#${orderId}`,
        payload: { orderId, status: 'REJECTED', reviewerNote },
      });
      return { status: 'REJECTED', escalation };
    },
  );

  app.post<{ Body: { command: string; principalAccount?: string } }>(
    '/api/v1/swarm/dispatch',
    async (req, reply) => {
      const raw = (req.body?.command ?? '').trim();
      const principalAccount = ctx.getPrincipalOrDefault(req.body?.principalAccount);

      if (raw.startsWith('/buy')) {
        const agentMatch = /@([a-zA-Z0-9_-]+)/.exec(raw);
        const amountMatch = /(\d+(?:\.\d{1,2})?)\s*(?:teurq|eur|€)?$/i.exec(raw) ??
          /--amount\s+(\d+(?:\.\d{1,2})?)/i.exec(raw) ??
          /for\s+(\d+(?:\.\d{1,2})?)/i.exec(raw);
        const domainMatch = /from\s+([a-z0-9.-]+)/i.exec(raw) ??
          /https?:\/\/([a-z0-9.-]+)/i.exec(raw);

        const amountMinor = Math.round(Number(amountMatch?.[1] ?? '15') * 1_000_000);
        const merchantDomain = domainMatch?.[1] ?? 'acme-data.io';
        const agentId = agentMatch?.[1] ?? 'sub-agent-base-01';

        const injected = await app.inject({
          method: 'POST',
          url: '/api/v1/x402/checkout',
          payload: {
            principalAccount,
            agentId,
            merchantDomain,
            amountMinor,
            useStandingSession: true,
            autoCompleteReveal: true,
          },
        });
        return reply.status(injected.statusCode).send(injected.json());
      }

      if (raw.startsWith('/revoke')) {
        const agentMatch = /@([a-zA-Z0-9_-]+)/.exec(raw);
        if (agentMatch) {
          const injected = await app.inject({
            method: 'POST',
            url: `/api/v1/swarm/agents/${agentMatch[1]}/revoke`,
            payload: { principalAccount, reason: 'Revoked from command composer' },
          });
          return reply.status(injected.statusCode).send(injected.json());
        }
        const injected = await app.inject({
          method: 'POST',
          url: '/api/v1/swarm/kill-switch',
          payload: { principalAccount, reason: 'Kill switch executed via /revoke all' },
        });
        return reply.status(injected.statusCode).send(injected.json());
      }

      if (raw.startsWith('/attack')) {
        const target = raw.split(/\s+/)[1] ?? 'phishing-domain';
        const injected = await app.inject({
          method: 'POST',
          url: `/api/v1/red-team/attack/${encodeURIComponent(target)}`,
          payload: { principalAccount },
        });
        return reply.status(injected.statusCode).send(injected.json());
      }

      return reply.status(400).send({
        code: 'UNKNOWN_COMMAND',
        message: 'Supported commands: /buy @agent from domain for <amount> tEURQ, /revoke @agent, /attack <scenario>',
        status: 400,
      });
    },
  );
}
