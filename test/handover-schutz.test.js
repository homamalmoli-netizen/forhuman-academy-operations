// Schichtübergabe – Befunde der unabhängigen Prüfung: Gesundheitsdaten, Schwärzen, Aufbewahrung, Trigger, Meldungen, Mitternacht, Gesellschaftswechsel
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { createSession } from '../server/auth.js';
import { berlinDate, addDays } from '../server/app.js';
import * as handover from '../server/handover.js';
import { berlinToUtc } from '../server/controls.js';

const { openItems } = handover;
const uid = (db, name) => db.prepare('SELECT id FROM users WHERE username = ?').get(name).id;
function account(srv, username, branch, role) {
  const id = Number(srv.db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES (?,?,'x')").run(username, username + ' (fiktiv)').lastInsertRowid);
  srv.db.prepare('INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(id, branch, role);
  const c = srv.client(); c.cookie = 'fh_session=' + createSession(srv.db, id);
  return { id, c };
}
const url = (branch, shift, extra = '') => `/api/handover?branch=${branch}&shift=${shift}${extra}`;
async function give(c, branch, shift, note = 'Rest morgen früh (fiktiv)') {
  const p = (await c.get(url(branch, shift))).data;
  return c.post('/api/handover', { branch, date: p.date, shift, state: p.state, version: p.current?.version ?? 0, note });
}
const mit = (name, fn) => test(name, async () => { const srv = await startServer(); try { await fn(srv, srv.db); } finally { await srv.close(); } });
const problem = async (c, body) => (await c.post('/api/problems', { branch: HALLE, ...body })).data.problem_id;

mit('Störungstexte stehen nie im festen Stand; spätere Umkategorisierung wirkt sofort', async (srv, db) => {
  const lead = await srv.client().as('shift_lead_halle'), mgr = await srv.client().as('manager_halle');
  const ohne = await problem(lead, { description: 'Ada hat sich verbrannt (fiktiv)' }), kuehl = await problem(lead, { description: 'Kühlung brummt (fiktiv)', category: 'cooling', priority: 'critical' });
  const id = (await give(lead, HALLE, 'run')).data.id;
  const fest = JSON.parse(db.prepare('SELECT snapshot FROM shift_handovers WHERE id = ?').get(id).snapshot);
  assert.ok(!JSON.stringify(fest).includes('fiktiv)'), 'kein Freitext aus Störungen');
  for (const p of fest.problems) assert.deepEqual(Object.keys(p).sort(), ['category', 'priority', 'ref']);
  const zeige = async (c, ref) => (await c.get(`/api/handover/${id}`)).data.sections.problems.find((x) => x.ref === ref);
  assert.equal((await zeige(mgr, kuehl)).text, 'Kühlung brummt (fiktiv)');
  assert.equal((await zeige(mgr, ohne)).text, 'Ada hat sich verbrannt (fiktiv)');
  assert.equal((await mgr.patch(`/api/problems/${ohne}`, { category: 'injury' })).status, 200);
  const jetzt = await zeige(mgr, ohne);
  assert.deepEqual([jetzt.category, jetzt.text], ['injury', null]);
  assert.ok(!JSON.stringify((await mgr.get(url(HALLE, 'run'))).data).includes('verbrannt'), 'auch in der Vorschau nicht');
});

mit('Schichtleitung sieht bei Störungen nur Art und Schwere, außer sie ist ihr zugewiesen', async (srv, db) => {
  const lead = await srv.client().as('shift_lead_halle'), mgr = await srv.client().as('manager_halle');
  assert.equal((await lead.get(`/api/problems?branch=${HALLE}`)).status, 403, 'Maßstab: Störungsliste ist für die Leitung');
  const ref = await problem(mgr, { description: 'Text nur für die Leitung (fiktiv)', category: 'cooling', priority: 'critical' });
  const sicht = async (c) => (await c.get(url(HALLE, 'run'))).data.sections.problems.find((x) => x.ref === ref);
  const eng = await sicht(lead);
  assert.deepEqual([eng.category, eng.critical, eng.text, eng.person ?? null, eng.title ?? null], ['cooling', true, null, null, null]);
  assert.equal((await sicht(mgr)).text, 'Text nur für die Leitung (fiktiv)');
  await mgr.patch(`/api/problems/${ref}`, { assigned_to: uid(db, 'demo.schichtfuehrer.halle') });
  assert.equal((await sicht(lead)).text, 'Text nur für die Leitung (fiktiv)', 'zugewiesen: wie /api/problems/mine');
});

mit('Notizen schwärzt nur der Betreiber; Protokoll ohne Inhalt; alles andere bleibt fest', async (srv, db) => {
  const a = await srv.client().as('shift_lead_halle'), b = account(srv, 'lead.zwei', HALLE, 'shift_lead').c, mgr = await srv.client().as('manager_halle'), admin = await srv.client().as('admin');
  const id = (await give(a, HALLE, 'run', 'Geheim Eins (fiktiv)')).data.id;
  assert.equal((await b.post(`/api/handover/${id}/accept`, { note: 'Geheim Zwei (fiktiv)' })).status, 200);
  for (const c of [a, b, mgr, await srv.client().as('manager_leuna'), await srv.client().as('employee_halle')]) assert.equal((await c.post(`/api/handover/${id}/redact`, { field: 'note' })).status, 403);
  assert.equal((await srv.client().post(`/api/handover/${id}/redact`, { field: 'note' })).status, 401);
  assert.equal((await admin.post(`/api/handover/${id}/redact`, { field: 'snapshot' })).status, 400);
  assert.equal((await admin.post(`/api/handover/${id}/redact`, { field: 'note' })).status, 200);
  assert.equal((await admin.post(`/api/handover/${id}/redact`, { field: 'note' })).status, 409, 'nur einmal');
  let h = (await a.get(`/api/handover/${id}`)).data;
  assert.deepEqual([h.note, h.note_redacted, h.accept_note, h.accept_note_redacted, h.status], [null, true, 'Geheim Zwei (fiktiv)', false, 'accepted']);
  assert.equal((await admin.post(`/api/handover/${id}/redact`, { field: 'accept_note' })).status, 200);
  h = (await a.get(`/api/handover/${id}`)).data; assert.deepEqual([h.accept_note, h.accept_note_redacted], [null, true]);
  for (const t of ['audit_log', 'notifications', 'shift_handovers']) assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all()).includes('Geheim'), t);
  assert.deepEqual(db.prepare("SELECT payload FROM audit_log WHERE action = 'handover_redact' ORDER BY id").all().map((r) => JSON.parse(r.payload)), [{ field: 'note' }, { field: 'accept_note' }]);
  // Der Schwärzungsweg öffnet keine anderen Änderungen
  for (const set of ["note = 'neu'", "note_redacted_at = NULL", "open_count = 0", "accepted_at = 'x'"]) assert.throws(() => db.exec(`UPDATE shift_handovers SET ${set} WHERE id = ${id}`), /handover_locked/, set);
  const id2 = (await give(a, HALLE, 'open', 'Offen (fiktiv)')).data.id;
  assert.throws(() => db.exec(`UPDATE shift_handovers SET note = 'anders', note_redacted_at = 'x' WHERE id = ${id2}`), /handover_locked/);
  assert.throws(() => db.exec(`UPDATE shift_handovers SET note = NULL WHERE id = ${id2}`), /handover_locked/, 'nie ohne Kennzeichen');
  assert.throws(() => db.exec(`UPDATE shift_handovers SET note = NULL, note_redacted_at = 'x', open_count = 0 WHERE id = ${id2}`), /handover_locked/);
  // Geschwärzt und noch offen: Bestätigung geht weiter
  assert.equal((await admin.post(`/api/handover/${id2}/redact`, { field: 'note' })).status, 200);
  assert.equal((await b.post(`/api/handover/${id2}/accept`)).status, 200);
});

mit('Aufbewahrung: Standard leer = nichts wird gelöscht; nur der Betreiber stellt sie ein', async (srv, db) => {
  const admin = await srv.client().as('admin'), mgr = await srv.client().as('manager_halle'), me = uid(db, 'demo.schichtfuehrer.halle'), today = berlinDate();
  const ins = db.prepare("INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, handed_by, handed_at) VALUES (?,1,?,'open',1,'{}',0,?,'x')");
  for (const b of [HALLE, LEUNA]) for (const n of [100, 10]) ins.run(b, addDays(today, -n), me);
  const da = () => db.prepare('SELECT branch_id b, COUNT(*) n FROM shift_handovers GROUP BY branch_id').all().map((r) => [r.b, r.n]);
  assert.equal((await admin.get(url(HALLE, 'open'))).data.retention_days, null);
  assert.equal(handover.purgeHandovers(db), 0); assert.deepEqual(da(), [[HALLE, 2], [LEUNA, 2]]);
  const setze = (c, retention_days) => c.req('PUT', '/api/handover/settings', { branch: HALLE, retention_days });
  for (const c of [mgr, await srv.client().as('shift_lead_halle'), await srv.client().as('manager_leuna')]) assert.equal((await setze(c, 90)).status, 403);
  assert.equal((await srv.client().req('PUT', '/api/handover/settings', { branch: HALLE, retention_days: 90 })).status, 401);
  for (const v of [0, 29, 3651, 'x', 40.5]) assert.equal((await setze(admin, v)).status, 400, String(v));
  assert.equal((await setze(admin, 90)).status, 200);
  assert.throws(() => db.exec(`DELETE FROM shift_handovers WHERE branch_id = ${HALLE} AND work_date > '${addDays(today, -50)}'`), /handover_locked/, 'innerhalb der Frist gesperrt');
  assert.equal(handover.purgeHandovers(db), 1); assert.deepEqual(da(), [[HALLE, 1], [LEUNA, 2]]);
  assert.equal((await setze(admin, '')).status, 200);
  assert.equal((await admin.get(url(HALLE, 'open'))).data.retention_days, null);
});

mit('Einfügen mit OR REPLACE überschreibt keine vorhandene Übergabe', async (srv, db) => {
  const a = await srv.client().as('shift_lead_halle'), id = (await give(a, HALLE, 'open')).data.id;
  const vorher = db.prepare('SELECT * FROM shift_handovers').all();
  assert.throws(() => db.exec(`INSERT OR REPLACE INTO shift_handovers (id, branch_id, company_id, work_date, shift, version, snapshot, open_count, handed_by, handed_at)
    VALUES (${id}, ${LEUNA}, 1, '2026-01-01', 'run', 1, '{}', 0, 1, 'x')`), /handover_locked/);
  assert.deepEqual(db.prepare('SELECT * FROM shift_handovers').all(), vorher);
});

mit('Meldung „bitte bestätigen“ kommt bei den anderen Schichtleitungen an und verschwindet nach der Bestätigung', async (srv) => {
  const a = await srv.client().as('shift_lead_halle'), b = account(srv, 'lead.zwei', HALLE, 'shift_lead').c, fremd = account(srv, 'lead.leuna', LEUNA, 'shift_lead').c, emp = await srv.client().as('employee_halle');
  const n = async (c, branch = HALLE) => (await c.get(`/api/controls/mine?branch=${branch}`)).data.reminders.filter((r) => r.message.includes('Schichtübergabe')).length;
  const id = (await give(a, HALLE, 'run', 'Notiz bleibt drin (fiktiv)')).data.id;
  assert.deepEqual([await n(b), await n(a), await n(emp), await n(fremd, LEUNA)], [1, 0, 0, 0]);
  assert.ok(!JSON.stringify((await b.get(`/api/controls/mine?branch=${HALLE}`)).data).includes('bleibt drin'), 'Notiz steht nicht in der Meldung');
  await give(a, HALLE, 'run', 'neue Fassung'); assert.equal(await n(b), 1, 'nur die neueste Fassung');
  const neu = (await b.get(url(HALLE, 'run'))).data.current.id; assert.notEqual(neu, id);
  await b.post(`/api/handover/${neu}/accept`); assert.equal(await n(b), 0);
});

mit('Arbeitstag endet um 06:00: Inventur nach Mitternacht gehört dazu, neue Sperren und Störungen des Folgetags nicht', async (srv, db) => {
  const lead = await srv.client().as('shift_lead_halle'), emp = uid(db, 'demo.mitarbeiter.halle');
  await lead.get(url(HALLE, 'open'));
  const heute = berlinDate(), gestern = addDays(heute, -1), at = (d, t) => berlinToUtc(d, t).toISOString(), mittag = berlinToUtc(heute, '12:00');
  const hold = (name, when) => db.prepare("INSERT INTO holds (branch_id, item_name, reason, source, created_by, created_at) VALUES (?,?,'Test','manual',?,?)").run(HALLE, name, emp, when);
  hold('Gestern (fiktiv)', at(gestern, '20:00')); hold('Nachts (fiktiv)', at(heute, '00:30')); hold('Neuer Tag (fiktiv)', at(heute, '11:00'));
  const prob = db.prepare("INSERT INTO problems (branch_id, description, reported_by, reported_at) VALUES (?,'fiktiv',?,?)"), alt = Number(prob.run(HALLE, emp, at(heute, '01:00')).lastInsertRowid), neu = Number(prob.run(HALLE, emp, at(heute, '11:00')).lastInsertRowid);
  const items = db.prepare('SELECT id, name FROM items ORDER BY id LIMIT 2').all();
  [['2000-W01', at(heute, '00:40')], ['2000-W02', at(heute, '10:00')]].forEach(([week, when], i) => {
    const c = Number(db.prepare("INSERT INTO inventory_counts (branch_id, week, started_by, status, submitted_by, submitted_at) VALUES (?,?,?,'submitted',?,?)").run(HALLE, week, emp, emp, when).lastInsertRowid);
    db.prepare('INSERT INTO inventory_lines (count_id, item_id, counted, expected, counted_by) VALUES (?,?,3,5,?)').run(c, items[i].id, emp);
  });
  const s = openItems(db, HALLE, gestern, 'close', mittag), h = openItems(db, HALLE, heute, 'run', mittag);
  const holds = (x) => x.controls.filter((c) => c.kind === 'hold').map((c) => c.text).filter((t) => t.includes('(fiktiv)'));
  assert.deepEqual(holds(s), ['Gestern (fiktiv)', 'Nachts (fiktiv)']);
  assert.deepEqual(holds(h), ['Gestern (fiktiv)', 'Nachts (fiktiv)', 'Neuer Tag (fiktiv)']);
  const diff = (x) => x.inventory.filter((i) => i.kind === 'difference').map((i) => i.text);
  assert.deepEqual([diff(s), diff(h)], [[items[0].name], [items[1].name]]);
  const refs = (x) => x.problems.map((p) => p.ref);
  assert.ok(refs(s).includes(alt) && !refs(s).includes(neu)); assert.ok(refs(h).includes(alt) && refs(h).includes(neu));
});

mit('Offene Kontrollen älterer Tage: je Liste eine Zeile mit Anzahl', async (srv, db) => {
  const lead = await srv.client().as('shift_lead_halle'); await lead.get(url(HALLE, 'open'));
  const heute = berlinDate(), l = db.prepare('SELECT id, name FROM control_lists WHERE branch_id = ? AND active = 1 ORDER BY id LIMIT 1').get(HALLE);
  db.prepare("UPDATE control_runs SET status = 'done' WHERE due_date < ?").run(heute);
  for (const [n, st] of [[2, 'open'], [3, 'rework'], [4, 'done']]) db.prepare("INSERT INTO control_runs (list_id, branch_id, due_date, slot, due_time, due_at, status) VALUES (?,?,?,77,'10:00',?,?)").run(l.id, HALLE, addDays(heute, -n), berlinToUtc(addDays(heute, -n), '10:00').toISOString(), st);
  const alt = openItems(db, HALLE, heute, 'open').controls.filter((c) => c.kind === 'older');
  assert.deepEqual(alt.map((c) => [c.text, c.value, c.date]), [[l.name, 2, addDays(heute, -2)]]);
  assert.equal((await lead.get(url(HALLE, 'open'))).data.sections.controls.filter((c) => c.kind === 'older').length, 1);
});

mit('Gesellschaftswechsel am selben Tag: neue Leitung kann übergeben und bestätigen, alte Übergabe bleibt unverändert', async (srv, db) => {
  const old = await srv.client().as('manager_leuna'), alt = (await give(old, LEUNA, 'open')).data.id;
  await (await srv.client().as('admin')).post(`/api/handover/${alt}/accept`);
  const cid = Number(db.prepare("INSERT INTO companies (name, kind) VALUES ('Franchise Test GmbH (fiktiv)', 'franchise')").run().lastInsertRowid);
  db.prepare('DELETE FROM memberships WHERE branch_id = ? AND user_id = ?').run(LEUNA, uid(db, 'demo.trainer'));
  db.prepare('UPDATE branches SET company_id = ? WHERE id = ?').run(cid, LEUNA);
  const zeile = db.prepare('SELECT * FROM shift_handovers WHERE id = ?').get(alt);
  const eins = account(srv, 'neu.eins', LEUNA, 'shift_lead').c, zwei = account(srv, 'neu.zwei', LEUNA, 'shift_lead').c;
  const r = await give(eins, LEUNA, 'open');
  assert.deepEqual([r.status, r.data.version], [200, 1]);
  assert.equal((await zwei.post(`/api/handover/${r.data.id}/accept`)).status, 200);
  assert.deepEqual((await zwei.get(`/api/handover/history?branch=${LEUNA}`)).data.items.map((h) => h.id), [r.data.id]);
  assert.deepEqual(db.prepare('SELECT * FROM shift_handovers WHERE id = ?').get(alt), zeile);
});

mit('Nicht verwendbare Kassenartikel der Tagesinventur stehen in der Übergabe', async (srv, db) => {
  const emp = uid(db, 'demo.mitarbeiter.halle'), heute = berlinDate();
  const c = Number(db.prepare("INSERT INTO daily_counts (branch_id, work_date, shift, deadline, status, submitted_by, submitted_at, on_time) VALUES (?,?,'early','17:00','submitted',?,'x',1)").run(HALLE, heute, emp).lastInsertRowid);
  db.prepare("INSERT INTO daily_count_pos_lines (count_id, pos_item_id, name, unit, counted, unusable, stock_version, counted_by) VALUES (?,1,'Kassenartikel (fiktiv)','Stk',5,2,1,?)").run(c, emp);
  assert.deepEqual(openItems(db, HALLE, heute, 'run').inventory.filter((i) => i.kind === 'unusable').map((i) => [i.text, i.value]), [['Kassenartikel (fiktiv)', 2]]);
});
