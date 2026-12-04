import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../context.js';

export async function registerHealthRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/health/live', async () => ({
    status: 'ok',
    service: 'clearance-api',
    timestamp: new Date().toISOString(),
  }));

  app.get('/health/ready', async () => {
    const pgHealthy = ctx.pgMirror ? await ctx.pgMirror.ping() : false;
    const block = ctx.simulator.getLatestBlock();
    return {
      status: 'ready',
      network: ctx.config.network,
      offlineMode: ctx.config.offlineMode,
      storage: pgHealthy ? 'postgresql' : 'in_memory',
      grpcEndpoint: ctx.registry.grpcEndpoint,
      resolverMode: ctx.config.offlineMode || ctx.registry.isCircuitOpen() ? 'grpc_direct_fallback' : 'mcp_primary',
      latestBlockHeight: block.blockHeight,
      latestBlockHash: block.blockHash,
    };
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/telemetry', async (req) => {
    const principalAcc = ctx.getPrincipalOrDefault(req.query.principal);
    const principal = ctx.store.principals.get(principalAcc)!;
    const agents = ctx.store.getSubAgentsByPrincipal(principalAcc);
    const activeAgents = agents.filter((a) => a.status === 'Active' && !principal.globalKillSwitch).length;
    const pendingApprovals = ctx.store
      .getEscalationsByPrincipal(principalAcc)
      .filter((e) => e.status === 'AWAITING_HUMAN_CONSENT').length;
    const block = ctx.simulator.getLatestBlock();
    const tank = ctx.sponsor.getTankStatus();

    return {
      network: ctx.config.network,
      offlineMode: ctx.config.offlineMode,
      finalitySeconds: 2.2,
      latestBlockHeight: block.blockHeight,
      latestBlockHash: block.blockHash,
      resolverMode:
        ctx.registry.isCircuitOpen() || ctx.config.offlineMode
          ? 'grpc_direct_fallback'
          : 'mcp_primary',
      mcpFailoverCount: ctx.registry.failoverCount,
      grpcEndpoint: ctx.registry.grpcEndpoint,
      principal,
      principals: [...ctx.store.principals.values()].map((p) => ({
        principalAccount: p.principalAccount,
        entityName: p.entityName,
        corporateLei: p.corporateLei,
        jurisdiction: p.jurisdiction,
      })),
      activeSubAgents: activeAgents,
      totalSubAgents: agents.length,
      maxSubAgents: 2000,
      pendingApprovals,
      sponsorTank: tank,
      contracts: {
        cis8: `${ctx.config.contracts.cis8},0`,
        cis8004: `${ctx.config.contracts.cis8004},0`,
        swarmRegistry: `${ctx.config.contracts.swarmRegistry},0`,
        cis2Teurq: `${ctx.config.contracts.cis2Teurq},0`,
        escrow: `${ctx.config.contracts.escrow},0`,
        reputation: `${ctx.config.contracts.reputation},0`,
      },
    };
  });
}
