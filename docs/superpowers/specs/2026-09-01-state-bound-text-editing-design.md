# Editable text bound to x-dc/DCLogic component state

Date: 2026-09-01
Status: Approved for planning

## Problem

Sites imported into CMStatic increasingly come from Claude Design exports:
a static HTML shell around a `<script type="text/x-dc">` block defining
`class Component extends DCLogic { state = {...}; renderVals() {...} }`,
whose values fill `{{ key }}` placeholders in the surrounding markup at
runtime (via `support.js`). Any placeholder whose default lives in that
JS `state` object — e.g. a share button's idle label, `{{ shareLabel }}`,
initialized as `state = { shareLabel: 'Share this card' }` — cannot be made
editable today: [[2026-08-31-ai-tag-extraction-design]]'s extraction prompt
correctly refuses to tag `{{ }}`-bound text (added after live testing showed
the model is unreliable even at *leaving it alone*, let alone safely
rewriting the surrounding script — see the aiTagService.ts commit from
2026-09-01), so this content is permanently stuck at its build-time default,
with no path to client editability.

Runtime assumption (unverified here): this design assumes the x-dc/DCLogic
runtime re-renders `{{ key }}` bindings from live component state on each
render — not from a one-shot text substitution at mount — because publishing
replaces the literal `{{ key }}` placeholder text with the real value via
`$(el).text(value)` while also patching the state literal. `support.js` is not
present in this repo, so no automated test here covers that assumption; under
one-shot substitution the initial render would still be correct by
coincidence, but any *dynamic* re-render would behave differently than assumed.

Real-world weight: the user's pipeline is Claude Design → zip → CMStatic for
the large majority of projects, so this format-specific gap is worth
dedicated engineering rather than a generic (and, as tested, unreliable)
AI-driven fix.

## Non-goals

- Not a general solution for arbitrary JS frameworks. Only the recognized
  x-dc/DCLogic pattern is handled; anything else (hand-written JS, other
  React exports, etc.) keeps today's behavior — such text stays untagged,
  non-editable. No attempt to detect or support other frameworks in this
  pass.
- Not a fix for computed/derived `{{ }}` values (ternaries, string
  concatenation, values built from multiple state fields). Only a direct,
  unmodified `state.KEY` → `{{ KEY }}` passthrough is eligible.
- Not a rewrite of arbitrary `setState(...)` calls. Only occurrences that
  reuse the *exact* literal already used as the key's default are patched
  (covers the common "reset to default" pattern); anything else is left as
  literal JS untouched by construction (this pass never touches `<script>`
  content in the staged source file — only at render time, see below).
- No AI/LLM call anywhere in this pass — pure static analysis, deterministic
  and unit-testable without mocking a model.

## Recognized pattern (all conditions required — fail closed otherwise)

For a given `<script type="text/x-dc">` block containing
`class ... extends DCLogic`, a state key `KEY` is eligible only if:

1. `state = { ..., KEY: 'literal', ... }` — the initializer is a plain
   single- or double-quoted string literal (no template strings, no
   expressions, no ternaries).
2. `renderVals()` exposes it as a direct, unmodified passthrough:
   `KEY: this.state.KEY` appears literally in its return object (no
   transform, no different key name).
3. The document body contains **exactly one** element whose trimmed visible
   text is *exactly* `{{ KEY }}` (matched with flexible internal whitespace,
   e.g. `{{KEY}}` / `{{ KEY }}`) — nothing else in that element's text.
   Zero or multiple matches → skip (ambiguous).
4. That element is not a custom element (any tag name containing a hyphen)
   and has no ancestor that is one, up to `<x-dc>` — same reasoning as the
   third-party-component exclusion in `aiTagService.ts`'s prompt: we cannot
   verify a foreign bundle preserves attributes on nodes it may
   replace/regenerate.

Any single failed condition → that key is left completely untouched: no
`data-edit`, no `data-edit-state`, current behavior unchanged. This mirrors
Approach 3 from the design discussion (manual/no-op fallback) as the
implicit safety net for everything this pass can't safely handle.

## New service: `src/services/stateBindingService.ts`

```ts
export function tagStateBoundText(html: string): string
```

Pure, synchronous, no I/O. Runs the detection above via `cheerio.load(html)`
and, for each eligible key, sets two attributes on the matched element:

- `data-edit="<generated key>"` — a normal CMS content key, generated from
  the JS property name: camelCase → kebab-case, prefixed `dynamic.`
  (`shareLabel` → `dynamic.share-label`). If that key already collides with
  an existing `data-edit` value elsewhere in the document (e.g. a
  hand-authored site that already used the same key), append `-2`, `-3`,
  etc. until unique.
- `data-edit-state="<KEY>"` — the original JS property name, linking this
  CMS field back to the state key that must also be patched at render time.

Never touches element text or `<script>` contents — only adds the two
attributes above. This means it can never violate a "visible text
unchanged" invariant by construction; no text-diff guard is needed the way
`aiTagService.ts` needs one for its LLM output.

```ts
export function readStateLiteral(
  $: cheerio.CheerioAPI,
  key: string
): { scriptEl: cheerio.Element; literal: string; quote: "'" | '"' } | null
```

Shared lookup used both by the tagging pass itself and by the two call
sites below. Searches every `<script type="text/x-dc">` containing
`extends DCLogic` for a `state = { ... }` object containing `KEY: 'literal'`
(brace-matching to isolate the object literal text, not a blind regex over
the whole script, so nested braces elsewhere in the file don't confuse it).
Returns `null` if the key isn't found in exactly one script (missing or
ambiguous across multiple components) — callers treat `null` as "nothing to
seed/patch," never throw.

## Where this runs: `adminProjectService.ts`

In `scanUploadedZip()`, right after `ensureIndexHtml()` and before the
first `rescanStagingDir()` call: walk the same HTML files and overwrite
each with `tagStateBoundText(html)`. Unconditional — no API key required,
no user action needed, runs on every upload. `POST .../extract` (the AI
pass) then runs afterward if the admin clicks the button, on top of the
already-tagged file; the two passes touch disjoint elements by construction
(the AI prompt now explicitly skips `{{ }}`-bound text), so order between
them doesn't matter for collisions, but running the deterministic pass
first means this editability exists even when `ANTHROPIC_API_KEY` is unset
or the admin skips "Extract with AI" entirely.

## `scanner.ts`: seeding the real default, not the placeholder

`scanHtml()`'s `[data-edit]` loop currently seeds
`content[key] = { [defaultLanguage]: $(el).text().trim() }`. For an element
that also carries `data-edit-state`, `$(el).text()` is the literal string
`"{{ shareLabel }}"` — not usable. Special-case: when `data-edit-state` is
present, call `readStateLiteral($, el.attr('data-edit-state'))` and seed
from `literal` instead; if that returns `null` (shouldn't normally happen
for a file this same pipeline just tagged, but defensive against a
hand-edited file), fall back to the empty string rather than seeding the
placeholder text — never let `"{{ ... }}"` leak into `content.json`.

## `siteGenerator.ts`: patching the script at render time

New shared helper, called from both `renderHtmlForLanguage` (publish) and
`renderPreviewHtml` (live-editing preview):

```ts
function patchStateBoundScript(
  $: cheerio.CheerioAPI,
  jsKey: string,
  newValue: string
): void
```

1. `readStateLiteral($, jsKey)` to find the associated script and the
   *current* literal for that key (re-derived fresh at every render, so no
   separate persisted "original value" bookkeeping is needed).
2. If `null`, no-op — nothing safe to patch.
3. Otherwise, within that one script's text, run a regex scoped to the key
   — `` new RegExp(`${escapedKey}\\s*:\\s*(['"])${escapedLiteral}\\1`, 'g') ``
   — replacing every match with the same key, its *own* captured quote
   character, and the new JS-escaped `newValue`. Matching the quote
   per-occurrence (not reusing whichever quote `readStateLiteral` happened
   to report for the initializer) means an initializer/reset pair that use
   different quote characters for the same literal both still get patched.
   Scoping to `KEY\s*:\s*` (not a blind replace of the literal value alone)
   avoids touching an unrelated string elsewhere in the script that happens
   to equal the same default text. This one pass covers both the
   `state = {...}` initializer and any `setState({ KEY: '<same literal>' })`
   reset calls that reuse it verbatim (the common "revert to default after
   a timeout" pattern, as in the share-button example), without needing to
   track call sites individually.
4. Write the patched text back via `$(scriptEl).text(patched)`.

Call site: in the existing `$('[data-edit]').each(...)` loop in both
render functions, after the normal `.text(value)` substitution, if the
element also has `data-edit-state`, call `patchStateBoundScript($, jsKey,
value)`. `data-edit-state` is then always removed (read-then-strip) in
*both* render paths — unlike `data-edit`, which `renderPreviewHtml` keeps
for `editable.js` to bind against, `data-edit-state` is a server-side-only
signal; the client-side editing flow for this field is otherwise identical
to any other text field (same `contenteditable` + `saveTextNow` + debounced
`PATCH .../content` call) since it doesn't need to know the JS link exists.

Per-language correctness falls out of the existing architecture for free:
`generateSite()` already copies `sourceDir` into an independent directory
per language and renders each copy separately, so each language's script
gets its own independently patched literal.

## Error handling summary

| Case | Behavior |
|---|---|
| State value is a computed expression, not a literal | Key left untagged, current (no-op) behavior |
| `renderVals()` doesn't passthrough the key unchanged | Key left untagged |
| `{{ KEY }}` appears zero or 2+ times in the body | Key left untagged |
| Target element is a custom element or nested in one | Key left untagged |
| Generated `data-edit` key collides with an existing one | Numeric suffix appended until unique |
| `readStateLiteral` finds the key in 0 or 2+ scripts | Treated as not found — `scanHtml` seeds empty string; `patchStateBoundScript` no-ops (element still gets the plain `.text()` substitution as normal, just no script-side sync) |

## Testing

- `stateBindingService.test.ts` (new): golden-path fixture is the exact
  Robin Simonneau share-button pattern (`state = { shareLabel: 'Share this
  card' }`, `renderVals` passthrough, `{{ shareLabel }}` button, and a
  `setTimeout(() => this.setState({ shareLabel: 'Share this card' }), ...)`
  reset) — asserts both attributes land on the right element and the
  source `<script>`/text is byte-for-byte unchanged. Rejection cases, one
  per condition above: computed value, non-passthrough `renderVals`,
  duplicate `{{ }}` occurrence, element inside a custom element, key
  collision with a pre-existing `data-edit`. `readStateLiteral` tested
  directly for the found/ambiguous/missing cases.
- `scanner.test.ts`: a `data-edit-state`-tagged element seeds `content`
  from the script literal, not from `$(el).text()`.
- `siteGenerator.test.ts`: `renderHtmlForLanguage` patches both the state
  initializer and a same-literal reset call in one pass, strips
  `data-edit-state`; `renderPreviewHtml` does the same patch but keeps
  `data-edit` (existing behavior) while still stripping `data-edit-state`;
  two languages in the same `generateSite()` call end up with
  independently correct per-language script literals.
- `adminProjectService.test.ts`: `scanUploadedZip()` on a fixture zip
  containing an x-dc/DCLogic file ends up with the state-bound key present
  in the returned `content`/`textKeys`, seeded with the real default.
