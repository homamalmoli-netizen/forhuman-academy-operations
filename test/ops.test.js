import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { buildDailyReport, runDailyReports, reportDueAt } from '../server/reports.js';
import { berlinDate, addDays } from '../server/app.js';

describe('Tagesbericht, Störungsmanagement, Nachschulung, Betreiber-Übersicht', () => {
  let srv, mgr, emp, adm, mgrLeuna, trainer;
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    emp = await srv.client().as('employee_halle');
    adm = await srv.client().as('admin');
    mgrLeuna = await srv.client().as('manager_leuna');
    trainer = await srv.client().as('trainer');
    await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`);
  });
  after(() => srv.close());

  test('Bericht je Mitarbeiter: Soll, Serverzeit, verspätet, Fotos; Filialtrennung', async () => {
    assert.equal((await mgr.req('PUT', '/api/reports/settings', { branch: HALLE, due_open: '25:00' })).data.error, 'due_open');
    assert.equal((await mgr.req('PUT', '/api/reports/settings', { branch: HALLE, due_open: '00:01', day_close_time: '01:30' })).status, 200);
    const n = (await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`)).data.next;
    await emp.post(`/api/tasks/${n.id}/complete`, n.requires_photo ? { media_id: await emp.photo(HALLE) } : {});
    const r = (await mgr.get(`/api/reports/daily?branch=${HALLE}`)).data;
    assert.equal(r.final, false);
    const me = r.report.people.find((p) => p.tasks.some((t) => t.id === n.id));
    const t = me.tasks.find((x) => x.id === n.id);
    assert.ok(t.completed_at && t.due_at); assert.equal(t.done, true);
    // Soll 00:01 gehört zum Folgetag → heute erledigt ist nicht verspätet
    assert.equal(t.late, false);
    assert.ok(r.report.totals.tasks > 0);
    assert.equal((await emp.get(`/api/reports/daily?branch=${HALLE}`)).status, 403);
    assert.equal((await mgrLeuna.get(`/api/reports/daily?branch=${HALLE}`)).status, 403);
  });

  test('Berichte: nur Kalendertage, die es gibt – sonst klare Meldung statt leerem Bericht oder Serverfehler', async () => {
    const urls = (d) => [`/api/reports/daily?branch=${HALLE}&date=${d}`, `/api/reports/daily.csv?branch=${HALLE}&date=${d}`, `/api/reports/shift?branch=${HALLE}&shift=open&date=${d}`];
    for (const d of ['2027-02-31', '2027-02-29', '2027-13-01', '2027-00-10', 'xyz', '2027-1-1']) for (const u of urls(d)) {
      const r = await mgr.get(u);
      assert.equal(r.status, 400, u); assert.equal(r.data.error, 'date', u);
    }
    assert.equal((await mgr.post('/api/reports/daily/regenerate', { branch: HALLE, date: '2026-02-31', reason: 'Test (fiktiv)' })).status, 400);
    for (const d of ['2027-01-02', '2028-02-29', '2027-02-28', '2027-03-01']) for (const u of urls(d)) assert.equal((await mgr.get(u)).status, 200, u);
  });

  test('Automatischer Abschluss nach Filialschluss über Mitternacht, Versionen bei Korrektur, CSV', async () => {
    const today = berlinDate();
    const due = reportDueAt(srv.db, HALLE, today);
    assert.equal(due.toISOString() > new Date(`${addDays(today, 1)}T00:00:00Z`).toISOString().slice(0, 10), true);
    runDailyReports(srv.db, new Date(due.getTime() - 60e3));
    assert.equal(srv.db.prepare('SELECT COUNT(*) c FROM daily_reports WHERE branch_id = ? AND work_date = ?').get(HALLE, today).c, 0);
    runDailyReports(srv.db, new Date(due.getTime() + 60e3));
    runDailyReports(srv.db, new Date(due.getTime() + 120e3));
    assert.equal(srv.db.prepare('SELECT COUNT(*) c FROM daily_reports WHERE branch_id = ? AND work_date = ?').get(HALLE, today).c, 1);
    let r = (await mgr.get(`/api/reports/daily?branch=${HALLE}&date=${today}`)).data;
    assert.equal(r.final, true); assert.equal(r.version, 1);
    assert.equal((await mgr.post('/api/reports/daily/regenerate', { branch: HALLE, date: today })).data.error, 'reason');
    assert.equal((await mgr.post('/api/reports/daily/regenerate', { branch: HALLE, date: today, reason: 'Foto nachgereicht (fiktiv)' })).data.version, 2);
    r = (await mgr.get(`/api/reports/daily?branch=${HALLE}&date=${today}`)).data;
    assert.equal(r.version, 2); assert.equal(r.versions.length, 2);
    assert.equal((await mgr.get(`/api/reports/daily?branch=${HALLE}&date=${today}&version=1`)).data.version, 1);
    const csv = await mgr.get(`/api/reports/daily.csv?branch=${HALLE}&date=${today}`);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.data, /"Mitarbeiter";"Aufgabe";"Schicht";"Status";"Soll bis";"Erledigt um \(Server\)"/);
    const s = (await adm.get(`/api/reports/daily/summary?date=${today}`)).data;
    assert.equal(s.branches.length, 2);
    assert.equal((await mgr.get(`/api/reports/daily/summary?date=${today}`)).data.branches.length, 1);
  });

  test('Störung: Kategorie, Priorität, Verantwortlicher, Frist, Korrektur, Nachkontrolle, Historie', async () => {
    assert.equal((await emp.post('/api/problems', { branch: HALLE, description: 'Kühlung warm (fiktiv)', category: 'xx' })).data.error, 'category');
    const pid = (await emp.post('/api/problems', { branch: HALLE, description: 'Kühlung warm (fiktiv)', category: 'cooling', priority: 'critical' })).data.problem_id;
    assert.ok(srv.db.prepare("SELECT 1 FROM notifications WHERE kind = 'critical' AND message LIKE '%Kühlung warm%'").get());
    const empId = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
    const leunaUser = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.leuna'").get().id;
    assert.equal((await mgr.req('PATCH', `/api/problems/${pid}`, { assigned_to: leunaUser })).data.error, 'assigned_to');
    assert.equal((await mgr.req('PATCH', `/api/problems/${pid}`, { assigned_to: empId, due_at: '2020-01-01T10:00' })).status, 200);
    const list = (await mgr.get(`/api/problems?branch=${HALLE}`)).data;
    assert.equal(list.find((p) => p.id === pid).overdue, 1);
    assert.equal((await emp.get(`/api/problems/mine?branch=${HALLE}`)).data[0].id, pid);
    assert.equal((await mgr.post(`/api/problems/${pid}/verify`, { ok: true })).data.error, 'not_resolved');
    assert.equal((await emp.post(`/api/problems/${pid}/fix`, { branch: HALLE, note: 'Tür war offen, geschlossen (fiktiv)' })).status, 200);
    assert.equal((await mgr.post(`/api/problems/${pid}/verify`, { ok: false })).data.error, 'note');
    assert.equal((await mgr.post(`/api/problems/${pid}/verify`, { ok: false, note: 'Temperatur noch zu hoch (fiktiv)' })).status, 200);
    await emp.post(`/api/problems/${pid}/fix`, { note: 'Techniker bestellt, Ware umgelagert (fiktiv)' });
    assert.equal((await mgr.post(`/api/problems/${pid}/verify`, { ok: true, note: 'passt' })).status, 200);
    const ev = (await mgr.get(`/api/problems/${pid}/events`)).data.map((e) => e.action);
    assert.deepEqual(ev, ['reported', 'update', 'fixed', 'reopened', 'fixed', 'verified']);
    assert.equal((await mgrLeuna.req('PATCH', `/api/problems/${pid}`, { priority: 'low' })).status, 403);
    const st = (await mgr.get(`/api/problems/stats?branch=${HALLE}`)).data;
    assert.ok(st.by_category.find((c) => c.category === 'cooling'));
  });

  test('Kritisch ohne Verantwortlichen → nach 30 Min. an den Betreiber', async () => {
    const pid = (await emp.post('/api/problems', { branch: HALLE, description: 'Glasbruch an der Theke (fiktiv)', category: 'glass', priority: 'critical' })).data.problem_id;
    const { escalateProblems } = await import('../server/incidents.js');
    const notes = [];
    escalateProblems(srv.db, HALLE, new Date(Date.now() + 31 * 60e3), (...a) => notes.push(a));
    assert.ok(notes.some((n) => n[2] === 'critical' && n[3].includes('Glasbruch') && n[6] === 'admin'));
    assert.ok(pid);
  });

  test('Wiederkehrende Nacharbeit → Nachschulung vorgeschlagen; Leitung ordnet an; Sicherheitsmangel nicht verwerfbar', async () => {
    srv.db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?, 'retrain_threshold', '2') ON CONFLICT (branch_id, key) DO UPDATE SET value = '2'").run(HALLE);
    const empId = srv.db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
    for (let i = 0; i < 2; i++) {
      const pid = Number(srv.db.prepare("INSERT INTO problems (branch_id, description, reported_by, category) VALUES (?, 'Fläche nicht sauber (fiktiv)', ?, 'hygiene')").run(HALLE, empId).lastInsertRowid);
      const occ = srv.db.prepare("SELECT o.id FROM task_occurrences o WHERE o.branch_id = ? AND o.status IN ('open','done') LIMIT 1 OFFSET ?").get(HALLE, i).id;
      srv.db.prepare("UPDATE task_occurrences SET status = 'done', completed_by = ?, completed_at = ? WHERE id = ?").run(empId, new Date().toISOString(), occ);
      srv.db.prepare('UPDATE problems SET occurrence_id = ? WHERE id = ?').run(occ, pid);
      assert.equal((await mgr.post(`/api/problems/${pid}/rework`, { note: 'nochmal' })).status, 200);
    }
    const r = (await mgr.get(`/api/retrainings?branch=${HALLE}`)).data.find((x) => x.user_id === empId && x.status === 'proposed');
    assert.ok(r); assert.equal(r.safety, 1); assert.equal(r.area_code, 'hygiene');
    assert.equal((await mgr.post(`/api/retrainings/${r.id}/review`, { approve: false, note: 'Einzelfall' })).data.error, 'safety');
    const mod = srv.db.prepare("SELECT m.id FROM train_modules m JOIN train_areas a ON a.id = m.area_id WHERE a.code = 'reinigung' AND m.level = 1").get().id;
    assert.equal((await mgr.post(`/api/retrainings/${r.id}/review`, { approve: true, module_id: mod })).status, 200);
    const mine = (await emp.get(`/api/retrainings?branch=${HALLE}`)).data;
    assert.ok(mine.every((x) => x.user_id === empId)); assert.equal(mine[0].status, 'open');
    // erledigt erst nach Prüfung UND praktischer Freigabe
    const aid = (await emp.post(`/api/train/modules/${mod}/start`, { branch: HALLE, lang: 'de' })).data.attempt_id;
    const plan = JSON.parse(srv.db.prepare('SELECT plan FROM train_attempts WHERE id = ?').get(aid).plan);
    await emp.post(`/api/train/attempts/${aid}/submit`, { answers: plan.map((p) => p.order.indexOf(0)) });
    assert.equal((await mgr.get(`/api/retrainings?branch=${HALLE}`)).data.find((x) => x.id === r.id).status, 'open');
    await trainer.post(`/api/train/modules/${mod}/signoff`, { branch: HALLE, user_id: empId });
    assert.equal((await mgr.get(`/api/retrainings?branch=${HALLE}`)).data.find((x) => x.id === r.id).status, 'done');
  });

  test('Betreiber-Übersicht: alle Filialen im Vergleich, Leitung nur eigene', async () => {
    const a = (await adm.get('/api/ops/overview')).data;
    assert.equal(a.branches.length, 2);
    assert.ok('problems_critical' in a.branches[0] && 'controls_missed' in a.branches[0]);
    assert.equal((await mgr.get('/api/ops/overview')).data.branches.length, 1);
    assert.equal((await emp.get('/api/ops/overview')).status, 403);
    assert.ok(buildDailyReport(srv.db, LEUNA, berlinDate()).branch.id === LEUNA);
  });
});
