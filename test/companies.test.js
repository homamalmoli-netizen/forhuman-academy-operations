// Gesellschaften / Franchise-Trennung (Hauptauftrag #20, Abschnitt 2). Nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, emptyBranch, Client, HALLE, LEUNA } from './helpers.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, audit } from '../server/db.js';
import { hashPassword } from '../server/auth.js';
import { seedBase } from '../server/seed.js';
import { branchRecords } from '../server/companies.js';
import { berlinDate, addDays, generateTasks, createApp } from '../server/app.js';
import { runReminders } from '../server/inventory.js';
import { runControlReminders } from '../server/controls.js';
import { runDailyReports } from '../server/reports.js';
import { escalateProblems } from '../server/incidents.js';
import { remindMaintenance } from '../server/maintenance.js';
import { escalateLeaderControl } from '../server/quality.js';

/** Dieselben Läufe wie in server/index.js, für vier Tage im Voraus und mit geöffneter Schichtseite */
function hintergrund(db) {
  const tell = (d, b, kind, message, ref, user = null, audience = 'manager') => d.prepare('INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, user_id, audience) VALUES (?,?,?,?,?,?)').run(b, kind, message, ref, user, audience).changes;
  for (let i = 0; i < 4; i++) {
    const day = addDays(berlinDate(), i), late = new Date(`${day}T22:30:00Z`);
    for (const { id } of db.prepare('SELECT id FROM branches').all()) { generateTasks(db, id, day); runReminders(db, id, day, late); runControlReminders(db, id, late, tell); escalateProblems(db, id, late, tell); remindMaintenance(db, id, tell, day); escalateLeaderControl(db, id, late, tell); }
    runDailyReports(db, late, tell);
  }
}
import { createSession } from '../server/auth.js';

// Fiktives Konto direkt anlegen und anmelden (ohne Passwortwechsel-Schritt)
function loginAs(srv, username, display = 'Fiktiv') {
  const id = Number(srv.db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES (?,?,'x')").run(username, display).lastInsertRowid);
  const c = srv.client();
  c.cookie = 'fh_session=' + createSession(srv.db, id);
  return { id, c };
}
// Danach darf Leuna wechseln: niemand arbeitet in beiden Filialen, und es gibt keine Unterlagen
const trainerOutOfLeuna = (db) => { db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = (SELECT id FROM users WHERE username = 'demo.trainer')").run(LEUNA); emptyBranch(db, LEUNA); };

test('Ausgangslage: eine Gesellschaft mit allen Filialen; nur Betreiber sieht und verwaltet Gesellschaften', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin'), mgr = await srv.client().as('manager_halle'), emp = await srv.client().as('employee_halle');
    const all = await admin.get('/api/companies');
    assert.equal(all.status, 200);
    assert.equal(all.data.length, 1);
    assert.deepEqual(all.data[0].branches.map((b) => b.id).sort(), [HALLE, LEUNA]);
    assert.ok(all.data[0].staff > 0);
    assert.deepEqual((await mgr.get('/api/companies')).data, []);
    assert.deepEqual((await emp.get('/api/companies')).data, []);
    for (const c of [mgr, emp]) {
      assert.equal((await c.post('/api/companies', { name: 'Fremd Test GmbH (fiktiv)' })).status, 403);
      assert.equal((await c.patch('/api/companies/1', { name: 'Übernommen' })).status, 403);
      assert.equal((await c.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: 1 })).status, 403);
      assert.equal((await c.req('PUT', '/api/companies/1/admins/1')).status, 403);
    }
    assert.equal((await srv.client().get('/api/companies')).status, 401);
    const br = (await mgr.get('/api/branches')).data;
    assert.equal(br[0].company_id, 1);
    assert.ok(br[0].company_name);
  } finally { await srv.close(); }
});

test('Betreiber legt Gesellschaft an; Filiale wechselt nur, wenn kein Konto in zwei Gesellschaften landet', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const made = await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' });
    assert.equal(made.status, 200);
    const cid = made.data.id;
    assert.equal((await admin.post('/api/companies', { name: 'franchise test gmbh (FIKTIV)' })).status, 409);
    assert.equal((await admin.post('/api/companies', { name: 'x' })).status, 400);
    assert.equal((await admin.post('/api/companies', { name: 'Andere (fiktiv)', kind: 'konzern' })).status, 400);
    // demo.trainer arbeitet in Halle UND Leuna → Wechsel wird abgelehnt, nichts ändert sich
    const blocked = await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.error, 'company_mismatch');
    assert.equal(srv.db.prepare('SELECT company_id FROM branches WHERE id = ?').get(LEUNA).company_id, 1);
    trainerOutOfLeuna(srv.db);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    const list = (await admin.get('/api/companies')).data;
    assert.deepEqual(list.find((c) => c.id === cid).branches.map((b) => b.id), [LEUNA]);
    assert.deepEqual(list.find((c) => c.id === 1).branches.map((b) => b.id), [HALLE]);
    assert.equal((await admin.patch(`/api/companies/${cid}`, { active: false })).status, 409, 'Gesellschaft mit aktiver Filiale nicht deaktivierbar');
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: 999 })).status, 404);
    assert.ok(srv.db.prepare("SELECT 1 FROM audit_log WHERE action = 'branch_company'").get());
  } finally { await srv.close(); }
});

test('Ein Konto – eine Gesellschaft: Datenbank und API lehnen Rollen in zwei Gesellschaften ab', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    trainerOutOfLeuna(srv.db);
    await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid });
    const emp = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
    assert.throws(() => srv.db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'employee')").run(emp, LEUNA), /company_mismatch/);
    const users = srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const both = await admin.post('/api/admin/users', { username: 'zwei.firmen', display_name: 'Fiktiv Zwei', password: 'ein-langes-testpasswort', memberships: [{ branch_id: HALLE, role: 'employee' }, { branch_id: LEUNA, role: 'employee' }] });
    assert.equal(both.status, 409);
    assert.equal(both.data.error, 'company_mismatch');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, users, 'kein halb angelegtes Konto');
    // Mitarbeiter aus Halle kann nicht Admin der anderen Gesellschaft werden; Betreiber braucht keine Zuordnung
    assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${emp}`)).status, 409);
    const op = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.admin'").get().id;
    assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${op}`)).status, 400);
    assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/99999`)).status, 404);
  } finally { await srv.close(); }
});

test('Franchisenehmer (Gesellschafts-Admin): Leitung nur in eigenen Filialen, keine Sicht auf andere Gesellschaften', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    trainerOutOfLeuna(srv.db);
    await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid });
    const fr = loginAs(srv, 'franchise.fiktiv', 'Franchisenehmer (fiktiv)');
    assert.deepEqual((await fr.c.get('/api/me')).data.branches, [], 'ohne Zuordnung keine Filiale');
    assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${fr.id}`)).status, 200);
    const me = (await fr.c.get('/api/me')).data;
    assert.equal(me.is_admin, false);
    assert.deepEqual(me.branches.map((b) => [b.id, b.roles]), [[LEUNA, ['manager']]]);
    // eigene Filiale: Mitarbeiter, Nachweise (Dokumente), Leitungsübersicht
    assert.equal((await fr.c.get(`/api/staff?branch=${LEUNA}`)).status, 200);
    assert.equal((await fr.c.get(`/api/certificates?branch=${LEUNA}`)).status, 200);
    // fremde Gesellschaft: alles gesperrt
    for (const p of [`/api/staff?branch=${HALLE}`, `/api/certificates?branch=${HALLE}`, `/api/readiness?branch=${HALLE}`, `/api/photo-controls?branch=${HALLE}`, `/api/tasks/overview?branch=${HALLE}`]) {
      assert.equal((await fr.c.get(p)).status, 403, p);
    }
    assert.equal((await fr.c.post('/api/staff', { branch: HALLE, display_name: 'Fremd (fiktiv)', username: 'fremd.fiktiv', role: 'employee' })).status, 403);
    assert.equal((await fr.c.get('/api/admin/users')).status, 403);
    // Gesellschaftsliste: nur die eigene, ohne Admin-Liste; keine Verwaltung
    const own = (await fr.c.get('/api/companies')).data;
    assert.deepEqual(own.map((c) => c.id), [cid]);
    assert.equal(own[0].admins, undefined);
    assert.equal((await fr.c.post('/api/companies', { name: 'Noch eine (fiktiv)' })).status, 403);
    assert.equal((await fr.c.req('PUT', `/api/branches/${HALLE}/company`, { company_id: cid })).status, 403);
    // Leitung Halle sieht Leuna (jetzt andere Gesellschaft) weiterhin nicht
    const mgr = await srv.client().as('manager_halle');
    assert.equal((await mgr.get(`/api/staff?branch=${LEUNA}`)).status, 403);
    // Entzug wirkt sofort
    assert.equal((await admin.req('DELETE', `/api/companies/${cid}/admins/${fr.id}`)).status, 200);
    assert.equal((await fr.c.get(`/api/staff?branch=${LEUNA}`)).status, 403);
    // Betreiber sieht weiter alles (Zentrale)
    const all = (await admin.get('/api/companies')).data;
    assert.equal(all.length, 2);
    assert.equal((await admin.get(`/api/staff?branch=${HALLE}`)).status, 200);
    assert.equal((await admin.get(`/api/staff?branch=${LEUNA}`)).status, 200);
  } finally { await srv.close(); }
});

test('Deaktivierte Gesellschaft gibt keine Rechte mehr', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const cid = (await admin.post('/api/companies', { name: 'Leer Test GmbH (fiktiv)' })).data.id;
    const fr = loginAs(srv, 'leer.fiktiv');
    await admin.req('PUT', `/api/companies/${cid}/admins/${fr.id}`);
    assert.equal((await fr.c.get('/api/companies')).data.length, 1);
    assert.equal((await admin.patch(`/api/companies/${cid}`, { active: false })).status, 200);
    assert.deepEqual((await fr.c.get('/api/companies')).data, []);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 400);
  } finally { await srv.close(); }
});

// --- Befunde der unabhängigen Prüfung (23.12.2026) ---

test('Filialleitung kann das Konto eines Gesellschafts-Admins nicht übernehmen (Reset, Deaktivieren, Rollen); alte Codes verfallen', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin'), mgr = await srv.client().as('manager_halle');
    // fiktives Konto: Mitarbeiter in Halle; Leitung Halle erzeugt einen Reset-Code, solange das erlaubt ist
    const t = loginAs(srv, 'spaeter.admin', 'Später Admin (fiktiv)');
    srv.db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'employee')").run(t.id, HALLE);
    const before = await mgr.post(`/api/staff/${t.id}/reset`);
    assert.equal(before.status, 200);
    assert.ok(before.data.invite_code);
    // Betreiber ernennt das Konto zum Admin der Gesellschaft 1
    assert.equal((await admin.req('PUT', `/api/companies/1/admins/${t.id}`)).status, 200);
    const redeem = await srv.client().post('/api/invite/redeem', { code: before.data.invite_code, password: 'uebernahme-versuch-1', password2: 'uebernahme-versuch-1' });
    assert.notEqual(redeem.status, 200, 'vor der Ernennung erzeugter Code darf nicht mehr gelten');
    assert.equal((await mgr.post(`/api/staff/${t.id}/reset`)).status, 403);
    assert.equal((await mgr.post(`/api/staff/${t.id}/active`, { active: false })).status, 403);
    assert.equal((await mgr.req('PUT', `/api/staff/${t.id}/roles`, { branch: HALLE, roles: ['employee'] })).status, 403);
    assert.equal(srv.db.prepare('SELECT active FROM users WHERE id = ?').get(t.id).active, 1);
    // Betreiber darf weiterhin
    assert.equal((await admin.post(`/api/staff/${t.id}/reset`)).status, 200);
  } finally { await srv.close(); }
});

test('Deaktivieren nur mit echtem Wahrheitswert; neue Filiale braucht eine aktive Gesellschaft', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    for (const v of [0, null, 'false', '']) assert.equal((await admin.patch('/api/companies/1', { active: v })).status, 400, String(v));
    assert.equal(srv.db.prepare('SELECT active FROM companies WHERE id = 1').get().active, 1);
    // genau eine aktive Gesellschaft → wird übernommen
    const one = await admin.post('/api/admin/branches', { code: 'test-eins', name: 'Testfiliale Eins (fiktiv)' });
    assert.equal(one.status, 200);
    assert.equal(srv.db.prepare("SELECT company_id FROM branches WHERE code = 'test-eins'").get().company_id, 1);
    // zwei aktive Gesellschaften → Auswahl ist Pflicht
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    assert.equal((await admin.post('/api/admin/branches', { code: 'test-zwei', name: 'Testfiliale Zwei (fiktiv)' })).status, 400);
    assert.equal((await admin.post('/api/admin/branches', { code: 'test-zwei', name: 'Testfiliale Zwei (fiktiv)', company_id: cid })).status, 200);
    assert.equal(srv.db.prepare("SELECT company_id FROM branches WHERE code = 'test-zwei'").get().company_id, cid);
    // deaktivierte oder unbekannte Gesellschaft → abgelehnt
    const dead = (await admin.post('/api/companies', { name: 'Leer Test GmbH (fiktiv)' })).data.id;
    await admin.patch(`/api/companies/${dead}`, { active: false });
    assert.equal((await admin.post('/api/admin/branches', { code: 'test-drei', name: 'Testfiliale Drei (fiktiv)', company_id: dead })).status, 400);
    assert.equal((await admin.post('/api/admin/branches', { code: 'test-drei', name: 'Testfiliale Drei (fiktiv)', company_id: 9999 })).status, 400);
    assert.equal(srv.db.prepare("SELECT 1 FROM branches WHERE code = 'test-drei'").get(), undefined);
  } finally { await srv.close(); }
});

test('Datenbank-Sperre gilt auch bei UPDATE und für Admins zweier Gesellschaften; Filialwechsel nennt blockierende Konten', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    // Wechsel blockiert: demo.trainer hat Rollen in beiden Filialen → Meldung nennt die Konto-Nr.
    const trainer = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.trainer'").get().id;
    const blocked = await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid });
    assert.equal(blocked.status, 409);
    assert.match(blocked.data.message, new RegExp(`Konto-Nr\\. .*\\b${trainer}\\b`));
    trainerOutOfLeuna(srv.db);
    // zweiter Zweig: Mitglied von Leuna ist Admin der alten Gesellschaft → blockiert
    const lead = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.leuna'").get().id;
    assert.equal((await admin.req('PUT', `/api/companies/1/admins/${lead}`)).status, 200);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 409);
    assert.equal((await admin.req('DELETE', `/api/companies/1/admins/${lead}`)).status, 200);
    // erlaubter Fall: Admin der alten Gesellschaft OHNE Rolle in Leuna verliert nach dem Wechsel den Zugriff
    const old = loginAs(srv, 'alt.admin', 'Alt-Admin (fiktiv)');
    await admin.req('PUT', `/api/companies/1/admins/${old.id}`);
    assert.equal((await old.c.get(`/api/staff?branch=${LEUNA}`)).status, 200);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    assert.equal((await old.c.get(`/api/staff?branch=${LEUNA}`)).status, 403);
    assert.equal((await old.c.get(`/api/staff?branch=${HALLE}`)).status, 200);
    // ein Konto kann nicht Admin zweier Gesellschaften sein
    assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${old.id}`)).status, 409);
    // UPDATE-Umgehung
    const emp = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
    assert.throws(() => srv.db.prepare('UPDATE memberships SET branch_id = ? WHERE user_id = ? AND branch_id = ?').run(LEUNA, old.id, HALLE).changes
      || srv.db.prepare('UPDATE memberships SET user_id = ? WHERE branch_id = ? AND user_id = ?').run(old.id, LEUNA, lead), /company_mismatch/);
    await admin.req('PUT', `/api/companies/1/admins/${emp}`); // Mitarbeiter Halle wird Admin der Gesellschaft 1
    assert.throws(() => srv.db.prepare('UPDATE company_admins SET company_id = ? WHERE user_id = ?').run(cid, emp), /company_mismatch/, 'hat Rolle in Halle (Gesellschaft 1)');
    assert.throws(() => srv.db.prepare('UPDATE company_admins SET user_id = ? WHERE user_id = ?').run(lead, old.id), /company_mismatch/);
    // innerhalb derselben Gesellschaft bleibt UPDATE erlaubt
    assert.doesNotThrow(() => srv.db.prepare("UPDATE memberships SET role = role WHERE user_id = ?").run(emp));
  } finally { await srv.close(); }
});

test('Gesellschafts-Admin ohne eigene Filialrolle gilt in seinen Filialen als Leitung (Lernbereiche, Einsatzbereitschaft)', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const fr = loginAs(srv, 'franchise.fiktiv', 'Franchisenehmer (fiktiv)');
    await admin.req('PUT', `/api/companies/1/admins/${fr.id}`);
    const { areaVisible } = await import('../server/training.js');
    const u = { id: fr.id, is_admin: false };
    assert.equal(areaVisible(srv.db, u, HALLE, 'lead'), true);
    assert.equal(areaVisible(srv.db, u, HALLE, 'admin'), false);
    assert.equal(areaVisible(srv.db, { id: srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, is_admin: false }, HALLE, 'lead'), false);
    assert.equal((await fr.c.get(`/api/readiness?branch=${HALLE}`)).status, 200);
  } finally { await srv.close(); }
});

test('Artikel-Stammdaten pflegt nur die Zentrale (Betreiberentscheidung 23.12.2026)', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin'), mgr = await srv.client().as('manager_halle');
    const fr = loginAs(srv, 'franchise.fiktiv', 'Franchisenehmer (fiktiv)');
    await admin.req('PUT', `/api/companies/1/admins/${fr.id}`);
    const n = srv.db.prepare('SELECT COUNT(*) AS n FROM items').get().n;
    for (const c of [mgr, fr.c]) assert.equal((await c.post('/api/items', { branch: HALLE, name: 'Fremdartikel (fiktiv)', unit: 'kg' })).status, 403);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM items').get().n, n);
    assert.equal((await admin.post('/api/items', { branch: HALLE, name: 'Zentralartikel (fiktiv)', unit: 'kg' })).status, 200);
    const item = srv.db.prepare('SELECT id FROM items WHERE active = 1 LIMIT 1').get().id;
    assert.equal((await fr.c.req('PUT', `/api/items/${item}/rhythm`, { branch: HALLE, rhythm: 'daily' })).status, 403);
  } finally { await srv.close(); }
});

test('Filiale mit Unterlagen wechselt die Gesellschaft nicht: Nachweise, Fotos und Störungen bleiben bei der alten', async () => {
  const srv = await startServer(), { db } = srv;
  try {
    const admin = await srv.client().as('admin');
    const cid = (await admin.post('/api/companies', { name: 'Neue Firma GmbH (fiktiv)', kind: 'franchise' })).data.id;
    trainerOutOfLeuna(db);
    const move = (company_id = cid) => admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id }), owner = () => db.prepare('SELECT company_id FROM branches WHERE id = ?').get(LEUNA).company_id;
    const emp = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.leuna'").get().id;
    const blocked = async (why) => { const r = await move(); assert.equal(r.status, 409, why); assert.equal(r.data.error, 'branch_in_use', why); assert.match(r.data.message, /neue Filiale anlegen/); assert.equal(owner(), 1, why); };
    // je Art eine einzelne Unterlage sperrt; ohne sie ginge es
    const one = async (why, table, row) => {
      const k = Object.keys(row), id = db.prepare(`INSERT INTO ${table} (${k}) VALUES (${k.map(() => '?')})`).run(...Object.values(row)).lastInsertRowid;
      await blocked(why); db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(id); assert.deepEqual(branchRecords(db, LEUNA), [], why);
    };
    const leuna = await srv.client().as('employee_leuna');
    await leuna.photo(LEUNA, 'problem'); await blocked('Foto über die App'); emptyBranch(db, LEUNA);
    await one('Störung', 'problems', { branch_id: LEUNA, description: 'Test (fiktiv)', reported_by: emp });
    await one('Nachweis in einer anderen Filiale der alten Gesellschaft', 'certificates', { user_id: emp, branch_id: HALLE, type: 'ifsg_followup', issued_on: '2026-01-01', uploaded_by: emp });
    // Was der laufende Betrieb für jede Filiale von selbst anlegt, sperrt nicht; sobald jemand daran arbeitet, schon
    hintergrund(db);
    const auto = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE branch_id = ?`).get(LEUNA).n;
    for (const t of ['task_occurrences', 'control_runs', 'daily_reports', 'notifications']) assert.ok(auto(t) > 0, `${t} wird automatisch angelegt`);
    assert.deepEqual(branchRecords(db, LEUNA), []);
    const touch = async (why, t, set, back) => { const id = db.prepare(`SELECT id FROM ${t} WHERE branch_id = ? ORDER BY id LIMIT 1`).get(LEUNA).id; db.prepare(`UPDATE ${t} SET ${set} WHERE id = ?`).run(id); await blocked(why); db.prepare(`UPDATE ${t} SET ${back} WHERE id = ?`).run(id); assert.deepEqual(branchRecords(db, LEUNA), [], why); };
    await touch('begonnene Aufgabe', 'task_occurrences', `started_by = ${emp}`, 'started_by = NULL');
    await touch('von der Leitung zugewiesene Aufgabe', 'task_occurrences', `assigned_to = ${emp}, assignment_mode = 'manual'`, 'assigned_to = NULL, assignment_mode = NULL');
    await touch('von der Leitung zugeteilte Kontrolle', 'control_runs', "assignment_mode = 'manager'", 'assignment_mode = NULL');
    await touch('von Hand erstellter Bericht', 'daily_reports', `generated_by = ${emp}`, 'generated_by = NULL');
    // jede neue Tabelle mit Filialbezug sperrt von selbst
    db.exec('CREATE TABLE kuenftig (id INTEGER PRIMARY KEY, branch_id INTEGER)'); await one('künftige Tabelle', 'kuenftig', { branch_id: LEUNA });
    assert.equal((await move(1)).status, 200, 'gleiche Gesellschaft ist kein Wechsel');
    assert.equal((await move()).status, 200, 'ohne Unterlagen geht der Wechsel'); assert.equal(owner(), cid);
    for (const t of ['notifications', 'daily_reports', 'task_occurrences', 'control_runs']) assert.equal(auto(t), 0, `${t} der alten Gesellschaft ist weg`);
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM daily_reports WHERE branch_id = ?').get(HALLE).n > 0, 'andere Filialen bleiben unberührt');
    // Protokoll: Die neue Gesellschaft sieht Einträge erst ab dem Wechsel, der Betreiber alle
    const fr = loginAs(srv, 'neu.admin', 'Neu-Admin (fiktiv)'); await admin.req('PUT', `/api/companies/${cid}/admins/${fr.id}`);
    const log = async (c) => (await c.get(`/api/audit?branch=${LEUNA}`)).data; const wechsel = (await log(admin)).find((x) => x.action === 'branch_company').id;
    assert.ok((await log(admin)).some((x) => x.id < wechsel)); assert.ok((await log(fr.c)).every((x) => x.id > wechsel));
    // der vorgesehene Weg: neue Filiale direkt in der neuen Gesellschaft
    const made = await admin.post('/api/admin/branches', { code: 'leuna-neu', name: 'Leuna neu (fiktiv)', company_id: cid }); assert.equal(made.status, 200);
    assert.deepEqual(branchRecords(db, made.data.id), [], 'frisch angelegt heißt ohne Unterlagen');
  } finally { await srv.close(); }
});

test('Konto mit Unterlagen aus einer Gesellschaft bekommt in einer anderen keine Rolle; ohne Unterlagen geht es', async () => {
  const srv = await startServer(), { db } = srv;
  try {
    const admin = await srv.client().as('admin'), cid = (await admin.post('/api/companies', { name: 'Neue Firma GmbH (fiktiv)', kind: 'franchise' })).data.id;
    trainerOutOfLeuna(db); assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    const emp = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, roles = (id, branch, list) => admin.req('PUT', `/api/staff/${id}/roles`, { branch, roles: list }), n = (id) => db.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?').get(id).n;
    assert.equal((await roles(emp, HALLE, [])).status, 200, 'Rollen entziehen geht immer'); assert.equal(n(emp), 0);
    const r = await roles(emp, LEUNA, ['employee']); assert.deepEqual([r.status, r.data.error, n(emp)], [409, 'account_other_company', 0]);
    const a = await admin.req('PUT', `/api/companies/${cid}/admins/${emp}`); assert.deepEqual([a.status, a.data.error], [409, 'account_other_company']);
    assert.equal((await roles(emp, HALLE, ['employee'])).status, 200, 'zurück in die eigene Gesellschaft geht');
    const neu = loginAs(srv, 'ohne.unterlagen', 'Ohne Unterlagen (fiktiv)'); assert.equal((await roles(neu.id, LEUNA, ['employee'])).status, 200);
  } finally { await srv.close(); }
});

test('Filialwechsel entwertet offene Einladungen der Filialmitglieder; andere Filialen und gleicher Wert bleiben unberührt', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin');
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    trainerOutOfLeuna(srv.db);
    const invite = async (branch, username) => (await admin.post('/api/staff', { branch, role: 'employee', username, display_name: 'Fiktiv' })).data;
    const leuna = await invite(LEUNA, 'neu.leuna'), halle = await invite(HALLE, 'neu.halle');
    const open = (id) => srv.db.prepare('SELECT COUNT(*) AS n FROM invites WHERE user_id = ? AND used_at IS NULL').get(id).n;
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: 1 })).status, 200);
    assert.equal(open(leuna.user_id), 1, 'kein Wechsel, Code bleibt gültig');
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    assert.equal(open(leuna.user_id), 0);
    assert.equal(open(halle.user_id), 1);
    const redeem = (code) => srv.client().post('/api/invite/redeem', { code, password: 'fiktives-passwort-1' });
    assert.equal((await redeem(leuna.invite_code)).data.error, 'invalid_code');
    assert.equal((await redeem(halle.invite_code)).status, 200);
    const log = srv.db.prepare("SELECT payload FROM audit_log WHERE action = 'branch_company' ORDER BY id DESC LIMIT 1").get();
    assert.equal(JSON.parse(log.payload).invites_revoked, 1);
  } finally { await srv.close(); }
});

// --- ChatGPT-Prüfung Runde 3: Gesellschaftswechsel über Rollen statt über die Filiale
test('Wechsel der Gesellschaft über Rollen: Einladung, Reset-Code und Anmeldung der alten Gesellschaft gelten nicht mehr', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin'), leitung = await srv.client().as('manager_halle');
    const cid = (await admin.post('/api/companies', { name: 'Gesellschaft B (fiktiv)', kind: 'franchise' })).data.id, fil = (await admin.post('/api/admin/branches', { code: 'b-filiale', name: 'B (fiktiv)', company_id: cid })).data.id;
    const rollen = (id, branch, roles) => admin.req('PUT', `/api/staff/${id}/roles`, { branch, roles }), redeem = (code) => srv.client().post('/api/invite/redeem', { code, password: 'fiktives-passwort-1' });
    const offen = (id) => srv.db.prepare('SELECT COUNT(*) n FROM invites WHERE user_id = ? AND used_at IS NULL').get(id).n, neu = async (username) => (await leitung.post('/api/staff', { branch: HALLE, role: 'employee', username, display_name: 'Fiktiv' })).data;
    // Einladung: Rolle in A weg, Rolle in B dazu
    const a = await neu('wechsel.einladung'); assert.equal((await rollen(a.user_id, HALLE, [])).status, 200);
    assert.equal((await redeem(a.invite_code)).data.error, 'invalid_code', 'zwischen den Gesellschaften'); assert.equal((await rollen(a.user_id, fil, ['employee'])).status, 200);
    assert.equal(offen(a.user_id), 0); assert.equal((await redeem(a.invite_code)).data.error, 'invalid_code');
    // Reset-Code der alten Leitung und laufende Anmeldung
    const b = await neu('wechsel.reset'), reset = (await leitung.post(`/api/staff/${b.user_id}/reset`)).data, tok = (id) => srv.db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(id).n;
    await rollen(b.user_id, HALLE, []); await rollen(b.user_id, fil, ['employee']); assert.equal((await redeem(reset.invite_code)).data.error, 'invalid_code');
    const c = await neu('wechsel.sitzung'); assert.equal((await redeem(c.invite_code)).status, 200); assert.equal(tok(c.user_id), 1); await rollen(c.user_id, HALLE, []); await rollen(c.user_id, fil, ['employee']); assert.equal(tok(c.user_id), 0, 'neu anmelden');
    assert.equal((await srv.client().post('/api/login', { username: 'wechsel.sitzung', password: 'fiktives-passwort-1' })).status, 401, 'auch das Passwort aus der alten Gesellschaft gilt nicht mehr');
    // neuer Code der neuen Gesellschaft gilt
    const d = (await admin.post(`/api/staff/${b.user_id}/reset`)).data; assert.equal((await redeem(d.invite_code)).status, 200);
    // Gegenprobe: Rollenwechsel in derselben Gesellschaft entwertet nichts
    const e = await neu('bleibt.hier'); await rollen(e.user_id, HALLE, ['shift_lead', 'employee']); assert.equal(offen(e.user_id), 1); await rollen(e.user_id, HALLE, []); await rollen(e.user_id, LEUNA, ['employee']); assert.equal((await redeem(e.invite_code)).status, 200); await rollen(e.user_id, LEUNA, ['shift_lead']); assert.equal(tok(e.user_id), 1); assert.equal((await srv.client().post('/api/login', { username: 'bleibt.hier', password: 'fiktives-passwort-1' })).status, 200);
    // A → B → A: der alte Code lebt nicht wieder auf
    const f = await neu('hin.zurueck'); await rollen(f.user_id, HALLE, []); await rollen(f.user_id, fil, ['employee']); await rollen(f.user_id, fil, []); await rollen(f.user_id, HALLE, ['employee']); assert.equal((await redeem(f.invite_code)).data.error, 'invalid_code');
  } finally { await srv.close(); }
});
test('Filiale wechselt die Gesellschaft: Anmeldungen ihrer Mitglieder enden, andere bleiben', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin'); trainerOutOfLeuna(srv.db); const cid = (await admin.post('/api/companies', { name: 'Gesellschaft C (fiktiv)', kind: 'franchise' })).data.id;
    const anlegen = async (branch, username) => { const i = (await admin.post('/api/staff', { branch, role: 'employee', username, display_name: 'Fiktiv' })).data, c = srv.client(); assert.equal((await c.post('/api/invite/redeem', { code: i.invite_code, password: 'fiktives-passwort-1' })).status, 200); return c; };
    const l = await anlegen(LEUNA, 'sitzung.leuna'), h = await anlegen(HALLE, 'sitzung.halle'), w = await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid }); assert.equal(w.status, 200); assert.ok(w.data.new_codes_needed >= 1);
    const login = async (username) => (await srv.client().post('/api/login', { username, password: 'fiktives-passwort-1' })).status; assert.deepEqual([await login('sitzung.leuna'), await login('sitzung.halle')], [401, 200], 'Passwort der alten Gesellschaft verfällt');
    // Gesellschafts-Admin aus einer anderen Gesellschaft: braucht einen neuen Code, der Betreiber kann ihn erzeugen
    const hid = srv.db.prepare("SELECT id FROM users WHERE username = 'sitzung.halle'").get().id; await admin.req('PUT', `/api/staff/${hid}/roles`, { branch: HALLE, roles: [] }); const g = await admin.req('PUT', `/api/companies/${cid}/admins/${hid}`); assert.deepEqual([g.status, g.data.new_code_needed, await login('sitzung.halle')], [200, true, 401]);
    const neu = (await admin.post(`/api/staff/${hid}/reset`)).data; assert.equal((await srv.client().post('/api/invite/redeem', { code: neu.invite_code, password: 'fiktives-passwort-2' })).status, 200);
    assert.deepEqual([(await l.get('/api/staff?branch=2')).status, (await h.get('/api/staff?branch=1')).status], [401, 401]);
  } finally { await srv.close(); }
});

// --- ChatGPT-Prüfung Runde 4: Wechsel, die vor dem Update (Schema 39) begonnen haben
test('Altbestand: Passwort, Anmeldung und Codes aus der alten Gesellschaft gelten nach dem Update nicht mehr; unbeteiligte Konten behalten ihren Zugang', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-alt-')), file = join(dir, 'a.db'), pw = 'fiktives-passwort-1', h = hashPassword(pw); let db = openDb(file, { upTo: 39 }); seedBase(db);
  db.prepare("INSERT INTO companies (id, name) VALUES (2, 'B (fiktiv)')").run(); db.prepare("INSERT INTO branches (id, code, name, company_id) VALUES (901, 'alt-b', 'B (fiktiv)', 2), (902, 'alt-w', 'Gewechselt (fiktiv)', 2)").run();
  const konto = (id, name, admin = 0) => { db.prepare('INSERT INTO users (id, username, display_name, password_hash, is_admin) VALUES (?,?,?,?,?)').run(id, name, 'Fiktiv', h, admin); db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,'2999-01-01T00:00:00.000Z')").run(createHash('sha256').update(`tok-${id}`).digest('hex'), id); db.prepare("INSERT INTO invites (user_id, code_hash, purpose, created_by, expires_at) VALUES (?,?,'reset',9001,'2999-01-01')").run(id, `c${id}`); };
  const rolle = (id, b) => db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'employee')").run(id, b), log = (action, entity, id, branch, payload) => audit(db, { actor: 9001, branch, action, entity, id, payload });
  konto(9001, 'alt.betreiber', 1);
  konto(9002, 'alt.ohne'); log('set_roles', 'user', 9002, HALLE, { roles: [] });                                                     // Rolle in A weg, noch nirgends
  konto(9003, 'alt.gewechselt'); log('set_roles', 'user', 9003, HALLE, { roles: [] }); rolle(9003, 901); log('set_roles', 'user', 9003, 901, { roles: ['employee'] }); // A → B schon vollzogen
  konto(9004, 'alt.pos'); log('pos_staff_sync', 'company', 1, null, { role_changes: [{ id: 9004, branch: HALLE, from: 'employee', to: null }] }); rolle(9004, 901);
  konto(9005, 'alt.leitung'); log('company_admin_add', 'company', 1, null, { user_id: 9005 }); rolle(9005, 901);
  konto(9006, 'alt.filiale'); rolle(9006, 902); log('branch_company', 'branch', 902, 902, { from: 1, to: 2 });
  konto(9007, 'bleibt.a'); rolle(9007, HALLE); log('create_account', 'user', 9007, HALLE, {}); log('set_roles', 'user', 9007, LEUNA, { roles: [] });
  konto(9008, 'bleibt.b'); rolle(9008, 901); log('create', 'user', 9008, null, { memberships: [{ branch_id: 901, role: 'employee' }] });
  const ids = [9002, 9003, 9004, 9005, 9006], zugang = () => db.prepare('SELECT id, password_hash IS NOT NULL AS pw, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS s, (SELECT COUNT(*) FROM invites i WHERE i.user_id = u.id AND i.used_at IS NULL) AS c FROM users u WHERE id BETWEEN 9001 AND 9008 ORDER BY id').all().map((r) => [r.id, r.pw, r.s, r.c]);
  // Zwischenstand 40 (lief evtl. schon irgendwo), dann die Folgemigration
  db.close(); db = openDb(file, { upTo: 40 }); db.close(); db = openDb(file);
  assert.deepEqual(zugang(), [9001, 9002, 9003, 9004, 9005, 9006, 9007, 9008].map((i) => (ids.includes(i) ? [i, 0, 0, 0] : [i, 1, 1, 1]))); db.close();
  // und über die Schnittstelle, wie in der Gegenprobe
  db = openDb(file); const app = createApp({ db, demo: false, uploadDir: mkdtempSync(join(tmpdir(), 'fh-alt-u-')), publicDir: join(process.cwd(), 'public'), sharedDir: join(process.cwd(), 'shared'), log: () => {} }), server = createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const neu = () => new Client(`http://127.0.0.1:${server.address().port}`), login = async (username, password = pw) => { const c = neu(); return [(await c.post('/api/login', { username, password })).status, c]; };
    const [st, admin] = await login('alt.betreiber'); assert.equal(st, 200); assert.equal((await login('alt.ohne'))[0], 401); assert.equal((await admin.post('/api/staff/9002/reset')).data.error, 'role_first');
    const z = await admin.req('PUT', '/api/staff/9002/roles', { branch: 901, roles: ['employee'] }); assert.deepEqual([z.status, z.data.new_code_needed], [200, true]); for (const n of ['alt.ohne', 'alt.gewechselt']) assert.equal((await login(n))[0], 401);
    const code = (await admin.post('/api/staff/9002/reset')).data.invite_code; assert.equal((await neu().post('/api/invite/redeem', { code, password: 'fiktives-passwort-2' })).status, 200); assert.equal((await login('alt.ohne', 'fiktives-passwort-2'))[0], 200);
    for (const n of ['bleibt.a', 'bleibt.b']) assert.equal((await login(n))[0], 200);
    // neu angelegtes Konto ohne Filiale, danach zugeordnet: behält sein Startpasswort
    const k = (await admin.post('/api/admin/users', { username: 'ganz.neu', display_name: 'Fiktiv', password: 'start-passwort-1', memberships: [] })).data.id, r = await admin.req('PUT', `/api/staff/${k}/roles`, { branch: HALLE, roles: ['employee'] }); assert.deepEqual([r.status, r.data.new_code_needed], [200, undefined]); assert.equal((await login('ganz.neu', 'start-passwort-1'))[0], 200);
  } finally { await new Promise((r) => server.close(r)); db.close(); }
});

// --- ChatGPT-Prüfung Runde 5: Altbestand mit lückenhaftem Protokoll (vor Migration 42 wurde das Recht vor dem Protokolleintrag gespeichert)
test('Altbestand mit lückenhaftem Protokoll: jede Spur einer anderen Gesellschaft entwertet den alten Zugang, lückenlose Konten behalten ihn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-alt5-')), file = join(dir, 'a.db'), pw = 'fiktives-passwort-1', h = hashPassword(pw); let db = openDb(file, { upTo: 39 }); seedBase(db);
  db.prepare("INSERT INTO companies (id, name) VALUES (2, 'B (fiktiv)')").run(); db.prepare("INSERT INTO branches (id, code, name, company_id) VALUES (901, 'alt-b', 'B (fiktiv)', 2)").run();
  const log = (action, entity, id, branch, payload, actor = 9001) => audit(db, { actor, branch, action, entity, id, payload });
  const konto = (id, name, admin = 0) => { db.prepare('INSERT INTO users (id, username, display_name, password_hash, is_admin) VALUES (?,?,?,?,?)').run(id, name, 'Fiktiv', h, admin); db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,'2999-01-01T00:00:00.000Z')").run(createHash('sha256').update(`tok-${id}`).digest('hex'), id); db.prepare("INSERT INTO invites (user_id, code_hash, purpose, created_by, expires_at) VALUES (?,?,'reset',9001,'2999-01-01')").run(id, `c${id}`); };
  // in B angelegt und dort mit Rolle; ohne weitere Spur ein unauffälliges Konto
  const inB = (id, name) => { konto(id, name); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,901,'employee')").run(id); log('create_account', 'user', id, 901, { role: 'employee' }); };
  konto(9001, 'luecke.betreiber', 1);
  konto(9090, 'luecke.leitung.a'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (9090,?,'manager')").run(HALLE); log('create', 'user', 9090, null, { memberships: [{ branch_id: HALLE, role: 'manager' }] });
  inB(9101, 'luecke.nur.entfernt'); log('company_admin_remove', 'company', 1, null, { user_id: 9101 });       // Befund: nur die Entfernung steht im Protokoll
  inB(9102, 'luecke.hat.gehandelt'); log('presence', 'user', 9090, HALLE, {}, 9102);                          // hat selbst in A gearbeitet
  inB(9103, 'luecke.hat.verwaltet'); log('pos_staff_sync', 'company', 1, null, {}, 9103);                     // hat Gesellschaft A verwaltet
  inB(9104, 'luecke.pos.geloest'); log('pos_staff_unlink', 'user', 9104, null, { company_id: 1 });            // war mit der Kasse von A verknüpft
  inB(9105, 'luecke.pos.fremd'); db.prepare('UPDATE users SET pos_company_id = 1 WHERE id = 9105').run();
  inB(9106, 'luecke.code.aus.a'); db.prepare('UPDATE invites SET created_by = 9090 WHERE user_id = 9106').run(); // Code kam von der Leitung in A
  inB(9107, 'luecke.reset.aus.a'); log('reset_password', 'user', 9107, null, {}, 9090);
  konto(9108, 'luecke.ohne.herkunft'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (9108,901,'employee')").run(); log('set_roles', 'user', 9108, 901, { roles: ['employee'] }); // keine Spur, woher das Konto kommt
  konto(9109, 'luecke.ohne.rolle.angelegt'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (9109,901,'employee')").run(); log('create', 'user', 9109, null, { memberships: [] });
  inB(9110, 'luecke.angelegt.von.a'); db.prepare('UPDATE users SET created_by = 9090 WHERE id = 9110').run();
  log('create', 'user', 9001, null, { memberships: '' }); // alte Schnittstelle nahm auch Nicht-Listen an: darf das Update nicht stoppen
  inB(9111, 'bleibt.angelegt'); log('company_admin_add', 'company', 2, null, { user_id: 9111 }); log('company_admin_remove', 'company', 2, null, { user_id: 9111 }); log('presence', 'user', 9111, 901, {}, 9111); log('login', 'user', 9111, null, {}, 9111);
  konto(9112, 'bleibt.pos'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (9112,901,'employee')").run(); db.prepare("UPDATE users SET pos_company_id = 2, pos_staff_ref = 'ref-fiktiv' WHERE id = 9112").run();
  konto(9113, 'bleibt.registriert'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (9113,901,'employee')").run(); log('registration_approved', 'staff_registration', 5, 901, { user_id: 9113, role: 'employee' });
  const zugang = () => db.prepare('SELECT id, password_hash IS NOT NULL AS pw, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS s, (SELECT COUNT(*) FROM invites i WHERE i.user_id = u.id AND i.used_at IS NULL) AS c FROM users u WHERE id BETWEEN 9001 AND 9199 ORDER BY id').all().map((r) => [r.id, r.pw, r.s, r.c]);
  // Stand 41 lief evtl. schon; danach die Folgemigration
  db.close(); db = openDb(file, { upTo: 41 }); db.close(); db = openDb(file);
  const weg = [9101, 9102, 9103, 9104, 9105, 9106, 9107, 9108, 9109, 9110], bleibt = [9001, 9090, 9111, 9112, 9113];
  assert.deepEqual(zugang(), [...weg, ...bleibt].sort((a, b) => a - b).map((i) => (weg.includes(i) ? [i, 0, 0, 0] : [i, 1, 1, 1])));
  const app = createApp({ db, demo: false, uploadDir: mkdtempSync(join(tmpdir(), 'fh-alt5-u-')), publicDir: join(process.cwd(), 'public'), sharedDir: join(process.cwd(), 'shared'), log: () => {} }), server = createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`, login = async (username) => (await new Client(base).post('/api/login', { username, password: pw })).status;
    for (const n of ['luecke.nur.entfernt', 'luecke.hat.gehandelt', 'luecke.ohne.herkunft']) assert.equal(await login(n), 401, n);
    for (const n of ['bleibt.angelegt', 'bleibt.pos', 'bleibt.registriert', 'luecke.leitung.a']) assert.equal(await login(n), 200, n);
  } finally { await new Promise((r) => server.close(r)); }
  // zweiter Start ändert nichts mehr
  const vorher = zugang(); db.close(); db = openDb(file); assert.deepEqual(zugang(), vorher); db.close();
});

test('Gesellschafts-Admin: Recht und Protokolleintrag werden nur zusammen gespeichert', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.client().as('admin'), uid = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, ist = () => srv.db.prepare('SELECT COUNT(*) AS n FROM company_admins WHERE user_id = ?').get(uid).n;
    const stoer = (a) => srv.db.exec(`CREATE TEMP TRIGGER stoer BEFORE INSERT ON main.audit_log WHEN NEW.action = '${a}' BEGIN SELECT RAISE(ABORT, 'Test: Protokoll nicht schreibbar'); END`), frei = () => srv.db.exec('DROP TRIGGER temp.stoer');
    for (const memberships of ['', 'x', {}]) assert.equal((await admin.post('/api/admin/users', { username: 'keine.liste', display_name: 'Fiktiv', password: 'start-passwort-1', memberships })).status, 400);
    stoer('company_admin_add'); assert.equal((await admin.req('PUT', `/api/companies/1/admins/${uid}`)).status, 500); assert.equal(ist(), 0); frei();
    assert.equal((await admin.req('PUT', `/api/companies/1/admins/${uid}`)).status, 200); assert.equal(ist(), 1);
    stoer('company_admin_remove'); assert.equal((await admin.req('DELETE', `/api/companies/1/admins/${uid}`)).status, 500); assert.equal(ist(), 1); frei();
    assert.equal((await admin.req('DELETE', `/api/companies/1/admins/${uid}`)).status, 200); assert.equal(ist(), 0);
  } finally { await srv.close(); }
});
