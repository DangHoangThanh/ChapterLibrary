import connectPgSimple from 'connect-pg-simple';
import type { RequestHandler } from 'express';
import session from 'express-session';
import type { Pool, PoolClient } from 'pg';
import type { AppEnv } from '../config/env.js';
import type { UserRole } from '../shared/domain.js';

declare module 'express-session' {
  interface SessionData {
    userId: string;
    accountId: string;
    role: UserRole;
  }
}

export const SESSION_COOKIE_NAME = 'connect.sid';
export const SESSION_COOKIE_PATH = '/api/v1';

export function createSessionMiddleware(
  pool: Pool,
  config: AppEnv,
): RequestHandler {
  const PgStore = connectPgSimple(session);

  return session({
    name: SESSION_COOKIE_NAME,
    store: new PgStore({
      pool,
      tableName: 'user_sessions',
      createTableIfMissing: false,
      pruneSessionInterval: config.NODE_ENV === 'test' ? false : 120,
    }),
    secret: config.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.NODE_ENV === 'production',
      path: SESSION_COOKIE_PATH,
      maxAge: 24 * 60 * 60 * 1000,
    },
  });
}

export async function revokeUserSessions(
  db: Pool | PoolClient,
  userId: string,
): Promise<number> {
  const res = await db.query(
    "DELETE FROM user_sessions WHERE sess->>'userId' = $1",
    [String(userId)],
  );
  return res.rowCount ?? 0;
}
