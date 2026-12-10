import type { Pool } from 'pg';
import { withTransaction } from '../../config/db.js';
import { buildPagination, type UserRole } from '../../shared/domain.js';
import { Errors } from '../../shared/errors.js';
import { CopiesRepository } from '../copies/copies.repository.js';
import { HoldsRepository } from './holds.repository.js';

function computeNextDayPickupDeadline(now = new Date()): Date {
  // Next calendar day at 15:30 in Asia/Ho_Chi_Minh (+07:00)
  const ictOffsetMs = 7 * 60 * 60 * 1000;
  const ictNow = new Date(now.getTime() + ictOffsetMs);
  const year = ictNow.getUTCFullYear();
  const month = ictNow.getUTCMonth();
  const day = ictNow.getUTCDate() + 1;
  // 15:30 ICT is 08:30 UTC
  return new Date(Date.UTC(year, month, day, 8, 30, 0, 0));
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export class HoldsService {
  constructor(private readonly pool: Pool) {}

  async createHold(studentUserId: string, bookIdentifier: string) {
    return withTransaction(this.pool, async (client) => {
      const holdsRepo = new HoldsRepository(client);
      const copiesRepo = new CopiesRepository(client);

      // Deterministic lock ordering: users -> books -> physical_copies
      const student = await holdsRepo.lockStudentWithEligibility(studentUserId);
      if (!student) {
        throw Errors.unauthorized('UNAUTHORIZED', 'Student session not found.');
      }

      if (
        student.status !== 'Active' ||
        student.overdue_loans_count > 0 ||
        Number(student.unpaid_fines) > 0
      ) {
        throw Errors.forbidden(
          'BORROWING_BLOCKED',
          'You have overdue books or unpaid fines that must be resolved before placing a hold.',
        );
      }

      if (student.active_loans_count >= student.max_loans_limit) {
        throw Errors.forbidden(
          'BORROWING_BLOCKED',
          `You have reached your maximum limit of ${student.max_loans_limit} borrowed books.`,
        );
      }

      const book = await holdsRepo.lockBookByIdOrIsbn(bookIdentifier);
      if (!book) {
        throw Errors.notFound('BOOK_NOT_FOUND', 'Book not found.');
      }

      const hasDuplicate = await holdsRepo.studentHasActiveHoldOrLoanOnBook(
        student.id,
        book.id,
      );
      if (hasDuplicate) {
        throw Errors.conflict(
          'DUPLICATE_HOLD_OR_LOAN',
          'You already hold or borrow a copy of this book.',
        );
      }

      const availableCopy = await holdsRepo.lockFirstAvailableCopyForBook(
        book.id,
      );
      if (!availableCopy) {
        throw Errors.badRequest(
          'NO_AVAILABLE_COPIES',
          'All physical copies of this book are currently unavailable.',
        );
      }

      const holdCode = await holdsRepo.generateNextHoldCode();
      const collectBy = computeNextDayPickupDeadline();

      let inserted: { id: string; requested_at: Date; collect_by: Date };
      try {
        await holdsRepo.markCopyState(availableCopy.id, 'Reserved');
        inserted = await holdsRepo.insertHold({
          holdCode,
          studentId: student.id,
          bookId: book.id,
          copyId: availableCopy.id,
          collectBy,
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw Errors.conflict(
            'DUPLICATE_HOLD_OR_LOAN',
            'You already hold or borrow a copy of this book.',
          );
        }
        throw err;
      }

      const stock = await copiesRepo.getStockSummary(book.id);

      return {
        _id: inserted.id,
        holdCode,
        status: 'Ready' as const,
        requestedAt: new Date(inserted.requested_at).toISOString(),
        collectBy: new Date(inserted.collect_by).toISOString(),
        book: {
          _id: book.id,
          title: book.title,
          author: book.author,
          format: book.format,
          shelfReference: book.shelf_reference,
          coverImageUrl: book.cover_image_url,
          stockSummary: {
            totalCopies: Number(stock.total_copies),
            availableCopies: Number(stock.available_copies),
            borrowedCopies: Number(stock.borrowed_copies),
            reservedCopies: Number(stock.reserved_copies),
          },
        },
        assignedCopy: {
          _id: availableCopy.id,
          copyCode: availableCopy.copy_code,
          homeLocation: availableCopy.home_location,
        },
        studentLoanUsage: {
          activeLoansCount: student.active_loans_count,
          maxLoansLimit: student.max_loans_limit,
        },
      };
    });
  }

  async cancelHold(
    holdIdentifier: string,
    actor: { userId: string; role: UserRole },
  ) {
    return withTransaction(this.pool, async (client) => {
      const repo = new HoldsRepository(client);

      const hold = await repo.lockHoldByIdOrCode(holdIdentifier);
      if (!hold) {
        throw Errors.notFound('HOLD_NOT_FOUND', 'Hold request not found.');
      }

      if (actor.role === 'student' && hold.student_id !== actor.userId) {
        throw Errors.forbidden(
          'FORBIDDEN_ACCESS',
          'You can only cancel your own hold requests.',
        );
      }

      if (hold.status !== 'Ready') {
        throw Errors.conflict(
          'HOLD_NOT_CANCELLABLE',
          'Hold is already fulfilled, cancelled, or expired.',
        );
      }

      const copy = await repo.lockCopyById(hold.copy_id);
      if (!copy) {
        throw Errors.notFound('COPY_NOT_FOUND', 'Assigned copy not found.');
      }

      await repo.updateHoldStatus(hold.id, 'Cancelled');
      if (copy.state === 'Reserved') {
        await repo.markCopyState(copy.id, 'Available');
      }

      return {
        holdCode: hold.hold_code,
        status: 'Cancelled' as const,
        releasedCopyCode: copy.copy_code,
      };
    });
  }

  async listStaffActiveHolds(filter: {
    q?: string;
    page: number;
    limit: number;
  }) {
    const repo = new HoldsRepository(this.pool);
    const { rows, totalItems } = await repo.listActiveHolds(filter);
    const nowMs = Date.now();

    return {
      items: rows.map((row) => {
        const collectByDate = new Date(row.collect_by);
        return {
          _id: row.id,
          holdCode: row.hold_code,
          status: 'Ready' as const,
          requestedAt: new Date(row.requested_at).toISOString(),
          collectBy: collectByDate.toISOString(),
          isPastDeadline: collectByDate.getTime() < nowMs,
          student: {
            _id: row.student_id,
            accountId: row.student_account_id,
            fullName: row.student_full_name,
            yearGroup: row.student_year_group,
          },
          book: {
            _id: row.book_id,
            title: row.book_title,
            author: row.book_author,
            coverImageUrl: row.book_cover_image_url,
          },
          copy: {
            _id: row.copy_id,
            copyCode: row.copy_code,
            homeLocation: row.copy_home_location,
          },
        };
      }),
      pagination: buildPagination(totalItems, filter.page, filter.limit),
    };
  }
}
