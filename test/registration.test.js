import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { registrationMailer, pruneRegistrations } from '../server/registration.js';

describe('Self-service staff registration (no POS integration)', () => {
  let srv, admin, applicant, id, firstCode, secondCode, failMail = false;
  const messages = [];
  const token = (mail) => mail.body.match(/#\/verify-registration\/([A-Za-z0-9_-]+)/)[1];
  const code = (mail) => mail.body.match(/#\/activate\/([A-Z2-9-]+)/)[1];
  before(async () => {
    srv = await startServer({ registrationMail: { origin: 'https://academy.example.invalid', send: async (mail) => {
      if (failMail) throw new Error('test relay failure');
      messages.push(mail);
    } } });
    admin = await srv.client().as('admin');
    applicant = srv.client();
  });
  after(() => srv.close());

  test('public request creates no account; duplicate cannot replace applicant; only admin sees application', async () => {
    assert.equal((await applicant.get('/api/config')).data.registration_enabled, true);
    const n = srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const body = { name: 'Fiktive Person', email: 'person@example.invalid', lang: 'ar', role: 'admin', employee_no: '9999' };
    assert.deepEqual((await applicant.post('/api/registration', body)).data, { ok: true });
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, n);
    assert.deepEqual((await applicant.post('/api/registration', { ...body, name: 'Falscher Name', email: 'PERSON@example.invalid' })).data, { ok: true });
    assert.equal(messages.length, 1);
    assert.equal((await applicant.get('/api/me')).status, 401);
    assert.equal((await applicant.get('/api/admin/registrations')).status, 401);
    const manager = await srv.client().as('manager_halle');
    assert.equal((await manager.get('/api/admin/registrations')).status, 403);
    const list = (await admin.get('/api/admin/registrations')).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].display_name, body.name);
    assert.equal(list[0].verified_at, null);
    assert.equal(list[0].employee_no, null);
    assert.equal(list[0].verify_hash, undefined);
    id = list[0].id;
    assert.equal((await admin.get('/api/me')).data.registration_pending, 1);
    assert.ok(srv.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'registration' AND audience = 'admin'").get().n > 0);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/approve`, { employee_no: '2002', branch: HALLE, role: 'employee' })).status, 409);
  });

  test('verification hash, single use; approval restricted and duplicate/concurrent-safe', async () => {
    const t = token(messages[0]);
    const stored = srv.db.prepare('SELECT verify_hash FROM staff_registrations WHERE id = ?').get(id).verify_hash;
    assert.notEqual(stored, t);
    assert.equal((await applicant.post('/api/registration/verify', { token: t })).status, 200);
    assert.equal((await applicant.post('/api/registration/verify', { token: t })).status, 400);
    assert.equal((await applicant.get('/api/me')).status, 401);
    const manager = await srv.client().as('manager_halle');
    const body = { employee_no: '2002', branch: HALLE, role: 'employee' };
    assert.equal((await manager.post(`/api/admin/registrations/${id}/approve`, body)).status, 403);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/approve`, { ...body, employee_no: 'demo.admin' })).status, 409);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/approve`, { ...body, role: 'admin' })).status, 400);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/approve`, { ...body, branch: 99999 })).status, 400);
    const results = await Promise.all([admin.post(`/api/admin/registrations/${id}/approve`, body), admin.post(`/api/admin/registrations/${id}/approve`, body)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(results.find(r => r.status === 200).data.mail_sent, true);
    const u = srv.db.prepare("SELECT * FROM users WHERE username = '2002'").get();
    assert.equal(u.password_hash, null);
    assert.equal(u.lang, 'ar');
    assert.equal(u.is_admin, 0);
    assert.equal((await applicant.post('/api/login', { username: '2002', password: 'whatever' })).status, 401);
    assert.match(messages[1].body, /2002/);
    firstCode = code(messages[1]);
  });

  test('failed activation delivery may be retried, old codes become invalid; exactly one activation and branch isolation', async () => {
    failMail = true;
    const failed = await admin.post(`/api/admin/registrations/${id}/resend`);
    assert.deepEqual(failed.data, { ok: true, mail_sent: false });
    assert.equal((await admin.get('/api/admin/registrations')).data[0].delivery_state, 'failed');
    failMail = false;
    // Ohne Rolle ließe sich der Code nicht einlösen: nichts verschicken
    const rolle = srv.db.prepare("SELECT * FROM memberships WHERE user_id = (SELECT id FROM users WHERE username = '2002')").all(), post = messages.length;
    srv.db.prepare('DELETE FROM memberships WHERE user_id = ?').run(rolle[0].user_id);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/resend`)).data.error, 'role_first'); assert.equal(messages.length, post);
    // Gesellschafts-Admin ohne Filialrolle: der Code gilt, also wird er verschickt (hier scheitert nur die Zustellung)
    srv.db.prepare('INSERT INTO company_admins (company_id, user_id, created_by) SELECT company_id, ?, 1 FROM branches WHERE id = ?').run(rolle[0].user_id, HALLE);
    failMail = true; assert.deepEqual((await admin.post(`/api/admin/registrations/${id}/resend`)).data, { ok: true, mail_sent: false }); failMail = false;
    srv.db.prepare('DELETE FROM company_admins WHERE user_id = ?').run(rolle[0].user_id);
    for (const m of rolle) srv.db.prepare('INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(m.user_id, m.branch_id, m.role);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/resend`)).data.mail_sent, true);
    secondCode = code(messages[2]);
    assert.notEqual(firstCode, secondCode);
    assert.equal((await applicant.post('/api/invite/redeem', { code: firstCode, password: 'secure-password-1' })).status, 400);
    const a = srv.client(), b = srv.client();
    const results = await Promise.all([a.post('/api/invite/redeem', { code: secondCode, password: 'secure-password-1' }), b.post('/api/invite/redeem', { code: secondCode, password: 'secure-password-1' })]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    const active = results[0].status === 200 ? a : b;
    const me = (await active.get('/api/me')).data;
    assert.equal(me.username, '2002');
    assert.deepEqual(me.branches.map(b => b.id), [HALLE]);
    assert.equal((await active.get(`/api/shift/next?branch=${LEUNA}&shift=open`)).status, 403);
    assert.equal((await admin.post(`/api/admin/registrations/${id}/resend`)).status, 409);
    assert.equal((await admin.get('/api/admin/registrations')).data.length, 0);
  });

  test('expired verification and rejected application cannot be approved; purge old unverified/rejected data', async () => {
    await applicant.post('/api/registration', { name: 'Weitere Person', email: 'second@example.invalid', lang: 'de' });
    const row = (await admin.get('/api/admin/registrations')).data[0];
    const t = token(messages.at(-1));
    srv.db.prepare('UPDATE staff_registrations SET verify_expires = ? WHERE id = ?').run('2000-01-01', row.id);
    assert.equal((await applicant.post('/api/registration/verify', { token: t })).status, 400);
    assert.equal((await admin.post(`/api/admin/registrations/${row.id}/reject`)).status, 200);
    assert.equal((await admin.post(`/api/admin/registrations/${row.id}/approve`, { employee_no: '2003', branch: LEUNA, role: 'employee' })).status, 409);
    assert.equal((await admin.get('/api/admin/registrations')).data.length, 0);
    pruneRegistrations(srv.db, new Date(Date.now() + 100 * 86400e3));
    assert.equal(srv.db.prepare('SELECT 1 FROM staff_registrations WHERE id = ?').get(row.id), undefined);
  });

  test('registration throttles public requests, rejects invalid input, no CSRF bypass', async () => {
    assert.equal((await applicant.req('POST','/api/registration', {}, {headers:{'x-fh-request':'0'}})).status, 403);
    assert.equal((await applicant.post('/api/registration', { name: 'Name', email: 'invalid' })).status, 400);
    let status;
    for (let i=0; i<14; i++) status = (await applicant.post('/api/registration', {name:'Test',email:'person@example.invalid'})).status;
    assert.equal(status, 429);
  });
});

test('registration off without configured mail service; never sends externally in demo', async () => {
  assert.equal(registrationMailer({ ACADEMY_MAIL_FROM: 'staff@example.invalid', ACADEMY_PUBLIC_URL: 'https://academy.example.invalid' }, true), null);
  const srv = await startServer();
  try {
    assert.equal((await srv.client().get('/api/config')).data.registration_enabled, false);
    assert.equal((await srv.client().post('/api/registration', { name:'Test',email:'test@example.invalid' })).status, 503);
  } finally { await srv.close(); }
});

test('POS-Anbindung aktiv: Freigabe einer Selbstregistrierung legt kein Konto an', async () => {
  const mails = [], srv = await startServer({ registrationMail: { origin: 'https://academy.example.invalid', send: async (m) => { mails.push(m); } } });
  try {
    const admin = await srv.client().as('admin');
    const id = Number(srv.db.prepare("INSERT INTO staff_registrations (display_name, email, lang, verified_at) VALUES ('Fiktive Person', 'pos@example.invalid', 'de', '2026-12-31T00:00:00.000Z')").run().lastInsertRowid);
    srv.db.prepare("INSERT INTO pos_connections (company_id, base_url, enabled, updated_at) VALUES (1, 'https://pos.example.invalid', 1, '2026-12-31T00:00:00.000Z')").run();
    const n = () => srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, n0 = n();
    const approve = () => admin.post(`/api/admin/registrations/${id}/approve`, { employee_no: '3003', branch: HALLE, role: 'employee' });
    const r = await approve();
    assert.deepEqual([r.status, r.data.error], [409, 'pos_staff_needed']);
    assert.match(r.data.message, /aus dem POS auswählen/);
    assert.deepEqual([n(), mails.length, srv.db.prepare('SELECT status FROM staff_registrations WHERE id = ?').get(id).status], [n0, 0, 'pending']);
    srv.db.prepare('UPDATE pos_connections SET enabled = 0').run();
    assert.equal((await approve()).status, 200, 'Anbindung aus: wie bisher');
  } finally { await srv.close(); }
});
