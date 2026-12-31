// Client-IP hinter dem lokalen nginx: Sperren gelten je Person, nicht für alle; gefälschte Header bleiben wirkungslos.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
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
