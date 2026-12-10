import type { Pool } from 'pg';
import { withTransaction } from '../../config/db.js';
import {
  buildPagination,
  deriveInitials,
  type CopyCondition,
} from '../../shared/domain.js';
import { Errors } from '../../shared/errors.js';
import { LoansRepository } from './loans.repository.js';

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return false;
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
}

function extractFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first || fullName.trim();
}

function formatActiveLoanBadge(daysLeft: number): string {
  if (daysLeft < 0) {
    const overdueDays = Math.abs(daysLeft);
    return `Overdue · ${overdueDays} ${overdueDays === 1 ? 'day' : 'days'}`;
  }
  if (daysLeft === 0) return 'Due today';
  if (daysLeft === 1) return 'Due tomorrow';
  if (daysLeft === 2) return 'Due in 2 days';
  return 'On loan';
}

function formatReturnTimingBadge(daysLeft: number): string {
  if (daysLeft < 0) {
    const overdueDays = Math.abs(daysLeft);
    return `Overdue · ${overdueDays} ${overdueDays === 1 ? 'day' : 'days'}`;
  }
  if (daysLeft === 0) return 'Due today';
  return 'On time';
}

export class LoansService {
  constructor(private readonly pool: Pool) {}

  async getMyBorrowingDashboard(studentUserId: string) {
    const repo = new LoansRepository(this.pool);
    const student = await repo.getStudentWithMetricsById(studentUserId, false);
    if (!student) {
      throw Errors.unauthorized('UNAUTHORIZED', 'Student session not found.');
    }

    const unpaidFines = Number(student.unpaid_fines);
    const remainingLoanSpace = Math.max(
      0,
      student.max_loans_limit - student.active_loans_count,
    );
    const accountBlocked =
      student.status !== 'Active' ||
      student.overdue_loans_count > 0 ||
      unpaidFines > 0;
    const canBorrow = !accountBlocked && remainingLoanSpace > 0;

    let statusText = 'You can borrow';
    if (student.status !== 'Active') {
      statusText = 'Account inactive · Contact school administration';
    } else if (student.overdue_loans_count > 0 && unpaidFines > 0) {
      statusText = 'Borrowing blocked · Overdue books and unpaid fines';
    } else if (student.overdue_loans_count > 0) {
      statusText = 'Borrowing blocked · Return overdue books first';
    } else if (unpaidFines > 0) {
      statusText = 'Borrowing blocked · Unpaid fines pending';
    } else if (remainingLoanSpace === 0) {
      statusText = `Loan limit reached (${student.active_loans_count} / ${student.max_loans_limit})`;
    }

    const [currentLoanRows, readyHoldRows, historyRows] = await Promise.all([
      repo.listStudentCurrentLoans(student.id),
      repo.listStudentReadyHolds(student.id),
      repo.listStudentLoanHistory(student.id),
    ]);

    const currentLoans = currentLoanRows.map((row) => {
      const daysLeft = Number(row.days_left);
      const isOverdue = daysLeft < 0;
      const renewalCount = Number(row.renewal_count);
      const blockedByReservation =
        Number(row.other_ready_holds_count) > 0 &&
        Number(row.available_copies_count) === 0;

      const canRenew =
        !accountBlocked &&
        !isOverdue &&
        renewalCount === 0 &&
        !blockedByReservation;

      let renewalStatusText =
        'Renewal available · Not yet renewed · Nobody is waiting';
      if (!canRenew) {
        if (isOverdue) {
          renewalStatusText = 'Renewal unavailable · This loan is overdue';
        } else if (renewalCount >= 1) {
          renewalStatusText =
            'Already renewed once · Return to the library by due date';
        } else if (accountBlocked) {
          renewalStatusText =
            'Renewal unavailable · Resolve overdue books or fines first';
        } else {
          renewalStatusText =
            'Renewal unavailable · Reserved by another student';
        }
      }

      return {
        _id: row.id,
        borrowCode: row.borrow_code,
        copyCode: row.copy_code,
        book: {
          _id: row.book_id,
          title: row.book_title,
          author: row.book_author,
          coverImageUrl: row.book_cover_image_url,
        },
        borrowedAt: row.borrowed_at,
        dueDate: row.due_date,
        daysLeft,
        isOverdue,
        renewalCount,
        canRenew,
        renewalStatusText,
        newDueDatePreview: canRenew ? row.preview_due_date : null,
      };
    });

    const holdRequests = readyHoldRows.map((row) => ({
      _id: row.id,
      holdCode: row.hold_code,
      status: 'Ready' as const,
      requestedAt: new Date(row.requested_at).toISOString(),
      collectBy: new Date(row.collect_by).toISOString(),
      pickupLocation: 'Main library counter',
      book: {
        _id: row.book_id,
        title: row.book_title,
        author: row.book_author,
        format: row.book_format,
        coverImageUrl: row.book_cover_image_url,
      },
      copy: {
        _id: row.copy_id,
        copyCode: row.copy_code,
        homeLocation: row.copy_home_location,
      },
    }));

    const borrowingHistory = historyRows.map((row) => ({
      _id: row.id,
      borrowCode: row.borrow_code,
      copyCode: row.copy_code,
      book: {
        _id: row.book_id,
        title: row.book_title,
        author: row.book_author,
        coverImageUrl: row.book_cover_image_url,
      },
      borrowedAt: row.borrowed_at,
      dueDate: row.due_date,
      returnedAt: new Date(row.returned_at).toISOString(),
      returnCondition: row.return_condition,
    }));

    return {
      accountSummary: {
        canBorrow,
        statusText,
        activeLoansCount: student.active_loans_count,
        maxLoansLimit: student.max_loans_limit,
        remainingLoanSpace,
        overdueBooksCount: student.overdue_loans_count,
        unpaidFines,
      },
      currentLoans,
      holdRequests,
      borrowingHistory,
    };
  }

  async renewLoan(studentUserId: string, loanIdentifier: string) {
    return withTransaction(this.pool, async (client) => {
      const repo = new LoansRepository(client);

      // Deterministic lock ordering: users -> loans
      const student = await repo.getStudentWithMetricsById(studentUserId, true);
      if (!student) {
        throw Errors.unauthorized('UNAUTHORIZED', 'Student session not found.');
      }

      const loan = await repo.lockLoanByIdOrCode(loanIdentifier);
      if (!loan || loan.student_id !== student.id) {
        throw Errors.notFound('LOAN_NOT_FOUND', 'Loan record not found.');
      }

      if (loan.status !== 'Active') {
        throw Errors.forbidden(
          'RENEWAL_NOT_ELIGIBLE',
          'Only active loans can be renewed.',
        );
      }

      if (Number(loan.renewal_count) >= 1) {
        throw Errors.forbidden(
          'RENEWAL_NOT_ELIGIBLE',
          'This loan has already been renewed once.',
        );
      }

      if (Number(loan.days_left) < 0) {
        throw Errors.forbidden(
          'RENEWAL_NOT_ELIGIBLE',
          'Overdue loans cannot be renewed online. Please return the book to the counter.',
        );
      }

      if (
        student.status !== 'Active' ||
        student.overdue_loans_count > 0 ||
        Number(student.unpaid_fines) > 0
      ) {
        throw Errors.forbidden(
          'RENEWAL_NOT_ELIGIBLE',
          'Your account has overdue books or unpaid fines that prevent online renewal.',
        );
      }

      const blockedByReservation =
        await repo.hasCompetingReservationBlockingBook(
          loan.book_id,
          student.id,
        );
      if (blockedByReservation) {
        throw Errors.forbidden(
          'RENEWAL_NOT_ELIGIBLE',
          'Another student is waiting for this title and no extra copies are available.',
        );
      }

      await repo.extendLoanForRenewal(loan.id);

      return {
        _id: loan.id,
        borrowCode: loan.borrow_code,
        previousDueDate: loan.due_date,
        newDueDate: loan.next_due_date,
        daysLeft: Number(loan.next_days_left),
        renewalCount: 1,
        canRenew: false,
      };
    });
  }

  async findStudentForCheckout(accountId: string) {
    const repo = new LoansRepository(this.pool);
    const student = await repo.getStudentWithMetricsByAccountId(
      accountId,
      false,
    );
    if (!student) {
      throw Errors.notFound(
        'STUDENT_NOT_FOUND',
        `No student account matches ${accountId.trim()}.`,
      );
    }

    const unpaidFines = Number(student.unpaid_fines);
    const remainingLoanSpace = Math.max(
      0,
      student.max_loans_limit - student.active_loans_count,
    );
    const isEligible =
      student.status === 'Active' &&
      student.overdue_loans_count === 0 &&
      unpaidFines === 0 &&
      remainingLoanSpace > 0;

    let statusBanner = `No overdue books · No unpaid fines. You can select up to ${remainingLoanSpace} additional ${remainingLoanSpace === 1 ? 'copy' : 'copies'}.`;
    if (student.status !== 'Active') {
      statusBanner =
        'Account is inactive · Borrowing is suspended until reactivated by an administrator.';
    } else if (student.overdue_loans_count > 0 && unpaidFines > 0) {
      statusBanner = `Borrowing blocked · ${student.overdue_loans_count} overdue ${student.overdue_loans_count === 1 ? 'book' : 'books'} and $${unpaidFines.toFixed(2)} in unpaid fines.`;
    } else if (student.overdue_loans_count > 0) {
      statusBanner = `Borrowing blocked · ${student.overdue_loans_count} overdue ${student.overdue_loans_count === 1 ? 'book' : 'books'} must be returned before checkout.`;
    } else if (unpaidFines > 0) {
      statusBanner = `Borrowing blocked · $${unpaidFines.toFixed(2)} in unpaid fines must be settled before checkout.`;
    } else if (remainingLoanSpace === 0) {
      statusBanner = `Loan limit reached (${student.active_loans_count} / ${student.max_loans_limit}) · Return a book before issuing more copies.`;
    }

    const holds = await repo.listStudentReadyHolds(student.id);

    return {
      student: {
        _id: student.id,
        accountId: student.account_id,
        fullName: student.full_name,
        initials: deriveInitials(student.full_name),
        yearGroup: student.year_group,
      },
      eligibility: {
        isEligible,
        activeLoansCount: student.active_loans_count,
        maxLoansLimit: student.max_loans_limit,
        remainingLoanSpace,
        overdueBooksCount: student.overdue_loans_count,
        unpaidFines,
        statusBanner,
      },
      activeHolds: holds.map((h) => ({
        holdCode: h.hold_code,
        copyCode: h.copy_code,
        bookTitle: h.book_title,
        collectBy: new Date(h.collect_by).toISOString(),
      })),
    };
  }

  async checkCopyForCheckout(copyCode: string, studentAccountId: string) {
    const repo = new LoansRepository(this.pool);
    const student = await repo.getStudentWithMetricsByAccountId(
      studentAccountId,
      false,
    );
    if (!student) {
      throw Errors.notFound(
        'STUDENT_NOT_FOUND',
        `No student account matches ${studentAccountId.trim()}.`,
      );
    }

    const lookup = await repo.getCopyCheckoutLookup(copyCode);
    if (!lookup) {
      throw Errors.notFound(
        'COPY_NOT_FOUND',
        `No physical copy matches ${copyCode.trim()}.`,
      );
    }

    const base = {
      copy: {
        _id: lookup.copy_id,
        copyCode: lookup.copy_code,
        state: lookup.copy_state,
        condition: lookup.copy_condition,
        homeLocation: lookup.copy_home_location,
      },
      book: {
        _id: lookup.book_id,
        title: lookup.book_title,
        author: lookup.book_author,
        coverImageUrl: lookup.book_cover_image_url,
      },
      defaultDueDate: lookup.default_due_date,
    };

    if (lookup.copy_state === 'Available') {
      return {
        ...base,
        canAdd: true,
        availabilityBadge: 'Available',
        associatedHold: null,
        blockingInfo: null,
      };
    }

    if (
      lookup.copy_state === 'Reserved' &&
      lookup.ready_hold_id &&
      lookup.ready_hold_student_id === student.id
    ) {
      const firstName = extractFirstName(student.full_name);
      return {
        ...base,
        canAdd: true,
        availabilityBadge: `Reserved for ${firstName}`,
        associatedHold: {
          _id: lookup.ready_hold_id,
          holdCode: lookup.ready_hold_code!,
          collectBy: new Date(lookup.ready_hold_collect_by!).toISOString(),
        },
        blockingInfo: null,
      };
    }

    if (lookup.copy_state === 'Reserved') {
      const holderName = lookup.ready_hold_student_name;
      const holderAccountId = lookup.ready_hold_student_account_id;
      const holdCode = lookup.ready_hold_code;
      return {
        ...base,
        canAdd: false,
        availabilityBadge: holderName
          ? `Reserved for ${extractFirstName(holderName)}`
          : 'Reserved',
        associatedHold: null,
        blockingInfo: {
          reasonCode: 'RESERVED_FOR_OTHER' as const,
          message:
            holderName && holderAccountId
              ? `${lookup.copy_code} is reserved for ${holderName} (${holderAccountId})${holdCode ? ` under hold ${holdCode}` : ''}. Enter a different copy ID.`
              : `${lookup.copy_code} is currently reserved and cannot be issued. Enter a different copy ID.`,
          currentBorrowerName: holderName ?? null,
          currentBorrowerAccountId: holderAccountId ?? null,
          currentDueDate: null,
        },
      };
    }

    if (lookup.copy_state === 'Borrowed') {
      const borrowerName = lookup.active_loan_borrower_name;
      const borrowerAccountId = lookup.active_loan_borrower_account_id;
      const dueDate = lookup.active_loan_due_date;
      return {
        ...base,
        canAdd: false,
        availabilityBadge: 'Already borrowed',
        associatedHold: null,
        blockingInfo: {
          reasonCode: 'ALREADY_BORROWED' as const,
          message:
            borrowerName && borrowerAccountId && dueDate
              ? `${lookup.copy_code} is already borrowed, not added. ${lookup.book_title} · ${borrowerName} (${borrowerAccountId}), due ${dueDate}. Enter a different copy ID.`
              : `${lookup.copy_code} is already borrowed, not added. Enter a different copy ID.`,
          currentBorrowerName: borrowerName ?? null,
          currentBorrowerAccountId: borrowerAccountId ?? null,
          currentDueDate: dueDate ?? null,
        },
      };
    }

    return {
      ...base,
      canAdd: false,
      availabilityBadge: lookup.copy_state,
      associatedHold: null,
      blockingInfo: {
        reasonCode: 'COPY_UNAVAILABLE' as const,
        message: `${lookup.copy_code} is marked ${lookup.copy_state} and cannot be issued. Enter a different copy ID.`,
        currentBorrowerName: null,
        currentBorrowerAccountId: null,
        currentDueDate: null,
      },
    };
  }

  async issueBooks(params: {
    studentAccountId: string;
    items: Array<{ copyCode: string; dueDate: string }>;
  }) {
    const normalizedItems = params.items.map((item) => ({
      copyCode: item.copyCode.trim(),
      upperCode: item.copyCode.trim().toUpperCase(),
      dueDate: item.dueDate.trim(),
    }));

    const seenCodes = new Set<string>();
    for (const item of normalizedItems) {
      if (seenCodes.has(item.upperCode)) {
        throw Errors.badRequest(
          'DUPLICATE_COPY_IN_BATCH',
          `Duplicate copy code ${item.copyCode} in checkout batch.`,
        );
      }
      seenCodes.add(item.upperCode);

      if (!isValidIsoCalendarDate(item.dueDate)) {
        throw Errors.badRequest(
          'VALIDATION_ERROR',
          `Invalid dueDate ${item.dueDate}. Expected YYYY-MM-DD.`,
        );
      }
    }

    return withTransaction(this.pool, async (client) => {
      const repo = new LoansRepository(client);

      // Deterministic lock ordering: users -> holds (id ASC) -> physical_copies (id ASC) -> loans
      const student = await repo.getStudentWithMetricsByAccountId(
        params.studentAccountId,
        true,
      );
      if (!student) {
        throw Errors.notFound(
          'STUDENT_NOT_FOUND',
          `No student account matches ${params.studentAccountId.trim()}.`,
        );
      }

      if (
        student.status !== 'Active' ||
        student.overdue_loans_count > 0 ||
        Number(student.unpaid_fines) > 0
      ) {
        throw Errors.forbidden(
          'BORROWER_INELIGIBLE',
          'Student has an inactive account, overdue books, or unpaid fines and cannot borrow.',
        );
      }

      if (
        student.active_loans_count + normalizedItems.length >
        student.max_loans_limit
      ) {
        throw Errors.forbidden(
          'LOAN_LIMIT_EXCEEDED',
          `Issuing ${normalizedItems.length} ${normalizedItems.length === 1 ? 'book' : 'books'} would exceed the ${student.max_loans_limit}-book limit (currently borrowing ${student.active_loans_count}).`,
        );
      }

      const todayIso = await repo.getCurrentDateIso();
      for (const item of normalizedItems) {
        if (item.dueDate < todayIso) {
          throw Errors.badRequest(
            'VALIDATION_ERROR',
            `Due date ${item.dueDate} cannot be earlier than today (${todayIso}).`,
          );
        }
      }

      const resolvedCopies = await repo.resolveCopyIdsByCodes(
        normalizedItems.map((i) => i.upperCode),
      );
      const idByUpperCode = new Map(
        resolvedCopies.map((c) => [c.copy_code.toUpperCase(), c.id]),
      );

      for (const item of normalizedItems) {
        if (!idByUpperCode.has(item.upperCode)) {
          throw Errors.notFound(
            'COPY_NOT_FOUND',
            `No physical copy matches ${item.copyCode}.`,
          );
        }
      }

      const sortedCopyIds = [...idByUpperCode.values()].sort(
        (a, b) => Number(a) - Number(b),
      );

      // Lock existing Ready holds on target copies in ascending ID order before locking copies
      await repo.lockReadyHoldsForCopies(sortedCopyIds);

      // Lock physical_copies in ascending ID order
      const lockedCopies =
        await repo.lockCopiesForIssueAscending(sortedCopyIds);
      const copyByUpperCode = new Map(
        lockedCopies.map((c) => [c.copy_code.toUpperCase(), c]),
      );

      // Re-read Ready holds now that physical_copies locks are held
      const activeHolds = await repo.lockReadyHoldsForCopies(sortedCopyIds);
      const holdByCopyId = new Map(activeHolds.map((h) => [h.copy_id, h]));

      for (const item of normalizedItems) {
        const copy = copyByUpperCode.get(item.upperCode);
        if (!copy) {
          throw Errors.notFound(
            'COPY_NOT_FOUND',
            `No physical copy matches ${item.copyCode}.`,
          );
        }

        if (copy.state === 'Available') {
          continue;
        }

        if (copy.state === 'Reserved') {
          const hold = holdByCopyId.get(copy.id);
          if (hold && hold.student_id === student.id) {
            continue;
          }
        }

        throw Errors.conflict(
          'COPY_NOT_AVAILABLE_FOR_STUDENT',
          `Copy ${copy.copy_code} is not available for ${student.full_name} (${student.account_id}).`,
        );
      }

      const borrowEntries: Array<{
        _id: string;
        borrowCode: string;
        copyCode: string;
        book: {
          _id: string;
          title: string;
          author: string;
          coverImageUrl: string | null;
        };
        borrowedAt: string;
        dueDate: string;
      }> = [];

      const fulfilledHolds: Array<{
        holdCode: string;
        copyCode: string;
        message: string;
      }> = [];

      const firstName = extractFirstName(student.full_name);

      try {
        for (const item of normalizedItems) {
          const copy = copyByUpperCode.get(item.upperCode)!;
          const matchingHold = holdByCopyId.get(copy.id);

          await repo.markCopyBorrowed(copy.id);

          if (matchingHold && matchingHold.student_id === student.id) {
            await repo.markHoldFulfilled(matchingHold.id);
            fulfilledHolds.push({
              holdCode: matchingHold.hold_code,
              copyCode: copy.copy_code,
              message: `${copy.copy_code} was reserved for ${firstName}. Collection is confirmed; this copy is no longer held.`,
            });
          }

          const borrowCode = await repo.generateNextBorrowCode();
          const inserted = await repo.insertLoan({
            borrowCode,
            studentId: student.id,
            bookId: copy.book_id,
            copyId: copy.id,
            dueDate: item.dueDate,
          });

          borrowEntries.push({
            _id: inserted.id,
            borrowCode,
            copyCode: copy.copy_code,
            book: {
              _id: copy.book_id,
              title: copy.book_title,
              author: copy.book_author,
              coverImageUrl: copy.book_cover_image_url,
            },
            borrowedAt: inserted.borrowed_at,
            dueDate: inserted.due_date,
          });
        }
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw Errors.conflict(
            'COPY_NOT_AVAILABLE_FOR_STUDENT',
            'One or more copies were concurrently checked out.',
          );
        }
        throw err;
      }

      const loansBefore = student.active_loans_count;
      const loansNow = loansBefore + borrowEntries.length;
      const remainingLoanSpace = Math.max(
        0,
        student.max_loans_limit - loansNow,
      );

      return {
        message: `${borrowEntries.length} ${borrowEntries.length === 1 ? 'book' : 'books'} issued. Checkout confirmed for ${student.full_name} · ${student.account_id}`,
        receipt: {
          issuedAt: new Date().toISOString(),
          borrowEntries,
          fulfilledHolds,
          borrowerSummary: {
            studentId: student.id,
            accountId: student.account_id,
            fullName: student.full_name,
            initials: deriveInitials(student.full_name),
            yearGroup: student.year_group,
            loansBefore,
            loansNow,
            maxLoansLimit: student.max_loans_limit,
            remainingLoanSpace,
          },
        },
      };
    });
  }

  async findActiveLoanByCopy(copyCode: string) {
    const repo = new LoansRepository(this.pool);
    const row = await repo.findActiveLoanByCopyCode(copyCode);
    if (!row) {
      throw Errors.notFound(
        'ACTIVE_LOAN_NOT_FOUND',
        `No active loan found for copy ${copyCode.trim()}.`,
      );
    }

    const daysLeft = Number(row.days_left);
    const activeBefore = Number(row.student_active_loans_count);

    return {
      loan: {
        _id: row.loan_id,
        borrowCode: row.borrow_code,
        borrowedAt: row.borrowed_at,
        dueDate: row.due_date,
        returningToday: row.returning_today,
        isOverdue: daysLeft < 0,
        timingBadge: formatReturnTimingBadge(daysLeft),
      },
      copy: {
        _id: row.copy_id,
        copyCode: row.copy_code,
        currentCondition: row.copy_condition,
        homeLocation: row.copy_home_location,
      },
      book: {
        _id: row.book_id,
        title: row.book_title,
        author: row.book_author,
        coverImageUrl: row.book_cover_image_url,
      },
      borrower: {
        _id: row.student_id,
        accountId: row.student_account_id,
        fullName: row.student_full_name,
        initials: deriveInitials(row.student_full_name),
        yearGroup: row.student_year_group,
        activeLoansBeforeReturn: activeBefore,
        activeLoansAfterReturn: Math.max(0, activeBefore - 1),
        maxLoansLimit: row.student_max_loans_limit,
      },
    };
  }

  async returnBook(
    loanIdentifier: string,
    body: { condition: CopyCondition; conditionNote?: string },
  ) {
    return withTransaction(this.pool, async (client) => {
      const repo = new LoansRepository(client);

      const ids = await repo.findLoanIdentifiersByIdOrCode(loanIdentifier);
      if (!ids) {
        throw Errors.notFound('LOAN_NOT_FOUND', 'Loan record not found.');
      }

      // Deterministic lock ordering: users -> physical_copies -> loans
      const student = await repo.getStudentWithMetricsById(
        ids.student_id,
        true,
      );
      if (!student) {
        throw Errors.notFound('STUDENT_NOT_FOUND', 'Borrower not found.');
      }

      const copy = await repo.lockCopyForReturn(ids.copy_id);
      if (!copy) {
        throw Errors.notFound('COPY_NOT_FOUND', 'Physical copy not found.');
      }

      const loan = await repo.lockLoanByIdForReturn(ids.id);
      if (!loan) {
        throw Errors.notFound('LOAN_NOT_FOUND', 'Loan record not found.');
      }

      if (loan.status !== 'Active') {
        throw Errors.conflict(
          'LOAN_ALREADY_RETURNED',
          'Only an active loan can be checked in. A copy already returned will not be returned again.',
        );
      }

      const newCopyState: 'Available' | 'Damaged' | 'Lost' =
        body.condition === 'Good' ? 'Available' : body.condition;
      const trimmedNote = body.conditionNote?.trim() || null;

      const updated = await repo.completeLoanReturn({
        loanId: loan.id,
        copyId: copy.id,
        condition: body.condition,
        conditionNote: trimmedNote,
        newCopyState,
      });

      const loansBefore = student.active_loans_count;
      const loansAfter = Math.max(0, loansBefore - 1);

      return {
        _id: loan.id,
        borrowCode: loan.borrow_code,
        status: 'Returned' as const,
        borrower: {
          accountId: student.account_id,
          fullName: student.full_name,
          loansBefore,
          loansAfter,
        },
        borrowedAt: loan.borrowed_at,
        dueDate: loan.due_date,
        returnedAt: new Date(updated.returned_at).toISOString(),
        returnCondition: body.condition,
        conditionNote: trimmedNote,
        copy: {
          copyCode: copy.copy_code,
          newState: newCopyState,
          homeLocation: copy.home_location,
        },
      };
    });
  }

  async listStaffLoans(filter: {
    tab: 'active' | 'returned';
    q?: string;
    status: 'all' | 'overdue' | 'due_soon' | 'on_loan';
    sortBy: 'dueDate' | 'borrowedAt' | 'returnedAt';
    sortOrder: 'asc' | 'desc';
    page: number;
    limit: number;
  }) {
    const repo = new LoansRepository(this.pool);
    const { rows, totalItems } = await repo.listStaffLoans(filter);

    return {
      items: rows.map((row) => {
        const daysLeft = Number(row.days_left);
        const isActive = row.status === 'Active';
        const isOverdue = isActive && daysLeft < 0;

        return {
          _id: row.id,
          borrowCode: row.borrow_code,
          status: row.status,
          book: {
            _id: row.book_id,
            title: row.book_title,
            author: row.book_author,
            coverImageUrl: row.book_cover_image_url,
          },
          copy: {
            _id: row.copy_id,
            copyCode: row.copy_code,
          },
          borrower: {
            _id: row.student_id,
            fullName: row.student_full_name,
            accountId: row.student_account_id,
          },
          borrowedAt: row.borrowed_at,
          dueDate: row.due_date,
          returnedAt: row.returned_at
            ? new Date(row.returned_at).toISOString()
            : null,
          returnCondition: row.return_condition,
          isOverdue,
          statusBadge: isActive ? formatActiveLoanBadge(daysLeft) : 'Returned',
        };
      }),
      pagination: buildPagination(totalItems, filter.page, filter.limit),
    };
  }
}
