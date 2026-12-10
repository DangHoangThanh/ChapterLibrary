import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import type { UserRole, UserStatus } from '../shared/domain.js';
import { Errors } from '../shared/errors.js';
import { SESSION_COOKIE_NAME, SESSION_COOKIE_PATH } from './session.js';

export interface AuthenticatedUser {
  id: string;
  accountId: string;
  fullName: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

interface SessionUserRow {
  id: string;
  account_id: string;
  full_name: string;
  role: UserRole;
  status: UserStatus;
}

export function createRequireAuth(pool: Pool): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessionUserId = req.session?.userId;
      if (!sessionUserId) {
        throw Errors.unauthorized(
          'UNAUTHORIZED',
          'Please sign in to access this resource.',
        );
      }

      const result = await pool.query<SessionUserRow>(
        `SELECT id::TEXT AS id, account_id, full_name, role, status
         FROM users
         WHERE id = $1`,
        [sessionUserId],
      );
      const user = result.rows[0];

      if (!user || user.status !== 'Active') {
        await new Promise<void>((resolve) => {
          req.session.destroy(() => resolve());
        });
        res.clearCookie(SESSION_COOKIE_NAME, { path: SESSION_COOKIE_PATH });

        if (user && user.status !== 'Active') {
          throw Errors.forbidden(
            'ACCOUNT_INACTIVE',
            'This account has been deactivated. Ask at the library counter for assistance.',
          );
        }
        throw Errors.unauthorized(
          'UNAUTHORIZED',
          'Session is no longer valid. Please sign in again.',
        );
      }

      req.authUser = {
        id: user.id,
        accountId: user.account_id,
        fullName: user.full_name,
        role: user.role,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRoles(...allowedRoles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.authUser) {
      next(
        Errors.unauthorized(
          'UNAUTHORIZED',
          'Please sign in to access this resource.',
        ),
      );
      return;
    }

    if (!allowedRoles.includes(req.authUser.role)) {
      next(
        Errors.forbidden(
          'FORBIDDEN_ACCESS',
          'Access denied for this role.',
        ),
      );
      return;
    }

    next();
  };
}
