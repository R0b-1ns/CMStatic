// public/editor/js/inject/editable.js — runs inside the preview iframe
(function () {
  const slug = window.__CMSTATIC_SLUG__;
  const lang = window.__CMSTATIC_LANG__;
  const SAVE_DEBOUNCE_MS = 800;
  let saveTimer = null;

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

  function buildImageOverlay(el, key) {
    const overlay = document.createElement('div');
    overlay.className = 'cmstatic-image-overlay';

    const uploadBtn = document.createElement('button');
    uploadBtn.type = 'button';
    uploadBtn.className = 'cmstatic-image-btn';
    uploadBtn.textContent = "Changer l'image";

    const detachBtn = document.createElement('button');
    detachBtn.type = 'button';
    detachBtn.className = 'cmstatic-image-btn cmstatic-image-btn--secondary';
    detachBtn.textContent = 'Image différente par langue';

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
        if (el.tagName === 'IMG') {
          el.src = result.path;
        } else {
          el.style.backgroundImage = `url("${result.path}")`;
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
        const entry = data.content[key] || {};
        const sharedSrc = entry.shared;
        if (sharedSrc) {
          await Promise.all(data.languages.map((l) => EditorApi.saveField(slug, key, l, sharedSrc)));
        }
        el.dataset.cmstaticDetached = 'true';
        detachBtn.textContent = 'Image détachée ✓';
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

  function setupImageField(el) {
    const key = el.getAttribute('data-edit-img');
    el.classList.add('cmstatic-editable-image');
    if (el.tagName === 'IMG') {
      const wrapper = document.createElement('div');
      wrapper.className = 'cmstatic-image-wrapper';
      el.parentNode.insertBefore(wrapper, el);
      wrapper.appendChild(el);
      wrapper.appendChild(buildImageOverlay(el, key));
    } else {
      // Non-img elements (background-image via inline style) get the overlay
      // appended as their own child instead of being wrapped, so an existing
      // width/height/display style on the element itself is never disturbed.
      if (window.getComputedStyle(el).position === 'static') {
        el.style.position = 'relative';
      }
      el.appendChild(buildImageOverlay(el, key));
    }
  }

  document.querySelectorAll('[data-edit]').forEach(setupTextField);
  document.querySelectorAll('[data-edit-img]').forEach(setupImageField);
})();
