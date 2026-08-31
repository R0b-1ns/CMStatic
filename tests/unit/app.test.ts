// tests/unit/app.test.ts
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createApp } from '../../src/app';
import { hashPassword } from '../../src/utils/password';
import { ADMIN_SESSION_COOKIE } from '../../src/middleware/adminAuth';
import { CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
import { signSession } from '../../src/utils/jwt';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/netlifyClient')>(
    '../../src/services/netlifyClient'
  );
  return {
    ...actual,
    createSite: vi.fn(),
    deploySite: vi.fn(),
  };
});
import { deploySite } from '../../src/services/netlifyClient';

let root: string;
let passwordHash: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-app-'));
  passwordHash = await hashPassword('correct horse battery staple');
  await fs.mkdir(path.join(root, 'public', 'editor'), { recursive: true });
  await fs.writeFile(path.join(root, 'public', 'editor', 'index.html'), '<html><body>Editor</body></html>', 'utf-8');
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function buildApp() {
  return createApp({
    sessionSecret: 'test-secret',
    adminPasswordHash: passwordHash,
    projectsRoot: path.join(root, 'projects'),
    registryPath: path.join(root, 'projects.json'),
    stagingRoot: path.join(root, 'staging'),
    netlifyApiToken: 'fake-token',
    publicDir: path.join(root, 'public'),
    secureCookies: false,
    resendApiKey: 'fake-resend-key',
    resendFromEmail: 'no-reply@example.com',
    publicBaseUrl: 'http://localhost:3000',
    anthropicApiKey: 'fake-anthropic-key',
  });
}

async function loginAndGetCookie(app: ReturnType<typeof buildApp>): Promise<string> {
  const loginRes = await request(app).post('/api/admin/login').send({ password: 'correct horse battery staple' });
  const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
  return setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';
}

describe('createApp', () => {
  it('rejects an unauthenticated request to a protected admin route', async () => {
    const res = await request(buildApp()).get('/api/admin/projects');
    expect(res.status).toBe(401);
  });

  it('rejects an unauthenticated request to the extract route', async () => {
    const res = await request(buildApp()).post('/api/admin/projects/deadbeefdeadbeefdeadbeefdeadbeef/extract');
    expect(res.status).toBe(401);
  });

  it('allows access to the protected route after logging in', async () => {
    const app = buildApp();
    const loginRes = await request(app).post('/api/admin/login').send({ password: 'correct horse battery staple' });
    const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
    const token = setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';

    const res = await request(app).get('/api/admin/projects').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ projects: [] });
  });

  it('serves static files from the configured public directory', async () => {
    await fs.mkdir(path.join(root, 'public'), { recursive: true });
    await fs.writeFile(path.join(root, 'public', 'hello.txt'), 'hi', 'utf-8');

    const res = await request(buildApp()).get('/hello.txt');
    expect(res.status).toBe(200);
    expect(res.text).toBe('hi');
  });

  it('returns a JSON 404 error shape for an unknown API route, via the centralized error handler', async () => {
    const app = buildApp();
    const loginRes = await request(app).post('/api/admin/login').send({ password: 'correct horse battery staple' });
    const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
    const token = setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';

    const res = await request(app)
      .get('/api/admin/projects/unknown')
      .set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('returns a JSON 404 for a request to a completely unmatched API path, via the catch-all handler', async () => {
    const app = buildApp();
    const token = await loginAndGetCookie(app);

    const res = await request(app)
      .get('/api/totally-made-up-route')
      .set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('routes an unknown-project history request to the history router (not shadowed by the projects router)', async () => {
    const app = buildApp();
    const loginRes = await request(app).post('/api/admin/login').send({ password: 'correct horse battery staple' });
    const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
    const token = setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';

    const res = await request(app)
      .get('/api/admin/projects/unknown/history')
      .set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('routes an unknown-project export request to the export router (not shadowed by the projects router)', async () => {
    const app = buildApp();
    const loginRes = await request(app).post('/api/admin/login').send({ password: 'correct horse battery staple' });
    const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
    const token = setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';

    const res = await request(app)
      .get('/api/admin/projects/unknown/export')
      .set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('serves the editor page for any slug without requiring authentication', async () => {
    const res = await request(buildApp()).get('/edit/le-basilic');
    expect(res.status).toBe(200);
  });

  it('rejects an unauthenticated request to a protected editor API route', async () => {
    const res = await request(buildApp()).get('/api/edit/le-basilic/content');
    expect(res.status).toBe(401);
  });

  it('rejects a client session scoped to a different project (cross-project isolation)', async () => {
    const token = signSession({ slug: 'other-project', email: 'x@y.com' }, 'test-secret', 3600, 'client');
    const res = await request(buildApp())
      .get('/api/edit/le-basilic/content')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(403);
  });

  it('allows a magic-link request without any session (public endpoint)', async () => {
    const res = await request(buildApp()).post('/api/edit/le-basilic/request-link').send({ email: 'x@y.com' });
    expect(res.status).toBe(200);
  });

  // The three tests below are the ones that would have caught the clientAuth
  // mount bug: the guard used to be attached at '/api/edit' (no :slug segment),
  // so req.params.slug was always undefined inside it and every valid session
  // was rejected with a 403. Only a full-stack success path proves the mount.
  describe('with a valid matching client session', () => {
    const projectConfig: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
      authorizedEmails: ['client@lebasilic.fr'],
      netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
      lastPublishedAt: null,
    };

    function clientCookie(): string {
      const token = signSession({ slug: 'le-basilic', email: 'client@lebasilic.fr' }, 'test-secret', 3600, 'client');
      return `${CLIENT_SESSION_COOKIE}=${token}`;
    }

    async function seedProject(): Promise<void> {
      const projectsRoot = path.join(root, 'projects');
      await writeConfig('le-basilic', projectConfig, projectsRoot);
      await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
      const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');
    }

    it('serves GET /api/edit/:slug/content with 200', async () => {
      await seedProject();

      const res = await request(buildApp()).get('/api/edit/le-basilic/content').set('Cookie', clientCookie());

      expect(res.status).toBe(200);
      expect(res.body.content).toEqual({ 'hero.title': { fr: 'Bienvenue' } });
    });

    it('accepts POST /api/edit/:slug/images with 200', async () => {
      await seedProject();
      const imageBuffer = await sharp({
        create: { width: 20, height: 20, channels: 3, background: { r: 255, g: 0, b: 0 } },
      })
        .png()
        .toBuffer();

      const res = await request(buildApp())
        .post('/api/edit/le-basilic/images')
        .set('Cookie', clientCookie())
        .field('key', 'hero.image')
        .attach('image', imageBuffer, 'hero.png');

      expect(res.status).toBe(200);
      expect(res.body.path).toMatch(/^\/assets\/shared\//);
    });

    it('accepts POST /api/edit/:slug/publish with 200', async () => {
      await seedProject();
      vi.mocked(deploySite).mockResolvedValue({
        deployId: 'd1',
        state: 'uploading',
        deployUrl: 'https://x.netlify.app',
      });

      const res = await request(buildApp()).post('/api/edit/le-basilic/publish').set('Cookie', clientCookie());

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.lastPublishedAt).not.toBeNull();
    });

    it('allows a valid matching session to reach the preview route and renders substituted content', async () => {
      await seedProject();

      const res = await request(buildApp())
        .get('/api/edit/le-basilic/preview/fr/index.html')
        .set('Cookie', clientCookie());

      expect(res.status).toBe(200);
      expect(res.text).toContain('Bienvenue');
      expect(res.text).toContain('data-edit="hero.title"');
    });
  });
});
