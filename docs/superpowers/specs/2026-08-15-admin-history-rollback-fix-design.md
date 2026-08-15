# Admin publish history: broken rollback assets and unclear version labels

Date: 2026-08-15
Status: Approved for planning

## Problem

Reported by the user while using the admin panel:

1. The "Publish history" list in the admin project page shows only the raw
   history snapshot filename (e.g. `2026-08-15T10-23-45-123Z-ab12.json`) for
   each version — no formatted date, no version number, nothing readable.
2. After changing a photo and then rolling back to a previous version, the
   photo doesn't load on the live site.

## Root cause

### Version labels

`historyService.ts`'s `timestampFilename()` names each snapshot purely from
an ISO timestamp (with `:`/`.` replaced by `-`) plus a 4-hex-char random
suffix to avoid same-millisecond collisions. There is no version counter or
metadata anywhere — the filename itself is the only identifier, and
`loadHistory()` in `public/admin/js/project-detail.js` renders it verbatim.

### Rollback breaking images

`rollbackProject()` (`src/services/adminProjectService.ts`) rebuilds `dist/`
via `generateSite()` without passing `assetsDir`, unlike `publishProject()`
(`src/services/publishService.ts`), which does:

```ts
const projectAssetsDir = path.join(projectDir, 'assets');
const hasAssets = await directoryExists(projectAssetsDir);
await generateSite({
  sourceDir, outDir: distDir, content, languages, defaultLanguage,
  ...(hasAssets ? { assetsDir: projectAssetsDir } : {}),
});
```

`generateSite()` only copies `assets/` into `dist/assets/` when `assetsDir`
is passed, and it wipes `dist/` at the start of every build. Since
`rollbackProject()` never passes `assetsDir`, every rollback produces a
`dist/` with **no assets folder at all**, and that's what gets zipped and
deployed to Netlify — breaking every image on the live site (not just the
one that changed), regardless of which version was restored.

Uploaded image files themselves are never deleted or overwritten (each
upload writes a new randomly-named file — `src/routes/editor/images.routes.ts`),
so the restored `content.json`'s image paths do still point at files that
exist on disk. The failure is purely in the rollback rebuild/deploy step.

## Solution

### Part 1 — Fix rollback assets, remove duplication

`publishProject()` and `rollbackProject()` already share most of their
build-and-deploy sequence. Extract it into a new module,
`src/services/siteDeployService.ts`:

```ts
export async function buildAndDeploySite(params: {
  projectDir: string;
  sourceDir: string;
  distDir: string;
  content: ContentMap;
  languages: string[];
  defaultLanguage: string;
  siteId: string;
  netlifyApiToken: string;
}): Promise<void>
```

It performs: check whether `projectDir/assets` exists → `generateSite()`
(passing `assetsDir` only if present) → `zipDirectory()` → `deploySite()`.

- `publishProject()` calls this after `snapshotContentIfChanged()`, keeping
  its own `config.netlify` precondition check and `config.json` update.
- `rollbackProject()` calls this after writing the restored content, keeping
  its own pre-rollback snapshot, `readHistorySnapshot()`/`writeContent()`,
  and `config.json` update. Its `if (!config.netlify)` check moves to the
  top of the function (before any snapshot/rebuild work), matching
  `publishProject()`'s existing fail-fast ordering instead of failing only
  after the rebuild has already run.

`directoryExists()` moves alongside `buildAndDeploySite()` in the new
module and is exported for reuse.

### Part 2 — Readable version labels

Format: `Current -1 — 8/15/2026, 10:23 AM` — position relative to the most
recent snapshot (`-1`, `-2`, ...), plus a short date/time. English, to match
the rest of the admin UI (which is entirely in English today, e.g. "Restore
this version", "View site" — despite backend error messages being in
French; this fix doesn't change that existing split).

**`src/services/historyService.ts`**: add a pure helper that reverses
`timestampFilename()`'s transformation back into an ISO timestamp, using a
regex anchored to the exact shape it produces:

```ts
export function parseSnapshotTimestamp(filename: string): string {
  const match = filename.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-[0-9a-f]{4}\.json$/
  );
  if (!match) throw new Error(`Cannot parse timestamp from snapshot filename: ${filename}`);
  const [, date, h, m, s, ms] = match;
  return `${date}T${h}:${m}:${s}.${ms}Z`;
}
```

`listHistory()` itself is unchanged (`Promise<string[]>`) since it's used
internally by `snapshotContentIfChanged()` and covered by existing tests
that expect plain filenames.

**`src/routes/admin/history.routes.ts`**: the `GET /:slug/history` handler
maps the filename list into richer entries:

```ts
const files = await listHistory(getProjectDir(slug, deps.projectsRoot));
const history = files.map((filename, index) => ({
  filename,
  timestamp: parseSnapshotTimestamp(filename),
  position: index + 1, // 1 = most recent
}));
res.json({ history });
```

**`public/admin/js/project-detail.js`** (`loadHistory()`): render each entry
as `Current -${position} — ${formatted date/time}` instead of the raw
filename, using
`new Date(timestamp).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })`.
The filename is still carried in `data-filename` for the rollback API call,
but no longer shown to the user. The `window.confirm()` rollback prompt is
updated to reference the same "Current -N" + date label instead of the raw
filename.

## Data flow

1. Admin opens a project page → `loadHistory()` calls
   `GET /api/admin/projects/:slug/history` → route reads filenames via
   `listHistory()`, derives `{ filename, timestamp, position }` per entry.
2. Admin clicks "Restore this version" on an entry → confirms via a dialog
   showing the formatted label → `POST .../history/:filename/rollback`.
3. `rollbackProject()`: check `config.netlify` exists → snapshot current
   content → read+write the restored content → `buildAndDeploySite()`
   (now correctly includes `dist/assets/`) → update `config.json`.

## Error handling

- `parseSnapshotTimestamp()` throws on a filename that doesn't match the
  expected shape; since every filename in the history directory is produced
  by `timestampFilename()`, this should never happen in practice, but the
  explicit throw surfaces a corrupted/foreign file loudly (500) rather than
  silently mislabeling a version.
- No change to existing error paths for missing project / missing Netlify
  site / invalid snapshot filename (`assertSafeSnapshotFilename` already
  guards path traversal in `readHistorySnapshot()`).

## Testing

- New unit tests for `parseSnapshotTimestamp()`: a filename produced by
  `timestampFilename()` round-trips to the original ISO string; a malformed
  filename throws.
- Update the history route test to assert the new
  `{ filename, timestamp, position }` response shape.
- New regression test asserting `dist/assets/` exists and contains the
  expected files after `rollbackProject()` — the current test suite only
  checks that HTML content changed, which is how this bug went unnoticed.
- Update `publishService.test.ts` / `adminProjectService.test.ts` rollback
  tests to go through the shared `buildAndDeploySite()` path (mocking
  `netlifyClient`/`zipService` as they already do).
