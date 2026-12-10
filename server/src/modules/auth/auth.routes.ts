import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_PATH,
} from '../../middleware/session.js';
import {
  parseWithSchema,
  sendMessage,
  sendOk,
} from '../../shared/http.js';
import { AuthRepository } from './auth.repository.js';
import { AuthService } from './auth.service.js';

const loginBodySchema = z.object({
  accountId: z.string().trim().min(1, 'School account ID is required.'),
  password: z.string().min(1, 'Password is required.'),
  role: z.enum(['student', 'staff', 'admin'], {
    errorMap: () => ({ message: 'A valid role (student, staff, admin) is required.' }),
  }),
});

export function createAuthRouter(options: {
  pool: Pool;
  requireAuth: RequestHandler;
  loginRateLimiter: RequestHandler;
}): Router {
  const router = Router();
  const authService = new AuthService(new AuthRepository(options.pool));

  router.post(
    '/login',
    options.loginRateLimiter,
    async (req, res, next) => {
      try {
        const body = parseWithSchema(loginBodySchema, req.body, 'INVALID_INPUT');
        const user = await authService.login(body);

        await new Promise<void>((resolve, reject) => {
          req.session.regenerate((err) => {
            if (err) {
              reject(err);
              return;
            }
            req.session.userId = user._id;
            req.session.accountId = user.accountId;
            req.session.role = user.role;
            req.session.save((saveErr) => {
              if (saveErr) {
                reject(saveErr);
                return;
              }
              resolve();
            });
          });
        });

        sendOk(res, { user });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/me', options.requireAuth, async (req, res, next) => {
    try {
      const user = await authService.getMe(req.authUser!.id);
      sendOk(res, user);
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', options.requireAuth, async (req, res, next) => {
    try {
      await new Promise<void>((resolve, reject) => {
        req.session.destroy((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
      res.clearCookie(SESSION_COOKIE_NAME, { path: SESSION_COOKIE_PATH });
      sendMessage(res, 'Signed out successfully');
    } catch (err) {
      next(err);
    }
  });

  return router;
}
