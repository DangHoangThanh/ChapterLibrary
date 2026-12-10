import argon2 from 'argon2';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDatabase } from '../db/seed.js';
import { createDbPool } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';

const testEnv = loadEnv({ NODE_ENV: 'test' });

describe('PostgreSQL migrations, partial unique indexes, and Argon2id seed', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createDbPool(testEnv.activeDatabaseUrl);
    await seedDatabase(pool, { reset: true });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('seeds all 6 demo accounts with genuine Argon2id password hashes', async () => {
    const res = await pool.query<{
      account_id: string;
      password_hash: string;
      role: string;
    }>('SELECT account_id, password_hash, role FROM users ORDER BY id ASC');

    expect(res.rows).toHaveLength(6);
    for (const row of res.rows) {
      expect(row.password_hash.startsWith('$argon2id$')).toBe(true);
    }
    const valid = await argon2.verify(res.rows[0].password_hash, 'password123');
    expect(valid).toBe(true);
  });

  it('derives accurate stock summary via view_book_stock', async () => {
    const res = await pool.query<{
      total_copies: number;
      available_copies: number;
      borrowed_copies: number;
      reserved_copies: number;
    }>(
      `SELECT s.total_copies, s.available_copies, s.borrowed_copies, s.reserved_copies
       FROM view_book_stock s
       JOIN books b ON b.id = s.book_id
       WHERE b.isbn = '9781786892737'`,
    );

    expect(res.rows[0]).toEqual({
      total_copies: 4,
      available_copies: 2,
      borrowed_copies: 2,
      reserved_copies: 0,
    });
  });

  it('enforces partial unique index preventing two Active loans on the same copy', async () => {
    const copyRes = await pool.query<{ id: string; book_id: string }>(
      "SELECT id, book_id FROM physical_copies WHERE copy_code = 'WB-00216'",
    );
    const studentRes = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE account_id = 'S10216'",
    );

    await expect(
      pool.query(
        `INSERT INTO loans (borrow_code, student_id, book_id, copy_id, status, borrowed_at, due_date)
         VALUES ('BR-9999', $1, $2, $3, 'Active', CURRENT_DATE, CURRENT_DATE + 14)`,
        [studentRes.rows[0].id, copyRes.rows[0].book_id, copyRes.rows[0].id],
      ),
    ).rejects.toThrow();
  });

  it('enforces partial unique indexes preventing duplicate Ready holds per copy or per student+book', async () => {
    const copyRes = await pool.query<{ id: string; book_id: string }>(
      "SELECT id, book_id FROM physical_copies WHERE copy_code = 'WB-00421'",
    );
    const copy2Res = await pool.query<{ id: string }>(
      "SELECT id FROM physical_copies WHERE copy_code = 'WB-00422'",
    );
    const mayaRes = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE account_id = 'S10428'",
    );
    const amiraRes = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE account_id = 'S10216'",
    );

    await pool.query(
      `INSERT INTO holds (hold_code, student_id, book_id, copy_id, status, collect_by)
       VALUES ('HLD-9001', $1, $2, $3, 'Ready', NOW() + INTERVAL '1 day')`,
      [mayaRes.rows[0].id, copyRes.rows[0].book_id, copyRes.rows[0].id],
    );

    // Same copy held by another student must fail
    await expect(
      pool.query(
        `INSERT INTO holds (hold_code, student_id, book_id, copy_id, status, collect_by)
         VALUES ('HLD-9002', $1, $2, $3, 'Ready', NOW() + INTERVAL '1 day')`,
        [amiraRes.rows[0].id, copyRes.rows[0].book_id, copyRes.rows[0].id],
      ),
    ).rejects.toThrow();

    // Same student holding a second copy of the same book must also fail
    await expect(
      pool.query(
        `INSERT INTO holds (hold_code, student_id, book_id, copy_id, status, collect_by)
         VALUES ('HLD-9003', $1, $2, $3, 'Ready', NOW() + INTERVAL '1 day')`,
        [mayaRes.rows[0].id, copyRes.rows[0].book_id, copy2Res.rows[0].id],
      ),
    ).rejects.toThrow();

    await seedDatabase(pool, { reset: true });
  });
});
