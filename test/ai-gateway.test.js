import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { openDb } from '../server/db.js';
import { seedDemo } from '../server/seed.js';
import { startServer } from './helpers.js';
import { AiError, aiFree, aiGatewayUrl, aiText, createAi, MAX_IMAGE_BYTES, readVision } from '../server/ai-gateway.js';

const SECRET = 'fiktives-geheimnis-nur-fuer-tests-123456', URL_ = 'https://zentrale.example/ai/v1';
function aufbau({ antwort = { status: 200, body: { content: [{ type: 'text', text: '{"result":"possible_dirt"}' }] } }, coupled = true, ...o } = {}) {
  const db = openDb(':memory:'); seedDemo(db); const rufe = [];
  if (coupled) db.prepare("INSERT INTO control_couplings SELECT company_id, 'org-1', 'firma-1', '2026-12-30T00:00:00.000Z' FROM branches WHERE id = 1").run();
  const make = () => createAi({ db, installationId: 'inst-academy-1', url: URL_, secret: SECRET, ...o, fetchImpl: async (url, init) => { rufe.push({ url, init }); if (antwort instanceof Error) throw antwort; return new Response(JSON.stringify(antwort.body), { status: antwort.status }); } });
  return { db, rufe, make, ai: make() };
}
const wer = { branchId: 1, userId: 7 }, code = (c) => (e) => e instanceof AiError && e.code === c;

test('Aufruf: Token bindet den Inhalt, Gesellschaft aus der Kopplung, Benutzer nur als Nummer, kein Anbieter-Schlüssel', async () => {
  const { ai, rufe } = aufbau(); assert.equal(await ai.photoVision(Buffer.from('bild'), 'Drain close-up', wer), 'possible_dirt');
  const { url, init } = rufe[0]; assert.equal(url, `${URL_}/complete`); assert.equal(init.redirect, 'error');
  const [h, p, s] = init.headers.authorization.slice(7).split('.'), c = JSON.parse(Buffer.from(p, 'base64url'));
  assert.ok(verify(null, Buffer.from(`${h}.${p}`), createPublicKey({ key: Buffer.from(ai.publicKey(), 'base64'), format: 'der', type: 'spki' }), Buffer.from(s, 'base64url')));
  assert.equal(c.bh, createHash('sha256').update(init.body).digest('base64url')); assert.equal(c.exp - c.iat, 120); assert.deepEqual([c.iss, c.aud, c.scope, c.org, c.company, c.sub], ['inst-academy-1', 'forhuman-control-center', 'ai.complete', 'org-1', 'firma-1', 'a:7']);
  const b = JSON.parse(init.body); assert.deepEqual([b.function, b.dataClass, b.storeId, b.maxTokens, b.tools], ['foto_kontrolle', 'personal', null, 64, undefined]); assert.equal(b.messages[0].content[0].source.data, Buffer.from('bild').toString('base64'));
  await ai.photoVision(Buffer.from('bild'), 'x', wer); assert.notEqual(rufe[1].init.headers['idempotency-key'], init.headers['idempotency-key']);
});
test('ohne Einrichtung, Kopplung oder Geheimnis: kein Aufruf', async () => {
  for (const [o, c] of [[{ coupled: false }, 'nicht_gekoppelt'], [{ url: '' }, 'nicht_eingerichtet'], [{ url: 'http://zentrale.example' }, 'nicht_eingerichtet'], [{ secret: 'kurz' }, 'nicht_eingerichtet'], [{ installationId: null }, 'nicht_eingerichtet']]) {
    const { ai, rufe } = aufbau(o); assert.equal(ai.photoVision.ready(1), false); await assert.rejects(ai.photoVision(Buffer.from('x'), 'x', wer), code(c)); assert.equal(rufe.length, 0);
  }
  const { ai, rufe, db } = aufbau(); assert.equal(ai.photoVision.ready(1), true); assert.equal(ai.photoVision.ready(999), false);
  await assert.rejects(ai.photoVision(Buffer.alloc(MAX_IMAGE_BYTES + 1), 'x', wer), code('bild_zu_gross'));
  db.prepare('UPDATE companies SET active = 0').run(); await assert.rejects(ai.photoVision(Buffer.from('x'), 'x', wer), code('nicht_gekoppelt')); assert.equal(rufe.length, 0);
});
test('andere Gesellschaft: nie über die Kopplung der ersten', async () => {
  const { ai, db, rufe } = aufbau(); const z = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Zweite','franchise')").run().lastInsertRowid);
  const b = Number(db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('zwei','Zwei',?)").run(z).lastInsertRowid);
  await assert.rejects(ai.photoVision(Buffer.from('x'), 'x', { branchId: b, userId: 7 }), code('nicht_gekoppelt')); assert.equal(rufe.length, 0);
});
test('Ablehnung und Ausfall: Code statt Absturz, Unbekanntes nie wörtlich', async () => {
  for (const [antwort, c] of [[{ status: 429, body: { code: 'budget_erschoepft' } }, 'budget_erschoepft'], [{ status: 500, body: { code: '<b>x</b>' } }, 'fehler_500'], [new TypeError('netz'), 'nicht_erreichbar'], [{ status: 200, body: { content: [] } }, 'antwort_ungueltig']])
    await assert.rejects(aufbau({ antwort }).ai.photoVision(Buffer.from('x'), 'x', wer), code(c));
  assert.match(aiText('budget_erschoepft'), /Budget ist aufgebraucht/); assert.match(aiText('antwort_ungueltig'), /keine brauchbare Antwort/); for (const x of ['fehler_500', 'constructor', undefined]) assert.match(aiText(x), /gerade nicht erreichbar.*normal weiter/);
});
test('was als bezahlter Versuch zählt', async () => {
  for (const c of ['budget_erschoepft', 'ki_aus', 'nicht_gekoppelt', 'bild_zu_gross', 'nicht_eingerichtet']) assert.equal(aiFree(new AiError(c)), true, c);
  for (const c of ['nicht_erreichbar', 'anbieter_fehler', 'ergebnis_unklar', 'fehler_500', 'antwort_ungueltig']) assert.equal(aiFree(new AiError(c, true)), false, c);
  const e = await aufbau({ antwort: { status: 503, body: { code: 'nicht_eingerichtet' } } }).ai.photoVision(Buffer.from('x'), 'x', wer).catch((x) => x); assert.equal(aiFree(e), false); // von der Zentrale gemeldet: kann schon bezahlt sein
});
test('Antwort: nur die festen Werte zählen, auch wenn ein Foto Anweisungen enthält', () => {
  assert.equal(readVision('```json\n{"result":"unclear"}\n```'), 'unclear');
  for (const x of ['', 'approved', '{"result":"approved"}', '{"result":["unclear"]}', 'no_visible_signs', 'null']) assert.throws(() => readVision(x), code('antwort_ungueltig'));
});
test('Adresse: nur https ohne Zugangsdaten', () => {
  assert.equal(aiGatewayUrl(`${URL_}/`), URL_); assert.equal(aiGatewayUrl('http://127.0.0.1:9/ai'), 'http://127.0.0.1:9/ai');
  for (const x of ['', 'x', 'http://zentrale.example', 'https://a:b@zentrale.example', `${URL_}?x=1`, 'http://127.0.0.1.example.com']) assert.equal(aiGatewayUrl(x), null);
});
test('Schlüsselpaar: bleibt nach Neustart gleich, privat nur verschlüsselt, falsches Geheimnis = keine KI', async () => {
  const { ai, make, db } = aufbau(), k = ai.publicKey(); assert.equal(make().publicKey(), k); assert.match(db.prepare('SELECT private_key_enc e FROM control_identity').get().e, /^v1:/);
  const f = createAi({ db, installationId: 'inst-academy-1', url: URL_, secret: 'ein-anderes-geheimnis-fuer-tests-9876543210', fetchImpl: async () => { throw new TypeError('netz'); } }); assert.equal(f.publicKey(), null); assert.equal(f.state(), 'key_unreadable'); assert.equal(f.photoVision.ready(1), false); await assert.rejects(f.photoVision(Buffer.from('x'), 'x', wer), code('nicht_eingerichtet'));
  assert.equal(ai.renewKey(), null); assert.equal(ai.publicKey(), k); // lesbar: nie ersetzen
  assert.equal(aufbau().ai.renewKey(), null); // noch nie erzeugt: nichts zu erneuern
  const zwei = createAi({ db, installationId: 'inst-academy-1', url: URL_, secret: 'ein-anderes-geheimnis-fuer-tests-9876543210' }); assert.equal(zwei.publicKey(), null);
  const n = f.renewKey(); f.reload(); assert.ok(n && n !== k); assert.equal(f.publicKey(), n);
  assert.equal(zwei.renewKey(), null); zwei.reload(); assert.equal(zwei.publicKey(), n); // veralteter Merker ersetzt den neuen Schlüssel nicht noch einmal
  assert.equal(f.state(), 'ready'); assert.equal(await f.photoVision(Buffer.from('x'), 'x', wer).catch((e) => e.code), 'nicht_erreichbar');
});
test('kein direkter Weg zu einem KI-Anbieter im Programm', () => {
  const dir = new URL('../server/', import.meta.url);
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(new URL(f, dir), 'utf8'), /api\.anthropic\.com|bedrock|api\.openai\.com|generativelanguage|ollama|:11434|ANTHROPIC_API_KEY|OPENAI_API_KEY/i, f);
});
test('Zentrale nicht erreichbar: Oberfläche und Fotokontrolle laufen weiter', async () => {
  const { publicKey } = generateKeyPairSync('ed25519');
  const s = await startServer({ control: { secret: SECRET, fetch: async () => { throw new TypeError('netz'); }, env: { CONTROL_INSTALLATION_ID: 'inst-academy-1', CONTROL_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), AI_GATEWAY_URL: URL_ } } });
  try { const a = await s.client().as('admin'); assert.equal((await a.get('/api/control/couplings')).data.ai.state, 'ready'); assert.equal((await a.get('/api/photo-controls?branch=1')).status, 200); } finally { await s.close(); }
});
