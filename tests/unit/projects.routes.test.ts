// tests/unit/projects.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { createProjectsRouter } from '../../src/routes/admin/projects.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';
import { CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
import { verifySession } from '../../src/utils/jwt';

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
  deploySite: vi.fn(),
}));
import { createSite, deploySite } from '../../src/services/netlifyClient';

vi.mock('../../src/services/anthropicClient', () => ({
  extractTags: vi.fn(),
}));
import { extractTags } from '../../src/services/anthropicClient';

let projectsRoot: string;
let registryPath: string;
let stagingRoot: string;
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-admin-projects-'));
  projectsRoot = path.join(root, 'projects');
  await fs.mkdir(projectsRoot, { recursive: true });
  registryPath = path.join(root, 'projects.json');
  stagingRoot = path.join(root, 'staging');
  await fs.mkdir(stagingRoot, { recursive: true });
  vi.mocked(createSite).mockReset();
  vi.mocked(deploySite).mockReset();
  vi.mocked(deploySite).mockResolvedValue({
    deployId: 'deploy-1',
    state: 'uploading',
    deployUrl: 'https://le-basilic.netlify.app',
  });
  vi.mocked(extractTags).mockReset();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function buildApp(anthropicApiKey = 'fake-anthropic-key') {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/admin/projects',
    createProjectsRouter({
      projectsRoot,
      registryPath,
      stagingRoot,
      netlifyApiToken: 'fake-token',
      sessionSecret: 'test-secret',
      secureCookies: false,
      anthropicApiKey,
    })
  );
  app.use(errorHandler);
  return app;
}

describe('GET /api/admin/projects', () => {
  it('lists the (empty) registry', async () => {
    const res = await request(buildApp()).get('/api/admin/projects');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ projects: [] });
  });
});

describe('POST /api/admin/projects/scan', () => {
  it('extracts and scans an uploaded zip', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1 data-edit="hero.title">Bienvenue</h1>'));

    const res = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    expect(res.status).toBe(200);
    expect(res.body.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(res.body.stagingId).toBeTruthy();
  });

  it('rejects a request with no file', async () => {
    const res = await request(buildApp()).post('/api/admin/projects/scan').field('defaultLanguage', 'fr');
    expect(res.status).toBe(400);
  });
});

describe('POST /api/admin/projects/:stagingId/extract', () => {
  it('tags the staged HTML, overwrites it, and returns the re-scanned keys plus a per-file report', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1>Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Bienvenue</h1>');

    const res = await request(buildApp())
      .post(`/api/admin/projects/${scanRes.body.stagingId}/extract`)
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(res.body.files).toEqual([{ file: 'index.html', status: 'ok' }]);
  });

  it('returns a per-file error and keeps the original content when the AI response changes the text', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1>Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Welcome</h1>');

    const res = await request(buildApp())
      .post(`/api/admin/projects/${scanRes.body.stagingId}/extract`)
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.files[0].status).toBe('error');
    expect(res.body.textKeys).toEqual([]); // original untagged file, so still nothing detected
  });

  it('returns 503 when ANTHROPIC_API_KEY is not configured', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1>Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    const res = await request(buildApp('')) // empty apiKey = not configured
      .post(`/api/admin/projects/${scanRes.body.stagingId}/extract`)
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_NOT_CONFIGURED');
    expect(vi.mocked(extractTags)).not.toHaveBeenCalled();
  });

  it('rejects an invalid stagingId', async () => {
    const res = await request(buildApp())
      .post('/api/admin/projects/not-a-valid-hex-id/extract')
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(400);
  });
});

describe('POST /api/admin/projects', () => {
  it('creates a project from a scanned staging directory', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1 data-edit="hero.title">Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    vi.mocked(createSite).mockResolvedValue({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });

    const res = await request(buildApp())
      .post('/api/admin/projects')
      .send({
        stagingId: scanRes.body.stagingId,
        name: 'Le Basilic',
        languages: ['fr'],
        defaultLanguage: 'fr',
        authorizedEmails: ['client@lebasilic.fr'],
        content: scanRes.body.content,
      });

    expect(res.status).toBe(201);
    expect(res.body.slug).toBe('le-basilic');
  });

  it('rejects a request missing required fields', async () => {
    const res = await request(buildApp()).post('/api/admin/projects').send({ name: 'Incomplete' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/admin/projects/:slug', () => {
  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).get('/api/admin/projects/unknown');
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/admin/projects/:slug', () => {
  it('rejects a languages field that is not an array of strings', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: null,
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);

    const res = await request(buildApp()).patch('/api/admin/projects/le-basilic').send({ languages: 'fr' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_LANGUAGES');
  });
});

describe('DELETE /api/admin/projects/:slug', () => {
  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).delete('/api/admin/projects/unknown');
    expect(res.status).toBe(404);
  });
});

describe('POST /api/admin/projects/:slug/publish', () => {
  it('publishes the project and returns the full config', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: ['client@lebasilic.fr'],
      netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const sourceDir = path.join(projectsRoot, 'le-basilic', 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const res = await request(buildApp()).post('/api/admin/projects/le-basilic/publish');

    expect(res.status).toBe(200);
    expect(res.body.lastPublishedAt).not.toBeNull();
    // Unlike the client-facing publish route, the admin sees the full config.
    expect(res.body.authorizedEmails).toEqual(['client@lebasilic.fr']);
    expect(res.body.netlify.siteId).toBe('site-1');
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).post('/api/admin/projects/unknown/publish');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/admin/projects/:slug/edit-session', () => {
  it('sets a client session cookie for the project and redirects to the editor', async () => {
    const config: ProjectConfig = {
      name: 'Le Basilic',
      slug: 'le-basilic',
      createdAt: '2026-06-01T10:00:00.000Z',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      netlify: null,
      lastPublishedAt: null,
    };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/edit-session');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/le-basilic');
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    const sessionToken = setCookie.match(new RegExp(`${CLIENT_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';
    const session = verifySession<{ slug: string; email: string }>(sessionToken, 'test-secret', 'client');
    // toMatchObject (not toEqual): signSession/verifySession also embed iat/exp/type
    // claims, so an exact-shape match would fail on those extra fields.
    expect(session).toMatchObject({ slug: 'le-basilic', email: 'admin' });
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).get('/api/admin/projects/unknown/edit-session');
    expect(res.status).toBe(404);
  });
});
