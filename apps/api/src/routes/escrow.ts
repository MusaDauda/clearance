import type { FastifyInstance } from 'fastify';
import { sha256Hex, type SettlementRailKind } from '@clearance/sdk';
import type { ApiContext } from '../context.js';

export async function registerEscrowRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get<{ Querystring: { principal?: string } }>('/api/v1/escrow', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const nowMs = Date.now();
    const records = ctx.store.getEscrowsByPrincipal(account).map((r) => {
      const totalSecs = Math.max(
        1,
        Math.round((Date.parse(r.deadlineIso) - Date.parse(r.lockedAtIso)) / 1000),
      );
      const remainingSecs =
        r.status === 'Locked' || r.status === 'Committed'
          ? Math.max(0, Math.round((Date.parse(r.deadlineIso) - nowMs) / 1000))
          : 0;
      return {
        ...r,
        slaTotalSeconds: totalSecs,
        slaRemainingSeconds: remainingSecs,
        refundable: (r.status === 'Locked' || r.status === 'Committed') && nowMs > Date.parse(r.deadlineIso),
      };
    });
    return {
      escrows: records,
      contract: `${ctx.config.contracts.escrow},0`,
      tokenContract: `${ctx.config.contracts.cis2Teurq},0`,
    };
  });

  app.post<{ Body: { principalAccount?: string; amountMinor?: number } }>(
    '/api/v1/escrow/faucet-mint',
    async (req, reply) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/onboarding/faucet',
        payload: req.body ?? {},
      });
      return reply.status(res.statusCode).send(res.json());
    },
  );

  app.post<{ Body: { principalAccount?: string } }>(
    '/api/v1/escrow/reap-expired',
    async (req) => {
      const principalFilter = req.body?.principalAccount?.trim() || undefined;
      return ctx.slaWatcher.reapExpired(principalFilter);
    },
  );

  app.get('/api/v1/escrow/watcher', async () => {
    return ctx.slaWatcher.getStatus();
  });

  app.post<{ Body: { enabled: boolean; intervalMs?: number } }>(
    '/api/v1/escrow/watcher',
    async (req) => {
      return ctx.slaWatcher.configure({
        enabled: Boolean(req.body?.enabled),
        intervalMs: req.body?.intervalMs,
      });
    },
  );

  app.post<{
    Body: {
      principalAccount?: string;
      agentId?: string;
      sellerDomain?: string;
      amountMinor: number;
      rail?: SettlementRailKind;
      slaDurationSecs?: number;
      requiredFieldMarker?: string;
      expectedSchemaHash?: string;
    };
  }>('/api/v1/escrow/lock', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const merchant = ctx.merchants.get(req.body.sellerDomain ?? 'acme-data.io') ?? ctx.merchants.get('acme-data.io')!;
    const rail = req.body.rail ?? 'cis2_teurq_escrow';
    const orderId = ctx.store.allocateOrderId();
    const agent = ctx.store.subAgents.get((req.body.agentId ?? 'sub-agent-base-01').replace(/^@/, ''));
    const schemaHash = req.body.expectedSchemaHash ?? merchant.defaultSchemaHash;

    const adapter = ctx.lockProvider.select(rail);
    const { record, sponsoredTx } = await adapter.executeLock({
      orderId,
      buyerPrincipal: account,
      subAgentKeyHex: agent?.publicKeyHex ?? '00'.repeat(32),
      sellerAccount: merchant.account,
      sellerBadgeId: merchant.badgeId,
      sellerDomain: merchant.domain,
      amountMinor: Math.floor(req.body.amountMinor),
      rail,
      expectedSchemaHash: schemaHash,
      requiredFieldMarker: req.body.requiredFieldMarker ?? '"telemetry_records":',
      slaDurationSecs: req.body.slaDurationSecs ?? 60,
      nonce: ctx.simulator.nextAccountNonce(account),
    });

    if (rail === 'plt_direct') {
      ctx.store.escrows.set(record.orderId, record);
    }
    principal.teurqBalanceMinor = Math.max(0, principal.teurqBalanceMinor - record.amountMinor);

    ctx.logAudit({
      principalAccount: account,
      category: 'ESCROW',
      summary: `Locked Order #${orderId} (€${(record.amountMinor / 1_000_000).toFixed(2)} via ${rail})`,
      txHash: sponsoredTx.transactionHash,
      payload: { orderId, rail, amountMinor: record.amountMinor },
    });

    return reply.status(201).send({ escrow: record, sponsoredTx });
  });

  app.post<{ Params: { orderId: string }; Body: { payloadSha256: string } }>(
    '/api/v1/escrow/:orderId/commit',
    async (req) => {
      const record = ctx.lockProvider.cis2Escrow.commitDelivery(
        Number(req.params.orderId),
        req.body.payloadSha256,
      );
      return { escrow: record };
    },
  );

  app.post<{
    Params: { orderId: string };
    Body: { payloadPreimage: string; schemaHash?: string; committedPayloadSha256?: string };
  }>('/api/v1/escrow/:orderId/reveal', async (req) => {
    const orderId = Number(req.params.orderId);
    const existing = ctx.store.escrows.get(orderId);
    const result = await ctx.lockProvider.cis2Escrow.revealAndSettle({
      orderId,
      payloadPreimage: req.body.payloadPreimage,
      schemaHash:
        req.body.schemaHash ??
        existing?.expectedSchemaHash ??
        sha256Hex('{"type":"object","required":["telemetry_records"]}'),
      committedPayloadSha256: req.body.committedPayloadSha256,
      nonce: ctx.simulator.nextAccountNonce(existing?.sellerAccount ?? 'seller'),
    });

    ctx.logAudit({
      principalAccount: result.record.buyerPrincipal,
      category: 'ESCROW',
      summary: `Released Order #${orderId} after on-chain SHA-256 reveal`,
      txHash: result.sponsoredTx.transactionHash,
      payload: { orderId, payloadSha256: result.record.revealedPayloadSha256 },
    });
    return { escrow: result.record, sponsoredTx: result.sponsoredTx };
  });

  app.post<{ Params: { orderId: string } }>('/api/v1/escrow/:orderId/refund', async (req) => {
    const orderId = Number(req.params.orderId);
    const existing = ctx.store.escrows.get(orderId);
    const result = await ctx.lockProvider.cis2Escrow.claimTimeoutRefund({
      orderId,
      nonce: ctx.simulator.nextAccountNonce(existing?.buyerPrincipal ?? 'buyer'),
    });

    const principal = ctx.store.principals.get(result.record.buyerPrincipal);
    if (principal) {
      principal.teurqBalanceMinor += result.record.amountMinor;
    }
    ctx.logAudit({
      principalAccount: result.record.buyerPrincipal,
      category: 'ESCROW',
      summary: `Refunded 100% of Order #${orderId} (€${(result.record.amountMinor / 1_000_000).toFixed(2)} tEURQ) after SLA timeout`,
      txHash: result.sponsoredTx.transactionHash,
      payload: { orderId, refundedMinor: result.record.amountMinor },
    });
    return { escrow: result.record, sponsoredTx: result.sponsoredTx };
  });
}
