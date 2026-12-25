document.getElementById('logout-form').addEventListener('submit', function () {
  JSON.parse(document.getElementById('logout-storage-keys').textContent).forEach(function (key) {
    try { localStorage.removeItem(key); } catch (e) { /* The server still ends the session. */ }
  });
});
