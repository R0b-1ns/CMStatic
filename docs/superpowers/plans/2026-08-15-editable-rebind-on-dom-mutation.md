# Editable rebinding on dynamic DOM mutation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the in-browser editor's `[data-edit]` / `[data-edit-img]` bindings survive DOM mutations that happen after initial page load, so uploaded sites whose own scripts replace their DOM after load (e.g. React-based page-builder output like `Portfolio.dc.html`) become editable.

**Architecture:** `public/editor/js/inject/editable.js` currently binds `contenteditable` and image-overlay behavior once, via a single `querySelectorAll` pass run when the script executes. This plan replaces that one-shot pass with a `MutationObserver` on `document.body` that (re)applies the same bindings to any `[data-edit]` / `[data-edit-img]` element added to the DOM at any point after load, guarded so an already-bound element is never bound twice.

**Tech Stack:** Vanilla browser JS (no framework, no bundler) — `public/editor/js/inject/editable.js` is served as-is and injected into the preview iframe by `src/routes/editor/preview.routes.ts`.

## Global Constraints

- No new dependencies, build step, or test framework — this app has no browser-side test infra (only `vitest` for Node-side services/routes; confirmed via `package.json`), and the design spec explicitly scopes verification for this fix to manual browser testing.
- Preserve existing behavior for plain (non-dynamic) uploaded sites: exactly the same bindings must be applied at initial load as today, with no double-binding and no behavior change to `setupTextField`/`setupImageField` themselves.
- `EditorApi.getContent(slug)` must still be called at most once per page load (not once per image element), per the existing comment in `editable.js:156-161` about avoiding redundant fetches.

---

### Task 1: Rebind editable fields on DOM mutation

**Files:**
- Modify: `public/editor/js/inject/editable.js:150-179` (the `init()` function and its call site — everything above line 150, i.e. `saveTextNow`, `setupTextField`, `buildImageOverlay`, `setupImageField`, stays unchanged)
- Reference (read-only, confirms injection point and script order): `src/routes/editor/preview.routes.ts:53-63`

**Interfaces:**
- Consumes: `setupTextField(el)` (existing, `editable.js:25-34`) and `setupImageField(el, alreadyDetached)` (existing, `editable.js:121-148`) — signatures unchanged, called exactly as today.
- Produces: nothing consumed by other files — this is a leaf browser script with no exports. The only externally-relevant change is behavioral: elements added to `document.body` after load that match `[data-edit]` or `[data-edit-img]` now get bound automatically, and both `setupTextField` and `setupImageField`'s "already bound" markers (`cmstatic-editable` / `cmstatic-editable-image` classes, already set by the existing functions) are relied upon as the double-bind guard.

- [ ] **Step 1: Replace `init()` with mutation-aware binding**

Open `public/editor/js/inject/editable.js`. Replace the current `init()` function and its trailing `init();` call (lines 150-179) with the following. This removes the one-shot `async function init()` and replaces it with: a cached content-fetch promise, per-element bind guards, a tree-walking binder usable both for the initial load and for newly-added subtrees, and a `MutationObserver` that calls the tree-walking binder for every node added anywhere under `document.body` after load.

```javascript
  let contentDataPromise = null;
  function fetchContentData() {
    if (!contentDataPromise) {
      contentDataPromise = EditorApi.getContent(slug).catch(() => null);
    }
    return contentDataPromise;
  }

  function bindTextField(el) {
    if (el.classList.contains('cmstatic-editable')) return;
    setupTextField(el);
  }

  function bindImageField(el) {
    if (el.classList.contains('cmstatic-editable-image') || el.dataset.cmstaticBinding === 'true') return;
    el.dataset.cmstaticBinding = 'true';
    const key = el.getAttribute('data-edit-img');
    fetchContentData().then((data) => {
      const entry = (data && data.content && data.content[key]) || {};
      const alreadyDetached = Object.prototype.hasOwnProperty.call(entry, lang);
      setupImageField(el, alreadyDetached);
    });
  }

  function bindElement(el) {
    if (el.hasAttribute('data-edit')) bindTextField(el);
    if (el.hasAttribute('data-edit-img')) bindImageField(el);
  }

  // Binds every matching element under (and including) root. Used both for the
  // initial document scan and, via the MutationObserver below, for subtrees a
  // page's own script inserts after load (e.g. a client-side framework
  // replacing its mount point with freshly rendered DOM — the new elements
  // carry the same data-edit attributes but none of our bindings).
  function bindTree(root) {
    if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
    bindElement(root);
    root.querySelectorAll('[data-edit], [data-edit-img]').forEach(bindElement);
  }

  function init() {
    bindTree(document.body);
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach(bindTree);
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  init();
```

- [ ] **Step 2: Read the full file back and sanity-check it**

Read `public/editor/js/inject/editable.js` top to bottom. Confirm:
- `saveTextNow`, `setupTextField`, `buildImageOverlay`, `setupImageField` are unchanged from before this edit.
- The new code block is the only thing between `setupImageField`'s closing brace and the final `})();` of the IIFE.
- There is exactly one `init();` call in the file.

- [ ] **Step 3: Start the dev server**

Run: `npm run dev`

Expected: server starts and logs it's listening (matches whatever the existing `npm run dev` output looks like — this is the same command used for all other manual verification in this project, no new setup).

- [ ] **Step 4: Regression-check a plain uploaded site still binds correctly at load**

Using whatever project already exists in this dev environment from prior editor work (a normal, non-dynamic uploaded site — i.e. anything used to manually verify the editor before this change), open its editor page in a browser (`/admin/project.html?slug=<that project's slug>` → open editor from there, or navigate directly to the editor URL used previously).

Confirm:
- Text fields are still clickable and editable (click into a `data-edit` field, type, confirm a cursor and typed characters appear).
- Image fields still show the "Change image" / "Different image per language" overlay controls as before.

This confirms the rewritten `init()` produces the same initial-load behavior as the old one for the common case.

- [ ] **Step 5: Verify the fix against the real reported file**

Zip the reported file so it can go through the existing upload flow (the admin upload input only accepts `.zip`, per `public/admin/new-project.html:27`):

Run: `cd "/Users/robis/Project/Portfolio Video" && zip -r /tmp/portfolio-dc.zip Portfolio.dc.html`

In the browser: log into the admin UI already configured in this dev environment, go to `/admin/new-project.html`, upload `/tmp/portfolio-dc.zip`, confirm the scan step lists the `data-edit` keys (e.g. `hero.tagline`, `me.intro_title`, `video.intro_title`, etc.), then complete project creation.

Open that project's editor. Confirm:
- Clicking into a text field (e.g. the `hero.tagline` or `me.intro_title` element) now produces a cursor and accepts typed input — this is the reported bug; it must now work.
- Type a distinct test string into one field, wait at least 1 second (past the 800ms save debounce in `editable.js:31`), then reload the editor page. Confirm the typed value persisted (proves the save actually reached the bound element, not a stray unbound one).

- [ ] **Step 6: Check for the known re-render risk noted in the design spec**

With the same field from Step 5, type a new test string, then — **within** the 800ms save debounce window — scroll the preview or switch one of the page's own tabs/sections (this page has scroll-driven and tab-driven state per the design spec's "Known limitation" section). Then wait, reload, and check whether the typed value persisted or was reverted to the original static text.

Record the observed outcome (persisted vs. reverted) — this is diagnostic information for the user, not a pass/fail gate for this task. The task is done once Step 5 passes regardless of this outcome; report what you observed here back to the user so they can decide if further work is warranted.

- [ ] **Step 7: Commit**

```bash
git add public/editor/js/inject/editable.js
git commit -m "$(cat <<'EOF'
fix: rebind editable fields when a page's own script mutates the DOM

editable.js previously bound contenteditable/overlay behavior once, at
initial load. Sites whose own scripts replace their DOM after load (e.g.
a React-based page-builder runtime, as in the reported Portfolio.dc.html
case) discarded those bindings along with the original nodes, leaving
extracted text visible in the admin scan but uneditable in the live
editor. A MutationObserver now rebinds any newly-added [data-edit] /
[data-edit-img] element, guarded against double-binding.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01NqPcSWEoNYHog4Nv9K9JH6
EOF
)"
```
