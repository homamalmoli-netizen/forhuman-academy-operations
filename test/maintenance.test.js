import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { remindMaintenance } from '../server/maintenance.js';

describe('Wartungsmanager und Vorher/Nachher-Foto', () => {
  let srv, mgr, emp, adm, mgrLeuna, lead;
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
    adm = await srv.client().as('admin');
    mgrLeuna = await srv.client().as('manager_leuna');
    lead = await srv.client().as('shift_lead_halle');
  });
  after(() => srv.close());

  test('Geräte je Filiale; Abzugshaube bekommt Prüfpläne mit Quelle; Mitarbeiter sehen keine Seriennummer', async () => {
    const id = (await mgr.post('/api/devices', { branch: HALLE, name: 'DEMO Fritteuse 2 (fiktiv)', kind: 'fryer', serial: 'DEMO-123', provider: 'DEMO Service' })).data.id;
    assert.ok(id);
    assert.equal((await mgr.post('/api/devices', { branch: HALLE, name: 'X', kind: 'rakete' })).data.error, 'kind');
    const hood = (await mgr.post('/api/devices', { branch: HALLE, name: 'DEMO Haube 2', kind: 'hood' })).data.id;
    const h = (await mgr.get(`/api/devices/${hood}`)).data;
    assert.equal(h.plans.length, 2); assert.ok(h.plans.every((p) => p.source.includes('ASI 2.15')));
    assert.equal(h.plans.find((p) => p.interval_months === 6).specialist, 1);
    const e = (await emp.get(`/api/devices?branch=${HALLE}`)).data;
    assert.ok(e.length >= 3 && e.every((d) => d.serial === undefined));
    assert.equal((await mgrLeuna.get(`/api/devices/${id}`)).status, 403);
    assert.equal((await emp.post('/api/devices', { branch: HALLE, name: 'X', kind: 'other' })).status, 403);
  });

  test('Defekt mit Pflichtfoto; Sicherheitsmangel sperrt sofort; Freigabe nur Leitung mit Notiz, nicht selbst', async () => {
    const d = (await emp.get(`/api/devices?branch=${HALLE}`)).data.find((x) => x.kind === 'cooling');
    assert.equal((await emp.post(`/api/devices/${d.id}/defect`, { description: 'Tür schließt nicht (fiktiv)' })).data.error, 'photo');
    const r = (await emp.post(`/api/devices/${d.id}/defect`, { description: 'Tür schließt nicht (fiktiv)', safety: true, media_id: await emp.photo(HALLE) })).data;
    assert.equal(r.blocked, true);
    assert.ok(srv.db.prepare("SELECT 1 FROM notifications WHERE kind = 'critical' AND message LIKE 'Gerät gesperrt%'").get());
    assert.equal((await emp.post(`/api/devices/${d.id}/unblock`, { note: 'x' })).status, 403);
    assert.equal((await mgr.post(`/api/devices/${d.id}/unblock`, {})).data.error, 'note');
    // Leitung meldet selbst und will selbst freigeben → nicht erlaubt
    const r2 = (await mgr.post(`/api/devices/${d.id}/unblock`, { note: 'Dichtung getauscht (fiktiv)' }));
    assert.equal(r2.status, 200);
    await mgr.post(`/api/devices/${d.id}/defect`, { description: 'Kompressor laut (fiktiv)', safety: true, media_id: await mgr.photo(HALLE) });
    assert.equal((await mgr.post(`/api/devices/${d.id}/unblock`, { note: 'ok' })).data.error, 'self');
    assert.equal((await adm.post(`/api/devices/${d.id}/unblock`, { note: 'Techniker war da (fiktiv)' })).status, 200);
  });

  test('Wartung/Reparatur mit Dienstleister und Kosten; Fachpersonal-Prüfung braucht Dienstleister; Historie und Summe', async () => {
    const hood = srv.db.prepare("SELECT id FROM devices WHERE branch_id = ? AND kind = 'hood' ORDER BY id LIMIT 1").get(HALLE).id;
    const plans = (await mgr.get(`/api/devices/${hood}`)).data.plans;
    const fach = plans.find((p) => p.specialist);
    assert.equal((await mgr.post(`/api/devices/${hood}/service`, { type: 'inspection', description: 'Abluft geprüft', plan_id: fach.id, provider: '' })).data.error, 'provider');
    assert.equal((await mgr.post(`/api/devices/${hood}/service`, { type: 'inspection', description: 'Abluft geprüft (fiktiv)', plan_id: fach.id, provider: 'DEMO Lüftungsfirma', cost: '180,00' })).status, 200);
    assert.equal((await lead.post(`/api/devices/${hood}/service`, { type: 'repair', description: 'Filter getauscht', cost: 10 })).data.error, 'cost');
    assert.equal((await lead.post(`/api/devices/${hood}/service`, { type: 'inspection', description: 'Haube geprüft (fiktiv)', plan_id: plans.find((p) => !p.specialist).id })).status, 200);
    const h = (await mgr.get(`/api/devices/${hood}`)).data;
    assert.equal(h.cost_cents, 18000); assert.equal(h.events.length, 2);
    assert.ok(h.plans.every((p) => p.due_on));
  });

  test('Erinnerung: fällige Prüfpläne und Wartungstermine an die Leitung', async () => {
    const notes = [];
    remindMaintenance(srv.db, LEUNA, (...a) => notes.push(a));
    assert.ok(notes.some((n) => n[3].startsWith('Prüfung fällig')));
  });

  test('Fettfilter: Vorher- und Nachher-Foto Pflicht', async () => {
    const tpl = srv.db.prepare("SELECT id FROM task_templates WHERE branch_id = ? AND photo_pair = 1").get(HALLE);
    assert.ok(tpl, 'Fettfilter-Vorlage mit Foto-Paar');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
    const occ = Number(srv.db.prepare("INSERT INTO task_occurrences (template_id, branch_id, shift, work_date, position) VALUES (?, ?, 'close', ?, 999) ON CONFLICT DO NOTHING").run(tpl.id, HALLE, today).lastInsertRowid)
      || srv.db.prepare('SELECT id FROM task_occurrences WHERE template_id = ? AND work_date = ?').get(tpl.id, today).id;
    const after = await lead.photo(HALLE);
    assert.equal((await lead.post(`/api/tasks/${occ}/complete`, { media_id: after })).data.error, 'photo_pair_required');
    assert.equal((await lead.post(`/api/tasks/${occ}/complete`, { media_id: after, before_media_id: after })).data.error, 'photo_pair_required');
    assert.equal((await lead.post(`/api/tasks/${occ}/complete`, { media_id: after, before_media_id: await lead.photo(HALLE) })).status, 200);
    assert.deepEqual(srv.db.prepare('SELECT kind FROM task_evidence WHERE occurrence_id = ? ORDER BY id').all(occ).map((r) => r.kind), ['before', 'after']);
  });
});
