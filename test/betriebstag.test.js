// Tagesinventur am Betriebstag (bis 06:00 zählt der Vortag) und Schwärzen nach Gesellschaftswechsel. Uhr gestellt, nur fiktive Daten.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { dailyStatus, runDailyReminders } from '../server/daily.js';
import { openItems } from '../server/handover.js';
import { generateTasks } from '../server/app.js';
import { berlinToUtc } from '../server/controls.js';

const GESTERN = '2027-01-14', HEUTE = '2027-01-15';
const um = (d, t) => mock.timers.setTime(berlinToUtc(d, t).getTime());
const mit = (name, start, fn) => test(name, async () => {
  mock.timers.enable({ apis: ['Date'], now: berlinToUtc(...start).getTime() });
  let srv;
  try { srv = await startServer(); await fn(srv, srv.db); } finally { await srv?.close(); mock.timers.reset(); }
});
const zaehle = async (c, shift, submit = true) => {
  const d = (await c.get(`/api/daily?branch=${HALLE}&shift=${shift}`)).data;
  return { tag: d.date, ...(await c.post('/api/daily', { branch: HALLE, shift, submit, lines: d.items.map((i) => ({ item_id: i.item_id, counted: 5 })) })) };
};
const zeilen = (db) => db.prepare('SELECT work_date, shift, status, on_time FROM daily_counts ORDER BY id').all().map((r) => Object.values(r));

mit('Spätzählung um 00:30 gehört zum Vortag und belegt die Zählung des neuen Tages nicht', [GESTERN, '16:00'], async (srv, db) => {
  let emp = await srv.client().as('employee_halle');
  assert.equal((await zaehle(emp, 'early')).data.on_time, true);
  um(HEUTE, '00:30'); // Sitzungen sind nach 8 Stunden abgelaufen: neu anmelden
  emp = await srv.client().as('employee_halle'); const mgr = await srv.client().as('manager_halle');
  const r = await zaehle(emp, 'late');
  assert.deepEqual([r.tag, r.status, r.data.on_time], [GESTERN, 200, false]);
  assert.deepEqual(zeilen(db), [[GESTERN, 'early', 'submitted', 1], [GESTERN, 'late', 'submitted', 0]]);
  assert.deepEqual(openItems(db, HALLE, GESTERN, 'close').inventory.filter((i) => i.kind.startsWith('daily_')), [], 'Übergabe der Schließung meldet nichts Verpasstes');
  const nachts = (await mgr.get(`/api/daily/report?branch=${HALLE}`)).data;
  assert.deepEqual([nachts.days[0].date, nachts.days[0].late.state], [GESTERN, 'late_done']);
  um(HEUTE, '05:59'); assert.equal((await emp.get(`/api/daily?branch=${HALLE}&shift=late`)).data.date, GESTERN);
  um(HEUTE, '06:00'); const neu = (await emp.get(`/api/daily?branch=${HALLE}&shift=late`)).data;
  assert.deepEqual([neu.date, neu.state], [HEUTE, 'open']);
  um(HEUTE, '22:00'); emp = await srv.client().as('employee_halle'); assert.equal((await zaehle(emp, 'late')).data.on_time, true);
});

mit('Vor Mitternacht begonnener Entwurf wird danach weitergeführt', [GESTERN, '22:30'], async (srv, db) => {
  const emp = await srv.client().as('employee_halle');
  await zaehle(emp, 'late', false);
  um(HEUTE, '00:10'); assert.equal((await zaehle(emp, 'late')).status, 200);
  assert.deepEqual(zeilen(db), [[GESTERN, 'late', 'submitted', 0]]);
});

mit('Frist nach Mitternacht (01:00) liegt am Ende des Betriebstags', [GESTERN, '23:30'], async (srv, db) => {
  const emp = await srv.client().as('employee_halle'), mgr = await srv.client().as('manager_halle');
  assert.equal((await mgr.req('PUT', '/api/daily/settings', { branch: HALLE, late: '01:00' })).status, 200);
  assert.equal(dailyStatus(db, HALLE).late.state, 'open');
  const texte = () => db.prepare("SELECT message FROM notifications WHERE branch_id = ? AND kind = 'daily_inventory' AND message LIKE '%Spätschicht%'").all(HALLE).map((r) => r.message);
  um(HEUTE, '00:20'); runDailyReminders(db, HALLE);
  assert.deepEqual(texte(), ['Tagesinventur Spätschicht: noch 40 Minuten bis 01:00 Uhr.']);
  assert.equal((await zaehle(emp, 'late')).data.on_time, true);
  um(HEUTE, '01:30'); assert.equal(dailyStatus(db, HALLE).late.state, 'on_time');
});

mit('Verpasste Frist wird nach Mitternacht nicht für den neuen Tag, sondern einmal für den Betriebstag gemeldet', [GESTERN, '22:59'], async (srv, db) => {
  um(HEUTE, '00:15'); runDailyReminders(db, HALLE); runDailyReminders(db, HALLE);
  const refs = db.prepare("SELECT ref FROM notifications WHERE branch_id = ? AND ref LIKE 'remind:daily:%' ORDER BY ref").all(HALLE).map((r) => r.ref);
  assert.deepEqual(refs, [`remind:daily:${GESTERN}:early:missed`, `remind:daily:${GESTERN}:late:missed`]);
});

mit('Inventur-Aufgabe zählt für ihren eigenen Betriebstag: um 00:30 hakt die Zählung von gestern die Aufgabe von heute nicht ab', [GESTERN, '16:00'], async (srv, db) => {
  const aufgabe = (tag, action) => { generateTasks(db, HALLE, tag); return db.prepare('SELECT o.id FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.branch_id = ? AND o.work_date = ? AND t.action = ?').get(HALLE, tag, action).id; };
  const leitung = async () => srv.client().as('manager_halle'), ab = async (c, id) => { const r = await c.post(`/api/tasks/${id}/complete`); return [r.status, r.data.error]; };
  let mgr = await leitung();
  assert.equal((await zaehle(mgr, 'early')).status, 200);
  um(HEUTE, '00:30'); mgr = await leitung();
  assert.equal((await zaehle(mgr, 'late')).tag, GESTERN);
  for (const action of ['daily_early', 'daily_late']) {
    assert.deepEqual(await ab(mgr, aufgabe(HEUTE, action)), [409, 'daily_missing'], `${action} von heute`);
    assert.equal((await ab(mgr, aufgabe(GESTERN, action)))[0], 200, `${action} von gestern`);
  }
  um(HEUTE, '12:00'); mgr = await leitung();
  assert.deepEqual(await ab(mgr, aufgabe(HEUTE, 'daily_early')), [409, 'daily_missing']);
  assert.equal((await zaehle(mgr, 'early')).tag, HEUTE);
  assert.equal((await ab(mgr, aufgabe(HEUTE, 'daily_early')))[0], 200);
});

mit('Zählung von heute hakt eine liegen gebliebene Aufgabe von gestern nicht ab', [HEUTE, '12:00'], async (srv, db) => {
  generateTasks(db, HALLE, GESTERN);
  const id = db.prepare("SELECT o.id FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.branch_id = ? AND o.work_date = ? AND t.action = 'daily_early'").get(HALLE, GESTERN).id;
  const mgr = await srv.client().as('manager_halle');
  assert.equal((await zaehle(mgr, 'early')).tag, HEUTE);
  assert.equal((await mgr.post(`/api/tasks/${id}/complete`)).data.error, 'daily_missing');
});

mit('Nach Gesellschaftswechsel: Betreiber findet und schwärzt alte Übergaben, die neue Leitung sieht sie weiter nicht', [HEUTE, '12:00'], async (srv, db) => {
  const alt = await srv.client().as('manager_leuna'), admin = await srv.client().as('admin');
  const p = (await alt.get(`/api/handover?branch=${LEUNA}&shift=open`)).data;
  const id = (await alt.post('/api/handover', { branch: LEUNA, date: p.date, shift: 'open', state: p.state, version: 0, note: 'Geheim Drei (fiktiv)' })).data.id;
  assert.equal((await admin.get(`/api/handover/history?branch=${LEUNA}`)).data.items[0].former_company, undefined);
  const cid = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Franchise Test GmbH (fiktiv)', 'franchise')").run().lastInsertRowid);
  db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = (SELECT id FROM users WHERE username = 'demo.trainer')").run(LEUNA);
  db.prepare('UPDATE branches SET company_id = ? WHERE id = ?').run(cid, LEUNA);
  // neue Leitung: nichts zu sehen, nichts zu ändern
  assert.deepEqual((await alt.get(`/api/handover/history?branch=${LEUNA}`)).data.items, []);
  assert.equal((await alt.get(`/api/handover/${id}`)).status, 404);
  assert.equal((await alt.post(`/api/handover/${id}/redact`, { field: 'note' })).status, 403);
  // Betreiber: gekennzeichnet sichtbar, nicht bestätigbar, schwärzbar
  const zeile = (await admin.get(`/api/handover/history?branch=${LEUNA}`)).data.items.find((h) => h.id === id);
  assert.equal(zeile.former_company, db.prepare('SELECT name FROM companies WHERE id = 1').get().name);
  assert.equal(zeile.can_accept, false);
  assert.equal((await admin.post(`/api/handover/${id}/accept`)).status, 404);
  assert.deepEqual((await admin.get(`/api/handover?branch=${LEUNA}&shift=open`)).data.pending, [], 'wartet nicht bei der neuen Gesellschaft');
  assert.equal((await admin.get(`/api/handover/${id}`)).data.note, 'Geheim Drei (fiktiv)');
  assert.equal((await admin.post(`/api/handover/${id}/redact`, { field: 'note' })).status, 200);
  const h = (await admin.get(`/api/handover/${id}`)).data; assert.deepEqual([h.note, h.note_redacted], [null, true]);
  for (const t of ['audit_log', 'notifications', 'shift_handovers']) assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all()).includes('Geheim'), t);
});
