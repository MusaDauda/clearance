import { resolve } from 'node:path';
import { loadConfig } from './config.js';
import { runLiveMigrations } from './db/migrate-live.js';
import { buildServer, buildTestnetServer } from './server.js';

const config = loadConfig();
const webRoot = process.env.CLEARANCE_WEB_ROOT;
if (!config.offlineMode && config.databaseUrl) {
  const migrationUrl = process.env.DATABASE_URL_UNPOOLED?.trim() || config.databaseUrl;
  const applied = await runLiveMigrations(migrationUrl);
  if (applied.length > 0) {
    console.log(`Applied ${applied.length} live database migration(s): ${applied.join(', ')}`);
  }
}
const app = config.offlineMode ? (await buildServer(config)).app : buildTestnetServer(config, webRoot ? resolve(webRoot) : undefined);

try {
  await app.listen({ host: config.host, port: config.port });
  console.log(
    `clearance-api listening on http://${config.host}:${config.port} (${config.network}, offline=${config.offlineMode})`,
  );
} catch (err) {
  console.error('Failed to start clearance-api:', err);
  process.exit(1);
}
