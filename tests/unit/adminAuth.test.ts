import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createAdminAuthMiddleware, ADMIN_SESSION_COOKIE } from '../../src/middleware/adminAuth';
import { signSession } from '../../src/utils/jwt';

describe('adminAuth middleware', () => {
  const secret = 'test-secret';

  function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.get('/protected', createAdminAuthMiddleware(secret), (_req, res) => {
      res.json({ ok: true });
    });
    return app;
  }

  it('allows a request with a valid admin session cookie', async () => {
    const token = signSession({ role: 'admin' }, secret, 3600, 'admin');
    const res = await request(buildApp()).get('/protected').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('rejects a request with no cookie', async () => {
    const res = await request(buildApp()).get('/protected');
    expect(res.status).toBe(401);
  });

  it('rejects a request carrying a client-type token, not an admin one', async () => {
    const token = signSession({ slug: 'le-basilic', email: 'x@y.com' }, secret, 3600, 'client');
    const res = await request(buildApp()).get('/protected').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with the wrong secret', async () => {
    const token = signSession({ role: 'admin' }, 'other-secret', 3600, 'admin');
    const res = await request(buildApp()).get('/protected').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });
});
