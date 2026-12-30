import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { startServer } from './helpers.js';
import { controlSetup, newPairingCode, pairingHash, verifyControlToken } from '../server/control.js';

// Nur fiktive Daten und Wegwerf-Schlüssel
const keys = generateKeyPairSync('ed25519'), foreign = generateKeyPairSync('ed25519');
const spki = (k) => k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const ENV = { CONTROL_INSTALLATION_ID: 'inst-academy-1', CONTROL_PUBLIC_KEY: spki(keys) }, SECRET = 'fiktives-geheimnis-nur-fuer-tests-123456';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function token(over = {}, key = keys.privateKey, alg = 'EdDSA') {
  const iat = Math.floor(Date.now() / 1000), part = `${b64({ alg })}.${b64({ iss: 'forhuman-control-center', aud: ENV.CONTROL_INSTALLATION_ID, scope: 'health', iat: iat - 5, exp: iat + 60, jti: randomUUID(), ...over })}`;
  return `${part}.${sign(null, Buffer.from(part), key).toString('base64url')}`;
}
const H = '/api/control/v1/health', P = '/api/control/v1/pairing', C = '/api/control/couplings';

test('Einstellung: beide Werte oder aus, nur Ed25519, Meldung ohne Wert', () => {
  assert.deepEqual(controlSetup({}), { config: null, error: null });
  assert.equal(controlSetup(ENV).error, null);
  const ec = spki(generateKeyPairSync('ec', { namedCurve: 'P-256' })), privat = keys.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  for (const bad of [{ CONTROL_PUBLIC_KEY: ENV.CONTROL_PUBLIC_KEY }, { CONTROL_INSTALLATION_ID: 'inst-academy-1' }, { ...ENV, CONTROL_PUBLIC_KEY: ec }, { ...ENV, CONTROL_PUBLIC_KEY: privat }, { ...ENV, CONTROL_INSTALLATION_ID: 'zu kurz' }]) {
    const r = controlSetup(bad); assert.equal(r.config, null); assert.match(r.error, /CONTROL_/);
    for (const v of Object.values(bad)) assert.ok(!r.error.includes(v));
  }
});

test('Token: Verfahren, Signatur, Aussteller, Installation, Zweck, Laufzeit, Nummer', () => {
  const cfg = controlSetup(ENV).config, ok = (t, s = 'health') => !!verifyControlToken(t, cfg, s, Date.now()), n = Math.floor(Date.now() / 1000);
  assert.ok(ok(token()));
  for (const bad of [token({}, foreign.privateKey), token({}, keys.privateKey, 'none'), token({ iss: 'x' }), token({ aud: 'andere-installation' }), token({ scope: 'pairing' }), token({ exp: n - 1, iat: n - 50 }), token({ iat: n + 90, exp: n + 200 }),
    token({ iat: n, exp: n + 301 }), token({ jti: 'kurz' }), token({ org: 5 }), token({ exp: 'morgen' }), 'a.b.c', '', token() + 'x'.repeat(5000)]) assert.equal(ok(bad), false, bad.slice(0, 40));
});

test('Einmal-Code: Format, Schreibweise egal', () => {
  const c = newPairingCode(); assert.match(c, /^([A-HJ-NP-Z2-9]{4}-){2}[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(pairingHash(c), pairingHash(` ${c.toLowerCase().replaceAll('-', ' ')} `)); assert.notEqual(pairingHash(c), pairingHash(newPairingCode()));
});

test('ausgeschaltet oder falsch eingerichtet: 404 für die Zentrale, die Academy läuft, Lösen geht', async () => {
  for (const env of [{}, { CONTROL_INSTALLATION_ID: 'inst-academy-1' }]) {
    const s = await startServer({ control: { env, secret: SECRET } });
    try {
      const x = s.client(); assert.equal((await x.req('GET', H, undefined, { headers: { authorization: `Bearer ${token()}` } })).status, 404);
      const a = await s.client().as('admin'), d = (await a.get(C)).data; assert.equal(d.available, false); assert.equal(!!d.setup_error, !!env.CONTROL_INSTALLATION_ID); assert.equal(d.ai.public_key, null);
      assert.equal((await a.post(`${C}/1/code`)).data.error, 'control_off'); assert.equal((await a.get('/api/companies')).status, 200);
      s.db.prepare("INSERT INTO control_couplings VALUES (1,'o','c','2026-12-30T00:00:00.000Z')").run(); assert.equal((await a.req('DELETE', `${C}/1`)).status, 200); assert.equal((await a.req('DELETE', `${C}/1`)).status, 404);
    } finally { await s.close(); }
  }
});

describe('Kopplung', () => {
  let s, a, zwei;
  const zentrale = (path, t, body) => s.client().req(body === undefined ? 'GET' : 'POST', path, body, { headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), 'x-fh-request': '' } });
  const paar = (over = {}) => ({ scope: 'pairing', org: randomUUID(), company: randomUUID(), ...over });
  const code = async (id = 1) => { const r = await a.post(`${C}/${id}/code`); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.code; };
  const stand = async (id = 1) => (await a.get(C)).data.companies.find((c) => c.company_id === id);
  before(async () => { s = await startServer({ control: { env: ENV, secret: SECRET } }); a = await s.client().as('admin'); zwei = (await a.post('/api/companies', { name: 'Zweite UG (fiktiv)', kind: 'franchise' })).data.id; });
  after(() => s.close());

  test('Zustand: nur mit Token, ohne Personen- und Firmendaten; Benutzer-Anmeldung öffnet nichts', async () => {
    assert.equal((await zentrale(H)).status, 401); assert.equal((await a.get(H)).status, 401); assert.equal((await zentrale(H, token({}, foreign.privateKey))).status, 401);
    const r = await zentrale(H, token()); assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.data).sort(), ['aiKey', 'contract', 'installation', 'ok', 'system', 'time', 'version']); assert.equal(r.data.system, 'academy');
    assert.match(r.data.aiKey, /^[A-Za-z0-9+/]{40,200}={0,2}$/); assert.equal((await a.get(C)).data.ai.public_key, r.data.aiKey); assert.equal(r.headers.get('cache-control'), 'no-store');
    for (const p of ['/api/control/v1', '/api/control/v1/x', '/api/control/v1/health/', '/api/control/v1/../../me']) assert.notEqual((await zentrale(p, token())).status, 200);
  });
  test('Codes nur für den Betreiber', async () => {
    for (const p of ['manager_halle', 'employee_halle']) { const u = await s.client().as(p); assert.equal((await u.get(C)).status, 403); assert.equal((await u.post(`${C}/1/code`)).status, 403); assert.equal((await u.req('DELETE', `${C}/1`)).status, 403); assert.equal((await u.post('/api/control/ai-key/renew')).status, 403); }
    assert.equal((await a.post('/api/control/ai-key/renew')).data.error, 'key_ok');
    assert.equal((await s.client().get(C)).status, 401); assert.equal((await a.post(`${C}/999/code`)).status, 404);
  });
  test('Code gilt einmal, Token gilt einmal, Name kommt zurück, nichts steht im Klartext', async () => {
    const c = await code(), t = token(paar()); assert.equal((await zentrale(P, token(paar()), { code: 'AAAA-AAAA-AAAA' })).status, 404);
    for (const b of [{}, { code: 5 }, { code: c, x: 1 }, { code: 'kurz' }]) assert.equal((await zentrale(P, token(paar()), b)).status, 400);
    assert.equal((await zentrale(P, token(paar({ company: undefined })), { code: c })).status, 400);
    const r = await zentrale(P, t, { code: c.toLowerCase() }); assert.equal(r.status, 201); assert.deepEqual(r.data, { contract: 'v1', ref: '1', name: s.db.prepare('SELECT name FROM companies WHERE id = 1').get().name });
    assert.equal((await zentrale(P, t, { code: c })).status, 410); assert.equal((await zentrale(P, token(paar()), { code: c })).status, 404);
    assert.equal((await stand()).coupled, true); assert.equal((await a.post(`${C}/1/code`)).data.error, 'already_coupled');
    const alles = ['control_couplings', 'control_pairing_codes', 'control_jti', 'control_identity', 'audit_log'].map((x) => JSON.stringify(s.db.prepare(`SELECT * FROM ${x}`).all())).join(''); assert.ok(!alles.includes(c)); assert.ok(!alles.includes(t));
    assert.ok(!/"private_key_enc":"MC4/.test(alles)); assert.ok(s.db.prepare("SELECT 1 FROM audit_log WHERE action = 'control_paired' AND entity_id = 1").get());
  });
  test('dieselbe Firma der Zentrale nie zweimal; der Code bleibt dabei gültig', async () => {
    const da = s.db.prepare('SELECT control_company FROM control_couplings WHERE company_id = 1').get().control_company, c = await code(zwei);
    assert.equal((await zentrale(P, token(paar({ company: da })), { code: c })).status, 409); assert.equal((await stand(zwei)).coupled, false); assert.equal((await zentrale(P, token(paar()), { code: c })).data.ref, String(zwei));
    assert.equal((await a.req('DELETE', `${C}/${zwei}`)).status, 200); assert.equal((await stand()).coupled, true); // andere Gesellschaft unberührt
  });
  test('neuer Code ersetzt den alten; abgelaufen oder deaktiviert gilt nicht', async () => {
    const alt = await code(zwei), neu = await code(zwei); assert.equal((await zentrale(P, token(paar()), { code: alt })).status, 404);
    s.db.prepare("UPDATE control_pairing_codes SET expires_at = '2020-01-01T00:00:00.000Z'").run(); assert.equal((await zentrale(P, token(paar()), { code: neu })).status, 404); assert.equal((await stand(zwei)).code_valid_until, null);
    const c = await code(zwei); await a.patch(`/api/companies/${zwei}`, { active: false }); assert.equal((await zentrale(P, token(paar()), { code: c })).status, 404); assert.equal((await a.post(`${C}/${zwei}/code`)).data.error, 'company_inactive');
  });
  test('zehnmal gleichzeitig eingelöst: genau eine Kopplung; Übergröße ohne Wirkung', async () => {
    await a.req('DELETE', `${C}/1`); const c = await code(); await zentrale(P, token(paar()), { code: c, x: 'x'.repeat(9000) }).catch(() => null); assert.equal((await stand()).coupled, false);
    const r = await Promise.all(Array.from({ length: 10 }, () => zentrale(P, token(paar()), { code: c }))); assert.deepEqual(r.map((x) => x.status).sort(), [201, ...Array(9).fill(404)]);
  });
  test('falsche Token sperren die Zentrale nicht aus', async () => {
    let last; for (let i = 0; i < 25; i++) last = await zentrale(H, 'a.b.c'); assert.equal(last.status, 429); assert.equal((await zentrale(H, token())).status, 200);
  });
});
