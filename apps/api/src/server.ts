import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { ClearanceError, ConcordiumLiveBridge } from '@clearance/sdk';
import { loadConfig, type AppConfig } from './config.js';
import { createApiContext, type ApiContext } from './context.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerEventRoutes } from './routes/events.js';
import { registerOnboardingRoutes } from './routes/onboarding.js';
import { registerSwarmRoutes } from './routes/swarm.js';
import { registerSponsorRoutes } from './routes/sponsor.js';
import { registerWellKnownRoutes } from './routes/well-known.js';
import { registerCheckoutRoutes } from './routes/checkout.js';
import { registerEscrowRoutes } from './routes/escrow.js';
import { registerReputationRoutes } from './routes/reputation.js';
import { registerComplianceRoutes } from './routes/compliance.js';
import { registerRedTeamRoutes } from './routes/red-team.js';
import { registerLeiRoutes } from './routes/lei.js';
import { registerTreasuryRoutes } from './routes/treasury.js';
import { registerPolicyRoutes } from './routes/policies.js';
import { registerMerchantRoutes } from './routes/merchants.js';
import { registerDeveloperRoutes } from './routes/developers.js';
import { registerCompanyRoutes } from './routes/company.js';
import { readTeurqDeployment, registerChainReadRoutes, registerChainRoutes } from './routes/chain.js';
import { registerLiveHostedAgentRoutes } from './routes/live-hosted-agents.js';
import { registerLiveWalletRoutes } from './routes/live-wallet.js';
import { createOperatorRefundRelayer } from './workers/operator-refund-relayer.js';

export interface BuiltServer {
  readonly app: FastifyInstance;
  readonly ctx: ApiContext;
}

function createHttpServer(): FastifyInstance {
  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
  });


  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ClearanceError) {
      return reply.status(err.status).send(err.toEnvelope(req.id));
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const message = err instanceof Error ? err.message : 'Internal server error';
    return reply.status(status).send({
      code: status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
      message,
      status,
      requestId: req.id,
    });
  });

  return app;
}

export function buildTestnetServer(config: AppConfig, webRoot?: string): FastifyInstance {
  if (config.offlineMode || config.network !== 'testnet') {
    throw new Error('The live server requires explicit Concordium Testnet configuration');
  }
  const app = createHttpServer();
  const liveChain = new ConcordiumLiveBridge({
    host: config.grpcHost,
    port: config.grpcPort,
    network: config.network,
    timeoutMs: config.grpcTimeoutMs,
  });
  app.get('/health/live', async () => ({ status: 'ok', service: 'clearance-api', mode: 'testnet' }));
  app.get('/health/ready', async (_req, reply) => {
    try {
      const { latestBlockHash } = await liveChain.checkTeurqDeployment(readTeurqDeployment(config));
      return { status: 'ready', network: config.network, capabilities: ['teurq-wallet'], latestBlockHash };
    } catch (error) {
      const code = error instanceof ClearanceError ? error.code
        : (typeof error === 'object' && error !== null && 'code' in error ? error.code : 'UNKNOWN');
      console.warn('Concordium Testnet readiness check failed', { code });
      return reply.status(503).send({
        code: 'TESTNET_NOT_READY',
        message: 'The configured Testnet token deployment could not be verified',
        status: 'unavailable',
      });
    }
  });
  registerChainReadRoutes(app, { config, liveChain });
  registerLiveHostedAgentRoutes(app, liveChain, {
    databaseUrl: config.databaseUrl,
    walletOrigin: config.walletOrigin,
    genesisHash: config.genesisHash,
    sponsor: config.sponsor,
    operatorAccount: config.operatorAccount,
    operatorSigningKeyHex: config.operatorSigningKeyHex,
    sellerAccount: config.sellerAccount,
    sellerSigningKeyHex: config.sellerSigningKeyHex,
    dossierSigningKeyPem: config.dossierSigningKeyPem,
    maxRunsPerHour: config.hostedAgentMaxRunsPerHour,
    contracts: {
      swarm: config.contracts.swarmRegistry,
      swarmModuleReference: config.swarmModuleReference,
      escrow: config.contracts.escrow,
      escrowModuleReference: config.escrowModuleReference,
      teurq: config.contracts.cis2Teurq,
      cis8004: config.contracts.cis8004,
    },
    tokenDeployment: () => readTeurqDeployment(config),
  });
  if (config.databaseUrl && config.walletOrigin) {
    if (new URL(config.walletOrigin).origin !== config.walletOrigin) {
      throw new Error('CLEARANCE_WALLET_ORIGIN must be an exact origin without a path or trailing slash');
    }
    const slaRefundRelayer = config.escrowModuleReference && config.operatorAccount && config.operatorSigningKeyHex
      ? {
          submitRefund: createOperatorRefundRelayer({
            liveChain,
            escrowContractIndex: config.contracts.escrow,
            operatorAccount: config.operatorAccount,
            operatorSigningKeyHex: config.operatorSigningKeyHex,
          }),
        }
      : undefined;
    registerLiveWalletRoutes(app, {
      databaseUrl: config.databaseUrl,
      walletOrigin: config.walletOrigin,
      genesisHash: config.genesisHash,
    }, liveChain, () => readTeurqDeployment(config),
    config.cis8ModuleReference && config.cis8004ModuleReference ? {
      genesisHash: config.genesisHash,
      cis8: { index: config.contracts.cis8, moduleReference: config.cis8ModuleReference },
      cis8004: { index: config.contracts.cis8004, moduleReference: config.cis8004ModuleReference },
    } : undefined, config.escrowModuleReference ? {
      index: config.contracts.escrow, moduleReference: config.escrowModuleReference,
    } : undefined, slaRefundRelayer, config.contracts.reputation, {
      dossierSigningKeyPem: config.dossierSigningKeyPem,
      swarmIndex: config.contracts.swarmRegistry,
    });
  }
  if (webRoot) {
    app.register(fastifyStatic, { root: webRoot, wildcard: false, index: false, dotfiles: 'deny' });
  }
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    const isResource = /^\/(?:api|health|\.well-known|assets)(?:\/|$)/.test(path) || /(?:^|\/)\.[^/]|\.[^/]+$/.test(path);
    if (webRoot && req.method === 'GET' && !isResource && req.headers.accept?.includes('text/html')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    }
    return reply.status(404).send({
      code: 'TESTNET_ROUTE_UNAVAILABLE',
      message: 'This route is unavailable in Testnet mode',
      status: 404,
      requestId: req.id,
    });
  });
  return app;
}

export async function buildServer(configOverride?: Partial<AppConfig>): Promise<BuiltServer> {
  const config: AppConfig = { ...loadConfig(), ...configOverride };
  if (!config.offlineMode) {
    throw new Error('Use buildTestnetServer for live Testnet requests');
  }
  const ctx = createApiContext(config);
  const app = createHttpServer();
  await app.register(cors, { origin: true });
  await registerHealthRoutes(app, ctx);
  await registerEventRoutes(app, ctx);
  await registerOnboardingRoutes(app, ctx);
  await registerSwarmRoutes(app, ctx);
  await registerSponsorRoutes(app, ctx);
  await registerWellKnownRoutes(app, ctx);
  await registerCheckoutRoutes(app, ctx);
  await registerEscrowRoutes(app, ctx);
  await registerReputationRoutes(app, ctx);
  await registerComplianceRoutes(app, ctx);
  await registerRedTeamRoutes(app, ctx);
  await registerLeiRoutes(app, ctx);
  await registerTreasuryRoutes(app, ctx);
  await registerPolicyRoutes(app, ctx);
  await registerMerchantRoutes(app, ctx);
  await registerDeveloperRoutes(app, ctx);
  await registerCompanyRoutes(app, ctx);
  await registerChainRoutes(app, ctx);

  app.addHook('onResponse', async (req, reply) => {
    const rawUrl = req.url.split('?')[0] ?? req.url;
    if (
      !rawUrl.startsWith('/api/v1/') ||
      rawUrl.startsWith('/api/v1/events/stream') ||
      rawUrl.startsWith('/api/v1/developers/logs') ||
      rawUrl === '/api/v1/telemetry'
    ) {
      return;
    }
    ctx.store.requestLogs.unshift({
      logId: `req_${String(req.id)}_${Date.now().toString(36)}`,
      method: req.method,
      path: rawUrl,
      statusCode: reply.statusCode,
      latencyMs: Math.round(reply.elapsedTime * 10) / 10,
      principalAccount: ctx.getPrincipalOrDefault(),
      traceRef: `tr_${String(req.id)}`,
      summary: `${req.method} ${rawUrl} -> HTTP ${reply.statusCode}`,
      createdAtIso: new Date().toISOString(),
    });
    if (ctx.store.requestLogs.length > 60) {
      ctx.store.requestLogs.length = 60;
    }
  });

  app.addHook('onClose', async () => {
    ctx.slaWatcher.stop();
    if (ctx.pgMirror) {
      await ctx.pgMirror.close();
    }
  });

  return { app, ctx };
}
