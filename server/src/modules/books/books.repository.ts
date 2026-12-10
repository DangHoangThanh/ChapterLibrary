import type { Pool, PoolClient } from 'pg';
import type {
  BookCategory,
  BookLanguage,
  CopyCondition,
  CopyState,
} from '../../shared/domain.js';

export interface BookWithStockRow {
  id: string;
  title: string;
  author: string;
  isbn: string;
  category: BookCategory;
  genre: string | null;
  keywords: string[];
  publisher: string | null;
  published_year: number | null;
  language: BookLanguage;
  format: string;
  page_count: number | null;
  description: string | null;
  cover_image_url: string | null;
  shelf_reference: string | null;
  is_featured: boolean;
  created_at: Date;
  updated_at: Date;
  total_copies: number;
  available_copies: number;
  borrowed_copies: number;
  reserved_copies: number;
  damaged_copies: number;
  lost_copies: number;
}

export interface BookCopyDetailRow {
  id: string;
  copy_code: string;
  book_id: string;
  home_location: string;
  state: CopyState;
  condition: CopyCondition;
  notes: string | null;
  has_loan_history: boolean;
  loan_borrow_code: string | null;
  loan_student_name: string | null;
  loan_student_account_id: string | null;
  loan_due_date: string | null;
  hold_code: string | null;
  hold_student_name: string | null;
  hold_student_account_id: string | null;
  hold_collect_by: Date | null;
}

export interface StudentViewerFactsRow {
  status: 'Active' | 'Inactive';
  max_loans_limit: number;
  active_loans_count: number;
  overdue_loans_count: number;
  unpaid_fines: string;
  already_borrowing_title: boolean;
  existing_hold_code: string | null;
}

export interface ListBooksQuery {
  q?: string;
  categories?: string[];
  genres?: string[];
  languages?: string[];
  availableNow?: boolean;
  stock: 'all' | 'available' | 'unavailable';
  sortBy: 'relevance' | 'title' | 'publishedYear';
  page: number;
  limit: number;
}

const BOOK_WITH_STOCK_SELECT = `
  SELECT
    b.id::TEXT AS id,
    b.title,
    b.author,
    b.isbn,
    b.category,
    b.genre,
    b.keywords,
    b.publisher,
    b.published_year,
    b.language,
    b.format,
    b.page_count,
    b.description,
    b.cover_image_url,
    b.shelf_reference,
    b.is_featured,
    b.created_at,
    b.updated_at,
    COALESCE(s.total_copies, 0) AS total_copies,
    COALESCE(s.available_copies, 0) AS available_copies,
    COALESCE(s.borrowed_copies, 0) AS borrowed_copies,
    COALESCE(s.reserved_copies, 0) AS reserved_copies,
    COALESCE(s.damaged_copies, 0) AS damaged_copies,
    COALESCE(s.lost_copies, 0) AS lost_copies
  FROM books b
  LEFT JOIN view_book_stock s ON s.book_id = b.id
`;

export class BooksRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async listFeaturedBooks(limit: number): Promise<BookWithStockRow[]> {
    const res = await this.db.query<BookWithStockRow>(
      `${BOOK_WITH_STOCK_SELECT}
       ORDER BY b.is_featured DESC, b.id ASC
       LIMIT $1`,
      [limit],
    );
    return res.rows;
  }

  async listBooks(
    filter: ListBooksQuery,
  ): Promise<{ rows: BookWithStockRow[]; totalItems: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    let searchParamIndex: number | null = null;
    if (filter.q) {
      params.push(`%${filter.q.toLowerCase()}%`);
      searchParamIndex = params.length;
      conditions.push(`(
        LOWER(b.title) LIKE $${searchParamIndex}
        OR LOWER(b.author) LIKE $${searchParamIndex}
        OR LOWER(b.isbn) LIKE $${searchParamIndex}
        OR LOWER(b.category) LIKE $${searchParamIndex}
        OR LOWER(COALESCE(b.genre, '')) LIKE $${searchParamIndex}
        OR EXISTS (
          SELECT 1 FROM unnest(b.keywords) kw
          WHERE LOWER(kw) LIKE $${searchParamIndex}
        )
      )`);
    }

    if (filter.categories && filter.categories.length > 0) {
      params.push(filter.categories.map((c) => c.toLowerCase()));
      conditions.push(`LOWER(b.category) = ANY($${params.length}::TEXT[])`);
    }

    if (filter.genres && filter.genres.length > 0) {
      params.push(filter.genres.map((g) => g.toLowerCase()));
      conditions.push(
        `LOWER(COALESCE(b.genre, '')) = ANY($${params.length}::TEXT[])`,
      );
    }

    if (filter.languages && filter.languages.length > 0) {
      params.push(filter.languages.map((l) => l.toLowerCase()));
      conditions.push(`LOWER(b.language) = ANY($${params.length}::TEXT[])`);
    }

    if (filter.availableNow === true || filter.stock === 'available') {
      conditions.push('COALESCE(s.available_copies, 0) > 0');
    } else if (filter.stock === 'unavailable') {
      conditions.push('COALESCE(s.available_copies, 0) = 0');
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::TEXT AS count
       FROM books b
       LEFT JOIN view_book_stock s ON s.book_id = b.id
       ${whereClause}`,
      params,
    );
    const totalItems = Number(countRes.rows[0]?.count ?? '0');

    let orderClause = 'ORDER BY b.id ASC';
    if (filter.sortBy === 'title') {
      orderClause = 'ORDER BY LOWER(b.title) ASC, b.id ASC';
    } else if (filter.sortBy === 'publishedYear') {
      orderClause =
        'ORDER BY b.published_year DESC NULLS LAST, LOWER(b.title) ASC';
    } else if (searchParamIndex !== null) {
      orderClause = `ORDER BY
        CASE WHEN LOWER(b.title) LIKE $${searchParamIndex} THEN 0 ELSE 1 END ASC,
        b.id ASC`;
    }

    const offset = (filter.page - 1) * filter.limit;
    const dataParams = [...params, filter.limit, offset];
    const listRes = await this.db.query<BookWithStockRow>(
      `${BOOK_WITH_STOCK_SELECT}
       ${whereClause}
       ${orderClause}
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );

    return {
      rows: listRes.rows,
      totalItems,
    };
  }

  async findByIdOrIsbn(identifier: string): Promise<BookWithStockRow | null> {
    const trimmed = identifier.trim();
    const isSmallInt = /^\d{1,9}$/.test(trimmed);
    const res = await this.db.query<BookWithStockRow>(
      isSmallInt
        ? `${BOOK_WITH_STOCK_SELECT}
           WHERE b.id = $1::BIGINT OR LOWER(b.isbn) = LOWER($1::TEXT)
           LIMIT 1`
        : `${BOOK_WITH_STOCK_SELECT}
           WHERE LOWER(b.isbn) = LOWER($1::TEXT)
           LIMIT 1`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async lockBookByIdOrIsbn(
    identifier: string,
  ): Promise<{ id: string; title: string } | null> {
    const trimmed = identifier.trim();
    const isSmallInt = /^\d{1,9}$/.test(trimmed);
    const res = await this.db.query<{ id: string; title: string }>(
      isSmallInt
        ? `SELECT id::TEXT AS id, title
           FROM books
           WHERE id = $1::BIGINT OR LOWER(isbn) = LOWER($1::TEXT)
           LIMIT 1
           FOR UPDATE`
        : `SELECT id::TEXT AS id, title
           FROM books
           WHERE LOWER(isbn) = LOWER($1::TEXT)
           LIMIT 1
           FOR UPDATE`,
      [trimmed],
    );
    return res.rows[0] ?? null;
  }

  async listBookCopiesWithCirculation(
    bookId: string,
  ): Promise<BookCopyDetailRow[]> {
    const res = await this.db.query<BookCopyDetailRow>(
      `SELECT
         pc.id::TEXT AS id,
         pc.copy_code,
         pc.book_id::TEXT AS book_id,
         pc.home_location,
         pc.state,
         pc.condition,
         pc.notes,
         (
           EXISTS (SELECT 1 FROM loans l WHERE l.copy_id = pc.id)
           OR EXISTS (SELECT 1 FROM holds h WHERE h.copy_id = pc.id)
         ) AS has_loan_history,
         al.borrow_code AS loan_borrow_code,
         lu.full_name AS loan_student_name,
         lu.account_id AS loan_student_account_id,
         al.due_date AS loan_due_date,
         ah.hold_code AS hold_code,
         hu.full_name AS hold_student_name,
         hu.account_id AS hold_student_account_id,
         ah.collect_by AS hold_collect_by
       FROM physical_copies pc
       LEFT JOIN loans al ON al.copy_id = pc.id AND al.status = 'Active'
       LEFT JOIN users lu ON lu.id = al.student_id
       LEFT JOIN holds ah ON ah.copy_id = pc.id AND ah.status = 'Ready'
       LEFT JOIN users hu ON hu.id = ah.student_id
       WHERE pc.book_id = $1
       ORDER BY pc.copy_code ASC`,
      [bookId],
    );
    return res.rows;
  }

  async hasBookCirculationHistory(bookId: string): Promise<boolean> {
    const res = await this.db.query<{ has_history: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM physical_copies WHERE book_id = $1)
         OR EXISTS (SELECT 1 FROM loans WHERE book_id = $1)
         OR EXISTS (SELECT 1 FROM holds WHERE book_id = $1)
       ) AS has_history`,
      [bookId],
    );
    return Boolean(res.rows[0]?.has_history);
  }

  async getStudentViewerFacts(
    studentUserId: string,
    bookId: string,
  ): Promise<StudentViewerFactsRow | null> {
    const res = await this.db.query<StudentViewerFactsRow>(
      `SELECT
         u.status,
         u.max_loans_limit,
         COALESCE((
           SELECT COUNT(*)::INT
           FROM loans l
           WHERE l.student_id = u.id AND l.status = 'Active'
         ), 0) AS active_loans_count,
         COALESCE((
           SELECT COUNT(*)::INT
           FROM loans l
           WHERE l.student_id = u.id AND l.status = 'Active' AND l.due_date < CURRENT_DATE
         ), 0) AS overdue_loans_count,
         COALESCE((
           SELECT SUM(f.amount)::TEXT
           FROM fines f
           WHERE f.student_id = u.id AND f.status = 'Unpaid'
         ), '0.00') AS unpaid_fines,
         EXISTS (
           SELECT 1
           FROM loans l
           WHERE l.student_id = u.id AND l.book_id = $2 AND l.status = 'Active'
         ) AS already_borrowing_title,
         (
           SELECT h.hold_code
           FROM holds h
           WHERE h.student_id = u.id AND h.book_id = $2 AND h.status = 'Ready'
           ORDER BY h.requested_at DESC
           LIMIT 1
         ) AS existing_hold_code
       FROM users u
       WHERE u.id = $1`,
      [studentUserId, bookId],
    );
    return res.rows[0] ?? null;
  }

  async createBook(params: {
    title: string;
    author: string;
    isbn: string;
    category: BookCategory;
    genre: string | null;
    keywords: string[];
    publisher: string | null;
    publishedYear: number | null;
    language: BookLanguage;
    format: string;
    pageCount: number | null;
    description: string | null;
    coverImageUrl: string | null;
    shelfReference: string | null;
  }): Promise<string> {
    const res = await this.db.query<{ id: string }>(
      `INSERT INTO books (
         title, author, isbn, category, genre, keywords, publisher,
         published_year, language, format, page_count, description,
         cover_image_url, shelf_reference
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id::TEXT AS id`,
      [
        params.title,
        params.author,
        params.isbn,
        params.category,
        params.genre,
        params.keywords,
        params.publisher,
        params.publishedYear,
        params.language,
        params.format,
        params.pageCount,
        params.description,
        params.coverImageUrl,
        params.shelfReference,
      ],
    );
    return res.rows[0]!.id;
  }

  async updateBook(params: {
    id: string;
    title: string;
    author: string;
    isbn: string;
    category: BookCategory;
    genre: string | null;
    keywords: string[];
    publisher: string | null;
    publishedYear: number | null;
    language: BookLanguage;
    format: string;
    pageCount: number | null;
    description: string | null;
    coverImageUrl: string | null;
    shelfReference: string | null;
  }): Promise<void> {
    await this.db.query(
      `UPDATE books
       SET title = $2,
           author = $3,
           isbn = $4,
           category = $5,
           genre = $6,
           keywords = $7,
           publisher = $8,
           published_year = $9,
           language = $10,
           format = $11,
           page_count = $12,
           description = $13,
           cover_image_url = $14,
           shelf_reference = $15,
           updated_at = NOW()
       WHERE id = $1`,
      [
        params.id,
        params.title,
        params.author,
        params.isbn,
        params.category,
        params.genre,
        params.keywords,
        params.publisher,
        params.publishedYear,
        params.language,
        params.format,
        params.pageCount,
        params.description,
        params.coverImageUrl,
        params.shelfReference,
      ],
    );
  }

  async deleteBook(bookId: string): Promise<void> {
    await this.db.query('DELETE FROM books WHERE id = $1', [bookId]);
  }
}
