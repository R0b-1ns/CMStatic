// public/editor/js/editor-api.js
const EditorApi = (() => {
  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Works on both the parent page (window.__CMSTATIC_SLUG__ is unset there,
  // so this falls back to parsing "/edit/<slug>" from the URL) and inside the
  // preview iframe (window.__CMSTATIC_SLUG__ is set by preview.routes.ts).
  function getSlug() {
    if (typeof window.__CMSTATIC_SLUG__ === 'string') return window.__CMSTATIC_SLUG__;
    const match = window.location.pathname.match(/^\/edit\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  }

  async function request(path, options = {}) {
    const res = await fetch(`/api/edit${path}`, {
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      credentials: 'same-origin',
    });

    const contentType = res.headers.get('content-type') || '';

    if (!res.ok) {
      let message = `Erreur ${res.status}`;
      if (contentType.includes('application/json')) {
        const data = await res.json();
        message = (data.error && data.error.message) || message;
      }
      const err = new Error(message);
      err.status = res.status;
      throw err;
    }

    if (contentType.includes('application/json')) {
      return res.json();
    }
    return res;
  }

  return {
    escapeHtml,
    getSlug,
    requestLink: (slug, email) =>
      request(`/${encodeURIComponent(slug)}/request-link`, {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    getContent: (slug) => request(`/${encodeURIComponent(slug)}/content`),
    saveField: (slug, key, lang, value) =>
      request(`/${encodeURIComponent(slug)}/content`, {
        method: 'PATCH',
        body: JSON.stringify({ key, lang, value }),
      }),
    uploadImage: (slug, formData) =>
      request(`/${encodeURIComponent(slug)}/images`, { method: 'POST', body: formData }),
    publish: (slug) => request(`/${encodeURIComponent(slug)}/publish`, { method: 'POST' }),
  };
})();
