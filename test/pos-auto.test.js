// Automatischer POS-Abgleich, „Konto beantragen“, Tagesinventur mit POS-Artikeln, Schichtplan in der Aufgabenverteilung. Nachgebautes POS, nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { plannedByPos, shiftCandidates } from '../server/assign.js';
import { berlinDate } from '../server/app.js';

const KEY = `fha_${'k'.repeat(43)}`, SECRET = 'test-geheimnis-nur-fuer-automatische-tests-0123456789', REF = (c) => `st_${c.repeat(22)}`;
const person = (c, first, last, storeIds = [11], extra = {}) => ({ staffRef: REF(c), firstName: first, lastName: last, role: 'kitchen', storeIds, active: true, ...extra });
const item = (id, name, extra = {}) => ({ itemId: id, name, kind: 'ware', unit: 'g', quantity: 1000, counted: true, stockVersion: 3, minQuantity: 500, onOrder: 0, reorderQuantity: 0, ...extra });
async function setup({ mail = false } = {}) {
  const st = { mode: 'ok', data: { staff: true, shifts: true, stock: true, training: true }, staff: [], shifts: [], stock: [{ storeId: 11, items: [item(501, 'Pommes'), item(502, 'Öl', { unit: 'ml' })] }, { storeId: 22, items: [item(501, 'Pommes'), item(777, 'Nur Leuna')] }], counts: [], calls: [], countStatus: 201 };
  const pos = createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
    const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); }, p = new URL(req.url, 'http://x').pathname.replace('/api/academy/v1', '');
    st.calls.push(p); if (st.mode === 'down') return send(500, {});
    if (p === '/info') return send(200, { version: 1, stores: [{ id: 11, name: 'A' }, { id: 22, name: 'B' }], data: st.data });
    if (p === '/staff') return send(200, { version: 1, staff: st.staff });
    if (p === '/shifts') return send(200, { version: 1, shifts: st.shifts });
    if (p === '/stock') return send(200, { version: 1, stores: st.stock });
    if (p === '/counts') { st.counts.push(JSON.parse(raw)); return st.countStatus === 201 ? send(201, { id: st.counts.length, status: 'open', replayed: false }) : send(st.countStatus, {}); }
    if (p === '/training') return send(200, { ok: true, records: JSON.parse(raw).records.length, ignored: 0 });
    send(404, {});
  }); });
  await new Promise((r) => pos.listen(0, '127.0.0.1', r));
  const mails = [], srv = await startServer({ pos: { secret: SECRET, allowLocalHttp: true }, registrationMail: mail ? { origin: 'https://academy.example.invalid', send: async (m) => { mails.push(m); } } : null });
  const admin = await srv.client().as('admin');
  await admin.req('PUT', '/api/pos/connections/1', { base_url: `http://127.0.0.1:${pos.address().port}`, key: KEY, enabled: true });
  await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 11 }); await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 });
  const uid = (n) => srv.db.prepare('SELECT id FROM users WHERE username = ?').get(n)?.id, link = (n, c) => srv.db.prepare('UPDATE users SET pos_company_id = 1, pos_staff_ref = ? WHERE id = ?').run(REF(c), uid(n));
  return { st, srv, admin, uid, link, mails, conn: async () => (await admin.get('/api/pos/connections')).data[0], close: async () => { await srv.close(); await new Promise((r) => pos.close(r)); } };
}

test('automatischer Abgleich: aktualisiert, sperrt und holt Daten; neue Personen und Massensperre nur gemeldet', async () => {
  const t = await setup();
  try {
    const { st, srv, link, uid, conn } = t; link('demo.mitarbeiter.halle', 'A'); link('demo.schichtfuehrer.halle', 'B'); link('demo.trainer', 'D');
    st.staff = [person('A', 'Neuer', 'Name'), person('B', 'Schicht', 'Führung'), person('C', 'Ganz', 'Neu')];
    const users = srv.db.prepare('SELECT COUNT(*) n FROM users').get().n, [r] = await srv.posAuto();
    assert.deepEqual([r.errors, r.fresh, r.done], [[], 1, ['info', 'staff', 'shifts', 'counts', 'stock', 'training']]);
    assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM users').get().n, users, 'legt nie selbst Konten an');
    assert.equal(srv.db.prepare('SELECT display_name d FROM users WHERE id = ?').get(uid('demo.mitarbeiter.halle')).d, 'Neuer Name'); assert.equal(srv.db.prepare('SELECT active a FROM users WHERE id = ?').get(uid('demo.trainer')).a, 0);
    assert.match((await conn()).auto_note, /1 neue Mitarbeiter/); assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM pos_stock').get().n, 4);
    await srv.posAuto(); assert.equal(srv.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'pos'").get().n, 1, 'eine Meldung am Tag');
    st.staff = []; const [m] = await srv.posAuto(); assert.deepEqual(m.errors, ['staff:mass_lock']); assert.match((await conn()).auto_note, /angehalten/); assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM users WHERE pos_staff_ref IS NOT NULL AND active = 1').get().n, 2);
  } finally { await t.close(); }
});
test('automatischer Abgleich: POS weg, Datenart aus, abgeschaltet, gleichzeitiger Lauf', async () => {
  const t = await setup();
  try {
    const { st, srv, admin } = t; await srv.posAuto(); st.mode = 'down'; const [r] = await srv.posAuto(); assert.deepEqual(r.errors, ['info:pos_error']); assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM pos_stock').get().n, 4, 'letzte Kopie bleibt'); assert.equal((await admin.get('/api/me')).status, 200);
    st.mode = 'ok'; st.data = { staff: false, shifts: false, stock: false, training: false }; st.calls = []; await srv.posAuto(); assert.deepEqual(st.calls, ['/info']);
    st.calls = []; const both = await Promise.all([srv.posAuto(), srv.posAuto()]); assert.deepEqual(both.map((x) => x.length).sort(), [0, 1]); assert.deepEqual(st.calls, ['/info']);
    const c = (await admin.get('/api/pos/connections')).data[0]; await admin.req('PUT', '/api/pos/connections/1', { base_url: c.base_url, auto_sync: false }); st.calls = []; assert.deepEqual(await srv.posAuto(), []); assert.deepEqual(st.calls, []);
    assert.equal((await admin.req('PUT', '/api/pos/connections/1', { auto_sync: 'ja' })).status, 400);
  } finally { await t.close(); }
});
test('neue Mitarbeiter nur im POS: Anlegen gesperrt, Antrag wird einer Person im POS zugeordnet', async () => {
  const t = await setup({ mail: true });
  try {
    const { st, srv, admin, mails } = t, app = srv.client(); st.staff = [person('A', 'Ada', 'Beispiel', [11, 22])];
    for (const [c, p, b] of [[admin, '/api/staff', { branch: HALLE, username: 'neu.person', display_name: 'Neu', role: 'employee' }], [admin, '/api/admin/users', { username: 'neu.person', display_name: 'Neu', password: 'fiktiv-passwort-1', memberships: [{ branch_id: HALLE, role: 'employee' }] }]]) assert.equal((await c.post(p, b)).data.error, 'pos_leads');
    assert.equal(srv.db.prepare("SELECT 1 FROM users WHERE username = 'neu.person'").get(), undefined);
    await app.post('/api/registration', { name: 'Ada B.', email: 'ada@example.invalid', lang: 'ar' }); await app.post('/api/registration/verify', { token: mails[0].body.match(/verify-registration\/([\w-]+)/)[1] });
    const id = (await admin.get('/api/admin/registrations')).data[0].id, ok = (b) => admin.post(`/api/admin/registrations/${id}/approve`, { branch: HALLE, ...b });
    const list = (await admin.get(`/api/admin/registrations/pos-staff?branch=${HALLE}`)).data; assert.deepEqual([list.pos, list.people.map((p) => p.name)], [true, ['Ada Beispiel']]);
    assert.equal((await (await srv.client().as('manager_halle')).get(`/api/admin/registrations/pos-staff?branch=${HALLE}`)).status, 403);
    assert.equal((await ok({ employee_no: '4711', role: 'manager' })).data.error, 'pos_staff_needed'); assert.equal((await ok({ staff_ref: REF('Z') })).data.error, 'pos_staff_gone');
    assert.equal((await ok({ staff_ref: REF('A'), role: 'manager' })).status, 200);
    const u = srv.db.prepare('SELECT * FROM users WHERE pos_staff_ref = ?').get(REF('A')); assert.deepEqual([u.username, u.display_name, u.lang, u.password_hash], ['ada.beispiel', 'Ada Beispiel', 'ar', null]);
    assert.deepEqual(srv.db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ? ORDER BY 1').all(u.id).map((m) => ({ ...m })), [{ branch_id: HALLE, role: 'employee' }, { branch_id: LEUNA, role: 'employee' }], 'Rolle und Filialen kommen aus dem POS, nicht aus der Anfrage');
    assert.equal((await ok({ staff_ref: REF('A') })).status, 409); assert.equal((await admin.post('/api/pos/connections/1/staff/sync', { create: 'all' })).data.created, 0);
    await admin.req('PUT', '/api/pos/connections/1', { enabled: false }); assert.equal((await admin.post('/api/staff', { branch: HALLE, username: 'ohne.pos', display_name: 'Ohne', role: 'employee' })).status, 200);
  } finally { await t.close(); }
});
test('Tagesinventur mit Artikeln der Kasse: Auswahl der Zentrale, Vorschlag ans POS, keine Vermischung', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link } = t, e = await srv.client().as('employee_halle'), l = await srv.client().as('manager_leuna'), D = (s = 'early', b = HALLE) => `/api/daily?branch=${b}&shift=${s}`, I = '/api/pos/connections/1/daily-items';
    link('demo.mitarbeiter.halle', 'A'); st.staff = [person('A', 'Demo', 'Koch')]; await srv.posAuto();
    assert.equal((await e.get(D())).data.source, 'academy', 'ohne Auswahl bleibt die Liste der Academy');
    assert.equal((await e.get(I)).status, 403); assert.equal((await admin.req('PUT', I, { items: [999] })).status, 400); assert.equal((await admin.req('PUT', I, { items: [501, 501] })).status, 400); assert.equal((await admin.req('PUT', I, { items: [501, 502] })).status, 200);
    const d = (await e.get(D())).data; assert.deepEqual([d.source, d.items.map((i) => i.item_id).sort()], ['pos', [501, 502]]); assert.deepEqual((await l.get(D('early', LEUNA))).data.items.map((i) => i.item_id), [501], 'nur Artikel, die es in der Filiale gibt');
    const send = (lines, x = {}) => e.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', submit: true, lines, ...x });
    assert.equal((await send([{ item_id: 501, counted: 1 }], { source: undefined })).data.error, 'daily_list_changed'); assert.equal((await send([{ item_id: 501, counted: 1 }], { source: 'academy' })).data.error, 'daily_list_changed');
    assert.equal((await send([{ item_id: 501, counted: 1.5 }, { item_id: 502, counted: 1 }])).status, 400); assert.equal((await send([{ item_id: 501, counted: 1 }])).data.error, 'daily_incomplete');
    st.stock[0].items[0].stockVersion = 4; await srv.posAuto(); // Bestand ändert sich, nachdem die Person die Seite geöffnet hat
    const r = await send([{ item_id: 501, counted: 0, stock_version: 3 }, { item_id: 502, counted: 250, unusable: 10, stock_version: 3 }]); assert.deepEqual([r.status, r.data.pos], [200, 'sent']);
    assert.deepEqual(st.counts[0].lines, [{ itemId: 501, quantity: 0, stockVersion: 3 }, { itemId: 502, quantity: 250, stockVersion: 3 }], 'gesendet wird der gesehene Stand, das POS entscheidet'); assert.equal(st.counts[0].countedBy, REF('A')); assert.match(st.counts[0].externalId, new RegExp(`^ac-${HALLE}-daily-${berlinDate()}-early-[a-z0-9]+$`), 'eindeutig auch nach einer eingespielten Sicherung');
    assert.equal((await send([])).data.error, 'daily_done'); assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM daily_count_lines l JOIN daily_counts c ON c.id = l.count_id WHERE c.id = ?').get(r.data.count_id).n, 0);
    // POS nicht erreichbar: Abgabe gilt, Vorschlag geht später mit demselben Schlüssel hinaus
    st.countStatus = 500; const s2 = await send([{ item_id: 501, counted: 5 }, { item_id: 502, counted: 6 }], { shift: 'late' }); assert.deepEqual([s2.status, s2.data.pos], [200, 'pending']); st.countStatus = 201; await srv.posAuto(); assert.equal(st.counts.at(-1).externalId, st.counts.at(-2).externalId);
    assert.ok((await admin.get(`/api/pos/counts?branch=${HALLE}`)).data.every((c) => c.status === 'sent'));
    await admin.req('PUT', '/api/pos/connections/1', { enabled: false }); assert.deepEqual((await e.get(D('late'))).data.items.map((i) => i.counted).sort(), [5, 6], 'abgegebene Zählung bleibt lesbar');
  } finally { await t.close(); }
});
test('Aufgabenverteilung nutzt den Schichtplan; Abwesenheit geht vor; andere Filiale und Gesellschaft zählen nicht', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link, uid } = t, day = berlinDate(), at = (h) => new Date(Date.parse(`${day}T00:00:00Z`) + h * 3600e3).toISOString(), shift = (c, a, b, storeId = 11) => ({ staffRef: REF(c), storeId, startsAt: at(a), endsAt: at(b), position: null });
    link('demo.mitarbeiter.halle', 'A'); link('demo.schichtfuehrer.halle', 'B'); link('demo.mitarbeiter.leuna', 'C'); const [A, B] = [uid('demo.mitarbeiter.halle'), uid('demo.schichtfuehrer.halle')];
    st.staff = [person('A', 'A', 'A'), person('B', 'B', 'B'), person('C', 'C', 'C', [22])]; st.shifts = [shift('A', 8, 14), shift('B', 13, 21), shift('C', 8, 21, 22)]; await srv.posAuto();
    assert.deepEqual(plannedByPos(srv.db, HALLE, day, 'open'), [A]); assert.deepEqual(plannedByPos(srv.db, HALLE, day, 'run').sort(), [A, B].sort()); assert.deepEqual(plannedByPos(srv.db, HALLE, day, 'close'), [B]);
    const l = await srv.client().as('manager_halle'); await l.post('/api/presence', { branch: HALLE, shift: 'open', user_id: A, status: 'absent' }); assert.ok(!shiftCandidates(srv.db, HALLE, day, 'open').includes(A));
    await admin.req('PUT', '/api/pos/connections/1', { enabled: false }); assert.deepEqual(plannedByPos(srv.db, HALLE, day, 'run'), []);
  } finally { await t.close(); }
});
test('unerwartete Eingaben bei der Anmeldung: Ablehnung statt Serverfehler', async () => {
  const s = await startServer();
  try { assert.equal((await s.client().post('/api/login', { username: { a: 1 }, password: [] })).status, 400); for (const persona of ['__proto__', 'constructor', { a: 1 }]) assert.equal((await s.client().post('/api/demo/session', { persona })).status, 400); } finally { await s.close(); }
});
