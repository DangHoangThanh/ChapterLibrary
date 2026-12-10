import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env, type AppEnv } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestLogger } from './middleware/requestLogger.js';
import { sendOk } from './shared/http.js';

export interface CreateAppOptions {
  config?: AppEnv;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? env;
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

  app.get('/api/v1/health', (_req, res) => {
    sendOk(res, {
      status: 'ok',
      environment: config.NODE_ENV,
      timestamp: new Date().toISOString(),
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
