// Täglicher Betreiberbericht (Issue #20).
// Je Filiale und filialübergreifend, je Mitarbeiter namentlich: zugewiesene, erledigte, offene und verspätete Aufgaben,
// Sollfrist und tatsächlicher serverseitiger Abschlusszeitpunkt (Europe/Berlin), Foto-Nachweise, Messwerte, Nacharbeit,
// Freigabe durch die Leitung, fehlende Kontrollen und offene Störungen.
// Keine Arbeitszeit-, Anwesenheits- oder Bewegungsdaten. Tagesabschluss nach einstellbarer Uhrzeit (auch nach Mitternacht).
// Der Bericht wird automatisch erzeugt und versioniert; spätere Korrekturen erzeugen eine neue Version.
import { audit } from './db.js';
import { berlinDate, addDays } from './app.js';
import { validDate } from './metro.js';
import { berlinToUtc } from './controls.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const SHIFTS = ['open', 'run', 'close'];
const setting = (db, b, k) => db.prepare('SELECT value FROM branch_settings WHERE branch_id = ? AND key = ?').get(b, k)?.value ?? null;
const j = (s) => { try { return JSON.parse(s); } catch { return {}; } };

export function reportSettings(db, branchId) {
  const close = setting(db, branchId, 'day_close_time') || '00:00';
  const due = Object.fromEntries(SHIFTS.map((s) => [s, setting(db, branchId, 'due_' + s) || null]));
  return { day_close_time: close, due, retention_days: Number(setting(db, branchId, 'report_retention_days')) || null };
}

// Zeitpunkt (UTC) einer Uhrzeit im Arbeitstag: Uhrzeiten vor 06:00 gehören zum Folgetag (Schließung nach Mitternacht).
function dayTime(date, hhmm) { return berlinToUtc(hhmm < '06:00' ? addDays(date, 1) : date, hhmm); }
export function reportDueAt(db, branchId, date) { return dayTime(date, reportSettings(db, branchId).day_close_time); }

export function buildDailyReport(db, branchId, date, now = new Date()) {
  const st = reportSettings(db, branchId);
  const branch = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(branchId);
  const occ = db.prepare(`SELECT o.*, t.title, t.measure_unit, t.requires_photo, t.role,
      (SELECT COUNT(*) FROM task_evidence e WHERE e.occurrence_id = o.id) AS photos,
      (SELECT COUNT(*) FROM problems p WHERE p.occurrence_id = o.id AND p.manager_note IS NOT NULL AND p.status IN ('rework','resolved')) AS rework_count,
      au.display_name assigned_name, cu.display_name completed_name
    FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id
    LEFT JOIN users au ON au.id = o.assigned_to LEFT JOIN users cu ON cu.id = o.completed_by
    WHERE o.branch_id = ? AND o.work_date = ? ORDER BY o.shift, o.position`).all(branchId, date);
  const approvals = Object.fromEntries(db.prepare(`SELECT a.shift, a.approved_at, u.display_name FROM shift_approvals a JOIN users u ON u.id = a.approved_by
    WHERE a.branch_id = ? AND a.work_date = ?`).all(branchId, date).map((a) => [a.shift, { by: a.display_name, at: a.approved_at }]));
  const tasks = occ.map((o) => {
    const due = st.due[o.shift] && TIME.test(st.due[o.shift]) ? dayTime(date, st.due[o.shift]).toISOString() : null;
    const done = ['done', 'approved'].includes(o.status);
    const late = due ? (done ? o.completed_at > due : now.toISOString() > due) : false;
    const appr = approvals[o.shift];
    return { id: o.id, title: j(o.title).de || '', shift: o.shift, status: o.status, done, due_at: due, completed_at: o.completed_at, late,
      person_id: done ? o.completed_by : o.assigned_to, person: done ? o.completed_name : o.assigned_name, assigned: o.assigned_name,
      photos: o.photos, photo_required: !!o.requires_photo, photo_missing: !!o.requires_photo && done && !o.photos,
      measured_value: o.measured_value, unit: o.measure_unit, rework: o.status === 'rework' || o.rework_count > 0,
      approved_by: o.status === 'approved' && appr ? appr.by : null, approved_at: o.status === 'approved' && appr ? appr.at : null };
  });
  const peopleMap = new Map();
  for (const t of tasks) {
    if (!t.person_id) continue;
    if (!peopleMap.has(t.person_id)) peopleMap.set(t.person_id, { user_id: t.person_id, name: t.person, tasks: [] });
    peopleMap.get(t.person_id).tasks.push(t);
  }
  const people = [...peopleMap.values()].map((p) => ({ ...p,
    assigned: p.tasks.length, done: p.tasks.filter((t) => t.done).length, open: p.tasks.filter((t) => !t.done).length,
    late: p.tasks.filter((t) => t.late).length, rework: p.tasks.filter((t) => t.rework).length })).sort((a, b) => a.name.localeCompare(b.name));
  const controls = db.prepare(`SELECT r.*, l.name list_name, u.display_name assigned_name, c.display_name completed_name FROM control_runs r JOIN control_lists l ON l.id = r.list_id
    LEFT JOIN users u ON u.id = r.assigned_to LEFT JOIN users c ON c.id = r.completed_by WHERE r.branch_id = ? AND r.due_date = ? ORDER BY r.due_at`).all(branchId, date);
  const missedControls = controls.filter((r) => r.status !== 'done' && r.due_at < now.toISOString())
    .map((r) => ({ list: r.list_name, due_time: r.due_time, assigned: r.assigned_name }));
  const shiftsWithTasks = [...new Set(tasks.map((t) => t.shift))];
  const dayStart = berlinToUtc(date, '00:00').toISOString(), dayEnd = berlinToUtc(addDays(date, 1), '00:00').toISOString();
  const problems = db.prepare(`SELECT p.id, p.description, p.status, p.priority, p.category, p.due_at, p.reported_at, u.display_name reporter
    FROM problems p JOIN users u ON u.id = p.reported_by WHERE p.branch_id = ? AND p.reported_at >= ? AND p.reported_at < ?`).all(branchId, dayStart, dayEnd);
  const retraining = db.prepare(`SELECT r.*, u.display_name name FROM retrainings r JOIN users u ON u.id = r.user_id WHERE r.branch_id = ? AND r.created_at >= ? AND r.created_at < ?`).all(branchId, dayStart, dayEnd);
  return {
    branch, work_date: date, created_for: now.toISOString(), settings: st,
    totals: { tasks: tasks.length, done: tasks.filter((t) => t.done).length, open: tasks.filter((t) => !t.done).length, late: tasks.filter((t) => t.late).length,
      rework: tasks.filter((t) => t.rework).length, photo_missing: tasks.filter((t) => t.photo_missing).length,
      controls: controls.length, controls_missed: missedControls.length, problems: problems.length },
    people, unassigned_open: tasks.filter((t) => !t.person_id && !t.done),
    controls_missed: missedControls,
    approvals: SHIFTS.filter((s) => shiftsWithTasks.includes(s)).map((s) => ({ shift: s, by: approvals[s]?.by || null, at: approvals[s]?.at || null })),
    problems, retraining: retraining.map((r) => ({ name: r.name, reason: r.reason, area: r.area_code, status: r.status })),
  };
}

export function generateDailyReport(db, branchId, date, { by = null, reason = null, now = new Date() } = {}) {
  const data = buildDailyReport(db, branchId, date, now);
  const v = (db.prepare('SELECT MAX(version) v FROM daily_reports WHERE branch_id = ? AND work_date = ?').get(branchId, date).v || 0) + 1;
  const id = Number(db.prepare('INSERT INTO daily_reports (branch_id, work_date, version, generated_by, reason, data) VALUES (?,?,?,?,?,?)')
    .run(branchId, date, v, by, reason, JSON.stringify(data)).lastInsertRowid);
  return { id, version: v };
}

/** Scheduler: erzeugt den Bericht des Vortags nach Tagesabschluss; benachrichtigt Leitung und Betreiber in der App. */
export function runDailyReports(db, now = new Date(), notify) {
  const today = berlinDate(now);
  for (const b of db.prepare('SELECT id, name FROM branches WHERE active = 1').all()) {
    for (const date of [addDays(today, -1), today]) {
      if (now < reportDueAt(db, b.id, date)) continue;
      if (db.prepare('SELECT 1 FROM daily_reports WHERE branch_id = ? AND work_date = ?').get(b.id, date)) continue;
      if (!db.prepare('SELECT 1 FROM task_occurrences WHERE branch_id = ? AND work_date = ? LIMIT 1').get(b.id, date)) continue;
      const r = generateDailyReport(db, b.id, date, { now });
      notify?.(db, b.id, 'report', `Tagesbericht ${date} (${b.name}) ist fertig`, `remind:report:${b.id}:${date}`, null, 'manager');
      for (const a of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all()) notify?.(db, b.id, 'report', `Tagesbericht ${date} (${b.name}) ist fertig`, `remind:report:${b.id}:${date}:a${a.id}`, a.id, 'admin');
      audit(db, { actor: null, branch: b.id, action: 'daily_report', entity: 'daily_report', id: r.id, payload: { date, version: r.version } });
    }
    const keep = reportSettings(db, b.id).retention_days;
    if (keep) db.prepare('DELETE FROM daily_reports WHERE branch_id = ? AND work_date < ?').run(b.id, addDays(today, -keep));
  }
}

const fmt = (iso) => (iso ? new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '');
const STATUS_DE = { open: 'offen', done: 'erledigt', approved: 'freigegeben', rework: 'Nacharbeit', problem: 'Problem' };
const SHIFT_DE = { open: 'Öffnung', run: 'Betrieb', close: 'Schließung' };

export function reportCsv(rep) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Datum', 'Filiale', 'Mitarbeiter', 'Aufgabe', 'Schicht', 'Status', 'Soll bis', 'Erledigt um (Server)', 'Verspätet', 'Fotos', 'Foto fehlt', 'Messwert', 'Nacharbeit', 'Freigabe durch', 'Freigabe um']];
  const all = [...rep.people.flatMap((p) => p.tasks), ...rep.unassigned_open];
  for (const t of all) rows.push([rep.work_date, rep.branch.name, t.person || '(nicht zugewiesen)', t.title, SHIFT_DE[t.shift], STATUS_DE[t.status] || t.status, fmt(t.due_at), fmt(t.completed_at),
    t.late ? 'ja' : 'nein', t.photos, t.photo_missing ? 'ja' : '', t.measured_value != null ? `${t.measured_value} ${t.unit || ''}`.trim() : '', t.rework ? 'ja' : '', t.approved_by || '', fmt(t.approved_at)]);
  return '﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n');
}

export function registerReports({ route, db, needUser, needBranch, bad, notFound, forbidden, can, branchIdsFor, SEC_HEADERS }) {
  const latest = (b, d) => db.prepare('SELECT * FROM daily_reports WHERE branch_id = ? AND work_date = ? ORDER BY version DESC LIMIT 1').get(b, d);

  route('GET', '/api/reports/daily', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const date = ctx.query.get('date') || berlinDate();
    if (!validDate(date)) throw bad('date', 'Dieses Datum gibt es nicht');
    const versions = db.prepare(`SELECT r.version, r.generated_at, r.reason, u.display_name by_name FROM daily_reports r LEFT JOIN users u ON u.id = r.generated_by
      WHERE r.branch_id = ? AND r.work_date = ? ORDER BY r.version DESC`).all(branchId, date);
    const v = ctx.query.get('version');
    const row = v ? db.prepare('SELECT * FROM daily_reports WHERE branch_id = ? AND work_date = ? AND version = ?').get(branchId, date, Number(v)) : latest(branchId, date);
    if (v && !row) throw notFound();
    return { final: !!row, version: row?.version ?? null, generated_at: row?.generated_at ?? null, versions, report: row ? JSON.parse(row.data) : buildDailyReport(db, branchId, date) };
  });

  route('GET', '/api/reports/daily.csv', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const date = ctx.query.get('date') || berlinDate();
    if (!validDate(date)) throw bad('date', 'Dieses Datum gibt es nicht');
    const row = latest(branchId, date);
    const rep = row ? JSON.parse(row.data) : buildDailyReport(db, branchId, date);
    ctx.res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="tagesbericht-${rep.branch.id}-${date}${row ? '-v' + row.version : '-vorlaeufig'}.csv"` });
    ctx.res.end(reportCsv(rep));
    return undefined;
  });

  // Korrektur: neue Version mit Begründung (alte Versionen bleiben erhalten)
  route('POST', '/api/reports/daily/regenerate', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const date = String(ctx.body.date || '');
    if (!validDate(date) || date > berlinDate()) throw bad('date', 'Gültiges Datum, nicht in der Zukunft');
    const reason = String(ctx.body.reason || '').trim();
    if (reason.length < 3) throw bad('reason', 'Grund der Korrektur angeben');
    const r = generateDailyReport(db, branchId, date, { by: u.id, reason: reason.slice(0, 300) });
    audit(db, { actor: u.id, branch: branchId, action: 'daily_report_correct', entity: 'daily_report', id: r.id, payload: { date, version: r.version, reason } });
    return r;
  });

  route('GET', '/api/reports/daily/summary', (ctx) => {
    const u = needUser(ctx);
    const date = ctx.query.get('date') || addDays(berlinDate(), -1);
    const ids = branchIdsFor(db, u).filter((b) => can(u, b, 'manager', 'admin'));
    if (!ids.length) throw forbidden();
    return { date, branches: ids.map((b) => {
      const row = latest(b, date);
      const rep = row ? JSON.parse(row.data) : buildDailyReport(db, b, date);
      return { branch: rep.branch, final: !!row, version: row?.version ?? null, totals: rep.totals,
        people: rep.people.map((p) => ({ name: p.name, assigned: p.assigned, done: p.done, open: p.open, late: p.late })) };
    }) };
  });

  route('PUT', '/api/reports/settings', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch, 'manager', 'admin');
    const put = db.prepare('INSERT INTO branch_settings (branch_id, key, value) VALUES (?,?,?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value');
    if (b.day_close_time !== undefined) { if (!TIME.test(b.day_close_time)) throw bad('day_close_time', 'Uhrzeit HH:MM'); put.run(branchId, 'day_close_time', b.day_close_time); }
    for (const s of SHIFTS) if (b['due_' + s] !== undefined) {
      const v = b['due_' + s] || '';
      if (v && !TIME.test(v)) throw bad('due_' + s, 'Uhrzeit HH:MM oder leer');
      put.run(branchId, 'due_' + s, v);
    }
    if (b.retention_days !== undefined) {
      const n = b.retention_days === '' || b.retention_days == null ? '' : Number(b.retention_days);
      if (n !== '' && !(Number.isInteger(n) && n >= 30 && n <= 3650)) throw bad('retention_days', '30–3650 Tage oder leer');
      put.run(branchId, 'report_retention_days', String(n));
    }
    audit(db, { actor: u.id, branch: branchId, action: 'report_settings', entity: 'branch', id: branchId, payload: b });
    return { ok: true, settings: reportSettings(db, branchId) };
  });
}
