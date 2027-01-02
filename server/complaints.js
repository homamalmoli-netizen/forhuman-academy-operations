// Beschwerden, auch vertraulich (Paket A5).
// Die Person wählt Stufe und damit genau die Menschen, die sie mit Namen sieht. Dieser Leserkreis wird beim Senden festgeschrieben (complaint_readers):
// Niemand kommt später von selbst dazu, auch nicht durch eine neue Rolle. Wer seine Rolle verliert, liest nicht mehr. Ist niemand übrig, erfährt es die Person und wählt neu.
// Wer die Meldung geschrieben hat, sieht sie nur, solange niemand anderes seinen Zugang neu gesetzt hat (users.login_epoch): Sonst könnte eine Leitung über „Passwort zurücksetzen“ mitlesen.
// Dasselbe gilt für die Lesenden: Setzt jemand anderes ihren Zugang neu, fallen sie aus dem Kreis, bis die Person sie neu wählt.
// Meldungen und Protokoll verraten nichts: Hinweise gehen nur an die Lesenden persönlich, Adressen enthalten eine zufällige Kennung. Anonym ist das nicht, das sagt auch die Oberfläche.
import { createHmac, randomBytes } from 'node:crypto';
import { tx, audit } from './db.js';

export const CATEGORIES = ['work', 'team', 'lead', 'pay', 'safety', 'other'];
const LEVELS = ['branch', 'company', 'operator'], MAX_OPEN = 10;
const now = () => new Date().toISOString();
const note = (db, branch, kind, message, ref, userId, audience) => { // höchstens ein ungelesener Hinweis je Beschwerde und Person
  db.prepare('DELETE FROM notifications WHERE ref = ? AND read_at IS NULL').run(ref);
  db.prepare("INSERT INTO notifications (branch_id, kind, message, ref, user_id, audience) VALUES (?,?,?,?,?,?)").run(branch, kind, message, ref, userId, audience);
};
const homeOf = (db, c) => db.prepare('SELECT branch_id FROM memberships WHERE user_id = ? ORDER BY branch_id = ? DESC').get(c.user_id, c.branch_id)?.branch_id ?? c.branch_id;

/** Wer auf einer Stufe in Frage kommt. Geht es um die Leitung, liest keine Leitung dieser Filiale mit, auch nicht als Gesellschafts-Admin.
 *  Nur Konten mit selbst gewähltem Passwort: Einen offenen Code könnte noch jemand anderes einlösen, ein Startpasswort kennt auch, wer es vergeben hat. */
function group(db, level, branch, category, author) {
  const leads = db.prepare("SELECT DISTINCT u.id, u.display_name AS name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = ? AND m.role = 'manager' AND u.active = 1 AND u.password_hash IS NOT NULL AND u.must_change_password = 0 AND u.is_admin = 0").all(branch);
  const admins = db.prepare('SELECT u.id, u.display_name AS name FROM company_admins a JOIN users u ON u.id = a.user_id JOIN branches b ON b.company_id = a.company_id WHERE b.id = ? AND u.active = 1 AND u.password_hash IS NOT NULL AND u.must_change_password = 0 AND u.is_admin = 0').all(branch);
  const list = level === 'operator' ? db.prepare('SELECT id, display_name AS name FROM users WHERE is_admin = 1 AND active = 1 AND password_hash IS NOT NULL AND must_change_password = 0').all()
    : level === 'company' ? admins.filter((a) => category !== 'lead' || !leads.some((l) => l.id === a.id)) : category === 'lead' ? [] : [...leads, ...admins];
  return [...new Map(list.filter((p) => p.id !== author).map((p) => [p.id, p])).values()].sort((a, b) => a.id - b.id);
}
/** Wer diese Beschwerde jetzt lesen darf: festgeschrieben, weiterhin in der Rolle, und niemand anderes hat seither ihren Zugang neu gesetzt */
const readersOf = (db, c) => { const fixed = new Set(db.prepare('SELECT r.user_id FROM complaint_readers r JOIN users u ON u.id = r.user_id AND u.login_epoch = r.epoch WHERE r.complaint_id = ?').all(c.id).map((r) => r.user_id)); return group(db, c.level, c.branch_id, c.category, c.user_id).filter((p) => fixed.has(p.id)); };

/** Hinweise auf Beschwerden, die diese Person jetzt noch lesen darf (ref der Meldungen): Wer seine Rolle verliert, soll auch keinen alten Hinweis mehr sehen */
export const readableNotes = (db, userId) => db.prepare('SELECT c.* FROM complaint_readers r JOIN complaints c ON c.id = r.complaint_id WHERE r.user_id = ?').all(userId)
  .filter((c) => readersOf(db, c).some((p) => p.id === userId)).map((c) => `complaint:${c.ref}:${userId}`);

/** Stündlich: Bei offenen Beschwerden ohne verbliebene Lesende die Person einmal bitten, neu zu wählen. Nie still weitergeben. */
export const remindOrphans = (db) => tx(db, () => {
  for (const c of db.prepare("SELECT c.* FROM complaints c JOIN users u ON u.id = c.user_id AND u.active = 1 AND u.login_epoch = c.author_epoch WHERE c.status <> 'closed' AND c.orphan_told = 0").all()) {
    if (readersOf(db, c).length) continue;
    db.prepare('UPDATE complaints SET orphan_told = 1 WHERE id = ?').run(c.id);
    note(db, homeOf(db, c), 'complaint', 'Bitte sieh in „Mein Bereich“ nach: Dort wartet etwas auf deine Entscheidung.', `complaint:${c.ref}:author`, c.user_id, 'staff');
  }
});

export function registerComplaints({ route, db, needUser, needBranch, HttpError, bad, notFound }) {
  const text = (v, min = 1) => { const t = String(v ?? '').trim(); if (t.length < min) throw bad('text', min > 1 ? 'Bitte kurz beschreiben, worum es geht' : 'Bitte einen Text eingeben'); if (t.length > 4000) throw bad('text', 'Höchstens 4000 Zeichen'); return t; };
  const epoch = (userId) => db.prepare('SELECT login_epoch AS e FROM users WHERE id = ?').get(userId).e;
  /** Niedrigste erlaubte Stufe: Leitungen melden nicht an Gleichrangige, Gesellschafts-Admins nur an den Betreiber */
  const lowest = (userId, branch) => (db.prepare('SELECT 1 FROM company_admins a JOIN branches b ON b.company_id = a.company_id WHERE a.user_id = ? AND b.id = ?').get(userId, branch) ? 'operator'
    : db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND role = 'manager'").get(userId) ? 'company' : 'branch');
  const above = (a, b) => LEVELS.indexOf(a) >= LEVELS.indexOf(b);
  // Siegel über Personen und Zugangsstand, wie gerade angezeigt. Undurchsichtig: Niemand soll ablesen können, wie oft ein Zugang neu gesetzt wurde. Nach einem Neustart des Servers ist neu zu wählen
  const KEY = randomBytes(32), stand = (list) => list.map((p) => [p.id, epoch(p.id)]);
  const seal = (level, branch, category, author, list) => createHmac('sha256', KEY).update(JSON.stringify([level, branch, category, author, stand(list)])).digest('base64url');
  const option = (level, branch, category, author) => { const list = group(db, level, branch, category, author); return { level, readers: list.map((p) => p.name), reader_ids: list.map((p) => p.id), mark: seal(level, branch, category, author, list) }; };
  /** Nur genau die Menschen, die im Formular standen, mit demselben Zugang wie dort: sonst 409 statt still jemand anderes */
  const chosen = (ctx, level, branch, category, author) => {
    const list = group(db, level, branch, category, author), ids = Array.isArray(ctx.body.readers) ? ctx.body.readers.map(Number).sort((a, b) => a - b) : [];
    if (!list.length || JSON.stringify(ids) !== JSON.stringify(list.map((p) => p.id)) || ctx.body.mark !== seal(level, branch, category, author, list)) throw new HttpError(409, 'complaint_readers', 'Wer mitlesen kann, hat sich gerade geändert. Es wurde nichts gesendet. Bitte den Text kopieren, die Seite neu laden und neu wählen.');
    return list;
  };
  const fix = (id, list) => { db.prepare('DELETE FROM complaint_readers WHERE complaint_id = ?').run(id); for (const p of list) db.prepare('INSERT INTO complaint_readers (complaint_id, user_id, epoch) VALUES (?,?,?)').run(id, p.id, epoch(p.id)); };

  const load = (ctx) => {
    const u = needUser(ctx), c = db.prepare('SELECT c.*, b.name AS branch FROM complaints c JOIN branches b ON b.id = c.branch_id WHERE c.ref = ?').get(String(ctx.params.ref));
    const mine = !!c && c.user_id === u.id && c.author_epoch === epoch(u.id), readers = c ? readersOf(db, c) : [];
    if (!c || (!mine && !readers.some((p) => p.id === u.id))) throw notFound(); // gleiche Antwort wie bei einer Kennung, die es nicht gibt
    return { u, c, mine, readers };
  };
  const write = (ctx, work) => { needUser(ctx); return tx(db, work); }; // Anmeldung vor der Schreibsperre prüfen
  const log = (action, c) => audit(db, { action: `complaint_${action}`, entity: 'complaint', id: c.id });
  const tellReaders = (c) => { for (const p of readersOf(db, c)) note(db, c.branch_id, 'complaint', 'Neue Nachricht zu einer Beschwerde – bitte unter Leitung → Beschwerden lesen.', `complaint:${c.ref}:${p.id}`, p.id, 'admin'); };
  // Ohne das Wort „Beschwerde“: kann auf einem gemeinsamen Gerät zu sehen sein. Nicht, wenn der Zugang neu gesetzt wurde: Dann ist offen, wer das Konto gerade benutzt
  const tellAuthor = (c) => { if (reachable(c)) note(db, homeOf(db, c), 'complaint', 'Es gibt eine neue Antwort für dich in „Mein Bereich“.', `complaint:${c.ref}:author`, c.user_id, 'staff'); };
  const reachable = (c) => !!db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1 AND login_epoch = ?').get(c.user_id, c.author_epoch);
  const add = (c, author, kind, body) => db.prepare('INSERT INTO complaint_messages (complaint_id, author_id, kind, body) VALUES (?,?,?,?)').run(c.id, author, kind, body);
  const head = (c) => ({ id: c.ref, branch: c.branch, category: c.category, level: c.level, status: c.status, created_at: c.created_at, seen_at: c.seen_at, updated_at: c.updated_at });

  // --- Mitarbeiter --------------------------------------------------------------------------
  route('GET', '/api/my/complaints', (ctx) => {
    const u = needUser(ctx), branch = needBranch(ctx, ctx.query.get('branch')), low = lowest(u.id, branch);
    // Vor dem Absenden sichtbar: wer auf welcher Stufe lesen kann
    const options = Object.fromEntries(CATEGORIES.map((k) => [k, LEVELS.filter((l) => above(l, low)).map((l) => option(l, branch, k, u.id)).filter((o) => o.readers.length)]));
    return { can_send: !u.is_admin, categories: CATEGORIES, options,
      list: db.prepare('SELECT c.*, b.name AS branch FROM complaints c JOIN branches b ON b.id = c.branch_id WHERE c.user_id = ? AND c.author_epoch = ? ORDER BY c.updated_at DESC, c.id DESC').all(u.id, epoch(u.id)).map((c) => ({ ...head(c), orphan: c.status !== 'closed' && !readersOf(db, c).length })) };
  });
  route('POST', '/api/my/complaints', (ctx) => {
    const u = needUser(ctx), branch = needBranch(ctx, ctx.body.branch), { category, level } = ctx.body;
    if (u.is_admin) throw new HttpError(409, 'complaint_operator', 'Das Betreiberkonto kann keine Beschwerde senden.');
    if (!CATEGORIES.includes(category)) throw bad('category', 'Bitte wählen, worum es geht');
    if (!LEVELS.includes(level)) throw bad('level', 'Bitte wählen, wer es lesen darf');
    const body = text(ctx.body.text, 10);
    return tx(db, () => {
      if (!above(level, lowest(u.id, branch)) || (category === 'lead' && level === 'branch')) throw new HttpError(409, 'complaint_level', 'Diese Auswahl geht hier nicht, sonst könnte eine betroffene Person mitlesen. Bitte eine höhere Stelle wählen.');
      const list = chosen(ctx, level, branch, category, u.id), mark = epoch(u.id), at = now();
      // Zweimal abgeschickt: nicht doppelt anlegen. Nur, wenn die erste wirklich bei genau diesen Menschen liegt: gleicher Zugangsstand, dieselbe erste Nachricht, nie weitergegeben, nicht abgeschlossen
      const twin = db.prepare("SELECT c.* FROM complaints c JOIN complaint_messages m ON m.id = (SELECT MIN(f.id) FROM complaint_messages f WHERE f.complaint_id = c.id) WHERE c.status <> 'closed' AND NOT EXISTS (SELECT 1 FROM complaint_messages w WHERE w.complaint_id = c.id AND w.kind = 'raised') AND c.user_id = ? AND c.author_epoch = ? AND c.branch_id = ? AND c.level = ? AND c.category = ? AND m.body = ? AND c.created_at > ?").all(u.id, mark, branch, level, category, body, new Date(Date.now() - 120e3).toISOString())
        .find((x) => JSON.stringify(db.prepare('SELECT user_id, epoch FROM complaint_readers WHERE complaint_id = ? ORDER BY user_id').all(x.id).map((r) => [r.user_id, r.epoch])) === JSON.stringify(stand(list)));
      if (twin) return { ok: true, id: twin.ref };
      if (db.prepare("SELECT COUNT(*) AS n FROM complaints WHERE user_id = ? AND author_epoch = ? AND status <> 'closed'").get(u.id, mark).n >= MAX_OPEN) throw new HttpError(409, 'complaint_limit', `Es sind schon ${MAX_OPEN} Meldungen offen. Bitte dort weiterschreiben.`);
      const c = { ref: randomBytes(15).toString('base64url'), branch_id: branch, user_id: u.id, level, category, author_epoch: mark };
      c.id = Number(db.prepare("INSERT INTO complaints (ref, branch_id, user_id, author_epoch, category, level, status, created_at, updated_at) VALUES (?,?,?,?,?,?,'open',?,?)").run(c.ref, branch, u.id, mark, category, level, at, at).lastInsertRowid);
      fix(c.id, list); add(c, u.id, 'text', body); log('new', c); tellReaders(c);
      return { ok: true, id: c.ref };
    });
  });
  // Neu wählen, wer liest: gleiche Stufe mit den heutigen Personen oder höher. Wer nicht dabei ist, sieht danach nichts mehr
  route('POST', '/api/complaints/:ref/raise', (ctx) => write(ctx, () => {
    const { u, c, mine } = load(ctx), { level } = ctx.body; if (!mine) throw notFound();
    if (!LEVELS.includes(level) || !above(level, c.level) || !above(level, lowest(u.id, c.branch_id))) throw bad('level', 'Bitte eine andere Stelle wählen');
    const list = chosen(ctx, level, c.branch_id, c.category, c.user_id);
    db.prepare("DELETE FROM notifications WHERE kind = 'complaint' AND ref LIKE ? AND user_id <> ?").run(`complaint:${c.ref}:%`, c.user_id);
    db.prepare("UPDATE complaints SET level = ?, status = 'open', seen_at = NULL, orphan_told = 0, updated_at = ? WHERE id = ?").run(level, now(), c.id);
    fix(c.id, list); add(c, u.id, 'raised', level); log('raised', c); tellReaders({ ...c, level });
    return { ok: true };
  }));

  // --- Lesen und antworten (beide Seiten) ------------------------------------------------------
  route('GET', '/api/complaints/:ref', (ctx) => {
    const { u, c, mine, readers } = load(ctx);
    if (!mine && !c.seen_at) { c.seen_at = now(); db.prepare('UPDATE complaints SET seen_at = ? WHERE id = ? AND seen_at IS NULL').run(c.seen_at, c.id); }
    db.prepare("UPDATE notifications SET read_at = ? WHERE kind = 'complaint' AND user_id = ? AND ref LIKE ? AND read_at IS NULL").run(now(), u.id, `complaint:${c.ref}:%`);
    const author = db.prepare('SELECT display_name AS n, active FROM users WHERE id = ?').get(c.user_id), active = readers.map((p) => p.id), low = mine ? lowest(u.id, c.branch_id) : null;
    return { ...head(c), mine, name: author.n, readers: readers.map((p) => p.name), orphan: !readers.length,
      // Für die Lesenden: Die Person kommt gerade nicht an diese Beschwerde
      author_state: mine ? 'ok' : !author.active ? 'inactive' : reachable(c) ? 'ok' : 'locked', ...(mine ? {} : { author_mark: epoch(c.user_id) }),
      raise_to: mine ? LEVELS.filter((l) => above(l, c.level) && above(l, low)).map((l) => option(l, c.branch_id, c.category, c.user_id)).filter((o) => o.readers.length && (o.level !== c.level || JSON.stringify(o.reader_ids) !== JSON.stringify(active))) : [],
      messages: db.prepare('SELECT m.kind, m.body, m.created_at, m.author_id, x.display_name AS by FROM complaint_messages m JOIN users x ON x.id = m.author_id WHERE m.complaint_id = ? ORDER BY m.id').all(c.id).map(({ author_id, ...m }) => ({ ...m, own: author_id === u.id })) };
  });
  route('POST', '/api/complaints/:ref/message', (ctx) => write(ctx, () => {
    const { u, c, mine } = load(ctx), body = text(ctx.body.text), close = ctx.body.close === true;
    if (mine && close) throw bad('close');
    if (c.status === 'closed' && !mine) throw new HttpError(409, 'complaint_closed', 'Diese Beschwerde ist schon abgeschlossen. Bitte die Seite neu laden.');
    // Abschließen nur, wer den letzten Stand gesehen hat
    if (close && Number(ctx.body.seen) !== db.prepare('SELECT COUNT(*) AS n FROM complaint_messages WHERE complaint_id = ?').get(c.id).n) throw new HttpError(409, 'complaint_newer', 'Inzwischen gibt es eine neue Nachricht. Bitte den Text kopieren, die Seite neu laden und zuerst lesen.');
    // Schreibt die Person nach dem Abschluss noch einmal, ist die Sache wieder offen
    db.prepare('UPDATE complaints SET status = ?, updated_at = ? WHERE id = ?').run(mine ? (c.status === 'closed' ? 'open' : c.status) : close ? 'closed' : 'in_progress', now(), c.id);
    add(c, u.id, close ? 'closed' : 'text', body); log(close ? 'closed' : 'message', c);
    if (mine) tellReaders(c); else tellAuthor(c);
    return { ok: true };
  }));
  // Zugang der Person wurde neu gesetzt: Wer die Beschwerde ohnehin liest, schaltet sie nach persönlicher Rückfrage wieder frei
  route('POST', '/api/complaints/:ref/unlock', (ctx) => write(ctx, () => {
    const { u, c, mine } = load(ctx); if (mine || c.user_id === u.id) throw notFound();
    // Code noch nicht eingelöst oder seit dem Ansehen wieder ein neuer: Es könnte ihn noch jemand anderes einlösen
    if (Number(ctx.body.mark) !== epoch(c.user_id) || !db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1 AND password_hash IS NOT NULL AND must_change_password = 0').get(c.user_id)) throw new HttpError(409, 'complaint_unlock', 'Noch nicht möglich: Der neue Code ist noch nicht eingelöst oder wurde gerade wieder erneuert. Bitte warten, bis die Person ein eigenes Passwort hat, dann die Seite neu laden.');
    db.prepare('UPDATE complaints SET author_epoch = ?, orphan_told = 0 WHERE id = ?').run(epoch(c.user_id), c.id); log('unlock', c); tellAuthor({ ...c, author_epoch: epoch(c.user_id) });
    return { ok: true };
  }));

  // --- Leitung: was an diese Person gerichtet ist, aus allen ihren Filialen --------------------------
  route('GET', '/api/complaints', (ctx) => {
    const u = needUser(ctx), rows = db.prepare(`SELECT c.*, b.name AS branch, k.name AS company, x.display_name AS name FROM complaint_readers r JOIN complaints c ON c.id = r.complaint_id JOIN branches b ON b.id = c.branch_id JOIN companies k ON k.id = b.company_id JOIN users x ON x.id = c.user_id
      WHERE r.user_id = ? ORDER BY CASE c.status WHEN 'closed' THEN 1 ELSE 0 END, c.updated_at DESC, c.id DESC`).all(u.id);
    return { list: rows.filter((c) => readersOf(db, c).some((p) => p.id === u.id)).map((c) => ({ ...head(c), name: c.name, company: c.company, locked: c.status !== 'closed' && !reachable(c) })) };
  });
}
