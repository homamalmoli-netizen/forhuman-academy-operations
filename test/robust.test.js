import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startServer } from './helpers.js';

const roh = (base, path, headers = {}) => new Promise((ok, no) => { const u = new URL(base); request({ host: u.hostname, port: u.port, path, headers, timeout: 5000 }, (r) => { r.resume(); r.on('end', () => ok(r.statusCode)); }).on('timeout', function () { this.destroy(new Error('keine Antwort')); }).on('error', no).end(); });

test('unlesbare Adresse oder unlesbares Cookie: klare Antwort, der Server läuft weiter', { timeout: 20_000 }, async () => {
  const s = await startServer();
  try {
    assert.equal(await roh(s.base, '//'), 400);
    assert.equal(await roh(s.base, '/api/config', { cookie: 'a=%zz; b=%' }), 200);
    assert.equal(await roh(s.base, '/api/me', { cookie: 'fh_session=%zz' }), 401);
    const a = await s.client().as('admin');
    a.cookie += '; fremd=%zz'; assert.equal((await a.get('/api/me')).status, 200); // ein fremdes kaputtes Cookie meldet niemanden ab
    assert.equal(await roh(s.base, '/api/config'), 200);
  } finally { await s.close(); }
});
