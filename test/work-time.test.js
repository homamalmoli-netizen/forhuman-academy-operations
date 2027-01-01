// Zeiterfassung und Dienstplan ohne Kasse (A4). Nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { berlinDate, addDays } from '../server/app.js';
import { berlinToUtc } from '../server/controls.js';
import { dayHints } from '../server/work-time.js';
import { shiftCandidates } from '../server/assign.js';
import { deleteExpiredAccounts } from '../server/account-expiry.js';

const tag = (n) => addDays(berlinDate(), n), montag = (d) => addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
const mit = (fn) => async () => {
  const s = await startServer(), as = (p) => s.client().as(p), uid = (n) => s.db.prepare('SELECT id FROM users WHERE username = ?').get(n).id;
  const kasse = (an) => { s.db.prepare("INSERT INTO pos_connections (company_id, base_url, key_enc, enabled, role_map, updated_at) VALUES (1,'https://kasse.example.invalid','x',1,'{}','2027-01-01T08:00:00.000Z') ON CONFLICT(company_id) DO UPDATE SET enabled = excluded.enabled").run(); s.db.prepare('UPDATE branches SET pos_store_id = ? WHERE id = ?').run(an ? 11 : null, HALLE); };
  try { await fn({ s, db: s.db, uid, kasse, id: uid('demo.mitarbeiter.halle'), e: await as('employee_halle'), lead: await as('shift_lead_halle'), m: await as('manager_halle'), ml: await as('manager_leuna'), admin: await as('admin') }); } finally { await s.close(); }
};
/** Alle erfassten Zeiten um Stunden in die Vergangenheit schieben (statt zu warten) */
const zurueck = (db, std) => { for (const [t, c] of [['time_entries', 'started_at'], ['time_entries', 'ended_at'], ['time_breaks', 'started_at'], ['time_breaks', 'ended_at']]) for (const r of db.prepare(`SELECT id, ${c} AS v FROM ${t} WHERE ${c} IS NOT NULL`).all()) db.prepare(`UPDATE ${t} SET ${c} = ? WHERE id = ?`).run(new Date(Date.parse(r.v) - std * 3600e3).toISOString(), r.id); };

test('Stempeln: Beginn, Pause, Ende mit Serverzeit; falsche Reihenfolge und Doppelklick ändern nichts', mit(async ({ db, e, admin, kasse }) => {
  const st = (action, mehr) => e.post('/api/my/time', { action, branch: HALLE, ...mehr }), zeit = async () => (await e.get(`/api/my/area?branch=${HALLE}`)).data.time;
  for (const a of ['break_start', 'break_end', 'end']) assert.equal((await st(a)).data.error, 'time_state'); assert.equal((await st('x')).data.error, 'action');
  const r = await Promise.all([st('start', { started_at: '2020-01-01T00:00:00.000Z' }), st('start')]); assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  assert.ok(Date.now() - Date.parse((await zeit()).open.started_at) < 5000, 'Zeit vom Server, nicht vom Handy');
  zurueck(db, 4); assert.equal((await st('break_start')).status, 200); assert.equal((await st('break_start')).status, 409); assert.ok((await zeit()).open.break_since);
  zurueck(db, 1); assert.equal((await st('break_end')).status, 200); assert.equal((await st('end')).status, 200);
  const z = (await zeit()).entries[0]; assert.deepEqual([z.state, z.break_minutes, z.work_minutes], ['closed', 60, 240]); assert.equal((await zeit()).open, null);
  // Ende beendet auch eine laufende Pause
  zurueck(db, 1); await st('start'); await st('break_start'); await st('end'); assert.equal(db.prepare('SELECT COUNT(*) n FROM time_breaks WHERE ended_at IS NULL').get().n, 0);
  assert.equal((await admin.post('/api/my/time', { action: 'start', branch: HALLE })).data.error, 'time_member'); assert.equal((await st('start', { branch: LEUNA })).status, 403);
  kasse(true); assert.equal((await st('start')).data.error, 'time_pos'); assert.equal((await zeit()).mode, 'pos');
}));

test('Vergessen zu beenden: keine erfundene Zeit, Leitung trägt nach; laufende Zeit lässt sich auch nach Anschluss der Kasse beenden', mit(async ({ db, e, m, id, kasse }) => {
  const st = (action) => e.post('/api/my/time', { action, branch: HALLE }); await st('start'); zurueck(db, 20);
  assert.equal((await st('end')).data.forgotten, true); const z = db.prepare('SELECT * FROM time_entries WHERE user_id = ?').get(id); assert.deepEqual([z.state, z.ended_at], ['unclear', null]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE branch_id = ? AND kind = 'time' AND audience = 'manager'").get(HALLE).n, 1);
  const r = await m.post(`/api/time/${z.id}/correct`, { date: tag(-1), start: '00:10', end: '00:40', break_minutes: 0, reason: 'Ende vergessen' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  await st('start'); kasse(true); assert.equal((await st('end')).status, 200);
}));

test('Korrektur: Grund Pflicht, alter Stand bleibt sichtbar, nichts wird gelöscht, Verlauf unveränderlich', mit(async ({ db, e, m, id }) => {
  const neu = (mehr) => m.post('/api/time', { branch: HALLE, user_id: id, date: tag(-3), start: '10:00', end: '18:30', break_minutes: 30, reason: 'Handy vergessen', ...mehr });
  for (const [feld, x] of [['reason', { reason: ' ' }], ['date', { date: '2027-02-30' }], ['start', { start: '25:00' }], ['end', { end: '10:00' }], ['end', { end: '09:00' }], ['break_minutes', { break_minutes: 510 }], ['break_minutes', { break_minutes: -1 }], ['end', { date: tag(1) }]]) assert.equal((await neu(x)).data.error, feld, JSON.stringify(x));
  const z = (await neu()).data.id; assert.equal((await neu({ start: '18:00', end: '20:00' })).data.error, 'time_overlap'); assert.equal((await neu({ start: '18:30', end: '20:00', break_minutes: '' })).status, 200, 'direkt danach geht');
  const aend = (mehr) => m.post(`/api/time/${z}/correct`, { date: tag(-3), start: '10:00', end: '17:00', break_minutes: 30, reason: 'Falsches Ende', seen: 1, ...mehr });
  assert.equal((await aend({ seen: 0 })).data.error, 'time_state'); assert.equal((await aend()).status, 200); assert.equal((await aend()).status, 409, 'veralteter Stand');
  const mein = (await e.get(`/api/my/area?branch=${HALLE}`)).data.time.entries.find((x) => x.id === z); assert.equal(mein.work_minutes, 390);
  assert.deepEqual(mein.changes.map((c) => c.reason), ['Handy vergessen', 'Falsches Ende']); assert.equal(mein.changes[1].before.ended_at, berlinToUtc(tag(-3), '18:30').toISOString());
  assert.equal((await m.post(`/api/time/${z}/void`, { reason: 'Doppelt' })).status, 200); assert.equal(db.prepare('SELECT state s FROM time_entries WHERE id = ?').get(z).s, 'void'); assert.equal((await neu()).status, 200, 'Ungültiges sperrt die Zeit nicht');
  assert.throws(() => db.prepare("UPDATE time_changes SET reason = 'x'").run(), /unveränderlich/); assert.throws(() => db.prepare('DELETE FROM time_entries').run(), /unveränderlich/);
  // Mitternacht und Sommerzeit: 22–06 Uhr in der kurzen Nacht sind 7 Stunden
  const nacht = (await m.post('/api/time', { branch: HALLE, user_id: id, date: '2026-03-28', start: '22:00', end: '06:00', break_minutes: 0, reason: 'Inventur' })).data.id;
  assert.equal((await m.get(`/api/time?branch=${HALLE}&month=2026-03`)).data.people[0].entries.find((x) => x.id === nacht).work_minutes, 420);
}));

test('Rechte: nur Leitung der Filiale, nie die eigene Zeit, Leitung nur durch Gesellschafts-Admin oder Betreiber', mit(async ({ uid, e, lead, m, ml, admin, id }) => {
  const b = (user_id) => ({ branch: HALLE, user_id, date: tag(-3), start: '10:00', end: '12:00', reason: 'Nachtrag' }), chef = uid('demo.leitung.halle');
  for (const c of [e, lead]) { assert.equal((await c.get(`/api/time?branch=${HALLE}`)).status, 403); assert.equal((await c.get(`/api/time.csv?branch=${HALLE}`)).status, 403); assert.equal((await c.post('/api/time', b(id))).status, 403); }
  assert.equal((await m.post('/api/time', b(chef))).data.error, 'time_not_yours'); const c = (await admin.post('/api/time', b(chef))).data.id;
  assert.equal((await m.post(`/api/time/${c}/correct`, { ...b(chef), end: '20:00' })).status, 403); assert.equal((await m.post(`/api/time/${c}/void`, { reason: 'weg damit' })).status, 403);
  const z = (await m.post('/api/time', b(id))).data.id; for (const p of ['correct', 'void']) assert.equal((await ml.post(`/api/time/${z}/${p}`, b(id))).status, 404);
  assert.equal((await m.post('/api/time', b(uid('demo.mitarbeiter.leuna')))).data.error, 'user_id');
  const l = (await m.get(`/api/time?branch=${HALLE}&month=${tag(-3).slice(0, 7)}`)).data; assert.equal(l.people.find((p) => p.user_id === chef).can_edit, false); assert.ok(!l.staff.some((p) => p.id === chef));
}));

test('Hinweise: Pause, 10 Stunden, Ruhezeit; geteilte Schicht zählt die Lücke als Pause', () => {
  const z = (nr, von, bis, pause) => ({ state: 'closed', date: `2026-12-0${nr}`, started_at: `2026-12-0${nr}T${von}:00.000Z`, ended_at: `2026-12-0${nr}T${bis}:00.000Z`, work_minutes: (Date.parse(`2026-12-01T${bis}:00Z`) - Date.parse(`2026-12-01T${von}:00Z`)) / 60e3 - pause, counted_break: pause });
  assert.deepEqual(dayHints([z(1, '08:00', '14:00', 0)]), {}); assert.deepEqual(dayHints([z(1, '08:00', '14:30', 20)]), { '2026-12-01': ['break30'] }); assert.deepEqual(dayHints([z(1, '08:00', '18:00', 30)]), { '2026-12-01': ['break45'] });
  assert.deepEqual(dayHints([z(1, '08:00', '19:00', 45)]), { '2026-12-01': ['over10'] }); assert.deepEqual(dayHints([z(1, '08:00', '12:00', 0), z(1, '14:00', '18:00', 0)]), {});
  assert.deepEqual(dayHints([z(1, '14:00', '20:00', 0), z(2, '06:00', '10:00', 0)]), { '2026-12-02': ['rest11'] });
});

test('Ausgabe für die Lohnvorbereitung: Formeln entschärft, Name bleibt nach der Kontolöschung bei den Zeiten', mit(async ({ s, db, m, id }) => {
  db.prepare("UPDATE users SET display_name = '=1+1 (fiktiv)' WHERE id = ?").run(id); await m.post('/api/time', { branch: HALLE, user_id: id, date: tag(-3), start: '10:00', end: '12:00', reason: 'Nachtrag' });
  const csv = async () => (await m.get(`/api/time.csv?branch=${HALLE}&month=${tag(-3).slice(0, 7)}`)).data; assert.match(await csv(), /"'=1\+1 \(fiktiv\)";"[^"]+";"10:00";"12:00";"0";"2:00"/);
  await m.post(`/api/staff/${id}/active`, { active: false }); assert.equal(deleteExpiredAccounts(db, s.uploadDir, new Date(Date.now() + 91 * 86_400_000)), 1);
  assert.match(await csv(), /=1\+1 \(fiktiv\)/); assert.equal(db.prepare('SELECT display_name n FROM users WHERE id = ?').get(id).n, 'Gelöschtes Konto');
}));

test('Dienstplan: Entwurf, Veröffentlichen, Ändern, Kopieren; Urlaub und Doppelplanung sperren', mit(async ({ db, uid, e, lead, m, ml, id }) => {
  const woche = montag(tag(28)), t = (n) => addDays(woche, n), plan = async (c) => (await c.get(`/api/plan?branch=${HALLE}&week=${woche}`)).data, meine = async () => (await e.get(`/api/my/area?branch=${HALLE}`)).data.shift_plan;
  const neu = (mehr, c = m) => c.post('/api/plan/shifts', { branch: HALLE, user_id: id, date: t(0), start: '16:00', end: '00:30', position: 'Theke', ...mehr });
  for (const c of [e, lead]) assert.equal((await neu({}, c)).status, 403); assert.equal((await neu({ user_id: uid('demo.mitarbeiter.leuna') })).data.error, 'user_id'); assert.equal((await neu({ date: tag(-1) })).data.error, 'date');
  const s1 = (await neu()).data.id; assert.equal((await neu({ date: t(1), start: '00:00', end: '04:00' })).data.error, 'plan_overlap', 'über Mitternacht'); assert.deepEqual((await neu({ date: t(1), start: '08:00', end: '12:00' })).data.hints, ['rest11']);
  assert.equal((await plan(lead)).shifts.length, 0, 'Schichtführung sieht keinen Entwurf'); assert.equal((await plan(m)).drafts, 2);
  assert.equal((await m.post('/api/plan/publish', { branch: HALLE, week: t(3) })).data.published, 2); assert.equal((await plan(lead)).shifts.length, 2); assert.equal((await plan(lead)).can_edit, false);
  // Vorwoche übernehmen: Urlaub wird genannt, nicht still weggelassen
  const v = (await e.post('/api/my/vacations', { branch: HALLE, from: t(8), to: t(9) })).data.id; await m.post(`/api/vacations/${v}/decide`, { decision: 'approved' });
  const k = (await m.post('/api/plan/copy', { branch: HALLE, week: t(7) })).data; assert.deepEqual([k.copied, k.skipped.map((x) => x.why)], [0, ['Urlaub', 'Urlaub']], 'auch die Nachtschicht, die in den Urlaub läuft'); assert.equal((await neu({ date: t(8) })).data.error, 'plan_vacation');
  const k2 = (await m.post('/api/plan/copy', { branch: HALLE, week: t(7) })).data; assert.equal(k2.copied, 0);
  assert.equal((await neu({ id: s1, start: '17:00' })).status, 200); assert.equal((await ml.post(`/api/plan/shifts/${s1}/remove`, { branch: LEUNA })).status, 404); assert.equal((await m.post(`/api/plan/shifts/${s1}/remove`, { branch: HALLE })).status, 200);
  const meld = (await e.get(`/api/controls/mine?branch=${HALLE}`)).data.reminders.map((r) => r.message).join('|'); assert.match(meld, /Dienstplan ab/); assert.match(meld, /geändert/);
  // Sichtbar und in der Aufgabenverteilung erst nach dem Veröffentlichen; nachträglicher Urlaub stoppt das Veröffentlichen
  await neu({ date: tag(2), start: '10:00', end: '16:00' }); assert.equal((await meine()).shifts.length, 0); assert.ok(!shiftCandidates(db, HALLE, tag(2), 'run').includes(id));
  const w = (await e.post('/api/my/vacations', { branch: HALLE, from: tag(2), to: tag(2) })).data.id; assert.equal((await m.get(`/api/vacations?branch=${HALLE}`)).data.requests.find((x) => x.id === w).planned_shifts, 1, 'Entwurf zählt als eingeplant');
  await m.post(`/api/vacations/${w}/decide`, { decision: 'approved' }); assert.equal((await m.post('/api/plan/publish', { branch: HALLE, week: tag(2) })).data.error, 'plan_blocked'); await m.post(`/api/vacations/${w}/cancel`, { reason: 'Test' });
  await m.post('/api/plan/publish', { branch: HALLE, week: tag(2) }); assert.deepEqual([(await meine()).source, (await meine()).shifts.map((x) => x.date)], ['academy', [tag(2)]]); assert.ok(shiftCandidates(db, HALLE, tag(2), 'run').includes(id));
}));

test('Mit Kasse führt die Kasse: kein Planen, kein Nachtragen, eigener Plan wird nicht mehr gezeigt', mit(async ({ db, e, m, id, kasse }) => {
  await m.post('/api/plan/shifts', { branch: HALLE, user_id: id, date: tag(2), start: '10:00', end: '16:00' }); await m.post('/api/plan/publish', { branch: HALLE, week: tag(2) }); kasse(true);
  assert.equal((await m.post('/api/plan/shifts', { branch: HALLE, user_id: id, date: tag(3), start: '10:00', end: '16:00' })).data.error, 'plan_pos');
  assert.equal((await m.post('/api/time', { branch: HALLE, user_id: id, date: tag(-3), start: '10:00', end: '12:00', reason: 'Nachtrag' })).data.error, 'time_pos');
  assert.deepEqual((await e.get(`/api/my/area?branch=${HALLE}`)).data.shift_plan.shifts, []); assert.ok(!shiftCandidates(db, HALLE, tag(2), 'run').includes(id)); assert.equal((await m.get(`/api/plan?branch=${HALLE}`)).data.mode, 'pos');
}));
