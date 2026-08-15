// tests/unit/history.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHistoryRouter } from '../../src/routes/admin/history.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import { snapshotContent, parseSnapshotTimestamp } from '../../src/services/historyService';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  deploySite: vi.fn(),
}));
import { deploySite } from '../../src/services/netlifyClient';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-history-routes-'));
  vi.mocked(deploySite).mockReset();
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/projects', createHistoryRouter({ projectsRoot, netlifyApiToken: 'fake-token' }));
  app.use(errorHandler);
  return app;
}

const baseConfig: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr'],
  defaultLanguage: 'fr',
  authorizedEmails: [],
  netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
  lastPublishedAt: null,
};

describe('GET /api/admin/projects/:slug/history', () => {
  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).get('/api/admin/projects/unknown/history');
    expect(res.status).toBe(404);
  });

  it('lists snapshots for a known project with a parsed timestamp and 1-based position', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const filename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/history');
    expect(res.status).toBe(200);
    expect(res.body.history).toEqual([{ filename, timestamp: parseSnapshotTimestamp(filename), position: 1 }]);
  });

  it('orders multiple snapshots newest-first with sequential 1-based positions', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const historyDir = path.join(projectDir, 'history');
    await fs.mkdir(historyDir, { recursive: true });
    // Write distinct, explicit timestamps directly rather than calling
    // snapshotContent() twice back-to-back, which can collide on the same
    // millisecond and make ordering depend on the random filename suffix
    // instead of the timestamp.
    const olderFilename = '2026-01-01T00-00-00-000Z-aaaa.json';
    const newerFilename = '2026-06-15T12-30-00-000Z-bbbb.json';
    await fs.writeFile(path.join(historyDir, olderFilename), JSON.stringify({ 'hero.title': { fr: 'Ancien' } }), 'utf-8');
    await fs.writeFile(path.join(historyDir, newerFilename), JSON.stringify({ 'hero.title': { fr: 'Plus récent' } }), 'utf-8');

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/history');
    expect(res.status).toBe(200);
    expect(res.body.history).toEqual([
      { filename: newerFilename, timestamp: parseSnapshotTimestamp(newerFilename), position: 1 },
      { filename: olderFilename, timestamp: parseSnapshotTimestamp(olderFilename), position: 2 },
    ]);
  });

  it('skips a malformed history filename instead of failing the whole list', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const filename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });
    await fs.writeFile(path.join(projectDir, 'history', 'not-a-snapshot.json'), '{}', 'utf-8');

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/history');
    expect(res.status).toBe(200);
    expect(res.body.history).toEqual([{ filename, timestamp: parseSnapshotTimestamp(filename), position: 1 }]);
  });
});

describe('POST /api/admin/projects/:slug/history/:filename/rollback', () => {
  it('restores the snapshot and redeploys', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Actuel' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');
    const filename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const res = await request(buildApp()).post(`/api/admin/projects/le-basilic/history/${filename}/rollback`);
    expect(res.status).toBe(200);
    expect(res.body.lastPublishedAt).not.toBeNull();
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).post('/api/admin/projects/unknown/history/x.json/rollback');
    expect(res.status).toBe(404);
  });
});
