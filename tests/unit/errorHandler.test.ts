// tests/unit/errorHandler.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { errorHandler, asyncHandler, HttpError } from '../../src/middleware/errorHandler';
import { NetlifyApiError } from '../../src/services/netlifyClient';
import { ResendApiError } from '../../src/services/resendClient';

function buildApp(thrower: () => void) {
  const app = express();
  app.get(
    '/boom',
    asyncHandler(async () => {
      thrower();
    })
  );
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('maps HttpError to its status/code/message', async () => {
    const app = buildApp(() => {
      throw new HttpError(404, 'NOT_FOUND', 'Projet introuvable');
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Projet introuvable' } });
  });

  it('maps NetlifyApiError to a 502 with a NETLIFY_ERROR code, regardless of the upstream status', async () => {
    const app = buildApp(() => {
      throw new NetlifyApiError('Netlify createSite failed (401): bad token', 401);
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('NETLIFY_ERROR');
  });

  it('maps ResendApiError to a 502 with a RESEND_ERROR code', async () => {
    const app = buildApp(() => {
      throw new ResendApiError('Échec envoi');
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('RESEND_ERROR');
  });

  it('maps a framework error carrying a 4xx .status (e.g. body-parser/multer) to that status with a BAD_REQUEST code', async () => {
    const app = buildApp(() => {
      throw Object.assign(new Error('Payload too large'), { status: 413 });
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('maps an unknown error to a generic 500', async () => {
    const app = buildApp(() => {
      throw new Error('boom');
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });
});
