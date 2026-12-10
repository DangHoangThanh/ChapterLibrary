import type { Pool } from 'pg';
import { withTransaction } from '../config/db.js';

export async function expireOverdueHolds(
  pool: Pool,
  referenceTime = new Date(),
  batchSize = 100,
): Promise<number> {
  return withTransaction(pool, async (client) => {
    // FOR UPDATE SKIP LOCKED allows concurrent worker ticks across multiple instances
    // without blocking or double-expiring the same hold rows.
    const dueHolds = await client.query<{ id: string; copy_id: string }>(
      `SELECT id::TEXT AS id, copy_id::TEXT AS copy_id
       FROM holds
       WHERE status = 'Ready' AND collect_by < $1
       ORDER BY id ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      [referenceTime, batchSize],
    );

    if (dueHolds.rows.length === 0) {
      return 0;
    }

    const holdIds = dueHolds.rows.map((r) => r.id);
    const copyIds = [...new Set(dueHolds.rows.map((r) => r.copy_id))].sort(
      (a, b) => Number(a) - Number(b),
    );

    // Lock copies in ascending ID order to avoid deadlocks with concurrent checkouts
    await client.query(
      `SELECT id FROM physical_copies
       WHERE id = ANY($1::BIGINT[])
       ORDER BY id ASC
       FOR UPDATE`,
      [copyIds],
    );

    await client.query(
      `UPDATE holds
       SET status = 'Expired',
           resolved_at = NOW()
       WHERE id = ANY($1::BIGINT[])`,
      [holdIds],
    );

    await client.query(
      `UPDATE physical_copies
       SET state = 'Available',
           updated_at = NOW()
       WHERE id = ANY($1::BIGINT[]) AND state = 'Reserved'`,
      [copyIds],
    );

    return holdIds.length;
  });
}

export function startHoldExpiryWorker(
  pool: Pool,
  intervalMs: number,
): { stop: () => void } {
  const timer = setInterval(() => {
    void expireOverdueHolds(pool).catch((err) => {
      console.error(
        JSON.stringify({
          level: 'error',
          ts: new Date().toISOString(),
          worker: 'holdExpiry',
          message: err instanceof Error ? err.message : 'Hold expiry error',
        }),
      );
    });
  }, intervalMs);

  timer.unref();

  return {
    stop: () => clearInterval(timer),
  };
}
