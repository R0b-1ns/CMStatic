// public/editor/js/inject/editable.js — runs inside the preview iframe
(function () {
  const slug = window.__CMSTATIC_SLUG__;
  const lang = window.__CMSTATIC_LANG__;
  const SAVE_DEBOUNCE_MS = 800;
  let saveTimer = null;

  // The preview is served from a nested path (/api/edit/<slug>/preview/<lang>), not the
  // published site's domain root, so a root-relative URL the server hands us at runtime
  // (e.g. an upload response's /assets/... path) would 404 if used verbatim. Mirrors the
  // rewrite renderPreviewHtml() already applies server-side for the initial render.
  function prefixRootRelative(url) {
    const base = window.__CMSTATIC_PREVIEW_BASE__;
    if (!base || !url || !url.startsWith('/') || url.startsWith('//')) return url;
    return base + url;
  }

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

  function buildImageOverlay(el, key, alreadyDetached) {
    const overlay = document.createElement('div');
    overlay.className = 'cmstatic-image-overlay';

    const uploadBtn = document.createElement('button');
    uploadBtn.type = 'button';
    uploadBtn.className = 'cmstatic-image-btn';
    uploadBtn.textContent = 'Change image';

    const detachBtn = document.createElement('button');
    detachBtn.type = 'button';
    detachBtn.className = 'cmstatic-image-btn cmstatic-image-btn--secondary';
    // Reflects the state seeded by bindImageField's fetchContentData() lookup
    // (run before setupImageField, whether on the initial page scan or a
    // later rebind), not just state set by a click during this page session.
    detachBtn.textContent = alreadyDetached ? 'Image detached ✓' : 'Different image per language';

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
        const previewSrc = prefixRootRelative(result.path);
        if (el.tagName === 'IMG') {
          el.src = previewSrc;
        } else {
          el.style.backgroundImage = `url("${previewSrc}")`;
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
        const entry = (data.content && data.content[key]) || {};
        const sharedSrc = entry.shared;
        // Only seed languages that don't already carry their own value for this key:
        // a language customized by an earlier detach-then-upload must not be clobbered
        // back to the shared image.
        const languagesToSeed = sharedSrc
          ? data.languages.filter((l) => !Object.prototype.hasOwnProperty.call(entry, l))
          : [];
        // Sequential, not Promise.all: PATCH /content does an unsynchronized
        // read-modify-write of content.json, so parallel calls can interleave and
        // silently drop writes (lost update).
        for (const l of languagesToSeed) {
          await EditorApi.saveField(slug, key, l, sharedSrc);
        }
        el.dataset.cmstaticDetached = 'true';
        detachBtn.textContent = 'Image detached ✓';
        overlay.classList.remove('cmstatic-save-error');
        // Keep the tracked state in sync so a later repair pass (triggered
        // by the page's own script stripping data-cmstatic-detached) has an
        // up-to-date value to restore from, not the stale one from bind time.
        const state = imageFieldState.get(el);
        if (state) state.detached = true;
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

  // Wraps a plain <img> in a positioning div so the overlay has somewhere to
  // attach without disturbing the img's own layout. Shared by setupImageField
  // (first bind) and bindImageField's repair path (re-wrapping an img the
  // page's own script re-parented out of a previous wrapper). Requires
  // el.parentNode to be non-null — callers are responsible for that check.
  function wrapInImageWrapper(el) {
    const wrapper = document.createElement('div');
    wrapper.className = 'cmstatic-image-wrapper';
    el.parentNode.insertBefore(wrapper, el);
    wrapper.appendChild(el);
    return wrapper;
  }

  function setupImageField(el, alreadyDetached) {
    // Never called for a <picture>-hosted <img> — bindImageField filters
    // those out before reaching here. See the comment there for why.
    // A MutationObserver callback runs as a microtask after the mutations it
    // reports, so a node can be removed from the document again before we
    // get here (e.g. a script that inserts a subtree and then removes part
    // of it within the same task). Bail out without touching the DOM or
    // marking the element editable — and let it rebind cleanly later if the
    // page reinserts this same node object.
    if (!el.parentNode) {
      wiredImageFields.delete(el);
      return;
    }
    const key = el.getAttribute('data-edit-img');
    el.classList.add('cmstatic-editable-image');
    // Seed the detached flag from real content, looked up by bindImageField's
    // fetchContentData().then() above (on the initial page scan or any later
    // rebind) *before* wiring up listeners, so a page reload after a
    // previous detach doesn't forget it: the upload handler reads this flag
    // to decide whether to scope the FormData to the active language, and
    // the detach handler reads it to avoid re-running (and overwriting
    // per-language values) on a key that's already detached.
    if (alreadyDetached) {
      el.dataset.cmstaticDetached = 'true';
    }
    // `host` is the element the overlay is appended to (and, for the
    // WeakMap below, the element to re-append a repaired overlay to later).
    let host;
    if (el.tagName === 'IMG') {
      host = wrapInImageWrapper(el);
    } else {
      // Non-img elements (background-image via inline style) get the overlay
      // appended as their own child instead of being wrapped, so an existing
      // width/height/display style on the element itself is never disturbed.
      if (window.getComputedStyle(el).position === 'static') {
        el.style.position = 'relative';
      }
      host = el;
    }
    const overlay = buildImageOverlay(el, key, alreadyDetached);
    host.appendChild(overlay);
    // Tracked so a later repair pass (see bindImageField) can tell whether
    // the page's own script detached our overlay from the document, and if
    // so knows where to re-append a fresh one, plus has a source of truth
    // for the detached flag independent of the DOM attribute.
    imageFieldState.set(el, { host, overlay, detached: !!alreadyDetached });
  }

  let contentDataPromise = null;
  // Memoized: every image field's bindImageField call needs this same
  // content lookup to seed its detached flag, whether it's running during
  // the initial page scan or a later rebind triggered by the
  // MutationObserver, so caching the in-flight/resolved promise here avoids
  // firing a redundant EditorApi.getContent(slug) request per field.
  function fetchContentData() {
    if (!contentDataPromise) {
      contentDataPromise = EditorApi.getContent(slug).catch(() => null);
    }
    return contentDataPromise;
  }

  // Elements that already have our input/blur listeners attached, tracked by
  // object identity rather than by a CSS class or dataset attribute. A page's
  // own script (e.g. a framework re-render that patches an existing node's
  // attributes in place) can silently strip `class`/`contenteditable` off an
  // element without ever removing/re-adding the node itself — no childList
  // mutation fires for that, so a class-based "already bound" guard would be
  // fooled into re-running setup and attaching a second set of listeners.
  // WeakSet membership can't be touched by the page's own script, so it stays
  // authoritative even after such an attribute wipe.
  const wiredTextFields = new WeakSet();
  const wiredImageFields = new WeakSet();

  // Per-bound-image-field state, keyed by the img/background element (not
  // the overlay itself, since the overlay is what can go missing). Lets a
  // repair pass tell whether the page's own script detached our overlay
  // from the document (host + overlay let it re-append a fresh one in the
  // right place) and holds our own source of truth for the detached flag,
  // independent of the data-cmstatic-detached DOM attribute the page's own
  // attribute-patching could otherwise strip without us noticing.
  const imageFieldState = new WeakMap();

  // Re-applies the marks setupTextField sets on first bind, without touching
  // listeners. Safe to call repeatedly: each check is a no-op once the mark
  // is already present, so it can't loop forever even though setting the
  // attribute/class here itself triggers another (idempotent) attribute
  // mutation that the observer below will see.
  function applyTextMarks(el) {
    if (el.getAttribute('contenteditable') !== 'true') el.setAttribute('contenteditable', 'true');
    if (!el.classList.contains('cmstatic-editable')) el.classList.add('cmstatic-editable');
  }

  function bindTextField(el) {
    if (wiredTextFields.has(el)) {
      // Listeners are already attached — this call is either a redundant
      // childList rebind or a restore triggered by an attribute mutation.
      // Only restore the visual/functional marks; re-running setupTextField
      // would attach a second input/blur listener pair, causing
      // saveTextNow to fire twice on blur.
      applyTextMarks(el);
      return;
    }
    wiredTextFields.add(el);
    setupTextField(el);
  }

  function bindImageField(el) {
    // <picture>-hosted <img> is intentionally left untouched — don't
    // re-attempt hosting an overlay here. No positioning context can host it
    // without either being wiped by the page's own re-render or collapsing
    // the image: making <picture> a positioning context at all breaks its
    // sizing chain, regardless of how that state gets set. See the design
    // spec's "New accepted limitation" section for the full experiment
    // history. Must stay checked before the wiredImageFields guard below —
    // otherwise a later rebind could land in the "already wired" branch and
    // add cmstatic-editable-image (a pointer cursor with no functioning
    // overlay behind it) to an element this skip deliberately left alone.
    if (el.tagName === 'IMG' && el.parentNode && el.parentNode.tagName === 'PICTURE') {
      return;
    }
    if (wiredImageFields.has(el)) {
      // Setup (sync or still-pending async) already claimed this element.
      // Never re-run setupImageField, which would insert a second
      // wrapper/host and overlay — only repair what the page's own script
      // may have stripped or removed.
      if (!el.classList.contains('cmstatic-editable-image')) el.classList.add('cmstatic-editable-image');
      const state = imageFieldState.get(el);
      if (state) {
        // Restore data-cmstatic-detached from our own tracked state if a
        // page's attribute patch stripped it but the field is actually
        // detached. We don't trust the DOM attribute as the sole source of
        // truth for this precisely because the page's own script is what
        // can silently corrupt it — losing this quietly makes the next
        // upload overwrite the shared image instead of the per-language one.
        if (state.detached && el.dataset.cmstaticDetached !== 'true') {
          el.dataset.cmstaticDetached = 'true';
        }
        // If el is the wrapped-<img> case (host !== el) and the page's own
        // script re-parented el out of our wrapper (e.g. a framework moving
        // a DOM node it holds a ref to during a re-render), the wrapper is
        // now orphaned even though el itself is still connected elsewhere.
        // Re-wrap el before rebuilding the overlay below, or the rebuilt
        // overlay would be appended to a still-detached wrapper and every
        // subsequent watched-attribute mutation would rebuild and discard it
        // again. The background-image case (host === el) can't hit this: el
        // is connected if we got this far, and host IS el there.
        if (state.host !== el && !state.host.isConnected) {
          state.host = wrapInImageWrapper(el);
        }
        // Re-attach the overlay (upload/detach controls) if the page's own
        // script removed it from the DOM. A fresh overlay is cheap to build
        // and carries no duplicate-listener risk: the wiredImageFields guard
        // above is what protects the *image* element's own listeners, and
        // the overlay's buttons are new objects either way.
        if (!state.overlay || !state.overlay.isConnected) {
          const key = el.getAttribute('data-edit-img');
          const overlay = buildImageOverlay(el, key, state.detached);
          state.host.appendChild(overlay);
          state.overlay = overlay;
        }
      }
      return;
    }
    // Marked synchronously, before the async fetch below resolves, so a
    // second bindImageField call on the same element (e.g. from an
    // overlapping mutation batch) is caught by the check above instead of
    // racing to run setupImageField twice.
    wiredImageFields.add(el);
    const key = el.getAttribute('data-edit-img');
    fetchContentData().then((data) => {
      const entry = (data && data.content && data.content[key]) || {};
      const alreadyDetached = Object.prototype.hasOwnProperty.call(entry, lang);
      setupImageField(el, alreadyDetached);
    }).catch((err) => {
      // Guards against anything thrown inside setupImageField (e.g. a future
      // DOM-insertion edge case) surfacing as an unhandled promise rejection.
      console.warn('cmstatic: failed to bind image field', key, err);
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
        if (mutation.type === 'childList') {
          mutation.addedNodes.forEach(bindTree);
        } else if (mutation.type === 'attributes') {
          // The page's own script patched an existing node's attributes in
          // place (e.g. a framework re-render resetting `class` to match its
          // own virtual DOM) rather than replacing the node. bindElement
          // routes back through bindTextField/bindImageField, whose
          // wiredTextFields/wiredImageFields checks above turn this into a
          // no-listener-reattached mark restore for anything we already
          // wired, and a harmless no-op for anything we didn't.
          bindElement(mutation.target);
        }
      });
    });
    // Observe documentElement rather than body: if the page's own script
    // ever replaces document.body itself (not just body's children), an
    // observer attached directly to the old body node would stay attached
    // to a now-detached node and silently stop firing, with no error to
    // signal it. documentElement is never replaced this way.
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      // Scoped to just the attributes our own binding depends on, so this
      // doesn't fire on unrelated attribute churn (e.g. inline `style`
      // changes from the page's own scroll/hover animations).
      // data-cmstatic-detached is included because it's not just cosmetic:
      // if the page's attribute-patching strips it without removing
      // data-edit-img itself, the upload handler silently stops scoping
      // uploads to the active language, overwriting the shared image
      // instead — the repair path above restores it from imageFieldState.
      attributeFilter: ['contenteditable', 'class', 'data-cmstatic-detached'],
    });
  }

  init();
})();
