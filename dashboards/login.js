/* Scrappy: one front door. Logs the person in once, finds their role, and opens their own dashboard. */
const SUPABASE_URL = 'https://suluhhbomiuwwocrfpxg.supabase.co';
const SUPABASE_KEY = 'sb_publishable_45-7fJZdo_jovQfhN0dhtw_FNmo1Fw1';
const KEYS = { collector: 'scrappy_session', warehouse: 'scrappy_wh_session', hq: 'scrappy_hq_session', super_admin: 'scrappy_super_admin_session' };
const DEST = { driver: 'collector', warehouse: 'warehouse', supervisor: 'warehouse', hq: 'hq', super_admin: 'super_admin' };
const DEST_PATH = { collector: '/collector/', warehouse: '/warehouse/', hq: '/hq/', super_admin: '/super-admin/' };
const $ = s => document.querySelector(s);
const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} } };
const clearAll = () => Object.values(KEYS).forEach(k => ls.del(k));
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const btn = $('#login-btn');
function btnIdle() { btn.classList.remove('busy'); btn.innerHTML = '<span>Log in</span>' + ARROW; }
function btnBusy() { btn.classList.add('busy'); btn.innerHTML = '<span>Logging in</span>' + '<svg class="hop" viewBox="-4 -26 392 134" role="img" aria-label="Loading"><g class="h h0"><path d="M99.10 0.00L12.50 0.00A12.50 12.50 0 0 0 1.67 18.75L44.98 93.75A12.50 12.50 0 0 0 66.63 93.75L109.93 18.75A12.50 12.50 0 0 0 99.10 0.00Z"/></g><g transform="translate(141.6 0)"><g class="h h1"><circle cx="50" cy="50" r="50"/></g></g><g transform="translate(271.6 0)"><g class="h h2"><path d="M12.50 100.00L99.10 100.00A12.50 12.50 0 0 0 109.93 81.25L66.63 6.25A12.50 12.50 0 0 0 44.98 6.25L1.67 81.25A12.50 12.50 0 0 0 12.50 100.00Z"/></g></g></svg>'; }
btnIdle();

function existing() {
  for (const [dash, k] of Object.entries(KEYS)) {
    try { const s = JSON.parse(ls.get(k)); if (s && s.access_token && s.refresh_token) return dash; } catch (e) {}
  }
  return null;
}
function showLogin(msg) {
  $('#boot').classList.add('hidden'); $('#login').classList.remove('hidden');
  $('#login-err').textContent = msg || '';
  if (msg) { try { history.replaceState(null, '', location.pathname); } catch (e) {} }
}
function shake() { const f = $('#formwrap'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }

$('#pwtoggle').addEventListener('click', () => {
  const i = $('#password'), show = i.type === 'password'; i.type = show ? 'text' : 'password';
  $('#pwtoggle').textContent = show ? 'Hide' : 'Show'; $('#pwtoggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#email').value.trim(), pw = $('#password').value, err = $('#login-err');
  err.textContent = '';
  if (!email || !pw) { err.textContent = 'Enter your email and password.'; shake(); return; }
  btnBusy();
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(/invalid/i.test(data.error_description || data.msg || data.message || '') ? 'Wrong email or password.' : (data.error_description || data.msg || data.message || 'Login failed. Try again.'));
    const session = { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000, user_id: data.user && data.user.id };
    const pr = await fetch(`${SUPABASE_URL}/rest/v1/profiles?select=role,active,is_super_admin&id=eq.${session.user_id}`, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` } });
    const rows = await pr.json().catch(() => []);
    const p = Array.isArray(rows) ? rows[0] : null;
    if (!p || !p.active || !DEST[p.role] || (p.role === 'super_admin' && !p.is_super_admin)) {
      fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` } }).catch(() => {});
      throw new Error('This login is not set up yet. Ask HQ.');
    }
    clearAll();
    const dest = DEST[p.role];
    ls.set(KEYS[dest], JSON.stringify(session));
    location.replace(DEST_PATH[dest] || '/kwd/');
  } catch (e2) {
    err.textContent = e2.message || 'Login failed. Try again.'; shake();
    btnIdle();
  }
});

(function start() {
  const msg = new URLSearchParams(location.search).get('m');
  if (msg) { clearAll(); showLogin(msg); return; }
  const dash = existing();
  if (dash) { location.replace(dash + '/'); return; }
  showLogin('');
})();

if ('serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
