// tests/unit/export.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { createExportRouter } from '../../src/routes/admin/export.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

// supertest's Test constructor unconditionally calls `.buffer()`, which pins
// `_buffer = true` before superagent picks a body parser. That short-circuits
// superagent's mime-based parser selection into its "text" parser for any
// content-type outside its hardcoded binary whitelist (audio/font/image/video/gz) —
// `application/zip` isn't on that list, so `res.body` would otherwise stay `{}`
// instead of the actual zip bytes. Registering an explicit buffering parser for
// this request restores the raw Buffer in `res.body`.
function bufferParser(res: any, callback: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-export-routes-'));
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use('/api/admin/projects', createExportRouter({ projectsRoot }));
  app.use(errorHandler);
  return app;
}

describe('GET /api/admin/projects/:slug/export', () => {
  it('returns a zip of the final generated site', async () => {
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
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    const res = await request(buildApp())
      .get('/api/admin/projects/le-basilic/export')
      .buffer()
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    expect(res.headers['content-disposition']).toContain('le-basilic.zip');

    const zip = new AdmZip(res.body);
    expect(zip.readAsText('index.html')).toContain('Bienvenue');
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).get('/api/admin/projects/unknown/export');
    expect(res.status).toBe(404);
  });
});
