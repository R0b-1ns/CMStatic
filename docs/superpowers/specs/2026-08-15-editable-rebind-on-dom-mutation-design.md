# Editable rebinding on dynamic DOM mutation

Date: 2026-08-15
Status: Approved for planning

## Problem

Uploading `Portfolio.dc.html` (a page built with an external "dc" page-builder
tool) scans correctly — the admin project page shows every `data-edit` /
`data-edit-img` key with its extracted text — but opening the live editor,
none of that text can be edited: clicking into the text does nothing, no
cursor, no typing.

## Root cause

`Portfolio.dc.html` wraps essentially its entire body in `<x-dc>...</x-dc>`,
followed by a `<script type="text/x-dc" data-dc-script>` that defines a
stateful React class component (uses `React.createRef()`, `this.setState()`
on scroll/section/tab changes, etc.). The page also loads a "dc-runtime"
(`support.js`, deferred) that on load:

1. Reads the `<x-dc>` template and the paired script.
2. Calls `createRoot(...)` and `replaceWith(...)` to replace the original
   `<x-dc>` subtree with a freshly React-rendered tree.

Preview injection (`src/routes/editor/preview.routes.ts`) inserts
`editable.js` as a plain (non-deferred) `<script>` right before `</body>`.
Because it's non-deferred, it runs synchronously at that point during HTML
parsing — before `support.js` (which is `defer`red) ever executes.
`editable.js`'s `init()` (`public/editor/js/inject/editable.js:150-176`) runs
once, binding `contenteditable`, and `input`/`blur` listeners onto the
`[data-edit]` elements that exist in the DOM *at that moment*.

Moments later, the dc-runtime mounts its React tree and replaces those exact
DOM nodes. The new nodes carry the same `data-edit` attributes (the runtime
renders from the same source template), but are new DOM objects with none of
`editable.js`'s bindings. The result: server-side extraction sees the
original static markup and works; the live editor only ever binds to nodes
that get discarded before the user can interact with them.

This isn't specific to any "dc" naming convention — any uploaded site that
manipulates its own DOM after load (a JS framework, a page-builder runtime,
hydration, etc.) would hit the same gap, since `editable.js` currently only
binds once, at initial load.

## Solution

Make `editable.js` binding resilient to DOM mutations that happen after
`init()` runs, using a `MutationObserver` on `document.body`:

- After the initial `init()` pass, start observing `document.body` for
  `childList` mutations with `subtree: true`.
- On each mutation batch, for every added node that is an `Element`:
  - If the node itself matches `[data-edit]` or `[data-edit-img]`, bind it.
  - Also run `querySelectorAll('[data-edit], [data-edit-img]')` on the added
    node to catch matches nested inside a larger subtree that was inserted in
    one shot (e.g. the whole `<x-dc>` replacement).
- Guard against double-binding: `setupTextField` already tags bound elements
  with the `cmstatic-editable` class, and `setupImageField` with
  `cmstatic-editable-image`. Skip any element that already carries the
  relevant class before re-running setup on it.
- Image field binding needs the per-key "already detached" content fetched
  from `EditorApi.getContent(slug)`. `init()` currently fetches this once and
  uses it inline; refactor so the fetched `data` is cached in a
  module-level variable the observer callback can reuse without re-fetching
  per mutation. If a new `[data-edit-img]` appears after the initial fetch
  failed or before it resolved, fall back to "not yet detached" the same way
  `init()` already does on fetch failure.
- No explicit cleanup is needed for nodes removed by React — they and their
  listeners are garbage collected normally.

This is additive to `editable.js` only; no changes needed to
`preview.routes.ts`, `scanner.ts`, or the content storage format.

## Known limitation (accepted)

`Portfolio.dc.html`'s dc-runtime is a single stateful React component that
calls `setState` on scroll, section changes, and tab switches, which can
trigger React re-renders of large parts of the tree. If React re-renders a
subtree whose text a user just edited, it may restore the original static
text (since the component's own render output is the source of truth for
that node, not the live-edited DOM). The MutationObserver fix guarantees
editing *works* (the reported symptom), but does not guarantee edits survive
an unrelated React re-render triggered by scrolling/interacting with the
preview immediately after typing.

Fully solving this would require either disabling the page's own runtime in
the preview (Approach B, rejected for now — fragile, loses in-editor
animations) or moving to a non-live-DOM field editor (Approach C, rejected —
much larger scope). This fix is scoped to making editing functional; the
revert risk will be checked empirically against the real file after
implementation, and escalated only if it's actually observed to be
disruptive in practice.

## Post-implementation update

Empirical verification against the real `Portfolio.dc.html` (via a
hand-built project fixture, since the isolated implementation worktree had
no real Netlify/admin credentials) found the `childList`-only observer
described above insufficient: the page's React runtime strips
`class`/`contenteditable` off already-bound `[data-edit]` elements via an
**attribute-level** mutation (in-place patching on a `componentDidMount`-
triggered re-render), which a `childList`-only observer never sees. The
shipped fix extends the observer with `attributes: true` (filtered to
`contenteditable`, `class`, `data-cmstatic-detached`) and tracks "already has
listeners attached" via a `WeakSet` (keyed by element identity, immune to
the page stripping a CSS class) so a repair pass restores the marks without
re-attaching duplicate listeners. Re-verified end to end in a real browser:
128/128 text fields bind and stay bound, typed edits persist through the
save debounce and a full page reload, no reversion observed — the "known
limitation" above (edits reverting on an unrelated re-render) did not
materialize in practice once the attribute-wipe was closed.

**New accepted limitation — `<picture>`-hosted images are not editable.**
The real file's `hero.image` field is an `<img>` inside a `<picture>` (used
for responsive art-direction via `<source>`). Three approaches to hosting
the edit overlay for this case were tried and each broke something on the
real file: JS-set `position: relative` + a class directly on `<picture>`
gets wiped by the same React re-render (no `data-edit`/`data-edit-img`
attribute on `<picture>` itself for the repair path to key off); wrapping
the whole `<picture>` in a synthetic div survives the wipe but collapses the
image to 0×0 (its own `position: absolute; height: 100%` loses the sizing
ancestor it was written against); driving the position via a CSS `:has()`
selector instead of JS avoids the wipe but collapses the image the same
way, since `<picture>` becoming a positioning context *at all* is what
breaks its layout, independent of how that state is set. There is no
positioning context that can host the overlay without either being wiped or
breaking the image. Shipped behavior: `<picture>`-hosted images are left
completely untouched (render exactly as the page intended) and simply
aren't replaceable from the editor. This is a narrower, correctness-safe
fallback, not a fix — revisit only if a real project needs to replace a
`<picture>`-hosted image from the editor.

## Testing / verification

No existing automated test coverage exists for the browser-injected scripts
under `public/editor/js/inject/` (all current tests are Node-side, covering
services and routes). Verification for this fix is manual:

1. Start the dev server, create/open a project from `Portfolio.dc.html`.
2. Open the editor, confirm clicking into a `data-edit` text field now
   produces a cursor and accepts typed input.
3. Confirm the typed value round-trips: wait past the 800ms save debounce,
   reload the preview, confirm the edit persisted.
4. Scroll / switch tabs shortly after typing to observe whether the known
   limitation above manifests, and report back before considering this done.
5. Regression check on a plain (non-dynamic) uploaded site already used
   during prior editor work, to confirm the observer doesn't double-bind or
   break existing text/image editing there.
