import type { Pool, PoolClient } from 'pg';
import type { UserRole, UserStatus } from '../../shared/domain.js';
import {
  USER_METRICS_SELECT,
  type UserRowWithPassword,
} from '../auth/auth.repository.js';

export interface ListAdminUsersFilter {
  q?: string;
  role?: UserRole;
  status?: UserStatus;
  page: number;
  limit: number;
}

export interface LockedUserRow {
  id: string;
  account_id: string;
  full_name: string;
  role: UserRole;
  status: UserStatus;
  year_group: string | null;
}

export class AdminRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async listUsers(
    filter: ListAdminUsersFilter,
  ): Promise<{ rows: UserRowWithPassword[]; totalItems: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.q) {
      params.push(`%${filter.q.toLowerCase()}%`);
      conditions.push(
        `(LOWER(u.account_id) LIKE $${params.length} OR LOWER(u.full_name) LIKE $${params.length})`,
      );
    }

    if (filter.role) {
      params.push(filter.role);
      conditions.push(`u.role = $${params.length}`);
    }

    if (filter.status) {
      params.push(filter.status);
      conditions.push(`u.status = $${params.length}`);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::TEXT AS count FROM users u ${whereClause}`,
      params,
    );
    const totalItems = Number(countRes.rows[0]?.count ?? '0');

    const offset = (filter.page - 1) * filter.limit;
    const dataParams = [...params, filter.limit, offset];

    const listRes = await this.db.query<UserRowWithPassword>(
      `${USER_METRICS_SELECT}
       ${whereClause}
       ORDER BY u.id ASC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );

    return {
      rows: listRes.rows,
      totalItems,
    };
  }

  async findByIdOrAccountId(
    identifier: string,
  ): Promise<UserRowWithPassword | null> {
    const trimmed = identifier.trim();
    const isNumeric = /^\d+$/.test(trimmed);
    const res = await this.db.query<UserRowWithPassword>(
      isNumeric
        ? `${USER_METRICS_SELECT} WHERE u.id = $1::BIGINT OR LOWER(u.account_id) = LOWER($1::TEXT) LIMIT 1`
        : `${USER_METRICS_SELECT} WHERE LOWER(u.account_id) = LOWER($1::TEXT) LIMIT 1`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async lockUserByIdOrAccountId(
    identifier: string,
  ): Promise<LockedUserRow | null> {
    const trimmed = identifier.trim();
    const isNumeric = /^\d+$/.test(trimmed);
    const res = await this.db.query<LockedUserRow>(
      isNumeric
        ? `SELECT id::TEXT AS id, account_id, full_name, role, status, year_group
           FROM users
           WHERE id = $1::BIGINT OR LOWER(account_id) = LOWER($1::TEXT)
           LIMIT 1
           FOR UPDATE`
        : `SELECT id::TEXT AS id, account_id, full_name, role, status, year_group
           FROM users
           WHERE LOWER(account_id) = LOWER($1::TEXT)
           LIMIT 1
           FOR UPDATE`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async lockActiveAdminIds(): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `SELECT id::TEXT AS id
       FROM users
       WHERE role = 'admin' AND status = 'Active'
       ORDER BY id ASC
       FOR UPDATE`,
    );
    return res.rows.map((r) => r.id);
  }

  async createUser(params: {
    accountId: string;
    fullName: string;
    passwordHash: string;
    role: UserRole;
    yearGroup: string | null;
  }): Promise<string> {
    const res = await this.db.query<{ id: string }>(
      `INSERT INTO users (account_id, full_name, password_hash, role, status, year_group)
       VALUES ($1, $2, $3, $4, 'Active', $5)
       RETURNING id::TEXT AS id`,
      [
        params.accountId,
        params.fullName,
        params.passwordHash,
        params.role,
        params.yearGroup,
      ],
    );
    return res.rows[0]!.id;
  }

  async updateUser(params: {
    id: string;
    fullName: string;
    role: UserRole;
    yearGroup: string | null;
    status: UserStatus;
  }): Promise<void> {
    await this.db.query(
      `UPDATE users
       SET full_name = $2,
           role = $3,
           year_group = $4,
           status = $5,
           updated_at = NOW()
       WHERE id = $1`,
      [
        params.id,
        params.fullName,
        params.role,
        params.yearGroup,
        params.status,
      ],
    );
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.db.query(
      `UPDATE users
       SET password_hash = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [userId, passwordHash],
    );
  }

  async hasActiveCirculation(userId: string): Promise<boolean> {
    const res = await this.db.query<{ active: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM loans WHERE student_id = $1 AND status = 'Active')
         OR EXISTS (SELECT 1 FROM holds WHERE student_id = $1 AND status = 'Ready')
       ) AS active`,
      [userId],
    );
    return Boolean(res.rows[0]?.active);
  }

  async hasAnyHistory(userId: string): Promise<boolean> {
    const res = await this.db.query<{ has_history: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM loans WHERE student_id = $1)
         OR EXISTS (SELECT 1 FROM holds WHERE student_id = $1)
         OR EXISTS (SELECT 1 FROM fines WHERE student_id = $1)
       ) AS has_history`,
      [userId],
    );
    return Boolean(res.rows[0]?.has_history);
  }

  async deleteUser(userId: string): Promise<void> {
    await this.db.query('DELETE FROM users WHERE id = $1', [userId]);
  }
}
