// public/editor/js/editor.js
(function () {
  const slug = EditorApi.getSlug();
  const loginView = document.getElementById('login-view');
  const editorView = document.getElementById('editor-view');
  const loginForm = document.getElementById('login-form');
  const loginMessage = document.getElementById('login-message');
  const langTabs = document.getElementById('lang-tabs');
  const previewFrame = document.getElementById('preview-frame');
  const publishBtn = document.getElementById('publish-btn');
  const publishStatus = document.getElementById('publish-status');

  const state = { languages: [], defaultLanguage: '', activeLang: '' };

  function showLoginMessage(text) {
    loginMessage.textContent = text;
    loginMessage.hidden = false;
  }

  if (new URLSearchParams(window.location.search).get('linkError')) {
    showLoginMessage("Ce lien n'est plus valide ou a expiré. Demandez-en un nouveau ci-dessous.");
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = document.getElementById('email').value.trim();
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      await EditorApi.requestLink(slug, email);
      showLoginMessage('Vérifiez votre boîte mail : un lien de connexion vient de vous être envoyé.');
      loginForm.reset();
    } catch (err) {
      showLoginMessage('Une erreur est survenue. Réessayez dans quelques instants.');
    } finally {
      submitBtn.disabled = false;
    }
  });

  function renderLangTabs() {
    if (state.languages.length < 2) {
      langTabs.hidden = true;
      return;
    }
    langTabs.hidden = false;
    langTabs.innerHTML = state.languages
      .map(
        (lang) =>
          `<button type="button" class="lang-tab${lang === state.activeLang ? ' active' : ''}" data-lang="${EditorApi.escapeHtml(lang)}">${EditorApi.escapeHtml(lang.toUpperCase())}</button>`
      )
      .join('');
    langTabs.querySelectorAll('.lang-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeLang = btn.dataset.lang;
        renderLangTabs();
        loadPreview();
      });
    });
  }

  function loadPreview() {
    previewFrame.src = `/api/edit/${encodeURIComponent(slug)}/preview/${encodeURIComponent(state.activeLang)}/index.html`;
  }

  async function showEditor() {
    const data = await EditorApi.getContent(slug);
    state.languages = data.languages;
    state.defaultLanguage = data.defaultLanguage;
    state.activeLang = data.defaultLanguage;
    loginView.hidden = true;
    editorView.hidden = false;
    publishBtn.hidden = false;
    renderLangTabs();
    loadPreview();
  }

  publishBtn.addEventListener('click', async () => {
    publishBtn.disabled = true;
    publishStatus.hidden = false;
    publishStatus.className = 'publish-status publish-status--pending';
    publishStatus.textContent = 'Publication en cours...';
    try {
      const result = await EditorApi.publish(slug);
      publishStatus.className = 'publish-status publish-status--success';
      publishStatus.textContent = '';
      publishStatus.append('Site à jour ✅');
      if (result.url) {
        const link = document.createElement('a');
        link.href = result.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = ' — Voir le site';
        publishStatus.append(link);
      }
    } catch (err) {
      publishStatus.className = 'publish-status publish-status--error';
      publishStatus.textContent = 'La publication a échoué. Réessayez dans quelques instants.';
    } finally {
      publishBtn.disabled = false;
    }
  });

  showEditor().catch(() => {
    loginView.hidden = false;
    editorView.hidden = true;
    publishBtn.hidden = true;
  });
})();
