import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedDatabase } from '../db/seed.js';
import { createApp } from '../src/app.js';
import { createDbPool } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { expireOverdueHolds } from '../src/workers/holdExpiry.js';

const testConfig = loadEnv({
  NODE_ENV: 'test',
  LOGIN_RATE_LIMIT_MAX: '500',
});

describe('PostgreSQL transactional concurrency and Promise.all race invariants', () => {
  let pool: Pool;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    pool = createDbPool(testConfig.activeDatabaseUrl);
    app = createApp({ config: testConfig, pool });
  });

  beforeEach(async () => {
    await seedDatabase(pool, { reset: true });
  });

  afterAll(async () => {
    await pool.end();
  });

  async function loginAgent(accountId: string, role: string) {
    const agent = request.agent(app);
    const res = await agent.post('/api/v1/auth/login').send({
      accountId,
      password: 'password123',
      role,
    });
    expect(res.status).toBe(200);
    return agent;
  }

  async function getFutureDueDate(): Promise<string> {
    const res = await pool.query<{ due: string }>(
      'SELECT (CURRENT_DATE + 14)::DATE AS due',
    );
    return res.rows[0]!.due;
  }

  it('prevents double-reserving the last available copy under concurrent POST /holds', async () => {
    const maya = await loginAgent('S10428', 'student');
    const amira = await loginAgent('S10216', 'student');

    // Book 2 (The Book Thief) has only 1 available copy: WB-00101
    const [res1, res2] = await Promise.all([
      maya.post('/api/v1/holds').send({ bookId: '2' }),
      amira.post('/api/v1/holds').send({ bookId: '2' }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 400]);

    const failed = res1.status === 400 ? res1 : res2;
    expect(failed.body.error.code).toBe('NO_AVAILABLE_COPIES');

    const holdCount = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::TEXT AS count FROM holds WHERE book_id = 2 AND status = 'Ready'",
    );
    expect(Number(holdCount.rows[0]?.count)).toBe(1);
  });

  it('prevents the same student from creating two holds on a multi-copy book simultaneously', async () => {
    const maya = await loginAgent('S10428', 'student');

    // Book 1 (The Midnight Library) has 2 available copies (WB-00421, WB-00422)
    const [res1, res2] = await Promise.all([
      maya.post('/api/v1/holds').send({ bookId: '1' }),
      maya.post('/api/v1/holds').send({ bookId: '1' }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failed = res1.status === 409 ? res1 : res2;
    expect(failed.body.error.code).toBe('DUPLICATE_HOLD_OR_LOAN');

    const reservedCount = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::TEXT AS count FROM physical_copies WHERE book_id = 1 AND state = 'Reserved'",
    );
    expect(Number(reservedCount.rows[0]?.count)).toBe(1);
  });

  it('prevents double-issuing the same physical copy and avoids deadlocks on reversed multi-copy batches', async () => {
    const staff1 = await loginAgent('STF001', 'staff');
    const staff2 = await loginAgent('STF001', 'staff');
    const dueDate = await getFutureDueDate();

    // Two staff terminals attempt to issue WB-00951 simultaneously to different students
    const [single1, single2] = await Promise.all([
      staff1.post('/api/v1/staff/loans/issue').send({
        studentAccountId: 'S10428',
        items: [{ copyCode: 'WB-00951', dueDate }],
      }),
      staff2.post('/api/v1/staff/loans/issue').send({
        studentAccountId: 'S10216',
        items: [{ copyCode: 'WB-00951', dueDate }],
      }),
    ]);

    expect([single1.status, single2.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);

    // Reversed barcode ordering across two concurrent batch checkouts ([WB-00701, WB-00702] vs [WB-00702, WB-00701])
    // Deterministic ascending ID locking prevents PostgreSQL 40P01 deadlock errors
    const [batch1, batch2] = await Promise.all([
      staff1.post('/api/v1/staff/loans/issue').send({
        studentAccountId: 'S10428',
        items: [
          { copyCode: 'WB-00701', dueDate },
          { copyCode: 'WB-00702', dueDate },
        ],
      }),
      staff2.post('/api/v1/staff/loans/issue').send({
        studentAccountId: 'S10216',
        items: [
          { copyCode: 'WB-00702', dueDate },
          { copyCode: 'WB-00701', dueDate },
        ],
      }),
    ]);

    expect([batch1.status, batch2.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
  });

  it('strictly enforces the 5-book loan cap when concurrent checkouts race for the final slot', async () => {
    const staff1 = await loginAgent('STF001', 'staff');
    const staff2 = await loginAgent('STF001', 'staff');
    const dueDate = await getFutureDueDate();

    // Bring Maya (S10428) from 2 active loans up to 4 active loans
    const warmUp = await staff1.post('/api/v1/staff/loans/issue').send({
      studentAccountId: 'S10428',
      items: [
        { copyCode: 'WB-00701', dueDate },
        { copyCode: 'WB-00702', dueDate },
      ],
    });
    expect(warmUp.status).toBe(201);

    // Two concurrent checkouts for distinct available copies race for Maya's 5th loan slot
    const [race1, race2] = await Promise.all([
      staff1.post('/api/v1/staff/loans/issue').send({
        studentAccountId: 'S10428',
        items: [{ copyCode: 'WB-00901', dueDate }],
      }),
      staff2.post('/api/v1/staff/loans/issue').send({
        studentAccountId: 'S10428',
        items: [{ copyCode: 'WB-00902', dueDate }],
      }),
    ]);

    expect([race1.status, race2.status].sort((a, b) => a - b)).toEqual([
      201, 403,
    ]);
    const rejected = race1.status === 403 ? race1 : race2;
    expect(rejected.body.error.code).toBe('LOAN_LIMIT_EXCEEDED');

    const activeCount = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::TEXT AS count
       FROM loans
       WHERE student_id = (SELECT id FROM users WHERE account_id = 'S10428')
         AND status = 'Active'`,
    );
    expect(Number(activeCount.rows[0]?.count)).toBe(5);
  });

  it('serializes concurrent double-returns and concurrent double-renewals cleanly', async () => {
    const maya = await loginAgent('S10428', 'student');
    const staff1 = await loginAgent('STF001', 'staff');
    const staff2 = await loginAgent('STF001', 'staff');

    // Concurrent double-renewal on BR-2098 -> at most +7 days and renewalCount = 1
    const [ren1, ren2] = await Promise.all([
      maya.post('/api/v1/loans/BR-2098/renew'),
      maya.post('/api/v1/loans/BR-2098/renew'),
    ]);
    expect([ren1.status, ren2.status].sort((a, b) => a - b)).toEqual([
      200, 403,
    ]);

    const renewedLoan = await pool.query<{
      renewal_count: number;
      days_left: number;
    }>(
      `SELECT renewal_count, (due_date - CURRENT_DATE)::INT AS days_left
       FROM loans
       WHERE borrow_code = 'BR-2098'`,
    );
    expect(renewedLoan.rows[0]).toEqual({
      renewal_count: 1,
      days_left: 14,
    });

    // Concurrent double-return on BR-2106 -> exactly one 200 OK and one 409 LOAN_ALREADY_RETURNED
    const [ret1, ret2] = await Promise.all([
      staff1
        .post('/api/v1/staff/loans/BR-2106/return')
        .send({ condition: 'Good' }),
      staff2
        .post('/api/v1/staff/loans/BR-2106/return')
        .send({ condition: 'Good' }),
    ]);
    expect([ret1.status, ret2.status].sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
  });

  it('coordinates concurrent hold-expiry worker ticks without double-processing via FOR UPDATE SKIP LOCKED', async () => {
    const maya = await loginAgent('S10428', 'student');
    const amira = await loginAgent('S10216', 'student');

    // Place 3 distinct holds across Maya and Amira
    expect(
      (await maya.post('/api/v1/holds').send({ bookId: '1' })).status,
    ).toBe(201);
    expect(
      (await maya.post('/api/v1/holds').send({ bookId: '2' })).status,
    ).toBe(201);
    expect(
      (await amira.post('/api/v1/holds').send({ bookId: '4' })).status,
    ).toBe(201);

    await pool.query(
      "UPDATE holds SET collect_by = NOW() - INTERVAL '1 hour' WHERE status = 'Ready'",
    );

    // Run 4 concurrent worker sweeps with small batchSize = 2
    const counts = await Promise.all([
      expireOverdueHolds(pool, new Date(), 2),
      expireOverdueHolds(pool, new Date(), 2),
      expireOverdueHolds(pool, new Date(), 2),
      expireOverdueHolds(pool, new Date(), 2),
    ]);

    const totalExpired = counts.reduce((sum, n) => sum + n, 0);
    expect(totalExpired).toBe(3);

    const remainingReady = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::TEXT AS count FROM holds WHERE status = 'Ready'",
    );
    expect(Number(remainingReady.rows[0]?.count)).toBe(0);
  });
});
