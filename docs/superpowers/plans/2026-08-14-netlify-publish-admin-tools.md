# Netlify Publish & Admin Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy a newly created project's site automatically, and give the admin a Netlify deploy-status badge plus "Publish" and "Open editor" buttons on the project detail page, so retrying a publish or debugging the editor no longer requires the client magic-link flow.

**Architecture:** All four pieces reuse existing services with no new abstractions: `createProject` gains the same generate→zip→deploy sequence `publishService.publishProject` already runs; a new `POST /:slug/publish` admin route calls that same `publishProject`; a new `GET /:slug/edit-session` admin route mints the same kind of client-session JWT the magic-link `/edit/:slug/verify` route already issues. The badge is a pure frontend render of data the API already returns.

**Tech Stack:** Express + TypeScript (backend), vanilla JS + `fetch` (admin frontend), Vitest + Supertest (tests). No new dependencies.

## Global Constraints

- Admin/editor UI copy is in English (per commit `7d575e2`, "translate admin/editor UI ... to English") — every new UI string in this plan must be English, matching neighboring copy exactly where one already exists (e.g. reuse `editor.js`'s exact publish-status strings).
- No new npm dependencies — every task reuses functions/services that already exist in the codebase.
- `npm test` and `npm run typecheck` must both pass after every task.
- Any new admin route taking a `:slug` param must 404 via `HttpError(404, 'PROJECT_NOT_FOUND', ...)` for an unknown project, guarded by `projectExists(slug, deps.projectsRoot)` — the existing convention in `src/routes/admin/projects.routes.ts` (see the `GET`, `PATCH`, `DELETE` handlers).

---

## File Structure

| File | Change |
|---|---|
| `src/services/adminProjectService.ts` | `createProject` gains a best-effort initial deploy (generate → zip → deploy) after `createSite` |
| `tests/unit/adminProjectService.test.ts` | Mock `deploySite` with a default success; assert `lastPublishedAt`/`dist/` on success; new test for non-fatal deploy failure |
| `tests/unit/projects.routes.test.ts` | Mock `deploySite` (now exercised transitively via `createProject`); new describe blocks for `POST /:slug/publish` and `GET /:slug/edit-session` |
| `src/routes/admin/projects.routes.ts` | New `POST /:slug/publish` and `GET /:slug/edit-session` routes; `ProjectsRouterDeps` gains `sessionSecret`/`secureCookies` |
| `src/app.ts` | Pass `sessionSecret`/`secureCookies` into `projectsDeps` |
| `public/admin/project.html` | Netlify badge markup, Publish button + status, Open editor link |
| `public/admin/js/project-detail.js` | Populate badge, wire Publish button, populate Open editor link href |
| `public/admin/js/admin-api.js` | New `publishProject(slug)` client method |

---

### Task 1: Auto-deploy on project creation

**Files:**
- Modify: `src/services/adminProjectService.ts:102-158` (the `createProject` function)
- Test: `tests/unit/adminProjectService.test.ts`
- Test: `tests/unit/projects.routes.test.ts`

**Interfaces:**
- Consumes: `generateSite(options: GenerateSiteOptions): Promise<void>` (`src/services/siteGenerator.ts`, already imported in `adminProjectService.ts`), `zipDirectory(dirPath: string): Promise<Buffer>` (`src/services/zipService.ts`, already imported), `deploySite(siteId: string, zipBuffer: Buffer, apiToken: string): Promise<NetlifyDeployResult>` (`src/services/netlifyClient.ts`, already imported).
- Produces: `createProject(...)` now resolves with `config.lastPublishedAt` set to an ISO timestamp on a successful initial deploy, or `null` if the deploy failed (deploy failure never rejects `createProject` itself — only a `createSite` failure does, unchanged from today).

- [ ] **Step 1: Write the failing test for a successful initial deploy**

In `tests/unit/adminProjectService.test.ts`, update the `createProject` describe block's `beforeEach` to also reset and default-mock `deploySite`:

```ts
  beforeEach(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-create-'));
    projectsRoot = path.join(root, 'projects');
    await fs.mkdir(projectsRoot, { recursive: true });
    registryPath = path.join(root, 'projects.json');
    stagingParent = path.join(root, 'staging');
    await fs.mkdir(stagingParent, { recursive: true });
    vi.mocked(createSite).mockReset();
    vi.mocked(deploySite).mockReset();
    vi.mocked(deploySite).mockResolvedValue({
      deployId: 'deploy-1',
      state: 'uploading',
      deployUrl: 'https://le-basilic.netlify.app',
    });
  });
```

Then extend the existing `'moves the staged source, creates the Netlify site, and persists config/content/registry'` test with these assertions right before the final `await expect(fs.access(...)).rejects.toThrow();` line:

```ts
    expect(config.lastPublishedAt).not.toBeNull();
    expect(vi.mocked(deploySite)).toHaveBeenCalledWith('site-1', expect.any(Buffer), 'fake-token');

    const distHtml = await fs.readFile(path.join(projectsRoot, 'le-basilic', 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('Bienvenue');
    expect(distHtml).not.toContain('data-edit');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts -t "moves the staged source"`
Expected: FAIL — `config.lastPublishedAt` is `null` and `projects/le-basilic/dist/index.html` doesn't exist, because `createProject` doesn't deploy yet.

- [ ] **Step 3: Implement the initial deploy in `createProject`**

In `src/services/adminProjectService.ts`, replace:

```ts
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
```

with:

```ts
  const site = await createSite(slug, netlifyApiToken);

  let lastPublishedAt: string | null = null;
  try {
    const distDir = path.join(buildDir, 'dist');
    await generateSite({
      sourceDir: buildSourceDir,
      outDir: distDir,
      content,
      languages,
      defaultLanguage,
    });
    const zipBuffer = await zipDirectory(distDir);
    await deploySite(site.siteId, zipBuffer, netlifyApiToken);
    lastPublishedAt = new Date().toISOString();
  } catch (err) {
    // The Netlify site already exists at this point (createSite succeeded), so
    // failing the whole creation over a flaky first deploy would strand the
    // project in .creating/ with a leaked, empty Netlify site and no way for
    // the admin to recover it short of a manual filesystem fix. Instead, leave
    // lastPublishedAt null and let creation finish — the admin can retry from
    // the "Publish" button (see Task 3).
    console.warn(`Initial deploy failed for project "${slug}":`, err);
  }

  const config: ProjectConfig = {
    name,
    slug,
    createdAt: new Date().toISOString(),
    languages,
    defaultLanguage,
    authorizedEmails,
    netlify: site,
    lastPublishedAt,
  };
```

No new imports are needed — `generateSite`, `zipDirectory`, and `deploySite` are already imported at the top of the file.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS — all `createProject` tests green, including the new assertions.

- [ ] **Step 5: Write the failing test for a non-fatal deploy failure**

Add this test inside the `describe('createProject', ...)` block in `tests/unit/adminProjectService.test.ts`, after the `'leaves no phantom project directory...'` test:

```ts
  it('creates the project successfully even when the initial deploy fails, leaving lastPublishedAt null', async () => {
    const stagingId = randomBytes(16).toString('hex');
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
    vi.mocked(deploySite).mockRejectedValueOnce(new Error('Netlify unavailable'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const config = await createProject({
      stagingId,
      stagingRoot: stagingParent,
      projectsRoot,
      registryPath,
      name: 'Le Basilic',
      languages: ['fr'],
      defaultLanguage: 'fr',
      authorizedEmails: [],
      content: { 'hero.title': { fr: 'Bienvenue' } },
      netlifyApiToken: 'fake-token',
    });

    expect(config.lastPublishedAt).toBeNull();
    expect(config.netlify).toEqual({
      siteId: 'site-1',
      siteName: 'le-basilic',
      url: 'https://le-basilic.netlify.app',
    });
    expect(await projectExists('le-basilic', projectsRoot)).toBe(true);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });
```

- [ ] **Step 6: Run the test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts -t "even when the initial deploy fails"`
Expected: FAIL if Step 3 wasn't applied yet, or PASS already if it was (Step 3 already implements the non-fatal try/catch). Since Step 3 was already done in this task, this step should already PASS — run it to confirm the new test is correct and green, not to find a red state.

- [ ] **Step 7: Run the full test file to verify everything passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS — all tests, including the two new/updated ones.

- [ ] **Step 8: Fix the sibling route test so it no longer hits the real Netlify API**

`tests/unit/projects.routes.test.ts` exercises `POST /api/admin/projects`, which now calls the real `deploySite` transitively through `createProject` — but that file's `vi.mock('../../src/services/netlifyClient', ...)` only mocks `createSite`. Without this fix, that test would attempt a real network call. Replace:

```ts
vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
}));
import { createSite } from '../../src/services/netlifyClient';
```

with:

```ts
vi.mock('../../src/services/netlifyClient', () => ({
  createSite: vi.fn(),
  deploySite: vi.fn(),
}));
import { createSite, deploySite } from '../../src/services/netlifyClient';
```

And replace the `beforeEach` body:

```ts
  vi.mocked(createSite).mockReset();
});
```

with:

```ts
  vi.mocked(createSite).mockReset();
  vi.mocked(deploySite).mockReset();
  vi.mocked(deploySite).mockResolvedValue({
    deployId: 'deploy-1',
    state: 'uploading',
    deployUrl: 'https://le-basilic.netlify.app',
  });
});
```

- [ ] **Step 9: Run the full test suite**

Run: `npm test`
Expected: PASS — all 34+ test files green.

- [ ] **Step 10: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 11: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts tests/unit/projects.routes.test.ts
git commit -m "feat: deploy a project's site automatically on creation

Reuses the same generate/zip/deploy sequence publishProject already
runs. A failed initial deploy no longer fails project creation (the
Netlify site already exists by that point) — it just leaves
lastPublishedAt null, recoverable via the admin Publish button."
```

---

### Task 2: Netlify deploy-status badge on the project detail page

**Files:**
- Modify: `public/admin/project.html`
- Modify: `public/admin/js/project-detail.js`

**Interfaces:**
- Consumes: `config.netlify.siteId` and `config.netlify.siteName` (`src/types/project.ts`, already returned by `GET /api/admin/projects/:slug`, unchanged by this task).

- [ ] **Step 1: Add the badge markup**

In `public/admin/project.html`, replace:

```html
    <p><a id="live-url-link" href="#" target="_blank" rel="noopener" hidden>View live site →</a></p>
    <p><a id="editor-link" href="#">Client editor link →</a></p>
```

with:

```html
    <p><a id="live-url-link" href="#" target="_blank" rel="noopener" hidden>View live site →</a></p>
    <p id="netlify-badge-wrap" hidden>
      <a id="netlify-badge-link" href="#" target="_blank" rel="noopener">
        <img id="netlify-badge-img" src="" alt="Netlify deploy status" />
      </a>
    </p>
    <p><a id="editor-link" href="#">Client editor link →</a></p>
```

- [ ] **Step 2: Populate the badge from `loadProject()`**

In `public/admin/js/project-detail.js`, replace:

```js
  const liveLink = document.getElementById('live-url-link');
  if (config.netlify && config.netlify.url) {
    liveLink.href = config.netlify.url;
    liveLink.hidden = false;
  }
```

with:

```js
  const liveLink = document.getElementById('live-url-link');
  if (config.netlify && config.netlify.url) {
    liveLink.href = config.netlify.url;
    liveLink.hidden = false;
  }

  if (config.netlify) {
    document.getElementById('netlify-badge-link').href =
      `https://app.netlify.com/projects/${encodeURIComponent(config.netlify.siteName)}/deploys`;
    document.getElementById('netlify-badge-img').src =
      `https://api.netlify.com/api/v1/badges/${encodeURIComponent(config.netlify.siteId)}/deploy-status`;
    document.getElementById('netlify-badge-wrap').hidden = false;
  }
```

- [ ] **Step 3: Typecheck (no TS in this task, but keep the habit consistent)**

Run: `npm run typecheck`
Expected: no errors (this task only touches static HTML/vanilla JS, so this is a no-op check that nothing else broke).

- [ ] **Step 4: Manual verification in the browser**

There is no existing frontend test harness for `public/admin/js/*.js` (none of `dashboard.js`, `new-project.js`, `project-detail.js` have unit tests today) — verify manually:

1. `npm run dev`, log into `/admin`, open any project with a Netlify site (`config.netlify` non-null).
2. Confirm an image badge appears under "View live site →", and that it loads (not a broken-image icon) — the Netlify badges endpoint returns a real SVG even for sites you don't administer, so it should render regardless of which Netlify account owns the site.
3. Click the badge: it should open `https://app.netlify.com/projects/<siteName>/deploys` in a new tab.
4. For a project with `netlify: null` (if any exist) — check the row simply omits the badge (no broken layout, no JS error in the console).

- [ ] **Step 5: Commit**

```bash
git add public/admin/project.html public/admin/js/project-detail.js
git commit -m "feat: show a Netlify deploy-status badge on the project detail page"
```

---

### Task 3: "Publish" button in the admin

**Files:**
- Modify: `src/routes/admin/projects.routes.ts`
- Test: `tests/unit/projects.routes.test.ts`
- Modify: `public/admin/project.html`
- Modify: `public/admin/js/admin-api.js`
- Modify: `public/admin/js/project-detail.js`

**Interfaces:**
- Consumes: `publishProject(slug: string, projectsRoot: string, netlifyApiToken: string): Promise<ProjectConfig>` (`src/services/publishService.ts`, existing, already used by the client-facing publish route).
- Produces: `POST /api/admin/projects/:slug/publish` → `200` with the full `ProjectConfig` body on success, `404 PROJECT_NOT_FOUND` for an unknown slug, `409 NO_NETLIFY_SITE` if the project has no Netlify site (bubbled up from `publishProject` via the existing `HttpError`/`errorHandler` pipeline, unchanged).

- [ ] **Step 1: Write the failing route test**

In `tests/unit/projects.routes.test.ts`, add this describe block after the existing `describe('DELETE /api/admin/projects/:slug', ...)` block:

```ts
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/projects.routes.test.ts -t "POST /api/admin/projects/:slug/publish"`
Expected: FAIL — 404 (route doesn't exist yet).

- [ ] **Step 3: Implement the route**

In `src/routes/admin/projects.routes.ts`, add the import:

```ts
import { publishProject } from '../../services/publishService';
```

next to the existing `import { scanUploadedZip, createProject, deleteProject } from '../../services/adminProjectService';`.

Then add the route right after the `DELETE /:slug` handler (before `return router;`):

```ts
  router.post(
    '/:slug/publish',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await publishProject(slug, deps.projectsRoot, deps.netlifyApiToken);
      res.json(config);
    })
  );
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/projects.routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Add the "Publish" button markup**

In `public/admin/project.html`, replace:

```html
    <p><a id="editor-link" href="#">Client editor link →</a></p>

    <section class="card">
      <h3>Configuration</h3>
```

with:

```html
    <p><a id="editor-link" href="#">Client editor link →</a></p>
    <p>
      <button id="publish-btn" type="button">Publish</button>
      <span id="publish-status" class="muted" hidden></span>
    </p>

    <section class="card">
      <h3>Configuration</h3>
```

- [ ] **Step 6: Add the `publishProject` client method**

In `public/admin/js/admin-api.js`, replace:

```js
    deleteProject: (slug) => request(`/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
```

with:

```js
    deleteProject: (slug) => request(`/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
    publishProject: (slug) => request(`/projects/${encodeURIComponent(slug)}/publish`, { method: 'POST' }),
```

- [ ] **Step 7: Wire the button**

In `public/admin/js/project-detail.js`, replace:

```js
loadProject().catch((err) => {
  console.error(err);
  document
    .querySelector('main')
    .insertAdjacentHTML('afterbegin', `<p class="error">${AdminApi.escapeHtml(err.message)}</p>`);
});
```

with:

```js
document.getElementById('publish-btn').addEventListener('click', async () => {
  const btn = document.getElementById('publish-btn');
  const status = document.getElementById('publish-status');
  btn.disabled = true;
  status.hidden = false;
  status.className = 'muted';
  status.textContent = 'Publishing…';
  try {
    await AdminApi.publishProject(slug);
    status.className = 'success';
    status.textContent = 'Site is up to date ✅';
    await loadProject();
  } catch (err) {
    status.className = 'error';
    status.textContent = 'Publishing failed. Please try again in a moment.';
  } finally {
    btn.disabled = false;
  }
});

loadProject().catch((err) => {
  console.error(err);
  document
    .querySelector('main')
    .insertAdjacentHTML('afterbegin', `<p class="error">${AdminApi.escapeHtml(err.message)}</p>`);
});
```

(The status strings match `public/editor/js/editor.js`'s existing publish button exactly, per the Global Constraints English-copy rule.)

- [ ] **Step 8: Run the full test suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS, no errors.

- [ ] **Step 9: Manual verification in the browser**

1. `npm run dev`, open a project's admin detail page.
2. Click "Publish" — button disables, status shows "Publishing…", then "Site is up to date ✅", and "Last published" / the Netlify badge (Task 2) refresh.
3. Temporarily break `netlifyApiToken` (or point at a project with no `config.netlify`) to confirm the error path shows "Publishing failed. Please try again in a moment." and the button re-enables.

- [ ] **Step 10: Commit**

```bash
git add src/routes/admin/projects.routes.ts tests/unit/projects.routes.test.ts public/admin/project.html public/admin/js/admin-api.js public/admin/js/project-detail.js
git commit -m "feat: add a Publish button to the admin project page

Lets the admin retry a publish (e.g. after a failed initial deploy)
without going through the client magic-link flow."
```

---

### Task 4: "Open editor" button in the admin (bypasses the magic-link)

**Files:**
- Modify: `src/routes/admin/projects.routes.ts`
- Modify: `src/app.ts`
- Test: `tests/unit/projects.routes.test.ts`
- Modify: `public/admin/project.html`
- Modify: `public/admin/js/project-detail.js`

**Interfaces:**
- Consumes: `signSession<T>(payload: T, secret: string, expiresInSeconds: number, type: SessionType): string` (`src/utils/jwt.ts`), `CLIENT_SESSION_COOKIE` (`src/middleware/clientAuth.ts`), `SESSION_TTL_SECONDS` (`src/config/constants.ts`) — all existing, already used by `src/routes/pages.routes.ts`'s `/edit/:slug/verify` handler, which this route mirrors.
- Produces: `GET /api/admin/projects/:slug/edit-session` → sets the `cmstatic_client_session` cookie and `302`-redirects to `/edit/:slug` for a project that exists; `404 PROJECT_NOT_FOUND` otherwise.

- [ ] **Step 1: Write the failing route test**

In `tests/unit/projects.routes.test.ts`, add the import:

```ts
import { CLIENT_SESSION_COOKIE } from '../../src/middleware/clientAuth';
```

next to the existing `import type { ProjectConfig } from '../../src/types/project';`.

Update `buildApp()` to pass the two new deps:

```ts
function buildApp() {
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
    })
  );
  app.use(errorHandler);
  return app;
}
```

Then add this describe block, after the `describe('POST /api/admin/projects/:slug/publish', ...)` block added in Task 3:

```ts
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
    const cookies = res.headers['set-cookie'];
    expect(cookies.some((c) => c.startsWith(`${CLIENT_SESSION_COOKIE}=`))).toBe(true);
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(buildApp()).get('/api/admin/projects/unknown/edit-session');
    expect(res.status).toBe(404);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/projects.routes.test.ts -t "edit-session"`
Expected: FAIL to compile/run — `ProjectsRouterDeps` doesn't accept `sessionSecret`/`secureCookies` yet, and the route doesn't exist.

- [ ] **Step 3: Extend `ProjectsRouterDeps` and add the route**

In `src/routes/admin/projects.routes.ts`, add these imports next to the existing ones:

```ts
import { signSession } from '../../utils/jwt';
import { CLIENT_SESSION_COOKIE } from '../../middleware/clientAuth';
import { SESSION_TTL_SECONDS } from '../../config/constants';
```

Replace the `ProjectsRouterDeps` interface:

```ts
export interface ProjectsRouterDeps {
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
}
```

with:

```ts
export interface ProjectsRouterDeps {
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
  sessionSecret: string;
  secureCookies: boolean;
}
```

Then add the route right after the `POST /:slug/publish` handler added in Task 3 (before `return router;`):

```ts
  router.get(
    '/:slug/edit-session',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const sessionToken = signSession({ slug, email: 'admin' }, deps.sessionSecret, SESSION_TTL_SECONDS, 'client');
      res.cookie(CLIENT_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        secure: deps.secureCookies,
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });
      res.redirect(`/edit/${encodeURIComponent(slug)}`);
    })
  );
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/projects.routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire up the real deps in `app.ts`**

In `src/app.ts`, replace:

```ts
  const projectsDeps = {
    projectsRoot: config.projectsRoot,
    registryPath: config.registryPath,
    stagingRoot: config.stagingRoot,
    netlifyApiToken: config.netlifyApiToken,
  };
```

with:

```ts
  const projectsDeps = {
    projectsRoot: config.projectsRoot,
    registryPath: config.registryPath,
    stagingRoot: config.stagingRoot,
    netlifyApiToken: config.netlifyApiToken,
    sessionSecret: config.sessionSecret,
    secureCookies: config.secureCookies,
  };
```

- [ ] **Step 6: Run the full test suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS, no errors.

- [ ] **Step 7: Add the "Open editor" link markup**

In `public/admin/project.html`, replace:

```html
    <p><a id="editor-link" href="#">Client editor link →</a></p>
```

with:

```html
    <p><a id="editor-link" href="#">Client editor link →</a></p>
    <p><a id="open-editor-link" href="#" target="_blank" rel="noopener" class="secondary button">Open editor →</a></p>
```

- [ ] **Step 8: Populate the link href**

In `public/admin/js/project-detail.js`, replace:

```js
  document.getElementById('editor-link').href = `/edit/${encodeURIComponent(slug)}`;
  document.getElementById('editor-link').textContent = `/edit/${slug} →`;
```

with:

```js
  document.getElementById('editor-link').href = `/edit/${encodeURIComponent(slug)}`;
  document.getElementById('editor-link').textContent = `/edit/${slug} →`;
  document.getElementById('open-editor-link').href = `/api/admin/projects/${encodeURIComponent(slug)}/edit-session`;
```

- [ ] **Step 9: Manual verification in the browser**

1. `npm run dev`, log into `/admin`, open any project's detail page.
2. Click "Open editor →" — it should open a new tab, land on `/edit/<slug>` already showing the editor (not the login/email form), with the live preview iframe loaded and text fields editable inline.
3. Confirm the existing "Client editor link →" text is untouched (still just displays `/edit/<slug>` as plain informational text for sharing manually).

- [ ] **Step 10: Commit**

```bash
git add src/routes/admin/projects.routes.ts src/app.ts tests/unit/projects.routes.test.ts public/admin/project.html public/admin/js/project-detail.js
git commit -m "feat: add an Open editor button to the admin project page

Mints the same client-session JWT the magic-link /verify route issues,
scoped to the project, so the admin can jump straight into the editor
to reproduce a client-reported bug without requesting a magic link."
```

---

## Self-Review Notes

- **Spec coverage:** Part A → Task 1; Part B → Task 2; Part C → Task 3; Part D → Task 4. All four spec sections have a task.
- **Non-fatal deploy failure (Part A):** covered by Task 1 Step 5's test, matching the spec's exact requirement (`lastPublishedAt: null`, project still created, no exception propagates).
- **English UI copy constraint:** every new/changed string in Tasks 2–4 (`Publish`, `Publishing…`, `Site is up to date ✅`, `Publishing failed. Please try again in a moment.`, `Open editor →`, `Netlify deploy status`) is English; the publish-status strings are copied verbatim from `editor.js` rather than reworded.
- **`ProjectsRouterDeps` consistency:** Task 4 is the only task that changes its shape; Task 3's route only needs fields that already existed (`projectsRoot`, `netlifyApiToken`), so it doesn't touch the interface.
