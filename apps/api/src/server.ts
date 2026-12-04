import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { ClearanceError } from '@clearance/sdk';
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

export interface BuiltServer {
  readonly app: FastifyInstance;
  readonly ctx: ApiContext;
}

export async function buildServer(configOverride?: Partial<AppConfig>): Promise<BuiltServer> {
  const config: AppConfig = { ...loadConfig(), ...configOverride };
  const ctx = createApiContext(config);

  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cors, { origin: true });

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

  app.addHook('onClose', async () => {
    ctx.slaWatcher.stop();
    if (ctx.pgMirror) {
      await ctx.pgMirror.close();
    }
  });

  return { app, ctx };
}
