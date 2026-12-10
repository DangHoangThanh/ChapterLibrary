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
import { CopiesService } from './copies.service.js';

const bookIdParamSchema = z.object({
  bookId: z.string().trim().min(1, 'Book ID is required.'),
});

const copyIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Copy identifier is required.'),
});

const addCopyBodySchema = z.object({
  copyCode: z.string().trim().max(32).optional(),
  homeLocation: z.string().trim().min(1, 'Home location is required.').max(64),
  initialState: z
    .enum(['Available', 'Damaged', 'Lost'])
    .default('Available'),
  condition: z.enum(['Good', 'Damaged', 'Lost']).default('Good'),
  notes: z.string().trim().max(500).optional(),
});

const updateCopyBodySchema = z.object({
  homeLocation: z.string().trim().min(1, 'Home location is required.').max(64),
  state: z.enum(['Available', 'Damaged', 'Lost']),
  condition: z.enum(['Good', 'Damaged', 'Lost']),
  notes: z.string().trim().max(500).nullable().optional(),
});

export function createCopiesRouters(options: {
  pool: Pool;
  requireAuth: RequestHandler;
}): { bookCopiesRouter: Router; copiesRouter: Router } {
  const service = new CopiesService(options.pool);
  const requireStaff = [options.requireAuth, requireRoles('staff')];

  const bookCopiesRouter = Router({ mergeParams: true });
  bookCopiesRouter.post(
    '/:bookId/copies',
    ...requireStaff,
    async (req, res, next) => {
      try {
        const { bookId } = parseWithSchema(bookIdParamSchema, req.params);
        const body = parseWithSchema(addCopyBodySchema, req.body);
        const result = await service.addCopyToBook(bookId, body);
        sendCreated(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  const copiesRouter = Router();
  const handleUpdateCopy: RequestHandler = async (req, res, next) => {
    try {
      const { id } = parseWithSchema(copyIdParamSchema, req.params);
      const body = parseWithSchema(updateCopyBodySchema, req.body);
      const result = await service.updateCopy(id, body);
      sendOk(res, result);
    } catch (err) {
      next(err);
    }
  };

  // Support both PUT (contract 5.2 + client) and PATCH for compatibility
  copiesRouter.put('/:id', ...requireStaff, handleUpdateCopy);
  copiesRouter.patch('/:id', ...requireStaff, handleUpdateCopy);

  copiesRouter.delete('/:id', ...requireStaff, async (req, res, next) => {
    try {
      const { id } = parseWithSchema(copyIdParamSchema, req.params);
      await service.deleteCopy(id);
      sendMessage(res, 'Physical copy deleted successfully');
    } catch (err) {
      next(err);
    }
  });

  return { bookCopiesRouter, copiesRouter };
}
