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
    srv.db.prepare("DELETE FROM branch_settings WHERE key = 'strict_photos'").run();
  });

  test('Pflichtfotokontrolle eingeschaltet: auch Ausschalten, Rhythmus und Rolle ändert nur der Betreiber; Ersatz mit gleichem Namen wird gemeldet', async () => {
    const neu = async (c, body) => (await c.post('/api/templates', { branch: HALLE, shift: 'open', ...body })).data;
    const id = (await neu(adm, { title_de: 'Kühlraum putzen Test', category: 'cleaning' })).id, frei = (await neu(adm, { title_de: 'Freie Aufgabe Test', category: 'routine' })).id;
    const zeile = () => srv.db.prepare('SELECT * FROM task_templates WHERE id = ?').get(id), hinweise = () => srv.db.prepare("SELECT message, audience, user_id FROM notifications WHERE kind = 'photo_control'").all();
    await neu(mgr, { title_de: 'Kühlraum putzen Test', category: 'routine' }); // Kontrolle aus: kein Hinweis
    assert.equal(hinweise().length, 0);
    await adm.req('PUT', '/api/photo-controls/config', { branch: HALLE, enabled: true, views: 4 });
    const vorher = { ...zeile() };
    for (const b of [{ active: false }, { frequency: 'weekly' }, { weekdays: '1' }, { frequency: 'monthly', month_day: 5 }, { month_day: 5 }, { interval_days: 365 }, { role: 'shift_lead' }]) {
      const r = await mgr.patch(`/api/templates/${id}`, { title_de: 'Umbenannt', ...b });
      assert.equal(r.status, 403, JSON.stringify(b)); assert.equal(r.data.error, 'photo_control_locked');
      assert.deepEqual({ ...zeile() }, vorher); // nichts halb gespeichert
    }
    // Formular der Leitung schickt alles unverändert mit (leere Felder als Text), Texte und Reihenfolge der Tage egal
    assert.equal((await mgr.patch(`/api/templates/${id}`, { hint_de: 'Neuer Hinweis', active: true, frequency: 'daily', weekdays: '7654321', month_day: '', interval_days: '', role: 'all', category: 'cleaning' })).status, 200);
    assert.equal((await mgr.patch(`/api/templates/${frei}`, { active: false })).status, 200); // ohne Kontrolle wie bisher
    const zeigen = async () => (await mgr.get(`/api/templates?branch=${HALLE}`)).data;
    assert.equal((await zeigen()).find((t) => t.id === id).photo_locked, true); assert.equal((await zeigen()).find((t) => t.id === frei).photo_locked, false);
    assert.equal((await adm.get(`/api/templates?branch=${HALLE}`)).data.find((t) => t.id === id).photo_locked, false);
    // Ersatzvorlage: erlaubt, aber sichtbar – beim Anlegen, beim Umbenennen und in der Liste
    const twin = await neu(mgr, { title_de: '  kühlraum  PUTZEN test ', category: 'routine' });
    assert.match(twin.notice, /Betreiber/); assert.equal((await zeigen()).find((t) => t.id === twin.id).photo_twin, true);
    const admins = srv.db.prepare('SELECT COUNT(*) n FROM users WHERE is_admin = 1 AND active = 1').get().n;
    assert.equal(hinweise().length, admins); assert.ok(hinweise().every((h) => h.audience === 'admin' && h.user_id));
    assert.match((await mgr.patch(`/api/templates/${frei}`, { title_de: 'Kühlraum putzen Test' })).data.notice, /Betreiber/); assert.equal(hinweise().length, 2 * admins);
    assert.equal((await neu(mgr, { title_de: 'Kühlraum putzen Test', category: 'cleaning' })).notice, undefined); // selbst mit Kontrolle: kein Ersatz
    assert.ok((await adm.get(`/api/dashboard?branch=${HALLE}`)).data[0].notifications.some((n) => n.kind === 'photo_control'));
    // Einschalten und die Entscheidung des Betreibers bleiben möglich
    assert.equal((await adm.patch(`/api/templates/${id}`, { active: false })).status, 200);
    assert.equal((await mgr.patch(`/api/templates/${id}`, { active: true })).status, 200);
  });
});
