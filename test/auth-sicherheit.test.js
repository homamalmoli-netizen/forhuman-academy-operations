// Sicherheitsnachweis für server/auth.js: Passwörter, Sitzungen, Anmeldebremse und die Rechte des Gesellschafts-Admins (neu in diesem Stand).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';
import { hashPassword, verifyPassword, createSession, destroySession, userFromToken, can, rolesIn, branchIdsFor, loginAllowed, loginFailed, loginSucceeded } from '../server/auth.js';

test('Passwort: gesalzen, nie im Klartext, kaputte Einträge öffnen nichts', () => {
  const a = hashPassword('fiktiv-passwort-1'), b = hashPassword('fiktiv-passwort-1'); assert.notEqual(a, b); assert.ok(!a.includes('fiktiv')); assert.ok(verifyPassword('fiktiv-passwort-1', a)); assert.ok(!verifyPassword('fiktiv-passwort-2', a));
  for (const x of [null, undefined, '', 'klartext', 'md5$x$y']) for (const p of ['', 'klartext', undefined]) assert.equal(verifyPassword(p, x), false);
});
test('Sitzung: nur Prüfsumme gespeichert; abgelaufen, abgemeldet, gesperrt oder erfunden gilt nicht', async () => {
  const s = await startServer();
  try {
    const { db } = s, id = db.prepare("SELECT id FROM users WHERE username = 'demo.leitung.halle'").get().id, neu = () => createSession(db, id), t = neu();
    assert.ok(t.length >= 43); assert.equal(userFromToken(db, t).id, id); assert.ok(!JSON.stringify(db.prepare('SELECT * FROM sessions').all()).includes(t)); assert.ok(!('password_hash' in userFromToken(db, t)));
    for (const x of [null, '', 'x', `${t}x`, db.prepare('SELECT token_hash h FROM sessions WHERE user_id = ? ORDER BY rowid DESC').get(id).h]) assert.equal(userFromToken(db, x), null);
    destroySession(db, t); assert.equal(userFromToken(db, t), null); const u = neu(); db.prepare("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?").run(id); assert.equal(userFromToken(db, u), null);
    const v = neu(); db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(id); assert.equal(userFromToken(db, v), null, 'Sperre wirkt sofort');
  } finally { await s.close(); }
});
test('Gesellschafts-Admin: Leitung nur in aktiven Filialen der eigenen, aktiven Gesellschaft; Entzug wirkt sofort; nie Betreiber', async () => {
  const s = await startServer();
  try {
    const { db } = s, id = Number(db.prepare("INSERT INTO users (username, display_name) VALUES ('franchise.a','Franchise (fiktiv)')").run().lastInsertRowid), cid = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Zweite GmbH (fiktiv)','franchise')").run().lastInsertRowid), t = createSession(db, id), F = Number(db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('dritte', 'Dritte (fiktiv)', 1)").run().lastInsertRowid), u = () => userFromToken(db, t);
    db.prepare('UPDATE branches SET company_id = ? WHERE id = ?').run(cid, F); assert.deepEqual([rolesIn(u(), HALLE), rolesIn(u(), F)], [[], []]);
    db.prepare('INSERT INTO company_admins (company_id, user_id, created_by) VALUES (?,?,?)').run(cid, id, id); assert.deepEqual([rolesIn(u(), F), rolesIn(u(), HALLE), u().is_admin, branchIdsFor(db, u())], [['manager'], [], false, [F]]); assert.equal(can(u(), F, 'admin'), false); assert.equal(can(u(), String(F), 'manager'), true);
    db.prepare('UPDATE branches SET active = 0 WHERE id = ?').run(F); assert.deepEqual(rolesIn(u(), F), []); db.prepare('UPDATE branches SET active = 1 WHERE id = ?').run(F); db.prepare('UPDATE companies SET active = 0 WHERE id = ?').run(cid); assert.deepEqual(rolesIn(u(), F), []); db.prepare('UPDATE companies SET active = 1 WHERE id = ?').run(cid);
    db.prepare('UPDATE branches SET company_id = 1 WHERE id = ?').run(F); assert.deepEqual(rolesIn(u(), F), [], 'Filiale wechselt die Gesellschaft'); db.prepare('UPDATE branches SET company_id = ? WHERE id = ?').run(cid, F); assert.deepEqual(rolesIn(u(), F), ['manager']);
    db.prepare('DELETE FROM company_admins WHERE user_id = ?').run(id); assert.deepEqual(rolesIn(u(), F), []); assert.deepEqual(rolesIn(null, HALLE), []);
  } finally { await s.close(); }
});
test('Anmeldebremse: nach acht Fehlversuchen gesperrt, je Schlüssel, Erfolg setzt zurück', () => {
  const k = `test|${Math.random()}`; for (let i = 0; i < 8; i++) { assert.ok(loginAllowed(k)); loginFailed(k); } assert.equal(loginAllowed(k), false); assert.ok(loginAllowed(`${k}2`)); loginSucceeded(k); assert.ok(loginAllowed(k));
});
