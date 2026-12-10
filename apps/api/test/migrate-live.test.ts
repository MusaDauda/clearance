import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { LIVE_MIGRATIONS, runLiveMigrations } from '../src/db/migrate-live.js';

describe('live database auto-migrations', () => {
  it('applies pending migrations idempotently without superuser CREATE ROLE statements', async () => {
    for (const m of LIVE_MIGRATIONS) {
      expect(m.sql).not.toMatch(/CREATE\s+ROLE/i);
    }

    const appliedSet = new Set<string>(['003_live_operations']);
    const queries: string[] = [];
    const client = {
      query: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
        queries.push(sql);
        if (sql.includes('SELECT id FROM cl_live.schema_migrations')) {
          return { rows: [...appliedSet].map((id) => ({ id })) };
        }
        if (sql.includes('INSERT INTO cl_live.schema_migrations') && params?.[0]) {
          appliedSet.add(String(params[0]));
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = {
      connect: vi.fn().mockResolvedValue(client),
      end: vi.fn(),
    } as unknown as Pool;

    const firstRun = await runLiveMigrations('postgresql://localhost/test', pool);
    expect(firstRun).not.toContain('003_live_operations');
    expect(firstRun.length).toBe(LIVE_MIGRATIONS.length - 1);

    const secondRun = await runLiveMigrations('postgresql://localhost/test', pool);
    expect(secondRun).toEqual([]);
    expect(client.release).toHaveBeenCalledTimes(2);
  });

  it('rolls back a failing migration cleanly', async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('SELECT id FROM cl_live.schema_migrations')) return { rows: [] };
        if (sql.includes('CREATE TABLE IF NOT EXISTS cl_live.operations')) {
          throw new Error('syntax error');
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = {
      connect: vi.fn().mockResolvedValue(client),
      end: vi.fn(),
    } as unknown as Pool;

    await expect(runLiveMigrations('postgresql://localhost/test', pool)).rejects.toThrow('syntax error');
    expect(queries).toContain('ROLLBACK');
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
