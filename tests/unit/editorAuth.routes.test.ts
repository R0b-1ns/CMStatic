import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createEditorAuthRouter } from '../../src/routes/editor/auth.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/resendClient', () => ({
  sendMagicLinkEmail: vi.fn(),
}));
import { sendMagicLinkEmail } from '../../src/services/resendClient';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-editor-auth-'));
  vi.mocked(sendMagicLinkEmail).mockReset();
  vi.mocked(sendMagicLinkEmail).mockResolvedValue(undefined);
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/edit',
    createEditorAuthRouter({
      projectsRoot,
      resendApiKey: 'fake-key',
      resendFromEmail: 'no-reply@example.com',
      publicBaseUrl: 'http://localhost:3000',
    })
  );
  app.use(errorHandler);
  return app;
}

const config: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: null,
  lastPublishedAt: null,
};

describe('POST /api/edit/:slug/request-link', () => {
  it('sends a magic link email for an authorized email and returns ok', async () => {
    await writeConfig('le-basilic', config, projectsRoot);

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'client@lebasilic.fr' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(1);
    const call = vi.mocked(sendMagicLinkEmail).mock.calls[0][0];
    expect(call.to).toBe('client@lebasilic.fr');
    expect(call.link).toContain('http://localhost:3000/edit/le-basilic/verify?token=');
  });

  it('returns the same ok response for an unauthorized email, without sending an email', async () => {
    await writeConfig('le-basilic', config, projectsRoot);

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'stranger@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('returns the same ok response for an unknown project, without sending an email', async () => {
    const res = await request(buildApp())
      .post('/api/edit/unknown-project/request-link')
      .send({ email: 'client@lebasilic.fr' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('returns the same ok response for a path-traversal slug, never a raw 500', async () => {
    const res = await request(buildApp())
      .post(`/api/edit/${encodeURIComponent('../../etc')}/request-link`)
      .send({ email: 'client@lebasilic.fr' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('rejects a request with no email', async () => {
    const res = await request(buildApp()).post('/api/edit/le-basilic/request-link').send({});
    expect(res.status).toBe(400);
  });

  it('matches emails case-insensitively', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'CLIENT@LEBASILIC.FR' });
    expect(res.status).toBe(200);
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(1);
  });

  it('still returns the same ok response when Resend fails to send, for a valid (slug, email) pair', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    vi.mocked(sendMagicLinkEmail).mockRejectedValueOnce(new Error('Resend is down'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'client@lebasilic.fr' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(1);

    consoleErrorSpy.mockRestore();
  });
});
