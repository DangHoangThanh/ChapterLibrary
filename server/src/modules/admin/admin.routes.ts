import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireRoles } from '../../middleware/auth.js';
import {
  parseWithSchema,
  sendCreated,
  sendMessage,
  sendOk,
} from '../../shared/http.js';
import { AdminService } from './admin.service.js';

const fullNameSchema = z
  .string()
  .trim()
  .min(1, 'Full name is required.')
  .max(160, 'Full name must be at most 160 characters.')
  .regex(
    /^[\p{L}\s'.-]+$/u,
    'Full name can only contain letters, spaces, hyphens, apostrophes, and periods.',
  );

const listUsersQuerySchema = z.object({
  q: z.string().trim().optional(),
  role: z.enum(['all', 'student', 'staff', 'admin']).optional(),
  status: z.enum(['all', 'Active', 'Inactive']).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(10),
});

const idParamSchema = z.object({
  id: z.string().trim().min(1, 'User identifier is required.'),
});

const createUserBodySchema = z.object({
  accountId: z
    .string()
    .trim()
    .min(2, 'School account ID is required.')
    .max(32, 'School account ID must be at most 32 characters.')
    .regex(
      /^[A-Za-z0-9_-]+$/,
      'School account ID can only contain letters, digits, underscores, and hyphens.',
    ),
  fullName: fullNameSchema,
  password: z
    .string()
    .min(6, 'Initial password must be at least 6 characters.')
    .max(128, 'Password must be at most 128 characters.'),
  role: z.enum(['student', 'staff', 'admin']),
  yearGroup: z.string().trim().max(64).nullable().optional(),
});

const updateUserBodySchema = z.object({
  fullName: fullNameSchema,
  role: z.enum(['student', 'staff', 'admin']),
  yearGroup: z.string().trim().max(64).nullable().optional(),
  status: z.enum(['Active', 'Inactive']),
});

const resetPasswordBodySchema = z.object({
  newPassword: z
    .string()
    .min(6, 'New password must be at least 6 characters.')
    .max(128, 'Password must be at most 128 characters.'),
});

export function createAdminUsersRouter(options: {
  pool: Pool;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const service = new AdminService(options.pool);

  router.use(options.requireAuth, requireRoles('admin'));

  router.get('/', async (req, res, next) => {
    try {
      const query = parseWithSchema(listUsersQuerySchema, req.query);
      const data = await service.listUsers({
        q: query.q || undefined,
        role: query.role && query.role !== 'all' ? query.role : undefined,
        status:
          query.status && query.status !== 'all' ? query.status : undefined,
        page: query.page,
        limit: query.limit,
      });
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      const user = await service.getUserById(id);
      sendOk(res, user);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const body = parseWithSchema(createUserBodySchema, req.body);
      const created = await service.createUser(body);
      sendCreated(res, created);
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      const body = parseWithSchema(updateUserBodySchema, req.body);
      const updated = await service.updateUser(req.authUser!.id, id, body);
      sendOk(res, updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/reset-password', async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      const body = parseWithSchema(resetPasswordBodySchema, req.body);
      const result = await service.resetUserPassword(
        req.authUser!.id,
        id,
        body.newPassword,
      );
      sendMessage(
        res,
        `Password reset successfully for account ${result.accountId}.`,
      );
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      await service.deleteUser(req.authUser!.id, id);
      sendMessage(res, 'User account deleted successfully.');
    } catch (err) {
      next(err);
    }
  });

  return router;
}
