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

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'sgn_' + 'a'.repeat(43);
const ID = '11111111-2222-4333-8444-555555555555';
// unveränderliche Kennungen der Gesellschaften im Office (`tenantId` in GET /health, Office-PR #125), fiktiv
const MANDANT = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', FREMD = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

// Nachbau der Office-Schnittstelle (fiktive Daten): merkt sich Aufrufe, Antworten per Test steuerbar
function fakeOffice() {
  const calls = [];
  const state = { status: 'versendet', next: null, health: { ok: true, system: 'academy', tenantId: MANDANT, company: 'DEMO GmbH', version: 1 } };
  const env = (ref = 'ACA-1') => ({ id: ID, externalRef: ref, title: 'Kooperationsvertrag', status: state.status, levelLabel: 'Einfache elektronische Signatur', sentAt: '2027-01-10T09:00:00Z', signedAt: null,
    signers: [{ position: 1, name: 'DEMO Person', email: 'demo@example.com', status: 'offen', openedAt: null, signedAt: null, geheim: 'darf nicht durch' }] });
  const fetchImpl = async (url, init = {}) => {
    const path = String(url).replace('https://office.example.invalid/api/integrations/sign/v1', '');
    calls.push({ method: init.method, path, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (init.headers.authorization !== `Bearer ${KEY}`) return Response.json({ error: 'Schlüssel fehlt oder ungültig' }, { status: 401 });
    if (path === '/health') return Response.json(state.health, { status: state.healthStatus || 200 });
    if (state.next) { const n = state.next; state.next = null; return Response.json(n.body, { status: n.status }); }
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
    srv = await start({ url: 'https://office.example.invalid', key: KEY, tenantId: MANDANT, companyId: 1, fetchImpl: office.fetchImpl });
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
    assert.equal(office.calls.length, 0); // nichts ging an das Office
  });

  test('Fehlertexte des Office: nie mit Schlüssel oder Adresse; Liste erwartet, Objekt erhalten ist verständlich', async () => {
    office.state.next = { status: 422, body: { error: `Abgelehnt: ${KEY} an https://office.example.invalid/x, office.example.invalid` } };
    const r = await adm.get('/api/office-sign/envelopes'); assert.equal(r.status, 422); assert.match(JSON.stringify(r.data), /Abgelehnt/); assert.ok(!/office\.example|sgn_/.test(JSON.stringify(r.data)), JSON.stringify(r.data));
    const gut = office.state.health; office.state.health = { error: 'fremde Angabe' }; office.state.healthStatus = 403;
    try { assert.ok(!JSON.stringify((await adm.get('/api/office-sign')).data).includes('fremde Angabe')); } finally { office.state.health = gut; office.state.healthStatus = 200; }
    for (const p of ['envelopes', 'templates']) { office.state.next = { status: 200, body: { kein: 'Liste' } }; const x = await adm.get(`/api/office-sign/${p}`); assert.deepEqual([x.status, x.data.error], [502, 'office_answer']); }
  });

  test('Senden, Stand, Zurückziehen, PDF: Office entscheidet; Schlüssel und fremde Felder kommen nie im Browser an', async () => {
    assert.deepEqual((await adm.get('/api/office-sign')).data, { configured: true, ok: true, access: true, company: 'DEMO GmbH', locked: false });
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
    const html = await start({ url: 'https://office.example.invalid', key: KEY, tenantId: MANDANT, companyId: 1, fetchImpl: async () => new Response('<html>Startseite</html>', { status: 200 }) });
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

  test('Mehrere Gesellschaften: nichts Neues senden, Gesendetes bleibt erreichbar; mit einer geht es wieder', async () => {
    const cid = Number(srv.db.prepare("INSERT INTO companies (name) VALUES ('Zweite GmbH (fiktiv)')").run().lastInsertRowid);
    try {
      const calls = office.calls.length, r = await adm.post('/api/office-sign/send', send);
      assert.deepEqual([r.status, r.data.error, office.calls.length], [409, 'office_several_companies', calls], 'nichts geht an das Office');
      assert.equal((await adm.get('/api/office-sign')).data.locked, true); assert.equal((await adm.get('/api/office-sign/envelopes')).status, 200);
    } finally { srv.db.prepare('UPDATE companies SET active = 0 WHERE id = ?').run(cid); }
    assert.equal((await adm.get('/api/office-sign')).data.locked, false); office.state.next = null; assert.equal((await adm.post('/api/office-sign/send', send)).status, 200);
  });

  // --- ChatGPT-Prüfung Runde 2 zu PR #57: Der Schlüssel muss nachweislich zur Gesellschaft der Academy gehören
  const versand = () => office.calls.filter((c) => c.method === 'POST' && c.path === '/envelopes').length;
  test('Zuordnung: Schlüssel einer anderen Gesellschaft, fehlende oder unlesbare Kennung – nichts geht hinaus, nichts im Protokoll', async () => {
    const gut = office.state.health, n = versand(), log = () => srv.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'office_sign_send'").get().n, l = log();
    try {
      for (const [health, grund] of [[{ ...gut, tenantId: FREMD }, 'office_company_mismatch'], // gleicher Name, andere Kennung
        [{ ok: true, system: 'academy', company: 'DEMO GmbH', version: 1 }, 'office_company_unverified'], // Office ohne PR #125
        [{ ...gut, tenantId: null }, 'office_company_unverified'], [{ ...gut, tenantId: [MANDANT] }, 'office_company_unverified'], [{ ...gut, tenantId: '' }, 'office_company_unverified']]) {
        office.state.health = health; const r = await adm.post('/api/office-sign/send', send); assert.deepEqual([r.status, r.data.error], [409, grund], JSON.stringify(health));
        const s = (await adm.get('/api/office-sign')).data; assert.deepEqual([s.ok, s.locked, s.reason], [true, true, grund]); assert.ok(s.reason_text); assert.ok(!JSON.stringify([r.data, s]).includes(FREMD) && !JSON.stringify([r.data, s]).includes(MANDANT), 'Kennungen stehen nicht im Browser');
      }
      assert.deepEqual([versand(), log()], [n, l]);
      office.state.health = { ...gut, company: 'Umbenannte GmbH', tenantId: MANDANT.toUpperCase() }; assert.equal((await adm.post('/api/office-sign/send', send)).status, 200, 'der Name allein entscheidet nie'); assert.equal(versand(), n + 1);
    } finally { office.state.health = gut; }
  });

  test('Zuordnung: ohne Einstellung am Server oder mit anderer Academy-Gesellschaft gesperrt; Kennung kommt nie aus der Anfrage', async () => {
    const opt = { url: 'https://office.example.invalid', key: KEY, fetchImpl: office.fetchImpl }, n = versand();
    for (const [o, grund] of [[opt, 'office_company_unset'], [{ ...opt, tenantId: MANDANT }, 'office_company_unset'], [{ ...opt, companyId: 1 }, 'office_company_unset'], [{ ...opt, tenantId: MANDANT, companyId: 2 }, 'office_company_mismatch']]) {
      const s = await start(o); try { const a = await s.client().as('admin'), r = await a.post('/api/office-sign/send', { ...send, tenantId: MANDANT, companyId: 1 }); assert.deepEqual([r.status, r.data.error], [409, grund]); assert.equal((await a.get('/api/office-sign')).data.reason, grund); } finally { await s.close(); }
    }
    // Die zugeordnete Gesellschaft wird durch eine andere abgelöst: wieder genau eine aktive, aber nicht die zugeordnete
    const s = await start({ ...opt, tenantId: MANDANT, companyId: 1 });
    try {
      const a = await s.client().as('admin'), neu = Number(s.db.prepare("INSERT INTO companies (name) VALUES ('Nachfolge GmbH (fiktiv)')").run().lastInsertRowid); s.db.exec('DELETE FROM memberships'); s.db.prepare('UPDATE branches SET company_id = ?, pos_store_id = NULL').run(neu); s.db.prepare('UPDATE companies SET active = 0 WHERE id = 1').run();
      const r = await a.post('/api/office-sign/send', send); assert.deepEqual([r.status, r.data.error], [409, 'office_company_mismatch']);
    } finally { await s.close(); }
    assert.equal(versand(), n);
  });

  // --- ChatGPT-Prüfung Runde 3: auch Lesen und Zurückziehen nur bei nachgewiesener Zuordnung
  const zugriffe = (c) => [() => c.get('/api/office-sign/templates'), () => c.get('/api/office-sign/envelopes'), () => c.get(`/api/office-sign/pdf?id=${ID}`), () => c.post('/api/office-sign/withdraw', { id: ID })];
  const ausserHealth = () => office.calls.filter((c) => c.path !== '/health').length;
  test('Schlüssel einer fremden Gesellschaft oder fehlende Kennung: keine Vorlagen, Verträge, PDF und kein Zurückziehen', async () => {
    const gut = office.state.health, n = ausserHealth(), log = () => srv.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'office_sign_withdraw'").get().n, l = log();
    try {
      for (const [health, grund] of [[{ ...gut, tenantId: FREMD }, 'office_company_mismatch'], [{ ...gut, tenantId: null }, 'office_company_unverified'], [{ ok: true }, 'office_company_unverified']]) {
        office.state.health = health;
        for (const z of zugriffe(adm)) { const r = await z(); assert.deepEqual([r.status, r.data.error], [409, grund]); }
        const s = (await adm.get('/api/office-sign')).data; assert.deepEqual([s.access, s.company, s.reason], [false, null, grund], 'auch der Name der fremden Gesellschaft bleibt weg');
      }
      const opt = { url: 'https://office.example.invalid', key: KEY, fetchImpl: office.fetchImpl };
      for (const [o, grund] of [[opt, 'office_company_unset'], [{ ...opt, tenantId: MANDANT, companyId: 99 }, 'office_company_mismatch']]) {
        const s = await start(o); try { const a = await s.client().as('admin'); for (const z of zugriffe(a)) assert.equal((await z()).data.error, grund); } finally { await s.close(); }
      }
      assert.deepEqual([ausserHealth(), log()], [n, l], 'beim Office wurde nichts gelesen oder geändert');
    } finally { office.state.health = gut; }
  });
  test('Mehrere Gesellschaften: Gesendetes erreichbar nur mit passender Kennung, auch wenn die zugeordnete Gesellschaft ruht', async () => {
    const o = fakeOffice(), s = await start({ url: 'https://office.example.invalid', key: KEY, tenantId: MANDANT, companyId: 1, fetchImpl: o.fetchImpl });
    try {
      const a = await s.client().as('admin'); s.db.prepare("INSERT INTO companies (name) VALUES ('Zweite GmbH (fiktiv)')").run(); s.db.prepare('UPDATE companies SET active = 0 WHERE id = 1').run();
      assert.equal((await a.get('/api/office-sign/envelopes')).status, 200); assert.equal((await a.post('/api/office-sign/withdraw', { id: ID })).status, 200); assert.equal((await a.post('/api/office-sign/send', send)).data.error, 'office_several_companies');
      o.state.health = { ...o.state.health, tenantId: FREMD }; for (const z of zugriffe(a)) assert.equal((await z()).data.error, 'office_company_mismatch');
    } finally { await s.close(); }
  });

  test('Zuordnung aus der Umgebung: nur vollständig und gültig, sonst fehlt sie (und Senden bleibt gesperrt)', () => {
    const env = { OFFICE_SIGN_URL: 'https://office.example.invalid', OFFICE_SIGN_KEY: KEY }, basis = { url: 'https://office.example.invalid', key: KEY };
    assert.deepEqual(officeSignFromEnv({ ...env, OFFICE_SIGN_TENANT_ID: ` ${MANDANT.toUpperCase()} `, OFFICE_SIGN_COMPANY_ID: '1' }), { ...basis, tenantId: MANDANT, companyId: 1 });
    for (const x of [{ OFFICE_SIGN_TENANT_ID: MANDANT }, { OFFICE_SIGN_COMPANY_ID: '1' }, { OFFICE_SIGN_TENANT_ID: 'DEMO GmbH', OFFICE_SIGN_COMPANY_ID: '1' }, { OFFICE_SIGN_TENANT_ID: MANDANT, OFFICE_SIGN_COMPANY_ID: '1,2' }, { OFFICE_SIGN_TENANT_ID: MANDANT, OFFICE_SIGN_COMPANY_ID: '0' }]) assert.deepEqual(officeSignFromEnv({ ...env, ...x }), basis);
  });
});
