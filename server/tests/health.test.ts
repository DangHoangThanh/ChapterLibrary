import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';

const testConfig = loadEnv({
  NODE_ENV: 'test',
  DATABASE_URL:
    'postgres://chapter:chapter_test_password@localhost:5433/chapter_library_test',
  SESSION_SECRET: 'test-session-secret-with-at-least-24-chars',
  CLIENT_ORIGINS: 'http://localhost:5173',
});

describe('Server foundation and HTTP middleware', () => {
  const app = createApp({ config: testConfig });

  it('returns 200 standard envelope, security headers, and request ID on GET /api/v1/health', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:5173');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['access-control-allow-origin']).toBe(
      'http://localhost:5173',
    );
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('does not allow credentials for untrusted CORS origins', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://evil.example.com');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns standardized 404 envelope for unknown endpoints', async () => {
    const res = await request(app).get('/api/v1/unknown-route');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /api/v1/unknown-route not found.',
      },
    });
  });

  it('returns standardized 400 INVALID_JSON on malformed JSON payload', async () => {
    const res = await request(app)
      .post('/api/v1/unknown-route')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.',
      },
    });
  });
});
