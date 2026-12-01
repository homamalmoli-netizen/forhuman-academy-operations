import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { scoreInspection, DEFAULT_WEIGHTS, escalateLeaderControl } from '../server/quality.js';

describe('Inspektion, Schädlings-Kontrollstellen, Warensperre, Produktqualität, Leitungskontrolle', () => {
  let srv, mgr, emp, adm, mgrLeuna;
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
    adm = await srv.client().as('admin');
    mgrLeuna = await srv.client().as('manager_leuna');
  });
  after(() => srv.close());

  test('Punktzahl: gewichtet, nicht zutreffende Bereiche normalisiert, kritische Mängel unabhängig vom Score', () => {
    const r = scoreInspection([{ area: 'hygiene', result: 'ok' }, { area: 'hygiene', result: 'fail', critical: 1 }, { area: 'cleaning', result: 'ok' }, { area: 'vehicles', result: 'na' }], DEFAULT_WEIGHTS);
    // Hygiene 50 % × 25 + Reinigung 100 % × 20 → (12,5 + 20) / 45 = 72,2
    assert.equal(r.score, 72.2); assert.equal(r.critical_fails, 1); assert.equal(r.area_scores.vehicles, undefined);
  });

  test('Inspektion: alle Punkte, Mangel braucht Notiz, Abschluss erzeugt Nacharbeit mit Frist; kritisch → Betreiber; Nachkontrolle nur Mängel', async () => {
    const { items } = (await mgr.get(`/api/inspection/items?branch=${HALLE}`)).data;
    assert.ok(items.length >= 10);
    assert.equal((await emp.post('/api/inspections', { branch: HALLE })).status, 403);
    const id = (await mgr.post('/api/inspections', { branch: HALLE })).data.id;
    const crit = items.find((i) => i.critical), normal = items.find((i) => !i.critical);
    assert.equal((await mgr.req('PUT', `/api/inspections/${id}/answers`, { answers: [{ item_id: crit.id, result: 'fail' }] })).data.error, 'note');
    assert.equal((await mgr.post(`/api/inspections/${id}/finish`, {})).data.error, 'incomplete');
    const answers = items.map((i) => ({ item_id: i.id, result: i.id === crit.id || i.id === normal.id ? 'fail' : i.area === 'vehicles' ? 'na' : 'ok', note: 'DEMO Mangel (fiktiv)' }));
    assert.equal((await mgr.req('PUT', `/api/inspections/${id}/answers`, { answers })).status, 200);
    const empId = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
    const r = (await mgr.post(`/api/inspections/${id}/finish`, { assigned_to: empId, due_date: '2030-01-01' })).data;
    assert.equal(r.critical_fails, 1); assert.ok(r.score > 0 && r.score < 100);
    const probs = srv.db.prepare('SELECT * FROM problems WHERE inspection_id = ?').all(id);
    assert.equal(probs.length, 2); assert.ok(probs.some((p) => p.priority === 'critical')); assert.ok(probs.every((p) => p.assigned_to === empId && p.due_at));
    assert.ok(srv.db.prepare("SELECT 1 FROM notifications WHERE audience = 'admin' AND message LIKE 'Inspektion:%kritische%'").get());
    const f = (await mgr.post('/api/inspections', { branch: HALLE, followup_of: id })).data.id;
    assert.equal((await mgr.get(`/api/inspections/${f}`)).data.items.length, 2);
    assert.equal((await mgrLeuna.get(`/api/inspections/${id}`)).status, 403);
    assert.equal((await adm.get('/api/inspections')).data.length, 2);
    assert.equal((await mgr.req('PUT', '/api/inspection/weights', { branch: HALLE, weights: { hygiene: 0, product: 0, cleaning: 0, service: 0, organisation: 0, vehicles: 0 } })).data.error, 'weights');
  });

  test('Kontrollstellen: Befall → kritische Störung mit Foto; Fachfirma-Besuch braucht Firma', async () => {
    assert.equal((await emp.post('/api/pest/points', { branch: HALLE, code: 'K1', location: 'Lager', kind: 'bait' })).status, 403);
    const pid = (await mgr.post('/api/pest/points', { branch: HALLE, code: 'K1', location: 'Lager hinten (fiktiv)', kind: 'bait' })).data.id;
    assert.equal((await mgr.post('/api/pest/points', { branch: HALLE, code: 'K1', location: 'x', kind: 'trap' })).data.error, 'code');
    assert.equal((await emp.post(`/api/pest/points/${pid}/check`, { result: 'activity' })).data.error, 'photo');
    const c = (await emp.post(`/api/pest/points/${pid}/check`, { result: 'activity', media_id: await emp.photo(HALLE), note: 'Fraßspuren (fiktiv)' })).data;
    assert.ok(c.problem_id);
    assert.equal(srv.db.prepare('SELECT priority, category FROM problems WHERE id = ?').get(c.problem_id).priority, 'critical');
    assert.equal((await emp.post(`/api/pest/points/${pid}/check`, { result: 'ok' })).status, 200);
    assert.equal((await mgr.post('/api/pest/actions', { branch: HALLE, kind: 'provider_visit', description: 'Kontrolle' })).data.error, 'provider');
    assert.equal((await mgr.post('/api/pest/actions', { branch: HALLE, kind: 'provider_visit', description: 'Routinekontrolle (fiktiv)', provider: 'DEMO Schädlingsbekämpfung' })).status, 200);
    const log = (await mgr.get(`/api/pest/log?branch=${HALLE}`)).data;
    assert.equal(log.checks.length, 2); assert.equal(log.actions.length, 1);
    assert.equal((await emp.get(`/api/pest/points?branch=${HALLE}`)).data[0].last_result, 'ok');
  });

  test('Warensperre: sperren → Korrektur → freigeben (nicht selbst) oder entsorgen (→ Warenverlust)', async () => {
    const item = srv.db.prepare('SELECT * FROM items WHERE active = 1 LIMIT 1').get();
    const h1 = (await emp.post('/api/holds', { branch: HALLE, item_id: item.id, qty: 2, reason: 'Kühltemperatur zu hoch (fiktiv)', source: 'temperature' })).data.id;
    assert.ok(srv.db.prepare("SELECT 1 FROM notifications WHERE kind = 'critical' AND message LIKE 'Ware gesperrt%'").get());
    assert.equal((await emp.post(`/api/holds/${h1}/decide`, { decision: 'released', correction: 'x' })).status, 403);
    assert.equal((await mgr.post(`/api/holds/${h1}/decide`, { decision: 'released' })).data.error, 'correction');
    const r = (await mgr.post(`/api/holds/${h1}/decide`, { decision: 'disposed', correction: 'Temperatur nicht nachweisbar, entsorgt (fiktiv)' })).data;
    assert.ok(r.waste_id);
    assert.equal(srv.db.prepare('SELECT reason FROM waste_entries WHERE id = ?').get(r.waste_id).reason, 'cooling_failure');
    const h2 = (await mgr.post('/api/holds', { branch: HALLE, item_name: 'DEMO Soße', reason: 'Verpackung beschädigt (fiktiv)', source: 'goods' })).data.id;
    assert.equal((await mgr.post(`/api/holds/${h2}/decide`, { decision: 'released', correction: 'geprüft' })).data.error, 'self');
    assert.equal((await adm.post(`/api/holds/${h2}/decide`, { decision: 'released', correction: 'Innenverpackung intakt (fiktiv)' })).status, 200);
    assert.equal((await mgr.post(`/api/holds/${h2}/decide`, { decision: 'disposed', correction: 'x' })).data.error, 'decided');
    const ov = (await mgr.get(`/api/haccp/overview?branch=${HALLE}`)).data;
    assert.ok(Array.isArray(ov.measures) && Array.isArray(ov.holds) && 'controls_missed' in ov);
  });

  test('Produktqualität nur gegen freigegebene Sollvorgabe mit Sollbild; Abweichung → Störung', async () => {
    const sid = (await adm.post('/api/quality/standards', { name: 'DEMO Chicken Bucket (fiktiv)', category: 'chicken', criteria: 'DEMO Kriterien laut Freigabe' })).data.id;
    assert.equal((await emp.get('/api/quality/standards')).data.length, 0);
    assert.equal((await emp.post('/api/quality/checks', { branch: HALLE, standard_id: sid, result: 'ok', media_id: await emp.photo(HALLE) })).data.error, 'no_standard');
    assert.equal((await adm.post(`/api/quality/standards/${sid}/approve`, {})).data.error, 'incomplete');
    await adm.req('PUT', `/api/quality/standards/${sid}`, { image_media_id: await adm.photo(HALLE, 'sop') });
    assert.equal((await adm.post(`/api/quality/standards/${sid}/approve`, {})).status, 200);
    assert.equal((await emp.post('/api/quality/checks', { branch: HALLE, standard_id: sid, result: 'deviation', media_id: await emp.photo(HALLE) })).data.error, 'deviation');
    const c = (await emp.post('/api/quality/checks', { branch: HALLE, standard_id: sid, result: 'deviation', deviation: 'Panade ungleichmäßig (fiktiv)', correction: 'Neu paniert (fiktiv)', media_id: await emp.photo(HALLE) })).data;
    assert.ok(c.problem_id);
    assert.equal((await mgr.get(`/api/quality/checks?branch=${HALLE}`)).data.length, 1);
    // Änderung setzt auf Entwurf zurück
    await adm.req('PUT', `/api/quality/standards/${sid}`, { criteria: 'geändert' });
    assert.equal((await emp.get('/api/quality/standards')).data.length, 0);
  });

  test('Fehlende Leitungsfreigabe 60 Min. nach Sollzeit → Betreiber', async () => {
    srv.db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?, 'due_open', '11:00') ON CONFLICT (branch_id, key) DO UPDATE SET value = '11:00'").run(LEUNA);
    await (await srv.client().as('employee_leuna')).get(`/api/shift/next?branch=${LEUNA}&shift=open`);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
    const notes = [];
    escalateLeaderControl(srv.db, LEUNA, new Date(`${today}T23:30:00Z`), (...a) => notes.push(a));
    assert.ok(notes.some((n) => n[2] === 'leader' && n[6] === 'admin'));
    const early = [];
    escalateLeaderControl(srv.db, LEUNA, new Date(`${today}T09:00:00Z`), (...a) => early.push(a));
    assert.ok(!early.some((n) => n[4].includes(`:${today}:open`)));
  });
});
