# Admin History Rollback Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix rollback losing all site images on redeploy, and replace the raw history-snapshot filenames shown in the admin UI with readable "Current -N — date" labels.

**Architecture:** Extract the build-zip-deploy sequence shared by `publishProject()` and `rollbackProject()` into a new `siteDeployService.ts` module so the fix (passing `assetsDir` to `generateSite()`) applies to both call sites and can't drift apart again. Add a pure filename→timestamp parser to `historyService.ts` and use it to enrich the history list API response with a formatted position + timestamp, consumed by the admin frontend.

**Tech Stack:** Node.js/TypeScript backend (Express, Vitest), plain vanilla JS admin frontend (no build step, no frontend test framework in this repo).

## Global Constraints

- Version labels are English ("Current -1", "Restore this version"...), matching the rest of the admin UI — do not introduce French strings here (spec: `docs/superpowers/specs/2026-08-15-admin-history-rollback-fix-design.md`).
- Position numbering is 1-based, most recent snapshot first: `position: 1` is the newest entry in `listHistory()`'s output.
- Date/time format is `toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })`.
- `MAX_HISTORY` (5, `src/config/constants.ts`) and `listHistory()`'s existing `Promise<string[]>` signature are unchanged — other callers (`snapshotContentIfChanged`, existing tests) depend on the plain filename list.
- Run `npm test` (Vitest) after every task; run `npm run typecheck` before committing any `.ts` change.

---

### Task 1: Parse a snapshot filename back into an ISO timestamp

**Files:**
- Modify: `src/services/historyService.ts`
- Test: `tests/unit/historyService.test.ts`

**Interfaces:**
- Produces: `parseSnapshotTimestamp(filename: string): string` — throws `Error` if `filename` doesn't match the exact shape produced by `timestampFilename()` (`YYYY-MM-DDTHH-MM-SS-mmmZ-xxxx.json`); otherwise returns the reconstructed ISO 8601 string (e.g. `2026-01-01T00:00:00.000Z`).

- [ ] **Step 1: Write the failing tests**

Add to `tests/unit/historyService.test.ts` (new `import` for `parseSnapshotTimestamp`, new `describe` block after `readHistorySnapshot`'s):

```ts
import {
  snapshotContent,
  snapshotContentIfChanged,
  listHistory,
  rotateHistory,
  readHistorySnapshot,
  parseSnapshotTimestamp,
} from '../../src/services/historyService';
```

```ts
describe('parseSnapshotTimestamp', () => {
  it('reconstructs the ISO timestamp from a snapshot filename', () => {
    expect(parseSnapshotTimestamp('2026-01-01T00-00-00-000Z-aa12.json')).toBe('2026-01-01T00:00:00.000Z');
  });

  it('throws for a filename that does not match the expected shape', () => {
    expect(() => parseSnapshotTimestamp('not-a-snapshot.json')).toThrow(/Cannot parse timestamp/);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/unit/historyService.test.ts`
Expected: FAIL — `parseSnapshotTimestamp is not a function` (or import error).

- [ ] **Step 3: Implement `parseSnapshotTimestamp`**

In `src/services/historyService.ts`, add this exported function (placed after `timestampFilename`, since it's its inverse):

```ts
export function parseSnapshotTimestamp(filename: string): string {
  const match = filename.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-[0-9a-f]{4}\.json$/
  );
  if (!match) {
    throw new Error(`Cannot parse timestamp from snapshot filename: ${filename}`);
  }
  const [, date, h, m, s, ms] = match;
  return `${date}T${h}:${m}:${s}.${ms}Z`;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/unit/historyService.test.ts`
Expected: PASS (all tests in the file, including the two new ones).

- [ ] **Step 5: Commit**

```bash
git add src/services/historyService.ts tests/unit/historyService.test.ts
git commit -m "feat: add parseSnapshotTimestamp to historyService"
```

---

### Task 2: Extract shared build-and-deploy logic into siteDeployService

**Files:**
- Create: `src/services/siteDeployService.ts`
- Modify: `src/services/publishService.ts`
- Test: `tests/unit/publishService.test.ts` (no content changes expected — this task is a pure refactor; the existing suite is the regression check)

**Interfaces:**
- Produces: `directoryExists(dir: string): Promise<boolean>`.
- Produces: `buildAndDeploySite(params: { projectDir: string; sourceDir: string; distDir: string; content: ContentMap; languages: LangCode[]; defaultLanguage: LangCode; siteId: string; netlifyApiToken: string }): Promise<void>` — copies `projectDir/assets` into `distDir/assets` when present, builds the site, zips `distDir`, and deploys it via `deploySite()`.
- Consumes (Task 3 will also consume `buildAndDeploySite`): nothing new — wraps existing `generateSite` (`./siteGenerator`), `zipDirectory` (`./zipService`), `deploySite` (`./netlifyClient`).

- [ ] **Step 1: Run the existing publishService tests to confirm the baseline passes**

Run: `npm test -- tests/unit/publishService.test.ts`
Expected: PASS (all 6 existing tests) — this is the regression baseline the refactor must not break.

- [ ] **Step 2: Create `src/services/siteDeployService.ts`**

```ts
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { deploySite } from './netlifyClient';
import type { ContentMap, LangCode } from '../types/project';

export async function directoryExists(dir: string): Promise<boolean> {
  try {
    const stats = await fs.stat(dir);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export interface BuildAndDeploySiteParams {
  projectDir: string;
  sourceDir: string;
  distDir: string;
  content: ContentMap;
  languages: LangCode[];
  defaultLanguage: LangCode;
  siteId: string;
  netlifyApiToken: string;
}

/**
 * Client-uploaded images live in projectDir/assets/ and are referenced from
 * content.json as root-relative /assets/... URLs, so they must be copied
 * into distDir/assets/ or every deployed page 404s on every uploaded image.
 * The directory only exists once a first image has been uploaded, and
 * generateSite throws on a missing assetsDir, so it's only passed when present.
 */
export async function buildAndDeploySite(params: BuildAndDeploySiteParams): Promise<void> {
  const { projectDir, sourceDir, distDir, content, languages, defaultLanguage, siteId, netlifyApiToken } = params;

  const projectAssetsDir = path.join(projectDir, 'assets');
  const hasAssets = await directoryExists(projectAssetsDir);
  await generateSite({
    sourceDir,
    outDir: distDir,
    content,
    languages,
    defaultLanguage,
    ...(hasAssets ? { assetsDir: projectAssetsDir } : {}),
  });

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(siteId, zipBuffer, netlifyApiToken);
}
```

- [ ] **Step 3: Refactor `publishProject()` to use `buildAndDeploySite`**

Replace the full contents of `src/services/publishService.ts` with:

```ts
import path from 'node:path';
import { readConfig, readContent, writeConfig, getProjectDir } from './projectStore';
import { snapshotContentIfChanged } from './historyService';
import { buildAndDeploySite } from './siteDeployService';
import { HttpError } from '../middleware/errorHandler';
import type { ProjectConfig } from '../types/project';

export async function publishProject(
  slug: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);

  // Checked BEFORE snapshotContentIfChanged: history is capped at MAX_HISTORY
  // entries and every snapshot rotates the oldest one out, so failing late
  // here would let a client on a site-less project silently evict all their
  // rollback history just by clicking "Publier" a few times. Fail fast when
  // the precondition for a successful publish can't be met.
  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');
  const content = await readContent(slug, projectsRoot);

  await snapshotContentIfChanged(projectDir, content);

  const distDir = path.join(projectDir, 'dist');
  await buildAndDeploySite({
    projectDir,
    sourceDir,
    distDir,
    content,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
    siteId: config.netlify.siteId,
    netlifyApiToken,
  });

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}
```

- [ ] **Step 4: Run the tests to verify the refactor didn't change behavior**

Run: `npm test -- tests/unit/publishService.test.ts`
Expected: PASS (same 6 tests as Step 1, unmodified).

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/services/siteDeployService.ts src/services/publishService.ts
git commit -m "refactor: extract buildAndDeploySite shared by publish and rollback"
```

---

### Task 3: Fix rollback to include dist/assets, using the shared helper

**Files:**
- Modify: `src/services/adminProjectService.ts`
- Test: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Consumes: `buildAndDeploySite(params)` from `./siteDeployService` (Task 2).

- [ ] **Step 1: Write the failing regression test**

Add to `tests/unit/adminProjectService.test.ts`, inside the existing `describe('rollbackProject', ...)` block (after the `'restores a history snapshot...'` test):

```ts
  it('copies client-uploaded assets into dist/assets after rollback, so restored image references resolve', async () => {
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
    await writeContent(
      'le-basilic',
      { 'hero.image': { shared: '/assets/shared/new-image-999-zzzzzz.png' } },
      projectsRoot
    );

    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const sourceDir = path.join(projectDir, 'source');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'index.html'), '<img data-edit-img="hero.image" src="x.png">', 'utf-8');

    // Mirrors what the images upload route leaves on disk: uploads are never
    // deleted, so both the old and the newer image file still exist when
    // rollback restores the old content.json reference.
    const uploadedDir = path.join(projectDir, 'assets', 'shared');
    await fs.mkdir(uploadedDir, { recursive: true });
    await fs.writeFile(path.join(uploadedDir, 'old-image-111-aaaaaa.png'), Buffer.from('old-png-bytes'));
    await fs.writeFile(path.join(uploadedDir, 'new-image-999-zzzzzz.png'), Buffer.from('new-png-bytes'));

    const snapshotFilename = await snapshotContent(projectDir, {
      'hero.image': { shared: '/assets/shared/old-image-111-aaaaaa.png' },
    });

    vi.mocked(deploySite).mockResolvedValue({
      deployId: 'deploy-1',
      state: 'uploading',
      deployUrl: 'https://x.netlify.app',
    });

    await rollbackProject('le-basilic', snapshotFilename, projectsRoot, 'fake-token');

    const copied = path.join(projectDir, 'dist', 'assets', 'shared', 'old-image-111-aaaaaa.png');
    await expect(fs.access(copied)).resolves.toBeUndefined();

    const distHtml = await fs.readFile(path.join(projectDir, 'dist', 'index.html'), 'utf-8');
    expect(distHtml).toContain('src="/assets/shared/old-image-111-aaaaaa.png"');
  });
```

Also strengthen the existing `'throws when the project has no associated Netlify site'` test in the same `describe` block to assert the fail-fast ordering from Step 3 below (no content overwritten before the throw):

```ts
  it('throws when the project has no associated Netlify site, before touching content or history', async () => {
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

    expect(await readContent('le-basilic', projectsRoot)).toEqual({ 'hero.title': { fr: 'Texte' } });
  });
```

This replaces the old `'throws when the project has no associated Netlify site'` test (same assertion plus the new one).

- [ ] **Step 2: Run the tests to verify the new assertions fail**

Run: `npm test -- tests/unit/adminProjectService.test.ts`
Expected: FAIL — the new asset-copy test fails because `dist/assets/old-image-111-aaaaaa.png` doesn't exist (current `rollbackProject()` never passes `assetsDir`). The strengthened netlify test may also fail, since the current code writes `content.json` before checking `config.netlify`.

- [ ] **Step 3: Fix `rollbackProject()`**

In `src/services/adminProjectService.ts`:

1. Add the import: `import { buildAndDeploySite } from './siteDeployService';`
2. Replace the body of `rollbackProject()` (currently lines 233-269) with:

```ts
export async function rollbackProject(
  slug: string,
  historyFilename: string,
  projectsRoot: string,
  netlifyApiToken: string
): Promise<ProjectConfig> {
  const config = await readConfig(slug, projectsRoot);

  if (!config.netlify) {
    throw new HttpError(409, 'NO_NETLIFY_SITE', `Le projet "${slug}" n'a pas encore de site Netlify associé`);
  }

  const projectDir = getProjectDir(slug, projectsRoot);
  const sourceDir = path.join(projectDir, 'source');

  const currentContent = await readContent(slug, projectsRoot);
  await snapshotContent(projectDir, currentContent);

  const restoredContent = await readHistorySnapshot(projectDir, historyFilename);
  await writeContent(slug, restoredContent, projectsRoot);

  const distDir = path.join(projectDir, 'dist');
  await buildAndDeploySite({
    projectDir,
    sourceDir,
    distDir,
    content: restoredContent,
    languages: config.languages,
    defaultLanguage: config.defaultLanguage,
    siteId: config.netlify.siteId,
    netlifyApiToken,
  });

  const updatedConfig: ProjectConfig = { ...config, lastPublishedAt: new Date().toISOString() };
  await writeConfig(slug, updatedConfig, projectsRoot);

  return updatedConfig;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/unit/adminProjectService.test.ts`
Expected: PASS (all tests, including the two changed/added ones).

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "fix: copy dist/assets on rollback so restored images resolve"
```

---

### Task 4: Return readable position + timestamp from the history list API

**Files:**
- Modify: `src/routes/admin/history.routes.ts`
- Test: `tests/unit/history.routes.test.ts`

**Interfaces:**
- Consumes: `parseSnapshotTimestamp(filename: string): string` from `../../services/historyService` (Task 1).
- Produces: `GET /api/admin/projects/:slug/history` now responds `{ history: Array<{ filename: string; timestamp: string; position: number }> }` (previously `{ history: string[] }`). `position` is 1-based, 1 = most recent (matches `listHistory()`'s existing most-recent-first order).

- [ ] **Step 1: Write the failing test**

In `tests/unit/history.routes.test.ts`, add the import and replace the `'lists snapshots for a known project'` test:

```ts
import { snapshotContent, parseSnapshotTimestamp } from '../../src/services/historyService';
```

```ts
  it('lists snapshots for a known project with a parsed timestamp and 1-based position', async () => {
    await writeConfig('le-basilic', baseConfig, projectsRoot);
    const projectDir = getProjectDir('le-basilic', projectsRoot);
    const filename = await snapshotContent(projectDir, { 'hero.title': { fr: 'Ancien' } });

    const res = await request(buildApp()).get('/api/admin/projects/le-basilic/history');
    expect(res.status).toBe(200);
    expect(res.body.history).toEqual([{ filename, timestamp: parseSnapshotTimestamp(filename), position: 1 }]);
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/unit/history.routes.test.ts`
Expected: FAIL — `res.body.history` is still `[filename]` (plain strings), not the enriched shape.

- [ ] **Step 3: Update the route**

In `src/routes/admin/history.routes.ts`:

1. Change the import: `import { listHistory, parseSnapshotTimestamp } from '../../services/historyService';`
2. Replace the `GET '/:slug/history'` handler body with:

```ts
      const files = await listHistory(getProjectDir(slug, deps.projectsRoot));
      const history = files.map((filename, index) => ({
        filename,
        timestamp: parseSnapshotTimestamp(filename),
        position: index + 1,
      }));
      res.json({ history });
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/unit/history.routes.test.ts`
Expected: PASS (both the updated listing test and the rollback tests in the same file, unaffected).

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/routes/admin/history.routes.ts tests/unit/history.routes.test.ts
git commit -m "feat: enrich history list API with parsed timestamp and position"
```

---

### Task 5: Show readable version labels in the admin UI

**Files:**
- Modify: `public/admin/js/project-detail.js:57-97`

**Interfaces:**
- Consumes: `AdminApi.listHistory(slug)` now resolving `{ history: Array<{ filename: string; timestamp: string; position: number }> }` (Task 4).

- [ ] **Step 1: Replace `loadHistory()`**

In `public/admin/js/project-detail.js`, replace lines 57-97 (the whole `loadHistory()` function) with:

```js
function formatHistoryTimestamp(iso) {
  return new Date(iso).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
}

async function loadHistory() {
  const { history } = await AdminApi.listHistory(slug);
  const list = document.getElementById('history-list');
  const empty = document.getElementById('history-empty');

  if (history.length === 0) {
    empty.hidden = false;
    list.innerHTML = '';
    return;
  }
  empty.hidden = true;
  list.innerHTML = history
    .map(({ filename, timestamp, position }) => {
      const label = `Current -${position} — ${formatHistoryTimestamp(timestamp)}`;
      return `
    <li>
      ${AdminApi.escapeHtml(label)}
      <button type="button" class="rollback-btn secondary" data-filename="${AdminApi.escapeHtml(
        filename
      )}" data-label="${AdminApi.escapeHtml(label)}">Restore this version</button>
    </li>
  `;
    })
    .join('');

  list.querySelectorAll('.rollback-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (
        !window.confirm(`Restore the version from ${btn.dataset.label}? The current version will be saved first.`)
      ) {
        return;
      }
      btn.disabled = true;
      try {
        await AdminApi.rollback(slug, btn.dataset.filename);
      } catch (err) {
        window.alert(`Restore failed: ${err.message}`);
        btn.disabled = false;
        return;
      }
      await loadProject();
    });
  });
}
```

- [ ] **Step 2: Syntax-check the file**

Run: `node --check public/admin/js/project-detail.js`
Expected: no output (valid syntax).

- [ ] **Step 3: Run the full test suite**

Run: `npm test`
Expected: PASS — no test in the repo covers this plain-JS admin frontend (confirmed: no test file references `project-detail`), so this step only guards against having broken any backend test while editing.

- [ ] **Step 4: Manual verification**

There is no frontend test harness in this repo for `public/admin/js/`, so verify by hand:

1. Run `npm run dev`.
2. Log into `/admin/login.html`, open an existing project (or create one) that has at least two history entries — publish it twice with different text so `snapshotContentIfChanged` records two snapshots.
3. On the project page, confirm the "Publish history" list shows entries like `Current -1 — 8/15/2026, 10:23 AM` instead of a raw filename.
4. Click "Restore this version" on the older entry and confirm the confirmation dialog reads `Restore the version from Current -2 — ...?` rather than a raw filename.
5. Confirm the rollback still succeeds and the page reloads with the restored content.

- [ ] **Step 5: Commit**

```bash
git add public/admin/js/project-detail.js
git commit -m "feat: show readable version labels in the admin history list"
```
