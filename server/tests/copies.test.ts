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

describe('Physical copies CRUD, PUT/PATCH support, derived stock, and circulation guards', () => {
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

  it('adds copies (explicit and auto-generated codes), updates via PUT and PATCH, and recalculates stock', async () => {
    const staff = await loginAgent('STF001', 'staff');

    // Add explicit barcode to The Midnight Library (initially 4 total, 2 available)
    const addRes = await staff.post('/api/v1/books/1/copies').send({
      copyCode: 'WB-00425',
      homeLocation: 'FIC HAI · A3',
      initialState: 'Available',
      condition: 'Good',
      notes: 'New paperback copy',
    });
    expect(addRes.status).toBe(201);
    expect(addRes.body.data.copy).toMatchObject({
      copyCode: 'WB-00425',
      state: 'Available',
      condition: 'Good',
      hasLoanHistory: false,
    });
    expect(addRes.body.data.updatedStockSummary).toMatchObject({
      totalCopies: 5,
      availableCopies: 3,
      borrowedCopies: 2,
    });

    // Duplicate barcode rejected
    const dupRes = await staff.post('/api/v1/books/1/copies').send({
      copyCode: 'wb-00425',
      homeLocation: 'FIC HAI · A3',
      initialState: 'Available',
      condition: 'Good',
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('DUPLICATE_COPY_CODE');

    // Auto-generate copyCode when omitted
    const autoRes = await staff.post('/api/v1/books/1/copies').send({
      homeLocation: 'FIC HAI · A3',
      initialState: 'Available',
      condition: 'Good',
    });
    expect(autoRes.status).toBe(201);
    expect(autoRes.body.data.copy.copyCode).toMatch(/^WB-\d+$/);

    // Update via PUT /api/v1/copies/:id (mark Damaged -> availableCopies drops by 1)
    const putRes = await staff.put('/api/v1/copies/WB-00425').send({
      homeLocation: 'FIC HAI · Repair',
      state: 'Damaged',
      condition: 'Damaged',
      notes: 'Torn cover',
    });
    expect(putRes.status).toBe(200);
    expect(putRes.body.data.copy.state).toBe('Damaged');
    expect(putRes.body.data.updatedStockSummary.damagedCopies).toBe(1);
    expect(putRes.body.data.updatedStockSummary.availableCopies).toBe(3);

    // Update via PATCH /api/v1/copies/:id (restore Available)
    const patchRes = await staff.patch('/api/v1/copies/WB-00425').send({
      homeLocation: 'FIC HAI · A3',
      state: 'Available',
      condition: 'Good',
      notes: null,
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.copy.state).toBe('Available');
    expect(patchRes.body.data.copy.notes).toBeNull();
    expect(patchRes.body.data.updatedStockSummary.availableCopies).toBe(4);

    // Clean copy with no circulation history can be deleted
    const delClean = await staff.delete('/api/v1/copies/WB-00425');
    expect(delClean.status).toBe(200);
  });

  it('blocks state edits on borrowed copies and blocks deletion of copies with loan history', async () => {
    const staff = await loginAgent('STF001', 'staff');

    // WB-00423 is currently Borrowed by Amira Khan
    const editBorrowed = await staff.put('/api/v1/copies/WB-00423').send({
      homeLocation: 'FIC HAI · A3',
      state: 'Available',
      condition: 'Good',
    });
    expect(editBorrowed.status).toBe(409);
    expect(editBorrowed.body.error.code).toBe('COPY_HAS_ACTIVE_LOAN_OR_HOLD');

    // WB-00422 is currently Available, but has historical returned loan BR-2040 -> cannot delete!
    const delWithHistory = await staff.delete('/api/v1/copies/WB-00422');
    expect(delWithHistory.status).toBe(409);
    expect(delWithHistory.body.error.code).toBe('COPY_HAS_LOAN_HISTORY');
  });
});
