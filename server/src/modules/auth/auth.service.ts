import type {
  AuthSessionUserDto,
  UserDto,
  UserRole,
} from '../../shared/domain.js';
import { Errors } from '../../shared/errors.js';
import {
  verifyDummyPassword,
  verifyPassword,
} from '../../shared/password.js';
import { AuthRepository, mapUserRowToDto } from './auth.repository.js';

export interface LoginInput {
  accountId: string;
  password: string;
  role: UserRole;
}

const ROLE_LABELS: Record<UserRole, string> = {
  student: 'Student',
  staff: 'Staff',
  admin: 'Admin',
};

export class AuthService {
  constructor(private readonly authRepo: AuthRepository) {}

  async login(input: LoginInput): Promise<AuthSessionUserDto> {
    const row = await this.authRepo.findByAccountId(input.accountId);
    if (!row) {
      await verifyDummyPassword(input.password);
      throw Errors.unauthorized(
        'INVALID_CREDENTIALS',
        'Invalid school account ID or password.',
      );
    }

    const passwordMatches = await verifyPassword(
      row.password_hash,
      input.password,
    );
    if (!passwordMatches) {
      throw Errors.unauthorized(
        'INVALID_CREDENTIALS',
        'Invalid school account ID or password.',
      );
    }

    if (row.role !== input.role) {
      throw Errors.forbidden(
        'ROLE_MISMATCH',
        `Your account must have the ${ROLE_LABELS[input.role]} role assigned by the school.`,
      );
    }

    if (row.status !== 'Active') {
      throw Errors.forbidden(
        'ACCOUNT_INACTIVE',
        'This account has been deactivated. Ask at the library counter for assistance.',
      );
    }

    const user = mapUserRowToDto(row);
    return {
      _id: user._id,
      accountId: user.accountId,
      fullName: user.fullName,
      initials: user.initials,
      role: user.role,
      status: user.status,
      yearGroup: user.yearGroup,
      activeLoansCount: user.activeLoansCount,
      maxLoansLimit: user.maxLoansLimit,
    };
  }

  async getMe(userId: string): Promise<UserDto> {
    const row = await this.authRepo.findById(userId);
    if (!row) {
      throw Errors.unauthorized(
        'UNAUTHORIZED',
        'Session user could not be found.',
      );
    }
    return mapUserRowToDto(row);
  }
}
