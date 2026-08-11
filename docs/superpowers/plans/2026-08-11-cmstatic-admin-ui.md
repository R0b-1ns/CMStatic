# CMStatic — Plan 3b/6 : UI Admin (frontend)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the admin dashboard's HTML/CSS/JS pages — login, project list, new-project wizard, project detail (config editing, content preview, publish-history/rollback, export, delete) — as static files consumed entirely through `fetch` calls to the Plan 3a API. No new backend code; `src/app.ts`'s existing `express.static(publicDir)` already serves everything in this plan.

**Architecture:** Plain HTML + vanilla JS (no framework, no build step, no bundler — matches the design spec's "pas de framework front lourd" constraint) under `public/admin/`. One shared `admin-api.js` wraps every `fetch` call to `/api/admin/*`, centralizing the `{error:{code,message}}` error shape and the "session expired → redirect to login" behavior. One shared `admin.css` gives every page a consistent, minimal look. Each page is a standalone HTML file with its own small JS file — no client-side router, no page ever needs more than the DOM APIs already built into browsers. The admin UI's HTML itself loads unauthenticated (this is `app.ts`'s existing, deliberate design — see Plan 3a's final review); access control happens entirely through the API returning 401, which `admin-api.js` turns into a redirect.

**Tech Stack:** Vanilla HTML5 + CSS + JS (ES2020+, `fetch`, `FormData`, template literals) — zero new npm dependencies. Verified by hand-authored `node --check` syntax checks per JS file (no unit-test framework applies to static browser code) and one end-to-end manual walkthrough in a real browser as the final task.

## Global Constraints

- No new backend routes, no new npm dependencies, no build step — every file in this plan is served as-is by the `express.static` middleware already wired in Plan 3a's `src/app.ts`.
- Zero technical jargon in user-facing copy is the constraint for the CLIENT editor (Plan 4) per the design spec — this plan's audience is the freelancer themself, so admin-facing copy may be direct/technical (e.g. showing raw API error messages is acceptable here, unlike Plan 4).
- Every API response shape consumed by these pages is copied verbatim from the actual Plan 3a route handlers (re-verified against `src/routes/admin/*.ts` while writing this plan, not assumed): `GET /api/admin/projects` → `{ projects: ProjectSummary[] }`; `POST /api/admin/projects/scan` → `{ stagingId, content, textKeys, imageKeys }`; `POST /api/admin/projects` → a bare `ProjectConfig`, HTTP 201; `GET /api/admin/projects/:slug` → `{ config, content }`; `PATCH /api/admin/projects/:slug` → a bare `ProjectConfig`; `DELETE /api/admin/projects/:slug` → HTTP 204, no body; `GET /api/admin/projects/:slug/history` → `{ history: string[] }` (filenames); `POST /api/admin/projects/:slug/history/:filename/rollback` → a bare `ProjectConfig`; `GET /api/admin/projects/:slug/export` → `application/zip` binary; `POST /api/admin/login` / `/logout` → `{ ok: true }`.
- The shared `admin-api.js` wrapper must NOT redirect-on-401 for the `/login` call itself (a wrong password legitimately returns 401 `INVALID_PASSWORD` from that one endpoint — auto-redirecting would trap the login form in a redirect loop back to itself). Every other call redirects to `/admin/login.html` on 401.
- All admin-controlled but externally-sourced text (project names from an uploaded zip, detected content values, email addresses) is HTML-escaped before insertion into the DOM via `innerHTML` — defense in depth, even though this data isn't attacker-controlled in the current single-admin threat model.
- Project deletion removes local data only (the associated Netlify site is NOT deleted — this is a Plan 3a design decision, already implemented server-side); the delete button's confirmation copy must say so, not imply the live site disappears too.

---

### Task 1: Shared CSS and API client

**Files:**
- Create: `public/admin/css/admin.css`
- Create: `public/admin/js/admin-api.js`

**Interfaces:**
- Produces: a global `AdminApi` object (`window.AdminApi`, loaded via a plain `<script>` tag, no module system) with methods `login`, `logout`, `listProjects`, `scanUpload`, `createProject`, `getProject`, `updateProject`, `deleteProject`, `listHistory`, `rollback`, `exportUrl` — consumed by every page's JS file in Tasks 2–5. Also produces the `.card`, `.button`, `.data-table`, `.error`, `.success`, `.muted`, `.detected-list`, `.auth-page`/`.auth-card`, `.danger-zone` CSS classes those pages rely on.

- [ ] **Step 1: Create the directory skeleton**

```bash
mkdir -p public/admin/css public/admin/js
```

- [ ] **Step 2: Write `public/admin/css/admin.css`**

```css
:root {
  --color-bg: #f7f7f8;
  --color-surface: #ffffff;
  --color-border: #e2e2e6;
  --color-text: #1c1c1f;
  --color-muted: #6b6b74;
  --color-primary: #2d5bff;
  --color-primary-hover: #1e46d6;
  --color-danger: #d92d20;
  --color-danger-hover: #b3261a;
  --color-success: #12805c;
  --radius: 8px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  background: var(--color-bg);
  color: var(--color-text);
  line-height: 1.5;
}

main {
  max-width: 900px;
  margin: 0 auto;
  padding: 24px 16px 64px;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 24px;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.topbar h1 {
  font-size: 1.1rem;
  margin: 0;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  padding: 24px;
  margin-bottom: 24px;
}

.card h3 {
  margin-top: 0;
}

label {
  display: block;
  font-weight: 600;
  margin: 16px 0 4px;
}

label:first-of-type {
  margin-top: 0;
}

input[type='text'],
input[type='password'],
input[type='email'],
input[type='file'] {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 1rem;
}

button,
.button {
  display: inline-block;
  padding: 10px 16px;
  border: none;
  border-radius: var(--radius);
  background: var(--color-primary);
  color: #fff;
  font-size: 1rem;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  margin-top: 16px;
}

button:hover,
.button:hover {
  background: var(--color-primary-hover);
}

button.secondary,
.button.secondary {
  background: transparent;
  color: var(--color-text);
  border: 1px solid var(--color-border);
}

button.secondary:hover,
.button.secondary:hover {
  background: var(--color-bg);
}

button.danger {
  background: var(--color-danger);
}

button.danger:hover {
  background: var(--color-danger-hover);
}

.danger-zone {
  border-color: var(--color-danger);
}

.error {
  color: var(--color-danger);
  font-weight: 600;
}

.success {
  color: var(--color-success);
  font-weight: 600;
}

.muted {
  color: var(--color-muted);
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  overflow: hidden;
}

.data-table th,
.data-table td {
  text-align: left;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
}

.data-table th {
  background: var(--color-bg);
  font-size: 0.85rem;
  text-transform: uppercase;
  color: var(--color-muted);
}

.detected-list,
#history-list {
  list-style: none;
  padding: 0;
  margin: 0;
}

.detected-list li,
#history-list li {
  padding: 8px 0;
  border-bottom: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.auth-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
}

.auth-card {
  width: 100%;
  max-width: 360px;
}

.auth-card h1 {
  margin-bottom: 0;
}
```

- [ ] **Step 3: Write `public/admin/js/admin-api.js`**

```javascript
const AdminApi = (() => {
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
      throw new Error('Non authentifié');
    }

    const contentType = res.headers.get('content-type') || '';

    if (!res.ok) {
      if (contentType.includes('application/json')) {
        const data = await res.json();
        throw new Error((data.error && data.error.message) || `Erreur ${res.status}`);
      }
      throw new Error(`Erreur ${res.status}`);
    }

    if (contentType.includes('application/json')) {
      return res.json();
    }
    return res;
  }

  return {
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
    listHistory: (slug) => request(`/projects/${encodeURIComponent(slug)}/history`),
    rollback: (slug, filename) =>
      request(`/projects/${encodeURIComponent(slug)}/history/${encodeURIComponent(filename)}/rollback`, {
        method: 'POST',
      }),
    exportUrl: (slug) => `/api/admin/projects/${encodeURIComponent(slug)}/export`,
  };
})();
```

- [ ] **Step 4: Verify JS syntax**

Run: `node --check public/admin/js/admin-api.js`
Expected: no output, exit code 0.

- [ ] **Step 5: Commit**

```bash
git add public/admin/css/admin.css public/admin/js/admin-api.js
git commit -m "feat: add shared admin CSS and API client"
```

---

### Task 2: Login page

**Files:**
- Create: `public/admin/login.html`
- Create: `public/admin/js/login.js`

**Interfaces:**
- Consumes: `AdminApi.login(password)` (Task 1).
- Produces: a page at `/admin/login.html` that, on success, navigates to `/admin/index.html` (Task 3).

- [ ] **Step 1: Write `public/admin/login.html`**

```html
<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>CMStatic — Connexion admin</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="/admin/css/admin.css" />
</head>
<body>
  <main class="auth-page">
    <form id="login-form" class="card auth-card">
      <h1>CMStatic</h1>
      <p class="muted">Connexion administrateur</p>
      <label for="password">Mot de passe</label>
      <input type="password" id="password" name="password" required autofocus />
      <p id="error" class="error" hidden></p>
      <button type="submit">Se connecter</button>
    </form>
  </main>
  <script src="/admin/js/admin-api.js"></script>
  <script src="/admin/js/login.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write `public/admin/js/login.js`**

```javascript
document.getElementById('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('error');
  errorEl.hidden = true;
  const password = document.getElementById('password').value;

  try {
    await AdminApi.login(password);
    window.location.href = '/admin/index.html';
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
});
```

- [ ] **Step 3: Verify JS syntax**

Run: `node --check public/admin/js/login.js`
Expected: no output, exit code 0.

- [ ] **Step 4: Commit**

```bash
git add public/admin/login.html public/admin/js/login.js
git commit -m "feat: add admin login page"
```

---

### Task 3: Dashboard (project list) page

**Files:**
- Create: `public/admin/index.html`
- Create: `public/admin/js/dashboard.js`

**Interfaces:**
- Consumes: `AdminApi.listProjects()`, `AdminApi.logout()` (Task 1). `ProjectSummary` fields consumed: `slug`, `name`, `languages`, `createdAt`, `lastPublishedAt`, `liveUrl` (verified against `src/types/project.ts`'s `ProjectSummary` interface).
- Produces: links to `/admin/new-project.html` (Task 4) and `/admin/project.html?slug=<slug>` (Task 5).

- [ ] **Step 1: Write `public/admin/index.html`**

```html
<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>CMStatic — Tableau de bord</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="/admin/css/admin.css" />
</head>
<body>
  <header class="topbar">
    <h1>CMStatic</h1>
    <button id="logout-btn" class="secondary">Se déconnecter</button>
  </header>
  <main>
    <div class="page-header">
      <h2>Mes projets</h2>
      <a href="/admin/new-project.html" class="button">+ Nouveau projet</a>
    </div>
    <p id="empty-state" class="muted" hidden>Aucun projet pour l'instant. Créez-en un pour commencer.</p>
    <table id="projects-table" class="data-table" hidden>
      <thead>
        <tr>
          <th>Nom</th>
          <th>Langues</th>
          <th>Créé le</th>
          <th>Dernière publication</th>
          <th>Site</th>
          <th></th>
        </tr>
      </thead>
      <tbody id="projects-body"></tbody>
    </table>
  </main>
  <script src="/admin/js/admin-api.js"></script>
  <script src="/admin/js/dashboard.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write `public/admin/js/dashboard.js`**

```javascript
function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('fr-FR', { year: 'numeric', month: 'short', day: 'numeric' });
}

function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

async function loadProjects() {
  const { projects } = await AdminApi.listProjects();
  const table = document.getElementById('projects-table');
  const emptyState = document.getElementById('empty-state');
  const body = document.getElementById('projects-body');

  if (projects.length === 0) {
    emptyState.hidden = false;
    table.hidden = true;
    return;
  }

  emptyState.hidden = true;
  table.hidden = false;
  body.innerHTML = projects
    .map(
      (p) => `
    <tr>
      <td><a href="/admin/project.html?slug=${encodeURIComponent(p.slug)}">${escapeHtml(p.name)}</a></td>
      <td>${p.languages.map(escapeHtml).join(', ')}</td>
      <td>${formatDate(p.createdAt)}</td>
      <td>${formatDate(p.lastPublishedAt)}</td>
      <td>${p.liveUrl ? `<a href="${escapeHtml(p.liveUrl)}" target="_blank" rel="noopener">Voir le site</a>` : '—'}</td>
      <td><a href="/admin/project.html?slug=${encodeURIComponent(p.slug)}">Gérer →</a></td>
    </tr>
  `
    )
    .join('');
}

document.getElementById('logout-btn').addEventListener('click', async () => {
  await AdminApi.logout();
  window.location.href = '/admin/login.html';
});

loadProjects().catch((err) => {
  console.error(err);
});
```

- [ ] **Step 3: Verify JS syntax**

Run: `node --check public/admin/js/dashboard.js`
Expected: no output, exit code 0.

- [ ] **Step 4: Commit**

```bash
git add public/admin/index.html public/admin/js/dashboard.js
git commit -m "feat: add admin dashboard (project list)"
```

---

### Task 4: New-project wizard page

**Files:**
- Create: `public/admin/new-project.html`
- Create: `public/admin/js/new-project.js`

**Interfaces:**
- Consumes: `AdminApi.scanUpload(formData)`, `AdminApi.createProject(payload)` (Task 1). `scanUpload`'s response fields consumed: `stagingId`, `content`, `textKeys`, `imageKeys` (verified against `scanUploadedZip`'s `ScanUploadResult` in `src/services/adminProjectService.ts`).
- Produces: on success, navigates to `/admin/project.html?slug=<slug>` (Task 5) using the `slug` field of the created `ProjectConfig`.

This page is a two-step wizard on a single URL: Step 1 uploads a zip and triggers a scan preview (no persistence yet — matches the Plan 3a design's "scan → review → commit" flow); Step 2 shows what was detected and collects languages/authorized emails, then commits.

- [ ] **Step 1: Write `public/admin/new-project.html`**

```html
<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>CMStatic — Nouveau projet</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="/admin/css/admin.css" />
</head>
<body>
  <header class="topbar">
    <h1>CMStatic</h1>
    <a href="/admin/index.html" class="secondary button">← Retour</a>
  </header>
  <main>
    <h2>Nouveau projet</h2>

    <section id="step-upload" class="card">
      <h3>1. Importer le site</h3>
      <form id="upload-form">
        <label for="name">Nom du client / projet</label>
        <input type="text" id="name" name="name" required placeholder="Restaurant Le Basilic" />

        <label for="defaultLanguage">Langue par défaut (code, ex. fr)</label>
        <input type="text" id="defaultLanguage" name="defaultLanguage" required value="fr" maxlength="5" />

        <label for="site">Fichier zip du site</label>
        <input type="file" id="site" name="site" accept=".zip" required />

        <p id="upload-error" class="error" hidden></p>
        <button type="submit">Analyser le site</button>
      </form>
    </section>

    <section id="step-review" class="card" hidden>
      <h3>2. Vérifier et configurer</h3>
      <p class="muted">Éléments détectés dans le site :</p>
      <ul id="detected-list" class="detected-list"></ul>

      <form id="config-form">
        <label for="languages">Langues supplémentaires (codes séparés par des virgules, ex. en, km)</label>
        <input type="text" id="languages" name="languages" placeholder="en, km" />

        <label for="authorizedEmails">Emails autorisés pour le client (séparés par des virgules)</label>
        <input type="text" id="authorizedEmails" name="authorizedEmails" placeholder="client@example.com" />

        <p id="create-error" class="error" hidden></p>
        <button type="submit">Créer le projet</button>
      </form>
    </section>
  </main>
  <script src="/admin/js/admin-api.js"></script>
  <script src="/admin/js/new-project.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write `public/admin/js/new-project.js`**

```javascript
let scanResult = null;
let projectName = '';
let defaultLanguage = 'fr';

function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

document.getElementById('upload-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('upload-error');
  errorEl.hidden = true;

  projectName = document.getElementById('name').value.trim();
  defaultLanguage = document.getElementById('defaultLanguage').value.trim();
  const fileInput = document.getElementById('site');
  const file = fileInput.files[0];

  if (!file) {
    errorEl.textContent = 'Veuillez sélectionner un fichier zip';
    errorEl.hidden = false;
    return;
  }

  const formData = new FormData();
  formData.append('site', file);
  formData.append('defaultLanguage', defaultLanguage);

  try {
    scanResult = await AdminApi.scanUpload(formData);
    renderDetected();
    document.getElementById('step-upload').hidden = true;
    document.getElementById('step-review').hidden = false;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
});

function renderDetected() {
  const list = document.getElementById('detected-list');
  const keys = [...scanResult.textKeys, ...scanResult.imageKeys];
  if (keys.length === 0) {
    list.innerHTML = '<li class="muted">Aucun élément éditable détecté (vérifiez le marquage data-edit du site).</li>';
    return;
  }
  list.innerHTML = keys
    .map((key) => {
      const isImage = scanResult.imageKeys.includes(key);
      const entry = scanResult.content[key] || {};
      const value = isImage ? entry.shared || '(vide)' : entry[defaultLanguage] || '(vide)';
      return `<li><strong>${escapeHtml(key)}</strong> ${isImage ? '(image)' : ''} — ${escapeHtml(value)}</li>`;
    })
    .join('');
}

document.getElementById('config-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('create-error');
  errorEl.hidden = true;

  const extraLanguages = document
    .getElementById('languages')
    .value.split(',')
    .map((l) => l.trim())
    .filter(Boolean);
  const languages = [defaultLanguage, ...extraLanguages.filter((l) => l !== defaultLanguage)];

  const authorizedEmails = document
    .getElementById('authorizedEmails')
    .value.split(',')
    .map((e) => e.trim())
    .filter(Boolean);

  try {
    const project = await AdminApi.createProject({
      stagingId: scanResult.stagingId,
      name: projectName,
      languages,
      defaultLanguage,
      authorizedEmails,
      content: scanResult.content,
    });
    window.location.href = `/admin/project.html?slug=${encodeURIComponent(project.slug)}`;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
});
```

- [ ] **Step 3: Verify JS syntax**

Run: `node --check public/admin/js/new-project.js`
Expected: no output, exit code 0.

- [ ] **Step 4: Commit**

```bash
git add public/admin/new-project.html public/admin/js/new-project.js
git commit -m "feat: add new-project wizard (upload, scan preview, create)"
```

---

### Task 5: Project detail page

**Files:**
- Create: `public/admin/project.html`
- Create: `public/admin/js/project-detail.js`

**Interfaces:**
- Consumes: `AdminApi.getProject(slug)`, `AdminApi.updateProject(slug, payload)`, `AdminApi.deleteProject(slug)`, `AdminApi.listHistory(slug)`, `AdminApi.rollback(slug, filename)`, `AdminApi.exportUrl(slug)` (Task 1). Reads `slug` from the URL's `?slug=` query parameter (set by Tasks 3 and 4).
- Produces: on delete, navigates back to `/admin/index.html` (Task 3). Links to `/edit/<slug>` (Plan 4's client editor — not built yet; the link is included now since it's part of the design spec's admin project page, and will simply 404 until Plan 4 ships, which is expected and not a defect of this plan).

- [ ] **Step 1: Write `public/admin/project.html`**

```html
<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>CMStatic — Détail du projet</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="/admin/css/admin.css" />
</head>
<body>
  <header class="topbar">
    <h1>CMStatic</h1>
    <a href="/admin/index.html" class="secondary button">← Retour</a>
  </header>
  <main>
    <h2 id="project-name">…</h2>
    <p><a id="live-url-link" href="#" target="_blank" rel="noopener" hidden>Voir le site en ligne →</a></p>
    <p><a id="editor-link" href="#">Lien éditeur client →</a></p>

    <section class="card">
      <h3>Configuration</h3>
      <form id="config-form">
        <label for="languages">Langues (codes séparés par des virgules)</label>
        <input type="text" id="languages" name="languages" />

        <label for="authorizedEmails">Emails autorisés</label>
        <input type="text" id="authorizedEmails" name="authorizedEmails" />

        <p id="config-error" class="error" hidden></p>
        <p id="config-success" class="success" hidden>Configuration mise à jour.</p>
        <button type="submit">Enregistrer</button>
      </form>
    </section>

    <section class="card">
      <h3>Contenu actuel</h3>
      <ul id="content-list" class="detected-list"></ul>
    </section>

    <section class="card">
      <h3>Historique de publication</h3>
      <p id="history-empty" class="muted" hidden>Aucun historique pour l'instant.</p>
      <ul id="history-list"></ul>
    </section>

    <section class="card">
      <h3>Export</h3>
      <p class="muted">Télécharge une archive zip autonome du site (toutes langues, prête à héberger ailleurs).</p>
      <a id="export-link" href="#" class="button">Exporter le site</a>
    </section>

    <section class="card danger-zone">
      <h3>Zone de danger</h3>
      <p class="muted">
        Supprime définitivement les données locales de ce projet. Le site Netlify n'est pas supprimé
        automatiquement — supprimez-le manuellement depuis le tableau de bord Netlify si besoin.
      </p>
      <button id="delete-btn" class="danger">Supprimer le projet</button>
    </section>
  </main>
  <script src="/admin/js/admin-api.js"></script>
  <script src="/admin/js/project-detail.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write `public/admin/js/project-detail.js`**

```javascript
function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

const params = new URLSearchParams(window.location.search);
const slug = params.get('slug');

if (!slug) {
  document.body.innerHTML = '<p class="error">Projet non spécifié.</p>';
  throw new Error('Missing slug');
}

async function loadProject() {
  const { config, content } = await AdminApi.getProject(slug);

  document.getElementById('project-name').textContent = config.name;
  document.title = `CMStatic — ${config.name}`;
  document.getElementById('languages').value = config.languages.join(', ');
  document.getElementById('authorizedEmails').value = config.authorizedEmails.join(', ');
  document.getElementById('editor-link').href = `/edit/${encodeURIComponent(slug)}`;
  document.getElementById('editor-link').textContent = `/edit/${slug} →`;

  const liveLink = document.getElementById('live-url-link');
  if (config.netlify && config.netlify.url) {
    liveLink.href = config.netlify.url;
    liveLink.hidden = false;
  }

  const contentList = document.getElementById('content-list');
  const keys = Object.keys(content);
  contentList.innerHTML =
    keys.length === 0
      ? '<li class="muted">Aucun contenu.</li>'
      : keys
          .map((key) => {
            const values = content[key];
            const summary = Object.entries(values)
              .map(([lang, value]) => `${escapeHtml(lang)}: ${escapeHtml(value || '(vide)')}`)
              .join(' · ');
            return `<li><strong>${escapeHtml(key)}</strong> — ${summary}</li>`;
          })
          .join('');

  document.getElementById('export-link').href = AdminApi.exportUrl(slug);

  await loadHistory();
}

async function loadHistory() {
  const { history } = await AdminApi.listHistory(slug);
  const list = document.getElementById('history-list');
  const empty = document.getElementById('history-empty');

  if (history.length === 0) {
    empty.hidden = false;
    list.innerHTML = '';
    return;
  }
  empty.hidden = true;
  list.innerHTML = history
    .map(
      (filename) => `
    <li>
      ${escapeHtml(filename)}
      <button type="button" class="rollback-btn secondary" data-filename="${escapeHtml(filename)}">Restaurer cette version</button>
    </li>
  `
    )
    .join('');

  list.querySelectorAll('.rollback-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (
        !window.confirm(`Restaurer la version du ${btn.dataset.filename} ? La version actuelle sera sauvegardée avant.`)
      ) {
        return;
      }
      btn.disabled = true;
      try {
        await AdminApi.rollback(slug, btn.dataset.filename);
        await loadProject();
      } catch (err) {
        window.alert(`Échec de la restauration : ${err.message}`);
        btn.disabled = false;
      }
    });
  });
}

document.getElementById('config-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('config-error');
  const successEl = document.getElementById('config-success');
  errorEl.hidden = true;
  successEl.hidden = true;

  const languages = document
    .getElementById('languages')
    .value.split(',')
    .map((l) => l.trim())
    .filter(Boolean);
  const authorizedEmails = document
    .getElementById('authorizedEmails')
    .value.split(',')
    .map((e) => e.trim())
    .filter(Boolean);

  try {
    await AdminApi.updateProject(slug, { languages, authorizedEmails });
    successEl.hidden = false;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
});

document.getElementById('delete-btn').addEventListener('click', async () => {
  if (!window.confirm('Supprimer définitivement ce projet ? Cette action est irréversible.')) {
    return;
  }
  try {
    await AdminApi.deleteProject(slug);
    window.location.href = '/admin/index.html';
  } catch (err) {
    window.alert(`Échec de la suppression : ${err.message}`);
  }
});

loadProject().catch((err) => {
  console.error(err);
  document.querySelector('main').insertAdjacentHTML('afterbegin', `<p class="error">${escapeHtml(err.message)}</p>`);
});
```

- [ ] **Step 3: Verify JS syntax**

Run: `node --check public/admin/js/project-detail.js`
Expected: no output, exit code 0.

- [ ] **Step 4: Commit**

```bash
git add public/admin/project.html public/admin/js/project-detail.js
git commit -m "feat: add project detail page (config, content, history/rollback, export, delete)"
```

---

### Task 6: Static-serving and syntax verification

**Files:** none created — this task verifies Tasks 1–5's output only.

**Interfaces:** none.

This plan has no unit-test framework for static browser code (per the design's own testing strategy: admin/editor UI is verified manually in a browser, not via automated tests). This task is a mechanical smoke check — every file exists, every JS file is syntactically valid, and every HTML page is actually served correctly by the already-built `express.static` middleware — run against a real (but throwaway) server instance, the same style as Plan 3a's Task 13 bootstrap smoke test.

- [ ] **Step 1: Run the full backend test suite and typecheck to confirm nothing regressed**

Run: `npm run typecheck && npm test`
Expected: typecheck passes with no errors; all existing test files pass (this plan adds no new `tests/unit/*.test.ts` files — it only adds files under `public/`, which the backend test suite does not exercise).

- [ ] **Step 2: Verify every JS file in this plan has valid syntax**

Run:
```bash
for f in public/admin/js/admin-api.js public/admin/js/login.js public/admin/js/dashboard.js public/admin/js/new-project.js public/admin/js/project-detail.js; do
  node --check "$f" && echo "OK: $f"
done
```
Expected: `OK: <path>` printed for all 5 files, no syntax errors.

- [ ] **Step 3: Smoke-test static serving with a real (throwaway) server**

```bash
# Generate a real bcrypt hash for a throwaway password:
node -e "require('bcrypt').hash('smoke-test-password', 12).then(h => console.log(h))"

# Create a scratch .env for this manual check only (do not commit it):
cat > .env <<'EOF'
SESSION_SECRET=smoke-test-secret
ADMIN_PASSWORD_HASH=<paste the hash printed above>
NETLIFY_API_TOKEN=unused-for-this-smoke-test
RESEND_API_KEY=unused-for-this-smoke-test
RESEND_FROM_EMAIL=no-reply@example.com
PORT=3000
EOF

npm run dev &
sleep 2

# Every admin page must be served as HTML with a 200:
for page in login.html index.html new-project.html project.html; do
  status=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:3000/admin/$page")
  content_type=$(curl -s -o /dev/null -w "%{content_type}" "http://localhost:3000/admin/$page")
  echo "$page -> status=$status content-type=$content_type"
done

# CSS and the shared JS client must be served too:
curl -s -o /dev/null -w "admin.css -> %{http_code} %{content_type}\n" "http://localhost:3000/admin/css/admin.css"
curl -s -o /dev/null -w "admin-api.js -> %{http_code} %{content_type}\n" "http://localhost:3000/admin/js/admin-api.js"

# Stop the dev server and clean up:
kill %1
rm -f .env
```

Expected: every page returns `status=200` with `content-type` containing `text/html`; `admin.css` returns 200 with `text/css`; `admin-api.js` returns 200 with a JavaScript content type (`text/javascript` or `application/javascript`, depending on the Node/Express version's MIME lookup — either is correct, just confirm it's not `text/html` or a 404).

If any page returns 404, verify the file was actually written to the exact path `public/admin/<name>` (not a typo'd subdirectory) before investigating further — `express.static` serves directly from `publicDir`, so a path mismatch is the most likely cause.

Confirm the dev server process is stopped (check with `jobs` or `ps` if unsure) and `.env` is deleted before finishing — do not leave a background server running or a scratch `.env` file behind.

- [ ] **Step 4: Report completion**

No commit for this task (nothing was created or modified — Step 1–3 are verification only). If all checks passed, the plan's tasks are done; the human-driven browser walkthrough (login → create a project → view/edit/export/delete) happens separately, after this plan's tasks are merged, as part of finishing the branch — not as an automated step here, since it requires a real Netlify token to exercise project creation end-to-end and is better done interactively.

---

## What Plan 3b does not cover

No client-facing editor (`/edit/<slug>`) — that's Plan 4. No Docker packaging — that's Plan 5. No inline content editing on the admin side (the "Contenu actuel" section on the project detail page is read-only by design — editing content is the client editor's job in Plan 4, not the admin's). No rate limiting, no CSRF token (out of scope for a single-admin, cookie-`sameSite:lax`-protected tool per Plan 3a's existing constraints). This plan's deliverable is every static file needed for the freelancer to log in, create a project, review/manage it, and export or delete it, wired entirely against the already-built and already-reviewed Plan 3a API.
