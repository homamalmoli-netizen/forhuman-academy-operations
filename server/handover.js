// Schichtübergabe (Masterplan #4 Abschnitt 4, Hauptauftrag #20 Abschnitt 4).
// Zeigt, was am Ende der Schicht offen ist – nur aus vorhandenen Daten (Aufgaben, Kontrollen, Störungen, Inventur) und mit den dort
// hinterlegten Fristen und Grenzwerten. Die Schichtleitung ergänzt eine Notiz und übergibt, eine ANDERE Schichtleitung bestätigt.
// Der übergebene Stand wird festgehalten; die Datenbank (Trigger in db.js) lehnt spätere Änderungen ab.
// Keine Arbeitszeiterfassung: gespeichert wird nur, wann übergeben und bestätigt wurde. Die Freigabe der Schicht durch die Leitung bleibt getrennt.
import { createHash } from 'node:crypto';
import { tx, audit } from './db.js';
import { berlinDate, addDays, generateTasks } from './app.js';
import { ensureRuns } from './controls.js';
import { dailyStatus, berlinTime } from './daily.js';
import { inventoryStatus } from './inventory.js';

const SHIFTS = ['open', 'run', 'close'];
const SECTIONS = ['tasks', 'controls', 'problems', 'inventory'];
const LEAD = ['shift_lead', 'manager', 'admin'];
const SHIFT_DE = { open: 'Öffnung', run: 'Betrieb', close: 'Schließung' };
const PAGE = 20;
// Angaben zu Verletzung/Allergie können Gesundheitsdaten sein: nicht dauerhaft in die Übergabe kopieren, Details bleiben in der Störung.
const PRIVATE_CATS = ['injury', 'allergy'];
const j = (s) => { try { return JSON.parse(s); } catch { return {}; } };

/** Offener Stand am Ende einer Schicht. Personen nur als Nummer, Namen kommen erst bei der Anzeige dazu. */
export function openItems(db, branchId, date, shift, now = new Date()) {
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
    ...db.prepare(`SELECT p.code, p.location, r.owner_id FROM photo_control_runs r JOIN pest_points p ON p.id = r.pest_point_id WHERE r.branch_id = ? AND r.work_date = ? AND r.status <> 'approved' ORDER BY r.id`).all(branchId, date)
      .map((r) => ({ kind: 'photo', text: `${r.code} – ${r.location}`, person: r.owner_id })),
    ...db.prepare("SELECT item_name, qty, unit FROM holds WHERE branch_id = ? AND status = 'blocked' ORDER BY id").all(branchId)
      .map((h) => ({ kind: 'hold', text: h.item_name, value: h.qty, unit: h.unit, critical: true })),
    ...db.prepare("SELECT p.name FROM timers t JOIN products p ON p.id = t.product_id WHERE t.branch_id = ? AND t.kind = 'hold' AND t.status = 'running' AND t.ends_at <= ? ORDER BY t.id").all(branchId, iso)
      .map((t) => ({ kind: 'expired', title: j(t.name), critical: true })),
    ...db.prepare("SELECT m.name, b.batch_code, COALESCE(b.remaining_kg, b.meat_kg) rest FROM marinade_batches b JOIN marinades m ON m.id = b.marinade_id WHERE b.branch_id = ? AND b.status = 'active' AND b.use_by IS NOT NULL AND b.use_by <= ? ORDER BY b.id").all(branchId, iso)
      .map((b) => ({ kind: 'expired', text: `${b.name} ${b.batch_code}`, value: b.rest, unit: 'kg', critical: true })),
    ...db.prepare('SELECT name FROM fryers WHERE branch_id = ? AND blocked = 1 ORDER BY id').all(branchId).map((f) => ({ kind: 'oil', text: f.name, critical: true })),
  ];

  const problems = db.prepare(`SELECT p.id, p.description, p.category, p.priority, p.status, p.assigned_to, p.due_at, t.title FROM problems p
    LEFT JOIN task_occurrences o ON o.id = p.occurrence_id LEFT JOIN task_templates t ON t.id = o.template_id
    WHERE p.branch_id = ? AND p.status <> 'resolved' ORDER BY CASE p.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, p.id`).all(branchId)
    .map((p) => ({ kind: p.status, ref: p.id, category: p.category, text: PRIVATE_CATS.includes(p.category) ? null : p.description, title: p.title ? j(p.title) : null,
      critical: p.priority === 'critical', person: p.assigned_to, due_at: p.due_at, overdue: !!(p.due_at && p.due_at < iso) }));

  const inventory = [];
  for (const [k, d] of Object.entries(dailyStatus(db, branchId, date, now)))
    if (d.state === 'missed' || (end && d.state === 'open')) inventory.push({ kind: 'daily_' + d.state, shift: k, time: d.deadline });
  const week = inventoryStatus(db, branchId, date);
  if (['due', 'overdue'].includes(week.state)) inventory.push({ kind: 'weekly_' + week.state, text: week.week });
  // Abweichung = gezählt ≠ Soll, so wie die Wocheninventur sie selbst festgestellt hat (Abschluss an diesem Tag)
  for (const c of db.prepare("SELECT id, submitted_at FROM inventory_counts WHERE branch_id = ? AND status = 'submitted' ORDER BY id DESC LIMIT 5").all(branchId)) {
    if (berlinDate(new Date(c.submitted_at)) !== date) continue;
    for (const l of db.prepare('SELECT i.name, i.unit, l.counted, l.expected FROM inventory_lines l JOIN items i ON i.id = l.item_id WHERE l.count_id = ? AND l.expected IS NOT NULL AND ABS(l.counted - l.expected) > 0.0001 ORDER BY i.name').all(c.id))
      inventory.push({ kind: 'difference', text: l.name, value: l.counted, expected: l.expected, unit: l.unit });
  }
  for (const l of db.prepare("SELECT i.name, i.unit, l.unusable FROM daily_count_lines l JOIN daily_counts c ON c.id = l.count_id JOIN items i ON i.id = l.item_id WHERE c.branch_id = ? AND c.work_date = ? AND c.status = 'submitted' AND l.unusable > 0 ORDER BY c.shift, i.name").all(branchId, date))
    inventory.push({ kind: 'unusable', text: l.name, value: l.unusable, unit: l.unit });
  for (const a of db.prepare("SELECT i.name, i.unit, a.level, a.qty, a.min_qty FROM stock_alerts a JOIN control_items i ON i.id = a.item_id WHERE a.branch_id = ? AND a.status <> 'resolved' ORDER BY CASE a.level WHEN 'zero' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, a.id").all(branchId))
    inventory.push({ kind: 'stock', text: a.name, value: a.qty, min: a.min_qty, unit: a.unit, critical: a.level === 'zero' });
  return { tasks, controls, problems, inventory };
}

const countOf = (s) => SECTIONS.reduce((n, k) => n + s[k].length, 0);
const digest = (s) => createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0, 32);

export function registerHandover({ route, db, needBranch, lang, HttpError, bad, notFound, notify }) {
  // Nur Übergaben der Gesellschaft, zu der die Filiale heute gehört: nach einem Wechsel sieht der neue Franchisenehmer die alten nicht.
  const FROM = `FROM shift_handovers h JOIN branches b ON b.id = h.branch_id AND b.company_id = h.company_id
    JOIN users hu ON hu.id = h.handed_by LEFT JOIN users au ON au.id = h.accepted_by`;
  const COLS = `h.id, h.branch_id, h.work_date, h.shift, h.version, h.open_count, h.note, h.handed_by, h.handed_at, h.accepted_by, h.accepted_at, h.accept_note,
    hu.display_name handed_name, au.display_name accepted_name,
    EXISTS (SELECT 1 FROM shift_handovers n WHERE n.branch_id = h.branch_id AND n.work_date = h.work_date AND n.shift = h.shift AND n.version > h.version) replaced`;
  const view = (h, u) => {
    const status = h.accepted_by ? 'accepted' : h.replaced ? 'replaced' : 'pending';
    return { id: h.id, date: h.work_date, shift: h.shift, version: h.version, open_count: h.open_count, status, note: h.note, handed_by: h.handed_name, handed_at: h.handed_at,
      accepted_by: h.accepted_name, accepted_at: h.accepted_at, accept_note: h.accept_note, own: h.handed_by === u.id, can_accept: status === 'pending' && h.handed_by !== u.id };
  };
  const show = (s, L) => Object.fromEntries(SECTIONS.map((k) => [k, (s[k] || []).map(({ title, person, ...i }) => ({ ...i,
    ...(title ? { title: title[L] || title.de || '' } : {}),
    person: person ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(person)?.display_name ?? null : null }))]));
  const list = (ctx, branchId, where = '', ...args) => db.prepare(`SELECT ${COLS} ${FROM} WHERE h.branch_id = ? ${where}`).all(branchId, ...args).map((h) => view(h, ctx.user));
  const load = (ctx) => {
    const h = db.prepare(`SELECT ${COLS}, h.snapshot ${FROM} WHERE h.id = ?`).get(Number(ctx.params.id));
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
  const prepare = (branchId, date) => { if (date === berlinDate()) { generateTasks(db, branchId, date); ensureRuns(db, branchId, date, notify); } };

  route('GET', '/api/handover', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    const today = berlinDate(), shift = ctx.query.get('shift');
    const date = ctx.query.get('date') || (shift === 'close' && berlinTime() < '06:00' ? addDays(today, -1) : today);
    const dates = target(date, shift);
    prepare(branchId, date);
    const items = openItems(db, branchId, date, shift);
    return { date, dates, shift, count: countOf(items), state: digest(items), sections: show(items, lang(ctx)),
      current: list(ctx, branchId, 'AND h.work_date = ? AND h.shift = ? ORDER BY h.version DESC LIMIT 1', date, shift)[0] || null,
      pending: list(ctx, branchId, 'AND h.accepted_by IS NULL AND NOT replaced ORDER BY h.id DESC') };
  });

  route('GET', '/api/handover/history', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    const before = ctx.query.get('before') ? Number(ctx.query.get('before')) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(before)) throw bad('before');
    const rows = list(ctx, branchId, 'AND h.id < ? ORDER BY h.id DESC LIMIT ?', before, PAGE + 1);
    return { items: rows.slice(0, PAGE), more: rows.length > PAGE };
  });

  route('GET', '/api/handover/:id', (ctx) => { const h = load(ctx); return { ...view(h, ctx.user), sections: show(j(h.snapshot), lang(ctx)) }; });

  route('POST', '/api/handover', (ctx) => {
    const b = ctx.body, branchId = needBranch(ctx, b.branch, ...LEAD), u = ctx.user;
    target(b.date, b.shift);
    prepare(branchId, b.date);
    const note = String(b.note ?? '').trim();
    if (note.length > 1000) throw bad('note', 'Notiz höchstens 1000 Zeichen');
    return tx(db, () => {
      const last = db.prepare('SELECT version, accepted_by FROM shift_handovers WHERE branch_id = ? AND work_date = ? AND shift = ? ORDER BY version DESC LIMIT 1').get(branchId, b.date, b.shift);
      if (last?.accepted_by) throw new HttpError(409, 'handover_done', 'Diese Schicht ist bereits übergeben und bestätigt');
      if (Number(b.version ?? 0) !== (last?.version ?? 0)) throw new HttpError(409, 'handover_exists', 'Diese Schicht wurde gerade schon übergeben. Bitte prüfen.');
      const items = openItems(db, branchId, b.date, b.shift), n = countOf(items);
      // Niemand übergibt etwas, das er nicht gesehen hat
      if (b.state !== digest(items)) throw new HttpError(409, 'handover_changed', 'Der offene Stand hat sich geändert. Bitte noch einmal ansehen und dann übergeben.');
      if (n && note.length < 2) throw bad('note', `Noch ${n} offene Punkte. Bitte eine kurze Notiz schreiben.`);
      const version = (last?.version ?? 0) + 1;
      const id = Number(db.prepare(`INSERT INTO shift_handovers (branch_id, company_id, work_date, shift, version, snapshot, open_count, note, handed_by, handed_at)
        VALUES (?, (SELECT company_id FROM branches WHERE id = ?), ?,?,?,?,?,?,?,?)`).run(branchId, branchId, b.date, b.shift, version, JSON.stringify(items), n, note || null, u.id, new Date().toISOString()).lastInsertRowid);
      notify(db, branchId, 'handover', `Schichtübergabe ${SHIFT_DE[b.shift]} ${b.date}: ${n} offene Punkte – bitte bestätigen`, `handover:${id}`);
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
        AND NOT EXISTS (SELECT 1 FROM shift_handovers n WHERE n.branch_id = shift_handovers.branch_id AND n.work_date = shift_handovers.work_date AND n.shift = shift_handovers.shift AND n.version > shift_handovers.version)`)
        .run(u.id, new Date().toISOString(), note || null, h.id);
      if (!upd.changes) throw new HttpError(409, 'handover_done', 'Schon bestätigt oder durch eine neue Fassung ersetzt');
      audit(db, { actor: u.id, branch: h.branch_id, action: 'handover_accept', entity: 'shift_handover', id: h.id, payload: { date: h.work_date, shift: h.shift, version: h.version } });
      return { ok: true };
    });
  });
}
