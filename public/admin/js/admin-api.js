const AdminApi = (() => {
  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function request(path, options = {}, { redirectOn401 = true } = {}) {
    const res = await fetch(`/api/admin${path}`, {
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      credentials: 'same-origin',
    });

    if (res.status === 401 && redirectOn401) {
      window.location.href = '/admin/login.html';
      throw new Error('Not authenticated');
    }

    const contentType = res.headers.get('content-type') || '';

    if (!res.ok) {
      if (contentType.includes('application/json')) {
        const data = await res.json();
        throw new Error((data.error && data.error.message) || `Error ${res.status}`);
      }
      throw new Error(`Error ${res.status}`);
    }

    if (contentType.includes('application/json')) {
      return res.json();
    }
    return res;
  }

  return {
    escapeHtml,
    login: (password) =>
      request('/login', { method: 'POST', body: JSON.stringify({ password }) }, { redirectOn401: false }),
    logout: () => request('/logout', { method: 'POST' }),
    listProjects: () => request('/projects'),
    scanUpload: (formData) => request('/projects/scan', { method: 'POST', body: formData }),
    createProject: (payload) => request('/projects', { method: 'POST', body: JSON.stringify(payload) }),
    getProject: (slug) => request(`/projects/${encodeURIComponent(slug)}`),
    updateProject: (slug, payload) =>
      request(`/projects/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
    deleteProject: (slug) => request(`/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
    publishProject: (slug) => request(`/projects/${encodeURIComponent(slug)}/publish`, { method: 'POST' }),
    listHistory: (slug) => request(`/projects/${encodeURIComponent(slug)}/history`),
    rollback: (slug, filename) =>
      request(`/projects/${encodeURIComponent(slug)}/history/${encodeURIComponent(filename)}/rollback`, {
        method: 'POST',
      }),
    extractWithAi: (stagingId, defaultLanguage) =>
      request(`/projects/${encodeURIComponent(stagingId)}/extract`, {
        method: 'POST',
        body: JSON.stringify({ defaultLanguage }),
      }),
    exportUrl: (slug) => `/api/admin/projects/${encodeURIComponent(slug)}/export`,
  };
})();
