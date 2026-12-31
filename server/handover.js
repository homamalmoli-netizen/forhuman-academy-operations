// Schichtübergabe (Masterplan #4 Abschnitt 4, Hauptauftrag #20 Abschnitt 4).
// Zeigt, was am Ende der Schicht offen ist – nur aus vorhandenen Daten (Aufgaben, Kontrollen, Störungen, Inventur) und mit den dort
// hinterlegten Fristen und Grenzwerten. Die Schichtleitung ergänzt eine Notiz und übergibt, eine ANDERE Schichtleitung bestätigt.
// Der übergebene Stand wird festgehalten; die Datenbank (Trigger in db.js) lehnt spätere Änderungen ab.
// Beschreibungen von Störungen können Gesundheitsdaten enthalten: Im festen Stand steht nur der Verweis mit Art und Schwere. Der Text kommt bei
// jeder Anzeige frisch aus der Störung – nach heutiger Kategorie und nur für Personen, die ihn auch in der Störungsliste sehen.
// Keine Arbeitszeiterfassung: gespeichert wird nur, wann übergeben und bestätigt wurde. Die Freigabe der Schicht durch die Leitung bleibt getrennt.
import { createHash } from 'node:crypto';
import { tx, audit } from './db.js';
import { berlinDate, addDays, generateTasks } from './app.js';
import { ensureRuns, berlinToUtc } from './controls.js';
import { dailyStatus, berlinTime } from './daily.js';
import { inventoryStatus } from './inventory.js';

const SHIFTS = ['open', 'run', 'close'];
const SECTIONS = ['tasks', 'controls', 'problems', 'inventory'];
const LEAD = ['shift_lead', 'manager', 'admin'];
const SHIFT_DE = { open: 'Öffnung', run: 'Betrieb', close: 'Schließung' };
const PAGE = 20;
// Verletzung/Allergie: Beschreibung nie in der Übergabe, Details bleiben in der Störung.
const PRIVATE_CATS = ['injury', 'allergy'];
const DAY_START = '06:00'; // Arbeitstag wie im Tagesbericht: Uhrzeiten vor 06:00 gehören noch zum Vortag
const j = (s) => { try { return JSON.parse(s); } catch { return {}; } };

/** Offener Stand am Ende einer Schicht. Personen nur als Nummer, Namen kommen erst bei der Anzeige dazu. */
export function openItems(db, branchId, date, shift, now = new Date()) {
  // Übergabe für gestern: Was erst nach Ende des Arbeitstags dazukam, gehört zur nächsten Übergabe
  const from = berlinToUtc(date, DAY_START), until = berlinToUtc(addDays(date, 1), DAY_START);
  if (now >= until) now = new Date(until.getTime() - 1);
  const iso = now.toISOString(), end = shift === 'close';
  // Alles bis einschließlich dieser Schicht, dazu mitgenommene Aufgaben aus Vortagen
  const shifts = SHIFTS.slice(0, SHIFTS.indexOf(shift) + 1);
  const tasks = db.prepare(`SELECT o.shift, o.work_date, o.status, o.assigned_to, t.title FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id
    WHERE o.branch_id = ? AND ((o.work_date = ? AND o.shift IN (${shifts.map(() => '?').join(',')})) OR (o.work_date < ? AND t.carry_over = 1))
      AND (o.status IN ('open','rework') OR (o.status = 'problem' AND NOT EXISTS (SELECT 1 FROM problems p WHERE p.occurrence_id = o.id AND p.status <> 'resolved')))
    ORDER BY o.work_date, CASE o.shift WHEN 'open' THEN 0 WHEN 'run' THEN 1 ELSE 2 END, o.position, o.id`).all(branchId, date, ...shifts, date)
    .map((t) => ({ kind: t.status, title: j(t.title), shift: t.shift, date: t.work_date, person: t.assigned_to }));

  const controls = [
    ...db.prepare(`SELECT l.name, r.status, r.due_time, r.due_at, r.assigned_to, r.temp_alarm, r.temperature FROM control_runs r JOIN control_lists l ON l.id = r.list_id
      WHERE r.branch_id = ? AND r.due_date = ? AND (r.status = 'rework' OR (r.status = 'open' AND (? OR r.due_at < ?)) OR r.temp_alarm = 1) ORDER BY r.due_at, r.id`).all(branchId, date, end ? 1 : 0, iso)
      .map((r) => (r.temp_alarm ? { kind: 'temperature', text: r.name, value: r.temperature, unit: '°C', critical: true }
        : { kind: r.status === 'rework' ? 'rework' : r.due_at < iso ? 'overdue' : 'open', text: r.name, time: r.due_time, person: r.assigned_to })),
    // Vortage: je Liste eine Zeile, damit alte offene Kontrollen sichtbar bleiben, ohne alles zu überdecken
    ...db.prepare(`SELECT l.name, COUNT(*) n, MAX(r.due_date) last FROM control_runs r JOIN control_lists l ON l.id = r.list_id
      WHERE r.branch_id = ? AND r.due_date < ? AND r.status <> 'done' AND l.active = 1 GROUP BY l.id ORDER BY l.position, l.id`).all(branchId, date)
      .map((r) => ({ kind: 'older', text: r.name, value: r.n, date: r.last })),
    ...db.prepare(`SELECT p.code, p.location, r.owner_id FROM photo_control_runs r JOIN pest_points p ON p.id = r.pest_point_id WHERE r.branch_id = ? AND r.work_date = ? AND r.status <> 'approved' ORDER BY r.id`).all(branchId, date)
      .map((r) => ({ kind: 'photo', text: `${r.code} – ${r.location}`, person: r.owner_id })),
    ...db.prepare("SELECT item_name, qty, unit FROM holds WHERE branch_id = ? AND status = 'blocked' AND created_at <= ? ORDER BY id").all(branchId, iso)
      .map((h) => ({ kind: 'hold', text: h.item_name, value: h.qty, unit: h.unit, critical: true })),
    ...db.prepare("SELECT p.name FROM timers t JOIN products p ON p.id = t.product_id WHERE t.branch_id = ? AND t.kind = 'hold' AND t.status = 'running' AND t.ends_at <= ? ORDER BY t.id").all(branchId, iso)
      .map((t) => ({ kind: 'expired', title: j(t.name), critical: true })),
    ...db.prepare("SELECT m.name, b.batch_code, COALESCE(b.remaining_kg, b.meat_kg) rest FROM marinade_batches b JOIN marinades m ON m.id = b.marinade_id WHERE b.branch_id = ? AND b.status = 'active' AND b.use_by IS NOT NULL AND b.use_by <= ? ORDER BY b.id").all(branchId, iso)
      .map((b) => ({ kind: 'expired', text: `${b.name} ${b.batch_code}`, value: b.rest, unit: 'kg', critical: true })),
    ...db.prepare('SELECT name FROM fryers WHERE branch_id = ? AND blocked = 1 ORDER BY id').all(branchId).map((f) => ({ kind: 'oil', text: f.name, critical: true })),
  ];

  const problems = db.prepare(`SELECT id, category, priority FROM problems WHERE branch_id = ? AND status <> 'resolved' AND reported_at <= ?
    ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, id`).all(branchId, iso).map((p) => ({ ref: p.id, category: p.category, priority: p.priority }));

  const inventory = [];
  for (const [k, d] of Object.entries(dailyStatus(db, branchId, date, now)))
    if (d.state === 'missed' || (end && d.state === 'open')) inventory.push({ kind: 'daily_' + d.state, shift: k, time: d.deadline });
  const week = inventoryStatus(db, branchId, date);
  if (['due', 'overdue'].includes(week.state)) inventory.push({ kind: 'weekly_' + week.state, text: week.week });
  // Abweichung = gezählt ≠ Soll, so wie die Wocheninventur sie selbst festgestellt hat (Abschluss an diesem Arbeitstag)
  for (const c of db.prepare("SELECT id FROM inventory_counts WHERE branch_id = ? AND status = 'submitted' AND submitted_at >= ? AND submitted_at <= ? ORDER BY id").all(branchId, from.toISOString(), iso)) {
    for (const l of db.prepare('SELECT i.name, i.unit, l.counted, l.expected FROM inventory_lines l JOIN items i ON i.id = l.item_id WHERE l.count_id = ? AND l.expected IS NOT NULL AND ABS(l.counted - l.expected) > 0.0001 ORDER BY i.name').all(c.id))
      inventory.push({ kind: 'difference', text: l.name, value: l.counted, expected: l.expected, unit: l.unit });
  }
  for (const l of db.prepare(`SELECT i.name, i.unit, l.unusable, c.shift FROM daily_count_lines l JOIN daily_counts c ON c.id = l.count_id JOIN items i ON i.id = l.item_id WHERE c.branch_id = ? AND c.work_date = ? AND c.status = 'submitted' AND l.unusable > 0
    UNION ALL SELECT l.name, l.unit, l.unusable, c.shift FROM daily_count_pos_lines l JOIN daily_counts c ON c.id = l.count_id WHERE c.branch_id = ? AND c.work_date = ? AND c.status = 'submitted' AND l.unusable > 0 ORDER BY 4, 1`).all(branchId, date, branchId, date))
    inventory.push({ kind: 'unusable', text: l.name, value: l.unusable, unit: l.unit });
  for (const a of db.prepare("SELECT i.name, i.unit, a.level, a.qty, a.min_qty FROM stock_alerts a JOIN control_items i ON i.id = a.item_id WHERE a.branch_id = ? AND a.status <> 'resolved' AND a.created_at <= ? ORDER BY CASE a.level WHEN 'zero' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, a.id").all(branchId, iso))
    inventory.push({ kind: 'stock', text: a.name, value: a.qty, min: a.min_qty, unit: a.unit, critical: a.level === 'zero' });
  return { tasks, controls, problems, inventory };
}

const countOf = (s) => SECTIONS.reduce((n, k) => n + s[k].length, 0);
const digest = (s) => createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0, 32);

/** Löscht Übergaben nach der je Filiale eingestellten Frist. Ohne Einstellung (Standard) bleibt alles. */
export function purgeHandovers(db) {
  let n = 0;
  for (const s of db.prepare("SELECT branch_id, CAST(value AS INTEGER) days FROM branch_settings WHERE key = 'handover_retention_days' AND CAST(value AS INTEGER) >= 30").all()) {
    const c = db.prepare("DELETE FROM shift_handovers WHERE branch_id = ? AND work_date < date('now', '-' || ? || ' days')").run(s.branch_id, s.days).changes;
    if (c) audit(db, { branch: s.branch_id, action: 'handover_purge', entity: 'shift_handover', payload: { count: c, days: s.days } });
    n += c;
  }
  return n;
}

export function registerHandover({ route, db, needBranch, needAdmin, can, lang, HttpError, bad, notFound, notify }) {
  // Nur Übergaben der Gesellschaft, zu der die Filiale heute gehört: nach einem Wechsel sieht der neue Franchisenehmer die alten nicht.
  // Ausnahme: Der Betreiber sieht sie im Verlauf (gekennzeichnet), damit er Personenbezogenes auch danach schwärzen kann.
  const CURRENT = 'AND h.company_id = b.company_id';
  const FROM = `FROM shift_handovers h JOIN branches b ON b.id = h.branch_id JOIN companies co ON co.id = h.company_id
    JOIN users hu ON hu.id = h.handed_by LEFT JOIN users au ON au.id = h.accepted_by`;
  const COLS = `h.id, h.branch_id, h.work_date, h.shift, h.version, h.open_count, h.note, h.note_redacted_at, h.handed_by, h.handed_at, h.accepted_by, h.accepted_at, h.accept_note, h.accept_note_redacted_at,
    hu.display_name handed_name, au.display_name accepted_name, CASE WHEN h.company_id <> b.company_id THEN co.name END former_company,
    EXISTS (SELECT 1 FROM shift_handovers n WHERE n.branch_id = h.branch_id AND n.company_id = h.company_id AND n.work_date = h.work_date AND n.shift = h.shift AND n.version > h.version) replaced`;
  const view = (h, u) => {
    const status = h.accepted_by ? 'accepted' : h.replaced ? 'replaced' : 'pending';
    return { id: h.id, date: h.work_date, shift: h.shift, version: h.version, open_count: h.open_count, status, note: h.note, note_redacted: !!h.note_redacted_at, handed_by: h.handed_name, handed_at: h.handed_at,
      accepted_by: h.accepted_name, accepted_at: h.accepted_at, accept_note: h.accept_note, accept_note_redacted: !!h.accept_note_redacted_at, own: h.handed_by === u.id, can_accept: status === 'pending' && !h.former_company && h.handed_by !== u.id, ...(h.former_company ? { former_company: h.former_company } : {}) };
  };
  // Störung frisch laden: Schichtleitung sieht nur Art und Schwere, außer die Störung ist ihr zugewiesen (wie /api/problems und /api/problems/mine)
  const problemNow = (i, u) => {
    const p = db.prepare(`SELECT p.*, t.title FROM problems p LEFT JOIN task_occurrences o ON o.id = p.occurrence_id LEFT JOIN task_templates t ON t.id = o.template_id WHERE p.id = ?`).get(i.ref);
    if (!p) return { ...i, critical: i.priority === 'critical', text: null };
    const base = { ref: p.id, category: p.category, critical: p.priority === 'critical', resolved: p.status === 'resolved', text: null };
    if (!can(u, p.branch_id, 'manager', 'admin') && p.assigned_to !== u.id) return base;
    return { ...base, text: PRIVATE_CATS.includes(p.category) ? null : p.description, title: p.title ? j(p.title) : null, person: p.assigned_to, due_at: p.due_at, overdue: !base.resolved && !!(p.due_at && p.due_at < new Date().toISOString()) };
  };
  const show = (s, L, u) => Object.fromEntries(SECTIONS.map((k) => [k, (s[k] || []).map((i) => (k === 'problems' ? problemNow(i, u) : i)).map(({ title, person, ...i }) => ({ ...i,
    ...(title ? { title: title[L] || title.de || '' } : {}),
    person: person ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(person)?.display_name ?? null : null }))]));
  const list = (ctx, branchId, where, ...args) => db.prepare(`SELECT ${COLS} ${FROM} WHERE h.branch_id = ? ${where}`).all(branchId, ...args).map((h) => view(h, ctx.user));
  const load = (ctx, former = false) => {
    const h = db.prepare(`SELECT ${COLS}, h.snapshot ${FROM} WHERE h.id = ? ${former && ctx.user?.is_admin ? '' : CURRENT}`).get(Number(ctx.params.id));
    if (!h) throw notFound();
    needBranch(ctx, h.branch_id, ...LEAD);
    return h;
  };
  // Heute oder gestern (Schließung nach Mitternacht; vor 06:00 zählt wie im Tagesbericht noch der Vortag)
  const target = (date, shift) => {
    const today = berlinDate(), dates = [today, addDays(today, -1)];
    if (!SHIFTS.includes(shift)) throw bad('shift', 'Schicht fehlt');
    if (!dates.includes(date)) throw bad('date', 'Übergabe nur für heute oder gestern');
    return dates;
  };
  // Meldung an Leitung (Übersicht) und an jede andere Schichtleitung der Filiale (Aufgabenseite); erledigte Meldungen verschwinden dort
  const ask = (branchId, id, text, me) => {
    notify(db, branchId, 'handover', text, `handover:${id}`);
    for (const p of db.prepare("SELECT DISTINCT u.id FROM memberships m JOIN users u ON u.id = m.user_id AND u.active = 1 WHERE m.branch_id = ? AND m.role = 'shift_lead' AND u.id <> ?").all(branchId, me))
      notify(db, branchId, 'handover', text, `handover:${id}:${p.id}`, p.id, 'staff');
  };
  const askDone = (id) => db.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND (ref = ? OR ref LIKE ?)").run(new Date().toISOString(), `handover:${id}`, `handover:${id}:%`);
  const retention = (b) => Number(db.prepare("SELECT value FROM branch_settings WHERE branch_id = ? AND key = 'handover_retention_days'").get(b)?.value) || null;
  const prepare = (branchId, date) => { if (date === berlinDate()) { generateTasks(db, branchId, date); ensureRuns(db, branchId, date, notify); } };

  route('GET', '/api/handover', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    const today = berlinDate(), shift = ctx.query.get('shift');
    const date = ctx.query.get('date') || (shift === 'close' && berlinTime() < '06:00' ? addDays(today, -1) : today);
    const dates = target(date, shift);
    prepare(branchId, date);
    const items = openItems(db, branchId, date, shift);
    return { date, dates, shift, count: countOf(items), state: digest(items), sections: show(items, lang(ctx), ctx.user),
      current: list(ctx, branchId, CURRENT + ' AND h.work_date = ? AND h.shift = ? ORDER BY h.version DESC LIMIT 1', date, shift)[0] || null,
      pending: list(ctx, branchId, CURRENT + ' AND h.accepted_by IS NULL AND NOT replaced ORDER BY h.id DESC'),
      ...(ctx.user.is_admin ? { retention_days: retention(branchId) } : {}) };
  });

  route('GET', '/api/handover/history', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    const before = ctx.query.get('before') ? Number(ctx.query.get('before')) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(before)) throw bad('before');
    const rows = list(ctx, branchId, (ctx.user.is_admin ? '' : CURRENT) + ' AND h.id < ? ORDER BY h.id DESC LIMIT ?', before, PAGE + 1);
    return { items: rows.slice(0, PAGE), more: rows.length > PAGE };
  });

  route('GET', '/api/handover/:id', (ctx) => { const h = load(ctx, true); return { ...view(h, ctx.user), sections: show(j(h.snapshot), lang(ctx), ctx.user) }; });

  route('POST', '/api/handover', (ctx) => {
    const b = ctx.body, branchId = needBranch(ctx, b.branch, ...LEAD), u = ctx.user;
    target(b.date, b.shift);
    prepare(branchId, b.date);
    const note = String(b.note ?? '').trim();
    if (note.length > 1000) throw bad('note', 'Notiz höchstens 1000 Zeichen');
    return tx(db, () => {
      const last = db.prepare('SELECT id, version, accepted_by FROM shift_handovers WHERE branch_id = ? AND company_id = (SELECT company_id FROM branches WHERE id = ?) AND work_date = ? AND shift = ? ORDER BY version DESC LIMIT 1').get(branchId, branchId, b.date, b.shift);
      if (last?.accepted_by) throw new HttpError(409, 'handover_done', 'Diese Schicht ist bereits übergeben und bestätigt');
      if (Number(b.version ?? 0) !== (last?.version ?? 0)) throw new HttpError(409, 'handover_exists', 'Diese Schicht wurde gerade schon übergeben. Bitte prüfen.');
      const items = openItems(db, branchId, b.date, b.shift), n = countOf(items);
      // Niemand übergibt etwas, das er nicht gesehen hat
      if (b.state !== digest(items)) throw new HttpError(409, 'handover_changed', 'Der offene Stand hat sich geändert. Bitte noch einmal ansehen und dann übergeben.');
      if (n && note.length < 2) throw bad('note', `Noch ${n} offene Punkte. Bitte eine kurze Notiz schreiben.`);
      const version = (last?.version ?? 0) + 1;
      const id = Number(db.prepare(`INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, note, handed_by, handed_at)
        VALUES (?, (SELECT company_id FROM branches WHERE id = ?), ?,?,?,?,?,?,?,?)`).run(branchId, branchId, b.date, b.shift, version, JSON.stringify(items), n, note || null, u.id, new Date().toISOString()).lastInsertRowid);
      if (last) askDone(last.id);
      ask(branchId, id, `Schichtübergabe ${SHIFT_DE[b.shift]} ${b.date}: ${n} offene Punkte – bitte bestätigen`, u.id);
      audit(db, { actor: u.id, branch: branchId, action: 'handover_give', entity: 'shift_handover', id, payload: { date: b.date, shift: b.shift, version, open: n } });
      return { ok: true, id, version };
    });
  });

  route('POST', '/api/handover/:id/accept', (ctx) => {
    const h = load(ctx), u = ctx.user;
    if (h.handed_by === u.id) throw new HttpError(403, 'self', 'Die eigene Übergabe bestätigt eine andere Schichtleitung');
    const note = String(ctx.body.note ?? '').trim();
    if (note.length > 1000) throw bad('note', 'Notiz höchstens 1000 Zeichen');
    return tx(db, () => {
      const upd = db.prepare(`UPDATE shift_handovers SET accepted_by = ?, accepted_at = ?, accept_note = ? WHERE id = ? AND accepted_by IS NULL
        AND NOT EXISTS (SELECT 1 FROM shift_handovers n WHERE n.branch_id = shift_handovers.branch_id AND n.company_id = shift_handovers.company_id AND n.work_date = shift_handovers.work_date AND n.shift = shift_handovers.shift AND n.version > shift_handovers.version)`)
        .run(u.id, new Date().toISOString(), note || null, h.id);
      if (!upd.changes) throw new HttpError(409, 'handover_done', 'Schon bestätigt oder durch eine neue Fassung ersetzt');
      askDone(h.id);
      audit(db, { actor: u.id, branch: h.branch_id, action: 'handover_accept', entity: 'shift_handover', id: h.id, payload: { date: h.work_date, shift: h.shift, version: h.version } });
      return { ok: true };
    });
  });

  const REDACT = {
    note: 'UPDATE shift_handovers SET note = NULL, note_redacted_at = ? WHERE id = ? AND note IS NOT NULL',
    accept_note: 'UPDATE shift_handovers SET accept_note = NULL, accept_note_redacted_at = ? WHERE id = ? AND accept_note IS NOT NULL',
  };
  // Schwärzen (z. B. Name oder Gesundheitsangabe in der Notiz): nur der Betreiber. Der Text ist danach weg; das Protokoll nennt nur, welche Notiz.
  route('POST', '/api/handover/:id/redact', (ctx) => {
    const u = needAdmin(ctx), h = load(ctx, true), field = ctx.body.field;
    if (typeof field !== 'string' || !Object.hasOwn(REDACT, field)) throw bad('field');
    return tx(db, () => {
      if (!db.prepare(REDACT[field]).run(new Date().toISOString(), h.id).changes) throw new HttpError(409, 'nothing_to_redact', 'Hier steht keine Notiz (mehr)');
      audit(db, { actor: u.id, branch: h.branch_id, action: 'handover_redact', entity: 'shift_handover', id: h.id, payload: { field } });
      return { ok: true };
    });
  });

  // Aufbewahrungsfrist: nur der Betreiber, Standard leer (nichts wird gelöscht)
  route('PUT', '/api/handover/settings', (ctx) => {
    const u = needAdmin(ctx), branchId = needBranch(ctx, ctx.body.branch, 'admin'), v = ctx.body.retention_days;
    const days = v === '' || v == null ? '' : Number(v);
    if (days !== '' && !(Number.isInteger(days) && days >= 30 && days <= 3650)) throw bad('retention_days', '30–3650 Tage oder leer');
    db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?, 'handover_retention_days', ?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value").run(branchId, String(days));
    audit(db, { actor: u.id, branch: branchId, action: 'handover_retention', entity: 'branch', id: branchId, payload: { days: days || null } });
    return { ok: true };
  });
}
