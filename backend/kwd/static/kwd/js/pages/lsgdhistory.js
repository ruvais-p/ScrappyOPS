/* An LSGD's change history (from the audit log via the lsgd_history call) and its "where things stand" summary.
   Shown on the LSGD page to everyone who can open it, so a ZM or Head Office can see every add, edit and delete a TSO made. */
import { html } from '../core.js'
import { LSGD_TYPES, INTEREST, stageLabel, fmtDate, fmtTime } from '../lib.js'

const MODE = { visit: 'Visit', call: 'Call', whatsapp: 'WhatsApp', email: 'Email' }
const ROLE = { tso: 'TSO', zonal_manager: 'ZM', head_office: 'Head Office' }
const LABEL = {
  name: 'Name', type: 'Type', district_id: 'District', assigned_tso: 'TSO', office_lat: 'Office location', office_lng: 'Office location',
  designation: 'Designation', phone: 'Mobile', email: 'Email', is_decision_maker: 'Decision maker', verified_at: 'Verified',
  financial_year: 'Year', stage: 'Stage', expected_units: 'Units', probability: 'Chance %', expected_close: 'Expected order', plan_project_no: 'Plan project no.',
  work_order_no: 'Work order no.', lost_reason: 'Lost reason', due_on: 'Due', mode: 'How', notes: 'Note', contact_id: 'With', assigned_to: 'Assigned to',
  done_at: 'Done', done_note: 'Result', happened_on: 'Date', contact_ids: 'People', discussion: 'What they said', outcome: 'Next step',
  interest_level: 'Interest', next_followup_on: 'Next follow-up', details_at: 'Details added', zm_status: 'ZM review', zm_remark: 'ZM remark',
  ho_remark: 'HO remark', check_in_at: 'Checked in', ho_signed_at: 'HO signed off',
}
export const HISTORY_KINDS = [['', 'All'], ['contacts', 'Contacts'], ['opportunities', 'Deal'], ['talk', 'Updates & visits'], ['followups', 'Follow-ups'], ['lsgds', 'LSGD details']]
const kindOf = (t) => (t === 'lsgd_updates' || t === 'visits' ? 'talk' : t)

function val(k, v, names, districts) {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '—'
  if (k === 'stage') return stageLabel(v)
  if (k === 'mode') return MODE[v] || v
  if (k === 'type') return LSGD_TYPES[v] || v
  if (k === 'interest_level') return INTEREST[v - 1] || String(v)
  if (k === 'district_id') return districts[String(v)] || String(v)
  if (['assigned_tso', 'assigned_to', 'contact_id'].includes(k)) return names[v] || 'someone removed'
  if (k === 'contact_ids') return v.map((id) => names[id] || 'someone removed').join(', ')
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (k === 'verified_at' || k === 'ho_signed_at' || k === 'details_at' || k === 'done_at' || k === 'check_in_at') return `${fmtDate(v)} ${fmtTime(v)}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return fmtDate(v)
  return String(v)
}

// "Stage: First meeting → Proposal sent" for each changed field (lat and lng shown once as the office location)
function changes(e, names, districts) {
  const keys = Object.keys(e.after || {}).filter((k) => k !== 'office_lng' || !('office_lat' in e.after))
  return keys.map((k) => k === 'office_lat' || k === 'office_lng' ? 'Office location changed'
    : `${LABEL[k] || k}: ${val(k, e.before[k], names, districts)} → ${val(k, e.after[k], names, districts)}`)
}

const said = (l) => [l.discussion ? `What they said: ${l.discussion}` : '', l.outcome ? `Next step: ${l.outcome}` : '']

// one history entry in words: [title, detail lines]. Used by the page and by the Excel report.
export function describe(e, names = {}, districts = {}) {
  const l = e.label || {}, a = e.action, v = (k, x = l[k]) => val(k, x, names, districts)
  const out = (title, lines = []) => [title, lines.filter(Boolean)]
  switch (e.table) {
    case 'contacts':
      if (a === 'INSERT') return out(`Added contact ${l.name}`, [[l.designation, l.phone, l.email, l.is_decision_maker ? 'decision maker' : ''].filter(Boolean).join(' · ')])
      if (a === 'DELETE') return out(`Deleted contact ${l.name}`, [[l.designation, l.phone].filter(Boolean).join(' · ')])
      if (e.after.verified_at && !e.before.verified_at && Object.keys(e.after).length === 1) return out(`Confirmed ${l.name} by phone`)
      return out(`Edited contact ${l.name}`, changes(e, names, districts))
    case 'opportunities':
      if (a === 'INSERT') return out(`Deal ${l.financial_year} started`, [`${v('stage')} · ${l.expected_units || 0} units · ${l.probability}% chance`])
      if (a === 'DELETE') return out(`Deal ${l.financial_year} removed`)
      return out(e.after.stage ? `Deal moved to ${v('stage', e.after.stage)}` : `Deal ${l.financial_year} changed`, changes(e, names, districts))
    case 'followups':
      if (a === 'INSERT') return out(`Follow-up set for ${v('due_on')}`, [`${v('mode')}${l.contact_id ? ` with ${v('contact_id')}` : ''}${l.notes ? ` · ${l.notes}` : ''}`])
      if (a === 'DELETE') return out(`Follow-up for ${v('due_on')} removed`)
      if (e.after.done_at) return out(`Follow-up done (${v('mode')})`, [l.done_note ? `Result: ${l.done_note}` : ''])
      return out('Follow-up changed', changes(e, names, districts))
    case 'lsgd_updates':
      if (a === 'INSERT') return out(`Status update · ${v('mode')} on ${v('happened_on')}`, [
        l.contact_ids && l.contact_ids.length ? `With ${v('contact_ids')}` : '', ...said(l), l.interest_level ? `Interest: ${v('interest_level')}` : ''])
      if (a === 'DELETE') return out('Status update deleted', [l.discussion])
      return out('Status update changed', changes(e, names, districts))
    case 'visits':
      if (a === 'INSERT') return out('Checked in for a visit')
      if (a === 'DELETE') return out('Visit deleted')
      if (e.after.details_at && !e.before.details_at) return out('Visit details added', [...said(l), l.interest_level ? `Interest: ${v('interest_level')}` : ''])
      if (e.after.zm_status) return out(`Visit review: marked ${e.after.zm_status}`, [l.zm_remark])
      if (e.after.ho_signed_at) return out('Head Office signed off the visit', [l.ho_remark])
      return out('Visit changed', changes(e, names, districts))
    case 'lsgds':
      if (a === 'INSERT') return out('LSGD added')
      if (a === 'DELETE') return out('LSGD deleted')
      return out('LSGD details changed', changes(e, names, districts))
  }
  return out(`${e.table} ${String(a).toLowerCase()}`)
}

export const actorText = (e) => `${e.actor_name || 'System'}${e.actor_role ? ` (${ROLE[e.actor_role] || e.actor_role})` : ''}`

export function HistoryList(h, kind, limit) {
  const list = h.entries.filter((e) => !kind || kindOf(e.table) === kind)
  if (!list.length) return html`<p class="muted">Nothing recorded yet.</p>`
  return html`<ul class="trail">${list.slice(0, limit).map((e) => {
    const [title, lines] = describe(e, h.names, h.districts)
    return html`<li>
      <b>${fmtDate(e.at)} ${fmtTime(e.at)}</b> · ${title}
      <span class="muted small"> · ${actorText(e)}</span>
      ${lines.map((t) => html`<div class="small">${t}</div>`)}
    </li>`
  })}</ul>
  ${list.length > limit ? html`<button class="btn sm" data-act="histMore">Show more (${list.length - limit} older)</button>` : ''}`
}

// where things stand: the latest conversation (visit with details or status update), the next follow-up and the deal
export function StatusSummary(d, opp) {
  const talks = [
    ...d.visits.filter((v) => v.details_at).map((v) => ({ on: v.check_in_at, how: 'Visit', who: v.tso && v.tso.full_name, said: v.discussion, next: v.outcome,
      people: (v.visit_contacts || []).map((x) => x.contacts && x.contacts.name).filter(Boolean) })),
    ...d.updates.map((u) => ({ on: u.happened_on, how: MODE[u.mode] || u.mode, who: u.person && u.person.full_name, said: u.discussion, next: u.outcome,
      people: (u.contact_ids || []).map((id) => (d.contacts.find((c) => c.id === id) || {}).name).filter(Boolean) })),
  ].sort((a, b) => String(b.on).localeCompare(String(a.on)))
  const last = talks[0], fu = d.fus[0]
  return html`<section class="card">
    <h2>Current status</h2>
    <div class="kv">
      <div><span>Deal</span><b>${opp ? stageLabel(opp.stage) : 'No deal yet'}</b></div>
      <div><span>Last contact</span><b>${last ? `${fmtDate(last.on)} · ${last.how}` : 'None recorded'}</b></div>
      <div><span>Next follow-up</span><b>${fu ? `${fmtDate(fu.due_on)} · ${MODE[fu.mode] || fu.mode}` : 'None set'}</b></div>
      <div><span>Contacts</span><b>${d.contacts.length}${d.contacts.some((c) => c.verified_at) ? ` (${d.contacts.filter((c) => c.verified_at).length} verified)` : ''}</b></div>
    </div>
    ${last ? html`<div class="notice info" style="margin-bottom:0">
      <div class="small muted">${last.who || ''}${last.people.length ? ` talked to ${last.people.join(', ')}` : ''}</div>
      <div><b>What they said:</b> ${last.said || '—'}</div>
      ${last.next ? html`<div><b>Next step:</b> ${last.next}</div>` : ''}</div>` : ''}
  </section>`
}
