import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createContentRouter } from '../../src/routes/editor/content.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig, writeContent } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-content-routes-'));
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/edit', createContentRouter({ projectsRoot }));
  app.use(errorHandler);
  return app;
}

const config: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: null,
  lastPublishedAt: null,
};

describe('GET /api/edit/:slug/content', () => {
  it('returns languages, defaultLanguage, and content — but not the rest of config', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);

    const res = await request(buildApp()).get('/api/edit/le-basilic/content');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
      content: { 'hero.title': { fr: 'Bienvenue' } },
    });
    expect(res.body.authorizedEmails).toBeUndefined();
    expect(res.body.netlify).toBeUndefined();
  });
});

describe('PATCH /api/edit/:slug/content', () => {
  it('saves one key/language value without disturbing other keys or languages', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent(
      'le-basilic',
      { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' }, 'hero.subtitle': { fr: 'Sous-titre' } },
      projectsRoot
    );

    const res = await request(buildApp())
      .patch('/api/edit/le-basilic/content')
      .send({ key: 'hero.title', lang: 'fr', value: 'Bienvenue chez nous' });

    expect(res.status).toBe(200);
    const check = await request(buildApp()).get('/api/edit/le-basilic/content');
    expect(check.body.content).toEqual({
      'hero.title': { fr: 'Bienvenue chez nous', en: 'Welcome' },
      'hero.subtitle': { fr: 'Sous-titre' },
    });
  });

  it('creates a new key if it does not already exist', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);

    const res = await request(buildApp())
      .patch('/api/edit/le-basilic/content')
      .send({ key: 'new.key', lang: 'fr', value: 'Nouveau texte' });

    expect(res.status).toBe(200);
    const check = await request(buildApp()).get('/api/edit/le-basilic/content');
    expect(check.body.content).toEqual({ 'new.key': { fr: 'Nouveau texte' } });
  });

  it('rejects a request missing key, lang, or value', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);
    const res = await request(buildApp()).patch('/api/edit/le-basilic/content').send({ key: 'hero.title' });
    expect(res.status).toBe(400);
  });

  it('rejects a key of "__proto__" to guard against prototype pollution', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);

    const res = await request(buildApp())
      .patch('/api/edit/le-basilic/content')
      .send({ key: '__proto__', lang: 'fr', value: 'polluted' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_KEY');
  });

  it('rejects a lang that is not declared in the project config', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', {}, projectsRoot);

    const res = await request(buildApp())
      .patch('/api/edit/le-basilic/content')
      .send({ key: 'hero.title', lang: 'de', value: 'Willkommen' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_LANG');

    const check = await request(buildApp()).get('/api/edit/le-basilic/content');
    expect(check.body.content).toEqual({});
  });
});
