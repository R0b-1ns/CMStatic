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
