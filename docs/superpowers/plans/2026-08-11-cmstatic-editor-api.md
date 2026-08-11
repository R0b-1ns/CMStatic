# CMStatic — Plan 4a/6 : API Éditeur client (backend)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and unit-test the client-facing HTTP API: magic-link authentication (request + verify, rate-limited, same-response security), a slug-scoped client session middleware enforcing strict cross-project isolation, content read/autosave, image upload, and publish (snapshot → regenerate → deploy). No client editor UI yet (Plan 4b, separate) — this plan's deliverable is `createApp()` (already built in Plan 3a) extended with the `/edit/*` surface, fully covered by `supertest`.

**Architecture:** Mirrors Plan 3a's admin API exactly: thin Express routers under `src/routes/editor/*.routes.ts` plus one non-`/api` router (`src/routes/pages.routes.ts`, new — the first route in this codebase whose URL embeds a dynamic path segment rather than serving a flat static file) call into Plan 1/2/3a's existing services, with one new orchestration function (`publishProject`, mirroring `adminProjectService.rollbackProject`'s snapshot→regenerate→deploy shape but without the "restore a historical version" step). Every router/middleware factory takes secrets/roots as explicit parameters, continuing the project-wide discipline. The one new security-critical piece is `clientAuth`: unlike `adminAuth` (all-or-nothing), it must verify the session token's `slug` claim matches the URL's `:slug` parameter on every request — this is the mechanism that keeps one client from ever reaching another client's project.

**Tech Stack:** Express 4, `express-rate-limit` (already installed, unused until now), `multer` (already installed), Vitest + `supertest`, `sharp` (via the already-built `imageService`).

## Global Constraints

- **Cross-project isolation is the security property this entire plan exists to protect.** `clientAuth` must reject any request where the session's `slug` claim doesn't exactly match `req.params.slug` — with a 403, not a 401 (401 means "no valid session at all"; 403 means "valid session, wrong project"). Every task touching auth must have a test proving this.
- **Magic-link requests never reveal whether a project or email exists.** `POST /api/edit/:slug/request-link` returns the identical `{ ok: true }` response whether the project exists, the email is authorized, or neither — an email is sent (via `resendClient`, already built in Plan 2) only when both are true. This mirrors the existing `magicLinkStore`/`resendClient` primitives from Plan 2 exactly as built; nothing about them changes in this plan.
- Magic-link requests are rate-limited to `MAGIC_LINK_RATE_LIMIT_MAX` (3, already defined in `src/config/constants.ts` from Plan 1) per `MAGIC_LINK_RATE_LIMIT_WINDOW_MS` (15 minutes), keyed by `slug + normalized email` — not by IP, so a client on a shared/corporate network isn't penalized for a colleague's attempts on a different project.
- `GET /api/edit/:slug/content` returns ONLY `{ languages, defaultLanguage, content }` — never the full `ProjectConfig` (which contains `authorizedEmails` and the Netlify site ID, neither of which is the client's business).
- `PATCH /api/edit/:slug/content` is a single-field autosave (`{ key, lang, value }`), not a whole-document replace — matches the design spec's "sauvegarde continue... au fil de l'édition" (continuous save as the client types), keeping every autosave request small regardless of site size.
- `publishProject` snapshots the CURRENT `content.json` into history BEFORE regenerating `dist/` and deploying — the snapshot preserves "what's about to become the new live version" as a rollback target, mirroring the exact `snapshotContent`-then-proceed pattern `adminProjectService.rollbackProject` (Plan 3a) already established. `publishProject` does NOT restore any historical version (unlike admin rollback) — it publishes whatever `content.json` currently holds, i.e. the client's accumulated draft edits.
- Uploaded images go through Plan 2's `optimizeImage` (resize + re-encode) before being written to `projects/<slug>/assets/<lang-or-shared>/`, exactly as Plan 2 built it — this plan is simply the first real caller.
- `GET /edit/:slug/verify` (the magic-link landing page) and `GET /edit/:slug` (the editor page itself) are server-rendered REDIRECTS/file-sends, not JSON — a non-technical client clicking an email link must never see a raw `{"error":...}` blob. Any verification failure redirects to `/edit/:slug?linkError=1`; the editor page (Plan 4b) is responsible for showing a friendly message when that query parameter is present.
- Every other route in this plan is admin-router-shaped JSON (`{ error: { code, message } }` via the existing `errorHandler`/`HttpError`/`asyncHandler` from Plan 3a) — no new error-handling pattern introduced.
- This plan modifies four pre-existing Plan 3a files (`src/config/env.ts`, `tests/unit/env.test.ts`, `src/app.ts`, `tests/unit/app.test.ts`, `src/server.ts`) to add the new `PUBLIC_BASE_URL` env var and wire the new routers into `createApp`. Each task that touches one of these shows the exact current content and the exact replacement — read the live file first to confirm it still matches before editing, the same discipline Plan 3a used on itself.

---

### Task 1: Magic-link rate limiting middleware

**Files:**
- Create: `src/middleware/rateLimit.ts`
- Test: `tests/unit/rateLimit.test.ts`

**Interfaces:**
- Consumes: `MAGIC_LINK_RATE_LIMIT_WINDOW_MS`, `MAGIC_LINK_RATE_LIMIT_MAX` from `src/config/constants` (already in the codebase from Plan 1, values `15 * 60 * 1000` and `3`).
- Produces: `createMagicLinkRateLimiter(): RequestHandler` — consumed by the editor auth router (Task 4), mounted only on `POST /:slug/request-link`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/rateLimit.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createMagicLinkRateLimiter } from '../../src/middleware/rateLimit';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.post('/:slug/request-link', createMagicLinkRateLimiter(), (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

describe('createMagicLinkRateLimiter', () => {
  it('allows up to the configured max requests for the same slug+email', async () => {
    const app = buildApp();
    for (let i = 0; i < 3; i++) {
      const res = await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
      expect(res.status).toBe(200);
    }
  });

  it('rejects the request after the max is exceeded, with a clear error', async () => {
    const app = buildApp();
    for (let i = 0; i < 3; i++) {
      await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
    }
    const res = await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('tracks limits independently per slug+email combination', async () => {
    const app = buildApp();
    for (let i = 0; i < 3; i++) {
      await request(app).post('/le-basilic/request-link').send({ email: 'client@lebasilic.fr' });
    }
    const otherEmail = await request(app).post('/le-basilic/request-link').send({ email: 'other@lebasilic.fr' });
    expect(otherEmail.status).toBe(200);
    const otherSlug = await request(app).post('/other-project/request-link').send({ email: 'client@lebasilic.fr' });
    expect(otherSlug.status).toBe(200);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/rateLimit.test.ts`
Expected: FAIL — `Cannot find module '../../src/middleware/rateLimit'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/middleware/rateLimit.ts
import rateLimit from 'express-rate-limit';
import { MAGIC_LINK_RATE_LIMIT_WINDOW_MS, MAGIC_LINK_RATE_LIMIT_MAX } from '../config/constants';

export function createMagicLinkRateLimiter() {
  return rateLimit({
    windowMs: MAGIC_LINK_RATE_LIMIT_WINDOW_MS,
    max: MAGIC_LINK_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const slug = req.params.slug ?? '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      return `${slug}:${email}`;
    },
    handler: (_req, res) => {
      res
        .status(429)
        .json({ error: { code: 'RATE_LIMITED', message: 'Trop de tentatives, réessayez dans quelques minutes' } });
    },
  });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/rateLimit.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/middleware/rateLimit.ts tests/unit/rateLimit.test.ts
git commit -m "feat: add magic-link rate limiting middleware"
```

---

### Task 2: Client session middleware (cross-project isolation)

**Files:**
- Create: `src/middleware/clientAuth.ts`
- Test: `tests/unit/clientAuth.test.ts`

**Interfaces:**
- Consumes: `verifySession` from `src/utils/jwt` (Plan 2).
- Produces: `CLIENT_SESSION_COOKIE` (constant), `ClientSessionPayload { slug: string; email: string }`, `createClientAuthMiddleware(sessionSecret: string): RequestHandler` — consumed by `src/app.ts` (Task 10) to protect `/api/edit/:slug/content`, `/api/edit/:slug/images`, `/api/edit/:slug/publish`; and by `src/routes/pages.routes.ts` (Task 5) for the `CLIENT_SESSION_COOKIE` name constant.

This is the single most security-critical file in this plan. The token's `slug` claim MUST match the URL's `:slug` param — this is what prevents a client authenticated for one project from ever reaching another project's data.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/clientAuth.test.ts
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { createClientAuthMiddleware, CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
import { signSession } from '../../src/utils/jwt';

describe('clientAuth middleware', () => {
  const secret = 'test-secret';

  function buildApp() {
    const app = express();
    app.use(cookieParser());
    app.get('/:slug/protected', createClientAuthMiddleware(secret), (_req, res) => {
      res.json({ ok: true });
    });
    return app;
  }

  it('allows a request whose token slug matches the URL slug', async () => {
    const token = signSession({ slug: 'le-basilic', email: 'client@lebasilic.fr' }, secret, 3600, 'client');
    const res = await request(buildApp())
      .get('/le-basilic/protected')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(200);
  });

  it('rejects a request with no cookie', async () => {
    const res = await request(buildApp()).get('/le-basilic/protected');
    expect(res.status).toBe(401);
  });

  it('rejects a token signed for a different project (cross-project isolation)', async () => {
    const token = signSession({ slug: 'other-project', email: 'client@lebasilic.fr' }, secret, 3600, 'client');
    const res = await request(buildApp())
      .get('/le-basilic/protected')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(403);
  });

  it('rejects an admin-type token, not just a client-type one', async () => {
    const token = signSession({ role: 'admin' }, secret, 3600, 'admin');
    const res = await request(buildApp())
      .get('/le-basilic/protected')
      .set('Cookie', `${CLIENT_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/clientAuth.test.ts`
Expected: FAIL — `Cannot find module '../../src/middleware/clientAuth'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/middleware/clientAuth.ts
import type { Request, Response, NextFunction } from 'express';
import { verifySession } from '../utils/jwt';

export const CLIENT_SESSION_COOKIE = 'cmstatic_client_session';

export interface ClientSessionPayload {
  slug: string;
  email: string;
}

export function createClientAuthMiddleware(sessionSecret: string) {
  return function clientAuth(req: Request, res: Response, next: NextFunction): void {
    const token = req.cookies?.[CLIENT_SESSION_COOKIE];
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Connexion requise' } });
      return;
    }
    const session = verifySession<ClientSessionPayload>(token, sessionSecret, 'client');
    if (!session) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Session invalide ou expirée' } });
      return;
    }
    if (session.slug !== req.params.slug) {
      res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Accès non autorisé à ce projet' } });
      return;
    }
    next();
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/clientAuth.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/middleware/clientAuth.ts tests/unit/clientAuth.test.ts
git commit -m "feat: add client session middleware with cross-project isolation"
```

---

### Task 3: Environment loading — add `PUBLIC_BASE_URL`

**Files:**
- Modify: `src/config/env.ts`
- Modify: `tests/unit/env.test.ts`

**Interfaces:**
- Produces: `AppEnv.publicBaseUrl: string` (new field) — consumed by `src/routes/editor/auth.routes.ts` (Task 4) to build the magic-link URL, and by `src/server.ts` (Task 11).

The magic-link email needs an absolute URL back to this server (`https://your-domain.example/edit/<slug>/verify?token=...`) — there is no way to safely infer this from a request in an email-sending context, so it must be an explicit, required env var.

- [ ] **Step 1: Update the failing test**

Read the current `tests/unit/env.test.ts` first to confirm it still matches what's shown below (it was last touched in Plan 3a). Replace its content with:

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
  PUBLIC_BASE_URL: 'http://localhost:3000',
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
      publicBaseUrl: 'http://localhost:3000',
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

  it('throws a clear error naming PUBLIC_BASE_URL specifically when only it is missing', () => {
    const { PUBLIC_BASE_URL, ...rest } = validEnv;
    expect(() => loadEnv(rest)).toThrow(/PUBLIC_BASE_URL/);
  });

  it('throws when PORT is not a valid number', () => {
    expect(() => loadEnv({ ...validEnv, PORT: 'not-a-number' })).toThrow(/PORT/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/env.test.ts`
Expected: FAIL — the returned object is missing `publicBaseUrl`, and the new "PUBLIC_BASE_URL specifically" test fails since `loadEnv` doesn't require it yet.

- [ ] **Step 3: Update the implementation**

Read the current `src/config/env.ts` first to confirm it matches. Replace its content with:

```typescript
// src/config/env.ts
export interface AppEnv {
  sessionSecret: string;
  adminPasswordHash: string;
  netlifyApiToken: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
  port: number;
}

const REQUIRED_VARS = [
  'SESSION_SECRET',
  'ADMIN_PASSWORD_HASH',
  'NETLIFY_API_TOKEN',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'PUBLIC_BASE_URL',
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
    publicBaseUrl: source.PUBLIC_BASE_URL!,
    port,
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/env.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/config/env.ts tests/unit/env.test.ts
git commit -m "feat: add PUBLIC_BASE_URL to required environment configuration"
```

---

### Task 4: Editor auth route — request magic link

**Files:**
- Create: `src/routes/editor/auth.routes.ts`
- Test: `tests/unit/editorAuth.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`/`HttpError` from `src/middleware/errorHandler` (Plan 3a); `createMagicLinkRateLimiter` (Task 1); `projectExists`, `readConfig` from `src/services/projectStore` (Plan 1); `createToken` from `src/services/magicLinkStore` (Plan 2); `sendMagicLinkEmail` from `src/services/resendClient` (Plan 2).
- Produces: `EditorAuthRouterDeps { projectsRoot; resendApiKey; resendFromEmail; publicBaseUrl }`, `createEditorAuthRouter(deps): Router` (`POST /:slug/request-link`) — consumed by `src/app.ts` (Task 10), mounted at `/api/edit` WITHOUT client-auth protection (this route IS how a session is obtained).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/editorAuth.routes.test.ts
import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createEditorAuthRouter } from '../../src/routes/editor/auth.routes';
import { errorHandler } from '../../src/middleware/errorHandler';
import { writeConfig } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/resendClient', () => ({
  sendMagicLinkEmail: vi.fn(),
}));
import { sendMagicLinkEmail } from '../../src/services/resendClient';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-editor-auth-'));
  vi.mocked(sendMagicLinkEmail).mockReset();
  vi.mocked(sendMagicLinkEmail).mockResolvedValue(undefined);
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/edit',
    createEditorAuthRouter({
      projectsRoot,
      resendApiKey: 'fake-key',
      resendFromEmail: 'no-reply@example.com',
      publicBaseUrl: 'http://localhost:3000',
    })
  );
  app.use(errorHandler);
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

describe('POST /api/edit/:slug/request-link', () => {
  it('sends a magic link email for an authorized email and returns ok', async () => {
    await writeConfig('le-basilic', config, projectsRoot);

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'client@lebasilic.fr' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(1);
    const call = vi.mocked(sendMagicLinkEmail).mock.calls[0][0];
    expect(call.to).toBe('client@lebasilic.fr');
    expect(call.link).toContain('http://localhost:3000/edit/le-basilic/verify?token=');
  });

  it('returns the same ok response for an unauthorized email, without sending an email', async () => {
    await writeConfig('le-basilic', config, projectsRoot);

    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'stranger@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('returns the same ok response for an unknown project, without sending an email', async () => {
    const res = await request(buildApp())
      .post('/api/edit/unknown-project/request-link')
      .send({ email: 'client@lebasilic.fr' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('rejects a request with no email', async () => {
    const res = await request(buildApp()).post('/api/edit/le-basilic/request-link').send({});
    expect(res.status).toBe(400);
  });

  it('matches emails case-insensitively', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    const res = await request(buildApp())
      .post('/api/edit/le-basilic/request-link')
      .send({ email: 'CLIENT@LEBASILIC.FR' });
    expect(res.status).toBe(200);
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/editorAuth.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/editor/auth.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/editor/auth.routes.ts
import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { createMagicLinkRateLimiter } from '../../middleware/rateLimit';
import { projectExists, readConfig } from '../../services/projectStore';
import { createToken } from '../../services/magicLinkStore';
import { sendMagicLinkEmail } from '../../services/resendClient';

export interface EditorAuthRouterDeps {
  projectsRoot: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
}

export function createEditorAuthRouter(deps: EditorAuthRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/request-link',
    createMagicLinkRateLimiter(),
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const { email } = req.body as { email?: string };
      if (!email) {
        throw new HttpError(400, 'MISSING_EMAIL', 'Email requis');
      }
      const normalizedEmail = email.trim().toLowerCase();

      if (await projectExists(slug, deps.projectsRoot)) {
        const config = await readConfig(slug, deps.projectsRoot);
        const authorized = config.authorizedEmails.some((e) => e.toLowerCase() === normalizedEmail);
        if (authorized) {
          const token = createToken(slug, normalizedEmail);
          const link = `${deps.publicBaseUrl}/edit/${encodeURIComponent(slug)}/verify?token=${token}`;
          await sendMagicLinkEmail({
            apiKey: deps.resendApiKey,
            from: deps.resendFromEmail,
            to: normalizedEmail,
            link,
          });
        }
      }

      // Always the same response, whether or not the project/email was valid —
      // avoids revealing which projects exist or which emails are authorized.
      res.json({ ok: true });
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/editorAuth.routes.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/editor/auth.routes.ts tests/unit/editorAuth.routes.test.ts
git commit -m "feat: add magic-link request route with same-response security"
```

---

### Task 5: Pages router — verify magic link, serve editor page

**Files:**
- Create: `src/routes/pages.routes.ts`
- Test: `tests/unit/pages.routes.test.ts`

**Interfaces:**
- Consumes: `consumeToken` from `src/services/magicLinkStore` (Plan 2); `projectExists`, `readConfig` from `src/services/projectStore` (Plan 1); `signSession` from `src/utils/jwt` (Plan 2); `CLIENT_SESSION_COOKIE` from `src/middleware/clientAuth` (Task 2); `SESSION_TTL_SECONDS` from `src/config/constants` (Plan 1).
- Produces: `PagesRouterDeps { projectsRoot; sessionSecret; secureCookies; publicDir }`, `createPagesRouter(deps): Router` (`GET /edit/:slug/verify`, `GET /edit/:slug`) — consumed by `src/app.ts` (Task 10), mounted WITHOUT any auth (this router IS part of the auth flow, and the editor page itself is public HTML per the same "gate via API 401, not page access" pattern Plan 3a/3b established for the admin UI).

- [ ] **Step 1: Write the failing test**

```typescript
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
    expect(session).toEqual({ slug: 'le-basilic', email: 'client@lebasilic.fr' });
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/pages.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/pages.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/pages.routes.ts
import { Router } from 'express';
import path from 'node:path';
import { asyncHandler } from '../middleware/errorHandler';
import { consumeToken } from '../services/magicLinkStore';
import { projectExists, readConfig } from '../services/projectStore';
import { signSession } from '../utils/jwt';
import { CLIENT_SESSION_COOKIE } from '../middleware/clientAuth';
import { SESSION_TTL_SECONDS } from '../config/constants';

export interface PagesRouterDeps {
  projectsRoot: string;
  sessionSecret: string;
  secureCookies: boolean;
  publicDir: string;
}

export function createPagesRouter(deps: PagesRouterDeps): Router {
  const router = Router();

  router.get(
    '/edit/:slug/verify',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const token = typeof req.query.token === 'string' ? req.query.token : '';

      const consumed = token ? consumeToken(token) : null;
      let authorized = false;
      if (consumed && consumed.slug === slug && (await projectExists(slug, deps.projectsRoot))) {
        const config = await readConfig(slug, deps.projectsRoot);
        authorized = config.authorizedEmails.some((e) => e.toLowerCase() === consumed.email.toLowerCase());
      }

      if (!consumed || consumed.slug !== slug || !authorized) {
        res.redirect(`/edit/${encodeURIComponent(slug)}?linkError=1`);
        return;
      }

      const sessionToken = signSession(
        { slug, email: consumed.email },
        deps.sessionSecret,
        SESSION_TTL_SECONDS,
        'client'
      );
      res.cookie(CLIENT_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        secure: deps.secureCookies,
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });
      res.redirect(`/edit/${encodeURIComponent(slug)}`);
    })
  );

  router.get('/edit/:slug', (_req, res) => {
    res.sendFile(path.join(deps.publicDir, 'editor', 'index.html'));
  });

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/pages.routes.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/pages.routes.ts tests/unit/pages.routes.test.ts
git commit -m "feat: add magic-link verification and editor page serving"
```

---

### Task 6: Content routes — read and autosave

**Files:**
- Create: `src/routes/editor/content.routes.ts`
- Test: `tests/unit/content.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`/`HttpError` from `src/middleware/errorHandler` (Plan 3a); `readConfig`, `readContent`, `writeContent` from `src/services/projectStore` (Plan 1).
- Produces: `ContentRouterDeps { projectsRoot }`, `createContentRouter(deps): Router` (`GET /:slug/content`, `PATCH /:slug/content`) — consumed by `src/app.ts` (Task 10), mounted at `/api/edit` BEHIND `clientAuth`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/content.routes.test.ts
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
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/content.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/editor/content.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/editor/content.routes.ts
import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readConfig, readContent, writeContent } from '../../services/projectStore';

export interface ContentRouterDeps {
  projectsRoot: string;
}

export function createContentRouter(deps: ContentRouterDeps): Router {
  const router = Router();

  router.get(
    '/:slug/content',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const config = await readConfig(slug, deps.projectsRoot);
      const content = await readContent(slug, deps.projectsRoot);
      res.json({ languages: config.languages, defaultLanguage: config.defaultLanguage, content });
    })
  );

  router.patch(
    '/:slug/content',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const { key, lang, value } = req.body as { key?: string; lang?: string; value?: string };
      if (!key || !lang || typeof value !== 'string') {
        throw new HttpError(400, 'INVALID_UPDATE', 'Clé, langue et valeur requises');
      }
      const content = await readContent(slug, deps.projectsRoot);
      content[key] = { ...(content[key] || {}), [lang]: value };
      await writeContent(slug, content, deps.projectsRoot);
      res.json({ ok: true });
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/content.routes.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/editor/content.routes.ts tests/unit/content.routes.test.ts
git commit -m "feat: add editor content read/autosave routes"
```

---

### Task 7: Publish service

**Files:**
- Create: `src/services/publishService.ts`
- Test: `tests/unit/publishService.test.ts`

**Interfaces:**
- Consumes: `readConfig`, `readContent`, `writeConfig`, `getProjectDir` from `src/services/projectStore` (Plan 1); `snapshotContent` from `src/services/historyService` (Plan 1); `generateSite` from `src/services/siteGenerator` (Plan 1); `zipDirectory` from `src/services/zipService` (Plan 2); `deploySite` from `src/services/netlifyClient` (Plan 2, mocked in tests); `HttpError` from `src/middleware/errorHandler` (Plan 3a — this is the same cross-layer import pattern `adminProjectService.rollbackProject` already uses).
- Produces: `publishProject(slug: string, projectsRoot: string, netlifyApiToken: string): Promise<ProjectConfig>` — consumed by the publish route in Task 9.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/publishService.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { publishProject } from '../../src/services/publishService';
import { writeConfig, writeContent, getProjectDir } from '../../src/services/projectStore';
import { listHistory } from '../../src/services/historyService';
import type { ProjectConfig } from '../../src/types/project';

vi.mock('../../src/services/netlifyClient', () => ({
  deploySite: vi.fn(),
}));
import { deploySite } from '../../src/services/netlifyClient';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-publish-'));
  vi.mocked(deploySite).mockReset();
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

const baseConfig: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: { siteId: 'site-1', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
  lastPublishedAt: null,
};

describe('publishProject', () => {
  it('snapshots the current content to history, regenerates dist/, deploys, and updates lastPublishedAt', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const updated = await publishProject('le-basilic', projectsRoot, 'fake-token');

    expect(updated.lastPublishedAt).not.toBeNull();
    expect(vi.mocked(deploySite)).toHaveBeenCalledWith('site-1', expect.any(Buffer), 'fake-token');

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('Bienvenue');
    expect(distHtml).not.toContain('data-edit');

    const history = await listHistory(projectDir);
    expect(history).toHaveLength(1);
  });

  it('throws when the project has no associated Netlify site', async () => {
    const config = { ...baseConfig, netlify: null };
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });

    await expect(publishProject('le-basilic', projectsRoot, 'fake-token')).rejects.toThrow(/site Netlify/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/publishService.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/publishService'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/publishService.ts
import path from 'node:path';
import { readConfig, readContent, writeConfig, getProjectDir } from './projectStore';
import { snapshotContent } from './historyService';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { deploySite } from './netlifyClient';
import { HttpError } from '../middleware/errorHandler';
import type { ProjectConfig } from '../types/project';

export async function publishProject(
  slug: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);
  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');
  const content = await readContent(slug, projectsRoot);

  await snapshotContent(projectDir, content);

  const distDir = path.join(projectDir, 'dist');
  await generateSite({
    sourceDir,
    outDir: distDir,
    content,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
  });

  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(config.netlify.siteId, zipBuffer, netlifyApiToken);

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/publishService.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/publishService.ts tests/unit/publishService.test.ts
git commit -m "feat: add publish service (snapshot, regenerate, deploy)"
```

---

### Task 8: Image upload route

**Files:**
- Create: `src/routes/editor/images.routes.ts`
- Test: `tests/unit/images.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`/`HttpError` from `src/middleware/errorHandler` (Plan 3a); `readContent`, `writeContent`, `getProjectDir` from `src/services/projectStore` (Plan 1); `optimizeImage` from `src/services/imageService` (Plan 2, returns `{ buffer, format }`); `slugify` from `src/utils/slugify` (Plan 1); `SHARED_IMAGE_KEY` from `src/config/constants` (Plan 1/2, value `'shared'`).
- Produces: `ImagesRouterDeps { projectsRoot }`, `createImagesRouter(deps): Router` (`POST /:slug/images`) — consumed by `src/app.ts` (Task 10), mounted at `/api/edit` BEHIND `clientAuth`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/images.routes.test.ts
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
  languages: ['fr'],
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
    expect(res.body.path).toMatch(/^assets\/shared\/hero-image-\d+\.jpe?g$/);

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
    expect(res.body.path).toMatch(/^assets\/en\/hero-image-\d+\.png$/);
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
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/images.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/editor/images.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/editor/images.routes.ts
import { Router } from 'express';
import multer from 'multer';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readContent, writeContent, getProjectDir } from '../../services/projectStore';
import { optimizeImage } from '../../services/imageService';
import { slugify } from '../../utils/slugify';
import { SHARED_IMAGE_KEY } from '../../config/constants';

export interface ImagesRouterDeps {
  projectsRoot: string;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export function createImagesRouter(deps: ImagesRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/images',
    upload.single('image'),
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!req.file) {
        throw new HttpError(400, 'MISSING_FILE', 'Image requise (champ "image")');
      }
      const { key, lang } = req.body as { key?: string; lang?: string };
      if (!key) {
        throw new HttpError(400, 'MISSING_KEY', 'Clé requise');
      }

      const { buffer, format } = await optimizeImage(req.file.buffer);
      const langFolder = lang || SHARED_IMAGE_KEY;
      const assetsDir = path.join(getProjectDir(slug, deps.projectsRoot), 'assets', langFolder);
      await fs.mkdir(assetsDir, { recursive: true });
      const filename = `${slugify(key)}-${Date.now()}.${format}`;
      await fs.writeFile(path.join(assetsDir, filename), buffer);

      const relativePath = `assets/${langFolder}/${filename}`;
      const content = await readContent(slug, deps.projectsRoot);
      const entry = content[key] || {};
      entry[lang ? lang : SHARED_IMAGE_KEY] = relativePath;
      content[key] = entry;
      await writeContent(slug, content, deps.projectsRoot);

      res.json({ ok: true, path: relativePath });
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/images.routes.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/editor/images.routes.ts tests/unit/images.routes.test.ts
git commit -m "feat: add editor image upload route (optimize, save, update content)"
```

---

### Task 9: Publish route

**Files:**
- Create: `src/routes/editor/publish.routes.ts`
- Test: `tests/unit/publish.routes.test.ts`

**Interfaces:**
- Consumes: `asyncHandler` from `src/middleware/errorHandler` (Plan 3a); `publishProject` from `src/services/publishService` (Task 7).
- Produces: `PublishRouterDeps { projectsRoot; netlifyApiToken }`, `createPublishRouter(deps): Router` (`POST /:slug/publish`) — consumed by `src/app.ts` (Task 10), mounted at `/api/edit` BEHIND `clientAuth`.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/publish.routes.test.ts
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
  it('publishes the site and returns the updated config', async () => {
    await writeConfig('le-basilic', config, projectsRoot);
    await writeContent('le-basilic', { 'hero.title': { fr: 'Bienvenue' } }, projectsRoot);
    const sourceDir = path.join(getProjectDir('le-basilic', projectsRoot), 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<h1 data-edit="hero.title">x</h1>', 'utf-8');

    vi.mocked(deploySite).mockResolvedValue({ deployId: 'd1', state: 'uploading', deployUrl: 'https://x.netlify.app' });

    const res = await request(buildApp()).post('/api/edit/le-basilic/publish');

    expect(res.status).toBe(200);
    expect(res.body.lastPublishedAt).not.toBeNull();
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/publish.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/editor/publish.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/editor/publish.routes.ts
import { Router } from 'express';
import { asyncHandler } from '../../middleware/errorHandler';
import { publishProject } from '../../services/publishService';

export interface PublishRouterDeps {
  projectsRoot: string;
  netlifyApiToken: string;
}

export function createPublishRouter(deps: PublishRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/publish',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const config = await publishProject(slug, deps.projectsRoot, deps.netlifyApiToken);
      res.json(config);
    })
  );

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/publish.routes.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/routes/editor/publish.routes.ts tests/unit/publish.routes.test.ts
git commit -m "feat: add editor publish route"
```

---

### Task 10: App assembly — wire the editor surface into `createApp`

**Files:**
- Modify: `src/app.ts`
- Modify: `tests/unit/app.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–9 (`createClientAuthMiddleware`, `createEditorAuthRouter`, `createContentRouter`, `createImagesRouter`, `createPublishRouter`, `createPagesRouter`).
- Produces: `AppConfig` gains `resendApiKey: string; resendFromEmail: string; publicBaseUrl: string` — consumed by `src/server.ts` (Task 11) and this task's own extended tests.

Read the current `src/app.ts` and `tests/unit/app.test.ts` first (both shown in full below, as they stood at the end of Plan 3a) to confirm they still match before editing — this task modifies both.

- [ ] **Step 1: Write the failing test**

The current `tests/unit/app.test.ts` (reproduced here so you can diff against the live file) ends with a `describe('createApp', ...)` block containing 7 `it(...)` cases and closes with `});`. Make these three changes:

1. Add two new imports at the top, alongside the existing ones:

```typescript
import { CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
import { signSession } from '../../src/utils/jwt';
```

2. In `buildApp()`, add three new fields to the `createApp({...})` config object (alongside the existing `secureCookies: false,`):

```typescript
    secureCookies: false,
    resendApiKey: 'fake-resend-key',
    resendFromEmail: 'no-reply@example.com',
    publicBaseUrl: 'http://localhost:3000',
```

3. Add four new `it(...)` cases inside the existing `describe('createApp', ...)` block, right before its closing `});`:

```typescript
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/app.test.ts`
Expected: FAIL — `createApp` doesn't accept the new config fields yet (TypeScript error) and `/edit/*`/`/api/edit/*` routes don't exist yet (404s where 200/401/403 are expected).

- [ ] **Step 3: Update the implementation**

The current `src/app.ts` (reproduced here so you can diff against the live file) has this exact structure — an import block, the `AppConfig` interface, and `createApp`'s body ending with the `/api` catch-all and `errorHandler`. Make these changes:

1. Add five new imports, alongside the existing ones:

```typescript
import { createClientAuthMiddleware } from './middleware/clientAuth';
import { createEditorAuthRouter } from './routes/editor/auth.routes';
import { createContentRouter } from './routes/editor/content.routes';
import { createImagesRouter } from './routes/editor/images.routes';
import { createPublishRouter } from './routes/editor/publish.routes';
import { createPagesRouter } from './routes/pages.routes';
```

2. Add three new fields to the `AppConfig` interface, alongside the existing ones:

```typescript
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
```

3. Inside `createApp`, right after the existing block that mounts `createExportRouter` (i.e. after the line `app.use('/api/admin/projects', adminAuth, createExportRouter({ projectsRoot: config.projectsRoot }));`) and BEFORE the existing `app.use('/api', (_req, _res, next) => { ... })` catch-all, insert:

```typescript
  app.use(
    createPagesRouter({
      projectsRoot: config.projectsRoot,
      sessionSecret: config.sessionSecret,
      secureCookies: config.secureCookies,
      publicDir: config.publicDir,
    })
  );

  app.use(
    '/api/edit',
    createEditorAuthRouter({
      projectsRoot: config.projectsRoot,
      resendApiKey: config.resendApiKey,
      resendFromEmail: config.resendFromEmail,
      publicBaseUrl: config.publicBaseUrl,
    })
  );

  const clientAuth = createClientAuthMiddleware(config.sessionSecret);
  app.use('/api/edit', clientAuth, createContentRouter({ projectsRoot: config.projectsRoot }));
  app.use('/api/edit', clientAuth, createImagesRouter({ projectsRoot: config.projectsRoot }));
  app.use(
    '/api/edit',
    clientAuth,
    createPublishRouter({ projectsRoot: config.projectsRoot, netlifyApiToken: config.netlifyApiToken })
  );
```

Note the existing `/api` catch-all (`app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', ...)));`) now also correctly catches any unmatched `/api/edit/*` path, since it's mounted after these new routers — no change needed there.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/app.test.ts`
Expected: PASS (11 tests: 7 original + 4 new).

- [ ] **Step 5: Commit**

```bash
git add src/app.ts tests/unit/app.test.ts
git commit -m "feat: wire the editor API surface into createApp"
```

---

### Task 11: Server bootstrap — add editor configuration

**Files:**
- Modify: `src/server.ts`
- Modify: `.env.example`

**Interfaces:**
- Consumes: `env.resendApiKey`, `env.resendFromEmail`, `env.publicBaseUrl` (Task 3, `AppEnv`); `AppConfig`'s new fields (Task 10).
- Produces: no new exported interface — this is the untested bootstrap entrypoint, same as Plan 3a's Task 13.

This task has no TDD cycle — verification is the full suite passing plus a manual smoke test.

- [ ] **Step 1: Update `src/server.ts`**

The current `src/server.ts`'s `createApp({...})` call (reproduced above in this plan's Task 10 context) needs three new fields added, alongside the existing ones:

```typescript
  // TODO: flip based on real HTTPS termination once Plan 5 (Docker/deployment) decides it
  secureCookies: false,
  resendApiKey: env.resendApiKey,
  resendFromEmail: env.resendFromEmail,
  publicBaseUrl: env.publicBaseUrl,
```

- [ ] **Step 2: Update `.env.example`**

Add `PUBLIC_BASE_URL` to the "Server" section:

```
# Server (used from Plan 3 onward)
PORT=3000
PUBLIC_BASE_URL=http://localhost:3000
```

- [ ] **Step 3: Run the full test suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: typecheck passes with no errors; all test files pass (Plan 1–3b's existing files plus this plan's 10 new/modified test files).

- [ ] **Step 4: Manually verify the editor surface boots and responds**

```bash
# Generate a real bcrypt hash for a throwaway admin password (the admin auth
# path isn't touched by this plan, but loadEnv still requires it):
node -e "require('bcrypt').hash('smoke-test-password', 12).then(h => console.log(h))"

# Create a scratch .env for this manual check only (do not commit it):
cat > .env <<'EOF'
SESSION_SECRET=smoke-test-secret
ADMIN_PASSWORD_HASH=<paste the hash printed above>
NETLIFY_API_TOKEN=unused-for-this-smoke-test
RESEND_API_KEY=unused-for-this-smoke-test
RESEND_FROM_EMAIL=no-reply@example.com
PUBLIC_BASE_URL=http://localhost:3000
PORT=3000
EOF

npm run dev &
sleep 2

# The editor page itself must be public (no session needed to load the HTML):
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/edit/nonexistent-project
# Expected: 200 (serves public/editor/index.html regardless of the slug — that
# file won't exist until Plan 4b, so this will actually 404 until then; if so,
# note it as expected and move on rather than treating it as a smoke-test failure)

# A protected editor API route must reject an unauthenticated request:
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/edit/nonexistent-project/content
# Expected: 401

# Requesting a magic link for a nonexistent project must still return ok:true
# (same-response security property) and must NOT attempt to call Resend for
# a project/email that doesn't exist:
curl -s -X POST http://localhost:3000/api/edit/nonexistent-project/request-link \
  -H "Content-Type: application/json" -d '{"email":"nobody@example.com"}'
# Expected: {"ok":true}

# Stop the dev server and clean up the scratch file:
kill %1
rm -f .env
```

Confirm each expected output above actually appeared before proceeding. The `/edit/nonexistent-project` check is explicitly allowed to 404 at this stage (Plan 4b hasn't created `public/editor/index.html` yet) — do not treat that specific case as a failure; the two API checks (401 and the same-response `{"ok":true}`) are what this task is actually verifying, since they don't depend on Plan 4b's files.

Confirm the dev server process is stopped (check with `jobs` or `ps` if unsure) and `.env` is deleted before finishing.

- [ ] **Step 5: Commit**

```bash
git add src/server.ts .env.example
git commit -m "feat: wire editor environment configuration into server bootstrap"
```

---

## What Plan 4a does not cover

No client editor UI (`public/editor/*`) — that's Plan 4b, which will consume this API from the browser (an iframe showing the live site, inline `contenteditable` editing, an image-upload button, a language-tab switcher, and a "Publier" button) exactly as Plan 3b consumed Plan 3a's admin API. No Docker packaging — that's Plan 5. This plan's deliverable is a fully unit-tested (`supertest`-driven) Express client API, with the cross-project isolation property (the core security guarantee of the whole multi-tenant design) proven by tests at every layer that touches it: the middleware itself (Task 2), and the composed app (Task 10).
