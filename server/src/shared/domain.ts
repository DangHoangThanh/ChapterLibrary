export type UserRole = 'student' | 'staff' | 'admin';
export type UserStatus = 'Active' | 'Inactive';
export type BookCategory =
  | 'Fiction'
  | 'Non-fiction'
  | 'Poetry'
  | 'Graphic novels'
  | 'Reference';
export type BookLanguage = 'English' | 'Vietnamese';
export type CopyState =
  | 'Available'
  | 'Borrowed'
  | 'Reserved'
  | 'Damaged'
  | 'Lost';
export type CopyCondition = 'Good' | 'Damaged' | 'Lost';
export type HoldStatus = 'Ready' | 'Fulfilled' | 'Cancelled' | 'Expired';
export type LoanStatus = 'Active' | 'Returned';

export const BUSINESS_CONSTANTS = {
  MAX_LOANS_PER_STUDENT: 5,
  DEFAULT_LOAN_DAYS: 14,
  RENEWAL_EXTRA_DAYS: 7,
  MAX_RENEWALS_PER_LOAN: 1,
} as const;

export interface UserDto {
  _id: string;
  accountId: string;
  fullName: string;
  initials: string;
  role: UserRole;
  status: UserStatus;
  yearGroup: string | null;
  activeLoansCount: number;
  maxLoansLimit: number;
  overdueLoansCount: number;
  unpaidFines: number;
  hasBorrowingHistory: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionUserDto {
  _id: string;
  accountId: string;
  fullName: string;
  initials: string;
  role: UserRole;
  status: UserStatus;
  yearGroup: string | null;
  activeLoansCount: number;
  maxLoansLimit: number;
}

export function deriveInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return 'U';
  }
  return parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
}

export interface PaginationDto {
  totalItems: number;
  currentPage: number;
  totalPages: number;
  limit: number;
}

export function buildPagination(
  totalItems: number,
  currentPage: number,
  limit: number,
): PaginationDto {
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  return {
    totalItems,
    currentPage,
    totalPages,
    limit,
  };
}
