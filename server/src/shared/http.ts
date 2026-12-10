import type { Response } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { AppError } from './errors.js';

export function sendOk<T>(res: Response, data: T, message?: string): void {
  const body: { success: true; message?: string; data: T } = {
    success: true,
    data,
  };
  if (message !== undefined) {
    body.message = message;
  }
  res.status(200).json(body);
}

export function sendCreated<T>(res: Response, data: T, message?: string): void {
  const body: { success: true; message?: string; data: T } = {
    success: true,
    data,
  };
  if (message !== undefined) {
    body.message = message;
  }
  res.status(201).json(body);
}

export function sendMessage(
  res: Response,
  message: string,
  statusCode = 200,
): void {
  res.status(statusCode).json({
    success: true,
    message,
    data: null,
  });
}

export function formatZodDetails(error: ZodError): Record<string, string> {
  const details: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : 'request';
    if (!details[key]) {
      details[key] = issue.message;
    }
  }
  return details;
}

export function parseWithSchema<S extends ZodTypeAny>(
  schema: S,
  input: unknown,
  errorCode = 'VALIDATION_ERROR',
): z.infer<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const message = firstIssue ? firstIssue.message : 'Invalid request input.';
    throw new AppError(400, errorCode, message, formatZodDetails(parsed.error));
  }
  return parsed.data;
}
