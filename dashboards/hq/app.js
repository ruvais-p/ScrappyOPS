/* =========================================================
   Scrappy HQ dashboard
   Plain HTTPS to Supabase. The publishable key is safe in a page.
   Every HQ action goes through a database function that checks the caller is HQ.
   ========================================================= */
const SUPABASE_URL = 'https://suluhhbomiuwwocrfpxg.supabase.co';
const SUPABASE_KEY = 'sb_publishable_45-7fJZdo_jovQfhN0dhtw_FNmo1Fw1';
const SUPER_ADMIN_MODE = location.pathname.startsWith('/super-admin/') || new URLSearchParams(location.search).get('mode') === 'superadmin';
const SESSION_KEY = SUPER_ADMIN_MODE ? 'scrappy_super_admin_session' : 'scrappy_hq_session';
const COLLECTOR_URL = location.origin + '/';
const WAREHOUSE_URL = location.origin + '/';
const XLSX_URL = '/vendor/xlsx.full.min.js'; // SheetJS 0.18.5, served from our own site because the CSP only allows scripts from 'self'

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
if (SUPER_ADMIN_MODE) { document.body.classList.add('super-admin-mode'); $('#login-title').textContent = 'Super Admin login'; }
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => Number(v || 0);
const kg = n => (Math.round(num(n) * 10) / 10).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const rs = n => (num(n) < 0 ? '−₹' : '₹') + Math.abs(Math.round(num(n))).toLocaleString('en-IN');
const IST = 'Asia/Kolkata';
const dayOf = t => t ? new Date(t).toLocaleDateString('en-CA', { timeZone: IST }) : '';
const todayIST = () => dayOf(Date.now());
const dlabel = d => d ? new Date(String(d).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short' }) : '';
const tlabel = t => t ? new Date(t).toLocaleTimeString('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit' }).toUpperCase() : '—';
const dtlabel = t => t ? dlabel(dayOf(t)) + ' ' + tlabel(t) : '—';
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const pct = n => (num(n) > 0 ? '+' : '') + num(n).toFixed(1) + '%';
function toast(m, bad) { const t = $('#toast'); t.innerHTML = '<span class="ic">' + (bad ? '!' : '✓') + '</span><span></span>'; t.lastChild.textContent = m; t.classList.toggle('bad', !!bad); t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), bad ? 5500 : 3200); }
function store(k, v) { try { v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
const selectOptions = (list, val) => list.map(o => `<option value="${esc(o[0])}" ${String(val) === String(o[0]) ? 'selected' : ''}>${esc(o[1])}</option>`).join('');
const val = id => ($(id) || {}).value || '';

/* ---------- Supabase connection ---------- */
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
  session = { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000, user_id: (data.user && data.user.id) || (session && session.user_id) };
  store(SESSION_KEY, session);
  rtToken();
  return session;
}
async function ensureFresh() {
  if (session && session.expires_at - Date.now() < 300000) {
    try { await authCall('refresh_token', { refresh_token: session.refresh_token }); }
    catch (e) { logout('You were logged out. This account may have been opened on another device, or the session expired.'); throw e; }
  }
}
async function api(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  await ensureFresh();
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session ? session.access_token : SUPABASE_KEY}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (res.status === 401 && retry && session) {
    try { await authCall('refresh_token', { refresh_token: session.refresh_token }); } catch (e) { logout('You were logged out. This account may have been opened on another device, or the session expired.'); throw e; }
    return api(path, { method, body, headers, retry: false });
  }
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) {}
  if (!res.ok) throw new Error((data && (data.message || data.msg)) || `Request failed (${res.status})`);
  return data;
}
const rest = q => api('/rest/v1/' + q);
const rpc = (fn, args = {}) => api('/rest/v1/rpc/' + fn, { method: 'POST', body: args });

/* creating logins and resetting passwords: done by a server-side function that checks the caller is HQ */
async function loginsApi(body) {
  await ensureFresh();
  const call = () => fetch(`${SUPABASE_URL}/functions/v1/hq-logins`, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  let res = await call();
  if (res.status === 401) { try { await authCall('refresh_token', { refresh_token: session.refresh_token }); res = await call(); } catch (e) {} }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Could not reach the login service. Try again.');
  return data;
}

/* PDF bill, made on the server from the database. HQ is allowed to open any bill. */
async function makePdf(billId) {
  await ensureFresh();
  const call = () => fetch(`${SUPABASE_URL}/functions/v1/bill-pdf`, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ bill_id: billId })
  });
  let res = await call();
  if (res.status === 401) { try { await authCall('refresh_token', { refresh_token: session.refresh_token }); res = await call(); } catch (e) {} }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) throw new Error(data.error || 'Could not make the PDF bill.');
  return data.url;
}

/* ---------- state ---------- */
const FAR_PAST = '2026-01-01';
const S = {
  profile: null, from: addDays(todayIST(), -6), to: todayIST(), preset: '7',
  ov: null, daily: [], isum: [], team: [], items: [], metric: 'kg',
  lf: { status: '', driver: '', q: '' }, leads: [], leadTab: 'list', leadAct: null, lsel: [], lfr: '', imports: [], upload: null,
  bf: { status: '', driver: '', q: '' }, bills: [], billSel: null, billItems: {},
  loads: [], loadFilter: 'attention', loadSel: null, loadDetail: {}, score: [],
  inventory: [], stock: [], reqs: [], rels: [], reqFilter: 'active', cancelReq: null,
  biStream: 'all', biFranchise: '', biData: null, biError: '', biInventoryFranchise: '', biInventoryProduct: '',
  routes: [], txns: [], cashSel: null, resolutions: [], disputes: [], fd: '', disputeAct: null,
  rates: [], ratehist: [], buy: [], taxItems: [], bl: null, editPerson: null, audit: [],
  feed: [], prevOv: null, wsOpen: false,
  allItems: [], addItem: false, removeItem: null, creds: null, resetAsk: null,
  fr: load('scrappy_hq_fr') || null, franchises: [], fran: [], frQ: '', frSort: 'attention', frStatus: 'active', frEdit: null, frAdd: false, personAdd: false
};
const itemName = id => (S.items.find(i => i.id === id) || S.allItems.find(i => i.id === id) || {}).name || '';
const personName = id => { const p = S.team.find(x => x.id === id); return p ? p.full_name : '—'; };
const drivers = () => S.team.filter(p => p.source !== 'kwd' && p.role === 'driver' && (!S.fr || p.franchise_id === S.fr));
const allDrivers = () => S.team.filter(p => p.role === 'driver');
const rangeArgs = () => ({ p_from: S.from, p_to: S.to, p_franchise: S.fr || null });
const frById = id => S.franchises.find(f => f.id === id);
const frCode = id => (frById(id) || {}).code || '';
const frName = id => (frById(id) || {}).name || '';
const scopeLabel = () => S.fr ? frName(S.fr) + ' (' + frCode(S.fr) + ')' : 'All franchises';
const frq = () => S.fr ? '&franchise_id=eq.' + S.fr : '';
const frTag = code => code ? `<span class="frcode">${esc(code)}</span>` : '';
const curView = () => S.profile && S.profile.role === 'super_admin' ? (VIEWS[location.hash.slice(1)] && (location.hash.slice(1).startsWith('sa-') || ['business', 'team'].includes(location.hash.slice(1))) ? location.hash.slice(1) : 'business') : (VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'overview');

/* ---------- data: the base is always loaded; each screen loads what it needs ---------- */
async function loadBase() {
  const [fr, team, items] = await Promise.all([rest('franchises?select=id,code,name,district,constituency,active&order=code'), rpc('hq_team', {}), rest('scrap_items?select=id,name,active&order=id')]);
  S.franchises = fr; S.team = team; S.allItems = items; S.items = items.filter(i => i.active);
  if (S.fr && !frById(S.fr)) { S.fr = null; store('scrappy_hq_fr', undefined); }
  S.ov = await rpc('hq_overview', rangeArgs());
}
const LOAD = {
  business: async () => {
    S.biError = '';
    const streams = S.biStream === 'all' ? ['scrap','digester'] : [S.biStream];
    const settled = await Promise.allSettled(streams.map(stream => rpc('super_admin_business_intelligence', {
      p_from: S.from, p_to: S.to, p_stream: stream,
      p_franchise: S.biStream === stream ? (S.biFranchise || null) : null,
    })));
    const data = { period: { from: S.from, to: S.to, timezone: 'Asia/Kolkata' }, stream: S.biStream,
      franchises: { scrap: [], digester: [] }, errors: {} };
    settled.forEach((out, i) => {
      const stream = streams[i];
      if (out.status === 'fulfilled') {
        data[stream] = out.value[stream]; data.franchises[stream] = out.value.franchises[stream] || [];
        if (stream === 'digester') data.expenses = out.value.expenses;
      } else data.errors[stream] = out.reason && out.reason.message ? out.reason.message : 'This report is temporarily unavailable.';
    });
    S.biData = data;
  },
  overview: async () => { [S.daily, S.isum, S.fran] = await Promise.all([rpc('hq_daily', rangeArgs()), rpc('hq_item_summary', rangeArgs()), S.fr ? Promise.resolve([]) : rpc('hq_franchises', { p_from: S.from, p_to: S.to })]); },
  franchises: async () => { S.fran = await rpc('hq_franchises', { p_from: S.from, p_to: S.to }); },
  billing: async () => {
    const B = bl();
    const [purchases, sales, pending, buyers, stock, items] = await Promise.all([
      rpc('bill_invoices', { p_kind: 'purchase', p_franchise: S.fr || null, p_limit: 300 }), rpc('bill_invoices', { p_kind: 'sale', p_limit: 300 }),
      rpc('bill_pending_invoices', { p_franchise: S.fr || null }), rpc('hq_buyers'), rpc('hq_stock_summary'), rpc('bill_items')]);
    B.inv = [...sales, ...purchases]; B.pending = pending; B.buyers = buyers; B.stock = stock; B.items = items;
  },
  leads: async () => {
    S.leads = await rpc('hq_leads', { ...rangeArgs(), p_status: S.lf.status || null, p_driver: S.lf.driver || null, p_search: S.lf.q || null, p_limit: 300, p_franchise: S.fr || null });
    if (S.leadTab === 'upload') S.imports = await rest('lead_import?select=id,customer_name,phone,driver_email,franchise_code,pickup_date,status,message,lead_code,imported_at&order=id.desc&limit=60');
  },
  pickups: async () => {
    S.bills = await rpc('hq_bills', { ...rangeArgs(), p_status: S.bf.status || null, p_driver: S.bf.driver || null, p_search: S.bf.q || null, p_limit: 300, p_franchise: S.fr || null });
  },
  loads: async () => { [S.loads, S.score] = await Promise.all([rpc('hq_loads', rangeArgs()), rpc('hq_driver_scorecard', rangeArgs())]); },
  inventory: async () => { S.inventory = await rpc('hq_inventory', { p_franchise: S.fr || null }); },
  stock: async () => {
    [S.stock, S.reqs, S.rels] = await Promise.all([rpc('wh_stock_report', rangeArgs()), rest('hq_requirement_progress?select=*&order=id.desc&limit=300' + frq()),
      rest('hq_releases?select=id,code,requirement_id,item_id,kg,vehicle_no,note,released_by,released_at,franchise_id&order=released_at.desc&limit=200' + frq())]);
  },
  cash: async () => {
    const lim = addDays(todayIST(), -180);
    [S.routes, S.txns, S.resolutions, S.disputes] = await Promise.all([rpc('wh_route_cash', { p_from: S.from < lim ? lim : S.from, p_to: S.to, p_driver: null, p_franchise: S.fr || null }),
      rpc('wh_transactions', { ...rangeArgs(), p_driver: S.fd || null, p_limit: 300 }), rest('settlement_resolutions?select=settlement_id,decision,note,resolved_by,resolved_at&order=id.desc&limit=500'),
      rpc('hq_open_disputes', { p_franchise: S.fr || null })]);
  },
  team: async () => { S.score = await rpc('hq_driver_scorecard', rangeArgs()); },
  rates: async () => { [S.rates, S.ratehist, S.buy, S.taxItems] = await Promise.all([rest('current_rates?select=item_id,item_name,rate_per_kg,effective_from&order=item_id'), rest('rates?select=id,item_id,rate_per_kg,effective_from,set_by&order=id.desc&limit=100'), rpc('hq_buy_rates'), rpc('bill_items')]); },
  activity: async () => {
    const q = 'hq_audit?select=id,at,by_id,action,ref,detail,franchise_id&order=id.desc&limit=200';
    if (!S.fr) { S.audit = await rest(q); return; }
    // Global HQ decisions (such as rates and material changes) have no franchise_id.
    // Include them alongside entries scoped to the selected franchise.
    const [scoped, global] = await Promise.all([rest(q + frq()), rest(q + '&franchise_id=is.null')]);
    S.audit = [...new Map([...scoped, ...global].map(a => [a.id, a])).values()]
      .sort((a, b) => b.id - a.id).slice(0, 200);
  }
};
async function refresh() {
  if (S.profile && S.profile.role === 'super_admin') {
    if (curView() === 'team') {
      const [fr, team] = await Promise.all([rest('franchises?select=id,code,name,district,constituency,active&order=code'), rpc('hq_team', {})]);
      S.franchises = fr; S.team = team; S.score = [];
    } else await LOAD.business();
  } else {
    await Promise.all([loadBase(), LOAD[curView()]()]);
    diffOv();
  }
}

/* ---------- live feed: what changed since the last refresh ---------- */
function diffOv() {
  const o = S.ov, p = S.prevOv; S.prevOv = o; if (!p) return;
  const ev = (c, t) => S.feed.unshift({ c, t, when: new Date().toLocaleTimeString('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit', second: '2-digit' }).toUpperCase() });
  if (o.paid_bills > p.paid_bills) ev('g', `${o.paid_bills - p.paid_bills} pickup${o.paid_bills - p.paid_bills > 1 ? 's' : ''} paid. Total now ${o.paid_bills}, ${kg(o.kg)} kg, ${rs(o.amount)}.`);
  if (o.loads_open > p.loads_open) ev('b', `A driver started a route. ${o.loads_open} on the road.`);
  if (o.loads_waiting > p.loads_waiting) ev('a', `A load reached the warehouse and is waiting for weighing.`);
  if (o.loads_flagged > p.loads_flagged) ev('a', `<b>A load was flagged</b> at weighing. It needs your decision.`);
  if (o.counts_unverified > p.counts_unverified) ev('b', `A cash count was saved and waits for a supervisor.`);
  if (o.disputes_open > p.disputes_open) ev('a', `<b>A cash count was disputed.</b> It needs your decision.`);
  if (o.leads_scheduled > p.leads_scheduled) ev('b', `${o.leads_scheduled - p.leads_scheduled} new lead${o.leads_scheduled - p.leads_scheduled > 1 ? 's' : ''} scheduled.`);
  S.feed = S.feed.slice(0, 15);
}
const feedHtml = () => S.feed.length ? S.feed.map(e => `<div class="ev"><span class="dot ${e.c}"></span><div>${e.t}<small>${esc(e.when)}</small></div></div>`).join('') : '<div class="empty">Waiting for activity…</div>';

/* ---------- shared bits ---------- */
function filterBar(extra = '', range = true) {
  const P = [['today', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['all', 'All']];
  return `<div class="filters">
    <span class="scope" title="Change this in the left panel">${esc(scopeLabel())}</span>
    ${range ? `<div class="f"><label for="from">FROM</label><input type="date" id="from" value="${S.from}" data-act="range"></div>
    <div class="f"><label for="to">TO</label><input type="date" id="to" value="${S.to}" data-act="range"></div>
    <div class="tabs">${P.map(p => `<button class="tab ${S.preset === p[0] ? 'on' : ''}" data-act="preset" data-p="${p[0]}">${p[1]}</button>`).join('')}</div>` : ''}
    ${extra}<span class="sp"></span>
    <span class="live ${S.wsOpen ? '' : 'off'}" title="${S.wsOpen ? 'Live: changes appear within a second' : 'Refreshes every 20 seconds'}"><i></i>${S.wsOpen ? 'LIVE' : 'AUTO-REFRESH'}</span>
  </div>`;
}
const driverSelect = (id, act, v, label = 'DRIVER') => `<div class="f"><label for="${id}">${label}</label><select id="${id}" data-act="${act}"><option value="">All drivers</option>${selectOptions(drivers().map(d => [d.id, d.full_name]), v)}</select></div>`;
const searchBox = (id, act, v) => `<div class="f"><label for="${id}">SEARCH</label><input id="${id}" data-act="${act}" value="${esc(v)}" placeholder="Name, phone, code, area" style="min-width:200px"></div>`;
const LST = { unassigned: ['Not assigned', 'b-cash'], failed: ['Not completed', 'b-flag'], scheduled: ['Scheduled', 'b-sched'], in_progress: ['In progress', 'b-cash'], closed: ['✓ Closed', 'b-ok'], cancelled: ['Cancelled', 'b-flag'] };
const BST = { draft: ['Draft', 'b-sched'], sent: ['Sent to customer', 'b-cash'], confirmed: ['Customer agreed', 'b-blue'], paid: ['✓ Paid', 'b-ok'] };
const LDST = { open: ['On route', 'b-sched'], submitted: ['Waiting for weighing', 'b-cash'], reconciled: ['✓ Reconciled', 'b-ok'], flagged: ['! Flagged', 'b-flag'] };
const SST = { on_route: ['On route', 'b-sched'], driver_out: ['Driver still out', 'b-sched'], with_last: ['Counted with last route', 'b-sched'], included: ['Included in last count', 'b-ok'], awaiting_count: ['Cash count pending', 'b-cash'], counted: ['Awaiting supervisor', 'b-blue'], verified: ['✓ Verified', 'b-ok'], disputed: ['! Disputed', 'b-flag'] };
const chip = (map, k) => `<span class="badge ${(map[k] || ['', 'b-sched'])[1]}">${esc((map[k] || [k])[0])}</span>`;
const kv = (a, b, st = '') => `<div class="row-kv" style="${st}"><span class="muted">${a}</span><b style="text-align:right">${b}</b></div>`;

/* ---------- overview ---------- */
function barChart(rows, metric) {
  if (!rows.length) return '<div class="empty">No data in this range.</div>';
  const W = 760, H = 190, pl = 8, pr = 8, pt = 14, pb = 26, n = rows.length, bw = Math.max(4, (W - pl - pr) / n - 4);
  const vals = rows.map(r => num(r[metric])), max = Math.max(1, ...vals);
  const bars = rows.map((r, i) => {
    const h = Math.max(vals[i] > 0 ? 2 : 0, (H - pt - pb) * vals[i] / max), x = pl + i * ((W - pl - pr) / n) + 2, y = H - pb - h;
    const label = metric === 'amount' ? rs(vals[i]) : metric === 'kg' ? kg(vals[i]) + ' kg' : vals[i] + ' pickups';
    return `<g><title>${esc(dlabel(r.day))}: ${esc(label)}</title><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="#8B1E24"/></g>`;
  }).join('');
  const step = Math.ceil(n / 8), ticks = rows.map((r, i) => i % step === 0 ? `<text x="${(pl + i * ((W - pl - pr) / n) + 2 + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(dlabel(r.day))}</text>` : '').join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily ${esc(metric)}"><line x1="${pl}" x2="${W - pr}" y1="${H - pb}" y2="${H - pb}" stroke="#D8D3CE"/><text x="${pl}" y="10">${esc(metric === 'amount' ? rs(max) : metric === 'kg' ? kg(max) + ' kg' : max)}</text>${bars}${ticks}</svg>`;
}
function vOverview() {
  const o = S.ov; if (!o) return '<div class="loading"><svg class="hop" viewBox="-4 -26 392 134" role="img" aria-label="Loading"><g class="h h0"><path d="M99.10 0.00L12.50 0.00A12.50 12.50 0 0 0 1.67 18.75L44.98 93.75A12.50 12.50 0 0 0 66.63 93.75L109.93 18.75A12.50 12.50 0 0 0 99.10 0.00Z"/></g><g transform="translate(141.6 0)"><g class="h h1"><circle cx="50" cy="50" r="50"/></g></g><g transform="translate(271.6 0)"><g class="h h2"><path d="M12.50 100.00L99.10 100.00A12.50 12.50 0 0 0 109.93 81.25L66.63 6.25A12.50 12.50 0 0 0 44.98 6.25L1.67 81.25A12.50 12.50 0 0 0 12.50 100.00Z"/></g></g></svg>Loading…</div>';
  const alerts = [
    [o.loads_flagged, 'Flagged loads need your decision', 'loads', 'flagged', true],
    [o.disputes_open, 'Disputed cash counts need a decision', 'cash', '', true],
    [o.counts_waiting, 'Drivers are back and the cash is not counted yet', 'cash', '', false],
    [o.counts_unverified, 'Cash counts wait for a supervisor', 'cash', '', false],
    [o.loads_waiting, 'Loads wait for weighing at the warehouse', 'loads', 'waiting', false],
    [o.leads_no_franchise, 'Leads wait for you to give them to a franchise', 'leads', 'no_franchise', true],
    [o.leads_unassigned, 'Leads wait for a supervisor to give them to a driver', 'leads', 'unassigned', false],
    [o.leads_failed, 'Pickups could not be completed in this period (reasons on the Leads page)', 'leads', 'failed', false],
    [o.leads_late, 'Scheduled pickups are more than 3 hours late', 'leads', 'late', true],
    [o.req_overdue, 'HQ requirements are overdue', 'stock', '', true]
  ].filter(a => num(a[0]) > 0);
  const variance = num(o.billed_kg_weighed) > 0 ? (num(o.weighed_kg) - num(o.billed_kg_weighed)) / num(o.billed_kg_weighed) * 100 : null;
  const maxKg = Math.max(1, ...S.isum.map(i => num(i.kg)));
  return `
  <div class="head"><div><div class="eyebrow">${esc(scopeLabel())} · ${dlabel(S.from)} – ${dlabel(S.to)}</div><h1>${S.fr ? esc(frName(S.fr)) + ', live.' : 'The whole business, live.'}</h1>
    <div class="muted">Leads, pickups, loads, stock and cash from every driver, the warehouse and the supervisor.</div></div></div>
  ${filterBar()}
  <div class="kpis">
    <div class="kpi dark"><span class="l">Paid out to customers</span><span class="v">${rs(o.amount)}</span><span class="s">${o.paid_bills} pickups · cash ${rs(o.cash_amount)} · UPI ${rs(o.upi_amount)}</span></div>
    <div class="kpi"><span class="l">Scrap bought</span><span class="v">${kg(o.kg)} kg</span><span class="s">${num(o.kg) > 0 ? 'Average ₹' + (num(o.amount) / num(o.kg)).toFixed(1) + ' per kg' : 'Paid bills in range'}</span></div>
    <button class="kpi" data-act="go" data-v="leads"><span class="l">Pickups today</span><span class="v">${o.leads_today}</span><span class="s">${o.leads_in_progress} in progress · ${o.leads_scheduled} scheduled in all</span></button>
    <div class="kpi"><span class="l">On the road now</span><span class="v">${o.loads_open}</span><span class="s">${o.loads_waiting} at warehouse waiting</span></div>
    <button class="kpi" data-act="go" data-v="stock"><span class="l">Stock in the yard</span><span class="v">${kg(o.stock_kg)} kg</span><span class="s">${rs(o.stock_value)} at HQ rates · HQ needs ${kg(o.req_remaining_kg)} kg</span></button>
    <button class="kpi" data-act="go" data-v="cash"><span class="l">Cash held by drivers</span><span class="v">${rs(o.cash_in_field)}</span><span class="s">Shortages in range: ${rs(o.shortage_total)}</span></button>
    ${!S.fr ? `<button class="kpi" data-act="go" data-v="franchises"><span class="l">Franchises</span><span class="v">${o.franchises_active}</span><span class="s">${o.drivers_active} active drivers</span></button>` : `<div class="kpi"><span class="l">Drivers</span><span class="v">${o.drivers_active}</span><span class="s">Active in this franchise</span></div>`}
  </div>
  ${!S.fr ? frAttentionCard() : ''}
  <div class="cols">
    <section class="card grow">
      <div class="card-h"><h2>Needs your attention</h2><span class="muted small">${alerts.length ? alerts.length + ' item' + (alerts.length > 1 ? 's' : '') : 'All clear'}</span></div>
      ${alerts.length ? alerts.map(a => `<div class="alert ${a[4] ? 'hot' : ''}"><span class="n">${a[0]}</span><span style="flex:1">${esc(a[1])}</span><button class="btn ghost sm" data-act="go" data-v="${a[2]}" data-f="${a[3]}">Open</button></div>`).join('') : '<div class="empty">Nothing is waiting for HQ.</div>'}
    </section>
    <section class="card side">
      <div class="card-h"><h2>Live updates</h2></div>
      <div class="feed">${feedHtml()}</div>
    </section>
  </div>
  <section class="card">
    <div class="card-h"><h2>Day by day</h2><div class="tabs">${[['kg', 'Kg bought'], ['amount', '₹ paid out'], ['pickups', 'Pickups']].map(m => `<button class="tab ${S.metric === m[0] ? 'on' : ''}" data-act="metric" data-m="${m[0]}">${m[1]}</button>`).join('')}</div></div>
    <div class="pad">${barChart(S.daily, S.metric)}</div>
  </section>
  <div class="cols">
    <section class="card grow"><div class="card-h"><h2>By material</h2><span class="muted small">Paid bills in range</span></div>
      <div class="scroll"><table style="min-width:520px"><thead><tr><th>MATERIAL</th><th class="r">KG</th><th class="r">PAID OUT</th><th class="r">AVG ₹/KG</th><th class="r">PICKUPS</th><th style="width:20%">SHARE</th></tr></thead>
      <tbody>${S.isum.map(i => `<tr><td class="b">${esc(i.item_name)}</td><td class="r">${kg(i.kg)}</td><td class="r">${rs(i.amount)}</td><td class="r">${num(i.avg_rate) ? '₹' + num(i.avg_rate).toFixed(1) : '—'}</td><td class="r">${i.pickups}</td><td><div class="bar"><i style="width:${Math.max(1, num(i.kg) / maxKg * 100).toFixed(1)}%"></i></div></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No data.</td></tr>'}</tbody></table></div></section>
    <section class="card side"><div class="card-h"><h2>Weighing check</h2></div>
      <div class="pad">${variance == null ? '<span class="muted">No loads weighed in this range.</span>' : `
        ${kv('Billed by drivers (weighed loads)', kg(o.billed_kg_weighed) + ' kg')}${kv('Weighed at the warehouse', kg(o.weighed_kg) + ' kg')}
        ${kv('Difference', `<span class="${Math.abs(variance) > 2 ? 'var-bad' : ''}" style="color:${Math.abs(variance) > 2 ? 'var(--ox)' : 'var(--green)'}">${pct(variance)}</span>`)}
        <span class="muted small">The warehouse allows ±2% per material. A steady gap in one direction is worth a look. See the driver table under Loads and weighing.</span>`}</div></section>
  </div>`;
}

/* reset a password: type the new one, or leave it empty and one is made */
const resetBox = id => `<div class="reset-panel"><input id="rp-pw" type="text" autocomplete="off" spellcheck="false" maxlength="72" placeholder="Type a new password (8+ characters)" aria-label="New password"><button class="btn sm" data-act="person-reset" data-id="${id}">Set password</button><button class="linkbtn" data-act="person-reset-cancel">Cancel</button><span class="muted small help">Leave blank to generate a secure password. All open sessions for this person will be signed out.</span></div>`;
/* ---------- logins just created: shown once, never stored ---------- */
const ROLE_LOGIN = { driver: 'Collector', warehouse: 'Warehouse manager', supervisor: 'Supervisor' };
const loginUrl = role => role === 'driver' ? COLLECTOR_URL : WAREHOUSE_URL;
function credsSheet() {
  const C = S.creds; if (!C) return '';
  const ok = C.rows.filter(r => r.ok), bad = C.rows.filter(r => !r.ok);
  return `<section class="card pad" id="cred" style="border:2px solid var(--green)">
    <div class="row-split" style="flex-wrap:wrap"><h2>${esc(C.title)}</h2><button class="linkbtn no-print" data-act="creds-close">Close</button></div>
    ${ok.length ? `<div class="notice"><b>Save these passwords now.</b> A password made for you is shown only once and is not stored anywhere. One you typed yourself is not shown again. If one is lost, use Reset password in Team.</div>
    <div class="scroll"><table style="min-width:640px"><thead><tr><th>ROLE</th><th>NAME</th><th>LOGIN (EMAIL)</th><th>PASSWORD</th><th>LOG IN AT</th></tr></thead>
    <tbody>${ok.map(r => `<tr><td class="b">${esc(ROLE_LOGIN[r.role] || r.role)}</td><td>${esc(r.full_name)}</td><td>${esc(r.email)}</td><td style="font-family:monospace;font-size:15px;font-weight:700">${r.password ? esc(r.password) : '<span class="muted" style="font-family:var(--body);font-weight:400">chosen by HQ</span>'}</td><td class="small">${esc(loginUrl(r.role))}</td></tr>`).join('')}</tbody></table></div>
    <div class="inl no-print"><button class="btn green sm" data-act="creds-copy">Copy all</button><button class="btn ghost sm" data-act="creds-print">Print</button><button class="btn ghost sm" data-act="creds-csv">Download CSV</button></div>` : ''}
    ${bad.map(r => `<div class="notice bad"><b>${esc(r.full_name || r.email || 'Person')}</b> (${esc(ROLE_LOGIN[r.role] || r.role)}): ${esc(r.error)}</div>`).join('')}
    ${bad.length ? '<span class="muted small no-print">Anyone who failed can be added again from Team, Add a person.</span>' : ''}
  </section>`;
}
const credsText = () => (S.creds ? S.creds.rows.filter(r => r.ok) : []).map(r => `${ROLE_LOGIN[r.role] || r.role}: ${r.full_name}\nLogin: ${r.email}\nPassword: ${r.password || '(chosen by HQ)'}\nLog in at: ${loginUrl(r.role)}`).join('\n\n');

/* ---------- franchises ---------- */
const quiet3 = f => f.active && num(f.drivers) > 0 && f.last_activity && (Date.now() - new Date(f.last_activity).getTime()) > 3 * 864e5;
const frScore = f => num(f.loads_flagged) * 3 + num(f.disputes_open) * 3 + num(f.leads_late) * 2 + num(f.counts_unverified) + (quiet3(f) ? 1 : 0);
const frReasons = f => [
  num(f.loads_flagged) ? [f.loads_flagged + ' flagged load' + (f.loads_flagged > 1 ? 's' : ''), 'b-flag'] : null,
  num(f.disputes_open) ? [f.disputes_open + ' cash dispute' + (f.disputes_open > 1 ? 's' : ''), 'b-flag'] : null,
  num(f.leads_late) ? [f.leads_late + ' late pickup' + (f.leads_late > 1 ? 's' : ''), 'b-cash'] : null,
  num(f.counts_unverified) ? [f.counts_unverified + ' count' + (f.counts_unverified > 1 ? 's' : '') + ' to verify', 'b-blue'] : null,
  quiet3(f) ? ['quiet for 3+ days', 'b-sched'] : null
].filter(Boolean);
function frAttentionCard() {
  const L = S.fran.filter(f => f.active && frScore(f) > 0).sort((a, b) => frScore(b) - frScore(a)).slice(0, 8);
  return `<section class="card"><div class="card-h"><h2>Franchises needing attention</h2><button class="linkbtn" data-act="go" data-v="franchises">See all franchises</button></div>
    ${L.length ? L.map(f => `<div class="alert"><span style="flex:1"><b>${esc(f.name)}</b>${frTag(f.code)}<br>${frReasons(f).map(r => `<span class="badge ${r[1]}" style="margin:3px 4px 0 0">${esc(r[0])}</span>`).join('')}</span><button class="btn ghost sm" data-act="fr-open" data-id="${f.franchise_id}">Open</button></div>`).join('') : '<div class="empty">No franchise needs attention.</div>'}</section>`;
}
function vFranchises() {
  const q = S.frQ.toLowerCase();
  let F = S.fran.filter(f => (S.frStatus === 'all' || (S.frStatus === 'active' ? f.active : !f.active)) && (!q || (f.code + ' ' + f.name + ' ' + (f.district || '') + ' ' + (f.constituency || '')).toLowerCase().includes(q)));
  const sorters = { attention: (a, b) => frScore(b) - frScore(a) || a.code.localeCompare(b.code), pickups: (a, b) => num(b.pickups) - num(a.pickups), kg: (a, b) => num(b.kg) - num(a.kg), amount: (a, b) => num(b.amount) - num(a.amount),
    stock: (a, b) => num(b.stock_kg) - num(a.stock_kg), cash: (a, b) => num(b.cash_in_hand) - num(a.cash_in_hand), quiet: (a, b) => (new Date(a.last_activity || 0)) - (new Date(b.last_activity || 0)), name: (a, b) => a.name.localeCompare(b.name) };
  F = F.slice().sort(sorters[S.frSort] || sorters.attention);
  const A = S.fran.filter(f => f.active), sum = k => A.reduce((a, f) => a + num(f[k]), 0);
  const E = S.frEdit && S.fran.find(f => f.franchise_id === S.frEdit);
  const extra = `<div class="f"><label for="frq">SEARCH</label><input id="frq" data-act="frsearch" value="${esc(S.frQ)}" placeholder="Name, code, district" style="min-width:190px"></div>
    <div class="f"><label for="frs">SORT BY</label><select id="frs" data-act="frsort">${selectOptions([['attention', 'Needs attention'], ['pickups', 'Pickups'], ['kg', 'Kg bought'], ['amount', '₹ paid out'], ['stock', 'Stock'], ['cash', 'Cash held'], ['quiet', 'Quietest first'], ['name', 'Name']], S.frSort)}</select></div>
    <div class="f"><label for="frst">SHOW</label><select id="frst" data-act="frstatus">${selectOptions([['active', 'Active'], ['off', 'Switched off'], ['all', 'All']], S.frStatus)}</select></div>`;
  return `
  ${credsSheet()}<div class="head"><div><div class="eyebrow">Franchises</div><h1>All franchises, side by side.</h1>
    <div class="muted">One line per franchise. Click a row to open that franchise in every screen.</div></div><button class="btn" data-act="fr-add-toggle">${S.frAdd ? 'Close' : 'Add a franchise'}</button></div>
  ${S.frAdd ? `<section class="card pad" style="border:2px solid var(--ox)"><h3>Add a franchise</h3><div class="inl">
    <div class="fld"><label for="fa-c">CODE</label><input id="fa-c" style="width:120px;text-transform:uppercase" placeholder="e.g. TKR"></div><div class="fld"><label for="fa-n">NAME</label><input id="fa-n" placeholder="e.g. Thrikkakara"></div>
    <div class="fld"><label for="fa-d">DISTRICT</label><input id="fa-d" placeholder="e.g. Ernakulam"></div><div class="fld"><label for="fa-k">ASSEMBLY CONSTITUENCY</label><input id="fa-k"></div></div>
    <span class="muted small">The code is 2 to 12 letters, numbers or dashes and appears next to every record of the franchise.</span>
    <h3 style="margin-top:6px">Logins for this franchise</h3>
    <span class="muted">Fill in the people you have now. Leave a block empty to add that person later from Team. A password is generated for each login and shown once after you save, or type your own (8 or more characters).</span>
    ${[['warehouse', 'Warehouse manager'], ['supervisor', 'Supervisor'], ['driver', 'Collector']].map(([role, label]) => `<div style="border:1px solid var(--line);padding:12px 14px;display:flex;flex-direction:column;gap:8px"><b>${label}</b><div class="inl"><div class="fld"><label for="fl-${role}-n">NAME</label><input id="fl-${role}-n"></div><div class="fld"><label for="fl-${role}-e">LOGIN EMAIL</label><input id="fl-${role}-e" type="email" style="min-width:230px"></div>${role === 'driver' ? '<div class="fld"><label for="fl-driver-v">VEHICLE NO.</label><input id="fl-driver-v" style="width:150px"></div>' : ''}<div class="fld"><label for="fl-${role}-p">PASSWORD (OPTIONAL)</label><input id="fl-${role}-p" type="password" autocomplete="new-password" placeholder="blank = generate" style="width:170px"></div></div></div>`).join('')}
    <div><button class="btn green" data-act="fr-add-ok">Create franchise and logins</button></div>
  </section>` : ''}
  ${filterBar(extra)}
  <div class="kpis">
    <div class="kpi dark"><span class="l">Active franchises</span><span class="v">${A.length}</span><span class="s">${sum('drivers')} drivers · ${sum('staff')} staff logins</span></div>
    <div class="kpi"><span class="l">Paid out in range</span><span class="v">${rs(sum('amount'))}</span><span class="s">${sum('pickups')} pickups · ${kg(sum('kg'))} kg</span></div>
    <div class="kpi"><span class="l">Stock in yards</span><span class="v">${kg(sum('stock_kg'))} kg</span><span class="s">All active franchises</span></div>
    <div class="kpi"><span class="l">Cash held by drivers</span><span class="v">${rs(sum('cash_in_hand'))}</span><span class="s">All active franchises</span></div>
    <div class="kpi"><span class="l">Needing a decision</span><span class="v" style="color:${sum('loads_flagged') + sum('disputes_open') ? 'var(--ox)' : 'inherit'}">${sum('loads_flagged') + sum('disputes_open')}</span><span class="s">${sum('loads_flagged')} flagged loads · ${sum('disputes_open')} disputes</span></div>
  </div>
  <section class="card"><div class="card-h"><h2>Franchises</h2><span class="muted small">${F.length} shown</span></div>
    <div class="scroll"><table style="min-width:1100px"><thead><tr><th>FRANCHISE</th><th>DISTRICT</th><th class="r">DRIVERS</th><th class="r">PICKUPS TODAY</th><th class="r">PICKUPS</th><th class="r">KG</th><th class="r">PAID OUT</th><th class="r">STOCK KG</th><th class="r">CASH HELD</th><th class="r">WEIGH DIFF</th><th>ATTENTION</th><th>LAST ACTIVITY</th><th></th></tr></thead>
    <tbody>${F.map(f => `<tr class="pickrow" data-act="fr-open" data-id="${f.franchise_id}" style="${f.active ? '' : 'opacity:.55'}"><td class="b">${esc(f.name)}${frTag(f.code)}${f.active ? '' : ' <span class="badge b-flag">off</span>'}</td><td>${esc(f.district || '—')}</td>
      <td class="r">${f.drivers}</td><td class="r">${f.leads_today}</td><td class="r">${f.pickups}</td><td class="r">${kg(f.kg)}</td><td class="r b">${rs(f.amount)}</td><td class="r">${kg(f.stock_kg)}</td><td class="r">${rs(f.cash_in_hand)}</td>
      <td class="r" style="color:${f.variance_pct != null && Math.abs(num(f.variance_pct)) > 2 ? 'var(--ox)' : 'inherit'};font-weight:700">${f.variance_pct == null ? '—' : pct(f.variance_pct)}</td>
      <td>${frReasons(f).map(r => `<span class="badge ${r[1]}" style="margin:2px 4px 2px 0">${esc(r[0])}</span>`).join('') || '<span class="badge b-ok">✓ clear</span>'}</td><td class="muted">${f.last_activity ? dtlabel(f.last_activity) : 'no activity yet'}</td>
      <td class="r"><button class="btn ghost sm" data-act="fr-edit" data-id="${f.franchise_id}">Edit</button></td></tr>`).join('') || '<tr><td colspan="13" class="empty">No franchises match.</td></tr>'}</tbody></table></div></section>
  ${E ? `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>Edit ${esc(E.name)}</h2><button class="linkbtn" data-act="fr-edit-close">Close</button></div>
    <div class="inl"><div class="fld"><label for="fe-c">CODE</label><input id="fe-c" value="${esc(E.code)}" style="width:120px;text-transform:uppercase"></div><div class="fld"><label for="fe-n">NAME</label><input id="fe-n" value="${esc(E.name)}"></div>
    <div class="fld"><label for="fe-d">DISTRICT</label><input id="fe-d" value="${esc(E.district || '')}"></div><div class="fld"><label for="fe-k">CONSTITUENCY</label><input id="fe-k" value="${esc(E.constituency || '')}"></div>
    <div class="fld"><label for="fe-a">STATUS</label><select id="fe-a"><option value="1" ${E.active ? 'selected' : ''}>Active</option><option value="0" ${E.active ? '' : 'selected'}>Switched off</option></select></div>
    <button class="btn green" data-act="fr-save" data-id="${E.franchise_id}">Save</button></div>
    <span class="muted small">A franchise can only be switched off when no driver is on the road and it has no open leads.</span></section>` : ''}`;
}

/* ---------- leads ---------- */
function vLeads() {
  const tabs = `<div class="tabs"><button class="tab ${S.leadTab === 'list' ? 'on' : ''}" data-act="leadtab" data-t="list">All leads</button><button class="tab ${S.leadTab === 'upload' ? 'on' : ''}" data-act="leadtab" data-t="upload">Upload from Excel</button></div>`;
  return `
  <div class="head"><div><div class="eyebrow">Leads</div><h1>Plan the day's pickups.</h1>
    <div class="muted">Upload leads from Excel, give them to franchises (one at a time or many together), and cancel any that have not started. Each franchise's supervisor then gives its leads to drivers.</div></div>${tabs}</div>
  ${S.leadTab === 'upload' ? vUpload() : vLeadList()}`;
}
function vLeadList() {
  const extra = `<div class="f"><label for="lst">STATUS</label><select id="lst" data-act="lstatus">${selectOptions([['', 'All'], ['no_franchise', 'Not given to a franchise'], ['unassigned', 'With a franchise, no driver'], ['scheduled', 'Scheduled'], ['in_progress', 'In progress'], ['closed', 'Closed'], ['failed', 'Not completed'], ['cancelled', 'Cancelled']], S.lf.status)}</select></div>
    ${driverSelect('ldr', 'ldriver', S.lf.driver)}${searchBox('lq', 'lsearch', S.lf.q)}`;
  const L = S.leads, cnt = s => L.filter(x => x.status === s).length;
  const noFr = L.filter(x => x.status === 'unassigned' && !x.franchise_code).length, waitSup = L.filter(x => x.status === 'unassigned' && x.franchise_code).length;
  const pick = L.filter(x => x.status === 'unassigned'), sel = S.lsel.filter(i => pick.some(x => x.lead_id === i));
  const giveBar = pick.length ? `<div class="inl" style="padding:12px 16px;border-bottom:1px solid var(--line)"><b>${sel.length} selected</b>
      <div class="fld"><label for="lfr">GIVE TO FRANCHISE</label><select id="lfr" data-act="lfrsel"><option value="">Choose a franchise</option>${(S.franchises || []).filter(f => f.active).map(f => `<option value="${f.id}" ${String(S.lfr) === String(f.id) ? 'selected' : ''}>${esc(f.code)} · ${esc(f.name)}</option>`).join('')}</select></div>
      <button class="btn green sm" data-act="lgive" ${sel.length && S.lfr ? '' : 'disabled'}>Give ${sel.length || ''} selected to franchise</button>
      <button class="linkbtn" data-act="lpick" data-w="nofr">Select all not given to a franchise</button><button class="linkbtn" data-act="lpick" data-w="none">Clear</button></div>` : '';
  return `${filterBar(extra)}
  <div class="kpis">
    <div class="kpi"><span class="l">Leads shown</span><span class="v">${L.length}</span><span class="s">By pickup date in range</span></div>
    <div class="kpi"><span class="l">To give to a franchise</span><span class="v" style="color:${noFr ? 'var(--ox)' : 'inherit'}">${noFr}</span><span class="s">Waiting for you</span></div>
    <div class="kpi"><span class="l">Waiting for a supervisor</span><span class="v">${waitSup}</span><span class="s">Franchise has them, no driver yet</span></div>
    <div class="kpi"><span class="l">Scheduled</span><span class="v">${cnt('scheduled')}</span><span class="s">Not started yet</span></div>
    <div class="kpi"><span class="l">Not completed</span><span class="v" style="color:${cnt('failed') ? 'var(--ox)' : 'inherit'}">${cnt('failed')}</span><span class="s">Driver gave a reason</span></div>
    <div class="kpi"><span class="l">In progress</span><span class="v">${cnt('in_progress')}</span><span class="s">Driver is with the customer</span></div>
    <div class="kpi"><span class="l">Closed</span><span class="v">${cnt('closed')}</span><span class="s">Paid and done</span></div>
  </div>
  <section class="card"><div class="card-h"><h2>Leads</h2><span class="muted small">Up to 300 shown. Narrow the dates or filters for more.</span></div>
    ${giveBar}
    <div class="scroll"><table style="min-width:980px"><thead><tr><th style="width:34px">${pick.length ? `<input type="checkbox" data-act="lall" aria-label="Select every lead that has no driver" ${sel.length && sel.length === pick.length ? 'checked' : ''}>` : ''}</th><th>LEAD</th>${!S.fr ? '<th>FRANCHISE</th>' : ''}<th>CUSTOMER</th><th>AREA</th><th>DRIVER</th><th>PICKUP</th><th>ITEMS SAID</th><th>STATUS</th><th>BILL</th><th></th></tr></thead>
    <tbody>${L.map(l => `<tr><td>${l.status === 'unassigned' ? `<input type="checkbox" data-act="lchk" data-id="${l.lead_id}" aria-label="Select ${esc(l.code)}" ${sel.includes(l.lead_id) ? 'checked' : ''}>` : ''}</td><td class="b">${esc(l.code)}</td>${!S.fr ? `<td>${l.franchise_code ? frTag(l.franchise_code) : '<span class="badge b-cash">Not given</span>'}</td>` : ''}<td>${esc(l.customer_name)}<br><span class="muted small">${esc(l.phone)}</span></td><td>${esc(l.area || '—')}</td><td>${l.driver_name ? esc(l.driver_name) : `<span class="muted">${l.franchise_code ? 'Supervisor will assign' : 'Not given to a franchise'}</span>`}</td>
      <td>${dlabel(dayOf(l.slot))}<br><span class="muted small">${tlabel(l.slot)}</span></td><td>${esc(l.items_said || '—')}</td><td>${chip(LST, l.status)}${l.status === 'failed' ? `<div class="small" style="color:var(--ox);margin-top:4px"><b>${esc(l.fail_reason)}</b>${l.fail_note ? '<br>' + esc(l.fail_note) : ''}<br><span class="muted">${dlabel(dayOf(l.failed_at))} ${tlabel(l.failed_at)}</span></div>` : ''}</td>
      <td>${l.bill_no ? esc(l.bill_no) + '<br><span class="muted small">' + esc((BST[l.bill_status] || [l.bill_status])[0]) + '</span>' : '—'}</td>
      <td class="r" style="white-space:nowrap">${['unassigned', 'scheduled', 'failed'].includes(l.status) ? `<button class="btn ghost sm" data-act="lead-cancel" data-id="${l.lead_id}">Cancel</button>` : ''}</td></tr>
      ${S.leadAct && S.leadAct.id === l.lead_id ? `<tr><td colspan="11" style="background:var(--pearl)">${leadActPanel(l)}</td></tr>` : ''}`).join('') || '<tr><td colspan="11" class="empty">No leads match.</td></tr>'}</tbody></table></div></section>`;
}
function leadActPanel(l) {
  return `<div class="inl"><div class="fld" style="flex:1 1 280px"><label for="cx-r">REASON FOR CANCELLING ${esc(l.code)} (REQUIRED)</label><input id="cx-r"></div>
    <button class="btn sm" data-act="lead-cancel-ok" data-id="${l.lead_id}">Cancel this lead</button><button class="linkbtn" data-act="lead-close">Keep it</button></div>`;
}
function vUpload() {
  const U = S.upload;
  return `
  <section class="card pad"><h3>Upload leads</h3>
    <span class="muted">Use the Scrappy lead template (the <b>Leads</b> sheet). Columns: customer_name, phone, address, area, upi_id, franchise_code, pickup_date, pickup_time, items, latitude, longitude. The <b>franchise_code</b> (for example KKD) is optional: with it the lead goes straight to that franchise's supervisor; without it the lead waits in the Leads list, where you select leads and give them to a franchise together. The supervisor then gives the leads to the franchise's drivers (a driver_email column in an older file is ignored). Latitude and longitude are optional (for example 10.0159 and 76.3419); when given, the collector gets an Open in Google Maps button on the lead. Dates as DD-MM-YYYY, today or later. A blank time means 9:00 AM. Excel (.xlsx) and CSV both work. One file can hold leads for many franchises.</span>
    <div class="dz"><input type="file" id="lf" accept=".xlsx,.xls,.csv" data-act="lfile" aria-label="Choose the leads file"><button class="linkbtn" data-act="template">Download a blank template (CSV)</button></div>
    ${U && U.error ? `<div class="notice bad">${esc(U.error)}</div>` : ''}
    ${U && U.rows ? uploadPreview(U) : ''}
  </section>
  ${U && U.result ? uploadResult(U.result) : ''}
  <section class="card"><div class="card-h"><h2>Recent uploads</h2><span class="muted small">Last 60 rows sent to the import inbox</span></div>
    <div class="scroll"><table style="min-width:640px"><thead><tr><th>WHEN</th><th>CUSTOMER</th><th>FRANCHISE</th><th>DATE</th><th>RESULT</th><th>LEAD</th><th>MESSAGE</th></tr></thead>
    <tbody>${S.imports.map(i => `<tr><td class="muted">${dtlabel(i.imported_at)}</td><td>${esc(i.customer_name)}</td><td>${i.franchise_code ? frTag(String(i.franchise_code).toUpperCase()) : '<span class="muted small">Not given yet</span>'}</td><td>${esc(i.pickup_date)}</td><td>${impChip(i.status)}</td><td class="b">${esc(i.lead_code || '')}</td><td class="muted">${esc(i.message || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Nothing uploaded yet.</td></tr>'}</tbody></table></div></section>`;
}
const impChip = s => `<span class="badge ${s === 'created' ? 'b-ok' : s === 'duplicate' ? 'b-cash' : s === 'error' ? 'b-flag' : 'b-sched'}">${esc(s)}</span>`;
function checkRow(r) {
  const w = [];
  if (!r.customer_name) w.push('name missing'); if (!r.address) w.push('address missing');
  if (String(r.phone).replace(/\D/g, '').length < 10) w.push('phone needs 10 digits');
  const fc = String(r.franchise_code || '').trim().toUpperCase();
  if (fc && !(S.franchises || []).some(f => String(f.code).toUpperCase() === fc)) w.push('no franchise with code ' + fc);
  if (!r.pickup_date) w.push('date missing');
  const la = String(r.latitude).trim(), lo = String(r.longitude).trim();
  if (la || lo) { if (!la || !lo) { if (!(la && /^-?\d+(\.\d+)?\s*[, ;]\s*-?\d+(\.\d+)?$/.test(la))) w.push('needs both latitude and longitude'); } else if (!(isFinite(la) && isFinite(lo))) w.push('location must be numbers'); else if (+la < 6 || +la > 38 || +lo < 67 || +lo > 98) w.push('location not in India (swapped?)'); }
  return w;
}
function uploadPreview(U) {
  const bad = U.rows.filter(r => checkRow(r).length).length;
  return `<div class="notice ${bad ? '' : 'info'}"><b>${U.rows.length} row${U.rows.length === 1 ? '' : 's'}</b> read from <b>${esc(U.name)}</b>${bad ? ` · ${bad} look wrong and will be rejected by the database (see below)` : ' · all look fine'}.</div>
    <div class="scroll"><table style="min-width:980px"><thead><tr><th>#</th><th>CUSTOMER</th><th>PHONE</th><th>AREA</th><th>FRANCHISE</th><th>DATE</th><th>TIME</th><th>ITEMS</th><th>MAP</th><th>CHECK</th></tr></thead>
    <tbody>${U.rows.slice(0, 100).map((r, i) => { const w = checkRow(r); return `<tr><td class="muted">${i + 1}</td><td>${esc(r.customer_name)}</td><td>${esc(r.phone)}</td><td>${esc(r.area)}</td><td>${String(r.franchise_code || '').trim() ? frTag(String(r.franchise_code).trim().toUpperCase()) : '<span class="muted">Give it later</span>'}</td><td>${esc(r.pickup_date)}</td><td>${esc(r.pickup_time)}</td><td>${esc(r.items)}</td><td>${r.latitude && r.longitude ? '✓' : ''}</td><td>${w.length ? '<span class="badge b-flag">' + esc(w.join(', ')) + '</span>' : '<span class="badge b-ok">ok</span>'}</td></tr>`; }).join('')}</tbody></table></div>
    ${U.rows.length > 100 ? `<span class="muted small">Showing the first 100 of ${U.rows.length}.</span>` : ''}
    <div class="inl"><button class="btn green" data-act="import" ${U.busy ? 'disabled' : ''}>Import ${U.rows.length} row${U.rows.length === 1 ? '' : 's'}</button><button class="linkbtn" data-act="upload-clear">Clear</button></div>`;
}
function uploadResult(R) {
  const c = s => R.filter(x => x.status === s).length;
  return `<section class="card"><div class="card-h"><h2>Import result</h2><span class="muted small">${c('created')} created · ${c('duplicate')} duplicate · ${c('error')} error</span>${c('error') ? '<button class="btn ghost sm" data-act="errors-csv">Download the rows with errors</button>' : ''}</div>
    <div class="scroll"><table style="min-width:640px"><thead><tr><th>CUSTOMER</th><th>RESULT</th><th>LEAD</th><th>MESSAGE</th></tr></thead>
    <tbody>${R.map(x => `<tr><td>${esc(x.customer_name)}</td><td>${impChip(x.status)}</td><td class="b">${esc(x.lead_code || '')}</td><td class="muted">${esc(x.message || '')}</td></tr>`).join('')}</tbody></table></div></section>`;
}
/* reading the file */
async function loadXlsx() {
  if (window.XLSX) return;
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = XLSX_URL; s.onload = res; s.onerror = () => rej(new Error('Could not load the spreadsheet reader. Check the internet connection and try again.')); document.head.appendChild(s); });
}
const COLS = ['customer_name', 'phone', 'address', 'area', 'upi_id', 'franchise_code', 'pickup_date', 'pickup_time', 'items', 'latitude', 'longitude'];
const pad2 = n => String(n).padStart(2, '0');
function cellText(v, col) {
  if (v == null) return '';
  if (v instanceof Date) {
    if (col === 'pickup_time') { const d = new Date(v.getTime() + 30000); const h = d.getHours(); return `${(h + 11) % 12 + 1}:${pad2(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`; }
    const d = new Date(v.getTime() + 60000); return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
  }
  if (typeof v === 'number') {
    if (col === 'pickup_date' && v > 20000) { const d = new Date(Math.round((v - 25569) * 86400000)); return `${pad2(d.getUTCDate())}-${pad2(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`; }
    if (col === 'pickup_time' && v >= 0 && v < 1) { const m = Math.round(v * 1440), h = Math.floor(m / 60) % 24; return `${(h + 11) % 12 + 1}:${pad2(m % 60)} ${h < 12 ? 'AM' : 'PM'}`; }
    return String(Math.round(v) === v ? v : v);
  }
  return String(v).trim();
}
async function readLeadFile(file) {
  await loadXlsx();
  let wb;
  if (/\.csv$/i.test(file.name)) wb = XLSX.read(await file.text(), { type: 'string', raw: true });
  else wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const sheet = wb.SheetNames.find(n => n.toLowerCase() === 'leads') || wb.SheetNames[0];
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { raw: true, defval: '' });
  const rows = raw.map(o => { const m = {}; Object.keys(o).forEach(k => { m[String(k).trim().toLowerCase().replace(/\s+/g, '_')] = o[k]; }); const r = {}; COLS.forEach(c => { r[c] = cellText(m[c], c); }); return r; })
    .filter(r => COLS.some(c => r[c] !== ''));
  if (!rows.length) throw new Error('No rows found. Check that the sheet is called Leads and row 1 has the template headings.');
  if (rows.length > 500) throw new Error('Please upload at most 500 rows at a time.');
  return { name: file.name, rows };
}
function downloadFile(name, text) {
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a');
  a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
const csvLine = a => a.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',');

/* ---------- pickups and bills ---------- */
function vPickups() {
  const extra = `<div class="f"><label for="bst">STATUS</label><select id="bst" data-act="bstatus">${selectOptions([['', 'All'], ['draft', 'Draft'], ['sent', 'Sent to customer'], ['confirmed', 'Customer agreed'], ['paid', 'Paid']], S.bf.status)}</select></div>
    ${driverSelect('bdr', 'bdriver', S.bf.driver)}${searchBox('bq', 'bsearch', S.bf.q)}`;
  const B = S.bills, paid = B.filter(b => b.status === 'paid');
  const sel = B.find(b => b.bill_id === S.billSel);
  return `
  <div><div class="eyebrow">Pickups and bills</div><h1>Every bill, searchable.</h1>
    <div class="muted">Customer, driver, items, payment proof and the PDF bill for every pickup.</div></div>
  ${filterBar(extra)}
  <div class="kpis">
    <div class="kpi"><span class="l">Bills shown</span><span class="v">${B.length}</span><span class="s">Created in range</span></div>
    <div class="kpi"><span class="l">Paid</span><span class="v">${paid.length}</span><span class="s">${kg(paid.reduce((a, b) => a + num(b.total_kg), 0))} kg · ${rs(paid.reduce((a, b) => a + num(b.total_amount), 0))}</span></div>
    <div class="kpi"><span class="l">Not finished</span><span class="v">${B.length - paid.length}</span><span class="s">Draft, sent or agreed</span></div>
  </div>
  <div class="cols">
    <section class="card grow"><div class="card-h"><h2>Bills</h2><span class="muted small">Click a row</span></div>
      <div class="scroll"><table style="min-width:760px"><thead><tr><th>BILL</th>${!S.fr ? '<th>FRANCHISE</th>' : ''}<th>CUSTOMER</th><th>DRIVER</th><th>LOAD</th><th class="r">KG</th><th class="r">AMOUNT</th><th>PAY</th><th>STATUS</th></tr></thead>
      <tbody>${B.map(b => `<tr class="pickrow ${b.bill_id === S.billSel ? 'on' : ''}" data-act="pick-bill" data-id="${b.bill_id}"><td class="b">${esc(b.bill_no)}<br><span class="muted small">${esc(b.lead_code)}</span></td>${!S.fr ? `<td>${frTag(b.franchise_code)}</td>` : ''}<td>${esc(b.customer_name)}<br><span class="muted small">${esc(b.area || '')}</span></td><td>${esc(b.driver_name)}</td><td>${esc(b.load_code)}</td>
        <td class="r">${kg(b.total_kg)}</td><td class="r b">${rs(b.total_amount)}</td><td>${b.payment_method ? (b.payment_method === 'cash' ? 'Cash' : 'UPI') : '—'}</td><td>${chip(BST, b.status)}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">No bills match.</td></tr>'}</tbody></table></div></section>
    <section class="side" style="flex:1 1 340px">${sel ? billDetail(sel) : '<div class="card empty">Choose a bill.</div>'}</section>
  </div>`;
}
function billDetail(b) {
  const items = S.billItems[b.bill_id];
  const hand = items ? items.filter(i => i.typed_by_hand).length : 0;
  return `<div class="card pad"><div class="row-split" style="flex-wrap:wrap"><div><h2>${esc(b.bill_no)}</h2><span class="muted small">${esc(b.lead_code)} · ${esc(b.load_code)}</span></div>${chip(BST, b.status)}</div>
    <div>${kv('Customer', esc(b.customer_name))}${kv('Phone', esc(b.phone))}${kv('Area', esc(b.area || '—'))}${kv('Driver', esc(b.driver_name))}</div>
    <div><h3 style="margin:6px 0">Items</h3>${items === undefined ? '<span class="muted">Loading…</span>' : items.length ? `<table><tbody>${items.map(i => `<tr><td style="padding-left:0">${esc(itemName(i.item_id))}${i.typed_by_hand ? ' <span class="badge b-cash" title="Typed by the driver, no scale photo">typed</span>' : ''}</td><td class="r">${kg(i.qty_kg)} kg</td><td class="r">₹${num(i.rate_per_kg)}/kg</td><td class="r b" style="padding-right:0">${rs(i.amount)}</td></tr>`).join('')}<tr><td class="b" style="padding-left:0;border-top:2px solid var(--ink)">Total</td><td class="r b" style="border-top:2px solid var(--ink)">${kg(b.total_kg)} kg</td><td style="border-top:2px solid var(--ink)"></td><td class="r b" style="padding-right:0;border-top:2px solid var(--ink)">${rs(b.total_amount)}</td></tr></tbody></table>${hand ? `<span class="muted small">${hand} of ${items.length} items were typed by hand.</span>` : ''}` : '<span class="muted">No items.</span>'}</div>
    <div><h3 style="margin:6px 0">Timeline</h3>${kv('Started', dtlabel(b.created_at))}${kv('Sent to customer', dtlabel(b.sent_at))}${kv('WhatsApp opened', dtlabel(b.whatsapp_opened_at))}${kv('Customer agreed', dtlabel(b.confirmed_at))}${kv('Paid', dtlabel(b.paid_at))}</div>
    ${b.payment_method ? `<div>${kv('Paid by', b.payment_method === 'cash' ? 'Cash' : 'UPI')}${b.upi_ref ? kv('UPI reference (UTR)', esc(b.upi_ref)) : ''}</div>` : ''}
    ${b.confirm_proof_url ? `<a class="btn ghost sm" href="${esc(b.confirm_proof_url)}" target="_blank" rel="noopener">Open the customer proof</a>` : ''}
    ${b.status !== 'draft' ? `<button class="btn green" data-act="pdf" data-id="${b.bill_id}">Open the PDF bill</button>` : ''}</div>`;
}

/* ---------- loads and weighing ---------- */
const ldAttention = l => l.status === 'flagged' || l.status === 'submitted';
function vLoads() {
  const flt = { attention: ['Needs attention', l => ldAttention(l)], flagged: ['Flagged', l => l.status === 'flagged'], waiting: ['Waiting for weighing', l => l.status === 'submitted'], all: ['All in range', () => true] };
  const key = flt[S.loadFilter] ? S.loadFilter : 'attention';
  const list = S.loads.filter(flt[key][1]);
  let L = S.loads.find(l => l.load_id === S.loadSel); if (!L || !list.includes(L)) L = list[0] || null; S.loadSel = L ? L.load_id : null;
  const extra = `<div class="f"><label for="ldf">SHOW</label><select id="ldf" data-act="loadfilter">${selectOptions(Object.keys(flt).map(k => [k, flt[k][0]]), key)}</select></div>`;
  return `
  <div><div class="eyebrow">Loads and weighing</div><h1>Billed against weighed.</h1>
    <div class="muted">What each driver billed, what the warehouse weighed, and your decision on every flagged load.</div></div>
  ${filterBar(extra)}
  <div class="cols">
    <section class="card side" style="flex:1 1 300px;max-width:400px"><div class="card-h"><h2>Loads</h2><span class="muted small">${list.length}</span></div>
      ${list.length ? list.map(l => `<button class="loadrow ${L && l.load_id === L.load_id ? 'on' : ''}" data-act="pick-load" data-id="${l.load_id}"><span style="display:flex;flex-direction:column"><b>${esc(l.code)}${!S.fr ? frTag(l.franchise_code) : ''}</b><span class="muted small">${dlabel(dayOf(l.started_at))} · ${esc(l.driver_name)} · ${l.pickups} pickups</span></span><span style="text-align:right">${chip(LDST, l.status)}<br><span class="muted small">${kg(l.billed_kg)} kg${l.variance_pct != null ? ' · ' + pct(l.variance_pct) : ''}</span></span></button>`).join('') : '<div class="empty">No loads match.</div>'}</section>
    <section class="grow" style="display:flex;flex-direction:column;gap:14px">${L ? loadDetail(L) : '<div class="card empty">Choose a load.</div>'}</section>
  </div>
  <section class="card"><div class="card-h"><h2>Driver comparison</h2><span class="muted small">Weighed loads in the date range</span></div>
    <div class="scroll"><table style="min-width:700px"><thead><tr><th>DRIVER</th><th class="r">PICKUPS</th><th class="r">KG BOUGHT</th><th class="r">BILLED (WEIGHED)</th><th class="r">WEIGHED</th><th class="r">DIFFERENCE</th><th class="r">LOADS OFF TOLERANCE</th></tr></thead>
    <tbody>${S.score.filter(s => s.active || num(s.pickups)).map(s => `<tr><td class="b">${esc(s.full_name)}</td><td class="r">${s.pickups}</td><td class="r">${kg(s.kg)}</td><td class="r">${kg(s.weighed_billed_kg)}</td><td class="r">${kg(s.weighed_kg)}</td><td class="r b" style="color:${s.variance_pct != null && Math.abs(num(s.variance_pct)) > 2 ? 'var(--ox)' : 'inherit'}">${s.variance_pct == null ? '—' : pct(s.variance_pct)}</td><td class="r ${num(s.loads_off_tolerance) ? 'var-bad' : ''}">${s.loads_off_tolerance}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No drivers.</td></tr>'}</tbody></table></div></section>`;
}
function loadDetail(L) {
  const D = S.loadDetail[L.load_id];
  const rows = D ? S.items.map(i => ({ i, b: num(((D.totals || {})[i.name] || {}).kg), w: (D.w || {})[i.id] })).filter(x => x.b > 0 || x.w) : [];
  return `<div class="card"><div class="card-h"><div><h2>${esc(L.code)} · ${esc(L.driver_name)}</h2><span class="muted small">${dlabel(dayOf(L.started_at))} · ${esc(L.vehicle_no || '')} · ${L.pickups} paid pickups · ${rs(L.billed_amount)}</span></div>${chip(LDST, L.status)}</div>
    ${!D ? '<div class="empty">Loading…</div>' : `<div class="scroll"><table style="min-width:560px"><thead><tr><th>MATERIAL</th><th class="r">BILLED KG</th><th class="r">WEIGHED KG</th><th class="r">DIFF KG</th><th class="r">DIFF %</th><th>CHECK</th></tr></thead>
    <tbody>${rows.map(x => { const w = x.w ? num(x.w.warehouse_kg) : null, d = w == null ? null : w - x.b, p = w != null && x.b > 0 ? d / x.b * 100 : null;
      return `<tr><td class="b">${esc(x.i.name)}</td><td class="r">${kg(x.b)}</td><td class="r">${w == null ? '—' : kg(w)}</td><td class="r">${d == null ? '—' : (d > 0 ? '+' : '') + kg(d)}</td><td class="r">${p == null ? '—' : pct(p)}</td><td>${x.w ? (x.w.within_tolerance ? '<span class="badge b-ok">✓ Within ±2%</span>' : '<span class="badge b-flag">! Outside ±2%</span>') : '<span class="muted small">Not weighed</span>'}</td></tr>`; }).join('') || '<tr><td colspan="6" class="empty">No items.</td></tr>'}</tbody></table></div>`}
  </div>
  ${L.status === 'flagged' ? `<div class="card pad" style="border:2px solid var(--ox)"><h3>Your decision on this flagged load</h3><span class="muted">Accept the difference, or send the load back so the warehouse weighs it again.</span>
    <textarea id="resnote" placeholder="Why? (required)"></textarea>
    <div class="row-split" style="flex-wrap:wrap"><button class="btn green" style="flex:1 1 200px" data-act="resolve" data-a="accept" data-id="${L.load_id}">Accept the difference</button><button class="btn ghost" style="flex:1 1 200px" data-act="resolve" data-a="reweigh" data-id="${L.load_id}">Send back to re-weigh</button></div></div>` : ''}
  ${D && D.note ? `<div class="notice"><b>Warehouse note:</b> ${esc(D.note)}</div>` : ''}
  ${L.resolution_note ? `<div class="notice info"><b>HQ decision:</b> ${esc(L.resolution_note)}</div>` : ''}
  <div class="card"><div class="card-h"><h3>Paid pickups on this load</h3></div>${D && D.pickups ? (D.pickups.length ? `<div class="scroll"><table style="min-width:480px"><thead><tr><th>BILL</th><th>LEAD</th><th>AREA</th><th>PAID</th><th class="r">KG</th><th class="r">AMOUNT</th><th>BY</th></tr></thead><tbody>${D.pickups.map(x => `<tr><td class="b">${esc(x.bill_no)}</td><td>${esc(x.lead_code)}</td><td>${esc(x.area || '—')}</td><td>${tlabel(x.paid_at)}</td><td class="r">${kg(x.total_kg)}</td><td class="r b">${rs(x.total_amount)}</td><td>${x.payment_method === 'cash' ? 'Cash' : 'UPI'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No paid pickups.</div>') : '<div class="empty">Loading…</div>'}</div>`;
}
async function loadLoadDetail(id) {
  try {
    const [totals, wts, pk, ld] = await Promise.all([rest(`load_item_totals?select=item_name,total_kg&load_id=eq.${id}`), rest(`load_weighings?select=item_id,warehouse_kg,billed_kg,within_tolerance&load_id=eq.${id}&superseded_at=is.null`),
      rpc('wh_pickups', { p_from: FAR_PAST, p_to: addDays(todayIST(), 1), p_load_id: id }), rest(`loads?select=weighing_note&id=eq.${id}`)]);
    const t = {}; totals.forEach(x => { t[x.item_name] = { kg: num(x.total_kg) }; });
    const w = {}; wts.forEach(x => { w[x.item_id] = x; });
    S.loadDetail[id] = { totals: t, w, pickups: pk, note: (ld[0] || {}).weighing_note };
  } catch (e) { S.loadDetail[id] = { totals: {}, w: {}, pickups: [], note: '' }; }
  if (curView() === 'loads' && S.loadSel === id) rerenderIfIdle();
}

/* ---------- stock and requests ---------- */
const RST = { completed: ['✓ Completed', 'b-ok'], partial: ['Partly released', 'b-cash'], open: ['Not started', 'b-sched'], cancelled: ['Cancelled', 'b-flag'] };
function vStock() {
  const R = S.stock, sum = f => R.reduce((a, r) => a + num(r[f]), 0), max = Math.max(1, ...R.map(r => num(r.closing_kg)));
  const live = S.reqs.filter(r => r.status === 'open' || r.status === 'partial');
  const rows = S.reqs.filter(r => S.reqFilter === 'active' ? (r.status === 'open' || r.status === 'partial') : S.reqFilter === 'all' ? true : r.status === S.reqFilter);
  const C = S.cancelReq && S.reqs.find(r => r.id === S.cancelReq);
  const extra = `<div class="f"><label for="rqf">REQUESTS</label><select id="rqf" data-act="reqfilter">${selectOptions([['active', 'Active'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['all', 'All']], S.reqFilter)}</select></div>`;
  return `
  <div><div class="eyebrow">Stock and requests</div><h1>What you hold, what you need.</h1>
    <div class="muted">HQ is the only buyer. Raise a request and the warehouse releases stock against it.</div></div>
  <section class="card pad"><h3>Raise a new requirement</h3><div class="inl">
    <div class="fld"><label for="rq-f">FRANCHISE</label><select id="rq-f">${S.fr ? '' : '<option value="">Choose…</option>'}${S.franchises.filter(f => f.active).map(f => `<option value="${f.id}" ${f.id === S.fr ? 'selected' : ''}>${esc(f.code)} · ${esc(f.name)}</option>`).join('')}</select></div>
    <div class="fld"><label for="rq-i">MATERIAL</label><select id="rq-i">${S.items.map(i => `<option value="${i.id}">${esc(i.name)}</option>`).join('')}</select></div>
    <div class="fld"><label for="rq-k">KG NEEDED</label><input id="rq-k" type="number" min="0" step="0.1" style="width:130px"></div>
    <div class="fld"><label for="rq-d">DUE DATE</label><input id="rq-d" type="date" value="${addDays(todayIST(), 7)}"></div>
    <div class="fld" style="flex:1 1 200px"><label for="rq-n">NOTE (OPTIONAL)</label><input id="rq-n"></div>
    <button class="btn" data-act="raise">Raise requirement</button></div></section>
  ${filterBar(extra)}
  <div class="kpis">
    <div class="kpi dark"><span class="l">Stock now</span><span class="v">${kg(sum('stock_now_kg'))} kg</span><span class="s">Closing on ${dlabel(S.to)}: ${kg(sum('closing_kg'))} kg</span></div>
    <div class="kpi"><span class="l">Stock value</span><span class="v">${rs(sum('closing_value'))}</span><span class="s">At HQ rates</span></div>
    <div class="kpi"><span class="l">Received in range</span><span class="v">${kg(sum('received_kg'))} kg</span><span class="s">Weighed at the warehouse</span></div>
    <div class="kpi"><span class="l">Released to HQ</span><span class="v">${kg(sum('released_kg'))} kg</span><span class="s">In range</span></div>
    <div class="kpi"><span class="l">HQ still needs</span><span class="v">${kg(live.reduce((a, r) => a + num(r.remaining_kg), 0))} kg</span><span class="s">${live.length} open · ${live.filter(r => r.is_overdue).length} overdue</span></div>
  </div>
  <section class="card"><div class="card-h"><h2>Stock by material</h2><button class="btn ghost sm" data-act="stock-csv">Download CSV</button></div>
    <div class="scroll"><table style="min-width:760px"><thead><tr><th>MATERIAL</th><th class="r">OPENING</th><th class="r">RECEIVED</th><th class="r">RELEASED</th><th class="r">CLOSING</th><th class="r">VALUE</th><th class="r">HQ NEEDS</th><th>COVER</th><th style="width:12%">SHARE</th></tr></thead>
    <tbody>${R.map(r => { const need = num(r.hq_open_need_kg), gap = need - num(r.stock_now_kg);
      return `<tr><td class="b">${esc(r.item_name)}</td><td class="r muted">${kg(r.opening_kg)}</td><td class="r">${kg(r.received_kg)}</td><td class="r">${num(r.released_kg) ? '− ' + kg(r.released_kg) : '—'}</td><td class="r b">${kg(r.closing_kg)}</td><td class="r">${rs(r.closing_value)}</td><td class="r">${need ? kg(need) : '—'}</td><td>${need ? (gap > 0 ? `<span class="badge b-flag">Short ${kg(gap)}</span>` : '<span class="badge b-ok">✓ In stock</span>') : '<span class="muted small">No request</span>'}</td><td><div class="bar"><i style="width:${Math.max(2, Math.max(0, num(r.closing_kg)) / max * 100).toFixed(1)}%"></i></div></td></tr>`; }).join('')}</tbody></table></div></section>
  <section class="card"><div class="card-h"><h2>Requirements</h2></div>
    <div class="scroll"><table style="min-width:860px"><thead><tr><th>REQUEST</th><th>RAISED</th><th>DUE</th><th>MATERIAL</th><th class="r">REQUIRED</th><th class="r">RELEASED</th><th class="r">LEFT</th><th style="width:14%">PROGRESS</th><th>STATUS</th><th></th></tr></thead>
    <tbody>${rows.map(r => `<tr><td class="b">${esc(r.code)}${!S.fr ? frTag(frCode(r.franchise_id)) : ''}${r.note ? `<br><span class="muted small">${esc(r.note)}</span>` : ''}</td><td>${dlabel(r.raised_on)}</td><td ${r.is_overdue ? 'style="color:var(--ox);font-weight:700"' : ''}>${r.due_date ? dlabel(r.due_date) : '—'}${r.is_overdue ? ' · overdue' : ''}</td><td class="b">${esc(r.item_name)}</td>
      <td class="r">${kg(r.required_kg)}</td><td class="r">${kg(r.released_kg)}</td><td class="r b">${kg(r.remaining_kg)}</td><td><div class="bar"><i style="width:${Math.max(2, Math.min(100, num(r.released_kg) / num(r.required_kg) * 100)).toFixed(0)}%;${r.status === 'completed' ? 'background:#4F7F3B' : ''}"></i></div></td><td>${chip(RST, r.status)}</td>
      <td class="r">${r.status === 'open' || r.status === 'partial' ? `<button class="btn ghost sm" data-act="req-cancel" data-id="${r.id}">Cancel</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="10" class="empty">No requirements here.</td></tr>'}</tbody></table></div></section>
  ${C ? `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>Cancel ${esc(C.code)} · ${esc(C.item_name)}</h2><button class="linkbtn" data-act="req-cancel-close">Keep it</button></div>
    <div class="fld"><label for="cnote">REASON (REQUIRED)</label><input id="cnote"></div><button class="btn" data-act="req-cancel-ok" data-id="${C.id}">Cancel this requirement</button></section>` : ''}
  <section class="card"><div class="card-h"><h2>Released to HQ</h2><span class="muted small">Latest 200</span></div>
    ${S.rels.length ? `<div class="scroll"><table style="min-width:560px"><thead><tr><th>RELEASE</th><th>DATE</th><th>FOR</th><th>MATERIAL</th><th class="r">KG</th><th>VEHICLE</th><th>RELEASED BY</th></tr></thead><tbody>${S.rels.map(x => `<tr><td class="b">${esc(x.code)}</td><td>${dlabel(dayOf(x.released_at))}</td><td>${esc((S.reqs.find(r => r.id === x.requirement_id) || {}).code || '—')}</td><td>${esc(itemName(x.item_id))}</td><td class="r b">${kg(x.kg)}</td><td>${esc(x.vehicle_no)}</td><td>${esc(personName(x.released_by))}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nothing released yet.</div>'}</section>`;
}

/* ---------- inventory ---------- */
function vInventory() {
  const R = S.inventory;
  const yards = new Map();
  const materials = new Map();
  for (const r of R) {
    const kgNow = num(r.stock_now_kg), value = kgNow * num(r.rate_per_kg);
    let y = yards.get(r.franchise_id);
    if (!y) {
      y = { code: r.franchise_code, name: r.franchise_name, warehouses: r.warehouse_names, kg: 0, value: 0, rows: [] };
      yards.set(r.franchise_id, y);
    }
    y.kg += kgNow; y.value += value; y.rows.push(r);
    let m = materials.get(r.item_id);
    if (!m) { m = { name: r.item_name, kg: 0, value: 0 }; materials.set(r.item_id, m); }
    m.kg += kgNow; m.value += value;
  }
  const totalKg = [...yards.values()].reduce((a, y) => a + y.kg, 0);
  const totalValue = [...yards.values()].reduce((a, y) => a + y.value, 0);
  return `
  <div class="head"><div><div class="eyebrow">Inventory</div><h1>Stock across the network</h1>
    <div class="muted">Current weighed stock, less releases to HQ. Values use the current material rates.</div></div></div>
  <div class="kpis">
    <div class="kpi dark"><span class="l">Total inventory</span><span class="v">${kg(totalKg)} kg</span><span class="s">${yards.size} franchise warehouse${yards.size === 1 ? '' : 's'}</span></div>
    <div class="kpi"><span class="l">Estimated value</span><span class="v">${rs(totalValue)}</span><span class="s">At current rates</span></div>
    <div class="kpi"><span class="l">Materials tracked</span><span class="v">${materials.size}</span><span class="s">Across selected scope</span></div>
  </div>
  <section class="card"><div class="card-h"><h2>Inventory by franchise / warehouse</h2><span class="muted small">Select a franchise above to narrow the list</span></div>
    <div class="scroll"><table style="min-width:680px"><thead><tr><th>FRANCHISE / WAREHOUSE</th><th>WAREHOUSE STAFF</th><th class="r">STOCK</th><th class="r">EST. VALUE</th><th>DETAIL</th></tr></thead>
      <tbody>${[...yards.values()].map(y => `<tr><td class="b">${esc(y.code)} · ${esc(y.name)}</td><td>${y.warehouses ? esc(y.warehouses) : '<span class="muted">Not assigned</span>'}</td><td class="r b">${kg(y.kg)} kg</td><td class="r">${rs(y.value)}</td><td><details><summary class="linkbtn">Materials</summary><div class="scroll" style="margin-top:8px"><table style="min-width:360px"><thead><tr><th>MATERIAL</th><th class="r">KG</th><th class="r">VALUE</th></tr></thead><tbody>${y.rows.map(m => `<tr><td>${esc(m.item_name)}</td><td class="r">${kg(m.stock_now_kg)}</td><td class="r">${rs(num(m.stock_now_kg) * num(m.rate_per_kg))}</td></tr>`).join('')}</tbody></table></div></details></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No franchise inventory found.</td></tr>'}</tbody></table></div></section>
  <section class="card"><div class="card-h"><h2>Total by material</h2><span class="muted small">All warehouses in the selected scope</span></div>
    <div class="scroll"><table style="min-width:420px"><thead><tr><th>MATERIAL</th><th class="r">TOTAL STOCK</th><th class="r">EST. VALUE</th></tr></thead><tbody>${[...materials.values()].sort((a, b) => a.name.localeCompare(b.name)).map(m => `<tr><td class="b">${esc(m.name)}</td><td class="r">${kg(m.kg)} kg</td><td class="r">${rs(m.value)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No inventory found.</td></tr>'}</tbody></table></div></section>`;
}

/* ---------- cash ---------- */
function vCash() {
  const o = S.ov, RR = S.routes.filter(r => (r.route_date >= S.from && r.route_date <= S.to) && (!S.fd || r.driver_id === S.fd));
  const disputes = S.disputes;
  const sel = S.routes.find(r => r.load_id === S.cashSel) || RR.find(r => r.route_status === 'counted') || RR[0];
  if (sel) S.cashSel = sel.load_id;
  const drvs = drivers().filter(d => d.active);
  const T = S.txns;
  return `
  <div class="head"><div><div class="eyebrow">Cash</div><h1>Every rupee, accounted for.</h1>
    <div class="muted">Float, payouts, cash counts and their verification. Cash is counted once per driver, when the driver is back.</div></div>
    <div class="inl"><div class="fld"><label for="fl-d">ISSUE FLOAT TO</label><select id="fl-d">${drvs.map(d => `<option value="${d.id}">${esc(d.full_name)}${!S.fr ? ' (' + esc(d.franchise_code || '') + ')' : ''}</option>`).join('')}</select></div>
      <div class="fld"><label for="fl-a">AMOUNT ₹</label><input id="fl-a" type="number" min="1" step="100" value="5000" style="width:120px"></div>
      <button class="btn" data-act="issue-float">Issue float</button></div></div>
  ${filterBar(driverSelect('fd', 'fdriver', S.fd))}
  <div class="kpis">
    <div class="kpi dark"><span class="l">Cash held by drivers</span><span class="v">${rs(o.cash_in_field)}</span><span class="s">Right now, across all drivers</span></div>
    <div class="kpi"><span class="l">Counts to do</span><span class="v">${o.counts_waiting}</span><span class="s">Driver back, cash not counted</span></div>
    <div class="kpi"><span class="l">Waiting for a supervisor</span><span class="v">${o.counts_unverified}</span><span class="s">Counted, not verified</span></div>
    <div class="kpi"><span class="l">Disputes to decide</span><span class="v" style="color:${o.disputes_open ? 'var(--ox)' : 'inherit'}">${o.disputes_open}</span><span class="s">Supervisor disputed the count</span></div>
    <div class="kpi"><span class="l">Shortages in range</span><span class="v" style="color:${num(o.shortage_total) ? 'var(--ox)' : 'inherit'}">${rs(o.shortage_total)}</span><span class="s">Counted less than expected</span></div>
  </div>
  <div style="display:flex;gap:12px;flex-wrap:wrap">${drivers().filter(d => d.active || num(d.cash_in_hand)).map(d => `<div class="mini"><b>${esc(d.full_name)}${!S.fr ? frTag(d.franchise_code) : ''}</b><span class="muted small">Cash in hand now</span><b class="v">${rs(d.cash_in_hand)}</b></div>`).join('')}</div>
  ${disputes.length ? `<section class="card" style="border:2px solid var(--ox)"><div class="card-h"><h2>Disputed counts: your decision</h2><span class="muted small">${disputes.length}</span></div>
    ${disputes.map(r => `<div class="pad" style="border-bottom:1px solid var(--paper)"><div class="row-split" style="flex-wrap:wrap"><span><b>${esc(r.driver_name)}</b>${!S.fr ? frTag(r.franchise_code) : ''} · ${esc(r.load_code)} · expected ${rs(r.expected_cash)}, counted ${rs(r.counted_cash)} (<b style="color:var(--ox)">${rs(r.difference)}</b>)</span><button class="btn ghost sm" data-act="dispute-open" data-id="${r.settlement_id}">Decide</button></div>
      <span class="muted small">Counted by ${esc(r.counted_by_name)} · disputed by ${esc(r.verified_by_name)}: ${esc(r.verify_note || '')}</span>
      ${S.disputeAct === r.settlement_id ? `<div class="inl"><div class="fld"><label for="dd">DECISION</label><select id="dd"><option value="recover_from_driver">Recover from the driver</option><option value="write_off">Write off</option><option value="no_action">No action</option></select></div><div class="fld" style="flex:1 1 240px"><label for="dn">NOTE (REQUIRED)</label><input id="dn"></div><button class="btn green sm" data-act="dispute-ok" data-id="${r.settlement_id}">Record decision</button><button class="linkbtn" data-act="dispute-close">Close</button></div>` : ''}</div>`).join('')}</section>` : ''}
  <div class="cols">
    <section class="card grow"><div class="card-h"><h2>Route settlements</h2><span class="muted small">Click a row</span></div>
      <div class="scroll"><table style="min-width:760px"><thead><tr><th>DATE</th><th>ROUTE</th><th>DRIVER</th><th class="r">CASH PAID</th><th class="r">UPI PAID</th><th class="r">EXPECTED</th><th class="r">COUNTED</th><th class="r">DIFF</th><th>STATUS</th></tr></thead>
      <tbody>${RR.map(r => `<tr class="pickrow ${r.load_id === S.cashSel ? 'on' : ''}" data-act="pick-route" data-id="${r.load_id}"><td class="b">${dlabel(r.route_date)}</td><td>${esc(r.load_code)}${!S.fr ? frTag(r.franchise_code) : ''}</td><td>${esc(r.driver_name)}</td><td class="r">${rs(r.cash_paid)}</td><td class="r muted">${rs(r.upi_paid)}</td><td class="r b">${r.expected_cash == null ? '—' : rs(r.expected_cash)}</td><td class="r">${r.counted_cash == null ? '—' : rs(r.counted_cash)}</td><td class="r ${num(r.difference) ? 'var-bad' : ''}" style="${num(r.difference) ? 'color:var(--ox);font-weight:700' : ''}">${r.difference == null ? '—' : num(r.difference) === 0 ? '✓' : rs(r.difference)}</td><td>${chip(SST, r.route_status)}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">No routes in this range.</td></tr>'}</tbody></table></div></section>
    <section class="side" style="flex:1 1 340px">${sel ? routeDetail(sel) : '<div class="card empty">Choose a route.</div>'}</section>
  </div>
  <section class="card"><div class="card-h"><h2>Transactions</h2><span class="muted small">Latest 300 in range</span></div>
    <div class="scroll"><table style="min-width:640px"><thead><tr><th>WHEN</th><th>DRIVER</th><th>TRANSACTION</th><th>DETAIL</th><th class="r">CASH IN HAND</th></tr></thead>
    <tbody>${T.map(t => { const nocash = t.kind === 'upi_payout', e = num(t.cash_effect), L = { float_issued: 'Float issued', cash_payout: 'Cash paid to customer', upi_payout: 'UPI paid to customer', handover: 'Cash handed over' };
      return `<tr><td class="muted">${dtlabel(t.txn_at)}</td><td class="b">${esc(t.driver_name)}</td><td>${esc(L[t.kind] || t.kind)}${t.bill_no ? ` <span class="muted small">· ${esc(t.bill_no)}${t.area ? ' · ' + esc(t.area) : ''}</span>` : ''}</td><td class="muted">${esc(t.ref || '')}</td>
      <td class="r ${nocash ? 'muted' : 'b'}" style="${nocash ? '' : 'color:' + (e > 0 ? 'var(--green)' : 'var(--ink)')}">${nocash ? 'no cash · ' + rs(t.amount) : (e > 0 ? '+ ' : '− ') + rs(Math.abs(e))}</td></tr>`; }).join('') || '<tr><td colspan="5" class="empty">No transactions.</td></tr>'}</tbody></table></div></section>`;
}
function routeDetail(r) {
  const res = S.resolutions.find(x => x.settlement_id === r.settlement_id && r.route_status === 'disputed');
  let act = '';
  if (r.route_status === 'counted') act = `<div class="notice info"><b>Counted by ${esc(r.counted_by_name)}: ${rs(r.counted_cash)}.</b> ${num(r.difference) ? `Difference ${rs(r.difference)}. ` : 'Matches the expected balance. '}Waiting for the supervisor to verify it.</div>`;
  if (r.route_status === 'awaiting_count') act = '<div class="notice info">The driver is back. The warehouse staff counts the cash on their dashboard.</div>';
  if (r.route_status === 'verified') act = `<div class="notice ok"><b>✓ Verified by ${esc(r.verified_by_name)}</b> · ${dtlabel(r.verified_at)}${r.verify_note ? '<br>' + esc(r.verify_note) : ''}</div>`;
  if (r.route_status === 'disputed') act = `<div class="notice bad"><b>! Disputed</b> by ${esc(r.verified_by_name)} · ${dtlabel(r.verified_at)}<br>${esc(r.verify_note || '')}</div>${res ? `<div class="notice ok"><b>HQ decision:</b> ${esc(({ recover_from_driver: 'Recover from the driver', write_off: 'Write off', no_action: 'No action' })[res.decision])} · ${esc(res.note)}</div>` : ''}`;
  if (r.route_status === 'included') act = '<div class="notice ok">Counted together with the driver’s last route.</div>';
  if (r.route_status === 'on_route' || r.route_status === 'driver_out' || r.route_status === 'with_last') act = '<div class="notice">Cash is counted once, when the driver is back from the road.</div>';
  return `<div class="card pad"><div class="row-split" style="flex-wrap:wrap"><div><h2>${esc(r.driver_name)} · ${esc(r.load_code)}</h2><span class="muted small">${dlabel(r.route_date)}</span></div>${chip(SST, r.route_status)}</div>
    <div>${kv('Float issued that day', rs(r.float_issued))}${kv('Cash paid to customers', rs(r.cash_paid))}${r.expected_cash == null ? '' : kv('Expected back', rs(r.expected_cash), 'border-top:2px solid var(--ink)')}${kv('Cash counted', r.counted_cash == null ? 'Not yet' : rs(r.counted_cash))}${kv('Difference', r.difference == null ? '—' : num(r.difference) === 0 ? '✓ None' : rs(r.difference))}${kv('UPI paid (no cash)', rs(r.upi_paid))}</div>
    ${r.counted_by_name ? `<span class="muted small">Counted by ${esc(r.counted_by_name)} · ${dtlabel(r.counted_at)}${r.count_note ? ' · ' + esc(r.count_note) : ''}</span>` : ''}</div>${act}`;
}

/* ---------- team ---------- */
function vTeam() {
  const isSuperAdmin = S.profile && S.profile.role === 'super_admin';
  const sc = {}; S.score.forEach(s => { sc[s.driver_id] = s; });
  const ROLE = { hq: 'HQ', supervisor: 'Supervisor', warehouse: 'Warehouse manager', driver: 'Collector' };
  const KWD_ROLE = { head_office: 'Head Office', zonal_manager: 'Zonal Manager', tso: 'Territory Sales Officer', franchisee: 'Franchise member' };
  const E = S.editPerson && S.team.find(p => p.id === S.editPerson);
  const staff = S.team.filter(p => p.source !== 'kwd' && p.role !== 'driver' && (p.role === 'hq' || !S.fr || p.franchise_id === S.fr));
  const kwd = S.team.filter(p => p.source === 'kwd');
  const frOpts = v => selectOptions(S.franchises.filter(f => f.active || f.id === v).map(f => [f.id, f.code + ' · ' + f.name]), v);
  const cols = S.fr ? 11 : 12;
  return `
  ${credsSheet()}<div class="head"><div><div class="eyebrow">Team</div><h1>Company members.</h1>
    <div class="muted">View contact details, reset passwords, and set each member's status to active or suspended.</div></div>
    ${isSuperAdmin ? '' : `<button class="btn" data-act="person-add-toggle">${S.personAdd ? 'Close' : 'Add a person'}</button>`}</div>
  ${!isSuperAdmin && S.personAdd ? `<section class="card pad" style="border:2px solid var(--ox)"><h3>Add a person</h3>
    <span class="muted">A login is created for the person. A password is generated and shown once after you save, or type your own (8 or more characters).</span>
    <div class="inl"><div class="fld"><label for="pa-e">LOGIN EMAIL</label><input id="pa-e" type="email" style="min-width:220px"></div><div class="fld"><label for="pa-n">NAME</label><input id="pa-n"></div>
    <div class="fld"><label for="pa-r">ROLE</label><select id="pa-r"><option value="driver">Collector (driver)</option><option value="warehouse">Warehouse manager</option><option value="supervisor">Supervisor</option></select></div>
    <div class="fld"><label for="pa-f">FRANCHISE</label><select id="pa-f">${S.fr ? '' : '<option value="">Choose…</option>'}${S.franchises.filter(f => f.active).map(f => `<option value="${f.id}" ${f.id === S.fr ? 'selected' : ''}>${esc(f.code)} · ${esc(f.name)}</option>`).join('')}</select></div></div>
    <div class="inl"><div class="fld"><label for="pa-p">PHONE</label><input id="pa-p"></div><div class="fld"><label for="pa-t">AREA (OPTIONAL)</label><input id="pa-t"></div><div class="fld"><label for="pa-v">VEHICLE NO. (COLLECTORS)</label><input id="pa-v"></div><div class="fld"><label for="pa-pw">PASSWORD (OPTIONAL)</label><input id="pa-pw" type="password" autocomplete="new-password" placeholder="blank = generate" style="width:170px"></div>
    <button class="btn green" data-act="person-add-ok">Add person</button></div></section>` : ''}
  ${isSuperAdmin ? '' : filterBar()}
  <section class="card"><div class="card-h"><h2>Drivers</h2><span class="muted small">${drivers().length}</span></div>
    <div class="scroll"><table class="team-table" style="min-width:1040px"><thead><tr><th>DRIVER</th><th>PHONE</th>${!S.fr ? '<th>FRANCHISE</th>' : ''}<th>VEHICLE · AREA</th><th class="r">LEADS</th><th class="r">PICKUPS</th><th class="r">KG</th><th class="r">PAID OUT</th><th class="r">MIN / PICKUP</th><th class="r">WEIGH DIFF</th><th class="r">CASH SHORT</th><th class="r">CASH IN HAND</th><th></th></tr></thead>
    <tbody>${drivers().map(d => { const s = sc[d.id] || {};
      return `<tr style="${d.active ? '' : 'opacity:.55'}"><td class="b">${esc(d.full_name)}${d.active ? '' : ' <span class="badge b-flag">Suspended</span>'}<br><span class="muted small">${esc(d.email || '')}</span></td><td>${esc(d.phone || '—')}</td>${!S.fr ? `<td>${frTag(d.franchise_code)}</td>` : ''}<td>${esc(d.vehicle_no || '—')}<br><span class="muted small">${esc(d.territory || '')}</span></td>
      <td class="r">${s.leads_assigned ?? 0}</td><td class="r">${s.pickups ?? 0}</td><td class="r">${kg(s.kg)}</td><td class="r">${rs(s.amount)}</td><td class="r">${s.avg_minutes == null ? '—' : num(s.avg_minutes).toFixed(0)}</td>
      <td class="r b" style="color:${s.variance_pct != null && Math.abs(num(s.variance_pct)) > 2 ? 'var(--ox)' : 'inherit'}">${s.variance_pct == null ? '—' : pct(s.variance_pct)}</td><td class="r ${num(s.cash_short) ? 'var-bad' : ''}" style="${num(s.cash_short) ? 'color:var(--ox);font-weight:700' : ''}">${num(s.cash_short) ? rs(s.cash_short) : '—'}</td><td class="r b">${rs(d.cash_in_hand)}</td>
      <td class="actions"><button class="btn ghost sm" data-act="person-reset-ask" data-id="${d.id}">Reset password</button> <button class="btn ghost sm" data-act="person-edit" data-id="${d.id}">Edit</button></td></tr>${S.resetAsk === d.id ? `<tr class="reset-row"><td colspan="${cols + 1}">${resetBox(d.id)}</td></tr>` : ''}`; }).join('') || `<tr><td colspan="${cols + 1}" class="empty">No drivers.</td></tr>`}</tbody></table></div></section>
  <section class="card"><div class="card-h"><h2>Warehouse, supervisor and HQ logins</h2></div>
    <div class="scroll"><table class="team-table" style="min-width:720px"><thead><tr><th>NAME</th><th>ROLE</th><th>FRANCHISE</th><th>EMAIL</th><th>PHONE</th><th>STATUS</th><th></th></tr></thead>
    <tbody>${staff.map(p => `<tr><td class="b">${esc(p.full_name)}</td><td>${esc(ROLE[p.role] || p.role)}</td><td>${p.role === 'hq' ? '<span class="muted small">All</span>' : frTag(p.franchise_code)}</td><td>${esc(p.email || '')}</td><td>${esc(p.phone || '—')}</td><td>${p.active ? '<span class="badge b-ok">Active</span>' : '<span class="badge b-flag">Suspended</span>'}</td><td class="actions">${p.role === 'hq' && !isSuperAdmin ? '' : `<button class="btn ghost sm" data-act="person-reset-ask" data-id="${p.id}">Reset password</button> `}<button class="btn ghost sm" data-act="person-edit" data-id="${p.id}">Edit</button></td></tr>${S.resetAsk === p.id ? `<tr class="reset-row"><td colspan="7">${resetBox(p.id)}</td></tr>` : ''}`).join('')}</tbody></table></div></section>
  ${isSuperAdmin ? `<section class="card"><div class="card-h"><h2>KWD franchise members and field team</h2><span class="muted small">${kwd.length} members</span></div>
    <div class="scroll"><table class="team-table" style="min-width:820px"><thead><tr><th>NAME</th><th>ROLE</th><th>BUSINESS / AREA</th><th>EMAIL</th><th>PHONE</th><th>STATUS</th><th></th></tr></thead>
    <tbody>${kwd.map(p => `<tr><td class="b">${esc(p.full_name)}</td><td>${esc(KWD_ROLE[p.role] || p.role)}</td><td>${esc(p.business_name || p.territory || '—')}${p.business_name && p.territory ? `<br><span class="muted small">${esc(p.territory)}</span>` : ''}</td><td>${esc(p.email || '')}</td><td>${esc(p.phone || '—')}</td><td>${p.active ? '<span class="badge b-ok">Active</span>' : '<span class="badge b-flag">Suspended</span>'}</td><td class="actions"><button class="btn ghost sm" data-act="person-reset-ask" data-id="${p.id}">Reset password</button> <button class="btn ghost sm" data-act="person-edit" data-id="${p.id}">Edit</button></td></tr>${S.resetAsk === p.id ? `<tr class="reset-row"><td colspan="7">${resetBox(p.id)}</td></tr>` : ''}`).join('') || '<tr><td colspan="7" class="empty">No KWD members found.</td></tr>'}</tbody></table></div></section>` : ''}
  ${E ? `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>Edit ${esc(E.full_name)}</h2><button class="linkbtn" data-act="person-close">Close</button></div>
    <div class="inl"><div class="fld"><label for="pe-n">NAME</label><input id="pe-n" value="${esc(E.full_name)}"></div><div class="fld"><label for="pe-p">PHONE</label><input id="pe-p" value="${esc(E.phone || '')}"></div>
    ${E.source === 'kwd' ? '' : `<div class="fld"><label for="pe-t">AREA</label><input id="pe-t" value="${esc(E.territory || '')}"></div><div class="fld"><label for="pe-v">VEHICLE NO.</label><input id="pe-v" value="${esc(E.vehicle_no || '')}"></div>`}
    ${E.source === 'kwd' || E.role === 'hq' ? '' : `<div class="fld"><label for="pe-f">FRANCHISE</label><select id="pe-f">${frOpts(E.franchise_id)}</select></div>`}
    <div class="fld"><label for="pe-a">STATUS</label><select id="pe-a"><option value="1" ${E.active ? 'selected' : ''}>Active</option><option value="0" ${E.active ? '' : 'selected'}>Suspended (cannot log in)</option></select></div>
    <button class="btn green" data-act="person-save" data-id="${E.id}">Save</button></div>
    <span class="muted small">${E.source === 'kwd' ? 'Role, business assignment and email are managed in the KWD module.' : 'A driver can only be suspended or moved when they have no route on the road, no open leads and no cash in hand. Role and email cannot be changed here.'}</span></section>` : ''}`;
}

/* ---------- rates ---------- */
function vRates() {
  const cur = {}; S.rates.forEach(r => { cur[r.item_id] = r; });
  const removed = S.allItems.filter(i => !i.active), R = S.removeItem && S.allItems.find(i => i.id === S.removeItem);
  return `
  <div class="head"><div><div class="eyebrow">Rates and materials</div><h1>What you pay per kg.</h1>
    <div class="muted">Drivers cannot change rates. A new rate applies to bills not yet sent to the customer, from the moment you save it. Rates are the same for every franchise.</div></div>
    <button class="btn" data-act="item-add-toggle">${S.addItem ? 'Close' : 'Add a material'}</button></div>
  ${S.addItem ? `<section class="card pad" style="border:2px solid var(--ox)"><h3>Add a material</h3><div class="inl">
    <div class="fld"><label for="ni-n">NAME</label><input id="ni-n" placeholder="e.g. Brass" style="min-width:220px"></div>
    <div class="fld"><label for="ni-r">RATE ₹ PER KG</label><input id="ni-r" type="number" min="0" step="0.5" style="width:140px"></div>
    <button class="btn green" data-act="item-add-ok">Add material</button></div>
    <span class="muted small">It appears at once in every driver's pickup list, in every warehouse's weighing and stock screens, and in HQ requests.</span></section>` : ''}
  <section class="card"><div class="card-h"><h2>Current rates</h2><span class="muted small">${S.items.length} materials</span></div>
    <div class="scroll"><table style="min-width:620px"><thead><tr><th>MATERIAL</th><th class="r">NOW ₹/KG</th><th>SINCE</th><th class="r">NEW RATE ₹/KG</th><th></th><th></th></tr></thead>
    <tbody>${S.items.map(i => { const c = cur[i.id]; return `<tr><td class="b">${esc(i.name)}</td><td class="r b">${c ? '₹' + num(c.rate_per_kg) : '—'}</td><td class="muted">${c ? dtlabel(c.effective_from) : ''}</td><td class="r"><input id="nr-${i.id}" type="number" min="0" step="0.5" style="width:110px;padding:8px;border:1px solid var(--line);background:var(--pearl);text-align:right" aria-label="New rate for ${esc(i.name)}"></td><td class="r"><button class="btn sm" data-act="set-rate" data-id="${i.id}">Set rate</button></td><td class="r"><button class="btn ghost sm" data-act="item-remove-open" data-id="${i.id}">Remove</button></td></tr>`; }).join('')}</tbody></table></div></section>
  ${R ? `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>Remove ${esc(R.name)}?</h2><button class="linkbtn" data-act="item-remove-close">Keep it</button></div>
    <span class="muted">Drivers can no longer choose it for new pickups. Bills, weighings and stock history that already include it stay as they are. You can restore it later. It cannot be removed while any yard still holds it, an HQ request asks for it, or an unfinished load contains it.</span>
    <button class="btn" data-act="item-remove-ok" data-id="${R.id}">Remove ${esc(R.name)}</button></section>` : ''}
  ${removed.length ? `<section class="card"><div class="card-h"><h2>Removed materials</h2><span class="muted small">${removed.length}</span></div>
    ${removed.map(i => `<div class="alert"><span style="flex:1"><b>${esc(i.name)}</b></span><button class="btn ghost sm" data-act="item-restore" data-id="${i.id}">Restore</button></div>`).join('')}</section>` : ''}
  <section class="card"><div class="card-h"><h2>What HQ pays the franchises</h2><span class="muted small">Sale price of their stock, per kg</span></div>
    <div class="muted" style="padding:0 18px 8px">When a supervisor finalizes a load for HQ, each material is priced at the amount below and that price is kept on the load. Supervisors see these prices; warehouse managers and drivers do not. The price is the same for every franchise.</div>
    <div class="scroll"><table style="min-width:560px"><thead><tr><th>MATERIAL</th><th class="r">HQ PAYS ₹/KG</th><th>SINCE</th><th class="r">NEW PRICE ₹/KG</th><th></th></tr></thead>
    <tbody>${S.buy.map(i => `<tr><td class="b">${esc(i.item_name)}</td><td class="r b">${i.rate_per_kg == null ? '<span class="var-bad">not set</span>' : '₹' + num(i.rate_per_kg)}</td><td class="muted">${i.effective_from ? dtlabel(i.effective_from) : ''}</td>
      <td class="r"><input id="nb-${i.item_id}" type="number" min="0" step="0.5" style="width:110px;padding:8px;border:1px solid var(--line);background:var(--pearl);text-align:right" aria-label="New purchase price for ${esc(i.item_name)}"></td>
      <td class="r"><button class="btn sm" data-act="set-buy" data-id="${i.item_id}">Set</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No materials.</td></tr>'}</tbody></table></div></section>
  <section class="card"><div class="card-h"><h2>HSN code and GST on invoices</h2><span class="muted small">Used on every invoice, for franchises and for HQ</span></div>
    <div class="scroll"><table style="min-width:520px"><thead><tr><th>MATERIAL</th><th>HSN CODE</th><th class="r">GST %</th><th></th></tr></thead>
    <tbody>${S.taxItems.map(i => `<tr><td class="b">${esc(i.name)}</td><td><input id="tx-h-${i.id}" value="${esc(i.hsn_code || '')}" inputmode="numeric" placeholder="4 to 8 digits" style="width:130px;padding:8px;border:1px solid var(--line);background:var(--pearl)" aria-label="HSN code for ${esc(i.name)}"></td>
      <td class="r"><input id="tx-g-${i.id}" type="number" min="0" max="100" step="0.01" value="${num(i.gst_percent)}" style="width:90px;padding:8px;border:1px solid var(--line);background:var(--pearl);text-align:right" aria-label="GST percent for ${esc(i.name)}"></td>
      <td class="r"><button class="btn sm" data-act="bl-tax-save" data-id="${i.id}">Save</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No materials.</td></tr>'}</tbody></table></div></section>
  <section class="card"><div class="card-h"><h2>Rate history</h2><span class="muted small">Latest 100 changes</span></div>
    <div class="scroll"><table style="min-width:480px"><thead><tr><th>WHEN</th><th>MATERIAL</th><th class="r">RATE ₹/KG</th><th>SET BY</th></tr></thead>
    <tbody>${S.ratehist.map(r => `<tr><td class="muted">${dtlabel(r.effective_from)}</td><td class="b">${esc(itemName(r.item_id))}</td><td class="r">₹${num(r.rate_per_kg)}</td><td>${esc(personName(r.set_by))}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No history.</td></tr>'}</tbody></table></div></section>`;
}

/* ---------- activity log ---------- */
function auditText(a) {
  const d = a.detail || {};
  switch (a.action) {
    case 'lead_reassigned': return `Moved lead <b>${esc(a.ref)}</b> from ${esc(personName(d.from))} to ${esc(personName(d.to))}.`;
    case 'lead_failed': return `Pickup <b>${esc(a.ref)}</b> could not be completed${d.driver ? ' by ' + esc(personName(d.driver)) : ''}. Reason: ${esc(d.reason)}${d.note ? ' (' + esc(d.note) + ')' : ''}.`;
    case 'leads_assigned': return `Gave ${esc(a.ref)} to <b>${esc(d.driver_name || '')}</b>${d.codes && d.codes.length <= 8 ? ': ' + d.codes.map(esc).join(', ') : ''}.`;
    case 'leads_to_franchise': return `Gave ${esc(a.ref)} to franchise <b>${esc(d.franchise || '')}</b>${d.codes && d.codes.length <= 8 ? ': ' + d.codes.map(esc).join(', ') : ''}.`;
    case 'leads_unassigned': return `Took back ${esc(a.ref)} from drivers${d.codes && d.codes.length <= 8 ? ': ' + d.codes.map(esc).join(', ') : ''}.`;
    case 'lead_cancelled': return `Cancelled lead <b>${esc(a.ref)}</b>. Reason: ${esc(d.reason)}`;
    case 'rate_set': return `Changed the <b>${esc(a.ref)}</b> rate from ₹${esc(d.old)} to ₹${esc(d.new)} per kg.`;
    case 'buy_rate_set': return `Changed the HQ purchase rate for <b>${esc(a.ref)}</b> from ₹${esc(d.old)} to ₹${esc(d.new)} per kg.`;
    case 'profile_updated': return `Updated <b>${esc(a.ref)}</b>${d.was_active !== d.now_active ? (d.now_active ? ' (switched on)' : ' (switched off)') : ''}.`;
    case 'franchise_added': return `Added franchise <b>${esc(a.ref)}</b> (${esc(d.name)}).`;
    case 'franchise_updated': return `Updated franchise <b>${esc(a.ref)}</b>${d.was_active !== d.now_active ? (d.now_active ? ' (switched on)' : ' (switched off)') : ''}${d.old_code && d.old_code !== a.ref ? ', code was ' + esc(d.old_code) : ''}.`;
    case 'person_added': return `Added <b>${esc(a.ref)}</b> as ${esc(d.role)} (${esc(d.email)}).`;
    case 'item_added': return `Added the material <b>${esc(a.ref)}</b> at ₹${esc(d.rate)} per kg.`;
    case 'item_removed': return `Removed the material <b>${esc(a.ref)}</b>.`;
    case 'item_restored': return `Restored the material <b>${esc(a.ref)}</b>.`;
    case 'password_reset': return `Reset the password of <b>${esc(a.ref)}</b>.`;
    case 'dispute_resolved': return `Decided on <b>${esc(a.ref)}</b>: ${esc(({ recover_from_driver: 'recover from the driver', write_off: 'write off', no_action: 'no action' })[d.decision] || d.decision)} (difference ${rs(d.difference)}).`;
    default: return esc(a.action) + (a.ref ? ' · ' + esc(a.ref) : '');
  }
}
function vActivity() {
  return `
  <div><div class="eyebrow">Activity log</div><h1>What HQ decided, and when.</h1>
    <div class="muted">Lead moves and cancellations, rate changes, team edits and cash decisions. Entries cannot be edited or deleted.</div></div>
  <section class="card"><div class="card-h"><h2>Latest 200</h2></div>
    ${S.audit.length ? `<div class="feed">${S.audit.map(a => `<div class="ev"><span class="dot b"></span><div>${auditText(a)}${a.franchise_id && !S.fr ? frTag(frCode(a.franchise_id)) : ''}<small>${esc(personName(a.by_id))} · ${dtlabel(a.at)}</small></div></div>`).join('')}</div>` : '<div class="empty">Nothing logged yet.</div>'}</section>`;
}

/* ---------- cross-domain business intelligence ---------- */
const biCash = n => rs(n);
function biChart(rows, key, money = false) {
  if (!rows || !rows.length) return '<div class="empty">No data in this period.</div>';
  const rawMax = Math.max(0, ...rows.map(r => num(r[key]))), magnitude = rawMax ? 10 ** Math.floor(Math.log10(rawMax)) : 1;
  const max = Math.max(1, Math.ceil(rawMax / (magnitude / 2)) * (magnitude / 2));
  const W = 720, H = 232, left = 72, right = 18, top = 24, bottom = 42;
  const plotW = W - left - right, plotH = H - top - bottom, slot = plotW / rows.length;
  const bw = Math.min(46, slot * .56), grad = `bi-${key}-gradient`;
  const grid = [0, .25, .5, .75, 1].map(p => {
    const y = top + plotH * (1 - p), value = max * p;
    const label = money ? biCash(value) : Math.round(value).toLocaleString('en-IN');
    return `<g><line x1="${left}" x2="${W-right}" y1="${y}" y2="${y}" stroke="${p===0?'#CFC8C2':'#EEEAE6'}" stroke-width="${p===0?1.4:1}"/><text x="${left-10}" y="${y+4}" text-anchor="end">${esc(label)}</text></g>`;
  }).join('');
  const bars = rows.map((r, i) => {
    const value = num(r[key]), h = value ? Math.max(3, plotH * value / max) : 0;
    const x = left + i * slot + (slot - bw) / 2, y = top + plotH - h;
    const label = money ? biCash(r[key]) : `${num(r[key]).toLocaleString('en-IN')} units`;
    const date = new Date(`${String(r.month).slice(0,10)}T00:00:00Z`);
    const tick = Number.isNaN(date.getTime()) ? String(r.month).slice(5,7) : date.toLocaleDateString('en-IN',{month:'short',timeZone:'UTC'});
    const dataLabel = rows.length <= 7 && value ? `<text class="chart-value" x="${x+bw/2}" y="${Math.max(14,y-8)}" text-anchor="middle">${esc(label)}</text>` : '';
    return `<g><title>${esc(String(r.month).slice(0,7))}: ${esc(label)}</title><rect class="chart-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="url(#${grad})"/>${dataLabel}<text x="${x+bw/2}" y="${H-13}" text-anchor="middle">${esc(tick)}</text></g>`;
  }).join('');
  return `<svg class="chart bi-month-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly ${esc(key)}"><defs><linearGradient id="${grad}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#A83239"/><stop offset="100%" stop-color="#7D1920"/></linearGradient></defs>${grid}${bars}</svg>`;
}
function biBars(rows, valueKey, title) {
  const max = Math.max(1, ...(rows || []).map(x => num(x[valueKey])));
  return `<section class="card"><div class="card-h"><h2>${esc(title)}</h2></div><div class="pad">${rows && rows.length ? rows.map(x => `<div class="row-kv"><span>${esc(x.status || x.stage)} · ${num(x.count)}${x.units ? ` · ${num(x.units)} units` : ''}</span><b>${valueKey ? (x.pipeline != null ? `${biCash(x.pipeline)} · weighted ${biCash(x[valueKey])}` : biCash(x[valueKey])) : 'Count only'}</b></div><div class="bar"><i style="width:${Math.max(2,num(x[valueKey])/max*100)}%"></i></div>`).join('') : '<span class="muted">No records in this period.</span>'}</div></section>`;
}
function biFlow(steps) {
  return `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${steps.map((x,i)=>`${i?'<span aria-hidden="true" style="font-size:20px;color:var(--ox)">→</span>':''}<span style="padding:9px 12px;border:1px solid var(--line);background:var(--pearl);font-weight:700">${esc(x)}</span>`).join('')}</div>`;
}
function vBusinessLegacy() {
  const D = S.biData, streams = [['all','All business streams'],['scrap','Scrap collection'],['digester','Digester franchises']];
  const from = new Date(S.from + 'T00:00:00Z'), to = new Date(S.to + 'T00:00:00Z');
  const monthCount = Math.max(1, (to.getUTCFullYear()-from.getUTCFullYear())*12 + to.getUTCMonth()-from.getUTCMonth()+1);
  let franchiseOptions = '<option value="">All franchises</option>';
  if (D && S.biStream === 'scrap') franchiseOptions += (D.franchises.scrap || []).map(f => `<option value="${f.id}" ${String(S.biFranchise)===String(f.id)?'selected':''}>${esc(f.code)} · ${esc(f.name)}</option>`).join('');
  if (D && S.biStream === 'digester') franchiseOptions += (D.franchises.digester || []).map(f => `<option value="${esc(f.id)}" ${S.biFranchise===f.id?'selected':''}>${esc(f.business_name)}</option>`).join('');
  const filters = `<div class="f"><label for="bi-stream">BUSINESS STREAM</label><select id="bi-stream" data-act="bi-stream">${selectOptions(streams,S.biStream)}</select></div>${S.biStream!=='all'?`<div class="f"><label for="bi-franchise">FRANCHISE</label><select id="bi-franchise" data-act="bi-franchise">${franchiseOptions}</select></div>`:''}`;
  const period = `${dlabel(S.from)} – ${dlabel(S.to)} · India time`;
  const head = `<div class="head"><div><div class="eyebrow">Super Admin · Business intelligence</div><h1>Understand the whole business.</h1><div class="muted">${esc(period)} · ${S.biStream==='all'?'All streams':S.biStream==='scrap'?'Scrap collection':'Digester franchises'}${S.biFranchise?' · selected franchise':''}</div></div><div class="inl"><button class="btn ghost sm" data-act="bi-fy" data-year="current">Current financial year</button><button class="btn ghost sm" data-act="bi-fy" data-year="previous">Previous financial year</button></div></div>${filterBar(filters)}`;
  if (!D) return `${head}<div class="loading">Loading business reports…</div>`;
  const scrap = D.scrap, dig = D.digester;
  const scrapSection = scrap ? `<div class="kpis"><div class="kpi dark"><span class="l">Scrap paid purchases</span><span class="v">${biCash(scrap.summary.amount)}</span><span class="s">${num(scrap.summary.bill_count)} paid bills</span></div><div class="kpi"><span class="l">Scrap collected</span><span class="v">${kg(scrap.summary.kg)} kg</span><span class="s">Paid bills in period</span></div><div class="kpi"><span class="l">Weighted purchase rate</span><span class="v">${scrap.summary.weighted_avg_rate==null?'—':`₹${num(scrap.summary.weighted_avg_rate).toFixed(2)}/kg`}</span><span class="s">Purchase amount ÷ kg</span></div></div>
    <div class="cols"><section class="card grow"><div class="card-h"><h2>Scrap purchases by month</h2><span class="muted small">₹ purchase outlay · not sales revenue</span></div><div class="pad">${biChart(scrap.monthly,'amount',true)}</div></section><section class="card grow"><div class="card-h"><h2>Raw-material inventory</h2><span class="muted small">Current stock · kg</span></div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>MATERIAL</th><th class="r">STOCK</th><th class="r">EST. VALUE</th></tr></thead><tbody>${(scrap.stock||[]).map(x=>`<tr><td>${esc(x.franchise_name)}</td><td>${esc(x.item_name)}</td><td class="r">${kg(x.stock_kg)} kg</td><td class="r">${biCash(num(x.stock_kg)*num(x.rate_per_kg))}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No stock rows.</td></tr>'}</tbody></table></div></section></div>
    <section class="card"><div class="card-h"><h2>Scrap purchases by material</h2><span class="muted small">Weighted average purchase rate</span></div><div class="scroll"><table><thead><tr><th>MATERIAL</th><th class="r">KG</th><th class="r">PAID</th><th class="r">AVG ₹/KG</th><th class="r">BILLS</th></tr></thead><tbody>${scrap.items.map(x=>`<tr><td>${esc(x.item_name)}</td><td class="r">${kg(x.kg)}</td><td class="r">${biCash(x.amount)}</td><td class="r">${x.avg_rate==null?'—':`₹${num(x.avg_rate).toFixed(2)}`}</td><td class="r">${x.bills}</td></tr>`).join('')}</tbody></table></div><div class="pad muted small">Average purchase rate = paid bill amount ÷ billed kg. This is a weighted average for the selected period.</div></section>
    <section class="card"><div class="card-h"><h2>Warehouse weighing reconciliation</h2><span class="muted small">Current, non-superseded weighings in selected dates</span></div><div class="pad">${kv('Billed weight',`${kg(scrap.summary.weighing.billed_kg)} kg`)}${kv('Warehouse weight',`${kg(scrap.summary.weighing.warehouse_kg)} kg`)}${kv('Difference',`${kg(num(scrap.summary.weighing.warehouse_kg)-num(scrap.summary.weighing.billed_kg))} kg`)}</div></section>${biBars(scrap.leads,null,'Scrap pickup leads by status')}` : '';
  const digesterSection = dig ? `<div class="kpis"><div class="kpi dark"><span class="l">Digester invoiced sales</span><span class="v">${biCash(dig.summary.invoiced)}</span><span class="s">${num(dig.summary.invoice_count)} active invoices</span></div><div class="kpi"><span class="l">Customer payments received</span><span class="v">${biCash(dig.summary.received)}</span><span class="s">Receipts dated in selected period</span></div><div class="kpi"><span class="l">Outstanding on period invoices</span><span class="v">${biCash(dig.summary.outstanding)}</span><span class="s">Current balance on invoices issued in period</span></div></div>
    <div class="cols"><section class="card grow"><div class="card-h"><h2>Digester sales by month</h2><span class="muted small">Invoice line value · active sales</span></div><div class="pad">${biChart(dig.monthly,'sales',true)}</div></section><section class="card grow"><div class="card-h"><h2>Product sales in selected period</h2><span class="muted small">Realized price = sales ÷ quantity</span></div><div class="scroll"><table><thead><tr><th>PRODUCT</th><th class="r">QTY</th><th class="r">SALES</th><th class="r">AVG SELL</th><th class="r">MONTHLY AVG SALES</th><th class="r">LIST PRICE</th></tr></thead><tbody>${dig.products.map(x=>`<tr><td>${esc(x.name)}</td><td class="r">${num(x.qty)} ${esc(x.unit)}</td><td class="r">${biCash(x.sales)}</td><td class="r">${x.realized_price==null?'—':biCash(x.realized_price)}</td><td class="r">${biCash(num(x.sales)/monthCount)}<div class="muted small">${monthCount} calendar month${monthCount===1?'':'s'}</div></td><td class="r">${x.list_price==null?'—':biCash(x.list_price)}</td></tr>`).join('')}</tbody></table></div></section></div>
    <section class="card"><div class="card-h"><h2>Product sales by financial year</h2><span class="muted small">April–March · FY${(dig.yearly_products||[]).length?' values grouped by sale date':''}</span></div><div class="scroll"><table><thead><tr><th>FINANCIAL YEAR</th><th>PRODUCT</th><th class="r">QTY</th><th class="r">SALES</th><th class="r">AVG SELL</th></tr></thead><tbody>${(dig.yearly_products||[]).map(x=>`<tr><td>FY${x.fy_start}–${String((x.fy_start+1)%100).padStart(2,'0')}</td><td>${esc(x.name)}</td><td class="r">${num(x.qty)} ${esc(x.unit)}</td><td class="r">${biCash(x.sales)}</td><td class="r">${x.realized_price==null?'—':biCash(x.realized_price)}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">No sales in the selected financial year range.</td></tr>'}</tbody></table></div></section>
    <section class="card"><div class="card-h"><h2>Digester stock by franchise</h2><span class="muted small">Product units on hand</span></div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>PRODUCT</th><th>UNIT</th><th class="r">ON HAND</th></tr></thead><tbody>${dig.stock.map(x=>`<tr><td>${esc(x.franchise_name)}</td><td>${esc(x.product_name)}</td><td>${esc(x.unit)}</td><td class="r">${num(x.on_hand)}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No stock rows.</td></tr>'}</tbody></table></div></section>
    <section class="card"><div class="card-h"><h2>Franchise sales and fulfilment</h2></div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th class="r">INVOICES</th><th class="r">SALES</th><th class="r">RECEIVED</th><th class="r">DUE</th><th class="r">TO DELIVER</th></tr></thead><tbody>${dig.franchises.map(x=>`<tr><td>${esc(x.business_name)}</td><td class="r">${num(x.invoices)}</td><td class="r">${biCash(x.sales)}</td><td class="r">${biCash(x.received)}</td><td class="r">${biCash(x.outstanding)}</td><td class="r">${num(x.to_deliver)}</td></tr>`).join('')}</tbody></table></div></section><div class="cols">${biBars(dig.leads,null,'Digester franchise leads by status')}${biBars(dig.opportunities,'weighted_pipeline','Public-sector opportunities · weighted value')}</div>
    <section class="card"><div class="card-h"><h2>Targets by franchise and product</h2><span class="muted small">Configured target and actual sales in selected dates</span></div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>PRODUCT</th><th class="r">TARGET UNITS</th><th class="r">SOLD UNITS</th><th class="r">UNIT ATTAINMENT</th><th class="r">TARGET VALUE</th><th class="r">SALES VALUE</th></tr></thead><tbody>${dig.targets.map(x=>`<tr><td>${esc(x.business_name)}</td><td>${esc(x.product_name)}</td><td class="r">${num(x.target_units)}</td><td class="r">${num(x.sold_units)}</td><td class="r">${num(x.target_units)?`${(100*num(x.sold_units)/num(x.target_units)).toFixed(1)}%`:'—'}</td><td class="r">${biCash(x.target_amount)}</td><td class="r">${biCash(x.sales_value)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">No targets in this period.</td></tr>'}</tbody></table></div></section>` : '';
  const ex = D.expenses;
  const expenseSection = ex ? `<section class="card"><div class="card-h"><h2>TA / DA by field staff</h2><span class="muted small">No franchise attribution exists for these claims</span></div><div class="scroll"><table><thead><tr><th>FIELD STAFF</th><th>DISTRICT ASSIGNMENTS</th><th>CLAIM STATUS</th><th class="r">CLAIM DAYS</th><th class="r">REQUESTED</th><th class="r">APPROVED</th><th class="r">PAID</th></tr></thead><tbody>${ex.by_staff.map(x=>`<tr><td>${esc(x.full_name)}</td><td>${esc(x.districts||'Unassigned')}</td><td>${esc(x.claim_statuses||'—')}</td><td class="r">${num(x.claim_days)}</td><td class="r">${biCash(x.requested)}</td><td class="r">${biCash(x.approved)}</td><td class="r">${biCash(x.paid)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">No field claims in this period.</td></tr>'}</tbody></table></div><div class="pad muted small">Claims remain attributed to staff. Districts list assigned areas and are not used to distribute claim amounts; franchise totals require an explicit staff-to-franchise mapping.</div></section>` : '';
  const flows = `<div class="cols"><section class="card grow"><div class="card-h"><h2>Scrap acquisition flow</h2></div><div class="pad">${biFlow(['Lead','Scheduled pickup','Paid bill','Warehouse weighing','Raw stock','HQ release'])}<span class="muted small">Material flow and purchase outlay; inventory is measured in kg.</span></div></section><section class="card grow"><div class="card-h"><h2>Digester sales flow</h2></div><div class="pad">${biFlow(['Franchise lead','Invoice','Payment receipt','Delivery','Installation','Stock movement'])}<span class="muted small">Customer sales and fulfilment; inventory is measured in product units.</span></div></section></div>`;
  const sourceErrors = Object.entries(D.errors||{}).map(([source,message])=>`<div class="notice bad"><b>${source==='scrap'?'Scrap collection':'Digester franchise'} report unavailable:</b> ${esc(message)}. The other business stream is shown independently.</div>`).join('');
  return `${head}${sourceErrors}<div class="notice info">Purchase outlay, customer sales, receipts, outstanding balances, and pipeline are separate measures. No combined profit is inferred across business streams.</div>${scrapSection}${digesterSection}${expenseSection}${flows}`;
}

/* Super Admin sections keep each report focused and use charts suited to the measure. */
function biHeader(title, subtitle) {
  const period = `${dlabel(S.from)} – ${dlabel(S.to)} · India time`;
  return `<div class="head"><div><div class="eyebrow">Super Admin · ${esc(period)}</div><h1>${esc(title)}</h1><div class="muted">${esc(subtitle)}</div></div><div class="inl"><button class="btn ghost sm" data-act="bi-fy" data-year="current">Current financial year</button><button class="btn ghost sm" data-act="bi-fy" data-year="previous">Previous financial year</button></div></div>`;
}
function biHorizontal(rows, labelKey, valueKey, format = v => num(v).toLocaleString('en-IN'), color = '#8B1E24') {
  const valid = (rows || []).filter(r => num(r[valueKey]) > 0);
  if (!valid.length) return '<div class="empty">No data in this period.</div>';
  const W=720, rowH=34, labelW=190, barW=390, H=valid.length*rowH+12, max=Math.max(1,...valid.map(r=>num(r[valueKey])));
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(valueKey)} by ${esc(labelKey)}">${valid.map((r,i)=>{const y=i*rowH+10,w=Math.max(2,barW*num(r[valueKey])/max);return `<g><title>${esc(r[labelKey])}: ${esc(format(r[valueKey]))}</title><text x="0" y="${y+15}">${esc(String(r[labelKey]).slice(0,24))}</text><rect x="${labelW}" y="${y}" width="${w}" height="20" rx="3" fill="${color}"/><text x="${labelW+w+8}" y="${y+15}">${esc(format(r[valueKey]))}</text></g>`}).join('')}</svg>`;
}
function biExpenseChart(rows) {
  const data=(rows||[]).filter(x=>num(x.requested)||num(x.approved)||num(x.paid));
  if(!data.length)return '<div class="empty">No TA / DA claims in this period.</div>';
  const W=720,H=210,left=190,top=20,row=52,scale=390/Math.max(1,...data.flatMap(x=>[num(x.requested),num(x.approved),num(x.paid)]));
  const colors=['#8B1E24','#3D6F90','#4F7F3B'];
  return `<svg class="chart" viewBox="0 0 ${W} ${Math.max(H,top+data.length*row+20)}" role="img" aria-label="Requested, approved and paid TA DA by staff">${data.map((x,i)=>{let y=top+i*row;return `<g><text x="0" y="${y+12}">${esc(x.full_name)}</text>${['requested','approved','paid'].map((k,j)=>`<rect x="${left}" y="${y+j*12}" width="${Math.max(1,num(x[k])*scale)}" height="9" rx="2" fill="${colors[j]}"><title>${k}: ${biCash(x[k])}</title></rect>`).join('')}</g>`}).join('')}<g transform="translate(190 ${top+data.length*row})"><text x="0" y="0" fill="#8B1E24">■ Requested</text><text x="110" y="0" fill="#3D6F90">■ Approved</text><text x="215" y="0" fill="#4F7F3B">■ Paid</text></g></svg>`;
}
function vBusiness() {
  const D=S.biData;
  if(!D)return `${biHeader('Business overview','Cross business activity at a glance.')}<div class="loading">Loading business reports…</div>`;
  const scrap=D.scrap,dig=D.digester,errors=Object.entries(D.errors||{}).map(([k,v])=>`<div class="notice bad">${esc(k)} report unavailable: ${esc(v)}</div>`).join('');
  return `${biHeader('Business overview','Scrap purchasing, digester sales, inventory and field expenses.')}${errors}<div class="notice info">Purchase outlay and customer sales are separate measures. The dashboard does not infer combined profit.</div><div class="kpis">${scrap?`<div class="kpi dark"><span class="l">Scrap purchase outlay</span><span class="v">${biCash(scrap.summary.amount)}</span><span class="s">${num(scrap.summary.bill_count)} paid bills · ${kg(scrap.summary.kg)} kg</span></div>`:''}${dig?`<div class="kpi"><span class="l">Digester sales invoiced</span><span class="v">${biCash(dig.summary.invoiced)}</span><span class="s">${num(dig.summary.invoice_count)} active invoices</span></div><div class="kpi"><span class="l">Customer payments received</span><span class="v">${biCash(dig.summary.received)}</span><span class="s">${biCash(dig.summary.outstanding)} outstanding on period invoices</span></div>`:''}</div><div class="cols">${scrap?`<section class="card grow"><div class="card-h"><h2>Monthly scrap purchases</h2><span class="muted small">₹ outlay</span></div><div class="pad">${biChart(scrap.monthly,'amount',true)}</div></section>`:''}${dig?`<section class="card grow"><div class="card-h"><h2>Monthly digester sales</h2><span class="muted small">₹ invoiced</span></div><div class="pad">${biChart(dig.monthly,'sales',true)}</div></section>`:''}</div><div class="cols">${scrap?`<section class="card grow"><div class="card-h"><h2>Scrap collected by material</h2></div><div class="pad">${biHorizontal(scrap.items,'item_name','kg',v=>`${kg(v)} kg`,'#3D6F90')}</div></section>`:''}${dig?`<section class="card grow"><div class="card-h"><h2>Product sales by quantity</h2></div><div class="pad">${biHorizontal(dig.products,'name','qty',v=>`${num(v)} units`)}</div></section>`:''}</div>`;
}
function vSaScrap(){const d=S.biData&&S.biData.scrap;if(!d)return `${biHeader('Scrap purchases','Purchase outlay and collection weight by month and material.')}<div class="loading">Loading report…</div>`;return `${biHeader('Scrap purchases','Purchase outlay, collected weight and paid purchase rates.')}${biKpis([['Paid purchase outlay',biCash(d.summary.amount),`${num(d.summary.bill_count)} bills`],['Collected weight',`${kg(d.summary.kg)} kg`,'Across paid bills'],['Weighted purchase rate',d.summary.weighted_avg_rate==null?'—':`₹${num(d.summary.weighted_avg_rate).toFixed(2)}/kg`,'Amount divided by billed kg']])}<div class="cols"><section class="card grow"><div class="card-h"><h2>Purchase outlay by month</h2></div><div class="pad">${biChart(d.monthly,'amount',true)}</div></section><section class="card grow"><div class="card-h"><h2>Collected kg by material</h2></div><div class="pad">${biHorizontal(d.items,'item_name','kg',v=>`${kg(v)} kg`,'#3D6F90')}</div></section></div><section class="card"><div class="card-h"><h2>Purchase detail by material</h2></div><div class="scroll"><table><thead><tr><th>MATERIAL</th><th class="r">KG</th><th class="r">PAID</th><th class="r">AVG ₹/KG</th><th class="r">BILLS</th></tr></thead><tbody>${d.items.map(x=>`<tr><td>${esc(x.item_name)}</td><td class="r">${kg(x.kg)}</td><td class="r">${biCash(x.amount)}</td><td class="r">${x.avg_rate==null?'—':`₹${num(x.avg_rate).toFixed(2)}`}</td><td class="r">${num(x.bills)}</td></tr>`).join('')}</tbody></table></div></section>`}
function vSaDigester(){const d=S.biData&&S.biData.digester;if(!d)return `${biHeader('Digester sales','Invoice activity, collections and product performance.')}<div class="loading">Loading report…</div>`;const months=Math.max(1,d.monthly.length);return `${biHeader('Digester sales','Invoice value, cash received, outstanding balances and average sales.')}${biKpis([['Sales invoiced',biCash(d.summary.invoiced),`${num(d.summary.invoice_count)} active invoices`],['Received',biCash(d.summary.received),'Receipts in selected period'],['Outstanding',biCash(d.summary.outstanding),'Current due on period invoices']])}<section class="card"><div class="card-h"><h2>Monthly sales value</h2><span class="muted small">Invoice line value</span></div><div class="pad">${biChart(d.monthly,'sales',true)}</div></section><div class="cols"><section class="card grow"><div class="card-h"><h2>Units sold by product</h2></div><div class="pad">${biHorizontal(d.products,'name','qty',v=>`${num(v)} units`,'#3D6F90')}</div></section><section class="card grow"><div class="card-h"><h2>Revenue by product</h2></div><div class="pad">${biHorizontal(d.products,'name','sales',biCash)}</div></section></div><section class="card"><div class="card-h"><h2>Product averages and list prices</h2><span class="muted small">Monthly average is selected period sales ÷ ${months} months</span></div><div class="scroll"><table><thead><tr><th>PRODUCT</th><th class="r">QTY</th><th class="r">SALES</th><th class="r">AVG SELL</th><th class="r">MONTHLY AVG</th><th class="r">LIST PRICE</th></tr></thead><tbody>${d.products.map(x=>`<tr><td>${esc(x.name)}</td><td class="r">${num(x.qty)} ${esc(x.unit)}</td><td class="r">${biCash(x.sales)}</td><td class="r">${x.realized_price==null?'—':biCash(x.realized_price)}</td><td class="r">${biCash(num(x.sales)/months)}</td><td class="r">${x.list_price==null?'—':biCash(x.list_price)}</td></tr>`).join('')}</tbody></table></div></section>`}
function biKpis(items){return `<div class="kpis">${items.map((x,i)=>`<div class="kpi ${i===0?'dark':''}"><span class="l">${esc(x[0])}</span><span class="v">${esc(x[1])}</span><span class="s">${esc(x[2])}</span></div>`).join('')}</div>`}
function vSaInventory(){const D=S.biData;if(!D)return `${biHeader('Inventory','Raw material and finished goods stock by franchise.')}<div class="loading">Loading report…</div>`;const s=D.scrap&&D.scrap.stock||[],p=D.digester&&D.digester.stock||[];return `${biHeader('Inventory','Current on hand, split by raw material and finished goods.')}${biKpis([['Scrap stock',`${kg(s.reduce((a,x)=>a+num(x.stock_kg),0))} kg`,`${s.length} franchise material rows`],['Digester stock',`${p.reduce((a,x)=>a+num(x.on_hand),0).toLocaleString('en-IN')} units`,`${p.length} franchise product rows`]])}<div class="cols"><section class="card grow"><div class="card-h"><h2>Raw material stock by franchise</h2><span class="muted small">kg</span></div><div class="pad">${biHorizontal(s.map(x=>({...x,label:`${x.franchise_code} · ${x.item_name}`})),'label','stock_kg',v=>`${kg(v)} kg`,'#3D6F90')}</div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>MATERIAL</th><th class="r">STOCK</th><th class="r">EST. VALUE</th></tr></thead><tbody>${s.map(x=>`<tr><td>${esc(x.franchise_name)}</td><td>${esc(x.item_name)}</td><td class="r">${kg(x.stock_kg)} kg</td><td class="r">${biCash(num(x.stock_kg)*num(x.rate_per_kg))}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No stock.</td></tr>'}</tbody></table></div></section><section class="card grow"><div class="card-h"><h2>Finished goods by franchise</h2><span class="muted small">units</span></div><div class="pad">${biHorizontal(p.map(x=>({...x,label:`${x.franchise_name} · ${x.product_name}`})),'label','on_hand',v=>`${num(v)} units`)}</div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>PRODUCT</th><th>UNIT</th><th class="r">ON HAND</th></tr></thead><tbody>${p.map(x=>`<tr><td>${esc(x.franchise_name)}</td><td>${esc(x.product_name)}</td><td>${esc(x.unit)}</td><td class="r">${num(x.on_hand)}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No stock.</td></tr>'}</tbody></table></div></section></div>`}
function vSaExpenses(){const ex=S.biData&&S.biData.expenses;if(!ex)return `${biHeader('TA / DA','Requested, approved and paid field expenses by staff.')}<div class="loading">Loading report…</div>`;return `${biHeader('TA / DA','Compare claim requests with approved and paid amounts by field staff.')}<section class="card"><div class="card-h"><h2>Claim amounts by field staff</h2><span class="muted small">Grouped bars · ₹</span></div><div class="pad">${biExpenseChart(ex.by_staff)}</div></section><section class="card"><div class="card-h"><h2>Claims by staff</h2></div><div class="scroll"><table><thead><tr><th>FIELD STAFF</th><th>DISTRICTS</th><th>CLAIM STATUS</th><th class="r">DAYS</th><th class="r">REQUESTED</th><th class="r">APPROVED</th><th class="r">PAID</th></tr></thead><tbody>${ex.by_staff.map(x=>`<tr><td>${esc(x.full_name)}</td><td>${esc(x.districts||'Unassigned')}</td><td>${esc(x.claim_statuses||'—')}</td><td class="r">${num(x.claim_days)}</td><td class="r">${biCash(x.requested)}</td><td class="r">${biCash(x.approved)}</td><td class="r">${biCash(x.paid)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">No field claims.</td></tr>'}</tbody></table></div><div class="pad muted small">Claims are attributed to staff. District assignments are shown for context; amounts are not allocated to franchises.</div></section>`}

function vSaInventory(){
  const D=S.biData;
  if(!D)return `${biHeader('Inventory','Filter stock by franchise and product or material.')}<div class="loading">Loading report…</div>`;
  const rawScrap=D.scrap&&D.scrap.stock||[], rawDigester=D.digester&&D.digester.stock||[];
  const franchiseRows=[...new Map([
    ...rawScrap.map(x=>[`scrap:${x.franchise_id}`,`${x.franchise_name} · Scrap`]),
    ...rawDigester.map(x=>[`digester:${x.franchise_id}`,`${x.franchise_name} · Digester`]),
  ]).entries()];
  const productRows=[
    ...new Map(rawScrap.map(x=>[`scrap:${x.item_id}`,`Material · ${x.item_name}`])).entries(),
    ...new Map(rawDigester.map(x=>[`digester:${x.product_id}`,`Product · ${x.product_name}`])).entries(),
  ];
  const [frKind,frId]=S.biInventoryFranchise.split(':');
  const [itemKind,itemId]=S.biInventoryProduct.split(':');
  const s=rawScrap.filter(x=>(!frKind||(frKind==='scrap'&&String(x.franchise_id)===frId))&&(!itemKind||(itemKind==='scrap'&&String(x.item_id)===itemId)));
  const p=rawDigester.filter(x=>(!frKind||(frKind==='digester'&&String(x.franchise_id)===frId))&&(!itemKind||(itemKind==='digester'&&String(x.product_id)===itemId)));
  const filters=`<div class="f"><label for="bi-inventory-franchise">FRANCHISE</label><select id="bi-inventory-franchise" data-act="bi-inventory-franchise"><option value="">All franchises</option>${selectOptions(franchiseRows,S.biInventoryFranchise)}</select></div><div class="f"><label for="bi-inventory-product">PRODUCT / MATERIAL</label><select id="bi-inventory-product" data-act="bi-inventory-product"><option value="">All products and materials</option>${selectOptions(productRows,S.biInventoryProduct)}</select></div>`;
  const header=`${biHeader('Inventory','Current on hand, filterable by franchise and product or material.')}${filterBar(filters,false)}`;
  const kpis=biKpis([
    ['Raw material stock',`${kg(s.reduce((a,x)=>a+num(x.stock_kg),0))} kg`,`${s.length} matching franchise rows`],
    ['Finished goods stock',`${p.reduce((a,x)=>a+num(x.on_hand),0).toLocaleString('en-IN')} units`,`${p.length} matching franchise rows`],
  ]);
  const scrapTable=`<section class="card grow"><div class="card-h"><h2>Raw material stock</h2><span class="muted small">kg · estimated value at current rate</span></div><div class="pad">${biHorizontal(s.map(x=>({...x,label:`${x.franchise_name} · ${x.item_name}`})),'label','stock_kg',v=>`${kg(v)} kg`,'#3D6F90')}</div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>MATERIAL</th><th class="r">STOCK</th><th class="r">EST. VALUE</th></tr></thead><tbody>${s.map(x=>`<tr><td>${esc(x.franchise_name)}</td><td>${esc(x.item_name)}</td><td class="r">${kg(x.stock_kg)} kg</td><td class="r">${biCash(num(x.stock_kg)*num(x.rate_per_kg))}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No raw material rows match these filters.</td></tr>'}</tbody></table></div></section>`;
  const digesterTable=`<section class="card grow"><div class="card-h"><h2>Finished goods stock</h2><span class="muted small">product units on hand</span></div><div class="pad">${biHorizontal(p.map(x=>({...x,label:`${x.franchise_name} · ${x.product_name}`})),'label','on_hand',v=>`${num(v)} units`)}</div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>PRODUCT</th><th>UNIT</th><th class="r">ON HAND</th></tr></thead><tbody>${p.map(x=>`<tr><td>${esc(x.franchise_name)}</td><td>${esc(x.product_name)}</td><td>${esc(x.unit)}</td><td class="r">${num(x.on_hand)}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No finished goods rows match these filters.</td></tr>'}</tbody></table></div></section>`;
  return `${header}${kpis}<div class="cols">${scrapTable}${digesterTable}</div>`;
}

function vSaPipeline(){
  const d=S.biData&&S.biData.digester;
  if(!d)return `${biHeader('Sales pipeline','Lead stages, weighted opportunities and target attainment.')}<div class="loading">Loading report…</div>`;
  const opp=d.opportunities||[], leads=d.leads||[], targets=d.targets||[];
  return `${biHeader('Sales pipeline','Open demand and progress against franchise product targets.')}
    <div class="cols"><section class="card grow"><div class="card-h"><h2>Opportunity value by stage</h2><span class="muted small">Weighted pipeline</span></div><div class="pad">${biHorizontal(opp,'stage','weighted_pipeline',biCash)}</div><div class="scroll"><table><thead><tr><th>STAGE</th><th class="r">OPPORTUNITIES</th><th class="r">PIPELINE</th><th class="r">WEIGHTED</th></tr></thead><tbody>${opp.map(x=>`<tr><td>${esc(x.stage)}</td><td class="r">${num(x.count)}</td><td class="r">${biCash(x.pipeline)}</td><td class="r">${biCash(x.weighted_pipeline)}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No opportunities.</td></tr>'}</tbody></table></div></section>
    <section class="card grow"><div class="card-h"><h2>Leads by status</h2></div><div class="pad">${biHorizontal(leads,'status','count',v=>`${num(v)} leads`,'#3D6F90')}</div></section></div>
    <section class="card"><div class="card-h"><h2>Target attainment</h2><span class="muted small">Sold units compared with configured target</span></div><div class="pad">${biHorizontal(targets.map(x=>({...x,label:`${x.business_name} · ${x.product_name}`,attainment:num(x.target_units)?100*num(x.sold_units)/num(x.target_units):0})),'label','attainment',v=>`${num(v).toFixed(1)}%`,'#4F7F3B')}</div><div class="scroll"><table><thead><tr><th>FRANCHISE</th><th>PRODUCT</th><th class="r">TARGET</th><th class="r">SOLD</th><th class="r">ATTAINMENT</th><th class="r">TARGET VALUE</th><th class="r">SALES VALUE</th></tr></thead><tbody>${targets.map(x=>`<tr><td>${esc(x.business_name)}</td><td>${esc(x.product_name)}</td><td class="r">${num(x.target_units)}</td><td class="r">${num(x.sold_units)}</td><td class="r">${num(x.target_units)?`${(100*num(x.sold_units)/num(x.target_units)).toFixed(1)}%`:'—'}</td><td class="r">${biCash(x.target_amount)}</td><td class="r">${biCash(x.sales_value)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">No targets.</td></tr>'}</tbody></table></div></section>`;
}

/* ---------- routing and render ---------- */
/* ---------- billing: HQ's invoices to buyers, the franchises' invoices to HQ, HQ stock, buyers ---------- */
const rs2 = n => (num(n) < 0 ? '−₹' : '₹') + Math.abs(num(n)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = n => Math.round((num(n) + Number.EPSILON) * 100) / 100;
const blLine = l => { const t = r2(num(l.kg) * num(l.rate)), g = r2(t * num(l.gst) / 100); return { taxable: t, gst: g, total: r2(t + g) }; };
const blTotals = d => d.lines.reduce((a, l) => { const x = blLine(l); return { taxable: a.taxable + x.taxable, gst: a.gst + x.gst, total: a.total + x.total }; }, { taxable: 0, gst: 0, total: 0 });
const blBlankLine = () => ({ item: '', kg: '', rate: '', gst: '' });
const blBlank = () => ({ buyer: '', date: todayIST(), vehicle: '', note: '', lines: [blBlankLine()] });
const blBlankBuyer = () => ({ id: null, name: '', gstin: '', address: '', phone: '', email: '', state: '', active: true });
function bl() {
  return S.bl || (S.bl = { tab: 'sales', inv: [], pending: [], buyers: [], stock: [], items: [], d: blBlank(), buyer: null, pay: null, payForm: { date: '', ref: '' }, cancel: null, reason: '', pdf: null });
}
const blInHand = id => { const r = bl().stock.find(x => x.item_id === id); return r ? num(r.received_kg) - num(r.sold_kg) : 0; };
const invBadge = v => v.status === 'cancelled' ? '<span class="badge b-flag">Cancelled</span>' : v.payment_status === 'paid' ? '<span class="badge b-ok">✓ Paid</span>' : '<span class="badge b-cash">Unpaid</span>';

/* the invoice as a PDF file, made on the server */
async function downloadInvoice(id) {
  await ensureFresh();
  const call = () => fetch(`${SUPABASE_URL}/functions/v1/invoice-pdf`, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice_id: id })
  });
  let res = await call();
  if (res.status === 401) { try { await authCall('refresh_token', { refresh_token: session.refresh_token }); res = await call(); } catch (e) {} }
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Could not make the invoice PDF.'); }
  const m = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') || ''), url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = m ? m[1] : 'invoice.pdf'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function invRows(list, who) {
  const B = bl();
  return list.map(v => {
    const open = v.status === 'issued' && v.payment_status === 'unpaid';
    return `<tr><td class="b">${esc(v.code)}${v.load_code ? `<br><span class="muted small">Load ${esc(v.load_code)}</span>` : ''}${v.status === 'cancelled' && v.cancel_reason ? `<br><span class="muted small">${esc(v.cancel_reason)}</span>` : ''}</td>
      <td>${dlabel(v.invoice_date)}</td><td>${esc(who(v))}</td><td class="r">${kg(v.total_kg)}</td><td class="r muted">${rs2(v.gst_total)}</td><td class="r b">${rs2(v.total)}</td>
      <td>${invBadge(v)}${v.payment_status === 'paid' && v.paid_on ? `<br><span class="muted small">${dlabel(v.paid_on)}${v.payment_ref ? ' · ' + esc(v.payment_ref) : ''}</span>` : ''}</td>
      <td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-act="bl-pdf" data-id="${v.id}" ${B.pdf === v.id ? 'disabled' : ''}>${B.pdf === v.id ? 'Preparing…' : 'PDF'}</button>
        ${open ? `<button class="btn sm" data-act="bl-pay-open" data-id="${v.id}">Mark paid</button> <button class="btn ghost sm" data-act="bl-cancel-open" data-id="${v.id}">Cancel</button>` : ''}</td></tr>`;
  }).join('');
}
function blPanels() {
  const B = bl(), P = B.pay && B.inv.find(x => x.id === B.pay), C = B.cancel && B.inv.find(x => x.id === B.cancel);
  return `${P ? `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>Payment for ${esc(P.code)} · ${rs2(P.total)}</h2><button class="linkbtn" data-act="bl-pay-close">Close</button></div>
      <div class="inl"><div class="fld"><label for="bl-pd">PAID ON</label><input id="bl-pd" type="date" value="${esc(B.payForm.date || todayIST())}" max="${todayIST()}"></div>
      <div class="fld" style="flex:1 1 220px"><label for="bl-pr">REFERENCE (OPTIONAL)</label><input id="bl-pr" placeholder="UTR, cheque no."></div>
      <button class="btn green" data-act="bl-pay-ok" data-id="${P.id}">Mark as paid</button></div></section>` : ''}
    ${C ? `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>Cancel ${esc(C.code)}?</h2><button class="linkbtn" data-act="bl-cancel-close">Keep it</button></div>
      <div class="muted">${C.kind === 'sale' ? 'The stock goes back to HQ.' : 'The franchise can make a new invoice for the load.'} The number is not used again.</div>
      <div class="inl"><div class="fld" style="flex:1 1 260px"><label for="bl-cr">REASON (REQUIRED)</label><input id="bl-cr"></div><button class="btn" data-act="bl-cancel-ok" data-id="${C.id}">Cancel invoice</button></div></section>` : ''}`;
}
function blSalesForm() {
  const B = bl(), d = B.d, t = blTotals(d), buyers = B.buyers.filter(b => b.active);
  const lines = d.lines.map((l, i) => {
    const x = blLine(l), have = l.item ? blInHand(+l.item) : null;
    return `<tr><td><select data-act="bl-item" data-i="${i}" aria-label="Material"><option value="">Choose…</option>${B.stock.map(s => `<option value="${s.item_id}" ${String(l.item) === String(s.item_id) ? 'selected' : ''}>${esc(s.item_name)} · ${kg(num(s.received_kg) - num(s.sold_kg))} kg</option>`).join('')}</select></td>
      <td><input type="number" min="0" step="0.1" style="width:100px" data-bl="kg" data-i="${i}" value="${esc(l.kg)}" aria-label="Kg"></td>
      <td><input type="number" min="0" step="0.01" style="width:100px" data-bl="rate" data-i="${i}" value="${esc(l.rate)}" aria-label="Rate per kg"></td>
      <td><input type="number" min="0" max="100" step="0.01" style="width:80px" data-bl="gst" data-i="${i}" value="${esc(l.gst)}" aria-label="GST percent"></td>
      <td class="r" id="bl-lt-${i}">${l.item ? rs2(x.total) : '—'}${have !== null && num(l.kg) > have ? '<br><span class="var-bad small">more than in stock</span>' : ''}</td>
      <td class="r">${d.lines.length > 1 ? `<button class="btn ghost sm" data-act="bl-del-line" data-i="${i}" aria-label="Remove line">✕</button>` : ''}</td></tr>`;
  }).join('');
  return `<section class="card pad"><h3>New invoice to a buyer</h3>
    ${buyers.length ? '' : '<div class="notice">Add a buyer first: open the Buyers tab.</div>'}
    <div class="inl">
      <div class="fld"><label for="bl-b">BUYER</label><select id="bl-b" data-act="bl-buyer-pick"><option value="">Choose…</option>${buyers.map(b => `<option value="${b.id}" ${String(d.buyer) === String(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>
      <div class="fld"><label for="bl-d">DATE</label><input id="bl-d" type="date" data-bl="date" value="${esc(d.date)}" max="${todayIST()}"></div>
      <div class="fld"><label for="bl-v">VEHICLE (OPTIONAL)</label><input id="bl-v" data-bl="vehicle" value="${esc(d.vehicle)}" style="width:160px"></div></div>
    <div class="scroll"><table style="min-width:640px"><thead><tr><th>MATERIAL · IN STOCK</th><th>KG</th><th>RATE ₹/KG</th><th>GST %</th><th class="r">AMOUNT</th><th></th></tr></thead><tbody>${lines}</tbody></table></div>
    <div class="row-split" style="flex-wrap:wrap;margin-top:10px"><button class="btn ghost sm" data-act="bl-add-line">+ Add a material</button>
      <span id="bl-tot" class="muted">Taxable ${rs2(t.taxable)} · GST ${rs2(t.gst)} · <b>Total ${rs2(t.total)}</b></span></div>
    <div class="inl"><div class="fld" style="flex:1 1 260px"><label for="bl-n">NOTE (OPTIONAL)</label><input id="bl-n" data-bl="note" value="${esc(d.note)}"></div>
      <button class="btn green" data-act="bl-create" ${buyers.length ? '' : 'disabled'}>Create invoice</button></div></section>`;
}
function blBuyerForm() {
  const f = bl().buyer;
  if (!f) return '';
  const fld = (k, label, w = '', area = false) => `<div class="fld" ${w ? `style="flex:1 1 ${w}"` : ''}><label for="bb-${k}">${label}</label>${area ? `<textarea id="bb-${k}" data-blb="${k}" rows="3" style="width:100%;padding:10px 12px;font:inherit;resize:vertical">${esc(f[k])}</textarea>` : `<input id="bb-${k}" data-blb="${k}" value="${esc(f[k])}">`}</div>`;
  return `<section class="card pad" style="border:2px solid var(--ox)"><div class="row-split" style="flex-wrap:wrap"><h2>${f.id ? 'Edit buyer' : 'Add a buyer'}</h2><button class="linkbtn" data-act="bl-buyer-close">Close</button></div>
    <div class="inl">${fld('name', 'NAME', '260px')}${fld('gstin', 'GSTIN (OPTIONAL)', '200px')}${fld('state', 'STATE', '140px')}</div>
    <div class="inl">${fld('address', 'ADDRESS', '320px', true)}${fld('phone', 'PHONE', '150px')}${fld('email', 'EMAIL', '200px')}</div>
    <div class="inl"><label class="chk"><input type="checkbox" data-act="bl-buyer-active" ${f.active ? 'checked' : ''}> Active</label><button class="btn green" data-act="bl-buyer-save">Save buyer</button></div></section>`;
}
function vBilling() {
  const B = bl(), T = B.tab;
  const sales = B.inv.filter(v => v.kind === 'sale'), purchases = B.inv.filter(v => v.kind === 'purchase');
  const tabs = [['sales', 'Sales to buyers'], ['purchases', 'Purchases from franchises'], ['stock', 'HQ stock'], ['buyers', 'Buyers']];
  const live = list => list.filter(v => v.status === 'issued'), sum = (list, f) => live(list).reduce((a, v) => a + num(v[f]), 0);
  const head = `<table style="min-width:820px"><thead><tr><th>INVOICE</th><th>DATE</th><th>${T === 'sales' ? 'BUYER' : 'FRANCHISE'}</th><th class="r">KG</th><th class="r">GST</th><th class="r">TOTAL</th><th>PAYMENT</th><th></th></tr></thead>`;
  let body = '';
  if (T === 'sales') {
    body = `<div class="kpis"><div class="kpi dark"><span class="l">Sold to buyers</span><span class="v">${rs2(sum(sales, 'total'))}</span><span class="s">${live(sales).length} invoice${live(sales).length === 1 ? '' : 's'}</span></div>
      <div class="kpi"><span class="l">Still to receive</span><span class="v">${rs2(live(sales).filter(v => v.payment_status === 'unpaid').reduce((a, v) => a + num(v.total), 0))}</span><span class="s">Unpaid invoices</span></div></div>
      ${blSalesForm()}${blPanels()}
      <section class="card"><div class="card-h"><h2>Invoices to buyers</h2><span class="muted small">Latest ${sales.length}</span></div>
        ${sales.length ? `<div class="scroll">${head}<tbody>${invRows(sales, v => v.buyer_name || '—')}</tbody></table></div>` : '<div class="empty">No invoices to buyers yet.</div>'}</section>`;
  } else if (T === 'purchases') {
    body = `<div class="kpis"><div class="kpi dark"><span class="l">Invoiced by franchises</span><span class="v">${rs2(sum(purchases, 'total'))}</span><span class="s">${live(purchases).length} invoice${live(purchases).length === 1 ? '' : 's'}</span></div>
      <div class="kpi"><span class="l">Still to pay</span><span class="v">${rs2(live(purchases).filter(v => v.payment_status === 'unpaid').reduce((a, v) => a + num(v.total), 0))}</span><span class="s">Unpaid invoices</span></div>
      <div class="kpi"><span class="l">Waiting for the franchise's invoice</span><span class="v">${B.pending.length}</span><span class="s">Finalized loads without an invoice</span></div></div>
      ${blPanels()}
      <section class="card"><div class="card-h"><h2>Invoices from franchises</h2><span class="muted small">The supervisor of the franchise makes each one from a finalized load</span></div>
        ${purchases.length ? `<div class="scroll">${head}<tbody>${invRows(purchases, v => (v.franchise_code ? v.franchise_code + ' · ' : '') + (v.franchise_name || ''))}</tbody></table></div>` : '<div class="empty">No invoices from franchises yet.</div>'}</section>
      ${B.pending.length ? `<section class="card"><div class="card-h"><h2>Finalized loads waiting for an invoice</h2></div><div class="scroll"><table style="min-width:520px"><thead><tr><th>LOAD</th><th>FRANCHISE</th><th>VEHICLE</th><th>FINALIZED</th><th class="r">TAXABLE</th><th class="r">WITH GST</th></tr></thead>
        <tbody>${B.pending.map(x => `<tr><td class="b">${esc(x.code)}</td><td>${esc(x.franchise_code)} · ${esc(x.franchise_name)}</td><td>${esc(x.vehicle_no)}</td><td>${dlabel(dayOf(x.finalized_at))}</td><td class="r">${rs2(x.taxable)}</td><td class="r b">${rs2(x.total)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}`;
  } else if (T === 'stock') {
    body = `<section class="card"><div class="card-h"><h2>What HQ holds</h2><span class="muted small">Released to HQ by the franchises, minus what was invoiced to buyers</span></div>
      <div class="scroll"><table style="min-width:560px"><thead><tr><th>MATERIAL</th><th class="r">RECEIVED</th><th class="r">SOLD</th><th class="r">IN HAND</th><th>HSN</th><th class="r">GST</th></tr></thead>
      <tbody>${B.stock.map(r => `<tr><td class="b">${esc(r.item_name)}</td><td class="r">${kg(r.received_kg)} kg</td><td class="r">${num(r.sold_kg) ? '− ' + kg(r.sold_kg) + ' kg' : '—'}</td><td class="r b">${kg(num(r.received_kg) - num(r.sold_kg))} kg</td><td>${esc(r.hsn_code || '—')}</td><td class="r">${num(r.gst_percent)}%</td></tr>`).join('')}</tbody></table></div></section>`;
  } else {
    body = `${blBuyerForm()}<section class="card"><div class="card-h"><h2>Buyers</h2><button class="btn sm" data-act="bl-buyer-new">+ Add a buyer</button></div>
      ${B.buyers.length ? `<div class="scroll"><table style="min-width:620px"><thead><tr><th>NAME</th><th>GSTIN</th><th>CONTACT</th><th class="r">INVOICES</th><th></th></tr></thead>
      <tbody>${B.buyers.map(b => `<tr style="${b.active ? '' : 'opacity:.6'}"><td class="b">${esc(b.name)}${b.active ? '' : ' <span class="muted small">(inactive)</span>'}<br><span class="muted small">${esc([b.address, b.state].filter(Boolean).join(', '))}</span></td><td>${esc(b.gstin || '—')}</td><td>${esc([b.phone, b.email].filter(Boolean).join(' · ') || '—')}</td><td class="r">${num(b.invoices)}</td><td class="r"><button class="btn ghost sm" data-act="bl-buyer-edit" data-id="${b.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No buyers yet.</div>'}</section>`;
  }
  return `<div><div class="eyebrow">Billing</div><h1>Invoices in and out.</h1>
    <div class="muted">When a franchise releases stock to HQ it invoices HQ. When HQ sells its stock, it invoices its buyer.</div></div>
    <div class="filters"><div class="tabs">${tabs.map(t => `<button class="tab ${T === t[0] ? 'on' : ''}" data-act="bl-tab" data-t="${t[0]}">${t[1]}</button>`).join('')}</div></div>${body}`;
}
async function billingClick(a, b, id) {
  const B = bl(), i = +b.dataset.i;
  if (a === 'bl-tab') { B.tab = b.dataset.t; B.pay = B.cancel = null; render(); }
  if (a === 'bl-add-line') { B.d.lines.push(blBlankLine()); render(); }
  if (a === 'bl-del-line') { B.d.lines.splice(i, 1); render(); }
  if (a === 'bl-create') {
    const d = B.d, lines = d.lines.filter(l => l.item || num(l.kg) || num(l.rate));
    if (!d.buyer) { toast('Choose the buyer.', true); return; }
    if (!lines.length || lines.some(l => !l.item || !(num(l.kg) > 0) || !(num(l.rate) > 0))) { toast('Choose the material and enter the kg and the rate on every line.', true); return; }
    const ok = await act(b, () => rpc('bill_create_sale_invoice', { p_buyer_id: +d.buyer, p_invoice_date: d.date || null, p_vehicle_no: d.vehicle.trim() || null, p_note: d.note.trim() || null,
      p_lines: lines.map(l => ({ item_id: +l.item, kg: num(l.kg), rate: num(l.rate), gst_percent: l.gst === '' ? null : num(l.gst) })) }), r => `Invoice ${r.code} created: ${rs2(r.total)}.`);
    if (ok) { B.d = blBlank(); render(); }
  }
  if (a === 'bl-pdf') { B.pdf = id; render(); try { await downloadInvoice(id); } catch (e) { toast(e.message, true); } B.pdf = null; render(); }
  if (a === 'bl-pay-open') { B.pay = id; B.cancel = null; B.payForm = { date: todayIST(), ref: '' }; render(); setTimeout(() => $('#bl-pd') && $('#bl-pd').scrollIntoView({ block: 'center' }), 0); }
  if (a === 'bl-pay-close') { B.pay = null; render(); }
  if (a === 'bl-pay-ok') { const ok = await act(b, () => rpc('bill_mark_paid', { p_invoice_id: id, p_paid_on: val('#bl-pd') || null, p_reference: val('#bl-pr').trim() || null }), c => `${c} marked as paid.`); if (ok) { B.pay = null; render(); } }
  if (a === 'bl-cancel-open') { B.cancel = id; B.pay = null; render(); setTimeout(() => $('#bl-cr') && $('#bl-cr').scrollIntoView({ block: 'center' }), 0); }
  if (a === 'bl-cancel-close') { B.cancel = null; render(); }
  if (a === 'bl-cancel-ok') {
    const reason = val('#bl-cr').trim(); if (!reason) { toast('Say why the invoice is cancelled.', true); return; }
    const ok = await act(b, () => rpc('bill_cancel_invoice', { p_invoice_id: id, p_reason: reason }), c => `${c} cancelled.`); if (ok) { B.cancel = null; render(); }
  }
  if (a === 'bl-buyer-new') { B.buyer = blBlankBuyer(); render(); }
  if (a === 'bl-buyer-edit') { const x = B.buyers.find(y => y.id === id); if (x) { B.buyer = { id: x.id, name: x.name || '', gstin: x.gstin || '', address: x.address || '', phone: x.phone || '', email: x.email || '', state: x.state || '', active: x.active }; render(); } }
  if (a === 'bl-buyer-close') { B.buyer = null; render(); }
  if (a === 'bl-buyer-save') {
    const f = B.buyer; if (!f.name.trim()) { toast('Enter the buyer\'s name.', true); return; }
    const ok = await act(b, () => rpc('hq_save_buyer', { p_buyer_id: f.id, p_name: f.name, p_gstin: f.gstin, p_address: f.address, p_phone: f.phone, p_email: f.email, p_state: f.state, p_active: f.active }), () => `${f.name.trim()} saved.`);
    if (ok) { B.buyer = null; render(); }
  }
  if (a === 'bl-tax-save') {
    const hsn = val('#tx-h-' + id).trim(), gst = num(val('#tx-g-' + id));
    await act(b, () => rpc('hq_set_item_tax', { p_item_id: id, p_hsn: hsn, p_gst: gst }), n => `${n}: HSN and GST saved.`);
  }
}
function billingChange(a, t) {
  const B = bl();
  if (a === 'bl-item') {
    const l = B.d.lines[+t.dataset.i], it = B.items.find(x => String(x.id) === t.value);
    l.item = t.value; l.gst = it ? String(num(it.gst_percent)) : ''; render();
  }
  if (a === 'bl-buyer-pick') B.d.buyer = t.value;
  if (a === 'bl-buyer-active') B.buyer.active = t.checked;
}
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.blb) { bl().buyer[t.dataset.blb] = t.value; return; }
  const k = t.dataset.bl; if (!k) return;
  const B = bl();
  if (k === 'kg' || k === 'rate' || k === 'gst') {
    const i = +t.dataset.i; B.d.lines[i][k] = t.value;
    const l = B.d.lines[i], cell = $('#bl-lt-' + i); if (cell && l.item) cell.textContent = rs2(blLine(l).total);
    const x = blTotals(B.d), tot = $('#bl-tot'); if (tot) tot.innerHTML = `Taxable ${rs2(x.taxable)} · GST ${rs2(x.gst)} · <b>Total ${rs2(x.total)}</b>`;
  } else B.d[k] = t.value;
});

const VIEWS = { overview: vOverview, billing: vBilling, business: vBusiness, 'sa-scrap': vSaScrap, 'sa-digester': vSaDigester, 'sa-inventory': vSaInventory, 'sa-pipeline': vSaPipeline, 'sa-expenses': vSaExpenses, franchises: vFranchises, leads: vLeads, pickups: vPickups, loads: vLoads, inventory: vInventory, stock: vStock, cash: vCash, team: vTeam, rates: vRates, activity: vActivity };
function navCounts() {
  const o = S.ov; if (!o) return;
  const set = (id, n, hot) => { const e = $(id); e.textContent = n || ''; e.classList.toggle('hot', !!hot && n > 0); };
  set('#nav-leads', num(o.leads_late) + num(o.leads_unassigned) + num(o.leads_no_franchise), num(o.leads_late) > 0 || num(o.leads_no_franchise) > 0); set('#nav-loads', num(o.loads_flagged) + num(o.loads_waiting), num(o.loads_flagged) > 0);
  set('#nav-cash', num(o.disputes_open) + num(o.counts_waiting) + num(o.counts_unverified), num(o.disputes_open) > 0);
}
let frHtml = '';
function renderFrSel() {
  const sel = $('#frsel'); if (!sel) return;
  sel.parentElement.classList.toggle('hidden', curView() === 'business' || (S.profile && S.profile.role === 'super_admin'));
  const html = '<option value="">All franchises (' + S.franchises.filter(f => f.active).length + ')</option>' + S.franchises.map(f => '<option value="' + f.id + '">' + esc(f.code) + ' · ' + esc(f.name) + (f.active ? '' : ' (off)') + '</option>').join('');
  if (html !== frHtml) { sel.innerHTML = html; frHtml = html; }
  sel.value = S.fr ? String(S.fr) : '';
}
function setFranchise(id) {
  S.fr = id || null; store('scrappy_hq_fr', S.fr || undefined);
  S.prevOv = null; S.feed = []; S.loadDetail = {}; S.billItems = {}; S.leadAct = null; S.billSel = null; S.loadSel = null; S.cashSel = null; S.cancelReq = null; S.editPerson = null;
  S.lf.driver = ''; S.bf.driver = ''; S.fd = '';
}
function render() {
  renderFrSel();
  const v = curView();
  const isSuperAdmin = !!(S.profile && S.profile.role === 'super_admin');
  document.querySelectorAll('[data-sa-nav]').forEach(a => a.classList.toggle('hidden', !isSuperAdmin && a.id !== 'business-nav'));
  $('#business-nav').classList.toggle('hidden', !S.profile || !(isSuperAdmin || S.profile.is_super_admin));
  $('#billing-nav').classList.toggle('hidden', isSuperAdmin);
  const key = v + ':' + (typeof S.fr !== 'undefined' ? (S.fr || '') : ''), app = $('#app'), changed = key !== window.__viewKey;
  if (!changed) app.classList.remove('enter');
  app.innerHTML = VIEWS[v]();
  if (changed) { window.__viewKey = key; app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter'); }
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.dataset.view === v));
  navCounts();
  if (v === 'pickups' && S.billSel != null && S.billItems[S.billSel] === undefined) loadBillItems(S.billSel);
  if (v === 'loads' && S.loadSel != null && !S.loadDetail[S.loadSel]) loadLoadDetail(S.loadSel);
}
function rerenderIfIdle() {
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $('#app').contains(a)) { navCounts(); return; }
  render();
}
async function loadBillItems(id) {
  try { S.billItems[id] = await rest(`bill_items?select=item_id,qty_kg,rate_per_kg,amount,typed_by_hand,photo_url&bill_id=eq.${id}&order=id`); } catch (e) { S.billItems[id] = []; }
  if (curView() === 'pickups' && S.billSel === id) rerenderIfIdle();
}
async function go(v) { if (location.hash.slice(1) === v) { await reload(); return; } location.hash = v; }
async function reload() { busyBar(true); try { await refresh(); } catch (e) { toast(e.message, true); } busyBar(false); render(); }
window.addEventListener('hashchange', async () => { S.creds = null; S.resetAsk = null; scrollTo(0, 0); S.loadDetail = {}; S.billItems = {}; await reload(); });

/* run an action, show a message, reload the data */
async function act(btn, fn, okMsg) {
  if (btn) btn.classList.add('busy'); busyBar(true);
  try { const out = await fn(); S.loadDetail = {}; S.billItems = {}; await refresh(); toast(typeof okMsg === 'function' ? okMsg(out) : okMsg); return true; }
  catch (e) { toast(e.message, true); try { await refresh(); } catch (_) {} return false; }
  finally { if (btn) btn.classList.remove('busy'); busyBar(false); render(); }
}

/* ---------- events ---------- */
document.addEventListener('change', async e => {
  const t = e.target, a = t.dataset.act;
  if (!a) return;
  if (a.startsWith('bl-')) { billingChange(a, t); return; }
  if (a === 'frsel') { setFranchise(t.value ? +t.value : null); await reload(); return; }
  if (a === 'frsearch') { S.frQ = t.value.trim(); render(); }
  if (a === 'frsort') { S.frSort = t.value; render(); }
  if (a === 'frstatus') { S.frStatus = t.value; render(); }
  if (a === 'range') { S.from = $('#from').value || S.from; S.to = $('#to').value || S.to; if (S.from > S.to) [S.from, S.to] = [S.to, S.from]; S.preset = ''; await reload(); }
  if (a === 'bi-stream') { S.biStream = t.value; S.biFranchise = ''; await reload(); }
  if (a === 'bi-franchise') { S.biFranchise = t.value; await reload(); }
  if (a === 'bi-inventory-franchise') { S.biInventoryFranchise = t.value; render(); return; }
  if (a === 'bi-inventory-product') { S.biInventoryProduct = t.value; render(); return; }
  if (a === 'lchk') { const i = +t.dataset.id; S.lsel = t.checked ? [...new Set([...S.lsel, i])] : S.lsel.filter(x => x !== i); render(); return; }
  if (a === 'lall') { const ids = S.leads.filter(x => x.status === 'unassigned').map(x => x.lead_id); S.lsel = t.checked ? ids : []; render(); return; }
  if (a === 'lfrsel') { S.lfr = t.value; render(); return; }
  if (a === 'lstatus') { S.lf.status = t.value; await reload(); }
  if (a === 'ldriver') { S.lf.driver = t.value; await reload(); }
  if (a === 'lsearch') { S.lf.q = t.value.trim(); await reload(); }
  if (a === 'bstatus') { S.bf.status = t.value; await reload(); }
  if (a === 'bdriver') { S.bf.driver = t.value; await reload(); }
  if (a === 'bsearch') { S.bf.q = t.value.trim(); await reload(); }
  if (a === 'loadfilter') { S.loadFilter = t.value; render(); }
  if (a === 'reqfilter') { S.reqFilter = t.value; render(); }
  if (a === 'fdriver') { S.fd = t.value; await reload(); }
  if (a === 'lfile' && t.files && t.files[0]) {
    S.upload = { name: t.files[0].name }; render();
    try { S.upload = await readLeadFile(t.files[0]); } catch (err) { S.upload = { error: err.message }; }
    render();
  }
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled || b.tagName === 'INPUT' || b.tagName === 'SELECT') return;
  const a = b.dataset.act, id = +b.dataset.id;
  if (a === 'logout') logout();
  if (a.startsWith('bl-')) { await billingClick(a, b, id); return; }
  if (a === 'bi-fy') {
    const now = todayIST(), month = +now.slice(5,7), year = +now.slice(0,4), currentStart = month >= 4 ? year : year - 1;
    const startYear = currentStart - (b.dataset.year === 'previous' ? 1 : 0);
    S.from = `${startYear}-04-01`; S.to = b.dataset.year === 'previous' ? `${startYear+1}-03-31` : now;
    S.preset = ''; await reload(); return;
  }
  if (a === 'fr-open') { setFranchise(id); if (curView() === 'franchises') { location.hash = 'overview'; } else { await reload(); } return; }
  if (a === 'fr-add-toggle') { S.frAdd = !S.frAdd; render(); }
  if (a === 'fr-add-ok') {
    const code = val('#fa-c').trim(), name = val('#fa-n').trim();
    if (!code || !name) { toast('Enter the franchise code and name.', true); return; }
    const people = ['warehouse', 'supervisor', 'driver'].map(role => ({ role, full_name: val('#fl-' + role + '-n').trim(), email: val('#fl-' + role + '-e').trim(), password: val('#fl-' + role + '-p'), vehicle_no: role === 'driver' ? val('#fl-driver-v').trim() : '' })).filter(p => p.full_name || p.email);
    const half = people.find(p => !p.full_name || !p.email);
    if (half) { toast('For the ' + ROLE_LOGIN[half.role].toLowerCase() + ', fill in both the name and the email, or leave that block empty.', true); return; }
    b.classList.add('busy');
    try {
      const fid = await rpc('hq_add_franchise', { p_code: code, p_name: name, p_district: val('#fa-d'), p_constituency: val('#fa-k') });
      let rows = [];
      if (people.length) {
        try { rows = (await loginsApi({ action: 'create', franchise_id: fid, people })).results; }
        catch (err) { rows = people.map(p => ({ role: p.role, full_name: p.full_name, email: p.email, ok: false, error: err.message })); }
      }
      S.creds = people.length ? { title: 'Logins for ' + name + ' (' + code.toUpperCase() + ')', rows } : null;
      S.frAdd = false; S.frEdit = null;
      await refresh();
      toast(people.length ? 'Franchise created. Save the passwords below.' : 'Franchise created. Add its people from Team.');
    } catch (err) { toast(err.message, true); }
    finally { b.classList.remove('busy'); render(); setTimeout(() => $('#cred') && $('#cred').scrollIntoView({ block: 'start' }), 0); }
  }
  if (a === 'creds-close') { S.creds = null; render(); }
  if (a === 'creds-copy') { const txt = credsText(); try { await navigator.clipboard.writeText(txt); toast('Copied. Paste it somewhere safe.'); } catch (err) { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('Copied. Paste it somewhere safe.'); } catch (e2) { toast('Could not copy. Use Download CSV.', true); } ta.remove(); } }
  if (a === 'creds-print') window.print();
  if (a === 'creds-csv' && S.creds) downloadFile('scrappy-logins.csv', csvLine(['Role', 'Name', 'Login email', 'Password', 'Log in at']) + '\n' + S.creds.rows.filter(r => r.ok).map(r => csvLine([ROLE_LOGIN[r.role] || r.role, r.full_name, r.email, r.password || '(chosen by HQ)', loginUrl(r.role)])).join('\n') + '\n');
  if (a === 'person-reset-ask') { S.resetAsk = b.dataset.id; render(); }
  if (a === 'person-reset-cancel') { S.resetAsk = null; render(); }
  if (a === 'person-reset') {
    const pw = ($('#rp-pw') || {}).value || '';
    if (pw && (pw.length < 8 || pw.length > 72)) { toast('A password must be 8 to 72 characters.', true); return; }
    const p = S.team.find(x => x.id === b.dataset.id); b.classList.add('busy');
    try { const r = await loginsApi({ action: 'reset_password', user_id: b.dataset.id, ...(pw ? { password: pw } : {}) }); S.creds = { title: (pw ? 'Password set for ' : 'New password for ') + (p ? p.full_name : 'the person'), rows: r.results }; S.resetAsk = null; }
    catch (err) { toast(err.message, true); }
    finally { b.classList.remove('busy'); render(); setTimeout(() => $('#cred') && $('#cred').scrollIntoView({ block: 'start' }), 0); }
  }
  if (a === 'fr-edit') { S.frEdit = id; render(); setTimeout(() => $('#fe-n') && $('#fe-n').scrollIntoView({ block: 'center' }), 0); }
  if (a === 'fr-edit-close') { S.frEdit = null; render(); }
  if (a === 'fr-save') { const ok = await act(b, () => rpc('hq_update_franchise', { p_id: id, p_code: val('#fe-c'), p_name: val('#fe-n'), p_district: val('#fe-d'), p_constituency: val('#fe-k'), p_active: val('#fe-a') === '1' }), c => c + ' saved.'); if (ok) { S.frEdit = null; render(); } }
  if (a === 'person-add-toggle') { S.personAdd = !S.personAdd; render(); }
  if (a === 'person-add-ok') {
    const f = val('#pa-f'); if (!f) { toast('Choose the franchise.', true); return; }
    if (!val('#pa-n').trim() || !val('#pa-e').trim()) { toast('Enter the name and the login email.', true); return; }
    b.classList.add('busy');
    try {
      const r = await loginsApi({ action: 'create', franchise_id: +f, people: [{ role: val('#pa-r'), full_name: val('#pa-n'), email: val('#pa-e'), password: val('#pa-pw'), phone: val('#pa-p'), territory: val('#pa-t'), vehicle_no: val('#pa-v') }] });
      S.creds = { title: 'New login', rows: r.results };
      if (r.results.every(x => x.ok)) { S.personAdd = false; toast('Login created. Save the password below.'); } else toast(r.results[0].error, true);
      await refresh();
    } catch (err) { toast(err.message, true); }
    finally { b.classList.remove('busy'); render(); setTimeout(() => $('#cred') && $('#cred').scrollIntoView({ block: 'start' }), 0); }
  }
  if (a === 'preset') { const p = b.dataset.p; S.preset = p; S.to = todayIST(); S.from = p === 'today' ? S.to : p === '7' ? addDays(S.to, -6) : p === '30' ? addDays(S.to, -29) : FAR_PAST; await reload(); }
  if (a === 'go') { if (b.dataset.v === 'loads') S.loadFilter = b.dataset.f || 'attention'; if (b.dataset.v === 'leads' && b.dataset.f === 'late') { S.lf.status = 'scheduled'; } if (b.dataset.v === 'leads' && (b.dataset.f === 'unassigned' || b.dataset.f === 'no_franchise' || b.dataset.f === 'failed')) { S.lf.status = b.dataset.f; } await go(b.dataset.v); }
  if (a === 'metric') { S.metric = b.dataset.m; render(); }
  /* leads */
  if (a === 'leadtab') { S.leadTab = b.dataset.t; await reload(); }
  if (a === 'lpick') {
    S.lsel = b.dataset.w === 'nofr' ? S.leads.filter(x => x.status === 'unassigned' && !x.franchise_code).map(x => x.lead_id) : [];
    if (b.dataset.w === 'nofr' && !S.lsel.length) toast('No leads are waiting to be given to a franchise. Leads uploaded with a franchise_code already went to that franchise.', true);
    render();
  }
  if (a === 'lgive') {
    const ids = S.lsel.filter(i => S.leads.some(x => x.lead_id === i && x.status === 'unassigned')), f = +S.lfr;
    if (!ids.length) { toast('Select at least one lead.', true); return; }
    if (!f) { toast('Choose a franchise.', true); return; }
    const ok = await act(b, () => rpc('hq_assign_leads_to_franchise', { p_lead_ids: ids, p_franchise: f }), r => r.count ? `${r.count} lead${r.count === 1 ? '' : 's'} given to ${r.franchise_code}. Its supervisor can now give them to drivers.` : `Those leads were already with ${r.franchise_code}.`);
    if (ok) S.lsel = [];
  }
  if (a === 'lead-cancel') { S.leadAct = { id, mode: 'cancel' }; render(); }
  if (a === 'lead-close') { S.leadAct = null; render(); }
  if (a === 'lead-cancel-ok') { const r = val('#cx-r').trim(); if (!r) { toast('Add a reason for cancelling.', true); return; } const ok = await act(b, () => rpc('hq_cancel_lead', { p_lead_id: id, p_reason: r }), c => `${c} cancelled.`); if (ok) { S.leadAct = null; render(); } }
  if (a === 'template') downloadFile('scrappy-lead-template.csv', csvLine(COLS) + '\n' + csvLine(['Meera S.', '9847012345', 'Flat 3B, Skyline Apts', 'Kakkanad', 'meera@okaxis', 'KKD', addDays(todayIST(), 1).split('-').reverse().join('-'), '11:30 AM', 'Iron, paper', '10.015900', '76.341900']) + '\n');
  if (a === 'upload-clear') { S.upload = null; render(); }
  if (a === 'import' && S.upload && S.upload.rows) {
    const U = S.upload; U.busy = true; render();
    try {
      const out = [];
      for (let i = 0; i < U.rows.length; i += 100) out.push(...await api('/rest/v1/lead_import', { method: 'POST', body: U.rows.slice(i, i + 100), headers: { Prefer: 'return=representation' } }));
      S.upload = { name: U.name, result: out, source: U.rows };
      await refresh(); toast(`${out.filter(x => x.status === 'created').length} leads created.`);
    } catch (err) { U.busy = false; U.error = err.message; toast(err.message, true); }
    render();
  }
  if (a === 'errors-csv' && S.upload && S.upload.result) {
    const bad = S.upload.result.filter(x => x.status === 'error');
    downloadFile('leads-to-fix.csv', csvLine(COLS.concat(['error'])) + '\n' + bad.map(x => csvLine(COLS.map(c => x[c]).concat([x.message]))).join('\n') + '\n');
  }
  /* bills */
  if (a === 'pick-bill') { S.billSel = id; render(); }
  if (a === 'pdf') { b.classList.add('busy'); try { window.open(await makePdf(id), '_blank', 'noopener'); } catch (err) { toast(err.message, true); } b.classList.remove('busy'); }
  /* loads */
  if (a === 'pick-load') { S.loadSel = id; render(); }
  if (a === 'resolve') { const n = val('#resnote').trim(); if (!n) { toast('Add a note explaining the decision.', true); return; } await act(b, () => rpc('resolve_flagged_load', { p_load_id: id, p_action: b.dataset.a, p_note: n }), r => r === 'reconciled' ? 'Accepted. The load is reconciled.' : 'Sent back for re-weighing.'); }
  /* stock */
  if (a === 'raise') { const k = num(val('#rq-k')); if (!val('#rq-f')) { toast('Choose the franchise this request is for.', true); return; } if (!(k > 0)) { toast('Enter the kg HQ needs.', true); return; } await act(b, () => rpc('raise_requirement', { p_item_id: +val('#rq-i'), p_required_kg: k, p_due_date: val('#rq-d') || null, p_note: val('#rq-n').trim() || null, p_franchise: val('#rq-f') ? +val('#rq-f') : null }), c => `Requirement ${c} raised.`); }
  if (a === 'req-cancel') { S.cancelReq = id; render(); setTimeout(() => $('#cnote') && $('#cnote').scrollIntoView({ block: 'center' }), 0); }
  if (a === 'req-cancel-close') { S.cancelReq = null; render(); }
  if (a === 'req-cancel-ok') { const n = val('#cnote').trim(); if (!n) { toast('Add a reason for cancelling.', true); return; } const ok = await act(b, () => rpc('cancel_requirement', { p_requirement_id: id, p_note: n }), 'Requirement cancelled.'); if (ok) { S.cancelReq = null; render(); } }
  if (a === 'stock-csv') {
    downloadFile(`scrappy-stock-${S.from}_to_${S.to}.csv`, csvLine(['Material', 'Opening kg', 'Received kg', 'Released to HQ kg', 'Closing kg', 'Value INR', 'HQ still needs kg']) + '\n' + S.stock.map(r => csvLine([r.item_name, num(r.opening_kg).toFixed(1), num(r.received_kg).toFixed(1), num(r.released_kg).toFixed(1), num(r.closing_kg).toFixed(1), Math.round(num(r.closing_value)), num(r.hq_open_need_kg).toFixed(1)])).join('\n') + '\n');
  }
  /* cash */
  if (a === 'pick-route') { S.cashSel = id; render(); }
  if (a === 'issue-float') { const amt = Math.round(num(val('#fl-a'))), dr = val('#fl-d'); if (!dr) { toast('Choose a driver.', true); return; } if (!(amt > 0)) { toast('Enter an amount.', true); return; } await act(b, () => rpc('issue_float', { p_driver_id: dr, p_amount: amt, p_note: null }), bal => `${rs(amt)} float issued. The driver now holds ${rs(bal)}.`); }
  if (a === 'dispute-open') { S.disputeAct = id; render(); }
  if (a === 'dispute-close') { S.disputeAct = null; render(); }
  if (a === 'dispute-ok') { const n = val('#dn').trim(); if (!n) { toast('Add a note explaining the decision.', true); return; } const ok = await act(b, () => rpc('hq_resolve_dispute', { p_settlement_id: id, p_decision: val('#dd'), p_note: n }), 'Decision recorded.'); if (ok) { S.disputeAct = null; render(); } }
  /* team and rates */
  if (a === 'person-edit') { S.editPerson = b.dataset.id; render(); setTimeout(() => $('#pe-n') && $('#pe-n').scrollIntoView({ block: 'center' }), 0); }
  if (a === 'person-close') { S.editPerson = null; render(); }
  if (a === 'person-save') { const p = S.team.find(x => x.id === b.dataset.id); const fn = p && p.source === 'kwd' ? 'hq_update_kwd_profile' : 'hq_update_profile'; const args = p && p.source === 'kwd' ? { p_id: b.dataset.id, p_full_name: val('#pe-n'), p_phone: val('#pe-p'), p_active: val('#pe-a') === '1' } : { p_id: b.dataset.id, p_full_name: val('#pe-n'), p_phone: val('#pe-p'), p_territory: val('#pe-t'), p_vehicle_no: val('#pe-v'), p_active: val('#pe-a') === '1', p_franchise: $('#pe-f') ? +val('#pe-f') : null }; const ok = await act(b, () => rpc(fn, args), n => `${n} updated.`); if (ok) { S.editPerson = null; render(); } }
  if (a === 'item-add-toggle') { S.addItem = !S.addItem; render(); }
  if (a === 'item-add-ok') { const r = num(val('#ni-r')); if (!val('#ni-n').trim()) { toast('Enter the material name.', true); return; } if (!(r > 0)) { toast('Enter the rate per kg.', true); return; } const ok = await act(b, () => rpc('hq_add_item', { p_name: val('#ni-n'), p_rate: r }), () => 'Material added.'); if (ok) { S.addItem = false; render(); } }
  if (a === 'item-remove-open') { S.removeItem = id; render(); setTimeout(() => document.querySelector('[data-act=item-remove-ok]') && document.querySelector('[data-act=item-remove-ok]').scrollIntoView({ block: 'center' }), 0); }
  if (a === 'item-remove-close') { S.removeItem = null; render(); }
  if (a === 'item-remove-ok') { const ok = await act(b, () => rpc('hq_set_item_active', { p_item_id: id, p_active: false }), n => n + ' removed.'); if (ok) { S.removeItem = null; render(); } }
  if (a === 'item-restore') { await act(b, () => rpc('hq_set_item_active', { p_item_id: id, p_active: true }), n => n + ' restored.'); }
  if (a === 'set-buy') { const r = num(val('#nb-' + id)); if (!(r > 0)) { toast('Enter the new price per kg.', true); return; } await act(b, () => rpc('hq_set_buy_rate', { p_item_id: id, p_rate: r }), n => `HQ now pays ₹${r} per kg for ${n}.`); }
  if (a === 'set-rate') { const r = num(val('#nr-' + id)); if (!(r > 0)) { toast('Enter the new rate per kg.', true); return; } await act(b, () => rpc('hq_set_rate', { p_item_id: id, p_rate: r }), n => `${n} rate changed to ₹${r} per kg.`); }
});

/* ---------- live updates: Supabase Realtime over a plain websocket, plus a 20 s refresh as a safety net ---------- */
let ws = null, wsBeat = null, wsRetry = null, wsRef = 0, refreshTimer = null;
const RT_TABLES = ['loads', 'bills', 'cash_ledger', 'load_weighings', 'hq_requirements', 'hq_releases', 'cash_settlements', 'leads', 'hq_audit', 'settlement_resolutions'];
let lastRefreshAt = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  const wait = Math.max(800, 15000 - (Date.now() - lastRefreshAt));
  refreshTimer = setTimeout(async () => { lastRefreshAt = Date.now(); try { await refresh(); rerenderIfIdle(); } catch (e) {} }, wait);
}
function rtSend(topic, event, payload) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ topic, event, payload, ref: String(++wsRef) })); }
function rtToken() { if (ws && ws.readyState === 1 && session) rtSend('realtime:hq', 'access_token', { access_token: session.access_token }); }
function rtConnect() {
  if (!session || ws) return;
  try { ws = new WebSocket(`${SUPABASE_URL.replace('https', 'wss')}/realtime/v1/websocket?apikey=${SUPABASE_KEY}&vsn=1.0.0`); } catch (e) { ws = null; return; }
  ws.onopen = () => {
    rtSend('realtime:hq', 'phx_join', { config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: RT_TABLES.map(t => ({ event: '*', schema: 'public', table: t })) }, access_token: session.access_token });
    clearInterval(wsBeat); wsBeat = setInterval(() => rtSend('phoenix', 'heartbeat', {}), 25000);
  };
  ws.onmessage = m => {
    let d; try { d = JSON.parse(m.data); } catch (e) { return; }
    if (d.event === 'phx_reply' && d.topic === 'realtime:hq') { const ok = d.payload && d.payload.status === 'ok'; if (ok !== S.wsOpen) { S.wsOpen = ok; rerenderIfIdle(); } }
    if (d.event === 'postgres_changes') scheduleRefresh();
  };
  ws.onclose = () => { clearInterval(wsBeat); ws = null; if (S.wsOpen) { S.wsOpen = false; rerenderIfIdle(); } if (session) { clearTimeout(wsRetry); wsRetry = setTimeout(rtConnect, 5000); } };
  ws.onerror = () => { try { ws.close(); } catch (e) {} };
}
function rtStop() { clearInterval(wsBeat); clearTimeout(wsRetry); const w = ws; ws = null; S.wsOpen = false; if (w) { w.onclose = null; try { w.close(); } catch (e) {} } }
setInterval(async () => { if (session && S.profile && document.visibilityState === 'visible' && Date.now() - lastRefreshAt > 25000) { lastRefreshAt = Date.now(); try { await refresh(); rerenderIfIdle(); } catch (e) {} } }, 30000);

/* ---------- login ---------- */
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
  window.__viewKey = null;
  rtStop();
  if (session) fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` } }).catch(() => {});
  session = null; store(SESSION_KEY, undefined); S.profile = null; S.prevOv = null; S.feed = [];
}
async function start() {
  $('#login').classList.add('hidden'); $('#shell').classList.remove('hidden');
  $('#app').innerHTML = '<div class="loading"><svg class="hop" viewBox="-4 -26 392 134" role="img" aria-label="Loading"><g class="h h0"><path d="M99.10 0.00L12.50 0.00A12.50 12.50 0 0 0 1.67 18.75L44.98 93.75A12.50 12.50 0 0 0 66.63 93.75L109.93 18.75A12.50 12.50 0 0 0 99.10 0.00Z"/></g><g transform="translate(141.6 0)"><g class="h h1"><circle cx="50" cy="50" r="50"/></g></g><g transform="translate(271.6 0)"><g class="h h2"><path d="M12.50 100.00L99.10 100.00A12.50 12.50 0 0 0 109.93 81.25L66.63 6.25A12.50 12.50 0 0 0 44.98 6.25L1.67 81.25A12.50 12.50 0 0 0 12.50 100.00Z"/></g></g></svg>Loading HQ…</div>';
  try {
    const p = await rest(`profiles?id=eq.${encodeURIComponent(session.user_id)}&select=id,full_name,role,active,is_super_admin`);
    const me = p && p[0];
    const isSuperAdmin = !!(me && me.active && me.role === 'super_admin' && me.is_super_admin);
    if (!me || !me.active || (SUPER_ADMIN_MODE ? !isSuperAdmin : me.role !== 'hq')) { logout(SUPER_ADMIN_MODE ? 'This login is not authorized for Super Admin.' : 'This dashboard is for HQ logins only.'); return; }
    S.profile = me;
    $('#business-nav').classList.toggle('hidden', !(me.role === 'super_admin' || (me.role === 'hq' && me.is_super_admin)));
    if (isSuperAdmin) { document.body.classList.add('super-admin-mode'); if (location.hash !== '#business' && !location.hash.startsWith('#sa-')) history.replaceState(null, '', location.pathname + location.search + '#business'); }
    $('#who-name').textContent = me.full_name; $('#who-role').textContent = isSuperAdmin ? 'Super Admin' : 'HQ'; $('#who-meta').textContent = '';
    api('/auth/v1/user').then(u => { if (u && u.email) $('#who-meta').textContent = u.email; }).catch(() => {});
    await refresh(); render(); if (!isSuperAdmin) rtConnect();
  } catch (e) { $('#app').innerHTML = `<div class="card pad"><b>Could not load the dashboard.</b><span class="muted">${esc(e.message)}</span><button class="btn" data-reload>Try again</button></div>`; }
}

/* ---------- look and feel: icons, screen-change animation, busy bar ---------- */
const NAV_ICONS = {"overview":"<rect x=\"3\" y=\"3\" width=\"7.5\" height=\"9\" rx=\"1.5\"/><rect x=\"13.5\" y=\"3\" width=\"7.5\" height=\"5.5\" rx=\"1.5\"/><rect x=\"13.5\" y=\"11.5\" width=\"7.5\" height=\"9.5\" rx=\"1.5\"/><rect x=\"3\" y=\"15\" width=\"7.5\" height=\"6\" rx=\"1.5\"/>","reconcile":"<path d=\"M12 3v18M5 7h14M5 7l-2.5 7a3 3 0 0 0 5 0L5 7zM19 7l-2.5 7a3 3 0 0 0 5 0L19 7z\"/>","inventory":"<path d=\"M12 2.5 3.5 7v10L12 21.5 20.5 17V7z\"/><path d=\"M3.5 7 12 11.5 20.5 7M12 11.5v10\"/>","requirements":"<path d=\"M8 3h8l1.5 2H20a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2.5z\"/><path d=\"M8 12l2.5 2.5L16 9\"/>","finance":"<path d=\"M3 7.5A2.5 2.5 0 0 1 5.5 5H18v3\"/><path d=\"M3 7.5V18a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5.5A2.5 2.5 0 0 1 3 7.5z\"/><circle cx=\"16.5\" cy=\"14.5\" r=\"1\"/>","franchises":"<path d=\"M3 10l1.5-5h15L21 10M3 10h18M3 10v10h18V10\"/><path d=\"M9 20v-6h6v6\"/>","leads":"<path d=\"M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z\"/><circle cx=\"12\" cy=\"9.5\" r=\"2.5\"/>","pickups":"<path d=\"M6 3h12l2 4v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7z\"/><path d=\"M4 7h16M9 11a3 3 0 0 0 6 0\"/>","loads":"<path d=\"M2.5 6.5h11v9h-11zM13.5 9.5h4l3 3v3h-7z\"/><circle cx=\"7\" cy=\"17.5\" r=\"1.8\"/><circle cx=\"17\" cy=\"17.5\" r=\"1.8\"/>","stock":"<path d=\"M12 2.5 3.5 7v10L12 21.5 20.5 17V7z\"/><path d=\"M3.5 7 12 11.5 20.5 7M12 11.5v10\"/>","cash":"<path d=\"M3 7.5A2.5 2.5 0 0 1 5.5 5H18v3\"/><path d=\"M3 7.5V18a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5.5A2.5 2.5 0 0 1 3 7.5z\"/><circle cx=\"16.5\" cy=\"14.5\" r=\"1\"/>","team":"<circle cx=\"9\" cy=\"8\" r=\"3.2\"/><path d=\"M3 20a6 6 0 0 1 12 0M16 4.8a3.2 3.2 0 0 1 0 6.4M18 14.5a6 6 0 0 1 3 5.5\"/>","rates":"<path d=\"M3 12V4h8l10 10-8 8z\"/><circle cx=\"7.5\" cy=\"8.5\" r=\"1.3\"/>","activity":"<path d=\"M3 12h4l3-8 4 16 3-8h4\"/>","billing":"<path d=\"M6 3h12v18l-3-2-3 2-3-2-3 2z\"/><path d=\"M9 8h6M9 12h6\"/>"};
document.querySelectorAll('nav a[data-view]').forEach(a => { const d = NAV_ICONS[a.dataset.view]; if (d) a.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>'); });
function busyBar(on) { const b = document.getElementById('topbar'); if (!b) return; b.classList.remove('on'); if (on) { void b.offsetWidth; b.classList.add('on'); } }
function shake() { const f = document.getElementById('login-form'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }
document.addEventListener('click', e => {
  if (e.target.closest('.btn,.tab') && navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
  const pw = e.target.closest('[data-pw]');
  if (pw) { const i = document.getElementById('password'), show = i.type === 'password'; i.type = show ? 'text' : 'password'; pw.textContent = show ? 'Hide' : 'Show'; pw.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); }
});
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
document.addEventListener('visibilitychange', checkSession);
/* lets the phone install this page as an app (full screen, no address bar) */
if ('serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('../sw.js').catch(() => {}); });
function logout(msg) { logoutLocal(msg); fetch('/logout/', {method:'POST'}).catch(()=>{}).finally(()=>location.replace('/login/' + (typeof msg === 'string' && msg ? '?m=' + encodeURIComponent(msg) : ''))); }
session && session.access_token ? start() : logout();

document.addEventListener('click', event => {
  if (event.target.closest('[data-reload]')) location.reload();
});
