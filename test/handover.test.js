// Schichtübergabe: offener Stand automatisch, Notiz, Bestätigung durch eine andere Person, danach unveränderbar, Trennung je Filiale und Gesellschaft
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { openDb } from '../server/db.js';
import { createSession } from '../server/auth.js';
import { berlinDate, addDays, generateTasks } from '../server/app.js';
import { openItems } from '../server/handover.js';
import { berlinToUtc } from '../server/controls.js';

const uid = (db, name) => db.prepare('SELECT id FROM users WHERE username = ?').get(name).id;
function account(srv, username, branch, role) {
  const id = Number(srv.db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES (?,?,'x')").run(username, username + ' (fiktiv)').lastInsertRowid);
  if (branch) srv.db.prepare('INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(id, branch, role);
  const c = srv.client(); c.cookie = 'fh_session=' + createSession(srv.db, id);
  return { id, c };
}
const url = (branch, shift, extra = '') => `/api/handover?branch=${branch}&shift=${shift}${extra}`;
async function give(c, branch, shift, note = 'Rest morgen früh (fiktiv)', over = {}) {
  const p = (await c.get(url(branch, shift))).data;
  return c.post('/api/handover', { branch, date: p.date, shift, state: p.state, version: p.current?.version ?? 0, note, ...over });
}

test('Übergabe: Stand kommt automatisch, Notiz nötig, andere Schichtleitung bestätigt, danach fest', async () => {
  const srv = await startServer();
  try {
    const a = await srv.client().as('shift_lead_halle'), b = account(srv, 'lead.zwei', HALLE, 'shift_lead');
    const pid = (await a.post('/api/problems', { branch: HALLE, description: 'Kühlung brummt (fiktiv)', category: 'cooling', priority: 'critical' })).data.problem_id;
    const inj = (await a.post('/api/problems', { branch: HALLE, description: 'Person X hat sich geschnitten (fiktiv)', category: 'injury' })).data.problem_id;
    const p = (await a.get(url(HALLE, 'run', '&lang=en'))).data;
    assert.ok(p.sections.tasks.length > 0);
    assert.ok(p.sections.tasks.every((t) => t.shift !== 'close' || t.date < p.date), 'Aufgaben der nächsten Schicht gehören nicht dazu');
    assert.equal(p.sections.problems[0].ref, pid, 'kritische Störung zuerst');
    assert.equal(p.sections.problems[0].critical, true);
    assert.equal(p.sections.problems.find((x) => x.ref === inj).text, null, 'Verletzung ohne Beschreibung');
    assert.ok(!JSON.stringify(p).includes('geschnitten'));
    assert.equal(p.count, Object.values(p.sections).flat().length);

    assert.equal((await give(a, HALLE, 'run', ' ')).data.error, 'note');
    assert.equal((await give(a, HALLE, 'run', 'x'.repeat(1001))).data.error, 'note');
    // Stand hat sich seit dem Ansehen geändert → nichts ungesehen übergeben
    await a.post('/api/problems', { branch: HALLE, description: 'Neu dazugekommen (fiktiv)' });
    assert.equal((await a.post('/api/handover', { branch: HALLE, date: p.date, shift: 'run', state: p.state, version: 0, note: 'ok ok' })).data.error, 'handover_changed');

    const r = await give(a, HALLE, 'run', 'Kühlung beobachten (fiktiv)');
    assert.equal(r.status, 200);
    // Doppeltippen erzeugt keine zweite Übergabe
    assert.equal((await give(a, HALLE, 'run', 'noch einmal', { version: 0 })).data.error, 'handover_exists');
    assert.equal((await b.c.get(url(HALLE, 'open'))).data.pending.length, 1);
    assert.equal((await a.get(`/api/handover/${r.data.id}`)).data.can_accept, false);
    assert.equal((await a.post(`/api/handover/${r.data.id}/accept`)).data.error, 'self');

    // Berichtigung vor der Bestätigung: neue Fassung, alte bleibt und ist nicht mehr bestätigbar
    const r2 = await give(a, HALLE, 'run', 'Berichtigt (fiktiv)');
    assert.equal(r2.data.version, 2);
    assert.equal((await b.c.get(`/api/handover/${r.data.id}`)).data.status, 'replaced');
    assert.equal((await b.c.post(`/api/handover/${r.data.id}/accept`)).status, 409);
    assert.equal((await b.c.post(`/api/handover/${r2.data.id}/accept`, { note: 'übernommen (fiktiv)' })).status, 200);
    assert.equal((await b.c.post(`/api/handover/${r2.data.id}/accept`)).status, 409, 'nur einmal');
    assert.equal((await give(b.c, HALLE, 'run')).data.error, 'handover_done');

    // Späteres Beheben ändert den festgehaltenen Stand nicht
    srv.db.prepare("UPDATE problems SET status = 'resolved' WHERE id = ?").run(pid);
    const h = (await a.get(`/api/handover/${r2.data.id}`)).data;
    assert.ok(h.sections.problems.some((x) => x.ref === pid));
    assert.deepEqual([h.status, h.note, h.accept_note, h.accepted_by], ['accepted', 'Berichtigt (fiktiv)', 'übernommen (fiktiv)', 'lead.zwei (fiktiv)']);
    const hist = (await a.get(`/api/handover/history?branch=${HALLE}`)).data;
    assert.deepEqual(hist.items.map((x) => [x.version, x.status]), [[2, 'accepted'], [1, 'replaced']]);
    assert.equal(hist.more, false);
    for (const act of ['handover_give', 'handover_accept']) assert.ok(srv.db.prepare('SELECT 1 FROM audit_log WHERE action = ?').get(act), act);
  } finally { await srv.close(); }
});

test('Datenbank lehnt Änderung, Löschen und Selbstbestätigung ab', async () => {
  const srv = await startServer();
  try {
    const db = srv.db, a = await srv.client().as('shift_lead_halle'), me = uid(db, 'demo.schichtfuehrer.halle'), other = uid(db, 'demo.leitung.halle');
    const id = (await give(a, HALLE, 'open')).data.id, now = new Date().toISOString();
    assert.throws(() => db.prepare('UPDATE shift_handovers SET accepted_by = ?, accepted_at = ? WHERE id = ?').run(me, now, id), /CHECK/);
    for (const set of ["note = 'x'", "snapshot = '{}'", 'open_count = 0', "handed_at = 'x'", `handed_by = ${other}`, `branch_id = ${LEUNA}`])
      assert.throws(() => db.exec(`UPDATE shift_handovers SET ${set}, accepted_by = ${uid(db, 'demo.admin')}, accepted_at = 'x' WHERE id = ${id}`), /handover_locked/, set);
    db.prepare('UPDATE shift_handovers SET accepted_by = ?, accepted_at = ? WHERE id = ?').run(other, now, id);
    assert.throws(() => db.exec(`UPDATE shift_handovers SET accept_note = 'nachträglich' WHERE id = ${id}`), /handover_locked/);
    assert.throws(() => db.exec(`UPDATE shift_handovers SET accepted_by = NULL, accepted_at = NULL WHERE id = ${id}`), /handover_locked/);
    assert.throws(() => db.exec(`DELETE FROM shift_handovers WHERE id = ${id}`), /handover_locked/);
    assert.throws(() => db.exec(`INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, handed_by, handed_at)
      SELECT branch_id, company_id, work_date, shift, 2, '{}', 0, handed_by, handed_at FROM shift_handovers WHERE id = ${id}`), /handover_locked/, 'nach Bestätigung keine neue Fassung');
  } finally { await srv.close(); }
});

test('Fremdtest je Route: andere Filiale, andere Gesellschaft, falsche Rolle, ohne Anmeldung', async () => {
  const srv = await startServer();
  try {
    const db = srv.db, a = await srv.client().as('shift_lead_halle');
    const id = (await give(a, HALLE, 'open')).data.id, date = berlinDate();
    // Leuna wird eigene Gesellschaft; dort ein eigener Schichtführer
    const cid = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Franchise Test GmbH (fiktiv)', 'franchise')").run().lastInsertRowid);
    db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = ?").run(LEUNA, uid(db, 'demo.trainer'));
    db.prepare('UPDATE branches SET company_id = ? WHERE id = ?').run(cid, LEUNA);
    const who = [
      [account(srv, 'lead.leuna', LEUNA, 'shift_lead').c, 403, 'fremde Gesellschaft'], [await srv.client().as('manager_leuna'), 403, 'fremde Leitung'],
      [await srv.client().as('employee_halle'), 403, 'Mitarbeiter'], [await srv.client().as('trainer'), 403, 'Trainer'], [srv.client(), 401, 'ohne Anmeldung'],
    ];
    const routes = [['GET', url(HALLE, 'open')], ['GET', `/api/handover/history?branch=${HALLE}`], ['GET', `/api/handover/${id}`],
      ['POST', '/api/handover', { branch: HALLE, date, shift: 'run', state: '', version: 0, note: 'fremd' }], ['POST', `/api/handover/${id}/accept`, { note: 'fremd' }], ['POST', `/api/handover/${id}/redact`, { field: 'note' }], ['PUT', '/api/handover/settings', { branch: HALLE, retention_days: 90 }]];
    for (const [c, status, name] of who) for (const [m, path, body] of routes) assert.equal((await c.req(m, path, body)).status, status, `${name}: ${m} ${path}`);
    // Fremde Filialnummer im Körper hilft nicht: die Filiale kommt aus der Übergabe
    assert.equal((await who[0][0].post(`/api/handover/${id}/accept`, { branch: LEUNA })).status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM shift_handovers').get().n, 1);
    assert.equal(db.prepare('SELECT accepted_by a FROM shift_handovers').get().a, null);
    assert.equal((await a.get('/api/handover/9999')).status, 404);
  } finally { await srv.close(); }
});

test('Filiale wechselt die Gesellschaft: neue Leitung sieht alte Übergaben nicht', async () => {
  const srv = await startServer();
  try {
    const db = srv.db, old = await srv.client().as('manager_leuna');
    const id = (await give(old, LEUNA, 'open')).data.id;
    const cid = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Franchise Test GmbH (fiktiv)', 'franchise')").run().lastInsertRowid);
    db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = ?").run(LEUNA, uid(db, 'demo.trainer'));
    db.prepare('UPDATE branches SET company_id = ? WHERE id = ?').run(cid, LEUNA);
    const neu = account(srv, 'lead.neu', LEUNA, 'shift_lead').c;
    assert.equal((await neu.get(`/api/handover/${id}`)).status, 404);
    assert.equal((await neu.post(`/api/handover/${id}/accept`)).status, 404);
    const p = (await neu.get(url(LEUNA, 'open'))).data;
    assert.deepEqual([p.pending, p.current], [[], null]);
    assert.deepEqual((await neu.get(`/api/handover/history?branch=${LEUNA}`)).data.items, []);
  } finally { await srv.close(); }
});

test('Offener Stand nutzt nur hinterlegte Fristen: Kontrollen, Temperatur, Sperren, Inventurabweichung, Bestand, Vortag', async () => {
  const srv = await startServer();
  try {
    const db = srv.db, lead = await srv.client().as('shift_lead_halle'), emp = uid(db, 'demo.mitarbeiter.halle');
    const today = berlinDate(), noon = berlinToUtc(today, '12:00');
    await lead.get(url(HALLE, 'open')); // legt Aufgaben und Kontrollen des Tages an
    for (const t of ['holds', 'timers', 'marinade_batches', 'stock_alerts']) db.exec(`DELETE FROM ${t} WHERE branch_id = ${HALLE}`);
    db.exec(`UPDATE fryers SET blocked = 0`);
    const base = openItems(db, HALLE, today, 'open', noon);
    assert.deepEqual([base.controls.filter((c) => c.kind !== 'overdue'), base.inventory.filter((i) => i.kind === 'daily_missed')], [[], []]);

    const list = db.prepare('SELECT id, name FROM control_lists WHERE branch_id = ? ORDER BY id LIMIT 1').get(HALLE);
    const run = (slot, time, set = {}) => db.prepare('INSERT INTO control_runs (list_id, branch_id, due_date, slot, due_time, due_at, status, temp_alarm, temperature, assigned_to) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(list.id, HALLE, today, slot, time, berlinToUtc(today, time).toISOString(), set.status || 'open', set.alarm ? 1 : 0, set.temp ?? null, emp);
    run(91, '11:00'); run(92, '22:00'); run(93, '10:00', { status: 'done', alarm: 1, temp: 9 }); run(94, '10:00', { status: 'done' });
    db.prepare("INSERT INTO holds (branch_id, item_name, qty, unit, reason, source, created_by, created_at) VALUES (?, 'Filet (fiktiv)', 2, 'kg', 'Test', 'manual', ?, ?)").run(HALLE, emp, berlinToUtc(today, '11:00').toISOString());
    const item = db.prepare('SELECT id, name FROM items ORDER BY id LIMIT 1').get();
    const cnt = Number(db.prepare("INSERT INTO inventory_counts (branch_id, week, started_by, status, submitted_by, submitted_at) VALUES (?, '2000-W01', ?, 'submitted', ?, ?)").run(HALLE, emp, emp, noon.toISOString()).lastInsertRowid);
    db.prepare('INSERT INTO inventory_lines (count_id, item_id, counted, expected, counted_by) VALUES (?,?,3,5,?)').run(cnt, item.id, emp);

    const mid = openItems(db, HALLE, today, 'run', noon), of = (s, k) => s.filter((x) => x.kind === k);
    assert.ok(of(mid.controls, 'overdue').some((c) => c.time === '11:00'));
    assert.ok(!mid.controls.some((c) => c.time === '22:00'), 'noch nicht fällig');
    assert.deepEqual(of(mid.controls, 'temperature').map((c) => c.value), [9]);
    assert.equal(of(mid.controls, 'hold').length, 1);
    assert.deepEqual(of(mid.inventory, 'difference').map((d) => [d.text, d.value, d.expected]), [[item.name, 3, 5]]);
    const end = openItems(db, HALLE, today, 'close', noon);
    assert.ok(of(end.controls, 'open').some((c) => c.time === '22:00'), 'zur Schließung zählt alles, was heute noch offen ist');
    assert.equal(end.inventory.filter((i) => i.kind.startsWith('daily_')).length, 2);
    assert.ok(end.tasks.length > mid.tasks.length);
    // Andere Filiale sieht nichts davon
    assert.ok(!JSON.stringify(openItems(db, LEUNA, today, 'close', noon)).includes('Filet (fiktiv)'));

    // Erledigt gemeldete Störung lässt die Aufgabe nicht verschwinden
    const occ = db.prepare("SELECT id FROM task_occurrences WHERE branch_id = ? AND work_date = ? AND shift = 'open' ORDER BY id LIMIT 1").get(HALLE, today).id;
    const n = () => openItems(db, HALLE, today, 'open', noon);
    const before = n().tasks.length, probs = n().problems.length;
    db.prepare("UPDATE task_occurrences SET status = 'problem' WHERE id = ?").run(occ);
    db.prepare("INSERT INTO problems (branch_id, occurrence_id, description, reported_by, reported_at) VALUES (?,?,'fiktiv',?,?)").run(HALLE, occ, emp, berlinToUtc(today, '11:00').toISOString());
    assert.deepEqual([n().tasks.length, n().problems.length], [before - 1, probs + 1]);
    db.prepare("UPDATE problems SET status = 'resolved' WHERE occurrence_id = ?").run(occ);
    assert.equal(n().tasks.filter((t) => t.kind === 'problem').length, 1);

    // Nur heute und gestern; keine erfundenen Schichten
    generateTasks(db, HALLE, addDays(today, -1));
    assert.equal((await lead.get(url(HALLE, 'close', `&date=${addDays(today, -1)}`))).status, 200);
    for (const d of [addDays(today, -2), addDays(today, 1), 'x']) assert.equal((await lead.get(url(HALLE, 'close', `&date=${d}`))).status, 400, d);
    assert.equal((await lead.get(url(HALLE, 'nacht'))).status, 400);
    assert.equal((await give(lead, HALLE, 'run', 'ok ok', { date: addDays(today, 1) })).status, 400);
  } finally { await srv.close(); }
});

test('Verlauf blättert je 20', async () => {
  const srv = await startServer();
  try {
    const db = srv.db, lead = await srv.client().as('shift_lead_halle'), me = uid(db, 'demo.schichtfuehrer.halle');
    const ins = db.prepare("INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, handed_by, handed_at) VALUES (?,1,?,'open',1,'{}',0,?,'2026-01-01T00:00:00.000Z')");
    for (let i = 0; i < 25; i++) ins.run(HALLE, `2026-01-${String(i + 1).padStart(2, '0')}`, me);
    const one = (await lead.get(`/api/handover/history?branch=${HALLE}`)).data;
    assert.deepEqual([one.items.length, one.more], [20, true]);
    const two = (await lead.get(`/api/handover/history?branch=${HALLE}&before=${one.items.at(-1).id}`)).data;
    assert.deepEqual([two.items.length, two.more], [5, false]);
    assert.equal((await lead.get(`/api/handover/history?branch=${HALLE}&before=abc`)).status, 400);
  } finally { await srv.close(); }
});

test('Update einer gefüllten Datenbank: Daten bleiben, Tabelle ist da, Schema wie neu angelegt; keine Arbeitszeit-Spalten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-ho-')), file = join(dir, 'a.db');
  const schema = (d) => d.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  try {
    const neu = openDb(), last = neu.prepare('SELECT version FROM schema_version').get().version;
    const alt = openDb(file, { upTo: last - 1 });
    assert.ok(!alt.prepare("SELECT 1 FROM sqlite_master WHERE name = 'shift_handovers'").get(), 'Migration ist die letzte');
    alt.exec(`INSERT INTO branches (id, code, name) VALUES (1, 'A', 'Filiale A'); INSERT INTO users (id, username, display_name, password_hash) VALUES (1, 'eins', 'Eins', 'x'), (2, 'zwei', 'Zwei', 'x');
      INSERT INTO shift_approvals (branch_id, work_date, shift, approved_by) VALUES (1, '2026-12-30', 'close', 1); INSERT INTO problems (branch_id, description, reported_by) VALUES (1, 'fiktiv', 1)`);
    const read = (d) => ['branches', 'users', 'shift_approvals', 'problems'].map((t) => d.prepare(`SELECT * FROM ${t}`).all());
    const before = read(alt); alt.close();
    const db = openDb(file);
    assert.deepEqual(read(db), before);
    assert.deepEqual(schema(db), schema(neu));
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    db.exec("INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, handed_by, handed_at) VALUES (1, 1, '2026-12-31', 'close', 1, '{}', 0, 1, 'x')");
    assert.throws(() => db.exec("INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, handed_by, handed_at) VALUES (1, 1, '2026-12-31', 'run', 2, '{}', 0, 1, 'x')"), /handover_locked/);
    assert.ok(!db.prepare('PRAGMA table_info(shift_handovers)').all().some((c) => /hours|minutes|break|start|end_/.test(c.name)));
    db.close(); neu.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
