import { createApp } from './app.js';
import { env } from './config/env.js';

const app = createApp({ config: env });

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
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
