/* Reports: every Excel report in one place, for a Zonal Manager (their team) and Head Office (everyone, and franchisees).
   The same page opens from staff monitoring and from the franchise module. */
import { html, raw, supabase, errText, toast } from '../core.js'
import { Loading, Icon, PageHead } from '../ui.js'
import { istDate } from '../lib.js'
import { loadTeam, options, errLine } from '../kit.js'
import { presets } from './report.js'

const ROLE = { tso: 'TSO', zonal_manager: 'ZM' }

const STAFF_REPORTS = [
  ['place', 'Panchayat visit report', 'Place by place: 1st visit, 2nd visit and follow-up calls with the feedback each time, places covered on each date, and which places to focus on or avoid.'],
  ['work', 'Work and TA / DA report', 'Summary, daily activity, TA / DA register, bills, visits, status updates, follow-ups and pipeline.'],
]
const button = (S, k, label = 'Download Excel', off = false) => html`<button class="btn primary" ${S.busy || off ? raw('disabled') : ''} data-act="${k}">${Icon('download', 18)} ${S.busy === k ? 'Preparing…' : label}</button>`

const picked = (S) => S.lsgds.filter((l) => (!S.lDistrict || String(l.district_id) === S.lDistrict)
  && (!S.lTso || (S.lTso === 'none' ? !l.assigned_tso : l.assigned_tso === S.lTso)))

function staffCard(S) {
  const today = istDate()
  return html`<section class="card">
    <h2 style="margin-top:0">Staff work</h2>
    <div class="chips">${presets(today).map(([l, f, t]) => html`<button class="chip${S.from === f && S.to === t ? ' on' : ''}" data-act="preset" data-f="${f}" data-t="${t}">${l}</button>`)}</div>
    <div class="grid2">
      <label>From<input type="date" data-bind="from" data-live value="${S.from}" max="${S.to}"></label>
      <label>To<input type="date" data-bind="to" data-live value="${S.to}" max="${today}"></label>
      <label>Staff<select data-bind="who" data-live>${options([['', `Everyone (${S.people.length})`],
        ...S.people.map((p) => [p.id, `${p.full_name || p.email} · ${ROLE[p.role] || ''}${p.is_active ? '' : ' · inactive'}`])], S.who)}</select></label>
    </div>
    ${errLine(S.err1)}
    ${STAFF_REPORTS.map(([k, title, sub]) => html`<div class="row wrap" style="padding:14px 0 2px;gap:12px;border-top:1px solid var(--line);margin-top:12px">
      <div class="grow" style="min-width:220px"><b>${title}</b><div class="muted small">${sub}</div></div>${button(S, k, 'Download Excel', !S.people.length)}</div>`)}
  </section>`
}

function lsgdCard(S) {
  const tsos = [...new Map(S.lsgds.filter((l) => l.assigned_tso).map((l) => [l.assigned_tso, (l.tso && l.tso.full_name) || 'TSO'])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const districts = [...new Map(S.lsgds.map((l) => [String(l.district_id), l.districts.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const n = picked(S).length
  return html`<section class="card">
    <h2 style="margin-top:0">LSGD status</h2>
    <p class="muted small">Where every LSGD stands today, whether or not it was visited: deal stage, contacts, last conversation and next follow-up.</p>
    <div class="grid2">
      <label>Assigned TSO<select data-bind="lTso" data-live>${options([['', 'All TSOs'], ...tsos, ['none', 'Not assigned']], S.lTso)}</select></label>
      <label>District<select data-bind="lDistrict" data-live>${options([['', 'All districts'], ...districts], S.lDistrict)}</select></label>
      <label>Report<select data-bind="lFull" data-live>${options([['', 'Latest status'], ['1', 'Full history (every change ever made)']], S.lFull)}</select></label>
    </div>
    ${errLine(S.err2)}
    ${button(S, 'lsgd', `Download Excel · ${n} LSGDs`, !n)}
  </section>`
}

const franchiseCard = (S) => html`<section class="card">
    <h2 style="margin-top:0">Franchise</h2>
    <p class="muted small">Sales, leads, stock, presentations and targets, all dates.</p>
    <div class="grid2"><label>Franchisee<select data-bind="fid" data-live>${options([['', 'All franchisees'], ...S.frs.map((f) => [f.id, f.business_name])], S.fid)}</select></label></div>
    ${errLine(S.err3)}
    ${button(S, 'franchise')}
  </section>`

// runs one download at a time; `slot` is where its error shows
async function run(sc, key, slot, fn) {
  sc.set({ busy: key, [slot]: '' })
  try { toast(await fn()) } catch (e) { sc.set({ [slot]: errText(e) }) } finally { sc.set({ busy: '' }) }
}

export default {
  state: () => {
    const p = presets(istDate())[0]
    return { people: null, lsgds: [], frs: [], err: '', from: p[1], to: p[2], who: '', lTso: '', lDistrict: '', lFull: '', fid: '', busy: '', err1: '', err2: '', err3: '' }
  },
  async init() {
    const { profile } = this.ctx, ho = profile.role === 'head_office'
    const [people, lsgds, frs] = await Promise.all([
      ho ? supabase.from('profiles').select('id, full_name, email, role, is_active').in('role', ['tso', 'zonal_manager']).order('full_name')
        : loadTeam(profile).then(({ team }) => ({ data: [...team.map((t) => ({ ...t, role: 'tso' })), { ...profile, full_name: `${profile.full_name} (me)` }] })),
      supabase.from('lsgds').select('id, name, type, district_id, assigned_tso, districts(name), tso:profiles!lsgds_assigned_tso_fkey(full_name)').order('name'),
      ho ? supabase.from('fr_franchises').select('id, business_name').order('business_name') : { data: [] },
    ])
    const bad = [people, lsgds, frs].find((r) => r.error)
    if (bad) return this.set({ err: errText(bad.error) })
    this.set({ people: people.data, lsgds: lsgds.data, frs: frs.data })
  },
  view(S, ctx) {
    const ho = ctx.profile.role === 'head_office'
    const franchise = ho ? franchiseCard(S) : ''
    return html`${PageHead({ label: ho ? 'Head Office' : 'My zone', title: 'Reports', sub: 'Every Excel report in one place. Choose what you need and download it.' })}
      ${S.err ? html`<p class="error">${S.err}</p>` : !S.people ? Loading('Loading reports…')
        // in the franchise module the franchise report comes first
        : ctx.data ? html`${franchise}${staffCard(S)}${lsgdCard(S)}` : html`${staffCard(S)}${lsgdCard(S)}${franchise}`}`
  },
  actions: {
    preset(el) { this.set({ from: el.dataset.f, to: el.dataset.t }) },
    place() {
      const S = this.S, p = period(this)
      if (p) return run(this, 'place', 'err1', async () => {
        const { downloadPlaceReport } = await import('../placeReport.js')
        const r = await downloadPlaceReport({ ...p, from: S.from, to: S.to })
        return `Excel downloaded · ${r.places} places, ${r.visits} visits`
      })
    },
    work() {
      const S = this.S, p = period(this)
      if (p) return run(this, 'work', 'err1', async () => {
        const { downloadReport } = await import('../report.js')
        const r = await downloadReport({ from: S.from, to: S.to, staffIds: p.staff.map((x) => x.id), by: p.by, title: `Scrappy Innovations · Work and TA/DA report · ${p.who}`, fileLabel: `Work-${p.who}` })
        return `Excel downloaded · ${r.visits} visits, ${r.days} days`
      })
    },
    lsgd() {
      const S = this.S, lsgds = picked(S), one = lsgds[0]
      const tsoName = !S.lTso ? 'All TSOs' : S.lTso === 'none' ? 'Not assigned' : (one && one.tso && one.tso.full_name) || 'TSO'
      return run(this, 'lsgd', 'err2', async () => {
        const { downloadLsgdReport } = await import('./zm/lsgdreport.js')
        const r = await downloadLsgdReport({ lsgds, tsoName, full: !!S.lFull, by: this.ctx.profile.full_name })
        return `Excel downloaded · ${r.lsgds} LSGDs${S.lFull ? ` · ${r.entries} history entries` : ''}`
      })
    },
    franchise() {
      const S = this.S, f = S.frs.find((x) => x.id === S.fid)
      return run(this, 'franchise', 'err3', async () => {
        const { downloadFranchiseReport } = await import('../frReport.js')
        await downloadFranchiseReport({ franchiseIds: f ? [f.id] : null, title: f ? f.business_name : 'All franchisees' })
        return 'Excel downloaded'
      })
    },
  },
}

// the chosen staff, or null (with a message) when the dates are wrong
function period(sc) {
  const S = sc.S, { profile } = sc.ctx
  if (!S.from || !S.to || S.from > S.to) { sc.set({ err1: 'Pick a valid date range.' }); return null }
  const staff = S.who ? S.people.filter((p) => p.id === S.who) : S.people
  const who = !S.who ? (profile.role === 'head_office' ? 'All staff' : 'My team') : (staff[0].full_name || staff[0].email).replace(/ \(me\)$/, '')
  return { staff, who, by: profile.full_name }
}
