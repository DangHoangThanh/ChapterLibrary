import type { Pool, PoolClient } from 'pg';
import type { HoldStatus, UserStatus } from '../../shared/domain.js';

export interface LockedStudentEligibilityRow {
  id: string;
  account_id: string;
  full_name: string;
  status: UserStatus;
  max_loans_limit: number;
  active_loans_count: number;
  overdue_loans_count: number;
  unpaid_fines: string;
}

export interface LockedBookForHoldRow {
  id: string;
  title: string;
  author: string;
  format: string;
  shelf_reference: string | null;
  cover_image_url: string | null;
}

export interface LockedAvailableCopyRow {
  id: string;
  copy_code: string;
  home_location: string;
}

export interface LockedHoldRow {
  id: string;
  hold_code: string;
  student_id: string;
  book_id: string;
  copy_id: string;
  status: HoldStatus;
}

export interface StaffActiveHoldRow {
  id: string;
  hold_code: string;
  status: 'Ready';
  requested_at: Date;
  collect_by: Date;
  student_id: string;
  student_account_id: string;
  student_full_name: string;
  student_year_group: string | null;
  book_id: string;
  book_title: string;
  book_author: string;
  book_cover_image_url: string | null;
  copy_id: string;
  copy_code: string;
  copy_home_location: string;
}

export class HoldsRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async generateNextHoldCode(): Promise<string> {
    const res = await this.db.query<{ seq: string }>(
      "SELECT nextval('hold_code_seq')::TEXT AS seq",
    );
    const num = Number(res.rows[0]?.seq ?? '1042');
    return `HLD-${num}`;
  }

  async lockStudentWithEligibility(
    studentId: string,
  ): Promise<LockedStudentEligibilityRow | null> {
    const res = await this.db.query<{
      id: string;
      account_id: string;
      full_name: string;
      status: UserStatus;
      max_loans_limit: number;
    }>(
      `SELECT id::TEXT AS id, account_id, full_name, status, max_loans_limit
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [studentId],
    );
    const user = res.rows[0];
    if (!user) return null;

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

    const m = metrics.rows[0]!;
    return {
      ...user,
      active_loans_count: Number(m.active_loans_count),
      overdue_loans_count: Number(m.overdue_loans_count),
      unpaid_fines: m.unpaid_fines,
    };
  }

  async lockBookByIdOrIsbn(
    identifier: string,
  ): Promise<LockedBookForHoldRow | null> {
    const trimmed = identifier.trim();
    const isSmallInt = /^\d{1,9}$/.test(trimmed);
    const res = await this.db.query<LockedBookForHoldRow>(
      isSmallInt
        ? `SELECT
             id::TEXT AS id,
             title,
             author,
             format,
             shelf_reference,
             cover_image_url
           FROM books
           WHERE id = $1::BIGINT OR LOWER(isbn) = LOWER($1::TEXT)
           LIMIT 1
           FOR UPDATE`
        : `SELECT
             id::TEXT AS id,
             title,
             author,
             format,
             shelf_reference,
             cover_image_url
           FROM books
           WHERE LOWER(isbn) = LOWER($1::TEXT)
           LIMIT 1
           FOR UPDATE`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async studentHasActiveHoldOrLoanOnBook(
    studentId: string,
    bookId: string,
  ): Promise<boolean> {
    const res = await this.db.query<{ dup: boolean }>(
      `SELECT (
         EXISTS (
           SELECT 1 FROM loans
           WHERE student_id = $1 AND book_id = $2 AND status = 'Active'
         )
         OR EXISTS (
           SELECT 1 FROM holds
           WHERE student_id = $1 AND book_id = $2 AND status = 'Ready'
         )
       ) AS dup`,
      [studentId, bookId],
    );
    return Boolean(res.rows[0]?.dup);
  }

  async lockFirstAvailableCopyForBook(
    bookId: string,
  ): Promise<LockedAvailableCopyRow | null> {
    const res = await this.db.query<LockedAvailableCopyRow>(
      `SELECT id::TEXT AS id, copy_code, home_location
       FROM physical_copies
       WHERE book_id = $1 AND state = 'Available'
       ORDER BY copy_code ASC, id ASC
       LIMIT 1
       FOR UPDATE`,
      [bookId],
    );
    return res.rows[0] ?? null;
  }

  async insertHold(params: {
    holdCode: string;
    studentId: string;
    bookId: string;
    copyId: string;
    collectBy: Date;
  }): Promise<{ id: string; requested_at: Date; collect_by: Date }> {
    const res = await this.db.query<{
      id: string;
      requested_at: Date;
      collect_by: Date;
    }>(
      `INSERT INTO holds (hold_code, student_id, book_id, copy_id, status, collect_by)
       VALUES ($1, $2, $3, $4, 'Ready', $5)
       RETURNING id::TEXT AS id, requested_at, collect_by`,
      [
        params.holdCode,
        params.studentId,
        params.bookId,
        params.copyId,
        params.collectBy,
      ],
    );
    return res.rows[0]!;
  }

  async markCopyState(
    copyId: string,
    newState: 'Available' | 'Reserved' | 'Borrowed',
  ): Promise<void> {
    await this.db.query(
      `UPDATE physical_copies
       SET state = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [copyId, newState],
    );
  }

  async lockHoldByIdOrCode(identifier: string): Promise<LockedHoldRow | null> {
    const trimmed = identifier.trim();
    const isNumeric = /^\d+$/.test(trimmed);
    const res = await this.db.query<LockedHoldRow>(
      isNumeric
        ? `SELECT
             id::TEXT AS id,
             hold_code,
             student_id::TEXT AS student_id,
             book_id::TEXT AS book_id,
             copy_id::TEXT AS copy_id,
             status
           FROM holds
           WHERE id = $1::BIGINT OR UPPER(hold_code) = UPPER($1::TEXT)
           LIMIT 1
           FOR UPDATE`
        : `SELECT
             id::TEXT AS id,
             hold_code,
             student_id::TEXT AS student_id,
             book_id::TEXT AS book_id,
             copy_id::TEXT AS copy_id,
             status
           FROM holds
           WHERE UPPER(hold_code) = UPPER($1::TEXT)
           LIMIT 1
           FOR UPDATE`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async lockCopyById(
    copyId: string,
  ): Promise<{ id: string; copy_code: string; state: string } | null> {
    const res = await this.db.query<{
      id: string;
      copy_code: string;
      state: string;
    }>(
      `SELECT id::TEXT AS id, copy_code, state
       FROM physical_copies
       WHERE id = $1
       FOR UPDATE`,
      [copyId],
    );
    return res.rows[0] ?? null;
  }

  async updateHoldStatus(
    holdId: string,
    status: 'Cancelled' | 'Fulfilled' | 'Expired',
  ): Promise<void> {
    await this.db.query(
      `UPDATE holds
       SET status = $2,
           resolved_at = NOW()
       WHERE id = $1`,
      [holdId, status],
    );
  }

  async listActiveHolds(filter: {
    q?: string;
    page: number;
    limit: number;
  }): Promise<{ rows: StaffActiveHoldRow[]; totalItems: number }> {
    const conditions: string[] = ["h.status = 'Ready'"];
    const params: unknown[] = [];

    if (filter.q) {
      params.push(`%${filter.q.toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(h.hold_code) LIKE $${idx}
        OR LOWER(u.account_id) LIKE $${idx}
        OR LOWER(u.full_name) LIKE $${idx}
        OR LOWER(pc.copy_code) LIKE $${idx}
        OR LOWER(b.title) LIKE $${idx}
      )`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::TEXT AS count
       FROM holds h
       JOIN users u ON u.id = h.student_id
       JOIN books b ON b.id = h.book_id
       JOIN physical_copies pc ON pc.id = h.copy_id
       ${whereClause}`,
      params,
    );
    const totalItems = Number(countRes.rows[0]?.count ?? '0');

    const offset = (filter.page - 1) * filter.limit;
    const dataParams = [...params, filter.limit, offset];
    const listRes = await this.db.query<StaffActiveHoldRow>(
      `SELECT
         h.id::TEXT AS id,
         h.hold_code,
         h.status,
         h.requested_at,
         h.collect_by,
         u.id::TEXT AS student_id,
         u.account_id AS student_account_id,
         u.full_name AS student_full_name,
         u.year_group AS student_year_group,
         b.id::TEXT AS book_id,
         b.title AS book_title,
         b.author AS book_author,
         b.cover_image_url AS book_cover_image_url,
         pc.id::TEXT AS copy_id,
         pc.copy_code,
         pc.home_location AS copy_home_location
       FROM holds h
       JOIN users u ON u.id = h.student_id
       JOIN books b ON b.id = h.book_id
       JOIN physical_copies pc ON pc.id = h.copy_id
       ${whereClause}
       ORDER BY h.collect_by ASC, h.id ASC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );

    return {
      rows: listRes.rows,
      totalItems,
    };
  }
}
