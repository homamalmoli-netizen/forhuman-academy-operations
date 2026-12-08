import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';
import { seedCalendar } from '../server/seed.js';

describe('Operationskalender Reinigung: früh/laufend/spät/wöchentlich/monatlich, Farbzonen, freigegebenes Mittel', () => {
  let srv, mgr, emp, adm;
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
    adm = await srv.client().as('admin');
  });
  after(() => srv.close());

  test('Kalender-Aufgaben in allen Rhythmen vorhanden; erneutes Ergänzen erzeugt keine Doppelten', async () => {
    const q = (sql, ...a) => srv.db.prepare(sql).all(...a);
    const cal = q("SELECT seed_key, shift, frequency, month_day, zone FROM task_templates WHERE branch_id = ? AND seed_key LIKE 'cal:%'", HALLE);
    assert.equal(cal.length, 18);
    for (const sh of ['open', 'run', 'close']) assert.ok(cal.some((c) => c.shift === sh && c.frequency === 'daily'), sh);
    assert.ok(cal.filter((c) => c.frequency === 'weekly').length >= 2);
    assert.ok(cal.filter((c) => c.frequency === 'monthly' && c.month_day).length >= 3);
    assert.ok(cal.filter((c) => !c.seed_key.startsWith('cal:lead') && !c.seed_key.startsWith('cal:mo-maint') && !c.seed_key.startsWith('cal:mo-damage')).every((c) => c.zone));
    seedCalendar(srv.db, HALLE);
    assert.equal(q("SELECT 1 FROM task_templates WHERE branch_id = ? AND seed_key LIKE 'cal:%'", HALLE).length, 18);
    // bestehende Reinigungsaufgaben bekommen eine Zone
    assert.equal(q("SELECT zone FROM task_templates WHERE branch_id = ? AND json_extract(title, '$.de') = 'Panierstation reinigen'", HALLE)[0].zone, 'raw_poultry');
    assert.equal(q("SELECT zone FROM task_templates WHERE branch_id = ? AND json_extract(title, '$.de') = 'Toiletten prüfen und reinigen'", HALLE)[0].zone, 'wc');
    // Spülbecken: Tagesabschluss mit Pflichtfoto, zusätzlich im Betrieb sauber halten
    const sink = q("SELECT requires_photo, zone FROM task_templates WHERE branch_id = ? AND json_extract(title, '$.de') = 'Spülbecken reinigen'", HALLE)[0];
    assert.deepEqual([sink.requires_photo, sink.zone], [1, 'food_contact']);
    assert.ok(cal.some((c) => c.seed_key === 'cal:run-sinks' && c.shift === 'run'));
    const sinkSop = q("SELECT COUNT(*) n FROM task_templates t JOIN sops s ON s.id = t.sop_id WHERE t.branch_id = ? AND s.code = 'hb-spuelbecken'", HALLE)[0].n;
    assert.equal(sinkSop, 2, 'beide Spülbecken-Aufgaben verlinken die Anleitung');
    // Hinweise ohne erfundene Werte (keine Prozent-/ml-/Minutenangaben)
    const hints = q("SELECT hint FROM task_templates WHERE seed_key LIKE 'cal:%'").map((r) => JSON.parse(r.hint).de).join(' ');
    assert.doesNotMatch(hints, /\d+\s*(%|ml|min|°)/);
  });

  test('Farbschema legt die Leitung fest – ohne Vorgabe, jede Zone eigene Farbe', async () => {
    let c = (await emp.get(`/api/cleaning/colors?branch=${HALLE}`)).data;
    assert.deepEqual(Object.values(c.scheme), [null, null, null, null]);
    assert.equal((await emp.req('PUT', '/api/cleaning/colors', { branch: HALLE, scheme: { wc: 'red' } })).status, 403);
    assert.equal((await mgr.req('PUT', '/api/cleaning/colors', { branch: HALLE, scheme: { wc: 'pink' } })).data.error, 'color');
    assert.equal((await mgr.req('PUT', '/api/cleaning/colors', { branch: HALLE, scheme: { wc: 'red', raw_poultry: 'red' } })).data.error, 'color_twice');
    assert.equal((await mgr.req('PUT', '/api/cleaning/colors', { branch: HALLE, scheme: { raw_poultry: 'red', food_contact: 'blue', general: 'green', wc: 'yellow' } })).status, 200);
    await emp.get(`/api/shift/next?branch=${HALLE}&shift=close`);
    const cl = (await emp.get(`/api/cleaning?branch=${HALLE}`)).data.tasks;
    const pan = cl.find((t) => t.title === 'Panierstation reinigen');
    assert.equal(pan.zone, 'raw_poultry'); assert.equal(pan.zone_color, 'red');
  });

  test('Freigegebenes Mittel zeigt Dosierung & Co.; Entwurf nur Name; Foto nur als Anleitungsfoto', async () => {
    const prods = (await adm.get('/api/cleaning-products')).data;
    const p = prods[0];
    const tpl = srv.db.prepare("SELECT id FROM task_templates WHERE branch_id = ? AND seed_key = 'cal:open-surfaces'").get(HALLE).id;
    assert.equal((await mgr.req('PATCH', `/api/templates/${tpl}`, { zone: 'xx' })).data.error, 'zone');
    assert.equal((await mgr.req('PATCH', `/api/templates/${tpl}`, { cleaning_product_id: p.id })).status, 200);
    await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`);
    const occ = srv.db.prepare('SELECT id FROM task_occurrences WHERE template_id = ?').get(tpl).id;
    let t = (await emp.get(`/api/tasks/${occ}`)).data;
    assert.equal(t.product.approved, false); assert.equal(t.product.dosage, undefined); assert.equal(t.zone, 'food_contact');
    const evidence = await emp.photo(HALLE);
    assert.equal((await adm.req('PUT', `/api/cleaning-products/${p.id}`, { image_media_id: evidence })).data.error, 'media');
    const img = await adm.photo(HALLE, 'sop');
    await adm.req('PUT', `/api/cleaning-products/${p.id}`, { image_media_id: img, application: 'DEMO laut Etikett', dosage: 'DEMO laut Etikett', contact_time: 'DEMO laut SDB', ppe: 'DEMO laut SDB', sds_url: 'https://example.com/demo-sdb.pdf' });
    assert.equal((await adm.post(`/api/cleaning-products/${p.id}/approve`, {})).status, 200);
    t = (await emp.get(`/api/tasks/${occ}`)).data;
    assert.equal(t.product.approved, true); assert.equal(t.product.dosage, 'DEMO laut Etikett');
    assert.equal(t.product.image_media_id, null, 'Produktfoto erst nach Freigabe in der Medienverwaltung');
    await adm.req('PATCH', `/api/admin/media/${img}`, { title: 'Produktfoto', source: 'Herstellerfoto (fiktiv)' });
    await adm.post(`/api/admin/media/${img}/review`, { approve: true, no_people: true });
    t = (await emp.get(`/api/tasks/${occ}`)).data;
    assert.equal(t.product.image_media_id, img);
  });
});
