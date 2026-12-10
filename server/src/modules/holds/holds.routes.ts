import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireRoles } from '../../middleware/auth.js';
import {
  parseWithSchema,
  sendCreated,
  sendOk,
} from '../../shared/http.js';
import { HoldsService } from './holds.service.js';

const createHoldBodySchema = z.object({
  bookId: z.string().trim().min(1, 'bookId is required.'),
});

const holdIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Hold identifier is required.'),
});

const staffHoldsQuerySchema = z.object({
  q: z.string().trim().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(10),
});

export function createHoldsRouters(options: {
  pool: Pool;
  requireAuth: RequestHandler;
}): { holdsRouter: Router; staffHoldsRouter: Router } {
  const service = new HoldsService(options.pool);

  const holdsRouter = Router();
  holdsRouter.post(
    '/',
    options.requireAuth,
    requireRoles('student'),
    async (req, res, next) => {
      try {
        const { bookId } = parseWithSchema(createHoldBodySchema, req.body);
        const confirmation = await service.createHold(
          req.authUser!.id,
          bookId,
        );
        sendCreated(res, confirmation);
      } catch (err) {
        next(err);
      }
    },
  );

  holdsRouter.delete(
    '/:id',
    options.requireAuth,
    requireRoles('student', 'staff'),
    async (req, res, next) => {
      try {
        const { id } = parseWithSchema(holdIdParamSchema, req.params);
        const result = await service.cancelHold(id, {
          userId: req.authUser!.id,
          role: req.authUser!.role,
        });
        sendOk(
          res,
          result,
          `Hold ${result.holdCode} has been cancelled and the copy is now available.`,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  const staffHoldsRouter = Router();
  staffHoldsRouter.get(
    '/',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const query = parseWithSchema(staffHoldsQuerySchema, req.query);
        const data = await service.listStaffActiveHolds({
          q: query.q || undefined,
          page: query.page,
          limit: query.limit,
        });
        sendOk(res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  return { holdsRouter, staffHoldsRouter };
}
