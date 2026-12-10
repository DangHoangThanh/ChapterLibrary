import pg, { type Pool, type PoolClient } from 'pg';
import { env } from './env.js';

// Parse DATE (OID 1082) as raw YYYY-MM-DD string to avoid timezone shifts
pg.types.setTypeParser(1082, (val: string) => val);

export function createDbPool(connectionString = env.activeDatabaseUrl): Pool {
  return new pg.Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure if connection dropped
    }
    throw err;
  } finally {
    client.release();
  }
}
