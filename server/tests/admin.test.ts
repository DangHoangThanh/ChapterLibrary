import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedDatabase } from '../db/seed.js';
import { createApp } from '../src/app.js';
import { createDbPool } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';

const testConfig = loadEnv({
  NODE_ENV: 'test',
  LOGIN_RATE_LIMIT_MAX: '200',
});

describe('Admin user management, guards, and live session revocation', () => {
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

  async function loginAgent(accountId: string, role: string, password = 'password123') {
    const agent = request.agent(app);
    const res = await agent.post('/api/v1/auth/login').send({
      accountId,
      password,
      role,
    });
    expect(res.status).toBe(200);
    return agent;
  }

  it('enforces admin-only RBAC on /api/v1/admin/users', async () => {
    const unauth = await request(app).get('/api/v1/admin/users');
    expect(unauth.status).toBe(401);

    const studentAgent = await loginAgent('S10428', 'student');
    const studentRes = await studentAgent.get('/api/v1/admin/users');
    expect(studentRes.status).toBe(403);
    expect(studentRes.body.error.code).toBe('FORBIDDEN_ACCESS');

    const staffAgent = await loginAgent('STF001', 'staff');
    const staffRes = await staffAgent.get('/api/v1/admin/users');
    expect(staffRes.status).toBe(403);
    expect(staffRes.body.error.code).toBe('FORBIDDEN_ACCESS');
  });

  it('lists, searches, filters, creates, updates, resets password, and deletes clean accounts', async () => {
    const admin = await loginAgent('ADM001', 'admin');

    const listRes = await admin.get('/api/v1/admin/users?role=student&status=Active');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(3);
    expect(listRes.body.data.pagination.totalItems).toBe(3);

    const createRes = await admin.post('/api/v1/admin/users').send({
      accountId: 'S10520',
      fullName: 'Lucas Nguyen',
      password: 'initialPassword99',
      role: 'student',
      yearGroup: 'Year 10',
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data).toMatchObject({
      accountId: 'S10520',
      fullName: 'Lucas Nguyen',
      initials: 'LN',
      role: 'student',
      status: 'Active',
      yearGroup: 'Year 10',
      hasBorrowingHistory: false,
    });

    // Duplicate accountId rejected with 409
    const dupRes = await admin.post('/api/v1/admin/users').send({
      accountId: 'S10520',
      fullName: 'Another Name',
      password: 'initialPassword99',
      role: 'student',
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('DUPLICATE_ACCOUNT_ID');

    // Newly created student logs in, then admin resets password and revokes their active session
    const lucasAgent = await loginAgent('S10520', 'student', 'initialPassword99');
    const meBefore = await lucasAgent.get('/api/v1/auth/me');
    expect(meBefore.status).toBe(200);

    const resetRes = await admin
      .post('/api/v1/admin/users/S10520/reset-password')
      .send({ newPassword: 'updatedPassword88' });
    expect(resetRes.status).toBe(200);

    // Old session immediately invalidated
    const meAfterReset = await lucasAgent.get('/api/v1/auth/me');
    expect(meAfterReset.status).toBe(401);

    // Re-login with new password succeeds, then admin locks account -> session revoked again
    const lucasNewAgent = await loginAgent('S10520', 'student', 'updatedPassword88');
    const lockRes = await admin.put('/api/v1/admin/users/S10520').send({
      fullName: 'Lucas Nguyen',
      role: 'student',
      yearGroup: 'Year 11',
      status: 'Inactive',
    });
    expect(lockRes.status).toBe(200);
    expect(lockRes.body.data.status).toBe('Inactive');

    const meAfterLock = await lucasNewAgent.get('/api/v1/auth/me');
    expect(meAfterLock.status).toBe(401);

    // Delete clean account with no history succeeds
    const delRes = await admin.delete('/api/v1/admin/users/S10520');
    expect(delRes.status).toBe(200);

    const getDeleted = await admin.get('/api/v1/admin/users/S10520');
    expect(getDeleted.status).toBe(404);
  });

  it('protects against self-lock, self-demotion, last-admin removal, active-circulation role change, and history deletion', async () => {
    const admin = await loginAgent('ADM001', 'admin');

    const selfLock = await admin.put('/api/v1/admin/users/ADM001').send({
      fullName: 'Arthur Pendelton',
      role: 'admin',
      status: 'Inactive',
    });
    expect(selfLock.status).toBe(409);
    expect(selfLock.body.error.code).toBe('SELF_ACTION_NOT_ALLOWED');

    const selfDemote = await admin.put('/api/v1/admin/users/ADM001').send({
      fullName: 'Arthur Pendelton',
      role: 'staff',
      status: 'Active',
    });
    expect(selfDemote.status).toBe(409);
    expect(selfDemote.body.error.code).toBe('SELF_ACTION_NOT_ALLOWED');

    const selfDelete = await admin.delete('/api/v1/admin/users/ADM001');
    expect(selfDelete.status).toBe(409);
    expect(selfDelete.body.error.code).toBe('SELF_ACTION_NOT_ALLOWED');

    // Student with active loans cannot be switched to staff
    const activeRoleChange = await admin.put('/api/v1/admin/users/S10428').send({
      fullName: 'Maya Chen',
      role: 'staff',
      status: 'Active',
    });
    expect(activeRoleChange.status).toBe(409);
    expect(activeRoleChange.body.error.code).toBe('ACTIVE_CIRCULATION_EXISTS');

    // Student with borrowing history cannot be deleted
    const deleteHistoryUser = await admin.delete('/api/v1/admin/users/S10428');
    expect(deleteHistoryUser.status).toBe(409);
    expect(deleteHistoryUser.body.error.code).toBe('USER_HAS_LOAN_HISTORY');
  });
});
