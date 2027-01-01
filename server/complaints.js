// Beschwerden, auch vertraulich (Paket A5).
// Die Person wählt, wer ihre Meldung lesen darf, und sieht die Namen vorher: Leitung der Filiale, nur die Admins der Gesellschaft oder nur der Betreiber.
// Nie lesen kann sie, wer sie geschrieben hat (als Leitung), und wer nicht gewählt wurde – auch der Betreiber nicht. Gibt es auf einer Stufe niemanden, geht sie an die nächste.
// Meldungen und Protokoll verraten nichts: Hinweise gehen nur an die Lesenden persönlich, das Protokoll nennt weder Filiale noch Person. Anonym ist das nicht, das sagt auch die Oberfläche.
import { tx, audit } from './db.js';

export const CATEGORIES = ['work', 'team', 'lead', 'pay', 'safety', 'other'];
const LEVELS = ['branch', 'company', 'operator'], MAX_OPEN = 10;
const now = () => new Date().toISOString();

export function registerComplaints({ route, db, needUser, needBranch, HttpError, bad, notFound, notify }) {
  const text = (v, min = 1) => { const t = String(v ?? '').trim(); if (t.length < min) throw bad('text', min > 1 ? 'Bitte kurz beschreiben, worum es geht' : 'Bitte einen Text eingeben'); if (t.length > 4000) throw bad('text', 'Höchstens 4000 Zeichen'); return t; };
  const companyOf = (branch) => db.prepare('SELECT company_id FROM branches WHERE id = ?').get(branch).company_id;
  const admins = (company) => db.prepare('SELECT u.id, u.display_name AS name FROM company_admins a JOIN users u ON u.id = a.user_id WHERE a.company_id = ? AND u.active = 1 AND u.is_admin = 0').all(company);
  const GROUP = {
    branch: (branch) => [...db.prepare("SELECT DISTINCT u.id, u.display_name AS name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = ? AND m.role = 'manager' AND u.active = 1 AND u.is_admin = 0").all(branch), ...admins(companyOf(branch))],
    company: (branch) => admins(companyOf(branch)),
    operator: () => db.prepare('SELECT id, display_name AS name FROM users WHERE is_admin = 1 AND active = 1').all(),
  };
  /** Wer eine Meldung dieser Stufe jetzt lesen darf. Ist dort niemand (mehr), liest die nächste Stufe: Eine Meldung bleibt nie ungelesen liegen. */
  function readers(level, branch, author) {
    for (const l of LEVELS.slice(LEVELS.indexOf(level))) {
      const list = [...new Map(GROUP[l](branch).filter((p) => p.id !== author).map((p) => [p.id, p])).values()];
      if (list.length || l === 'operator') return { level: l, list };
    }
    return { level: 'operator', list: [] };
  }
  /** Niedrigste erlaubte Stufe: Leitungen melden nicht an Gleichrangige, Gesellschafts-Admins nur an den Betreiber. Geht es um die Leitung, liest sie nicht mit. */
  const lowest = (userId, branch, category) => {
    if (admins(companyOf(branch)).some((p) => p.id === userId)) return 'operator';
    return category === 'lead' || db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND role = 'manager'").get(userId) ? 'company' : 'branch';
  };
  const above = (a, b) => LEVELS.indexOf(a) >= LEVELS.indexOf(b);

  const load = (ctx) => {
    const u = needUser(ctx), c = db.prepare('SELECT c.*, b.name AS branch FROM complaints c JOIN branches b ON b.id = c.branch_id WHERE c.id = ?').get(Number(ctx.params.id));
    const mine = c?.user_id === u.id, r = c ? readers(c.level, c.branch_id, c.user_id) : null;
    if (!c || (!mine && !r.list.some((p) => p.id === u.id))) throw notFound(); // gleiche Antwort wie bei einer Nummer, die es nicht gibt
    return { u, c, mine, r };
  };
  const log = (action, c, actor = null) => audit(db, { actor, action: `complaint_${action}`, entity: 'complaint', id: c.id });
  const tellReaders = (c) => { for (const p of readers(c.level, c.branch_id, c.user_id).list) notify(db, c.branch_id, 'complaint', 'Neue Nachricht zu einer Beschwerde – bitte unter Leitung → Beschwerden lesen.', `complaint:${c.id}:${p.id}:${Date.now()}`, p.id, 'admin'); };
  // Ohne das Wort „Beschwerde“: Die Meldung kann auf einem gemeinsamen Gerät zu sehen sein. In einer Filiale, in der die Person heute arbeitet
  const tellAuthor = (c) => { const b = db.prepare('SELECT branch_id FROM memberships WHERE user_id = ? ORDER BY branch_id = ? DESC').get(c.user_id, c.branch_id)?.branch_id ?? c.branch_id;
    notify(db, b, 'complaint', 'Es gibt eine neue Antwort für dich in „Mein Bereich“.', `complaint:${c.id}:author:${Date.now()}`, c.user_id, 'staff'); };
  const dropNotes = (c) => db.prepare("DELETE FROM notifications WHERE kind = 'complaint' AND ref LIKE ?").run(`complaint:${c.id}:%`);
  const add = (c, author, kind, body) => db.prepare('INSERT INTO complaint_messages (complaint_id, author_id, kind, body) VALUES (?,?,?,?)').run(c.id, author, kind, body);
  const head = (c) => ({ id: c.id, branch: c.branch, category: c.category, level: c.level, status: c.status, created_at: c.created_at, seen_at: c.seen_at, updated_at: c.updated_at });

  // --- Mitarbeiter --------------------------------------------------------------------------
  route('GET', '/api/my/complaints', (ctx) => {
    const u = needUser(ctx), branch = needBranch(ctx, ctx.query.get('branch'));
    // Vor dem Absenden sichtbar: wer auf welcher Stufe lesen kann
    const options = Object.fromEntries(CATEGORIES.map((k) => [k, LEVELS.filter((l) => above(l, lowest(u.id, branch, k))).map((l) => ({ l, r: readers(l, branch, u.id) })).filter((x) => x.r.level === x.l && x.r.list.length).map((x) => ({ level: x.l, readers: x.r.list.map((p) => p.name) }))]));
    return { can_send: !u.is_admin, categories: CATEGORIES, options, list: db.prepare('SELECT c.*, b.name AS branch FROM complaints c JOIN branches b ON b.id = c.branch_id WHERE c.user_id = ? ORDER BY c.updated_at DESC, c.id DESC').all(u.id).map(head) };
  });
  route('POST', '/api/my/complaints', (ctx) => {
    const u = needUser(ctx), branch = needBranch(ctx, ctx.body.branch), { category, level } = ctx.body;
    if (u.is_admin) throw new HttpError(409, 'complaint_operator', 'Das Betreiberkonto kann keine Beschwerde senden.');
    if (!CATEGORIES.includes(category)) throw bad('category', 'Bitte wählen, worum es geht');
    if (!LEVELS.includes(level)) throw bad('level', 'Bitte wählen, wer es lesen darf');
    const body = text(ctx.body.text, 10);
    return tx(db, () => {
      if (!above(level, lowest(u.id, branch, category))) throw new HttpError(409, 'complaint_level', 'Diese Auswahl geht hier nicht, sonst könnte eine betroffene Person mitlesen. Bitte eine höhere Stelle wählen.');
      const r = readers(level, branch, u.id);
      // Die Auswahl im Formular ist veraltet (z. B. Leitung inzwischen gewechselt): nicht still an jemand anderen schicken
      if (r.level !== level || !r.list.length) throw new HttpError(409, 'complaint_readers', 'Auf dieser Stufe gibt es gerade niemanden. Bitte die Seite neu laden und neu wählen.');
      if (db.prepare("SELECT COUNT(*) AS n FROM complaints WHERE user_id = ? AND status <> 'closed'").get(u.id).n >= MAX_OPEN) throw new HttpError(409, 'complaint_limit', `Es sind schon ${MAX_OPEN} Meldungen offen. Bitte dort weiterschreiben.`);
      const at = now(), c = { id: Number(db.prepare("INSERT INTO complaints (branch_id, user_id, category, level, status, created_at, updated_at) VALUES (?,?,?,?,'open',?,?)").run(branch, u.id, category, level, at, at).lastInsertRowid), branch_id: branch, user_id: u.id, level };
      add(c, u.id, 'text', body); log('new', c); tellReaders(c);
      return { ok: true, id: c.id };
    });
  });
  // An eine höhere Stelle geben: Wer bisher gelesen hat, sieht danach nichts mehr davon (außer er gehört auch dort dazu)
  route('POST', '/api/complaints/:id/raise', (ctx) => tx(db, () => {
    const { u, c, mine } = load(ctx), { level } = ctx.body; if (!mine) throw notFound();
    if (!LEVELS.includes(level) || LEVELS.indexOf(level) <= LEVELS.indexOf(c.level)) throw bad('level', 'Bitte eine höhere Stelle wählen');
    const r = readers(level, c.branch_id, c.user_id); if (r.level !== level || !r.list.length) throw new HttpError(409, 'complaint_readers', 'Auf dieser Stufe gibt es gerade niemanden. Bitte die Seite neu laden und neu wählen.');
    db.prepare("UPDATE complaints SET level = ?, status = 'open', seen_at = NULL, updated_at = ? WHERE id = ?").run(level, now(), c.id);
    add(c, u.id, 'raised', level); dropNotes(c); log('raised', c); tellReaders({ ...c, level });
    return { ok: true };
  }));

  // --- Lesen und antworten (beide Seiten) ------------------------------------------------------
  route('GET', '/api/complaints/:id', (ctx) => {
    const { u, c, mine, r } = load(ctx);
    if (!mine && !c.seen_at) { db.prepare('UPDATE complaints SET seen_at = ? WHERE id = ? AND seen_at IS NULL').run(now(), c.id); c.seen_at = now(); }
    if (!mine) db.prepare("UPDATE notifications SET read_at = ? WHERE kind = 'complaint' AND user_id = ? AND ref LIKE ? AND read_at IS NULL").run(now(), u.id, `complaint:${c.id}:%`);
    const author = db.prepare('SELECT display_name AS n FROM users WHERE id = ?').get(c.user_id).n;
    return { ...head(c), mine, name: author, readers: r.list.map((p) => p.name),
      raise_to: mine ? LEVELS.slice(LEVELS.indexOf(c.level) + 1).map((l) => ({ l, x: readers(l, c.branch_id, c.user_id) })).filter((o) => o.x.level === o.l && o.x.list.length).map((o) => ({ level: o.l, readers: o.x.list.map((p) => p.name) })) : [],
      messages: db.prepare('SELECT m.kind, m.body, m.created_at, m.author_id, x.display_name AS by FROM complaint_messages m JOIN users x ON x.id = m.author_id WHERE m.complaint_id = ? ORDER BY m.id').all(c.id).map(({ author_id, ...m }) => ({ ...m, own: author_id === u.id })) };
  });
  route('POST', '/api/complaints/:id/message', (ctx) => tx(db, () => {
    const { u, c, mine } = load(ctx), body = text(ctx.body.text), close = ctx.body.close === true;
    if (mine && close) throw bad('close');
    if (c.status === 'closed' && !mine) throw new HttpError(409, 'complaint_closed', 'Diese Beschwerde ist schon abgeschlossen. Bitte die Seite neu laden.');
    // Schreibt die Person nach dem Abschluss noch einmal, ist die Sache wieder offen
    db.prepare('UPDATE complaints SET status = ?, updated_at = ? WHERE id = ?').run(mine ? (c.status === 'closed' ? 'open' : c.status) : close ? 'closed' : 'in_progress', now(), c.id);
    add(c, u.id, close ? 'closed' : 'text', body); log(close ? 'closed' : 'message', c);
    if (mine) tellReaders(c); else tellAuthor(c);
    return { ok: true };
  }));

  // --- Leitung: was diese Person lesen darf, aus allen ihren Filialen -----------------------------
  route('GET', '/api/complaints', (ctx) => {
    const u = needUser(ctx), rows = db.prepare(`SELECT c.*, b.name AS branch, k.name AS company, x.display_name AS name FROM complaints c JOIN branches b ON b.id = c.branch_id JOIN companies k ON k.id = b.company_id JOIN users x ON x.id = c.user_id
      ORDER BY CASE c.status WHEN 'closed' THEN 1 ELSE 0 END, c.updated_at DESC, c.id DESC`).all();
    return { list: rows.filter((c) => readers(c.level, c.branch_id, c.user_id).list.some((p) => p.id === u.id)).map((c) => ({ ...head(c), name: c.name, company: c.company })) };
  });
}
