// Client-IP hinter dem lokalen nginx: Sperren gelten je Person, nicht für alle; gefälschte Header bleiben wirkungslos.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { startServer } from './helpers.js';
import * as app from '../server/app.js';

const mail = { origin: 'https://academy.example.invalid', send: async () => {} };
const redeem = async (srv, headers) => (await srv.client().req('POST', '/api/invite/redeem', { code: 'AAAA-AAAA-AAAA', password: 'fiktives-passwort' }, { headers })).status;
const verify = async (srv, headers) => (await srv.client().req('POST', '/api/registration/verify', { token: 'x' }, { headers })).status;

describe('Mit vertrautem lokalem Proxy (TRUST_LOCAL_PROXY=1)', () => {
  let srv;
  before(async () => { srv = await startServer({ registrationMail: mail, trustLocalProxy: true }); });
  after(() => srv.close());

  test('falsche Codes sperren nur die eigene Adresse, nicht Aktivierung/Reset für alle', async () => {
    for (let i = 0; i < 8; i++) assert.equal(await redeem(srv, { 'x-real-ip': '203.0.113.7' }), 400);
    assert.equal(await redeem(srv, { 'x-real-ip': '203.0.113.7' }), 429);
    assert.equal(await redeem(srv, { 'x-real-ip': '203.0.113.8' }), 400);
    // vom Client mitgeschicktes X-Forwarded-For hebt die Sperre nicht auf
    assert.equal(await redeem(srv, { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' }), 429);
  });

  test('Registrierung: Stundenlimit gilt je Adresse', async () => {
    for (let i = 0; i < 30; i++) assert.equal(await verify(srv, { 'x-real-ip': '203.0.113.7' }), 400);
    assert.equal(await verify(srv, { 'x-real-ip': '203.0.113.7' }), 429);
    assert.equal(await verify(srv, { 'x-real-ip': '203.0.113.8' }), 400);
  });
});

describe('Alle übrigen Grenzen zählen ebenso je Adresse', () => {
  let srv;
  before(async () => {
    const key = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    srv = await startServer({ registrationMail: mail, trustLocalProxy: true, control: { env: { CONTROL_INSTALLATION_ID: 'inst-academy-1', CONTROL_PUBLIC_KEY: key }, secret: 'fiktives-geheimnis-nur-fuer-tests-123456' } });
  });
  after(() => srv.close());
  const bis429 = async (n, status, f) => { for (let i = 0; i < n; i++) assert.equal(await f('203.0.113.7'), status); assert.equal(await f('203.0.113.7'), 429); assert.equal(await f('203.0.113.8'), status); };

  test('Anmeldung', () => bis429(8, 401, async (ip) => (await srv.client().req('POST', '/api/login', { username: 'demo.admin', password: 'falsch-fiktiv' }, { headers: { 'x-real-ip': ip } })).status));
  test('Antrag auf Registrierung', () => { let n = 0; return bis429(12, 200, async (ip) => (await srv.client().req('POST', '/api/registration', { name: 'Fiktive Person', email: `p${++n}@example.invalid`, lang: 'de' }, { headers: { 'x-real-ip': ip } })).status); });
  test('Abgelehnte Aufrufe der Zentrale', () => bis429(20, 401, async (ip) => (await srv.client().req('GET', '/api/control/v1/health', undefined, { headers: { 'x-real-ip': ip } })).status));
});

describe('IPv6: Sperre je /64', () => {
  let srv;
  before(async () => { srv = await startServer({ registrationMail: mail, trustLocalProxy: true }); });
  after(() => srv.close());

  test('Adresswechsel im selben /64 umgeht die Sperren nicht, anderes /64 bleibt frei', async () => {
    for (let i = 1; i <= 8; i++) assert.equal(await redeem(srv, { 'x-real-ip': `2001:db8:0:1::${i}` }), 400);
    assert.equal(await redeem(srv, { 'x-real-ip': '2001:db8:0:1:ffff:1:2:3' }), 429);
    assert.equal(await redeem(srv, { 'x-real-ip': '2001:db8:0:2::1' }), 400);
    for (let i = 1; i <= 30; i++) assert.equal(await verify(srv, { 'x-real-ip': `2001:db8:0:1::${i}` }), 400);
    assert.equal(await verify(srv, { 'x-real-ip': '2001:db8:0:1:ffff:1:2:3' }), 429);
  });

  test('limitIp: Schreibweisen, IPv4-mapped, IPv4 unverändert', () => {
    for (const a of ['2001:db8:0:1::7', '2001:DB8:0:1:0:0:0:7', '2001:0db8:0000:0001:ffff::1.2.3.4']) assert.equal(app.limitIp(a), '2001:db8:0:1::/64');
    assert.equal(app.limitIp('fe80::1%eth0'), 'fe80:0:0:0::/64');
    assert.equal(app.limitIp('::1'), '0:0:0:0::/64');
    for (const a of ['198.51.100.5', '::ffff:198.51.100.5', '::FFFF:c633:6405', '0:0:0:0:0:ffff:198.51.100.5']) assert.equal(app.limitIp(a), '198.51.100.5');
    assert.notEqual(app.limitIp('::ffff:198.51.100.5'), app.limitIp('::ffff:198.51.100.6'));
    assert.equal(app.limitIp(''), '');
  });
});

describe('Ohne Freigabe (Standard)', () => {
  let srv;
  before(async () => { srv = await startServer({ registrationMail: mail }); });
  after(() => srv.close());

  test('wechselnde X-Real-IP umgeht die Sperren nicht', async () => {
    for (let i = 0; i < 8; i++) assert.equal(await redeem(srv, { 'x-real-ip': `203.0.113.${i + 20}` }), 400);
    assert.equal(await redeem(srv, { 'x-real-ip': '203.0.113.99' }), 429);
    for (let i = 0; i < 30; i++) assert.equal(await verify(srv, { 'x-real-ip': `203.0.113.${i + 20}` }), 400);
    assert.equal(await verify(srv, { 'x-real-ip': '203.0.113.99' }), 429);
  });
});

describe('clientIp', () => {
  const ip = (remoteAddress, header, trust = true) => app.clientIp({ socket: { remoteAddress }, headers: header === undefined ? {} : { 'x-real-ip': header } }, trust);
  test('Header zählt nur bei Verbindung vom eigenen Rechner', () => {
    for (const local of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(ip(local, '203.0.113.7'), '203.0.113.7');
    assert.equal(ip('127.0.0.1', '2001:db8::7'), '2001:db8::7');
    // direkt von außen oder aus dem lokalen Netz: gefälschter Header wird ignoriert
    for (const remote of ['198.51.100.5', '192.168.1.20', '::ffff:198.51.100.5', '2001:db8::5']) assert.equal(ip(remote, '203.0.113.7'), remote);
    assert.equal(ip('127.0.0.1', '203.0.113.7', false), '127.0.0.1');
  });
  test('fehlender, mehrfacher oder ungültiger Header: Verbindungsadresse', () => {
    for (const h of [undefined, '', 'unsinn', '203.0.113.7, 198.51.100.1', '203.0.113.7:1234']) assert.equal(ip('127.0.0.1', h), '127.0.0.1');
  });
});
