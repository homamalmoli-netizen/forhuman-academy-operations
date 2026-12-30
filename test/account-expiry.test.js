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
