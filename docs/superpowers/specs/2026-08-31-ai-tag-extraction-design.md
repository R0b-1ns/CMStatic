# AI-assisted `data-edit` tag extraction in the admin upload flow

Date: 2026-08-31
Status: Approved for planning

## Problem

Before a site's zip can be uploaded through the admin dashboard, its HTML
needs `data-edit`/`data-edit-img` attributes added by hand (or by manually
pasting a prompt from `README.md` into an external AI chat, copying the
output back, and re-zipping). This is entirely outside the app today —
`scanUploadedZip()` only reads tags that are already present; it never adds
any.

This adds an in-app "Extract with AI" step to the existing new-project flow,
automating that manual copy-paste using Claude Haiku 4.5 directly from the
admin backend, on the already-uploaded staged files.

## Non-goals

- Not a general-purpose or multi-provider AI integration — Anthropic only,
  one model (`claude-haiku-4-5`), no user-facing model/provider choice.
- Not a diff/preview UI for the modified HTML — the re-scanned detected-keys
  list (already shown today) is the review surface.
- Not a batched/combined multi-file API call — one request per HTML file.

## Flow (where this fits)

Unchanged: `POST /api/admin/projects/scan` extracts the zip into
`stagingRoot/<stagingId>/`, scans existing tags, returns
`{ stagingId, content, textKeys, imageKeys }`. The admin UI shows step 2
(Review) with the detected-keys list — today, on an untagged site, empty.

New: in step 2, before creating the project, the admin can click
**"Extract with AI"**. This calls a new route that mutates the *same*
staging directory in place (tags the HTML, overwrites the files) and
re-scans it, returning the same shape plus a per-file report. The admin can
click it again (e.g. after fixing something), or skip it and create the
project as today if the site is already tagged.

## Backend

### New service: `src/services/aiTagService.ts`

```ts
export interface ExtractFileResult {
  file: string; // relative path, e.g. "index.html" or "en/about.html"
  status: 'ok' | 'error';
  error?: string;
}

export interface ExtractResult {
  files: ExtractFileResult[];
}

export async function extractTagsInStaging(
  stagingDir: string,
  anthropicApiKey: string
): Promise<ExtractResult>
```

For each HTML file under `stagingDir` (reuses the existing
`walkHtmlFiles()` walk from `adminProjectService.ts` — exported for reuse
rather than duplicated):

1. Read the file's current content.
2. Call `client.messages.create({ model: 'claude-haiku-4-5', system: EXTRACTION_SYSTEM_PROMPT, max_tokens, messages: [{ role: 'user', content: html }] })` using a fresh `Anthropic` client constructed with `apiKey: anthropicApiKey`.
   `max_tokens = Math.min(16000, Math.ceil(html.length / 3) + 2000)` — sized
   off input length since output is expected to be roughly the same size
   (same HTML, plus two short attributes per tagged element) with headroom.
3. Take the response's text block, strip a leading/trailing ` ```html `/`
   ``` ` fence if the model added one despite instructions, and validate:
   - Parse with `cheerio.load()`. A throw fails the file.
   - Extract normalized visible text (`$('body').text()`, collapse
     whitespace runs to single spaces, trim) from both the original and the
     modified HTML. If they don't match exactly, fail the file — this is
     the guard against truncated output (hits `max_tokens`) or the model
     rewriting/dropping content against instructions.
4. On success: overwrite the file in `stagingDir` with the modified HTML,
   record `{ file, status: 'ok' }`.
5. On failure (validation above, or a thrown API error): leave the original
   file untouched, record `{ file, status: 'error', error: <short reason> }`.
   Catch and continue — one file's failure never stops the others. API
   errors are caught with a most-specific-first chain
   (`Anthropic.RateLimitError` → `Anthropic.APIStatusError` →
   `Anthropic.APIConnectionError` → generic), logged server-side with full
   detail, and reported to the client with a short generic reason (e.g.
   `"AI request failed (rate limited)"`, `"AI request failed"`).

Calls are sequential (not `Promise.all`) — simpler, avoids rate-limit
bursts, and typical sites have few pages.

### `EXTRACTION_SYSTEM_PROMPT`

A variant of the prompt already documented in `README.md`, adapted for
single-file, machine-parsed exchanges rather than copy-paste into a chat UI.
Same 5 rules (text elements, image elements, key naming/uniqueness across
the whole site, what not to mark, don't change anything else) carried over
verbatim in substance. Two differences from the README prompt:

- Framed for one file per call, not "if multiple files are provided, label
  which output belongs to which file."
- Output contract changed to: return **only** the complete modified HTML,
  starting directly with `<!doctype` or `<html`, no markdown fences, no
  explanation, no trailing key list — required for the response to be used
  directly, unparsed, as the new file content.

The key-uniqueness rule ("reuse the same key on every page for a repeated
element like a shared header/footer") is necessarily best-effort under
per-file calls, since each call sees only one file — same limitation as
today's manual per-file paste-into-chat workflow, not a regression.

### New route

`POST /api/admin/projects/:stagingId/extract` in `projects.routes.ts`,
mounted under the existing `adminAuth`-protected router:

- Validates `stagingId` with the existing `assertSafeStagingId()` (exported
  from `adminProjectService.ts` for reuse).
- If `deps.anthropicApiKey` is falsy: `503 AI_NOT_CONFIGURED`,
  `"Extraction IA non configurée (ANTHROPIC_API_KEY manquante)"`.
- Calls `extractTagsInStaging(stagingDir, deps.anthropicApiKey)`.
- Re-scans the staging dir the same way `scanUploadedZip()`'s scan loop
  does (walk HTML files, `scanHtml()` each, merge into one `content`/
  `textKeys`/`imageKeys`) — refactored into a small shared helper,
  `rescanStagingDir(stagingDir, defaultLanguage)`, called from both
  `scanUploadedZip()` and this route, so the scan-and-merge logic isn't
  duplicated.
- Responds `200` with
  `{ content, textKeys, imageKeys, files: ExtractFileResult[] }` — same
  shape as `/scan` plus `files`. Always 200 once the route runs (even if
  every file errored) — errors are per-file data, not a route-level
  failure; the admin sees "0/N extracted" via the `files` report.

`ProjectsRouterDeps` gains `anthropicApiKey: string` (empty string allowed —
that's what makes the feature "not configured").

### Config

- `src/config/env.ts`: `AppEnv` gains `anthropicApiKey: string`, read as
  `source.ANTHROPIC_API_KEY ?? ''`. **Not** added to `REQUIRED_VARS` — the
  app must keep working with it unset (feature disabled, not a boot
  failure).
- `.env.example`: new commented block documenting `ANTHROPIC_API_KEY` as
  optional, noting the feature it enables.
- `package.json`: add `@anthropic-ai/sdk` dependency.

## Frontend

### `public/admin/new-project.html`

In `#step-review`, a new button before `#detected-list`:

```html
<button type="button" id="extract-btn" class="secondary button">Extract with AI</button>
<p id="extract-status" class="muted" hidden></p>
<p id="extract-error" class="error" hidden></p>
```

### `public/admin/js/new-project.js`

```js
document.getElementById('extract-btn').addEventListener('click', async () => {
  const btn = document.getElementById('extract-btn');
  const statusEl = document.getElementById('extract-status');
  const errorEl = document.getElementById('extract-error');
  errorEl.hidden = true;
  statusEl.hidden = true;
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = 'Extracting…';

  try {
    const result = await AdminApi.extractWithAi(scanResult.stagingId, defaultLanguage);
    scanResult = { ...scanResult, content: result.content, textKeys: result.textKeys, imageKeys: result.imageKeys };
    renderDetected();

    const failed = result.files.filter((f) => f.status === 'error');
    const ok = result.files.length - failed.length;
    statusEl.textContent = failed.length === 0
      ? `${ok}/${result.files.length} page(s) extracted successfully.`
      : `${ok}/${result.files.length} page(s) extracted. Failed: ${failed.map((f) => `${f.file} (${f.error})`).join(', ')}`;
    statusEl.hidden = false;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});
```

### `public/admin/js/admin-api.js`

```js
extractWithAi: (stagingId, defaultLanguage) =>
  request(`/projects/${encodeURIComponent(stagingId)}/extract`, {
    method: 'POST',
    body: JSON.stringify({ defaultLanguage }),
  }),
```

## Error handling summary

| Case | Behavior |
|---|---|
| `ANTHROPIC_API_KEY` unset | `503 AI_NOT_CONFIGURED`, shown in `#extract-error` |
| Invalid/unknown `stagingId` | Existing `assertSafeStagingId()` 400, same as today's staging-id checks |
| One file's AI call fails (network/rate limit/API error) | That file keeps its original content; `{status: 'error'}` in the report; other files unaffected |
| AI output fails validation (unparsable HTML, or visible text changed) | Same as above — treated identically to an API failure |
| All files fail | Route still responds 200 with an all-error report; admin can retry |

## Testing

- `aiTagService.test.ts`: mock `@anthropic-ai/sdk`'s `Anthropic` client.
  - Valid tagged HTML back → file overwritten, `status: 'ok'`.
  - Response wrapped in ` ```html ` fences → fence stripped, still succeeds.
  - Response with mismatched visible text (simulated rewrite) → original
    file preserved, `status: 'error'`.
  - Response that fails `cheerio.load()` → `status: 'error'`, original
    preserved.
  - Thrown `RateLimitError` from the client → caught, `status: 'error'`,
    other files in the same batch still processed.
- `projects.routes.test.ts`: new `POST /:stagingId/extract` tests —
  missing API key → 503; happy path → 200 with merged
  `content`/`textKeys`/`imageKeys` reflecting the (mocked) extraction, plus
  `files`; invalid `stagingId` → existing 400 path.
- No changes needed to `scanner.test.ts` (`scanHtml()` itself is untouched)
  or existing `adminProjectService.test.ts` scan tests, beyond exporting
  `walkHtmlFiles`/`assertSafeStagingId` and factoring out
  `rescanStagingDir()` (behavior-preserving refactor — cover with the
  existing scan tests still passing).
