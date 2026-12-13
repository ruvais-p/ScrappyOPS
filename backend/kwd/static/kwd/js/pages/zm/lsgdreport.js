/* Excel report of LSGDs for one TSO or all: where each LSGD stands (latest status), optionally with its full change history.
   Sheets: LSGD status, Contacts, Conversations (every visit and status update) and, for full history, Change history (Excel reserves "History"). */
import { supabase } from '../../core.js'
import { LSGD_TYPES, INTEREST, stageLabel, financialYear, istDate } from '../../lib.js'
import { loadExcelJS } from '../../report.js'
import { describe, actorText } from '../lsgdhistory.js'

const OX = 'FF8B1E24', LINE = 'FFE4E1DC', BAND = 'FFFAFAF9'
const MODE = { visit: 'Visit', call: 'Call', whatsapp: 'WhatsApp', email: 'Email' }
const IST = { timeZone: 'Asia/Kolkata' }
const dt = (ts) => ts ? new Date(ts).toLocaleDateString('en-IN', { ...IST, day: '2-digit', month: 'short', year: 'numeric' }) : ''
const tm = (ts) => ts ? new Date(ts).toLocaleTimeString('en-IN', { ...IST, hour: '2-digit', minute: '2-digit' }) : ''
const day = (iso) => iso ? new Date(iso + 'T00:00:00+05:30').toLocaleDateString('en-IN', { ...IST, day: '2-digit', month: 'short', year: 'numeric' }) : ''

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
async function byLsgd(ids, make) {
  const out = []
  for (let i = 0; i < ids.length; i += 150) out.push(...await all(() => make(ids.slice(i, i + 150))))
  return out
}

export async function downloadLsgdReport({ lsgds, tsoName, full, by }) {
  const ids = lsgds.map((l) => l.id)
  const fy = financialYear()
  const [contacts, opps, visits, updates, fus, doneFus] = await Promise.all([
    byLsgd(ids, (x) => supabase.from('contacts').select('id, lsgd_id, name, designation, phone, email, is_decision_maker, verified_at, created_at').in('lsgd_id', x).order('created_at')),
    byLsgd(ids, (x) => supabase.from('opportunities').select('lsgd_id, financial_year, stage, expected_units, expected_value, probability, expected_close, work_order_no').in('lsgd_id', x).eq('financial_year', fy)),
    byLsgd(ids, (x) => supabase.from('visits').select('id, lsgd_id, check_in_at, details_at, discussion, outcome, interest_level, zm_status, tso:profiles!visits_tso_id_fkey(full_name), visit_contacts(contacts(name))')
      .in('lsgd_id', x).order('check_in_at', { ascending: false })),
    byLsgd(ids, (x) => supabase.from('lsgd_updates').select('id, lsgd_id, happened_on, created_at, mode, contact_ids, discussion, outcome, interest_level, person:profiles!lsgd_updates_tso_id_fkey(full_name)')
      .in('lsgd_id', x).order('happened_on', { ascending: false })),
    byLsgd(ids, (x) => supabase.from('followups').select('lsgd_id, due_on, mode, notes, contacts(name)').in('lsgd_id', x).is('done_at', null).order('due_on')),
    byLsgd(ids, (x) => supabase.from('followups').select('id, lsgd_id, mode, done_at, done_note, contacts(name), person:profiles!followups_assigned_to_fkey(full_name)').in('lsgd_id', x).not('done_at', 'is', null).order('done_at')),
  ])
  let hist = null
  if (full) {
    const { data, error } = await supabase.rpc('lsgds_history', { p_lsgds: ids })
    if (error) throw new Error(error.message)
    hist = data
  }

  const cName = Object.fromEntries(contacts.map((c) => [c.id, c.name]))
  const group = (rows) => rows.reduce((m, r) => ((m[r.lsgd_id] ||= []).push(r), m), {})
  const C = group(contacts), V = group(visits), U = group(updates), F = group(fus), DF = group(doneFus.filter((f) => f.done_note !== 'Visited')) // "Visited" is written by the check-in itself
  const O = Object.fromEntries(opps.map((o) => [o.lsgd_id, o]))
  // every conversation, newest first: visits with details, status updates and follow-up results
  const talks = (id) => [
    ...(V[id] || []).filter((v) => v.details_at).map((v) => ({ on: istDate(new Date(v.check_in_at)), at: v.check_in_at, how: 'Visit', who: v.tso && v.tso.full_name,
      people: (v.visit_contacts || []).map((c) => c.contacts && c.contacts.name).filter(Boolean), said: v.discussion, next: v.outcome, interest: v.interest_level })),
    ...(U[id] || []).map((u) => ({ on: u.happened_on, at: u.created_at, how: `Status update · ${MODE[u.mode] || u.mode}`, who: u.person && u.person.full_name,
      people: (u.contact_ids || []).map((c) => cName[c]).filter(Boolean), said: u.discussion, next: u.outcome, interest: u.interest_level })),
    ...(DF[id] || []).map((f) => ({ on: istDate(new Date(f.done_at)), at: f.done_at, how: `Follow-up · ${MODE[f.mode] || f.mode}`, who: f.person && f.person.full_name,
      people: f.contacts ? [f.contacts.name] : [], said: f.done_note, next: '', interest: null })),
  ].sort((a, b) => b.on.localeCompare(a.on) || String(b.at).localeCompare(String(a.at)))

  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Scrappy Field'; wb.created = new Date()
  const title = `Scrappy Innovations · LSGD report · ${tsoName}`
  const sub = `${full ? 'Full history' : 'Latest status'} · ${lsgds.length} LSGDs · generated ${new Date().toLocaleString('en-IN', IST)} IST by ${by}`

  function sheet(label, cols, rows) {
    const ws = wb.addWorksheet(label, { properties: { tabColor: { argb: OX } }, pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } })
    ws.getCell(1, 1).value = title
    ws.getCell(1, 1).font = { size: 14, bold: true, color: { argb: OX } }
    ws.getCell(2, 1).value = `${label} · ${sub}`
    ws.getCell(2, 1).font = { size: 9, color: { argb: 'FF6B6563' } }
    const head = ws.getRow(4)
    cols.forEach(([h, w], i) => {
      const c = head.getCell(i + 1)
      c.value = h
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } }
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: OX } }
      c.alignment = { vertical: 'middle', wrapText: true }
      ws.getColumn(i + 1).width = w
    })
    head.height = 30
    rows.forEach((row, k) => {
      const xr = ws.getRow(5 + k)
      row.forEach((v, i) => {
        const c = xr.getCell(i + 1)
        c.value = v ?? ''
        c.alignment = { vertical: 'top', wrapText: cols[i][1] >= 30 }
        if (k % 2) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND } }
        c.border = { bottom: { style: 'hair', color: { argb: LINE } } }
      })
    })
    ws.views = [{ state: 'frozen', ySplit: 4, xSplit: 1 }]
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: cols.length } }
    return ws
  }

  const today = istDate()
  sheet('LSGD status', [['LSGD', 28], ['Type', 16], ['District', 14], ['TSO', 20], [`Deal stage ${fy}`, 18], ['Units', 8], ['Chance %', 9], ['Expected order', 13],
    ['Last contact', 13], ['How', 18], ['By', 18], ['Talked to', 24], ['What they said', 50], ['Next step', 30], ['Interest', 10],
    ['Next follow-up', 13], ['Follow-up overdue', 10], ['Contacts', 9], ['Verified contacts', 9], ['Last visit', 13], ['Visits', 7], ['Status updates', 8]],
  lsgds.map((l) => {
    const o = O[l.id], t = talks(l.id)[0], fu = (F[l.id] || [])[0], cs = C[l.id] || [], vs = V[l.id] || []
    return [l.name, LSGD_TYPES[l.type] || l.type, l.districts && l.districts.name, (l.tso && l.tso.full_name) || 'Not assigned',
      o ? stageLabel(o.stage) : 'No deal', o ? o.expected_units : '', o ? o.probability : '', o && o.expected_close ? day(o.expected_close) : '',
      t ? day(t.on) : 'Never', t ? t.how : '', t ? t.who : '', t ? t.people.join(', ') : '', t ? t.said : '', t ? t.next : '', t && t.interest ? INTEREST[t.interest - 1] : '',
      fu ? `${day(fu.due_on)} · ${MODE[fu.mode] || fu.mode}${fu.contacts ? ` with ${fu.contacts.name}` : ''}` : '', fu && fu.due_on < today ? 'Yes' : '',
      cs.length, cs.filter((c) => c.verified_at).length, vs[0] ? dt(vs[0].check_in_at) : 'Never', vs.length, (U[l.id] || []).length]
  }))

  const tsoOf = Object.fromEntries(lsgds.map((l) => [l.id, (l.tso && l.tso.full_name) || 'Not assigned']))
  const nameOf = Object.fromEntries(lsgds.map((l) => [l.id, l.name]))
  sheet('Contacts', [['LSGD', 28], ['TSO', 20], ['Name', 22], ['Designation', 20], ['Mobile', 13], ['Email', 26], ['Decision maker', 10], ['Verified by phone', 12], ['Added', 13]],
    lsgds.flatMap((l) => (C[l.id] || []).map((c) => [l.name, tsoOf[l.id], c.name, c.designation, c.phone, c.email, c.is_decision_maker ? 'Yes' : '',
      c.verified_at ? dt(c.verified_at) : 'No', dt(c.created_at)])))

  sheet('Conversations', [['LSGD', 28], ['TSO', 20], ['Date', 13], ['How', 20], ['By', 18], ['Talked to', 24], ['What they said', 55], ['Next step', 30], ['Interest', 10]],
    lsgds.flatMap((l) => talks(l.id).map((t) => [l.name, tsoOf[l.id], day(t.on), t.how, t.who, t.people.join(', '), t.said, t.next, t.interest ? INTEREST[t.interest - 1] : ''])))

  if (hist) {
    sheet('Change history', [['LSGD', 28], ['TSO', 20], ['Date', 13], ['Time', 9], ['Done by', 24], ['What', 34], ['Details', 60]],
      hist.entries.map((e) => {
        const [what, lines] = describe(e, hist.names, hist.districts)
        return [nameOf[e.lsgd_id] || '', tsoOf[e.lsgd_id] || '', dt(e.at), tm(e.at), actorText(e), what, lines.join('\n')]
      }))
  }

  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `Scrappy-LSGDs-${tsoName}-${full ? 'full-history' : 'latest-status'}-${today}.xlsx`.replace(/[^\w.-]+/g, '-')
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  return { lsgds: lsgds.length, entries: hist ? hist.entries.length : 0 }
}
