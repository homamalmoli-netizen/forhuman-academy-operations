import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';

// Inventur → Bestellliste → an METRO weiterleiten; Reichweite aus echten Zählungen; Artikelliste per CSV (fiktive Demo-Artikel)
describe('Inventur, Reichweite und Bestellliste', () => {
  let srv, mgr, emp, list;
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
  const count = (itemId, qty, daysAgo) => {
    const run = Number(srv.db.prepare("INSERT INTO control_runs (list_id, branch_id, due_date, due_time, due_at, status, completed_at) VALUES (?,?,?,'08:00',?,'done',?)")
      .run(list, HALLE, iso(daysAgo).slice(0, 10), iso(daysAgo), iso(daysAgo)).lastInsertRowid);
    srv.db.prepare('INSERT INTO control_run_lines (run_id, item_id, qty) VALUES (?,?,?)').run(run, itemId, qty);
  };
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
    list = srv.db.prepare('SELECT id FROM control_lists WHERE branch_id = ? ORDER BY position LIMIT 1').get(HALLE).id;
  });
  after(() => srv.close());

  test('Artikelliste hochladen: neu anlegen, per Artikelnummer aktualisieren, fehlerhafte Datei wird ganz abgelehnt', async () => {
    const csv = 'Artikel;Einheit;Minimum;Ziel;Lieferant;Artikelnummer;EAN;Gebinde\n"DEMO Pommes 9 kg";Karton;3;8;METRO;DEMO-001;4000000000001;9 kg\nDEMO Ketchup Portionen;Karton;;4;METRO;DEMO-002;;180 × 15 ml';
    assert.equal((await emp.post(`/api/controls/lists/${list}/import`, { csv })).status, 403);
    const r = (await mgr.post(`/api/controls/lists/${list}/import`, { csv })).data;
    assert.deepEqual(r, { created: 2, updated: 0 });
    const it = srv.db.prepare("SELECT * FROM control_items WHERE article_no = 'DEMO-001'").get();
    assert.equal(it.min_qty, 3); assert.equal(it.target_qty, 8); assert.equal(it.ean, '4000000000001'); assert.equal(it.supplier, 'METRO');
    assert.deepEqual((await mgr.post(`/api/controls/lists/${list}/import`, { csv: 'Artikel;Einheit;Minimum;Artikelnummer\nDEMO Pommes neu;Karton;4;DEMO-001' })).data, { created: 0, updated: 1 });
    assert.equal(srv.db.prepare("SELECT target_qty FROM control_items WHERE article_no = 'DEMO-001'").get().target_qty, 8, 'leere Zelle ändert nichts');
    const badCsv = await mgr.post(`/api/controls/lists/${list}/import`, { csv: 'Artikel;Einheit;EAN\nA;Stück;12\nB;Stück;' });
    assert.equal(badCsv.data.error, 'csv_rows');
    assert.equal(srv.db.prepare("SELECT 1 FROM control_items WHERE name = 'B'").get(), undefined, 'nichts teilweise importiert');
    assert.equal((await mgr.post(`/api/controls/lists/${list}/import`, { csv: 'Name;Menge\nx;1' })).data.error, 'csv');
  });

  test('Reichweite: Verbrauch aus zwei Zählungen, Artikel kommt bei zu kurzer Reichweite auf die Liste', async () => {
    const id = srv.db.prepare("SELECT id FROM control_items WHERE article_no = 'DEMO-002'").get().id;
    count(id, 20, 6);
    count(id, 14, 4); // 3 pro Tag
    const o = (await mgr.get(`/api/stock/overview?branch=${HALLE}`)).data.items.find((x) => x.id === id);
    assert.equal(o.qty, 14); assert.equal(o.per_day, 3); assert.equal(o.days_left, 4.7);
    let r = (await mgr.get(`/api/stock/reorder?branch=${HALLE}`)).data;
    assert.equal(Object.values(r.groups).flat().some((x) => x.item_id === id), false, 'ohne Reichweiten-Ziel und über Minimum: nicht auf der Liste');
    assert.equal((await mgr.req('PUT', '/api/stock/settings', { branch: HALLE, cover_days: 99 })).data.error, 'cover_days');
    await mgr.req('PUT', '/api/stock/settings', { branch: HALLE, cover_days: 7 });
    r = (await mgr.get(`/api/stock/reorder?branch=${HALLE}`)).data;
    const line = r.groups.METRO.find((x) => x.item_id === id);
    assert.equal(line.level, 'cover'); assert.equal(line.suggest, 7, '3/Tag × 7 Tage − 14 Ist');
    assert.equal((await emp.get(`/api/stock/overview?branch=${HALLE}`)).status, 403);
  });

  test('Modul ein-/ausschaltbar (nur Betreiber): aus → keine Lagerübersicht, keine Bestellliste, kein Import', async () => {
    const adm = await srv.client().as('admin');
    assert.equal((await mgr.req('PUT', '/api/purchasing/module', { branch: HALLE, on: false })).status, 403);
    assert.equal((await adm.req('PUT', '/api/purchasing/module', { branch: HALLE, on: false })).status, 200);
    assert.equal((await mgr.get(`/api/purchasing/module?branch=${HALLE}`)).data.on, false);
    for (const r of [await mgr.get(`/api/stock/overview?branch=${HALLE}`), await mgr.get(`/api/stock/orderlist?branch=${HALLE}&supplier=METRO`),
      await mgr.post(`/api/controls/lists/${list}/import`, { csv: 'Artikel;Einheit\nx;Stück' })]) assert.equal(r.data.error, 'module_off');
    assert.equal((await mgr.get(`/api/stock/reorder?branch=${HALLE}`)).data.purchasing, false, 'Kontrolllisten/Nachbestellliste bleiben, nur ohne Bestellmodul');
    await adm.req('PUT', '/api/purchasing/module', { branch: HALLE, on: true });
    assert.equal((await mgr.get(`/api/stock/overview?branch=${HALLE}`)).status, 200);
  });

  test('Bestellliste für METRO: Text mit Kundennummer und Artikelnummern, ohne Preise; alle als bestellt erfassen', async () => {
    assert.equal((await mgr.req('PUT', '/api/suppliers', { branch: HALLE, name: 'METRO', email: 'kein-mail' })).data.error, 'email');
    await mgr.req('PUT', '/api/suppliers', { branch: HALLE, name: 'METRO', email: 'bestellung@example.com', customer_no: 'DEMO-KD-0001' });
    const pid = srv.db.prepare("SELECT id FROM control_items WHERE article_no = 'DEMO-001'").get().id;
    count(pid, 1, 1); // unter Minimum 4
    const d = (await mgr.get(`/api/stock/orderlist?branch=${HALLE}&supplier=METRO`)).data;
    assert.equal(d.supplier.email, 'bestellung@example.com');
    assert.match(d.text, /Kundennummer: DEMO-KD-0001/);
    assert.match(d.text, /DEMO Pommes neu – Art\.-Nr\. DEMO-001 – 7 Karton \(9 kg\)/);
    assert.doesNotMatch(d.text, /€|EUR|Preis/);
    const lines = d.lines.map((l) => ({ item_id: l.item_id, qty: l.suggest }));
    assert.equal((await emp.post('/api/stock/orders/bulk', { branch: HALLE, supplier: 'METRO', lines })).status, 403);
    assert.equal((await mgr.post('/api/stock/orders/bulk', { branch: HALLE, supplier: 'METRO', lines: [{ item_id: pid, qty: 0 }] })).data.error, 'qty');
    const ok = (await mgr.post('/api/stock/orders/bulk', { branch: HALLE, supplier: 'METRO', lines })).data;
    assert.equal(ok.ids.length, lines.length);
    const after = (await mgr.get(`/api/stock/orderlist?branch=${HALLE}&supplier=METRO`)).data;
    assert.equal(after.lines.length, 0, 'bereits bestellt → nichts mehr offen');
    const open = (await emp.get(`/api/stock/orders/open?branch=${HALLE}`)).data;
    assert.ok(open.some((x) => x.name === 'DEMO Pommes neu'), 'Wareneingang sieht die Bestellung');
  });
});
