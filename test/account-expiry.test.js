import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { startServer, HALLE } from './helpers.js';
import { deleteExpiredAccounts, DELETED_NAME } from '../server/account-expiry.js';

const later = (days) => new Date(Date.now() + days * 86_400_000);
test('gesperrte Konten verschwinden nach 90 Tagen mit Nachweisen; Prüfnachweise bleiben, andere Konten auch', async () => {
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
    for (const t of ['memberships', 'certificates', 'sessions', 'invites']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(id).n, 0, t);
    assert.ok(!existsSync(`${uploadDir}/${file}`)); assert.equal(db.prepare('SELECT COUNT(*) n FROM cleaning_logs WHERE created_by = ?').get(id).n, logs, 'Hygienenachweis bleibt'); assert.equal(db.prepare('SELECT display_name d FROM users WHERE id = ?').get(lead).d === DELETED_NAME, false);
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
    const a = uid('demo.trainer'), b = uid('demo.mitarbeiter.leuna'); nenne(a, 'Kim Doppelt'); nenne(b, 'Kim Doppelt'); note('Frei: Kim Doppelt'); weg(a); assert.equal(texte().at(-1), 'Frei: Kim Doppelt', 'Namensvetter lebt noch');
  } finally { await s.close(); }
});
