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
