-- 001_initial_schema.sql
-- Core schema, domain check constraints, partial unique concurrency indexes,
-- session store table, and derived book stock view.

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  account_id VARCHAR(32) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('student', 'staff', 'admin')),
  status VARCHAR(16) NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  year_group VARCHAR(64),
  max_loans_limit INT NOT NULL DEFAULT 5 CHECK (max_loans_limit > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_account_id_lower
  ON users (LOWER(account_id));

CREATE TABLE IF NOT EXISTS books (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  author VARCHAR(255) NOT NULL,
  isbn VARCHAR(32) NOT NULL UNIQUE,
  category VARCHAR(32) NOT NULL CHECK (
    category IN ('Fiction', 'Non-fiction', 'Poetry', 'Graphic novels', 'Reference')
  ),
  genre VARCHAR(120),
  keywords TEXT[] NOT NULL DEFAULT '{}',
  publisher VARCHAR(160),
  published_year INT CHECK (
    published_year IS NULL OR (published_year >= 1000 AND published_year <= 2100)
  ),
  language VARCHAR(32) NOT NULL DEFAULT 'English' CHECK (
    language IN ('English', 'Vietnamese')
  ),
  format VARCHAR(64) NOT NULL DEFAULT 'Paperback',
  page_count INT CHECK (page_count IS NULL OR page_count > 0),
  description TEXT,
  cover_image_url TEXT,
  shelf_reference VARCHAR(64),
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_books_category ON books (category);
CREATE INDEX IF NOT EXISTS idx_books_language ON books (language);

CREATE TABLE IF NOT EXISTS physical_copies (
  id BIGSERIAL PRIMARY KEY,
  copy_code VARCHAR(32) NOT NULL,
  book_id BIGINT NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
  home_location VARCHAR(64) NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'Available' CHECK (
    state IN ('Available', 'Borrowed', 'Reserved', 'Damaged', 'Lost')
  ),
  condition VARCHAR(16) NOT NULL DEFAULT 'Good' CHECK (
    condition IN ('Good', 'Damaged', 'Lost')
  ),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_copies_copy_code_upper
  ON physical_copies (UPPER(copy_code));
CREATE INDEX IF NOT EXISTS idx_copies_book_id_state
  ON physical_copies (book_id, state);

CREATE TABLE IF NOT EXISTS holds (
  id BIGSERIAL PRIMARY KEY,
  hold_code VARCHAR(32) NOT NULL UNIQUE,
  student_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  book_id BIGINT NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
  copy_id BIGINT NOT NULL REFERENCES physical_copies(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'Ready' CHECK (
    status IN ('Ready', 'Fulfilled', 'Cancelled', 'Expired')
  ),
  pickup_location VARCHAR(120) NOT NULL DEFAULT 'Main library counter',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  collect_by TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ
);

-- Concurrency invariants: at most 1 Ready hold per copy and at most 1 Ready hold per (student, book)
CREATE UNIQUE INDEX IF NOT EXISTS idx_holds_one_ready_per_copy
  ON holds (copy_id) WHERE status = 'Ready';
CREATE UNIQUE INDEX IF NOT EXISTS idx_holds_one_ready_per_student_book
  ON holds (student_id, book_id) WHERE status = 'Ready';
CREATE INDEX IF NOT EXISTS idx_holds_ready_collect_by
  ON holds (collect_by) WHERE status = 'Ready';

CREATE TABLE IF NOT EXISTS loans (
  id BIGSERIAL PRIMARY KEY,
  borrow_code VARCHAR(32) NOT NULL UNIQUE,
  student_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  book_id BIGINT NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
  copy_id BIGINT NOT NULL REFERENCES physical_copies(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'Active' CHECK (
    status IN ('Active', 'Returned')
  ),
  borrowed_at DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE NOT NULL,
  returned_at TIMESTAMPTZ,
  return_condition VARCHAR(16) CHECK (
    return_condition IS NULL OR return_condition IN ('Good', 'Damaged', 'Lost')
  ),
  condition_note TEXT,
  renewal_count INT NOT NULL DEFAULT 0 CHECK (
    renewal_count >= 0 AND renewal_count <= 1
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_loans_return_fields CHECK (
    (status = 'Active' AND returned_at IS NULL)
    OR (status = 'Returned' AND returned_at IS NOT NULL AND return_condition IS NOT NULL)
  )
);

-- Concurrency invariant: at most 1 Active loan per physical copy
CREATE UNIQUE INDEX IF NOT EXISTS idx_loans_one_active_per_copy
  ON loans (copy_id) WHERE status = 'Active';
CREATE INDEX IF NOT EXISTS idx_loans_student_status
  ON loans (student_id, status, due_date);
CREATE INDEX IF NOT EXISTS idx_loans_book_status
  ON loans (book_id, status);

CREATE TABLE IF NOT EXISTS fines (
  id BIGSERIAL PRIMARY KEY,
  student_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  loan_id BIGINT REFERENCES loans(id) ON DELETE SET NULL,
  amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
  reason VARCHAR(255) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'Unpaid' CHECK (
    status IN ('Unpaid', 'Paid', 'Waived')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fines_student_unpaid
  ON fines (student_id) WHERE status = 'Unpaid';

-- PostgreSQL session table compatible with connect-pg-simple (JSONB for indexed user revocation)
CREATE TABLE IF NOT EXISTS user_sessions (
  sid VARCHAR NOT NULL COLLATE "default" PRIMARY KEY,
  sess JSONB NOT NULL,
  expire TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expire
  ON user_sessions (expire);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id
  ON user_sessions ((sess->>'userId'));

CREATE SEQUENCE IF NOT EXISTS copy_code_seq START WITH 1000;
CREATE SEQUENCE IF NOT EXISTS hold_code_seq START WITH 1042;
CREATE SEQUENCE IF NOT EXISTS borrow_code_seq START WITH 2110;

CREATE OR REPLACE VIEW view_book_stock AS
SELECT
  b.id AS book_id,
  COUNT(pc.id)::INT AS total_copies,
  COUNT(pc.id) FILTER (WHERE pc.state = 'Available')::INT AS available_copies,
  COUNT(pc.id) FILTER (WHERE pc.state = 'Borrowed')::INT AS borrowed_copies,
  COUNT(pc.id) FILTER (WHERE pc.state = 'Reserved')::INT AS reserved_copies,
  COUNT(pc.id) FILTER (WHERE pc.state = 'Damaged')::INT AS damaged_copies,
  COUNT(pc.id) FILTER (WHERE pc.state = 'Lost')::INT AS lost_copies
FROM books b
LEFT JOIN physical_copies pc ON pc.book_id = b.id
GROUP BY b.id;
