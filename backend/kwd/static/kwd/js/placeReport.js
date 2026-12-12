/* Panchayat visit report (Excel): where the chosen staff went in a period and what each place said.
   Sheets: Panchayat summary, Visit history, Date-wise coverage, Focus or avoid.
   A "place" is an LSGD the staff visited, called or updated in the period. Its history up to the last day of the period is
   included whoever did it, so "2nd visit" is never shown without the 1st. */
import { supabase } from './core.js'
import { addDays, istDate, financialYear, LSGD_TYPES, INTEREST, STAGES, stageLabel } from './lib.js'
import { istStartISO } from './kit.js'
import { dayModeText, CLAIM_STATUS } from './expenses.js'
import { loadExcelJS } from './report.js'

const OX = 'FF8B1E24', INK = 'FF2A2426', LINE = 'FFE4E1DC', BAND = 'FFFAFAF9', GREY = 'FF8A8482'
const INR = '"₹"#,##0.00', KM = '#,##0.0', INT = '#,##0', DATE = 'dd-mmm-yyyy'
const MODE = { visit: 'Visit', call: 'Call', whatsapp: 'WhatsApp', email: 'Email' }

// ---------- the Focus / Review / Avoid rules, in one place so they are easy to change
export const RULES = { hot: 4, cold: 2, manyVisits: 3, repeatDays: 7, quietDays: 30, farKm: 100 }
const WON = ['work_order', 'supplied', 'payment_received']
const ADVANCED = ['proposal_submitted', 'in_annual_plan', 'dpc_approved']
export const RULE_TEXT = [
  ['Focus', `Latest interest is Warm or Hot, or the deal has reached proposal, annual plan or DPC approval.`],
  ['Review', `${RULES.manyVisits} or more visits with no progress beyond the first meeting, or the latest interest is Cold or Low. Decide with the staff member before travelling again.`],
  ['Avoid', `The deal is lost, or ${RULES.manyVisits} or more visits and the latest interest is still Cold or Low with no progress. Keep in touch by phone.`],
  ['Continue', 'Everything else: early visits, neutral interest, or a work order already received.'],
]
const ORDER = { Focus: 0, Review: 1, Avoid: 2, Continue: 3 }

/** { label, why } for a place. visits = days visited so far, interest = latest 1-5 or null, stage = this year's deal stage or null. */
export function suggest({ visits, interest, stage }) {
  const early = !stage || stage === 'new' || stage === 'first_meeting'
  const low = interest != null && interest <= RULES.cold
  const word = interest != null ? INTEREST[interest - 1] : ''
  const times = `${visits} visit${visits === 1 ? '' : 's'}`
  if (WON.includes(stage)) return { label: 'Continue', why: `${stageLabel(stage)}. Follow up on supply and payment.` }
  if (stage === 'lost') return { label: 'Avoid', why: 'The deal is marked lost.' }
  if (low && ADVANCED.includes(stage)) return { label: 'Review', why: `Deal is at "${stageLabel(stage)}" but the latest interest is ${word}.` }
  if (ADVANCED.includes(stage)) return { label: 'Focus', why: `Deal is at "${stageLabel(stage)}".` }
  if (interest != null && interest >= RULES.hot) return { label: 'Focus', why: `Latest interest is ${word}.` }
  if (low && early && visits >= RULES.manyVisits) return { label: 'Avoid', why: `${times} and the latest interest is still ${word}.` }
  if (low) return { label: 'Review', why: `Latest interest is ${word}${visits ? ` after ${times}` : ''}.` }
  if (early && visits >= RULES.manyVisits) return { label: 'Review', why: `${times} with no progress beyond the first meeting.` }
  return { label: 'Continue', why: visits ? `${times} so far${word ? `, interest ${word}` : ', interest not recorded'}.` : 'Contacted, not visited yet.' }
}

export const nth = (n) => {
  const t = n % 100, s = t > 10 && t < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'
  return `${n}${s} visit`
}

const dayOf = (ts) => istDate(new Date(ts))
const diff = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5)
const num = (v) => (v == null ? null : Number(v))
const uniq = (a) => [...new Set(a)]

async function all(q) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q().range(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...data)
    if (data.length < 1000) return out
  }
}
// ids in chunks so a URL never gets too long
async function byIds(ids, make) {
  const out = []
  for (let i = 0; i < ids.length; i += 150) out.push(...await all(() => make(ids.slice(i, i + 150))))
  return out
}

export async function fetchPlaces({ from, to, staffIds }) {
  const start = istStartISO(from), end = istStartISO(addDays(to, 1)), fy = financialYear(to)
  // 1. the places these people worked on in the period
  const [v0, u0, f0, days, mine] = await Promise.all([
    byIds(staffIds, (x) => supabase.from('visits').select('id, lsgd_id').in('tso_id', x).gte('check_in_at', start).lt('check_in_at', end).order('id')),
    byIds(staffIds, (x) => supabase.from('lsgd_updates').select('id, lsgd_id').in('tso_id', x).gte('happened_on', from).lte('happened_on', to).order('id')),
    byIds(staffIds, (x) => supabase.from('followups').select('id, lsgd_id, done_note').in('assigned_to', x).gte('done_at', start).lt('done_at', end).order('id')),
    byIds(staffIds, (x) => supabase.from('field_days').select('*').in('tso_id', x).gte('day', from).lte('day', to).order('day')),
    byIds(staffIds, (x) => supabase.from('lsgds').select('id').in('assigned_tso', x).order('id')),
  ])
  const ids = uniq([...v0, ...u0, ...f0.filter((f) => f.done_note !== 'Visited')].map((r) => r.lsgd_id))
  // 2. everything said at those places up to the end of the period, by anyone
  const [lsgds, visits, updates, fus, openFus, opps, contacts] = await Promise.all([
    byIds(ids, (x) => supabase.from('lsgds').select('id, name, type, districts(name), tso:profiles!lsgds_assigned_tso_fkey(full_name)').in('id', x).order('name')),
    byIds(ids, (x) => supabase.from('visits').select('id, lsgd_id, tso_id, check_in_at, details_at, discussion, outcome, interest_level, zm_status, tso:profiles!visits_tso_id_fkey(full_name), visit_contacts(contacts(name, designation))')
      .in('lsgd_id', x).lt('check_in_at', end).order('check_in_at')),
    byIds(ids, (x) => supabase.from('lsgd_updates').select('id, lsgd_id, tso_id, happened_on, created_at, mode, contact_ids, discussion, outcome, interest_level, person:profiles!lsgd_updates_tso_id_fkey(full_name)')
      .in('lsgd_id', x).lte('happened_on', to).order('happened_on')),
    byIds(ids, (x) => supabase.from('followups').select('id, lsgd_id, assigned_to, mode, notes, done_at, done_note, contacts(name, designation), person:profiles!followups_assigned_to_fkey(full_name)')
      .in('lsgd_id', x).lt('done_at', end).order('done_at')),
    byIds(ids, (x) => supabase.from('followups').select('id, lsgd_id, due_on, mode').in('lsgd_id', x).is('done_at', null).order('due_on')),
    byIds(ids, (x) => supabase.from('opportunities').select('lsgd_id, stage, expected_units, probability').in('lsgd_id', x).eq('financial_year', fy).order('lsgd_id')),
    byIds(ids, (x) => supabase.from('contacts').select('id, name, designation').in('lsgd_id', x).order('id')),
  ])
  return { from, to, staffIds, lsgds, visits, updates, fus, openFus, opps, contacts, days, assigned: mine.map((m) => m.id) }
}

/** Turns the fetched rows into one record per place and one per person per day. No network, no Excel. */
export function buildPlaces(d) {
  const { from, to } = d, staff = new Set(d.staffIds), today = istDate()
  const cName = Object.fromEntries(d.contacts.map((c) => [c.id, `${c.name} (${c.designation})`]))
  const person = (c) => (c ? `${c.name} (${c.designation})` : '')
  const entries = [
    ...d.visits.map((v) => ({ lsgd_id: v.lsgd_id, staffId: v.tso_id, who: v.tso && v.tso.full_name, day: dayOf(v.check_in_at), at: v.check_in_at, kind: 'visit', checkedIn: true,
      rejected: v.zm_status === 'rejected', how: 'Visit', people: (v.visit_contacts || []).map((c) => person(c.contacts)).filter(Boolean),
      said: v.details_at ? v.discussion || '' : '(details not added yet)', next: v.outcome || '', interest: v.interest_level })),
    ...d.updates.map((u) => ({ lsgd_id: u.lsgd_id, staffId: u.tso_id, who: u.person && u.person.full_name, day: u.happened_on, at: u.created_at, kind: u.mode === 'visit' ? 'visit' : 'call',
      how: u.mode === 'visit' ? 'Visit noted later, no check-in' : MODE[u.mode] || u.mode, people: (u.contact_ids || []).map((c) => cName[c]).filter(Boolean),
      said: u.discussion || '', next: u.outcome || '', interest: u.interest_level })),
    // a check-in closes the planned visit by itself with the note "Visited": the visit is already listed
    ...d.fus.filter((f) => f.done_note !== 'Visited').map((f) => ({ lsgd_id: f.lsgd_id, staffId: f.assigned_to, who: f.person && f.person.full_name, day: dayOf(f.done_at), at: f.done_at, kind: 'call',
      how: `Follow-up · ${MODE[f.mode] || f.mode}`, people: [person(f.contacts)].filter(Boolean), said: f.done_note || '', next: '', interest: null })),
  ].sort((a, b) => a.day.localeCompare(b.day) || String(a.at).localeCompare(String(b.at)))
  entries.forEach((e) => { e.inPeriod = e.day >= from && e.day <= to && staff.has(e.staffId) })

  const byPlace = {}
  entries.forEach((e) => (byPlace[e.lsgd_id] ||= []).push(e))
  const opp = Object.fromEntries(d.opps.map((o) => [o.lsgd_id, o]))
  const fu = {}
  d.openFus.forEach((f) => { fu[f.lsgd_id] ||= f }) // the earliest one still open

  const places = d.lsgds.map((l) => {
    const log = byPlace[l.id] || [], now = log.filter((e) => e.inPeriod)
    const good = (arr) => arr.filter((e) => e.kind === 'visit' && !e.rejected)
    const visitDays = uniq(good(log).map((e) => e.day))
    log.forEach((e) => { e.no = e.kind === 'visit' && !e.rejected ? visitDays.indexOf(e.day) + 1 : 0 })
    const rated = log.filter((e) => e.interest && !e.rejected)
    const told = log.filter((e) => e.said && e.said !== '(details not added yet)' && !e.rejected)
    const o = opp[l.id], last = log.filter((e) => !e.rejected).at(-1), interest = rated.length ? rated.at(-1).interest : null
    return { l, log, now, visitDays, periodDays: uniq(good(now).map((e) => e.day)), calls: now.filter((e) => e.kind === 'call').length, allCalls: log.filter((e) => e.kind === 'call').length,
      firstInterest: rated.length ? rated[0].interest : null, interest, latest: told.at(-1) || null, lastDay: last ? last.day : null,
      stage: o ? o.stage : null, units: o ? o.expected_units : null, next: fu[l.id] || null, overdue: !!fu[l.id] && fu[l.id].due_on < today,
      km: 0, ta: 0, ...suggest({ visits: visitDays.length, interest, stage: o ? o.stage : null }) }
  })
  const place = Object.fromEntries(places.map((p) => [p.l.id, p]))

  // one row per person per day; that day's km and TA are shared equally between the places visited
  const slots = {}
  const slot = (id, day) => (slots[id + '|' + day] ||= { id, day, fd: null, entries: [] })
  d.days.forEach((x) => { slot(x.tso_id, x.day).fd = x })
  entries.filter((e) => e.inPeriod).forEach((e) => { const s = slot(e.staffId, e.day); s.entries.push(e); s.who ||= e.who })
  const coverage = Object.values(slots).sort((a, b) => a.day.localeCompare(b.day) || String(a.who || '').localeCompare(String(b.who || ''))).map((s) => {
    const visited = uniq(s.entries.filter((e) => e.kind === 'visit' && e.checkedIn && !e.rejected).map((e) => e.lsgd_id)).map((id) => place[id]).filter(Boolean)
    const noted = uniq(s.entries.filter((e) => e.kind === 'visit' && !e.checkedIn).map((e) => e.lsgd_id)).map((id) => place[id]).filter((p) => p && !visited.includes(p))
    const calls = s.entries.filter((e) => e.kind === 'call')
    const km = s.fd ? Number(s.fd.ta_km || 0) : 0, ta = s.fd ? Number(s.fd.ta_amount || 0) : 0
    visited.forEach((p) => { p.km += km / visited.length; p.ta += ta / visited.length })
    const notes = []
    if (km > 0 && !visited.length) notes.push(s.entries.some((e) => e.rejected) ? 'Travelled, but the visit was rejected' : 'Travelled, but no visit was checked in')
    visited.forEach((p) => {
      const i = p.visitDays.indexOf(s.day), gap = i > 0 ? diff(p.visitDays[i - 1], s.day) : null
      if (gap != null && gap <= RULES.repeatDays) notes.push(`${p.l.name} visited again after ${gap} day${gap === 1 ? '' : 's'}`)
    })
    if (visited.length && visited.every((p) => p.label === 'Review' || p.label === 'Avoid')) notes.push('Only places now marked Review or Avoid')
    if (visited.length && km / visited.length > RULES.farKm) notes.push(`${Math.round(km / visited.length)} km for each place visited`)
    return { ...s, visited, noted, calls, km, ta, notes }
  })
  const assigned = new Set(d.assigned)
  return { places, coverage, assigned: assigned.size, covered: places.filter((p) => assigned.has(p.l.id)).length }
}

export async function downloadPlaceReport({ from, to, staff, who, by }) {
  const data = await fetchPlaces({ from, to, staffIds: staff.map((s) => s.id) })
  const { places, coverage, assigned, covered } = buildPlaces(data)
  const name = Object.fromEntries(staff.map((s) => [s.id, s.full_name || s.email]))
  const fmt = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '')
  const xd = (iso) => (iso ? new Date(iso + 'T00:00:00Z') : null)
  const rate = (i) => (i ? INTEREST[i - 1] : '')
  const stage = (s) => (s ? stageLabel(s) : 'No deal')
  const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100

  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Scrappy Field'; wb.created = new Date()
  const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })

  // cols: [heading, width, number format?]
  function sheet(label, about, cols, rows, { total = [], style } = {}) {
    const ws = wb.addWorksheet(label, { properties: { tabColor: { argb: OX } }, pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } })
    ws.getCell(1, 1).value = `Scrappy Innovations · Panchayat visit report · ${who}`
    ws.getCell(1, 1).font = { size: 14, bold: true, color: { argb: OX } }
    ws.getCell(2, 1).value = `${label} · ${fmt(from)} to ${fmt(to)} · generated ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST by ${by}`
    ws.getCell(3, 1).value = about
    for (const r of [2, 3]) ws.getCell(r, 1).font = { size: 9, color: { argb: 'FF6B6563' } }
    const H = 5, head = ws.getRow(H)
    cols.forEach(([h, w, f], i) => {
      const c = head.getCell(i + 1)
      c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(OX)
      c.alignment = { vertical: 'middle', horizontal: f && f !== DATE ? 'right' : 'left', wrapText: true }
      ws.getColumn(i + 1).width = w
    })
    head.height = 32
    rows.forEach((row, k) => {
      const xr = ws.getRow(H + 1 + k)
      cols.forEach(([, w, f], i) => {
        const c = xr.getCell(i + 1)
        c.value = row[i] ?? null
        if (f) c.numFmt = f
        c.alignment = { vertical: 'top', wrapText: w >= 22 }
        if (k % 2) c.fill = fill(BAND)
        c.border = { bottom: { style: 'hair', color: { argb: LINE } } }
        if (style) style(c, k, i)
      })
    })
    let end = H + rows.length
    if (!rows.length) ws.getCell(++end, 1).value = 'No records in this period.'
    else {
      ws.autoFilter = { from: { row: H, column: 1 }, to: { row: end, column: cols.length } }
      if (total.length) {
        const tr = ws.getRow(++end)
        tr.getCell(1).value = 'Total'
        total.forEach((i) => {
          const L = ws.getColumn(i + 1).letter
          tr.getCell(i + 1).value = { formula: `SUBTOTAL(9,${L}${H + 1}:${L}${end - 1})`, result: rows.reduce((s, r) => s + Number(r[i] || 0), 0) }
          tr.getCell(i + 1).numFmt = cols[i][2]
        })
        for (let i = 1; i <= cols.length; i++) { tr.getCell(i).font = { bold: true }; tr.getCell(i).border = { top: { style: 'thin', color: { argb: INK } } } }
      }
    }
    ws.views = [{ state: 'frozen', ySplit: H, xSplit: 1 }]
    return { ws, end }
  }

  // ---------- 1. Panchayat summary
  const s1 = [...places].sort((a, b) => b.periodDays.length - a.periodDays.length || a.l.name.localeCompare(b.l.name))
  sheet('Panchayat summary', `${places.length} places visited or contacted in this period. Assigned places covered: ${covered} of ${assigned}. Visits are counted once per day; rejected visits are not counted.`, [
    ['Panchayat / Municipality', 28], ['Type', 18], ['District', 15], ['Assigned TSO', 20], ['Worked by', 22],
    ['Visits in period', 9, INT], ['Calls & follow-ups in period', 12, INT], ['Visit dates in period', 26], ['Visits so far', 9, INT], ['First visit', 13, DATE], ['Last visit', 13, DATE],
    ['First interest', 10], ['Latest interest', 10], ['Latest feedback', 52], ['Feedback date', 13, DATE], ['Next step', 30],
    ['Deal stage', 22], ['Units', 8, INT], ['Next follow-up', 13, DATE], ['Follow-up overdue', 10], ['Km (share)', 10, KM], ['TA ₹ (share)', 12, INR],
  ], s1.map((p) => [
    p.l.name, LSGD_TYPES[p.l.type] || p.l.type, p.l.districts && p.l.districts.name, (p.l.tso && p.l.tso.full_name) || 'Not assigned', uniq(p.now.map((e) => e.who).filter(Boolean)).join(', '),
    p.periodDays.length, p.calls, p.periodDays.map(fmt).join(', '), p.visitDays.length, xd(p.visitDays[0]), xd(p.visitDays.at(-1)),
    rate(p.firstInterest), rate(p.interest), p.latest ? p.latest.said : '', p.latest ? xd(p.latest.day) : null, p.latest ? p.latest.next : '',
    stage(p.stage), num(p.units), p.next ? xd(p.next.due_on) : null, p.overdue ? 'Yes' : '', r1(p.km), r2(p.ta),
  ]), { total: [5, 6, 20, 21] })

  // ---------- 2. Visit and feedback history, place by place in date order
  const byName = [...places].sort((a, b) => a.l.name.localeCompare(b.l.name))
  const hist = byName.flatMap((p) => p.log.map((e) => ({ p, e })))
  sheet('Visit history', 'Each place in date order: every visit, call and follow-up with what was said. Grey rows are earlier work, or work by someone not chosen for this report, kept so the story is complete.', [
    ['Panchayat / Municipality', 28], ['Type', 18], ['District', 15], ['Date', 13, DATE], ['What', 20], ['How', 24], ['By', 20], ['Talked to', 32],
    ['Feedback / reply', 60], ['Next step', 32], ['Interest', 10], ['In this report period', 11],
  ], hist.map(({ p, e }) => [
    p.l.name, LSGD_TYPES[p.l.type] || p.l.type, p.l.districts && p.l.districts.name, xd(e.day), e.no ? nth(e.no) : e.rejected ? 'Rejected visit' : 'Call / follow-up',
    e.how, e.who || '', e.people.join('\n'), e.said, e.next, rate(e.interest), e.inPeriod ? 'Yes' : 'No',
  ]), { style: (c, k, i) => {
    const { p, e } = hist[k]
    if (!e.inPeriod) c.font = { color: { argb: GREY } }
    else if (i === 4 && e.no) c.font = { bold: true }
    if (k && hist[k - 1].p !== p) c.border = { ...c.border, top: { style: 'thin', color: { argb: INK } } }
  } })

  // ---------- 3. Date-wise coverage
  sheet('Date-wise coverage', 'One row for each person and day: where they went, and the travel it took. "Check this" points out travel worth asking about; it is not proof of a problem.', [
    ['Date', 13, DATE], ['Day', 7], ['Name', 20], ['Worked', 22], ['Places visited', 9, INT], ['Panchayats / Municipalities visited', 46], ['District', 18], ['Visits noted without check-in', 26],
    ['Calls & follow-ups', 10, INT], ['Called or followed up', 34], ['Km', 9, KM], ['Km per place', 9, KM], ['TA ₹', 12, INR], ['Total TA / DA requested ₹', 14, INR], ['Request status', 18], ['Check this', 46],
  ], coverage.map((c) => [
    xd(c.day), new Date(c.day + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' }), name[c.id] || c.who || '', c.fd ? dayModeText(c.fd) : 'Day not started', c.visited.length,
    c.visited.map((p) => `${p.l.name} (${nth(p.visitDays.indexOf(c.day) + 1)})`).join(', '), uniq(c.visited.map((p) => p.l.districts && p.l.districts.name).filter(Boolean)).join(', '),
    c.noted.map((p) => p.l.name).join(', '), c.calls.length, uniq(c.calls.map((e) => (places.find((p) => p.l.id === e.lsgd_id) || { l: {} }).l.name).filter(Boolean)).join(', '),
    c.fd ? r1(c.km) : null, c.visited.length && c.km ? r1(c.km / c.visited.length) : null, c.fd ? r2(c.ta) : null, c.fd ? num(c.fd.total_claimed) : null,
    c.fd ? (CLAIM_STATUS[c.fd.status] || [c.fd.status])[0] : '', c.notes.join('; '),
  ]), { total: [4, 8, 10, 12, 13] })

  // ---------- 4. Focus or avoid
  const TONE = { Focus: ['FFDDF1E2', 'FF1E6B37'], Review: ['FFFCEFD0', 'FF8A5A00'], Avoid: ['FFF8DCDC', 'FF8B1E24'], Continue: ['FFF1EFEC', 'FF4D4745'] }
  const prob = (p) => (STAGES.find((s) => s.id === p.stage) || { prob: 0 }).prob
  const s4 = [...places].sort((a, b) => ORDER[a.label] - ORDER[b.label] || prob(b) - prob(a) || (b.interest || 0) - (a.interest || 0) || a.l.name.localeCompare(b.l.name))
  const quiet = (p) => (p.label === 'Focus' && p.lastDay && diff(p.lastDay, to) > RULES.quietDays ? ` No contact for ${diff(p.lastDay, to)} days.` : '')
  const count = (k) => places.filter((p) => p.label === k).length
  const { ws, end } = sheet('Focus or avoid', `Focus ${count('Focus')} · Review ${count('Review')} · Avoid ${count('Avoid')} · Continue ${count('Continue')}. A suggestion worked out from the app's records, for Head Office to decide. The rules are under the table.`, [
    ['Suggestion', 12], ['Panchayat / Municipality', 28], ['Type', 18], ['District', 15], ['Why', 46], ['Visits so far', 9, INT], ['Visits in period', 9, INT], ['Calls & follow-ups so far', 11, INT],
    ['Latest interest', 10], ['Deal stage', 22], ['Units', 8, INT], ['Last contact', 13, DATE], ['Next follow-up', 13, DATE], ['Follow-up overdue', 10], ['Km in period (share)', 10, KM], ['TA ₹ in period (share)', 12, INR], ['Latest feedback', 52],
  ], s4.map((p) => [
    p.label, p.l.name, LSGD_TYPES[p.l.type] || p.l.type, p.l.districts && p.l.districts.name, p.why + quiet(p), p.visitDays.length, p.periodDays.length, p.allCalls,
    rate(p.interest), stage(p.stage), num(p.units), xd(p.lastDay), p.next ? xd(p.next.due_on) : null, p.overdue ? 'Yes' : '', r1(p.km), r2(p.ta), p.latest ? p.latest.said : '',
  ]), { style: (c, k, i) => { if (i === 0) { const t = TONE[s4[k].label]; c.fill = fill(t[0]); c.font = { bold: true, color: { argb: t[1] } } } } })
  ws.getCell(end + 2, 1).value = 'How the suggestion is made'
  ws.getCell(end + 2, 1).font = { bold: true }
  const rules = [...RULE_TEXT, ['Km / TA share', "Each day's km and TA are divided equally between the places visited that day, so this is an estimate."]]
  rules.forEach(([k, t], i) => { ws.getCell(end + 3 + i, 1).value = k; ws.getCell(end + 3 + i, 2).value = t; ws.getCell(end + 3 + i, 1).font = { bold: true, size: 9 }; ws.getCell(end + 3 + i, 2).font = { size: 9 } })

  const buf = await wb.xlsx.writeBuffer()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  a.download = `Scrappy-Panchayat-visits-${who}-${from}-to-${to}.xlsx`.replace(/[^\w.-]+/g, '-')
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  return { places: places.length, visits: coverage.reduce((s, c) => s + c.visited.length, 0) }
}
