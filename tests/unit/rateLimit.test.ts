import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createMagicLinkRateLimiter } from '../../src/middleware/rateLimit';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.post('/:slug/request-link', createMagicLinkRateLimiter(), (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

describe('createMagicLinkRateLimiter', () => {
  it('allows up to the configured max requests for the same slug+email', async () => {
    const app = buildApp();
    for (let i = 0; i < 3; i++) {
      const res = await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
      expect(res.status).toBe(200);
    }
  });

  it('rejects the request after the max is exceeded, with a clear error', async () => {
    const app = buildApp();
    for (let i = 0; i < 3; i++) {
      await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
    }
    const res = await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('tracks limits independently per slug+email combination', async () => {
    const app = buildApp();
    for (let i = 0; i < 3; i++) {
      await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
    }
    const otherEmail = await request(app).post('/le-basilic/request-link').send({ email: 'other@lebasilic.fr' });
    expect(otherEmail.status).toBe(200);
    const otherSlug = await request(app).post('/other-project/request-link').send({ email: 'client@lebasilic.fr' });
    expect(otherSlug.status).toBe(200);
  });
});
