/* =========================================================
   Scrappy Collector Dashboard · connected to Supabase
   The publishable key below is safe to include in a web page.
   Data is protected by the database's access rules.
   ========================================================= */
const SUPABASE_URL = 'https://suluhhbomiuwwocrfpxg.supabase.co';
const SUPABASE_KEY = 'sb_publishable_45-7fJZdo_jovQfhN0dhtw_FNmo1Fw1';
const SESSION_KEY = 'scrappy_session';

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
/* the customer's position comes with the lead (latitude, longitude); Google Maps opens with directions to it */
function mapLink(l) {
  const la = Number(l.latitude), lo = Number(l.longitude);
  if (l.latitude == null || l.longitude == null || !isFinite(la) || !isFinite(lo)) return '';
  return `<a class="maplink" href="https://www.google.com/maps/dir/?api=1&destination=${la},${lo}&travelmode=driving" target="_blank" rel="noopener" title="Open in Google Maps" aria-label="Open ${esc(l.customer_name)} in Google Maps"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C8.1 2 5 5.1 5 9c0 5.2 7 13 7 13s7-7.8 7-13c0-3.9-3.1-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg></a>`;
}
function callLink(l) {
  const d = String(l.phone || '').replace(/\D/g, '').slice(-10);
  if (d.length !== 10) return '';
  return `<a class="maplink" href="tel:+91${d}" title="Call ${d}" aria-label="Call ${esc(l.customer_name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z"/></svg></a>`;
}
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => Number(v || 0);
const rs = n => '₹' + Math.round(num(n)).toLocaleString('en-IN');
const kg = n => (Math.round(num(n) * 10) / 10).toFixed(1);
const time = t => t ? new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).toUpperCase() : '—';
const day = t => t ? new Date(t).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }) : '';
function toast(msg, bad) {
  const t = $('#toast'); t.innerHTML = '<span class="ic">' + (bad ? '!' : '✓') + '</span><span></span>'; t.lastChild.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), bad ? 4500 : 2800);
}
function store(k, v) { try { v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }

/* ---------- Supabase connection (plain HTTPS, no library needed) ---------- */
let session = load(SESSION_KEY);

async function authCall(grant, body) {
  if (grant === 'refresh_token') {
    return navigator.locks.request('scrappy-refresh-' + SESSION_KEY, async () => {
      const latest = load(SESSION_KEY);
      if (!latest) throw new Error('Please sign in again.');
      if (latest.refresh_token !== body.refresh_token) { session = latest; return latest; }
      return authCallUnlocked(grant, body);
    });
  }
  return authCallUnlocked(grant, body);
}
async function authCallUnlocked(grant, body) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.msg || data.message || 'Login failed');
  session = { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000, user_id: data.user && data.user.id };
  store(SESSION_KEY, session);
  return session;
}
async function ensureFresh() {
  if (session && session.expires_at - Date.now() < 300000) {
    try { await authCall('refresh_token', { refresh_token: session.refresh_token }); }
    catch (e) { logout('You were logged out. This account may have been opened on another device, or the session expired.'); throw e; }
  }
}
async function api(path, { method = 'GET', body, retry = true } = {}) {
  await ensureFresh();
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session ? session.access_token : SUPABASE_KEY}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (res.status === 401 && retry && session) {
    try { await authCall('refresh_token', { refresh_token: session.refresh_token }); } catch (e) { logout('You were logged out. This account may have been opened on another device, or the session expired.'); throw e; }
    return api(path, { method, body, retry: false });
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error((data && (data.message || data.msg)) || `Request failed (${res.status})`);
  return data;
}
const rest = q => api('/rest/v1/' + q);
const rpc = (fn, args = {}) => api('/rest/v1/rpc/' + fn, { method: 'POST', body: args });

/* PDF bill: made on the server from the database; returns a link that works for a year */
async function makePdf(billId) {
  await ensureFresh();
  const call = () => fetch(`${SUPABASE_URL}/functions/v1/bill-pdf`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bill_id: billId })
  });
  let res = await call();
  if (res.status === 401) {
    try { await authCall('refresh_token', { refresh_token: session.refresh_token }); res = await call(); } catch (e) {}
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) throw new Error(data.error || 'Could not make the PDF bill.');
  store('pdfl_' + billId, data.url);
  return data.url;
}
/* WhatsApp text = bill summary from the database + link to the PDF */
async function buildWhatsApp(billId, reusePdf = false) {
  const r = await rpc('bill_whatsapp', { p_bill_id: billId });
  const w = Array.isArray(r) ? r[0] : r;
  let msg = w.message, pdfOk = true;
  const who = (S.profile && S.profile.full_name) || 'the collector';
  try {
    const url = (reusePdf && load('pdfl_' + billId)) || await makePdf(billId);
    msg += `\n\nYour bill (PDF): ${url}\nPlease check it and tell ${who} if all is correct. This same link shows PAID once we pay you.`;
  } catch (e) { pdfOk = false; }
  msg += '\n\nScrappy · Waste management, made simple.';
  store('wa_' + billId, `https://wa.me/${w.whatsapp_number}?text=${encodeURIComponent(msg)}`);
  return pdfOk;
}
async function sharePdfFile(billId, billNo) {
  const url = load('pdfl_' + billId) || await makePdf(billId);
  const blob = await (await fetch(url)).blob();
  const file = new File([blob], `Scrappy-bill-${billNo}.pdf`, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: `Scrappy bill ${billNo}` });
    return true;
  }
  window.open(url, '_blank', 'noopener');
  return false;
}

/* ---------- state ---------- */
const S = {
  view: 'dashboard', leadTab: 'open', loadTab: null, pos: null,
  leadSort: (() => { try { return localStorage.getItem('scrappy_leadsort') === 'time' ? 'time' : 'near'; } catch (e) { return 'near'; } })(),
  profile: null, leads: [], rates: [], cash: 0, ledger: [], loads: [], loadTotals: [], paidBills: [],
  activeLead: null, billItems: [], method: null, busy: false
};
const openLoad = () => S.loads.find(l => l.status === 'open');
const leadById = id => S.leads.find(l => l.lead_id === id);
const openLeads = () => {
  const o = S.leads.filter(l => l.status !== 'closed' && l.status !== 'failed');
  return S.leadSort === 'time' ? (S.hops = {}, o) : routeOrder(o);
};
const failedLeads = () => S.leads.filter(l => l.status === 'failed');
const closedLeads = () => S.leads.filter(l => l.status === 'closed');
/* ---------- route order: the nearest customer first, then the one nearest to that, and so on ----------
   Straight-line distance from the driver's phone position (or from the pickup in progress, or the last one closed);
   leads with no map location go to the end in time order. S.hops tells each lead how far it is from the stop before it. */
const hasPos = l => l.latitude != null && l.longitude != null && isFinite(Number(l.latitude)) && isFinite(Number(l.longitude));
const at = l => ({ lat: Number(l.latitude), lng: Number(l.longitude) });
function km(a, b) {
  const r = x => x * Math.PI / 180, h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function routeOrder(list) {
  const live = list.filter(l => l.status === 'in_progress'), rest = list.filter(l => l.status !== 'in_progress');
  const pool = rest.filter(hasPos), none = rest.filter(l => !hasPos(l)), out = [], hops = {};
  const lastDone = closedLeads().filter(hasPos).pop();
  const liveAt = live.filter(hasPos).pop();
  let cur = liveAt ? at(liveAt) : S.pos || (lastDone ? at(lastDone) : null);
  let kind = liveAt ? 'previous' : S.pos ? 'you' : 'previous';
  while (pool.length) {
    let bi = 0, bd = Infinity;
    if (cur) pool.forEach((l, i) => { const d = km(cur, at(l)); if (d < bd) { bd = d; bi = i; } });
    const l = pool.splice(bi, 1)[0];
    if (cur) hops[l.lead_id] = { km: bd, from: kind };
    out.push(l); cur = at(l); kind = 'previous';
  }
  S.hops = hops;
  return live.concat(out, none);
}
const kmText = d => d < 1 ? Math.max(10, Math.round(d * 100) * 10) + ' m' : d.toFixed(1) + ' km';
const hopText = l => { const h = S.hops && S.hops[l.lead_id]; return h ? 'About ' + kmText(h.km) + (h.from === 'you' ? ' from you' : ' from the stop before') : ''; };
/* where the driver is now: asked from the phone now and then; if it is refused the order starts from the last pickup */
function locate() {
  if (!navigator.geolocation || S.locBusy || !session) return;
  S.locBusy = true;
  navigator.geolocation.getCurrentPosition(p => {
    S.locBusy = false;
    const n = { lat: p.coords.latitude, lng: p.coords.longitude }, moved = !S.pos || km(S.pos, n) > 0.3;
    S.pos = n;
    const h = location.hash.slice(1);
    if (moved && S.leadSort === 'near' && (!VIEWS[h] || h === 'dashboard') && S.profile) render();
  }, () => { S.locBusy = false; }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
}
const rateName = id => (S.rates.find(r => r.item_id === id) || {}).item_name || 'Item';

async function refresh() {
  const uid = session.user_id;
  const [profile, leads, rates, cash, ledger, loads, totals, paid] = await Promise.all([
    rest(`profiles?select=full_name,role,territory,vehicle_no,franchise_id&id=eq.${uid}`),
    rpc('my_leads'),
    rest('current_rates?select=item_id,item_name,rate_per_kg&order=item_id'),
    rest(`driver_cash_in_hand?select=cash_in_hand&driver_id=eq.${uid}`),
    rest(`cash_ledger?select=id,entry_type,amount,bill_id,note,created_at&driver_id=eq.${uid}&order=created_at.asc,id.asc`),
    rest('loads?select=id,code,status,started_at,submitted_at,warehouse_kg&order=id.desc&limit=10'),
    rest('load_item_totals?select=load_id,item_name,total_kg,total_value'),
    rest('bill_totals?select=bill_id,bill_no,load_id,payment_method,total_kg,total_amount&status=eq.paid')
  ]);
  S.profile = profile[0] || null; S.leads = leads || []; S.rates = rates || [];
  S.cash = num((cash[0] || {}).cash_in_hand); S.ledger = ledger || []; S.loads = loads || [];
  S.loadTotals = totals || []; S.paidBills = paid || [];
  if (S.activeLead) {
    const l = leadById(S.activeLead);
    S.billItems = l && l.bill_id ? await rest(`bill_items?select=item_id,qty_kg,rate_per_kg,amount&bill_id=eq.${l.bill_id}`) : [];
    S.waOpenedAt = null;
    if (l && l.bill_id && l.bill_status === 'sent') {
      const b = await rest(`bills?select=whatsapp_opened_at&id=eq.${l.bill_id}`);
      S.waOpenedAt = (b[0] || {}).whatsapp_opened_at || null;
      await buildWhatsApp(l.bill_id, true); /* always rebuilt so a corrected phone number is used */
    }
  }
}

/* ---------- views ---------- */
/* ---------- small UI helpers (look and feel only) ---------- */
const greet = () => {
  const h = +new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }) % 24;
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};
const emptyState = (title, sub) => `<div class="empty"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13l3-8h12l3 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 13h5l1 3h6l1-3h5"/></svg><b>${title}</b><span>${sub}</span></div>`;
const skeleton = () => `<div class="sk" style="height:34px;width:55%"></div><div class="sk" style="height:150px"></div>
  <div class="kpis"><div class="sk" style="height:96px"></div><div class="sk" style="height:96px"></div><div class="sk" style="height:96px"></div><div class="sk" style="height:96px"></div></div>
  <div class="sk" style="height:220px"></div>`;
function animateCounts() {
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelectorAll('[data-count]').forEach(el => {
    const to = num(el.dataset.count); if (!to) return;
    const f = el.dataset.fmt === 'kg' ? n => kg(n) + ' kg' : rs, t0 = performance.now();
    const step = t => { const p = Math.min(1, (t - t0) / 750), e = 1 - Math.pow(1 - p, 3); el.textContent = f(to * e); if (p < 1) requestAnimationFrame(step); else el.textContent = f(to); };
    requestAnimationFrame(step);
  });
}
function shake() { const f = $('#login-form'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }

function stopLine(l, i) {
  if (S.leadSort === 'time' || S.leadTab !== 'open' || l.status === 'closed' || l.status === 'failed') return '';
  const t = hasPos(l) ? hopText(l) : 'No map location, so it is last';
  return `<span class="stopline">Stop ${i + 1}${t ? ' · ' + t : ''}</span>`;
}
function leadCard(l, i) {
  const done = l.status === 'closed', failed = l.status === 'failed', canFail = !done && !failed && (!l.bill_status || l.bill_status === 'draft');
  return `<article class="lead ${l.status === 'in_progress' ? 'live' : ''} ${failed ? 'bad' : ''}" style="--i:${i}">
    <div class="lead-top">
      <div class="lead-time"><b>${time(l.slot)}</b><small>${day(l.slot)}</small></div>
      <div class="lead-main"><span class="nm">${esc(l.customer_name)}</span><span class="sub">${esc(l.lead_code)}${l.area ? ' · ' + esc(l.area) : ''}</span>${l.address ? `<span class="addr">${esc(l.address)}</span>` : ''}</div>
      ${badge(l)}
    </div>
    ${stopLine(l, i)}
    ${l.items_said && !done && !failed ? `<div class="chips"><span class="chip">Said: ${esc(l.items_said)}</span></div>` : ''}
    ${failed ? `<div class="lead-fail"><b>${esc(l.fail_reason)}</b>${l.fail_note ? '<br>' + esc(l.fail_note) : ''}<br><span class="small">${day(l.failed_at)} ${time(l.failed_at)} · the supervisor will give it out again</span></div>`
      : done ? `<div class="lead-done"><span>${esc(l.bill_no || '')}</span><b>${rs(l.total_amount)}</b></div>`
      : `<div class="lead-act"><button class="btn" data-act="open-lead" data-id="${l.lead_id}">${l.status === 'in_progress' ? 'Continue pickup' : 'Start pickup'} →</button>${mapLink(l)}${callLink(l)}</div>`}
  </article>`;
}

function vDashboard() {
  const p = S.profile || {}, open = openLeads(), closed = closedLeads(), ol = openLoad();
  const next = open.find(l => l.status === 'in_progress') || open[0];
  const totals = ol ? S.loadTotals.filter(t => t.load_id === ol.id) : [];
  const totalKg = totals.reduce((a, t) => a + num(t.total_kg), 0);
  const maxKg = Math.max(1, ...totals.map(t => num(t.total_kg)));
  const bills = ol ? S.paidBills.filter(b => b.load_id === ol.id) : [];
  const upi = bills.filter(b => b.payment_method === 'upi').reduce((a, b) => a + num(b.total_amount), 0);
  const cash = bills.filter(b => b.payment_method === 'cash').reduce((a, b) => a + num(b.total_amount), 0);
  const failed = failedLeads(), rows = S.leadTab === 'open' ? open : S.leadTab === 'failed' ? failed : closed;
  const first = (p.full_name || '').split(' ')[0];
  return `
  <div class="head">
    <div><div class="eyebrow">${ol ? 'Load ' + esc(ol.code) : 'No load open yet'}</div>
      <h1>${greet()}, ${esc(first)}.</h1>
      <div class="muted">${open.length ? `${open.length} pickup${open.length > 1 ? 's' : ''} waiting for you today.` : 'No open pickups. New leads from HQ will appear here.'}</div></div>
  </div>
  ${next ? `<section class="next">
    <span class="tag">${next.status === 'in_progress' ? 'IN PROGRESS' : 'NEXT PICKUP'} · ${time(next.slot)}${S.leadSort !== 'time' && hopText(next) ? ' · ' + hopText(next).replace('About ', '~') : ''}</span>
    <h2>${esc(next.customer_name)}</h2>
    <span class="soft">${esc(next.address || '')}${next.area ? ', ' + esc(next.area) : ''}${next.items_said ? ' · Said: ' + esc(next.items_said) : ''}</span>
    <div class="next-act"><button class="btn" data-act="open-lead" data-id="${next.lead_id}">${next.status === 'in_progress' ? 'Continue' : 'Start'} pickup →</button>${mapLink(next)}${callLink(next)}</div>
  </section>` : ''}
  <div class="kpis">
    <a class="kpi dark" href="#cash"><span class="l">Cash in hand</span><span class="v" data-count="${S.cash}">${rs(S.cash)}</span><span class="s">From HQ float</span></a>
    <a class="kpi" href="#loads"><span class="l">Collected on this load</span><span class="v" data-count="${totalKg}" data-fmt="kg">${kg(totalKg)} kg</span><span class="s">${bills.length} pickup${bills.length === 1 ? '' : 's'} paid</span></a>
    <div class="kpi"><span class="l">Paid to customers</span><span class="v" data-count="${upi + cash}">${rs(upi + cash)}</span><span class="s">UPI ${rs(upi)} · Cash ${rs(cash)}</span></div>
    <div class="kpi"><span class="l">Leads</span><span class="v">${closed.length} / ${S.leads.length}</span><span class="s">closed · ${open.length} open</span></div>
  </div>
  <div class="cols">
    <section class="card grow">
      <div class="card-h"><h2>Leads from HQ</h2>
        <div class="tabs" role="tablist">
          <button class="tab ${S.leadTab === 'open' ? 'on' : ''}" role="tab" aria-selected="${S.leadTab === 'open'}" data-act="lead-tab" data-tab="open">Open (${open.length})</button>
          <button class="tab ${S.leadTab === 'closed' ? 'on' : ''}" role="tab" aria-selected="${S.leadTab === 'closed'}" data-act="lead-tab" data-tab="closed">Closed (${closed.length})</button>
          ${failed.length || S.leadTab === 'failed' ? `<button class="tab ${S.leadTab === 'failed' ? 'on' : ''}" role="tab" aria-selected="${S.leadTab === 'failed'}" data-act="lead-tab" data-tab="failed">Not completed (${failed.length})</button>` : ''}
        </div></div>
      ${S.leadTab === 'open' && open.length > 1 ? `<div class="sortbar"><span class="muted small">Order</span><div class="tabs">
        <button class="tab sm ${S.leadSort === 'near' ? 'on' : ''}" data-act="lead-sort" data-sort="near">Nearest first</button>
        <button class="tab sm ${S.leadSort === 'time' ? 'on' : ''}" data-act="lead-sort" data-sort="time">By time</button></div>
        ${S.leadSort === 'near' && !S.pos ? '<span class="muted small">Allow location to start from where you are.</span>' : ''}</div>` : ''}
      ${rows.length ? `<div class="leads">${rows.map((l, i) => leadCard(l, i)).join('')}</div>` : emptyState((S.leadTab === 'failed' ? 'No pickups marked not completed' : 'No ' + S.leadTab + ' leads'), S.leadTab === 'open' ? 'New leads from HQ will appear here.' : (S.leadTab === 'failed' ? 'Pickups you could not complete are listed here with the reason.' : 'Closed pickups will be listed here.'))}
    </section>
    <section class="card side" style="padding:18px;gap:12px">
      <div class="row-split" style="align-items:baseline"><h2>This load by item</h2><a href="#loads" class="b small">All loads</a></div>
      ${totals.length ? totals.sort((a, b) => num(b.total_kg) - num(a.total_kg)).map(t => `<div style="display:flex;flex-direction:column;gap:5px">
        <div class="row-split"><span class="b">${esc(t.item_name)}</span><span>${kg(t.total_kg)} kg</span></div>
        <div class="bar"><i style="width:${Math.max(2, num(t.total_kg) / maxKg * 100)}%"></i></div></div>`).join('')
        + `<div class="row-split total"><span>Total</span><span>${kg(totalKg)} kg</span></div>` : '<span class="muted">Nothing collected on this load yet.</span>'}
    </section>
  </div>`;
}
function badge(l) {
  if (l.status === 'failed') return '<span class="badge b-flag">Not completed</span>';
  if (l.status === 'closed') return `<span class="badge ${l.payment_method === 'cash' ? 'b-cash' : 'b-ok'}">Paid · ${l.payment_method === 'cash' ? 'Cash' : 'UPI'}</span>`;
  if (l.status === 'in_progress') return `<span class="badge b-prog">${({ draft: 'Weighing', sent: 'Bill sent', confirmed: 'Confirmed' })[l.bill_status] || 'In progress'}</span>`;
  return '<span class="badge b-sched">Scheduled</span>';
}

function vPickup() {
  const l = S.activeLead && leadById(S.activeLead);
  if (!l || l.status === 'failed') {
    const open = openLeads();
    return `<div><div class="eyebrow">Pickup</div><h1>Choose a lead.</h1><div class="muted">Only leads assigned to you by HQ are shown.</div></div>
      <div class="leads bare">${open.length ? open.map((o, i) => leadCard(o, i)).join('') : emptyState('No open leads', 'New leads from HQ will appear here.')}</div>`;
  }
  const st = l.status === 'closed' ? 'paid' : (l.bill_status || 'draft');
  const draft = st === 'draft';
  const qty = Object.fromEntries(S.billItems.map(b => [b.item_id, b]));
  const total = S.billItems.reduce((a, b) => a + num(b.amount), 0);
  const tkg = S.billItems.reduce((a, b) => a + num(b.qty_kg), 0);
  const idx = { draft: 0, sent: 2, confirmed: 3, paid: 4 }[st];
  const labels = ['Weigh items', 'Send bill', 'Customer agrees', 'Pay', 'Closed'];
  const wa = load('wa_' + l.bill_id);
  const pdf = l.bill_id ? load('pdfl_' + l.bill_id) : null;
  return `
  <div class="head">
    <div><button class="backbtn" data-act="back" aria-label="Back to all leads">‹ All leads</button>
      <div class="eyebrow">${esc(l.lead_code)} · assigned by HQ</div><h1>${esc(l.customer_name)}</h1>
      <div class="muted">${esc(l.address || '')}${l.area ? ', ' + esc(l.area) : ''}${l.items_said ? ' · Said: ' + esc(l.items_said) : ''}</div></div>
    <div class="head-act">${mapLink(l)}${callLink(l)}</div>
  </div>
  <ol class="steps" aria-label="Pickup progress">${labels.map((t, i) => {
    const done = i < idx || st === 'paid', cur = i === idx && st !== 'paid';
    return `<li class="${done ? 'done' : cur ? 'cur' : ''}" ${cur ? 'aria-current="step"' : ''}><small>${done ? '✓' : '0' + (i + 1)}</small><b>${t}</b></li>`; }).join('')}</ol>
  <div class="cols">
    <section class="card grow">
      <div class="card-h"><h2>Scrap items</h2><span class="muted small">${draft ? 'Enter kg for each item collected' : 'Bill locked'}</span></div>
      ${S.rates.map(r => { const b = qty[r.item_id]; return `<div class="item ${b ? 'on' : ''}">
        <div><span class="nm">${esc(r.item_name)}</span><span class="rt">₹${num(r.rate_per_kg)}/kg · HQ rate</span></div>
        <div class="qty"><input type="number" inputmode="decimal" min="0" step="0.1" placeholder="0.0" aria-label="${esc(r.item_name)} kg"
          value="${b ? num(b.qty_kg) : ''}" data-act="qty" data-item="${r.item_id}" ${draft ? '' : 'disabled'}>
          <span class="amt">${b ? rs(b.amount) : ''}</span></div></div>`; }).join('')}
    </section>
    <section class="side">
      <div class="card pad">
        <div class="row-split" style="align-items:baseline"><h2>Bill</h2><span class="muted small">${esc(l.bill_no || '')}</span></div>
        <div id="bill-lines" style="display:contents">${billLinesHtml(S.billItems.map(b => ({ name: rateName(b.item_id), kg: b.qty_kg, rate: b.rate_per_kg, amt: b.amount })))}</div>
        <div class="row-split total" style="align-items:baseline"><span id="bill-tkg">Total · ${kg(tkg)} kg</span>
          <span id="bill-total" style="font-family:var(--head);font-size:30px;letter-spacing:-.03em;color:var(--ox)">${rs(total)}</span></div>
      </div>
      ${st === 'draft' ? `<div class="card pad">
        <span class="muted">Check the weights. Once sent, the bill is locked and only HQ can change it.</span>
        <button class="btn block" data-act="send" ${S.billItems.length ? '' : 'disabled'}>Lock bill and send on WhatsApp</button>
        <button class="btn ghost block" data-act="fail-open" data-id="${l.lead_id}">Pickup could not complete</button></div>` : ''}
      ${st === 'sent' ? `<div class="card pad">
        <b>✓ Bill locked</b>
        ${S.waOpenedAt
          ? `<b style="color:var(--green)">✓ Sent on WhatsApp at ${time(S.waOpenedAt)}</b>
             ${wa ? `<a class="btn ghost block" href="${esc(wa)}" target="_blank" rel="noopener" data-act="share">Open WhatsApp again</a>` : ''}
             <span class="muted">When the customer has checked the bill and agrees to the weights and amount, tap below.</span>`
          : `<span class="muted">Step 1: send the bill to the customer on WhatsApp.</span>
             ${wa ? `<a class="btn green block" href="${esc(wa)}" target="_blank" rel="noopener" data-act="share">Open WhatsApp to send bill</a>` : '<span class="notice">Could not load the WhatsApp link. Refresh the page.</span>'}`}
        ${pdf ? `<div class="row-split" style="gap:8px"><a class="btn ghost" style="flex:1" href="${esc(pdf)}" target="_blank" rel="noopener">View PDF bill</a>
          <button class="btn ghost" style="flex:1" data-act="share-file">Share PDF file</button></div>` : ''}
        <button class="btn block" data-act="confirm" ${S.waOpenedAt ? '' : 'disabled'}>Customer agreed to the bill</button>
        ${S.waOpenedAt ? '' : '<span class="muted small">This unlocks after the bill is sent on WhatsApp.</span>'}</div>` : ''}
      ${st === 'confirmed' ? `<div class="card pad">
        <b style="color:var(--green)">✓ Customer agreed</b>
        <h3>Pay the customer</h3>
        <button class="opt ${S.method === 'upi' ? 'on' : ''}" data-act="method" data-m="upi">
          <b>UPI</b><span>Pay ${rs(total)} from the company UPI app${l.upi_masked ? ' to ' + esc(l.upi_masked) : ' (scan the customer\'s QR)'}, then enter the UTR number.</span></button>
        ${S.method === 'upi' ? `<div class="field"><label for="utr">UTR / transaction number</label><input id="utr" inputmode="numeric" autocomplete="off" placeholder="12-digit UTR"></div>` : ''}
        <button class="opt ${S.method === 'cash' ? 'on' : ''}" data-act="method" data-m="cash" ${total > S.cash ? 'disabled' : ''}>
          <b>Cash (only if UPI is not possible)</b><span>${total > S.cash ? 'Not enough cash in hand (' + rs(S.cash) + '). Use UPI.' : 'Cash in hand after payment: ' + rs(S.cash - total)}</span></button>
        <button class="btn block" data-act="pay" ${S.method ? '' : 'disabled'}>${S.method === 'cash' ? 'Record cash payment ' + rs(total) : S.method === 'upi' ? 'Record UPI payment ' + rs(total) : 'Choose UPI or cash'}</button></div>` : ''}
      ${st === 'paid' ? `<div class="closed-card">
        <svg class="check" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="27"/><path d="M18 31l8 8 16-17"/></svg>
        <span style="font-size:11px;letter-spacing:.15em;font-weight:700;color:#C9EBD2">LEAD CLOSED</span>
        <span style="font-family:var(--head);font-size:26px;font-weight:700;letter-spacing:-.03em">${rs(total)} paid by ${l.payment_method === 'cash' ? 'cash' : 'UPI'}</span>
        <span class="muted">${kg(tkg)} kg added to your load. Cash in hand: ${rs(S.cash)}.</span>
        ${pdf ? `<span class="muted">The customer's bill link now shows PAID.</span>
          <a class="btn ghost" href="${esc(pdf)}" target="_blank" rel="noopener" style="background:transparent;color:#fff;border-color:#fff">View PDF bill</a>` : ''}
        ${openLeads().length ? `<button class="btn ghost" data-act="open-lead" data-id="${openLeads()[0].lead_id}">Next lead · ${esc(openLeads()[0].customer_name)}</button>` : ''}
        <a class="btn ghost" href="#loads" style="background:transparent;color:#fff;border-color:#fff">View load</a></div>` : ''}
    </section>
  </div>
  ${st === 'draft' && total > 0 ? `<button class="totalpill" data-act="to-bill"><span>${kg(tkg)} kg</span><b>${rs(total)}</b><span>Review bill ↓</span></button>` : ''}`;
}

function vLoads() {
  if (!S.loads.length) return `<div><div class="eyebrow">Collection data</div><h1>Your loads.</h1></div><div class="card empty">No loads yet. A load starts with your first pickup.</div>`;
  const L = S.loads.find(x => x.id === S.loadTab) || S.loads[0];
  const totals = S.loadTotals.filter(t => t.load_id === L.id);
  const bills = S.paidBills.filter(b => b.load_id === L.id);
  const tkg = totals.reduce((a, t) => a + num(t.total_kg), 0), tval = totals.reduce((a, t) => a + num(t.total_value), 0);
  const cash = bills.filter(b => b.payment_method === 'cash').reduce((a, b) => a + num(b.total_amount), 0);
  let status = { open: ['On route', 'b-sched'], submitted: ['At warehouse · weighing pending', 'b-sched'], reconciled: ['✓ Reconciled', 'b-ok'], flagged: ['! Flagged for HQ review', 'b-flag'] }[L.status];
  const variance = L.warehouse_kg != null && tkg > 0 ? ((num(L.warehouse_kg) - tkg) / tkg * 100).toFixed(1) + '%' : '—';
  const stillOpen = openLeads().filter(l => l.status === 'in_progress').length;
  return `
  <div><div class="eyebrow">Collection data</div><h1>What each load carried.</h1>
    <div class="muted">Totals by item from paid bills. The warehouse checks them against its own weighing.</div></div>
  <div class="tabs" role="tablist" aria-label="Loads">${S.loads.map(x => `<button class="tab ${x.id === L.id ? 'on' : ''}" role="tab" aria-selected="${x.id === L.id}" data-act="load-tab" data-id="${x.id}" style="text-align:left">
    <b style="display:block">${esc(x.code)}</b><span class="small">${x.status === 'open' ? 'Today · open' : day(x.started_at)}</span></button>`).join('')}</div>
  <div class="cols">
    <section class="card grow">
      <div class="card-h"><h2>${esc(L.code)} by item</h2><span class="muted small">${bills.length} paid pickups</span></div>
      ${totals.length ? `<div class="scroll"><table style="min-width:420px">
        <thead><tr><th>ITEM</th><th class="r">KG</th><th class="r">VALUE</th><th style="width:30%">SHARE</th></tr></thead>
        <tbody>${totals.map(t => `<tr><td class="b">${esc(t.item_name)}</td><td class="r">${kg(t.total_kg)}</td><td class="r b">${rs(t.total_value)}</td>
          <td><div class="bar"><i style="width:${(num(t.total_kg) / tkg * 100).toFixed(1)}%"></i></div></td></tr>`).join('')}
          <tr style="border-top:2px solid var(--ink)"><td class="b">Total</td><td class="r b">${kg(tkg)}</td><td class="r b">${rs(tval)}</td>
          <td class="muted small">UPI ${rs(tval - cash)} · Cash ${rs(cash)}</td></tr></tbody></table></div>` : '<div class="empty">No paid pickups on this load yet.</div>'}
    </section>
    <section class="side">
      <div class="card pad">
        <h3>Warehouse check</h3>
        <div class="row-split"><span class="muted">Billed</span><b>${kg(tkg)} kg</b></div>
        <div class="row-split"><span class="muted">Weighed at warehouse</span><b>${L.warehouse_kg != null ? kg(L.warehouse_kg) + ' kg' : 'Not yet'}</b></div>
        <div class="row-split"><span class="muted">Variance</span><b>${variance}</b></div>
        <span class="badge ${status[1]}" style="padding:9px 12px;font-size:13px">${status[0]}</span>
      </div>
      ${L.status === 'open' ? `<button class="btn block" data-act="end-route" ${stillOpen ? 'disabled' : ''}>End route and go to warehouse</button>
        ${stillOpen ? `<span class="muted small">Finish the ${stillOpen} pickup${stillOpen > 1 ? 's' : ''} in progress first.</span>` : ''}` : ''}
    </section>
  </div>`;
}

function vCash() {
  let bal = 0;
  const rows = S.ledger.map(e => { bal += num(e.amount); return { ...e, bal }; }).reverse();
  const floatIn = S.ledger.filter(e => e.entry_type === 'float_issued').reduce((a, e) => a + num(e.amount), 0);
  const paidOut = -S.ledger.filter(e => e.entry_type === 'cash_payout').reduce((a, e) => a + num(e.amount), 0);
  const handed = -S.ledger.filter(e => e.entry_type === 'handover').reduce((a, e) => a + num(e.amount), 0);
  const label = { float_issued: 'Float from HQ', cash_payout: 'Cash paid to customer', handover: 'Handed over at warehouse' };
  return `
  <div><div class="eyebrow">Cash in hand</div><h1>Every rupee, accounted for.</h1>
    <div class="muted">Cash comes only from the HQ float. Every cash payment is tied to a bill.</div></div>
  <div class="cols" style="align-items:stretch">
    <section class="cash-hero" style="flex:1 1 300px"><span class="soft">Cash in hand now</span><span class="big" data-count="${S.cash}">${rs(S.cash)}</span>
      <span class="soft">Hand over the balance at the warehouse at the end of the day.</span></section>
    <section class="card grow pad" style="gap:0">
      <h2 style="margin-bottom:8px">How it adds up</h2>
      <div class="row-split" style="padding:11px 0;border-top:1px solid var(--paper)"><span>Float received</span><b>${rs(floatIn)}</b></div>
      <div class="row-split" style="padding:11px 0;border-top:1px solid var(--paper)"><span>Cash paid to customers</span><b>− ${rs(paidOut)}</b></div>
      <div class="row-split" style="padding:11px 0;border-top:1px solid var(--paper)"><span>Handed over</span><b>− ${rs(handed)}</b></div>
      <div class="row-split total" style="font-size:17px"><span>Cash in hand</span><span>${rs(S.cash)}</span></div>
    </section>
  </div>
  <section class="card"><div class="card-h"><h2>Cash movements</h2></div>
    ${rows.length ? `<div class="scroll"><table style="min-width:480px">
      <thead><tr><th>WHEN</th><th>ENTRY</th><th class="r">AMOUNT</th><th class="r">BALANCE</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td class="muted">${day(r.created_at)} ${time(r.created_at)}</td><td><span class="b">${label[r.entry_type] || esc(r.entry_type)}</span>${r.note ? '<br><span class="muted small">' + esc(r.note) + '</span>' : ''}</td>
        <td class="r b" style="color:${num(r.amount) > 0 ? 'var(--green)' : 'var(--ink)'}">${num(r.amount) > 0 ? '+ ' : '− '}${rs(Math.abs(num(r.amount)))}</td><td class="r">${rs(r.bal)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No cash movements yet.</div>'}
  </section>`;
}

/* ---------- render & routing ---------- */
const VIEWS = { dashboard: vDashboard, pickup: vPickup, loads: vLoads, cash: vCash };
let lastKey = null;
function render() {
  const v = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard';
  const f = document.activeElement, keep = f && f.dataset && f.dataset.act === 'qty' ? { item: f.dataset.item, value: f.value } : null;
  const key = v + ':' + (v === 'pickup' ? S.activeLead : ''), app = $('#app'), changed = key !== lastKey;
  if (!changed) app.classList.remove('enter');
  app.innerHTML = VIEWS[v]();
  if (changed) { lastKey = key; app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter'); animateCounts(); }
  if (keep) { const n = document.querySelector(`input[data-act="qty"][data-item="${keep.item}"]`); if (n && !n.disabled) { n.value = keep.value; n.focus(); } }
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.dataset.view === v));
  $('#nav-open').textContent = openLeads().length || '';
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

/* keep Load and Cash up to date: the warehouse weighs loads and counts cash while the driver is looking */
let bgBusy = false;
async function bgRefresh() {
  const v = location.hash.slice(1);
  if (bgBusy || !session || !S.profile || document.visibilityState !== 'visible' || (v !== 'loads' && v !== 'cash')) return;
  bgBusy = true;
  try { await refresh(); render(); } catch (e) { /* try again at the next tick */ }
  bgBusy = false;
}
setInterval(bgRefresh, 15000);
document.addEventListener('visibilitychange', bgRefresh);
window.addEventListener('hashchange', bgRefresh);

/* ---------- live bill: amounts update while typing; saves are queued, never dropped ---------- */
const billLinesHtml = rows => rows.length ? rows.map(r => '<div class="row-split" style="font-size:14px;border-top:1px solid var(--paper);padding-top:8px"><span>' + esc(r.name) + ' · ' + kg(r.kg) + ' kg × ₹' + num(r.rate) + '</span><span class="b">' + rs(r.amt) + '</span></div>').join('') : '<span class="muted">No items yet.</span>';
function liveBill() {
  const lines = document.getElementById('bill-lines'); if (!lines) return;
  const rows = [];
  document.querySelectorAll('input[data-act="qty"]').forEach(inp => {
    const r = S.rates.find(x => x.item_id === +inp.dataset.item), v = parseFloat(inp.value), ok = r && v > 0;
    const amt = ok ? Math.round(v * num(r.rate_per_kg) * 100) / 100 : 0, span = inp.parentElement.querySelector('.amt'), row = inp.closest('.item');
    if (span) span.textContent = ok ? rs(amt) : '';
    if (row) row.classList.toggle('on', !!ok);
    if (ok) rows.push({ name: r.item_name, kg: v, rate: r.rate_per_kg, amt });
  });
  lines.innerHTML = billLinesHtml(rows);
  document.getElementById('bill-tkg').textContent = 'Total · ' + kg(rows.reduce((a, r) => a + r.kg, 0)) + ' kg';
  document.getElementById('bill-total').textContent = rs(rows.reduce((a, r) => a + r.amt, 0));
  const send = document.querySelector('[data-act="send"]'); if (send) send.disabled = !rows.length;
}
let saveChain = Promise.resolve(), saving = 0;
function queueSave(billId, itemId, v) {
  saving++;
  saveChain = saveChain
    .then(() => rpc('set_bill_item', { p_bill_id: billId, p_item_id: itemId, p_qty_kg: v, p_photo_url: null, p_typed: true }))
    .catch(e => toast(e.message, true))
    .then(async () => { saving--; if (!saving) { try { await refresh(); render(); liveBill(); } catch (_) {} } });
}
async function act(fn, okMsg) {
  try { await saveChain; } catch (_) {} /* let any weight still being saved finish first */
  if (S.busy) return; S.busy = true; document.body.style.cursor = 'progress'; const bar = $('#topbar'); bar.classList.remove('on'); void bar.offsetWidth; bar.classList.add('on');
  try { const out = await fn(); await refresh(); render(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(out) : okMsg); return out; }
  catch (e) { toast(e.message, true); try { await refresh(); render(); } catch (_) {} }
  finally { S.busy = false; document.body.style.cursor = ''; $('#topbar').classList.remove('on'); }
}

/* ---------- actions ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled || b.tagName === 'INPUT') return;
  const a = b.dataset.act, l = S.activeLead && leadById(S.activeLead);
  if (a === 'logout') return logout();
  if (a === 'fail-open') { openFail(+b.dataset.id); return; }
  if (a === 'fail-close') { closeFail(); return; }
  if (a === 'fail-reason') { S.fail.reason = FAIL_REASONS[+b.dataset.i]; renderFail(); return; }
  if (a === 'fail-submit') { submitFail(); return; }
  if (a === 'to-bill') { const s = document.querySelector('#app .side'); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  if (a === 'lead-tab') { S.leadTab = b.dataset.tab; return render(); }
  if (a === 'lead-sort') { S.leadSort = b.dataset.sort === 'time' ? 'time' : 'near'; try { localStorage.setItem('scrappy_leadsort', S.leadSort); } catch (e) { /* the choice just is not remembered */ } return render(); }
  if (a === 'load-tab') { S.loadTab = +b.dataset.id; return render(); }
  if (a === 'back') { S.activeLead = null; return render(); }
  if (a === 'open-lead') {
    const id = +b.dataset.id; S.method = null;
    await act(async () => { await rpc('start_pickup', { p_lead_id: id }); S.activeLead = id; });
    if (location.hash !== '#pickup') location.hash = 'pickup';
    return;
  }
  if (a === 'send') {
    return act(async () => {
      await rpc('send_bill', { p_bill_id: l.bill_id });
      return buildWhatsApp(l.bill_id);
    }, pdfOk => pdfOk ? 'Bill locked and PDF ready. Now send it on WhatsApp.' : 'Bill locked. The PDF could not be made, so WhatsApp will send the text bill only.');
  }
  if (a === 'share') {
    /* the link itself opens WhatsApp; this records that it was opened */
    return act(() => rpc('mark_bill_shared', { p_bill_id: l.bill_id }));
  }
  if (a === 'share-file') {
    return act(async () => {
      const shared = await sharePdfFile(l.bill_id, l.bill_no);
      if (shared && l.bill_status === 'sent') await rpc('mark_bill_shared', { p_bill_id: l.bill_id });
    });
  }
  if (a === 'confirm') return act(() => rpc('confirm_bill', { p_bill_id: l.bill_id, p_proof_url: null }), 'Customer agreement recorded.');
  if (a === 'method') { S.method = b.dataset.m; render(); if (S.method === 'upi') $('#utr') && $('#utr').focus(); return; }
  if (a === 'pay') {
    const utr = S.method === 'upi' ? ($('#utr') ? $('#utr').value.trim() : '') : null;
    if (S.method === 'upi' && utr.length < 6) { toast('Enter the UTR number from the UPI app.', true); $('#utr') && $('#utr').focus(); return; }
    return act(async () => {
      await rpc('pay_bill', { p_bill_id: l.bill_id, p_method: S.method, p_upi_ref: utr });
      try { await makePdf(l.bill_id); } catch (e) { /* the bill is paid; the PDF can be refreshed later */ }
    }, 'Payment recorded. Lead closed.');
  }
  if (a === 'end-route') {
    return act(() => rpc('end_route'), code => `Route ended. Take load ${code} to the warehouse for weighing.`);
  }
});
document.addEventListener('change', e => {
  const t = e.target; if (t.dataset.act !== 'qty') return;
  const l = leadById(S.activeLead); if (!l) return;
  const v = parseFloat(t.value);
  if (t.value !== '' && (isNaN(v) || v < 0 || v > 5000)) { toast('Enter a weight between 0 and 5000 kg.', true); return; }
  queueSave(l.bill_id, +t.dataset.item, isNaN(v) ? 0 : v);
});
document.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.act === 'qty') liveBill(); });

/* ---------- pickup could not complete ---------- */
const FAIL_REASONS = ['Customer not at home', 'Customer cancelled', 'Phone not reachable', 'Wrong address or location',
  'No scrap, or too little', 'Customer did not agree to the rate', 'Vehicle or other problem on my side', 'Other'];
function openFail(id) {
  if (!leadById(id)) return;
  S.fail = { id, reason: null, note: '' };
  renderFail(); $('#sheet').classList.remove('hidden'); document.body.style.overflow = 'hidden';
}
function closeFail() { S.fail = null; const s = $('#sheet'); s.classList.add('hidden'); s.innerHTML = ''; document.body.style.overflow = ''; }
function failReady() { const f = S.fail; return !!(f && f.reason && (f.reason !== 'Other' || (f.note || '').trim())); }
function renderFail() {
  const f = S.fail, l = f && leadById(f.id), s = $('#sheet'); if (!l) return closeFail();
  if ($('#fail-note')) f.note = $('#fail-note').value;
  s.innerHTML = `<div class="back" data-act="fail-close"></div><div class="panel">
    <div class="row-split" style="align-items:flex-start"><div><div class="eyebrow">${esc(l.lead_code)}</div><h2 id="sheet-t">Pickup could not complete</h2><div class="muted small">${esc(l.customer_name)}${l.area ? ' · ' + esc(l.area) : ''}</div></div>
      <button class="backbtn" data-act="fail-close" aria-label="Close">✕</button></div>
    <div class="muted">Choose the reason. HQ and the warehouse will see it, and the supervisor will give the lead out again.${l.status === 'in_progress' ? ' The weights you entered for this pickup will be discarded.' : ''}</div>
    <div class="reasons">${FAIL_REASONS.map((r, i) => `<button class="opt ${f.reason === r ? 'on' : ''}" data-act="fail-reason" data-i="${i}"><b>${esc(r)}</b></button>`).join('')}</div>
    <div class="field"><label for="fail-note">NOTE ${f.reason === 'Other' ? '(required)' : '(optional)'}</label><textarea id="fail-note" rows="2" maxlength="300" placeholder="e.g. Rang the bell twice, phone switched off">${esc(f.note)}</textarea></div>
    <button class="btn block" data-act="fail-submit" id="fail-go" ${failReady() ? '' : 'disabled'}>Mark as not completed</button></div>`;
}
document.addEventListener('input', e => { if (e.target.id === 'fail-note' && S.fail) { S.fail.note = e.target.value; const g = $('#fail-go'); if (g) g.disabled = !failReady(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.fail) closeFail(); });
async function submitFail() {
  const f = S.fail; if (!failReady()) return;
  const note = ($('#fail-note').value || '').trim(), id = f.id, reason = f.reason;
  const ok = await act(async () => { await rpc('fail_pickup', { p_lead_id: id, p_reason: reason, p_note: note || null }); if (S.activeLead === id) S.activeLead = null; return true; },
    'Marked as not completed. HQ and the warehouse can see the reason.');
  if (ok) closeFail();
}

/* small touches: a light buzz on buttons (phones that support it), numbers selected on focus, show/hide password */
document.addEventListener('click', e => {
  if (e.target.closest('.btn,.opt,.tab,.maplink') && navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
  const pw = e.target.closest('[data-pw]');
  if (pw) { const i = $('#password'), show = i.type === 'password'; i.type = show ? 'text' : 'password'; pw.textContent = show ? 'Hide' : 'Show'; pw.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); }
});
document.addEventListener('focusin', e => { if (e.target.matches && e.target.matches('.qty input:not(:disabled)')) { try { e.target.select(); } catch (_) {} } });

/* ---------- login / logout ---------- */
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#email').value.trim(), pw = $('#password').value, err = $('#login-err'), btn = $('#login-btn');
  err.textContent = '';
  if (!email || !pw) { err.textContent = 'Enter your email and password.'; return; }
  btn.classList.add('busy'); btn.textContent = 'Logging in…';
  try { await authCall('password', { email, password: pw }); await start(); }
  catch (e2) { shake(); err.textContent = /invalid/i.test(e2.message) ? 'Wrong email or password.' : e2.message; }
  finally { btn.classList.remove('busy'); btn.textContent = 'Log in'; }
});
function logoutLocal(msg) {
  if (session) fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` } }).catch(() => {});
  session = null; store(SESSION_KEY, undefined); lastKey = null;
}
async function start() {
  $('#login').classList.add('hidden'); $('#shell').classList.remove('hidden');
  $('#app').innerHTML = skeleton();
  try {
    await refresh();
    if (!S.profile || S.profile.role !== 'driver') { logout('This login is not set up as a driver. Ask HQ.'); return; }
    $('#who-name').textContent = S.profile.full_name;
    try { const p = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); if (p.email) $('#who-email').textContent = p.email; } catch (e) {}
    $('#who-mobile').textContent = S.profile.full_name;
    try {
      const fr = S.profile.franchise_id ? (await rest('franchises?select=code,name&id=eq.' + S.profile.franchise_id))[0] : null;
      $('#fr-name').textContent = fr ? fr.name : 'Not assigned'; $('#fr-code').textContent = fr ? fr.code : '';
      $('#fr-code').style.display = fr ? '' : 'none';
      $('#fr-mobile').textContent = fr ? ' · ' + fr.name + ' (' + fr.code + ')' : '';
    } catch (e) { /* the franchise label is optional; the dashboard still works */ }
    $('#who-meta').textContent = [S.profile.territory, S.profile.vehicle_no].filter(Boolean).join(' · ');
    const inProg = S.leads.find(l => l.status === 'in_progress');
    if (inProg) { S.activeLead = inProg.lead_id; await refresh(); }
    render();
    locate();
  } catch (e) { $('#app').innerHTML = `<div class="card pad"><b>Could not load your data.</b><span class="muted">${esc(e.message)}</span><button class="btn" data-reload>Try again</button></div>`; }
}
/* one login per person: the newest login wins; an older device is signed out within about 20 seconds */
let sessChecking = false;
async function checkSession() {
  if (!session || sessChecking || document.visibilityState !== 'visible') return;
  sessChecking = true;
  try { const ok = await rpc('session_valid'); if (ok === false) logout('You were logged out because this account was opened on another device.'); }
  catch (e) { /* offline or a short error: try again next time */ }
  finally { sessChecking = false; }
}
setInterval(checkSession, 20000);
setInterval(locate, 120000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') locate(); });
document.addEventListener('visibilitychange', checkSession);
/* lets the phone install this page as an app (full screen, no address bar) */
if ('serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('../sw.js').catch(() => {}); });
function logout(msg) { logoutLocal(msg); fetch('/logout/', {method:'POST'}).catch(()=>{}).finally(()=>location.replace('/login/' + (typeof msg === 'string' && msg ? '?m=' + encodeURIComponent(msg) : ''))); }
session && session.access_token ? start() : logout();

document.addEventListener('click', event => {
  if (event.target.closest('[data-reload]')) location.reload();
});
