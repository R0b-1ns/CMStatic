import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createImagesRouter } from '../../src/routes/editor/images.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-images-routes-'));
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use('/api/edit', createImagesRouter({ projectsRoot }));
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

describe('POST /api/edit/:slug/images', () => {
  it('optimizes and saves a shared image, updating content.json', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const imageBuffer = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .attach('image', imageBuffer, 'hero.jpg');

    expect(res.status).toBe(200);
    // Leading slash: paths stored in content.json are ROOT-relative so they
    // resolve from dist/assets/ no matter which language subfolder the page is in.
    expect(res.body.path).toMatch(/^\/assets\/shared\/hero-image-\d+-[0-9a-f]+\.jpe?g$/);

    const savedFile = path.join(getProjectDir('le-basilic', projectsRoot), res.body.path);
    await expect(fs.access(savedFile)).resolves.toBeUndefined();
  });

  it('saves a per-language image under its own language folder when lang is provided', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const imageBuffer = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 0, g: 255, b: 0 } },
    })
      .png()
      .toBuffer();

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .field('lang', 'en')
      .attach('image', imageBuffer, 'hero.png');

    expect(res.status).toBe(200);
    expect(res.body.path).toMatch(/^\/assets\/en\/hero-image-\d+-[0-9a-f]+\.png$/);
  });

  it('gives two same-key uploads distinct filenames even within the same millisecond', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const imageBuffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
    const app = buildApp();

    const first = await request(app)
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .attach('image', imageBuffer, 'hero.png');
    const second = await request(app)
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .attach('image', imageBuffer, 'hero.png');

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.path).not.toBe(first.body.path);
  });

  it('rejects a request with no file', async () => {
    const res = await request(buildApp()).post('/api/edit/le-basilic/images').field('key', 'hero.image');
    expect(res.status).toBe(400);
  });

  it('rejects a request with no key', async () => {
    const imageBuffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
    const res = await request(buildApp()).post('/api/edit/le-basilic/images').attach('image', imageBuffer, 'x.png');
    expect(res.status).toBe(400);
  });

  it('rejects an oversized upload with 400 instead of a generic 500', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const oversizedBuffer = Buffer.alloc(11 * 1024 * 1024, 1);

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .attach('image', oversizedBuffer, 'hero.jpg');

    expect(res.status).toBe(400);
  });

  it('rejects a non-image upload with 400 instead of a raw sharp error', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const textBuffer = Buffer.from('this is not an image');

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .attach('image', textBuffer, 'notes.txt');

    expect(res.status).toBe(400);
  });

  it('rejects non-image bytes sent with a spoofed image/* Content-Type with 400, not 500', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const textBuffer = Buffer.from('this is definitely not a PNG');

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .attach('image', textBuffer, { filename: 'hero.png', contentType: 'image/png' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_IMAGE');
  });

  it('rejects a path-traversal lang value and does not write outside the project assets dir', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const imageBuffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
    const maliciousLang = '../../../evil';

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', 'hero.image')
      .field('lang', maliciousLang)
      .attach('image', imageBuffer, 'hero.png');

    expect(res.status).toBe(400);

    const escapedPath = path.resolve(getProjectDir('le-basilic', projectsRoot), 'assets', maliciousLang);
    await expect(fs.access(escapedPath)).rejects.toThrow();
  });

  it('rejects a key of "__proto__" to guard against prototype pollution', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const imageBuffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
      .png()
      .toBuffer();

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/images')
      .field('key', '__proto__')
      .attach('image', imageBuffer, 'hero.png');

    expect(res.status).toBe(400);
  });
});
