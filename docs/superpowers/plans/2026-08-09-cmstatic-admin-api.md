# CMStatic — Plan 3a/6 : API Admin (backend)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and unit-test the admin HTTP API: env loading, error handling, admin session auth (JWT cookie), login/logout, project creation (upload zip → scan → review → commit → Netlify site creation), project listing/detail/update/delete, publish-history listing/rollback, and site export — all behind admin auth. No admin UI yet (Plan 3b, separate) — this plan's deliverable is a tested Express app assembled by a `createApp()` factory that Plan 3b's static pages will call into, and that Plan 5 (Docker) will boot via `src/server.ts`.

**Architecture:** Thin Express routers (`src/routes/admin/*.routes.ts`) that parse HTTP input, call an orchestration service (`src/services/adminProjectService.ts`) that composes Plan 1's filesystem/HTML primitives (`projectStore`, `projectRegistry`, `scanner`, `siteGenerator`, `historyService`) and Plan 2's external clients (`netlifyClient`, `zipService`) and utilities (`password`, `jwt`), and return JSON. Every router is a factory function taking its dependencies (roots, secrets, tokens) as explicit parameters — continuing Plan 1/2's discipline — so tests mount a router against temp directories and mocked external calls, never real ones. `src/app.ts` assembles the full Express app as a pure factory (no `listen()`), so it's testable end-to-end with `supertest`; `src/server.ts` stays a thin, untested bootstrap script that loads env and calls `app.listen()`.

**Tech Stack:** Express 4, `cookie-parser` (new dependency this plan), `multer` (already installed, memory storage for zip uploads), `adm-zip` (already installed, now also used to *extract* uploads), Vitest + `supertest` for HTTP-level tests.

## Global Constraints

- No database — same JSON-file model as Plan 1 (`projects/<slug>/`, root `projects.json`), plus a new `.staging/<id>/` scratch directory for in-progress project uploads (cleared on successful creation; an abandoned staging dir is an accepted gap, same posture as Plan 2's magic-link store — single admin, low volume).
- Every router/middleware is a factory function taking its secrets/roots as explicit parameters (`sessionSecret`, `adminPasswordHash`, `projectsRoot`, `registryPath`, `stagingRoot`, `netlifyApiToken`) — no route or middleware reads `process.env` directly. Only `src/config/env.ts` (this plan) and `src/server.ts` (this plan, untested bootstrap) read `process.env`.
- Admin session: JWT cookie named `cmstatic_admin_session`, signed with `signSession(..., 'admin')` / verified with `verifySession(..., 'admin')` from Plan 2 — a client-type token (Plan 4) must never be accepted here, and this plan's tests must prove that.
- New-project creation is two HTTP calls, matching the design spec's "scan → review → validate" flow: `POST /api/admin/projects/scan` (upload a zip, extract to a staging directory, scan `data-edit*`, return the preview — no persistence) then `POST /api/admin/projects` (commit: move the staged source into `projects/<slug>/`, write `config.json`/`content.json`, create the Netlify site, update the registry).
- Moving staged files into `projects/` uses `fs.cp` + `fs.rm` (copy-then-delete), never bare `fs.rename` — the staging root and the projects volume may be on different filesystems/mounts in the eventual Docker deployment (Plan 5), where `fs.rename` would fail with `EXDEV`.
- Deleting a project removes its local data and registry entry only — the associated Netlify site is NOT deleted automatically (no reliable, safe Netlify API contract for that within this project's scope; the freelancer deletes it manually via the Netlify dashboard if desired). This is a deliberate scope decision, not an oversight.
- External API errors (Netlify) must reach the client as the JSON shape `{ error: { code, message } }` with an appropriate HTTP status — centralized in `src/middleware/errorHandler.ts`, never a raw stack trace or an unhandled rejection crashing the process.
- This plan's error messages are admin-facing (technical detail is fine — e.g. "Netlify createSite failed (401): Invalid access token"); the zero-jargon client-facing rule from the design spec applies to Plan 4's editor UI, not here.

---

### Task 1: Environment loading (`src/config/env.ts`)

**Files:**
- Create: `src/config/env.ts`
- Test: `tests/unit/env.test.ts`

**Interfaces:**
- Produces: `AppEnv { sessionSecret: string; adminPasswordHash: string; netlifyApiToken: string; resendApiKey: string; resendFromEmail: string; port: number }`, `loadEnv(source?: NodeJS.ProcessEnv): AppEnv` — consumed by `src/server.ts` (Task 13) to configure everything else in this plan.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/env.test.ts
import { describe, it, expect } from 'vitest';
import { loadEnv } from '../../src/config/env';

const validEnv = {
  SESSION_SECRET: 'secret',
  ADMIN_PASSWORD_HASH: '$2b$12$hash',
  NETLIFY_API_TOKEN: 'nf-token',
  RESEND_API_KEY: 'rs-key',
  RESEND_FROM_EMAIL: 'no-reply@example.com',
  PORT: '4000',
};

describe('loadEnv', () => {
  it('returns a fully parsed config when every required var is present', () => {
    expect(loadEnv(validEnv)).toEqual({
      sessionSecret: 'secret',
      adminPasswordHash: '$2b$12$hash',
      netlifyApiToken: 'nf-token',
      resendApiKey: 'rs-key',
      resendFromEmail: 'no-reply@example.com',
      port: 4000,
    });
  });

  it('defaults PORT to 3000 when not set', () => {
    const { PORT, ...rest } = validEnv;
    expect(loadEnv(rest).port).toBe(3000);
  });

  it('throws a clear error listing every missing required variable', () => {
    expect(() => loadEnv({ SESSION_SECRET: 'secret' })).toThrow(/ADMIN_PASSWORD_HASH/);
  });

  it('throws when PORT is not a valid number', () => {
    expect(() => loadEnv({ ...validEnv, PORT: 'not-a-number' })).toThrow(/PORT/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/env.test.ts`
Expected: FAIL — `Cannot find module '../../src/config/env'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/config/env.ts
export interface AppEnv {
  sessionSecret: string;
  adminPasswordHash: string;
  netlifyApiToken: string;
  resendApiKey: string;
  resendFromEmail: string;
  port: number;
}

const REQUIRED_VARS = [
  'SESSION_SECRET',
  'ADMIN_PASSWORD_HASH',
  'NETLIFY_API_TOKEN',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
] as const;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const missing = REQUIRED_VARS.filter((key) => !source[key]);
  if (missing.length > 0) {
    throw new Error(`Variables d'environnement manquantes : ${missing.join(', ')}`);
  }

  const port = source.PORT ? Number(source.PORT) : 3000;
  if (Number.isNaN(port)) {
    throw new Error(`PORT invalide : ${source.PORT}`);
  }

  return {
    sessionSecret: source.SESSION_SECRET!,
    adminPasswordHash: source.ADMIN_PASSWORD_HASH!,
    netlifyApiToken: source.NETLIFY_API_TOKEN!,
    resendApiKey: source.RESEND_API_KEY!,
    resendFromEmail: source.RESEND_FROM_EMAIL!,
    port,
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/env.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/config/env.ts tests/unit/env.test.ts
git commit -m "feat: add environment variable loading and validation"
```

---

### Task 2: Error handling middleware (`src/middleware/errorHandler.ts`)

**Files:**
- Create: `src/middleware/errorHandler.ts`
- Test: `tests/unit/errorHandler.test.ts`

**Interfaces:**
- Consumes: `NetlifyApiError` from `src/services/netlifyClient` (Plan 2), `ResendApiError` from `src/services/resendClient` (Plan 2).
- Produces: `HttpError` (Error subclass with `status: number; code: string`), `asyncHandler(fn): RequestHandler` (wraps an async Express handler so a rejected promise reaches `next(err)`), `errorHandler(err, req, res, next): void` (Express 4-arg error middleware) — consumed by every router in this plan and mounted last in `src/app.ts` (Task 12).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/errorHandler.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { errorHandler, asyncHandler, HttpError } from '../../src/middleware/errorHandler';
import { NetlifyApiError } from '../../src/services/netlifyClient';
import { ResendApiError } from '../../src/services/resendClient';

function buildApp(thrower: () => void) {
  const app = express();
  app.get(
    '/boom',
    asyncHandler(async () => {
      thrower();
    })
  );
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('maps HttpError to its status/code/message', async () => {
    const app = buildApp(() => {
      throw new HttpError(404, 'NOT_FOUND', 'Projet introuvable');
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Projet introuvable' } });
  });

  it('maps NetlifyApiError to its status with a NETLIFY_ERROR code', async () => {
    const app = buildApp(() => {
      throw new NetlifyApiError('Netlify createSite failed (401): bad token', 401);
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NETLIFY_ERROR');
  });

  it('maps ResendApiError to a 502 with a RESEND_ERROR code', async () => {
    const app = buildApp(() => {
      throw new ResendApiError('Échec envoi');
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('RESEND_ERROR');
  });

  it('maps an unknown error to a generic 500', async () => {
    const app = buildApp(() => {
      throw new Error('boom');
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/errorHandler.test.ts`
Expected: FAIL — `Cannot find module '../../src/middleware/errorHandler'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/middleware/errorHandler.ts
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { NetlifyApiError } from '../services/netlifyClient';
import { ResendApiError } from '../services/resendClient';

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof NetlifyApiError) {
    res.status(err.status ?? 502).json({ error: { code: 'NETLIFY_ERROR', message: err.message } });
    return;
  }
  if (err instanceof ResendApiError) {
    res.status(502).json({ error: { code: 'RESEND_ERROR', message: err.message } });
    return;
  }
  const message = err instanceof Error ? err.message : 'Erreur inconnue';
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message } });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/errorHandler.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/middleware/errorHandler.ts tests/unit/errorHandler.test.ts
git commit -m "feat: add centralized HTTP error handling"
```

---

### Task 3: Admin session middleware (`src/middleware/adminAuth.ts`)

**Files:**
- Create: `src/middleware/adminAuth.ts`
- Test: `tests/unit/adminAuth.test.ts`
- Modify: `package.json` (add `cookie-parser` + `@types/cookie-parser`)

**Interfaces:**
- Consumes: `verifySession`, `signSession` from `src/utils/jwt` (Plan 2).
- Produces: `ADMIN_SESSION_COOKIE` (constant, cookie name), `createAdminAuthMiddleware(sessionSecret: string): RequestHandler` — consumed by `src/app.ts` (Task 12) to protect every `/api/admin/projects*` route, and by Task 4 (auth routes) for the cookie name constant.

- [ ] **Step 1: Add the `cookie-parser` dependency**

Add to `package.json`'s `dependencies`: `"cookie-parser": "^1.4.6"`. Add to `devDependencies`: `"@types/cookie-parser": "^1.4.7"`.

Run: `npm install`
Expected: installs succeed, `package-lock.json` updated.

- [ ] **Step 2: Write the failing test**

```typescript
// tests/unit/adminAuth.test.ts
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createAdminAuthMiddleware, ADMIN_SESSION_COOKIE } from '../../src/middleware/adminAuth';
import { signSession } from '../../src/utils/jwt';

describe('adminAuth middleware', () => {
  const secret = 'test-secret';

  function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.get('/protected', createAdminAuthMiddleware(secret), (_req, res) => {
      res.json({ ok: true });
    });
    return app;
  }

  it('allows a request with a valid admin session cookie', async () => {
    const token = signSession({ role: 'admin' }, secret, 3600, 'admin');
    const res = await request(buildApp()).get('/protected').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('rejects a request with no cookie', async () => {
    const res = await request(buildApp()).get('/protected');
    expect(res.status).toBe(401);
  });

  it('rejects a request carrying a client-type token, not an admin one', async () => {
    const token = signSession({ slug: 'le-basilic', email: 'x@y.com' }, secret, 3600, 'client');
    const res = await request(buildApp()).get('/protected').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with the wrong secret', async () => {
    const token = signSession({ role: 'admin' }, 'other-secret', 3600, 'admin');
    const res = await request(buildApp()).get('/protected').set('Cookie', `${ADMIN_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminAuth.test.ts`
Expected: FAIL — `Cannot find module '../../src/middleware/adminAuth'`.

- [ ] **Step 4: Write the implementation**

```typescript
// src/middleware/adminAuth.ts
import type { Request, Response, NextFunction } from 'express';
import { verifySession } from '../utils/jwt';

export const ADMIN_SESSION_COOKIE = 'cmstatic_admin_session';

export interface AdminSessionPayload {
  role: 'admin';
}

export function createAdminAuthMiddleware(sessionSecret: string) {
  return function adminAuth(req: Request, res: Response, next: NextFunction): void {
    const token = req.cookies?.[ADMIN_SESSION_COOKIE];
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentification admin requise' } });
      return;
    }
    const session = verifySession<AdminSessionPayload>(token, sessionSecret, 'admin');
    if (!session) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Session invalide ou expirée' } });
      return;
    }
    next();
  };
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/unit/adminAuth.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/middleware/adminAuth.ts tests/unit/adminAuth.test.ts
git commit -m "feat: add admin session middleware (JWT cookie, admin-type only)"
```

---

### Task 4: Admin auth routes (`src/routes/admin/auth.routes.ts`)

**Files:**
- Create: `src/routes/admin/auth.routes.ts`
- Test: `tests/unit/auth.routes.test.ts`

**Interfaces:**
- Consumes: `verifyPassword` from `src/utils/password` (Plan 2), `signSession` from `src/utils/jwt` (Plan 2), `asyncHandler`/`HttpError` from `src/middleware/errorHandler` (Task 2), `ADMIN_SESSION_COOKIE` from `src/middleware/adminAuth` (Task 3), `SESSION_TTL_SECONDS` from `src/config/constants` (already in the codebase from Plan 1).
- Produces: `createAdminAuthRouter(sessionSecret: string, adminPasswordHash: string): Router` (`POST /login`, `POST /logout`) — consumed by `src/app.ts` (Task 12), mounted UNPROTECTED at `/api/admin`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/auth.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import { createAdminAuthRouter } from '../../src/routes/admin/auth.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { hashPassword } from '../../src/utils/password';
import { verifySession } from '../../src/utils/jwt';
import { ADMIN_SESSION_COOKIE } from '../../src/middleware/adminAuth';

describe('admin auth routes', () => {
  const secret = 'test-secret';
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword('correct horse battery staple');
  });

  function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/admin', createAdminAuthRouter(secret, passwordHash));
    app.use(errorHandler);
    return app;
  }

  it('logs in with the correct password and sets a valid admin session cookie', async () => {
    const res = await request(buildApp())
      .post('/api/admin/login')
      .send({ password: 'correct horse battery staple' });

    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain(ADMIN_SESSION_COOKIE);
    const token = setCookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`))?.[1] ?? '';
    expect(verifySession(token, secret, 'admin')).not.toBeNull();
  });

  it('rejects an incorrect password without setting a cookie', async () => {
    const res = await request(buildApp()).post('/api/admin/login').send({ password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rejects a login request with no password', async () => {
    const res = await request(buildApp()).post('/api/admin/login').send({});
    expect(res.status).toBe(400);
  });

  it('logout clears the session cookie', async () => {
    const res = await request(buildApp()).post('/api/admin/logout');
    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain(`${ADMIN_SESSION_COOKIE}=;`);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/auth.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/admin/auth.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/admin/auth.routes.ts
import { Router } from 'express';
import { verifyPassword } from '../../utils/password';
import { signSession } from '../../utils/jwt';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { ADMIN_SESSION_COOKIE } from '../../middleware/adminAuth';
import { SESSION_TTL_SECONDS } from '../../config/constants';

export function createAdminAuthRouter(sessionSecret: string, adminPasswordHash: string): Router {
  const router = Router();

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const { password } = req.body as { password?: string };
      if (!password) {
        throw new HttpError(400, 'MISSING_PASSWORD', 'Mot de passe requis');
      }
      const valid = await verifyPassword(password, adminPasswordHash);
      if (!valid) {
        throw new HttpError(401, 'INVALID_PASSWORD', 'Mot de passe incorrect');
      }
      const token = signSession({ role: 'admin' as const }, sessionSecret, SESSION_TTL_SECONDS, 'admin');
      res.cookie(ADMIN_SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });
      res.json({ ok: true });
    })
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie(ADMIN_SESSION_COOKIE);
    res.json({ ok: true });
  });

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/auth.routes.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/admin/auth.routes.ts tests/unit/auth.routes.test.ts
git commit -m "feat: add admin login/logout routes"
```

---

### Task 5: Project scan-from-upload (`src/services/adminProjectService.ts`, part 1)

**Files:**
- Create: `src/services/adminProjectService.ts`
- Test: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Consumes: `scanHtml`, `ScanResult` from `src/services/scanner` (Plan 1), `ContentMap` from `src/types/project` (Plan 1).
- Produces: `ScanUploadResult { stagingId: string; content: ContentMap; textKeys: string[]; imageKeys: string[] }`, `scanUploadedZip(zipBuffer: Buffer, defaultLanguage: string, stagingRoot: string): Promise<ScanUploadResult>` — consumed by the `POST /scan` route in Task 9.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/adminProjectService.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { scanUploadedZip } from '../../src/services/adminProjectService';

let stagingRoot: string;

beforeEach(async () => {
  stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-staging-'));
});

afterEach(async () => {
  await fs.rm(stagingRoot, { recursive: true, force: true });
});

describe('scanUploadedZip', () => {
  it('extracts the zip to a staging directory and scans every HTML file', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<html><body><h1 data-edit="hero.title">Bienvenue</h1></body></html>'));
    zip.addFile('about.html', Buffer.from('<html><body><p data-edit="about.text">Qui sommes-nous</p></body></html>'));
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.stagingId).toMatch(/^[0-9a-f]{32}$/);
    expect(result.textKeys.sort()).toEqual(['about.text', 'hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.text']).toEqual({ fr: 'Qui sommes-nous' });

    const extractedFile = await fs.readFile(path.join(stagingRoot, result.stagingId, 'index.html'), 'utf-8');
    expect(extractedFile).toContain('data-edit="hero.title"');
  });

  it('merges keys across multiple HTML files without duplicating key names', async () => {
    const zip = new AdmZip();
    zip.addFile('a.html', Buffer.from('<img data-edit-img="logo" src="logo.png" />'));
    zip.addFile('sub/b.html', Buffer.from('<img data-edit-img="logo" src="logo.png" />'));
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.imageKeys).toEqual(['logo']);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/adminProjectService'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/adminProjectService.ts
import AdmZip from 'adm-zip';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { scanHtml, type ScanResult } from './scanner';
import type { ContentMap } from '../types/project';

export interface ScanUploadResult {
  stagingId: string;
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

async function walkHtmlFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkHtmlFiles(full, base)));
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

export async function scanUploadedZip(
  zipBuffer: Buffer,
  defaultLanguage: string,
  stagingRoot: string
): Promise<ScanUploadResult> {
  const stagingId = randomBytes(16).toString('hex');
  const stagingDir = path.join(stagingRoot, stagingId);
  await fs.mkdir(stagingDir, { recursive: true });

  const zip = new AdmZip(zipBuffer);
  zip.extractAllTo(stagingDir, true);

  const htmlFiles = await walkHtmlFiles(stagingDir);
  const content: ContentMap = {};
  const textKeys: string[] = [];
  const imageKeys: string[] = [];

  for (const relFile of htmlFiles) {
    const html = await fs.readFile(path.join(stagingDir, relFile), 'utf-8');
    const result: ScanResult = scanHtml(html, defaultLanguage);
    for (const key of result.textKeys) {
      if (!(key in content)) textKeys.push(key);
      content[key] = result.content[key];
    }
    for (const key of result.imageKeys) {
      if (!(key in content)) imageKeys.push(key);
      content[key] = result.content[key];
    }
  }

  return { stagingId, content, textKeys, imageKeys };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "feat: add zip upload extraction and multi-file scanning"
```

---

### Task 6: Project creation (`adminProjectService.ts`, part 2)

**Files:**
- Modify: `src/services/adminProjectService.ts`
- Modify: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Consumes: `slugify` from `src/utils/slugify` (Plan 1); `getProjectDir`, `projectExists`, `writeConfig`, `writeContent` from `src/services/projectStore` (Plan 1); `upsertProjectSummary` from `src/services/projectRegistry` (Plan 1); `createSite` from `src/services/netlifyClient` (Plan 2); `ProjectConfig` from `src/types/project` (Plan 1); `scanUploadedZip` (Task 5, same file).
- Produces: `CreateProjectParams`, `createProject(params: CreateProjectParams): Promise<ProjectConfig>` — consumed by the `POST /` route in Task 9.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/adminProjectService.test.ts` (update the top imports, then add the new `describe` block below the existing one):

```typescript
// Updated imports at the top of tests/unit/adminProjectService.test.ts:
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { scanUploadedZip, createProject } from '../../src/services/adminProjectService';
import { readConfig, readContent } from '../../src/services/projectStore';
import { readRegistry } from '../../src/services/projectRegistry';

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
}));
import { createSite } from '../../src/services/netlifyClient';

// ... keep the existing `describe('scanUploadedZip', ...)` block as-is, then add:

describe('createProject', () => {
  let projectsRoot: string;
  let registryPath: string;
  let stagingParent: string;

  beforeEach(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-create-'));
    projectsRoot = path.join(root, 'projects');
    await fs.mkdir(projectsRoot, { recursive: true });
    registryPath = path.join(root, 'projects.json');
    stagingParent = path.join(root, 'staging');
    await fs.mkdir(stagingParent, { recursive: true });
    vi.mocked(createSite).mockReset();
  });

  afterEach(async () => {
    await fs.rm(path.dirname(projectsRoot), { recursive: true, force: true });
  });

  it('moves the staged source, creates the Netlify site, and persists config/content/registry', async () => {
    const stagingId = 'abc123';
    await fs.mkdir(path.join(stagingParent, stagingId), { recursive: true });
    await fs.writeFile(
      path.join(stagingParent, stagingId, 'index.html'),
      '<h1 data-edit="hero.title">Bienvenue</h1>',
      'utf-8'
    );

    vi.mocked(createSite).mockResolvedValue({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });

    const content = { 'hero.title': { fr: 'Bienvenue' } };

    const config = await createProject({
      stagingId,
      stagingRoot: stagingParent,
      projectsRoot,
      registryPath,
      name: 'Le Basilic',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: ['client@lebasilic.fr'],
      content,
      netlifyApiToken: 'fake-token',
    });

    expect(config.slug).toBe('le-basilic');
    expect(config.netlify).toEqual({ siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' });

    expect(await readConfig('le-basilic', projectsRoot)).toEqual(config);
    expect(await readContent('le-basilic', projectsRoot)).toEqual(content);

    const registry = await readRegistry(registryPath);
    expect(registry.projects.map((p) => p.slug)).toEqual(['le-basilic']);

    const movedFile = await fs.readFile(
      path.join(projectsRoot, 'le-basilic', 'source', 'index.html'),
      'utf-8'
    );
    expect(movedFile).toContain('data-edit="hero.title"');

    await expect(fs.access(path.join(stagingParent, stagingId))).rejects.toThrow();
  });

  it('throws when a project with the same slug already exists', async () => {
    vi.mocked(createSite).mockResolvedValue({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });

    const makeStaging = async (id: string) => {
      await fs.mkdir(path.join(stagingParent, id), { recursive: true });
      await fs.writeFile(path.join(stagingParent, id, 'index.html'), '<h1>x</h1>', 'utf-8');
    };

    await makeStaging('s1');
    await createProject({
      stagingId: 's1',
      stagingRoot: stagingParent,
      projectsRoot,
      registryPath,
      name: 'Le Basilic',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      content: {},
      netlifyApiToken: 'fake-token',
    });

    await makeStaging('s2');
    await expect(
      createProject({
        stagingId: 's2',
        stagingRoot: stagingParent,
        projectsRoot,
        registryPath,
        name: 'Le Basilic',
        languages: ['fr'],
        defaultLanguage: 'fr',
        authorizedEmails: [],
        content: {},
        netlifyApiToken: 'fake-token',
      })
    ).rejects.toThrow(/existe déjà/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: FAIL — `createProject is not exported` (or similar).

- [ ] **Step 3: Extend the implementation**

Append to `src/services/adminProjectService.ts` (add the new imports to the top of the file, then append the new code below `scanUploadedZip`):

```typescript
// Add to the top imports of src/services/adminProjectService.ts:
import { slugify } from '../utils/slugify';
import { getProjectDir, projectExists, writeConfig, writeContent } from './projectStore';
import { upsertProjectSummary } from './projectRegistry';
import { createSite } from './netlifyClient';
import type { ProjectConfig } from '../types/project';

// Append below scanUploadedZip:

export interface CreateProjectParams {
  stagingId: string;
  stagingRoot: string;
  projectsRoot: string;
  registryPath: string;
  name: string;
  languages: string[];
  defaultLanguage: string;
  authorizedEmails: string[];
  content: ContentMap;
  netlifyApiToken: string;
}

export async function createProject(params: CreateProjectParams): Promise<ProjectConfig> {
  const {
    stagingId,
    stagingRoot,
    projectsRoot,
    registryPath,
    name,
    languages,
    defaultLanguage,
    authorizedEmails,
    content,
    netlifyApiToken,
  } = params;

  const slug = slugify(name);
  if (await projectExists(slug, projectsRoot)) {
    throw new Error(`Un projet avec le slug "${slug}" existe déjà`);
  }

  const stagingDir = path.join(stagingRoot, stagingId);
  const sourceDir = path.join(getProjectDir(slug, projectsRoot), 'source');
  await fs.mkdir(path.dirname(sourceDir), { recursive: true });
  await fs.cp(stagingDir, sourceDir, { recursive: true });
  await fs.rm(stagingDir, { recursive: true, force: true });

  const site = await createSite(slug, netlifyApiToken);

  const config: ProjectConfig = {
    name,
    slug,
    createdAt: new Date().toISOString(),
    languages,
    defaultLanguage,
    authorizedEmails,
    netlify: site,
    lastPublishedAt: null,
  };

  await writeConfig(slug, config, projectsRoot);
  await writeContent(slug, content, projectsRoot);
  await upsertProjectSummary(registryPath, config);

  return config;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS (4 tests: 2 `scanUploadedZip` + 2 `createProject`).

- [ ] **Step 5: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "feat: add project creation (staged source, Netlify site, config/content/registry)"
```

---

### Task 7: Project delete and export (`adminProjectService.ts`, part 3)

**Files:**
- Modify: `src/services/adminProjectService.ts`
- Modify: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Consumes: `readConfig`, `readContent` from `src/services/projectStore` (Plan 1); `removeProjectSummary` from `src/services/projectRegistry` (Plan 1); `generateSite` from `src/services/siteGenerator` (Plan 1); `zipDirectory` from `src/services/zipService` (Plan 2).
- Produces: `deleteProject(slug: string, projectsRoot: string, registryPath: string): Promise<void>`, `exportProject(slug: string, projectsRoot: string): Promise<Buffer>` — consumed by the `DELETE /:slug` and `GET /:slug/export` routes in Tasks 9 and 11.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/adminProjectService.test.ts` (extend the top imports, then add two new `describe` blocks at the end of the file):

```typescript
// Updated imports at the top of tests/unit/adminProjectService.test.ts:
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { scanUploadedZip, createProject, deleteProject, exportProject } from '../../src/services/adminProjectService';
import { readConfig, readContent, writeConfig, writeContent, getProjectDir, projectExists } from '../../src/services/projectStore';
import { readRegistry, upsertProjectSummary } from '../../src/services/projectRegistry';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
}));
import { createSite } from '../../src/services/netlifyClient';

// ... keep the existing describe('scanUploadedZip', ...) and describe('createProject', ...) blocks as-is, then add:

describe('deleteProject', () => {
  let projectsRoot: string;
  let registryPath: string;

  beforeEach(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-delete-'));
    projectsRoot = path.join(root, 'projects');
    await fs.mkdir(projectsRoot, { recursive: true });
    registryPath = path.join(root, 'projects.json');
  });

  afterEach(async () => {
    await fs.rm(path.dirname(projectsRoot), { recursive: true, force: true });
  });

  it('removes the project directory and its registry entry', async () => {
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
    await upsertProjectSummary(registryPath, config);

    await deleteProject('le-basilic', projectsRoot, registryPath);

    expect(await projectExists('le-basilic', projectsRoot)).toBe(false);
    expect((await readRegistry(registryPath)).projects).toEqual([]);
  });
});

describe('exportProject', () => {
  let projectsRoot: string;

  beforeEach(async () => {
    projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-export-'));
  });

  afterEach(async () => {
    await fs.rm(projectsRoot, { recursive: true, force: true });
  });

  it('generates the final site for every configured language and returns it as a zip', async () => {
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
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">placeholder</h1>', 'utf-8');

    const zipBuffer = await exportProject('le-basilic', projectsRoot);
    const zip = new AdmZip(zipBuffer);
    const indexHtml = zip.readAsText('index.html');

    expect(indexHtml).toContain('Bienvenue');
    expect(indexHtml).not.toContain('data-edit');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: FAIL — `deleteProject is not exported` (or similar).

- [ ] **Step 3: Extend the implementation**

Append to `src/services/adminProjectService.ts`. First, update the existing `./projectStore` import line to also pull in `readConfig`/`readContent` — replace:

```typescript
import { getProjectDir, projectExists } from './projectStore';
```

with:

```typescript
import { getProjectDir, projectExists, readConfig, readContent } from './projectStore';
```

(If your copy of the file's import line differs from the "replace" text above — for instance if it still includes `writeConfig`/`writeContent` — match on `getProjectDir, projectExists` and simply add `readConfig, readContent` to whatever the current import list actually is, keeping every name already there.)

Then add these new import lines alongside the others at the top of the file:

```typescript
import os from 'node:os';
import { removeProjectSummary } from './projectRegistry';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
```

Then append below `createProject`:

```typescript
export async function deleteProject(slug: string, projectsRoot: string, registryPath: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.rm(dir, { recursive: true, force: true });
  await removeProjectSummary(registryPath, slug);
}

export async function exportProject(slug: string, projectsRoot: string): Promise<Buffer> {
  const config = await readConfig(slug, projectsRoot);
  const content = await readContent(slug, projectsRoot);
  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');

  const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-export-'));
  try {
    await generateSite({
      sourceDir,
      outDir: exportDir,
      content,
      languages: config.languages,
      defaultLanguage: config.defaultLanguage,
    });
    return await zipDirectory(exportDir);
  } finally {
    await fs.rm(exportDir, { recursive: true, force: true });
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS (6 tests: 2 `scanUploadedZip` + 2 `createProject` + 1 `deleteProject` + 1 `exportProject`).

- [ ] **Step 5: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "feat: add project deletion and site export"
```

---

### Task 8: Publish-history rollback (`adminProjectService.ts`, part 4)

**Files:**
- Modify: `src/services/adminProjectService.ts`
- Modify: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Consumes: `snapshotContent`, `readHistorySnapshot` from `src/services/historyService` (Plan 1); `deploySite` from `src/services/netlifyClient` (Plan 2, mocked in tests alongside `createSite`).
- Produces: `rollbackProject(slug: string, historyFilename: string, projectsRoot: string, netlifyApiToken: string): Promise<ProjectConfig>` — consumed by the rollback route in Task 10.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/adminProjectService.test.ts` (extend the top imports and the `vi.mock('../../src/services/netlifyClient', ...)` factory to also export `deploySite`, then add a new `describe` block at the end):

```typescript
// Updated imports/mock at the top of tests/unit/adminProjectService.test.ts:
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import {
  scanUploadedZip,
  createProject,
  deleteProject,
  exportProject,
  rollbackProject,
} from '../../src/services/adminProjectService';
import {
  readConfig,
  readContent,
  writeConfig,
  writeContent,
  getProjectDir,
  projectExists,
} from '../../src/services/projectStore';
import { readRegistry, upsertProjectSummary } from '../../src/services/projectRegistry';
import { snapshotContent } from '../../src/services/historyService';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
  deploySite: vi.fn(),
}));
import { createSite, deploySite } from '../../src/services/netlifyClient';

// ... keep the existing describe blocks as-is, then add:

describe('rollbackProject', () => {
  let projectsRoot: string;

  beforeEach(async () => {
    projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-rollback-'));
    vi.mocked(deploySite).mockReset();
  });

  afterEach(async () => {
    await fs.rm(projectsRoot, { recursive: true, force: true });
  });

  it('restores a history snapshot, regenerates dist/, redeploys, and updates lastPublishedAt', async () => {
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
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Nouveau texte' } }, projectsRoot);

    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">placeholder</h1>', 'utf-8');

    const snapshotFilename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien texte' } });

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'deploy-1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const updated = await rollbackProject('le-basilic', snapshotFilename, projectsRoot, 'fake-token');

    expect(await readContent('le-basilic', projectsRoot)).toEqual({ 'hero.title': { fr: 'Ancien texte' } });

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('Ancien texte');

    expect(vi.mocked(deploySite)).toHaveBeenCalledWith('site-1', expect.any(Buffer), 'fake-token');
    expect(updated.lastPublishedAt).not.toBeNull();
  });

  it('throws when the project has no associated Netlify site', async () => {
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
    await writeContent('le-basilic', { 'hero.title': { fr: 'Texte' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    await fs.mkdir(path.join(projectDir, 'source'), { recursive: true });
    const snapshotFilename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });

    await expect(rollbackProject('le-basilic', snapshotFilename, projectsRoot, 'fake-token')).rejects.toThrow(
      /site Netlify/
    );
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: FAIL — `rollbackProject is not exported` (or similar).

- [ ] **Step 3: Extend the implementation**

Update the top imports of `src/services/adminProjectService.ts`: change the `netlifyClient` import to include `deploySite`, add `writeConfig`/`writeContent` to the existing `./projectStore` import (`rollbackProject` below calls both), and add a new `historyService` import. Then append below `exportProject`:

```typescript
// Update this existing import line in src/services/adminProjectService.ts:
import { createSite, deploySite } from './netlifyClient';

// Update this existing import line too — add writeConfig and writeContent
// to whatever names are already there (currently getProjectDir, projectExists,
// readConfig, readContent):
import { getProjectDir, projectExists, readConfig, readContent, writeConfig, writeContent } from './projectStore';

// Add this new import:
import { snapshotContent, readHistorySnapshot } from './historyService';

// Append below exportProject:

export async function rollbackProject(
  slug: string,
  historyFilename: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);
  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');

  const currentContent = await readContent(slug, projectsRoot);
  await snapshotContent(projectDir, currentContent);

  const restoredContent = await readHistorySnapshot(projectDir, historyFilename);
  await writeContent(slug, restoredContent, projectsRoot);

  const distDir = path.join(projectDir, 'dist');
  await generateSite({
    sourceDir,
    outDir: distDir,
    content: restoredContent,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
  });

  if (!config.netlify) {
    throw new Error(`Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(config.netlify.siteId, zipBuffer, netlifyApiToken);

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS (8 tests total in this file).

- [ ] **Step 5: Run the full test suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: typecheck passes; all test files pass.

- [ ] **Step 6: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "feat: add publish-history rollback (restore, regenerate, redeploy)"
```

---

### Task 9: Projects routes (`src/routes/admin/projects.routes.ts`)

**Files:**
- Create: `src/routes/admin/projects.routes.ts`
- Test: `tests/unit/projects.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`/`HttpError` (Task 2); `readRegistry` (Plan 1); `scanUploadedZip`, `createProject`, `deleteProject` (Tasks 5–7); `readConfig`, `readContent`, `writeConfig`, `projectExists` (Plan 1); `ContentMap`, `ProjectConfig` (Plan 1).
- Produces: `ProjectsRouterDeps { projectsRoot; registryPath; stagingRoot; netlifyApiToken }`, `createProjectsRouter(deps: ProjectsRouterDeps): Router` (`GET /`, `POST /scan`, `POST /`, `GET /:slug`, `PATCH /:slug`, `DELETE /:slug`) — consumed by `src/app.ts` (Task 12), mounted at `/api/admin/projects` BEHIND `adminAuth`.

- [ ] **Step 1: Write the failing test**

```typescript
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

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
}));
import { createSite } from '../../src/services/netlifyClient';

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
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/admin/projects',
    createProjectsRouter({ projectsRoot, registryPath, stagingRoot, netlifyApiToken: 'fake-token' })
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

describe('DELETE /api/admin/projects/:slug', () => {
  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).delete('/api/admin/projects/unknown');
    expect(res.status).toBe(404);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/projects.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/admin/projects.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/admin/projects.routes.ts
import { Router } from 'express';
import multer from 'multer';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readRegistry } from '../../services/projectRegistry';
import { scanUploadedZip, createProject, deleteProject } from '../../services/adminProjectService';
import { readConfig, readContent, writeConfig, projectExists } from '../../services/projectStore';
import type { ContentMap, ProjectConfig } from '../../types/project';

export interface ProjectsRouterDeps {
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

export function createProjectsRouter(deps: ProjectsRouterDeps): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const registry = await readRegistry(deps.registryPath);
      res.json(registry);
    })
  );

  router.post(
    '/scan',
    upload.single('site'),
    asyncHandler(async (req, res) => {
      if (!req.file) {
        throw new HttpError(400, 'MISSING_FILE', 'Fichier zip requis (champ "site")');
      }
      const defaultLanguage = (req.body.defaultLanguage as string) || 'fr';
      const result = await scanUploadedZip(req.file.buffer, defaultLanguage, deps.stagingRoot);
      res.json(result);
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const { stagingId, name, languages, defaultLanguage, authorizedEmails, content } = req.body as {
        stagingId?: string;
        name?: string;
        languages?: string[];
        defaultLanguage?: string;
        authorizedEmails?: string[];
        content?: ContentMap;
      };
      if (!stagingId || !name || !languages?.length || !defaultLanguage || !content) {
        throw new HttpError(400, 'MISSING_FIELDS', 'Champs requis manquants pour créer le projet');
      }
      const config = await createProject({
        stagingId,
        stagingRoot: deps.stagingRoot,
        projectsRoot: deps.projectsRoot,
        registryPath: deps.registryPath,
        name,
        languages,
        defaultLanguage,
        authorizedEmails: authorizedEmails ?? [],
        content,
        netlifyApiToken: deps.netlifyApiToken,
      });
      res.status(201).json(config);
    })
  );

  router.get(
    '/:slug',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await readConfig(slug, deps.projectsRoot);
      const content = await readContent(slug, deps.projectsRoot);
      res.json({ config, content });
    })
  );

  router.patch(
    '/:slug',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await readConfig(slug, deps.projectsRoot);
      const { languages, authorizedEmails } = req.body as { languages?: string[]; authorizedEmails?: string[] };
      const updated: ProjectConfig = {
        ...config,
        languages: languages ?? config.languages,
        authorizedEmails: authorizedEmails ?? config.authorizedEmails,
      };
      await writeConfig(slug, updated, deps.projectsRoot);
      res.json(updated);
    })
  );

  router.delete(
    '/:slug',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      await deleteProject(slug, deps.projectsRoot, deps.registryPath);
      res.status(204).send();
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/projects.routes.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/admin/projects.routes.ts tests/unit/projects.routes.test.ts
git commit -m "feat: add admin projects routes (list, scan, create, detail, update, delete)"
```

---

### Task 10: History routes (`src/routes/admin/history.routes.ts`)

**Files:**
- Create: `src/routes/admin/history.routes.ts`
- Test: `tests/unit/history.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`/`HttpError` (Task 2); `listHistory` from `src/services/historyService` (Plan 1); `rollbackProject` (Task 8); `getProjectDir`, `projectExists`, `writeConfig` from `src/services/projectStore` (Plan 1).
- Produces: `HistoryRouterDeps { projectsRoot; netlifyApiToken }`, `createHistoryRouter(deps: HistoryRouterDeps): Router` (`GET /:slug/history`, `POST /:slug/history/:filename/rollback`) — consumed by `src/app.ts` (Task 12), mounted at `/api/admin/projects` BEHIND `adminAuth`.

- [ ] **Step 1: Write the failing test**

```typescript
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
import { snapshotContent } from '../../src/services/historyService';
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

  it('lists snapshots for a known project', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/history');
    expect(res.status).toBe(200);
    expect(res.body.history).toHaveLength(1);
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/history.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/admin/history.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/admin/history.routes.ts
import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { listHistory } from '../../services/historyService';
import { rollbackProject } from '../../services/adminProjectService';
import { getProjectDir, projectExists } from '../../services/projectStore';

export interface HistoryRouterDeps {
  projectsRoot: string;
  netlifyApiToken: string;
}

export function createHistoryRouter(deps: HistoryRouterDeps): Router {
  const router = Router();

  router.get(
    '/:slug/history',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const files = await listHistory(getProjectDir(slug, deps.projectsRoot));
      res.json({ history: files });
    })
  );

  router.post(
    '/:slug/history/:filename/rollback',
    asyncHandler(async (req, res) => {
      const { slug, filename } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await rollbackProject(slug, filename, deps.projectsRoot, deps.netlifyApiToken);
      res.json(config);
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/history.routes.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/admin/history.routes.ts tests/unit/history.routes.test.ts
git commit -m "feat: add admin history list/rollback routes"
```

---

### Task 11: Export route (`src/routes/admin/export.routes.ts`)

**Files:**
- Create: `src/routes/admin/export.routes.ts`
- Test: `tests/unit/export.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`/`HttpError` (Task 2); `exportProject` (Task 7); `projectExists` from `src/services/projectStore` (Plan 1).
- Produces: `ExportRouterDeps { projectsRoot }`, `createExportRouter(deps: ExportRouterDeps): Router` (`GET /:slug/export`) — consumed by `src/app.ts` (Task 12), mounted at `/api/admin/projects` BEHIND `adminAuth`.

- [ ] **Step 1: Write the failing test**

```typescript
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

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/export');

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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/export.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/admin/export.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/admin/export.routes.ts
import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { exportProject } from '../../services/adminProjectService';
import { projectExists } from '../../services/projectStore';

export interface ExportRouterDeps {
  projectsRoot: string;
}

export function createExportRouter(deps: ExportRouterDeps): Router {
  const router = Router();

  router.get(
    '/:slug/export',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const zipBuffer = await exportProject(slug, deps.projectsRoot);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
      res.send(zipBuffer);
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/export.routes.test.ts`
Expected: PASS (2 tests). Note: `supertest`'s `res.body` for a binary response is a `Buffer` only when the response `Content-Type` isn't auto-parsed as text/json — `application/zip` satisfies this, so `new AdmZip(res.body)` receives a `Buffer` directly.

- [ ] **Step 5: Commit**

```bash
git add src/routes/admin/export.routes.ts tests/unit/export.routes.test.ts
git commit -m "feat: add admin site export route"
```

---

### Task 12: App assembly (`src/app.ts`)

**Files:**
- Create: `src/app.ts`
- Test: `tests/unit/app.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–11 (`errorHandler`, `createAdminAuthMiddleware`, `createAdminAuthRouter`, `createProjectsRouter`, `createHistoryRouter`, `createExportRouter`).
- Produces: `AppConfig { sessionSecret; adminPasswordHash; projectsRoot; registryPath; stagingRoot; netlifyApiToken; publicDir }`, `createApp(config: AppConfig): Express` — consumed by `src/server.ts` (Task 13) and by this task's own end-to-end tests.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/app.test.ts
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../../src/app';
import { hashPassword } from '../../src/utils/password';
import { ADMIN_SESSION_COOKIE } from '../../src/middleware/adminAuth';

vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
  deploySite: vi.fn(),
}));

let root: string;
let passwordHash: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-app-'));
  passwordHash = await hashPassword('correct horse battery staple');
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
  });
}

describe('createApp', () => {
  it('rejects an unauthenticated request to a protected admin route', async () => {
    const res = await request(buildApp()).get('/api/admin/projects');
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
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/app.test.ts`
Expected: FAIL — `Cannot find module '../../src/app'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/app.ts
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import { errorHandler } from './middleware/errorHandler';
import { createAdminAuthMiddleware } from './middleware/adminAuth';
import { createAdminAuthRouter } from './routes/admin/auth.routes';
import { createProjectsRouter } from './routes/admin/projects.routes';
import { createHistoryRouter } from './routes/admin/history.routes';
import { createExportRouter } from './routes/admin/export.routes';

export interface AppConfig {
  sessionSecret: string;
  adminPasswordHash: string;
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
  publicDir: string;
}

export function createApp(config: AppConfig): Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(express.static(config.publicDir));

  app.use('/api/admin', createAdminAuthRouter(config.sessionSecret, config.adminPasswordHash));

  const adminAuth = createAdminAuthMiddleware(config.sessionSecret);
  const projectsDeps = {
    projectsRoot: config.projectsRoot,
    registryPath: config.registryPath,
    stagingRoot: config.stagingRoot,
    netlifyApiToken: config.netlifyApiToken,
  };

  app.use('/api/admin/projects', adminAuth, createProjectsRouter(projectsDeps));
  app.use(
    '/api/admin/projects',
    adminAuth,
    createHistoryRouter({ projectsRoot: config.projectsRoot, netlifyApiToken: config.netlifyApiToken })
  );
  app.use('/api/admin/projects', adminAuth, createExportRouter({ projectsRoot: config.projectsRoot }));

  app.use(errorHandler);

  return app;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/app.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app.ts tests/unit/app.test.ts
git commit -m "feat: assemble the Express admin app (createApp factory)"
```

---

### Task 13: Server bootstrap (`src/server.ts`)

**Files:**
- Modify: `src/server.ts` (currently a one-line placeholder from Plan 1)
- Modify: `.env.example`

**Interfaces:**
- Consumes: `loadEnv` (Task 1), `createApp` (Task 12).
- Produces: the actual running process — no exported interface (this is the untested bootstrap entrypoint; `createApp` carries all the tested logic).

This task has no TDD cycle — `server.ts` is intentionally a thin, side-effecting bootstrap script (loads env, builds real filesystem paths, starts listening). It's verified by manually running it, not by a unit test.

- [ ] **Step 1: Write the implementation**

```typescript
// src/server.ts
import 'dotenv/config';
import path from 'node:path';
import { loadEnv } from './config/env';
import { createApp } from './app';

const env = loadEnv();

const app = createApp({
  sessionSecret: env.sessionSecret,
  adminPasswordHash: env.adminPasswordHash,
  projectsRoot: path.join(process.cwd(), 'projects'),
  registryPath: path.join(process.cwd(), 'projects.json'),
  stagingRoot: path.join(process.cwd(), '.staging'),
  netlifyApiToken: env.netlifyApiToken,
  publicDir: path.join(process.cwd(), 'public'),
});

app.listen(env.port, () => {
  console.log(`CMStatic backend listening on port ${env.port}`);
});
```

- [ ] **Step 2: Update `.env.example`**

The file already lists `SESSION_SECRET`, `ADMIN_PASSWORD_HASH`, `NETLIFY_API_TOKEN`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `PORT` from Plan 1's scaffolding — confirm it still matches `loadEnv`'s `REQUIRED_VARS` (it does; no edit needed unless it has drifted). If it has drifted, restore it to:

```
# Session / Auth
SESSION_SECRET=changeme-generate-a-long-random-string
ADMIN_PASSWORD_HASH=

# Netlify
NETLIFY_API_TOKEN=

# Resend
RESEND_API_KEY=
RESEND_FROM_EMAIL=no-reply@example.com

# Server
PORT=3000
```

- [ ] **Step 3: Manually verify the server boots and responds**

Run the full test suite and typecheck first to confirm nothing regressed:

Run: `npm run typecheck && npm test`
Expected: typecheck passes; all test files pass (this plan's 13 new/modified test files plus Plan 1's 8 and Plan 2's 7).

Then manually smoke-test the running server:

```bash
# Generate a real bcrypt hash for a throwaway test password (prints to stdout):
node -e "require('bcrypt').hash('test-password-123', 12).then(h => console.log(h))"

# Create a scratch .env for this manual check only (do not commit it):
cat > .env <<'EOF'
SESSION_SECRET=manual-smoke-test-secret
ADMIN_PASSWORD_HASH=<paste the hash printed above>
NETLIFY_API_TOKEN=unused-for-this-smoke-test
RESEND_API_KEY=unused-for-this-smoke-test
RESEND_FROM_EMAIL=no-reply@example.com
PORT=3000
EOF

npm run dev &
sleep 2

# Unauthenticated request must be rejected:
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/admin/projects
# Expected: 401

# Log in and capture the session cookie:
curl -s -c /tmp/cmstatic-smoke-cookies.txt -X POST http://localhost:3000/api/admin/login \
  -H "Content-Type: application/json" -d '{"password":"test-password-123"}'
# Expected: {"ok":true}

# Authenticated request must succeed:
curl -s -b /tmp/cmstatic-smoke-cookies.txt http://localhost:3000/api/admin/projects
# Expected: {"projects":[]}

# Stop the dev server and clean up the scratch files:
kill %1
rm -f .env /tmp/cmstatic-smoke-cookies.txt
```

Confirm each expected output above actually appeared before proceeding — if the server fails to start, read its stderr output (printed to the terminal by `npm run dev`) for the actual error rather than guessing.

- [ ] **Step 4: Commit**

```bash
git add src/server.ts
git commit -m "feat: wire the real server bootstrap (env loading, createApp, listen)"
```

---

## What Plan 3a does not cover

No admin UI (HTML/CSS/JS) — that's Plan 3b, which consumes this API from the browser. No client-facing editor routes (magic-link auth, content editing, publish) — that's Plan 4. No Docker packaging — that's Plan 5. This plan's deliverable is a fully unit-tested (`supertest`-driven) Express admin API, assembled by `createApp()` and booted by `server.ts`, that Plan 3b's static pages call into via `fetch`.
