import type { Pool } from 'pg';
import { withTransaction } from '../../config/db.js';
import type { CopyCondition } from '../../shared/domain.js';
import { Errors } from '../../shared/errors.js';
import { BooksRepository } from '../books/books.repository.js';
import {
  CopiesRepository,
  type PhysicalCopyRow,
  type StockSummaryRow,
} from './copies.repository.js';

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export function mapPhysicalCopyDto(row: PhysicalCopyRow) {
  return {
    _id: row.id,
    copyCode: row.copy_code,
    bookId: row.book_id,
    homeLocation: row.home_location,
    state: row.state,
    condition: row.condition,
    notes: row.notes,
    hasLoanHistory: Boolean(row.has_loan_history),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapStockSummary(row: StockSummaryRow) {
  return {
    totalCopies: Number(row.total_copies),
    availableCopies: Number(row.available_copies),
    borrowedCopies: Number(row.borrowed_copies),
    reservedCopies: Number(row.reserved_copies),
    damagedCopies: Number(row.damaged_copies),
    lostCopies: Number(row.lost_copies),
  };
}

export class CopiesService {
  constructor(private readonly pool: Pool) {}

  async addCopyToBook(
    bookIdentifier: string,
    input: {
      copyCode?: string;
      homeLocation: string;
      initialState: 'Available' | 'Damaged' | 'Lost';
      condition: CopyCondition;
      notes?: string;
    },
  ) {
    return withTransaction(this.pool, async (client) => {
      const booksRepo = new BooksRepository(client);
      const copiesRepo = new CopiesRepository(client);

      const book = await booksRepo.lockBookByIdOrIsbn(bookIdentifier);
      if (!book) {
        throw Errors.notFound('BOOK_NOT_FOUND', 'Book not found.');
      }

      const copyCode =
        input.copyCode && input.copyCode.trim().length > 0
          ? input.copyCode.trim()
          : await copiesRepo.generateNextCopyCode();

      let copyId: string;
      try {
        copyId = await copiesRepo.insertCopy({
          copyCode,
          bookId: book.id,
          homeLocation: input.homeLocation.trim(),
          state: input.initialState,
          condition: input.condition,
          notes: input.notes?.trim() || null,
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw Errors.conflict(
            'DUPLICATE_COPY_CODE',
            'Copy ID / barcode must be unique across the library.',
          );
        }
        throw err;
      }

      const [copyRow, stockRow] = await Promise.all([
        copiesRepo.findById(copyId),
        copiesRepo.getStockSummary(book.id),
      ]);

      return {
        copy: mapPhysicalCopyDto(copyRow!),
        updatedStockSummary: mapStockSummary(stockRow),
      };
    });
  }

  async updateCopy(
    copyIdentifier: string,
    input: {
      homeLocation: string;
      state: 'Available' | 'Damaged' | 'Lost';
      condition: CopyCondition;
      notes?: string | null;
    },
  ) {
    return withTransaction(this.pool, async (client) => {
      const repo = new CopiesRepository(client);
      const locked = await repo.lockByIdOrCopyCode(copyIdentifier);
      if (!locked) {
        throw Errors.notFound('COPY_NOT_FOUND', 'Physical copy not found.');
      }

      const hasActive = await repo.hasActiveLoanOrHold(locked.id);
      if (
        hasActive ||
        locked.state === 'Borrowed' ||
        locked.state === 'Reserved'
      ) {
        throw Errors.conflict(
          'COPY_HAS_ACTIVE_LOAN_OR_HOLD',
          "Complete the return or cancel the hold before changing a borrowed/reserved copy's state.",
        );
      }

      const resolvedNotes =
        input.notes !== undefined
          ? input.notes?.trim() || null
          : locked.notes;

      await repo.updateCopy({
        id: locked.id,
        homeLocation: input.homeLocation.trim(),
        state: input.state,
        condition: input.condition,
        notes: resolvedNotes,
      });

      const [copyRow, stockRow] = await Promise.all([
        repo.findById(locked.id),
        repo.getStockSummary(locked.book_id),
      ]);

      return {
        copy: mapPhysicalCopyDto(copyRow!),
        updatedStockSummary: mapStockSummary(stockRow),
      };
    });
  }

  async deleteCopy(copyIdentifier: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const repo = new CopiesRepository(client);
      const locked = await repo.lockByIdOrCopyCode(copyIdentifier);
      if (!locked) {
        throw Errors.notFound('COPY_NOT_FOUND', 'Physical copy not found.');
      }

      const hasHistory = await repo.hasAnyCirculationHistory(locked.id);
      if (
        hasHistory ||
        locked.state === 'Borrowed' ||
        locked.state === 'Reserved'
      ) {
        throw Errors.conflict(
          'COPY_HAS_LOAN_HISTORY',
          'Deletion disabled: this copy has loan history. Use Damaged or Lost to make a copy unavailable; keep its records.',
        );
      }

      await repo.deleteCopy(locked.id);
    });
  }
}
