import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function requestLogger(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incomingId = req.header('x-request-id');
  const requestId =
    incomingId && incomingId.length <= 64 ? incomingId : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const entry = {
      level: res.statusCode >= 500 ? 'error' : 'info',
      ts: new Date().toISOString(),
      requestId,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Number(elapsedMs.toFixed(2)),
    };
    console.log(JSON.stringify(entry));
  });

  next();
}
