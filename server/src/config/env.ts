import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const candidateEnvPaths = [
  path.resolve(currentDir, '../..', '.env'),
  path.resolve(currentDir, '../../..', '.env'),
  path.resolve(process.cwd(), '.env'),
];
const envPath = candidateEnvPaths.find((candidate) => fs.existsSync(candidate));
if (envPath) {
  dotenv.config({ path: envPath });
} else {
  dotenv.config();
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  TEST_DATABASE_URL: z.string().optional(),
  SESSION_SECRET: z
    .string()
    .min(24, 'SESSION_SECRET must be at least 24 characters'),
  CLIENT_ORIGINS: z.string().default('http://localhost:5173'),
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(15),
  HOLD_EXPIRY_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
});

export type AppEnv = z.infer<typeof envSchema> & {
  allowedOrigins: string[];
  activeDatabaseUrl: string;
};

export function loadEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  const merged = {
    ...process.env,
    ...overrides,
  };
  const parsed = envSchema.parse(merged);
  const allowedOrigins = parsed.CLIENT_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const activeDatabaseUrl =
    parsed.NODE_ENV === 'test' && parsed.TEST_DATABASE_URL
      ? parsed.TEST_DATABASE_URL
      : parsed.DATABASE_URL;

  return {
    ...parsed,
    allowedOrigins,
    activeDatabaseUrl,
  };
}

export const env = loadEnv();
