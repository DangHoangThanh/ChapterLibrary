import rateLimit, { type RateLimitRequestHandler } from 'express-rate-limit';
import type { AppEnv } from '../config/env.js';

export function createLoginRateLimiter(config: AppEnv): RateLimitRequestHandler {
  return rateLimit({
    windowMs: config.LOGIN_RATE_LIMIT_WINDOW_MS,
    limit: config.LOGIN_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(_req, res) {
      res.status(429).json({
        success: false,
        error: {
          code: 'TOO_MANY_ATTEMPTS',
          message:
            'Too many sign-in attempts. Please wait before trying again.',
        },
      });
    },
  });
}
