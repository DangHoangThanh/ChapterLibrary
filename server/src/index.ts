import { createApp } from './app.js';
import { createDbPool } from './config/db.js';
import { env } from './config/env.js';

const pool = createDbPool(env.activeDatabaseUrl);
const app = createApp({ config: env, pool });

const server = app.listen(env.PORT, () => {
  console.log(
    JSON.stringify({
      level: 'info',
      ts: new Date().toISOString(),
      message: `ChapterLibrary server listening on port ${env.PORT}`,
      environment: env.NODE_ENV,
    }),
  );
});

const shutdown = (signal: string) => {
  console.log(
    JSON.stringify({
      level: 'info',
      ts: new Date().toISOString(),
      message: `Received ${signal}, shutting down HTTP server`,
    }),
  );
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
