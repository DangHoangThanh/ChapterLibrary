import argon2 from 'argon2';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { createDbPool, withTransaction } from '../src/config/db.js';
import { runMigrations } from './migrate.js';

let cachedDefaultPasswordHash: string | null = null;

async function getDemoPasswordHash(): Promise<string> {
  if (!cachedDefaultPasswordHash) {
    cachedDefaultPasswordHash = await argon2.hash('password123', {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }
  return cachedDefaultPasswordHash;
}

const SEED_USERS = [
  {
    accountId: 'S10428',
    fullName: 'Maya Chen',
    role: 'student',
    status: 'Active',
    yearGroup: 'Year 10',
    maxLoansLimit: 5,
  },
  {
    accountId: 'S10312',
    fullName: 'Oliver Brown',
    role: 'student',
    status: 'Active',
    yearGroup: 'Year 11',
    maxLoansLimit: 5,
  },
  {
    accountId: 'S10216',
    fullName: 'Amira Khan',
    role: 'student',
    status: 'Active',
    yearGroup: 'Year 10',
    maxLoansLimit: 5,
  },
  {
    accountId: 'S10999',
    fullName: 'Liam Patel',
    role: 'student',
    status: 'Inactive',
    yearGroup: 'Year 12',
    maxLoansLimit: 5,
  },
  {
    accountId: 'STF001',
    fullName: 'Eleanor Vance',
    role: 'staff',
    status: 'Active',
    yearGroup: null,
    maxLoansLimit: 5,
  },
  {
    accountId: 'ADM001',
    fullName: 'Arthur Pendelton',
    role: 'admin',
    status: 'Active',
    yearGroup: null,
    maxLoansLimit: 5,
  },
] as const;

const SEED_BOOKS = [
  {
    title: 'The Midnight Library',
    author: 'Matt Haig',
    isbn: '9781786892737',
    category: 'Fiction',
    genre: 'Contemporary fiction',
    keywords: ['Choices & possibilities', 'Fantasy', 'Contemporary', 'fiction'],
    publisher: 'Canongate Books',
    publishedYear: 2020,
    language: 'English',
    format: 'Paperback',
    pageCount: 304,
    description:
      'Between life and death is a library filled with books. Each one offers Nora Seed a chance to try a different life, undo a regret and discover what truly makes a life worth living.\n\nA thoughtful novel about second chances, the paths we take and the possibilities we leave behind.',
    shelfReference: 'FIC HAI · A3',
    isFeatured: true,
  },
  {
    title: 'The Book Thief',
    author: 'Markus Zusak',
    isbn: '9780375842207',
    category: 'Fiction',
    genre: 'Historical fiction',
    keywords: ['History', 'World War II', 'Words & courage', 'fiction'],
    publisher: 'Knopf Books',
    publishedYear: 2005,
    language: 'English',
    format: 'Paperback',
    pageCount: 552,
    description:
      'Set in 1939 Germany, Liesel Meminger fosters a deep love of books by rescuing stories from being lost and sharing them with her neighbors and the young man hidden in her basement.',
    shelfReference: 'FIC ZUS · A5',
    isFeatured: true,
  },
  {
    title: 'The Hobbit',
    author: 'J.R.R. Tolkien',
    isbn: '9780261103344',
    category: 'Fiction',
    genre: 'Fantasy',
    keywords: ['Adventure', 'Middle-earth', 'Quest', 'fiction'],
    publisher: 'HarperCollins',
    publishedYear: 1937,
    language: 'English',
    format: 'Paperback',
    pageCount: 310,
    description:
      'Bilbo Baggins enjoys a quiet, comfortable life in his hobbit-hole until the wizard Gandalf and a company of dwarves sweep him away on an epic journey to the Lonely Mountain.',
    shelfReference: 'FIC TOL · A4',
    isFeatured: true,
  },
  {
    title: 'The House on Mango Street',
    author: 'Sandra Cisneros',
    isbn: '9780679734772',
    category: 'Fiction',
    genre: 'Contemporary fiction',
    keywords: ['Coming of age', 'Community', 'Identity', 'fiction'],
    publisher: 'Vintage Contemporaries',
    publishedYear: 1984,
    language: 'English',
    format: 'Paperback',
    pageCount: 110,
    description:
      'Told through a series of vivid vignettes, Esperanza Cordero grows up in a lively Chicago neighborhood, observing the hopes, struggles and dreams of those around her.',
    shelfReference: 'FIC CIS · A2',
    isFeatured: true,
  },
  {
    title: 'A Wrinkle in Time',
    author: "Madeleine L'Engle",
    isbn: '9780312367541',
    category: 'Fiction',
    genre: 'Science fiction',
    keywords: ['Space & time', 'Science', 'Family', 'fiction'],
    publisher: 'Square Fish',
    publishedYear: 1962,
    language: 'English',
    format: 'Paperback',
    pageCount: 256,
    description:
      'Meg Murry, her brilliant younger brother Charles Wallace, and their friend Calvin travel across space and dimensions through a tesseract to rescue Megs scientist father.',
    shelfReference: 'FIC LEN · A3',
    isFeatured: false,
  },
  {
    title: 'The Giver',
    author: 'Lois Lowry',
    isbn: '9780544336261',
    category: 'Fiction',
    genre: 'Science fiction',
    keywords: ['Memory', 'Dystopian', 'Society', 'fiction'],
    publisher: 'Clarion Books',
    publishedYear: 1993,
    language: 'English',
    format: 'Paperback',
    pageCount: 240,
    description:
      'Twelve-year-old Jonas lives in a seemingly ideal, painless world until he is chosen to inherit the position of Receiver of Memory.',
    shelfReference: 'FIC LOW · A3',
    isFeatured: false,
  },
  {
    title: 'A Brief History of Time',
    author: 'Stephen Hawking',
    isbn: '9780553380163',
    category: 'Non-fiction',
    genre: 'Science',
    keywords: ['Science', 'Cosmology', 'Universe', 'Physics'],
    publisher: 'Bantam Books',
    publishedYear: 1988,
    language: 'English',
    format: 'Paperback',
    pageCount: 212,
    description:
      'A landmark exploration of the universe, from the Big Bang to black holes, light cones and the nature of time, written for curious general readers.',
    shelfReference: 'SCI HAW · B2',
    isFeatured: false,
  },
  {
    title: 'Wonder',
    author: 'R.J. Palacio',
    isbn: '9780375869020',
    category: 'Graphic novels',
    genre: 'Contemporary fiction',
    keywords: ['Kindness', 'Empathy', 'School life'],
    publisher: 'Alfred A. Knopf',
    publishedYear: 2012,
    language: 'English',
    format: 'Paperback',
    pageCount: 315,
    description:
      'August Pullman was born with a facial difference that prevented him from going to a mainstream school, until now, as he starts 5th grade at Beecher Prep.',
    shelfReference: 'FIC PAL · A2',
    isFeatured: false,
  },
  {
    title: 'Devotions: Selected Poems',
    author: 'Mary Oliver',
    isbn: '9780399563249',
    category: 'Poetry',
    genre: null,
    keywords: ['Nature', 'Mindfulness', 'Verse'],
    publisher: 'Penguin Press',
    publishedYear: 2017,
    language: 'English',
    format: 'Hardcover',
    pageCount: 464,
    description:
      'A curated collection spanning five decades of Mary Olivers observations of the natural world, wonder, and quiet reflection.',
    shelfReference: 'POE OLI · C1',
    isFeatured: false,
  },
  {
    title: 'Dế Mèn Phiêu Lưu Ký',
    author: 'Tô Hoài',
    isbn: '9786042188241',
    category: 'Reference',
    genre: 'Historical fiction',
    keywords: ['Vietnamese literature', 'Adventure', 'History'],
    publisher: 'NXB Kim Đồng',
    publishedYear: 1941,
    language: 'Vietnamese',
    format: 'Paperback',
    pageCount: 196,
    description:
      'A beloved Vietnamese literary classic chronicling the adventures and life lessons of a young cricket exploring the wider world.',
    shelfReference: 'VIE TOH · D1',
    isFeatured: false,
  },
] as const;

const SEED_COPIES: ReadonlyArray<{
  copyCode: string;
  isbn: string;
  location: string;
  state: 'Available' | 'Borrowed';
}> = [
  { copyCode: 'WB-00421', isbn: '9781786892737', location: 'FIC HAI · A3', state: 'Available' },
  { copyCode: 'WB-00422', isbn: '9781786892737', location: 'FIC HAI · A3', state: 'Available' },
  { copyCode: 'WB-00423', isbn: '9781786892737', location: 'FIC HAI · A3', state: 'Borrowed' },
  { copyCode: 'WB-00424', isbn: '9781786892737', location: 'FIC HAI · A3', state: 'Borrowed' },

  { copyCode: 'WB-00101', isbn: '9780375842207', location: 'FIC ZUS · A5', state: 'Available' },
  { copyCode: 'WB-00102', isbn: '9780375842207', location: 'FIC ZUS · A5', state: 'Borrowed' },
  { copyCode: 'WB-00103', isbn: '9780375842207', location: 'FIC ZUS · A5', state: 'Borrowed' },

  { copyCode: 'WB-00318', isbn: '9780261103344', location: 'FIC TOL · A4', state: 'Borrowed' },
  { copyCode: 'WB-00319', isbn: '9780261103344', location: 'FIC TOL · A4', state: 'Borrowed' },
  { copyCode: 'WB-00320', isbn: '9780261103344', location: 'FIC TOL · A4', state: 'Borrowed' },

  { copyCode: 'WB-00511', isbn: '9780679734772', location: 'FIC CIS · A2', state: 'Available' },
  { copyCode: 'WB-00512', isbn: '9780679734772', location: 'FIC CIS · A2', state: 'Borrowed' },

  { copyCode: 'WB-00701', isbn: '9780312367541', location: 'FIC LEN · A3', state: 'Available' },
  { copyCode: 'WB-00702', isbn: '9780312367541', location: 'FIC LEN · A3', state: 'Available' },
  { copyCode: 'WB-00703', isbn: '9780312367541', location: 'FIC LEN · A3', state: 'Available' },
  { copyCode: 'WB-00704', isbn: '9780312367541', location: 'FIC LEN · A3', state: 'Borrowed' },

  { copyCode: 'WB-00801', isbn: '9780544336261', location: 'FIC LOW · A3', state: 'Borrowed' },
  { copyCode: 'WB-00802', isbn: '9780544336261', location: 'FIC LOW · A3', state: 'Borrowed' },

  { copyCode: 'WB-00632', isbn: '9780553380163', location: 'SCI HAW · B2', state: 'Borrowed' },
  { copyCode: 'WB-00633', isbn: '9780553380163', location: 'SCI HAW · B2', state: 'Available' },

  { copyCode: 'WB-00216', isbn: '9780375869020', location: 'FIC PAL · A2', state: 'Borrowed' },
  { copyCode: 'WB-00217', isbn: '9780375869020', location: 'FIC PAL · A2', state: 'Available' },

  { copyCode: 'WB-00901', isbn: '9780399563249', location: 'POE OLI · C1', state: 'Available' },
  { copyCode: 'WB-00902', isbn: '9780399563249', location: 'POE OLI · C1', state: 'Available' },

  { copyCode: 'WB-00951', isbn: '9786042188241', location: 'VIE TOH · D1', state: 'Available' },
];

export interface SeedOptions {
  reset?: boolean;
}

export async function seedDatabase(
  pool: Pool,
  options: SeedOptions = {},
): Promise<void> {
  await runMigrations(pool);
  const passwordHash = await getDemoPasswordHash();

  await withTransaction(pool, async (client) => {
    if (options.reset) {
      await client.query(`
        TRUNCATE TABLE
          fines,
          loans,
          holds,
          physical_copies,
          books,
          users,
          user_sessions
        RESTART IDENTITY CASCADE;
      `);
      await client.query('ALTER SEQUENCE copy_code_seq RESTART WITH 1000;');
      await client.query('ALTER SEQUENCE hold_code_seq RESTART WITH 1042;');
      await client.query('ALTER SEQUENCE borrow_code_seq RESTART WITH 2110;');
    }

    const existingUsers = await client.query<{ count: string }>(
      'SELECT COUNT(*)::TEXT AS count FROM users',
    );
    if (Number(existingUsers.rows[0]?.count ?? '0') > 0) {
      return;
    }

    for (const u of SEED_USERS) {
      await client.query(
        `INSERT INTO users (account_id, full_name, password_hash, role, status, year_group, max_loans_limit)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          u.accountId,
          u.fullName,
          passwordHash,
          u.role,
          u.status,
          u.yearGroup,
          u.maxLoansLimit,
        ],
      );
    }

    for (const b of SEED_BOOKS) {
      await client.query(
        `INSERT INTO books (
          title, author, isbn, category, genre, keywords, publisher,
          published_year, language, format, page_count, description,
          shelf_reference, is_featured
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          b.title,
          b.author,
          b.isbn,
          b.category,
          b.genre,
          [...b.keywords],
          b.publisher,
          b.publishedYear,
          b.language,
          b.format,
          b.pageCount,
          b.description,
          b.shelfReference,
          b.isFeatured,
        ],
      );
    }

    for (const c of SEED_COPIES) {
      await client.query(
        `INSERT INTO physical_copies (copy_code, book_id, home_location, state, condition)
         VALUES ($1, (SELECT id FROM books WHERE isbn = $2), $3, $4, 'Good')`,
        [c.copyCode, c.isbn, c.location, c.state],
      );
    }

    // Relative due dates keep demo accounts deterministic regardless of calendar date:
    // Maya Chen (S10428): 2 active on-time loans + 1 returned historical loan
    // Oliver Brown (S10312): 1 overdue loan (-2 days)
    // Amira Khan (S10216): 1 active loan due tomorrow (+1 day)
    await client.query(`
      INSERT INTO loans (
        borrow_code, student_id, book_id, copy_id, status,
        borrowed_at, due_date, returned_at, return_condition, condition_note, renewal_count
      )
      VALUES
        (
          'BR-2098',
          (SELECT id FROM users WHERE account_id = 'S10428'),
          (SELECT book_id FROM physical_copies WHERE copy_code = 'WB-00216'),
          (SELECT id FROM physical_copies WHERE copy_code = 'WB-00216'),
          'Active',
          CURRENT_DATE - 7,
          CURRENT_DATE + 7,
          NULL, NULL, NULL, 0
        ),
        (
          'BR-2106',
          (SELECT id FROM users WHERE account_id = 'S10428'),
          (SELECT book_id FROM physical_copies WHERE copy_code = 'WB-00632'),
          (SELECT id FROM physical_copies WHERE copy_code = 'WB-00632'),
          'Active',
          CURRENT_DATE - 3,
          CURRENT_DATE + 11,
          NULL, NULL, NULL, 0
        ),
        (
          'BR-2081',
          (SELECT id FROM users WHERE account_id = 'S10312'),
          (SELECT book_id FROM physical_copies WHERE copy_code = 'WB-00318'),
          (SELECT id FROM physical_copies WHERE copy_code = 'WB-00318'),
          'Active',
          CURRENT_DATE - 16,
          CURRENT_DATE - 2,
          NULL, NULL, NULL, 0
        ),
        (
          'BR-2090',
          (SELECT id FROM users WHERE account_id = 'S10216'),
          (SELECT book_id FROM physical_copies WHERE copy_code = 'WB-00423'),
          (SELECT id FROM physical_copies WHERE copy_code = 'WB-00423'),
          'Active',
          CURRENT_DATE - 13,
          CURRENT_DATE + 1,
          NULL, NULL, NULL, 0
        ),
        (
          'BR-2040',
          (SELECT id FROM users WHERE account_id = 'S10428'),
          (SELECT book_id FROM physical_copies WHERE copy_code = 'WB-00422'),
          (SELECT id FROM physical_copies WHERE copy_code = 'WB-00422'),
          'Returned',
          CURRENT_DATE - 35,
          CURRENT_DATE - 21,
          NOW() - INTERVAL '23 days',
          'Good',
          'Returned in good condition',
          0
        );
    `);
  });
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const reset = process.argv.includes('--reset');
  const pool = createDbPool();
  seedDatabase(pool, { reset })
    .then(() => {
      console.log(
        reset
          ? 'Database reset and seeded successfully.'
          : 'Database seeded successfully.',
      );
    })
    .catch((err) => {
      console.error('Seeding failed:', err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
