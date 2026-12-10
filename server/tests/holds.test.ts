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
  LOGIN_RATE_LIMIT_MAX: '200',
});

describe('Holds creation, eligibility guards, staff counter list, cancellation, and expiry worker', () => {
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

  it('places a hold on an available copy, updates stock and viewerContext, lists for staff, and cancels cleanly', async () => {
    const maya = await loginAgent('S10428', 'student');
    const amira = await loginAgent('S10216', 'student');
    const staff = await loginAgent('STF001', 'staff');

    // Maya places a hold on The Midnight Library (book id 1)
    const createRes = await maya.post('/api/v1/holds').send({ bookId: '1' });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data).toMatchObject({
      holdCode: 'HLD-1042',
      status: 'Ready',
      book: {
        _id: '1',
        title: 'The Midnight Library',
        stockSummary: {
          totalCopies: 4,
          availableCopies: 1,
          borrowedCopies: 2,
          reservedCopies: 1,
        },
      },
      assignedCopy: {
        copyCode: 'WB-00421',
        homeLocation: 'FIC HAI · A3',
      },
      studentLoanUsage: {
        activeLoansCount: 2,
        maxLoansLimit: 5,
      },
    });

    // Book detail viewerContext reflects existingHoldCode and blocks second hold
    const detailRes = await maya.get('/api/v1/books/1');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.viewerContext).toMatchObject({
      canBorrow: true,
      canRequestHold: false,
      existingHoldCode: 'HLD-1042',
    });

    // Staff active holds endpoint lists HLD-1042 and filters by query
    const staffList = await staff
      .get('/api/v1/staff/holds')
      .query({ q: 'HLD-1042' });
    expect(staffList.status).toBe(200);
    expect(staffList.body.data.items).toHaveLength(1);
    expect(staffList.body.data.items[0]).toMatchObject({
      holdCode: 'HLD-1042',
      status: 'Ready',
      isPastDeadline: false,
      student: { accountId: 'S10428', fullName: 'Maya Chen' },
      copy: { copyCode: 'WB-00421' },
    });

    // Another student cannot cancel Maya's hold
    const forbiddenCancel = await amira.delete('/api/v1/holds/HLD-1042');
    expect(forbiddenCancel.status).toBe(403);

    // Maya cancels her own hold -> copy WB-00421 becomes Available again
    const cancelRes = await maya.delete('/api/v1/holds/HLD-1042');
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data).toEqual({
      holdCode: 'HLD-1042',
      status: 'Cancelled',
      releasedCopyCode: 'WB-00421',
    });

    // Cancelling again fails with 409 HOLD_NOT_CANCELLABLE
    const doubleCancel = await staff.delete('/api/v1/holds/HLD-1042');
    expect(doubleCancel.status).toBe(409);
    expect(doubleCancel.body.error.code).toBe('HOLD_NOT_CANCELLABLE');

    const afterDetail = await maya.get('/api/v1/books/1');
    expect(afterDetail.body.data.stockSummary.availableCopies).toBe(2);
    expect(afterDetail.body.data.stockSummary.reservedCopies).toBe(0);
  });

  it('enforces duplicate, zero-stock, overdue, and unpaid-fine guards on hold requests', async () => {
    const maya = await loginAgent('S10428', 'student');
    const oliver = await loginAgent('S10312', 'student');

    // Maya already borrows Wonder (book 8) -> 409 DUPLICATE_HOLD_OR_LOAN
    const alreadyBorrowing = await maya
      .post('/api/v1/holds')
      .send({ bookId: '8' });
    expect(alreadyBorrowing.status).toBe(409);
    expect(alreadyBorrowing.body.error.code).toBe('DUPLICATE_HOLD_OR_LOAN');

    // The Hobbit (book 3) has 0 available copies -> 400 NO_AVAILABLE_COPIES
    const noStock = await maya.post('/api/v1/holds').send({ bookId: '3' });
    expect(noStock.status).toBe(400);
    expect(noStock.body.error.code).toBe('NO_AVAILABLE_COPIES');

    // Oliver has an overdue loan -> 403 BORROWING_BLOCKED
    const overdueBlocked = await oliver
      .post('/api/v1/holds')
      .send({ bookId: '1' });
    expect(overdueBlocked.status).toBe(403);
    expect(overdueBlocked.body.error.code).toBe('BORROWING_BLOCKED');

    // Unpaid fine also blocks hold creation -> 403 BORROWING_BLOCKED
    await pool.query(
      `INSERT INTO fines (student_id, amount, reason, status)
       VALUES ((SELECT id FROM users WHERE account_id = 'S10428'), 5.00, 'Damaged cover', 'Unpaid')`,
    );
    const fineBlocked = await maya.post('/api/v1/holds').send({ bookId: '1' });
    expect(fineBlocked.status).toBe(403);
    expect(fineBlocked.body.error.code).toBe('BORROWING_BLOCKED');
  });

  it('expires past-deadline Ready holds and releases reserved copies via SKIP LOCKED worker', async () => {
    const maya = await loginAgent('S10428', 'student');
    const staff = await loginAgent('STF001', 'staff');

    const holdRes = await maya.post('/api/v1/holds').send({ bookId: '1' });
    expect(holdRes.status).toBe(201);

    // Move collect_by into the past to simulate pickup deadline passing
    await pool.query(
      `UPDATE holds
       SET collect_by = NOW() - INTERVAL '2 hours'
       WHERE hold_code = 'HLD-1042'`,
    );

    // Staff list flags isPastDeadline = true before worker sweep
    const beforeSweep = await staff.get('/api/v1/staff/holds');
    expect(beforeSweep.body.data.items[0]?.isPastDeadline).toBe(true);

    const expiredCount = await expireOverdueHolds(pool);
    expect(expiredCount).toBe(1);

    // Second sweep finds nothing left to expire
    const secondCount = await expireOverdueHolds(pool);
    expect(secondCount).toBe(0);

    // Hold is Expired and physical copy WB-00421 is Available again
    const holdRow = await pool.query<{ status: string }>(
      "SELECT status FROM holds WHERE hold_code = 'HLD-1042'",
    );
    expect(holdRow.rows[0]?.status).toBe('Expired');

    const copyRow = await pool.query<{ state: string }>(
      "SELECT state FROM physical_copies WHERE copy_code = 'WB-00421'",
    );
    expect(copyRow.rows[0]?.state).toBe('Available');
  });
});
