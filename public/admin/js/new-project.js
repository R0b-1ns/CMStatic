let scanResult = null;
let projectName = '';
let defaultLanguage = 'fr';

document.getElementById('upload-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('upload-error');
  const submitBtn = event.target.querySelector('button[type="submit"]');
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

  submitBtn.disabled = true;
  const originalText = submitBtn.textContent;
  submitBtn.textContent = 'Analyse en cours…';

  try {
    scanResult = await AdminApi.scanUpload(formData);
    renderDetected();
    document.getElementById('step-upload').hidden = true;
    document.getElementById('step-review').hidden = false;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = originalText;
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
      return `<li><strong>${AdminApi.escapeHtml(key)}</strong> ${isImage ? '(image)' : ''} — ${AdminApi.escapeHtml(value)}</li>`;
    })
    .join('');
}

document.getElementById('config-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById('create-error');
  const submitBtn = event.target.querySelector('button[type="submit"]');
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

  submitBtn.disabled = true;
  const originalText = submitBtn.textContent;
  submitBtn.textContent = 'Création en cours…';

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
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = originalText;
  }
});
