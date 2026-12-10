import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDatabase } from '../db/seed.js';
import { createApp } from '../src/app.js';
import { createDbPool } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';

const testConfig = loadEnv({
  NODE_ENV: 'test',
  LOGIN_RATE_LIMIT_MAX: '50',
});

describe('Auth endpoints, Argon2id verification, sessions, and rate limiting', () => {
  let pool: Pool;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    pool = createDbPool(testConfig.activeDatabaseUrl);
    await seedDatabase(pool, { reset: true });
    app = createApp({ config: testConfig, pool });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('authenticates active student, sets httpOnly SameSite=Lax cookie, and returns profile on GET /auth/me', async () => {
    const agent = request.agent(app);

    const loginRes = await agent.post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'password123',
      role: 'student',
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    expect(loginRes.body.data.user).toMatchObject({
      accountId: 'S10428',
      fullName: 'Maya Chen',
      initials: 'MC',
      role: 'student',
      status: 'Active',
      yearGroup: 'Year 10',
      activeLoansCount: 2,
      maxLoansLimit: 5,
    });

    const rawCookies = loginRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(rawCookies)
      ? rawCookies.join(';')
      : String(rawCookies ?? '');
    expect(cookieHeader).toContain('connect.sid=');
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).toContain('Path=/api/v1');

    const meRes = await agent.get('/api/v1/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.data).toMatchObject({
      accountId: 'S10428',
      fullName: 'Maya Chen',
      activeLoansCount: 2,
      overdueLoansCount: 0,
      unpaidFines: 0,
      hasBorrowingHistory: true,
    });

    // Session regeneration check: re-logging in issues a fresh session ID
    const reLoginRes = await agent.post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'password123',
      role: 'student',
    });
    const reCookies = Array.isArray(reLoginRes.headers['set-cookie'])
      ? reLoginRes.headers['set-cookie'].join(';')
      : String(reLoginRes.headers['set-cookie'] ?? '');
    expect(reCookies).not.toBe(cookieHeader);

    const logoutRes = await agent.post('/api/v1/auth/logout');
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.message).toBe('Signed out successfully');

    const afterLogoutMe = await agent.get('/api/v1/auth/me');
    expect(afterLogoutMe.status).toBe(401);
  });

  it('rejects missing fields with 400 INVALID_INPUT', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({
      accountId: '',
      password: '',
      role: 'student',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
  });

  it('rejects wrong password or unknown account with 401 INVALID_CREDENTIALS', async () => {
    const wrongPass = await request(app).post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'wrong-password',
      role: 'student',
    });
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body.error.code).toBe('INVALID_CREDENTIALS');

    const unknownUser = await request(app).post('/api/v1/auth/login').send({
      accountId: 'S99999',
      password: 'password123',
      role: 'student',
    });
    expect(unknownUser.status).toBe(401);
    expect(unknownUser.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects mismatched role with 403 ROLE_MISMATCH and inactive account with 403 ACCOUNT_INACTIVE', async () => {
    const wrongRole = await request(app).post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'password123',
      role: 'staff',
    });
    expect(wrongRole.status).toBe(403);
    expect(wrongRole.body.error.code).toBe('ROLE_MISMATCH');

    const inactive = await request(app).post('/api/v1/auth/login').send({
      accountId: 'S10999',
      password: 'password123',
      role: 'student',
    });
    expect(inactive.status).toBe(403);
    expect(inactive.body.error.code).toBe('ACCOUNT_INACTIVE');
  });

  it('enforces login rate limiting with 429 TOO_MANY_ATTEMPTS', async () => {
    const strictApp = createApp({
      config: loadEnv({
        NODE_ENV: 'test',
        LOGIN_RATE_LIMIT_MAX: '2',
        LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
      }),
      pool,
    });

    await request(strictApp).post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'bad',
      role: 'student',
    });
    await request(strictApp).post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'bad',
      role: 'student',
    });
    const third = await request(strictApp).post('/api/v1/auth/login').send({
      accountId: 'S10428',
      password: 'bad',
      role: 'student',
    });

    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('TOO_MANY_ATTEMPTS');
  });
});
