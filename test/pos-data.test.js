// POS-Anbindung Schritt 4–7: Vertragstest gegen ein nachgebautes POS, das genau die gemeinsamen Beispiele liefert
// (test/fixtures/pos-vertrag-academy-v1.json – byte-gleich im POS-Repository, dort prüft der Integrationstest die echten Antworten dagegen).
// Dazu Negativtests: falscher Schlüssel, fremde Filiale, fremde Gesellschaft, abweichende Antwort. Nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { createSession } from '../server/auth.js';
import { parseShifts, parseStock, countPayload, trainingPayload, areaName, storeMark } from '../server/pos-data.js';

const RAW = readFileSync(new URL('./fixtures/pos-vertrag-academy-v1.json', import.meta.url));
const FX = JSON.parse(RAW);
// Dieselbe Prüfsumme steht im POS-Test: ändert eine Seite die Beispiele allein, wird der Test dort oder hier rot.
const FIXTURE_SHA256 = 'f25fc07f72bad809fdbb27d502e7f073d5405351e1bdf377b8cc7ea4eea55cfe';
const SECRET = 'test-geheimnis-nur-fuer-automatische-tests-0123456789';
const KEY = FX.auth.exampleKey;
const [A, B, GONE] = FX.staff.staff.map((s) => s.staffRef);

// Die Beispiele tragen feste Tage (Dezember 2026). Schichten werden nach 8 Tagen gelöscht, deshalb laufen sie hier um ganze Tage verschoben ab heute; Datei und Prüfsumme bleiben gleich.
const TAGE = Math.floor(Date.now() / 86_400_000) - Math.floor(Date.parse(FX.shifts.shifts[0].startsAt) / 86_400_000);
const heute = (iso) => new Date(Date.parse(iso) + TAGE * 86_400_000).toISOString().replace('.000Z', iso.endsWith('.000Z') ? '.000Z' : 'Z');
const SHIFTS = { ...FX.shifts, shifts: FX.shifts.shifts.map((x) => ({ ...x, startsAt: heute(x.startsAt), endsAt: heute(x.endsAt) })) };

/** Passt ein Wert zur Form des Beispiels? Gleiche Feldnamen, gleiche Typen; bei Listen muss jedes Element zu einem Beispiel-Element passen. */
const fits = (a, e) => a === null || e === null ? a === e
  : Array.isArray(e) ? Array.isArray(a) && a.every((x) => e.some((y) => fits(x, y)))
  : typeof e === 'object' ? typeof a === 'object' && !Array.isArray(a) && JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(e).sort()) && Object.keys(e).every((k) => fits(a[k], e[k]))
  : typeof a === typeof e;

async function fakePos() {
  const state = { key: KEY, mode: 'ok', calls: [], stock: FX.stock, shifts: SHIFTS, staff: FX.staff, unknownRefs: new Set() };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null, url = new URL(req.url, 'http://x');
      state.calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, body });
      const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (req.headers.authorization !== `Bearer ${state.key}`) return send(FX.status.wrongKey, FX.error);
      if (state.mode === 'off') return send(FX.status.switchOff, FX.error);
      if (state.mode === 'down') return send(500, FX.error);
      const p = url.pathname.replace('/api/academy/v1', '');
      if (p === '/info') return state.onInfo ? void state.onInfo(send) : send(200, FX.info);
      if (p === '/staff') return send(200, state.staff);
      if (p === '/shifts') return send(200, state.shifts);
      if (p === '/stock') return send(200, state.stock);
      if (p === '/counts' && req.method === 'POST') {
        if (state.onCount) return void state.onCount(send, res);
        if (state.mode === 'conflict') return send(FX.status.externalIdReused, FX.error);
        if (body.storeId !== 11) return send(FX.status.foreignStore, FX.error);
        const replayed = state.calls.filter((c) => c.path.endsWith('/counts') && c.body?.externalId === body.externalId && c !== state.calls.at(-1) && c.accepted).length > 0;
        state.calls.at(-1).accepted = true;
        return send(replayed ? FX.status.countReplayed : FX.status.countCreated, FX.countResponse[replayed ? 1 : 0]);
      }
      if (p === '/training' && req.method === 'POST') {
        if (body.records.some((r) => state.unknownRefs.has(r.staffRef))) return send(FX.status.unknownStaffRef, FX.error);
        return send(200, { ...FX.trainingResponse, records: body.records.length });
      }
      return send(404, FX.error);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
async function setup() {
  const pos = await fakePos();
  const srv = await startServer({ pos: { secret: SECRET, allowLocalHttp: true } });
  const admin = await srv.client().as('admin');
  assert.equal((await admin.req('PUT', '/api/pos/connections/1', { base_url: pos.url, key: KEY, enabled: true })).status, 200);
  assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 11 })).status, 200);
  assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 })).status, 200);
  const link = (username, ref) => srv.db.prepare('UPDATE users SET pos_company_id = 1, pos_staff_ref = ? WHERE username = ?').run(ref, username);
  link('demo.schichtfuehrer.halle', A); link('demo.leitung.halle', B);
  const uid = (username) => srv.db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;
  return { mark: (b) => storeMark(srv.db, b), pos, srv, admin, uid, lead: await srv.client().as('shift_lead_halle'), manager: await srv.client().as('manager_halle'), leuna: await srv.client().as('manager_leuna'),
    employee: await srv.client().as('employee_halle'), close: async () => { await srv.close(); await pos.close(); } };
}
const dump = (db) => JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => db.prepare(`SELECT * FROM "${t.name}"`).all()));

test('Vertrag: gemeinsame Beispiele sind unverändert und passen zu den Prüfern der Academy', () => {
  assert.equal(createHash('sha256').update(RAW).digest('hex'), FIXTURE_SHA256, 'Beispiele geändert: im POS-Repository dieselbe Datei und Prüfsumme nachziehen');
  assert.match(KEY, new RegExp(FX.auth.keyPattern));
  assert.equal(parseShifts(FX.shifts).length, 2);
  assert.equal(parseStock(FX.stock)[0].items.length, 2);
  // Anfragen: genau die Felder des Vertrags (kein Feld mehr, keins weniger)
  assert.deepEqual(countPayload(FX.countRequest), FX.countRequest);
  assert.deepEqual(trainingPayload(FX.trainingRequest.records), FX.trainingRequest);
  for (const bad of [{ ...FX.shifts, version: 2 }, { ...FX.shifts, shifts: [{ ...FX.shifts.shifts[0], staffRef: '900001' }] }, { ...FX.shifts, shifts: [{ ...FX.shifts.shifts[0], startsAt: '09:00' }] }])
    assert.throws(() => parseShifts(bad));
  for (const bad of [{ ...FX.stock, stores: [{ storeId: 11, items: [{ ...FX.stock.stores[0].items[0], quantity: '12000' }] }] }, { version: 1, stores: [{ storeId: 11 }] }])
    assert.throws(() => parseStock(bad));
  assert.equal(areaName('Hygiene & HACCP: Grundlagen!'), 'Hygiene & HACCP Grundlagen');
  assert.equal(areaName('x@example.invalid'), 'x example.invalid');
  assert.equal(areaName('€€€'), null);
});

test('Schichtplan: Lesekopie nur für verknüpfte Personen und zugeordnete Filialen; Zeitraum nach Vertrag; Sicht nur für die Leitung der Filiale', async () => {
  const t = await setup();
  try {
    const r = await t.admin.post('/api/pos/connections/1/shifts/sync');
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.shifts, r.data.skipped], [2, 0]);
    const q = t.pos.state.calls.at(-1);
    assert.deepEqual([q.path, q.auth], ['/api/academy/v1/shifts', `Bearer ${KEY}`]);
    assert.equal(Math.round((Date.parse(q.query.to) - Date.parse(q.query.from)) / 86_400_000) + 1, 35, 'höchstens 35 Tage (Vertrag)');
    assert.ok(Date.parse(q.query.from) >= Date.now() - 9 * 86_400_000, 'höchstens 7 Tage zurück (Vertrag)');
    const rows = t.srv.db.prepare('SELECT * FROM pos_shifts ORDER BY starts_at').all();
    assert.deepEqual(rows.map((x) => [x.branch_id, x.user_id, x.position]), [[HALLE, t.uid('demo.schichtfuehrer.halle'), 'Fritteuse'], [LEUNA, t.uid('demo.leitung.halle'), null]]);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['branch_id', 'company_id', 'ends_at', 'fetched_at', 'id', 'position', 'starts_at', 'user_id'], 'keine Ist-Zeiten, Pausen oder Notizen');
    const day = SHIFTS.shifts[0].startsAt.slice(0, 10);
    const seen = await t.manager.get(`/api/pos/shifts?branch=${HALLE}&date=${day}`);
    assert.deepEqual([seen.status, seen.data.shifts.length, seen.data.shifts[0].position], [200, 1, 'Fritteuse']);
    assert.equal((await t.employee.get(`/api/pos/shifts?branch=${HALLE}&date=${day}`)).status, 403, 'Mitarbeiter sehen den Plan anderer nicht');
    assert.equal((await t.leuna.get(`/api/pos/shifts?branch=${HALLE}&date=${day}`)).status, 403, 'fremde Filiale');
    assert.equal((await t.manager.post('/api/pos/connections/1/shifts/sync')).status, 403, 'Abgleich nur Betreiber');
    // Person nicht (mehr) verknüpft oder Filiale nicht zugeordnet: wird nicht übernommen; alte Kopie wird ersetzt
    t.srv.db.prepare("UPDATE users SET pos_staff_ref = NULL, pos_company_id = NULL WHERE username = 'demo.leitung.halle'").run();
    assert.deepEqual((await t.admin.post('/api/pos/connections/1/shifts/sync')).data.skipped, 1);
    assert.equal(t.srv.db.prepare('SELECT COUNT(*) AS n FROM pos_shifts').get().n, 1);
    // Abweichende Antwort: nichts übernehmen, alte Kopie bleibt
    t.pos.state.shifts = { ...FX.shifts, shifts: [{ ...FX.shifts.shifts[0], breakMinutes: 30, endsAt: 'kaputt' }] };
    const broken = await t.admin.post('/api/pos/connections/1/shifts/sync');
    assert.deepEqual([broken.status, broken.data.error], [502, 'pos_response']);
    assert.equal(t.srv.db.prepare('SELECT COUNT(*) AS n FROM pos_shifts').get().n, 1);
    t.pos.state.shifts = { ...FX.shifts, version: 2 };
    assert.equal((await t.admin.post('/api/pos/connections/1/shifts/sync')).status, 502, 'unbekannte Fassung');
  } finally { await t.close(); }
});

test('Lagerbestand: Lesekopie je Filiale ohne Preise; falscher Schlüssel und fremde Filiale/Gesellschaft bleiben draußen', async () => {
  const t = await setup();
  try {
    assert.deepEqual((await t.admin.post('/api/pos/connections/1/stock/sync')).data, { branches: 2, items: 2 });
    const s = await t.manager.get(`/api/pos/stock?branch=${HALLE}`);
    assert.equal(s.status, 200);
    assert.deepEqual(s.data.items.map((i) => [i.pos_item_id, i.quantity, i.below_min]), [[502, 0, true], [501, 12000, false]]);
    assert.ok(!/price|cost|cents|supplier|sku/i.test(JSON.stringify(s.data)), 'keine Preise, Lieferanten, Artikelnummern');
    assert.equal((await t.leuna.get(`/api/pos/stock?branch=${HALLE}`)).status, 403, 'fremde Filiale');
    assert.equal((await t.employee.get(`/api/pos/stock?branch=${HALLE}`)).status, 403);
    assert.equal((await t.leuna.get(`/api/pos/stock?branch=${LEUNA}`)).data.items.length, 0, 'Leuna sieht nur den eigenen (leeren) Bestand');
    assert.equal((await t.lead.post(`/api/pos/stock/refresh?branch=${HALLE}`)).status, 200, 'Leitung holt frisch');
    assert.equal((await t.lead.post(`/api/pos/stock/refresh?branch=${LEUNA}`)).status, 403, 'nicht für eine fremde Filiale');
    // Fremde Gesellschaft: Filiale gehört einer anderen Gesellschaft ohne Verbindung → kein Abruf mit dem Schlüssel der ersten
    const other = Number(t.srv.db.prepare("INSERT INTO companies (name) VALUES ('Zweite Demo UG (fiktiv)')").run().lastInsertRowid);
    const before = t.pos.state.calls.length;
    assert.equal((await t.admin.post(`/api/pos/connections/${other}/stock/sync`)).status, 409, 'Gesellschaft ohne eigene Verbindung');
    assert.equal(t.pos.state.calls.length, before, 'kein Abruf beim POS');
    // Falscher Schlüssel (im POS gesperrt): 502 pos_key, Kopie bleibt, Schlüssel steht nirgends
    t.pos.state.key = 'fha_' + 'x'.repeat(43);
    const denied = await t.admin.post('/api/pos/connections/1/stock/sync');
    assert.equal(denied.status, 502);
    assert.ok(!JSON.stringify(denied.data).includes(KEY));
    assert.equal(t.srv.db.prepare('SELECT COUNT(*) AS n FROM pos_stock').get().n, 2);
    assert.ok(!dump(t.srv.db).includes(KEY), 'Schlüssel nie im Klartext in Datenbank oder Protokoll');
    t.pos.state.key = KEY; t.pos.state.mode = 'off';
    assert.equal((await t.admin.post('/api/pos/connections/1/stock/sync')).status, 502, 'Datenart im POS ausgeschaltet');
  } finally { await t.close(); }
});

test('Zählung: geht als Vorschlag mit genau den Vertragsfeldern ans POS; Wiederholung ohne Dublette; Ablehnungen bleiben sichtbar', async () => {
  const t = await setup();
  try {
    await t.admin.post('/api/pos/connections/1/stock/sync');
    const lines = [{ pos_item_id: 501, quantity: 11500, stock_version: 3 }, { pos_item_id: 502, quantity: 0, stock_version: 0 }];
    const ok = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines });
    assert.deepEqual([ok.status, ok.data.status, ok.data.pos_id, ok.data.lines], [200, 'sent', FX.countResponse[0].id, 2]);
    const sent = t.pos.state.calls.at(-1).body;
    assert.ok(fits(sent, FX.countRequest), 'Feldnamen und Typen wie im Vertrag');
    assert.deepEqual([sent.storeId, sent.countedBy, sent.lines], [11, A, FX.countRequest.lines], 'POS-Filiale, eigene Kennung, Bestandsversion aus dem Abruf');
    assert.match(sent.externalId, /^[A-Za-z0-9_-]{8,80}$/);
    assert.ok(Math.abs(Date.parse(sent.countedAt) - Date.now()) < 60_000);
    // Negativ: Rechte, fremde Filiale, nicht verknüpft, unbekannter Artikel, leere Menge
    assert.equal((await t.employee.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines })).status, 403);
    assert.equal((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(LEUNA), branch_id: LEUNA, lines })).status, 403, 'fremde Filiale');
    assert.equal((await t.leuna.post('/api/pos/counts', { pos_mark: t.mark(LEUNA), branch_id: LEUNA, lines })).status, 409, 'Konto nicht mit dem POS verknüpft');
    assert.equal((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines: [{ pos_item_id: 999, quantity: 1 }] })).status, 400);
    assert.equal((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines: [{ pos_item_id: 501 }] })).status, 400, 'leer ist nicht 0');
    assert.equal((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines: [lines[0], lines[0]] })).status, 400);
    // POS nicht erreichbar/Fehler: bleibt offen; erneut senden nutzt dieselbe externalId und denselben Inhalt
    t.pos.state.mode = 'down';
    const open = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines });
    assert.deepEqual([open.data.status, open.data.error], ['pending', 'pos_error']);
    const first = t.pos.state.calls.at(-1).body;
    t.pos.state.mode = 'ok';
    const again = await t.manager.post(`/api/pos/counts/${open.data.id}/retry`);
    assert.deepEqual([again.status, again.data.status], [200, 'sent']);
    assert.deepEqual(t.pos.state.calls.at(-1).body, first, 'Wiederholung byte-gleich (POS erkennt sie an der externalId)');
    assert.equal((await t.manager.post(`/api/pos/counts/${open.data.id}/retry`)).status, 409, 'schon gesendet');
    assert.equal((await t.leuna.post(`/api/pos/counts/${open.data.id}/retry`)).status, 403, 'fremde Filiale');
    // 409 vom POS (Bestand geändert): abgelehnt, kein stilles Wiederholen
    t.pos.state.mode = 'conflict';
    assert.deepEqual((({ status, error }) => [status, error])((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines })).data), ['rejected', 'pos_conflict']);
    // Falscher Schlüssel: bleibt offen, Schlüssel steht in keiner Antwort
    t.pos.state.mode = 'ok'; t.pos.state.key = 'fha_' + 'y'.repeat(43);
    const denied = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines });
    assert.deepEqual([denied.data.status, denied.data.error], ['pending', 'pos_key']);
    assert.ok(!JSON.stringify(denied.data).includes(KEY));
    const list = await t.manager.get(`/api/pos/counts?branch=${HALLE}`);
    assert.deepEqual(list.data.map((c) => c.status).sort(), ['pending', 'rejected', 'sent', 'sent']);
    assert.equal((await t.leuna.get(`/api/pos/counts?branch=${HALLE}`)).status, 403);
  } finally { await t.close(); }
});

test('Schulungsstand: nur im POS aktive, verknüpfte Personen; genau die Vertragsfelder; unbekannte Kennung hält den Rest nicht auf', async () => {
  const t = await setup();
  try {
    const db = t.srv.db, course = db.prepare('SELECT id, version FROM courses WHERE active = 1 ORDER BY id LIMIT 1').get();
    const pass = (username) => db.prepare("INSERT INTO exam_attempts (user_id, course_id, course_version, branch_id, lang, score, total, passed, answers) VALUES (?,?,?,?,'de',10,10,1,'[]')").run(t.uid(username), course.id, course.version, HALLE);
    db.prepare('DELETE FROM exam_attempts').run();
    pass('demo.schichtfuehrer.halle'); pass('demo.leitung.halle'); pass('demo.mitarbeiter.halle'); // letzte Person ist nicht verknüpft
    db.prepare("UPDATE users SET pos_company_id = 1, pos_staff_ref = ? WHERE username = 'demo.trainer'").run(GONE); pass('demo.trainer'); // im POS nicht mehr aktiv
    const r = await t.admin.post('/api/pos/connections/1/training/push');
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.sent, r.data.unknown, r.data.calls], [2, 0, 1]);
    const body = t.pos.state.calls.at(-1).body;
    assert.ok(fits(body, FX.trainingRequest), 'Feldnamen und Typen wie im Vertrag');
    assert.deepEqual(body.records.map((x) => x.staffRef).sort(), [A, B], 'nicht verknüpfte und im POS inaktive Personen fehlen');
    assert.ok(body.records.every((x) => x.date <= new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()) && x.areas.length <= 20 && x.areas.every((a) => a.length <= 40)));
    assert.ok(!/score|total|percent|note|name|mail/i.test(JSON.stringify(body)), 'keine Punktzahlen, Namen oder Freitexte');
    assert.equal((await t.manager.post('/api/pos/connections/1/training/push')).status, 403, 'nur Betreiber');
    // Eine Kennung gilt im POS nicht mehr (404 für den ganzen Stapel): halbieren, die andere Person kommt trotzdem an
    t.pos.state.unknownRefs.add(B);
    assert.deepEqual((({ sent, unknown, calls }) => [sent, unknown, calls])((await t.admin.post('/api/pos/connections/1/training/push')).data), [1, 1, 3]);
    const audit = db.prepare("SELECT payload FROM audit_log WHERE action = 'pos_training_push' ORDER BY id DESC LIMIT 1").get().payload;
    assert.ok(!audit.includes('st_') && !audit.includes('demo'), 'Protokoll nur mit Zahlen');
    // Falscher Schlüssel: nichts gesendet
    t.pos.state.key = 'fha_' + 'z'.repeat(43);
    assert.equal((await t.admin.post('/api/pos/connections/1/training/push')).status, 502);
    // Fremde Gesellschaft: Franchisenehmer-Admin einer anderen Gesellschaft darf weder abgleichen noch den Bestand sehen
    const id = Number(db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('franchise.fiktiv','Franchisenehmer (fiktiv)','x')").run().lastInsertRowid);
    const fr = t.srv.client(); fr.cookie = 'fh_session=' + createSession(db, id);
    for (const p of ['/api/pos/connections/1/training/push', '/api/pos/connections/1/shifts/sync', '/api/pos/connections/1/stock/sync']) assert.equal((await fr.post(p)).status, 403);
    assert.equal((await fr.get(`/api/pos/stock?branch=${HALLE}`)).status, 403);
  } finally { await t.close(); }
});

test('Gesellschaftswechsel, abgeschaltete Anbindung, gesperrte Person: Lesekopien verschwinden sofort; Vorschläge bleiben bei der alten Gesellschaft', async () => {
  const t = await setup();
  try {
    const db = t.srv.db, n = (table, where = '1=1', ...a) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...a).n;
    await t.admin.post('/api/pos/connections/1/shifts/sync'); await t.admin.post('/api/pos/connections/1/stock/sync');
    const line = [{ pos_item_id: 501, quantity: 5, stock_version: 3 }];
    const made = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, client_key: 'doppelklick-0001', lines: line });
    // Doppelklick: gleicher Schlüssel vom Browser → derselbe Vorschlag, kein zweiter Aufruf beim POS
    const calls = t.pos.state.calls.length;
    const twice = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, client_key: 'doppelklick-0001', lines: line });
    assert.deepEqual([twice.data.id, n('pos_count_proposals'), t.pos.state.calls.length], [made.data.id, 1, calls]);
    assert.equal((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, client_key: 'x y', lines: line })).status, 400);
    // Gesperrte Person: ihre Schichten verschwinden sofort
    assert.equal(n('pos_shifts'), 2);
    db.prepare("UPDATE users SET active = 0 WHERE username = 'demo.schichtfuehrer.halle'").run();
    assert.equal(n('pos_shifts'), 1);
    db.prepare("UPDATE users SET active = 1 WHERE username = 'demo.schichtfuehrer.halle'").run();
    await t.admin.post('/api/pos/connections/1/shifts/sync');
    assert.deepEqual([n('pos_shifts', 'branch_id = ?', HALLE), n('pos_stock', 'branch_id = ?', HALLE)], [1, 2]);
    // Filiale Halle wechselt die Gesellschaft (direkt in der Datenbank – der Trigger gilt für jeden Weg)
    const other = Number(db.prepare("INSERT INTO companies (name) VALUES ('Zweite Demo UG (fiktiv)')").run().lastInsertRowid);
    db.prepare('DELETE FROM memberships WHERE branch_id = ?').run(HALLE); // niemand hat danach Rollen in zwei Gesellschaften
    db.prepare('UPDATE branches SET company_id = ?, pos_store_id = NULL WHERE id = ?').run(other, HALLE);
    assert.deepEqual([n('pos_shifts', 'branch_id = ?', HALLE), n('pos_stock', 'branch_id = ?', HALLE)], [0, 0], 'Kopien der alten Gesellschaft sind weg');
    // Selbst wenn eine Kopie liegen bliebe: der Betreiber/Admin der neuen Gesellschaft bekommt nichts von der alten
    const at = new Date().toISOString();
    db.prepare('INSERT INTO pos_shifts (company_id, branch_id, user_id, starts_at, ends_at, fetched_at) VALUES (1, ?, ?, ?, ?, ?)').run(HALLE, t.uid('demo.schichtfuehrer.halle'), at, at, at);
    assert.deepEqual((await t.admin.get(`/api/pos/shifts?branch=${HALLE}`)).data.shifts, []);
    assert.deepEqual((await t.admin.get(`/api/pos/stock?branch=${HALLE}`)).data.items, []);
    assert.deepEqual((await t.admin.get(`/api/pos/counts?branch=${HALLE}`)).data, [], 'Zählvorschläge der alten Gesellschaft sind für die neue nicht sichtbar');
    assert.equal(n('pos_count_proposals'), 1, 'bleiben als Nachweis der alten Gesellschaft bis zur Frist');
    // Neue POS-Zuordnung der Filiale Leuna: Bestand der alten Zuordnung weg
    const stock = (item, when) => db.prepare("INSERT INTO pos_stock (branch_id, pos_item_id, name, unit, quantity, counted, stock_version, fetched_at) VALUES (?,?,'Demo (fiktiv)','g',1,1,0,?)").run(LEUNA, item, when);
    stock(1, at);
    db.prepare('UPDATE branches SET pos_store_id = NULL WHERE id = ?').run(LEUNA);
    assert.equal(n('pos_stock', 'branch_id = ?', LEUNA), 0);
    // Abgeschaltete Anbindung: Kopien der Gesellschaft weg
    stock(1, at);
    assert.equal((await t.admin.req('PUT', '/api/pos/connections/1', { enabled: false })).status, 200);
    assert.equal(n('pos_stock', 'branch_id = ?', LEUNA), 0);
    // Feste Frist: alte Kopien verschwinden beim nächsten Lesen
    stock(2, '2026-01-01T00:00:00.000Z');
    await t.leuna.get(`/api/pos/stock?branch=${LEUNA}`);
    assert.equal(n('pos_stock', 'branch_id = ?', LEUNA), 0);
  } finally { await t.close(); }
});

test('Gesellschaftswechsel: Route lehnt mit Unterlagen ab, Datenbank räumt auf – Kopien weg, neue Gesellschaft sieht nichts von der alten', async () => {
  const t = await setup();
  try {
    const db = t.srv.db, n = (table, where = '1=1', ...a) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...a).n;
    await t.admin.post('/api/pos/connections/1/shifts/sync'); await t.admin.post('/api/pos/connections/1/stock/sync');
    const made = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines: [{ pos_item_id: 501, quantity: 5, stock_version: 3 }] });
    assert.equal(made.data.status, 'sent');
    assert.deepEqual([n('pos_shifts', 'branch_id = ?', HALLE), n('pos_stock', 'branch_id = ?', HALLE)], [1, 2]);
    const other = Number(db.prepare("INSERT INTO companies (name) VALUES ('Zweite Demo UG (fiktiv)')").run().lastInsertRowid);
    // Die Route verweigert den Wechsel, solange ein Konto danach Rollen in zwei Gesellschaften hätte – dann bleibt alles, wie es ist
    const blocked = await t.admin.req('PUT', `/api/branches/${HALLE}/company`, { company_id: other });
    if (blocked.status === 409) assert.deepEqual([n('pos_shifts', 'branch_id = ?', HALLE), n('pos_stock', 'branch_id = ?', HALLE)], [1, 2]);
    // Konten mit Rollen auch in anderen Filialen aus Halle herausnehmen (wie es die Meldung der Route verlangt), dann wechseln
    db.prepare('DELETE FROM memberships WHERE branch_id = ? AND user_id IN (SELECT user_id FROM memberships WHERE branch_id <> ?)').run(HALLE, HALLE);
    db.prepare('DELETE FROM company_admins WHERE user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)').run(HALLE);
    assert.equal(n('pos_shifts', 'branch_id = ?', HALLE) + n('pos_stock', 'branch_id = ?', HALLE) > 0, true, 'vor dem Wechsel liegen Kopien');
    const moved = await t.admin.req('PUT', `/api/branches/${HALLE}/company`, { company_id: other });
    assert.deepEqual([moved.status, moved.data.error], [409, 'branch_in_use'], 'Filiale mit Unterlagen wechselt nicht');
    assert.deepEqual([n('pos_shifts', 'branch_id = ?', HALLE), n('pos_stock', 'branch_id = ?', HALLE)], [1, 2], 'abgelehnt heißt: alles bleibt');
    // Zweite Sicherung in der Datenbank: Selbst ein Wechsel an der Route vorbei lässt keine POS-Kopien zurück
    db.prepare('UPDATE branches SET company_id = ?, pos_store_id = NULL WHERE id = ?').run(other, HALLE);
    assert.deepEqual([db.prepare('SELECT company_id, pos_store_id FROM branches WHERE id = ?').get(HALLE).company_id, db.prepare('SELECT pos_store_id FROM branches WHERE id = ?').get(HALLE).pos_store_id], [other, null]);
    assert.deepEqual([n('pos_shifts', 'branch_id = ?', HALLE), n('pos_stock', 'branch_id = ?', HALLE)], [0, 0], 'Kopien der alten Gesellschaft sind weg');
    // Betreiber und Leitung der Filiale (jetzt neue Gesellschaft) bekommen nichts von der alten
    assert.equal((await t.lead.get(`/api/pos/stock?branch=${HALLE}`)).status, 401, 'mit dem Wechsel enden die Anmeldungen'); await t.lead.as('shift_lead_halle');
    for (const c of [t.admin, t.lead]) {
      const sh = await c.get(`/api/pos/shifts?branch=${HALLE}&date=${FX.shifts.shifts[0].startsAt.slice(0, 10)}`), st = await c.get(`/api/pos/stock?branch=${HALLE}`), co = await c.get(`/api/pos/counts?branch=${HALLE}`);
      if (sh.status === 200) assert.deepEqual(sh.data.shifts, []);
      if (st.status === 200) assert.deepEqual(st.data.items, []);
      if (co.status === 200) assert.deepEqual(co.data, []);
      assert.ok([200, 403].includes(sh.status) && [200, 403].includes(st.status) && [200, 403].includes(co.status));
    }
    assert.deepEqual((await t.admin.get(`/api/pos/counts?branch=${HALLE}`)).data, []);
    assert.equal((await t.lead.post(`/api/pos/counts/${made.data.id}/retry`)).status >= 400, true);
    assert.equal((await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines: [{ pos_item_id: 501, quantity: 5, stock_version: 3 }] })).status, 409, 'ohne POS-Zuordnung der neuen Gesellschaft geht nichts ans POS der alten');
    // Leuna (alte Gesellschaft) ist unberührt
    assert.equal(db.prepare('SELECT company_id FROM branches WHERE id = ?').get(LEUNA).company_id, 1);
  } finally { await t.close(); }
});

// --- ChatGPT-Prüfung Runde 2 zu PR #57 ---------------------------------------------------------
/** Halle zählt, Leuna gibt POS-Filiale 22 frei; beide POS-Filialen haben denselben Artikel mit derselben Bestandsversion (schwerster Fall). */
async function umkopplung() {
  const t = await setup(), { db } = t.srv, artikel = FX.stock.stores[0].items.slice(0, 1);
  t.pos.state.stock = { ...FX.stock, stores: [{ storeId: 11, items: artikel }, { storeId: 22, items: artikel }] };
  t.pos.state.staff = { ...FX.staff, staff: FX.staff.staff.map((s) => ({ ...s, storeIds: [11, 22] })) }; // sonst sperrt der Abgleich die Konten beim Umkoppeln
  await t.admin.post('/api/pos/connections/1/stock/sync');
  const kopple = async (branch, store) => { const r = await t.admin.req('PUT', `/api/branches/${branch}/pos-store`, { pos_store_id: store }); assert.equal(r.status, 200, JSON.stringify(r.data)); };
  await kopple(LEUNA, null);
  const lines = [{ pos_item_id: 501, quantity: 77, stock_version: 3 }];
  return { ...t, db, kopple, zaehle: () => t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines }), an: () => t.pos.state.calls.filter((c) => c.path.endsWith('/counts')).map((c) => c.body.storeId),
    zeile: (id) => ({ ...db.prepare('SELECT status, error, pos_id FROM pos_count_proposals WHERE id = ?').get(id) }), meldungen: () => db.prepare("SELECT message FROM notifications WHERE branch_id = ? AND audience = 'manager' AND kind = 'daily_inventory' ORDER BY id").all(HALLE).map((n) => n.message) };
}

test('POS-Filiale umgekoppelt: wartender Vorschlag geht nie mehr an die alte, auch nicht von Hand; unklare Übertragung bleibt sichtbar; neu gezählt geht an die neue', async () => {
  const t = await umkopplung();
  try {
    t.pos.state.mode = 'down'; const offen = (await t.zaehle()).data; assert.equal(offen.status, 'pending'); t.pos.state.mode = 'ok';
    // noch nie gesendet (Absturz zwischen Speichern und Senden)
    const nie = Number(t.db.prepare("INSERT INTO pos_count_proposals (branch_id, company_id, external_id, payload, created_by, created_at) SELECT branch_id, company_id, 'ac-1-nie-gesendet', replace(payload, external_id, 'ac-1-nie-gesendet'), created_by, created_at FROM pos_count_proposals WHERE id = ?").run(offen.id).lastInsertRowid);
    const vorher = t.an().length; await t.kopple(HALLE, 22);
    assert.deepEqual([t.zeile(offen.id), t.zeile(nie)], [{ status: 'rejected', error: 'store_changed_unknown', pos_id: null }, { status: 'rejected', error: 'store_changed', pos_id: null }], 'beim Umkoppeln sofort gestoppt');
    assert.equal((await t.zaehle()).status, 400, 'ohne Bestand der neuen POS-Filiale ist keine Zählung möglich');
    await t.srv.posAuto(); await t.srv.posAuto(); assert.equal(t.an().length, vorher, 'automatische Wiederholung sendet nichts');
    for (const id of [offen.id, nie]) assert.deepEqual((({ status, data }) => [status, data.error])(await t.manager.post(`/api/pos/counts/${id}/retry`)), [409, 'pos_store_changed'], 'auch nicht von Hand');
    assert.equal(t.an().length, vorher);
    const m = t.meldungen(); assert.equal(m.length, 2, 'Leitung je Vorschlag einmal informiert'); assert.ok(m.every((x) => /neu zählen/.test(x))); assert.equal(m.filter((x) => /bisherigen POS-Filiale prüfen/.test(x)).length, 1);
    assert.deepEqual((await t.manager.get(`/api/pos/counts?branch=${HALLE}`)).data.map((c) => c.error).sort(), ['store_changed', 'store_changed_unknown'], 'in der Liste sichtbar');
    // neu zählen: der Abgleich hat den Bestand der neuen POS-Filiale geholt, jetzt geht es dorthin
    assert.equal((await t.zaehle()).status, 200); assert.equal(t.an().at(-1), 22);
    // Zurückkoppeln belebt nichts wieder; dieselbe Zuordnung noch einmal speichern stoppt nichts
    const n = t.an().length; await t.kopple(HALLE, 11); await t.srv.posAuto(); assert.equal(t.an().length, n); t.pos.state.mode = 'down'; const o2 = (await t.zaehle()).data; t.pos.state.mode = 'ok'; await t.kopple(HALLE, 11); assert.equal(t.zeile(o2.id).status, 'pending');
    await t.kopple(HALLE, null); assert.deepEqual(t.zeile(o2.id), { status: 'rejected', error: 'store_changed_unknown', pos_id: null }, 'auch reines Abkoppeln stoppt');
    assert.equal(t.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'pos_count_stopped'").get().n, 3);
  } finally { await t.close(); }
});

test('Umkopplung am normalen Weg vorbei: Zuordnung wird vor jedem Versand geprüft, automatisch und von Hand', async () => {
  const t = await umkopplung();
  try {
    t.pos.state.mode = 'down'; const a = (await t.zaehle()).data.id, b = (await t.zaehle()).data.id; t.pos.state.mode = 'ok'; const n = t.an().length;
    t.db.prepare('UPDATE branches SET pos_store_id = 22 WHERE id = ?').run(HALLE);
    assert.equal((await t.manager.post(`/api/pos/counts/${a}/retry`)).data.error, 'pos_store_changed'); await t.srv.posAuto();
    assert.equal(t.an().length, n); assert.deepEqual([t.zeile(a).error, t.zeile(b).error], ['store_changed_unknown', 'store_changed_unknown']); assert.equal(t.meldungen().length, 2);
  } finally { await t.close(); }
});

test('Umkopplung, während ein Vorschlag gerade gesendet wird: angekommen oder unklar steht dabei, die Leitung erfährt beides', async () => {
  const t = await umkopplung();
  try {
    t.pos.state.onCount = async (send) => { t.pos.state.onCount = null; await t.kopple(HALLE, 22); send(201, { id: 9001, status: 'open', replayed: false }); };
    const an = (await t.zaehle()).data; assert.deepEqual([an.status, an.error, an.pos_id], ['sent', 'store_changed', 9001]); assert.match(t.meldungen().at(-1), /bisherigen POS-Filiale angekommen.*ablehnen/);
    await t.kopple(HALLE, 11); await t.lead.post(`/api/pos/stock/refresh?branch=${HALLE}`);
    t.pos.state.onCount = async (_send, res) => { t.pos.state.onCount = null; await t.kopple(HALLE, 22); res.destroy(); };
    const weg = (await t.zaehle()).data; assert.deepEqual([weg.status, weg.error, weg.pos_id], ['rejected', 'store_changed_unknown', null]);
  } finally { await t.close(); }
});

test('Verbindung auf eine andere POS-Adresse umgestellt: wartende Vorschläge der Gesellschaft gehen nicht dorthin', async () => {
  const t = await umkopplung(), neu = await fakePos();
  try {
    t.pos.state.mode = 'down'; const id = (await t.zaehle()).data.id;
    assert.equal((await t.admin.req('PUT', '/api/pos/connections/1', { enabled: true })).status, 200); assert.equal(t.zeile(id).status, 'pending', 'gleiche Adresse: bleibt offen');
    assert.equal((await t.admin.req('PUT', '/api/pos/connections/1', { base_url: neu.url, key: KEY, enabled: true })).status, 200);
    await t.srv.posAuto(); assert.equal(neu.state.calls.filter((c) => c.path.endsWith('/counts')).length, 0); assert.equal(t.zeile(id).error, 'store_changed_unknown');
  } finally { await t.close(); await neu.close(); }
});

test('Tagesinventur nach Umkopplung: alte Mengen gelten als neu zu zählen, auch wenn die Bestandsversion zufällig gleich ist', async () => {
  const t = await umkopplung();
  try {
    await t.admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] }); const D = `/api/daily?branch=${HALLE}&shift=early`;
    t.pos.state.mode = 'down'; const r = await t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(HALLE), submit: true, lines: [{ item_id: 501, counted: 77, stock_version: 3 }] }); assert.equal(r.data.pos, 'pending'); t.pos.state.mode = 'ok';
    await t.kopple(HALLE, 22); const rep = async () => (await t.manager.get(`/api/daily/report?branch=${HALLE}`)).data.pos[0].result; assert.equal(await rep(), 'store_changed');
    assert.deepEqual((({ status, data }) => [status, data.fresh_stock])(await t.manager.post('/api/daily/reopen', { branch: HALLE, shift: 'early' })), [200, true]);
    const i = (await t.lead.get(D)).data.items[0]; assert.deepEqual([i.counted, i.recount, i.stock_version], [null, 77, 3]);
    assert.equal((await t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(HALLE), submit: true, lines: [{ item_id: 501, counted: 80, stock_version: 3 }] })).data.pos !== 'pending', true); assert.equal(t.an().at(-1), 22);
  } finally { await t.close(); }
});

test('Bestandsversion ist Pflicht: fehlt sie oder ist sie ungültig, wird nichts gespeichert oder gesendet, sondern neu laden verlangt', async () => {
  const t = await setup();
  try {
    await t.admin.post('/api/pos/connections/1/stock/sync'); const { db } = t.srv, leer = () => ['pos_count_proposals', 'daily_count_pos_lines', 'daily_counts'].map((x) => db.prepare(`SELECT COUNT(*) n FROM ${x}`).get().n), start = leer();
    assert.deepEqual((await t.lead.get(`/api/pos/stock?branch=${HALLE}`)).data.items.map((i) => [i.pos_item_id, i.stock_version]), [[502, 0], [501, 3]], 'die Leitung bekommt die Version mit dem Bestand');
    await t.admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501, 502] });
    const gut = { item_id: 502, counted: 1, stock_version: 0 };
    for (const v of [undefined, null, '3', '', -1, 1.5, 2 ** 53, true]) {
      const r = await t.lead.post('/api/pos/counts', { pos_mark: t.mark(HALLE), branch_id: HALLE, lines: [{ pos_item_id: 501, quantity: 5, stock_version: v }] }); assert.deepEqual([r.status, r.data.error], [409, 'stock_version_missing'], `Zählung ${v}`); assert.match(r.data.message, /neu zählen/);
      for (const submit of [true, false]) { const d = await t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(HALLE), submit, lines: [{ item_id: 501, counted: 5, stock_version: v }, gut] }); assert.deepEqual([d.status, d.data.error], [409, 'stock_version_missing'], `Tagesinventur ${v} ${submit}`); }
    }
    assert.deepEqual(leer(), start, 'nichts gespeichert'); assert.equal(t.pos.state.calls.filter((c) => c.path.endsWith('/counts')).length, 0);
    assert.equal((await t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: t.mark(HALLE), submit: true, lines: [{ item_id: 501, counted: 5, stock_version: 3 }, gut] })).data.pos, 'sent', 'Gegenprobe: Version 0 und 3 sind gültig');
  } finally { await t.close(); }
});

test('Zählseite vor der Umkopplung geöffnet: nichts geht an die neue POS-Filiale und kein Entwurf wird überschrieben, auch bei gleicher Artikelnummer und Bestandsversion', async () => {
  const t = await umkopplung();
  try {
    await t.admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] });
    const D = `/api/daily?branch=${HALLE}&shift=early`, alt = (await t.lead.get(D)).data, altBestand = (await t.lead.get(`/api/pos/stock?branch=${HALLE}`)).data;
    assert.ok(alt.pos_mark); assert.equal(alt.pos_mark, altBestand.pos_mark);
    const tag = (mark, submit, counted = 77) => t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', pos_mark: mark, submit, lines: [{ item_id: 501, counted, stock_version: 3 }] });
    const einzeln = (mark) => t.lead.post('/api/pos/counts', { branch_id: HALLE, pos_mark: mark, lines: [{ pos_item_id: 501, quantity: 77, stock_version: 3 }] });
    const stand = () => ['pos_count_proposals', 'daily_counts', 'daily_count_pos_lines'].map((x) => t.db.prepare(`SELECT COUNT(*) n FROM ${x}`).get().n);
    assert.equal((await tag(alt.pos_mark, false)).status, 200, 'Entwurf am alten Bestand');
    await t.kopple(HALLE, 22); await t.admin.post('/api/pos/connections/1/stock/sync');
    const neu = (await t.lead.get(D)).data, vorher = stand(), an = t.an().length;
    assert.deepEqual([neu.items[0].item_id, neu.items[0].stock_version, neu.items[0].counted, neu.items[0].recount], [501, 3, null, 77], 'gleiche Nummer, gleiche Version, trotzdem neu zu zählen'); assert.notEqual(neu.pos_mark, alt.pos_mark);
    for (const mark of [alt.pos_mark, undefined, null, '', 'x', 1, [neu.pos_mark]]) for (const r of [await tag(mark, true), await tag(mark, false), await einzeln(mark)]) { assert.deepEqual([r.status, r.data.error], [409, 'pos_store_changed'], String(mark)); assert.match(r.data.message, /neu zählen/); }
    assert.deepEqual([stand(), t.an().length, (await t.lead.get(D)).data.items[0].counted], [vorher, an, null], 'nichts gespeichert, nichts gesendet, „neu zählen“ bleibt');
    // andere Filiale: ihre Marke gilt hier nicht
    assert.equal((await tag(t.mark(LEUNA) ?? 'keine', true)).status, 409);
    await tag(neu.pos_mark, true, 80); assert.equal(t.an().at(-1), 22, 'Gegenprobe: neu geladen und neu gezählt geht an die neue Filiale');
    // zurückgekoppelt (A → B → A): Die alte Seite gilt trotzdem nicht, der Bestand kann sich inzwischen geändert haben (ChatGPT Runde 3)
    await t.kopple(HALLE, 11); await t.admin.post('/api/pos/connections/1/stock/sync'); assert.notEqual(t.mark(HALLE), alt.pos_mark); const n = t.an().length;
    for (const r of [await einzeln(alt.pos_mark), await t.lead.post('/api/daily', { branch: HALLE, shift: 'late', source: 'pos', pos_mark: alt.pos_mark, submit: true, lines: [{ item_id: 501, counted: 77, stock_version: 3 }] })]) assert.deepEqual([r.status, r.data.error], [409, 'pos_store_changed']);
    assert.equal(t.an().length, n); assert.equal((await einzeln(t.mark(HALLE))).status, 200);
  } finally { await t.close(); }
});

test('Anderer Schlüssel an derselben Adresse: wartende Zählung, Seite und Bestand gelten nicht mehr; derselbe Schlüssel noch einmal ändert nichts', async () => {
  const t = await umkopplung(), neu = 'fha_' + 'n'.repeat(40);
  try {
    const put = (key) => t.admin.req('PUT', '/api/pos/connections/1', { key, enabled: true }), mark = t.mark(HALLE); t.pos.state.mode = 'down'; const id = (await t.zaehle()).data.id; t.pos.state.mode = 'ok';
    assert.equal((await put(KEY)).status, 200); assert.deepEqual([t.zeile(id).status, t.mark(HALLE)], ['pending', mark], 'kein Wechsel');
    const n = t.an().length; assert.equal((await put(neu)).status, 200); assert.equal(t.zeile(id).error, 'store_changed_unknown'); assert.notEqual(t.mark(HALLE), mark);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM pos_stock').get().n, 0, 'Lesekopie der bisherigen Kasse ist weg (der Nachbau lehnt den neuen Schlüssel ab)');
    assert.equal((await t.manager.post(`/api/pos/counts/${id}/retry`)).data.error, 'pos_store_changed'); await t.srv.posAuto(); assert.equal(t.an().length, n);
    assert.equal((await t.lead.post('/api/pos/counts', { branch_id: HALLE, pos_mark: mark, lines: [{ pos_item_id: 501, quantity: 77, stock_version: 3 }] })).data.error, 'pos_store_changed');
    // am normalen Weg vorbei geändert: der Zuordnungsstand stoppt den Versand trotzdem
    await put(KEY); assert.ok(t.db.prepare('SELECT COUNT(*) n FROM pos_stock').get().n > 0, 'Bestand gleich nach dem Schlüsselwechsel neu geholt'); t.pos.state.mode = 'down'; const o = (await t.zaehle()).data; assert.equal(o.status, 'pending'); t.pos.state.mode = 'ok'; const m = t.an().length;
    t.db.prepare("UPDATE pos_connections SET key_enc = key_enc || ' ' WHERE company_id = 1").run(); await t.srv.posAuto(); assert.equal(t.an().length, m); assert.equal(t.zeile(o.id).error, 'store_changed_unknown');
  } finally { await t.close(); }
});

test('Schlüsselwechsel, während die Kasse nicht erreichbar ist: Tagesinventur nach der Academy-Liste meldet, dass nichts an die Kasse ging', async () => {
  const t = await umkopplung();
  try {
    await t.admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] }); t.pos.state.mode = 'down';
    assert.equal((await t.admin.req('PUT', '/api/pos/connections/1', { key: 'fha_' + 'm'.repeat(40), enabled: true })).status, 200); assert.equal(t.db.prepare('SELECT COUNT(*) n FROM pos_stock').get().n, 0);
    const d = (await t.lead.get(`/api/daily?branch=${HALLE}&shift=early`)).data; assert.equal(d.source, 'academy');
    const r = await t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'academy', date: d.date, submit: true, lines: d.items.map((i) => ({ item_id: i.item_id, counted: 1 })) }); assert.deepEqual([r.status, r.data.pos], [200, 'no_stock']);
    assert.equal(t.db.prepare("SELECT COUNT(*) n FROM notifications WHERE branch_id = ? AND message LIKE '%ging nicht an die Kasse%'").get(HALLE).n, 1);
    // Entwurf ohne Bestand begonnen, Bestand kommt vor der Abgabe zurück: trotzdem gemeldet
    const late = (submit) => t.lead.post('/api/daily', { branch: HALLE, shift: 'late', source: 'academy', submit, lines: d.items.map((i) => ({ item_id: i.item_id, counted: 1 })) }); assert.equal((await late(false)).status, 200);
    t.pos.state.mode = 'ok'; await t.admin.req('PUT', '/api/pos/connections/1', { key: KEY, enabled: true }); assert.ok(t.db.prepare('SELECT COUNT(*) n FROM pos_stock').get().n > 0); assert.equal((await late(true)).data.pos, 'no_stock');
  } finally { await t.close(); }
});

test('Tagesinventur: Seite von einem anderen Tag wird abgelehnt', async () => {
  const t = await umkopplung();
  try {
    await t.admin.req('PUT', '/api/pos/connections/1/daily-items', { items: [501] }); const d = (await t.lead.get(`/api/daily?branch=${HALLE}&shift=early`)).data;
    const ab = (date) => t.lead.post('/api/daily', { branch: HALLE, shift: 'early', source: 'pos', date, pos_mark: d.pos_mark, submit: true, lines: [{ item_id: 501, counted: 5, stock_version: 3 }] });
    const r = await ab('2026-01-01'); assert.deepEqual([r.status, r.data.error, t.db.prepare('SELECT COUNT(*) n FROM daily_counts').get().n], [409, 'daily_day_changed', 0]); // ohne Tag (Seite einer älteren Fassung): abgelehnt, Entwurf wie Abgabe
    for (const date of [undefined, null, '', [d.date]]) for (const submit of [true, false]) { const x = await t.lead.req('POST', '/api/daily', { branch: HALLE, shift: 'early', source: 'pos', date, pos_mark: d.pos_mark, submit, lines: [{ item_id: 501, counted: 5, stock_version: 3 }] }); assert.deepEqual([x.status, x.data.error], [409, 'daily_day_changed']); }
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM daily_counts').get().n, 0); assert.equal((await ab(d.date)).status, 200);
    const l = await t.leuna.get('/api/daily?branch=2&shift=early'), zeilen = l.data.items.map((i) => ({ item_id: i.item_id, counted: 1 })); assert.equal(l.data.source, 'academy');
    for (const submit of [true, false]) assert.equal((await t.leuna.req('POST', '/api/daily', { branch: 2, shift: 'early', source: 'academy', submit, lines: zeilen })).data.error, 'daily_day_changed'); assert.equal((await t.leuna.req('POST', '/api/daily', { branch: 2, shift: 'early', source: 'academy', date: l.data.date, submit: true, lines: zeilen })).status, 200);
  } finally { await t.close(); }
});

test('Andere POS-Adresse: Marke ändert sich auch bei gleicher Filialnummer', async () => {
  const t = await umkopplung(), neu = await fakePos();
  try {
    const alt = t.mark(HALLE); assert.equal((await t.admin.req('PUT', '/api/pos/connections/1', { base_url: neu.url, key: KEY, enabled: true })).status, 200);
    assert.notEqual(t.mark(HALLE), alt); assert.equal((await t.lead.post('/api/pos/counts', { branch_id: HALLE, pos_mark: alt, lines: [{ pos_item_id: 501, quantity: 7, stock_version: 3 }] })).data.error, 'pos_store_changed');
    assert.equal(neu.state.calls.filter((c) => c.path.endsWith('/counts')).length, 0);
  } finally { await t.close(); await neu.close(); }
});

test('Filialzuordnung: ändert sich während des Abrufs bei der Kasse Gesellschaft, Schlüssel oder Filiale, wird nichts gespeichert', async () => {
  const t = await setup(), { db } = t.srv, zeile = () => ({ ...db.prepare('SELECT company_id, pos_store_id FROM branches WHERE id = ?').get(LEUNA) });
  try {
    db.prepare('DELETE FROM memberships WHERE branch_id = ?').run(LEUNA); // sonst verhindert schon die Datenbank den Wechsel
    const neu = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Andere Gesellschaft', 'franchise')").run().lastInsertRowid);
    const waehrend = async (aendern) => { t.pos.state.onInfo = (send) => { t.pos.state.onInfo = null; aendern(); send(200, FX.info); }; return t.admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 }); };
    const frei = () => assert.equal(db.prepare('UPDATE branches SET company_id = 1, pos_store_id = NULL, active = 1 WHERE id = ?').run(LEUNA).changes, 1);
    for (const [was, sql] of [['Gesellschaft', `UPDATE branches SET company_id = ${neu} WHERE id = ${LEUNA}`], ['Schlüssel', "UPDATE pos_connections SET base_url = base_url || '/neu' WHERE company_id = 1"], ['Filiale gesperrt', `UPDATE branches SET active = 0 WHERE id = ${LEUNA}`]]) {
      frei(); const url = db.prepare('SELECT base_url u FROM pos_connections WHERE company_id = 1').get().u;
      const r = await waehrend(() => db.exec(sql)); assert.deepEqual([r.status, r.data.error], [409, 'pos_changed'], was); assert.equal(zeile().pos_store_id, null, was);
      db.prepare('UPDATE pos_connections SET base_url = ? WHERE company_id = 1').run(url);
    }
    // Während des Abrufs hin und zurück umgestellt: am Ende sieht alles gleich aus, nur der Zuordnungsstand verrät es
    frei(); { const r = await waehrend(() => { db.exec(`UPDATE branches SET pos_store_id = 33 WHERE id = ${LEUNA}`); db.exec(`UPDATE branches SET pos_store_id = NULL WHERE id = ${LEUNA}`); }); assert.deepEqual([r.status, r.data.error], [409, 'pos_changed']); }
    // Zugleich bekommt eine andere Filiale dieselbe POS-Filiale
    frei(); const r = await waehrend(() => db.exec(`UPDATE branches SET pos_store_id = 22 WHERE id = ${HALLE}`)); assert.deepEqual([r.status, r.data.error], [409, 'duplicate']); assert.equal(zeile().pos_store_id, null);
    db.exec(`UPDATE branches SET pos_store_id = 11 WHERE id = ${HALLE}`);
    assert.equal((await t.admin.req('PUT', `/api/branches/${LEUNA}/pos-store`, { pos_store_id: 22 })).status, 200); assert.equal(zeile().pos_store_id, 22);
  } finally { await t.close(); }
});
