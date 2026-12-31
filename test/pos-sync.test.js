// POS-Anbindung Schritt 1–3: Verbindung, Filialen, Mitarbeiter-Abgleich. Gegenstelle ist ein nachgebautes POS (nur fiktive Daten).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { createSession } from '../server/auth.js';
import { normalizeBaseUrl, sealKey, openKey } from '../server/pos-sync.js';

const SECRET = 'test-geheimnis-nur-fuer-automatische-tests-0123456789';
const KEY = 'fha_testschluessel_FIKTIV_0123456789abcdef';
const OTHER_KEY = 'fha_zweiter_schluessel_FIKTIV_abcdef0123456789';

async function fakePos() {
  const state = { key: KEY, mode: 'ok', stores: [{ id: 11, name: 'POS Halle' }, { id: 22, name: 'POS Leuna' }], staff: [], calls: [] };
  const server = createServer((req, res) => {
    state.calls.push({ path: req.url, auth: req.headers.authorization });
    const send = (s, body) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (state.mode === 'garbage') return send(200, '<html>kein json');
    if (state.mode === 'redirect') { res.writeHead(307, { location: state.redirectTo }); return res.end(); }
    if (req.headers.authorization !== `Bearer ${state.key}`) return send(401, { error: 'unauthorized' });
    if (state.mode === 'off') return send(403, { error: 'disabled' });
    if (state.mode === 'rate') return send(429, { error: 'rate' });
    if (req.url === '/api/academy/v1/info') return send(200, { version: 1, stores: state.stores, data: { staff: true, shifts: false, stock: false, training: true } });
    if (req.url === '/api/academy/v1/staff') return send(200, { version: 1, staff: state.staff });
    return send(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
const person = (ref, first, last, role, storeIds, extra = {}) => ({ staffRef: ref, firstName: first, lastName: last, role, storeIds, active: true, ...extra });
async function setup({ connect = true } = {}) {
  const pos = await fakePos();
  const srv = await startServer({ pos: { secret: SECRET, allowLocalHttp: true } });
  const admin = await srv.client().as('admin');
  if (connect) {
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: KEY, enabled: true })).status, 200);
    assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 11 })).status, 200);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 })).status, 200);
  }
  return { pos, srv, admin, close: async () => { await srv.close(); await pos.close(); } };
}
const dump = (db) => JSON.stringify(['users', 'pos_connections', 'audit_log', 'branches', 'memberships', 'invites'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));

test('Adresse und Schlüssel: nur https, Schlüssel verschlüsselt, nie in Antworten oder Protokoll', async () => {
  assert.equal(normalizeBaseUrl('https://pos.example.test'), 'https://pos.example.test');
  assert.equal(normalizeBaseUrl('https://pos.example.test/'), 'https://pos.example.test');
  for (const bad of ['http://pos.example.test', 'http://127.0.0.1:3000', 'https://user:pw@pos.example.test', 'https://pos.example.test/api', 'https://pos.example.test/?a=1', 'ftp://x', 'javascript:alert(1)', '', null]) assert.equal(normalizeBaseUrl(bad), null, String(bad));
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3000', true), 'http://127.0.0.1:3000');
  assert.equal(normalizeBaseUrl('http://pos.example.test', true), null, 'http bleibt außerhalb von localhost verboten');
  const sealed = sealKey(SECRET, KEY);
  assert.ok(!sealed.includes(KEY));
  assert.equal(openKey(SECRET, sealed), KEY);
  assert.throws(() => openKey(SECRET + 'x', sealed));
  assert.throws(() => sealKey('zu-kurz', KEY), /pos_secret_missing/);
  const [v, iv, tag, ct] = sealed.split(':');
  assert.throws(() => openKey(SECRET, [v, iv, Buffer.from(tag, 'base64').subarray(0, 4).toString('base64'), ct].join(':')), /pos_key_unreadable/, 'gekürzter Prüfwert wird abgelehnt');

  const t = await setup({ connect: false });
  try {
    const { admin, srv, pos } = t;
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { base_url: 'http://pos.example.test', key: KEY })).status, 400);
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: 'kein-schluessel' })).status, 400);
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: KEY, enabled: 'ja' })).status, 400);
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: KEY, role_map: { kitchen: 'chef' } })).status, 400);
    assert.equal((await admin.req('PUT', '/api/pos/connections/999', { base_url: pos.url, key: KEY })).status, 404);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM pos_connections').get().n, 0);
    const saved = await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: KEY, enabled: true, role_map: { store_manager: 'manager' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.key_set, true);
    assert.equal(saved.data.enabled, true);
    const list = await admin.get('/api/pos/connections');
    assert.ok(!JSON.stringify([saved.data, list.data]).includes(KEY), 'Schlüssel nie in Antworten');
    assert.ok(!dump(srv.db).includes(KEY), 'Schlüssel nie im Klartext in der Datenbank oder im Protokoll');
    // neue Adresse ohne neuen Schlüssel: alter Schlüssel wird verworfen und Anbindung ausgeschaltet
    const moved = await admin.req('PUT', '/api/pos/connections/1', { base_url: 'https://anderes-pos.example.test' });
    assert.equal(moved.data.key_set, false);
    assert.equal(moved.data.enabled, false);
    assert.equal((await admin.post('/api/pos/connections/1/test')).data.error, 'pos_not_configured');
  } finally { await t.close(); }
});

test('Ohne Server-Geheimnis wird kein Schlüssel gespeichert', async () => {
  const pos = await fakePos(); const srv = await startServer({ pos: { allowLocalHttp: true } });
  try {
    const admin = await srv.client().as('admin');
    const r = await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: KEY, enabled: true });
    assert.equal(r.status, 409);
    assert.equal(r.data.error, 'pos_secret_missing');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM pos_connections').get().n, 0);
    assert.equal((await admin.get('/api/pos/connections')).data[0].secret_ready, false);
  } finally { await srv.close(); await pos.close(); }
});

test('Nur der Betreiber darf die POS-Anbindung sehen und bedienen', async () => {
  const t = await setup();
  try {
    const { srv, admin } = t;
    const id = Number(srv.db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('franchise.fiktiv','Franchisenehmer (fiktiv)','x')").run().lastInsertRowid);
    await admin.req('PUT', `/api/companies/1/admins/${id}`);
    const fr = srv.client(); fr.cookie = 'fh_session=' + createSession(srv.db, id);
    for (const c of [await srv.client().as('manager_halle'), await srv.client().as('employee_halle'), fr]) {
      assert.equal((await c.get('/api/pos/connections')).status, 403);
      assert.equal((await c.req('PUT', '/api/pos/connections/1', { enabled: false })).status, 403);
      assert.equal((await c.post('/api/pos/connections/1/test')).status, 403);
      assert.equal((await c.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: null })).status, 403);
      assert.equal((await c.get('/api/pos/connections/1/staff')).status, 403);
      assert.equal((await c.post('/api/pos/connections/1/staff/sync', { create: 'all' })).status, 403);
    }
    assert.equal((await srv.client().get('/api/pos/connections')).status, 401);
  } finally { await t.close(); }
});

test('Verbindungstest und Fehlerfälle: klare Meldung, Academy läuft weiter, kein Schlüssel in Fehlertexten', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const ok = await admin.post('/api/pos/connections/1/test');
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.data.stores.map((s) => s.id), [11, 22]);
    assert.equal(ok.data.data.staff, true);
    assert.ok(pos.state.calls.every((c) => c.auth === `Bearer ${KEY}`));
    assert.ok(ok.data.connection.last_ok_at);
    for (const [mode, code] of [['off', 'pos_disabled'], ['rate', 'pos_rate'], ['garbage', 'pos_response']]) {
      pos.state.mode = mode;
      const r = await admin.post('/api/pos/connections/1/test');
      assert.equal(r.status, 502, mode);
      assert.equal(r.data.error, code, mode);
      assert.ok(!JSON.stringify(r.data).includes(KEY));
    }
    // Weiterleitung: der Schlüssel darf nie an ein anderes Ziel gehen – das Ziel sieht keinen einzigen Aufruf
    let hits = 0; const other = createServer((req, res) => { hits++; res.end('{}'); });
    await new Promise((r) => other.listen(0, '127.0.0.1', r));
    pos.state.mode = 'redirect'; pos.state.redirectTo = `http://127.0.0.1:${other.address().port}/api/academy/v1/info`;
    assert.equal((await admin.post('/api/pos/connections/1/test')).data.error, 'pos_unreachable');
    assert.equal(hits, 0);
    await new Promise((r) => other.close(r));
    pos.state.mode = 'ok'; pos.state.key = OTHER_KEY; // im POS gesperrt/ersetzt
    const denied = await admin.post('/api/pos/connections/1/test');
    assert.equal(denied.data.error, 'pos_key');
    assert.match(srv.db.prepare('SELECT last_error FROM pos_connections WHERE company_id = 1').get().last_error, /pos_key$/);
    await pos.close();
    assert.equal((await admin.post('/api/pos/connections/1/test')).data.error, 'pos_unreachable');
    assert.equal((await admin.get(`/api/staff?branch=${HALLE}`)).status, 200, 'Academy arbeitet ohne POS weiter');
    pos.close = async () => {};
  } finally { await t.close(); }
});

test('Filiale ↔ POS-Filiale: nur Filialen des Schlüssels, jede nur einmal; Gesellschaftswechsel löst die Zuordnung', async () => {
  const t = await setup();
  try {
    const { admin, srv } = t;
    assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 99 })).status, 400);
    assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: '11' })).status, 400);
    assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 22 })).status, 409);
    assert.equal((await admin.req('PUT', '/api/branches/999/pos-store', { pos_store_id: 11 })).status, 404);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: null })).status, 200);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 })).status, 200);
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    srv.db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = (SELECT id FROM users WHERE username = 'demo.trainer')").run(LEUNA);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    assert.equal(srv.db.prepare('SELECT pos_store_id FROM branches WHERE id = ?').get(LEUNA).pos_store_id, null);
    assert.equal(srv.db.prepare('SELECT pos_store_id FROM branches WHERE id = ?').get(HALLE).pos_store_id, 11);
  } finally { await t.close(); }
});

test('Mitarbeiter-Abgleich: zuordnen, anlegen, ändern, sperren, wieder freigeben – ohne Dubletten und ohne fremde Felder', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    await admin.req('PUT', '/api/pos/connections/1', { role_map: { store_manager: 'manager', shift_lead: 'shift_lead' } });
    pos.state.staff = [
      person('ref-aaaa-0001', 'Ada', 'Beispiel', 'kitchen', [11], { email: 'geheim@example.test', pin: '987654', phone: '0000-GEHEIM' }),
      person('ref-aaaa-0002', 'Björn', 'Müßig', 'shift_lead', [11, 22]),
      person('ref-aaaa-0003', 'Cem', 'Ohnefiliale', 'kitchen', [77]),            // Filiale nicht zugeordnet → wird übersprungen
      { staffRef: 'ref-aaaa-0004', active: false },                               // im POS deaktiviert
      person('ref-aaaa-0005', 'Emp', 'Halle', 'kitchen', [11]),                   // gehört zum vorhandenen Demo-Konto
    ];
    const pre = await admin.get('/api/pos/connections/1/staff');
    assert.equal(pre.status, 200);
    assert.deepEqual(pre.data.fresh.map((f) => f.staff_ref), ['ref-aaaa-0001', 'ref-aaaa-0002', 'ref-aaaa-0005']);
    assert.equal(pre.data.no_branch, 1);
    assert.equal(pre.data.fresh[1].role, 'shift_lead');
    assert.equal(pre.data.fresh[0].role, 'employee', 'unbekannte POS-Rolle → Mitarbeiter');
    const emp = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
    assert.ok(pre.data.unlinked.some((u) => u.id === emp));
    const users0 = srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

    // ungültige Zuordnungen → nichts wird geändert
    const op = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.admin'").get().id;
    for (const links of [[{ staff_ref: 'ref-aaaa-0005', user_id: op }], [{ staff_ref: 'gibt-es-nicht', user_id: emp }], [{ staff_ref: 'ref-aaaa-0005', user_id: 99999 }]]) {
      assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { links, create: 'all' })).status, 400);
    }
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, users0);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users WHERE pos_staff_ref IS NOT NULL').get().n, 0);

    const run = await admin.post('/api/pos/connections/1/staff/sync', { links: [{ staff_ref: 'ref-aaaa-0005', user_id: emp }], create: ['ref-aaaa-0001', 'ref-aaaa-0002'] });
    assert.equal(run.status, 200);
    assert.deepEqual([run.data.created, run.data.linked, run.data.locked, run.data.no_branch], [2, 1, 0, 1]);
    assert.equal(run.data.invites.length, 2);
    assert.match(run.data.invites[0].invite_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const ada = srv.db.prepare("SELECT * FROM users WHERE pos_staff_ref = 'ref-aaaa-0001'").get();
    assert.equal(ada.display_name, 'Ada Beispiel');
    assert.equal(ada.username, 'ada.beispiel');
    assert.equal(ada.password_hash, null);
    const bj = srv.db.prepare("SELECT * FROM users WHERE pos_staff_ref = 'ref-aaaa-0002'").get();
    assert.equal(bj.username, 'bjorn.mussig');
    assert.deepEqual(srv.db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ? ORDER BY branch_id, role').all(bj.id).map((m) => `${m.branch_id}:${m.role}`), ['1:employee', '1:shift_lead', '2:employee', '2:shift_lead']);
    assert.equal(srv.db.prepare('SELECT display_name FROM users WHERE id = ?').get(emp).display_name, 'Emp Halle');
    const all = dump(srv.db);
    for (const secret of ['geheim@example.test', '987654', '0000-GEHEIM', KEY]) assert.ok(!all.includes(secret), `nicht gespeichert: ${secret}`);
    // neuer Mitarbeiter kann den Einladungscode einlösen und sich anmelden
    const redeem = await srv.client().post('/api/invite/redeem', { code: run.data.invites[0].invite_code, password: 'ein-sicheres-testpasswort', password2: 'ein-sicheres-testpasswort' });
    assert.equal(redeem.status, 200);

    // Wiederholung: keine Dubletten, keine neuen Codes
    const again = await admin.post('/api/pos/connections/1/staff/sync', { create: 'all' });
    assert.deepEqual([again.data.created, again.data.linked, again.data.updated, again.data.locked], [0, 0, 3, 0]);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, users0 + 2);

    // Änderung im POS: Name, Rolle, Filiale; eine Person fehlt → gesperrt und abgemeldet
    const adaClient = srv.client(); adaClient.cookie = 'fh_session=' + createSession(srv.db, ada.id);
    assert.equal((await adaClient.get('/api/me')).status, 200);
    pos.state.staff = [person('ref-aaaa-0002', 'Björn', 'Neuname', 'store_manager', [22]), person('ref-aaaa-0005', 'Emp', 'Halle', 'kitchen', [11])];
    const chg = await admin.post('/api/pos/connections/1/staff/sync', {});
    assert.deepEqual([chg.data.updated, chg.data.locked], [2, 1]);
    assert.equal(srv.db.prepare('SELECT display_name FROM users WHERE id = ?').get(bj.id).display_name, 'Björn Neuname');
    assert.deepEqual(srv.db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ?').all(bj.id).map((m) => `${m.branch_id}:${m.role}`), ['2:manager']);
    const locked = srv.db.prepare('SELECT active, pos_deactivated_at FROM users WHERE id = ?').get(ada.id);
    assert.equal(locked.active, 0);
    assert.ok(locked.pos_deactivated_at);
    assert.equal((await adaClient.get('/api/me')).status, 401, 'gesperrtes Konto ist sofort abgemeldet');
    assert.equal((await srv.client().post('/api/login', { username: 'ada.beispiel', password: 'ein-sicheres-testpasswort' })).status, 401);

    // Person ist wieder im POS → Konto wird wieder freigegeben, Sperrdatum gelöscht
    pos.state.staff.push(person('ref-aaaa-0001', 'Ada', 'Beispiel', 'kitchen', [11]));
    const back = await admin.post('/api/pos/connections/1/staff/sync', {});
    assert.equal(back.data.reactivated, 1);
    assert.deepEqual(Object.values(srv.db.prepare('SELECT active, pos_deactivated_at FROM users WHERE id = ?').get(ada.id)), [1, null]);
    const log = srv.db.prepare("SELECT payload FROM audit_log WHERE action = 'pos_staff_sync'").all().map((r) => r.payload).join('');
    assert.ok(!/Ada|Beispiel|Björn|ref-aaaa/.test(log), 'Protokoll ohne Namen und Kennungen');
  } finally { await t.close(); }
});

test('Schutz vor Massensperre und ausgeschaltete Anbindung', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = Array.from({ length: 6 }, (_, i) => person(`ref-bbbb-000${i}`, `Test${i}`, 'Fiktiv', 'kitchen', [11]));
    assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { create: 'all' })).data.created, 6);
    pos.state.staff = pos.state.staff.slice(0, 1);
    const guard = await admin.post('/api/pos/connections/1/staff/sync', {});
    assert.equal(guard.status, 409);
    assert.equal(guard.data.error, 'mass_lock');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users WHERE pos_staff_ref IS NOT NULL AND active = 1').get().n, 6);
    assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { confirm_mass_lock: true })).data.error, 'mass_lock_changed'); // Bestätigung ohne gesehene Liste gilt nicht
    const old = (await admin.get('/api/pos/connections/1/staff')).data.lock_token;
    pos.state.staff = []; assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { confirm_mass_lock: true, lock_token: old })).data.error, 'mass_lock_changed'); // Liste hat sich seit der Vorschau geändert
    pos.state.staff = [person('ref-bbbb-0000', 'Test0', 'Fiktiv', 'kitchen', [11])];
    assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { confirm_mass_lock: true, lock_token: old })).data.locked, 5);
    await admin.req('PUT', '/api/pos/connections/1', { enabled: false });
    assert.equal((await admin.get('/api/pos/connections/1/staff')).data.error, 'pos_not_enabled');
    assert.equal((await admin.post('/api/pos/connections/1/staff/sync', {})).data.error, 'pos_not_enabled');
  } finally { await t.close(); }
});

test('Gesellschaften bleiben getrennt: gleiche Kennung in zwei Gesellschaften ergibt zwei Konten; keine Arbeitszeit-Felder', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    srv.db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = (SELECT id FROM users WHERE username = 'demo.trainer')").run(LEUNA);
    await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid });
    await admin.req('PUT', `/api/pos/connections/${cid}`, { base_url: pos.url, key: KEY, enabled: true });
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 })).status, 200);
    pos.state.staff = [person('ref-cccc-0001', 'Gleich', 'Kennung', 'kitchen', [11, 22])];
    assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { create: 'all' })).data.created, 1);
    assert.equal((await admin.post(`/api/pos/connections/${cid}/staff/sync`, { create: 'all' })).data.created, 1);
    const rows = srv.db.prepare("SELECT u.id, u.pos_company_id, group_concat(m.branch_id) AS b FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.pos_staff_ref = 'ref-cccc-0001' GROUP BY u.id ORDER BY u.pos_company_id").all();
    assert.deepEqual(rows.map((r) => [r.pos_company_id, r.b]), [[1, String(HALLE)], [cid, String(LEUNA)]]);
    const cols = ['users', 'pos_connections', 'branches'].flatMap((tb) => srv.db.prepare(`PRAGMA table_info(${tb})`).all().map((c) => c.name));
    assert.ok(!cols.some((c) => /clock|worked|hours|wage|salary|pause|break|phone|email|birth|pin\b/i.test(c)), 'keine Zeiterfassungs-, Lohn- oder Kontaktfelder');
  } finally { await t.close(); }
});

// --- Befunde der unabhängigen Prüfung (23.12.2026) ---
const uid = (db, username) => db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;
const roles = (db, id) => db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ? ORDER BY branch_id, role').all(id).map((m) => `${m.branch_id}:${m.role}`);
// Wie die Oberfläche: eine Bestätigung bringt das Kennzeichen der Vorschau mit
const sync = async (admin, body = {}, cid = 1) => admin.post(`/api/pos/connections/${cid}/staff/sync`, body.confirm_mass_lock ? { ...body, lock_token: (await admin.get(`/api/pos/connections/${cid}/staff`)).data.lock_token } : body);

test('Ungültige Kennung vom POS: Abbruch, nichts wird geändert oder gesperrt', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = [person('ref-dddd-0001', 'Ada', 'Beispiel', 'kitchen', [11])];
    assert.equal((await sync(admin, { create: 'all' })).data.created, 1);
    for (const badRef of ['x', '', 42, 'mit leerzeichen', null]) {
      pos.state.staff = [{ staffRef: badRef, firstName: 'Kaputt', lastName: 'Eintrag', role: 'kitchen', storeIds: [11], active: true }];
      const r = await sync(admin, { confirm_mass_lock: true });
      assert.equal(r.status, 502, String(badRef));
      assert.equal(r.data.error, 'pos_response');
      assert.equal((await admin.get('/api/pos/connections/1/staff')).status, 502);
    }
    assert.equal(srv.db.prepare("SELECT active FROM users WHERE pos_staff_ref = 'ref-dddd-0001'").get().active, 1);
  } finally { await t.close(); }
});

test('Von Hand gesperrt bleibt gesperrt; POS-Sperre hebt nur die Zentrale auf', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const mgr = await srv.client().as('manager_halle');
    pos.state.staff = [person('ref-eeee-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-eeee-0002', 'Bea', 'Beispiel', 'kitchen', [11]), person('ref-eeee-0003', 'Cem', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    const ada = uid(srv.db, 'ada.beispiel'), bea = uid(srv.db, 'bea.beispiel');
    // Leitung sperrt Ada von Hand → Abgleich gibt sie NICHT wieder frei
    assert.equal((await mgr.post(`/api/staff/${ada}/active`, { active: false })).status, 200);
    const r = await sync(admin);
    assert.equal(r.data.reactivated, 0);
    assert.equal(srv.db.prepare('SELECT active FROM users WHERE id = ?').get(ada).active, 0);
    // Bea fehlt im POS → gesperrt; Leitung darf nicht freigeben, Zentrale schon
    pos.state.staff = pos.state.staff.filter((s) => s.staffRef !== 'ref-eeee-0002');
    assert.equal((await sync(admin)).data.locked, 1);
    const no = await mgr.post(`/api/staff/${bea}/active`, { active: true });
    assert.equal(no.status, 403);
    assert.equal(no.data.error, 'pos_locked');
    assert.equal(srv.db.prepare('SELECT active FROM users WHERE id = ?').get(bea).active, 0);
    assert.equal((await admin.post(`/api/staff/${bea}/active`, { active: true })).status, 200);
    // gesperrtes Konto verliert offene Aufgaben-Zuweisungen
    const cem = uid(srv.db, 'cem.beispiel');
    const occ = srv.db.prepare("SELECT id FROM task_occurrences WHERE branch_id = ? AND status = 'open' LIMIT 1").get(HALLE);
    if (occ) {
      srv.db.prepare('UPDATE task_occurrences SET assigned_to = ? WHERE id = ?').run(cem, occ.id);
      pos.state.staff = pos.state.staff.filter((s) => s.staffRef !== 'ref-eeee-0003');
      await sync(admin, { confirm_mass_lock: true });
      assert.equal(srv.db.prepare('SELECT assigned_to FROM task_occurrences WHERE id = ?').get(occ.id).assigned_to, null);
    }
  } finally { await t.close(); }
});

test('Erst von Hand gesperrt, dann im POS entfallen: beide Sperren gelten, die Leitung gibt nicht frei', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t, mgr = await srv.client().as('manager_halle');
    const alle = [person('ref-gggg-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-gggg-0002', 'Bea', 'Beispiel', 'kitchen', [11]), person('ref-gggg-0003', 'Cem', 'Beispiel', 'kitchen', [11])];
    pos.state.staff = alle; await sync(admin, { create: 'all' });
    const [ada, bea] = ['ada.beispiel', 'bea.beispiel'].map((n) => uid(srv.db, n)), set = (id, active) => mgr.post(`/api/staff/${id}/active`, { active });
    const stand = (id) => ({ ...srv.db.prepare('SELECT active, pos_deactivated_at IS NOT NULL AS pos FROM users WHERE id = ?').get(id) });
    assert.equal((await set(ada, false)).status, 200);
    pos.state.staff = [alle[2]];
    assert.equal((await sync(admin)).data.locked, 1); // Bea; Ada war schon gesperrt
    assert.deepEqual([stand(ada), stand(bea)], [{ active: 0, pos: 1 }, { active: 0, pos: 1 }]);
    assert.equal((await set(ada, true)).data.error, 'pos_locked');
    // zurück im POS: Bea wird frei, die Handsperre von Ada bleibt – jetzt darf die Leitung sie wieder aufheben
    pos.state.staff = alle;
    assert.equal((await sync(admin)).data.reactivated, 1);
    assert.deepEqual([stand(ada), stand(bea)], [{ active: 0, pos: 0 }, { active: 1, pos: 0 }]);
    assert.equal((await set(ada, true)).status, 200);
  } finally { await t.close(); }
});

test('Von Hand gesperrt und im POS heruntergestuft: zurückgehaltene Rollenverluste erhalten gesperrten Konten keine alten Rechte', async () => {
  const t = await setup();
  try {
    const { pos, srv, admin } = t, { db } = srv, alle = (rolle) => [1, 2, 3, 4].map((n) => person(`ref-hhhh-000${n}`, 'Person', `Nr${n}`, rolle, [11]));
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { role_map: { lead: 'shift_lead', kitchen: 'employee' } })).status, 200);
    pos.state.staff = alle('lead'); await sync(admin, { create: 'all' });
    const ids = [1, 2, 3, 4].map((n) => uid(db, `person.nr${n}`)), rollen = (id) => db.prepare('SELECT role FROM memberships WHERE user_id = ? ORDER BY role').all(id).map((r) => r.role);
    assert.deepEqual(rollen(ids[0]), ['employee', 'shift_lead']);
    assert.equal((await admin.post(`/api/staff/${ids[0]}/active`, { active: false })).status, 200);
    pos.state.staff = alle('kitchen'); await srv.posAuto();
    assert.deepEqual(ids.map((id) => rollen(id).includes('shift_lead')), [false, true, true, true], 'nur aktive Konten behalten zurückgehaltene Rollen');
    assert.equal(db.prepare('SELECT active FROM users WHERE id = ?').get(ids[0]).active, 0, 'Handsperre bleibt');
  } finally { await t.close(); }
});

test('Handsperre auf ein schon vom POS gesperrtes Konto wird gemerkt und überlebt die Rückkehr im POS', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t, alle = [person('ref-iiii-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-iiii-0002', 'Bea', 'Beispiel', 'kitchen', [11])];
    pos.state.staff = alle; await sync(admin, { create: 'all' });
    pos.state.staff = [alle[1]]; assert.equal((await sync(admin)).data.locked, 1);
    const ada = uid(srv.db, 'ada.beispiel'), stand = () => ({ ...srv.db.prepare('SELECT active, manual_locked_at AS hand, pos_deactivated_at IS NOT NULL AS pos FROM users WHERE id = ?').get(ada) });
    assert.equal(stand().hand, null);
    assert.equal((await admin.post(`/api/staff/${ada}/active`, { active: false })).status, 200);
    const seit = stand().hand; assert.ok(seit, 'Handsperre gemerkt');
    assert.equal((await admin.post(`/api/staff/${ada}/active`, { active: false })).status, 200);
    assert.deepEqual(stand(), { active: 0, hand: seit, pos: 1 }, 'erneutes Sperren ändert den Zeitpunkt nicht');
    pos.state.staff = alle; assert.equal((await sync(admin)).data.reactivated, 0);
    assert.deepEqual(stand(), { active: 0, hand: seit, pos: 0 }, 'POS-Sperre endet, Handsperre bleibt');
    assert.equal((await admin.post(`/api/staff/${ada}/active`, { active: true })).status, 200);
    assert.deepEqual(stand(), { active: 1, hand: null, pos: 0 });
  } finally { await t.close(); }
});

test('Rückkehr aus der POS-Sperre mit nicht zugeordneter POS-Rolle: keine alten Rechte, sichtbar gemeldet', async () => {
  for (const auto of [false, true]) {
    const t = await setup();
    try {
      const { admin, pos, srv } = t, { db } = srv;
      assert.equal((await admin.req('PUT', '/api/pos/connections/1', { role_map: { chef: 'manager', lead: 'shift_lead', kitchen: 'employee' } })).status, 200);
      const alt = [person('ref-jjjj-0001', 'Ada', 'Beispiel', 'chef', [11]), person('ref-jjjj-0002', 'Bea', 'Beispiel', 'lead', [11]), person('ref-jjjj-0003', 'Cem', 'Beispiel', 'lead', [11]), person('ref-jjjj-0004', 'Dan', 'Beispiel', 'kitchen', [11])];
      pos.state.staff = alt; await sync(admin, { create: 'all' });
      const [ada, bea, cem] = ['ada', 'bea', 'cem'].map((n) => uid(db, `${n}.beispiel`));
      assert.deepEqual([roles(db, ada), roles(db, bea)], [['1:manager'], ['1:employee', '1:shift_lead']]);
      // Bea ist zusätzlich von Hand gesperrt; Cem bleibt die ganze Zeit aktiv
      assert.equal((await admin.post(`/api/staff/${bea}/active`, { active: false })).status, 200);
      pos.state.staff = alt.slice(2); assert.equal((await sync(admin)).data.locked, 1);
      pos.state.staff = alt.map((s) => ({ ...s, role: 'unbekannt' }));
      const pre = (await admin.get('/api/pos/connections/1/staff')).data;
      assert.deepEqual(pre.role_changes.map((d) => [d.user_id, d.from, d.to]), [[ada, 'manager', 'employee'], [bea, 'shift_lead', 'employee']], 'Vorschau zeigt den Wechsel');
      assert.deepEqual(pre.unmapped_returns.map((p) => [p.user_id, p.pos_role]), [[ada, 'unbekannt'], [bea, 'unbekannt']]);
      if (auto) await srv.posAuto(); else assert.equal((await sync(admin)).data.unmapped_returns, 2);
      assert.deepEqual([roles(db, ada), roles(db, bea)], [['1:employee'], ['1:employee']]);
      assert.deepEqual(roles(db, cem), ['1:employee', '1:shift_lead'], 'wer nie gesperrt war, behält ohne Zuordnung seine Rollen');
      assert.deepEqual([ada, bea].map((id) => db.prepare('SELECT active FROM users WHERE id = ?').get(id).active), [1, 0]);
      const log = JSON.parse(db.prepare("SELECT payload FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC LIMIT 1").get().payload);
      assert.deepEqual(log.unmapped_return_ids, [ada, bea]);
      if (auto) {
        assert.match(db.prepare('SELECT auto_note FROM pos_connections WHERE company_id = 1').get().auto_note, /2 Personen .*ohne zugeordnete POS-Rolle/);
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'pos' AND ref LIKE '%:unmapped:%'").get().n, 1);
      }
      // danach ist es der neue Stand: keine Wiederholung, auch nicht nach Aufheben der Handsperre
      const again = (await sync(admin)).data; assert.deepEqual([again.unmapped_returns, again.role_loss], [0, 0]);
      assert.equal((await admin.post(`/api/staff/${bea}/active`, { active: true })).status, 200);
      assert.deepEqual(roles(db, bea), ['1:employee']);
    } finally { await t.close(); }
  }
});

test('Verknüpfte Person ohne zugeordnete Filiale verliert den Zugang; leere POS-Liste braucht Bestätigung', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = [person('ref-ffff-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-ffff-0002', 'Bea', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    pos.state.staff[0].storeIds = [99]; // im POS in eine nicht zugeordnete Filiale gewechselt
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.equal(pre.lock, 1);
    assert.equal((await sync(admin)).data.locked, 1);
    const ada = uid(srv.db, 'ada.beispiel');
    assert.equal(srv.db.prepare('SELECT active FROM users WHERE id = ?').get(ada).active, 0);
    pos.state.staff[0].storeIds = [11];
    assert.equal((await sync(admin)).data.reactivated, 1);
    // leere Liste bei nur zwei Konten: ohne Bestätigung passiert nichts
    pos.state.staff = [];
    const guard = await sync(admin);
    assert.equal(guard.status, 409);
    assert.equal(guard.data.error, 'mass_lock');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users WHERE pos_staff_ref IS NOT NULL AND active = 1').get().n, 2);
    pos.state.staff = [person('ref-ffff-0001', 'Ada', 'Beispiel', 'kitchen', [])];
    assert.equal((await sync(admin)).data.error, 'mass_lock', 'alle ohne Filiale zählt wie alle fehlen');
  } finally { await t.close(); }
});

test('Betreiber und Gesellschafts-Admins fasst der Abgleich nie an; Konto mit Rolle in anderer Gesellschaft wird übersprungen, der Rest läuft', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = ['Ada', 'Bea', 'Cem', 'Dua'].map((n, i) => person(`ref-gggg-000${i}`, n, 'Beispiel', 'kitchen', [11]));
    await sync(admin, { create: 'all' });
    const [ada, bea, cem] = ['ada.beispiel', 'bea.beispiel', 'cem.beispiel'].map((u) => uid(srv.db, u));
    assert.equal((await admin.req('PUT', `/api/companies/1/admins/${ada}`)).status, 200); // Ada wird Franchisenehmer-Admin
    // Bea wechselt (außerhalb des Abgleichs) in eine andere Gesellschaft
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    const other = Number(srv.db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('fremd', 'Fremdfiliale (fiktiv)', ?)").run(cid).lastInsertRowid);
    srv.db.prepare('DELETE FROM memberships WHERE user_id = ?').run(bea);
    srv.db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'employee')").run(bea, other);
    // POS: Ada und Bea fehlen, Cem heißt neu, Eva ist neu
    pos.state.staff = [person('ref-gggg-0002', 'Cem', 'Neuname', 'kitchen', [11]), person('ref-gggg-0003', 'Dua', 'Beispiel', 'kitchen', [11]), person('ref-gggg-0009', 'Eva', 'Beispiel', 'kitchen', [11])];
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.deepEqual([pre.lock, pre.protected, pre.conflicts], [0, 1, [bea]]);
    const r = await sync(admin, { create: 'all' });
    assert.equal(r.status, 200, 'ein Konflikt bricht den Abgleich nicht ab');
    assert.deepEqual([r.data.created, r.data.updated, r.data.locked, r.data.protected, r.data.conflicts], [1, 2, 0, 1, [bea]]);
    assert.equal(srv.db.prepare('SELECT display_name FROM users WHERE id = ?').get(cem).display_name, 'Cem Neuname');
    assert.deepEqual(srv.db.prepare('SELECT active FROM users WHERE id IN (?,?) ORDER BY id').all(ada, bea).map((u) => u.active), [1, 1], 'weder Admin noch Fremdkonto gesperrt');
    assert.deepEqual(roles(srv.db, bea), [`${other}:employee`], 'Rollen in der anderen Gesellschaft unberührt');
    // Betreiber-Konto mit (irrtümlicher) Verknüpfung wird ebenfalls nie gesperrt
    srv.db.prepare("UPDATE users SET pos_company_id = 1, pos_staff_ref = 'ref-gggg-admin' WHERE username = 'demo.admin'").run();
    await sync(admin);
    assert.equal(srv.db.prepare("SELECT active FROM users WHERE username = 'demo.admin'").get().active, 1);
    // Verknüpfung lösen
    assert.equal((await admin.post(`/api/pos/staff/${uid(srv.db, 'demo.admin')}/unlink`)).status, 200);
    assert.equal(srv.db.prepare("SELECT pos_staff_ref FROM users WHERE username = 'demo.admin'").get().pos_staff_ref, null);
    assert.equal((await admin.post('/api/pos/staff/99999/unlink')).status, 404);
    assert.equal((await (await srv.client().as('manager_halle')).post(`/api/pos/staff/${cem}/unlink`)).status, 403);
  } finally { await t.close(); }
});

test('Rollen: ohne Zuordnung bleiben vorhandene Rollen; mit Zuordnung zeigt die Vorschau jeden Wechsel', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const mgr = uid(srv.db, 'demo.leitung.halle'), lead = uid(srv.db, 'demo.schichtfuehrer.halle');
    const before = roles(srv.db, lead);
    pos.state.staff = [person('ref-hhhh-0001', 'Leitung', 'Halle', 'store_manager', [11]), person('ref-hhhh-0002', 'Schicht', 'Halle', 'kitchen', [11, 22])];
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.deepEqual(pre.pos_roles, ['kitchen', 'store_manager']);
    await sync(admin, { links: [{ staff_ref: 'ref-hhhh-0001', user_id: mgr }, { staff_ref: 'ref-hhhh-0002', user_id: lead }] });
    assert.deepEqual(roles(srv.db, mgr), ['1:manager'], 'Leitung wird nicht herabgestuft');
    assert.deepEqual(roles(srv.db, lead), [...before, '2:employee'], 'vorhandene Rollen bleiben, neue Filiale kommt als Mitarbeiter dazu');
    assert.deepEqual((await admin.get('/api/pos/connections/1/staff')).data.role_changes, []);
    // Zentrale ordnet zu: kitchen → Mitarbeiter. Vorschau nennt die Herabstufung, erst der Abgleich führt sie aus.
    await admin.req('PUT', '/api/pos/connections/1', { role_map: { kitchen: 'employee', store_manager: 'manager' } });
    const chg = (await admin.get('/api/pos/connections/1/staff')).data.role_changes;
    assert.deepEqual(chg.map((c) => [c.user_id, c.from, c.to]), [[lead, 'shift_lead', 'employee']]);
    await sync(admin);
    assert.deepEqual(roles(srv.db, lead), ['1:employee', '2:employee']);
    assert.deepEqual(roles(srv.db, mgr), ['1:manager']);
  } finally { await t.close(); }
});

test('Leere und gleiche Namen: alter Name bleibt, Benutzernamen sind eindeutig', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = [person('ref-iiii-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-iiii-0002', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-iiii-0003', '', '', 'kitchen', [11]), person('ref-iiii-0004', '', '', 'kitchen', [11])];
    const r = await sync(admin, { create: 'all' });
    assert.equal(r.data.created, 4);
    assert.deepEqual(r.data.invites.map((i) => i.username), ['ada.beispiel', 'ada.beispiel2', 'mitarbeiter', 'mitarbeiter2']);
    pos.state.staff[0] = person('ref-iiii-0001', '', '', 'kitchen', [11]);
    await sync(admin);
    assert.equal(srv.db.prepare("SELECT display_name FROM users WHERE pos_staff_ref = 'ref-iiii-0001'").get().display_name, 'Ada Beispiel');
    // viele gleiche Namen bleiben schnell
    pos.state.staff = Array.from({ length: 400 }, (_, i) => person(`ref-jjjj-${String(i).padStart(4, '0')}`, 'Gleich', 'Name', 'kitchen', [11]));
    const t0 = Date.now();
    assert.equal((await sync(admin, { create: 'all', confirm_mass_lock: true })).data.created, 400);
    assert.ok(Date.now() - t0 < 5000);
  } finally { await t.close(); }
});

// --- Befunde vom 31.12.2026 ---
test('Abgleich fasst nur zugeordnete Filialen an; Vorschau nennt jeden Filial- und Rollenverlust', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const [mgr, lead, emp] = ['demo.leitung.halle', 'demo.schichtfuehrer.halle', 'demo.mitarbeiter.halle'].map((u) => uid(srv.db, u));
    const own = Number(srv.db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('ohne-pos', 'Ohne POS (fiktiv)', 1)").run().lastInsertRowid);
    srv.db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(mgr, own);
    srv.db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'shift_lead')").run(lead, own);
    pos.state.staff = [person('ref-kkkk-0001', 'Leitung', 'Halle', 'store_manager', [11]), person('ref-kkkk-0002', 'Schicht', 'Halle', 'kitchen', [11]), person('ref-kkkk-0003', 'Emp', 'Halle', 'kitchen', [11])];
    assert.equal((await sync(admin, { links: [{ staff_ref: 'ref-kkkk-0001', user_id: mgr }, { staff_ref: 'ref-kkkk-0002', user_id: lead }, { staff_ref: 'ref-kkkk-0003', user_id: emp }] })).status, 200);
    assert.deepEqual(roles(srv.db, mgr), ['1:manager', `${own}:manager`], 'Filiale ohne POS-Zuordnung bleibt');
    // Leitung wechselt im POS nach Leuna (Rolle nicht zugeordnet): Verlust in Halle war bisher in der Vorschau unsichtbar
    pos.state.staff[0].storeIds = [22];
    await admin.req('PUT', '/api/pos/connections/1', { role_map: { kitchen: 'employee' } });
    const chg = (await admin.get('/api/pos/connections/1/staff')).data.role_changes;
    assert.deepEqual(chg.map((c) => [c.user_id, c.branch_id, c.from_roles, c.to_roles]), [
      [mgr, HALLE, ['manager'], []], [mgr, LEUNA, [], ['employee']], [lead, HALLE, ['shift_lead'], ['employee']]]);
    assert.ok(chg.every((c) => c.branch));
    await sync(admin);
    assert.deepEqual(roles(srv.db, mgr), ['2:employee', `${own}:manager`]);
    assert.deepEqual(roles(srv.db, lead), ['1:employee', `${own}:shift_lead`]);
    // Sperren werden namentlich genannt
    pos.state.staff = pos.state.staff.filter((s) => s.staffRef !== 'ref-kkkk-0003');
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.deepEqual([pre.lock, pre.locks], [1, [{ user_id: emp, name: 'Emp Halle' }]]);
  } finally { await t.close(); }
});

test('Zuordnen eines vorhandenen Kontos mit Rollenverlust braucht Bestätigung', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const mgr = uid(srv.db, 'demo.leitung.halle');
    pos.state.staff = [person('ref-llll-0001', 'Leitung', 'Halle', 'kitchen', [22])];
    const links = [{ staff_ref: 'ref-llll-0001', user_id: mgr }];
    const no = await sync(admin, { links });
    assert.equal(no.status, 409);
    assert.equal(no.data.error, 'link_role_loss');
    assert.match(no.data.message, /Halle/);
    assert.deepEqual(roles(srv.db, mgr), ['1:manager']);
    assert.equal(srv.db.prepare('SELECT pos_staff_ref FROM users WHERE id = ?').get(mgr).pos_staff_ref, null, 'nichts gespeichert');
    assert.equal((await sync(admin, { links, confirm_link_loss: true })).status, 200);
    assert.deepEqual(roles(srv.db, mgr), ['2:employee']);
  } finally { await t.close(); }
});

test('Filiale wechselt die Gesellschaft: Verknüpfung gelöst, POS-Sperre bleibt, kein Doppelkonto', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = [person('ref-mmmm-0001', 'Ada', 'Beispiel', 'kitchen', [22]), person('ref-mmmm-0002', 'Bea', 'Beispiel', 'kitchen', [22]), person('ref-mmmm-0003', 'Cem', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    pos.state.staff.splice(1, 1); await sync(admin); // Bea fehlt → vom POS gesperrt
    const [ada, bea, cem] = ['ada.beispiel', 'bea.beispiel', 'cem.beispiel'].map((u) => uid(srv.db, u));
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    srv.db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = (SELECT id FROM users WHERE username = 'demo.trainer')").run(LEUNA);
    // Zuordnung zur gleichen Gesellschaft löst nichts
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: 1 })).status, 200);
    const link = (id) => Object.values(srv.db.prepare('SELECT pos_company_id, pos_staff_ref, active FROM users WHERE id = ?').get(id));
    assert.deepEqual(link(ada), [1, 'ref-mmmm-0001', 1]);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    assert.deepEqual([link(ada), link(bea), link(cem)], [[null, null, 1], [null, null, 0], [1, 'ref-mmmm-0003', 1]]);
    assert.ok(srv.db.prepare('SELECT pos_deactivated_at FROM users WHERE id = ?').get(bea).pos_deactivated_at, 'Freigabe bleibt bei der Zentrale');
    assert.deepEqual(JSON.parse(srv.db.prepare("SELECT payload FROM audit_log WHERE action = 'branch_company' ORDER BY id DESC LIMIT 1").get().payload).pos_unlinked_ids, [ada, bea]);
    // neue Gesellschaft: Konto ist zuordenbar statt doppelt, danach sperrt der Abgleich es wieder
    await admin.req('PUT', `/api/pos/connections/${cid}`, { base_url: pos.url, key: KEY, enabled: true });
    await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 });
    assert.ok((await admin.get(`/api/pos/connections/${cid}/staff`)).data.unlinked.some((u) => u.id === ada));
    const n = srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    assert.equal((await sync(admin, { links: [{ staff_ref: 'ref-mmmm-0001', user_id: ada }] }, cid)).data.linked, 1);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, n);
    pos.state.staff = pos.state.staff.filter((s) => s.staffRef !== 'ref-mmmm-0001');
    assert.equal((await sync(admin, { confirm_mass_lock: true }, cid)).data.locked, 1);
    assert.equal(link(ada)[2], 0);
  } finally { await t.close(); }
});

test('Verknüpfung lösen: Betreiberliste zeigt verknüpfte Konten, POS-Sperre bleibt bei der Zentrale', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = [person('ref-nnnn-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-nnnn-0002', 'Bea', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    const ada = uid(srv.db, 'ada.beispiel');
    pos.state.staff.shift(); await sync(admin);
    const row = async () => (await admin.get('/api/admin/users')).data.find((u) => u.id === ada);
    assert.equal((await row()).pos_company_id, 1);
    assert.equal((await admin.post(`/api/pos/staff/${ada}/unlink`)).status, 200);
    assert.equal((await row()).pos_company_id, null);
    assert.equal((await (await srv.client().as('manager_halle')).post(`/api/staff/${ada}/active`, { active: true })).data.error, 'pos_locked');
    assert.equal((await admin.post(`/api/staff/${ada}/active`, { active: true })).status, 200);
  } finally { await t.close(); }
});

test('POS-Anbindung aktiv: Mitarbeiter nur im POS anlegen; Betreiber- und Notfallkonten bleiben möglich', async () => {
  const t = await setup();
  try {
    const { admin, srv } = t;
    const mgr = await srv.client().as('manager_halle');
    const staffBody = (username, branch = HALLE) => ({ branch, username, display_name: 'Test Fiktiv', role: 'employee' });
    const userBody = (username, extra = {}, branch = HALLE) => ({ username, display_name: 'Test Fiktiv', password: 'ein-sicheres-testpasswort', memberships: [{ branch_id: branch, role: 'manager' }], ...extra });
    const n = () => srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, n0 = n();
    for (const r of [await mgr.post('/api/staff', staffBody('neu.a')), await admin.post('/api/staff', staffBody('neu.b')), await mgr.post('/api/staff', { ...staffBody('neu.c'), emergency: true }),
      await admin.post('/api/admin/users', userBody('neu.d')), await admin.post('/api/admin/users', userBody('neu.e', { emergency: 'ja' }))]) {
      assert.equal(r.status, 409);
      assert.equal(r.data.error, 'pos_staff_only');
      assert.match(r.data.message, /im POS anlegen/);
    }
    assert.equal(n(), n0, 'nichts angelegt');
    // Notfallkonto nur ausdrücklich durch den Betreiber, mit Protokolleintrag
    const em = await admin.post('/api/admin/users', userBody('notfall.a', { emergency: true }));
    assert.equal(em.status, 200);
    assert.equal(JSON.parse(srv.db.prepare("SELECT payload FROM audit_log WHERE action = 'create' AND entity = 'user' AND entity_id = ?").get(em.data.id).payload).emergency, true);
    assert.equal((await mgr.post('/api/admin/users', userBody('notfall.b', { emergency: true }))).status, 403);
    // Konto ohne Filiale (z. B. künftiger Gesellschafts-Admin) bleibt möglich
    assert.equal((await admin.post('/api/admin/users', userBody('franchise.a', { memberships: [] }))).status, 200);
    // andere Gesellschaft ohne aktive Anbindung ist nicht betroffen
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    const other = Number(srv.db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('fremd', 'Fremdfiliale (fiktiv)', ?)").run(cid).lastInsertRowid);
    assert.equal((await admin.post('/api/admin/users', userBody('fremd.a', {}, other))).status, 200);
    await admin.req('PUT', '/api/pos/connections/1', { enabled: false });
    assert.equal((await mgr.post('/api/staff', staffBody('neu.f'))).status, 200, 'Anbindung aus: wie bisher');
  } finally { await t.close(); }
});

test('POS-Sperre: Leitung kann sie nicht über „deaktivieren, dann aktivieren“ umgehen', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const mgr = await srv.client().as('manager_halle');
    pos.state.staff = [person('ref-oooo-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-oooo-0002', 'Bea', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    pos.state.staff.shift(); await sync(admin);
    const ada = uid(srv.db, 'ada.beispiel'), row = () => srv.db.prepare('SELECT active, pos_deactivated_at FROM users WHERE id = ?').get(ada), before = row();
    assert.ok(before.pos_deactivated_at);
    for (const active of [false, true]) {
      const r = await mgr.post(`/api/staff/${ada}/active`, { active });
      assert.deepEqual([r.status, r.data.error], [403, 'pos_locked']);
      assert.deepEqual(row(), before);
    }
    assert.equal((await admin.post(`/api/staff/${ada}/active`, { active: false })).status, 200);
    assert.deepEqual(row(), before, 'auch beim Betreiber bleibt die POS-Sperre bei active:false erhalten');
    assert.equal((await admin.post(`/api/staff/${ada}/active`, { active: true })).status, 200);
    assert.deepEqual(Object.values(row()), [1, null]);
  } finally { await t.close(); }
});

test('Gelöstes, gesperrtes Konto: neue Gesellschaft meldet Konflikt statt ein Doppelkonto anzulegen', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    const ada = person('ref-pppp-0001', 'Ada', 'Beispiel', 'kitchen', [22]);
    pos.state.staff = [ada, person('ref-pppp-0002', 'Bea', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    pos.state.staff = pos.state.staff.slice(1); await sync(admin); // Ada vom POS gesperrt
    const id = uid(srv.db, 'ada.beispiel');
    const cid = (await admin.post('/api/companies', { name: 'Franchise Test GmbH (fiktiv)', kind: 'franchise' })).data.id;
    srv.db.prepare("DELETE FROM memberships WHERE branch_id = ? AND user_id = (SELECT id FROM users WHERE username = 'demo.trainer')").run(LEUNA);
    assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
    await admin.req('PUT', `/api/pos/connections/${cid}`, { base_url: pos.url, key: KEY, enabled: true });
    await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 });
    pos.state.staff = [ada, person('ref-pppp-0003', 'Cem', 'Beispiel', 'kitchen', [22])];
    const pre = (await admin.get(`/api/pos/connections/${cid}/staff`)).data;
    assert.deepEqual(pre.locked_matches, [{ staff_ref: 'ref-pppp-0001', user_id: id, name: 'Ada Beispiel' }]);
    assert.deepEqual(pre.fresh.map((f) => f.name), ['Cem Beispiel']);
    const r = await sync(admin, { create: 'all' }, cid);
    assert.deepEqual([r.data.created, r.data.locked_matches], [1, [id]]);
    assert.equal(srv.db.prepare("SELECT COUNT(*) AS n FROM users WHERE display_name = 'Ada Beispiel'").get().n, 1);
    // Zentrale gibt frei → dann zuordenbar
    await admin.post(`/api/staff/${id}/active`, { active: true });
    assert.equal((await sync(admin, { links: [{ staff_ref: 'ref-pppp-0001', user_id: id }] }, cid)).data.linked, 1);
  } finally { await t.close(); }
});

test('Namensgleiche: gesperrtes Konto (von Hand oder vom POS) wird gemeldet; neu anlegen kann die Zentrale je Person ausdrücklich', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t;
    pos.state.staff = [person('ref-qqqq-0001', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-qqqq-0002', 'Bea', 'Beispiel', 'kitchen', [11]), person('ref-qqqq-0003', 'Cem', 'Beispiel', 'kitchen', [11])];
    await sync(admin, { create: 'all' });
    const [ada, bea] = ['ada.beispiel', 'bea.beispiel'].map((u) => uid(srv.db, u));
    await admin.post(`/api/staff/${ada}/active`, { active: false }); // von Hand
    pos.state.staff = pos.state.staff.slice(2); await sync(admin); // Bea vom POS gesperrt
    for (const id of [ada, bea]) assert.equal((await admin.post(`/api/pos/staff/${id}/unlink`)).status, 200);
    pos.state.staff.push(person('ref-qqqq-0011', 'Ada', 'Beispiel', 'kitchen', [11]), person('ref-qqqq-0012', 'Bea', 'Beispiel', 'kitchen', [11]));
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.deepEqual([pre.fresh.map((f) => f.staff_ref), pre.locked_matches], [[], [{ staff_ref: 'ref-qqqq-0011', user_id: ada, name: 'Ada Beispiel' }, { staff_ref: 'ref-qqqq-0012', user_id: bea, name: 'Bea Beispiel' }]]);
    assert.deepEqual((({ created, locked_matches }) => [created, locked_matches])((await sync(admin, { create: 'all' })).data), [0, [ada, bea]], 'create: all reicht nicht');
    const r = await sync(admin, { create_anyway: ['ref-qqqq-0012'] });
    assert.deepEqual([r.data.created, r.data.locked_matches, r.data.invites[0].username], [1, [ada], 'bea.beispiel2']);
    assert.equal(srv.db.prepare('SELECT active FROM users WHERE id = ?').get(bea).active, 0, 'altes Konto bleibt gesperrt');
    assert.deepEqual(JSON.parse(srv.db.prepare("SELECT payload FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC LIMIT 1").get().payload).created_despite_locked_ids, [bea]);
    assert.equal((await sync(admin, { create_anyway: ['ref-qqqq-0012'] })).data.created, 0, 'Wiederholung legt nicht doppelt an');
  } finally { await t.close(); }
});

test('Rollen-Zuordnung: nur genannte Rollen ändern sich, auch bei zwei offenen Fenstern; Änderung steht im Protokoll', async () => {
  const t = await setup();
  try {
    const { admin, srv, pos } = t, put = (role_map) => admin.req('PUT', '/api/pos/connections/1', { role_map });
    assert.deepEqual((await put({ chef: 'manager', lead: 'shift_lead' })).data.role_map, { chef: 'manager', lead: 'shift_lead' });
    // zweites Fenster kennt „chef“ und „lead“ nicht
    assert.deepEqual((await put({ kitchen: 'employee' })).data.role_map, { chef: 'manager', lead: 'shift_lead', kitchen: 'employee' });
    const log = () => JSON.parse(srv.db.prepare("SELECT payload FROM audit_log WHERE action = 'pos_connection' ORDER BY id DESC LIMIT 1").get().payload);
    assert.deepEqual(log().role_map_changes, [{ pos_role: 'kitchen', from: null, to: 'employee' }]);
    assert.deepEqual((await put({ lead: null, chef: 'manager' })).data.role_map, { chef: 'manager', kitchen: 'employee' });
    assert.deepEqual(log().role_map_changes, [{ pos_role: 'lead', from: 'shift_lead', to: null }]);
    assert.deepEqual((await put({})).data.role_map, { chef: 'manager', kitchen: 'employee' });
    for (const falsch of [{ chef: 'boss' }, { chef: '' }, [], 'x']) assert.equal((await put(falsch)).status, 400);
    // zurzeit hat niemand „chef“: Wer damit zurückkommt, wird wieder Leitung
    pos.state.staff = [person('ref-rrrr-0001', 'Ada', 'Beispiel', 'chef', [11]), person('ref-rrrr-0002', 'Bea', 'Beispiel', 'kitchen', [11]), person('ref-rrrr-0003', 'Cem', 'Beispiel', 'kitchen', [11])];
    const alle = pos.state.staff; await sync(admin, { create: 'all' });
    pos.state.staff = alle.slice(1); assert.equal((await sync(admin)).data.locked, 1);
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.deepEqual([pre.pos_roles, pre.role_map.chef], [['kitchen'], 'manager']);
    await put({ kitchen: 'trainer' });
    pos.state.staff = alle; await sync(admin);
    assert.deepEqual(roles(srv.db, uid(srv.db, 'ada.beispiel')), ['1:manager']);
  } finally { await t.close(); }
});

test('Rückkehr ohne Rollen-Zuordnung mit Leitungsrechten in nicht gekoppelter Filiale: Mitarbeiter oder ausdrücklich belassen, automatisch bleibt gesperrt', async () => {
  const t = await setup();
  try {
    const { admin, pos, srv } = t, { db } = srv;
    await admin.req('PUT', '/api/pos/connections/1', { role_map: { chef: 'manager', kitchen: 'employee' } });
    const own = Number(db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('ohne-pos', 'Ohne POS (fiktiv)', 1)").run().lastInsertRowid);
    const alle = [['0001', 'Ada', 'chef'], ['0002', 'Bea', 'chef'], ['0003', 'Cem', 'chef'], ['0004', 'Dan', 'kitchen'], ['0005', 'Eva', 'kitchen'], ['0006', 'Fay', 'kitchen']].map(([n, v, r]) => person(`ref-ssss-${n}`, v, 'Beispiel', r, [11]));
    pos.state.staff = alle; await sync(admin, { create: 'all' });
    const [ada, bea, cem] = ['ada', 'bea', 'cem'].map((n) => uid(db, `${n}.beispiel`));
    for (const id of [ada, bea, cem]) db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(id, own);
    pos.state.staff = alle.slice(2); assert.equal((await sync(admin)).data.locked, 2);
    pos.state.staff = alle.map((s) => (s.role === 'chef' ? { ...s, role: 'unbekannt' } : s));
    const aktiv = (id) => db.prepare('SELECT active FROM users WHERE id = ?').get(id).active;
    // automatisch: weder Rechte zurückgeben noch wegnehmen, einmal am Tag gemeldet
    await srv.posAuto(); await srv.posAuto();
    for (const id of [ada, bea]) { assert.equal(aktiv(id), 0); assert.deepEqual(roles(db, id), ['1:manager', `${own}:manager`]); }
    assert.match(db.prepare('SELECT auto_note FROM pos_connections WHERE company_id = 1').get().auto_note, /2 Personen .*bleiben gesperrt/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'pos' AND ref LIKE '%:waiting:%'").get().n, 1);
    // von Hand: Vorschau nennt die Filiale; ohne Auswahl nur Mitarbeiter, sonst ausdrücklich belassen
    const pre = (await admin.get('/api/pos/connections/1/staff')).data;
    assert.deepEqual(pre.role_changes.filter((d) => d.uncoupled).map((d) => [d.user_id, d.branch_id, d.to_roles]), [[ada, own, ['employee']], [bea, own, ['employee']]]);
    assert.equal((await sync(admin, { keep_uncoupled: [`${bea}:${own}`, `${ada}:${HALLE}`] })).data.unmapped_returns, 2);
    assert.deepEqual([aktiv(ada), aktiv(bea)], [1, 1]);
    assert.deepEqual(roles(db, ada), ['1:employee', `${own}:employee`]);
    assert.deepEqual(roles(db, bea), ['1:employee', `${own}:manager`]);
    assert.deepEqual(roles(db, cem), ['1:manager', `${own}:manager`], 'nie gesperrt: nichts verloren');
    const log = JSON.parse(db.prepare("SELECT payload FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC LIMIT 1").get().payload);
    assert.deepEqual(log.kept_uncoupled, [{ id: bea, branch: own }]);
    assert.ok(log.role_changes.some((r) => r.id === ada && r.branch === own && r.to === 'employee'));
  } finally { await t.close(); }
});
