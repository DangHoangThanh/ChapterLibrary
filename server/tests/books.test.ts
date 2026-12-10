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

describe('Books catalog, public featured shelf, viewerContext, privacy, and book CRUD', () => {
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

  it('serves GET /api/v1/books/featured publicly without requiring authentication', async () => {
    const res = await request(app).get('/api/v1/books/featured?limit=4');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(4);
    expect(res.body.data[0]).toMatchObject({
      title: 'The Midnight Library',
      stockSummary: {
        totalCopies: 4,
        availableCopies: 2,
        isAvailableNow: true,
      },
    });
  });

  it('searches, filters (including availableNow=false), sorts, and paginates GET /api/v1/books', async () => {
    const maya = await loginAgent('S10428', 'student');

    const allRes = await maya.get('/api/v1/books?availableNow=false&limit=20');
    expect(allRes.status).toBe(200);
    expect(allRes.body.data.items).toHaveLength(10);

    const availOnly = await maya.get('/api/v1/books?availableNow=true&limit=20');
    expect(availOnly.status).toBe(200);
    // The Hobbit and The Giver have 0 available copies, so 8 of 10 are available
    expect(availOnly.body.data.items).toHaveLength(8);

    const vietRes = await maya.get('/api/v1/books?language=Vietnamese');
    expect(vietRes.status).toBe(200);
    expect(vietRes.body.data.items).toHaveLength(1);
    expect(vietRes.body.data.items[0].title).toBe('Dế Mèn Phiêu Lưu Ký');

    const unavailStaff = await (await loginAgent('STF001', 'staff')).get(
      '/api/v1/books?stock=unavailable',
    );
    expect(unavailStaff.status).toBe(200);
    expect(unavailStaff.body.data.items).toHaveLength(2);
  });

  it('computes accurate viewerContext and enforces student vs staff borrower privacy on GET /api/v1/books/:id', async () => {
    const maya = await loginAgent('S10428', 'student');
    const oliver = await loginAgent('S10312', 'student');
    const staff = await loginAgent('STF001', 'staff');

    // Maya viewing The Midnight Library (available, eligible -> canRequestHold = true!)
    const mayaMidnight = await maya.get('/api/v1/books/9781786892737');
    expect(mayaMidnight.status).toBe(200);
    expect(mayaMidnight.body.data.viewerContext).toMatchObject({
      canBorrow: true,
      canRequestHold: true,
      blockReason: null,
      activeLoansCount: 2,
      maxLoansLimit: 5,
      existingHoldCode: null,
    });
    // Borrower identity on WB-00423 must be masked for students
    const borrowedCopyForStudent = mayaMidnight.body.data.copies.find(
      (c: { copyCode: string }) => c.copyCode === 'WB-00423',
    );
    expect(borrowedCopyForStudent.displayLocation).toBe('Currently with a reader');
    expect(borrowedCopyForStudent.activeLoan).toBeNull();

    // Maya viewing Wonder (already borrowing -> blocked!)
    const mayaWonder = await maya.get('/api/v1/books/9780375869020');
    expect(mayaWonder.body.data.viewerContext.canRequestHold).toBe(false);
    expect(mayaWonder.body.data.viewerContext.blockReason).toContain(
      'already borrowing',
    );

    // Oliver viewing The Midnight Library (overdue loan -> blocked!)
    const oliverMidnight = await oliver.get('/api/v1/books/9781786892737');
    expect(oliverMidnight.body.data.viewerContext.canBorrow).toBe(false);
    expect(oliverMidnight.body.data.viewerContext.canRequestHold).toBe(false);
    expect(oliverMidnight.body.data.viewerContext.blockReason).toContain(
      'overdue',
    );

    // Staff viewing The Midnight Library sees activeLoan borrower details
    const staffMidnight = await staff.get('/api/v1/books/9781786892737');
    expect(staffMidnight.status).toBe(200);
    expect(staffMidnight.body.data.viewerContext).toBeNull();
    const borrowedCopyForStaff = staffMidnight.body.data.copies.find(
      (c: { copyCode: string }) => c.copyCode === 'WB-00423',
    );
    expect(borrowedCopyForStaff.activeLoan).toMatchObject({
      borrowCode: 'BR-2090',
      studentName: 'Amira Khan',
      studentAccountId: 'S10216',
    });
  });

  it('supports staff book creation, metadata update, duplicate ISBN guard, and safe deletion rules', async () => {
    const staff = await loginAgent('STF001', 'staff');
    const maya = await loginAgent('S10428', 'student');

    const forbiddenCreate = await maya.post('/api/v1/books').send({
      title: 'Forbidden',
      author: 'Student',
      isbn: '9781111111111',
      category: 'Fiction',
    });
    expect(forbiddenCreate.status).toBe(403);

    const createRes = await staff.post('/api/v1/books').send({
      title: 'The Wild Robot',
      author: 'Peter Brown',
      isbn: '9781848127272',
      category: 'Fiction',
      keywords: ['Robots', 'nature'],
      publisher: 'Piccadilly Press',
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data).toMatchObject({
      title: 'The Wild Robot',
      language: 'English',
      format: 'Paperback',
      stockSummary: {
        totalCopies: 0,
        availableCopies: 0,
        isAvailableNow: false,
      },
    });
    const newId = createRes.body.data._id;

    const dupIsbn = await staff.post('/api/v1/books').send({
      title: 'Duplicate ISBN',
      author: 'Author',
      isbn: '9781848127272',
      category: 'Fiction',
    });
    expect(dupIsbn.status).toBe(409);
    expect(dupIsbn.body.error.code).toBe('DUPLICATE_ISBN');

    const updateRes = await staff.put(`/api/v1/books/${newId}`).send({
      title: 'The Wild Robot Escapes',
      author: 'Peter Brown',
      isbn: '9781848127272',
      category: 'Fiction',
      publishedYear: 2018,
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.title).toBe('The Wild Robot Escapes');
    expect(updateRes.body.data.publishedYear).toBe(2018);

    // Seeded book with copies cannot be deleted
    const blockedDel = await staff.delete('/api/v1/books/1');
    expect(blockedDel.status).toBe(409);
    expect(blockedDel.body.error.code).toBe('BOOK_HAS_COPIES_OR_HISTORY');

    // Newly created book with 0 copies and 0 history can be deleted
    const okDel = await staff.delete(`/api/v1/books/${newId}`);
    expect(okDel.status).toBe(200);
  });
});
