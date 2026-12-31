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

// --- Aufgaben des laufenden Betriebstags nach Mitternacht (bis 06:00) ---
const vorlage = (db, titel, { shift = 'close', action = null, category = 'routine', carry = 0, frequency = 'daily', weekdays = '1234567', interval = null, station = null } = {}) =>
  Number(db.prepare("INSERT INTO task_templates (branch_id, shift, position, category, icon, title, hint, frequency, weekdays, interval_days, carry_over, action, station_id) VALUES (?,?,1,?,'clip',?,'{}',?,?,?,?,?,?)")
    .run(HALLE, shift, category, JSON.stringify({ de: titel }), frequency, weekdays, interval, carry, action, station).lastInsertRowid);
const nurDiese = (db) => db.prepare('UPDATE task_templates SET active = 0').run();
const aufgabeVon = (db, vid, tag) => db.prepare('SELECT * FROM task_occurrences WHERE template_id = ? AND work_date = ?').get(vid, tag);
const liste = async (c, shift = 'close') => (await c.get(`/api/shift/tasks?branch=${HALLE}&shift=${shift}`)).data.map((t) => [t.title, t.work_date, t.previous_day, t.overdue]);
const next = async (c, shift = 'close') => (await c.get(`/api/shift/next?branch=${HALLE}&shift=${shift}`)).data;

mit('Offene Aufgaben des Betriebstags bleiben bis 06:00 sichtbar und erledigbar, mit Datum und ohne doppelte Anzeige', [GESTERN, '22:00'], async (srv, db) => {
  nurDiese(db); const a = vorlage(db, 'Theke wischen'), b = vorlage(db, 'Boden wischen'), c = vorlage(db, 'Kühlhaus', { shift: 'open' }), d = vorlage(db, 'Mitnahme', { carry: 1 });
  let mgr = await srv.client().as('manager_halle');
  assert.equal((await next(mgr)).total, 3); await next(mgr, 'open');
  assert.equal((await mgr.post(`/api/tasks/${aufgabeVon(db, b, GESTERN).id}/complete`)).status, 200);
  um(HEUTE, '00:30'); mgr = await srv.client().as('manager_halle');
  assert.deepEqual(await liste(mgr), [['Theke wischen', GESTERN, true, false], ['Mitnahme', GESTERN, true, false]]);
  assert.deepEqual((await liste(mgr, 'open')).map((t) => t.slice(0, 3)), [['Kühlhaus', GESTERN, true], ['Kühlhaus', HEUTE, false]], 'Öffnung: Frühdienst sieht beide Tage');
  const n = await next(mgr); assert.deepEqual([n.next.title, n.next.work_date, n.next.previous_day, n.total], ['Theke wischen', GESTERN, true, 2]);
  const ov = (await mgr.get(`/api/tasks/overview?branch=${HALLE}`)).data;
  assert.deepEqual(ov.daily.map((t) => [t.title, t.date, t.previous_day]), [['Kühlhaus', GESTERN, true], ['Kühlhaus', HEUTE, false], ['Theke wischen', GESTERN, true], ['Mitnahme', GESTERN, true]]);
  const dash = (await mgr.get(`/api/dashboard?branch=${HALLE}`)).data[0];
  assert.equal(dash.overdue, 0, 'laufender Betriebstag ist noch nicht überfällig');
  assert.equal((await mgr.post(`/api/tasks/${aufgabeVon(db, a, GESTERN).id}/complete`)).status, 200);
  assert.deepEqual(await liste(mgr), [['Mitnahme', GESTERN, true, false]], 'erledigt: dieselbe Aufgabe springt nicht sofort für den neuen Tag nach');
  um(HEUTE, '06:00');
  assert.deepEqual(await liste(mgr), [['Mitnahme', GESTERN, false, true], ['Theke wischen', HEUTE, false, false], ['Boden wischen', HEUTE, false, false], ['Mitnahme', HEUTE, false, false]]);
  assert.equal((await mgr.get(`/api/dashboard?branch=${HALLE}`)).data[0].overdue, 2);
  assert.equal(aufgabeVon(db, c, GESTERN).status, 'open'); void d;
});

mit('Vor Mitternacht erledigter Hygiene-Check gilt bis 06:00 für die Aufgaben des Betriebstags, eine Sperre bleibt Sperre', [GESTERN, '22:00'], async (srv, db) => {
  nurDiese(db); const a = vorlage(db, 'Theke wischen'), b = vorlage(db, 'Boden wischen'), o = vorlage(db, 'Neu', { shift: 'open' });
  const uid = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
  db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?,'gate_release','0'),(?,'gate_hygiene','1') ON CONFLICT(branch_id, key) DO UPDATE SET value = excluded.value").run(HALLE, HALLE);
  db.prepare('DELETE FROM hygiene_checks').run();
  const check = (tag, shift, status) => db.prepare("INSERT INTO hygiene_checks (branch_id, user_id, work_date, shift, answers, all_ok, review_status) VALUES (?,?,?,?,'{}',1,?)").run(HALLE, uid, tag, shift, status);
  check(GESTERN, 'close', 'none');
  generateTasks(db, HALLE, GESTERN);
  um(HEUTE, '00:30'); const emp = await srv.client().as('employee_halle');
  assert.deepEqual([(await next(emp)).locked, (await next(emp)).next.work_date], [undefined, GESTERN]);
  assert.equal((await emp.post(`/api/tasks/${aufgabeVon(db, a, GESTERN).id}/start`)).status, 200);
  assert.equal((await emp.post(`/api/tasks/${aufgabeVon(db, a, GESTERN).id}/complete`)).status, 200);
  assert.equal((await emp.post(`/api/tasks/${aufgabeVon(db, a, HEUTE).id}/complete`)).data.error, 'hygiene_check_required', 'nicht für den neuen Tag');
  assert.equal((await next(emp, 'open')).locked, true); void o;
  check(HEUTE, 'close', 'blocked');
  assert.equal((await emp.post(`/api/tasks/${aufgabeVon(db, b, GESTERN).id}/complete`)).data.error, 'hygiene_blocked');
  um(HEUTE, '06:00'); db.prepare('DELETE FROM hygiene_checks WHERE work_date = ?').run(HEUTE);
  assert.equal((await emp.post(`/api/tasks/${aufgabeVon(db, b, GESTERN).id}/complete`)).data.error, 'hygiene_check_required', 'ab 06:00 gilt der neue Tag');
});

mit('Zuteilung nach Mitternacht: Aufgaben des Betriebstags bleiben bei dessen Besetzung und gehen nicht an die nächste Schicht', [GESTERN, '22:00'], async (srv, db) => {
  nurDiese(db); const a = vorlage(db, 'Theke wischen'), m = vorlage(db, 'Mitnahme', { carry: 1 });
  const [emp, lead] = ['demo.mitarbeiter.halle', 'demo.schichtfuehrer.halle'].map((n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id);
  const da = db.prepare("INSERT INTO shift_presence (branch_id, work_date, shift, user_id, status, source, updated_by) VALUES (?,?,'close',?,'present','manager',?)");
  da.run(HALLE, GESTERN, lead, lead); da.run(HALLE, HEUTE, emp, lead);
  let c = await srv.client().as('shift_lead_halle'); await next(c);
  const wer = (tag) => [a, m].map((v) => aufgabeVon(db, v, tag).assigned_to);
  assert.deepEqual(wer(GESTERN), [lead, lead]);
  um(HEUTE, '00:30'); c = await srv.client().as('shift_lead_halle'); const n = await next(c);
  assert.deepEqual([wer(GESTERN), wer(HEUTE)], [[lead, lead], [emp, emp]]);
  assert.deepEqual([n.personal, n.total, n.next.work_date], [true, 2, GESTERN]);
});

mit('Schädlingskontrolle zählt für den Betriebstag', [GESTERN, '23:50'], async (srv, db) => {
  nurDiese(db); const p = vorlage(db, 'Schädlingskontrolle', { action: 'pest_check', category: 'pest' });
  const kontrolle = async (c) => { const { areas } = (await c.get(`/api/pest?branch=${HALLE}`)).data; const { status } = await c.post('/api/pest', { branch: HALLE, areas: areas.map((area) => ({ area, finding: false, done: true })) });
    db.prepare('UPDATE pest_checks SET created_at = ? WHERE id = (SELECT MAX(id) FROM pest_checks)').run(new Date().toISOString()); return status; }; // Datenbank kennt die gestellte Uhr nicht
  const ab = async (c, tag) => { const r = await c.post(`/api/tasks/${aufgabeVon(db, p, tag).id}/complete`); return r.data.error ?? r.status; };
  let mgr = await srv.client().as('manager_halle'); await next(mgr); assert.equal(await kontrolle(mgr), 200);
  um(HEUTE, '00:10'); mgr = await srv.client().as('manager_halle');
  assert.deepEqual((await liste(mgr)).map((t) => t[1]), [GESTERN]);
  assert.equal(await ab(mgr, HEUTE), 'pest_missing', 'Kontrolle von gestern Abend hakt den neuen Tag nicht ab');
  assert.equal(await ab(mgr, GESTERN), 200);
  assert.equal(await kontrolle(mgr), 200);
  um(HEUTE, '06:00'); assert.equal(await ab(mgr, HEUTE), 'pest_missing', 'Kontrolle um 00:10 gehört zu gestern');
  assert.equal(await kontrolle(mgr), 200); assert.equal(await ab(mgr, HEUTE), 200);
});

mit('Fotokontrolle einer Schädlings-Station läuft über Mitternacht weiter', [GESTERN, '23:50'], async (srv, db) => {
  db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?,'strict_photos',?) ON CONFLICT(branch_id, key) DO UPDATE SET value = excluded.value").run(HALLE, JSON.stringify({ enabled: true, views: 2 }));
  const pid = Number(db.prepare("INSERT INTO pest_points (branch_id, code, location, kind) VALUES (?,'T1','Lager (fiktiv)','bait')").run(HALLE).lastInsertRowid);
  let c = await srv.client().as('manager_halle'); const id = (await c.post(`/api/photo-controls/point/${pid}`)).data.id; assert.ok(id);
  um(HEUTE, '00:10'); c = await srv.client().as('manager_halle');
  assert.equal((await c.post(`/api/photo-controls/point/${pid}`)).data.id, id);
  um(HEUTE, '06:00'); assert.notEqual((await c.post(`/api/photo-controls/point/${pid}`)).data.id, id);
});

mit('Wochenaufgabe über die Wochengrenze, Intervall ab Betriebstag, Marinade vom Abend', ['2027-01-31', '22:00'], async (srv, db) => {
  // 31.01.2027 ist ein Sonntag, danach beginnt eine neue Woche
  nurDiese(db); vorlage(db, 'Woche', { frequency: 'weekly', weekdays: '7' });
  const iv = vorlage(db, 'Intervall', { interval: 2 }), ma = vorlage(db, 'Marinieren', { action: 'marinade' });
  let mgr = await srv.client().as('manager_halle'); await next(mgr);
  const mid = db.prepare('SELECT id FROM marinades LIMIT 1').get().id, spalten = db.prepare('PRAGMA table_info(marinade_batches)').all().filter((s) => s.notnull && s.dflt_value === null && !s.pk).map((s) => s.name);
  const wert = { branch_id: HALLE, marinade_id: mid, created_by: 1, batch_code: 'T-1', created_at: new Date().toISOString() }; for (const s of spalten) wert[s] ??= 1; wert.created_at = new Date().toISOString();
  db.prepare(`INSERT INTO marinade_batches (${Object.keys(wert).join(',')}) VALUES (${Object.keys(wert).map(() => '?').join(',')})`).run(...Object.values(wert));
  um('2027-02-01', '00:20'); mgr = await srv.client().as('manager_halle');
  const ov = (await mgr.get(`/api/tasks/overview?branch=${HALLE}`)).data;
  assert.deepEqual(ov.weekly.filter((t) => t.previous_day).map((t) => [t.title, t.date]), [['Woche', '2027-01-31']]);
  for (const v of [iv, ma]) assert.equal((await mgr.post(`/api/tasks/${aufgabeVon(db, v, '2027-01-31').id}/complete`)).status, 200);
  um('2027-02-02', '12:00'); generateTasks(db, HALLE, '2027-02-02');
  assert.ok(aufgabeVon(db, iv, '2027-02-02'), 'alle 2 Tage ab dem Betriebstag 31.01.');
});
