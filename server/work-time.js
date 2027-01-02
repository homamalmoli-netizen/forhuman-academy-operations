// Eigene Zeiterfassung und Schichtplanung (Paket A4) – nur für Filialen ohne verbundene Kasse. Mit Kasse führt die Kasse beides, hier wird dann nichts gestempelt oder geplant.
// Gestempelt wird immer mit der Uhr des Servers. Gestempelte Zeiten werden nie überschrieben, ohne dass alter Stand, Grund und Person im Änderungsverlauf stehen; gelöscht wird nie, nur als ungültig markiert.
// Die Hinweise (Pausen, 10 Stunden, 11 Stunden Ruhe) sind eine Hilfe und keine Rechtsprüfung: Ausnahmen, Jugendliche und Tarifverträge kennt die App nicht.
import { tx, audit } from './db.js';
import { can } from './auth.js';
import { berlinDate, addDays } from './app.js';
import { berlinToUtc } from './controls.js';
import { onVacation, mayManage, isDate } from './my-area.js';
import { releaseUnplanned } from './assign.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/, MAX_HOURS = 16, HOUR = 3600e3, MIN = 60e3;
const now = () => new Date().toISOString();
const ms = (iso) => Date.parse(iso);
const de = (date) => date.split('-').reverse().join('.');
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');

/** Wer führt Dienstplan und Arbeitszeit dieser Filiale? 'pos' = Kasse verbunden und Filiale dort zugeordnet, sonst die Academy */
export const planMode = (db, branchId) => (db.prepare('SELECT 1 FROM branches b JOIN pos_connections p ON p.company_id = b.company_id AND p.enabled = 1 WHERE b.id = ? AND b.pos_store_id IS NOT NULL').get(branchId) ? 'pos' : 'own');
/** Im Herbst gibt es eine Stunde zweimal: 'first' = erste (Sommerzeit), 'second' = zweite (Winterzeit), null = Uhrzeit ist eindeutig */
export function foldOf(at) {
  const t = new Date(at), local = (x) => `${berlinDate(x)} ${clock(x)}`, same = (std) => local(new Date(t.getTime() + std * HOUR)) === local(t);
  return same(1) ? 'first' : same(-1) ? 'second' : null;
}
/** Veröffentlichte Schichten der Academy an einem Tag (für die Aufgabenverteilung) */
export const plannedByAcademy = (db, branchId, date) => (planMode(db, branchId) === 'pos' ? [] : db.prepare('SELECT s.user_id, s.starts_at, s.ends_at FROM academy_shifts s JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.branch_id = ? AND s.published = 1 AND s.starts_at >= ? AND s.starts_at < ? AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = s.user_id AND m.branch_id = s.branch_id)')
  .all(branchId, berlinToUtc(date, '00:00').toISOString(), berlinToUtc(addDays(date, 1), '00:00').toISOString()));
/** Alle Schichten einer Person aus der Academy; drafts = auch noch nicht veröffentlichte */
export const academyShiftsOf = (db, userId, since, drafts = false) => db.prepare(`SELECT s.branch_id, b.name AS branch, s.starts_at, s.ends_at, s.position FROM academy_shifts s JOIN branches b ON b.id = s.branch_id AND b.active = 1 WHERE s.user_id = ? AND s.ends_at > ? ${drafts ? '' : 'AND s.published = 1'} ORDER BY s.starts_at`)
  .all(userId, since).filter((s) => planMode(db, s.branch_id) === 'own');
/** Geltende Schichten einer Person rund um einen Zeitraum (je ein Tag davor und danach), außer einer: eigener Plan (nur Filialen, die hier planen) und Kasse (nur verbundene Filialen) */
const busy = (db, userId, a, b, except = 0, von = new Date(ms(a) - 24 * HOUR).toISOString(), bis = new Date(ms(b) + 24 * HOUR).toISOString()) => db.prepare('SELECT s.branch_id, s.starts_at, s.ends_at FROM academy_shifts s JOIN branches b ON b.id = s.branch_id AND b.active = 1 WHERE s.user_id = ? AND s.id <> ? AND s.ends_at > ? AND s.starts_at < ?').all(userId, except, von, bis).filter((s) => planMode(db, s.branch_id) === 'own')
  .concat(db.prepare('SELECT s.branch_id, s.starts_at, s.ends_at FROM pos_shifts s JOIN branches b ON b.id = s.branch_id AND b.company_id = s.company_id AND b.active = 1 WHERE s.user_id = ? AND s.ends_at > ? AND s.starts_at < ?').all(userId, von, bis).filter((s) => planMode(db, s.branch_id) === 'pos'));
const unclear = (db, e) => {
  db.prepare("UPDATE time_entries SET state = 'unclear' WHERE id = ?").run(e.id); db.prepare('UPDATE time_breaks SET ended_at = started_at WHERE entry_id = ? AND ended_at IS NULL').run(e.id);
  audit(db, { branch: e.branch_id, action: 'time_unclear', entity: 'time', id: e.id });
  db.prepare("INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, audience) VALUES (?,'time','Eine Arbeitszeit wurde nicht beendet – bitte unter Leitung → Arbeitszeiten nachtragen.',?,'manager')").run(e.branch_id, `time:${e.id}:unclear`);
};
/** Nicht beendete Zeiten als ungeklärt markieren: nach 16 Stunden, oder sofort, wenn die Person gesperrt ist oder nirgends mehr arbeitet. Keine Zeit erfinden. Nur innerhalb von tx aufrufen oder über sweepForgotten */
function markForgotten(db) {
  const old = new Date(Date.now() - MAX_HOURS * HOUR).toISOString();
  for (const e of db.prepare("SELECT e.id, e.branch_id FROM time_entries e JOIN users u ON u.id = e.user_id WHERE e.state = 'open' AND (e.started_at < ? OR u.active = 0 OR NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = e.user_id))").all(old)) unclear(db, e);
}
/** Kasse wird verbunden, getrennt oder zugeordnet (work): Wessen kommende Schichten dadurch wieder Entwurf werden, der erfährt es.
 *  Wechselt damit der geltende Plan, verlieren nicht mehr Eingeplante ihre automatisch verteilten Aufgaben. Innerhalb von tx aufrufen */
export function planMoves(db, notify, work) {
  const at = now(), list = () => db.prepare('SELECT id, branch_id, user_id FROM academy_shifts WHERE published = 1 AND starts_at > ?').all(at), before = list();
  const source = () => new Map(db.prepare('SELECT id, pos_store_id FROM branches').all().map((b) => { const mode = planMode(db, b.id); return [b.id, mode === 'pos' ? `pos:${b.pos_store_id}` : mode]; })), was = source(); work();
  for (const [branch, src] of source()) if (was.get(branch) !== src)
    for (const o of db.prepare("SELECT DISTINCT assigned_to AS user_id, MAX(work_date, ?) AS date FROM task_occurrences WHERE branch_id = ? AND assignment_mode = 'auto' AND assigned_to IS NOT NULL AND status IN ('open','rework')").all(berlinDate(), branch)) releaseUnplanned(db, branch, o.user_id, o.date);
  const still = new Set(list().map((s) => s.id)), told = new Set();
  for (const s of before) { const k = `${s.branch_id}:${s.user_id}`; if (still.has(s.id) || told.has(k)) continue; told.add(k); notify(db, s.branch_id, 'plan', 'Der Dienstplan kommt jetzt aus der Kasse. Bitte in „Mein Bereich“ nachsehen, welche Schichten gelten.', `plan:${k}:${Date.now()}`, s.user_id, 'staff'); }
}
export const sweepForgotten = (db) => tx(db, () => markForgotten(db));
/** Kontolöschung: Der Name bleibt getrennt bei den Arbeitszeiten, weil Zeitnachweise ohne Namen wertlos sind. Offene Zeiten gelten als ungeklärt. */
export function keepTimeRecords(db, userId, name, at) {
  if (!db.prepare('SELECT 1 FROM time_entries WHERE user_id = ?').get(userId)) return;
  db.prepare("UPDATE time_entries SET state = 'unclear' WHERE user_id = ? AND state = 'open'").run(userId);
  db.prepare('INSERT OR IGNORE INTO time_holders (user_id, holder_name, kept_at) VALUES (?,?,?)').run(userId, name, at);
}

function entryView(db, e, at = Date.now()) {
  const list = db.prepare('SELECT started_at, ended_at FROM time_breaks WHERE entry_id = ? ORDER BY id').all(e.id), from = ms(e.started_at), end = e.ended_at ? ms(e.ended_at) : e.state === 'open' ? at : null;
  // Gestempelte Pausen zählen nur, soweit sie in der (vielleicht geänderten) Arbeitszeit liegen
  const spans = list.map((b) => { const x = Math.max(from, ms(b.started_at)), y = Math.min(end ?? Infinity, b.ended_at ? ms(b.ended_at) : end ?? ms(b.started_at)); return Math.max(0, y - x); });
  const pauseMs = e.break_minutes === null ? spans.reduce((n, x) => n + x, 0) : e.break_minutes * MIN, pause = Math.floor(pauseMs / MIN);
  return { id: e.id, branch_id: e.branch_id, date: berlinDate(new Date(e.started_at)), started_at: e.started_at, ended_at: e.ended_at, state: e.state, source: e.source, break_minutes: pause,
    break_since: e.state === 'open' ? list.find((b) => !b.ended_at)?.started_at ?? null : null,
    work_minutes: end === null ? null : Math.max(0, Math.floor((end - from - pauseMs) / MIN)), // erst am Ende runden
    // Nur Pausen ab 15 Minuten zählen für die Pausenhinweise; eine von Hand eingetragene Pause zählt ganz
    counted_break: e.break_minutes ?? Math.floor(spans.filter((x) => x >= 15 * MIN).reduce((n, x) => n + x, 0) / MIN),
    changes: db.prepare('SELECT c.reason, c.before, c.created_at, c.changed_by_name AS by FROM time_changes c WHERE c.entry_id = ? ORDER BY c.id').all(e.id).map((c) => ({ ...c, before: JSON.parse(c.before) })) };
}
/** Hinweise je Arbeitstag einer Person. entries: Zeiten einer Person, aufsteigend (mit Vortag für die Ruhezeit) */
export function dayHints(entries) {
  const days = new Map(); for (const e of entries.filter((x) => x.state === 'closed')) days.set(e.date, [...(days.get(e.date) || []), e]);
  const out = {}; let prevEnd = null;
  for (const [date, list] of [...days].sort((a, b) => a[0].localeCompare(b[0]))) {
    // Geteilte Schicht: Die Lücke zwischen zwei Zeiten am selben Tag ist Pause
    const gaps = list.slice(1).reduce((n, e, i) => { const g = Math.floor((ms(e.started_at) - ms(list[i].ended_at)) / MIN); return n + (g >= 15 ? g : 0); }, 0);
    const work = list.reduce((n, e) => n + e.work_minutes, 0), pause = list.reduce((n, e) => n + e.counted_break, 0) + gaps, h = [];
    if (work > 9 * 60 && pause < 45) h.push('break45'); else if (work > 6 * 60 && pause < 30) h.push('break30');
    if (work > 10 * 60) h.push('over10');
    if (prevEnd !== null && ms(list[0].started_at) - prevEnd < 11 * HOUR) h.push('rest11');
    prevEnd = ms(list.at(-1).ended_at); if (h.length) out[date] = h;
  }
  return out;
}

const ENTRY = 'SELECT e.*, b.company_id, b.name AS branch FROM time_entries e JOIN branches b ON b.id = e.branch_id';
/** Stempelstand und letzte Zeiten der Person für „Mein Bereich“ */
export function myTime(db, u, branchId) {
  const own = planMode(db, branchId) === 'own', member = !!db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND branch_id = ?').get(u.id, branchId);
  const open = db.prepare(`${ENTRY} WHERE e.user_id = ? AND e.state = 'open'`).get(u.id), from = berlinToUtc(addDays(berlinDate(), -31), '00:00').toISOString();
  const entries = db.prepare(`${ENTRY} WHERE e.user_id = ? AND (e.started_at >= ? OR e.id IN (SELECT entry_id FROM time_changes WHERE created_at >= ?)) ORDER BY e.started_at`).all(u.id, from, from) /* auch ältere, wenn sie gerade geändert wurden */.map((e) => entryView(db, e));
  return { mode: own ? 'own' : 'pos', can_start: own && member && !u.is_admin, open: open ? { ...entryView(db, open), branch: open.branch } : null,
    entries: entries.filter((e) => e.state !== 'open').reverse(), hints: dayHints(entries) };
}

export function registerWorkTime({ route, db, needUser, needBranch, HttpError, bad, notFound, notify, SEC_HEADERS }) {
  const text = (v, field, max = 300) => { const t = String(v ?? '').trim(); if (t.length > max) throw bad(field, `Höchstens ${max} Zeichen`); return t; };
  const reasonOf = (ctx) => { const r = text(ctx.body.reason, 'reason'); if (r.length < 3) throw bad('reason', 'Bitte einen Grund angeben'); return r; };
  /** Datum und Uhrzeiten (Ortszeit) → UTC; Ende vor dem Beginn heißt: am nächsten Tag */
  const span = ({ date, start, end, start_fold, end_fold }) => {
    if (!isDate(date)) throw bad('date', 'Bitte das Datum angeben');
    if (typeof start !== 'string' || !TIME.test(start)) throw bad('start', 'Bitte den Beginn angeben');
    if (typeof end !== 'string' || !TIME.test(end)) throw bad('end', 'Bitte das Ende angeben');
    // Beide Uhrzeiten in der doppelten Herbststunde: Das Ende liegt in derselben Nacht, auch wenn es auf der Uhr früher ist
    const twice = (hhmm) => foldOf(berlinToUtc(date, hhmm)) !== null, endDay = end < start && !(twice(start) && twice(end)) ? addDays(date, 1) : date;
    let a = berlinToUtc(date, start), b = berlinToUtc(endDay, end);
    // Im Frühjahr fehlt eine Stunde: Uhrzeiten, die es an dem Tag nicht gibt, ablehnen statt verschieben
    for (const [x, day, want, field] of [[a, date, start, 'start'], [b, endDay, end, 'end']]) if (clock(x) !== want || berlinDate(x) !== day) throw bad(field, `Die Uhrzeit ${want} gibt es an diesem Tag wegen der Zeitumstellung nicht.`);
    // Im Herbst gibt es eine Stunde zweimal: nie raten, sondern wählen lassen
    const pick = (x, fold, want, field) => { const is = foldOf(x); if (is === null || is === fold) return x;
      if (!['first', 'second'].includes(fold)) throw bad(field, `Die Uhrzeit ${want} gibt es in dieser Nacht zweimal (Zeitumstellung). Bitte wählen: erste Stunde (Sommerzeit) oder zweite Stunde (Winterzeit).`);
      return new Date(x.getTime() + (fold === 'second' ? HOUR : -HOUR)); };
    a = pick(a, start_fold, start, 'start'); b = pick(b, end_fold, end, 'end');
    if (b <= a || b - a > MAX_HOURS * HOUR) throw bad('end', `Ende nach dem Beginn und höchstens ${MAX_HOURS} Stunden am Stück. Bitte beide Uhrzeiten prüfen.`);
    return [a.toISOString(), b.toISOString()];
  };
  const member = (userId, branchId) => db.prepare('SELECT u.id, u.display_name FROM users u WHERE u.id = ? AND u.active = 1 AND u.is_admin = 0 AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.branch_id = ?)').get(Number(userId), branchId);
  // Nachtragen geht auch für Gesperrte und Ausgetretene, die hier gearbeitet haben; stempeln und planen nur mit aktivem Konto.
  // Nachweis der früheren Zugehörigkeit: eine Arbeitszeit, eine begonnene veröffentlichte Schicht oder das unveränderliche Protokoll (Konto angelegt, Rolle vergeben oder entzogen,
  // Abgleich mit der Kasse). Nach einem Wechsel der Gesellschaft zählt nur das Protokoll ab dem Wechsel: Die neue erfährt nichts über frühere Mitarbeiter der alten
  const formerOf = (branchId) => { const since = db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM audit_log WHERE action = 'branch_company' AND branch_id = ? AND json_extract(payload, '$.from') <> json_extract(payload, '$.to')").get(branchId).n;
    return JSON.stringify(db.prepare(`SELECT entity_id AS id FROM audit_log WHERE branch_id = ?1 AND id > ?2 AND entity = 'user' AND (action = 'create_account' OR (action = 'set_roles' AND (json_array_length(payload, '$.roles') > 0 OR json_array_length(payload, '$.before') > 0)))
      UNION SELECT json_extract(payload, '$.user_id') FROM audit_log WHERE branch_id = ?1 AND id > ?2 AND action = 'registration_approved'
      UNION SELECT json_extract(j.value, '$.id') FROM audit_log a, json_each(a.payload, '$.role_changes') j WHERE a.id > ?2 AND a.action = 'pos_staff_sync' AND a.entity = 'company' AND a.entity_id = ?3 AND json_extract(j.value, '$.branch') = ?1
      UNION SELECT user_id FROM academy_shifts WHERE branch_id = ?1 AND published = 1 AND starts_at <= ?4`).all(branchId, since, companyOf(branchId), now()).map((r) => r.id).filter((id) => id !== null)); };
  const PAST = 'u.is_admin = 0 AND u.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.branch_id = ?) OR EXISTS (SELECT 1 FROM time_entries t WHERE t.user_id = u.id AND t.branch_id = ?) OR u.id IN (SELECT value FROM json_each(?)))';
  const worked = (userId, branchId) => db.prepare(`SELECT u.id FROM users u WHERE u.id = ? AND ${PAST}`).get(Number(userId), branchId, branchId, formerOf(branchId));
  // Wer jetzt woanders arbeitet: in derselben Gesellschaft nur ihr Admin, bei einer anderen nur der Betreiber. Die frühere Filiale soll weder neue Zeiten anlegen noch fremde Arbeitszeiten ertasten
  const mayAdd = (u, userId, branchId, companyId) => { const at = db.prepare('SELECT m.branch_id, b.company_id FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = ?').all(userId);
    return u.is_admin || !at.length || at.some((m) => m.branch_id === branchId) || (at.every((m) => m.company_id === companyId) && (u.company_ids || []).includes(companyId)); };
  const ELSEWHERE = 'Diese Person arbeitet nicht mehr in dieser Filiale. Zeiten an einem neuen Tag trägt der Betreiber ein, innerhalb derselben Gesellschaft auch ihr Admin.';
  const change = (entryId, u, reason, before) => db.prepare('INSERT INTO time_changes (entry_id, changed_by, changed_by_name, reason, before) VALUES (?,?,(SELECT display_name FROM users WHERE id = ?),?,?)').run(entryId, u.id, u.id, reason, JSON.stringify(before));
  const companyOf = (branch) => db.prepare('SELECT company_id FROM branches WHERE id = ?').get(branch).company_id;

  // --- Stempeln ---------------------------------------------------------------------------
  route('POST', '/api/my/time', (ctx) => {
    const u = needUser(ctx), { action } = ctx.body;
    if (!['start', 'break_start', 'break_end', 'end'].includes(action)) throw bad('action');
    const wrong = () => new HttpError(409, 'time_state', 'Der Stand hat sich geändert. Bitte die Seite neu laden.');
    return tx(db, () => {
      const at = now(); let e = db.prepare(`${ENTRY} WHERE e.user_id = ? AND e.state = 'open'`).get(u.id), forgotten = false;
      // Vergessen zu beenden: Niemand arbeitet so lange. Keine Zeit erfinden, die Leitung trägt nach
      if (e && ms(at) - ms(e.started_at) > MAX_HOURS * HOUR) { unclear(db, e); e = undefined; forgotten = true; }
      if (action === 'start') {
        const branch = needBranch(ctx, ctx.body.branch);
        if (e) throw wrong();
        if (!member(u.id, branch)) throw new HttpError(409, 'time_member', 'Hier kann nur stempeln, wer in dieser Filiale eingetragen ist.');
        if (planMode(db, branch) === 'pos') throw new HttpError(409, 'time_pos', 'Die Arbeitszeit wird in dieser Filiale an der Kasse erfasst.');
        const id = Number(db.prepare("INSERT INTO time_entries (branch_id, user_id, started_at, source, state) VALUES (?,?,?,'stamp','open')").run(branch, u.id, at).lastInsertRowid);
        audit(db, { actor: u.id, branch, action: 'time_start', entity: 'time', id });
        return { ok: true, id, forgotten };
      }
      if (forgotten) return { ok: true, forgotten };
      if (!e) throw wrong();
      const pause = db.prepare('SELECT id FROM time_breaks WHERE entry_id = ? AND ended_at IS NULL').get(e.id);
      if ((action === 'break_start' && pause) || (action === 'break_end' && !pause)) throw wrong();
      if (action === 'break_start') db.prepare('INSERT INTO time_breaks (entry_id, started_at) VALUES (?,?)').run(e.id, at);
      else if (pause) db.prepare('UPDATE time_breaks SET ended_at = ? WHERE id = ?').run(at, pause.id);
      if (action === 'end') db.prepare("UPDATE time_entries SET ended_at = ?, state = 'closed' WHERE id = ?").run(at, e.id);
      audit(db, { actor: u.id, branch: e.branch_id, action: `time_${action}`, entity: 'time', id: e.id });
      return { ok: true, id: e.id };
    });
  });

  // --- Arbeitszeiten der Filiale (Leitung) ------------------------------------------------
  const monthOf = (ctx) => { const m = ctx.query.get('month') || berlinDate().slice(0, 7); if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(m)) throw bad('month'); return m; };
  const monthData = (branch, month, u) => {
    const next = addDays(`${month}-28`, 4).slice(0, 7), a = berlinToUtc(addDays(`${month}-01`, -3), '00:00').toISOString(), b = berlinToUtc(`${next}-01`, '00:00').toISOString();
    const rows = db.prepare(`SELECT e.*, b.company_id, COALESCE(h.holder_name, u.display_name) AS name FROM time_entries e JOIN branches b ON b.id = e.branch_id JOIN users u ON u.id = e.user_id LEFT JOIN time_holders h ON h.user_id = e.user_id
      WHERE e.branch_id = ? AND e.started_at >= ? AND e.started_at < ? ORDER BY name, e.user_id, e.started_at`).all(branch, a, b);
    const people = new Map();
    for (const r of rows) { const p = people.get(r.user_id) || { user_id: r.user_id, name: r.name, can_edit: mayManage(db, u, r), all: [] }; p.all.push(entryView(db, r)); people.set(r.user_id, p); }
    return [...people.values()].map(({ all, ...p }) => {
      const entries = all.filter((e) => e.date.startsWith(month)), hints = Object.fromEntries(Object.entries(dayHints(all)).filter(([d]) => d.startsWith(month)));
      return { ...p, entries, hints, total_minutes: entries.filter((e) => e.state === 'closed').reduce((n, e) => n + e.work_minutes, 0), unclear: entries.filter((e) => e.state === 'unclear').length };
    }).filter((p) => p.entries.length);
  };
  const staffOf = (branch) => db.prepare('SELECT DISTINCT u.id, u.display_name AS name FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.branch_id = ? AND u.active = 1 AND u.is_admin = 0 ORDER BY u.display_name').all(branch);
  route('GET', '/api/time', (ctx) => {
    const branch = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin'), month = monthOf(ctx), company_id = companyOf(branch); sweepForgotten(db);
    return { month, mode: planMode(db, branch), people: monthData(branch, month, ctx.user), staff: db.prepare(`SELECT u.id, u.display_name AS name, u.active, EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.branch_id = ?) AS here FROM users u WHERE ${PAST} ORDER BY here DESC, u.active DESC, u.display_name`).all(branch, branch, branch, formerOf(branch)).map(({ active, here, ...p }) => ({ ...p, inactive: !active, left: !here })).filter((p) => mayAdd(ctx.user, p.id, branch, company_id)).filter((p) => mayManage(db, ctx.user, { user_id: p.id, branch_id: branch, company_id })) };
  });

  const NOT_YOURS = 'Diese Arbeitszeit ändert jemand anderes: nie die eigene, und die einer Leitung nur der Betreiber oder der Admin der Gesellschaft.';
  const breakOf = (v, a, b) => { const n = v === '' || v === undefined || v === null ? 0 : Number(v); if (!Number.isInteger(n) || n < 0 || n * MIN >= ms(b) - ms(a)) throw bad('break_minutes', 'Die Pause in ganzen Minuten angeben, kürzer als die Arbeitszeit'); return n; };
  const assertFree = (userId, a, b, except = 0) => {
    if (b > now()) throw bad('end', 'Das Ende liegt in der Zukunft');
    if (db.prepare("SELECT 1 FROM time_entries WHERE user_id = ? AND id <> ? AND ((state = 'closed' AND started_at < ? AND ended_at > ?) OR (state = 'open' AND started_at < ?))").get(userId, except, b, a, b)) throw new HttpError(409, 'time_overlap', 'In dieser Zeit ist für die Person schon eine Arbeitszeit eingetragen.');
  };
  const tell = (e, day, what) => { // dort, wo die Person heute arbeitet
    const b = db.prepare('SELECT branch_id FROM memberships WHERE user_id = ? ORDER BY branch_id = ? DESC').get(e.user_id, e.branch_id)?.branch_id;
    if (!b || !db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(e.user_id)) return false;
    notify(db, b, 'time', `Deine Arbeitszeit vom ${de(day)} wurde ${what}. Der Grund steht in „Mein Bereich“.`, `time:${e.id}:change:${Date.now()}`, e.user_id, 'staff'); return true;
  };
  route('POST', '/api/time', (ctx) => {
    const branch = needBranch(ctx, ctx.body.branch, 'manager', 'admin'), u = ctx.user, reason = reasonOf(ctx), [a, b] = span(ctx.body), pause = breakOf(ctx.body.break_minutes, a, b);
    return tx(db, () => {
      markForgotten(db);
      const p = worked(ctx.body.user_id, branch); if (!p) throw bad('user_id', 'Bitte eine Person dieser Filiale wählen');
      if (!mayManage(db, u, { user_id: p.id, branch_id: branch, company_id: companyOf(branch) })) throw new HttpError(403, 'time_not_yours', NOT_YOURS);
      if (!mayAdd(u, p.id, branch, companyOf(branch))) throw new HttpError(403, 'time_not_yours', ELSEWHERE);
      if (planMode(db, branch) === 'pos') throw new HttpError(409, 'time_pos', 'Die Arbeitszeit wird in dieser Filiale an der Kasse erfasst.');
      assertFree(p.id, a, b);
      const id = Number(db.prepare("INSERT INTO time_entries (branch_id, user_id, started_at, ended_at, break_minutes, source, state) VALUES (?,?,?,?,?,'manual','closed')").run(branch, p.id, a, b, pause).lastInsertRowid);
      change(id, u, reason, {});
      audit(db, { actor: u.id, branch, action: 'time_add', entity: 'time', id, payload: { from: a, to: b, break_minutes: pause } });
      return { ok: true, id, told: tell({ id, user_id: p.id, branch_id: branch }, ctx.body.date, 'nachgetragen') };
    });
  });
  const edit = (ctx, what, work, u = needUser(ctx)) => tx(db, () => { // Anmeldung vor der Schreibsperre prüfen
    markForgotten(db);
    const e = db.prepare(`${ENTRY} WHERE e.id = ?`).get(Number(ctx.params.id));
    if (!e || !can(u, e.branch_id, 'manager', 'admin')) throw notFound();
    if (!mayManage(db, u, e)) throw new HttpError(403, 'time_not_yours', NOT_YOURS);
    const reason = reasonOf(ctx), v = entryView(db, e);
    // Zwei Leitungen zugleich: nur ändern, was man gesehen hat
    if (ctx.body.seen !== undefined && Number(ctx.body.seen) !== v.changes.length) throw new HttpError(409, 'time_state', 'Diese Arbeitszeit wurde gerade geändert. Bitte die Seite neu laden.');
    if (e.state === 'open') throw new HttpError(409, 'time_open', 'Diese Arbeitszeit läuft noch. Ändern geht erst nach dem Ende.');
    if (e.state === 'void') throw new HttpError(409, 'time_state', 'Diese Arbeitszeit ist schon ungültig.');
    const more = work(e, u, v);
    change(e.id, u, reason, { started_at: v.started_at, ended_at: v.ended_at, break_minutes: v.break_minutes, state: v.state });
    db.prepare('UPDATE notifications SET read_at = ? WHERE ref = ? AND read_at IS NULL').run(now(), `time:${e.id}:unclear`);
    tell(e, v.date, what);
    return { ok: true, ...more };
  });
  route('POST', '/api/time/:id/correct', (ctx) => edit(ctx, 'geändert', (e, u, v) => {
    // Nur ersetzen, was wirklich geändert wurde: Die Uhrzeit im Formular hat keine Sekunden . In der doppelten Herbststunde gilt ohne Auswahl die bisherige
    const { date, start, end } = ctx.body, f = { start_fold: ctx.body.start_fold || (start === clock(e.started_at) ? foldOf(e.started_at) : undefined), end_fold: ctx.body.end_fold || (e.ended_at && end === clock(e.ended_at) ? foldOf(e.ended_at) : undefined) };
    const unchanged = (iso, hhmm, fold) => hhmm === clock(iso) && [null, fold].includes(foldOf(iso)), minute = (iso) => Math.floor(ms(iso) / MIN), keep = date === v.date && unchanged(e.started_at, start, f.start_fold) && e.ended_at && unchanged(e.ended_at, end, f.end_fold);
    let [a, b] = keep ? [e.started_at, e.ended_at] : span({ date, start, end, ...f });
    if (minute(a) === minute(e.started_at)) a = e.started_at; if (e.ended_at && minute(b) === minute(e.ended_at)) b = e.ended_at;
    if (b <= a || ms(b) - ms(a) > (MAX_HOURS + 1) * HOUR) throw bad('end', 'Das Ende muss nach dem Beginn liegen');
    const same = e.break_minutes === null && Number(ctx.body.break_minutes) === v.break_minutes, pause = same ? null : breakOf(ctx.body.break_minutes, a, b); // unveränderte Pause bleibt gestempelt
    if (date !== v.date && !mayAdd(u, e.user_id, e.branch_id, e.company_id)) throw new HttpError(403, 'time_not_yours', ELSEWHERE);
    assertFree(e.user_id, a, b, e.id);
    db.prepare("UPDATE time_entries SET started_at = ?, ended_at = ?, break_minutes = ?, state = 'closed' WHERE id = ?").run(a, b, pause, e.id);
    const break_minutes = entryView(db, { ...e, started_at: a, ended_at: b, break_minutes: pause, state: 'closed' }).break_minutes;
    audit(db, { actor: u.id, branch: e.branch_id, action: 'time_correct', entity: 'time', id: e.id, payload: { from: a, to: b, break_minutes } });
    return { break_minutes };
  }));
  route('POST', '/api/time/:id/void', (ctx) => edit(ctx, 'als ungültig markiert', (e, u) => {
    db.prepare("UPDATE time_entries SET state = 'void' WHERE id = ?").run(e.id);
    audit(db, { actor: u.id, branch: e.branch_id, action: 'time_void', entity: 'time', id: e.id });
  }));
  route('GET', '/api/time.csv', (ctx) => {
    const branch = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin'), month = monthOf(ctx);
    // Zellen, die eine Tabelle als Formel lesen würde, entschärfen
    const q = (v) => { const t = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
    const dur = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`, STATE = { open: 'läuft noch', closed: '', unclear: 'Ende fehlt', void: 'ungültig' };
    const rows = [['Name', 'Datum', 'Beginn', 'Ende', 'Pause (Min.)', 'Arbeitszeit', 'Stand', 'Erfasst', 'Änderungen']];
    for (const p of monthData(branch, month, ctx.user)) for (const e of p.entries) {
      rows.push([p.name, e.date, clock(e.started_at), clock(e.ended_at), e.break_minutes, e.state === 'closed' ? dur(e.work_minutes) : '', STATE[e.state], e.source === 'manual' ? 'nachgetragen' : 'gestempelt', e.changes.map((c) => `${berlinDate(new Date(c.created_at))} ${c.by}: ${c.reason}`).join(' | ')]);
    }
    audit(db, { actor: ctx.user.id, branch, action: 'time_export', entity: 'time', payload: { month } });
    ctx.res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="arbeitszeiten-${branch}-${month}.csv"` });
    ctx.res.end('\ufeff' + rows.map((r) => r.map(q).join(';')).join('\r\n'));
    return undefined;
  });

  // --- Dienstplan ---------------------------------------------------------------------------
  const weekOf = (v) => { const d = v || berlinDate(); if (!isDate(d)) throw bad('week'); return addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7)); };
  const inWeek = (branch, week) => db.prepare('SELECT s.*, u.display_name AS name FROM academy_shifts s JOIN users u ON u.id = s.user_id WHERE s.branch_id = ? AND s.starts_at >= ? AND s.starts_at < ? ORDER BY s.starts_at, u.display_name')
    .all(branch, berlinToUtc(week, '00:00').toISOString(), berlinToUtc(addDays(week, 7), '00:00').toISOString());
  const offDuring = (userId, a, b) => { const last = berlinDate(new Date(ms(b) - 1)); for (let d = berlinDate(new Date(a)); d <= last; d = addDays(d, 1)) if (onVacation(db, userId, d)) return true; return false; };
  const clash = (userId, a, b, except = 0) => busy(db, userId, a, b, except).some((s) => s.starts_at < b && s.ends_at > a);
  const shiftHints = (s) => {
    const day = (x) => berlinDate(new Date(x.starts_at)), h = [];
    if (ms(s.ends_at) - ms(s.starts_at) > 10.75 * HOUR) h.push('long');
    if (busy(db, s.user_id, s.starts_at, s.ends_at, s.id).some((n) => day(n) !== day(s)
      && [ms(s.starts_at) - ms(n.ends_at), ms(n.starts_at) - ms(s.ends_at)].some((gap) => gap >= 0 && gap < 11 * HOUR))) h.push('rest11');
    if (offDuring(s.user_id, s.starts_at, s.ends_at)) h.push('vacation');
    if (clash(s.user_id, s.starts_at, s.ends_at, s.id)) h.push('clash');
    if (!member(s.user_id, s.branch_id)) h.push('gone');
    return h;
  };
  const planBranch = (ctx) => { const b = needBranch(ctx, ctx.body.branch, 'manager', 'admin'); if (planMode(db, b) === 'pos') throw new HttpError(409, 'plan_pos', 'Der Dienstplan dieser Filiale wird in der Kasse geführt.'); return b; };
  const tellPlan = (branch, userId, day) => notify(db, branch, 'plan', `Dein Dienstplan hat sich geändert (${de(day)}). Bitte in „Mein Bereich“ nachsehen.`, `plan:${branch}:${userId}:${Date.now()}`, userId, 'staff');
  const insertShift = (branch, userId, a, b, position, by) => Number(db.prepare('INSERT INTO academy_shifts (branch_id, user_id, starts_at, ends_at, position, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)').run(branch, userId, a, b, position, by, now()).lastInsertRowid);

  route('GET', '/api/plan', (ctx) => {
    const branch = needBranch(ctx, ctx.query.get('branch'), 'shift_lead', 'manager', 'admin'), week = weekOf(ctx.query.get('week')), mode = planMode(db, branch), lead = can(ctx.user, branch, 'manager', 'admin');
    const shifts = mode === 'pos' ? [] : inWeek(branch, week).filter((s) => lead || s.published);
    return { mode, week, can_edit: lead && mode === 'own', staff: lead ? staffOf(branch) : [], drafts: shifts.filter((s) => !s.published && s.ends_at > now()).length,
      shifts: shifts.map((s) => ({ id: s.id, user_id: s.user_id, name: s.name, date: berlinDate(new Date(s.starts_at)), starts_at: s.starts_at, ends_at: s.ends_at, position: s.position, published: !!s.published, hints: lead ? shiftHints(s) : [] })) };
  });
  route('POST', '/api/plan/shifts', (ctx) => {
    const branch = planBranch(ctx), u = ctx.user, [a, b] = span(ctx.body), position = text(ctx.body.position, 'position', 80) || null, id = ctx.body.id === undefined || ctx.body.id === '' ? null : Number(ctx.body.id);
    if (ctx.body.date < berlinDate()) throw bad('date', 'Vergangene Tage lassen sich nicht mehr planen');
    if (b <= now()) throw bad('end', 'Diese Schicht wäre schon vorbei.');
    return tx(db, () => {
      const old = id === null ? null : db.prepare('SELECT * FROM academy_shifts WHERE id = ? AND branch_id = ?').get(id, branch), userId = Number(ctx.body.user_id);
      if (id !== null && !old) throw notFound();
      if (!member(userId, branch)) throw bad('user_id', 'Bitte eine Person dieser Filiale wählen');
      if (offDuring(userId, a, b)) throw new HttpError(409, 'plan_vacation', 'Die Person hat in dieser Zeit genehmigten Urlaub.');
      if (clash(userId, a, b, id ?? 0)) throw new HttpError(409, 'plan_overlap', 'Die Person ist in dieser Zeit schon eingeplant, hier oder in einer anderen Filiale.');
      if (old && ms(old.ends_at) < Date.now()) throw new HttpError(409, 'plan_past', 'Vergangene Schichten bleiben im Plan stehen.');
      if (old) db.prepare('UPDATE academy_shifts SET user_id = ?, starts_at = ?, ends_at = ?, position = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(userId, a, b, position, u.id, now(), old.id);
      const nr = old ? old.id : insertShift(branch, userId, a, b, position, u.id);
      audit(db, { actor: u.id, branch, action: old ? 'plan_change' : 'plan_add', entity: 'plan', id: nr, payload: { user_id: userId, from: a, to: b, ...(old ? { before: { user_id: old.user_id, from: old.starts_at, to: old.ends_at } } : {}) } });
      if (old?.published) { for (const day of new Set([berlinDate(new Date(old.starts_at)), ctx.body.date])) for (const p of new Set([old.user_id, userId])) releaseUnplanned(db, branch, p, day);
        tellPlan(branch, userId, ctx.body.date); if (old.user_id !== userId) tellPlan(branch, old.user_id, berlinDate(new Date(old.starts_at))); }
      return { ok: true, id: nr, hints: shiftHints({ id: nr, user_id: userId, branch_id: branch, starts_at: a, ends_at: b }) };
    });
  });
  route('POST', '/api/plan/shifts/:id/remove', (ctx) => {
    const branch = planBranch(ctx), u = ctx.user;
    return tx(db, () => {
      const s = db.prepare('SELECT * FROM academy_shifts WHERE id = ? AND branch_id = ?').get(Number(ctx.params.id), branch); if (!s) throw notFound();
      if (s.published && ms(s.ends_at) < Date.now()) throw new HttpError(409, 'plan_past', 'Vergangene Schichten bleiben im Plan stehen.');
      db.prepare('DELETE FROM academy_shifts WHERE id = ?').run(s.id);
      audit(db, { actor: u.id, branch, action: 'plan_remove', entity: 'plan', id: s.id, payload: { user_id: s.user_id, from: s.starts_at, to: s.ends_at } });
      if (s.published) { const day = berlinDate(new Date(s.starts_at)); releaseUnplanned(db, branch, s.user_id, day); tellPlan(branch, s.user_id, day); }
      return { ok: true };
    });
  });
  // Vorwoche als Entwurf übernehmen; was nicht passt (Urlaub, schon eingeplant, nicht mehr in der Filiale), wird genannt und nicht still weggelassen
  route('POST', '/api/plan/copy', (ctx) => {
    const branch = planBranch(ctx), u = ctx.user, week = weekOf(ctx.body.week), today = berlinDate();
    return tx(db, () => {
      let copied = 0; const skipped = [];
      for (const s of inWeek(branch, addDays(week, -7))) {
        const date = addDays(berlinDate(new Date(s.starts_at)), 7), skip = (why) => skipped.push({ name: s.name, date, why });
        if (date < today) { skip('Tag ist vorbei'); continue; }
        let a, b; try { [a, b] = span({ date, start: clock(s.starts_at), end: clock(s.ends_at) }); } catch (x) { if (!(x instanceof HttpError)) throw x; skip('Uhrzeit geht an diesem Tag nicht, Zeitumstellung'); continue; }
        if (b <= now()) { skip('Schicht ist schon vorbei'); continue; }
        const why = !member(s.user_id, branch) ? 'nicht mehr in der Filiale' : offDuring(s.user_id, a, b) ? 'Urlaub' : clash(s.user_id, a, b) ? 'schon eingeplant' : null;
        if (why) { skip(why); continue; }
        insertShift(branch, s.user_id, a, b, s.position, u.id); copied++;
      }
      audit(db, { actor: u.id, branch, action: 'plan_copy', entity: 'plan', payload: { week, copied, skipped: skipped.length } });
      return { ok: true, copied, skipped };
    });
  });
  route('POST', '/api/plan/publish', (ctx) => {
    const branch = planBranch(ctx), u = ctx.user, week = weekOf(ctx.body.week);
    return tx(db, () => {
      const drafts = inWeek(branch, week).filter((s) => !s.published && s.ends_at > now()); // abgelaufene Entwürfe bleiben liegen und halten nichts auf
      // Seit dem Entwurf genehmigter Urlaub, Austritt oder eine Schicht anderswo (auch aus der Kasse): erst klären, nie so veröffentlichen
      const stop = drafts.filter((s) => shiftHints(s).some((h) => ['vacation', 'gone', 'clash'].includes(h)));
      if (stop.length) throw new HttpError(409, 'plan_blocked', `Bitte zuerst ändern: ${stop.map((s) => `${s.name} (${de(berlinDate(new Date(s.starts_at)))})`).join(', ')} – Urlaub, doppelt eingeplant oder nicht mehr in der Filiale.`);
      for (const s of drafts) db.prepare('UPDATE academy_shifts SET published = 1, updated_by = ?, updated_at = ? WHERE id = ?').run(u.id, now(), s.id);
      for (const id of new Set(drafts.map((s) => s.user_id))) notify(db, branch, 'plan', `Dein Dienstplan ab ${de(week)} ist da. Bitte in „Mein Bereich“ nachsehen.`, `plan:${branch}:${id}:${Date.now()}`, id, 'staff');
      if (drafts.length) audit(db, { actor: u.id, branch, action: 'plan_publish', entity: 'plan', payload: { week, shifts: drafts.length } });
      return { ok: true, published: drafts.length };
    });
  });
}
