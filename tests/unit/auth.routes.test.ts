// tests/unit/auth.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import { createAdminAuthRouter } from '../../src/routes/admin/auth.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { hashPassword } from '../../src/utils/password';
import { verifySession } from '../../src/utils/jwt';
import { ADMIN_SESSION_COOKIE } from '../../src/middleware/adminAuth';

describe('admin auth routes', () => {
  const secret = 'test-secret';
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword('correct horse battery staple');
  });

  function buildApp(secureCookies = false) {
    const app = express();
    app.use(express.json());
    app.use('/api/admin', createAdminAuthRouter(secret, passwordHash, secureCookies));
    app.use(errorHandler);
    return app;
  }

  it('logs in with the correct password and sets a valid admin session cookie', async () => {
    const res = await request(buildApp())
      .post('/api/admin/login')
      .send({ password: 'correct horse battery staple' });

    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain(ADMIN_SESSION_COOKIE);
    const token = setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';
    expect(verifySession(token, secret, 'admin')).not.toBeNull();
  });

  it('rejects an incorrect password without setting a cookie', async () => {
    const res = await request(buildApp()).post('/api/admin/login').send({ password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rejects a login request with no password', async () => {
    const res = await request(buildApp()).post('/api/admin/login').send({});
    expect(res.status).toBe(400);
  });

  it('logout clears the session cookie', async () => {
    const res = await request(buildApp()).post('/api/admin/logout');
    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain(`${ADMIN_SESSION_COOKIE}=;`);
  });

  it('sets the Secure attribute on the session cookie when secureCookies is true', async () => {
    const res = await request(buildApp(true))
      .post('/api/admin/login')
      .send({ password: 'correct horse battery staple' });

    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(/secure/i.test(setCookie)).toBe(true);
  });
});
