# AI Tag Extraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an "Extract with AI" button to the admin new-project flow that uses Claude Haiku 4.5 to auto-add `data-edit`/`data-edit-img` attributes to uploaded, untagged HTML, then re-scans the result.

**Architecture:** A thin SDK wrapper (`anthropicClient.ts`) isolates all `@anthropic-ai/sdk` usage. A service layer (`aiTagService.ts`) drives one API call per staged HTML file, validates each response (parsable HTML + unchanged visible text), and overwrites the file in place on success. A new route re-uses the existing staging-directory scan logic (factored out of `scanUploadedZip`) to return an updated detected-keys list plus a per-file success/error report. The admin UI's existing review step calls this route and re-renders the same detected list it already shows.

**Tech Stack:** TypeScript, Express, `@anthropic-ai/sdk`, `cheerio`, Vitest + Supertest, vanilla JS (admin frontend).

**Spec:** `docs/superpowers/specs/2026-08-31-ai-tag-extraction-design.md`

## Global Constraints

- Model is `claude-haiku-4-5`, one Anthropic API call per HTML file, calls run sequentially (never `Promise.all`).
- `max_tokens` per call = `Math.min(16000, Math.ceil(html.length / 3) + 2000)`.
- `ANTHROPIC_API_KEY` is optional — never added to `REQUIRED_VARS` in `src/config/env.ts`; its absence disables the feature (503), not a boot failure.
- A file's AI response is accepted only if: (a) it parses as HTML, and (b) its normalized visible text (`$('body').text()`, whitespace collapsed, trimmed) exactly matches the original file's normalized visible text. Otherwise the original file is kept untouched and that file is reported as an error.
- One file's failure (API error or failed validation) never stops the other files in the same batch, and never turns the whole route into a non-2xx response — only a missing API key (503) or an invalid `stagingId` (400, existing check) do that.
- All `@anthropic-ai/sdk` usage stays confined to `src/services/anthropicClient.ts` — no other file imports it directly.

---

### Task 1: `ANTHROPIC_API_KEY` in env config

**Files:**
- Modify: `src/config/env.ts`
- Modify: `.env.example`
- Test: `tests/unit/env.test.ts`

**Interfaces:**
- Produces: `AppEnv.anthropicApiKey: string` (empty string when `ANTHROPIC_API_KEY` is unset).

- [ ] **Step 1: Write the failing tests**

Edit `tests/unit/env.test.ts` — add `anthropicApiKey: ''` to the expected object in the first test, and add two new tests:

```ts
describe('loadEnv', () => {
  it('returns a fully parsed config when every required var is present', () => {
    expect(loadEnv(validEnv)).toEqual({
      sessionSecret: 'secret',
      adminPasswordHash: '$2b$12$hash',
      netlifyApiToken: 'nf-token',
      resendApiKey: 'rs-key',
      resendFromEmail: 'no-reply@example.com',
      publicBaseUrl: 'http://localhost:3000',
      secureCookies: false,
      anthropicApiKey: '',
      port: 4000,
    });
  });

  // ... existing tests unchanged ...

  it('defaults anthropicApiKey to an empty string when ANTHROPIC_API_KEY is not set', () => {
    expect(loadEnv(validEnv).anthropicApiKey).toBe('');
  });

  it('reads ANTHROPIC_API_KEY when present, without requiring it', () => {
    expect(loadEnv({ ...validEnv, ANTHROPIC_API_KEY: 'sk-ant-test' }).anthropicApiKey).toBe('sk-ant-test');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/unit/env.test.ts`
Expected: FAIL — the first test fails on a missing `anthropicApiKey` property (object shape mismatch), and the two new tests fail because `loadEnv` doesn't read `ANTHROPIC_API_KEY` yet.

- [ ] **Step 3: Implement**

Edit `src/config/env.ts`:

```ts
export interface AppEnv {
  sessionSecret: string;
  adminPasswordHash: string;
  netlifyApiToken: string;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
  secureCookies: boolean;
  anthropicApiKey: string;
  port: number;
}
```

Add to the returned object in `loadEnv` (after `secureCookies`, before `port`):

```ts
    secureCookies: source.SECURE_COOKIES === 'true',
    // Optional: not in REQUIRED_VARS. Absent means the "Extract with AI"
    // admin feature is disabled (503 at request time), not a boot failure.
    anthropicApiKey: source.ANTHROPIC_API_KEY ?? '',
    port,
```

`REQUIRED_VARS` is unchanged — `ANTHROPIC_API_KEY` is deliberately not added to it.

Edit `.env.example`, inserting this block after the Resend block and before the `# Server` block:

```
# Anthropic (optional) — enables the "Extract with AI" button in the admin
# new-project flow, which auto-tags data-edit/data-edit-img attributes on
# uploaded HTML using Claude Haiku. Leave blank to disable the feature; the
# rest of the app works without it.
ANTHROPIC_API_KEY=
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/unit/env.test.ts`
Expected: PASS (all tests in the file)

- [ ] **Step 5: Commit**

```bash
git add src/config/env.ts .env.example tests/unit/env.test.ts
git commit -m "feat: add optional ANTHROPIC_API_KEY to env config"
```

---

### Task 2: `anthropicClient` — thin SDK wrapper

**Files:**
- Modify: `package.json` (add `@anthropic-ai/sdk` dependency via `npm install`)
- Create: `src/services/anthropicClient.ts`
- Test: `tests/unit/anthropicClient.test.ts`

**Interfaces:**
- Produces: `extractTags(html: string, systemPrompt: string, apiKey: string): Promise<string>` — the model's raw text response (empty string if no text block is present).

- [ ] **Step 1: Install the dependency**

```bash
npm install @anthropic-ai/sdk
```

- [ ] **Step 2: Write the failing test**

Create `tests/unit/anthropicClient.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCreate = vi.fn();

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  })),
}));

import { extractTags } from '../../src/services/anthropicClient';

beforeEach(() => {
  mockCreate.mockReset();
});

describe('extractTags', () => {
  it('calls the Anthropic API with the haiku model and returns the text block', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '<html>tagged</html>' }] });

    const result = await extractTags('<html>raw</html>', 'system prompt', 'fake-key');

    expect(result).toBe('<html>tagged</html>');
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-haiku-4-5',
        system: 'system prompt',
        messages: [{ role: 'user', content: '<html>raw</html>' }],
      })
    );
  });

  it('returns an empty string when the response has no text block', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'other' }] });

    const result = await extractTags('<html></html>', 'system', 'fake-key');

    expect(result).toBe('');
  });

  it('sizes max_tokens off the input length, capped at 16000', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'x' }] });

    const bigHtml = 'a'.repeat(60000); // 60000/3 + 2000 = 22000, above the 16000 cap
    await extractTags(bigHtml, 'system', 'fake-key');

    expect(mockCreate.mock.calls[0][0].max_tokens).toBe(16000);
  });

  it('does not clamp max_tokens for small input', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'x' }] });

    const smallHtml = 'a'.repeat(300); // ceil(300/3) + 2000 = 2100
    await extractTags(smallHtml, 'system', 'fake-key');

    expect(mockCreate.mock.calls[0][0].max_tokens).toBe(2100);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test -- tests/unit/anthropicClient.test.ts`
Expected: FAIL with a module-not-found error for `../../src/services/anthropicClient`.

- [ ] **Step 4: Implement**

Create `src/services/anthropicClient.ts`:

```ts
import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-haiku-4-5';
const MAX_TOKENS_CAP = 16000;
const MAX_TOKENS_MARGIN = 2000;

export async function extractTags(html: string, systemPrompt: string, apiKey: string): Promise<string> {
  const client = new Anthropic({ apiKey });
  const maxTokens = Math.min(MAX_TOKENS_CAP, Math.ceil(html.length / 3) + MAX_TOKENS_MARGIN);

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: 'user', content: html }],
  });

  const textBlock = response.content.find(
    (block): block is Anthropic.TextBlock => block.type === 'text'
  );
  return textBlock?.text ?? '';
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -- tests/unit/anthropicClient.test.ts`
Expected: PASS

- [ ] **Step 5b: Typecheck**

Run: `npm run typecheck`
Expected: no errors. Vitest strips types without checking them, so this is the only step that verifies `Anthropic.TextBlock` and the `client.messages.create` call shape are actually correct against the installed SDK's types. If `Anthropic.TextBlock` doesn't resolve, check the installed SDK's exported type names (e.g. `grep -r "TextBlock" node_modules/@anthropic-ai/sdk/resources/messages*.d.ts`) and adjust the type guard accordingly.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/services/anthropicClient.ts tests/unit/anthropicClient.test.ts
git commit -m "feat: add anthropicClient wrapper for Claude Haiku tag extraction"
```

---

### Task 3: `aiTagService` — prompt, validation, per-file extraction

**Files:**
- Create: `src/services/aiTagService.ts`
- Test: `tests/unit/aiTagService.test.ts`

**Interfaces:**
- Consumes: `extractTags(html: string, systemPrompt: string, apiKey: string): Promise<string>` from `./anthropicClient` (Task 2).
- Produces:
  - `EXTRACTION_SYSTEM_PROMPT: string`
  - `interface ExtractFileResult { file: string; status: 'ok' | 'error'; error?: string }`
  - `interface ExtractResult { files: ExtractFileResult[] }`
  - `extractTagsInStaging(stagingDir: string, htmlFiles: string[], apiKey: string): Promise<ExtractResult>` — `htmlFiles` are paths relative to `stagingDir` (the same shape `walkHtmlFiles()` in `adminProjectService.ts` returns).

- [ ] **Step 1: Write the failing tests**

Create `tests/unit/aiTagService.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

vi.mock('../../src/services/anthropicClient', () => ({
  extractTags: vi.fn(),
}));
import { extractTags } from '../../src/services/anthropicClient';
import { extractTagsInStaging, EXTRACTION_SYSTEM_PROMPT } from '../../src/services/aiTagService';

let stagingDir: string;

beforeEach(async () => {
  stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cmstatic-ai-tag-'));
  vi.mocked(extractTags).mockReset();
});

afterEach(async () => {
  await fs.rm(stagingDir, { recursive: true, force: true });
});

describe('EXTRACTION_SYSTEM_PROMPT', () => {
  it('mentions both attribute names so a prompt-corrupting edit is caught immediately', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('data-edit');
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('data-edit-img');
  });
});

describe('extractTagsInStaging', () => {
  it('tags a valid file and overwrites it in staging', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Bienvenue</h1>');

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files).toEqual([{ file: 'index.html', status: 'ok' }]);
    const written = await fs.readFile(path.join(stagingDir, 'index.html'), 'utf-8');
    expect(written).toBe('<h1 data-edit="hero.title">Bienvenue</h1>');
  });

  it('strips a markdown code fence wrapped around the AI response', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue(
      '```html\n<h1 data-edit="hero.title">Bienvenue</h1>\n```'
    );

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files).toEqual([{ file: 'index.html', status: 'ok' }]);
    const written = await fs.readFile(path.join(stagingDir, 'index.html'), 'utf-8');
    expect(written).toBe('<h1 data-edit="hero.title">Bienvenue</h1>');
  });

  it('discards the AI response and keeps the original file when visible text changed', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Welcome</h1>');

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files).toEqual([
      { file: 'index.html', status: 'error', error: expect.stringMatching(/visible text/i) },
    ]);
    const kept = await fs.readFile(path.join(stagingDir, 'index.html'), 'utf-8');
    expect(kept).toBe('<h1>Bienvenue</h1>');
  });

  it('records a per-file error without stopping the batch when one call throws', async () => {
    await fs.writeFile(path.join(stagingDir, 'a.html'), '<h1>A</h1>', 'utf-8');
    await fs.writeFile(path.join(stagingDir, 'b.html'), '<h1>B</h1>', 'utf-8');
    vi.mocked(extractTags)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce('<h1 data-edit="b.title">B</h1>');

    const result = await extractTagsInStaging(stagingDir, ['a.html', 'b.html'], 'fake-key');

    expect(result.files).toEqual([
      { file: 'a.html', status: 'error', error: expect.any(String) },
      { file: 'b.html', status: 'ok' },
    ]);
    expect(await fs.readFile(path.join(stagingDir, 'a.html'), 'utf-8')).toBe('<h1>A</h1>');
    expect(await fs.readFile(path.join(stagingDir, 'b.html'), 'utf-8')).toBe('<h1 data-edit="b.title">B</h1>');
  });

  it('reports a rate-limit error distinctly', async () => {
    await fs.writeFile(path.join(stagingDir, 'index.html'), '<h1>Bienvenue</h1>', 'utf-8');
    vi.mocked(extractTags).mockRejectedValue(Object.assign(new Error('too many requests'), { status: 429 }));

    const result = await extractTagsInStaging(stagingDir, ['index.html'], 'fake-key');

    expect(result.files[0]).toEqual({
      file: 'index.html',
      status: 'error',
      error: expect.stringMatching(/rate limited/i),
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/unit/aiTagService.test.ts`
Expected: FAIL with a module-not-found error for `../../src/services/aiTagService`.

- [ ] **Step 3: Implement**

Create `src/services/aiTagService.ts`:

```ts
import * as cheerio from 'cheerio';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { extractTags } from './anthropicClient';

export const EXTRACTION_SYSTEM_PROMPT = `You are preparing a static HTML website to be editable through CMStatic, a CMS that lets non-technical clients edit their own site's text and images.

Your task: add \`data-edit\` and \`data-edit-img\` attributes to the HTML file provided, following these exact rules. Do not change anything else — no restructuring, no rewriting of text, no touching CSS/JS, no reformatting of unrelated markup.

RULES:

1. Text elements: add \`data-edit="<key>"\` to any element whose visible text a non-technical client should be able to edit directly (headings, paragraphs, button labels, link text, short blurbs). Use the element's own existing text — do not translate or rewrite it.

2. Image elements: add \`data-edit-img="<key>"\` to:
   - any \`<img>\` tag whose image a client should be able to replace, OR
   - any element with an INLINE \`style="background-image: url(...)"\` (not a class-based background from an external stylesheet — if the image comes from an external CSS file, leave it alone, it cannot be made editable this way).

3. Key naming: short, dot-separated, lowercase keys describing the element's role and location on the page, e.g. \`hero.title\`, \`hero.subtitle\`, \`hero.image\`, \`about.text\`, \`contact.email\`, \`footer.copyright\`. Every key must be UNIQUE within this file. If an element looks like it's shared across pages (a header or footer), still give it a normal descriptive key — you only see one file at a time.

4. What NOT to mark:
   - Do not add \`data-edit\` to an element that contains OTHER tagged elements or interactive children (buttons, forms, nested links) — mark the innermost text-only element instead. Marking a container that mixes plain text with child elements flattens everything to plain text when a client edits it, destroying the nested structure.
   - Do not mark \`<script>\`, \`<style>\`, \`<meta>\`, \`<title>\`, or purely structural/layout wrapper elements with no direct text of their own.
   - Do not mark purely decorative images (icons, dividers) unless they are genuinely content a client would want to swap (a logo, a hero photo, a team photo) — use judgment.
   - For a \`<nav>\`, don't tag the whole block as one — if each link's label should be independently editable, mark each link's text individually with its own distinct key.

5. Do not change any attribute other than adding \`data-edit\`/\`data-edit-img\`. Do not change tag structure, class names, ids, or any existing attribute. Do not touch the visible text content of any element.

OUTPUT: return ONLY the complete modified HTML file, unchanged except for the added attributes. Do not wrap it in markdown code fences. Do not add any explanation, commentary, or list of keys before or after it. Your entire response must be the raw HTML, starting with \`<!doctype\` or \`<html\`.`;

export interface ExtractFileResult {
  file: string;
  status: 'ok' | 'error';
  error?: string;
}

export interface ExtractResult {
  files: ExtractFileResult[];
}

const FENCE_RE = /^```(?:html)?\s*\n([\s\S]*?)\n?```$/;

function stripMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(FENCE_RE);
  return match ? match[1].trim() : trimmed;
}

function normalizeVisibleText(html: string): string {
  return cheerio
    .load(html)('body')
    .text()
    .replace(/\s+/g, ' ')
    .trim();
}

// Duck-typed rather than `instanceof Anthropic.RateLimitError`: this module
// never imports the SDK directly (only anthropicClient.ts does), so error
// classification here stays SDK-agnostic and easy to test with plain thrown
// objects.
function describeApiError(err: unknown): string {
  const e = err as { status?: unknown; message?: unknown };
  if (e?.status === 429) return 'AI request failed (rate limited)';
  if (typeof e?.status === 'number') return `AI request failed (HTTP ${e.status})`;
  return 'AI request failed';
}

async function extractOneFile(stagingDir: string, relFile: string, apiKey: string): Promise<ExtractFileResult> {
  const filePath = path.join(stagingDir, relFile);
  const original = await fs.readFile(filePath, 'utf-8');

  let rawResponse: string;
  try {
    rawResponse = await extractTags(original, EXTRACTION_SYSTEM_PROMPT, apiKey);
  } catch (err) {
    return { file: relFile, status: 'error', error: describeApiError(err) };
  }

  const modified = stripMarkdownFence(rawResponse);

  let originalText: string;
  let modifiedText: string;
  try {
    originalText = normalizeVisibleText(original);
    modifiedText = normalizeVisibleText(modified);
  } catch {
    return { file: relFile, status: 'error', error: 'AI response was not valid HTML' };
  }

  if (originalText !== modifiedText) {
    return { file: relFile, status: 'error', error: 'AI response changed the visible text — discarded' };
  }

  await fs.writeFile(filePath, modified, 'utf-8');
  return { file: relFile, status: 'ok' };
}

export async function extractTagsInStaging(
  stagingDir: string,
  htmlFiles: string[],
  apiKey: string
): Promise<ExtractResult> {
  const files: ExtractFileResult[] = [];
  for (const relFile of htmlFiles) {
    files.push(await extractOneFile(stagingDir, relFile, apiKey));
  }
  return { files };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/unit/aiTagService.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/services/aiTagService.ts tests/unit/aiTagService.test.ts
git commit -m "feat: add aiTagService for per-file AI tag extraction with validation"
```

---

### Task 4: Export staging helpers from `adminProjectService`, factor out `rescanStagingDir`

**Files:**
- Modify: `src/services/adminProjectService.ts`
- Test: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Produces (newly exported, previously private or nonexistent):
  - `walkHtmlFiles(dir: string, base?: string): Promise<string[]>` (unchanged behavior, now exported)
  - `assertSafeStagingId(stagingId: string): void` (unchanged behavior, now exported)
  - `interface StagingScanResult { content: ContentMap; textKeys: string[]; imageKeys: string[] }`
  - `rescanStagingDir(stagingDir: string, defaultLanguage: string): Promise<StagingScanResult>`
- `scanUploadedZip()`'s public signature and behavior are unchanged — this task is a behavior-preserving refactor plus new exports.

- [ ] **Step 1: Write the failing tests**

Add to `tests/unit/adminProjectService.test.ts` (new `import` additions and new `describe` blocks — insert near the top import and after the existing `scanUploadedZip` describe block):

```ts
import {
  scanUploadedZip,
  createProject,
  deleteProject,
  exportProject,
  rollbackProject,
  walkHtmlFiles,
  assertSafeStagingId,
  rescanStagingDir,
} from '../../src/services/adminProjectService';
```

```ts
describe('walkHtmlFiles', () => {
  it('returns relative paths of every .html file, recursing into subdirectories', async () => {
    await fs.mkdir(path.join(stagingRoot, 'sub'), { recursive: true });
    await fs.writeFile(path.join(stagingRoot, 'index.html'), '<h1></h1>', 'utf-8');
    await fs.writeFile(path.join(stagingRoot, 'sub', 'about.html'), '<p></p>', 'utf-8');
    await fs.writeFile(path.join(stagingRoot, 'styles.css'), 'body {}', 'utf-8');

    const files = await walkHtmlFiles(stagingRoot);

    expect(files.sort()).toEqual(['index.html', path.join('sub', 'about.html')].sort());
  });
});

describe('assertSafeStagingId', () => {
  it('does not throw for a valid 32-hex-char id', () => {
    expect(() => assertSafeStagingId(randomBytes(16).toString('hex'))).not.toThrow();
  });

  it('throws HttpError for a path-traversal attempt', () => {
    let caught: unknown;
    try {
      assertSafeStagingId('../../../etc');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HttpError);
  });
});

describe('rescanStagingDir', () => {
  it('merges keys across every HTML file in the staging dir', async () => {
    await fs.writeFile(
      path.join(stagingRoot, 'index.html'),
      '<h1 data-edit="hero.title">Bienvenue</h1>',
      'utf-8'
    );
    await fs.mkdir(path.join(stagingRoot, 'sub'), { recursive: true });
    await fs.writeFile(
      path.join(stagingRoot, 'sub', 'about.html'),
      '<p data-edit="about.text">Qui sommes-nous</p>',
      'utf-8'
    );

    const result = await rescanStagingDir(stagingRoot, 'fr');

    expect(result.textKeys.sort()).toEqual(['about.text', 'hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.text']).toEqual({ fr: 'Qui sommes-nous' });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/unit/adminProjectService.test.ts`
Expected: FAIL — `walkHtmlFiles`, `assertSafeStagingId`, and `rescanStagingDir` are not exported yet (TypeScript import error / undefined at runtime).

- [ ] **Step 3: Implement**

Edit `src/services/adminProjectService.ts`:

Change `function assertSafeStagingId` to `export function assertSafeStagingId` (no body changes).

Change `async function walkHtmlFiles` to `export async function walkHtmlFiles` (no body changes).

Replace the scan-and-merge loop inside `scanUploadedZip` with a call to a new exported `rescanStagingDir`. Before `scanUploadedZip`, add:

```ts
export interface StagingScanResult {
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

export async function rescanStagingDir(stagingDir: string, defaultLanguage: string): Promise<StagingScanResult> {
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

  return { content, textKeys, imageKeys };
}
```

Then simplify `scanUploadedZip` to use it (replace the body from `const htmlFiles = await ensureIndexHtml(...)` through `return { stagingId, content, textKeys, imageKeys };`):

```ts
export async function scanUploadedZip(
  zipBuffer: Buffer,
  defaultLanguage: string,
  stagingRoot: string
): Promise<ScanUploadResult> {
  const stagingId = randomBytes(16).toString('hex');
  const stagingDir = path.join(stagingRoot, stagingId);

  try {
    const zip = new AdmZip(zipBuffer);
    await fs.mkdir(stagingDir, { recursive: true });
    zip.extractAllTo(stagingDir, true);
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true });
    throw new HttpError(400, 'INVALID_ZIP', `Fichier zip invalide : ${(err as Error).message}`);
  }

  await ensureIndexHtml(stagingDir, await walkHtmlFiles(stagingDir));
  const scanResult = await rescanStagingDir(stagingDir, defaultLanguage);

  return { stagingId, ...scanResult };
}
```

`ScanUploadResult`'s shape is unchanged (`{ stagingId, content, textKeys, imageKeys }`), so nothing downstream of `scanUploadedZip` needs to change.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/unit/adminProjectService.test.ts`
Expected: PASS — both the new tests and every pre-existing test in the file (`scanUploadedZip`, `createProject`, `deleteProject`, `exportProject`, `rollbackProject` describe blocks), confirming the refactor is behavior-preserving.

- [ ] **Step 5: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "refactor: export staging helpers and factor out rescanStagingDir"
```

---

### Task 5: `POST /api/admin/projects/:stagingId/extract` route

**Files:**
- Modify: `src/routes/admin/projects.routes.ts`
- Test: `tests/unit/projects.routes.test.ts`

**Interfaces:**
- Consumes: `walkHtmlFiles`, `assertSafeStagingId`, `rescanStagingDir` from `../../services/adminProjectService` (Task 4); `extractTagsInStaging` from `../../services/aiTagService` (Task 3).
- `ProjectsRouterDeps` gains `anthropicApiKey: string`.
- Route response body: `{ content: ContentMap; textKeys: string[]; imageKeys: string[]; files: ExtractFileResult[] }`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/unit/projects.routes.test.ts`. First, add the extraction mock near the existing `netlifyClient` mock at the top of the file:

```ts
vi.mock('../../src/services/anthropicClient', () => ({
  extractTags: vi.fn(),
}));
import { extractTags } from '../../src/services/anthropicClient';
```

Update `buildApp()` to pass `anthropicApiKey` (default to a fake key so existing/new happy-path tests work; individual tests override per-request via a second `buildApp` call where needed):

```ts
function buildApp(anthropicApiKey = 'fake-anthropic-key') {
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
      anthropicApiKey,
    })
  );
  app.use(errorHandler);
  return app;
}
```

(Every existing call site of `buildApp()` in the file keeps working unchanged since the new parameter has a default.)

Add `vi.mocked(extractTags).mockReset();` inside the existing top-level `beforeEach`.

Add a new describe block, after `POST /api/admin/projects/scan`:

```ts
describe('POST /api/admin/projects/:stagingId/extract', () => {
  it('tags the staged HTML, overwrites it, and returns the re-scanned keys plus a per-file report', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1>Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Bienvenue</h1>');

    const res = await request(buildApp())
      .post(`/api/admin/projects/${scanRes.body.stagingId}/extract`)
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(res.body.files).toEqual([{ file: 'index.html', status: 'ok' }]);
  });

  it('returns a per-file error and keeps the original content when the AI response changes the text', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1>Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    vi.mocked(extractTags).mockResolvedValue('<h1 data-edit="hero.title">Welcome</h1>');

    const res = await request(buildApp())
      .post(`/api/admin/projects/${scanRes.body.stagingId}/extract`)
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.files[0].status).toBe('error');
    expect(res.body.textKeys).toEqual([]); // original untagged file, so still nothing detected
  });

  it('returns 503 when ANTHROPIC_API_KEY is not configured', async () => {
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('<h1>Bienvenue</h1>'));
    const scanRes = await request(buildApp())
      .post('/api/admin/projects/scan')
      .field('defaultLanguage', 'fr')
      .attach('site', zip.toBuffer(), 'site.zip');

    const res = await request(buildApp('')) // empty apiKey = not configured
      .post(`/api/admin/projects/${scanRes.body.stagingId}/extract`)
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_NOT_CONFIGURED');
    expect(vi.mocked(extractTags)).not.toHaveBeenCalled();
  });

  it('rejects an invalid stagingId', async () => {
    const res = await request(buildApp())
      .post('/api/admin/projects/../../../etc/extract')
      .send({ defaultLanguage: 'fr' });

    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/unit/projects.routes.test.ts`
Expected: FAIL — `../../src/services/anthropicClient` doesn't exist as a mockable path yet from the route's perspective is fine (Task 2 created it), but the route itself (`POST /:stagingId/extract`) doesn't exist yet, so all four new tests fail with 404, and `buildApp` fails to typecheck without `anthropicApiKey` in `ProjectsRouterDeps`.

- [ ] **Step 3: Implement**

Edit `src/routes/admin/projects.routes.ts`. Add `import path from 'node:path';` as a new import line, and replace the existing

```ts
import { scanUploadedZip, createProject, deleteProject } from '../../services/adminProjectService';
```

with

```ts
import {
  scanUploadedZip,
  createProject,
  deleteProject,
  walkHtmlFiles,
  assertSafeStagingId,
  rescanStagingDir,
} from '../../services/adminProjectService';
import { extractTagsInStaging } from '../../services/aiTagService';
```

Extend `ProjectsRouterDeps`:

```ts
export interface ProjectsRouterDeps {
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
  sessionSecret: string;
  secureCookies: boolean;
  anthropicApiKey: string;
}
```

Add the new route (after the `POST /scan` handler, before `POST /`):

```ts
  router.post(
    '/:stagingId/extract',
    asyncHandler(async (req, res) => {
      const { stagingId } = req.params;
      assertSafeStagingId(stagingId);
      if (!deps.anthropicApiKey) {
        throw new HttpError(
          503,
          'AI_NOT_CONFIGURED',
          "Extraction IA non configurée (ANTHROPIC_API_KEY manquante)"
        );
      }
      const defaultLanguage = (req.body.defaultLanguage as string) || 'fr';
      const stagingDir = path.join(deps.stagingRoot, stagingId);

      const htmlFiles = await walkHtmlFiles(stagingDir);
      const extraction = await extractTagsInStaging(stagingDir, htmlFiles, deps.anthropicApiKey);
      const scanResult = await rescanStagingDir(stagingDir, defaultLanguage);

      res.json({ ...scanResult, files: extraction.files });
    })
  );
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/unit/projects.routes.test.ts`
Expected: PASS (all tests in the file, including every pre-existing describe block)

- [ ] **Step 5: Commit**

```bash
git add src/routes/admin/projects.routes.ts tests/unit/projects.routes.test.ts
git commit -m "feat: add POST /api/admin/projects/:stagingId/extract route"
```

---

### Task 6: Wire `anthropicApiKey` through `app.ts` and `server.ts`

**Files:**
- Modify: `src/app.ts`
- Modify: `src/server.ts`
- Test: `tests/unit/app.test.ts`

**Interfaces:**
- `AppConfig` gains `anthropicApiKey: string`.

- [ ] **Step 1: Write the failing test**

Edit `tests/unit/app.test.ts` — add `anthropicApiKey: 'fake-anthropic-key'` to the config object inside `buildApp()`:

```ts
function buildApp() {
  return createApp({
    sessionSecret: 'test-secret',
    adminPasswordHash: passwordHash,
    projectsRoot: path.join(root, 'projects'),
    registryPath: path.join(root, 'projects.json'),
    stagingRoot: path.join(root, 'staging'),
    netlifyApiToken: 'fake-token',
    publicDir: path.join(root, 'public'),
    secureCookies: false,
    resendApiKey: 'fake-resend-key',
    resendFromEmail: 'no-reply@example.com',
    publicBaseUrl: 'http://localhost:3000',
    anthropicApiKey: 'fake-anthropic-key',
  });
}
```

Add a new test in the `describe('createApp', ...)` block, right after the existing `'rejects an unauthenticated request to a protected admin route'` test:

```ts
  it('rejects an unauthenticated request to the extract route', async () => {
    const res = await request(buildApp()).post('/api/admin/projects/deadbeefdeadbeefdeadbeefdeadbeef/extract');
    expect(res.status).toBe(401);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/unit/app.test.ts`
Expected: FAIL — `createApp({...})` doesn't accept/require `anthropicApiKey` yet, so this is a TypeScript compile error under Vitest; run `npm run typecheck` to confirm the same failure shows there too.

- [ ] **Step 3: Implement**

Edit `src/app.ts` — extend `AppConfig`:

```ts
export interface AppConfig {
  sessionSecret: string;
  adminPasswordHash: string;
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
  publicDir: string;
  secureCookies: boolean;
  resendApiKey: string;
  resendFromEmail: string;
  publicBaseUrl: string;
  anthropicApiKey: string;
}
```

Add it to `projectsDeps`:

```ts
  const projectsDeps = {
    projectsRoot: config.projectsRoot,
    registryPath: config.registryPath,
    stagingRoot: config.stagingRoot,
    netlifyApiToken: config.netlifyApiToken,
    sessionSecret: config.sessionSecret,
    secureCookies: config.secureCookies,
    anthropicApiKey: config.anthropicApiKey,
  };
```

Edit `src/server.ts` — add `anthropicApiKey: env.anthropicApiKey,` to the `createApp({...})` call (after `publicBaseUrl: env.publicBaseUrl,`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/unit/app.test.ts`
Expected: PASS (all tests in the file)

Run: `npm run typecheck`
Expected: no errors

- [ ] **Step 5: Commit**

```bash
git add src/app.ts src/server.ts tests/unit/app.test.ts
git commit -m "feat: wire anthropicApiKey through app config"
```

---

### Task 7: Admin UI — "Extract with AI" button

**Files:**
- Modify: `public/admin/new-project.html`
- Modify: `public/admin/js/admin-api.js`
- Modify: `public/admin/js/new-project.js`

No automated test — the rest of `public/admin/js/` (`dashboard.js`, `login.js`, etc.) has no test coverage in this repo either (`vitest.config.ts` only includes `tests/**/*.test.ts`, and there's no browser/jsdom test setup). Verify manually per Step 4 below.

**Interfaces:**
- Consumes: `POST /api/admin/projects/:stagingId/extract` (Task 5), response shape `{ content, textKeys, imageKeys, files }`.
- Adds: `AdminApi.extractWithAi(stagingId, defaultLanguage)`.

- [ ] **Step 1: Add the button and status/error elements**

Edit `public/admin/new-project.html` — inside `<section id="step-review" class="card" hidden>`, insert right after `<h3>2. Review and configure</h3>` and before `<p class="muted">Elements detected in the site:</p>`:

```html
      <button type="button" id="extract-btn" class="secondary button">Extract with AI</button>
      <p id="extract-status" class="muted" hidden></p>
      <p id="extract-error" class="error" hidden></p>
```

- [ ] **Step 2: Add the API call**

Edit `public/admin/js/admin-api.js` — add to the returned object, after `rollback` and before `exportUrl`:

```js
    extractWithAi: (stagingId, defaultLanguage) =>
      request(`/projects/${encodeURIComponent(stagingId)}/extract`, {
        method: 'POST',
        body: JSON.stringify({ defaultLanguage }),
      }),
```

- [ ] **Step 3: Add the click handler**

Edit `public/admin/js/new-project.js` — add after the `renderDetected()` function definition, before the `config-form` submit listener:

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
    scanResult = {
      ...scanResult,
      content: result.content,
      textKeys: result.textKeys,
      imageKeys: result.imageKeys,
    };
    renderDetected();

    const failed = result.files.filter((f) => f.status === 'error');
    const ok = result.files.length - failed.length;
    statusEl.textContent =
      failed.length === 0
        ? `${ok}/${result.files.length} page(s) extracted successfully.`
        : `${ok}/${result.files.length} page(s) extracted. Failed: ${failed
            .map((f) => `${f.file} (${f.error})`)
            .join(', ')}`;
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

- [ ] **Step 4: Manual verification**

1. Set `ANTHROPIC_API_KEY` in your local `.env` to a real key.
2. `npm run dev`.
3. Log into the admin UI, go to "New project", upload a zip containing at least one untagged HTML file (e.g. `<h1>Bienvenue</h1>` with no `data-edit`).
4. On the review step, confirm "No editable elements detected" shows first (nothing tagged yet).
5. Click "Extract with AI". Confirm the button shows "Extracting…" and disables, then re-enables; confirm the detected-elements list now shows the AI-added keys, and the status line reports "N/N page(s) extracted successfully."
6. Repeat with `ANTHROPIC_API_KEY` unset (restart `npm run dev` without it) and confirm clicking the button shows a visible error message instead of a silent failure.

- [ ] **Step 5: Commit**

```bash
git add public/admin/new-project.html public/admin/js/admin-api.js public/admin/js/new-project.js
git commit -m "feat: add Extract with AI button to the admin new-project review step"
```

---

## Post-plan checklist

- [ ] `npm test` — full suite passes
- [ ] `npm run typecheck` — no errors
- [ ] Manual verification from Task 7 Step 4 completed
