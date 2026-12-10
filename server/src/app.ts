import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import { createDbPool } from './config/db.js';
import { env, type AppEnv } from './config/env.js';
import { createRequireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createLoginRateLimiter } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import { createSessionMiddleware } from './middleware/session.js';
import { createAdminUsersRouter } from './modules/admin/admin.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createBooksRouter } from './modules/books/books.routes.js';
import { createCopiesRouters } from './modules/copies/copies.routes.js';
import { createHoldsRouters } from './modules/holds/holds.routes.js';
import { createLoansRouters } from './modules/loans/loans.routes.js';
import { sendOk } from './shared/http.js';

export interface CreateAppOptions {
  config?: AppEnv;
  pool?: Pool;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? env;
  const pool = options.pool ?? createDbPool(config.activeDatabaseUrl);
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin(requestOrigin, callback) {
        if (!requestOrigin || config.allowedOrigins.includes(requestOrigin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  app.use(requestLogger);
  app.use(express.json({ limit: '256kb' }));
  app.use(createSessionMiddleware(pool, config));

  const requireAuth = createRequireAuth(pool);
  const loginRateLimiter = createLoginRateLimiter(config);

  app.get('/api/v1/health', (_req, res) => {
    sendOk(res, {
      status: 'ok',
      environment: config.NODE_ENV,
      timestamp: new Date().toISOString(),
    });
  });

  app.use(
    '/api/v1/auth',
    createAuthRouter({
      pool,
      requireAuth,
      loginRateLimiter,
    }),
  );

  app.use(
    '/api/v1/admin/users',
    createAdminUsersRouter({
      pool,
      requireAuth,
    }),
  );

  const { bookCopiesRouter, copiesRouter } = createCopiesRouters({
    pool,
    requireAuth,
  });

  app.use(
    '/api/v1/books',
    createBooksRouter({
      pool,
      requireAuth,
    }),
  );
  app.use('/api/v1/books', bookCopiesRouter);
  app.use('/api/v1/copies', copiesRouter);

  const { holdsRouter, staffHoldsRouter } = createHoldsRouters({
    pool,
    requireAuth,
  });
  app.use('/api/v1/holds', holdsRouter);
  app.use('/api/v1/staff/holds', staffHoldsRouter);

  const { meRouter, loansRouter, staffLoansRouter } = createLoansRouters({
    pool,
    requireAuth,
  });
  app.use('/api/v1/me', meRouter);
  app.use('/api/v1/loans', loansRouter);
  app.use('/api/v1/staff', staffLoansRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
