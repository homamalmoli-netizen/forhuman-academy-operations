import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';

// Issue #20, Auftrag 08.12.: Admin pflegt jede Aufgabe vollständig; jede Aufgabe verlinkt Anleitung und Schulung
describe('Aufgaben vollständig bearbeitbar, mit Anleitung und Schulung', () => {
  let srv, adm, mgr, mgrL, emp;
  before(async () => {
    srv = await startServer({ demo: true });
    adm = await srv.client().as('admin');
    mgr = await srv.client().as('manager_halle');
    mgrL = await srv.client().as('manager_leuna');
    emp = await srv.client().as('employee_halle');
  });
  after(() => srv.close());

  test('Neu anlegen mit DE/AR, Anleitung und Schulungslektion; Mitarbeiter sieht beide Links', async () => {
    const sop = srv.db.prepare("SELECT id FROM sops WHERE code = 'SOP-HANDS'").get();
    const mod = srv.db.prepare('SELECT id FROM train_modules ORDER BY id LIMIT 1').get();
    const r = await mgr.post('/api/templates', { branch: HALLE, shift: 'open', title_de: 'Testaufgabe Hände', title_ar: 'مهمة تجريبية', hint_de: 'Kurz erklären', hint_ar: 'شرح قصير',
      sop_id: sop.id, train_module_id: mod.id, category: 'hygiene', icon: 'hands', requires_photo: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const opts = (await mgr.get(`/api/templates/${r.data.id}`)).data;
    assert.equal(opts.template.title.ar, 'مهمة تجريبية');
    assert.equal(opts.template.sop_id, sop.id);
    assert.equal(opts.template.train_module_id, mod.id);
    assert.ok(opts.sops.length && opts.modules.length);
    await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`);
    const occ = srv.db.prepare('SELECT id FROM task_occurrences WHERE template_id = ? ORDER BY id DESC LIMIT 1').get(r.data.id);
    assert.ok(occ, 'Aufgabe wurde für heute erzeugt');
    const de = (await emp.get(`/api/tasks/${occ.id}?lang=de`)).data;
    assert.equal(de.title, 'Testaufgabe Hände');
    assert.equal(de.sop_id, sop.id);
    assert.equal(de.training.id, mod.id);
    assert.equal((await emp.get(`/api/tasks/${occ.id}?lang=ar`)).data.title, 'مهمة تجريبية');
  });

  test('Ändern: Schicht, Häufigkeit, Wochentage, Station; Prüfungen der Eingaben', async () => {
    const t = srv.db.prepare('SELECT id FROM task_templates WHERE branch_id = ? ORDER BY id LIMIT 1').get(HALLE);
    const st = srv.db.prepare('SELECT id FROM stations WHERE branch_id = ? LIMIT 1').get(HALLE);
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { shift: 'close', frequency: 'weekly', weekdays: '531', station_id: st.id })).status, 200);
    const row = srv.db.prepare('SELECT shift, frequency, weekdays, station_id FROM task_templates WHERE id = ?').get(t.id);
    assert.deepEqual({ ...row }, { shift: 'close', frequency: 'weekly', weekdays: '135', station_id: st.id });
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { title_de: '  ' })).data.error, 'title_de');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { frequency: 'monthly', month_day: '' })).data.error, 'month_day');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { weekdays: '' })).data.error, 'weekdays');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { icon: '<svg>' })).data.error, 'icon');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { sop_id: 999999 })).data.error, 'sop_id');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { train_module_id: 999999 })).data.error, 'train_module_id');
    assert.equal((await mgr.req('PATCH', `/api/templates/${t.id}`, { limit_max: 4 })).data.error, 'limit_source');
    await mgr.req('PATCH', `/api/templates/${t.id}`, { title_ar: 'x' });
    await mgr.req('PATCH', `/api/templates/${t.id}`, { title_ar: '' });
    assert.equal(JSON.parse(srv.db.prepare('SELECT title FROM task_templates WHERE id = ?').get(t.id).title).ar, undefined);
  });

  test('Rechte: Mitarbeiter und andere Filiale dürfen nicht bearbeiten, Betreiber schon', async () => {
    const t = srv.db.prepare('SELECT id FROM task_templates WHERE branch_id = ? ORDER BY id LIMIT 1').get(HALLE);
    assert.equal((await emp.req('PATCH', `/api/templates/${t.id}`, { title_de: 'x' })).status, 403);
    assert.equal((await mgrL.req('PATCH', `/api/templates/${t.id}`, { title_de: 'x' })).status, 403);
    assert.equal((await emp.get(`/api/templates/${t.id}`)).status, 403);
    assert.equal((await adm.req('PATCH', `/api/templates/${t.id}`, { hint_de: 'Betreiber darf' })).status, 200);
  });

  test('Pflichtfotokontrolle eingeschaltet: Leitung ändert den Bereich kontrollierter Aufgaben nicht, der Betreiber schon', async () => {
    const neu = async (category) => (await adm.post('/api/templates', { branch: HALLE, shift: 'open', title_de: 'Test Bereich ' + category, category })).data.id;
    const putz = await neu('cleaning'), pest = await neu('pest'), routine = await neu('routine');
    const bereich = (id) => srv.db.prepare('SELECT category FROM task_templates WHERE id = ?').get(id).category;
    assert.equal((await mgr.patch(`/api/templates/${putz}`, { category: 'hygiene' })).status, 200); // Kontrolle aus: wie bisher
    assert.equal((await mgr.patch(`/api/templates/${putz}`, { category: 'cleaning' })).status, 200);
    assert.equal((await adm.req('PUT', '/api/photo-controls/config', { branch: HALLE, enabled: true, views: 4 })).status, 200);
    for (const [id, von, nach] of [[putz, 'cleaning', 'routine'], [pest, 'pest', 'routine'], [pest, 'pest', 'cleaning']]) {
      const r = await mgr.patch(`/api/templates/${id}`, { category: nach, title_de: 'Umbenannt' });
      assert.equal(r.status, 403); assert.equal(r.data.error, 'photo_control_locked');
      assert.equal(bereich(id), von);
    }
    assert.equal((await mgr.patch(`/api/templates/${putz}`, { category: 'cleaning', title_de: 'Neuer Titel' })).status, 200); // Formular schickt den Bereich unverändert mit
    assert.equal((await mgr.patch(`/api/templates/${routine}`, { category: 'cleaning' })).status, 200); // in die Kontrolle hinein geht
    assert.equal((await adm.patch(`/api/templates/${putz}`, { category: 'routine' })).status, 200);
    await adm.req('PUT', '/api/photo-controls/config', { branch: HALLE, enabled: false, views: 4 });
  });
});
