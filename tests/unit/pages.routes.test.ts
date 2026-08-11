// tests/unit/pages.routes.test.ts
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createPagesRouter } from '../../src/routes/pages.routes';
import { writeConfig } from '../../src/services/projectStore';
import { createToken } from '../../src/services/magicLinkStore';
import { verifySession } from '../../src/utils/jwt';
import { CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
import type { ProjectConfig } from '../../src/types/project';

let projectsRoot: string;
let publicDir: string;

beforeEach(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-pages-'));
  projectsRoot = path.join(root, 'projects');
  await fs.mkdir(projectsRoot, { recursive: true });
  publicDir = path.join(root, 'public');
  await fs.mkdir(path.join(publicDir, 'editor'), { recursive: true });
  await fs.writeFile(path.join(publicDir, 'editor', 'index.html'), '<html><body>Editor</body></html>', 'utf-8');
});

afterEach(async () => {
  await fs.rm(path.dirname(projectsRoot), { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.use(
    createPagesRouter({
      projectsRoot,
      sessionSecret: 'test-secret',
      secureCookies: false,
      publicDir,
    })
  );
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

describe('GET /edit/:slug/verify', () => {
  it('sets a valid client session cookie and redirects to the editor page for a valid token', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    const token = createToken('le-basilic', 'client@lebasilic.fr');

    const res = await request(buildApp()).get(`/edit/le-basilic/verify?token=${token}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/le-basilic');
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    const sessionToken = setCookie.match(new RegExp(`${CLIENT_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';
    const session = verifySession<{ slug: string; email: string }>(sessionToken, 'test-secret', 'client');
    // toMatchObject (not toEqual): signSession/verifySession also embed iat/exp/type
    // claims (see jwt.test.ts), so an exact-shape match would fail on those extra fields.
    expect(session).toMatchObject({ slug: 'le-basilic', email: 'client@lebasilic.fr' });
  });

  it('redirects with a linkError flag for an unknown token, without setting a cookie', async () => {
    await writeConfig('le-basilic', config, projectsRoot);

    const res = await request(buildApp()).get('/edit/le-basilic/verify?token=unknown-token');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/le-basilic?linkError=1');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('redirects with a linkError flag when the token was issued for a different slug', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    const token = createToken('other-project', 'client@lebasilic.fr');

    const res = await request(buildApp()).get(`/edit/le-basilic/verify?token=${token}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/le-basilic?linkError=1');
  });

  it('redirects with a linkError flag when the project no longer exists', async () => {
    // No writeConfig: the project directory was deleted after the link was sent.
    const token = createToken('deleted-project', 'client@lebasilic.fr');

    const res = await request(buildApp()).get(`/edit/deleted-project/verify?token=${token}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/deleted-project?linkError=1');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('redirects with a linkError flag (never a raw JSON error) when reading the config fails', async () => {
    const projectDir = path.join(projectsRoot, 'le-basilic');
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, 'config.json'), '{ this is not valid json', 'utf-8');
    const token = createToken('le-basilic', 'client@lebasilic.fr');

    const res = await request(buildApp()).get(`/edit/le-basilic/verify?token=${token}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/le-basilic?linkError=1');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('redirects with a linkError flag when the email is no longer authorized', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    const token = createToken('le-basilic', 'removed@lebasilic.fr');

    const res = await request(buildApp()).get(`/edit/le-basilic/verify?token=${token}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/edit/le-basilic?linkError=1');
  });
});

describe('GET /edit/:slug', () => {
  it('serves the editor page HTML regardless of the slug value', async () => {
    const res = await request(buildApp()).get('/edit/le-basilic');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Editor');
  });
});
