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
    errorEl.textContent = 'Please select a zip file';
    errorEl.hidden = false;
    return;
  }

  const formData = new FormData();
  formData.append('site', file);
  formData.append('defaultLanguage', defaultLanguage);

  submitBtn.disabled = true;
  const originalText = submitBtn.textContent;
  submitBtn.textContent = 'Scanning…';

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
    list.innerHTML = '<li class="muted">No editable elements detected (check the site\'s data-edit markup).</li>';
    return;
  }
  list.innerHTML = keys
    .map((key) => {
      const isImage = scanResult.imageKeys.includes(key);
      const entry = scanResult.content[key] || {};
      const value = isImage ? entry.shared || '(empty)' : entry[defaultLanguage] || '(empty)';
      return `<li><strong>${AdminApi.escapeHtml(key)}</strong> ${isImage ? '(image)' : ''} — ${AdminApi.escapeHtml(value)}</li>`;
    })
    .join('');
}

document.getElementById('extract-btn').addEventListener('click', async () => {
  const btn = document.getElementById('extract-btn');
  const statusEl = document.getElementById('extract-status');
  const errorEl = document.getElementById('extract-error');
  errorEl.hidden = true;
  statusEl.hidden = true;
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = 'Extracting…';

  try {
    const result = await AdminApi.extractWithAi(scanResult.stagingId, defaultLanguage);
    scanResult = {
      ...scanResult,
      content: result.content,
      textKeys: result.textKeys,
      imageKeys: result.imageKeys,
    };
    renderDetected();

    const failed = result.files.filter((f) => f.status === 'error');
    const ok = result.files.length - failed.length;
    statusEl.textContent =
      failed.length === 0
        ? `${ok}/${result.files.length} page(s) extracted successfully.`
        : `${ok}/${result.files.length} page(s) extracted. Failed: ${failed
            .map((f) => `${f.file} (${f.error})`)
            .join(', ')}`;
    statusEl.hidden = false;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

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
  submitBtn.textContent = 'Creating…';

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
