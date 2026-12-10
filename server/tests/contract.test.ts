import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedDatabase } from '../db/seed.js';
import { createApp } from '../src/app.js';
import { createDbPool } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';

const testConfig = loadEnv({
  NODE_ENV: 'test',
  LOGIN_RATE_LIMIT_MAX: '500',
});

describe('Full 28-endpoint authentication, RBAC matrix, and admin account detail invariants', () => {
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

  it('rejects unauthenticated requests across all protected routes while keeping featured books public', async () => {
    const publicFeatured = await request(app).get('/api/v1/books/featured');
    expect(publicFeatured.status).toBe(200);

    const protectedEndpoints: Array<{
      method: 'get' | 'post' | 'put' | 'patch' | 'delete';
      path: string;
    }> = [
      { method: 'get', path: '/api/v1/auth/me' },
      { method: 'post', path: '/api/v1/auth/logout' },
      { method: 'get', path: '/api/v1/books' },
      { method: 'get', path: '/api/v1/books/1' },
      { method: 'post', path: '/api/v1/books' },
      { method: 'put', path: '/api/v1/books/1' },
      { method: 'delete', path: '/api/v1/books/1' },
      { method: 'post', path: '/api/v1/books/1/copies' },
      { method: 'put', path: '/api/v1/copies/WB-00421' },
      { method: 'patch', path: '/api/v1/copies/WB-00421' },
      { method: 'delete', path: '/api/v1/copies/WB-00421' },
      { method: 'get', path: '/api/v1/me/borrowing' },
      { method: 'post', path: '/api/v1/holds' },
      { method: 'delete', path: '/api/v1/holds/HLD-1042' },
      { method: 'post', path: '/api/v1/loans/BR-2098/renew' },
      { method: 'get', path: '/api/v1/staff/students/S10428' },
      {
        method: 'get',
        path: '/api/v1/staff/copies/WB-00421/checkout-check?studentAccountId=S10428',
      },
      { method: 'post', path: '/api/v1/staff/loans/issue' },
      { method: 'get', path: '/api/v1/staff/loans/active-by-copy/WB-00632' },
      { method: 'post', path: '/api/v1/staff/loans/BR-2106/return' },
      { method: 'get', path: '/api/v1/staff/loans' },
      { method: 'get', path: '/api/v1/staff/holds' },
      { method: 'get', path: '/api/v1/admin/users' },
      { method: 'get', path: '/api/v1/admin/users/S10428' },
      { method: 'post', path: '/api/v1/admin/users' },
      { method: 'put', path: '/api/v1/admin/users/S10428' },
      { method: 'post', path: '/api/v1/admin/users/S10428/reset-password' },
      { method: 'delete', path: '/api/v1/admin/users/S10428' },
    ];

    for (const ep of protectedEndpoints) {
      const res = await request(app)[ep.method](ep.path);
      expect(res.status, `${ep.method.toUpperCase()} ${ep.path}`).toBe(401);
    }
  });

  it('enforces cross-role RBAC boundaries and supports GET /admin/users/:id', async () => {
    const student = await loginAgent('S10428', 'student');
    const staff = await loginAgent('STF001', 'staff');
    const admin = await loginAgent('ADM001', 'admin');

    // Student cannot call staff counter or inventory mutation routes
    expect((await student.get('/api/v1/staff/loans')).status).toBe(403);
    expect((await student.get('/api/v1/staff/holds')).status).toBe(403);
    expect(
      (await student.get('/api/v1/staff/students/S10428')).status,
    ).toBe(403);
    expect((await student.delete('/api/v1/copies/WB-00421')).status).toBe(403);

    // Staff cannot call student-only self-service routes or admin routes
    expect((await staff.get('/api/v1/me/borrowing')).status).toBe(403);
    expect(
      (await staff.post('/api/v1/holds').send({ bookId: '1' })).status,
    ).toBe(403);
    expect(
      (await staff.post('/api/v1/loans/BR-2098/renew')).status,
    ).toBe(403);
    expect((await staff.get('/api/v1/admin/users')).status).toBe(403);

    // Admin user detail endpoint returns complete User DTO by accountId or numeric _id
    const detailByAccount = await admin.get('/api/v1/admin/users/S10428');
    expect(detailByAccount.status).toBe(200);
    expect(detailByAccount.body.data).toMatchObject({
      accountId: 'S10428',
      fullName: 'Maya Chen',
      role: 'student',
      activeLoansCount: 2,
      hasBorrowingHistory: true,
    });

    const detailById = await admin.get(
      `/api/v1/admin/users/${detailByAccount.body.data._id}`,
    );
    expect(detailById.status).toBe(200);
    expect(detailById.body.data.accountId).toBe('S10428');
  });
});
