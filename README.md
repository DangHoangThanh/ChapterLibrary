# ChapterLibrary

ChapterLibrary is a full-stack school library circulation, catalog, and inventory management system pairing a role-tailored React 18 frontend with a production-oriented Node.js, TypeScript, Express 5, and PostgreSQL backend built directly on raw SQL (`pg`, no ORM).

## Application Walkthrough

### Student

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Landing Page and Featured Shelf</strong><br><code>GET /api/v1/books/featured</code></p>
      <img src="docs/screenshots/guest-landing.png" alt="Landing Page" width="100%" />
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>Book Catalog</strong><br><code>GET /api/v1/books</code></p>
      <img src="docs/screenshots/student-catalog.png" alt="Student Book Catalog" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Book Detail, Derived Stock, and Hold Placement</strong><br><code>GET /api/v1/books/:id</code>, <code>POST /api/v1/holds</code></p>
      <img src="docs/screenshots/student-book-detail.png" alt="Student Book Detail" width="100%" />
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>My Borrowing, Online Renewal, and Active Holds</strong><br><code>GET /api/v1/me/borrowing</code>, <code>POST /api/v1/loans/:id/renew</code></p>
      <img src="docs/screenshots/student-my-borrowing.png" alt="Student My Borrowing" width="100%" />
    </td>
  </tr>
</table>

### Staff

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Lend Book with Eligibility Check and Hold Pickup</strong><br><code>GET /api/v1/staff/students/:accountId</code>, <code>POST /api/v1/staff/loans/issue</code></p>
      <img src="docs/screenshots/staff-lend-book.png" alt="Staff Lend Book" width="100%" />
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>Return Book and Physical Condition Inspection</strong><br><code>GET /api/v1/staff/loans/active-by-copy/:copyCode</code>, <code>POST /api/v1/staff/loans/:id/return</code></p>
      <img src="docs/screenshots/staff-return-book.png" alt="Staff Return Book" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Title Inventory</strong><br><code>GET /api/v1/books</code>, <code>POST /api/v1/books</code></p>
      <img src="docs/screenshots/staff-inventory.png" alt="Staff Inventory" width="100%" />
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>Book Metadata and Physical Copy Management</strong><br><code>PUT /api/v1/books/:id</code>, <code>POST /api/v1/books/:bookId/copies</code>, <code>PUT /api/v1/copies/:id</code></p>
      <img src="docs/screenshots/staff-book-detail.png" alt="Staff Book and Copy Management" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Circulation Records with Overdue and Due-Soon Filtering</strong><br><code>GET /api/v1/staff/loans</code></p>
      <img src="docs/screenshots/staff-records.png" alt="Staff Loan Records" width="100%" />
    </td>
    <td width="50%" valign="top"></td>
  </tr>
</table>

## Engineering Highlights

- **Security and Session Lifecycle**:
  - Passwords hashed with **Argon2id** (`memoryCost: 19456`, `timeCost: 2`), including constant-time dummy verification on unknown accounts to mitigate user-enumeration timing side channels.
  - Stateful **PostgreSQL-backed sessions** (`connect-pg-simple`) using `HttpOnly`, `SameSite=Lax` cookies scoped to `/api/v1`.
  - Session ID regeneration on sign-in to prevent session fixation, paired with **live session revocation** in PostgreSQL whenever an administrator deactivates an account, changes a user's role, resets a password, or deletes an account.
  - `helmet` HTTP headers, strict credentialed CORS origin allowlist, `express-rate-limit` brute-force protection on `POST /api/v1/auth/login`, and route-level RBAC (`student`, `staff`, `admin`) while keeping `GET /api/v1/books/featured` public for the guest landing shelf.
  - Role-aware data masking: `GET /api/v1/books/:id` exposes active borrower names and school IDs to `staff` and `admin`, while masking borrower identities (`"Currently with a reader"`) for `student` callers.
- **Transactional Concurrency and Deadlock Prevention**:
  - Every circulation mutation (hold placement, hold cancellation, batch counter checkout, book return inspection, and online renewal) executes inside an explicit PostgreSQL transaction (`BEGIN` / `COMMIT` / `ROLLBACK`) using `SELECT ... FOR UPDATE`.
  - **Deterministic lock hierarchy**: transactions acquire row locks strictly in the order `users` -> `books` -> `holds` (`ORDER BY id ASC`) -> `physical_copies` (`ORDER BY id ASC`) -> `loans` (`ORDER BY id ASC`), preventing lock-order inversion deadlocks (`40P01`) even when two counter terminals submit overlapping multi-copy batches in opposite barcode orders.
  - **Multi-worker safe hold expiry**: overdue `Ready` holds are expired and their reserved copies returned to `Available` stock by a background sweep using `FOR UPDATE SKIP LOCKED`.
- **Database-Enforced Invariants**:
  - Versioned SQL schema migrations tracked in `schema_migrations`.
  - Partial unique indexes guarantee at the storage engine level:
    - `idx_loans_one_active_per_copy`: at most 1 `Active` loan per physical copy.
    - `idx_holds_one_ready_per_copy`: at most 1 `Ready` hold per physical copy.
    - `idx_holds_one_ready_per_student_book`: at most 1 `Ready` hold per `(student_id, book_id)`.
  - Derived `book_stock_summary` SQL view computes `total_copies`, `available_copies`, `borrowed_copies`, `reserved_copies`, `damaged_copies`, and `lost_copies` directly from `physical_copies` so stock counts never drift out of sync.
  - Historical circulation integrity guards prevent deleting books, physical copies, or user accounts that carry borrowing history (`BOOK_HAS_COPIES_OR_HISTORY`, `COPY_HAS_LOAN_HISTORY`, `USER_HAS_LOAN_HISTORY`).

## Repository Structure

```text
ChapterLibrary/
├── client/                  # React 18 + TypeScript + Vite + Tailwind CSS frontend
├── server/                  # Express 5 + strict TypeScript + Zod + PostgreSQL backend
│   ├── db/
│   │   ├── migrations/      # Versioned SQL migrations (001_initial_schema.sql)
│   │   ├── migrate.ts       # Idempotent migration runner
│   │   └── seed.ts          # Relative-date demo seed (6 users, 10 books, 25 copies, 5 loans)
│   ├── src/
│   │   ├── config/          # Zod env validation and pg pool / transaction helper
│   │   ├── middleware/      # Session store, RBAC auth, login rate limit, error handler
│   │   ├── modules/         # Layered modules: auth, admin, books, copies, holds, loans
│   │   ├── shared/          # Domain DTOs, AppError codes, Argon2id utilities
│   │   └── workers/         # FOR UPDATE SKIP LOCKED hold-expiry worker
│   └── tests/               # Vitest + Supertest integration, RBAC, and concurrency suites
├── docs/
│   └── API_Contract.md      # Full 28-endpoint REST specification
└── docker-compose.yml       # PostgreSQL 16 dev (:5432) and tmpfs test (:5433) databases
```

## API Surface

All endpoints are prefixed with `/api/v1` and return the standard JSON envelope (`{ success: true, data, message? }` or `{ success: false, error: { code, message, details? } }`). Full request and response schemas are documented in `docs/API_Contract.md`.

| Group | Endpoints | Access |
| :--- | :--- | :--- |
| **Auth** | `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` | Public / Authenticated |
| **Catalog & Books** | `GET /books/featured` (public), `GET /books`, `GET /books/:id`, `POST /books`, `PUT /books/:id`, `DELETE /books/:id` | Public / Auth / Staff |
| **Physical Copies** | `POST /books/:bookId/copies`, `PUT /copies/:id` (plus `PATCH`), `DELETE /copies/:id` | Staff |
| **Student Borrowing** | `GET /me/borrowing`, `POST /holds`, `DELETE /holds/:id`, `POST /loans/:id/renew` | Student (Staff can also `DELETE /holds/:id`) |
| **Staff Counter** | `GET /staff/students/:accountId`, `GET /staff/copies/:copyCode/checkout-check`, `POST /staff/loans/issue`, `GET /staff/loans/active-by-copy/:copyCode`, `POST /staff/loans/:id/return`, `GET /staff/loans`, `GET /staff/holds` | Staff |
| **Admin Accounts** | `GET /admin/users`, `GET /admin/users/:id`, `POST /admin/users`, `PUT /admin/users/:id`, `POST /admin/users/:id/reset-password`, `DELETE /admin/users/:id` | Admin |

## Quick Start

### Prerequisites

- Node.js 20+ and npm
- Docker (for PostgreSQL 16 dev and test containers)

### 1. Start PostgreSQL Containers

```bash
docker compose up -d
```

This starts:
- `chapter-library-db` on `localhost:5432` (persistent development database)
- `chapter-library-test-db` on `localhost:5433` (in-memory `tmpfs` database for integration and concurrency tests)

### 2. Install Dependencies and Configure Environment

```bash
npm --prefix server install
npm --prefix client install
cp server/.env.example server/.env
```

Ensure `client/.env` (or environment) sets `VITE_USE_MOCK=false` so Vite proxies `/api` requests directly to `http://localhost:3000`.

### 3. Run Migrations and Seed Demo Data

```bash
npm run db:migrate
npm run db:seed
```

To reset and re-seed the development database cleanly at any time:

```bash
npm --prefix server run db:reset
```

### 4. Start Development Servers

In separate terminals:

```bash
npm run dev:server   # Express API on http://localhost:3000
npm run dev:client   # Vite React client on http://localhost:5173
```

## Demo Accounts

All seeded demo accounts use password `password123` and relative due dates (`CURRENT_DATE +/- N`) so overdue and active states remain consistent regardless of when the seed runs:

| Account ID | Name | Role | Seeded State |
| :--- | :--- | :--- | :--- |
| `S10428` | Maya Chen | `student` | Active, 2 active on-time loans (`2 / 5`), 1 returned historical loan |
| `S10312` | Oliver Brown | `student` | Active, 1 overdue loan (`due_date = CURRENT_DATE - 2`), borrowing blocked |
| `S10216` | Amira Khan | `student` | Active, 1 loan due tomorrow (`due_date = CURRENT_DATE + 1`) |
| `S10999` | Liam Patel | `student` | Inactive (locked account) |
| `STF001` | Eleanor Vance | `staff` | Active librarian account |
| `ADM001` | Arthur Pendelton | `admin` | Active system administrator account |

## Verification and Testing

Run strict TypeScript typechecking, production builds for both backend and frontend, and the full Vitest + Supertest integration and concurrency test suite against `chapter-library-test-db`:

```bash
npm --prefix server run typecheck
npm run build
npm run test:server
```

The automated test suite verifies:
- Argon2id authentication, session cookie attributes, login rate limiting, and immediate session revocation on admin account lock, role change, and password reset.
- Full CRUD, state transition guards, and RBAC matrix across all 28 contract endpoints.
- `Promise.all` PostgreSQL race tests covering last-copy hold contention, same-student duplicate hold contention, concurrent counter checkouts on the same copy, reversed-order multi-copy batch checkouts, 5-loan limit contention, concurrent double-returns, concurrent double-renewals, and multi-worker `FOR UPDATE SKIP LOCKED` hold expiration.
