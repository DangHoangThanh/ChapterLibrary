import type { Pool, PoolClient } from 'pg';
import {
  deriveInitials,
  type UserDto,
  type UserRole,
  type UserStatus,
} from '../../shared/domain.js';

export interface UserRowWithPassword {
  id: string;
  account_id: string;
  full_name: string;
  password_hash: string;
  role: UserRole;
  status: UserStatus;
  year_group: string | null;
  max_loans_limit: number;
  active_loans_count: number;
  overdue_loans_count: number;
  unpaid_fines: string;
  has_borrowing_history: boolean;
  created_at: Date;
  updated_at: Date;
}

export const USER_METRICS_SELECT = `
  SELECT
    u.id::TEXT AS id,
    u.account_id,
    u.full_name,
    u.password_hash,
    u.role,
    u.status,
    u.year_group,
    u.max_loans_limit,
    COALESCE((
      SELECT COUNT(*)::INT
      FROM loans l
      WHERE l.student_id = u.id AND l.status = 'Active'
    ), 0) AS active_loans_count,
    COALESCE((
      SELECT COUNT(*)::INT
      FROM loans l
      WHERE l.student_id = u.id AND l.status = 'Active' AND l.due_date < CURRENT_DATE
    ), 0) AS overdue_loans_count,
    COALESCE((
      SELECT SUM(f.amount)::TEXT
      FROM fines f
      WHERE f.student_id = u.id AND f.status = 'Unpaid'
    ), '0.00') AS unpaid_fines,
    (
      EXISTS (SELECT 1 FROM loans l WHERE l.student_id = u.id)
      OR EXISTS (SELECT 1 FROM holds h WHERE h.student_id = u.id)
    ) AS has_borrowing_history,
    u.created_at,
    u.updated_at
  FROM users u
`;

export function mapUserRowToDto(row: UserRowWithPassword): UserDto {
  return {
    _id: row.id,
    accountId: row.account_id,
    fullName: row.full_name,
    initials: deriveInitials(row.full_name),
    role: row.role,
    status: row.status,
    yearGroup: row.year_group,
    activeLoansCount: Number(row.active_loans_count),
    maxLoansLimit: Number(row.max_loans_limit),
    overdueLoansCount: Number(row.overdue_loans_count),
    unpaidFines: Number(Number(row.unpaid_fines).toFixed(2)),
    hasBorrowingHistory: Boolean(row.has_borrowing_history),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export class AuthRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async findByAccountId(accountId: string): Promise<UserRowWithPassword | null> {
    const res = await this.db.query<UserRowWithPassword>(
      `${USER_METRICS_SELECT} WHERE LOWER(u.account_id) = LOWER($1) LIMIT 1`,
      [accountId.trim()],
    );
    return res.rows[0] ?? null;
  }

  async findById(userId: string): Promise<UserRowWithPassword | null> {
    const res = await this.db.query<UserRowWithPassword>(
      `${USER_METRICS_SELECT} WHERE u.id = $1 LIMIT 1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }
}
