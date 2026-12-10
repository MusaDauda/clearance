import { createHash, randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  buildComplianceZkStatement,
  buildScopedZkChallenge,
  canonicalizeJson,
  ClearanceError,
  type ConcordiumLiveBridge,
  type SettlementRailKind,
} from '@clearance/sdk';
import type { LiveCheckoutStore } from '../db/live-checkout.js';

const uint64Pattern = /^(?:0|[1-9][0-9]{0,19})$/;
const hex64Pattern = /^[0-9a-f]{64}$/;

export function registerLiveCheckoutRoutes(
  app: FastifyInstance,
  store: LiveCheckoutStore,
  liveChain: ConcordiumLiveBridge,
  authenticatedAccount: (req: FastifyRequest) => Promise<string>,
  contracts: { escrow: bigint; teurq: bigint; cis8004: bigint; swarm?: bigint },
) {
  app.get('/api/v1/policies', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const [policy, spendRules] = await Promise.all([
      store.getOrInitPolicy(account),
      store.listRules(account),
    ]);
    return reply.header('Cache-Control', 'no-store').send({
      principalAccount: account,
      autoSpendCapMinor: policy.auto_spend_cap_minor,
      dailySwarmCapMinor: policy.daily_swarm_cap_minor,
      minimumAgeYears: policy.minimum_age_years,
      allowedCountries: policy.allowed_countries,
      paused: policy.paused,
      killSwitchEpoch: policy.kill_switch_epoch,
      spendRules: spendRules.map((r) => ({
        ruleId: r.rule_id,
        name: r.name,
        priority: r.priority,
        minAmountMinor: r.min_amount_minor,
        maxAmountMinor: r.max_amount_minor,
        categories: r.categories,
        action: r.action,
        approverRole: r.approver_role,
        enabled: r.enabled,
      })),
    });
  });

  app.patch<{
    Body: {
      autoSpendCapMinor?: string;
      dailySwarmCapMinor?: string;
      paused?: boolean;
      kill?: boolean;
    };
  }>('/api/v1/policies', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const body = req.body ?? {};
    if (body.autoSpendCapMinor !== undefined && !uint64Pattern.test(body.autoSpendCapMinor)) {
      throw new ClearanceError('INVALID_POLICY_CAP', 'Expected unsigned integer autoSpendCapMinor', 400);
    }
    if (body.dailySwarmCapMinor !== undefined && !uint64Pattern.test(body.dailySwarmCapMinor)) {
      throw new ClearanceError('INVALID_POLICY_CAP', 'Expected unsigned integer dailySwarmCapMinor', 400);
    }
    const current = await store.getOrInitPolicy(account);
    const updated = await store.updatePolicy(account, {
      autoSpendCapMinor: body.autoSpendCapMinor,
      dailySwarmCapMinor: body.dailySwarmCapMinor,
      paused: body.paused,
      killSwitchEpoch: body.kill ? current.kill_switch_epoch + 1 : undefined,
    });
    return reply.header('Cache-Control', 'no-store').send({
      principalAccount: account,
      autoSpendCapMinor: updated.auto_spend_cap_minor,
      dailySwarmCapMinor: updated.daily_swarm_cap_minor,
      paused: updated.paused,
      killSwitchEpoch: updated.kill_switch_epoch,
    });
  });

  app.post<{
    Body: {
      name?: string;
      minAmountMinor?: string;
      maxAmountMinor?: string | null;
      categories?: string[];
      action?: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
      approverRole?: string;
    };
  }>('/api/v1/policies/rules', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const name = (req.body?.name ?? '').trim();
    if (!name) {
      throw new ClearanceError('INVALID_RULE_NAME', 'Policy rule name is required', 400);
    }
    const minAmountMinor = req.body?.minAmountMinor ?? '0';
    const maxAmountMinor = req.body?.maxAmountMinor ?? null;
    if (!uint64Pattern.test(minAmountMinor) || (maxAmountMinor !== null && !uint64Pattern.test(maxAmountMinor))) {
      throw new ClearanceError('INVALID_RULE_RANGE', 'Rule amounts must be unsigned integer minor units', 400);
    }
    if (maxAmountMinor !== null && BigInt(maxAmountMinor) < BigInt(minAmountMinor)) {
      throw new ClearanceError('INVALID_RULE_RANGE', 'maxAmountMinor must be >= minAmountMinor', 400);
    }
    const action = req.body?.action;
    if (action !== 'AUTO_APPROVE_ZK' && action !== 'REQUIRE_HUMAN_402' && action !== 'HARD_BLOCK') {
      throw new ClearanceError('INVALID_RULE_ACTION', 'Unsupported policy rule action', 400);
    }
    const rule = await store.createRule(account, {
      name,
      minAmountMinor,
      maxAmountMinor,
      categories: req.body?.categories?.length ? req.body.categories : ['Market Data'],
      action,
      approverRole: (req.body?.approverRole ?? 'Treasury Principal').trim() || 'Treasury Principal',
    });
    return reply.header('Cache-Control', 'no-store').send({
      ruleId: rule.rule_id,
      name: rule.name,
      priority: rule.priority,
      minAmountMinor: rule.min_amount_minor,
      maxAmountMinor: rule.max_amount_minor,
      categories: rule.categories,
      action: rule.action,
      approverRole: rule.approver_role,
      enabled: rule.enabled,
    });
  });

  app.post<{
    Body: {
      orderId?: string;
      agentId?: string;
      merchantDomain?: string;
      sellerAccount?: string;
      sellerBadgeId?: string;
      skuId?: string;
      amountMinor?: string;
      settlementRail?: SettlementRailKind;
      killSwitchEpoch?: number;
      useStandingSession?: boolean;
    };
  }>('/api/v1/x402/checkout', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const body = req.body ?? {};
    const [policy, rules] = await Promise.all([
      store.getOrInitPolicy(account),
      store.listRules(account),
    ]);

    if (policy.paused) {
      throw new ClearanceError('POLICY_PAUSED', 'Swarm spending is currently paused by policy', 403);
    }
    if (body.killSwitchEpoch !== undefined && body.killSwitchEpoch !== policy.kill_switch_epoch) {
      throw new ClearanceError('SWARM_KILL_SWITCH_ACTIVE', 'The swarm kill switch invalidated this agent epoch', 403);
    }

    const amountMinor = body.amountMinor ?? '';
    if (!uint64Pattern.test(amountMinor) || BigInt(amountMinor) <= 0n) {
      throw new ClearanceError('INVALID_CHECKOUT_AMOUNT', 'Expected positive integer amountMinor string', 400);
    }
    const amountBig = BigInt(amountMinor);
    const merchantDomain = (body.merchantDomain ?? '').trim().toLowerCase();
    const sellerAccount = (body.sellerAccount ?? '').trim();
    const sellerBadgeId = (body.sellerBadgeId ?? '').trim();
    const skuId = (body.skuId ?? 'sku_market_telemetry_feed').trim();
    const agentKey = (body.agentId ?? 'sub-agent-base-01').replace(/^@/, '').trim();
    const rail: SettlementRailKind = body.settlementRail ?? 'cis2_teurq_escrow';

    if (!merchantDomain || !sellerAccount || !sellerBadgeId) {
      throw new ClearanceError('INVALID_CHECKOUT_INTENT', 'merchantDomain, sellerAccount, and sellerBadgeId are required', 400);
    }

    const matchedRule = rules.find((r) => {
      if (!r.enabled) return false;
      const min = BigInt(r.min_amount_minor);
      const max = r.max_amount_minor ? BigInt(r.max_amount_minor) : null;
      return amountBig >= min && (max === null || amountBig <= max);
    });
    if (matchedRule?.action === 'HARD_BLOCK') {
      throw new ClearanceError('SPEND_POLICY_BLOCKED', `Blocked by spend policy rule: ${matchedRule.name}`, 403);
    }
    const requiresHumanApproval =
      matchedRule?.action === 'REQUIRE_HUMAN_402' || amountBig > BigInt(policy.auto_spend_cap_minor);

    const quoteSha256 = createHash('sha256')
      .update(canonicalizeJson({ merchantDomain, sellerAccount, sellerBadgeId, skuId, amountMinor, settlementRail: rail }))
      .digest('hex');

    if (!body.orderId) {
      const snapshot = await liveChain.getConsensusSnapshot();
      const numericOrderId = String(Date.now() * 1000 + randomInt(0, 999));
      const orderId = `ord_${numericOrderId}`;
      const zkChallengeHash = buildScopedZkChallenge({
        recentBlockHash: snapshot.lastFinalizedBlock,
        sellerBadgeId,
        orderId,
        amountMinor: Number(amountBig <= BigInt(Number.MAX_SAFE_INTEGER) ? amountBig : 0n),
      });
      const expiresAt = new Date(Date.now() + 180_000);
      await store.createChallenge(account, {
        order_id: orderId,
        numeric_order_id: numericOrderId,
        agent_key: agentKey,
        merchant_domain: merchantDomain,
        seller_account: sellerAccount,
        seller_badge_id: sellerBadgeId,
        sku_id: skuId,
        amount_minor: amountMinor,
        settlement_rail: rail,
        quote_sha256: quoteSha256,
        recent_block_hash: snapshot.lastFinalizedBlock,
        recent_block_height: String(snapshot.lastFinalizedBlockHeight),
        zk_challenge_hash: zkChallengeHash,
        expires_at: expiresAt,
      });

      return reply
        .status(402)
        .header('WWW-Authenticate', 'X402-Concordium')
        .header('Cache-Control', 'no-store')
        .send({
          code: 'PAYMENT_AND_ZK_REQUIRED',
          challenge: {
            x402Version: '1.0',
            orderId,
            numericOrderId,
            skuId,
            amountMinor,
            currency: rail === 'native_ccd_escrow' ? 'CCD' : rail === 'plt_direct' ? 'EURQ' : 'tEURQ',
            settlementRail: rail,
            sellerDomain: merchantDomain,
            sellerBadgeId,
            sellerAccount,
            escrowContract: `${contracts.escrow},0`,
            tokenContract: `${contracts.teurq},0`,
            recentBlockHash: snapshot.lastFinalizedBlock,
            recentBlockHeight: snapshot.lastFinalizedBlockHeight,
            zkChallengeHash,
            quoteSha256,
            requiredZkStatements: buildComplianceZkStatement({
              minimumAgeYears: policy.minimum_age_years,
              allowedCountries: policy.allowed_countries,
            }),
            expiresAtIso: expiresAt.toISOString(),
          },
        });
    }

    const challenge = await store.getChallenge(account, body.orderId);
    if (!challenge) {
      throw new ClearanceError('CHALLENGE_NOT_FOUND', 'No matching x402 challenge found', 404);
    }
    if (challenge.expires_at.getTime() <= Date.now()) {
      await store.recordDecision(account, challenge.order_id, 'expired');
      throw new ClearanceError('CHALLENGE_EXPIRED', 'The x402 challenge has expired', 409);
    }
    if (challenge.state === 'rejected') {
      throw new ClearanceError('ORDER_REJECTED', 'This order was explicitly rejected', 403);
    }
    if (challenge.quote_sha256 !== quoteSha256) {
      throw new ClearanceError('QUOTE_MISMATCH', 'Order terms or quote changed after challenge creation', 409);
    }

    if (requiresHumanApproval && challenge.state !== 'approved' && challenge.state !== 'settled') {
      await store.recordDecision(account, challenge.order_id, 'pending_approval');
      return reply.status(202).header('Cache-Control', 'no-store').send({
        status: 'pending_approval',
        orderId: challenge.order_id,
        numericOrderId: challenge.numeric_order_id,
        amountMinor: challenge.amount_minor,
        requiresHumanApproval: true,
        autoSpendCapMinor: policy.auto_spend_cap_minor,
      });
    }

    if (challenge.state === 'challenged') {
      await store.recordDecision(account, challenge.order_id, 'approved');
    }

    return reply.header('Cache-Control', 'no-store').send({
      status: 'authorized',
      orderId: challenge.order_id,
      numericOrderId: challenge.numeric_order_id,
      amountMinor: challenge.amount_minor,
      settlementRail: challenge.settlement_rail,
      quoteSha256: challenge.quote_sha256,
      approvalTxHash: challenge.approval_tx_hash,
    });
  });

  app.post<{
    Params: { orderId: string };
    Body: { decision?: 'approved' | 'rejected'; approvalTxHash?: string };
  }>('/api/v1/x402/checkout/:orderId/approve', async (req, reply) => {
    const account = await authenticatedAccount(req);
    const decision = req.body?.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new ClearanceError('INVALID_DECISION', 'Decision must be approved or rejected', 400);
    }
    const approvalTxHash = req.body?.approvalTxHash;
    if (decision === 'approved') {
      if (typeof approvalTxHash !== 'string' || !hex64Pattern.test(approvalTxHash)) {
        throw new ClearanceError('APPROVAL_TX_REQUIRED', 'Approving an order requires a 64-hex Concordium approval transaction hash', 400);
      }
      const tx = await liveChain.lookupTransaction(approvalTxHash);
      const expectedTarget = contracts.swarm && contracts.swarm > 0n ? `<${contracts.swarm}, 0>` : null;
      if (!tx.foundOnChain || tx.status !== 'finalized' || tx.executionOutcome !== 'success' ||
          tx.sender !== account || tx.entrypoint !== 'clearance_swarm_registry.approve_high_value_order' ||
          (expectedTarget && tx.target !== expectedTarget)) {
        throw new ClearanceError('APPROVAL_TX_INVALID', 'Approval transaction is not a finalized approve_high_value_order call by this wallet', 409);
      }
    } else if (approvalTxHash !== undefined && !hex64Pattern.test(approvalTxHash)) {
      throw new ClearanceError('INVALID_APPROVAL_TX', 'Expected 64-hex approval transaction hash', 400);
    }
    const challenge = await store.getChallenge(account, req.params.orderId);
    if (!challenge) {
      throw new ClearanceError('CHALLENGE_NOT_FOUND', 'No matching x402 challenge found', 404);
    }
    if (challenge.expires_at.getTime() <= Date.now()) {
      await store.recordDecision(account, challenge.order_id, 'expired');
      throw new ClearanceError('CHALLENGE_EXPIRED', 'The x402 challenge has expired', 409);
    }
    const updated = await store.recordDecision(account, challenge.order_id, decision, approvalTxHash);
    return reply.header('Cache-Control', 'no-store').send({
      orderId: updated.order_id,
      state: updated.state,
      approvalTxHash: updated.approval_tx_hash,
    });
  });
}
