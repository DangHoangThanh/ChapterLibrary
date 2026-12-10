import type { Pool, PoolClient } from 'pg';
import type { CopyCondition, CopyState } from '../../shared/domain.js';

export interface PhysicalCopyRow {
  id: string;
  copy_code: string;
  book_id: string;
  home_location: string;
  state: CopyState;
  condition: CopyCondition;
  notes: string | null;
  has_loan_history: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface LockedCopyRow {
  id: string;
  copy_code: string;
  book_id: string;
  home_location: string;
  state: CopyState;
  condition: CopyCondition;
  notes: string | null;
}

export interface StockSummaryRow {
  total_copies: number;
  available_copies: number;
  borrowed_copies: number;
  reserved_copies: number;
  damaged_copies: number;
  lost_copies: number;
}

const COPY_SELECT = `
  SELECT
    pc.id::TEXT AS id,
    pc.copy_code,
    pc.book_id::TEXT AS book_id,
    pc.home_location,
    pc.state,
    pc.condition,
    pc.notes,
    (
      EXISTS (SELECT 1 FROM loans l WHERE l.copy_id = pc.id)
      OR EXISTS (SELECT 1 FROM holds h WHERE h.copy_id = pc.id)
    ) AS has_loan_history,
    pc.created_at,
    pc.updated_at
  FROM physical_copies pc
`;

export class CopiesRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async generateNextCopyCode(): Promise<string> {
    const res = await this.db.query<{ seq: string }>(
      "SELECT nextval('copy_code_seq')::TEXT AS seq",
    );
    const num = Number(res.rows[0]?.seq ?? '1000');
    return `WB-${String(num).padStart(5, '0')}`;
  }

  async findById(copyId: string): Promise<PhysicalCopyRow | null> {
    const res = await this.db.query<PhysicalCopyRow>(
      `${COPY_SELECT} WHERE pc.id = $1 LIMIT 1`,
      [copyId],
    );
    return res.rows[0] ?? null;
  }

  async lockByIdOrCopyCode(identifier: string): Promise<LockedCopyRow | null> {
    const trimmed = identifier.trim();
    const isNumeric = /^\d+$/.test(trimmed);
    const res = await this.db.query<LockedCopyRow>(
      isNumeric
        ? `SELECT
             id::TEXT AS id,
             copy_code,
             book_id::TEXT AS book_id,
             home_location,
             state,
             condition,
             notes
           FROM physical_copies
           WHERE id = $1::BIGINT OR UPPER(copy_code) = UPPER($1::TEXT)
           LIMIT 1
           FOR UPDATE`
        : `SELECT
             id::TEXT AS id,
             copy_code,
             book_id::TEXT AS book_id,
             home_location,
             state,
             condition,
             notes
           FROM physical_copies
           WHERE UPPER(copy_code) = UPPER($1::TEXT)
           LIMIT 1
           FOR UPDATE`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async hasActiveLoanOrHold(copyId: string): Promise<boolean> {
    const res = await this.db.query<{ active: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM loans WHERE copy_id = $1 AND status = 'Active')
         OR EXISTS (SELECT 1 FROM holds WHERE copy_id = $1 AND status = 'Ready')
       ) AS active`,
      [copyId],
    );
    return Boolean(res.rows[0]?.active);
  }

  async hasAnyCirculationHistory(copyId: string): Promise<boolean> {
    const res = await this.db.query<{ has_history: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM loans WHERE copy_id = $1)
         OR EXISTS (SELECT 1 FROM holds WHERE copy_id = $1)
       ) AS has_history`,
      [copyId],
    );
    return Boolean(res.rows[0]?.has_history);
  }

  async insertCopy(params: {
    copyCode: string;
    bookId: string;
    homeLocation: string;
    state: 'Available' | 'Damaged' | 'Lost';
    condition: CopyCondition;
    notes: string | null;
  }): Promise<string> {
    const res = await this.db.query<{ id: string }>(
      `INSERT INTO physical_copies (copy_code, book_id, home_location, state, condition, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id::TEXT AS id`,
      [
        params.copyCode,
        params.bookId,
        params.homeLocation,
        params.state,
        params.condition,
        params.notes,
      ],
    );
    return res.rows[0]!.id;
  }

  async updateCopy(params: {
    id: string;
    homeLocation: string;
    state: 'Available' | 'Damaged' | 'Lost';
    condition: CopyCondition;
    notes: string | null;
  }): Promise<void> {
    await this.db.query(
      `UPDATE physical_copies
       SET home_location = $2,
           state = $3,
           condition = $4,
           notes = $5,
           updated_at = NOW()
       WHERE id = $1`,
      [
        params.id,
        params.homeLocation,
        params.state,
        params.condition,
        params.notes,
      ],
    );
  }

  async deleteCopy(copyId: string): Promise<void> {
    await this.db.query('DELETE FROM physical_copies WHERE id = $1', [copyId]);
  }

  async getStockSummary(bookId: string): Promise<StockSummaryRow> {
    const res = await this.db.query<StockSummaryRow>(
      `SELECT
         COALESCE(total_copies, 0) AS total_copies,
         COALESCE(available_copies, 0) AS available_copies,
         COALESCE(borrowed_copies, 0) AS borrowed_copies,
         COALESCE(reserved_copies, 0) AS reserved_copies,
         COALESCE(damaged_copies, 0) AS damaged_copies,
         COALESCE(lost_copies, 0) AS lost_copies
       FROM view_book_stock
       WHERE book_id = $1`,
      [bookId],
    );
    return (
      res.rows[0] ?? {
        total_copies: 0,
        available_copies: 0,
        borrowed_copies: 0,
        reserved_copies: 0,
        damaged_copies: 0,
        lost_copies: 0,
      }
    );
  }
}
