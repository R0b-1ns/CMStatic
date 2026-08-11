import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createPublishRouter } from '../../src/routes/editor/publish.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  deploySite: vi.fn(),
}));
import { deploySite } from '../../src/services/netlifyClient';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-publish-routes-'));
  vi.mocked(deploySite).mockReset();
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use('/api/edit', createPublishRouter({ projectsRoot, netlifyApiToken: 'fake-token' }));
  app.use(errorHandler);
  return app;
}

const config: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr'],
  defaultLanguage: 'fr',
  authorizedEmails: [],
  netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
  lastPublishedAt: null,
};

describe('POST /api/edit/:slug/publish', () => {
  it('publishes the site and returns only the client-safe publish summary', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const res = await request(buildApp()).post('/api/edit/le-basilic/publish');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.lastPublishedAt).not.toBeNull();
    expect(res.body.url).toBe('https://le-basilic.netlify.app');
    // The full ProjectConfig must never reach the client: authorizedEmails would
    // expose every other client on the project, and netlify.siteId is internal.
    expect(res.body.authorizedEmails).toBeUndefined();
    expect(res.body.netlify).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('site-1');
  });

  it('surfaces a clear error when the project has no Netlify site', async () => {
    const noSiteConfig = { ...config, netlify: null };
    await writeConfig('le-basilic', noSiteConfig, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });

    const res = await request(buildApp()).post('/api/edit/le-basilic/publish');
    expect(res.status).toBe(409);
  });
});
