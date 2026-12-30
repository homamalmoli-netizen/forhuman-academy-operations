import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { seedDemo } from '../server/seed.js';
import { officeSignFromEnv } from '../server/office-sign.js';
import { Client } from './helpers.js';
import { createSession } from '../server/auth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'sgn_' + 'a'.repeat(43);
const ID = '11111111-2222-4333-8444-555555555555';

// Nachbau der Office-Schnittstelle (fiktive Daten): merkt sich Aufrufe, Antworten per Test steuerbar
function fakeOffice() {
  const calls = [];
  const state = { status: 'versendet', next: null };
  const env = (ref = 'ACA-1') => ({ id: ID, externalRef: ref, title: 'Kooperationsvertrag', status: state.status, levelLabel: 'Einfache elektronische Signatur', sentAt: '2027-01-10T09:00:00Z', signedAt: null,
    signers: [{ position: 1, name: 'DEMO Person', email: 'demo@example.com', status: 'offen', openedAt: null, signedAt: null, geheim: 'darf nicht durch' }] });
  const fetchImpl = async (url, init = {}) => {
    const path = String(url).replace('https://office.example.invalid/api/integrations/sign/v1', '');
    calls.push({ method: init.method, path, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (init.headers.authorization !== `Bearer ${KEY}`) return Response.json({ error: 'Schlüssel fehlt oder ungültig' }, { status: 401 });
    if (state.next) { const n = state.next; state.next = null; return Response.json(n.body, { status: n.status }); }
    if (path === '/health') return Response.json({ ok: true, system: 'academy', company: 'DEMO GmbH' });
    if (path === '/templates') return Response.json([{ id: 'muster-kooperation', kind: 'kooperation', name: 'Muster', title: 'Kooperationsvertrag', fields: [{ key: 'partner_name', label: 'Partner' }], digital: true },
      { id: 'k1', kind: 'kuendigung', name: 'Kündigung', title: 'Kündigung', fields: [], digital: false }]);
    if (path === '/envelopes' && init.method === 'POST') return Response.json(env(JSON.parse(init.body).externalRef), { status: 201 });
    if (path === '/envelopes') return Response.json([env()]);
    if (path === `/envelopes/${ID}/withdraw`) { state.status = 'zurueckgezogen'; return Response.json(env()); }
    if (path === `/envelopes/${ID}/pdf`) return state.status === 'unterschrieben' ? new Response(Buffer.from('%PDF-1.7 fiktiv'), { headers: { 'content-type': 'application/pdf' } }) : Response.json({ error: 'Noch nicht von allen unterschrieben' }, { status: 409 });
    return Response.json({ error: 'Nicht gefunden' }, { status: 404 });
  };
  return { calls, state, fetchImpl };
}
async function start(officeSign) {
  const db = openDb(':memory:'); seedDemo(db);
  const app = createApp({ db, demo: true, uploadDir: mkdtempSync(join(tmpdir(), 'fh-os-')), publicDir: join(root, 'public'), sharedDir: join(root, 'shared'), log: () => {}, officeSign });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, base, close: () => new Promise((r) => server.close(r)), client: () => new Client(base) };
}

describe('Digitale Unterschrift über das Digital Office', () => {
  let srv, off, office, adm, mgr;
  const send = { templateId: 'muster-kooperation', values: { partner_name: 'DEMO Partner', 'böse-taste': 'x' }, signers: [{ name: 'DEMO Person', email: 'demo@example.com', lang: 'hu' }] };
  before(async () => {
    office = fakeOffice();
    srv = await start({ url: 'https://office.example.invalid', key: KEY, fetchImpl: office.fetchImpl });
    off = await start(null);
    adm = await srv.client().as('admin'); mgr = await srv.client().as('manager_halle');
  });
  after(async () => { await srv.close(); await off.close(); });

  test('Einstellung: nur https und gültiger Schlüssel, sonst aus; ohne Einstellung läuft alles andere weiter', async () => {
    assert.deepEqual(officeSignFromEnv({ OFFICE_SIGN_URL: 'https://office.example.invalid/', OFFICE_SIGN_KEY: KEY }), { url: 'https://office.example.invalid', key: KEY });
    assert.equal(officeSignFromEnv({ OFFICE_SIGN_URL: 'http://office.example.invalid', OFFICE_SIGN_KEY: KEY }), null);
    assert.equal(officeSignFromEnv({ OFFICE_SIGN_URL: 'https://office.example.invalid', OFFICE_SIGN_KEY: 'falsch' }), null);
    assert.equal(officeSignFromEnv({}), null);
    const a = await off.client().as('admin');
    assert.deepEqual((await a.get('/api/office-sign')).data, { configured: false });
    assert.equal((await a.get('/api/office-sign/templates')).status, 503);
    assert.equal((await a.get('/api/me')).status, 200);
  });

  test('Rechte: nur die Zentrale (Admin); ohne Anmeldung 401', async () => {
    assert.equal((await srv.client().get('/api/office-sign')).status, 401);
    for (const p of ['/api/office-sign', '/api/office-sign/templates', '/api/office-sign/envelopes', `/api/office-sign/pdf?id=${ID}`]) assert.equal((await mgr.get(p)).status, 403);
    assert.equal((await mgr.post('/api/office-sign/send', send)).status, 403);
    // Franchisenehmer (Gesellschafts-Admin) hat Leitungsrechte nur in seiner Gesellschaft – die Unterschrift bleibt beim Betreiber
    const fid = Number(srv.db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('franchise.fiktiv', 'Franchisenehmer (fiktiv)', 'x')").run().lastInsertRowid);
    srv.db.prepare('INSERT INTO company_admins (company_id, user_id) VALUES (1, ?)').run(fid);
    const fr = srv.client(); fr.cookie = 'fh_session=' + createSession(srv.db, fid);
    assert.equal((await fr.get('/api/staff?branch=1')).status, 200); // angemeldet und Leitung
    for (const p of ['/api/office-sign', '/api/office-sign/templates', '/api/office-sign/envelopes', `/api/office-sign/pdf?id=${ID}`]) assert.equal((await fr.get(p)).status, 403);
    assert.equal((await fr.post('/api/office-sign/send', send)).status, 403);
    assert.equal((await fr.post('/api/office-sign/withdraw', { id: ID })).status, 403);
    assert.equal(office.calls.length, 0); // nichts ging an das Office
  });

  test('Senden, Stand, Zurückziehen, PDF: Office entscheidet; Schlüssel und fremde Felder kommen nie im Browser an', async () => {
    assert.deepEqual((await adm.get('/api/office-sign')).data, { configured: true, ok: true, company: 'DEMO GmbH' });
    const tpl = (await adm.get('/api/office-sign/templates')).data.templates;
    assert.deepEqual(tpl.map((t) => t.id), ['muster-kooperation']); // „nur Papier“ wird nicht angeboten
    assert.equal((await adm.post('/api/office-sign/send', { ...send, signers: [{ name: 'D', email: 'keine' }] })).data.error, 'signers');
    assert.equal((await adm.post('/api/office-sign/send', { ...send, templateId: '' })).data.error, 'templateId');
    const r = await adm.post('/api/office-sign/send', send);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.mailFailed, []);
    assert.match(r.data.envelope.ref, /^ACA-[a-z0-9]+-[0-9a-f]{8}$/);
    const call = office.calls.at(-1);
    assert.equal(call.auth, `Bearer ${KEY}`);
    assert.deepEqual(call.body.values, { partner_name: 'DEMO Partner' }); // ungültiger Feldname entfernt
    assert.deepEqual(call.body.signers, [{ name: 'DEMO Person', email: 'demo@example.com', lang: 'hu' }]);
    const text = JSON.stringify([r.data, (await adm.get('/api/office-sign/envelopes')).data]);
    assert.ok(!text.includes(KEY) && !text.includes('geheim') && !text.includes('office.example.invalid'));
    // gleiche Nummer bei Wiederholung
    assert.equal((await adm.post('/api/office-sign/send', { ...send, ref: 'ACA-fest-0001' })).data.envelope.ref, 'ACA-fest-0001');
    // PDF erst nach Abschluss; danach wird es durchgereicht
    assert.equal((await adm.get(`/api/office-sign/pdf?id=${ID}`)).status, 422);
    assert.equal((await adm.get('/api/office-sign/pdf?id=../../etc')).data.error, 'id');
    office.state.status = 'unterschrieben';
    const pdf = await fetch(`${srv.base}/api/office-sign/pdf?id=${ID}`, { headers: { cookie: adm.cookie } });
    assert.equal(pdf.headers.get('content-type'), 'application/pdf'); assert.ok((await pdf.text()).startsWith('%PDF-'));
    assert.equal((await adm.post('/api/office-sign/withdraw', { id: ID })).data.envelope.status, 'zurueckgezogen');
    // Protokoll: wer, was – ohne Namen und E-Mail der Unterzeichner, ohne Schlüssel
    const log = JSON.stringify(srv.db.prepare("SELECT action, payload FROM audit_log WHERE entity = 'office_sign'").all());
    assert.ok(log.includes('office_sign_send') && log.includes('office_sign_withdraw'));
    assert.ok(!log.includes('demo@example.com') && !log.includes(KEY));
  });

  test('Fehler des Office: gesperrt (Formvorschrift), ausgeschaltet, Schlüssel ungültig, nicht erreichbar – verständlich und ohne Interna', async () => {
    office.state.next = { status: 422, body: { error: 'Elektronisch nicht zulässig: Befristung braucht Papier oder QES.', blocked: true, formChecks: [{ code: 'befristung' }] } };
    const b = await adm.post('/api/office-sign/send', send);
    assert.equal(b.status, 422); assert.equal(b.data.error, 'office_blocked'); assert.match(b.data.message, /nicht zulässig/);
    office.state.next = { status: 403, body: { error: 'Die digitale Unterschrift ist für diese Gesellschaft ausgeschaltet' } };
    assert.equal((await adm.post('/api/office-sign/send', send)).data.error, 'office_disabled');
    office.state.next = { status: 401, body: { error: 'Schlüssel fehlt oder ungültig' } };
    assert.equal((await adm.get('/api/office-sign/envelopes')).data.error, 'office_key');
    // Einladung nicht zustellbar: wird gemeldet, nicht als „gesendet“ verschwiegen
    office.state.next = { status: 201, body: { id: ID, externalRef: 'ACA-x', title: 'Kooperationsvertrag', status: 'versendet', levelLabel: 'EES', sentAt: null, signedAt: null, signers: [], mailFailed: ['DEMO Person'] } };
    assert.deepEqual((await adm.post('/api/office-sign/send', send)).data.mailFailed, ['DEMO Person']);
    // 2xx ohne lesbare Antwort (falsche Adresse): kein „verbunden“
    const html = await start({ url: 'https://office.example.invalid', key: KEY, fetchImpl: async () => new Response('<html>Startseite</html>', { status: 200 }) });
    const ha = await html.client().as('admin');
    assert.equal((await ha.get('/api/office-sign')).data.ok, false);
    assert.equal((await ha.get('/api/office-sign/envelopes')).data.error, 'office_answer');
    await html.close();
    office.state.next = { status: 500, body: { error: 'interner Stacktrace geheim' } };
    const e = await adm.get('/api/office-sign/envelopes');
    assert.equal(e.status, 502); assert.ok(!JSON.stringify(e.data).includes('Stacktrace'));
    const down = await start({ url: 'https://office.example.invalid', key: KEY, fetchImpl: async () => { throw new Error('ECONNREFUSED 10.0.0.5'); } });
    const a = await down.client().as('admin');
    const h = (await a.get('/api/office-sign')).data;
    assert.equal(h.ok, false); assert.ok(!JSON.stringify(h).includes('10.0.0.5'));
    await down.close();
  });
});
