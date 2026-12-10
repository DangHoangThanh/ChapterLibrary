import type { Pool } from 'pg';
import { withTransaction } from '../../config/db.js';
import {
  buildPagination,
  type BookCategory,
  type BookLanguage,
  type UserRole,
} from '../../shared/domain.js';
import { Errors } from '../../shared/errors.js';
import {
  BooksRepository,
  type BookWithStockRow,
  type ListBooksQuery,
} from './books.repository.js';

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

function deriveSectionName(category: BookCategory): string {
  return `${category} section · Main library`;
}

export function mapBookRowToDto(row: BookWithStockRow) {
  return {
    _id: row.id,
    title: row.title,
    author: row.author,
    isbn: row.isbn,
    category: row.category,
    genre: row.genre,
    keywords: row.keywords ?? [],
    publisher: row.publisher,
    publishedYear: row.published_year,
    language: row.language,
    format: row.format,
    pageCount: row.page_count,
    description: row.description,
    coverImageUrl: row.cover_image_url,
    shelfReference: row.shelf_reference,
    sectionName: deriveSectionName(row.category),
    stockSummary: {
      totalCopies: Number(row.total_copies),
      availableCopies: Number(row.available_copies),
      borrowedCopies: Number(row.borrowed_copies),
      reservedCopies: Number(row.reserved_copies),
      damagedCopies: Number(row.damaged_copies),
      lostCopies: Number(row.lost_copies),
      isAvailableNow: Number(row.available_copies) > 0,
    },
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export class BooksService {
  constructor(private readonly pool: Pool) {}

  async getFeaturedBooks(limit: number) {
    const repo = new BooksRepository(this.pool);
    const rows = await repo.listFeaturedBooks(limit);
    return rows.map((row) => ({
      _id: row.id,
      title: row.title,
      author: row.author,
      category: row.category,
      genre: row.genre,
      coverImageUrl: row.cover_image_url,
      shelfReference: row.shelf_reference,
      stockSummary: {
        totalCopies: Number(row.total_copies),
        availableCopies: Number(row.available_copies),
        isAvailableNow: Number(row.available_copies) > 0,
      },
    }));
  }

  async listBooks(query: ListBooksQuery) {
    const repo = new BooksRepository(this.pool);
    const { rows, totalItems } = await repo.listBooks(query);
    return {
      items: rows.map((row) => ({
        _id: row.id,
        title: row.title,
        author: row.author,
        isbn: row.isbn,
        category: row.category,
        genre: row.genre,
        language: row.language,
        publisher: row.publisher,
        keywords: row.keywords ?? [],
        coverImageUrl: row.cover_image_url,
        shelfReference: row.shelf_reference,
        stockSummary: {
          totalCopies: Number(row.total_copies),
          availableCopies: Number(row.available_copies),
          borrowedCopies: Number(row.borrowed_copies),
          reservedCopies: Number(row.reserved_copies),
          isAvailableNow: Number(row.available_copies) > 0,
        },
      })),
      pagination: buildPagination(totalItems, query.page, query.limit),
    };
  }

  async getBookDetail(
    identifier: string,
    viewer: { userId: string; role: UserRole },
  ) {
    const repo = new BooksRepository(this.pool);
    const book = await repo.findByIdOrIsbn(identifier);
    if (!book) {
      throw Errors.notFound('BOOK_NOT_FOUND', 'Book not found.');
    }

    const [copyRows, hasHistory] = await Promise.all([
      repo.listBookCopiesWithCirculation(book.id),
      repo.hasBookCirculationHistory(book.id),
    ]);

    const isStaff = viewer.role === 'staff';
    const canDeleteTitle = Number(book.total_copies) === 0 && !hasHistory;
    const deleteDisabledReason = canDeleteTitle
      ? null
      : 'Unavailable: this title has physical copies and loan history. Borrowed copies and historical loans cannot be deleted.';

    const copies = copyRows.map((c) => {
      let displayLocation = c.home_location;
      if (c.state === 'Borrowed') {
        displayLocation = 'Currently with a reader';
      } else if (c.state === 'Reserved') {
        displayLocation = 'Reserved at library counter';
      } else if (c.state === 'Damaged' || c.state === 'Lost') {
        displayLocation = `${c.state} (unavailable)`;
      }

      return {
        _id: c.id,
        copyCode: c.copy_code,
        homeLocation: c.home_location,
        state: c.state,
        condition: c.condition,
        notes: isStaff ? c.notes : undefined,
        displayLocation,
        activeLoan:
          isStaff &&
          c.state === 'Borrowed' &&
          c.loan_borrow_code &&
          c.loan_student_name &&
          c.loan_student_account_id &&
          c.loan_due_date
            ? {
                borrowCode: c.loan_borrow_code,
                studentName: c.loan_student_name,
                studentAccountId: c.loan_student_account_id,
                dueDate: c.loan_due_date,
              }
            : null,
        activeHold:
          isStaff &&
          c.state === 'Reserved' &&
          c.hold_code &&
          c.hold_student_name &&
          c.hold_student_account_id &&
          c.hold_collect_by
            ? {
                holdCode: c.hold_code,
                studentName: c.hold_student_name,
                studentAccountId: c.hold_student_account_id,
                collectBy: new Date(c.hold_collect_by).toISOString(),
              }
            : null,
        hasLoanHistory: Boolean(c.has_loan_history),
      };
    });

    let viewerContext: {
      canBorrow: boolean;
      canRequestHold: boolean;
      blockReason: string | null;
      activeLoansCount: number;
      maxLoansLimit: number;
      existingHoldCode: string | null;
    } | null = null;

    if (viewer.role === 'student') {
      const facts = await repo.getStudentViewerFacts(viewer.userId, book.id);
      if (facts) {
        const unpaidFines = Number(facts.unpaid_fines);
        let blockReason: string | null = null;

        if (facts.status !== 'Active') {
          blockReason = 'Your account is currently inactive.';
        } else if (Number(facts.overdue_loans_count) > 0) {
          blockReason =
            'Borrowing is temporarily blocked because you have an overdue book.';
        } else if (unpaidFines > 0) {
          blockReason =
            'Borrowing is temporarily blocked because you have unpaid fines.';
        } else if (facts.already_borrowing_title) {
          blockReason = 'You are already borrowing a copy of this title.';
        } else if (
          Number(facts.active_loans_count) >= Number(facts.max_loans_limit)
        ) {
          blockReason = `You have reached the maximum of ${facts.max_loans_limit} active loans.`;
        }

        const availableCopies = Number(book.available_copies);
        viewerContext = {
          canBorrow: blockReason === null && availableCopies > 0,
          canRequestHold:
            blockReason === null &&
            availableCopies > 0 &&
            facts.existing_hold_code === null,
          blockReason,
          activeLoansCount: Number(facts.active_loans_count),
          maxLoansLimit: Number(facts.max_loans_limit),
          existingHoldCode: facts.existing_hold_code,
        };
      }
    }

    return {
      _id: book.id,
      title: book.title,
      author: book.author,
      isbn: book.isbn,
      category: book.category,
      genre: book.genre,
      keywords: book.keywords ?? [],
      description: book.description,
      publisher: book.publisher,
      publishedYear: book.published_year,
      format: book.format,
      language: book.language,
      pageCount: book.page_count,
      coverImageUrl: book.cover_image_url,
      shelfReference: book.shelf_reference,
      sectionName: deriveSectionName(book.category),
      stockSummary: {
        totalCopies: Number(book.total_copies),
        availableCopies: Number(book.available_copies),
        borrowedCopies: Number(book.borrowed_copies),
        reservedCopies: Number(book.reserved_copies),
        damagedCopies: Number(book.damaged_copies),
        lostCopies: Number(book.lost_copies),
      },
      canDeleteTitle,
      deleteDisabledReason,
      copies,
      viewerContext,
    };
  }

  async createBook(input: {
    title: string;
    author: string;
    isbn: string;
    category: BookCategory;
    keywords?: string[];
    publisher?: string;
    genre?: string;
    publishedYear?: number;
    language?: BookLanguage;
    format?: string;
    pageCount?: number;
    description?: string;
    coverImageUrl?: string;
    shelfReference?: string;
  }) {
    const repo = new BooksRepository(this.pool);
    const title = input.title.trim();
    const author = input.author.trim();

    let newBookId: string;
    try {
      newBookId = await repo.createBook({
        title,
        author,
        isbn: input.isbn.trim(),
        category: input.category,
        genre: input.genre?.trim() || input.category,
        keywords: (input.keywords ?? []).map((k) => k.trim()).filter(Boolean),
        publisher: input.publisher?.trim() || null,
        publishedYear: input.publishedYear ?? null,
        language: input.language ?? 'English',
        format: input.format?.trim() || 'Paperback',
        pageCount: input.pageCount ?? null,
        description:
          input.description?.trim() ||
          `${title} by ${author}, cataloged in the ${input.category.toLowerCase()} collection.`,
        coverImageUrl: input.coverImageUrl?.trim() || null,
        shelfReference: input.shelfReference?.trim() || null,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw Errors.conflict(
          'DUPLICATE_ISBN',
          'A book title with this ISBN already exists.',
        );
      }
      throw err;
    }

    const created = await repo.findByIdOrIsbn(newBookId);
    return mapBookRowToDto(created!);
  }

  async updateBook(
    identifier: string,
    input: {
      title: string;
      author: string;
      isbn: string;
      category: BookCategory;
      publisher?: string | null;
      keywords?: string[];
      genre?: string | null;
      publishedYear?: number | null;
      language?: BookLanguage;
      format?: string;
      pageCount?: number | null;
      description?: string | null;
      coverImageUrl?: string | null;
      shelfReference?: string | null;
    },
  ) {
    return withTransaction(this.pool, async (client) => {
      const repo = new BooksRepository(client);
      const existing = await repo.findByIdOrIsbn(identifier);
      if (!existing) {
        throw Errors.notFound('BOOK_NOT_FOUND', 'Book not found.');
      }

      try {
        await repo.updateBook({
          id: existing.id,
          title: input.title.trim(),
          author: input.author.trim(),
          isbn: input.isbn.trim(),
          category: input.category,
          publisher:
            input.publisher !== undefined
              ? input.publisher?.trim() || null
              : existing.publisher,
          keywords:
            input.keywords !== undefined
              ? input.keywords.map((k) => k.trim()).filter(Boolean)
              : existing.keywords,
          genre:
            input.genre !== undefined
              ? input.genre?.trim() || null
              : existing.genre,
          publishedYear:
            input.publishedYear !== undefined
              ? input.publishedYear
              : existing.published_year,
          language: input.language ?? existing.language,
          format: input.format?.trim() || existing.format,
          pageCount:
            input.pageCount !== undefined
              ? input.pageCount
              : existing.page_count,
          description:
            input.description !== undefined
              ? input.description?.trim() || null
              : existing.description,
          coverImageUrl:
            input.coverImageUrl !== undefined
              ? input.coverImageUrl?.trim() || null
              : existing.cover_image_url,
          shelfReference:
            input.shelfReference !== undefined
              ? input.shelfReference?.trim() || null
              : existing.shelf_reference,
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw Errors.conflict(
            'DUPLICATE_ISBN',
            'A book title with this ISBN already exists.',
          );
        }
        throw err;
      }

      const updated = await repo.findByIdOrIsbn(existing.id);
      return mapBookRowToDto(updated!);
    });
  }

  async deleteBook(identifier: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const repo = new BooksRepository(client);
      const locked = await repo.lockBookByIdOrIsbn(identifier);
      if (!locked) {
        throw Errors.notFound('BOOK_NOT_FOUND', 'Book not found.');
      }

      const hasCopiesOrHistory = await repo.hasBookCirculationHistory(
        locked.id,
      );
      if (hasCopiesOrHistory) {
        throw Errors.conflict(
          'BOOK_HAS_COPIES_OR_HISTORY',
          'Unavailable: this title has physical copies and loan history. Borrowed copies and historical loans cannot be deleted.',
        );
      }

      await repo.deleteBook(locked.id);
    });
  }
}
