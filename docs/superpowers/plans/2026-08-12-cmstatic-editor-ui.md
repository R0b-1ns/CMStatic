# CMStatic — Plan 4b/6 : UI Éditeur client (frontend)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `/edit/<slug>` browser-facing editor: magic-link login, a live-editing preview of the client's draft site loaded in an iframe with click-to-edit text and hover-to-upload images, language tabs, and a "Publier" button with real-time status — consuming the API built in Plan 4a.

**Architecture:** Mirrors Plan 3b's admin UI shape — static HTML + vanilla JS + one small CSS file, no build step, no framework (matches this codebase's established convention; Alpine.js was in the original design's stack table but Plan 3b never actually needed it, so this plan follows that precedent rather than introducing a new dependency). The one substantial addition beyond "just frontend": Plan 4a never built a way to render the client's *draft* (current `content.json`, not the published `dist/`) into viewable HTML, and the design spec is explicit that this UI must show that draft in an iframe rather than a plain page (`"Site chargé en iframe, édition au clic"`). This plan therefore adds one new backend service function and one new backend route — a preview renderer — before building the frontend that consumes it.

**Tech Stack:** Express 4, Cheerio (already a dependency, used for the new preview renderer), vanilla JS + `fetch`, Vitest + Supertest for the two new backend pieces. No test framework for the frontend — verified via `node --check` syntax validation plus manual/HTTP verification, matching Plan 3b's established convention.

## Global Constraints

- **The preview is a live rendering of the DRAFT, never `dist/`.** It renders `source/` + the CURRENT `content.json` on every request, in memory — it never reads or writes `dist/`, which continues to represent only the last state actually published to Netlify (this is the same invariant Plan 1's `siteGenerator.renderHtmlForLanguage` comment already anticipated: *"Editor-only scripts... are injected client-side into a preview iframe only"*).
- **The preview keeps `data-edit`/`data-edit-img` attributes** (unlike the publish-time renderer, which strips them) — the injected editor script needs them to find which elements are editable. This is the one behavioral difference from `renderHtmlForLanguage`; the two must not be conflated into one function with silently different output shapes depending on caller.
- **The preview is served from a nested path** (`/api/edit/:slug/preview/:lang/...`), not the site's real domain root, so any ROOT-RELATIVE (leading `/`, not `//`) reference in the source HTML — `<link href="/css/x.css">`, `<img src="/img/y.png">`, `<a href="/about.html">`, and the freshly-computed `data-edit-img` src/background-image — must be rewritten to resolve back through that same nested path. Relative paths (no leading slash) already resolve correctly on their own, since the preview route serves `source/`'s files at matching relative paths under the same mount. **Known limitation, accepted for this plan:** root-relative URLs written *inside* a CSS file's own `url(...)` rules are not rewritten (only the HTML document is processed) — most static templates use relative paths within their own stylesheets for exactly this kind of portability, and rewriting CSS content would require a CSS parser, which is out of scope here.
- **The preview supports the whole site, not just one page.** `<a href>` navigation inside the iframe is rewritten the same way as other root-relative references, so clicking an internal link inside the preview loads the correctly-rendered next page in the same language — matching how `generateSite` (Plan 1) already treats every language as a full copy of `source/`, not just the homepage.
- **The preview must be reachable only by an authenticated, slug-matching client session** — same `clientAuth` gate as content/images/publish (Plan 4a), since the draft can contain unpublished edits and the cross-project isolation guarantee applies here exactly as everywhere else.
- **"Image différente par langue" (detach) reuses the existing `PATCH /content` endpoint** — no new backend endpoint needed. Detaching copies the image's current `shared` value into every configured language via one `PATCH` per language (leaving a harmless, unused `shared` key behind); `renderHtmlForLanguage`/`renderPreviewHtml` both already resolve `entry[lang]` before falling back to `entry[SHARED_IMAGE_KEY]`, so a per-language value always wins once set. Once detached, subsequent uploads for that image key include the active language, matching the images route's existing (Plan 4a) per-language upload support.
- **Autosave for text is continuous, not button-driven**, per the spec (`"Sauvegarde continue du brouillon"`): debounced while typing (800ms of inactivity) and unconditionally flushed on blur.
- **Zero technical jargon in client-facing copy** — no mention of JSON, Netlify, "build", "deploy", or HTTP status codes anywhere in the UI text. Error messages are plain-language ("La publication a échoué. Réessayez dans quelques instants." not "502 Bad Gateway").
- **The login/editor page is one static file regardless of auth state** (`public/editor/index.html`, unconditionally served by Plan 4a's `pages.routes.ts` `GET /edit/:slug`) — the frontend itself decides which view to show, by attempting `GET /api/edit/:slug/content` on load and falling back to the login form on a 401. This was already the deliberate design of Plan 4a's pages router; this plan does not change that route.
- **`?linkError=1`** (set by Plan 4a's `pages.routes.ts` verify-failure redirect) must show a plain-language message on the login form inviting the client to request a new link — never a raw error.

---

### Task 1: Preview rendering service

**Files:**
- Modify: `src/services/siteGenerator.ts`
- Test: `tests/unit/siteGeneratorPreview.test.ts`

**Interfaces:**
- Consumes: `ContentMap`, `LangCode` from `src/types/project` (existing); `SHARED_IMAGE_KEY` from `src/config/constants` (existing); `cheerio` (existing dependency).
- Produces: `renderPreviewHtml(html: string, content: ContentMap, lang: LangCode, defaultLanguage: LangCode, previewBasePath: string): string` — consumed by the preview route in Task 2. Does not change any existing export's signature or behavior (`renderHtmlForLanguage`, `generateSite`, `GenerateSiteOptions` are untouched).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/siteGeneratorPreview.test.ts
import { describe, it, expect } from 'vitest';
import { renderPreviewHtml } from '../../src/services/siteGenerator';
import type { ContentMap } from '../../src/types/project';

describe('renderPreviewHtml', () => {
  const content: ContentMap = {
    'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
    'hero.image': { shared: '/assets/shared/hero.jpg' },
  };

  it('substitutes content but keeps data-edit/data-edit-img attributes for the injected editor script', () => {
    const html = `<html><body><h1 data-edit="hero.title">x</h1><img data-edit-img="hero.image" src="old.jpg"></body></html>`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('data-edit="hero.title"');
    expect(result).toContain('data-edit-img="hero.image"');
    expect(result).toContain('Bienvenue');
  });

  it('falls back to the default language when the active language is missing', () => {
    const html = `<h1 data-edit="hero.title">x</h1>`;
    const result = renderPreviewHtml(html, content, 'km', 'fr', '/api/edit/le-basilic/preview/km');
    expect(result).toContain('Bienvenue');
  });

  it('rewrites root-relative link/script/img/a references to resolve through the preview base path', () => {
    const html = `<html><head><link rel="stylesheet" href="/css/style.css"><script src="/js/app.js"></script></head><body><img src="/img/logo.png"><a href="/about.html">About</a></body></html>`;
    const result = renderPreviewHtml(html, {}, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('href="/api/edit/le-basilic/preview/fr/css/style.css"');
    expect(result).toContain('src="/api/edit/le-basilic/preview/fr/js/app.js"');
    expect(result).toContain('src="/api/edit/le-basilic/preview/fr/img/logo.png"');
    expect(result).toContain('href="/api/edit/le-basilic/preview/fr/about.html"');
  });

  it('leaves relative, protocol-relative, and absolute-http references untouched', () => {
    const html = `<link href="css/style.css"><img src="//cdn.example.com/x.png"><a href="https://example.com">External</a>`;
    const result = renderPreviewHtml(html, {}, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('href="css/style.css"');
    expect(result).toContain('src="//cdn.example.com/x.png"');
    expect(result).toContain('href="https://example.com"');
  });

  it('rewrites the computed data-edit-img src through the preview base path', () => {
    const html = `<img data-edit-img="hero.image" src="placeholder.jpg">`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('src="/api/edit/le-basilic/preview/fr/assets/shared/hero.jpg"');
  });

  it('rewrites a background-image style on a non-img data-edit-img element', () => {
    const html = `<div data-edit-img="hero.image" style="background-image: url(old.jpg);"></div>`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('/api/edit/le-basilic/preview/fr/assets/shared/hero.jpg');
  });

  it('leaves an entirely unknown data-edit-img key untouched rather than blanking it', () => {
    const html = `<img data-edit-img="unknown.key" src="placeholder.jpg">`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('src="placeholder.jpg"');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node_modules/.bin/vitest run tests/unit/siteGeneratorPreview.test.ts`
Expected: FAIL — `renderPreviewHtml` is not exported yet.

- [ ] **Step 3: Write the implementation**

Read the current `src/services/siteGenerator.ts` first to confirm it still matches — it should have exactly the four exports `renderHtmlForLanguage`, `GenerateSiteOptions`, `generateSite`, plus the two private helpers `walkHtmlFiles` and `injectLanguageSwitcher`. Add the following new code at the end of the file (after `generateSite`), without modifying anything above it:

```typescript
/**
 * Rewrites a root-relative URL (leading "/", not "//") to be prefixed with
 * the preview's own base path, so it resolves back through the preview
 * route's static-serving branch instead of jumping to the CMStatic app's
 * actual domain root. Relative URLs (no leading slash), protocol-relative
 * ("//...") URLs, and absolute (http://...) URLs are left untouched.
 */
function prefixRootRelative(url: string, previewBasePath: string): string {
  if (!url || !url.startsWith('/') || url.startsWith('//')) return url;
  return `${previewBasePath}${url}`;
}

function rewriteRootRelativeReferences(
  $: ReturnType<typeof cheerio.load>,
  previewBasePath: string
): void {
  $('link[href]').each((_, el) => {
    const value = $(el).attr('href');
    if (value) $(el).attr('href', prefixRootRelative(value, previewBasePath));
  });
  $('script[src]').each((_, el) => {
    const value = $(el).attr('src');
    if (value) $(el).attr('src', prefixRootRelative(value, previewBasePath));
  });
  $('img[src]').each((_, el) => {
    const value = $(el).attr('src');
    if (value) $(el).attr('src', prefixRootRelative(value, previewBasePath));
  });
  $('a[href]').each((_, el) => {
    const value = $(el).attr('href');
    if (value) $(el).attr('href', prefixRootRelative(value, previewBasePath));
  });
  $('[style*="background-image"]').each((_, el) => {
    const style = $(el).attr('style') ?? '';
    const rewritten = style.replace(
      /background-image:\s*url\((['"]?)([^)'"]*)\1\)/gi,
      (_match, quote: string, url: string) =>
        `background-image: url(${quote}${prefixRootRelative(url, previewBasePath)}${quote})`
    );
    $(el).attr('style', rewritten);
  });
}

/**
 * Renders one page for the live-editing preview iframe: same text/image
 * substitution as `renderHtmlForLanguage`, but keeps the `data-edit`/
 * `data-edit-img` attributes (the injected editor script needs them to find
 * editable elements) and rewrites root-relative asset/link references to
 * resolve back through the preview route's own base path, since the preview
 * is served from a nested path rather than the site's real domain root.
 */
export function renderPreviewHtml(
  html: string,
  content: ContentMap,
  lang: LangCode,
  defaultLanguage: LangCode,
  previewBasePath: string
): string {
  const $ = cheerio.load(html);

  rewriteRootRelativeReferences($, previewBasePath);

  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key || !(key in content)) return;
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key || !(key in content)) return;
    const entry = content[key];
    const rawSrc = entry[lang] || entry[SHARED_IMAGE_KEY] || entry[defaultLanguage] || '';
    const src = prefixRootRelative(rawSrc, previewBasePath);
    if ($(el).is('img')) {
      $(el).attr('src', src);
    } else {
      const existingStyle = $(el).attr('style') ?? '';
      const withoutBg = existingStyle.replace(/background-image:\s*url\([^)]*\);?/gi, '').trim();
      $(el).attr('style', `${withoutBg} background-image: url("${src}");`.trim());
    }
  });

  return $.html();
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node_modules/.bin/vitest run tests/unit/siteGeneratorPreview.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Run the existing siteGenerator suite to confirm no regression**

Run: `node_modules/.bin/vitest run tests/unit/siteGenerator.test.ts`
Expected: PASS, unchanged — this task never modified `renderHtmlForLanguage`, `generateSite`, or their helpers.

- [ ] **Step 6: Commit**

```bash
git add src/services/siteGenerator.ts tests/unit/siteGeneratorPreview.test.ts
git commit -m "feat: add live-editing preview renderer (keeps data-edit attrs, rewrites root-relative refs)"
```

---

### Task 2: Preview route

**Files:**
- Create: `src/routes/editor/preview.routes.ts`
- Test: `tests/unit/preview.routes.test.ts`
- Modify: `src/app.ts`
- Modify: `tests/unit/app.test.ts`

**Interfaces:**
- Consumes: `asyncHandler`, `HttpError` from `src/middleware/errorHandler` (existing); `readConfig`, `readContent`, `getProjectDir` from `src/services/projectStore` (existing); `renderPreviewHtml` from `src/services/siteGenerator` (Task 1).
- Produces: `PreviewRouterDeps { projectsRoot: string }`, `createPreviewRouter(deps): Router` (`GET /:slug/preview/:lang` and `GET /:slug/preview/:lang/*`) — consumed by `src/app.ts`, mounted at `/api/edit` BEHIND the existing `clientAuth` guard (Plan 4a's `app.use('/api/edit/:slug', clientAuth)`), same protection level as content/images/publish.

- [ ] **Step 1: Write the failing test**

```typescript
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
    expect(res.text).toBe('fake-image-bytes');
  });

  it('rejects a path-traversal attempt with 400', async () => {
    await seedProject();
    const res = await request(buildApp()).get('/api/edit/le-basilic/preview/fr/..%2f..%2f..%2fetc%2fpasswd');
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node_modules/.bin/vitest run tests/unit/preview.routes.test.ts`
Expected: FAIL — `Cannot find module '../../src/routes/editor/preview.routes'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/routes/editor/preview.routes.ts
import { Router } from 'express';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readConfig, readContent, getProjectDir } from '../../services/projectStore';
import { renderPreviewHtml } from '../../services/siteGenerator';

export interface PreviewRouterDeps {
  projectsRoot: string;
}

/** Resolves `requested` under `baseDir`, rejecting anything that escapes it. */
function resolveSafePreviewPath(baseDir: string, requested: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(baseDir, requested);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new HttpError(400, 'INVALID_PATH', 'Chemin invalide');
  }
  return resolved;
}

export function createPreviewRouter(deps: PreviewRouterDeps): Router {
  const router = Router();

  const handler = asyncHandler(async (req, res) => {
    const { slug, lang } = req.params as { slug: string; lang: string };
    const requestedRaw = (req.params[0] as string | undefined) || '';
    const requested = requestedRaw || 'index.html';
    const projectDir = getProjectDir(slug, deps.projectsRoot);

    if (requested.startsWith('assets/')) {
      const assetsDir = path.join(projectDir, 'assets');
      const filePath = resolveSafePreviewPath(assetsDir, requested.slice('assets/'.length));
      res.sendFile(filePath);
      return;
    }

    const sourceDir = path.join(projectDir, 'source');
    const filePath = resolveSafePreviewPath(sourceDir, requested);

    if (!requested.endsWith('.html')) {
      res.sendFile(filePath);
      return;
    }

    const config = await readConfig(slug, deps.projectsRoot);
    const activeLang = config.languages.includes(lang) ? lang : config.defaultLanguage;
    const content = await readContent(slug, deps.projectsRoot);
    const rawHtml = await fs.readFile(filePath, 'utf-8');
    const previewBasePath = `/api/edit/${encodeURIComponent(slug)}/preview/${encodeURIComponent(activeLang)}`;
    const rendered = renderPreviewHtml(rawHtml, content, activeLang, config.defaultLanguage, previewBasePath);
    const injected = rendered.replace(
      '</body>',
      `<link rel="stylesheet" href="/editor/css/inject.css">` +
        `<script>window.__CMSTATIC_SLUG__=${JSON.stringify(slug)};window.__CMSTATIC_LANG__=${JSON.stringify(activeLang)};</script>` +
        `<script src="/editor/js/editor-api.js"></script>` +
        `<script src="/editor/js/inject/editable.js"></script></body>`
    );
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(injected);
  });

  router.get('/:slug/preview/:lang', handler);
  router.get('/:slug/preview/:lang/*', handler);

  return router;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node_modules/.bin/vitest run tests/unit/preview.routes.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Wire the preview router into `createApp`**

Read the current `src/app.ts` first to confirm it still matches — it should have exactly the mounts left by Plan 4a's final fix wave: `createPagesRouter`, `createEditorAuthRouter` (public), then `app.use('/api/edit/:slug', clientAuth)` followed by `createContentRouter`/`createImagesRouter`/`createPublishRouter`. Add one new import, alongside the existing ones:

```typescript
import { createPreviewRouter } from './routes/editor/preview.routes';
```

Add one new mount, alongside the three existing protected-router mounts (order among these four doesn't matter, since they all sit behind the same `clientAuth` guard — add it after the `createPublishRouter` mount, before the `/api` catch-all):

```typescript
  app.use('/api/edit', createPreviewRouter({ projectsRoot: config.projectsRoot }));
```

- [ ] **Step 6: Add a composed-app happy-path test for the preview route**

Read the current `tests/unit/app.test.ts` first to confirm it still matches. It has a `describe('with a valid matching client session', ...)` block (added by Plan 4a's final fix wave) containing a `projectConfig` fixture object, a `clientCookie()` helper, a `seedProject()` helper (writes `projectConfig`, writes `{ 'hero.title': { fr: 'Bienvenue' } }` as content, and creates `source/index.html` with `<h1 data-edit="hero.title">x</h1>`), and three tests (`content` GET, `images` POST, `publish` POST), in that order, closing with two `});` before the outer `describe('createApp', ...)` closes. Add one more test at the end of that inner block, immediately after the existing `'accepts POST /api/edit/:slug/publish with 200'` test and before its closing `});`:

```typescript
    it('allows a valid matching session to reach the preview route and renders substituted content', async () => {
      await seedProject();

      const res = await request(buildApp())
        .get('/api/edit/le-basilic/preview/fr/index.html')
        .set('Cookie', clientCookie());

      expect(res.status).toBe(200);
      expect(res.text).toContain('Bienvenue');
      expect(res.text).toContain('data-edit="hero.title"');
    });
```

This reuses the block's existing `seedProject()`/`clientCookie()` helpers exactly as the three sibling tests do — no new imports or fixtures needed.

- [ ] **Step 7: Run the full test suite**

Run: `node_modules/.bin/vitest run`
Expected: PASS, all files green, one more test than before.

- [ ] **Step 8: Commit**

```bash
git add src/routes/editor/preview.routes.ts tests/unit/preview.routes.test.ts src/app.ts tests/unit/app.test.ts
git commit -m "feat: add authenticated live-editing preview route"
```

---

### Task 3: Editor CSS

**Files:**
- Create: `public/editor/css/editor.css`

**Interfaces:**
- Consumes: nothing (pure CSS).
- Produces: class names consumed by `public/editor/index.html` (Task 5): `.topbar`, `.brand`, `.topbar-actions`, `.btn`, `.btn-primary`, `.publish-status` (+ `--pending`/`--success`/`--error` modifiers), `.login-view`, `.login-form`, `.login-message`, `.editor-view`, `.lang-tabs`, `.lang-tab` (+ `.active`), `.preview-wrapper`, `.preview-frame`.

- [ ] **Step 1: Write the file**

```css
/* public/editor/css/editor.css */
:root {
  --color-bg: #f7f7f8;
  --color-surface: #ffffff;
  --color-border: #e2e2e6;
  --color-text: #1c1c1f;
  --color-muted: #6b6b74;
  --color-primary: #2d5bff;
  --color-primary-hover: #1e46d6;
  --color-danger: #d92d20;
  --color-success: #12805c;
  --radius: 8px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  height: 100%;
  background: var(--color-bg);
  color: var(--color-text);
  line-height: 1.5;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.brand {
  font-weight: 600;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.btn {
  font: inherit;
  padding: 8px 16px;
  border: none;
  border-radius: var(--radius);
  cursor: pointer;
}

.btn-primary {
  background: var(--color-primary);
  color: #fff;
}
.btn-primary:hover {
  background: var(--color-primary-hover);
}
.btn-primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.publish-status {
  font-size: 14px;
}
.publish-status--pending {
  color: var(--color-muted);
}
.publish-status--success {
  color: var(--color-success);
}
.publish-status--error {
  color: var(--color-danger);
}

.login-view {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: calc(100vh - 57px);
  padding: 24px;
}

.login-form {
  width: 100%;
  max-width: 360px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  padding: 32px;
}

.login-form label {
  display: block;
  margin: 16px 0 6px;
  font-size: 14px;
}

.login-form input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font: inherit;
}

.login-form .btn {
  width: 100%;
  margin-top: 20px;
}

.login-message {
  margin-top: 16px;
  font-size: 14px;
  color: var(--color-muted);
}

.editor-view {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 57px);
}

.lang-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 24px;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.lang-tab {
  font: inherit;
  padding: 6px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  cursor: pointer;
}

.lang-tab.active {
  background: var(--color-primary);
  color: #fff;
  border-color: var(--color-primary);
}

.preview-wrapper {
  flex: 1;
  padding: 16px;
}

.preview-frame {
  width: 100%;
  height: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: #fff;
}
```

- [ ] **Step 2: Verify no build step breaks it**

This file has no syntax to validate beyond being loaded successfully by a browser — verification happens visually in Task 7's manual walkthrough.

- [ ] **Step 3: Commit**

```bash
git add public/editor/css/editor.css
git commit -m "feat: add editor page stylesheet"
```

---

### Task 4: Editor API wrapper

**Files:**
- Create: `public/editor/js/editor-api.js`

**Interfaces:**
- Consumes: Plan 4a's `/api/edit/*` HTTP API.
- Produces: global `EditorApi` object — consumed by `public/editor/js/editor.js` (Task 5, loaded on the parent page) AND `public/editor/js/inject/editable.js` (Task 6, loaded inside the preview iframe) — this file is loaded via a `<script>` tag in BOTH contexts, so it must not assume it's running on the parent page (e.g. must not read `window.location.pathname` unconditionally without a fallback for the iframe context, where the URL is the preview route's path, not `/edit/<slug>`).

- [ ] **Step 1: Write the file**

```javascript
// public/editor/js/editor-api.js
const EditorApi = (() => {
  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Works on both the parent page (window.__CMSTATIC_SLUG__ is unset there,
  // so this falls back to parsing "/edit/<slug>" from the URL) and inside the
  // preview iframe (window.__CMSTATIC_SLUG__ is set by preview.routes.ts).
  function getSlug() {
    if (typeof window.__CMSTATIC_SLUG__ === 'string') return window.__CMSTATIC_SLUG__;
    const match = window.location.pathname.match(/^\/edit\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  }

  async function request(path, options = {}) {
    const res = await fetch(`/api/edit${path}`, {
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      credentials: 'same-origin',
    });

    const contentType = res.headers.get('content-type') || '';

    if (!res.ok) {
      let message = `Erreur ${res.status}`;
      if (contentType.includes('application/json')) {
        const data = await res.json();
        message = (data.error && data.error.message) || message;
      }
      const err = new Error(message);
      err.status = res.status;
      throw err;
    }

    if (contentType.includes('application/json')) {
      return res.json();
    }
    return res;
  }

  return {
    escapeHtml,
    getSlug,
    requestLink: (slug, email) =>
      request(`/${encodeURIComponent(slug)}/request-link`, {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    getContent: (slug) => request(`/${encodeURIComponent(slug)}/content`),
    saveField: (slug, key, lang, value) =>
      request(`/${encodeURIComponent(slug)}/content`, {
        method: 'PATCH',
        body: JSON.stringify({ key, lang, value }),
      }),
    uploadImage: (slug, formData) =>
      request(`/${encodeURIComponent(slug)}/images`, { method: 'POST', body: formData }),
    publish: (slug) => request(`/${encodeURIComponent(slug)}/publish`, { method: 'POST' }),
  };
})();
```

- [ ] **Step 2: Verify syntax**

Run: `node --check public/editor/js/editor-api.js`
Expected: no output (valid syntax).

- [ ] **Step 3: Commit**

```bash
git add public/editor/js/editor-api.js
git commit -m "feat: add EditorApi fetch wrapper for the editor frontend"
```

---

### Task 5: Editor page (login + orchestration)

**Files:**
- Create: `public/editor/index.html`
- Create: `public/editor/js/editor.js`

**Interfaces:**
- Consumes: `EditorApi` (Task 4, loaded via `<script>` tag before this file); Plan 4a's `pages.routes.ts` `GET /edit/:slug` (already serves this exact file, unconditionally, for any slug — no change needed there).
- Produces: the parent page's DOM structure (`#login-view`, `#editor-view`, `#lang-tabs`, `#preview-frame`, `#publish-btn`, `#publish-status`) — consumed only by this task's own `editor.js`; no other task reads these IDs.

- [ ] **Step 1: Write `public/editor/index.html`**

```html
<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Éditeur de site</title>
  <link rel="stylesheet" href="/editor/css/editor.css" />
</head>
<body>
  <header class="topbar">
    <span class="brand">Éditeur de site</span>
    <div class="topbar-actions">
      <span id="publish-status" class="publish-status" hidden></span>
      <button id="publish-btn" class="btn btn-primary" hidden>Publier</button>
    </div>
  </header>

  <main id="login-view" class="login-view">
    <form id="login-form" class="login-form">
      <h1>Connexion</h1>
      <p>Entrez votre email pour recevoir un lien de connexion.</p>
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required autocomplete="email" />
      <button type="submit" class="btn btn-primary">Envoyer le lien</button>
      <p id="login-message" class="login-message" hidden></p>
    </form>
  </main>

  <main id="editor-view" class="editor-view" hidden>
    <nav id="lang-tabs" class="lang-tabs" hidden></nav>
    <div class="preview-wrapper">
      <iframe id="preview-frame" class="preview-frame" title="Aperçu du site"></iframe>
    </div>
  </main>

  <script src="/editor/js/editor-api.js"></script>
  <script src="/editor/js/editor.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write `public/editor/js/editor.js`**

```javascript
// public/editor/js/editor.js
(function () {
  const slug = EditorApi.getSlug();
  const loginView = document.getElementById('login-view');
  const editorView = document.getElementById('editor-view');
  const loginForm = document.getElementById('login-form');
  const loginMessage = document.getElementById('login-message');
  const langTabs = document.getElementById('lang-tabs');
  const previewFrame = document.getElementById('preview-frame');
  const publishBtn = document.getElementById('publish-btn');
  const publishStatus = document.getElementById('publish-status');

  const state = { languages: [], defaultLanguage: '', activeLang: '' };

  function showLoginMessage(text) {
    loginMessage.textContent = text;
    loginMessage.hidden = false;
  }

  if (new URLSearchParams(window.location.search).get('linkError')) {
    showLoginMessage("Ce lien n'est plus valide ou a expiré. Demandez-en un nouveau ci-dessous.");
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = document.getElementById('email').value.trim();
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      await EditorApi.requestLink(slug, email);
      showLoginMessage('Vérifiez votre boîte mail : un lien de connexion vient de vous être envoyé.');
      loginForm.reset();
    } catch (err) {
      showLoginMessage('Une erreur est survenue. Réessayez dans quelques instants.');
    } finally {
      submitBtn.disabled = false;
    }
  });

  function renderLangTabs() {
    if (state.languages.length < 2) {
      langTabs.hidden = true;
      return;
    }
    langTabs.hidden = false;
    langTabs.innerHTML = state.languages
      .map(
        (lang) =>
          `<button type="button" class="lang-tab${lang === state.activeLang ? ' active' : ''}" data-lang="${EditorApi.escapeHtml(lang)}">${EditorApi.escapeHtml(lang.toUpperCase())}</button>`
      )
      .join('');
    langTabs.querySelectorAll('.lang-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeLang = btn.dataset.lang;
        renderLangTabs();
        loadPreview();
      });
    });
  }

  function loadPreview() {
    previewFrame.src = `/api/edit/${encodeURIComponent(slug)}/preview/${encodeURIComponent(state.activeLang)}/index.html`;
  }

  async function showEditor() {
    const data = await EditorApi.getContent(slug);
    state.languages = data.languages;
    state.defaultLanguage = data.defaultLanguage;
    state.activeLang = data.defaultLanguage;
    loginView.hidden = true;
    editorView.hidden = false;
    publishBtn.hidden = false;
    renderLangTabs();
    loadPreview();
  }

  publishBtn.addEventListener('click', async () => {
    publishBtn.disabled = true;
    publishStatus.hidden = false;
    publishStatus.className = 'publish-status publish-status--pending';
    publishStatus.textContent = 'Publication en cours...';
    try {
      const result = await EditorApi.publish(slug);
      publishStatus.className = 'publish-status publish-status--success';
      publishStatus.textContent = result.url ? `Site à jour ✅ (${result.url})` : 'Site à jour ✅';
    } catch (err) {
      publishStatus.className = 'publish-status publish-status--error';
      publishStatus.textContent = 'La publication a échoué. Réessayez dans quelques instants.';
    } finally {
      publishBtn.disabled = false;
    }
  });

  showEditor().catch(() => {
    loginView.hidden = false;
    editorView.hidden = true;
    publishBtn.hidden = true;
  });
})();
```

- [ ] **Step 3: Verify syntax**

Run: `node --check public/editor/js/editor.js`
Expected: no output (valid syntax).

- [ ] **Step 4: Commit**

```bash
git add public/editor/index.html public/editor/js/editor.js
git commit -m "feat: add editor page shell (login form, language tabs, publish status)"
```

---

### Task 6: Injected editor script (contenteditable text + image upload)

**Files:**
- Create: `public/editor/css/inject.css`
- Create: `public/editor/js/inject/editable.js`

**Interfaces:**
- Consumes: `EditorApi` (Task 4, loaded via a `<script>` tag injected by `preview.routes.ts` immediately before this file — see Task 2 Step 3); `window.__CMSTATIC_SLUG__`/`window.__CMSTATIC_LANG__` globals (set by the same injection point, Task 2 Step 3).
- Produces: nothing consumed by other tasks — this is a leaf script that runs entirely inside the preview iframe's own document.

- [ ] **Step 1: Write `public/editor/css/inject.css`**

```css
/* public/editor/css/inject.css — injected into the preview iframe only */
.cmstatic-editable {
  outline: 2px dashed transparent;
  outline-offset: 2px;
  transition: outline-color 0.15s ease;
  cursor: text;
}
.cmstatic-editable:hover,
.cmstatic-editable:focus {
  outline-color: #2d5bff;
}
.cmstatic-editable.cmstatic-save-error {
  outline-color: #d92d20;
}

.cmstatic-image-wrapper {
  position: relative;
  display: inline-block;
}

.cmstatic-editable-image {
  cursor: pointer;
}

.cmstatic-image-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(0, 0, 0, 0.45);
  opacity: 0;
  transition: opacity 0.15s ease;
  pointer-events: none;
}
.cmstatic-image-wrapper:hover .cmstatic-image-overlay,
.cmstatic-editable-image:hover > .cmstatic-image-overlay {
  opacity: 1;
  pointer-events: auto;
}

.cmstatic-image-btn {
  font: 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: #ffffff;
  color: #1c1c1f;
  cursor: pointer;
}
.cmstatic-image-btn--secondary {
  background: rgba(255, 255, 255, 0.85);
}
.cmstatic-image-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cmstatic-image-overlay.cmstatic-save-error {
  background: rgba(217, 45, 32, 0.6);
}
```

- [ ] **Step 2: Write `public/editor/js/inject/editable.js`**

```javascript
// public/editor/js/inject/editable.js — runs inside the preview iframe
(function () {
  const slug = window.__CMSTATIC_SLUG__;
  const lang = window.__CMSTATIC_LANG__;
  const SAVE_DEBOUNCE_MS = 800;
  let saveTimer = null;

  function saveTextNow(el, key) {
    clearTimeout(saveTimer);
    EditorApi.saveField(slug, key, lang, el.textContent.trim())
      .then(() => el.classList.remove('cmstatic-save-error'))
      .catch(() => el.classList.add('cmstatic-save-error'));
  }

  function setupTextField(el) {
    const key = el.getAttribute('data-edit');
    el.setAttribute('contenteditable', 'true');
    el.classList.add('cmstatic-editable');
    el.addEventListener('input', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveTextNow(el, key), SAVE_DEBOUNCE_MS);
    });
    el.addEventListener('blur', () => saveTextNow(el, key));
  }

  function buildImageOverlay(el, key) {
    const overlay = document.createElement('div');
    overlay.className = 'cmstatic-image-overlay';

    const uploadBtn = document.createElement('button');
    uploadBtn.type = 'button';
    uploadBtn.className = 'cmstatic-image-btn';
    uploadBtn.textContent = "Changer l'image";

    const detachBtn = document.createElement('button');
    detachBtn.type = 'button';
    detachBtn.className = 'cmstatic-image-btn cmstatic-image-btn--secondary';
    detachBtn.textContent = 'Image différente par langue';

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.style.display = 'none';

    uploadBtn.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const formData = new FormData();
      formData.append('image', file);
      formData.append('key', key);
      if (el.dataset.cmstaticDetached === 'true') {
        formData.append('lang', lang);
      }
      uploadBtn.disabled = true;
      try {
        const result = await EditorApi.uploadImage(slug, formData);
        overlay.classList.remove('cmstatic-save-error');
        if (el.tagName === 'IMG') {
          el.src = result.path;
        } else {
          el.style.backgroundImage = `url("${result.path}")`;
        }
      } catch (err) {
        overlay.classList.add('cmstatic-save-error');
      } finally {
        uploadBtn.disabled = false;
        fileInput.value = '';
      }
    });

    detachBtn.addEventListener('click', async () => {
      if (el.dataset.cmstaticDetached === 'true') return;
      detachBtn.disabled = true;
      try {
        const data = await EditorApi.getContent(slug);
        const entry = data.content[key] || {};
        const sharedSrc = entry.shared;
        if (sharedSrc) {
          await Promise.all(data.languages.map((l) => EditorApi.saveField(slug, key, l, sharedSrc)));
        }
        el.dataset.cmstaticDetached = 'true';
        detachBtn.textContent = 'Image détachée ✓';
        overlay.classList.remove('cmstatic-save-error');
      } catch (err) {
        overlay.classList.add('cmstatic-save-error');
      } finally {
        detachBtn.disabled = false;
      }
    });

    overlay.appendChild(uploadBtn);
    overlay.appendChild(detachBtn);
    overlay.appendChild(fileInput);
    return overlay;
  }

  function setupImageField(el) {
    const key = el.getAttribute('data-edit-img');
    el.classList.add('cmstatic-editable-image');
    if (el.tagName === 'IMG') {
      const wrapper = document.createElement('div');
      wrapper.className = 'cmstatic-image-wrapper';
      el.parentNode.insertBefore(wrapper, el);
      wrapper.appendChild(el);
      wrapper.appendChild(buildImageOverlay(el, key));
    } else {
      // Non-img elements (background-image via inline style) get the overlay
      // appended as their own child instead of being wrapped, so an existing
      // width/height/display style on the element itself is never disturbed.
      if (window.getComputedStyle(el).position === 'static') {
        el.style.position = 'relative';
      }
      el.appendChild(buildImageOverlay(el, key));
    }
  }

  document.querySelectorAll('[data-edit]').forEach(setupTextField);
  document.querySelectorAll('[data-edit-img]').forEach(setupImageField);
})();
```

- [ ] **Step 3: Verify syntax**

Run: `node --check public/editor/js/inject/editable.js`
Expected: no output (valid syntax).

- [ ] **Step 4: Commit**

```bash
git add public/editor/css/inject.css public/editor/js/inject/editable.js
git commit -m "feat: add injected editor script (contenteditable text, image upload, per-language detach)"
```

---

### Task 7: Static-serving verification and full manual walkthrough

**Files:** none created or modified — this task verifies Tasks 1-6 together.

**Interfaces:** none new.

- [ ] **Step 1: Run the full automated suite**

Run: `node_modules/.bin/vitest run && node_modules/.bin/tsc --noEmit`
Expected: all tests pass (Plan 1 through this plan's new files), typecheck clean.

- [ ] **Step 2: Verify every new static file is actually served**

```bash
node -e "require('bcrypt').hash('smoke-test-password', 12).then(h => console.log(h))"
```

Write a scratch `.env` (do not commit it) with `SESSION_SECRET`, `ADMIN_PASSWORD_HASH` (the hash just printed), `NETLIFY_API_TOKEN=unused-for-this-smoke-test`, `RESEND_API_KEY=unused-for-this-smoke-test`, `RESEND_FROM_EMAIL=no-reply@example.com`, `PUBLIC_BASE_URL=http://localhost:3000`, `PORT=3000`, then start `npm run dev` in the background.

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/editor/css/editor.css       # expect 200
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/editor/js/editor-api.js      # expect 200
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/editor/js/editor.js          # expect 200
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/editor/css/inject.css        # expect 200
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/editor/js/inject/editable.js # expect 200
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/edit/any-slug                # expect 200 (index.html, unconditional per Plan 4a)
```

- [ ] **Step 3: Seed a real project and exercise the full flow via curl (bypassing Resend for a locally-issued magic-link token)**

Write and run a small one-off script (delete it afterward) that uses the already-built services directly to seed a project and mint a usable session cookie without needing a real Resend send:

```javascript
// scratch-seed.mjs (temporary — delete after this task)
import { writeConfig, writeContent, getProjectDir } from './src/services/projectStore.ts';
import { upsertProjectSummary } from './src/services/projectRegistry.ts';
import { signSession } from './src/utils/jwt.ts';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const projectsRoot = path.join(process.cwd(), 'projects');
const registryPath = path.join(process.cwd(), 'projects.json');
const config = {
  name: 'Le Basilic (smoke test)',
  slug: 'le-basilic-smoke',
  createdAt: new Date().toISOString(),
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: null,
  lastPublishedAt: null,
};
await writeConfig('le-basilic-smoke', config, projectsRoot);
await writeContent(
  'le-basilic-smoke',
  { 'hero.title': { fr: 'Bienvenue chez Le Basilic', en: 'Welcome to Le Basilic' } },
  projectsRoot
);
const sourceDir = path.join(getProjectDir('le-basilic-smoke', projectsRoot), 'source');
await fs.mkdir(sourceDir, { recursive: true });
await fs.writeFile(
  path.join(sourceDir, 'index.html'),
  '<html><body><h1 data-edit="hero.title">placeholder</h1></body></html>',
  'utf-8'
);
await upsertProjectSummary(registryPath, config);

const sessionToken = signSession(
  { slug: 'le-basilic-smoke', email: 'client@lebasilic.fr' },
  process.env.SESSION_SECRET,
  86400,
  'client'
);
console.log('CMSTATIC_CLIENT_SESSION_COOKIE=' + sessionToken);
```

Run it with the same env as the dev server (`SESSION_SECRET=<value from the scratch .env>`), then use the printed cookie value directly:

```bash
curl -s http://localhost:3000/api/edit/le-basilic-smoke/preview/fr/index.html \
  --cookie "cmstatic_client_session=<printed-token>"
# Expected: 200, HTML containing "Bienvenue chez Le Basilic", data-edit="hero.title" still present,
# and the injected <link>/script tags for inject.css / editor-api.js / editable.js
```

- [ ] **Step 4: Full manual browser walkthrough**

Using the cookie minted in Step 3 (set it in the browser via devtools, or navigate to the printed magic-link-equivalent by directly calling `magicLinkStore.createToken` in the scratch script instead and visiting `/edit/le-basilic-smoke/verify?token=<that-token>` in a real browser to get the cookie set the normal way — prefer this second approach if the browser tooling is available, since it also exercises Plan 4a's verify route end-to-end):

1. Visit `/edit/le-basilic-smoke` — confirm the login form renders (no session yet).
2. Complete the verify flow (per the note above) — confirm the page switches to the editor view, showing FR/EN language tabs and the iframe.
3. In the iframe, click the `data-edit` heading, edit its text, click away (blur) — reload the page and re-check the iframe to confirm the edit persisted (via `GET /api/edit/le-basilic-smoke/content`, or simply reload `/edit/le-basilic-smoke` and confirm the iframe shows the edited text).
4. Switch to the EN tab — confirm the iframe reloads and shows English content (falling back to French for the still-untranslated `hero.title` per the fallback behavior already tested in Task 1).
5. Click "Publier" — confirm the status shows "Publication en cours..." then either a success or a clear, non-technical error message (a fake `NETLIFY_API_TOKEN` will correctly produce an error here — this confirms the error path renders in plain language, not raw JSON).

- [ ] **Step 5: Clean up**

Kill the background dev server, delete the scratch `.env`, delete `scratch-seed.mjs`, and delete the `projects/le-basilic-smoke/` directory and its `projects.json` entry created during this manual verification — none of this is meant to persist.

```bash
rm -rf projects/le-basilic-smoke
```

Confirm via `git status` that no scratch files or seeded project data remain staged or present before finishing this task.

---

## What Plan 4b does not cover

Multi-page navigation inside the preview is supported at the rendering level (Task 1/2), but this plan's frontend only wires the language-tab switcher to reload the iframe at `index.html` — it does not add any UI for jumping directly to a non-homepage page from the parent chrome (a client can still reach other pages by clicking an internal link inside the iframe itself, per the preview's link-rewriting). Docker packaging and VPS deployment remain Plan 5/6, unchanged by this plan.
