import type { Pool, PoolClient } from 'pg';
import type {
  CopyCondition,
  CopyState,
  LoanStatus,
  UserStatus,
} from '../../shared/domain.js';

export interface StudentAccountMetricsRow {
  id: string;
  account_id: string;
  full_name: string;
  status: UserStatus;
  year_group: string | null;
  max_loans_limit: number;
  active_loans_count: number;
  overdue_loans_count: number;
  unpaid_fines: string;
}

export interface StudentCurrentLoanRow {
  id: string;
  borrow_code: string;
  copy_code: string;
  book_id: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
  borrowed_at: string;
  due_date: string;
  days_left: number;
  renewal_count: number;
  preview_due_date: string;
  other_ready_holds_count: number;
  available_copies_count: number;
}

export interface StudentReadyHoldRow {
  id: string;
  hold_code: string;
  status: 'Ready';
  requested_at: Date;
  collect_by: Date;
  book_id: string;
  book_title: string;
  book_author: string;
  book_format: string;
  book_cover_image_url: string | null;
  copy_id: string;
  copy_code: string;
  copy_home_location: string;
}

export interface StudentLoanHistoryRow {
  id: string;
  borrow_code: string;
  copy_code: string;
  book_id: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
  borrowed_at: string;
  due_date: string;
  returned_at: Date;
  return_condition: CopyCondition;
}

export interface LockedLoanForRenewalRow {
  id: string;
  borrow_code: string;
  student_id: string;
  book_id: string;
  status: LoanStatus;
  due_date: string;
  days_left: number;
  next_due_date: string;
  next_days_left: number;
  renewal_count: number;
}

export interface CopyCheckoutLookupRow {
  copy_id: string;
  copy_code: string;
  copy_state: CopyState;
  copy_condition: CopyCondition;
  copy_home_location: string;
  book_id: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
  default_due_date: string;
  active_loan_borrower_name: string | null;
  active_loan_borrower_account_id: string | null;
  active_loan_due_date: string | null;
  ready_hold_id: string | null;
  ready_hold_code: string | null;
  ready_hold_collect_by: Date | null;
  ready_hold_student_id: string | null;
  ready_hold_student_name: string | null;
  ready_hold_student_account_id: string | null;
}

export interface LockedCopyForIssueRow {
  id: string;
  copy_code: string;
  book_id: string;
  state: CopyState;
  condition: CopyCondition;
  home_location: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
}

export interface LockedReadyHoldForCopyRow {
  id: string;
  hold_code: string;
  student_id: string;
  copy_id: string;
  collect_by: Date;
}

export interface ActiveLoanByCopyRow {
  loan_id: string;
  borrow_code: string;
  borrowed_at: string;
  due_date: string;
  returning_today: string;
  days_left: number;
  copy_id: string;
  copy_code: string;
  copy_condition: CopyCondition;
  copy_home_location: string;
  book_id: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
  student_id: string;
  student_account_id: string;
  student_full_name: string;
  student_year_group: string | null;
  student_max_loans_limit: number;
  student_active_loans_count: number;
}

export interface StaffLoanRecordRow {
  id: string;
  borrow_code: string;
  status: LoanStatus;
  borrowed_at: string;
  due_date: string;
  days_left: number;
  returned_at: Date | null;
  return_condition: CopyCondition | null;
  book_id: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
  copy_id: string;
  copy_code: string;
  student_id: string;
  student_full_name: string;
  student_account_id: string;
}

export class LoansRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async generateNextBorrowCode(): Promise<string> {
    const res = await this.db.query<{ seq: string }>(
      "SELECT nextval('borrow_code_seq')::TEXT AS seq",
    );
    const num = Number(res.rows[0]?.seq ?? '2110');
    return `BR-${num}`;
  }

  async getCurrentDateIso(): Promise<string> {
    const res = await this.db.query<{ today: string }>(
      'SELECT CURRENT_DATE::DATE AS today',
    );
    return res.rows[0]!.today;
  }

  private async loadStudentMetrics(
    studentId: string,
  ): Promise<{
    active_loans_count: number;
    overdue_loans_count: number;
    unpaid_fines: string;
  }> {
    const metrics = await this.db.query<{
      active_loans_count: number;
      overdue_loans_count: number;
      unpaid_fines: string;
    }>(
      `SELECT
         COALESCE((
           SELECT COUNT(*)::INT
           FROM loans l
           WHERE l.student_id = $1 AND l.status = 'Active'
         ), 0) AS active_loans_count,
         COALESCE((
           SELECT COUNT(*)::INT
           FROM loans l
           WHERE l.student_id = $1 AND l.status = 'Active' AND l.due_date < CURRENT_DATE
         ), 0) AS overdue_loans_count,
         COALESCE((
           SELECT SUM(f.amount)::TEXT
           FROM fines f
           WHERE f.student_id = $1 AND f.status = 'Unpaid'
         ), '0.00') AS unpaid_fines`,
      [studentId],
    );
    return metrics.rows[0]!;
  }

  async getStudentWithMetricsById(
    studentId: string,
    forUpdate = false,
  ): Promise<StudentAccountMetricsRow | null> {
    const lockClause = forUpdate ? 'FOR UPDATE' : '';
    const res = await this.db.query<{
      id: string;
      account_id: string;
      full_name: string;
      status: UserStatus;
      year_group: string | null;
      max_loans_limit: number;
    }>(
      `SELECT
         id::TEXT AS id,
         account_id,
         full_name,
         status,
         year_group,
         max_loans_limit
       FROM users
       WHERE id = $1 AND role = 'student'
       ${lockClause}`,
      [studentId],
    );
    const user = res.rows[0];
    if (!user) return null;

    const m = await this.loadStudentMetrics(user.id);
    return {
      ...user,
      active_loans_count: Number(m.active_loans_count),
      overdue_loans_count: Number(m.overdue_loans_count),
      unpaid_fines: m.unpaid_fines,
    };
  }

  async getStudentWithMetricsByAccountId(
    accountId: string,
    forUpdate = false,
  ): Promise<StudentAccountMetricsRow | null> {
    const lockClause = forUpdate ? 'FOR UPDATE' : '';
    const res = await this.db.query<{
      id: string;
      account_id: string;
      full_name: string;
      status: UserStatus;
      year_group: string | null;
      max_loans_limit: number;
    }>(
      `SELECT
         id::TEXT AS id,
         account_id,
         full_name,
         status,
         year_group,
         max_loans_limit
       FROM users
       WHERE LOWER(account_id) = LOWER($1::TEXT) AND role = 'student'
       LIMIT 1
       ${lockClause}`,
      [accountId.trim()],
    );
    const user = res.rows[0];
    if (!user) return null;

    const m = await this.loadStudentMetrics(user.id);
    return {
      ...user,
      active_loans_count: Number(m.active_loans_count),
      overdue_loans_count: Number(m.overdue_loans_count),
      unpaid_fines: m.unpaid_fines,
    };
  }

  async listStudentCurrentLoans(
    studentId: string,
  ): Promise<StudentCurrentLoanRow[]> {
    const res = await this.db.query<StudentCurrentLoanRow>(
      `SELECT
         l.id::TEXT AS id,
         l.borrow_code,
         pc.copy_code,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.cover_image_url AS book_cover_image_url,
         l.borrowed_at,
         l.due_date,
         (l.due_date - CURRENT_DATE)::INT AS days_left,
         l.renewal_count,
         (l.due_date + 7)::DATE AS preview_due_date,
         COALESCE((
           SELECT COUNT(*)::INT
           FROM holds h
           WHERE h.book_id = l.book_id
             AND h.status = 'Ready'
             AND h.student_id <> l.student_id
         ), 0) AS other_ready_holds_count,
         COALESCE((
           SELECT COUNT(*)::INT
           FROM physical_copies pc2
           WHERE pc2.book_id = l.book_id
             AND pc2.state = 'Available'
         ), 0) AS available_copies_count
       FROM loans l
       JOIN physical_copies pc ON pc.id = l.copy_id
       JOIN books b ON b.id = l.book_id
       WHERE l.student_id = $1 AND l.status = 'Active'
       ORDER BY l.due_date ASC, l.id ASC`,
      [studentId],
    );
    return res.rows;
  }

  async listStudentReadyHolds(
    studentId: string,
  ): Promise<StudentReadyHoldRow[]> {
    const res = await this.db.query<StudentReadyHoldRow>(
      `SELECT
         h.id::TEXT AS id,
         h.hold_code,
         h.status,
         h.requested_at,
         h.collect_by,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.format AS book_format,
         b.cover_image_url AS book_cover_image_url,
         pc.id::TEXT AS copy_id,
         pc.copy_code,
         pc.home_location AS copy_home_location
       FROM holds h
       JOIN books b ON b.id = h.book_id
       JOIN physical_copies pc ON pc.id = h.copy_id
       WHERE h.student_id = $1 AND h.status = 'Ready'
       ORDER BY h.collect_by ASC, h.id ASC`,
      [studentId],
    );
    return res.rows;
  }

  async listStudentLoanHistory(
    studentId: string,
  ): Promise<StudentLoanHistoryRow[]> {
    const res = await this.db.query<StudentLoanHistoryRow>(
      `SELECT
         l.id::TEXT AS id,
         l.borrow_code,
         pc.copy_code,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.cover_image_url AS book_cover_image_url,
         l.borrowed_at,
         l.due_date,
         l.returned_at,
         COALESCE(l.return_condition, 'Good') AS return_condition
       FROM loans l
       JOIN physical_copies pc ON pc.id = l.copy_id
       JOIN books b ON b.id = l.book_id
       WHERE l.student_id = $1 AND l.status = 'Returned'
       ORDER BY l.returned_at DESC NULLS LAST, l.id DESC`,
      [studentId],
    );
    return res.rows;
  }

  async lockLoanByIdOrCode(
    identifier: string,
  ): Promise<LockedLoanForRenewalRow | null> {
    const trimmed = identifier.trim();
    const isNumeric = /^\d+$/.test(trimmed);
    const res = await this.db.query<LockedLoanForRenewalRow>(
      isNumeric
        ? `SELECT
             id::TEXT AS id,
             borrow_code,
             student_id::TEXT AS student_id,
             book_id::TEXT AS book_id,
             status,
             due_date,
             (due_date - CURRENT_DATE)::INT AS days_left,
             (due_date + 7)::DATE AS next_due_date,
             (due_date + 7 - CURRENT_DATE)::INT AS next_days_left,
             renewal_count
           FROM loans
           WHERE id = $1::BIGINT OR UPPER(borrow_code) = UPPER($1::TEXT)
           LIMIT 1
           FOR UPDATE`
        : `SELECT
             id::TEXT AS id,
             borrow_code,
             student_id::TEXT AS student_id,
             book_id::TEXT AS book_id,
             status,
             due_date,
             (due_date - CURRENT_DATE)::INT AS days_left,
             (due_date + 7)::DATE AS next_due_date,
             (due_date + 7 - CURRENT_DATE)::INT AS next_days_left,
             renewal_count
           FROM loans
           WHERE UPPER(borrow_code) = UPPER($1::TEXT)
           LIMIT 1
           FOR UPDATE`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async hasCompetingReservationBlockingBook(
    bookId: string,
    studentId: string,
  ): Promise<boolean> {
    const res = await this.db.query<{ blocked: boolean }>(
      `SELECT (
         EXISTS (
           SELECT 1
           FROM holds h
           WHERE h.book_id = $1
             AND h.status = 'Ready'
             AND h.student_id <> $2
         )
         AND NOT EXISTS (
           SELECT 1
           FROM physical_copies pc
           WHERE pc.book_id = $1
             AND pc.state = 'Available'
         )
       ) AS blocked`,
      [bookId, studentId],
    );
    return Boolean(res.rows[0]?.blocked);
  }

  async extendLoanForRenewal(loanId: string): Promise<void> {
    await this.db.query(
      `UPDATE loans
       SET due_date = due_date + 7,
           renewal_count = renewal_count + 1
       WHERE id = $1`,
      [loanId],
    );
  }

  async getCopyCheckoutLookup(
    copyCode: string,
  ): Promise<CopyCheckoutLookupRow | null> {
    const res = await this.db.query<CopyCheckoutLookupRow>(
      `SELECT
         pc.id::TEXT AS copy_id,
         pc.copy_code,
         pc.state AS copy_state,
         pc.condition AS copy_condition,
         pc.home_location AS copy_home_location,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.cover_image_url AS book_cover_image_url,
         (CURRENT_DATE + 14)::DATE AS default_due_date,
         lu.full_name AS active_loan_borrower_name,
         lu.account_id AS active_loan_borrower_account_id,
         l.due_date AS active_loan_due_date,
         h.id::TEXT AS ready_hold_id,
         h.hold_code AS ready_hold_code,
         h.collect_by AS ready_hold_collect_by,
         hu.id::TEXT AS ready_hold_student_id,
         hu.full_name AS ready_hold_student_name,
         hu.account_id AS ready_hold_student_account_id
       FROM physical_copies pc
       JOIN books b ON b.id = pc.book_id
       LEFT JOIN loans l ON l.copy_id = pc.id AND l.status = 'Active'
       LEFT JOIN users lu ON lu.id = l.student_id
       LEFT JOIN holds h ON h.copy_id = pc.id AND h.status = 'Ready'
       LEFT JOIN users hu ON hu.id = h.student_id
       WHERE UPPER(pc.copy_code) = UPPER($1::TEXT)
       LIMIT 1`,
      [copyCode.trim()],
    );
    return res.rows[0] ?? null;
  }

  async resolveCopyIdsByCodes(
    upperCopyCodes: string[],
  ): Promise<Array<{ id: string; copy_code: string }>> {
    const res = await this.db.query<{ id: string; copy_code: string }>(
      `SELECT id::TEXT AS id, copy_code
       FROM physical_copies
       WHERE UPPER(copy_code) = ANY($1::TEXT[])`,
      [upperCopyCodes],
    );
    return res.rows;
  }

  async lockReadyHoldsForCopies(
    copyIds: string[],
  ): Promise<LockedReadyHoldForCopyRow[]> {
    if (copyIds.length === 0) return [];
    const res = await this.db.query<LockedReadyHoldForCopyRow>(
      `SELECT
         id::TEXT AS id,
         hold_code,
         student_id::TEXT AS student_id,
         copy_id::TEXT AS copy_id,
         collect_by
       FROM holds
       WHERE copy_id = ANY($1::BIGINT[]) AND status = 'Ready'
       ORDER BY id ASC
       FOR UPDATE`,
      [copyIds],
    );
    return res.rows;
  }

  async lockCopiesForIssueAscending(
    copyIds: string[],
  ): Promise<LockedCopyForIssueRow[]> {
    if (copyIds.length === 0) return [];
    // Lock physical_copies first in ascending id order, then join book metadata
    const locked = await this.db.query<{
      id: string;
      copy_code: string;
      book_id: string;
      state: CopyState;
      condition: CopyCondition;
      home_location: string;
    }>(
      `SELECT
         id::TEXT AS id,
         copy_code,
         book_id::TEXT AS book_id,
         state,
         condition,
         home_location
       FROM physical_copies
       WHERE id = ANY($1::BIGINT[])
       ORDER BY id ASC
       FOR UPDATE`,
      [copyIds],
    );

    const bookIds = [...new Set(locked.rows.map((r) => r.book_id))];
    const booksRes = await this.db.query<{
      id: string;
      title: string;
      author: string;
      cover_image_url: string | null;
    }>(
      `SELECT
         id::TEXT AS id,
         title,
         author,
         cover_image_url
       FROM books
       WHERE id = ANY($1::BIGINT[])`,
      [bookIds],
    );
    const booksById = new Map(booksRes.rows.map((b) => [b.id, b]));

    return locked.rows.map((row) => {
      const book = booksById.get(row.book_id)!;
      return {
        ...row,
        book_title: book.title,
        book_author: book.author,
        book_cover_image_url: book.cover_image_url,
      };
    });
  }

  async markCopyBorrowed(copyId: string): Promise<void> {
    await this.db.query(
      `UPDATE physical_copies
       SET state = 'Borrowed',
           updated_at = NOW()
       WHERE id = $1`,
      [copyId],
    );
  }

  async markHoldFulfilled(holdId: string): Promise<void> {
    await this.db.query(
      `UPDATE holds
       SET status = 'Fulfilled',
           resolved_at = NOW()
       WHERE id = $1`,
      [holdId],
    );
  }

  async insertLoan(params: {
    borrowCode: string;
    studentId: string;
    bookId: string;
    copyId: string;
    dueDate: string;
  }): Promise<{ id: string; borrowed_at: string; due_date: string }> {
    const res = await this.db.query<{
      id: string;
      borrowed_at: string;
      due_date: string;
    }>(
      `INSERT INTO loans (
         borrow_code,
         student_id,
         book_id,
         copy_id,
         status,
         borrowed_at,
         due_date,
         renewal_count
       )
       VALUES ($1, $2, $3, $4, 'Active', CURRENT_DATE, $5::DATE, 0)
       RETURNING id::TEXT AS id, borrowed_at, due_date`,
      [
        params.borrowCode,
        params.studentId,
        params.bookId,
        params.copyId,
        params.dueDate,
      ],
    );
    return res.rows[0]!;
  }

  async findActiveLoanByCopyCode(
    copyCode: string,
  ): Promise<ActiveLoanByCopyRow | null> {
    const res = await this.db.query<ActiveLoanByCopyRow>(
      `SELECT
         l.id::TEXT AS loan_id,
         l.borrow_code,
         l.borrowed_at,
         l.due_date,
         CURRENT_DATE::DATE AS returning_today,
         (l.due_date - CURRENT_DATE)::INT AS days_left,
         pc.id::TEXT AS copy_id,
         pc.copy_code,
         pc.condition AS copy_condition,
         pc.home_location AS copy_home_location,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.cover_image_url AS book_cover_image_url,
         u.id::TEXT AS student_id,
         u.account_id AS student_account_id,
         u.full_name AS student_full_name,
         u.year_group AS student_year_group,
         u.max_loans_limit AS student_max_loans_limit,
         COALESCE((
           SELECT COUNT(*)::INT
           FROM loans l2
           WHERE l2.student_id = u.id AND l2.status = 'Active'
         ), 0) AS student_active_loans_count
       FROM physical_copies pc
       JOIN loans l ON l.copy_id = pc.id AND l.status = 'Active'
       JOIN books b ON b.id = l.book_id
       JOIN users u ON u.id = l.student_id
       WHERE UPPER(pc.copy_code) = UPPER($1::TEXT)
       LIMIT 1`,
      [copyCode.trim()],
    );
    return res.rows[0] ?? null;
  }

  async findLoanIdentifiersByIdOrCode(identifier: string): Promise<{
    id: string;
    student_id: string;
    copy_id: string;
  } | null> {
    const trimmed = identifier.trim();
    const isNumeric = /^\d+$/.test(trimmed);
    const res = await this.db.query<{
      id: string;
      student_id: string;
      copy_id: string;
    }>(
      isNumeric
        ? `SELECT
             id::TEXT AS id,
             student_id::TEXT AS student_id,
             copy_id::TEXT AS copy_id
           FROM loans
           WHERE id = $1::BIGINT OR UPPER(borrow_code) = UPPER($1::TEXT)
           LIMIT 1`
        : `SELECT
             id::TEXT AS id,
             student_id::TEXT AS student_id,
             copy_id::TEXT AS copy_id
           FROM loans
           WHERE UPPER(borrow_code) = UPPER($1::TEXT)
           LIMIT 1`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async lockCopyForReturn(copyId: string): Promise<{
    id: string;
    copy_code: string;
    home_location: string;
    state: CopyState;
    condition: CopyCondition;
  } | null> {
    const res = await this.db.query<{
      id: string;
      copy_code: string;
      home_location: string;
      state: CopyState;
      condition: CopyCondition;
    }>(
      `SELECT
         id::TEXT AS id,
         copy_code,
         home_location,
         state,
         condition
       FROM physical_copies
       WHERE id = $1
       FOR UPDATE`,
      [copyId],
    );
    return res.rows[0] ?? null;
  }

  async lockLoanByIdForReturn(loanId: string): Promise<{
    id: string;
    borrow_code: string;
    status: LoanStatus;
    borrowed_at: string;
    due_date: string;
  } | null> {
    const res = await this.db.query<{
      id: string;
      borrow_code: string;
      status: LoanStatus;
      borrowed_at: string;
      due_date: string;
    }>(
      `SELECT
         id::TEXT AS id,
         borrow_code,
         status,
         borrowed_at,
         due_date
       FROM loans
       WHERE id = $1
       FOR UPDATE`,
      [loanId],
    );
    return res.rows[0] ?? null;
  }

  async completeLoanReturn(params: {
    loanId: string;
    copyId: string;
    condition: CopyCondition;
    conditionNote: string | null;
    newCopyState: 'Available' | 'Damaged' | 'Lost';
  }): Promise<{ returned_at: Date }> {
    const loanRes = await this.db.query<{ returned_at: Date }>(
      `UPDATE loans
       SET status = 'Returned',
           returned_at = NOW(),
           return_condition = $2,
           condition_note = $3
       WHERE id = $1
       RETURNING returned_at`,
      [params.loanId, params.condition, params.conditionNote],
    );

    await this.db.query(
      `UPDATE physical_copies
       SET state = $2,
           condition = $3,
           updated_at = NOW()
       WHERE id = $1`,
      [params.copyId, params.newCopyState, params.condition],
    );

    return loanRes.rows[0]!;
  }

  async listStaffLoans(filter: {
    tab: 'active' | 'returned';
    q?: string;
    status: 'all' | 'overdue' | 'due_soon' | 'on_loan';
    sortBy: 'dueDate' | 'borrowedAt' | 'returnedAt';
    sortOrder: 'asc' | 'desc';
    page: number;
    limit: number;
  }): Promise<{ rows: StaffLoanRecordRow[]; totalItems: number }> {
    const conditions: string[] = [
      filter.tab === 'active'
        ? "l.status = 'Active'"
        : "l.status = 'Returned'",
    ];
    const params: unknown[] = [];

    if (filter.tab === 'active') {
      if (filter.status === 'overdue') {
        conditions.push('l.due_date < CURRENT_DATE');
      } else if (filter.status === 'due_soon') {
        conditions.push(
          'l.due_date >= CURRENT_DATE AND l.due_date <= CURRENT_DATE + 2',
        );
      } else if (filter.status === 'on_loan') {
        conditions.push('l.due_date > CURRENT_DATE + 2');
      }
    }

    if (filter.q) {
      params.push(`%${filter.q.toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(u.full_name) LIKE $${idx}
        OR LOWER(u.account_id) LIKE $${idx}
        OR LOWER(pc.copy_code) LIKE $${idx}
        OR LOWER(l.borrow_code) LIKE $${idx}
        OR LOWER(b.title) LIKE $${idx}
      )`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::TEXT AS count
       FROM loans l
       JOIN users u ON u.id = l.student_id
       JOIN books b ON b.id = l.book_id
       JOIN physical_copies pc ON pc.id = l.copy_id
       ${whereClause}`,
      params,
    );
    const totalItems = Number(countRes.rows[0]?.count ?? '0');

    const sortColumn =
      filter.sortBy === 'borrowedAt'
        ? 'l.borrowed_at'
        : filter.sortBy === 'returnedAt'
          ? 'l.returned_at'
          : 'l.due_date';
    const direction = filter.sortOrder === 'desc' ? 'DESC' : 'ASC';
    const nullsClause =
      filter.sortBy === 'returnedAt' ? ' NULLS LAST' : '';
    const secondarySort = direction === 'DESC' ? 'l.id DESC' : 'l.id ASC';

    const offset = (filter.page - 1) * filter.limit;
    const dataParams = [...params, filter.limit, offset];
    const listRes = await this.db.query<StaffLoanRecordRow>(
      `SELECT
         l.id::TEXT AS id,
         l.borrow_code,
         l.status,
         l.borrowed_at,
         l.due_date,
         (l.due_date - CURRENT_DATE)::INT AS days_left,
         l.returned_at,
         l.return_condition,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.cover_image_url AS book_cover_image_url,
         pc.id::TEXT AS copy_id,
         pc.copy_code,
         u.id::TEXT AS student_id,
         u.full_name AS student_full_name,
         u.account_id AS student_account_id
       FROM loans l
       JOIN users u ON u.id = l.student_id
       JOIN books b ON b.id = l.book_id
       JOIN physical_copies pc ON pc.id = l.copy_id
       ${whereClause}
       ORDER BY ${sortColumn} ${direction}${nullsClause}, ${secondarySort}
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );

    return {
      rows: listRes.rows,
      totalItems,
    };
  }
}
