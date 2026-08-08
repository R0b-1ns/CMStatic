# CMStatic — Plan 1/5 : Socle backend (types, stockage, scan, génération, historique)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and unit-test the framework-independent core of CMStatic: project data types, JSON-file persistence (`config.json`/`content.json`/`projects.json`), the HTML scanner that bootstraps `content.json` from `[data-edit]`/`[data-edit-img]` markup, the Cheerio-based static site generator (multi-language, with fallback and language switcher), and the publish-history/rollback service.

**Architecture:** Plain TypeScript modules under `src/services`, `src/types`, `src/utils`, `src/config` — no Express, no HTTP, no external APIs yet (those come in Plans 2–5). Every function takes its file-system roots as explicit parameters (no hidden globals) so tests can point at temp directories. Cheerio does all HTML parsing/mutation.

**Tech Stack:** Node.js 20+, TypeScript (strict, ESM, `moduleResolution: Bundler`, run via `tsx` — no separate build step), Cheerio, Vitest.

## Global Constraints

- Node.js + TypeScript, Express (added in later plans) — dependencies minimal, no heavy front-end framework anywhere in this repo.
- No database — persistence is JSON files under `projects/<slug>/` plus a root `projects.json` registry.
- `content.json`: a text key maps to `{ "<lang>": "value" }`; an image key maps to `{ "shared": "path" }` by default, or `{ "<lang>": "path" }` per language once "detached".
- Missing or empty translation for a language → generation falls back to the default language's value; never emit an empty string silently.
- Publish history: keep at most **5** snapshots per project, oldest deleted first (FIFO).
- `projects/` is the only durable, non-reproducible data — treated as a mounted volume in later plans; nothing in this plan writes outside a directory it's explicitly given.
- Multi-language static output: one directory per language (`dist/<lang>/`), default language additionally served at the output root; a language switcher is injected into generated HTML only when more than one language is configured.

---

### Task 1: Project scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `.env.example`
- Create: `src/server.ts` (placeholder, replaced in Plan 3)
- Create directories: `src/config/`, `src/middleware/`, `src/routes/admin/`, `src/routes/editor/`, `src/services/`, `src/types/`, `src/utils/`, `public/admin/css/`, `public/admin/js/`, `public/editor/css/`, `public/editor/js/inject/`, `projects/`, `tests/unit/`, `tests/api/`, `scripts/`

**Interfaces:**
- Produces: an `npm test` command (Vitest) and `npm run typecheck` command (`tsc --noEmit`) that every later task in this plan relies on.

- [ ] **Step 1: Create the directory skeleton**

```bash
mkdir -p src/config src/middleware src/routes/admin src/routes/editor src/services src/types src/utils \
  public/admin/css public/admin/js public/editor/css public/editor/js/inject \
  projects tests/unit tests/api scripts
touch projects/.gitkeep
```

- [ ] **Step 2: Write `package.json`**

```json
{
  "name": "cmstatic",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20" },
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "start": "tsx src/server.ts",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "typescript": "^5.5.4",
    "tsx": "^4.16.2",
    "express": "^4.19.2",
    "cheerio": "^1.0.0",
    "jsonwebtoken": "^9.0.2",
    "bcrypt": "^5.1.1",
    "multer": "^1.4.5-lts.1",
    "sharp": "^0.33.4",
    "express-rate-limit": "^7.4.0",
    "dotenv": "^16.4.5",
    "adm-zip": "^0.5.14",
    "resend": "^3.5.0"
  },
  "devDependencies": {
    "vitest": "^2.0.5",
    "supertest": "^7.0.0",
    "@types/express": "^4.17.21",
    "@types/node": "^20.14.13",
    "@types/multer": "^1.4.11",
    "@types/jsonwebtoken": "^9.0.6",
    "@types/bcrypt": "^5.0.2",
    "@types/adm-zip": "^0.5.5",
    "@types/supertest": "^6.0.2"
  }
}
```

All dependencies for the whole app (Plans 1–5) are declared now since the stack is fully decided in the design spec; only Plan 1's subset is actually imported yet — that's expected and avoids editing `package.json` repeatedly across plans.

- [ ] **Step 3: Install dependencies**

Run: `npm install`
Expected: installs succeed, `node_modules/` and `package-lock.json` created (`sharp` may take a minute to fetch prebuilt binaries).

- [ ] **Step 4: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "Bundler",
    "lib": ["ES2022"],
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
    "noEmit": true
  },
  "include": ["src", "tests"]
}
```

`noEmit: true` because we run TypeScript directly via `tsx` (dev and prod) — `tsc` here is only used for type-checking, never for building output.

- [ ] **Step 5: Write `vitest.config.ts`**

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
```

- [ ] **Step 6: Write `.gitignore`**

```
node_modules/
projects/*
!projects/.gitkeep
.env
*.log
```

- [ ] **Step 7: Write `.env.example`**

```
# Session / Auth (used from Plan 2 onward)
SESSION_SECRET=changeme-generate-a-long-random-string
ADMIN_PASSWORD_HASH=

# Netlify (used from Plan 2 onward)
NETLIFY_API_TOKEN=

# Resend (used from Plan 2 onward)
RESEND_API_KEY=
RESEND_FROM_EMAIL=no-reply@example.com

# Server (used from Plan 3 onward)
PORT=3000
```

- [ ] **Step 8: Write a placeholder `src/server.ts`**

```typescript
console.log('CMStatic backend booting… (Plan 3 wires the real Express app here)');
```

- [ ] **Step 9: Verify the toolchain works**

Run: `npm run typecheck && npm test`
Expected: `typecheck` passes with no errors; `test` reports "no test files found" (or passes with 0 tests) — not a failure at this stage.

- [ ] **Step 10: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore .env.example src/server.ts projects/.gitkeep
git commit -m "chore: scaffold CMStatic project (TypeScript, Vitest, tsx)"
```

---

### Task 2: Core types and constants

**Files:**
- Create: `src/types/project.ts`
- Create: `src/config/constants.ts`

**Interfaces:**
- Produces: `ProjectConfig`, `NetlifyInfo`, `ContentMap`, `ProjectSummary`, `ProjectsRegistry`, `LangCode` types used by every service in this plan; `MAX_HISTORY`, `MAGIC_LINK_TTL_MS`, `SESSION_TTL_SECONDS`, `MAGIC_LINK_RATE_LIMIT_WINDOW_MS`, `MAGIC_LINK_RATE_LIMIT_MAX`, `MAX_IMAGE_WIDTH_PX` constants (only `MAX_HISTORY` is consumed within this plan, by Task 9; the rest are consumed starting Plan 2).

- [ ] **Step 1: Write `src/types/project.ts`**

```typescript
export type LangCode = string;

export interface NetlifyInfo {
  siteId: string;
  siteName: string;
  url: string;
}

export interface ProjectConfig {
  name: string;
  slug: string;
  createdAt: string;
  languages: LangCode[];
  defaultLanguage: LangCode;
  authorizedEmails: string[];
  netlify: NetlifyInfo | null;
  lastPublishedAt: string | null;
}

/**
 * A single content key maps language code -> value.
 * Text keys use real language codes ("fr", "en"...).
 * Image keys use "shared" for one image across all languages, or real
 * language codes once the client has detached a per-language image.
 */
export type ContentMap = Record<string, Record<string, string>>;

export interface ProjectSummary {
  slug: string;
  name: string;
  languages: LangCode[];
  createdAt: string;
  lastPublishedAt: string | null;
  liveUrl: string | null;
}

export interface ProjectsRegistry {
  projects: ProjectSummary[];
}
```

- [ ] **Step 2: Write `src/config/constants.ts`**

```typescript
export const MAX_HISTORY = 5;
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_SECONDS = 24 * 60 * 60;
export const MAGIC_LINK_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const MAGIC_LINK_RATE_LIMIT_MAX = 3;
export const MAX_IMAGE_WIDTH_PX = 2000;
```

- [ ] **Step 3: Verify it compiles**

Run: `npm run typecheck`
Expected: passes with no errors.

- [ ] **Step 4: Commit**

```bash
git add src/types/project.ts src/config/constants.ts
git commit -m "feat: add core project types and shared constants"
```

---

### Task 3: `slugify` utility

**Files:**
- Create: `src/utils/slugify.ts`
- Test: `tests/unit/slugify.test.ts`

**Interfaces:**
- Produces: `slugify(input: string): string`, used by the admin "new project" flow in Plan 3.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/slugify.test.ts
import { describe, it, expect } from 'vitest';
import { slugify } from '../../src/utils/slugify';

describe('slugify', () => {
  it('lowercases and hyphenates spaces', () => {
    expect(slugify('Restaurant Le Basilic')).toBe('restaurant-le-basilic');
  });

  it('strips accents', () => {
    expect(slugify('Café Été')).toBe('cafe-ete');
  });

  it('collapses non-alphanumeric runs into a single hyphen and trims edges', () => {
    expect(slugify('  Hello, World!! ')).toBe('hello-world');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/slugify.test.ts`
Expected: FAIL — `Cannot find module '../../src/utils/slugify'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/utils/slugify.ts
export function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/slugify.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/utils/slugify.ts tests/unit/slugify.test.ts
git commit -m "feat: add slugify utility"
```

---

### Task 4: `projectStore` — read/write `config.json` and `content.json`

**Files:**
- Create: `src/services/projectStore.ts`
- Test: `tests/unit/projectStore.test.ts`

**Interfaces:**
- Consumes: `ProjectConfig`, `ContentMap` from `src/types/project`.
- Produces: `getProjectDir(slug, projectsRoot): string`, `projectExists(slug, projectsRoot): Promise<boolean>`, `readConfig(slug, projectsRoot): Promise<ProjectConfig>`, `writeConfig(slug, config, projectsRoot): Promise<void>`, `readContent(slug, projectsRoot): Promise<ContentMap>`, `writeContent(slug, content, projectsRoot): Promise<void>` — all consumed by the admin/editor routes in Plans 3–4 and by Task 9 of this plan (`historyService` needs `getProjectDir`).

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/projectStore.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readConfig, writeConfig, readContent, writeContent, projectExists } from '../../src/services/projectStore';
import type { ProjectConfig } from '../../src/types/project';

let projectsRoot: string;

beforeEach(async () => {
  projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-projects-'));
});

afterEach(async () => {
  await fs.rm(projectsRoot, { recursive: true, force: true });
});

const sampleConfig: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: ['client@lebasilic.fr'],
  netlify: null,
  lastPublishedAt: null,
};

describe('writeConfig / readConfig', () => {
  it('round-trips a project config', async () => {
    await writeConfig('le-basilic', sampleConfig, projectsRoot);
    const result = await readConfig('le-basilic', projectsRoot);
    expect(result).toEqual(sampleConfig);
  });
});

describe('writeContent / readContent', () => {
  it('round-trips a content map', async () => {
    const content = { 'hero.title': { fr: 'Bienvenue' } };
    await writeContent('le-basilic', content, projectsRoot);
    const result = await readContent('le-basilic', projectsRoot);
    expect(result).toEqual(content);
  });
});

describe('projectExists', () => {
  it('returns false for an unknown slug and true after config is written', async () => {
    expect(await projectExists('le-basilic', projectsRoot)).toBe(false);
    await writeConfig('le-basilic', sampleConfig, projectsRoot);
    expect(await projectExists('le-basilic', projectsRoot)).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/projectStore.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/projectStore'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/projectStore.ts
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProjectConfig, ContentMap } from '../types/project';

export function getProjectDir(slug: string, projectsRoot: string): string {
  return path.join(projectsRoot, slug);
}

export async function projectExists(slug: string, projectsRoot: string): Promise<boolean> {
  try {
    await fs.access(getProjectDir(slug, projectsRoot));
    return true;
  } catch {
    return false;
  }
}

export async function readConfig(slug: string, projectsRoot: string): Promise<ProjectConfig> {
  const file = path.join(getProjectDir(slug, projectsRoot), 'config.json');
  const raw = await fs.readFile(file, 'utf-8');
  return JSON.parse(raw) as ProjectConfig;
}

export async function writeConfig(slug: string, config: ProjectConfig, projectsRoot: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config, null, 2), 'utf-8');
}

export async function readContent(slug: string, projectsRoot: string): Promise<ContentMap> {
  const file = path.join(getProjectDir(slug, projectsRoot), 'content.json');
  const raw = await fs.readFile(file, 'utf-8');
  return JSON.parse(raw) as ContentMap;
}

export async function writeContent(slug: string, content: ContentMap, projectsRoot: string): Promise<void> {
  const dir = getProjectDir(slug, projectsRoot);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'content.json'), JSON.stringify(content, null, 2), 'utf-8');
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/projectStore.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/projectStore.ts tests/unit/projectStore.test.ts
git commit -m "feat: add projectStore for config.json/content.json persistence"
```

---

### Task 5: `projectRegistry` — global `projects.json`

**Files:**
- Create: `src/services/projectRegistry.ts`
- Test: `tests/unit/projectRegistry.test.ts`

**Interfaces:**
- Consumes: `ProjectConfig`, `ProjectSummary`, `ProjectsRegistry` from `src/types/project`.
- Produces: `readRegistry(registryPath): Promise<ProjectsRegistry>`, `writeRegistry(registryPath, registry): Promise<void>`, `toSummary(config): ProjectSummary`, `upsertProjectSummary(registryPath, config): Promise<void>`, `removeProjectSummary(registryPath, slug): Promise<void>` — consumed by admin project routes in Plan 3.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/projectRegistry.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readRegistry, upsertProjectSummary, removeProjectSummary } from '../../src/services/projectRegistry';
import type { ProjectConfig } from '../../src/types/project';

let registryPath: string;

beforeEach(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-registry-'));
  registryPath = path.join(dir, 'projects.json');
});

afterEach(async () => {
  await fs.rm(path.dirname(registryPath), { recursive: true, force: true });
});

const config: ProjectConfig = {
  name: 'Le Basilic',
  slug: 'le-basilic',
  createdAt: '2026-06-01T10:00:00.000Z',
  languages: ['fr', 'en'],
  defaultLanguage: 'fr',
  authorizedEmails: [],
  netlify: { siteId: 'abc', siteName: 'le-basilic', url: 'https://le-basilic.netlify.app' },
  lastPublishedAt: null,
};

describe('readRegistry', () => {
  it('returns an empty project list when the file does not exist yet', async () => {
    const registry = await readRegistry(registryPath);
    expect(registry).toEqual({ projects: [] });
  });
});

describe('upsertProjectSummary', () => {
  it('adds a new project summary derived from the config', async () => {
    await upsertProjectSummary(registryPath, config);
    const registry = await readRegistry(registryPath);
    expect(registry.projects).toEqual([
      {
        slug: 'le-basilic',
        name: 'Le Basilic',
        languages: ['fr', 'en'],
        createdAt: '2026-06-01T10:00:00.000Z',
        lastPublishedAt: null,
        liveUrl: 'https://le-basilic.netlify.app',
      },
    ]);
  });

  it('updates an existing summary instead of duplicating it', async () => {
    await upsertProjectSummary(registryPath, config);
    await upsertProjectSummary(registryPath, { ...config, name: 'Le Basilic Renamed' });
    const registry = await readRegistry(registryPath);
    expect(registry.projects).toHaveLength(1);
    expect(registry.projects[0].name).toBe('Le Basilic Renamed');
  });
});

describe('removeProjectSummary', () => {
  it('removes a project by slug', async () => {
    await upsertProjectSummary(registryPath, config);
    await removeProjectSummary(registryPath, 'le-basilic');
    const registry = await readRegistry(registryPath);
    expect(registry.projects).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/projectRegistry.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/projectRegistry'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/projectRegistry.ts
import { promises as fs } from 'node:fs';
import type { ProjectConfig, ProjectSummary, ProjectsRegistry } from '../types/project';

export async function readRegistry(registryPath: string): Promise<ProjectsRegistry> {
  try {
    const raw = await fs.readFile(registryPath, 'utf-8');
    return JSON.parse(raw) as ProjectsRegistry;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { projects: [] };
    throw err;
  }
}

export async function writeRegistry(registryPath: string, registry: ProjectsRegistry): Promise<void> {
  await fs.writeFile(registryPath, JSON.stringify(registry, null, 2), 'utf-8');
}

export function toSummary(config: ProjectConfig): ProjectSummary {
  return {
    slug: config.slug,
    name: config.name,
    languages: config.languages,
    createdAt: config.createdAt,
    lastPublishedAt: config.lastPublishedAt,
    liveUrl: config.netlify?.url ?? null,
  };
}

export async function upsertProjectSummary(registryPath: string, config: ProjectConfig): Promise<void> {
  const registry = await readRegistry(registryPath);
  const summary = toSummary(config);
  const idx = registry.projects.findIndex((p) => p.slug === config.slug);
  if (idx === -1) registry.projects.push(summary);
  else registry.projects[idx] = summary;
  await writeRegistry(registryPath, registry);
}

export async function removeProjectSummary(registryPath: string, slug: string): Promise<void> {
  const registry = await readRegistry(registryPath);
  registry.projects = registry.projects.filter((p) => p.slug !== slug);
  await writeRegistry(registryPath, registry);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/projectRegistry.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/projectRegistry.ts tests/unit/projectRegistry.test.ts
git commit -m "feat: add projectRegistry for the global projects.json index"
```

---

### Task 6: `scanner` — extract `[data-edit]`/`[data-edit-img]` into an initial `ContentMap`

**Files:**
- Create: `src/services/scanner.ts`
- Test: `tests/unit/scanner.test.ts`

**Interfaces:**
- Consumes: `ContentMap` from `src/types/project`.
- Produces: `ScanResult { content: ContentMap; textKeys: string[]; imageKeys: string[] }` and `scanHtml(html: string, defaultLanguage: string): ScanResult` — consumed by the admin "new project" route in Plan 3.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/scanner.test.ts
import { describe, it, expect } from 'vitest';
import { scanHtml } from '../../src/services/scanner';

describe('scanHtml', () => {
  it('extracts data-edit text keys with current text as the default-language value', () => {
    const html = `<html><body><h1 data-edit="hero.title">Bienvenue</h1></body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.textKeys).toEqual(['hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
  });

  it('extracts data-edit-img keys as shared image entries', () => {
    const html = `<html><body><img data-edit-img="hero.image" src="hero.jpg" /></body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.imageKeys).toEqual(['hero.image']);
    expect(result.content['hero.image']).toEqual({ shared: 'hero.jpg' });
  });

  it('handles multiple keys and trims whitespace from text', () => {
    const html = `
      <html><body>
        <h1 data-edit="hero.title">  Bienvenue  </h1>
        <p data-edit="hero.subtitle">Cuisine</p>
        <img data-edit-img="about.image" src="about.jpg" />
      </body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.textKeys).toEqual(['hero.title', 'hero.subtitle']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.image']).toEqual({ shared: 'about.jpg' });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/scanner.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/scanner'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/scanner.ts
import * as cheerio from 'cheerio';
import type { ContentMap } from '../types/project';

export interface ScanResult {
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

export function scanHtml(html: string, defaultLanguage: string): ScanResult {
  const $ = cheerio.load(html);
  const content: ContentMap = {};
  const textKeys: string[] = [];
  const imageKeys: string[] = [];

  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    textKeys.push(key);
    content[key] = { [defaultLanguage]: $(el).text().trim() };
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key) return;
    imageKeys.push(key);
    const src = $(el).is('img') ? ($(el).attr('src') ?? '') : '';
    content[key] = { shared: src };
  });

  return { content, textKeys, imageKeys };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/scanner.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/scanner.ts tests/unit/scanner.test.ts
git commit -m "feat: add HTML scanner for data-edit/data-edit-img extraction"
```

---

### Task 7: `siteGenerator` — inject content for one language

**Files:**
- Create: `src/services/siteGenerator.ts`
- Test: `tests/unit/siteGenerator.test.ts`

**Interfaces:**
- Consumes: `ContentMap`, `LangCode` from `src/types/project`.
- Produces: `renderHtmlForLanguage(html: string, content: ContentMap, lang: LangCode, defaultLanguage: LangCode): string` — consumed by Task 8 (multi-language generation) and, in Plan 4, by the live in-memory editor preview.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/siteGenerator.test.ts
import { describe, it, expect } from 'vitest';
import { renderHtmlForLanguage } from '../../src/services/siteGenerator';

describe('renderHtmlForLanguage', () => {
  const content = {
    'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
    'hero.subtitle': { fr: 'Cuisine méditerranéenne', en: '' },
    'hero.image': { shared: 'assets/hero.jpg' },
  };

  it('injects the text value for the requested language', () => {
    const html = `<h1 data-edit="hero.title">placeholder</h1>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Welcome');
    expect(result).not.toContain('data-edit');
  });

  it('falls back to the default language when the translation is missing or empty', () => {
    const html = `<p data-edit="hero.subtitle">placeholder</p>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Cuisine méditerranéenne');
  });

  it('sets the img src from a shared image entry', () => {
    const html = `<img data-edit-img="hero.image" src="old.jpg" />`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('src="assets/hero.jpg"');
    expect(result).not.toContain('data-edit-img');
  });

  it('sets background-image on non-img elements', () => {
    const html = `<div data-edit-img="hero.image" style="height:200px;"></div>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('background-image: url(assets/hero.jpg)');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/siteGenerator.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/siteGenerator'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/siteGenerator.ts
import * as cheerio from 'cheerio';
import type { ContentMap, LangCode } from '../types/project';

export function renderHtmlForLanguage(
  html: string,
  content: ContentMap,
  lang: LangCode,
  defaultLanguage: LangCode
): string {
  const $ = cheerio.load(html);

  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    const entry = content[key] ?? {};
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    $(el).removeAttr('data-edit');
  });

  $('[data-edit-img]').each((_, el) => {
    const key = $(el).attr('data-edit-img');
    if (!key) return;
    const entry = content[key] ?? {};
    const src = entry[lang] || entry.shared || entry[defaultLanguage] || '';
    if ($(el).is('img')) {
      $(el).attr('src', src);
    } else {
      const existingStyle = $(el).attr('style') ?? '';
      const withoutBg = existingStyle.replace(/background-image:\s*url\([^)]*\);?/i, '').trim();
      $(el).attr('style', `${withoutBg} background-image: url(${src});`.trim());
    }
    $(el).removeAttr('data-edit-img');
  });

  return $.html();
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/siteGenerator.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/siteGenerator.ts tests/unit/siteGenerator.test.ts
git commit -m "feat: add single-language HTML content injection"
```

---

### Task 8: `siteGenerator` — multi-language directory output and language switcher

**Files:**
- Modify: `src/services/siteGenerator.ts`
- Modify: `tests/unit/siteGenerator.test.ts`

**Interfaces:**
- Consumes: `renderHtmlForLanguage` (Task 7, same file), `ContentMap`, `LangCode` from `src/types/project`.
- Produces: `GenerateSiteOptions { sourceDir: string; outDir: string; content: ContentMap; languages: LangCode[]; defaultLanguage: LangCode }` and `generateSite(options: GenerateSiteOptions): Promise<void>` — consumed by the publish flow in Plan 4 (writes `dist/`) and by the export-zip route in Plan 3.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/siteGenerator.test.ts` (update the top imports to add the new ones, then add the new `describe` block below the existing one):

```typescript
// Updated imports at the top of tests/unit/siteGenerator.test.ts:
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { renderHtmlForLanguage, generateSite } from '../../src/services/siteGenerator';

// ... keep the existing `describe('renderHtmlForLanguage', ...)` block as-is, then add:

describe('generateSite', () => {
  let sourceDir: string;
  let outParent: string;
  let outDir: string;

  beforeEach(async () => {
    sourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-src-'));
    outParent = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-out-'));
    outDir = path.join(outParent, 'dist');
    await fs.writeFile(
      path.join(sourceDir, 'index.html'),
      `<html><body><h1 data-edit="hero.title">placeholder</h1></body></html>`,
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(sourceDir, { recursive: true, force: true });
    await fs.rm(outParent, { recursive: true, force: true });
  });

  it('writes the default language at the output root and other languages in subfolders', async () => {
    const content = { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' } };
    await generateSite({ sourceDir, outDir, content, languages: ['fr', 'en'], defaultLanguage: 'fr' });

    const rootHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(rootHtml).toContain('Bienvenue');

    const enHtml = await fs.readFile(path.join(outDir, 'en', 'index.html'), 'utf-8');
    expect(enHtml).toContain('Welcome');
  });

  it('injects a language switcher only when more than one language is configured', async () => {
    await generateSite({
      sourceDir,
      outDir,
      content: { 'hero.title': { fr: 'Bienvenue' } },
      languages: ['fr'],
      defaultLanguage: 'fr',
    });
    const singleLangHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(singleLangHtml).not.toContain('data-cmstatic-lang-switcher');

    await generateSite({
      sourceDir,
      outDir,
      content: { 'hero.title': { fr: 'Bienvenue', en: 'Welcome' } },
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
    });
    const multiLangHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(multiLangHtml).toContain('data-cmstatic-lang-switcher');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/siteGenerator.test.ts`
Expected: FAIL — `generateSite is not exported` (or similar) from `../../src/services/siteGenerator`.

- [ ] **Step 3: Extend the implementation**

Append to `src/services/siteGenerator.ts` (below the existing `renderHtmlForLanguage`, add the `node:fs`/`node:path` imports to the top of the file):

```typescript
// Add to the top imports of src/services/siteGenerator.ts:
import { promises as fs } from 'node:fs';
import path from 'node:path';

// Append below renderHtmlForLanguage:

export interface GenerateSiteOptions {
  sourceDir: string;
  outDir: string;
  content: ContentMap;
  languages: LangCode[];
  defaultLanguage: LangCode;
}

async function walkHtmlFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkHtmlFiles(full, base)));
    } else if (entry.name.endsWith('.html')) {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

function injectLanguageSwitcher(
  html: string,
  languages: LangCode[],
  currentLang: LangCode,
  defaultLanguage: LangCode
): string {
  if (languages.length < 2) return html;
  const $ = cheerio.load(html);
  const links = languages
    .map((lang) => {
      const href = lang === defaultLanguage ? '/index.html' : `/${lang}/index.html`;
      const active = lang === currentLang ? ' data-active="true"' : '';
      return `<a href="${href}"${active}>${lang.toUpperCase()}</a>`;
    })
    .join('');
  $('body').prepend(`<nav data-cmstatic-lang-switcher>${links}</nav>`);
  return $.html();
}

export async function generateSite(options: GenerateSiteOptions): Promise<void> {
  const { sourceDir, outDir, content, languages, defaultLanguage } = options;
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const htmlFiles = await walkHtmlFiles(sourceDir);

  for (const lang of languages) {
    const langDir = lang === defaultLanguage ? outDir : path.join(outDir, lang);
    await fs.cp(sourceDir, langDir, { recursive: true });

    for (const relFile of htmlFiles) {
      const rawHtml = await fs.readFile(path.join(sourceDir, relFile), 'utf-8');
      let rendered = renderHtmlForLanguage(rawHtml, content, lang, defaultLanguage);
      rendered = injectLanguageSwitcher(rendered, languages, lang, defaultLanguage);
      await fs.writeFile(path.join(langDir, relFile), rendered, 'utf-8');
    }
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/siteGenerator.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/siteGenerator.ts tests/unit/siteGenerator.test.ts
git commit -m "feat: add multi-language static site generation with language switcher"
```

---

### Task 9: `historyService` — publish snapshots and rollback

**Files:**
- Create: `src/services/historyService.ts`
- Test: `tests/unit/historyService.test.ts`

**Interfaces:**
- Consumes: `ContentMap` from `src/types/project`, `MAX_HISTORY` from `src/config/constants`.
- Produces: `snapshotContent(projectDir: string, content: ContentMap): Promise<string>`, `listHistory(projectDir: string): Promise<string[]>`, `rotateHistory(projectDir: string, max?: number): Promise<void>`, `readHistorySnapshot(projectDir: string, filename: string): Promise<ContentMap>` — consumed by the publish and rollback routes in Plan 4/3.

- [ ] **Step 1: Write the failing test**

```typescript
// tests/unit/historyService.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { snapshotContent, listHistory, rotateHistory, readHistorySnapshot } from '../../src/services/historyService';

let projectDir: string;

beforeEach(async () => {
  projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-history-'));
});

afterEach(async () => {
  await fs.rm(projectDir, { recursive: true, force: true });
});

describe('snapshotContent', () => {
  it('writes a JSON snapshot file into history/', async () => {
    const content = { 'hero.title': { fr: 'Bonjour' } };
    const filename = await snapshotContent(projectDir, content);
    const raw = await fs.readFile(path.join(projectDir, 'history', filename), 'utf-8');
    expect(JSON.parse(raw)).toEqual(content);
  });
});

describe('rotateHistory', () => {
  it('keeps only the most recent snapshots up to the given max', async () => {
    const dir = path.join(projectDir, 'history');
    await fs.mkdir(dir, { recursive: true });
    const names = [
      '2026-01-01T00-00-00-000Z-aa.json',
      '2026-01-02T00-00-00-000Z-bb.json',
      '2026-01-03T00-00-00-000Z-cc.json',
      '2026-01-04T00-00-00-000Z-dd.json',
      '2026-01-05T00-00-00-000Z-ee.json',
      '2026-01-06T00-00-00-000Z-ff.json',
      '2026-01-07T00-00-00-000Z-gg.json',
    ];
    for (const name of names) {
      await fs.writeFile(path.join(dir, name), '{}', 'utf-8');
    }
    await rotateHistory(projectDir, 5);
    const remaining = await fs.readdir(dir);
    expect(remaining.sort()).toEqual(names.slice(2).sort());
  });
});

describe('listHistory', () => {
  it('returns filenames sorted most-recent first', async () => {
    await snapshotContent(projectDir, { a: { fr: '1' } });
    await snapshotContent(projectDir, { a: { fr: '2' } });
    const files = await listHistory(projectDir);
    expect(files).toHaveLength(2);
    expect(files[0] >= files[1]).toBe(true);
  });
});

describe('readHistorySnapshot', () => {
  it('round-trips a snapshot', async () => {
    const content = { 'x.y': { fr: 'z' } };
    const filename = await snapshotContent(projectDir, content);
    const result = await readHistorySnapshot(projectDir, filename);
    expect(result).toEqual(content);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/historyService.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/historyService'`.

- [ ] **Step 3: Write the implementation**

```typescript
// src/services/historyService.ts
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ContentMap } from '../types/project';
import { MAX_HISTORY } from '../config/constants';

function historyDir(projectDir: string): string {
  return path.join(projectDir, 'history');
}

function timestampFilename(date = new Date()): string {
  const iso = date.toISOString().replace(/[:.]/g, '-');
  const suffix = randomBytes(2).toString('hex');
  return `${iso}-${suffix}.json`;
}

export async function snapshotContent(projectDir: string, content: ContentMap): Promise<string> {
  const dir = historyDir(projectDir);
  await fs.mkdir(dir, { recursive: true });
  const filename = timestampFilename();
  await fs.writeFile(path.join(dir, filename), JSON.stringify(content, null, 2), 'utf-8');
  await rotateHistory(projectDir);
  return filename;
}

export async function listHistory(projectDir: string): Promise<string[]> {
  const dir = historyDir(projectDir);
  try {
    const files = await fs.readdir(dir);
    return files.filter((f) => f.endsWith('.json')).sort().reverse();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export async function rotateHistory(projectDir: string, max: number = MAX_HISTORY): Promise<void> {
  const files = await listHistory(projectDir);
  const toDelete = files.slice(max);
  await Promise.all(toDelete.map((f) => fs.unlink(path.join(historyDir(projectDir), f))));
}

export async function readHistorySnapshot(projectDir: string, filename: string): Promise<ContentMap> {
  const raw = await fs.readFile(path.join(historyDir(projectDir), filename), 'utf-8');
  return JSON.parse(raw) as ContentMap;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/historyService.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Run the full test suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: typecheck passes with no errors; all test files pass (slugify, projectStore, projectRegistry, scanner, siteGenerator, historyService).

- [ ] **Step 6: Commit**

```bash
git add src/services/historyService.ts tests/unit/historyService.test.ts
git commit -m "feat: add publish history snapshots with 5-version FIFO rotation"
```

---

## What Plan 1 does not cover

No Express server, no HTTP routes, no auth, no Netlify/Resend calls, no image upload/optimization, no Docker — those are Plans 2 (auth + external integrations), 3 (admin API+UI), 4 (editor API+UI), and 5 (Docker + deployment). This plan's deliverable is a fully unit-tested library of pure/file-system functions that all later plans import.
