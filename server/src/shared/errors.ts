export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const Errors = {
  badRequest: (
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) => new AppError(400, code, message, details),

  validation: (message: string, details?: Record<string, unknown>) =>
    new AppError(400, 'VALIDATION_ERROR', message, details),

  unauthorized: (code = 'UNAUTHORIZED', message = 'Authentication required.') =>
    new AppError(401, code, message),

  forbidden: (code = 'FORBIDDEN_ACCESS', message = 'Access denied for this role.') =>
    new AppError(403, code, message),

  notFound: (code: string, message: string) =>
    new AppError(404, code, message),

  conflict: (
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) => new AppError(409, code, message, details),

  tooManyRequests: (code: string, message: string) =>
    new AppError(429, code, message),
};
