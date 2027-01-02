// Persönlicher Bereich (Paket A1): eigener Dienstplan, eigene offene Aufgaben, Urlaubsanträge.
// Jede Person sieht nur sich selbst. Über Urlaub entscheidet die Filialleitung; über den einer Leitung nur der Gesellschafts-Admin oder der Betreiber, nie die Person selbst.
// Zuständig ist die Filiale des Antrags; arbeitet die Person dort nicht mehr, eine ihrer jetzigen Filialen. Alle ihre Filialen sehen die Tage, die Texte nur wer entscheidet.
// Der Dienstplan ist eine Lesekopie aus der Kasse; ohne Kasse kommt er aus der eigenen Schichtplanung (work-time.js). Kein Urlaubskonto: Anspruch und Resttage rechnet die App nicht aus.
import { tx, audit } from './db.js';
import { can, branchIdsFor } from './auth.js';
import { berlinDate, addDays } from './app.js';
import { workGate } from './readiness.js';
import { berlinToUtc } from './controls.js';
import { releaseUnplanned } from './assign.js';
import { planMode, academyShiftsOf, myTime } from './work-time.js';

const AHEAD_DAYS = 14, MAX_DAYS = 60, MAX_AHEAD = 550;
export const isDate = (s) => typeof s === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const days = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
const j = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const now = () => new Date().toISOString();

/** Genehmigter Urlaub an diesem Tag? (für die Aufgabenverteilung) */
export const onVacation = (db, userId, date) => !!db.prepare("SELECT 1 FROM vacation_requests WHERE user_id = ? AND status = 'approved' AND from_date <= ? AND to_date >= ?").get(userId, date, date);

const isCompanyAdmin = (db, userId, companyId) => !!db.prepare('SELECT 1 FROM company_admins WHERE user_id = ? AND company_id = ?').get(userId, companyId);
// Leitung in irgendeiner Filiale zählt: Sonst ließe sich die Regel über eine Filiale umgehen, in der die Person nur mitarbeitet
const leads = (db, userId, companyId) => isCompanyAdmin(db, userId, companyId) || !!db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND role = 'manager'").get(userId);
/** Darf u über Personaldaten (Urlaub, Arbeitszeit) von v.user_id entscheiden? Nie über sich selbst; über eine Leitung nur Gesellschafts-Admin oder Betreiber */
export const mayManage = (db, u, v, branches = [v.branch_id]) => v.user_id !== u.id && (u.is_admin || ((u.company_ids || []).includes(v.company_id) && !isCompanyAdmin(db, v.user_id, v.company_id))
  || (!leads(db, v.user_id, v.company_id) && branches.some((b) => can(u, b, 'manager'))));
/** Alle Meldungen zu einem Antrag entfernen */
export const dropVacationNotes = (db, id) => db.prepare('DELETE FROM notifications WHERE ref IN (?, ?, ?)').run(`vacation:${id}`, `vacation:${id}:result`, `vacation:${id}:info`);

export function registerMyArea({ route, db, needUser, needBranch, lang, HttpError, bad, notFound, notify }) {
  const note = (v, field) => { const t = String(v ?? '').trim(); if (t.length > 300) throw bad(field, 'Höchstens 300 Zeichen'); return t || null; };
  const mineView = (v) => ({ id: v.id, branch: v.branch_name, from: v.from_date, to: v.to_date, days: days(v.from_date, v.to_date), note: v.note, status: v.status, decision_note: v.decision_note, decided_at: v.decided_at, created_at: v.created_at });
  const SELECT = 'SELECT v.*, b.name AS branch_name, b.company_id, u.display_name AS name, u.active AS user_active, d.display_name AS decided_name FROM vacation_requests v JOIN branches b ON b.id = v.branch_id JOIN users u ON u.id = v.user_id LEFT JOIN users d ON d.id = v.decided_by';
  const branchesOf = (userId) => db.prepare('SELECT DISTINCT m.branch_id AS b FROM memberships m JOIN branches b ON b.id = m.branch_id AND b.active = 1 WHERE m.user_id = ?').all(userId).map((x) => x.b);
  const isLead = (userId, companyId) => leads(db, userId, companyId);
  const responsible = (v) => { const now = branchesOf(v.user_id); return now.includes(v.branch_id) || !now.length ? [v.branch_id] : now; };
  const maySee = (u, v) => [v.branch_id, ...branchesOf(v.user_id)].some((b) => can(u, b, 'manager', 'admin'));
  const mayDecide = (u, v) => mayManage(db, u, v, responsible(v));
  const dropNotes = (v) => dropVacationNotes(db, v.id);

  route('GET', '/api/my/area', (ctx) => {
    const u = needUser(ctx), branch = needBranch(ctx, ctx.query.get('branch')), L = lang(ctx), today = berlinDate();
    const branches = new Set(branchIdsFor(db, u));
    const pos = planMode(db, branch) === 'pos';
    const shifts = db.prepare(`SELECT s.branch_id, b.name AS branch, s.starts_at, s.ends_at, s.position, s.fetched_at FROM pos_shifts s JOIN branches b ON b.id = s.branch_id AND b.company_id = s.company_id AND b.active = 1
      JOIN pos_connections p ON p.company_id = s.company_id AND p.enabled = 1 WHERE s.user_id = ? AND s.ends_at > ? ORDER BY s.starts_at, s.id`).all(u.id, now())
      .concat(academyShiftsOf(db, u.id, now())).sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .filter((s) => branches.has(s.branch_id) && berlinDate(new Date(s.starts_at)) < addDays(today, AHEAD_DAYS));
    const gates = {}, open = [];
    for (const t of db.prepare(`SELECT o.id, o.shift, o.work_date, o.status, t.title, t.icon FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id
      WHERE o.assigned_to = ? AND o.branch_id = ? AND o.status IN ('open','rework') AND (o.work_date = ? OR (o.work_date < ? AND t.carry_over = 1)) ORDER BY o.work_date, o.position`).all(u.id, branch, today, today)) {
      const g = gates[t.shift] ??= workGate(db, u.id, branch, t.shift, today);
      if (g.ok) { const title = j(t.title); open.push({ id: t.id, title: title[L] || title.de || '', icon: t.icon, shift: t.shift, rework: t.status === 'rework', overdue: t.work_date < today }); }
    }
    return {
      today,
      shift_plan: { source: pos ? 'pos' : 'academy', days: AHEAD_DAYS, fetched_at: shifts.reduce((m, s) => (s.fetched_at && (!m || s.fetched_at < m) ? s.fetched_at : m), null),
        shifts: shifts.map((s) => ({ branch: s.branch, date: berlinDate(new Date(s.starts_at)), starts_at: s.starts_at, ends_at: s.ends_at, position: s.position })) },
      time: myTime(db, u, branch),
      tasks: { locked: Object.values(gates).some((g) => !g.ok), open },
      vacation: { can_request: !u.is_admin, requests: db.prepare(`${SELECT} WHERE v.user_id = ? ORDER BY v.from_date DESC, v.id DESC LIMIT 50`).all(u.id).map(mineView) },
    };
  });

  route('POST', '/api/my/vacations', (ctx) => {
    const u = needUser(ctx), branch = needBranch(ctx, ctx.body.branch), { from, to } = ctx.body, today = berlinDate();
    if (u.is_admin) throw new HttpError(409, 'vacation_operator', 'Für das Betreiberkonto gibt es keine Urlaubsanträge.');
    if (!isDate(from)) throw bad('from', 'Bitte den ersten Urlaubstag angeben');
    if (!isDate(to)) throw bad('to', 'Bitte den letzten Urlaubstag angeben');
    if (from < today) throw bad('from', 'Der erste Tag liegt in der Vergangenheit');
    if (from > addDays(today, MAX_AHEAD)) throw bad('from', 'Das Datum liegt zu weit in der Zukunft');
    if (to < from) throw bad('to', 'Der letzte Tag liegt vor dem ersten');
    if (days(from, to) > MAX_DAYS) throw bad('to', `Höchstens ${MAX_DAYS} Tage je Antrag`);
    const text = note(ctx.body.note, 'note');
    return tx(db, () => {
      if (db.prepare("SELECT 1 FROM vacation_requests WHERE user_id = ? AND status IN ('requested','approved') AND from_date <= ? AND to_date >= ?").get(u.id, to, from)) throw new HttpError(409, 'vacation_overlap', 'Für diese Tage gibt es schon einen Antrag.');
      const id = Number(db.prepare('INSERT INTO vacation_requests (branch_id, user_id, from_date, to_date, note) VALUES (?,?,?,?,?)').run(branch, u.id, from, to, text).lastInsertRowid);
      audit(db, { actor: u.id, branch, action: 'vacation_request', entity: 'vacation', id, payload: { from, to } });
      // Ohne Namen: Die Übersicht sehen auch Schichtführung und Trainer
      notify(db, branch, 'vacation', 'Neuer Urlaubsantrag – bitte unter Leitung → Urlaub entscheiden.', `vacation:${id}`, null, 'manager');
      return { ok: true, id };
    });
  });

  route('POST', '/api/my/vacations/:id/withdraw', (ctx) => {
    const u = needUser(ctx), id = Number(ctx.params.id);
    return tx(db, () => {
      const v = db.prepare('SELECT * FROM vacation_requests WHERE id = ? AND user_id = ?').get(id, u.id);
      if (!v) throw notFound();
      if (v.status !== 'requested') throw new HttpError(409, 'vacation_decided', 'Über diesen Antrag ist schon entschieden. Bitte mit der Leitung sprechen.');
      db.prepare("UPDATE vacation_requests SET status = 'withdrawn', note = NULL, decided_at = ? WHERE id = ?").run(now(), id);
      dropNotes(v);
      audit(db, { actor: u.id, branch: v.branch_id, action: 'vacation_withdraw', entity: 'vacation', id });
      return { ok: true };
    });
  });

  // --- Leitung --------------------------------------------------------------------------
  route('GET', '/api/vacations', (ctx) => {
    const branch = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin'), u = ctx.user, today = berlinDate();
    const off = db.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM vacation_requests WHERE (branch_id = ? OR user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)) AND user_id <> ? AND status = 'approved' AND from_date <= ? AND to_date >= ?");
    const plan = db.prepare('SELECT starts_at, ends_at FROM pos_shifts WHERE user_id = ?'); // alle Filialen: Urlaub gilt überall
    // Ist die Zeit schon geplant? Kasse: bis wohin die Lesekopie reicht. Eigener Plan: in jeder betroffenen Woche steht mindestens eine Schicht
    const posMax = db.prepare('SELECT MAX(starts_at) AS m FROM pos_shifts WHERE branch_id = ?').get(branch).m, own = planMode(db, branch) === 'own', monday = (d) => addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
    const inWeek = db.prepare('SELECT 1 FROM academy_shifts WHERE branch_id = ? AND starts_at >= ? AND starts_at < ?');
    const planned = (from, to) => { if (!own) return !!posMax && berlinDate(new Date(posMax)) >= to;
      for (let w = monday(from); w <= to; w = addDays(w, 7)) if (!inWeek.get(branch, berlinToUtc(w, '00:00').toISOString(), berlinToUtc(addDays(w, 7), '00:00').toISOString())) return false; return true; };
    const rows = db.prepare(`${SELECT} WHERE (v.branch_id = ? OR (v.status <> 'withdrawn' AND v.user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?))) AND (v.status = 'requested' OR v.to_date >= ?) ORDER BY CASE v.status WHEN 'requested' THEN 0 ELSE 1 END, v.from_date, v.id`).all(branch, branch, addDays(today, -90));
    const last = (iso) => berlinDate(new Date(Date.parse(iso) - 1)); // Ende genau um Mitternacht gehört noch zum Vortag
    return { today, requests: rows.map((v) => { const ok = mayDecide(u, v); return { ...mineView(v), ...(ok ? {} : { note: null, decision_note: null }), name: v.name, decided_by: v.decided_name, can_decide: ok,
      // Wer fehlt in der Zeit noch, und ist die Person schon eingeplant?
      ...(v.status === 'requested' ? { others_off: off.get(branch, branch, v.user_id, v.to_date, v.from_date).n, plan_complete: planned(v.from_date, v.to_date),
        planned_shifts: [...plan.all(v.user_id), ...academyShiftsOf(db, v.user_id, `${addDays(v.from_date, -2)}T00:00:00.000Z`, true)].filter((s) => berlinDate(new Date(s.starts_at)) <= v.to_date && last(s.ends_at) >= v.from_date).length } : {}) }; }) };
  });

  const range = (v) => [v.from_date, v.to_date].map((d) => d.split('-').reverse().join('.')).join(' – ');
  const change = (ctx, work, u = needUser(ctx)) => tx(db, () => { // Anmeldung vor der Schreibsperre prüfen
    const v = db.prepare(`${SELECT} WHERE v.id = ?`).get(Number(ctx.params.id));
    if (!v || !maySee(u, v)) throw notFound(); // fremde Nummern verraten nichts
    if (!mayDecide(u, v)) throw new HttpError(403, 'vacation_not_yours', v.user_id === u.id ? 'Über den eigenen Urlaub entscheidet jemand anderes.' : isLead(v.user_id, v.company_id) ? 'Über den Urlaub einer Leitung entscheidet der Betreiber oder der Admin der Gesellschaft.' : 'Über diesen Urlaub entscheidet die Leitung der anderen Filiale.');
    const [status, reason, text, to = v.to_date] = work(v), home = responsible(v)[0];
    db.prepare('UPDATE vacation_requests SET status = ?, to_date = ?, decision_note = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(status === 'shortened' ? 'approved' : status, to, reason, u.id, now(), v.id);
    if (status === 'approved' && v.from_date <= berlinDate() && to >= berlinDate()) for (const b of branchesOf(v.user_id)) releaseUnplanned(db, b, v.user_id, berlinDate());
    dropNotes(v);
    audit(db, { actor: u.id, branch: v.branch_id, action: `vacation_${status}`, entity: 'vacation', id: v.id, payload: { from: v.from_date, to } });
    notify(db, home, 'vacation', text, `vacation:${v.id}:result`, v.user_id, 'staff'); // dort, wo die Person heute arbeitet
    if (status === 'approved') for (const b of branchesOf(v.user_id)) if (b !== home) notify(db, b, 'vacation', 'Eine Person aus dieser Filiale hat genehmigten Urlaub – siehe Leitung → Urlaub.', `vacation:${v.id}:info`, null, 'manager');
    return { ok: true, status };
  });
  route('POST', '/api/vacations/:id/decide', (ctx) => change(ctx, (v) => {
    const { decision } = ctx.body, reason = note(ctx.body.reason, 'reason');
    if (!['approved', 'rejected'].includes(decision)) throw bad('decision');
    if (v.status !== 'requested') throw new HttpError(409, 'vacation_decided', 'Dieser Antrag ist schon entschieden oder zurückgezogen. Bitte die Seite neu laden.');
    if (decision === 'rejected' && !reason) throw bad('reason', 'Bitte einen Grund angeben');
    if (decision === 'approved' && v.to_date < berlinDate()) throw new HttpError(409, 'vacation_over', 'Diese Tage sind schon vorbei. Der Antrag kann nur abgelehnt werden.');
    if (decision === 'approved' && !v.user_active) throw new HttpError(409, 'vacation_inactive', 'Dieses Konto ist gesperrt. Der Antrag kann nur abgelehnt werden.');
    return [decision, reason, decision === 'approved' ? `Urlaub genehmigt: ${range(v)}` : `Urlaub abgelehnt: ${range(v)}. Der Grund steht in „Mein Bereich“.`];
  }));
  // Genehmigten Urlaub zurücknehmen: nur mit Grund und nur, solange er noch nicht vorbei ist
  route('POST', '/api/vacations/:id/cancel', (ctx) => change(ctx, (v) => {
    const reason = note(ctx.body.reason, 'reason');
    if (v.status !== 'approved') throw new HttpError(409, 'vacation_not_approved', 'Dieser Urlaub ist nicht (mehr) genehmigt. Bitte die Seite neu laden.');
    if (v.to_date < berlinDate()) throw new HttpError(409, 'vacation_over', 'Dieser Urlaub ist schon vorbei.');
    if (!reason) throw bad('reason', 'Bitte einen Grund angeben');
    // Schon begonnen: Die genommenen Tage bleiben, der Urlaub endet gestern
    if (v.from_date < berlinDate()) { const end = addDays(berlinDate(), -1); return ['shortened', reason, `Urlaub gekürzt: ${range({ ...v, to_date: end })}. Der Grund steht in „Mein Bereich“.`, end]; }
    return ['cancelled', reason, `Urlaub zurückgenommen: ${range(v)}. Der Grund steht in „Mein Bereich“.`];
  }));
}
