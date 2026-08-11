function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('fr-FR', { year: 'numeric', month: 'short', day: 'numeric' });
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
      <td><a href="/admin/project.html?slug=${encodeURIComponent(p.slug)}">${AdminApi.escapeHtml(p.name)}</a></td>
      <td>${p.languages.map(AdminApi.escapeHtml).join(', ')}</td>
      <td>${formatDate(p.createdAt)}</td>
      <td>${formatDate(p.lastPublishedAt)}</td>
      <td>${p.liveUrl ? `<a href="${AdminApi.escapeHtml(p.liveUrl)}" target="_blank" rel="noopener">Voir le site</a>` : '—'}</td>
      <td><a href="/admin/project.html?slug=${encodeURIComponent(p.slug)}">Gérer →</a></td>
    </tr>
  `
    )
    .join('');
}

document.getElementById('logout-btn').addEventListener('click', async () => {
  try {
    await AdminApi.logout();
  } finally {
    window.location.href = '/admin/login.html';
  }
});

loadProjects().catch((err) => {
  console.error(err);
  document.querySelector('main').insertAdjacentHTML(
    'afterbegin',
    `<p class="error">${AdminApi.escapeHtml(err.message)}</p>`
  );
});
