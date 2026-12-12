import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Load the real report logic with inert browser/data dependencies (lib.js has none, so it is used as it is).
const js = new URL('../static/kwd/js/', import.meta.url);
const moduleURL = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const source = (await readFile(new URL('placeReport.js', js), 'utf8'))
  .replace("'./core.js'", JSON.stringify(moduleURL('export const supabase = {};')))
  .replace("'./lib.js'", JSON.stringify(moduleURL(await readFile(new URL('lib.js', js), 'utf8'))))
  .replace("'./kit.js'", JSON.stringify(moduleURL('export const istStartISO = () => "";')))
  .replace("'./expenses.js'", JSON.stringify(moduleURL('export const dayModeText = () => "", CLAIM_STATUS = {};')))
  .replace("'./report.js'", JSON.stringify(moduleURL('export const loadExcelJS = () => {};')));
const { suggest, nth, buildPlaces } = await import(moduleURL(source));

const visit = (id, lsgd_id, check_in_at, interest_level, more = {}) => ({ id, lsgd_id, tso_id: 't1', check_in_at, details_at: check_in_at,
  discussion: `said ${id}`, outcome: '', interest_level, zm_status: 'verified', tso: { full_name: 'Ameen' }, visit_contacts: [], ...more });
const base = { from: '2026-11-01', to: '2026-11-30', staffIds: ['t1'], visits: [], updates: [], fus: [], openFus: [], opps: [], contacts: [], days: [], assigned: ['a', 'z'],
  lsgds: [{ id: 'a', name: 'Alpha', type: 'grama_panchayat' }, { id: 'b', name: 'Beta', type: 'municipality' }] };

test('suggestions follow the written rules', () => {
  const s = (visits, interest, stage) => suggest({ visits, interest, stage }).label;
  assert.equal(s(1, 5, null), 'Focus');
  assert.equal(s(1, 3, 'proposal_submitted'), 'Focus');
  assert.equal(s(1, 1, 'proposal_submitted'), 'Review');
  assert.equal(s(3, 3, 'first_meeting'), 'Review');
  assert.equal(s(3, 3, 'demo_done'), 'Continue');
  assert.equal(s(1, 2, null), 'Review');
  assert.equal(s(3, 2, 'new'), 'Avoid');
  assert.equal(s(1, 5, 'lost'), 'Avoid');
  assert.equal(s(9, 1, 'work_order'), 'Continue');
  assert.equal(s(2, null, null), 'Continue');
  assert.equal(nth(1) + nth(2) + nth(3) + nth(4) + nth(11) + nth(22), '1st visit2nd visit3rd visit4th visit11th visit22nd visit');
});

test('visits are numbered from the first ever, rejected ones are not counted, and calls sit between them', () => {
  const { places, covered, assigned } = buildPlaces({ ...base,
    visits: [visit('v0', 'a', '2026-10-05T05:00:00Z', 2, { tso_id: 't2', tso: { full_name: 'Other' } }), visit('v1', 'a', '2026-11-03T05:00:00Z', 3),
      visit('v2', 'a', '2026-11-10T05:00:00Z', 5, { zm_status: 'rejected' }), visit('v3', 'a', '2026-11-20T20:00:00Z', 4)], // 20 Nov 20:00 UTC is 21 Nov in India
    fus: [{ id: 'f', lsgd_id: 'a', assigned_to: 't1', mode: 'call', done_at: '2026-11-12T05:00:00Z', done_note: 'Call back later', contacts: null },
      { id: 'g', lsgd_id: 'a', assigned_to: 't1', mode: 'visit', done_at: '2026-11-03T05:00:00Z', done_note: 'Visited', contacts: null }] });
  const a = places.find((p) => p.l.id === 'a');
  assert.deepEqual(a.log.map((e) => [e.day, e.no, e.inPeriod]), [['2026-10-05', 1, false], ['2026-11-03', 2, true], ['2026-11-10', 0, true], ['2026-11-12', 0, true], ['2026-11-21', 3, true]]);
  assert.deepEqual([a.periodDays.length, a.visitDays.length, a.calls, a.firstInterest, a.interest, a.latest.said], [2, 3, 1, 2, 4, 'said v3']);
  assert.deepEqual([covered, assigned], [1, 2]);
});

test('a day shares its travel between the places visited and points out travel to check', () => {
  const day = (d, ta_km, ta_amount) => ({ tso_id: 't1', day: d, ta_km, ta_amount, status: 'paid' });
  const { places, coverage } = buildPlaces({ ...base,
    visits: [visit('v1', 'a', '2026-11-03T05:00:00Z', 3), visit('v2', 'b', '2026-11-03T08:00:00Z', 3), visit('v3', 'a', '2026-11-06T05:00:00Z', 3), visit('v4', 'b', '2026-11-08T05:00:00Z', 3, { zm_status: 'rejected' })],
    days: [day('2026-11-03', 60, 210), day('2026-11-06', 120, 420), day('2026-11-07', 30, 105), day('2026-11-08', 20, 70)] });
  assert.deepEqual(places.map((p) => [p.l.id, p.km, p.ta]), [['a', 150, 525], ['b', 30, 105]]);
  assert.deepEqual(coverage.map((c) => [c.day, c.visited.length, c.notes]), [['2026-11-03', 2, []],
    ['2026-11-06', 1, ['Alpha visited again after 3 days', '120 km for each place visited']], ['2026-11-07', 0, ['Travelled, but no visit was checked in']], ['2026-11-08', 0, ['Travelled, but the visit was rejected']]]);
});
