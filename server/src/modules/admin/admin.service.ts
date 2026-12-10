import type { Pool } from 'pg';
import { withTransaction } from '../../config/db.js';
import { revokeUserSessions } from '../../middleware/session.js';
import {
  buildPagination,
  type PaginationDto,
  type UserDto,
  type UserRole,
  type UserStatus,
} from '../../shared/domain.js';
import { Errors } from '../../shared/errors.js';
import { hashPassword } from '../../shared/password.js';
import { mapUserRowToDto } from '../auth/auth.repository.js';
import {
  AdminRepository,
  type ListAdminUsersFilter,
} from './admin.repository.js';

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export class AdminService {
  constructor(private readonly pool: Pool) {}

  async listUsers(
    filter: ListAdminUsersFilter,
  ): Promise<{ items: UserDto[]; pagination: PaginationDto }> {
    const repo = new AdminRepository(this.pool);
    const { rows, totalItems } = await repo.listUsers(filter);
    return {
      items: rows.map(mapUserRowToDto),
      pagination: buildPagination(totalItems, filter.page, filter.limit),
    };
  }

  async getUserById(identifier: string): Promise<UserDto> {
    const repo = new AdminRepository(this.pool);
    const row = await repo.findByIdOrAccountId(identifier);
    if (!row) {
      throw Errors.notFound('USER_NOT_FOUND', 'User account not found.');
    }
    return mapUserRowToDto(row);
  }

  async createUser(input: {
    accountId: string;
    fullName: string;
    password: string;
    role: UserRole;
    yearGroup?: string | null;
  }): Promise<UserDto> {
    const passwordHash = await hashPassword(input.password);
    const normalizedYearGroup =
      input.role === 'student' ? input.yearGroup?.trim() || null : null;

    const repo = new AdminRepository(this.pool);
    let newUserId: string;
    try {
      newUserId = await repo.createUser({
        accountId: input.accountId.trim(),
        fullName: input.fullName.trim(),
        passwordHash,
        role: input.role,
        yearGroup: normalizedYearGroup,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw Errors.conflict(
          'DUPLICATE_ACCOUNT_ID',
          'An account with this school account ID already exists.',
        );
      }
      throw err;
    }

    const created = await repo.findByIdOrAccountId(newUserId);
    return mapUserRowToDto(created!);
  }

  async updateUser(
    actorUserId: string,
    identifier: string,
    input: {
      fullName: string;
      role: UserRole;
      yearGroup?: string | null;
      status: UserStatus;
    },
  ): Promise<UserDto> {
    return withTransaction(this.pool, async (client) => {
      const repo = new AdminRepository(client);
      const target = await repo.lockUserByIdOrAccountId(identifier);
      if (!target) {
        throw Errors.notFound('USER_NOT_FOUND', 'User account not found.');
      }

      if (target.id === actorUserId) {
        if (input.status !== 'Active') {
          throw Errors.conflict(
            'SELF_ACTION_NOT_ALLOWED',
            'You cannot deactivate your own admin account.',
          );
        }
        if (input.role !== 'admin') {
          throw Errors.conflict(
            'SELF_ACTION_NOT_ALLOWED',
            'You cannot remove the Admin role from your own account.',
          );
        }
      }

      const removingActiveAdmin =
        target.role === 'admin' &&
        target.status === 'Active' &&
        (input.role !== 'admin' || input.status !== 'Active');

      if (removingActiveAdmin) {
        const activeAdmins = await repo.lockActiveAdminIds();
        const remaining = activeAdmins.filter((id) => id !== target.id);
        if (remaining.length === 0) {
          throw Errors.conflict(
            'LAST_ADMIN_PROTECTION',
            'At least one active administrator account must remain.',
          );
        }
      }

      if (target.role === 'student' && input.role !== 'student') {
        const hasActive = await repo.hasActiveCirculation(target.id);
        if (hasActive) {
          throw Errors.conflict(
            'ACTIVE_CIRCULATION_EXISTS',
            'Complete active loans and cancel open holds before changing a student account role.',
          );
        }
      }

      const normalizedYearGroup =
        input.role === 'student' ? input.yearGroup?.trim() || null : null;

      await repo.updateUser({
        id: target.id,
        fullName: input.fullName.trim(),
        role: input.role,
        yearGroup: normalizedYearGroup,
        status: input.status,
      });

      // Revoke existing sessions whenever privileges or account status change
      if (target.role !== input.role || input.status !== 'Active') {
        await revokeUserSessions(client, target.id);
      }

      const updated = await repo.findByIdOrAccountId(target.id);
      return mapUserRowToDto(updated!);
    });
  }

  async resetUserPassword(
    actorUserId: string,
    identifier: string,
    newPassword: string,
  ): Promise<{ accountId: string }> {
    const passwordHash = await hashPassword(newPassword);

    return withTransaction(this.pool, async (client) => {
      const repo = new AdminRepository(client);
      const target = await repo.lockUserByIdOrAccountId(identifier);
      if (!target) {
        throw Errors.notFound('USER_NOT_FOUND', 'User account not found.');
      }

      await repo.updatePassword(target.id, passwordHash);

      // Revoke any active sessions belonging to the target user
      if (target.id !== actorUserId) {
        await revokeUserSessions(client, target.id);
      }

      return { accountId: target.account_id };
    });
  }

  async deleteUser(actorUserId: string, identifier: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const repo = new AdminRepository(client);
      const target = await repo.lockUserByIdOrAccountId(identifier);
      if (!target) {
        throw Errors.notFound('USER_NOT_FOUND', 'User account not found.');
      }

      if (target.id === actorUserId) {
        throw Errors.conflict(
          'SELF_ACTION_NOT_ALLOWED',
          'You cannot delete your own admin account.',
        );
      }

      if (target.role === 'admin' && target.status === 'Active') {
        const activeAdmins = await repo.lockActiveAdminIds();
        const remaining = activeAdmins.filter((id) => id !== target.id);
        if (remaining.length === 0) {
          throw Errors.conflict(
            'LAST_ADMIN_PROTECTION',
            'At least one active administrator account must remain.',
          );
        }
      }

      const hasHistory = await repo.hasAnyHistory(target.id);
      if (hasHistory) {
        throw Errors.conflict(
          'USER_HAS_LOAN_HISTORY',
          'Cannot delete an account with borrowing or hold history. Deactivate the account (status: Inactive) instead.',
        );
      }

      await revokeUserSessions(client, target.id);
      await repo.deleteUser(target.id);
    });
  }
}
