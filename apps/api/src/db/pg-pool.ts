import { Pool } from 'pg';

export function createLivePool(databaseUrl: string, options: { max?: number; connectionTimeoutMillis?: number } = {}): Pool {
  const hasSslMode = /[?&]sslmode=/i.test(databaseUrl);
  const needsSsl = !hasSslMode && process.env.RENDER === 'true';
  return new Pool({
    connectionString: databaseUrl,
    max: options.max ?? 5,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 15_000,
    idleTimeoutMillis: 30_000,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
}
