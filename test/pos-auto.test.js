// Automatischer POS-Abgleich, „Konto beantragen“, Tagesinventur mit POS-Artikeln, Schichtplan in der Aufgabenverteilung. Nachgebautes POS, nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { autoAssign, plannedByPos, shiftCandidates } from '../server/assign.js';
import { berlinDate } from '../server/app.js';
import { dailyStatus } from '../server/daily.js';
import { storeMark } from '../server/pos-data.js';

const KEY = `fha_${'k'.repeat(43)}`, SECRET = 'test-geheimnis-nur-fuer-automatische-tests-0123456789', REF = (c) => `st_${c.repeat(22)}`;
const person = (c, first, last, storeIds = [11], extra = {}) => ({ staffRef: REF(c), firstName: first, lastName: last, role: 'kitchen', storeIds, active: true, ...extra });
const item = (id, name, extra = {}) => ({ itemId: id, name, kind: 'ware', unit: 'g', quantity: 1000, counted: true, stockVersion: 3, minQuantity: 500, onOrder: 0, reorderQuantity: 0, ...extra });
async function setup({ mail = false } = {}) {
  const st = { mode: 'ok', data: { staff: true, shifts: true, stock: true, training: true }, staff: [], shifts: [], stock: [{ storeId: 11, items: [item(501, 'Pommes'), item(502, 'Öl', { unit: 'ml' })] }, { storeId: 22, items: [item(501, 'Pommes'), item(777, 'Nur Leuna')] }], counts: [], calls: [], countStatus: 201 };
  const pos = createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
    const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); }, p = new URL(req.url, 'http://x').pathname.replace('/api/academy/v1', '');
    st.calls.push(p); st.onCall?.(); if (st.mode === 'down') return send(500, {});
    if (p === '/info') return send(200, { version: 1, stores: [{ id: 11, name: 'A' }, { id: 22, name: 'B' }], data: st.data });
    if (p === '/staff') return send(200, { version: 1, staff: st.staff });
    if (p === '/shifts') return send(200, { version: 1, shifts: st.shifts });
    if (p === '/stock') return send(200, { version: 1, stores: st.stock });
    if (p === '/counts') { st.counts.push(JSON.parse(raw)); if (st.onCount) return void st.onCount().then(() => send(201, { id: st.counts.length, status: 'open', replayed: false })); return st.countStatus === 201 ? send(201, { id: st.counts.length, status: 'open', replayed: false }) : send(st.countStatus, {}); }
    if (p === '/training') return send(200, { ok: true, records: JSON.parse(raw).records.length, ignored: 0 });
    send(404, {});
  }); });
  await new Promise((r) => pos.listen(0, '127.0.0.1', r));
  const mails = [], srv = await startServer({ pos: { secret: SECRET, allowLocalHttp: true }, registrationMail: mail ? { origin: 'https://academy.example.invalid', send: async (m) => { mails.push(m); } } : null });
  const admin = await srv.client().as('admin');
  await admin.req('PUT', '/api/pos/connections/1', { base_url: `http://127.0.0.1:${pos.address().port}`, key: KEY, enabled: true });
  await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 11 }); await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 });
  const uid = (n) => srv.db.prepare('SELECT id FROM users WHERE username = ?').get(n)?.id, link = (n, c) => srv.db.prepare('UPDATE users SET pos_company_id = 1, pos_staff_ref = ? WHERE id = ?').run(REF(c), uid(n));
  return { mark: () => storeMark(srv.db, HALLE), st, srv, admin, uid, link, mails, conn: async () => (await admin.get('/api/pos/connections')).data[0], close: async () => { await srv.close(); await new Promise((r) => pos.close(r)); } };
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
    await srv.posAuto(); assert.equal(srv.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'pos'").get().n, 2, 'neue Person einmal am Tag, dazu die Sperre');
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
    for (const [c, p, b] of [[admin, '/api/staff', { branch: HALLE, username: 'neu.person', display_name: 'Neu', role: 'employee' }], [admin, '/api/admin/users', { username: 'neu.person', display_name: 'Neu', password: 'fiktiv-passwort-1', memberships: [{ branch_id: HALLE, role: 'employee' }] }]]) assert.equal((await c.post(p, b)).data.error, 'pos_staff_only');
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
    const send = (lines, x = {}) => e.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(), submit: true, lines, ...x });
    assert.equal((await send([{ item_id: 501, counted: 1 }], { source: undefined })).data.error, 'daily_list_changed'); assert.equal((await send([{ item_id: 501, counted: 1 }], { source: 'academy' })).data.error, 'daily_list_changed');
    assert.equal((await send([{ item_id: 501, counted: 1.5 }, { item_id: 502, counted: 1 }])).status, 400); assert.equal((await send([{ item_id: 501, counted: 1 }])).data.error, 'daily_incomplete');
    st.stock[0].items[0].stockVersion = 4; await srv.posAuto(); // Bestand ändert sich, nachdem die Person die Seite geöffnet hat
    const r = await send([{ item_id: 501, counted: 0, stock_version: 3 }, { item_id: 502, counted: 250, unusable: 10, stock_version: 3 }]); assert.deepEqual([r.status, r.data.pos], [200, 'sent']);
    assert.deepEqual(st.counts[0].lines, [{ itemId: 501, quantity: 0, stockVersion: 3 }, { itemId: 502, quantity: 250, stockVersion: 3 }], 'gesendet wird der gesehene Stand, das POS entscheidet'); assert.equal(st.counts[0].countedBy, REF('A')); assert.match(st.counts[0].externalId, new RegExp(`^ac-${HALLE}-daily-${berlinDate()}-early-[a-z0-9]+$`), 'eindeutig auch nach einer eingespielten Sicherung');
    assert.equal((await send([])).data.error, 'daily_done'); assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM daily_count_lines l JOIN daily_counts c ON c.id = l.count_id WHERE c.id = ?').get(r.data.count_id).n, 0);
    // POS nicht erreichbar: Abgabe gilt, Vorschlag geht später mit demselben Schlüssel hinaus
    st.countStatus = 500; const s2 = await send([{ item_id: 501, counted: 5, stock_version: 4 }, { item_id: 502, counted: 6, stock_version: 3 }], { shift: 'late' }); assert.deepEqual([s2.status, s2.data.pos], [200, 'pending']); st.countStatus = 201; await srv.posAuto(); assert.equal(st.counts.at(-1).externalId, st.counts.at(-2).externalId);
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
test('automatische Sperren: nur einzelne je Tag, jede gemeldet; Unsinn vom POS sperrt niemanden', async () => {
  const t = await setup();
  try {
    const { st, srv } = t, L = 'ABCDEFGHIJKLMNOP'.split('');
    for (const c of L) { const id = Number(srv.db.prepare("INSERT INTO users (username, display_name, pos_company_id, pos_staff_ref) VALUES (?,?,1,?)").run(`p.${c.toLowerCase()}`, c, REF(c)).lastInsertRowid); srv.db.prepare("INSERT INTO memberships VALUES (?,?,'employee')").run(id, HALLE); }
    const aktiv = () => srv.db.prepare('SELECT COUNT(*) n FROM users WHERE pos_staff_ref IS NOT NULL AND active = 1').get().n, alle = () => L.map((c) => person(c, c, 'X'));
    for (const kaputt of [{ active: 'true' }, { active: undefined }, { storeIds: ['11'] }, { storeIds: null }]) { st.staff = alle(); Object.assign(st.staff[0], kaputt); assert.deepEqual((await srv.posAuto())[0].errors, ['staff:pos_response'], JSON.stringify(kaputt)); assert.equal(aktiv(), 16); }
    st.staff = alle().slice(0, 8); assert.deepEqual((await srv.posAuto())[0].errors, ['staff:mass_lock'], 'halbe Belegschaft fehlt'); assert.equal(aktiv(), 16);
    st.staff = alle().slice(0, 15); assert.equal((await srv.posAuto())[0].locked, 1); st.staff = alle().slice(0, 14); assert.equal((await srv.posAuto())[0].locked, 1);
    st.staff = alle().slice(0, 13); assert.deepEqual((await srv.posAuto())[0].errors, ['staff:mass_lock'], 'Grenze gilt über 24 Stunden, nicht je Lauf'); assert.equal(aktiv(), 14);
    assert.equal(srv.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'pos' AND message LIKE '%1 Konto gesperrt%'").get().n, 2, 'jede Sperre gemeldet');
  } finally { await t.close(); }
});
test('Freigabe durch die Zentrale hält; Hochstufung zur Leitung nur von Hand; Rollenwechsel im Protokoll; Abschalten mitten im Abruf', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link, uid } = t, A = uid('demo.mitarbeiter.halle'), B = uid('demo.schichtfuehrer.halle'); link('demo.mitarbeiter.halle', 'A'); link('demo.schichtfuehrer.halle', 'B');
    const akt = (id) => srv.db.prepare('SELECT active a FROM users WHERE id = ?').get(id).a, rollen = (id) => srv.db.prepare('SELECT role FROM memberships WHERE user_id = ? AND branch_id = ? ORDER BY role').all(id, HALLE).map((r) => r.role);
    st.staff = [person('B', 'B', 'B')]; await srv.posAuto(); assert.equal(akt(A), 0); assert.equal((await admin.post(`/api/staff/${A}/active`, { active: true })).status, 200);
    for (let i = 0; i < 2; i++) { const [r] = await srv.posAuto(); assert.deepEqual([akt(A), r.locked, r.exempt], [1, 0, 1]); }
    st.staff = [person('A', 'A', 'A'), person('B', 'B', 'B')]; await srv.posAuto(); st.staff = [person('B', 'B', 'B')]; await srv.posAuto(); assert.equal(akt(A), 0, 'war wieder im POS: danach gilt das POS');
    await admin.req('PUT', '/api/pos/connections/1', { role_map: { store_manager: 'manager', trainerin: 'trainer' } });
    st.staff = [person('B', 'B', 'B', [11], { role: 'store_manager' })]; const vor = rollen(B), [r] = await srv.posAuto(); assert.equal(r.held, 1); assert.deepEqual(rollen(B), vor); assert.match((await t.conn()).auto_note, /Hochstufungen/);
    assert.equal((await admin.post('/api/pos/connections/1/staff/sync', {})).status, 200); assert.deepEqual(rollen(B), ['manager']);
    st.staff = [person('B', 'B', 'B', [11], { role: 'trainerin' })]; await admin.post('/api/pos/connections/1/staff/sync', {}); assert.ok(rollen(B).includes('trainer')); assert.match(srv.db.prepare("SELECT payload p FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC").get().p, /"from":"manager","to":"trainer"/);
    // ohne Rolle anlegen und danach eine Rolle geben ist kein Umweg um „nur im POS anlegen“
    const neu = (await admin.post('/api/admin/users', { username: 'ohne.rolle', display_name: 'Ohne', password: 'fiktiv-passwort-1' })).data.id; assert.equal((await admin.req('PUT', `/api/staff/${neu}/roles`, { branch: HALLE, roles: ['employee'] })).data.error, 'pos_staff_only');
    // während des Abrufs abgeschaltet: Antwort wird verworfen
    st.staff = []; st.stock[0].items[0].name = 'Neuer Name'; const vorher = srv.db.prepare('SELECT COUNT(*) n FROM users WHERE active = 1').get().n; st.onCall = () => srv.db.prepare('UPDATE pos_connections SET enabled = 0').run();
    const syn = await admin.post('/api/pos/connections/1/staff/sync', { confirm_mass_lock: true }); assert.equal(syn.data.error, 'pos_changed'); assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM users WHERE active = 1').get().n, vorher);
    srv.db.prepare('UPDATE pos_connections SET enabled = 1').run(); assert.equal((await admin.post('/api/pos/connections/1/stock/sync', {})).data.error, 'pos_changed'); assert.equal(srv.db.prepare("SELECT 1 FROM pos_stock WHERE name = 'Neuer Name'").get(), undefined);
  } finally { await t.close(); }
});
test('Tagesinventur mit Kassenartikeln: Artikel fällt weg, veralteter Entwurf, neu öffnen, Meldungen, Fleisch-Auswertung', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link } = t, e = await srv.client().as('employee_halle'), m = await srv.client().as('manager_halle'), I = '/api/pos/connections/1/daily-items';
    const D = async (s = 'early') => (await e.get(`/api/daily?branch=${HALLE}&shift=${s}`)).data, post = (lines, x = {}) => e.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(), submit: true, lines, ...x }), meldungen = () => srv.db.prepare("SELECT group_concat(message, '|') t FROM notifications WHERE kind = 'daily_inventory'").get().t || '';
    link('demo.mitarbeiter.halle', 'A'); st.staff = [person('A', 'Demo', 'Koch')]; st.stock[0].items.push(item(503, 'Hähnchen')); await srv.posAuto();
    const kg = srv.db.prepare("SELECT id FROM items WHERE meat = 1 AND unit = 'kg' ORDER BY id").all().map((r) => r.id), opt = (await admin.get(I)).data; assert.ok(opt.find((i) => i.pos_item_id === 503).meat_options.some((o) => o.id === kg[0])); assert.equal(opt.find((i) => i.pos_item_id === 502).meat_options.some((o) => o.id === kg[0]), false, 'ml passt nicht zu kg');
    for (const meat of [{ 502: kg[0] }, { 777: kg[0] }, { 503: 999999 }, { 501: kg[0], 503: kg[0] }, []]) if (!Array.isArray(meat) || meat.length) assert.equal((await admin.req('PUT', I, { items: [501, 502, 503], meat })).status, 400, JSON.stringify(meat));
    assert.equal((await admin.req('PUT', I, { items: [501, 502, 503], meat: { 503: kg[0] } })).status, 200);
    // Entwurf, dann Verkauf (neuer Stand) und ein Artikel verschwindet
    assert.equal((await post([{ item_id: 501, counted: 700, stock_version: 3 }, { item_id: 502, counted: 20, stock_version: 3 }], { submit: false })).status, 200);
    st.stock[0].items = [item(501, 'Pommes', { stockVersion: 9 }), item(503, 'Hähnchen')]; await srv.posAuto();
    const d = await D(); assert.deepEqual(d.items.map((i) => [i.item_id, i.counted, i.recount ?? null, i.meat]).sort(), [[501, null, 700, false], [503, null, null, true]], 'alte Menge wird nicht mit neuem Stand angeboten');
    const r = await post([{ item_id: 501, counted: 650, stock_version: 9 }, { item_id: 503, counted: 4000, marinated: 1500, unusable: 500, stock_version: 3 }]); assert.equal(r.data.pos, 'sent'); assert.deepEqual(st.counts[0].lines.map((l) => [l.itemId, l.stockVersion]), [[501, 9], [503, 3]]);
    assert.match(meldungen(), /Hähnchen \(500 g\)/); const rep = (await m.get(`/api/daily/report?branch=${HALLE}`)).data; const z = rep.meat.lines[0]; assert.deepEqual([z.unit, z.rest, z.marinated, z.unusable], ['kg', 4, 1.5, 0.5]); assert.deepEqual(rep.unusable.map((x) => ({ ...x })), [{ name: 'Hähnchen', unit: 'g', unusable: 500 }]); assert.deepEqual(rep.pos.map((x) => ({ ...x })), [{ shift: 'early', result: 'sent' }]);
    // neu öffnen: nur Leitung der Filiale; neuer Vorschlag mit neuer Nummer
    assert.equal((await e.post('/api/daily/reopen', { branch: HALLE, shift: 'early' })).status, 403); assert.equal((await (await srv.client().as('manager_leuna')).post('/api/daily/reopen', { branch: HALLE, shift: 'early' })).status, 403); assert.equal((await m.post('/api/daily/reopen', { branch: HALLE, shift: 'late' })).status, 409); assert.equal((await m.post('/api/daily/reopen', { branch: HALLE, shift: 'early' })).status, 200);
    assert.match(srv.db.prepare("SELECT payload p FROM audit_log WHERE action = 'daily_reopen'").get().p, /"submitted_by":\d+/); st.countStatus = 409; const r2 = await post([{ item_id: 501, counted: 640, stock_version: 9 }, { item_id: 503, counted: 3900, stock_version: 3 }]); assert.equal(r2.data.pos, 'rejected'); assert.notEqual(st.counts[1].externalId, st.counts[0].externalId); assert.match(meldungen(), /nicht angenommen/);
    // Spätschicht: Wareneingang und Verbrauch in kg gegen die vorige Kassenzählung; nicht verknüpftes Konto wird der Leitung gemeldet
    st.countStatus = 201; srv.db.prepare("UPDATE users SET pos_company_id = NULL, pos_staff_ref = NULL WHERE username = 'demo.mitarbeiter.halle'").run(); await new Promise((x) => setTimeout(x, 5));
    const r3 = await post([{ item_id: 501, counted: 1, stock_version: 9 }, { item_id: 503, counted: 2900, stock_version: 3 }], { shift: 'late' }); assert.equal(r3.data.pos, 'pos_not_linked'); assert.match(meldungen(), /keiner Person zugeordnet/); const l3 = (await m.get(`/api/daily/report?branch=${HALLE}`)).data.meat.lines[0]; assert.deepEqual([l3.start, l3.usage], [3.9, 1]);
  } finally { await t.close(); }
});
test('halber Entwurf der Kassenliste wird nie als vollständig abgegeben, wenn die Kassenliste wegfällt', async () => {
  const t = await setup();
  try {
    const { srv, admin } = t, e = await srv.client().as('employee_halle'); await srv.posAuto(); await admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501, 502] });
    const b = { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(), lines: [{ item_id: 501, counted: 5, stock_version: 3 }] }; assert.equal((await e.post('/api/daily', b)).status, 200); await admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [] });
    assert.equal((await e.get(`/api/daily?branch=${HALLE}&shift=early`)).data.source, 'academy'); assert.equal((await e.post('/api/daily', { ...b, submit: true })).data.error, 'daily_list_changed');
  } finally { await t.close(); }
});
test('Schichtplan löst keine Zuweisung von Hand; Putzdienst in der Nacht bestimmt nicht die Schließung', async () => {
  const t = await setup();
  try {
    const { st, srv, link, uid } = t, { db } = srv, day = berlinDate(), at = (h) => new Date(Date.parse(`${day}T00:00:00Z`) + h * 3600e3).toISOString(), shift = (c, a, b) => ({ staffRef: REF(c), storeId: 11, startsAt: at(a), endsAt: at(b), position: null });
    link('demo.mitarbeiter.halle', 'A'); link('demo.schichtfuehrer.halle', 'B'); const [A, B] = [uid('demo.mitarbeiter.halle'), uid('demo.schichtfuehrer.halle')];
    st.staff = [person('A', 'A', 'A'), person('B', 'B', 'B')]; st.shifts = [shift('B', 9, 20), shift('A', 22, 28)]; await srv.posAuto();
    assert.deepEqual(plannedByPos(db, HALLE, day, 'close'), [B]); assert.deepEqual(plannedByPos(db, HALLE, day, 'open'), [B]);
    const m = await srv.client().as('manager_halle'); await m.get(`/api/shift/tasks?branch=${HALLE}&shift=open`); const o = db.prepare("SELECT o.id FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.branch_id = ? AND o.work_date = ? AND o.shift = 'open' AND o.status = 'open' AND t.role <> 'shift_lead' LIMIT 1").get(HALLE, day).id;
    const wer = () => db.prepare('SELECT assigned_to a FROM task_occurrences WHERE id = ?').get(o).a; db.prepare("UPDATE task_occurrences SET assigned_to = ?, assignment_mode = 'manual' WHERE id = ?").run(A, o);
    autoAssign(db, HALLE, day, 'open'); assert.equal(wer(), A, 'Aushilfe bleibt zugewiesen'); await (await srv.client().as('shift_lead_halle')).post('/api/presence', { branch: HALLE, shift: 'open', status: 'present' }); autoAssign(db, HALLE, day, 'open'); assert.equal(wer(), A, 'auch nach der Selbstmeldung einer anderen Person'); db.prepare("INSERT INTO shift_presence (branch_id, work_date, shift, user_id, status, source, updated_by) VALUES (?,?,'open',?,'absent','manager',?)").run(HALLE, day, A, B); autoAssign(db, HALLE, day, 'open'); assert.notEqual(wer(), A, 'eingetragene Abwesenheit löst');
  } finally { await t.close(); }
});
test('neu geöffnete Zählung: frischer Bestand, pünktlich bleibt pünktlich, alter Vorschlag ersetzt, späterer Ausgang sichtbar', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link } = t, { db } = srv, e = await srv.client().as('employee_halle'), m = await srv.client().as('manager_halle'), b = { branch: HALLE, shift: 'early' };
    await m.req('PUT', '/api/daily/settings', { branch: HALLE, early: '23:59' }); // sonst hängt der Test von der Uhrzeit ab (Frist 17:00)
    link('demo.mitarbeiter.halle', 'A'); st.staff = [person('A', 'Demo', 'Koch')]; await srv.posAuto(); await admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] });
    const ab = (n) => e.post('/api/daily', { ...b, source: 'pos', pos_mark: t.mark(), submit: true, lines: [{ item_id: 501, counted: n, stock_version: st.stock[0].items[0].stockVersion }] }), stand = async () => (await m.get(`/api/daily/report?branch=${HALLE}`)).data.pos[0]?.result;
    await ab(5); db.prepare('UPDATE daily_counts SET on_time = 1').run(); await m.req('PUT', '/api/daily/settings', { branch: HALLE, early: '00:00' });
    st.stock[0].items[0].stockVersion = 8; assert.equal((await m.post('/api/daily/reopen', b)).data.fresh_stock, true); const d = (await e.get(`/api/daily?branch=${HALLE}&shift=early`)).data; assert.deepEqual([d.state, d.items[0].counted, d.items[0].recount, d.items[0].stock_version], ['open', null, 5, 8]);
    st.countStatus = 500; const r = (await ab(6)).data; assert.deepEqual([r.on_time, r.pos, await stand()], [true, 'pending', 'pending']); assert.ok(!(db.prepare("SELECT group_concat(message) t FROM notifications WHERE kind = 'daily_inventory'").get().t || '').includes('verspätet'));
    st.countStatus = 409; await srv.posAuto(); assert.equal(await stand(), 'rejected'); assert.deepEqual(db.prepare('SELECT status, error FROM pos_count_proposals ORDER BY id').all().map((x) => ({ ...x })), [{ status: 'sent', error: 'replaced' }, { status: 'rejected', error: 'pos_conflict' }]);
    st.mode = 'down'; const o = await m.post('/api/daily/reopen', b); assert.deepEqual([o.status, o.data.fresh_stock], [200, false]);
  } finally { await t.close(); }
});
test('Leitung in weiterer Filiale nur von Hand; POS-Sperre nicht über Umweg aufhebbar; ersetzter Vorschlag geht nicht mehr hinaus; Zuweisung endet mit der Rolle', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link, uid } = t, { db } = srv, B = uid('demo.schichtfuehrer.halle'), A = uid('demo.mitarbeiter.halle'), day = berlinDate(), m = await srv.client().as('manager_halle'), e = await srv.client().as('employee_halle'); link('demo.schichtfuehrer.halle', 'B'); link('demo.mitarbeiter.halle', 'A');
    const rolle = (id, br) => db.prepare('SELECT group_concat(role) r FROM memberships WHERE user_id = ? AND branch_id = ?').get(id, br).r; await admin.req('PUT', '/api/pos/connections/1', { role_map: { store_manager: 'manager' } });
    const leiter = (stores) => { st.staff = [person('B', 'B', 'B', stores, { role: 'store_manager' }), person('A', 'A', 'A')]; }; leiter([11]); await admin.post('/api/pos/connections/1/staff/sync', {}); assert.equal(rolle(B, HALLE), 'manager');
    leiter([11, 22]); const [r] = await srv.posAuto(); assert.deepEqual([r.held, rolle(B, HALLE), rolle(B, LEUNA)], [1, 'manager', 'employee']); assert.ok((await admin.get('/api/pos/connections/1/staff')).data.role_changes[0].new_lead); await admin.post('/api/pos/connections/1/staff/sync', {}); assert.equal(rolle(B, LEUNA), 'manager');
    // Vorschlag wird ersetzt, während er noch offen ist oder gerade gesendet wird
    await admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] }); const ab = (n) => e.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(), submit: true, lines: [{ item_id: 501, counted: n, stock_version: 3 }] }), auf = () => m.post('/api/daily/reopen', { branch: HALLE, shift: 'early' });
    st.countStatus = 500; await ab(1); st.countStatus = 201; await auf(); const n = st.counts.length; await srv.posAuto(); assert.equal(st.counts.length, n, 'ersetzter Vorschlag geht nicht mehr hinaus');
    let offen; st.onCount = () => { st.onCount = null; offen = auf(); return offen; }; await ab(2); await offen; assert.deepEqual({ ...db.prepare('SELECT status s, pos_result p FROM daily_counts WHERE shift = \'early\' AND branch_id = ?').get(HALLE) }, { s: 'draft', p: null }); assert.equal(db.prepare('SELECT error e FROM pos_count_proposals ORDER BY id DESC').get().e, 'replaced');
    // POS-Sperre: „Sperren“ und dann „Freigeben“ durch die Filialleitung hilft nicht
    st.staff = st.staff.slice(0, 1); await srv.posAuto(); assert.equal(db.prepare('SELECT active a FROM users WHERE id = ?').get(A).a, 0); await m.post(`/api/staff/${A}/active`, { active: false }); assert.equal((await m.post(`/api/staff/${A}/active`, { active: true })).data.error, 'pos_locked');
    // Zuweisung von Hand endet, wenn die Person nicht mehr zur Filiale gehört
    await m.get(`/api/shift/tasks?branch=${HALLE}&shift=open`); const T = uid('demo.trainer'), o = db.prepare("SELECT id FROM task_occurrences WHERE branch_id = ? AND work_date = ? AND shift = 'open' AND status = 'open' LIMIT 1").get(HALLE, day).id; db.prepare("UPDATE task_occurrences SET assigned_to = ?, assignment_mode = 'manual' WHERE id = ?").run(T, o);
    await m.post('/api/presence', { branch: HALLE, shift: 'open', status: 'present', user_id: B }); autoAssign(db, HALLE, day, 'open'); assert.equal(db.prepare('SELECT assigned_to a FROM task_occurrences WHERE id = ?').get(o).a, T); await m.req('PUT', `/api/staff/${T}/roles`, { branch: HALLE, roles: [] }); autoAssign(db, HALLE, day, 'open'); assert.notEqual(db.prepare('SELECT assigned_to a FROM task_occurrences WHERE id = ?').get(o).a, T);
  } finally { await t.close(); }
});
test('neu öffnen: Anbindung aus holt nichts, zwei gleichzeitig verwerfen keine frische Abgabe, am nächsten Tag gilt „verpasst“', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link } = t, { db } = srv, e = await srv.client().as('employee_halle'), m = await srv.client().as('manager_halle'), b = { branch: HALLE, shift: 'early' }; link('demo.mitarbeiter.halle', 'A'); st.staff = [person('A', 'Demo', 'Koch')]; await srv.posAuto(); await admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] });
    const ab = (n) => e.post('/api/daily', { ...b, source: 'pos', pos_mark: t.mark(), submit: true, lines: [{ item_id: 501, counted: n, stock_version: st.stock[0].items[0].stockVersion }] }), auf = () => m.post('/api/daily/reopen', b);
    link('demo.leitung.halle', 'L'); assert.equal((await m.post('/api/pos/counts', { pos_mark: t.mark(), branch_id: HALLE, client_key: 'normal-123', lines: [{ pos_item_id: 501, quantity: 1, stock_version: 3 }] })).status, 200);
    assert.equal((await m.post('/api/pos/counts', { pos_mark: t.mark(), branch_id: HALLE, client_key: `daily-${berlinDate()}-early-x`, lines: [{ pos_item_id: 501, quantity: 1 }] })).status, 400);
    await ab(1); let spaet; st.onCall = () => { st.onCall = null; db.prepare("UPDATE daily_counts SET submitted_at = '2000-01-01T00:00:00.000Z'").run(); }; spaet = await auf(); assert.equal(spaet.data.error, 'daily_changed'); assert.equal(db.prepare('SELECT status s FROM daily_counts').get().s, 'submitted');
    db.prepare('UPDATE daily_counts SET on_time = 1').run(); await admin.req('PUT', '/api/pos/connections/1', { enabled: false }); st.calls = []; const r = await auf(); assert.deepEqual([r.status, r.data.fresh_stock, st.calls], [200, false, []]);
    assert.equal(dailyStatus(db, HALLE, berlinDate(), new Date(Date.now() + 2 * 86_400_000)).early.state, 'missed');
  } finally { await t.close(); }
});
test('automatischer Lauf fasst Rollen in Filialen ohne POS-Zuordnung nie an', async () => {
  const t = await setup();
  try {
    const { st, srv, link, uid } = t, { db } = srv, A = uid('demo.mitarbeiter.halle'); link('demo.mitarbeiter.halle', 'A');
    const own = Number(db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('ohne-pos', 'Ohne POS (fiktiv)', 1)").run().lastInsertRowid); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'shift_lead')").run(A, own);
    st.staff = [person('A', 'A', 'A')]; assert.deepEqual((await srv.posAuto())[0].errors, []); assert.equal(db.prepare('SELECT role r FROM memberships WHERE user_id = ? AND branch_id = ?').get(A, own)?.r, 'shift_lead');
  } finally { await t.close(); }
});
test('Rollenverlust durch das POS: einzeln mit Meldung, viele auf einmal nie automatisch; Zuordnen steht mit Rollen im Protokoll', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link, uid } = t, { db } = srv, A = uid('demo.schichtfuehrer.halle'), L = 'KLMNOP'.split(''); link('demo.schichtfuehrer.halle', 'A');
    for (const c of L) { const id = Number(db.prepare("INSERT INTO users (username, display_name, pos_company_id, pos_staff_ref) VALUES (?,?,1,?)").run(`q.${c.toLowerCase()}`, c, REF(c)).lastInsertRowid); for (const b of [HALLE, LEUNA]) db.prepare("INSERT INTO memberships VALUES (?,?,'employee')").run(id, b); }
    const inLeuna = () => db.prepare("SELECT COUNT(*) n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = ? AND u.username LIKE 'q.%'").get(LEUNA).n, rest = person('A', 'A', 'A'), leute = (ohne) => [rest, ...L.map((c, i) => person(c, c, 'X', i < ohne ? [11] : [11, 22]))];
    st.staff = leute(6); const viele = (await srv.posAuto())[0]; assert.deepEqual([viele.errors, viele.keptRoles, viele.roles], [[], 6, 0]); assert.equal(inLeuna(), 6, 'Filiale fehlt im POS: niemand verliert etwas');
    st.staff = leute(1); assert.equal((await srv.posAuto())[0].roles, 1); assert.equal(inLeuna(), 5); assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'pos' AND message LIKE '%Rollen verloren%'").get().n, 1);
    st.staff = leute(3).slice(0, -1); const r3 = (await srv.posAuto())[0]; assert.deepEqual([r3.keptRoles, r3.locked], [2, 1], 'Rollen zählen über 24 Stunden; wer ausgeschieden ist, wird trotzdem gesperrt'); assert.equal(inLeuna(), 5); assert.equal(db.prepare("SELECT active a FROM users WHERE username = 'q.p'").get().a, 0); assert.match((await t.conn()).auto_note, /Rollen bleiben/);
    await admin.req('PUT', '/api/pos/connections/1', { role_map: { store_manager: 'manager' } }); db.prepare('UPDATE users SET pos_company_id = NULL, pos_staff_ref = NULL WHERE id = ?').run(A);
    st.staff = [person('A', 'A', 'A', [11], { role: 'store_manager' }), ...leute(1).slice(1)]; const r = await admin.post('/api/pos/connections/1/staff/sync', { links: [{ staff_ref: REF('A'), user_id: A }], confirm_link_loss: true }); assert.equal(r.data.linked, 1);
    const log = JSON.parse(db.prepare("SELECT payload p FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC").get().p).role_changes.find((x) => x.id === A); assert.deepEqual([log.branch, log.to_roles, log.from_roles.includes('shift_lead')], [HALLE, ['manager'], true]);
  } finally { await t.close(); }
});
test('gesperrtes Konto gleichen Namens: Antrag nur mit Bestätigung, vorhandenes aktives Konto bleibt zuordenbar', async () => {
  const t = await setup({ mail: true });
  try {
    const { st, srv, admin, mails } = t, { db } = srv, app = srv.client(), neu = (n, aktiv) => { const id = Number(db.prepare('INSERT INTO users (username, display_name, active) VALUES (?,?,?)').run(n, 'Ada Beispiel', aktiv).lastInsertRowid); db.prepare("INSERT INTO memberships VALUES (?,?,'employee')").run(id, HALLE); return id; };
    const alt = neu('ada.alt', 0); st.staff = [person('A', 'Ada', 'Beispiel')];
    await app.post('/api/registration', { name: 'Ada B.', email: 'ada@example.invalid', lang: 'de' }); await app.post('/api/registration/verify', { token: mails[0].body.match(/verify-registration\/([\w-]+)/)[1] });
    assert.deepEqual((await admin.get(`/api/admin/registrations/pos-staff?branch=${HALLE}`)).data.people.map((p) => [p.name, p.locked]), [['Ada Beispiel', true]]);
    const id = (await admin.get('/api/admin/registrations')).data[0].id, ok = (b) => admin.post(`/api/admin/registrations/${id}/approve`, { branch: HALLE, staff_ref: REF('A'), ...b });
    for (const b of [{}, { confirm_locked: 'true' }]) assert.equal((await ok(b)).data.error, 'pos_locked_match'); assert.equal((await ok({ confirm_locked: true })).status, 200);
    assert.equal(db.prepare('SELECT active a FROM users WHERE id = ?').get(alt).a, 0); assert.match(db.prepare("SELECT payload p FROM audit_log WHERE action = 'registration_approved'").get().p, new RegExp(`"despite_locked_id":${alt}`));
    // neben dem gesperrten gibt es schon das richtige, aktive Konto: zuordnen statt drittes Konto
    const aktiv = neu('ada.neu', 1); st.staff.push(person('B', 'Ada', 'Beispiel')); const n = db.prepare('SELECT COUNT(*) n FROM users').get().n, S = '/api/pos/connections/1/staff/sync';
    const r = await admin.post(S, { links: [{ staff_ref: REF('B'), user_id: aktiv }], create_anyway: [REF('B')] }); assert.deepEqual([r.data.linked, r.data.created, r.data.fresh, r.data.locked_matches], [1, 0, 0, []]); assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, n);
    assert.equal((await admin.post(S, { links: [{ staff_ref: REF('B'), user_id: alt }] })).status, 400, 'gesperrtes Konto nie direkt zuordnen');
  } finally { await t.close(); }
});
test('Rückkehr aus der POS-Sperre: alte Leitungsrechte kommen nie zurück, auch wenn Rollenverluste zurückgehalten werden', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link, uid } = t, { db } = srv, M = uid('demo.leitung.halle'), L = 'KLMN'.split(''); link('demo.leitung.halle', 'A'); await admin.req('PUT', '/api/pos/connections/1', { role_map: { kitchen: 'employee' } });
    for (const c of L) { const id = Number(db.prepare("INSERT INTO users (username, display_name, pos_company_id, pos_staff_ref) VALUES (?,?,1,?)").run(`q.${c.toLowerCase()}`, c, REF(c)).lastInsertRowid); db.prepare("INSERT INTO memberships VALUES (?,?,'employee')").run(id, HALLE); }
    const team = () => L.map((c) => person(c, c, 'X', [11], { role: 'kitchen' })); st.staff = team(); await srv.posAuto(); assert.equal(db.prepare('SELECT active a FROM users WHERE id = ?').get(M).a, 0);
    for (const c of L) db.prepare("INSERT INTO memberships VALUES ((SELECT id FROM users WHERE pos_staff_ref = ?),?,'trainer')").run(REF(c), HALLE); // örtlich vergeben: überschreitet die Grenze
    st.staff = [person('A', 'M', 'M', [11], { role: 'kitchen' }), ...team()]; const [r] = await srv.posAuto(); assert.equal(r.keptRoles, 4);
    assert.deepEqual(db.prepare('SELECT role FROM memberships WHERE user_id = ?').all(M).map((x) => x.role), ['employee']); assert.equal(db.prepare('SELECT active a FROM users WHERE id = ?').get(M).a, 1);
    const p = JSON.parse(db.prepare("SELECT payload p FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC").get().p); assert.equal(p.held_role_ids.length, 4); assert.deepEqual(p.role_changes.map((x) => x.id), [M]);
  } finally { await t.close(); }
});
test('Rückkehr aus der POS-Sperre mit unbekannter POS-Rolle: Leitung kommt als Mitarbeiter zurück, Schichtleitung bleibt; Rückkehrer verbrauchen die Rollengrenze nicht', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link, uid } = t, { db } = srv, M = uid('demo.leitung.halle'), S = uid('demo.schichtfuehrer.halle'), E = uid('demo.mitarbeiter.halle'); link('demo.leitung.halle', 'A'); link('demo.schichtfuehrer.halle', 'B'); link('demo.mitarbeiter.halle', 'C');
    const rollen = (id) => db.prepare('SELECT role FROM memberships WHERE user_id = ? AND branch_id = ? ORDER BY role').all(id, HALLE).map((x) => x.role), vorher = rollen(S), alle = [person('A', 'M', 'M', [11], { role: 'neue_rolle' }), person('B', 'S', 'S', [11], { role: 'neue_rolle' }), person('C', 'E', 'E', [11])];
    st.staff = alle.slice(2); assert.equal((await srv.posAuto())[0].locked, 2); st.staff = alle;
    assert.deepEqual((await admin.get('/api/pos/connections/1/staff')).data.role_changes.map((x) => [x.user_id, x.to_roles]), [[M, ['employee']]], 'Vorschau zeigt es');
    assert.equal((await srv.posAuto())[0].roles, 1); assert.deepEqual([rollen(M), rollen(S)], [['employee'], vorher]); assert.deepEqual(db.prepare('SELECT id FROM users WHERE active = 1 AND id IN (?,?)').all(M, S).length, 2);
    assert.equal(JSON.parse(db.prepare("SELECT payload p FROM audit_log WHERE action = 'pos_staff_sync' ORDER BY id DESC").get().p).role_loss, 0); assert.ok(E);
  } finally { await t.close(); }
});
test('doppelte Mitarbeiter-Kennung vom POS: ganz ablehnen, nichts ändern – automatisch, von Hand, Vorschau und Antrag', async () => {
  const t = await setup();
  try {
    const { st, srv, admin, link } = t, { db } = srv; link('demo.mitarbeiter.halle', 'A'); link('demo.schichtfuehrer.halle', 'B'); const B = person('B', 'B', 'B'), aktiv = person('A', 'A', 'A'), weg = { ...person('A', 'A', 'A'), active: false }, bild = () => JSON.stringify([db.prepare('SELECT * FROM users').all(), db.prepare('SELECT * FROM memberships').all()]), vor = bild();
    for (const doppelt of [[aktiv, weg], [weg, aktiv], [aktiv, person('A', 'A', 'A', [22])], [aktiv, { ...aktiv }]]) {
      st.staff = [B, ...doppelt]; assert.deepEqual((await srv.posAuto())[0].errors, ['staff:pos_response']);
      for (const r of [await admin.get('/api/pos/connections/1/staff'), await admin.post('/api/pos/connections/1/staff/sync', { create: 'all', confirm_link_loss: true }), await admin.get(`/api/admin/registrations/pos-staff?branch=${HALLE}`)]) { assert.equal(r.status, 502); assert.match(r.data.message, /doppelt/); }
      assert.equal(bild(), vor);
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'pos' AND message LIKE '%gestoppt%doppelt%'").get().n, 1, 'Betreiber erfährt den Grund, einmal am Tag'); assert.match((await t.conn()).auto_note, /doppelt/);
    st.staff = [B, aktiv]; assert.deepEqual((await srv.posAuto())[0].errors, [], 'Gegenprobe: ohne Dopplung läuft es');
  } finally { await t.close(); }
});
test('seit über 24 Stunden kein Mitarbeiter-Abgleich: Betreiber erfährt es einmal am Tag, vorher nicht', async () => {
  const t = await setup();
  try {
    const { st, srv, link } = t, { db } = srv, n = () => db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'pos' AND message LIKE '%24 Stunden%'").get().n; link('demo.mitarbeiter.halle', 'A'); st.staff = [person('A', 'A', 'A')]; await srv.posAuto();
    st.mode = 'down'; await srv.posAuto(); assert.equal(n(), 0); db.prepare("UPDATE pos_connections SET last_sync_at = ?").run(new Date(Date.now() - 25 * 3600e3).toISOString()); await srv.posAuto(); await srv.posAuto(); assert.equal(n(), 1); st.mode = 'ok'; db.prepare('DELETE FROM notifications').run(); st.data.staff = false; assert.deepEqual((await srv.posAuto())[0].errors, []); assert.equal(n(), 1, 'auch wenn Mitarbeiterdaten im POS ausgeschaltet sind'); db.prepare('DELETE FROM notifications').run(); st.data.staff = true; await srv.posAuto(); assert.equal(n(), 0);
  } finally { await t.close(); }
});
