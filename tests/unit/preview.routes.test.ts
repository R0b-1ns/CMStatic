// tests/unit/preview.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createPreviewRouter } from '../../src/routes/editor/preview.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-preview-'));
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use('/api/edit', createPreviewRouter({ projectsRoot }));
  app.use(errorHandler);
  return app;
}

const config: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: [],
  netlify: null,
  lastPublishedAt: null,
};

async function seedProject() {
  await writeConfig('le-basilic', config, projectsRoot);
  await writeContent(
    'le-basilic',
    { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' }, 'hero.image': { shared: '/assets/shared/hero.jpg' } },
    projectsRoot
  );
  const projectDir = getProjectDir('le-basilic', projectsRoot);
  const sourceDir = path.join(projectDir, 'source');
  await fs.mkdir(sourceDir, { recursive: true });
  await fs.writeFile(
    path.join(sourceDir, 'index.html'),
    '<html><body><h1 data-edit="hero.title">x</h1><link rel="stylesheet" href="/style.css"></body></html>',
    'utf-8'
  );
  await fs.writeFile(path.join(sourceDir, 'style.css'), 'body { color: red; }', 'utf-8');
  const assetsDir = path.join(projectDir, 'assets', 'shared');
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.writeFile(path.join(assetsDir, 'hero.jpg'), 'fake-image-bytes', 'utf-8');
}

describe('GET /api/edit/:slug/preview/:lang', () => {
  it('renders index.html with substituted content, kept data-edit attributes, and injected editor scripts', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr/index.html');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Bienvenue');
    expect(res.text).toContain('data-edit="hero.title"');
    expect(res.text).toContain('/editor/js/editor-api.js');
    expect(res.text).toContain('/editor/js/inject/editable.js');
    expect(res.text).toContain('/editor/css/inject.css');
    expect(res.text).toContain('__CMSTATIC_SLUG__');
  });

  it('injects the preview base path global so the injected script can rewrite root-relative runtime paths', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr/index.html');
    expect(res.status).toBe(200);
    expect(res.text).toContain('window.__CMSTATIC_PREVIEW_BASE__="/api/edit/le-basilic/preview/fr"');
  });

  it('sets the injected preview base path to the resolved language when the requested one is unconfigured', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/km/index.html');
    expect(res.status).toBe(200);
    expect(res.text).toContain('window.__CMSTATIC_PREVIEW_BASE__="/api/edit/le-basilic/preview/fr"');
  });

  it('serves the same index page when no explicit filename is given', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Bienvenue');
  });

  it('falls back to the project default language for an unconfigured language segment', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/km/index.html');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Bienvenue');
  });

  it('serves a non-html source file (e.g. CSS) directly, unrendered', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr/style.css');
    expect(res.status).toBe(200);
    expect(res.text).toContain('color: red');
  });

  it('serves a client-uploaded asset from the project assets directory', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr/assets/shared/hero.jpg');
    expect(res.status).toBe(200);
    // res.sendFile() correctly sets Content-Type: image/jpeg for a .jpg file (as it
    // must, so the preview iframe's <img> tags actually render); supertest/superagent
    // treats any image/*, audio/*, video/*, or font/* response as binary and buffers
    // it into res.body (a Buffer) rather than populating res.text, so we assert on
    // the buffer's decoded contents instead.
    expect(res.body.toString('utf-8')).toBe('fake-image-bytes');
  });

  it('rejects a path-traversal attempt with 400', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr/..%2f..%2f..%2fetc%2fpasswd');
    expect(res.status).toBe(400);
  });
});
