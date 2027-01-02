// Persönlicher Bereich (A1): nur eigene Daten, Urlaub mit Entscheidung durch die richtige Person, fremde Gesellschaft ausgeschlossen. Nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, emptyBranch, HALLE, LEUNA } from './helpers.js';
import { berlinDate, addDays } from '../server/app.js';
import { shiftCandidates } from '../server/assign.js';
import { deleteExpiredAccounts } from '../server/account-expiry.js';

const tag = (n) => addDays(berlinDate(), n);
async function welt() {
  const s = await startServer(), as = (p) => s.client().as(p), uid = (n) => s.db.prepare('SELECT id FROM users WHERE username = ?').get(n).id;
  return { s, db: s.db, uid, e: await as('employee_halle'), lead: await as('shift_lead_halle'), m: await as('manager_halle'), ml: await as('manager_leuna'), admin: await as('admin'),
    antrag: (c, from, to, mehr = {}) => c.post('/api/my/vacations', { branch: HALLE, from: tag(from), to: tag(to), ...mehr }) };
}
const mit = (fn) => async () => { const w = await welt(); try { await fn(w); } finally { await w.s.close(); } };

test('Urlaub: beantragen, genehmigen, ablehnen mit Grund, zurückziehen, zurücknehmen', mit(async ({ db, e, m, antrag }) => {
  const a = (await antrag(e, 10, 14, { note: ' Familie ' })).data.id, b = (await antrag(e, 20, 20)).data.id, c = (await antrag(e, 30, 31)).data.id;
  const z = async (id) => (await e.get(`/api/my/area?branch=${HALLE}`)).data.vacation.requests.find((v) => v.id === id);
  assert.deepEqual([(await z(a)).days, (await z(a)).note, (await z(a)).status, (await z(b)).days], [5, 'Familie', 'requested', 1]);
  assert.equal((await m.post(`/api/vacations/${a}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await m.post(`/api/vacations/${b}/decide`, { decision: 'rejected' })).data.error, 'reason'); assert.equal((await z(b)).status, 'requested');
  assert.equal((await m.post(`/api/vacations/${b}/decide`, { decision: 'rejected', reason: 'Zu viele fehlen' })).status, 200);
  assert.equal((await e.post(`/api/my/vacations/${c}/withdraw`)).status, 200);
  assert.deepEqual([(await z(a)).status, (await z(b)).status, (await z(b)).decision_note, (await z(c)).status], ['approved', 'rejected', 'Zu viele fehlen', 'withdrawn']);
  // Nichts zweimal entscheiden; Genehmigtes nimmt nur die Leitung mit Grund zurück
  for (const id of [a, b, c]) assert.equal((await m.post(`/api/vacations/${id}/decide`, { decision: 'rejected', reason: 'x' })).status, 409);
  assert.equal((await e.post(`/api/my/vacations/${a}/withdraw`)).data.error, 'vacation_decided');
  assert.equal((await m.post(`/api/vacations/${a}/cancel`, {})).data.error, 'reason'); assert.equal((await m.post(`/api/vacations/${b}/cancel`, { reason: 'x' })).status, 409);
  assert.equal((await m.post(`/api/vacations/${a}/cancel`, { reason: 'Inventur' })).status, 200); assert.equal((await z(a)).status, 'cancelled');
  assert.equal((await antrag(e, 10, 14)).status, 200, 'danach neu möglich');
  const meldung = (await e.get(`/api/controls/mine?branch=${HALLE}`)).data.reminders.map((r) => r.message).join('|');
  assert.match(meldung, /zurückgenommen/); assert.match(meldung, /abgelehnt/); assert.doesNotMatch(meldung, /Zu viele fehlen/);
  assert.deepEqual(db.prepare("SELECT action, COUNT(*) n FROM audit_log WHERE entity = 'vacation' GROUP BY action ORDER BY action").all().map((r) => `${r.action}:${r.n}`), ['vacation_approved:1', 'vacation_cancelled:1', 'vacation_rejected:1', 'vacation_request:4', 'vacation_withdraw:1']);
  assert.doesNotMatch(JSON.stringify(db.prepare("SELECT payload FROM audit_log WHERE entity = 'vacation'").all()), /Familie|fehlen/, 'keine Texte im unveränderlichen Protokoll');
}));

test('Urlaub: ungültige Angaben und Überschneidung', mit(async ({ e, admin, antrag }) => {
  for (const [f, t, feld] of [[5, 4, 'to'], [-1, 2, 'from'], [1, 61, 'to'], [560, 561, 'from']]) assert.equal((await antrag(e, f, t)).data.error, feld, `${f} bis ${t}`);
  for (const x of ['2027-02-30', '2027-2-3', '', null, 5, '2027-02-03T00:00']) assert.equal((await antrag(e, 1, 2, { from: x })).data.error, 'from', String(x));
  assert.equal((await antrag(e, 1, 2, { note: 'x'.repeat(301) })).data.error, 'note');
  assert.equal((await antrag(e, 1, 60)).status, 200);
  for (const [f, t] of [[1, 1], [60, 61], [0, 1], [10, 20]]) assert.equal((await antrag(e, f, t)).data.error, 'vacation_overlap');
  assert.equal((await antrag(e, 61, 61)).status, 200); assert.equal((await antrag(admin, 1, 2)).data.error, 'vacation_operator');
}));

test('Urlaub: wer entscheiden darf – nie selbst, Leitung nur durch Gesellschafts-Admin oder Betreiber', mit(async ({ db, uid, e, lead, m, ml, admin, antrag }) => {
  const id = (await antrag(e, 5, 6)).data.id, ja = (c, x) => c.post(`/api/vacations/${x}/decide`, { decision: 'approved' });
  for (const c of [e, lead]) { assert.equal((await c.get(`/api/vacations?branch=${HALLE}`)).status, 403); assert.equal((await ja(c, id)).status, 404); }
  assert.equal((await ja(ml, id)).status, 404, 'Leitung einer anderen Filiale');
  assert.equal((await e.post(`/api/my/vacations/${(await antrag(lead, 5, 6)).data.id}/withdraw`)).status, 404, 'fremder Antrag');
  const eigen = (await antrag(m, 5, 6)).data.id; assert.equal((await ja(m, eigen)).data.error, 'vacation_not_yours');
  // Zweite Leitung derselben Filiale darf nicht über die erste entscheiden, der Gesellschafts-Admin schon
  db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(uid('demo.leitung.leuna'), HALLE); assert.equal((await ja(ml, eigen)).status, 403);
  assert.equal((await admin.req('PUT', `/api/companies/1/admins/${uid('demo.leitung.leuna')}`)).status, 200);
  assert.ok((await ml.get(`/api/vacations?branch=${HALLE}`)).data.requests.every((v) => v.can_decide)); assert.equal((await ja(ml, eigen)).status, 200);
  const chef = (await antrag(ml, 5, 6)).data.id; assert.equal((await ja(ml, chef)).status, 403); assert.equal((await ja(m, chef)).status, 403); assert.equal((await ja(admin, chef)).status, 200);
  assert.throws(() => db.prepare('UPDATE vacation_requests SET decided_by = user_id WHERE id = ?').run(id), /CHECK/, 'auch die Datenbank verhindert es');
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(uid('demo.mitarbeiter.halle')); assert.equal((await ja(m, id)).data.error, 'vacation_inactive');
}));

test('Urlaub: andere Gesellschaft sieht und entscheidet nichts; die Filiale kann mit Anträgen nicht wechseln', mit(async ({ s, db, uid, e, admin, antrag }) => {
  const cid = (await admin.post('/api/companies', { name: 'Zweite GmbH (fiktiv)', kind: 'franchise' })).data.id;
  db.prepare('DELETE FROM memberships WHERE branch_id = ? AND user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)').run(LEUNA, HALLE); emptyBranch(db, LEUNA);
  assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
  assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${uid('demo.leitung.leuna')}`)).status, 200);
  const ml = await s.client().as('manager_leuna'), id = (await antrag(e, 5, 6, { note: 'geheim' })).data.id;
  assert.equal((await ml.get(`/api/vacations?branch=${HALLE}`)).status, 403); assert.equal((await ml.get(`/api/my/area?branch=${HALLE}`)).status, 403);
  for (const p of ['decide', 'cancel']) assert.equal((await ml.post(`/api/vacations/${id}/${p}`, { decision: 'approved', reason: 'x' })).status, 404);
  assert.equal((await antrag(ml, 5, 6)).status, 403); assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/company`, { company_id: cid })).data.error, 'branch_in_use');
  assert.equal(db.prepare('SELECT status s FROM vacation_requests WHERE id = ?').get(id).s, 'requested');
}));

test('Dienstplan: nur eigene Schichten, nur aus einer aktiven Kasse, nächste 14 Tage; Urlaub nimmt aus der Verteilung', mit(async ({ db, uid, e, m, antrag }) => {
  const id = uid('demo.mitarbeiter.halle'), andere = uid('demo.schichtfuehrer.halle'), plan = async () => (await e.get(`/api/my/area?branch=${HALLE}`)).data.shift_plan;
  assert.deepEqual([(await plan()).source, (await plan()).shifts], ['academy', []]);
  const schicht = (u, n, pos) => db.prepare("INSERT INTO pos_shifts (company_id, branch_id, user_id, starts_at, ends_at, position, fetched_at) VALUES (1,?,?,?,?,?,'2027-01-01T08:00:00.000Z')").run(HALLE, u, `${tag(n)}T10:00:00.000Z`, `${tag(n)}T16:00:00.000Z`, pos);
  db.prepare("INSERT INTO pos_connections (company_id, base_url, key_enc, enabled, role_map, updated_at) VALUES (1,'https://kasse.example.invalid','x',1,'{}','2027-01-01T08:00:00.000Z')").run(); db.prepare('UPDATE branches SET pos_store_id = 11 WHERE id = ?').run(HALLE);
  schicht(id, 3, 'Fritteuse'); schicht(andere, 3, 'FREMD'); schicht(id, -2, 'vorbei'); schicht(id, 20, 'zu weit');
  const p = await plan(); assert.deepEqual([p.source, p.shifts.map((x) => [x.position, x.date])], ['pos', [['Fritteuse', tag(3)]]]); assert.ok(!JSON.stringify(p).includes('FREMD'));
  const v = (await antrag(e, 2, 4)).data.id; assert.equal((await m.get(`/api/vacations?branch=${HALLE}`)).data.requests.find((x) => x.id === v).planned_shifts, 1);
  const da = (wer) => shiftCandidates(db, HALLE, tag(3), 'run').includes(wer);
  assert.ok(da(id), 'nur beantragt zählt nicht'); await m.post(`/api/vacations/${v}/decide`, { decision: 'approved' }); assert.deepEqual([da(id), da(andere)], [false, true]);
  db.prepare("INSERT INTO shift_presence (branch_id, work_date, shift, user_id, status, source, updated_by) VALUES (?,?,'run',?,'present','manager',?)").run(HALLE, tag(3), id, id); assert.ok(da(id), 'ausdrücklich anwesend geht vor');
  db.prepare('UPDATE pos_connections SET enabled = 0').run(); assert.deepEqual([(await plan()).source, (await plan()).shifts], ['academy', []]);
}));

test('Aufgaben: nur die eigenen und nur mit Arbeitsfreigabe; gelöschtes Konto behält keine Urlaubstexte', mit(async ({ s, db, uid, e, m, antrag }) => {
  const id = uid('demo.mitarbeiter.halle'), andere = uid('demo.schichtfuehrer.halle'), tasks = async () => (await e.get(`/api/my/area?branch=${HALLE}`)).data.tasks; await m.get(`/api/shift/next?branch=${HALLE}&shift=open`);
  const zwei = db.prepare("SELECT id FROM task_occurrences WHERE branch_id = ? AND work_date = ? AND shift = 'open' AND status = 'open' ORDER BY id LIMIT 2").all(HALLE, berlinDate()).map((r) => r.id); assert.equal(zwei.length, 2);
  db.prepare('UPDATE task_occurrences SET assigned_to = NULL WHERE assigned_to = ?').run(id);
  for (const [k, wer] of [[0, id], [1, andere]]) db.prepare('UPDATE task_occurrences SET assigned_to = ? WHERE id = ?').run(wer, zwei[k]);
  const regel = (v) => { for (const k of ['gate_release', 'gate_hygiene']) db.prepare('INSERT OR REPLACE INTO branch_settings (branch_id, key, value) VALUES (?,?,?)').run(HALLE, k, v); };
  regel('0'); let t = await tasks(); assert.deepEqual([t.locked, t.open.map((x) => x.id)], [false, [zwei[0]]]);
  db.prepare('DELETE FROM hygiene_checks WHERE user_id = ?').run(id); regel('1'); t = await tasks(); assert.deepEqual([t.locked, t.open], [true, []]);
  await antrag(e, 5, 6, { note: 'privater Text' }); await m.post(`/api/staff/${id}/active`, { active: false });
  assert.equal(deleteExpiredAccounts(db, s.uploadDir, new Date(Date.now() + 91 * 86_400_000)), 1);
  assert.deepEqual({ ...db.prepare('SELECT note, from_date f FROM vacation_requests WHERE user_id = ?').get(id) }, { note: null, f: tag(5) });
}));

test('Mehrere Filialen: Leitung bleibt Leitung, Urlaub ist überall sichtbar, wo die Person arbeitet, und immer jemand zuständig', mit(async ({ db, uid, e, m, ml, admin, antrag }) => {
  const id = uid('demo.mitarbeiter.halle'), chefin = uid('demo.leitung.halle'), rolle = (u, b, r) => db.prepare('INSERT OR IGNORE INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(u, b, r);
  const ja = (c, x, mehr) => c.post(`/api/vacations/${x}/decide`, { decision: 'approved', ...mehr }), liste = async (c, b) => (await c.get(`/api/vacations?branch=${b}`)).data.requests;
  // Die Leitung Halle ist in Leuna nur Mitarbeiterin: Über Leuna beantragt, darf die gleichrangige Leitung trotzdem nicht entscheiden
  db.prepare('DELETE FROM memberships WHERE user_id = ? AND branch_id = ?').run(chefin, LEUNA); rolle(chefin, LEUNA, 'employee');
  const umweg = (await antrag(m, 5, 6, { branch: LEUNA })).data.id; assert.equal((await ja(ml, umweg)).data.error, 'vacation_not_yours'); assert.equal((await ja(admin, umweg)).status, 200);
  // Mitarbeiter in beiden Filialen: Schicht in Leuna warnt auch in Halle, Leuna sieht den Urlaub ohne Texte und wird informiert
  rolle(id, LEUNA, 'employee'); db.prepare("INSERT INTO pos_connections (company_id, base_url, key_enc, enabled, role_map, updated_at) VALUES (1,'https://kasse.example.invalid','x',1,'{}','2027-01-01T08:00:00.000Z')").run(); db.prepare('UPDATE branches SET pos_store_id = 22 WHERE id = ?').run(LEUNA); // nur mit verbundener Kasse gelten deren Schichten
  db.prepare("INSERT INTO pos_shifts (company_id, branch_id, user_id, starts_at, ends_at, position, fetched_at) VALUES (1,?,?,?,?,'x','2027-01-01T08:00:00.000Z')").run(LEUNA, id, `${tag(9)}T20:00:00.000Z`, `${tag(10)}T03:00:00.000Z`);
  const v = (await antrag(e, 10, 12, { note: 'nur für Halle' })).data.id, h = (await liste(m, HALLE)).find((x) => x.id === v), l = (await liste(ml, LEUNA)).find((x) => x.id === v);
  assert.deepEqual([h.planned_shifts, h.can_decide, h.note], [1, true, 'nur für Halle'], 'Nachtschicht in den ersten Urlaubstag zählt'); assert.deepEqual([l.can_decide, l.note], [false, null]);
  assert.equal((await ja(ml, v)).status, 403); assert.equal((await ja(m, v, { reason: 'intern' })).status, 200); assert.equal((await liste(ml, LEUNA)).find((x) => x.id === v).decision_note, null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE branch_id = ? AND ref = ? AND audience = 'manager'").get(LEUNA, `vacation:${v}:info`).n, 1);
  // Zwei Gesellschafts-Admins entscheiden nicht übereinander
  assert.equal((await admin.req('PUT', `/api/companies/1/admins/${uid('demo.leitung.leuna')}`)).status, 200);
  const unterAdmins = (await antrag(ml, 30, 31, { branch: LEUNA })).data.id; db.prepare('INSERT OR IGNORE INTO company_admins (company_id, user_id, created_by) VALUES (1,?,1)').run(chefin); assert.equal((await ja(m, unterAdmins)).data.error, 'vacation_not_yours'); db.prepare('DELETE FROM company_admins').run();
  // Antragsfiliale geschlossen: die andere Filiale ist zuständig
  db.prepare('UPDATE branches SET active = 0 WHERE id = ?').run(HALLE); assert.equal((await liste(ml, LEUNA)).find((x) => x.id === v).can_decide, true); db.prepare('UPDATE branches SET active = 1 WHERE id = ?').run(HALLE);
  // Person verlässt Halle: jetzt ist Leuna zuständig, Halle nicht mehr; die Meldung kommt dort an, wo die Person arbeitet
  db.prepare('DELETE FROM memberships WHERE user_id = ? AND branch_id = ?').run(id, HALLE);
  assert.equal((await m.post(`/api/vacations/${v}/cancel`, { reason: 'x' })).status, 403); assert.equal((await ml.post(`/api/vacations/${v}/cancel`, { reason: 'Engpass' })).status, 200);
  assert.match((await e.get(`/api/controls/mine?branch=${LEUNA}`)).data.reminders.map((r) => r.message).join(), /zurückgenommen/); assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE ref = ?').get(`vacation:${v}:info`).n, 0);
}));

test('Laufender Urlaub wird gekürzt, Vergangenes nicht mehr genehmigt, Zurückgezogenes ohne Text, Löschung schließt offene Anträge', mit(async ({ s, db, uid, e, m, antrag }) => {
  const id = uid('demo.mitarbeiter.halle'), row = (x) => ({ ...db.prepare('SELECT status, from_date f, to_date t, note n FROM vacation_requests WHERE id = ?').get(x) }), setze = (x, f, t) => db.prepare('UPDATE vacation_requests SET from_date = ?, to_date = ? WHERE id = ?').run(tag(f), tag(t), x);
  const a = (await antrag(e, 1, 6)).data.id; await m.post(`/api/vacations/${a}/decide`, { decision: 'approved' }); setze(a, -2, 3);
  assert.equal((await m.post(`/api/vacations/${a}/cancel`, { reason: 'Engpass' })).data.status, 'shortened'); assert.deepEqual(row(a), { status: 'approved', f: tag(-2), t: tag(-1), n: null });
  const b = (await antrag(e, 10, 11, { note: 'weg damit' })).data.id; setze(b, -5, -4); assert.equal((await m.post(`/api/vacations/${b}/decide`, { decision: 'approved' })).data.error, 'vacation_over');
  await e.post(`/api/my/vacations/${b}/withdraw`); assert.deepEqual([row(b).status, row(b).n], ['withdrawn', null]);
  const c = (await antrag(e, 20, 21)).data.id; await m.post(`/api/staff/${id}/active`, { active: false }); deleteExpiredAccounts(db, s.uploadDir, new Date(Date.now() + 91 * 86_400_000));
  assert.equal(row(c).status, 'withdrawn'); assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE ref = ?').get(`vacation:${c}`).n, 0);
}));
