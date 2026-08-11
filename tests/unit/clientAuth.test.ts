import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createClientAuthMiddleware, CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
import { signSession } from '../../src/utils/jwt';

describe('clientAuth middleware', () => {
  const secret = 'test-secret';

  function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.get('/:slug/protected', createClientAuthMiddleware(secret), (_req, res) => {
      res.json({ ok: true });
    });
    return app;
  }

  it('allows a request whose token slug matches the URL slug', async () => {
    const token = signSession({ slug: 'le-basilic', email: 'client@lebasilic.fr' }, secret, 3600, 'client');
    const res = await request(buildApp())
      .get('/le-basilic/protected')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
  });

  it('rejects a request with no cookie', async () => {
    const res = await request(buildApp()).get('/le-basilic/protected');
    expect(res.status).toBe(401);
  });

  it('rejects a token signed for a different project (cross-project isolation)', async () => {
    const token = signSession({ slug: 'other-project', email: 'client@lebasilic.fr' }, secret, 3600, 'client');
    const res = await request(buildApp())
      .get('/le-basilic/protected')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(403);
  });

  it('rejects an admin-type token, not just a client-type one', async () => {
    const token = signSession({ role: 'admin' }, secret, 3600, 'admin');
    const res = await request(buildApp())
      .get('/le-basilic/protected')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });
});
