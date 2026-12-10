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
import { BooksService } from './books.service.js';

const categoryEnum = z.enum([
  'Fiction',
  'Non-fiction',
  'Poetry',
  'Graphic novels',
  'Reference',
]);
const languageEnum = z.enum(['English', 'Vietnamese']);

const featuredQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(50).default(4),
});

const listBooksQuerySchema = z.object({
  q: z.string().trim().optional(),
  category: z.string().trim().optional(),
  genre: z.string().trim().optional(),
  language: z.string().trim().optional(),
  availableNow: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  stock: z.enum(['all', 'available', 'unavailable']).default('all'),
  sortBy: z.enum(['relevance', 'title', 'publishedYear']).default('relevance'),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(6),
});

const idParamSchema = z.object({
  id: z.string().trim().min(1, 'Book identifier is required.'),
});

const createBookBodySchema = z.object({
  title: z.string().trim().min(1, 'Title is required.').max(255),
  author: z.string().trim().min(1, 'Author is required.').max(255),
  isbn: z.string().trim().min(3, 'ISBN is required.').max(32),
  category: categoryEnum,
  keywords: z.array(z.string().trim()).optional(),
  publisher: z.string().trim().max(160).optional(),
  genre: z.string().trim().max(120).optional(),
  publishedYear: z.coerce.number().int().min(1000).max(2100).optional(),
  language: languageEnum.optional(),
  format: z.string().trim().max(64).optional(),
  pageCount: z.coerce.number().int().positive().optional(),
  description: z.string().trim().optional(),
  coverImageUrl: z.string().trim().optional(),
  shelfReference: z.string().trim().max(64).optional(),
});

const updateBookBodySchema = z.object({
  title: z.string().trim().min(1, 'Title is required.').max(255),
  author: z.string().trim().min(1, 'Author is required.').max(255),
  isbn: z.string().trim().min(3, 'ISBN is required.').max(32),
  category: categoryEnum,
  publisher: z.string().trim().max(160).nullable().optional(),
  keywords: z.array(z.string().trim()).optional(),
  genre: z.string().trim().max(120).nullable().optional(),
  publishedYear: z.coerce
    .number()
    .int()
    .min(1000)
    .max(2100)
    .nullable()
    .optional(),
  language: languageEnum.optional(),
  format: z.string().trim().max(64).optional(),
  pageCount: z.coerce.number().int().positive().nullable().optional(),
  description: z.string().trim().nullable().optional(),
  coverImageUrl: z.string().trim().nullable().optional(),
  shelfReference: z.string().trim().max(64).nullable().optional(),
});

function splitCsv(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

export function createBooksRouter(options: {
  pool: Pool;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const service = new BooksService(options.pool);
  const requireCatalogAccess = [
    options.requireAuth,
    requireRoles('student', 'staff'),
  ];
  const requireStaff = [options.requireAuth, requireRoles('staff')];

  // Public guest + student featured shelf endpoint (no auth required)
  router.get('/featured', async (req, res, next) => {
    try {
      const { limit } = parseWithSchema(featuredQuerySchema, req.query);
      const data = await service.getFeaturedBooks(limit);
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', ...requireCatalogAccess, async (req, res, next) => {
    try {
      const query = parseWithSchema(listBooksQuerySchema, req.query);
      const data = await service.listBooks({
        q: query.q || undefined,
        categories: splitCsv(query.category),
        genres: splitCsv(query.genre),
        languages: splitCsv(query.language),
        availableNow: query.availableNow,
        stock: query.stock,
        sortBy: query.sortBy,
        page: query.page,
        limit: query.limit,
      });
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', ...requireCatalogAccess, async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      const data = await service.getBookDetail(id, {
        userId: req.authUser!.id,
        role: req.authUser!.role,
      });
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', ...requireStaff, async (req, res, next) => {
    try {
      const body = parseWithSchema(createBookBodySchema, req.body);
      const created = await service.createBook(body);
      sendCreated(res, created);
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id', ...requireStaff, async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      const body = parseWithSchema(updateBookBodySchema, req.body);
      const updated = await service.updateBook(id, body);
      sendOk(res, updated);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', ...requireStaff, async (req, res, next) => {
    try {
      const { id } = parseWithSchema(idParamSchema, req.params);
      await service.deleteBook(id);
      sendMessage(res, 'Book title deleted successfully');
    } catch (err) {
      next(err);
    }
  });

  return router;
}
