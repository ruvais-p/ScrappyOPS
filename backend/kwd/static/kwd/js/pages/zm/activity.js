/* Staff activity: what each person did on a day, including work at home (status updates, follow-ups, contacts) that is not
   a visit. A ZM sees their TSOs; Head Office sees every TSO and ZM. */
import { html, raw, supabase, errText } from '../../core.js'
import { Loading, Empty, Icon, PageHead, Avatar, Stat } from '../../ui.js'
import { istDate, addDays, fmtDate, fmtTime, FLAG_TEXT } from '../../lib.js'
import { loadTeam, istStartISO } from '../../kit.js'
import { TRAVEL_MODES } from '../../expenses.js'

const ROLE = { tso: 'TSO', zonal_manager: 'ZM' }
const MODE = { visit: 'Visit', call: 'Call', whatsapp: 'WhatsApp', email: 'Email' }
const cut = (t, n = 140) => (t && t.length > n ? t.slice(0, n - 1) + '…' : t || '')

// one person's day in a line: how they worked and where they are now
function dayLine(fd) {
  if (!fd) return html`<span class="muted">Day not started</span>`
  const mode = fd.work_mode === 'home' && !fd.route_at ? html`<span class="pill">At home</span>` : fd.work_mode === 'home' ? html`<span class="pill">Home, then route</span>` : html`<span class="pill ok">Field</span>`
  return html`${mode} <span class="small">${fmtTime(fd.start_at)}${fd.route_at ? ` · route ${fmtTime(fd.route_at)}` : ''}${fd.end_at ? ` – ${fmtTime(fd.end_at)}` : ' · working'}</span>`
}

function timeline(p, a) {
  const items = []
  const fd = a.fd
  if (fd) {
    items.push({ at: fd.start_at, title: fd.work_mode === 'home' ? 'Started work at home' : `Started the day in the field · ${TRAVEL_MODES[fd.travel_mode].short}`,
      sub: fd.work_mode !== 'home' && fd.start_odo != null ? `Odometer ${fd.start_odo.toLocaleString('en-IN')} km` : '', icon: 'clock' })
    if (fd.route_at) items.push({ at: fd.route_at, title: `Went to route · ${TRAVEL_MODES[fd.travel_mode].short}`, sub: fd.start_odo != null ? `Odometer ${fd.start_odo.toLocaleString('en-IN')} km` : '', icon: 'pin' })
    if (fd.end_at) items.push({ at: fd.end_at, title: 'Ended the day', sub: fd.odo_km != null ? `${fd.odo_km} km on the odometer` : '', icon: 'check', act: 'claim', id: fd.id, cta: 'TA / DA request' })
  }
  a.visits.forEach((v) => items.push({ at: v.check_in_at, title: `Visit · ${v.lsgds && v.lsgds.name}`, icon: 'pin', act: 'lsgd', id: v.lsgd_id,
    sub: v.details_at ? cut(v.discussion) : 'Details not added yet', pills: [...v.fraud_flags.map((f) => [FLAG_TEXT[f] || f, 'warn']), ...(v.zm_status === 'rejected' ? [['Rejected', 'bad']] : v.zm_status === 'verified' ? [['Verified', 'ok']] : [])] }))
  a.updates.forEach((u) => items.push({ at: u.created_at, title: `Status update · ${u.lsgds && u.lsgds.name}`, icon: 'message', act: 'lsgd', id: u.lsgd_id,
    sub: `${MODE[u.mode] || u.mode} on ${fmtDate(u.happened_on)} · ${cut(u.discussion)}${u.outcome ? ` · Next: ${u.outcome}` : ''}` }))
  a.fus.forEach((f) => items.push({ at: f.done_at, title: `Follow-up closed · ${f.lsgds && f.lsgds.name}`, icon: 'followup', act: 'lsgd', id: f.lsgd_id, sub: `${MODE[f.mode] || f.mode}${f.done_note ? ` · ${cut(f.done_note)}` : ''}` }))
  a.contacts.forEach((c) => items.push({ at: c.created_at, title: `Contact added · ${c.name}`, icon: 'user', act: 'lsgd', id: c.lsgd_id, sub: `${c.designation} · ${c.lsgds && c.lsgds.name}` }))
  items.sort((x, y) => x.at.localeCompare(y.at))
  return html`<section class="card">
    <div class="row"><div class="who-cell grow">${Avatar(p.full_name, 36)}<div><b>${p.full_name}</b><div class="muted small">${ROLE[p.role] || ''} · ${fmtDate(a.date)}</div></div></div>
      <button class="icon-btn" data-act="pick" data-id="" aria-label="Close">${Icon('x', 18)}</button></div>
    ${items.length === 0 ? html`<p class="muted">Nothing recorded on this day.</p>` : html`<ul class="trail">${items.map((i) => html`<li>
      <b>${fmtTime(i.at)}</b> · ${i.title}
      ${i.pills && i.pills.length ? html` ${i.pills.map(([t, tone]) => html`<span class="pill tiny ${tone}">${t}</span>`)}` : ''}
      ${i.sub ? html`<div class="small muted">${i.sub}</div>` : ''}
      ${i.act ? html`<button class="link small" data-act="${i.act}" data-id="${i.id}">${i.cta || 'Open LSGD'}</button>` : ''}
    </li>`)}</ul>`}
  </section>`
}

export default {
  state: () => {
    const today = istDate()
    return { people: null, date: today, data: null, sel: '', role: '', q: '', err: '' }
  },
  async init() {
    const { profile } = this.ctx
    if (profile.role === 'head_office') {
      const { data, error } = await supabase.from('profiles').select('id, full_name, email, role, manager_id, is_active')
        .in('role', ['tso', 'zonal_manager']).eq('is_active', true).order('full_name')
      if (error) return this.set({ err: errText(error) })
      this.set({ people: data })
    } else {
      const { team } = await loadTeam(profile)
      this.set({ people: team.filter((t) => t.is_active).map((t) => ({ ...t, role: 'tso' })) })
    }
    await this.actions.load.call(this)
  },
  view(S, ctx) {
    if (S.err) return html`<p class="error">${S.err}</p>`
    if (!S.people) return Loading('Loading staff…')
    const ho = ctx.profile.role === 'head_office'
    const today = istDate()
    const q = S.q.trim().toLowerCase()
    const people = S.people.filter((p) => (!S.role || p.role === S.role) && (!q || (p.full_name || '').toLowerCase().includes(q)))
    const d = S.data
    const of = (p) => d && d.by[p.id]
    const rows = people.map((p) => ({ p, a: of(p) || { fd: null, visits: [], updates: [], fus: [], contacts: [] } }))
    const started = rows.filter((r) => r.a.fd).length
    const home = rows.filter((r) => r.a.fd && r.a.fd.work_mode === 'home' && !r.a.fd.route_at).length
    const total = (k) => rows.reduce((s, r) => s + r.a[k].length, 0)
    const selP = S.sel && S.people.find((p) => p.id === S.sel)
    return html`${PageHead({ label: ho ? 'Head Office · staff' : 'Your team', title: ho ? 'Staff activity' : 'Team activity',
        sub: 'What each person did on a day, including work at home: status updates, follow-ups and contacts.' })}
      <div class="toolbar">
        <div class="row" style="gap:6px">
          <button class="btn sm" data-act="shift" data-n="-1" aria-label="Previous day">${Icon('left', 16)}</button>
          <input type="date" data-bind="date" data-change="dateSet" value="${S.date}" max="${today}" aria-label="Day">
          <button class="btn sm" data-act="shift" data-n="1" ${S.date >= today ? raw('disabled') : ''} aria-label="Next day">${Icon('right', 16)}</button>
          ${S.date !== today ? html`<button class="btn sm" data-act="today">Today</button>` : ''}
        </div>
        <div class="search">${Icon('search', 18)}<input placeholder="Search name" data-bind="q" data-live value="${S.q}"></div>
        ${ho ? html`<div class="seg">${[['', 'All'], ['tso', 'TSOs'], ['zonal_manager', 'ZMs']].map(([k, l]) => html`<button class="${S.role === k ? 'on' : ''}" data-act="role" data-k="${k}">${l}</button>`)}</div>` : ''}
      </div>
      ${!d ? Loading('Loading the day…') : html`
        <div class="stats">
          ${Stat({ lead: true, label: 'Started the day', value: `${started}/${rows.length}`, sub: `${home} working from home` })}
          ${Stat({ label: 'Visits', value: total('visits') })}
          ${Stat({ label: 'Status updates', value: total('updates'), sub: 'Earlier work, calls, messages' })}
          ${Stat({ label: 'Follow-ups closed', value: total('fus'), sub: `${total('contacts')} contacts added` })}
        </div>
        ${selP ? timeline(selP, { ...(of(selP) || { fd: null, visits: [], updates: [], fus: [], contacts: [] }), date: S.date }) : ''}
        ${rows.length === 0 ? Empty(ho ? 'No active TSOs or ZMs.' : 'No TSOs report to you yet.') : html`<div class="table-wrap"><table>
          <thead><tr><th>Name</th><th>Day</th><th class="num">Visits</th><th class="num">Status updates</th><th class="num">Follow-ups closed</th><th class="num">Contacts added</th><th></th></tr></thead>
          <tbody>${rows.map(({ p, a }) => html`<tr style="cursor:pointer${S.sel === p.id ? ';background:var(--wash)' : ''}" data-act="pick" data-id="${p.id}">
            <td><div class="who-cell">${Avatar(p.full_name, 30)}<div><b>${p.full_name}</b>${ho ? html`<div class="muted small">${ROLE[p.role]}</div>` : ''}</div></div></td>
            <td>${dayLine(a.fd)}</td>
            <td class="num">${a.visits.length || html`<span class="muted">0</span>`}</td>
            <td class="num">${a.updates.length || html`<span class="muted">0</span>`}</td>
            <td class="num">${a.fus.length || html`<span class="muted">0</span>`}</td>
            <td class="num">${a.contacts.length || html`<span class="muted">0</span>`}</td>
            <td class="num"><span class="link small">Timeline</span></td></tr>`)}</tbody></table></div>`}
        <p class="muted small">"At home" days record only the start and end time and location. "Home, then route" means they went out later and recorded their odometer then. Click a row for the timeline.</p>`}
`
  },
  actions: {
    async load() {
      const ids = this.S.people.map((p) => p.id)
      const day = this.S.date, from = istStartISO(day), to = istStartISO(addDays(day, 1))
      this.set({ data: null })
      if (!ids.length) return this.set({ data: { by: {} } })
      const [fd, v, u, f, c] = await Promise.all([
        supabase.from('field_days').select('*').eq('day', day).in('tso_id', ids),
        supabase.from('visits').select('id, tso_id, lsgd_id, check_in_at, fraud_flags, zm_status, details_at, discussion, lsgds(name)').in('tso_id', ids).gte('check_in_at', from).lt('check_in_at', to).order('check_in_at'),
        supabase.from('lsgd_updates').select('id, tso_id, lsgd_id, created_at, happened_on, mode, discussion, outcome, lsgds(name)').in('tso_id', ids).gte('created_at', from).lt('created_at', to),
        supabase.from('followups').select('id, assigned_to, lsgd_id, done_at, done_note, mode, lsgds(name)').in('assigned_to', ids).gte('done_at', from).lt('done_at', to),
        supabase.from('contacts').select('id, created_by, lsgd_id, created_at, name, designation, lsgds(name)').in('created_by', ids).gte('created_at', from).lt('created_at', to),
      ])
      const e = [fd, v, u, f, c].find((x) => x.error)
      if (e) return this.set({ err: errText(e.error) })
      if (day !== this.S.date) return
      const by = {}
      const slot = (id) => (by[id] ||= { fd: null, visits: [], updates: [], fus: [], contacts: [] })
      fd.data.forEach((x) => { slot(x.tso_id).fd = x })
      v.data.forEach((x) => slot(x.tso_id).visits.push(x))
      u.data.forEach((x) => slot(x.tso_id).updates.push(x))
      f.data.forEach((x) => slot(x.assigned_to).fus.push(x))
      c.data.forEach((x) => slot(x.created_by).contacts.push(x))
      this.set({ data: { by } })
    },
    shift(el) {
      const next = addDays(this.S.date, Number(el.dataset.n))
      if (next > istDate()) return
      this.set({ date: next }); this.actions.load.call(this)
    },
    today() { this.set({ date: istDate() }); this.actions.load.call(this) },
    dateSet(el) { if (el.value && el.value <= istDate()) { this.set({ date: el.value }); this.actions.load.call(this) } },
    role(el) { this.set({ role: el.dataset.k }) },
    pick(el) { this.set({ sel: el.dataset.id === this.S.sel ? '' : el.dataset.id }); window.scrollTo(0, 0) },
    lsgd(el) { this.ctx.go('lsgd', { lsgdId: el.dataset.id, back: 'activity' }) },
    claim(el) { this.ctx.go('claims', { dayId: el.dataset.id }) },
  },
}
