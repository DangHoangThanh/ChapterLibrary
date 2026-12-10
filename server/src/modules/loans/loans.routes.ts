import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireRoles } from '../../middleware/auth.js';
import {
  parseWithSchema,
  sendCreated,
  sendOk,
} from '../../shared/http.js';
import { LoansService } from './loans.service.js';

const loanIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Loan identifier is required.'),
});

const studentAccountParamSchema = z.object({
  accountId: z.string().trim().min(1, 'Student accountId is required.'),
});

const copyCodeParamSchema = z.object({
  copyCode: z.string().trim().min(1, 'copyCode is required.'),
});

const checkoutCheckQuerySchema = z.object({
  studentAccountId: z
    .string()
    .trim()
    .min(1, 'studentAccountId query parameter is required.'),
});

const issueBooksBodySchema = z.object({
  studentAccountId: z.string().trim().min(1, 'studentAccountId is required.'),
  items: z
    .array(
      z.object({
        copyCode: z.string().trim().min(1, 'copyCode is required.'),
        dueDate: z.string().trim().min(1, 'dueDate is required.'),
      }),
    )
    .min(1, 'At least 1 copy must be selected for checkout.')
    .max(5, 'A maximum of 5 copies can be issued in a single transaction.'),
});

const returnBookBodySchema = z.object({
  condition: z.enum(['Good', 'Damaged', 'Lost']),
  conditionNote: z.string().trim().max(1000).optional(),
});

const staffLoansQuerySchema = z.object({
  tab: z.enum(['active', 'returned']).default('active'),
  q: z.string().trim().optional(),
  status: z.enum(['all', 'overdue', 'due_soon', 'on_loan']).default('all'),
  sortBy: z.enum(['dueDate', 'borrowedAt', 'returnedAt']).default('dueDate'),
  sortOrder: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(6),
});

export function createLoansRouters(options: {
  pool: Pool;
  requireAuth: RequestHandler;
}): {
  meRouter: Router;
  loansRouter: Router;
  staffLoansRouter: Router;
} {
  const service = new LoansService(options.pool);

  const meRouter = Router();
  meRouter.get(
    '/borrowing',
    options.requireAuth,
    requireRoles('student'),
    async (req, res, next) => {
      try {
        const dashboard = await service.getMyBorrowingDashboard(
          req.authUser!.id,
        );
        sendOk(res, dashboard);
      } catch (err) {
        next(err);
      }
    },
  );

  const loansRouter = Router();
  loansRouter.post(
    '/:id/renew',
    options.requireAuth,
    requireRoles('student'),
    async (req, res, next) => {
      try {
        const { id } = parseWithSchema(loanIdParamSchema, req.params);
        const result = await service.renewLoan(req.authUser!.id, id);
        sendOk(res, result, 'Loan renewed for 7 days');
      } catch (err) {
        next(err);
      }
    },
  );

  const staffLoansRouter = Router();

  staffLoansRouter.get(
    '/students/:accountId',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const { accountId } = parseWithSchema(
          studentAccountParamSchema,
          req.params,
        );
        const profile = await service.findStudentForCheckout(accountId);
        sendOk(res, profile);
      } catch (err) {
        next(err);
      }
    },
  );

  staffLoansRouter.get(
    '/copies/:copyCode/checkout-check',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const { copyCode } = parseWithSchema(copyCodeParamSchema, req.params);
        const { studentAccountId } = parseWithSchema(
          checkoutCheckQuerySchema,
          req.query,
        );
        const check = await service.checkCopyForCheckout(
          copyCode,
          studentAccountId,
        );
        sendOk(res, check);
      } catch (err) {
        next(err);
      }
    },
  );

  staffLoansRouter.post(
    '/loans/issue',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const body = parseWithSchema(issueBooksBodySchema, req.body);
        const { receipt, message } = await service.issueBooks(body);
        sendCreated(res, receipt, message);
      } catch (err) {
        next(err);
      }
    },
  );

  staffLoansRouter.get(
    '/loans/active-by-copy/:copyCode',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const { copyCode } = parseWithSchema(copyCodeParamSchema, req.params);
        const lookup = await service.findActiveLoanByCopy(copyCode);
        sendOk(res, lookup);
      } catch (err) {
        next(err);
      }
    },
  );

  staffLoansRouter.post(
    '/loans/:id/return',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const { id } = parseWithSchema(loanIdParamSchema, req.params);
        const body = parseWithSchema(returnBookBodySchema, req.body);
        const detail = await service.returnBook(id, body);
        sendOk(
          res,
          detail,
          'Book return confirmed and saved in returned history.',
        );
      } catch (err) {
        next(err);
      }
    },
  );

  staffLoansRouter.get(
    '/loans',
    options.requireAuth,
    requireRoles('staff'),
    async (req, res, next) => {
      try {
        const query = parseWithSchema(staffLoansQuerySchema, req.query);
        const page = await service.listStaffLoans({
          tab: query.tab,
          q: query.q || undefined,
          status: query.status,
          sortBy: query.sortBy,
          sortOrder: query.sortOrder,
          page: query.page,
          limit: query.limit,
        });
        sendOk(res, page);
      } catch (err) {
        next(err);
      }
    },
  );

  return { meRouter, loansRouter, staffLoansRouter };
}
