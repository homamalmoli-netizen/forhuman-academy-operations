// Zentrales Störungsmanagement, Betreiber-Übersicht und Nachschulung (Issue #20).
// Erweitert die bestehenden Meldungen (problems): Kategorie, Priorität, Verantwortlicher, Frist, Korrektur, Nachkontrolle,
// Historie und Auswertung wiederkehrender Mängel. Kritische Meldungen gehen sofort an Leitung und Betreiber (in der App;
// Push/E-Mail erst mit konfiguriertem Dienst).
import { audit, tx } from './db.js';
import { berlinDate, addDays } from './app.js';
import { berlinToUtc } from './controls.js';

export const CATEGORIES = ['hygiene', 'cooling', 'equipment', 'power', 'fire', 'glass', 'pest', 'injury', 'allergy', 'spoiled', 'cleaning', 'vehicle', 'goods', 'other'];
export const PRIORITIES = ['low', 'normal', 'high', 'critical'];
// Sicherheitsrelevant: Nachschulung braucht praktische Freigabe
const SAFETY_CATEGORIES = ['hygiene', 'cooling', 'fire', 'injury', 'allergy', 'spoiled', 'pest'];
const TEMPLATE_CAT_TO_INCIDENT = { cleaning: 'cleaning', hygiene: 'hygiene', haccp: 'cooling', equipment: 'equipment', goods: 'goods', pest: 'pest', maintenance: 'equipment', safety: 'injury', routine: 'other' };

const setting = (db, b, k, d) => db.prepare('SELECT value FROM branch_settings WHERE branch_id = ? AND key = ?').get(b, k)?.value ?? d;
export const event = (db, problemId, actor, action, note = null, target = null, assigned = null) =>
  db.prepare('INSERT INTO problem_events (problem_id, actor, action, note, target_user, assigned_user) VALUES (?,?,?,?,?,?)').run(problemId, actor, action, note, target, assigned);

/** Wiederkehrende dokumentierte Fehler → Nachschulung vorschlagen (Leitung prüft). Schwelle je Filiale einstellbar. */
export function checkRetraining(db, branchId, userId, category, notify) {
  if (!userId || !category) return null;
  const n = Number(setting(db, branchId, 'retrain_threshold', '3')) || 3;
  const days = Number(setting(db, branchId, 'retrain_days', '30')) || 30;
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const count = db.prepare(`SELECT COUNT(*) c FROM problem_events e JOIN problems p ON p.id = e.problem_id
    WHERE e.action = 'rework' AND e.target_user = ? AND p.branch_id = ? AND COALESCE(p.category, 'other') = ? AND e.created_at >= ?`).get(userId, branchId, category, since).c;
  if (count < n) return null;
  if (db.prepare(`SELECT 1 FROM retrainings WHERE user_id = ? AND branch_id = ? AND area_code = ? AND status IN ('proposed','open') `).get(userId, branchId, category)) return null;
  const safety = SAFETY_CATEGORIES.includes(category) ? 1 : 0;
  const id = Number(db.prepare("INSERT INTO retrainings (branch_id, user_id, area_code, reason, source, safety) VALUES (?,?,?,?,'auto',?)")
    .run(branchId, userId, category, `${count}× Nacharbeit in ${days} Tagen (${category})`, safety).lastInsertRowid);
  notify?.(db, branchId, 'retrain', `Nachschulung vorgeschlagen: ${db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId).display_name} (${category})`, `remind:retrain:${id}`, null, 'manager');
  return id;
}

/** Scheduler: überfällige Störungen an die Leitung, kritische ohne Verantwortlichen nach 30 Minuten an den Betreiber. */
export function escalateProblems(db, branchId, now = new Date(), notify) {
  const iso = now.toISOString();
  for (const p of db.prepare("SELECT * FROM problems WHERE branch_id = ? AND status != 'resolved' AND due_at IS NOT NULL AND due_at < ?").all(branchId, iso))
    notify?.(db, branchId, 'problem', `Störung überfällig: ${p.description.slice(0, 80)}`, `remind:prob-overdue:${p.id}`, null, 'manager');
  const t30 = new Date(now.getTime() - 30 * 60e3).toISOString();
  for (const p of db.prepare("SELECT * FROM problems WHERE branch_id = ? AND status != 'resolved' AND priority = 'critical' AND assigned_to IS NULL AND reported_at < ?").all(branchId, t30))
    for (const a of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all())
      notify?.(db, branchId, 'critical', `Kritische Störung seit 30 Min. ohne Verantwortlichen: ${p.description.slice(0, 80)}`, `remind:prob-crit:${p.id}:${a.id}`, a.id, 'admin');
}

export function registerIncidents({ route, db, needUser, needBranch, HttpError, bad, notFound, forbidden, can, branchIdsFor, notify, mediaInBranch, j }) {
  const load = (id) => { const p = db.prepare('SELECT * FROM problems WHERE id = ?').get(Number(id)); if (!p) throw notFound(); return p; };
  const localToUtc = (v) => {
    if (v === '' || v == null) return null;
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(String(v));
    if (!m) throw bad('due_at', 'Frist als Datum und Uhrzeit');
    return berlinToUtc(m[1], m[2]).toISOString();
  };

  route('PATCH', '/api/problems/:id', (ctx) => {
    const u = needUser(ctx);
    const p = load(ctx.params.id);
    const branchId = needBranch(ctx, p.branch_id, 'manager', 'admin', 'shift_lead');
    const b = ctx.body;
    const cat = b.category !== undefined ? (b.category || null) : p.category;
    if (cat && !CATEGORIES.includes(cat)) throw bad('category');
    const prio = b.priority !== undefined ? b.priority : p.priority;
    if (!PRIORITIES.includes(prio)) throw bad('priority');
    let who = p.assigned_to;
    if (b.assigned_to !== undefined) {
      who = b.assigned_to === '' || b.assigned_to == null ? null : Number(b.assigned_to);
      if (who && !db.prepare('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.branch_id = ? AND u.active = 1').get(who, branchId)) throw bad('assigned_to', 'Person nicht in dieser Filiale');
    }
    const due = b.due_at !== undefined ? localToUtc(b.due_at) : p.due_at;
    tx(db, () => {
      db.prepare('UPDATE problems SET category = ?, priority = ?, assigned_to = ?, due_at = ? WHERE id = ?').run(cat, prio, who, due, p.id);
      const changes = [cat !== p.category && `Kategorie ${cat}`, prio !== p.priority && `Priorität ${prio}`, who !== p.assigned_to && !who && 'Verantwortlich –', due !== p.due_at && `Frist ${due || '–'}`].filter(Boolean);
      const assigned = who !== p.assigned_to ? who : null;
      if (changes.length || assigned) event(db, p.id, u.id, 'update', changes.join(', ') || null, null, assigned);
      if (who && who !== p.assigned_to) notify(db, branchId, 'problem', `Dir zugewiesen: ${p.description.slice(0, 80)}`, `remind:prob-assign:${p.id}:${who}`, who, 'staff');
      if (prio === 'critical' && p.priority !== 'critical') notify(db, branchId, 'critical', `Kritische Störung: ${p.description.slice(0, 80)}`, `remind:prob-critical:${p.id}`, null, 'manager');
    });
    audit(db, { actor: u.id, branch: branchId, action: 'problem_update', entity: 'problem', id: p.id, payload: b });
    return { ok: true };
  });

  // Nachkontrolle nach Korrektur: ok → abgeschlossen; nicht ok → zurück in Nacharbeit
  route('POST', '/api/problems/:id/verify', (ctx) => {
    const u = needUser(ctx);
    const p = load(ctx.params.id);
    const branchId = needBranch(ctx, p.branch_id, 'manager', 'admin');
    if (p.status !== 'resolved') throw new HttpError(409, 'not_resolved', 'Erst nach der Korrektur nachkontrollieren');
    if (p.verified_at) throw new HttpError(409, 'verified', 'Schon nachkontrolliert');
    if (p.resolved_by === u.id && !can(u, branchId, 'admin')) throw new HttpError(403, 'self', 'Eigene Korrektur nicht selbst nachkontrollieren');
    const note = String(ctx.body.note || '').trim().slice(0, 500);
    tx(db, () => {
      if (ctx.body.ok) { db.prepare('UPDATE problems SET verified_by = ?, verified_at = ? WHERE id = ?').run(u.id, new Date().toISOString(), p.id); event(db, p.id, u.id, 'verified', note || null); }
      else {
        if (!note) throw bad('note', 'Was ist noch nicht in Ordnung?');
        db.prepare("UPDATE problems SET status = 'rework', resolved_by = NULL, resolved_at = NULL WHERE id = ?").run(p.id);
        event(db, p.id, u.id, 'reopened', note, p.resolved_by);
        if (p.assigned_to) notify(db, branchId, 'problem', `Nachkontrolle nicht bestanden: ${p.description.slice(0, 60)}`, `remind:prob-reopen:${p.id}:${Date.now()}`, p.assigned_to, 'staff');
      }
    });
    audit(db, { actor: u.id, branch: branchId, action: ctx.body.ok ? 'problem_verified' : 'problem_reopened', entity: 'problem', id: p.id, payload: { note } });
    return { ok: true };
  });

  route('GET', '/api/problems/:id/events', (ctx) => {
    needUser(ctx);
    const p = load(ctx.params.id);
    const u = ctx.user;
    if (p.assigned_to !== u.id && p.reported_by !== u.id) needBranch(ctx, p.branch_id, 'manager', 'admin', 'shift_lead'); else needBranch(ctx, p.branch_id);
    return db.prepare('SELECT e.action, e.note, e.created_at, u.display_name actor, a.display_name AS assigned FROM problem_events e LEFT JOIN users u ON u.id = e.actor LEFT JOIN users a ON a.id = e.assigned_user WHERE e.problem_id = ? ORDER BY e.id').all(p.id)
      // Der Name kommt nur aus dem eigenen Feld, das allein der Server füllt – nie aus frei eingegebenem Text
      .map(({ assigned, ...e }) => ({ ...e, note: [e.note, assigned && `Verantwortlich ${assigned}`].filter(Boolean).join(', ') || null }));
  });

  // Mir zugewiesene Störungen (Mitarbeiter)
  route('GET', '/api/problems/mine', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    return db.prepare("SELECT id, description, category, priority, due_at, status, media_id, manager_note FROM problems WHERE branch_id = ? AND assigned_to = ? AND status != 'resolved' ORDER BY due_at IS NULL, due_at").all(branchId, u.id);
  });

  // Korrektur durch die verantwortliche Person (mit Notiz, optional Foto) → danach Nachkontrolle durch die Leitung
  route('POST', '/api/problems/:id/fix', (ctx) => {
    const u = needUser(ctx);
    const p = load(ctx.params.id);
    const branchId = needBranch(ctx, p.branch_id);
    if (p.assigned_to !== u.id && !can(u, branchId, 'manager', 'admin')) throw forbidden();
    if (p.status === 'resolved') throw new HttpError(409, 'resolved');
    const note = String(ctx.body.note || '').trim();
    if (note.length < 2) throw bad('note', 'Was wurde gemacht?');
    const media = ctx.body.media_id != null ? mediaInBranch(ctx.body.media_id, branchId) : null;
    if (ctx.body.media_id != null && !media) throw bad('media');
    tx(db, () => {
      db.prepare("UPDATE problems SET status = 'resolved', manager_note = COALESCE(manager_note, '') || ?, resolved_by = ?, resolved_at = ? WHERE id = ?")
        .run(`${p.manager_note ? ' | ' : ''}Korrektur: ${note.slice(0, 300)}`, u.id, new Date().toISOString(), p.id);
      event(db, p.id, u.id, 'fixed', note.slice(0, 300) + (media ? ` [Foto ${media}]` : ''));
    });
    notify(db, branchId, 'problem', `Korrektur gemeldet – bitte nachkontrollieren: ${p.description.slice(0, 60)}`, `remind:prob-fixed:${p.id}`, null, 'manager');
    return { ok: true };
  });

  route('GET', '/api/problems/stats', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const days = Math.min(365, Math.max(7, Number(ctx.query.get('days')) || 30));
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const byCat = db.prepare(`SELECT COALESCE(category, 'other') category, COUNT(*) n, SUM(status != 'resolved') open FROM problems WHERE branch_id = ? AND reported_at >= ? GROUP BY 1 ORDER BY n DESC`).all(branchId, since);
    const now = new Date().toISOString();
    return { days, by_category: byCat, recurring: byCat.filter((c) => c.n >= 3).map((c) => c.category),
      overdue: db.prepare("SELECT COUNT(*) c FROM problems WHERE branch_id = ? AND status != 'resolved' AND due_at < ?").get(branchId, now).c,
      unverified: db.prepare("SELECT COUNT(*) c FROM problems WHERE branch_id = ? AND status = 'resolved' AND verified_at IS NULL").get(branchId).c,
      avg_hours: db.prepare("SELECT ROUND(AVG((julianday(resolved_at) - julianday(reported_at)) * 24), 1) h FROM problems WHERE branch_id = ? AND resolved_at IS NOT NULL AND reported_at >= ?").get(branchId, since).h };
  });

  // --- Nachschulung ------------------------------------------------------------
  route('GET', '/api/retrainings', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const lead = can(u, branchId, 'manager', 'admin', 'trainer');
    const rows = db.prepare(`SELECT r.*, u.display_name name, m.level, a.title area_title, a.id area_id FROM retrainings r JOIN users u ON u.id = r.user_id
      LEFT JOIN train_modules m ON m.id = r.module_id LEFT JOIN train_areas a ON a.id = m.area_id
      WHERE r.branch_id = ? ${lead ? '' : 'AND r.user_id = ? '}ORDER BY r.id DESC LIMIT 200`).all(...(lead ? [branchId] : [branchId, u.id]));
    // Abschluss erkennen: Prüfung nach Anordnung bestanden (+ praktische Freigabe bei Sicherheitsmängeln)
    for (const r of rows.filter((x) => x.status === 'open' && x.module_id)) {
      const passed = db.prepare('SELECT 1 FROM train_attempts WHERE user_id = ? AND module_id = ? AND passed = 1 AND submitted_at >= ?').get(r.user_id, r.module_id, r.reviewed_at);
      const signed = !r.safety || db.prepare('SELECT 1 FROM train_signoffs WHERE user_id = ? AND module_id = ? AND signed_at >= ?').get(r.user_id, r.module_id, r.reviewed_at);
      if (passed && signed) { db.prepare("UPDATE retrainings SET status = 'done', done_at = ? WHERE id = ?").run(new Date().toISOString(), r.id); r.status = 'done'; }
    }
    return rows.map((r) => ({ ...r, area_title: r.area_title ? j(r.area_title) : null }));
  });
  route('POST', '/api/retrainings', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch, 'manager', 'admin', 'trainer');
    const uid = Number(b.user_id);
    if (!db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND branch_id = ?').get(uid, branchId)) throw bad('user_id');
    const reason = String(b.reason || '').trim(); if (reason.length < 3) throw bad('reason');
    const mod = Number(b.module_id); if (!db.prepare('SELECT 1 FROM train_modules WHERE id = ?').get(mod)) throw bad('module_id');
    const id = Number(db.prepare("INSERT INTO retrainings (branch_id, user_id, module_id, reason, source, safety, status, created_by, reviewed_by, reviewed_at) VALUES (?,?,?,?,'manager',?,'open',?,?,?)")
      .run(branchId, uid, mod, reason.slice(0, 300), b.safety ? 1 : 0, u.id, u.id, new Date().toISOString()).lastInsertRowid);
    notify(db, branchId, 'retrain', 'Nachschulung für dich angeordnet', `remind:retrain-open:${id}`, uid, 'staff');
    return { id };
  });
  route('POST', '/api/retrainings/:id/review', (ctx) => {
    const u = needUser(ctx);
    const r = db.prepare('SELECT * FROM retrainings WHERE id = ?').get(Number(ctx.params.id)); if (!r) throw notFound();
    const branchId = needBranch(ctx, r.branch_id, 'manager', 'admin', 'trainer');
    if (r.status !== 'proposed') throw new HttpError(409, 'reviewed');
    const note = String(ctx.body.note || '').trim().slice(0, 300) || null;
    if (ctx.body.approve) {
      const mod = Number(ctx.body.module_id); if (!db.prepare('SELECT 1 FROM train_modules WHERE id = ?').get(mod)) throw bad('module_id', 'Schulungsstufe wählen');
      db.prepare("UPDATE retrainings SET status = 'open', module_id = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?").run(mod, u.id, new Date().toISOString(), note, r.id);
      notify(db, branchId, 'retrain', 'Nachschulung für dich angeordnet', `remind:retrain-open:${r.id}`, r.user_id, 'staff');
    } else {
      if (!note) throw bad('note', 'Begründung angeben');
      if (r.safety) throw new HttpError(409, 'safety', 'Bei Sicherheitsmängeln nicht verwerfen – Nachschulung anordnen');
      db.prepare("UPDATE retrainings SET status = 'dismissed', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?").run(u.id, new Date().toISOString(), note, r.id);
    }
    audit(db, { actor: u.id, branch: branchId, action: 'retrain_review', entity: 'retraining', id: r.id, payload: ctx.body });
    return { ok: true };
  });

  // --- Betreiber-Übersicht filialübergreifend (Vergleich + Drilldown je Filiale) --------------------------
  route('GET', '/api/ops/overview', (ctx) => {
    const u = needUser(ctx);
    const ids = branchIdsFor(db, u).filter((b) => can(u, b, 'manager', 'admin'));
    if (!ids.length) throw forbidden();
    const date = berlinDate(), now = new Date().toISOString();
    const one = (sql, ...a) => db.prepare(sql).get(...a).c;
    return { date, branches: ids.map((b) => ({
      branch: db.prepare('SELECT b.id, b.name, c.name AS company FROM branches b LEFT JOIN companies c ON c.id = b.company_id WHERE b.id = ?').get(b),
      tasks: one('SELECT COUNT(*) c FROM task_occurrences WHERE branch_id = ? AND work_date = ?', b, date),
      tasks_done: one("SELECT COUNT(*) c FROM task_occurrences WHERE branch_id = ? AND work_date = ? AND status IN ('done','approved')", b, date),
      tasks_overdue: one("SELECT COUNT(*) c FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.branch_id = ? AND o.work_date < ? AND t.carry_over = 1 AND o.status IN ('open','rework')", b, date),
      controls_missed: one("SELECT COUNT(*) c FROM control_runs WHERE branch_id = ? AND due_date = ? AND status != 'done' AND due_at < ?", b, date, now),
      problems_open: one("SELECT COUNT(*) c FROM problems WHERE branch_id = ? AND status != 'resolved'", b),
      problems_overdue: one("SELECT COUNT(*) c FROM problems WHERE branch_id = ? AND status != 'resolved' AND due_at < ?", b, now),
      problems_critical: one("SELECT COUNT(*) c FROM problems WHERE branch_id = ? AND status != 'resolved' AND priority = 'critical'", b),
      stock_alerts: one("SELECT COUNT(*) c FROM stock_alerts WHERE branch_id = ? AND status = 'open'", b),
      vehicles_blocked: one('SELECT COUNT(*) c FROM vehicles WHERE branch_id = ? AND blocked = 1 AND active = 1', b),
      fryers_blocked: one('SELECT COUNT(*) c FROM fryers WHERE branch_id = ? AND blocked = 1', b),
      retrainings_open: one("SELECT COUNT(*) c FROM retrainings WHERE branch_id = ? AND status IN ('proposed','open')", b),
      report_yesterday: db.prepare('SELECT version, generated_at FROM daily_reports WHERE branch_id = ? AND work_date = ? ORDER BY version DESC LIMIT 1').get(b, addDays(date, -1)) || null,
    })) };
  });
}

export { TEMPLATE_CAT_TO_INCIDENT };
