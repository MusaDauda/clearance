import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';

export async function registerWellKnownRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  const defaultMerchant = () => ctx.merchants.get('acme-data.io')!;

  app.get('/.well-known/concordium-domain.json', async () => defaultMerchant().manifest);

  app.get('/.well-known/agent-card.json', async () => defaultMerchant().agentCard);

  app.get<{ Params: { domain: string } }>('/api/v1/merchants/:domain/manifest', async (req, reply) => {
    const merchant = ctx.merchants.get(req.params.domain.toLowerCase());
    if (!merchant) {
      return reply.status(404).send({
        code: 'MERCHANT_NOT_FOUND',
        message: `Unknown merchant domain ${req.params.domain}`,
        status: 404,
      });
    }
    return {
      domain: merchant.domain,
      displayName: merchant.displayName,
      badgeId: merchant.badgeId,
      manifest: merchant.manifest,
      agentCard: merchant.agentCard,
    };
  });

  app.post<{ Body: { domain: string; expectedBadgeId?: string; principalAccount?: string } }>(
    '/api/v1/domain/verify',
    async (req) => {
      const host = req.body.domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
      const principalAcc = ctx.getPrincipalOrDefault(req.body.principalAccount);
      const merchant = ctx.merchants.get(host);
      const badgeId = req.body.expectedBadgeId ?? merchant?.badgeId ?? `${ctx.config.contracts.cis8004}:0:104`;

      if (merchant) {
        const result = await ctx.domainVerifier.verifyMerchantDomain({
          expectedOrigin: `https://${host}`,
          expectedBadgeId: badgeId,
          manifest: merchant.manifest,
          agentCard: merchant.agentCard as unknown as Record<string, unknown>,
        });
        ctx.logAudit({
          principalAccount: principalAcc,
          category: 'DOMAIN',
          summary: `Verified domain binding for ${host} (${badgeId}) in ${result.latencyMs}ms`,
          txHash: null,
          payload: { ...result },
        });
        return result;
      }

      return ctx.domainVerifier.verifyMerchantDomain({
        expectedOrigin: `https://${host}`,
        expectedBadgeId: badgeId,
      });
    },
  );
}
