import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';
import { startServer, HALLE } from './helpers.js';
import { deleteExpiredAccounts, DELETED_NAME, NAME_REMOVED } from '../server/account-expiry.js';
import { runFileDeletions, markUploadDir, uploadDirState } from '../server/file-deletion.js';
import { purgeExpiredMedia } from '../server/app.js';

const later = (days) => new Date(Date.now() + days * 86_400_000);
test('gesperrte Konten verschwinden nach 90 Tagen; Nachweise mit eigener Frist, Prüfnachweise bleiben, andere Konten auch', async () => {
  const s = await startServer();
  try {
    const { db, uploadDir } = s, uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id, id = uid('demo.mitarbeiter.halle'), lead = uid('demo.schichtfuehrer.halle');
    const e = await s.client().as('employee_halle'), m = await s.client().as('manager_halle'), a = await s.client().as('admin');
    const media = await e.photo(HALLE, 'certificate'); db.prepare("INSERT INTO certificates (user_id, branch_id, type, media_id, uploaded_by) VALUES (?,?,'ifsg43',?,?)").run(id, HALLE, media, id);
    const file = db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(media).k; assert.ok(readdirSync(uploadDir).includes(file));
    db.prepare("INSERT INTO cleaning_logs (branch_id, area, created_by) VALUES (?, 'x', ?)").run(HALLE, id); const logs = db.prepare('SELECT COUNT(*) n FROM cleaning_logs WHERE created_by = ?').get(id).n;
    for (const x of [id, lead]) assert.equal((await m.post(`/api/staff/${x}/active`, { active: false })).status, 200);
    assert.equal(deleteExpiredAccounts(db, uploadDir, later(89)), 0); assert.equal((await m.post(`/api/staff/${lead}/active`, { active: true })).status, 200); // rechtzeitig zurück
    assert.equal(deleteExpiredAccounts(db, uploadDir, later(91)), 1); assert.equal(deleteExpiredAccounts(db, uploadDir, later(200)), 0);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id); assert.deepEqual([u.display_name, u.username, u.password_hash, u.pos_staff_ref], [DELETED_NAME, `geloescht-${id}`, null, null]);
    for (const t of ['memberships', 'sessions', 'invites']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(id).n, 0, t);
    assert.ok(existsSync(`${uploadDir}/${file}`), 'ohne festgelegte Frist wird kein Nachweis gelöscht'); assert.equal(db.prepare('SELECT COUNT(*) n FROM cleaning_logs WHERE created_by = ?').get(id).n, logs, 'Hygienenachweis bleibt'); assert.equal(db.prepare('SELECT display_name d FROM users WHERE id = ?').get(lead).d === DELETED_NAME, false);
    assert.ok(!(await a.get('/api/admin/users')).data.some((x) => x.id === id)); assert.throws(() => db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(id), /account_deleted/); assert.equal((await e.get('/api/me')).status, 401);
    for (const p of ['/api/tasks/overview', '/api/reports/week', '/api/cleaning', '/api/staff']) assert.equal((await m.get(`${p}?branch=${HALLE}`)).status, 200, p);
  } finally { await s.close(); }
});
test('Betreiber und Gesellschafts-Admins werden nie automatisch gelöscht', async () => {
  const s = await startServer();
  try {
    const { db } = s, uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id, x = uid('demo.leitung.halle');
    db.prepare('INSERT INTO company_admins (company_id, user_id, created_by) VALUES (1, ?, ?)').run(x, uid('demo.admin')); db.prepare('UPDATE users SET active = 0 WHERE id IN (?, ?)').run(x, uid('demo.admin'));
    assert.equal(deleteExpiredAccounts(db, s.uploadDir, later(400)), 0);
  } finally { await s.close(); }
});
test('Löschung entfernt den Namen aus Meldungen und Störungsverläufen, auch nie gespeicherte Nachweise; ein Konto hält andere nicht auf', async () => {
  const s = await startServer();
  try {
    const { db, uploadDir } = s, uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id, id = uid('demo.mitarbeiter.halle'), lead = uid('demo.schichtfuehrer.halle'), NAME = 'Zora Beispielname', KURZ = 'Max';
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(NAME, id); db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(KURZ, lead);
    const e = await s.client().as('employee_halle'), m = await s.client().as('manager_halle'), a = await s.client().as('admin');
    const lose = await e.photo(HALLE, 'certificate'), key = db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(lose).k, scan = await e.photo(HALLE, 'certificate');
    assert.equal((await e.post('/api/certificates', { branch: HALLE, type: 'ifsg43', issued_on: '2026-01-02', media_id: scan })).status, 200);
    assert.equal((await e.post('/api/problems', { branch: HALLE, description: 'fremdes Dokument', media_id: scan })).status, 400, 'Nachweis ist nie Störungsfoto');
    await e.post('/api/problems', { branch: HALLE, description: 'Tür klemmt', media_id: await e.photo(HALLE, 'problem') }); const p = db.prepare('SELECT MAX(id) i FROM problems').get().i;
    assert.equal((await m.req('PATCH', `/api/problems/${p}`, { assigned_to: id })).status, 200);
    const verlauf = async () => (await m.get(`/api/problems/${p}/events`)).data.map((x) => x.note).join('|'); assert.match(await verlauf(), new RegExp(`Verantwortlich ${NAME}`)); assert.ok(!(db.prepare('SELECT group_concat(note) n FROM problem_events').get().n || '').includes(NAME));
    db.prepare("INSERT INTO problem_events (problem_id, actor, action, note) VALUES (?,?,'update',?)").run(p, lead, `Priorität high, Verantwortlich ${NAME}`); // Altbestand
    const note = db.prepare('INSERT INTO notifications (branch_id, kind, message, ref) VALUES (?,?,?,?)'); note.run(HALLE, 'hygiene', `bitte kurz mit ${NAME} sprechen`, `remind:hyg:${id}:x`); note.run(HALLE, 'x', `Frei: ${NAME} kommt`, null); note.run(HALLE, 'x', 'Maximal 3 Körbe', null); note.run(HALLE, 'hygiene', 'bitte kurz mit Max sprechen', `remind:hyg:${lead}:x`);
    // Jemand belegt den Platzhalter-Namen: die Löschung läuft trotzdem durch
    db.prepare('INSERT INTO users (username, display_name) VALUES (?, ?)').run(`geloescht-${id}`, 'Scherz');
    for (const x of [id, lead]) assert.equal((await m.post(`/api/staff/${x}/active`, { active: false })).status, 200);
    assert.equal(deleteExpiredAccounts(db, uploadDir, later(91)), 2); assert.equal(db.prepare('SELECT username u FROM users WHERE id = ?').get(id).u, `geloescht-${id}-2`);
    const texte = db.prepare('SELECT group_concat(message, \'|\') t FROM notifications').get().t; assert.ok(!texte.includes(NAME)); assert.ok(!texte.includes('mit Max sprechen')); assert.ok(texte.includes('Maximal 3 Körbe'), 'andere Wörter bleiben'); assert.ok(texte.includes(`Frei: ${DELETED_NAME} kommt`));
    assert.ok(!(await verlauf()).includes(NAME)); assert.match(await verlauf(), new RegExp(DELETED_NAME)); assert.ok(!readdirSync(uploadDir).includes(key));
    for (const [method, path, body] of [['POST', 'active', { active: true }], ['POST', 'reset', {}], ['PUT', 'roles', { branch: HALLE, roles: ['employee'] }]]) assert.equal((await a.req(method, `/api/staff/${id}/${path}`, body)).status, 404, path);
  } finally { await s.close(); }
});
test('ehemaliger Gesellschafts-Admin: die Frist beginnt mit dem Entzug des Rechts', async () => {
  const s = await startServer();
  try {
    const { db } = s, a = await s.client().as('admin'), x = db.prepare("SELECT id FROM users WHERE username = 'demo.leitung.halle'").get().id;
    db.prepare('INSERT INTO company_admins (company_id, user_id, created_by) VALUES (1, ?, ?)').run(x, x); db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(x); db.prepare("UPDATE users SET deactivated_at = '2025-01-01T00:00:00.000Z' WHERE id = ?").run(x);
    assert.equal((await a.req('DELETE', `/api/companies/1/admins/${x}`)).status, 200); assert.equal(deleteExpiredAccounts(db, s.uploadDir), 0); assert.equal(deleteExpiredAccounts(db, s.uploadDir, later(91)), 1);
  } finally { await s.close(); }
});
test('Namen: nur die gelöschte Person, ganze Wörter, auch mit Komma; Namensvettern und fremde Meldungen bleiben', async () => {
  const s = await startServer();
  try {
    const { db } = s, uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id, id = uid('demo.mitarbeiter.halle'), lead = uid('demo.schichtfuehrer.halle'), nenne = (x, n) => db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(n, x);
    const note = (m, ref = null) => db.prepare("INSERT INTO notifications (branch_id, kind, message, ref) VALUES (?,'x',?,?)").run(HALLE, m, ref), texte = () => db.prepare("SELECT message m FROM notifications WHERE kind = 'x' ORDER BY id").all().map((r) => r.m);
    nenne(id, 'Ana Li'); nenne(lead, 'Ana Lindner'); note('Frei: Ana Lindner'); note('Frei: Ana Li.'); note('sprechen mit Ana Li', `remind:hyg:${lead}:x`);
    const e = await s.client().as('employee_halle'); await e.post('/api/problems', { branch: HALLE, description: 'Tür klemmt', media_id: await e.photo(HALLE, 'problem') }); const p = db.prepare('SELECT MAX(id) i FROM problems').get().i, ev = (n) => db.prepare("INSERT INTO problem_events (problem_id, actor, action, note) VALUES (?,?,'update',?)").run(p, lead, n);
    const weg = (x) => { db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(x); assert.equal(deleteExpiredAccounts(db, s.uploadDir, later(91)), 1); };
    weg(id); assert.deepEqual(texte(), ['Frei: Ana Lindner', `Frei: ${DELETED_NAME}.`, 'sprechen mit Ana Li']);
    nenne(lead, 'Muster, Dora'); ev('Priorität high, Verantwortlich Muster, Dora, Frist 2026-12-01'); weg(lead); assert.equal(db.prepare('SELECT note n FROM problem_events ORDER BY id DESC').get().n, `Priorität high, Verantwortlich ${DELETED_NAME}, Frist 2026-12-01`);
    const a = uid('demo.trainer'), b = uid('demo.mitarbeiter.leuna'); nenne(a, 'Kim Doppelt'); nenne(b, 'Kim Doppelt'); note('Frei: Kim Doppelt'); weg(a); assert.equal(texte().at(-1), `Frei: ${NAME_REMOVED}`, 'Name verschwindet, ohne den Namensvetter „gelöscht“ zu nennen');
  } finally { await s.close(); }
});
test('Nachweise gelöschter Konten: getrennt, nur für den Betreiber, eigene Frist, vorzeitig löschbar', async () => {
  const s = await startServer();
  try {
    const { db, uploadDir } = s, uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id, id = uid('demo.mitarbeiter.halle'), lead = uid('demo.schichtfuehrer.halle'); db.prepare("UPDATE users SET display_name = 'Ida Nachweis' WHERE id = ?").run(id);
    const e = await s.client().as('employee_halle'), m = await s.client().as('manager_halle'), a = await s.client().as('admin'), key = (x) => db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(x).k, da = (x) => existsSync(`${uploadDir}/${key(x)}`);
    const cert = async (type, status, user = id) => { const media = await e.photo(HALLE, 'certificate'); db.prepare('INSERT INTO certificates (user_id, branch_id, type, status, media_id, uploaded_by) VALUES (?,?,?,?,?,?)').run(user, HALLE, type, status, media, id); return media; };
    const [gut, offen, abgelehnt, fremd] = [await cert('ifsg43', 'approved'), await cert('metro_hygiene', 'pending'), await cert('other', 'rejected'), await cert('ifsg43', 'approved', lead)]; db.prepare("INSERT OR REPLACE INTO driver_profiles (user_id, branch_id, licence_checked_on) VALUES (?,?,'2026-01-01')").run(id, HALLE);
    await m.post(`/api/staff/${id}/active`, { active: false }); db.prepare("UPDATE media SET created_at = '2020-01-01T00:00:00.000Z' WHERE id IN (?,?)").run(gut, offen); purgeExpiredMedia(db, uploadDir); assert.ok(da(gut), 'Fotofrist greift nicht für §43 einer gesperrten Person');
    assert.equal(deleteExpiredAccounts(db, uploadDir, later(91)), 1); assert.deepEqual([da(gut), da(abgelehnt), da(fremd)], [true, false, true]);
    db.prepare("UPDATE users SET display_name = display_name"); purgeExpiredMedia(db, uploadDir, later(5000)); assert.ok(da(gut), 'allgemeine Fotofrist löscht keine aufbewahrten Nachweise');
    const r = (await a.get('/api/admin/retained')).data; assert.deepEqual([r.retention_days, r.people.length, r.people[0].name, r.people[0].delete_after, r.people[0].licence_checked_on, r.people[0].certificates.map((c) => c.type)], [null, 1, 'Ida Nachweis', null, '2026-01-01', ['ifsg43', 'metro_hygiene']]);
    for (const c of [m, e]) assert.ok([401, 403].includes((await c.get('/api/admin/retained')).status)); assert.equal((await m.post(`/api/admin/retained/${id}/delete`)).status, 403); assert.equal((await m.get(`/api/media/${gut}`)).status, 404); assert.equal((await a.get(`/api/media/${gut}`)).status, 200);
    assert.ok(!JSON.stringify((await m.get(`/api/certificates?branch=${HALLE}`)).data).includes(DELETED_NAME)); assert.ok(!JSON.stringify((await m.get(`/api/drivers?branch=${HALLE}`)).data).includes(DELETED_NAME));
    const cid = db.prepare("SELECT id FROM certificates WHERE user_id = ? AND status = 'pending'").get(id).id; assert.equal((await m.post(`/api/certificates/${cid}/review`, { status: 'approved' })).status, 404);
    // Frist festlegen: vorher nichts, danach alles; Grenzen geprüft
    const set = (v) => a.req('PUT', '/api/admin/settings', { photo_retention_days: 365, evidence_retention_days: v }); for (const v of [30, 9999, 'x', 1.5]) assert.equal((await set(v)).status, 400, String(v)); assert.equal((await set('')).status, 200);
    deleteExpiredAccounts(db, uploadDir, later(7000)); assert.ok(da(gut), 'ohne Frist nie'); assert.equal((await set(730)).status, 200); deleteExpiredAccounts(db, uploadDir, later(729)); assert.ok(da(gut)); deleteExpiredAccounts(db, uploadDir, later(731)); assert.deepEqual([da(gut), da(fremd)], [false, true]);
    assert.deepEqual(['certificates', 'driver_profiles', 'retained_records'].map((x) => db.prepare(`SELECT COUNT(*) n FROM ${x} WHERE user_id = ?`).get(id).n), [0, 0, 0]);
    // vorzeitig durch den Betreiber
    await cert('ifsg43', 'approved', lead).catch(() => null); await m.post(`/api/staff/${lead}/active`, { active: false }); deleteExpiredAccounts(db, uploadDir, later(91)); assert.equal((await a.post(`/api/admin/retained/${lead}/delete`)).status, 200); assert.equal(da(fremd), false); assert.equal((await a.post(`/api/admin/retained/${lead}/delete`)).status, 404);
  } finally { await s.close(); }
});
test('Datei lässt sich nicht löschen: Auftrag bleibt, wird protokolliert, angezeigt und wiederholt', async () => {
  const s = await startServer();
  try {
    const { db, uploadDir } = s, e = await s.client().as('employee_halle'), a = await s.client().as('admin'), x = await e.photo(HALLE, 'problem'), y = await e.photo(HALLE, 'problem'), k = (i) => db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(i).k, kaputt = () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); };
    db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(x); for (const i of [x, y]) db.prepare('INSERT INTO file_deletions (storage_key, media_id) VALUES (?,?)').run(k(i), i);
    for (let i = 0; i < 2; i++) runFileDeletions(db, uploadDir, kaputt); assert.deepEqual({ ...db.prepare('SELECT tries, last_error FROM file_deletions WHERE media_id = ?').get(x) }, { tries: 2, last_error: 'EACCES' });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'file_delete_failed'").get().n, 1, 'einmal protokolliert'); assert.equal((await a.get('/api/admin/retained')).data.failed_files, 1); assert.ok(existsSync(`${uploadDir}/${k(x)}`));
    runFileDeletions(db, uploadDir); assert.ok(!existsSync(`${uploadDir}/${k(x)}`)); assert.ok(existsSync(`${uploadDir}/${k(y)}`), 'noch geführte Datei wird nie gelöscht'); assert.equal((await a.get('/api/admin/retained')).data.failed_files, 0); assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'file_delete_done'").get().n, 1);
    db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(y); const { unlinkSync } = await import('node:fs'); unlinkSync(`${uploadDir}/${k(y)}`); assert.equal(runFileDeletions(db, uploadDir), 0, 'schon weg gilt als erledigt');
  } finally { await s.close(); }
});
test('kürzere Frist nur mit Bestätigung der genauen Zahl; METRO-Datei bleibt; fehlender Ordner gilt nicht als gelöscht', async () => {
  const s = await startServer();
  try {
    const { db, uploadDir } = s, id = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, e = await s.client().as('employee_halle'), m = await s.client().as('manager_halle'), a = await s.client().as('admin'), key = (x) => db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(x).k, da = (x) => existsSync(`${uploadDir}/${key(x)}`);
    const media = await e.photo(HALLE, 'certificate'), frei = await e.photo(HALLE, 'problem'); db.prepare("INSERT INTO certificates (user_id, branch_id, type, status, media_id, uploaded_by) VALUES (?,?,'metro_hygiene','approved',?,?)").run(id, HALLE, media, id); db.prepare("INSERT OR REPLACE INTO driver_profiles (user_id, branch_id, licence_checked_on) VALUES (?,?,'2026-01-01')").run(id, HALLE);
    purgeExpiredMedia(db, uploadDir, later(800)); assert.deepEqual([da(media), da(frei)], [true, false], 'anerkannter METRO-Nachweis bleibt, normales Foto geht');
    await m.post(`/api/staff/${id}/active`, { active: false }); deleteExpiredAccounts(db, uploadDir, later(91)); db.prepare("UPDATE retained_records SET locked_at = '2020-01-01T00:00:00.000Z'").run();
    const set = (x) => a.req('PUT', '/api/admin/settings', { photo_retention_days: 365, evidence_retention_days: 100, ...x }), r = await set({}); assert.deepEqual([r.status, r.data.error, r.data.affected], [409, 'evidence_confirm', 1]);
    for (const x of [2, true, '1']) assert.equal((await set({ confirm_evidence: x })).status, 409); assert.equal(db.prepare("SELECT 1 FROM settings WHERE key = 'evidence_retention_days'").get(), undefined, 'nichts gespeichert'); assert.equal((await set({ evidence_retention_days: 7300 })).status, 200); assert.equal((await set({ confirm_evidence: 1 })).status, 200);
    assert.equal((await m.post(`/api/drivers/${id}/deactivate`, { branch: HALLE })).status, 404);
    const x = await m.photo(HALLE, 'problem'); db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(x); db.prepare('INSERT INTO file_deletions (storage_key, media_id) VALUES (?,?)').run(key(x), x);
    const { mkdirSync, copyFileSync } = await import('node:fs'), y = await m.photo(HALLE, 'problem'), leer = `${uploadDir}-leer`; assert.equal(runFileDeletions(db, `${uploadDir}-weg`), 1); mkdirSync(leer); copyFileSync(`${uploadDir}/${key(y)}`, `${leer}/${key(y)}`); assert.equal(runFileDeletions(db, leer), 1, 'falscher Ordner mit neuer Datei darin'); markUploadDir(db, leer); assert.equal(runFileDeletions(db, leer), 1, 'Kennung wird nie neu vergeben'); assert.equal(db.prepare('SELECT last_error e FROM file_deletions').get().e, 'ORDNER_FEHLT'); assert.equal(runFileDeletions(db, uploadDir), 0); assert.equal(da(x), false);
  } finally { await s.close(); }
});
test('gleichnamige Datei im falschen Ordner: nie löschen; Auftrag und Anzeige bleiben, bis das Original wirklich weg ist', async () => {
  const s = await startServer(), { mkdirSync, writeFileSync } = await import('node:fs');
  try {
    const { db, uploadDir } = s, a = await s.client().as('admin'), m = await s.client().as('manager_halle'), x = await m.photo(HALLE, 'problem'), key = db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(x).k, auftrag = () => ({ ...db.prepare('SELECT tries, last_error FROM file_deletions').get() });
    db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(x); db.prepare('INSERT INTO file_deletions (storage_key, media_id) VALUES (?,?)').run(key, x);
    const falsch = `${uploadDir}-falsch`; mkdirSync(falsch); writeFileSync(`${falsch}/${key}`, 'fremd'); // Ordner ohne Kennung
    assert.equal(runFileDeletions(db, falsch), 1); assert.deepEqual([existsSync(`${falsch}/${key}`), existsSync(`${uploadDir}/${key}`)], [true, true], 'nichts gelöscht'); assert.deepEqual(auftrag(), { tries: 1, last_error: 'ORDNER_FEHLT' }); assert.equal((await a.get('/api/admin/retained')).data.failed_files, 1);
    writeFileSync(`${falsch}/.ordner-kennung`, '11111111-2222-4333-8444-555555555555'); // Ordner einer anderen Installation
    assert.equal(runFileDeletions(db, falsch), 1); assert.ok(existsSync(`${falsch}/${key}`)); assert.equal(auftrag().tries, 2);
    // Datenträger wird während des Laufs ausgetauscht: die Kennung gilt je Datei, nicht je Lauf
    const y = await m.photo(HALLE, 'problem'), k2 = db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(y).k; db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(y); db.prepare('INSERT INTO file_deletions (storage_key, media_id) VALUES (?,?)').run(k2, y);
    const { readFileSync } = await import('node:fs'), marke = `${uploadDir}/.ordner-kennung`, id = readFileSync(marke, 'utf8'), versucht = [];
    assert.equal(runFileDeletions(db, uploadDir, (f) => { versucht.push(f); writeFileSync(marke, 'anderer Ordner'); throw Object.assign(new Error('x'), { code: 'EIO' }); }), 2); assert.equal(versucht.length, 1); writeFileSync(marke, id);
    assert.equal(runFileDeletions(db, uploadDir), 0); assert.deepEqual([existsSync(`${falsch}/${key}`), existsSync(`${uploadDir}/${key}`)], [true, false]); assert.equal((await a.get('/api/admin/retained')).data.failed_files, 0);
  } finally { await s.close(); }
});
test('Erste Kennzeichnung: gleichnamige Datei im falschen Ordner reicht nicht (ChatGPT Runde 3); unvollständiger oder fremder Ordner wird nicht bestätigt', async () => {
  const s = await startServer(), { mkdirSync, writeFileSync, rmSync } = await import('node:fs'), { confirmUploadDir, uploadDirState } = await import('../server/file-deletion.js'), { HttpError } = { HttpError: class extends Error { constructor(st, c, m) { super(m); this.code = c; } } };
  try {
    const { db, uploadDir } = s, m = await s.client().as('manager_halle'), x = await m.photo(HALLE, 'problem'), y = await m.photo(HALLE, 'problem'), key = (i) => db.prepare('SELECT storage_key k FROM media WHERE id = ?').get(i).k, id = () => db.prepare("SELECT value v FROM settings WHERE key = 'upload_dir_id'").get()?.v;
    db.prepare("DELETE FROM settings WHERE key = 'upload_dir_id'").run(); rmSync(`${uploadDir}/.ordner-kennung`);
    db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(x); db.prepare('INSERT INTO file_deletions (storage_key, media_id) VALUES (?,?)').run(key(x), x);
    const falsch = `${uploadDir}-erst`; mkdirSync(falsch); writeFileSync(`${falsch}/${key(x)}`, 'fremd'); writeFileSync(`${falsch}/${key(y)}`, 'fremd');
    markUploadDir(db, falsch); assert.equal(id(), undefined); assert.equal(runFileDeletions(db, falsch), 1); assert.deepEqual([existsSync(`${falsch}/${key(x)}`), existsSync(`${uploadDir}/${key(x)}`)], [true, true], 'nichts gelöscht, Auftrag bleibt');
    const f = uploadDirState(db, falsch); assert.deepEqual([f.known, f.found], [2, 0], 'gleicher Name, andere Größe zählt nicht'); assert.throws(() => confirmUploadDir(db, falsch, f, 1, HttpError), { code: 'folder_empty' });
    db.prepare("UPDATE media SET purged_at = '2026-01-01' WHERE id = ?").run(y); const l = `${uploadDir}-leer3`; mkdirSync(l); assert.throws(() => confirmUploadDir(db, l, uploadDirState(db, l), 1, HttpError), { code: 'folder_empty' }, 'nur noch Löschaufträge, leerer Ordner'); db.prepare('UPDATE media SET purged_at = NULL WHERE id = ?').run(y);
    writeFileSync(`${uploadDir}/.ordner-kennung`, 'andere-installation'); assert.throws(() => confirmUploadDir(db, uploadDir, uploadDirState(db, uploadDir), 1, HttpError), { code: 'folder_foreign' }); rmSync(`${uploadDir}/.ordner-kennung`); assert.equal(id(), undefined);
    confirmUploadDir(db, uploadDir, uploadDirState(db, uploadDir), 1, HttpError); assert.equal(runFileDeletions(db, uploadDir), 0); assert.deepEqual([existsSync(`${falsch}/${key(x)}`), existsSync(`${uploadDir}/${key(x)}`)], [true, false]);
    assert.equal(uploadDirState(db, falsch).state, 'wrong');
  } finally { await s.close(); }
});
test('Kennung des Datei-Ordners: falscher oder gesperrter Ordner hält den Start nicht auf und bekommt keine Kennung', async () => {
  const s = await startServer(), { mkdirSync, writeFileSync, rmSync } = await import('node:fs'), { spawn } = await import('node:child_process'), { join } = await import('node:path');
  try {
    const { db, uploadDir } = s, id = () => db.prepare("SELECT value v FROM settings WHERE key = 'upload_dir_id'").get()?.v, e = await s.client().as('employee_halle'); await e.photo(HALLE, 'problem'); db.prepare("DELETE FROM settings WHERE key = 'upload_dir_id'").run(); rmSync(`${uploadDir}/.ordner-kennung`);
    const leer = `${uploadDir}-leer2`; mkdirSync(leer); markUploadDir(db, leer); assert.equal(id(), undefined, 'leerer Ordner, aber Dateien bekannt'); const zu = `${uploadDir}-zu`; writeFileSync(zu, 'x'); assert.doesNotThrow(() => markUploadDir(db, zu)); assert.equal(id(), undefined);
    db.prepare('INSERT INTO file_deletions (storage_key, media_id) VALUES (?, NULL)').run('gibt-es-nicht'); assert.equal(runFileDeletions(db, uploadDir), 1, 'ohne Kennung gilt nichts als gelöscht'); markUploadDir(db, uploadDir); assert.equal(id(), undefined, 'auch der richtige Ordner nie von selbst, sobald es Dateien gibt');
    const a = await s.client().as('admin'), ordner = async () => (await a.get('/api/admin/retained')).data.folder, ok = (b) => a.post('/api/admin/upload-folder/confirm', b), f = await ordner(); assert.deepEqual([f.state, f.known, f.found, f.waiting], ['unconfirmed', 2, 1, 1], 'wartende Löschung zählt mit');
    db.prepare("INSERT INTO media (branch_id, storage_key, mime, size, purpose, uploaded_by) VALUES (?, 'verloren.jpg', 'image/jpeg', 5, 'problem', 1)").run(HALLE); const v = await ordner(); assert.deepEqual([v.known, v.found], [3, 1]);
    for (const mo of [undefined, true, 1]) assert.equal((await ok({ ...v, missing_ok: mo })).data.error, 'folder_incomplete'); assert.equal(id(), undefined); db.prepare("UPDATE media SET storage_key = 'verloren.jpg', purged_at = '2026-01-01' WHERE storage_key = 'verloren.jpg'").run();
    assert.equal((await ok({ ...f, known: 9 })).data.error, 'folder_changed'); assert.equal((await ok({ ...f, path: '/anders' })).data.error, 'folder_changed'); assert.equal((await ok({})).data.error, 'folder_changed'); assert.equal(id(), undefined);
    assert.equal((await e.post('/api/admin/upload-folder/confirm', f)).status, 403); const r = await ok({ ...f, missing_ok: 1 }); assert.deepEqual([r.status, r.data.open_files], [200, 0]); assert.ok(id()); assert.deepEqual(await ordner(), { state: 'ok' }); assert.equal((await ok(f)).data.error, 'folder_done');
    // vier Prozesse zugleich: Datenbank und Ordner tragen dieselbe Kennung
    const { mkdtempSync, readFileSync } = await import('node:fs'), { tmpdir } = await import('node:os'), { openDb } = await import('../server/db.js');
    for (let i = 0; i < 5; i++) {
      const dir = mkdtempSync(join(tmpdir(), 'fh-marke-')), file = join(dir, 'app.db'); openDb(file).close(); const code = `import { openDb } from ${JSON.stringify(new URL('../server/db.js', import.meta.url).href)}; import { markUploadDir } from ${JSON.stringify(new URL('../server/file-deletion.js', import.meta.url).href)}; const d = openDb(process.argv[1]); markUploadDir(d, process.argv[2]); d.close();`;
      await Promise.all([1, 2, 3, 4].map(() => new Promise((ok, no) => spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', code, file, dir]).on('close', (c) => (c ? no(new Error(`Ende ${c}`)) : ok())))));
      const d = openDb(file); assert.equal(readFileSync(join(dir, '.ordner-kennung'), 'utf8'), d.prepare("SELECT value v FROM settings WHERE key = 'upload_dir_id'").get().v); d.close();
    }
  } finally { await s.close(); }
});

test('Ordner-Kennung: eine neue, leere Datenbank überschreibt nie die Kennung einer laufenden Installation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-fremd-')), echt = openDb(':memory:'), leer = openDb(':memory:'), kennung = () => readFileSync(join(dir, '.ordner-kennung'), 'utf8');
  try {
    markUploadDir(echt, dir); const vorher = kennung(); assert.equal(uploadDirState(echt, dir).state, 'ok');
    markUploadDir(leer, dir); assert.equal(kennung(), vorher); assert.equal(uploadDirState(echt, dir).state, 'ok'); assert.equal(uploadDirState(leer, dir).state, 'unconfirmed');
    assert.equal(leer.prepare("SELECT 1 FROM settings WHERE key = 'upload_dir_id'").get(), undefined);
    rmSync(join(dir, '.ordner-kennung')); markUploadDir(leer, dir); assert.equal(uploadDirState(leer, dir).state, 'ok', 'nach dem Entfernen wieder möglich');
  } finally { echt.close(); leer.close(); rmSync(dir, { recursive: true, force: true }); }
});
