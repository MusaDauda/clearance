import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearanceError, type ConcordiumLiveBridge } from '@clearance/sdk';
import type {
  LiveChallengeRecord,
  LiveChallengeState,
  LiveCheckoutStore,
  LivePolicyRecord,
  LiveSpendRuleRecord,
} from '../src/db/live-checkout.js';
import { registerLiveCheckoutRoutes } from '../src/routes/live-checkout.js';

const principal = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const seller = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';

function createMemoryCheckoutStore() {
  let policy: LivePolicyRecord = {
    principal_account: principal,
    auto_spend_cap_minor: '100000',
    daily_swarm_cap_minor: '1000000',
    minimum_age_years: 18,
    allowed_countries: ['GB', 'DE'],
    paused: false,
    kill_switch_epoch: 1,
    updated_at: new Date(),
  };
  const rules: LiveSpendRuleRecord[] = [];
  const challenges = new Map<string, LiveChallengeRecord>();

  return {
    async getOrInitPolicy() {
      return policy;
    },
    async updatePolicy(
      _p: string,
      patch: Partial<{ autoSpendCapMinor: string; dailySwarmCapMinor: string; paused: boolean; killSwitchEpoch: number }>,
    ) {
      policy = {
        ...policy,
        auto_spend_cap_minor: patch.autoSpendCapMinor ?? policy.auto_spend_cap_minor,
        daily_swarm_cap_minor: patch.dailySwarmCapMinor ?? policy.daily_swarm_cap_minor,
        paused: patch.paused ?? policy.paused,
        kill_switch_epoch: patch.killSwitchEpoch ?? policy.kill_switch_epoch,
        updated_at: new Date(),
      };
      return policy;
    },
    async listRules() {
      return rules;
    },
    async createRule(_p: string, input: {
      name: string;
      minAmountMinor: string;
      maxAmountMinor: string | null;
      categories: string[];
      action: 'AUTO_APPROVE_ZK' | 'REQUIRE_HUMAN_402' | 'HARD_BLOCK';
      approverRole: string;
    }) {
      const rule: LiveSpendRuleRecord = {
        rule_id: randomUUID(),
        principal_account: principal,
        name: input.name,
        priority: rules.length + 1,
        min_amount_minor: input.minAmountMinor,
        max_amount_minor: input.maxAmountMinor,
        categories: input.categories,
        action: input.action,
        approver_role: input.approverRole,
        enabled: true,
        updated_at: new Date(),
      };
      rules.push(rule);
      return rule;
    },
    async createChallenge(
      _p: string,
      input: Omit<LiveChallengeRecord, 'principal_account' | 'state' | 'approval_tx_hash' | 'created_at' | 'updated_at'>,
    ) {
      const rec: LiveChallengeRecord = {
        ...input,
        principal_account: principal,
        state: 'challenged',
        approval_tx_hash: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      challenges.set(rec.order_id, rec);
      return rec;
    },
    async getChallenge(_p: string, orderId: string) {
      return challenges.get(orderId) ?? null;
    },
    async recordDecision(_p: string, orderId: string, state: LiveChallengeState, approvalTxHash?: string) {
      const rec = challenges.get(orderId);
      if (!rec) throw new ClearanceError('CHALLENGE_NOT_FOUND', 'Missing challenge', 404);
      const updated = { ...rec, state, approval_tx_hash: approvalTxHash ?? rec.approval_tx_hash, updated_at: new Date() };
      challenges.set(orderId, updated);
      return updated;
    },
    challenges,
  };
}

let app: ReturnType<typeof Fastify> | null = null;

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

describe('live x402 checkout and policy routes', () => {
  function setup() {
    app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: (err as Error).message });
    });
    const store = createMemoryCheckoutStore();
    const liveChain = {
      getConsensusSnapshot: vi.fn().mockResolvedValue({
        lastFinalizedBlock: 'aa'.repeat(32),
        lastFinalizedBlockHeight: 123456,
      }),
      lookupTransaction: vi.fn().mockResolvedValue({
        foundOnChain: true,
        status: 'finalized',
        executionOutcome: 'success',
        sender: principal,
        target: '<13377, 0>',
        entrypoint: 'clearance_swarm_registry.approve_high_value_order',
      }),
    } as unknown as ConcordiumLiveBridge;
    registerLiveCheckoutRoutes(app, store as unknown as LiveCheckoutStore, liveChain, async () => principal, {
      escrow: 13378n,
      teurq: 13358n,
      cis8004: 12802n,
      swarm: 13377n,
    });
    return { app, store };
  }

  it('enforces below-cap auto authorization, over-cap human approval, quote binding, and rejection', async () => {
    const { app: server } = setup();
    const baseBody = {
      merchantDomain: 'acme-data.io',
      sellerAccount: seller,
      sellerBadgeId: '8b08000000000000',
      skuId: 'sku_feed',
    };

    // 1. At-cap (100000) -> 402 challenge -> 200 authorized
    const c1 = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, amountMinor: '100000' },
    });
    expect(c1.statusCode).toBe(402);
    const order1 = c1.json().challenge.orderId;

    // Changed quote fails
    const badQuote = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, orderId: order1, amountMinor: '99999' },
    });
    expect(badQuote.statusCode).toBe(409);
    expect(badQuote.json().code).toBe('QUOTE_MISMATCH');

    const ok1 = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, orderId: order1, amountMinor: '100000' },
    });
    expect(ok1.statusCode).toBe(200);
    expect(ok1.json().status).toBe('authorized');

    // 2. Over-cap (150000) -> 402 challenge -> 202 pending_approval -> approve -> 200 authorized
    const c2 = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, amountMinor: '150000' },
    });
    expect(c2.statusCode).toBe(402);
    const order2 = c2.json().challenge.orderId;

    const pending = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, orderId: order2, amountMinor: '150000' },
    });
    expect(pending.statusCode).toBe(202);
    expect(pending.json().status).toBe('pending_approval');

    const approve = await server.inject({
      method: 'POST',
      url: `/api/v1/x402/checkout/${order2}/approve`,
      payload: { decision: 'approved', approvalTxHash: 'bb'.repeat(32) },
    });
    expect(approve.statusCode).toBe(200);
    expect(approve.json().state).toBe('approved');

    const ok2 = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, orderId: order2, amountMinor: '150000' },
    });
    expect(ok2.statusCode).toBe(200);
    expect(ok2.json().approvalTxHash).toBe('bb'.repeat(32));

    // 3. Explicit rejection blocks subsequent payment
    const c3 = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, amountMinor: '150000' },
    });
    const order3 = c3.json().challenge.orderId;
    await server.inject({
      method: 'POST',
      url: `/api/v1/x402/checkout/${order3}/approve`,
      payload: { decision: 'rejected' },
    });
    const denied = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, orderId: order3, amountMinor: '150000' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('ORDER_REJECTED');
  });

  it('blocks paused policies, stale kill-switch epochs, and expired challenges', async () => {
    const { app: server, store } = setup();
    const baseBody = {
      merchantDomain: 'acme-data.io',
      sellerAccount: seller,
      sellerBadgeId: '8b08000000000000',
      amountMinor: '50000',
    };

    const c = await server.inject({ method: 'POST', url: '/api/v1/x402/checkout', payload: baseBody });
    const orderId = c.json().challenge.orderId;
    store.challenges.get(orderId)!.expires_at = new Date(Date.now() - 1000);

    const expired = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, orderId },
    });
    expect(expired.statusCode).toBe(409);
    expect(expired.json().code).toBe('CHALLENGE_EXPIRED');

    await server.inject({ method: 'PATCH', url: '/api/v1/policies', payload: { kill: true } });
    const staleEpoch = await server.inject({
      method: 'POST',
      url: '/api/v1/x402/checkout',
      payload: { ...baseBody, killSwitchEpoch: 1 },
    });
    expect(staleEpoch.statusCode).toBe(403);
    expect(staleEpoch.json().code).toBe('SWARM_KILL_SWITCH_ACTIVE');

    await server.inject({ method: 'PATCH', url: '/api/v1/policies', payload: { paused: true } });
    const paused = await server.inject({ method: 'POST', url: '/api/v1/x402/checkout', payload: baseBody });
    expect(paused.statusCode).toBe(403);
    expect(paused.json().code).toBe('POLICY_PAUSED');
  });
});
