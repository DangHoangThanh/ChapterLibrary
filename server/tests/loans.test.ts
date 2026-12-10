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

describe('Student borrowing dashboard, online renewal, staff counter checkout, return inspection, and loan records', () => {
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

  it('returns student borrowing dashboard and enforces 1-time online renewal and reservation blocks', async () => {
    const maya = await loginAgent('S10428', 'student');
    const oliver = await loginAgent('S10312', 'student');
    const amira = await loginAgent('S10216', 'student');
    const staff = await loginAgent('STF001', 'staff');

    // Maya places a hold on The Midnight Library (WB-00421)
    const holdRes = await maya.post('/api/v1/holds').send({ bookId: '1' });
    expect(holdRes.status).toBe(201);

    const dashRes = await maya.get('/api/v1/me/borrowing');
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.accountSummary).toMatchObject({
      canBorrow: true,
      statusText: 'You can borrow',
      activeLoansCount: 2,
      maxLoansLimit: 5,
      remainingLoanSpace: 3,
      overdueBooksCount: 0,
      unpaidFines: 0,
    });
    expect(dashRes.body.data.currentLoans).toHaveLength(2);
    expect(dashRes.body.data.holdRequests).toHaveLength(1);
    expect(dashRes.body.data.holdRequests[0]).toMatchObject({
      holdCode: 'HLD-1042',
      pickupLocation: 'Main library counter',
    });
    expect(dashRes.body.data.borrowingHistory).toHaveLength(1);
    expect(dashRes.body.data.borrowingHistory[0].borrowCode).toBe('BR-2040');

    // Maya renews BR-2098 once -> succeeds (+7 days)
    const renewRes = await maya.post('/api/v1/loans/BR-2098/renew');
    expect(renewRes.status).toBe(200);
    expect(renewRes.body.message).toBe('Loan renewed for 7 days');
    expect(renewRes.body.data).toMatchObject({
      borrowCode: 'BR-2098',
      daysLeft: 14,
      renewalCount: 1,
      canRenew: false,
    });

    // Second renewal on BR-2098 -> 403 RENEWAL_NOT_ELIGIBLE
    const secondRenew = await maya.post('/api/v1/loans/BR-2098/renew');
    expect(secondRenew.status).toBe(403);
    expect(secondRenew.body.error.code).toBe('RENEWAL_NOT_ELIGIBLE');

    // Oliver cannot renew overdue BR-2081
    const overdueRenew = await oliver.post('/api/v1/loans/BR-2081/renew');
    expect(overdueRenew.status).toBe(403);
    expect(overdueRenew.body.error.code).toBe('RENEWAL_NOT_ELIGIBLE');

    // Maya cannot probe/renew Oliver's loan BR-2081 -> 404 LOAN_NOT_FOUND
    const foreignRenew = await maya.post('/api/v1/loans/BR-2081/renew');
    expect(foreignRenew.status).toBe(404);
    expect(foreignRenew.body.error.code).toBe('LOAN_NOT_FOUND');

    // Mark the only remaining available copy WB-00422 as Damaged so 0 shelf copies remain while Maya holds HLD-1042
    const damageCopy = await staff.put('/api/v1/copies/WB-00422').send({
      homeLocation: 'FIC HAI · Repair',
      state: 'Damaged',
      condition: 'Damaged',
    });
    expect(damageCopy.status).toBe(200);

    // Amira (who borrows WB-00423 of The Midnight Library, BR-2090) is now blocked from renewing because Maya holds the last reservable copy
    const amiraDash = await amira.get('/api/v1/me/borrowing');
    expect(amiraDash.body.data.currentLoans[0].canRenew).toBe(false);
    const blockedByHold = await amira.post('/api/v1/loans/BR-2090/renew');
    expect(blockedByHold.status).toBe(403);
    expect(blockedByHold.body.error.code).toBe('RENEWAL_NOT_ELIGIBLE');
  });

  it('validates student lookup, copy checkout-check, atomic batch issue with hold fulfillment, and loan limit rollback', async () => {
    const maya = await loginAgent('S10428', 'student');
    const staff = await loginAgent('STF001', 'staff');

    // Maya places hold HLD-1042 on WB-00421
    const holdRes = await maya.post('/api/v1/holds').send({ bookId: '1' });
    expect(holdRes.status).toBe(201);

    // Step 1: Staff looks up Maya (S10428)
    const studentProfile = await staff.get('/api/v1/staff/students/S10428');
    expect(studentProfile.status).toBe(200);
    expect(studentProfile.body.data).toMatchObject({
      student: {
        accountId: 'S10428',
        fullName: 'Maya Chen',
        initials: 'MC',
        yearGroup: 'Year 10',
      },
      eligibility: {
        isEligible: true,
        activeLoansCount: 2,
        maxLoansLimit: 5,
        remainingLoanSpace: 3,
      },
      activeHolds: [
        {
          holdCode: 'HLD-1042',
          copyCode: 'WB-00421',
          bookTitle: 'The Midnight Library',
        },
      ],
    });

    // Non-student or missing account -> 404 STUDENT_NOT_FOUND
    const nonStudent = await staff.get('/api/v1/staff/students/ADM001');
    expect(nonStudent.status).toBe(404);
    expect(nonStudent.body.error.code).toBe('STUDENT_NOT_FOUND');

    // Step 2: Copy checkout-check across Available, Reserved-for-self, Reserved-for-other, and Borrowed
    const checkReservedSelf = await staff
      .get('/api/v1/staff/copies/WB-00421/checkout-check')
      .query({ studentAccountId: 'S10428' });
    expect(checkReservedSelf.status).toBe(200);
    expect(checkReservedSelf.body.data).toMatchObject({
      canAdd: true,
      availabilityBadge: 'Reserved for Maya',
      associatedHold: { holdCode: 'HLD-1042' },
      blockingInfo: null,
    });
    const defaultDueDate: string =
      checkReservedSelf.body.data.defaultDueDate;
    expect(defaultDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const checkReservedOther = await staff
      .get('/api/v1/staff/copies/WB-00421/checkout-check')
      .query({ studentAccountId: 'S10216' });
    expect(checkReservedOther.status).toBe(200);
    expect(checkReservedOther.body.data.canAdd).toBe(false);
    expect(checkReservedOther.body.data.blockingInfo.reasonCode).toBe(
      'RESERVED_FOR_OTHER',
    );

    const checkBorrowed = await staff
      .get('/api/v1/staff/copies/WB-00423/checkout-check')
      .query({ studentAccountId: 'S10428' });
    expect(checkBorrowed.status).toBe(200);
    expect(checkBorrowed.body.data.canAdd).toBe(false);
    expect(checkBorrowed.body.data.blockingInfo).toMatchObject({
      reasonCode: 'ALREADY_BORROWED',
      currentBorrowerAccountId: 'S10216',
    });

    const checkAvailable = await staff
      .get('/api/v1/staff/copies/WB-00511/checkout-check')
      .query({ studentAccountId: 'S10428' });
    expect(checkAvailable.status).toBe(200);
    expect(checkAvailable.body.data).toMatchObject({
      canAdd: true,
      availabilityBadge: 'Available',
    });

    // Duplicate copyCode in batch -> 400 DUPLICATE_COPY_IN_BATCH
    const dupBatch = await staff.post('/api/v1/staff/loans/issue').send({
      studentAccountId: 'S10428',
      items: [
        { copyCode: 'WB-00511', dueDate: defaultDueDate },
        { copyCode: 'wb-00511', dueDate: defaultDueDate },
      ],
    });
    expect(dupBatch.status).toBe(400);
    expect(dupBatch.body.error.code).toBe('DUPLICATE_COPY_IN_BATCH');

    // Ineligible borrower (Oliver S10312 has overdue book) -> 403 BORROWER_INELIGIBLE
    const ineligibleIssue = await staff.post('/api/v1/staff/loans/issue').send({
      studentAccountId: 'S10312',
      items: [{ copyCode: 'WB-00511', dueDate: defaultDueDate }],
    });
    expect(ineligibleIssue.status).toBe(403);
    expect(ineligibleIssue.body.error.code).toBe('BORROWER_INELIGIBLE');

    // Copy reserved for Maya cannot be issued to Amira -> 409 COPY_NOT_AVAILABLE_FOR_STUDENT
    const wrongHolderIssue = await staff
      .post('/api/v1/staff/loans/issue')
      .send({
        studentAccountId: 'S10216',
        items: [{ copyCode: 'WB-00421', dueDate: defaultDueDate }],
      });
    expect(wrongHolderIssue.status).toBe(409);
    expect(wrongHolderIssue.body.error.code).toBe(
      'COPY_NOT_AVAILABLE_FOR_STUDENT',
    );

    // Step 3: Valid batch checkout of WB-00421 (reserved for Maya) + WB-00511 (available)
    const issueRes = await staff.post('/api/v1/staff/loans/issue').send({
      studentAccountId: 'S10428',
      items: [
        { copyCode: 'WB-00421', dueDate: defaultDueDate },
        { copyCode: 'WB-00511', dueDate: defaultDueDate },
      ],
    });
    expect(issueRes.status).toBe(201);
    expect(issueRes.body.data.borrowEntries).toHaveLength(2);
    expect(issueRes.body.data.fulfilledHolds).toEqual([
      {
        holdCode: 'HLD-1042',
        copyCode: 'WB-00421',
        message:
          'WB-00421 was reserved for Maya. Collection is confirmed; this copy is no longer held.',
      },
    ]);
    expect(issueRes.body.data.borrowerSummary).toMatchObject({
      accountId: 'S10428',
      loansBefore: 2,
      loansNow: 4,
      maxLoansLimit: 5,
      remainingLoanSpace: 1,
    });

    // Attempting to issue 2 more books when Maya is at 4/5 -> 403 LOAN_LIMIT_EXCEEDED and full rollback
    const limitExceeded = await staff.post('/api/v1/staff/loans/issue').send({
      studentAccountId: 'S10428',
      items: [
        { copyCode: 'WB-00901', dueDate: defaultDueDate },
        { copyCode: 'WB-00902', dueDate: defaultDueDate },
      ],
    });
    expect(limitExceeded.status).toBe(403);
    expect(limitExceeded.body.error.code).toBe('LOAN_LIMIT_EXCEEDED');

    const copyCheckAfterRollback = await pool.query<{ state: string }>(
      "SELECT state FROM physical_copies WHERE copy_code = 'WB-00901'",
    );
    expect(copyCheckAfterRollback.rows[0]?.state).toBe('Available');
  });

  it('handles active loan lookup by barcode, Good/Damaged returns, double-return conflict, and loan records filtering', async () => {
    const staff = await loginAgent('STF001', 'staff');

    // Active loan lookup on WB-00632 (BR-2106, Maya Chen)
    const lookupRes = await staff.get(
      '/api/v1/staff/loans/active-by-copy/WB-00632',
    );
    expect(lookupRes.status).toBe(200);
    expect(lookupRes.body.data).toMatchObject({
      loan: {
        borrowCode: 'BR-2106',
        isOverdue: false,
        timingBadge: 'On time',
      },
      copy: {
        copyCode: 'WB-00632',
        currentCondition: 'Good',
      },
      borrower: {
        accountId: 'S10428',
        activeLoansBeforeReturn: 2,
        activeLoansAfterReturn: 1,
      },
    });

    // Available copy has no active loan -> 404 ACTIVE_LOAN_NOT_FOUND
    const missingActive = await staff.get(
      '/api/v1/staff/loans/active-by-copy/WB-00951',
    );
    expect(missingActive.status).toBe(404);
    expect(missingActive.body.error.code).toBe('ACTIVE_LOAN_NOT_FOUND');

    // Return BR-2106 in Good condition -> WB-00632 becomes Available
    const returnGood = await staff
      .post('/api/v1/staff/loans/BR-2106/return')
      .send({
        condition: 'Good',
        conditionNote: 'Clean pages',
      });
    expect(returnGood.status).toBe(200);
    expect(returnGood.body.data).toMatchObject({
      borrowCode: 'BR-2106',
      status: 'Returned',
      returnCondition: 'Good',
      conditionNote: 'Clean pages',
      borrower: {
        accountId: 'S10428',
        loansBefore: 2,
        loansAfter: 1,
      },
      copy: {
        copyCode: 'WB-00632',
        newState: 'Available',
      },
    });

    // Returning BR-2106 a second time -> 409 LOAN_ALREADY_RETURNED
    const doubleReturn = await staff
      .post('/api/v1/staff/loans/BR-2106/return')
      .send({ condition: 'Good' });
    expect(doubleReturn.status).toBe(409);
    expect(doubleReturn.body.error.code).toBe('LOAN_ALREADY_RETURNED');

    // Return BR-2098 (WB-00216) as Damaged -> copy state becomes Damaged
    const returnDamaged = await staff
      .post('/api/v1/staff/loans/BR-2098/return')
      .send({
        condition: 'Damaged',
        conditionNote: 'Torn spine',
      });
    expect(returnDamaged.status).toBe(200);
    expect(returnDamaged.body.data.copy).toMatchObject({
      copyCode: 'WB-00216',
      newState: 'Damaged',
    });

    // Loan records filtering: overdue, due_soon, and returned history
    const overduePage = await staff
      .get('/api/v1/staff/loans')
      .query({ tab: 'active', status: 'overdue' });
    expect(overduePage.status).toBe(200);
    expect(overduePage.body.data.items).toHaveLength(1);
    expect(overduePage.body.data.items[0]).toMatchObject({
      borrowCode: 'BR-2081',
      isOverdue: true,
      statusBadge: 'Overdue · 2 days',
    });

    const dueSoonPage = await staff
      .get('/api/v1/staff/loans')
      .query({ tab: 'active', status: 'due_soon' });
    expect(dueSoonPage.status).toBe(200);
    expect(dueSoonPage.body.data.items).toHaveLength(1);
    expect(dueSoonPage.body.data.items[0]).toMatchObject({
      borrowCode: 'BR-2090',
      isOverdue: false,
      statusBadge: 'Due tomorrow',
    });

    const returnedPage = await staff.get('/api/v1/staff/loans').query({
      tab: 'returned',
      q: 'S10428',
      sortBy: 'returnedAt',
      sortOrder: 'desc',
    });
    expect(returnedPage.status).toBe(200);
    expect(returnedPage.body.data.items).toHaveLength(3);
    expect(returnedPage.body.data.items[0].statusBadge).toBe('Returned');
  });
});
