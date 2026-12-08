import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';

// Issue #20, Auftrag 08.12.: Material und METRO-Reinigungsmittel je Aufgabe, Produktfotos erst nach Freigabe
describe('Material je Aufgabe', () => {
  let srv, adm, mgr, emp;
  before(async () => {
    srv = await startServer({ demo: true });
    adm = await srv.client().as('admin');
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
  });
  after(() => srv.close());

  test('Betreiber legt Material an (DE/AR, Farbe, METRO), Leitung ordnet zu, Mitarbeiter sieht es bei der Aufgabe', async () => {
    assert.equal((await mgr.post('/api/materials', { name_de: 'Tuch' })).status, 403);
    assert.equal((await adm.post('/api/materials', { name_de: '' })).data.error, 'name_de');
    assert.equal((await adm.post('/api/materials', { name_de: 'Tuch', kind: 'rakete' })).data.error, 'kind');
    assert.equal((await adm.post('/api/materials', { name_de: 'Tuch', color: 'pink' })).data.error, 'color');
    const ev = await emp.photo(HALLE);
    assert.equal((await adm.post('/api/materials', { name_de: 'Tuch', image_media_id: ev })).data.error, 'image_media_id');
    const img = await adm.photo(HALLE, 'sop');
    const m1 = (await adm.post('/api/materials', { name_de: 'Mikrofasertuch blau (Demo)', name_ar: 'قطعة قماش زرقاء', kind: 'cloth', color: 'blue', zone: 'food_contact',
      supplier: 'METRO', article_no: 'DEMO-0001', note_de: 'Nur für Lebensmittelkontakt', image_media_id: img })).data.id;
    const m2 = (await adm.post('/api/materials', { name_de: 'Spülbürste (Demo)', kind: 'brush' })).data.id;
    const t = srv.db.prepare('SELECT id FROM task_templates WHERE branch_id = ? ORDER BY id LIMIT 1').get(HALLE);
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { material_ids: [m1, m2, 99999] })).data.error, 'material_ids');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { material_ids: [m1, m2] })).status, 200);
    assert.deepEqual((await mgr.get(`/api/templates/${t.id}`)).data.template.material_ids.sort(), [m1, m2].sort());
    await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`);
    const occ = srv.db.prepare('SELECT id FROM task_occurrences WHERE template_id = ? ORDER BY id DESC LIMIT 1').get(t.id);
    let task = (await emp.get(`/api/tasks/${occ.id}?lang=ar`)).data;
    const cloth = task.materials.find((x) => x.id === m1);
    assert.equal(cloth.name, 'قطعة قماش زرقاء');
    assert.equal(cloth.supplier, 'METRO'); assert.equal(cloth.color, 'blue');
    assert.equal(cloth.image_media_id, null, 'Foto erst nach Freigabe');
    await adm.req('PATCH', `/api/admin/media/${img}`, { title: 'Tuch', source: 'Produktfoto Händler (fiktiv)' });
    await adm.post(`/api/admin/media/${img}/review`, { approve: true, no_people: true });
    task = (await emp.get(`/api/tasks/${occ.id}?lang=de`)).data;
    assert.equal(task.materials.find((x) => x.id === m1).image_media_id, img);
    await adm.req('PUT', `/api/materials/${m2}`, { active: false });
    task = (await emp.get(`/api/tasks/${occ.id}?lang=de`)).data;
    assert.equal(task.materials.some((x) => x.id === m2), false);
    assert.equal((await emp.get('/api/materials')).data.some((x) => x.id === m2), false);
    assert.equal((await adm.get('/api/materials')).data.find((x) => x.id === m1).used, 1);
  });

  test('Reinigungsmittel: Bezugsquelle (METRO) speicherbar', async () => {
    const p = (await adm.post('/api/cleaning-products', { name: 'Demo-Reiniger' })).data.id;
    await adm.req('PUT', `/api/cleaning-products/${p}`, { supplier: 'METRO' });
    assert.equal(srv.db.prepare('SELECT supplier FROM cleaning_products WHERE id = ?').get(p).supplier, 'METRO');
  });
});
