let currentConfig = null;

const params = new URLSearchParams(window.location.search);
const slug = params.get('slug');

if (!slug) {
  document.body.innerHTML = '<p class="error">Projet non spécifié.</p>';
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
              .map(([lang, value]) => `${AdminApi.escapeHtml(lang)}: ${AdminApi.escapeHtml(value || '(vide)')}`)
              .join(' · ');
            return `<li><strong>${AdminApi.escapeHtml(key)}</strong> — ${summary}</li>`;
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
      ${AdminApi.escapeHtml(filename)}
      <button type="button" class="rollback-btn secondary" data-filename="${AdminApi.escapeHtml(filename)}">Restaurer cette version</button>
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
      } catch (err) {
        window.alert(`Échec de la restauration : ${err.message}`);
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
    errorEl.textContent = 'Au moins une langue est requise';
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
      'Supprimer définitivement ce projet ? Cette action est irréversible. Le site Netlify ne sera pas supprimé automatiquement.'
    )
  ) {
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
  document
    .querySelector('main')
    .insertAdjacentHTML('afterbegin', `<p class="error">${AdminApi.escapeHtml(err.message)}</p>`);
});
