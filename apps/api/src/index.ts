import { buildServer } from './server.js';

const { app, ctx } = await buildServer();

try {
  await app.listen({ host: ctx.config.host, port: ctx.config.port });
  console.log(
    `clearance-api listening on http://${ctx.config.host}:${ctx.config.port} (${ctx.config.network}, offline=${ctx.config.offlineMode})`,
  );
} catch (err) {
  console.error('Failed to start clearance-api:', err);
  process.exit(1);
}
