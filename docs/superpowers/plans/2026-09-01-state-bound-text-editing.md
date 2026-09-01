# State-Bound Text Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `{{ key }}` placeholders in x-dc/DCLogic components (Claude Design exports) editable through CMStatic when their default value is a plain string in the component's `state`, via a deterministic (no-AI) tagging pass plus render-time script patching.

**Architecture:** A new pure-function service, `stateBindingService.ts`, does static text analysis (brace-matching + regex, no JS parser dependency, no LLM call) to (a) find `state`-bound `{{ key }}` text eligible for editing and tag it with `data-edit`/`data-edit-state`, and (b) look up a state key's current literal default inside its `<script type="text/x-dc">`. `scanner.ts` uses that lookup to seed `content.json` with the real default instead of the literal `{{ key }}` placeholder text. `siteGenerator.ts` uses it again at every render (publish and live-editing preview) to patch the matching literal inside the script — covering both the initial default and any reset call that reuses the same literal (e.g. "revert to default after a timeout"). `adminProjectService.ts` runs the tagging pass unconditionally on every zip upload, before the optional AI extraction step.

**Tech Stack:** TypeScript, `cheerio`, Vitest.

**Spec:** `docs/superpowers/specs/2026-09-01-state-bound-text-editing-design.md`

## Global Constraints

- No AI/LLM call anywhere in this feature — pure static analysis (brace-matching + regex over the script's text), deterministic, unit-testable without mocking a model.
- The tagging pass (`tagStateBoundText`) never modifies element text or `<script>` content in the staged source file — it only adds the `data-edit`/`data-edit-state` attributes. Script content is only ever patched transiently at render time (publish/preview), never persisted back to the staged/stored source.
- A state key is eligible only if **all** of these hold, checked in this order — any single failure means: leave it completely untagged, current (no-op) behavior:
  1. `state = { ..., KEY: 'literal', ... }` where the value is a plain quoted string literal immediately followed by `,` or `}` (not part of a larger expression).
  2. `renderVals()` contains a direct, unmodified passthrough `KEY: this.state.KEY`.
  3. The document body contains **exactly one** element whose trimmed text is exactly `{{ KEY }}` (flexible internal whitespace).
  4. That element is not a custom element (tag name containing a hyphen) and has no such ancestor.
- `data-edit-state` is always stripped by both `renderHtmlForLanguage` and `renderPreviewHtml` before their output ships — it is a server-side-only signal, never exposed to the client (unlike `data-edit`, which `renderPreviewHtml` keeps for `editable.js`).
- Generated `data-edit` keys use the `dynamic.<kebab-case-of-property-name>` shape (e.g. `shareLabel` → `dynamic.share-label`), with a numeric suffix (`-2`, `-3`, ...) appended on collision with an existing `data-edit` key in the same document.

---

### Task 1: `stateBindingService.ts` — parsing helpers and `readStateLiteral`

**Files:**
- Create: `src/services/stateBindingService.ts`
- Test: `tests/unit/stateBindingService.test.ts`

**Interfaces:**
- Produces: `readStateLiteral($: cheerio.CheerioAPI, key: string): { scriptIndex: number; literal: string } | null` — searches every `<script type="text/x-dc">` containing `extends DCLogic` for a `state = { key: 'literal' }` entry; returns the match only if found in **exactly one** script, else `null`. `scriptIndex` is the 0-based index into `$('script[type="text/x-dc"]')`.
- Produces (internal, not exported): `extractBlockAfter(text, markerRegex)`, `extractBalancedBraceBlock(text, openBraceIndex)`, `escapeRegex(s)`, `extractStringLiteral(objectBlock, key)`. Task 2 reuses `extractBlockAfter` and `escapeRegex`.

- [ ] **Step 1: Write the failing tests**

Create `tests/unit/stateBindingService.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { readStateLiteral } from '../../src/services/stateBindingService';

const DC_SCRIPT = `
class Component extends DCLogic {
  state = { clock: '', shareLabel: 'Share this card' };
  renderVals() {
    return {
      clock: this.state.clock,
      shareLabel: this.state.shareLabel,
    };
  }
}
`;

function loadFixture(scriptBody: string) {
  return cheerio.load(`
    <html><body>
      <x-dc><button>{{ shareLabel }}</button></x-dc>
      <script type="text/x-dc">${scriptBody}</script>
    </body></html>
  `);
}

describe('readStateLiteral', () => {
  it('finds the literal default for a state key inside a DCLogic script', () => {
    const $ = loadFixture(DC_SCRIPT);
    expect(readStateLiteral($, 'shareLabel')).toEqual({ scriptIndex: 0, literal: 'Share this card' });
  });

  it('returns null when the key is not present in any state object', () => {
    const $ = loadFixture(DC_SCRIPT);
    expect(readStateLiteral($, 'missingKey')).toBeNull();
  });

  it('returns null when the key appears in more than one DCLogic script (ambiguous)', () => {
    const $ = cheerio.load(`
      <html><body>
        <script type="text/x-dc">class A extends DCLogic { state = { label: 'One' }; }</script>
        <script type="text/x-dc">class B extends DCLogic { state = { label: 'Two' }; }</script>
      </body></html>
    `);
    expect(readStateLiteral($, 'label')).toBeNull();
  });

  it('ignores a script tag that is not a DCLogic component', () => {
    const $ = cheerio.load(`
      <html><body>
        <script>const state = { shareLabel: 'Not DCLogic' };</script>
      </body></html>
    `);
    expect(readStateLiteral($, 'shareLabel')).toBeNull();
  });

  it('does not match a state value that is a computed expression, not a plain literal', () => {
    const $ = cheerio.load(`
      <html><body>
        <script type="text/x-dc">
class Component extends DCLogic {
  state = { telegramUrl: 'https://t.me/' + 'x' };
}
        </script>
      </body></html>
    `);
    expect(readStateLiteral($, 'telegramUrl')).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/stateBindingService.test.ts`
Expected: FAIL — `Cannot find module '../../src/services/stateBindingService'`

- [ ] **Step 3: Write the implementation**

Create `src/services/stateBindingService.ts`:

```ts
import * as cheerio from 'cheerio';

const DC_SCRIPT_SELECTOR = 'script[type="text/x-dc"]';
const DC_LOGIC_CLASS_RE = /class\s+\w+\s+extends\s+DCLogic\b/;

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractBalancedBraceBlock(text: string, openBraceIndex: number): string | null {
  if (text[openBraceIndex] !== '{') return null;
  let depth = 0;
  let inString: '"' | "'" | null = null;
  for (let i = openBraceIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(openBraceIndex, i + 1);
    }
  }
  return null;
}

export function extractBlockAfter(text: string, marker: RegExp): string | null {
  const markerMatch = marker.exec(text);
  if (!markerMatch) return null;
  const openBraceIndex = markerMatch.index + markerMatch[0].length - 1;
  return extractBalancedBraceBlock(text, openBraceIndex);
}

function extractStringLiteral(objectBlock: string, key: string): { literal: string } | null {
  const re = new RegExp(`\\b${escapeRegex(key)}\\s*:\\s*(['"])((?:(?!\\1)[^\\\\]|\\\\.)*)\\1\\s*(?=,|\\})`);
  const match = re.exec(objectBlock);
  return match ? { literal: match[2] } : null;
}

export interface StateLiteralMatch {
  scriptIndex: number;
  literal: string;
}

export function readStateLiteral($: cheerio.CheerioAPI, key: string): StateLiteralMatch | null {
  const matches: StateLiteralMatch[] = [];

  $(DC_SCRIPT_SELECTOR).each((i, el) => {
    const scriptText = $(el).text();
    if (!DC_LOGIC_CLASS_RE.test(scriptText)) return;

    const stateBlock = extractBlockAfter(scriptText, /state\s*=\s*\{/);
    if (!stateBlock) return;

    const found = extractStringLiteral(stateBlock, key);
    if (!found) return;

    matches.push({ scriptIndex: i, literal: found.literal });
  });

  return matches.length === 1 ? matches[0] : null;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/stateBindingService.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add src/services/stateBindingService.ts tests/unit/stateBindingService.test.ts
git commit -m "feat: add readStateLiteral for x-dc/DCLogic state lookup"
```

---

### Task 2: `stateBindingService.ts` — `tagStateBoundText`

**Files:**
- Modify: `src/services/stateBindingService.ts`
- Test: `tests/unit/stateBindingService.test.ts`

**Interfaces:**
- Consumes: `extractBlockAfter`, `escapeRegex` from Task 1 (same file).
- Produces: `tagStateBoundText(html: string): string` — pure, synchronous. Used by Task 5.

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/stateBindingService.test.ts`:

```ts
import { tagStateBoundText } from '../../src/services/stateBindingService';

describe('tagStateBoundText', () => {
  const goldenHtml = `<html><body>
    <x-dc>
      <button type="button" onclick="{{ share }}">
        {{ shareLabel }}
      </button>
    </x-dc>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { clock: '', shareLabel: 'Share this card' };
  renderVals() {
    return {
      clock: this.state.clock,
      shareLabel: this.state.shareLabel,
      share: async () => {
        this.setState({ shareLabel: 'Link copied' });
        setTimeout(() => this.setState({ shareLabel: 'Share this card' }), 2000);
      }
    };
  }
}
    </script>
  </body></html>`;

  it('tags the element rendering a plain-string state default', () => {
    const $ = cheerio.load(tagStateBoundText(goldenHtml));
    const button = $('button');
    expect(button.attr('data-edit')).toBe('dynamic.share-label');
    expect(button.attr('data-edit-state')).toBe('shareLabel');
  });

  it('does not modify the script content or the placeholder text', () => {
    const result = tagStateBoundText(goldenHtml);
    expect(result).toContain("shareLabel: 'Share this card'");
    expect(result).toContain('{{ shareLabel }}');
  });

  it('skips a state key whose default is a computed expression, not a literal', () => {
    const html = `<html><body>
      <span>{{ telegramUrl }}</span>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { telegramUrl: 'https://t.me/' + 'x' };
  renderVals() {
    return { telegramUrl: this.state.telegramUrl };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a key that renderVals does not pass through unchanged', () => {
    const html = `<html><body>
      <span>{{ label }}</span>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.sharing ? 'A' : 'B' };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a key whose placeholder appears more than once in the body', () => {
    const html = `<html><body>
      <span>{{ label }}</span>
      <span>{{ label }}</span>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips an element nested inside a custom element', () => {
    const html = `<html><body>
      <x-widget><span>{{ label }}</span></x-widget>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('appends a numeric suffix when the generated key collides with an existing data-edit', () => {
    const html = `<html><body>
      <h1 data-edit="dynamic.share-label">Already used</h1>
      <button>{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return { shareLabel: this.state.shareLabel };
  }
}
      </script>
    </body></html>`;
    const $ = cheerio.load(tagStateBoundText(html));
    expect($('button').attr('data-edit')).toBe('dynamic.share-label-2');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/stateBindingService.test.ts`
Expected: FAIL — `tagStateBoundText is not a function` (or similar)

- [ ] **Step 3: Write the implementation**

Append to `src/services/stateBindingService.ts` (below `readStateLiteral`):

```ts
function isPassthroughInRenderVals(scriptText: string, key: string): boolean {
  const renderValsBody = extractBlockAfter(scriptText, /renderVals\s*\([^)]*\)\s*\{/);
  if (!renderValsBody) return false;
  const passthroughRe = new RegExp(`\\b${escapeRegex(key)}\\s*:\\s*this\\.state\\.${escapeRegex(key)}\\b`);
  return passthroughRe.test(renderValsBody);
}

function isCustomElementOrInsideOne(target: cheerio.Cheerio<any>): boolean {
  let current = target;
  while (current.length > 0) {
    const tagName = current.prop('tagName');
    if (typeof tagName === 'string' && tagName.includes('-')) return true;
    current = current.parent();
  }
  return false;
}

function toKebabCase(camel: string): string {
  return camel.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

export function tagStateBoundText(html: string): string {
  const $ = cheerio.load(html);
  const existingKeys = new Set<string>(
    $('[data-edit]')
      .map((_, el) => $(el).attr('data-edit'))
      .get()
      .filter((k): k is string => !!k)
  );

  $(DC_SCRIPT_SELECTOR).each((_, scriptEl) => {
    const scriptText = $(scriptEl).text();
    if (!DC_LOGIC_CLASS_RE.test(scriptText)) return;

    const stateBlock = extractBlockAfter(scriptText, /state\s*=\s*\{/);
    if (!stateBlock) return;

    const literalRe = /(\w+)\s*:\s*(['"])((?:(?!\2)[^\\]|\\.)*)\2\s*(?=,|\})/g;
    let match: RegExpExecArray | null;
    while ((match = literalRe.exec(stateBlock)) !== null) {
      const key = match[1];
      if (!isPassthroughInRenderVals(scriptText, key)) continue;

      const placeholderRe = new RegExp(`^\\{\\{\\s*${escapeRegex(key)}\\s*\\}\\}$`);
      const candidates = $('body *').filter((_i, el) => {
        const $el = $(el);
        if ($el.is('script, style')) return false;
        if ($el.children().length > 0) return false;
        return placeholderRe.test($el.text().trim());
      });
      if (candidates.length !== 1) continue;

      const target = candidates.eq(0);
      if (target.attr('data-edit-state')) continue;
      if (isCustomElementOrInsideOne(target)) continue;

      let generatedKey = `dynamic.${toKebabCase(key)}`;
      let suffix = 2;
      while (existingKeys.has(generatedKey)) {
        generatedKey = `dynamic.${toKebabCase(key)}-${suffix}`;
        suffix++;
      }
      existingKeys.add(generatedKey);

      target.attr('data-edit', generatedKey);
      target.attr('data-edit-state', key);
    }
  });

  return $.html();
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/stateBindingService.test.ts`
Expected: PASS (12 tests total: 5 from Task 1 + 7 from this task)

- [ ] **Step 5: Commit**

```bash
git add src/services/stateBindingService.ts tests/unit/stateBindingService.test.ts
git commit -m "feat: add tagStateBoundText to tag eligible x-dc state-bound text"
```

---

### Task 3: `scanner.ts` — seed from the script literal, not the placeholder

**Files:**
- Modify: `src/services/scanner.ts:29-33`
- Test: `tests/unit/scanner.test.ts`

**Interfaces:**
- Consumes: `readStateLiteral` from Task 1 (`src/services/stateBindingService.ts`).

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/scanner.test.ts` (inside the existing `describe('scanHtml', ...)` block, before its closing `});`):

```ts
  it('seeds a data-edit-state field from the linked script literal, not the {{ }} placeholder text', () => {
    const html = `<html><body>
      <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
}
      </script>
    </body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.content['dynamic.share-label']).toEqual({ fr: 'Share this card' });
  });

  it('seeds an empty string when the linked script literal cannot be found', () => {
    const html = `<html><body>
      <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    </body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.content['dynamic.share-label']).toEqual({ fr: '' });
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/scanner.test.ts`
Expected: FAIL — both new tests get `{ fr: '{{ shareLabel }}' }` instead of the expected value.

- [ ] **Step 3: Write the implementation**

In `src/services/scanner.ts`, add the import:

```ts
import { readStateLiteral } from './stateBindingService';
```

Replace the `[data-edit]` loop (currently lines 29-33):

```ts
  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    textKeys.push(key);
    content[key] = { [defaultLanguage]: $(el).text().trim() };
  });
```

with:

```ts
  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    textKeys.push(key);
    const stateKey = $(el).attr('data-edit-state');
    const value = stateKey ? (readStateLiteral($, stateKey)?.literal ?? '') : $(el).text().trim();
    content[key] = { [defaultLanguage]: value };
  });
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/scanner.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add src/services/scanner.ts tests/unit/scanner.test.ts
git commit -m "fix: seed data-edit-state fields from the script literal, not the placeholder"
```

---

### Task 4: `siteGenerator.ts` — patch the script at render time

**Files:**
- Modify: `src/services/siteGenerator.ts:1-56`
- Test: `tests/unit/siteGenerator.test.ts`
- Test: `tests/unit/siteGeneratorPreview.test.ts`

**Interfaces:**
- Consumes: `readStateLiteral` from Task 1 (`src/services/stateBindingService.ts`).

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/siteGenerator.test.ts` (after the closing `});` of the `describe('renderHtmlForLanguage', ...)` block, before `describe('generateSite', ...)`):

```ts
describe('renderHtmlForLanguage: state-bound text', () => {
  const stateBoundHtml = `<html><body>
    <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return {
      shareLabel: this.state.shareLabel,
      share: async () => {
        this.setState({ shareLabel: 'Link copied' });
        setTimeout(() => this.setState({ shareLabel: 'Share this card' }), 2000);
      }
    };
  }
}
    </script>
  </body></html>`;

  it('patches both the state initializer and a same-literal reset call, and strips data-edit-state', () => {
    const content = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderHtmlForLanguage(stateBoundHtml, content, 'fr', 'fr');

    expect((result.match(/shareLabel: 'Partager cette carte'/g) ?? []).length).toBe(2);
    expect(result).not.toContain('Share this card');
    expect(result).toContain('Link copied');
    expect(result).not.toContain('data-edit-state');
    expect(result).not.toContain('data-edit=');
  });

  it('still applies the plain text substitution and strips data-edit-state when the linked script key cannot be found', () => {
    const html = `<button data-edit="dynamic.share-label" data-edit-state="missingKey">{{ shareLabel }}</button>`;
    const content = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderHtmlForLanguage(html, content, 'fr', 'fr');

    expect(result).toContain('Partager cette carte');
    expect(result).not.toContain('data-edit-state');
    expect(result).not.toContain('data-edit=');
  });
});
```

Append to `tests/unit/siteGeneratorPreview.test.ts` (before the final closing `});` of the file):

```ts

describe('renderPreviewHtml: state-bound text', () => {
  const stateBoundHtml = `<html><body>
    <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return { shareLabel: this.state.shareLabel };
  }
}
    </script>
  </body></html>`;

  it('patches the script default but keeps data-edit and strips data-edit-state', () => {
    const stateContent = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderPreviewHtml(stateBoundHtml, stateContent, 'fr', 'fr', '/api/edit/x/preview/fr');

    expect(result).toContain("shareLabel: 'Partager cette carte'");
    expect(result).toContain('data-edit="dynamic.share-label"');
    expect(result).not.toContain('data-edit-state');
  });
});
```

Also append, inside the existing `describe('generateSite', ...)` block in `tests/unit/siteGenerator.test.ts` (after the last `it(...)`, before its closing `});`):

```ts

  it('patches the state-bound script independently per language', async () => {
    await fs.writeFile(
      path.join(sourceDir, 'index.html'),
      `<html><body>
        <h1 data-edit="hero.title">placeholder</h1>
        <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
        <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() { return { shareLabel: this.state.shareLabel }; }
}
        </script>
      </body></html>`,
      'utf-8'
    );

    await generateSite({
      sourceDir,
      outDir,
      content: {
        'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
        'dynamic.share-label': { fr: 'Partager', en: 'Share' },
      },
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
    });

    const frHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf-8');
    expect(frHtml).toContain("shareLabel: 'Partager'");

    const enHtml = await fs.readFile(path.join(outDir, 'en', 'index.html'), 'utf-8');
    expect(enHtml).toContain("shareLabel: 'Share'");
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/siteGenerator.test.ts tests/unit/siteGeneratorPreview.test.ts`
Expected: FAIL — the three new tests don't see the script patched (`data-edit-state` still present, literal unchanged).

- [ ] **Step 3: Write the implementation**

In `src/services/siteGenerator.ts`, add the import at the top (after the existing `SHARED_IMAGE_KEY` import):

```ts
import { readStateLiteral } from './stateBindingService';
```

Add these helpers right after the imports, before `renderHtmlForLanguage`:

```ts
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeJsStringLiteral(s: string, quote: string): string {
  const escaped = s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n');
  return escaped.split(quote).join(`\\${quote}`);
}

function patchStateBoundScript($: ReturnType<typeof cheerio.load>, jsKey: string, newValue: string): void {
  const match = readStateLiteral($, jsKey);
  if (!match) return;

  const script = $('script[type="text/x-dc"]').eq(match.scriptIndex);
  const scriptText = script.text();
  const pattern = new RegExp(`(${escapeRegex(jsKey)}\\s*:\\s*)(['"])${escapeRegex(match.literal)}\\2`, 'g');
  const patched = scriptText.replace(
    pattern,
    (_full, prefix: string, quote: string) => `${prefix}${quote}${escapeJsStringLiteral(newValue, quote)}${quote}`
  );
  script.text(patched);
}
```

Replace the `[data-edit]` loop in `renderHtmlForLanguage` (currently):

```ts
  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key) return;
    if (!(key in content)) {
      // Key entirely absent from content (e.g. new markup added after the
      // initial scan): leave the existing text untouched, just strip the
      // attribute. Never blank an element for a key we know nothing about.
      $(el).removeAttr('data-edit');
      return;
    }
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    $(el).removeAttr('data-edit');
  });
```

with:

```ts
  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    const stateKey = $(el).attr('data-edit-state');
    if (!key) return;
    if (!(key in content)) {
      // Key entirely absent from content (e.g. new markup added after the
      // initial scan): leave the existing text untouched, just strip the
      // attribute. Never blank an element for a key we know nothing about.
      $(el).removeAttr('data-edit');
      if (stateKey) $(el).removeAttr('data-edit-state');
      return;
    }
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    if (stateKey) {
      patchStateBoundScript($, stateKey, value);
      $(el).removeAttr('data-edit-state');
    }
    $(el).removeAttr('data-edit');
  });
```

Replace the `[data-edit]` loop in `renderPreviewHtml` (currently):

```ts
  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    if (!key || !(key in content)) return;
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
  });
```

with:

```ts
  $('[data-edit]').each((_, el) => {
    const key = $(el).attr('data-edit');
    const stateKey = $(el).attr('data-edit-state');
    if (!key || !(key in content)) {
      if (stateKey) $(el).removeAttr('data-edit-state');
      return;
    }
    const entry = content[key];
    const value = entry[lang] || entry[defaultLanguage] || '';
    $(el).text(value);
    if (stateKey) {
      patchStateBoundScript($, stateKey, value);
      $(el).removeAttr('data-edit-state');
    }
  });
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/unit/siteGenerator.test.ts tests/unit/siteGeneratorPreview.test.ts`
Expected: PASS (all tests in both files)

- [ ] **Step 5: Commit**

```bash
git add src/services/siteGenerator.ts tests/unit/siteGenerator.test.ts tests/unit/siteGeneratorPreview.test.ts
git commit -m "feat: patch x-dc state-bound script literals at render time"
```

---

### Task 5: `adminProjectService.ts` — run the tagging pass on every upload

**Files:**
- Modify: `src/services/adminProjectService.ts:103-124`
- Test: `tests/unit/adminProjectService.test.ts`

**Interfaces:**
- Consumes: `tagStateBoundText` from Task 2 (`src/services/stateBindingService.ts`).

- [ ] **Step 1: Write the failing test**

Add to `tests/unit/adminProjectService.test.ts`, inside the existing `describe('scanUploadedZip', ...)` block (after its first test):

```ts
  it('tags and seeds a state-bound {{ key }} from a DCLogic component during scan', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'index.html',
      Buffer.from(`<html><body>
      <button>{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return { shareLabel: this.state.shareLabel };
  }
}
      </script>
    </body></html>`)
    );
    const zipBuffer = zip.toBuffer();

    const result = await scanUploadedZip(zipBuffer, 'fr', stagingRoot);

    expect(result.textKeys).toContain('dynamic.share-label');
    expect(result.content['dynamic.share-label']).toEqual({ fr: 'Share this card' });

    const extractedFile = await fs.readFile(path.join(stagingRoot, result.stagingId, 'index.html'), 'utf-8');
    expect(extractedFile).toContain('data-edit="dynamic.share-label"');
    expect(extractedFile).toContain('data-edit-state="shareLabel"');
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: FAIL — the new test's assertions on `textKeys`/`content`/tagged file don't hold (nothing is tagged yet).

- [ ] **Step 3: Write the implementation**

In `src/services/adminProjectService.ts`, add the import (alongside the existing `scanHtml` import):

```ts
import { tagStateBoundText } from './stateBindingService';
```

Replace the body of `scanUploadedZip` (currently):

```ts
  await ensureIndexHtml(stagingDir, await walkHtmlFiles(stagingDir));
  const scanResult = await rescanStagingDir(stagingDir, defaultLanguage);

  return { stagingId, ...scanResult };
```

with:

```ts
  await ensureIndexHtml(stagingDir, await walkHtmlFiles(stagingDir));

  const htmlFiles = await walkHtmlFiles(stagingDir);
  for (const relFile of htmlFiles) {
    const filePath = path.join(stagingDir, relFile);
    const html = await fs.readFile(filePath, 'utf-8');
    await fs.writeFile(filePath, tagStateBoundText(html), 'utf-8');
  }

  const scanResult = await rescanStagingDir(stagingDir, defaultLanguage);

  return { stagingId, ...scanResult };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/adminProjectService.test.ts`
Expected: PASS (all tests in the file)

- [ ] **Step 5: Run the full test suite**

Run: `npx vitest run`
Expected: PASS, all files (no regressions in any other suite)

- [ ] **Step 6: Commit**

```bash
git add src/services/adminProjectService.ts tests/unit/adminProjectService.test.ts
git commit -m "feat: tag state-bound text on every zip upload, before AI extraction"
```
