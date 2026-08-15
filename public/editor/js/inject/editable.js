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
    // Reflects the state seeded by init() from the real content on load,
    // not just state set by a click during this page session.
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

  function setupImageField(el, alreadyDetached) {
    const key = el.getAttribute('data-edit-img');
    el.classList.add('cmstatic-editable-image');
    // Seed the detached flag from real content (set by init(), below)
    // *before* wiring up listeners, so a page reload after a previous
    // detach doesn't forget it: the upload handler reads this flag to
    // decide whether to scope the FormData to the active language, and
    // the detach handler reads it to avoid re-running (and overwriting
    // per-language values) on a key that's already detached.
    if (alreadyDetached) {
      el.dataset.cmstaticDetached = 'true';
    }
    if (el.tagName === 'IMG') {
      const wrapper = document.createElement('div');
      wrapper.className = 'cmstatic-image-wrapper';
      el.parentNode.insertBefore(wrapper, el);
      wrapper.appendChild(el);
      wrapper.appendChild(buildImageOverlay(el, key, alreadyDetached));
    } else {
      // Non-img elements (background-image via inline style) get the overlay
      // appended as their own child instead of being wrapped, so an existing
      // width/height/display style on the element itself is never disturbed.
      if (window.getComputedStyle(el).position === 'static') {
        el.style.position = 'relative';
      }
      el.appendChild(buildImageOverlay(el, key, alreadyDetached));
    }
  }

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
})();
