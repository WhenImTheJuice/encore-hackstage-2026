/**
 * PostgreSQL pool singleton.
 *
 * - Cached on globalThis so Next.js dev hot-reload does not leak connections.
 * - Every query MUST be parameterized: `query('SELECT ... WHERE id = $1', [id])`.
 *   Never interpolate user input into `text`.
 */
import pg from 'pg';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { getEnv } from '@/server/env';

// int8 (bigint, e.g. audit_log.id / COUNT(*)) -> JS number. Values used here stay well below 2^53.
pg.types.setTypeParser(20, (value: string) => Number.parseInt(value, 10));
// numeric -> JS number (duration_s, hook_*_s, estimated_cost_usd). Precision is ample for this domain.
pg.types.setTypeParser(1700, (value: string) => Number.parseFloat(value));

type GlobalWithPool = typeof globalThis & { __hackstagePgPool?: Pool };
const globalForPool = globalThis as GlobalWithPool;

/** Anything that can run a parameterized query: the pool or a checked-out transaction client. */
export type Queryable = Pick<Pool, 'query'> | PoolClient;

export function getPool(): Pool {
  if (globalForPool.__hackstagePgPool) return globalForPool.__hackstagePgPool;
  const env = getEnv();
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    application_name: 'hackstage-app',
    max: env.NODE_ENV === 'production' ? 20 : 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
  });
  pool.on('error', (err: Error) => {
    // Idle client errors must not crash the process. Log the message only (no connection string).
    console.error(`[db] idle client error: ${err.message}`);
  });
  globalForPool.__hackstagePgPool = pool;
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: readonly unknown[] = [],
  client?: Queryable,
): Promise<QueryResult<T>> {
  const runner = client ?? getPool();
  return runner.query<T>(text, params as unknown[]);
}

/**
 * Runs `fn` inside BEGIN/COMMIT on a dedicated client; rolls back on any thrown error.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let releaseError: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      releaseError =
        rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
    }
    throw err;
  } finally {
    client.release(releaseError);
  }
}

/** Lightweight connectivity probe for /api/health. Returns latency in ms. */
export async function pingDatabase(): Promise<number> {
  const started = Date.now();
  await getPool().query('SELECT 1');
  return Date.now() - started;
}

/** Closes the pool (scripts/tests). */
export async function closePool(): Promise<void> {
  const pool = globalForPool.__hackstagePgPool;
  globalForPool.__hackstagePgPool = undefined;
  if (pool) await pool.end();
}
