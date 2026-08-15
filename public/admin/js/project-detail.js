let currentConfig = null;

const params = new URLSearchParams(window.location.search);
const slug = params.get('slug');

if (!slug) {
  document.body.innerHTML = '<p class="error">Project not specified.</p>';
  throw new Error('Missing slug');
}

async function loadProject() {
  const { config, content } = await AdminApi.getProject(slug);
  currentConfig = config;

  document.getElementById('project-name').textContent = config.name;
  document.title = `CMStatic — ${config.name}`;
  document.getElementById('languages').value = config.languages.join(', ');
  document.getElementById('authorizedEmails').value = config.authorizedEmails.join(', ');
  document.getElementById('editor-link').href = `/edit/${encodeURIComponent(slug)}`;
  document.getElementById('editor-link').textContent = `/edit/${slug} →`;
  document.getElementById('open-editor-link').href = `/api/admin/projects/${encodeURIComponent(slug)}/edit-session`;

  const liveLink = document.getElementById('live-url-link');
  if (config.netlify && config.netlify.url) {
    liveLink.href = config.netlify.url;
    liveLink.hidden = false;
  }

  if (config.netlify) {
    document.getElementById('netlify-badge-link').href =
      `https://app.netlify.com/projects/${encodeURIComponent(config.netlify.siteName)}/deploys`;
    document.getElementById('netlify-badge-img').src =
      `https://api.netlify.com/api/v1/badges/${encodeURIComponent(config.netlify.siteId)}/deploy-status?t=${Date.now()}`;
    document.getElementById('netlify-badge-wrap').hidden = false;
  }

  const contentList = document.getElementById('content-list');
  const keys = Object.keys(content);
  contentList.innerHTML =
    keys.length === 0
      ? '<li class="muted">No content.</li>'
      : keys
          .map((key) => {
            const values = content[key];
            const summary = Object.entries(values)
              .map(([lang, value]) => `${AdminApi.escapeHtml(lang)}: ${AdminApi.escapeHtml(value || '(empty)')}`)
              .join(' · ');
            return `<li><strong>${AdminApi.escapeHtml(key)}</strong> — ${summary}</li>`;
          })
          .join('');

  document.getElementById('export-link').href = AdminApi.exportUrl(slug);

  await loadHistory();
}

function formatHistoryTimestamp(iso) {
  return new Date(iso).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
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
    .map(({ filename, timestamp, position }) => {
      const label = `Current -${position} — ${formatHistoryTimestamp(timestamp)}`;
      return `
    <li>
      ${AdminApi.escapeHtml(label)}
      <button type="button" class="rollback-btn secondary" data-filename="${AdminApi.escapeHtml(
        filename
      )}" data-label="${AdminApi.escapeHtml(label)}">Restore this version</button>
    </li>
  `;
    })
    .join('');

  list.querySelectorAll('.rollback-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (
        !window.confirm(`Restore the version from ${btn.dataset.label}? The current version will be saved first.`)
      ) {
        return;
      }
      btn.disabled = true;
      try {
        await AdminApi.rollback(slug, btn.dataset.filename);
      } catch (err) {
        window.alert(`Restore failed: ${err.message}`);
        btn.disabled = false;
        return;
      }
      await loadProject();
    });
  });
}

document.getElementById('config-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('config-error');
  const successEl = document.getElementById('config-success');
  errorEl.hidden = true;
  successEl.hidden = true;

  let languages = document
    .getElementById('languages')
    .value.split(',')
    .map((l) => l.trim())
    .filter(Boolean);

  if (languages.length === 0) {
    errorEl.textContent = 'At least one language is required';
    errorEl.hidden = false;
    return;
  }
  if (currentConfig && !languages.includes(currentConfig.defaultLanguage)) {
    languages = [currentConfig.defaultLanguage, ...languages];
  }

  const authorizedEmails = document
    .getElementById('authorizedEmails')
    .value.split(',')
    .map((e) => e.trim())
    .filter(Boolean);

  try {
    const updated = await AdminApi.updateProject(slug, { languages, authorizedEmails });
    currentConfig = updated;
    document.getElementById('languages').value = updated.languages.join(', ');
    successEl.hidden = false;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
});

document.getElementById('delete-btn').addEventListener('click', async () => {
  if (
    !window.confirm(
      'Permanently delete this project? This action is irreversible. The Netlify site will not be deleted automatically.'
    )
  ) {
    return;
  }
  try {
    await AdminApi.deleteProject(slug);
    window.location.href = '/admin/index.html';
  } catch (err) {
    window.alert(`Delete failed: ${err.message}`);
  }
});

document.getElementById('publish-btn').addEventListener('click', async () => {
  const btn = document.getElementById('publish-btn');
  const status = document.getElementById('publish-status');
  btn.disabled = true;
  status.hidden = false;
  status.className = 'muted';
  status.textContent = 'Publishing…';
  try {
    await AdminApi.publishProject(slug);
    status.className = 'success';
    status.textContent = 'Site is up to date ✅';
  } catch (err) {
    console.error(err);
    status.className = 'error';
    status.textContent = `Publishing failed: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
  await loadProject();
});

loadProject().catch((err) => {
  console.error(err);
  document
    .querySelector('main')
    .insertAdjacentHTML('afterbegin', `<p class="error">${AdminApi.escapeHtml(err.message)}</p>`);
});
