import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';

describe('Warenverlust und Ölkosten', () => {
  let srv, mgr, emp, adm, item;
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
    adm = await srv.client().as('admin');
    item = srv.db.prepare('SELECT * FROM items WHERE active = 1 ORDER BY id LIMIT 1').get();
  });
  after(() => srv.close());

  test('Erfassung: Pflichtfelder, Foto bei verdorbener Ware, unbekannter Preis bleibt unbekannt (nicht 0)', async () => {
    assert.equal((await emp.post('/api/waste', { branch: HALLE, item_id: item.id, qty: 0, reason: 'dropped' })).data.error, 'qty');
    assert.equal((await emp.post('/api/waste', { branch: HALLE, item_id: item.id, qty: 2, reason: 'xx' })).data.error, 'reason');
    assert.equal((await emp.post('/api/waste', { branch: HALLE, item_id: item.id, qty: 2, reason: 'spoiled' })).data.error, 'photo');
    assert.equal((await emp.post('/api/waste', { branch: HALLE, item_id: item.id, qty: 2, reason: 'spoiled', media_id: await emp.photo(HALLE) })).status, 200);
    assert.equal((await emp.post('/api/waste', { branch: HALLE, item_name: 'DEMO Freitext', qty: 1.5, unit: 'kg', reason: 'overproduction' })).status, 200);
    const s = (await mgr.get(`/api/waste/summary?branch=${HALLE}&period=day`)).data.branches[0].current;
    assert.equal(s.entries, 2); assert.equal(s.value_cents, 0); assert.equal(s.unknown_price_entries, 2);
  });

  test('Preise nur für die Leitung; Wert = Menge × Preis zum Zeitpunkt; Mitarbeiter sehen keine Preise', async () => {
    assert.equal((await emp.get(`/api/prices?branch=${HALLE}`)).status, 403);
    assert.equal((await mgr.req('PUT', `/api/prices/${item.id}`, { branch: HALLE, price: '' })).data.error, 'price');
    assert.equal((await mgr.req('PUT', `/api/prices/${item.id}`, { branch: HALLE, price: '2,50' })).status, 200);
    assert.equal((await mgr.get(`/api/prices?branch=${HALLE}`)).data.find((i) => i.id === item.id).price_cents, 250);
    await emp.post('/api/waste', { branch: HALLE, item_id: item.id, qty: 4, reason: 'expired' });
    const s = (await mgr.get(`/api/waste/summary?branch=${HALLE}&period=week`)).data.branches[0].current;
    assert.equal(s.value_cents, 1000); assert.equal(s.unknown_price_entries, 2);
    const mine = (await emp.get(`/api/waste?branch=${HALLE}`)).data;
    assert.ok(mine.length === 3 && mine.every((r) => r.value_cents === undefined && r.price_cents === undefined));
    assert.ok((await mgr.get(`/api/waste?branch=${HALLE}`)).data.some((r) => r.value_cents === 1000));
    const all = (await adm.get('/api/waste/summary?period=month')).data;
    assert.equal(all.branches.length, 2);
    assert.ok(all.branches[0].previous);
  });

  test('Kühlungsausfall meldet sofort kritisch', async () => {
    await emp.post('/api/waste', { branch: HALLE, item_id: item.id, qty: 1, reason: 'cooling_failure', media_id: await emp.photo(HALLE) });
    assert.ok(srv.db.prepare("SELECT 1 FROM notifications WHERE kind = 'critical' AND message LIKE 'Warenverlust durch Kühlungsausfall%'").get());
  });

  test('Ölkosten: Liter je Fritteuse, Kosten aus Ölpreis; ohne Preis unbekannt', async () => {
    const f = srv.db.prepare('SELECT id FROM fryers WHERE branch_id = ? AND blocked = 0 LIMIT 1').get(HALLE);
    srv.db.prepare('UPDATE fryers SET course_id = NULL WHERE id = ?').run(f.id); // Qualifikation ist nicht Gegenstand dieses Tests
    const ev = await mgr.post(`/api/oil/${f.id}/event`, { type: 'topup', quantity_l: 3 });
    assert.equal(ev.status, 200, JSON.stringify(ev.data));
    let c = (await mgr.get(`/api/oil/costs?branch=${HALLE}`)).data.branches[0];
    assert.equal(c.current.litres, 3); assert.equal(c.current.cost_cents, 0); assert.equal(c.current.unknown_price_litres, 3);
    assert.equal((await emp.req('PUT', '/api/oil/price', { branch: HALLE, price_per_l: 2 })).status, 403);
    assert.equal((await mgr.req('PUT', '/api/oil/price', { branch: HALLE, price_per_l: '2,20', valid_from: '2026-01-01' })).status, 200);
    c = (await mgr.get(`/api/oil/costs?branch=${HALLE}`)).data.branches[0];
    assert.equal(c.current.cost_cents, 660); assert.equal(c.current.unknown_price_litres, 0); assert.equal(c.price_cents_per_l, 220);
    assert.equal(c.current.fryers[0].topups, 1);
  });
});
