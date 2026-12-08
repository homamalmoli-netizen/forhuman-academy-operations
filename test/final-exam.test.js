import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';

// Issue #20, Auftrag 08.12.: 100 % Lernpflicht, Inhaltsfreigabe, Stationsprüfung, kumulative Abschlussprüfung + Gesamtzertifikat
describe('Lernpflicht, Freigabe, Stationsprüfung, Abschlussprüfung', () => {
  let srv, adm, emp, emp2; // emp2: zweite Sitzung derselben Demo-Person (eigener Cookie)
  const empId = () => srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
  const emp2Id = empId;
  const certify = (userId, moduleId) => {
    const att = Number(srv.db.prepare("INSERT INTO train_attempts (user_id, module_id, module_version, branch_id, lang, plan, submitted_at, score, total, safety_ok, passed) VALUES (?,?,1,?,'de','[]',strftime('%Y-%m-%dT%H:%M:%fZ','now'),20,20,1,1)").run(userId, moduleId, HALLE).lastInsertRowid);
    srv.db.prepare('INSERT OR IGNORE INTO train_certificates (user_id, module_id, module_version, branch_id, attempt_id, code) VALUES (?,?,1,?,?,?)').run(userId, moduleId, HALLE, att, 'T-' + userId + '-' + moduleId);
  };
  before(async () => {
    srv = await startServer({ demo: true });
    adm = await srv.client().as('admin');
    emp = await srv.client().as('employee_halle');
    emp2 = await srv.client().as('employee_halle');
  });
  after(() => srv.close());

  test('100 % Lernpflicht: jeder Lernschritt einzeln; Prüfung erst danach; neue Inhaltsversion verlangt erneutes Lernen', async () => {
    const mod = (await emp.get(`/api/train?branch=${HALLE}&lang=de`)).data.find((a) => a.levels[0].state === 'open').levels[0].id;
    assert.equal((await emp.req('POST', `/api/train/modules/${mod}/start`, { branch: HALLE })).data.error, 'learn_first');
    let m = (await emp.get(`/api/train/modules/${mod}?branch=${HALLE}`)).data;
    assert.equal(m.learned, false); assert.ok(m.steps_total >= 2);
    assert.equal((await emp.req('POST', `/api/train/modules/${mod}/learned`, { branch: HALLE, steps_seen: m.steps_total })).status, 404, 'kein pauschales „alles gelernt“ mehr');
    assert.equal((await emp.req('POST', `/api/train/modules/${mod}/steps/${m.steps_total}/done`, { branch: HALLE })).data.error, 'step');
    for (let i = 0; i < m.steps_total - 1; i++) await emp.req('POST', `/api/train/modules/${mod}/steps/${i}/done`, { branch: HALLE });
    m = (await emp.get(`/api/train/modules/${mod}?branch=${HALLE}`)).data;
    assert.equal(m.learned, false); assert.equal(m.steps_done.length, m.steps_total - 1);
    assert.equal((await emp.req('POST', `/api/train/modules/${mod}/start`, { branch: HALLE })).data.error, 'learn_first', 'ein Schritt fehlt noch');
    const last = (await emp.req('POST', `/api/train/modules/${mod}/steps/${m.steps_total - 1}/done`, { branch: HALLE })).data;
    assert.equal(last.learned, true);
    assert.equal((await emp.req('POST', `/api/train/modules/${mod}/start`, { branch: HALLE, lang: 'de' })).status, 200);
    const ed = (await adm.get(`/api/train/modules/${mod}/edit`)).data;
    await adm.req('PUT', `/api/train/modules/${mod}`, { steps: { de: [...ed.content.de.steps, 'Neuer Lernschritt (Test)'] } });
    m = (await emp.get(`/api/train/modules/${mod}?branch=${HALLE}`)).data;
    assert.equal(m.learned, false, 'neue Version → erneut lernen'); assert.equal(m.steps_done.length, 0);
    assert.equal((await emp.req('POST', `/api/train/modules/${mod}/start`, { branch: HALLE })).data.error, 'learn_first');
    assert.equal(m.content_approved, false);
    assert.equal((await adm.post(`/api/admin/train/modules/${mod}/approval`, { approve: true })).status, 200);
  });

  test('Inhaltsfreigabe: Zertifikat zählt erst mit freigegebenem Inhalt; Freigabe nur vollständig', async () => {
    const ac = async () => (await emp2.get(`/api/readiness/me?branch=${HALLE}`)).data.items.find((i) => i.key === 'academy').academy;
    const req = (await ac()).modules[0].id;
    certify(emp2Id(), req);
    const before = (await ac()).done;
    await adm.post(`/api/admin/train/modules/${req}/approval`, { approve: false });
    let r = await ac();
    assert.equal(r.done, before - 1);
    assert.equal(r.modules.find((x) => x.id === req).state, 'unapproved');
    assert.equal((await emp.post(`/api/admin/train/modules/${req}/approval`, { approve: true })).status, 403);
    await adm.req('PUT', `/api/train/modules/${req}`, { open_points: ['Herstellerangabe fehlt (Test)'] });
    const inc = await adm.post(`/api/admin/train/modules/${req}/approval`, { approve: true });
    assert.equal(inc.status, 409); assert.equal(inc.data.error, 'incomplete');
    await adm.req('PUT', `/api/train/modules/${req}`, { open_points: [] });
    assert.equal((await adm.post(`/api/admin/train/modules/${req}/approval`, { approve: true })).status, 200);
    r = await ac();
    assert.equal(r.done, before);
  });

  test('Stationsprüfung: Stationscheck erst mit bestandener Akademie-Stufe der Station (immer an)', async () => {
    const c2 = () => srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle2'").get().id; // ohne Zertifikate
    const st = srv.db.prepare(`SELECT s.id, s.code FROM stations s WHERE s.branch_id = ? AND s.active = 1
      AND EXISTS (SELECT 1 FROM train_areas a WHERE (',' || COALESCE(a.stations, '') || ',') LIKE '%,' || s.code || ',%') LIMIT 1`).get(HALLE);
    assert.ok(st, 'Station mit verknüpftem Akademie-Bereich');
    // Kurs der Station bestanden (eigene, ältere Voraussetzung) – danach greift die Stationsprüfung
    srv.db.prepare("INSERT INTO exam_attempts (user_id, course_id, course_version, branch_id, lang, score, total, passed, answers) SELECT ?, course_id, 1, ?, 'de', 3, 3, 1, '[]' FROM stations WHERE id = ? AND course_id IS NOT NULL").run(c2(), HALLE, st.id);
    const cl = (await adm.get(`/api/stations/${st.id}/checklist?branch=${HALLE}`)).data;
    const results = cl.items.map((i) => ({ item_id: i.id, ok: true }));
    const r1 = await adm.post('/api/observations', { branch: HALLE, station_id: st.id, user_id: c2(), results });
    assert.equal(r1.data.error, 'station_exam_missing', JSON.stringify(r1.data));
    for (const m of srv.db.prepare("SELECT m.id FROM train_modules m JOIN train_areas a ON a.id = m.area_id WHERE (',' || COALESCE(a.stations, '') || ',') LIKE ? AND m.level = 1").all(`%,${st.code},%`)) certify(c2(), m.id);
    const r2 = await adm.post('/api/observations', { branch: HALLE, station_id: st.id, user_id: c2(), results });
    assert.notEqual(r2.data.error, 'station_exam_missing');
  });

  test('Abschlussprüfung: erst bei 100 %, Fragen aus allen Pflichtbereichen, Gesamtzertifikat bei Bestehen', async () => {
    assert.equal((await emp2.req('POST', '/api/train/final/start', { branch: HALLE })).data.error, 'not_complete');
    let f = (await emp2.get(`/api/train/final?branch=${HALLE}&lang=de`)).data;
    assert.equal(f.unlocked, false); assert.ok(f.open.length > 0);
    const reqMods = (await emp2.get(`/api/readiness/me?branch=${HALLE}`)).data.items.find((i) => i.key === 'academy').academy.modules;
    for (const m of reqMods) certify(emp2Id(), m.id);
    f = (await emp2.get(`/api/train/final?branch=${HALLE}&lang=de`)).data;
    assert.equal(f.unlocked, true); assert.equal(f.percent, 100);
    const st = (await emp2.post('/api/train/final/start', { branch: HALLE, lang: 'de' })).data;
    assert.ok(st.questions >= reqMods.length, `mindestens eine Frage je Pflichtbereich (${st.questions})`);
    const ex = (await emp2.get(`/api/train/final/attempts/${st.attempt_id}?lang=ar`)).data;
    assert.equal(ex.questions.length, st.questions);
    assert.equal(ex.questions[0].correct, undefined, 'keine Lösung an den Browser');
    const planOf = (id) => JSON.parse(srv.db.prepare('SELECT plan FROM train_final_attempts WHERE id = ?').get(id).plan);
    const wrong = (await emp2.post(`/api/train/final/attempts/${st.attempt_id}/submit`, { answers: planOf(st.attempt_id).map((p) => p.order.findIndex((x) => x !== 0)) })).data;
    assert.equal(wrong.passed, false); assert.equal(wrong.certificate, null);
    const st2 = (await emp2.post('/api/train/final/start', { branch: HALLE, lang: 'de' })).data;
    const ok = (await emp2.post(`/api/train/final/attempts/${st2.attempt_id}/submit`, { answers: planOf(st2.attempt_id).map((p) => p.order.indexOf(0)) })).data;
    assert.equal(ok.passed, true); assert.match(ok.certificate, /^FH-G-/);
    assert.equal((await emp2.post(`/api/train/final/attempts/${st2.attempt_id}/submit`, { answers: [] })).data.error, 'submitted');
    const certs = (await emp2.get('/api/train/certificates?lang=de')).data;
    assert.equal(certs[0].final, true); assert.equal(certs[0].title, 'Gesamtzertifikat ForHuman Akademie');
    assert.equal((await (await srv.client().as('employee_leuna')).get(`/api/train/final/attempts/${st2.attempt_id}`)).status, 404, 'fremder Versuch');
  });
});
