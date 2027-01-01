import {photoConfig,approvedPhotos} from './photo-controls.js';
// Tägliche Inventur (Früh-/Spätschicht mit Frist), Schädlingskontrolle, Mitarbeiter-Handbuch und Einarbeitungsbestätigung.
import { tx, audit } from './db.js';
import { berlinDate } from './app.js';
import { branchSetting } from './inventory.js';
import { unitFactor, int, storeMark, STOCK_VERSION_MISSING, STORE_CHANGED } from './pos-data.js';
import { HANDBOOK, HANDBOOK_VERSION, ONBOARDING_AREAS, ONBOARDING_STATEMENT, PEST_AREAS, PEST_GUIDE } from './handbook.js';

export const DAILY_SHIFTS = ['early', 'late'];
const DEFAULT_DEADLINE = { early: '17:00', late: '23:00' };

export function berlinTime(d = new Date()) {
  return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}
export const deadlineFor = (db, branchId, shift) => branchSetting(db, branchId, `daily_deadline_${shift}`, DEFAULT_DEADLINE[shift]);

export function dailyStatus(db, branchId, date = berlinDate(), now = new Date()) {
  const out = {};
  const nowLocal = `${berlinDate(now)} ${berlinTime(now)}`;
  // Tage vor Beginn der digitalen Tagesinventur nicht als "verpasst" werten
  const first = db.prepare('SELECT MIN(work_date) d FROM daily_counts WHERE branch_id = ?').get(branchId).d;
  const before = date < berlinDate(now) && (!first || date < first);
  for (const shift of DAILY_SHIFTS) {
    const deadline = deadlineFor(db, branchId, shift);
    const c = db.prepare(`SELECT c.*, u.display_name AS by FROM daily_counts c LEFT JOIN users u ON u.id = c.submitted_by
      WHERE c.branch_id = ? AND c.work_date = ? AND c.shift = ?`).get(branchId, date, shift);
    const done = c?.status === 'submitted';
    const late = !done && !(c?.kept_on_time && date === berlinDate(now)) && nowLocal > `${date} ${deadline}`;
    out[shift] = { deadline, state: done ? (c.on_time ? 'on_time' : 'late_done') : !c && before ? 'none' : late ? 'missed' : 'open',
      by: c?.by ?? null, submitted_at: c?.submitted_at ?? null, count_id: c?.id ?? null };
  }
  return out;
}

const remind = (db, branchId, ref, kind, message) =>
  db.prepare('INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref) VALUES (?,?,?,?)').run(branchId, kind, message, ref).changes;

/** Erinnerung 60 Minuten vor der Frist und Meldung bei verpasster Frist (je Anlass einmal). */
export function runDailyReminders(db, branchId, now = new Date()) {
  const date = berlinDate(now);
  const st = dailyStatus(db, branchId, date, now);
  const label = { early: 'Frühschicht', late: 'Spätschicht' };
  let n = 0;
  for (const shift of DAILY_SHIFTS) {
    const s = st[shift];
    if (s.state === 'missed') n += remind(db, branchId, `remind:daily:${date}:${shift}:missed`, 'daily_inventory', `Tagesinventur ${label[shift]} nicht bis ${s.deadline} Uhr abgeschlossen.`);
    if (s.state === 'open') {
      const [h, m] = s.deadline.split(':').map(Number);
      const [nh, nm] = berlinTime(now).split(':').map(Number);
      const minutesLeft = h * 60 + m - (nh * 60 + nm);
      if (minutesLeft <= 60 && minutesLeft >= 0) n += remind(db, branchId, `remind:daily:${date}:${shift}:soon`, 'daily_inventory', `Tagesinventur ${label[shift]}: noch ${minutesLeft} Minuten bis ${s.deadline} Uhr.`);
    }
  }
  return n;
}

function dailyItems(db) {
  return db.prepare('SELECT id, name, unit, category, meat FROM items WHERE active = 1 AND daily_count = 1 ORDER BY meat DESC, category, name').all();
}

/** Fleisch-Auswertung: Anfangsbestand (letzte Zählung), Zugang (Wareneingang seitdem), Verbrauch, Rest, nicht verwendbar. */
function meatReport(db, branchId, count) {
  const prev = db.prepare(`SELECT * FROM daily_counts WHERE branch_id = ? AND status = 'submitted' AND submitted_at < ? ORDER BY submitted_at DESC LIMIT 1`).get(branchId, count.submitted_at);
  // Fleischzeilen beider Listen in der Einheit der Academy; Kassenartikel zählen über ihren zugeordneten Fleischartikel
  const meatLines = (countId) => [...db.prepare('SELECT l.item_id, l.counted, l.marinated, l.unusable, i.name, i.unit FROM daily_count_lines l JOIN items i ON i.id = l.item_id WHERE count_id = ? AND i.meat = 1').all(countId),
    ...db.prepare('SELECT l.meat_item_id AS item_id, l.counted, l.marinated, l.unusable, l.unit AS pos_unit, i.name, i.unit FROM daily_count_pos_lines l JOIN items i ON i.id = l.meat_item_id WHERE count_id = ?').all(countId)
      .map((l) => { const f = unitFactor(l.pos_unit, l.unit) ?? 1, c = (v) => (v == null ? null : Math.round(v * f * 1000) / 1000); return { ...l, counted: c(l.counted), marinated: c(l.marinated), unusable: c(l.unusable) }; })];
  const before = new Map((prev ? meatLines(prev.id) : []).map((l) => [l.item_id, l.counted]));
  return meatLines(count.id).map((l) => {
    const start = before.get(l.item_id) ?? null;
    const incoming = prev ? db.prepare(`SELECT COALESCE(SUM(quantity),0) q FROM goods_receipts WHERE branch_id = ? AND item_id = ? AND decision = 'accepted' AND created_at > ? AND created_at <= ?`)
      .get(branchId, l.item_id, prev.submitted_at, count.submitted_at).q : null;
    const usage = start != null ? Math.round((start + incoming - l.counted - (l.unusable || 0)) * 1000) / 1000 : null;
    return { item: l.name, unit: l.unit, start, incoming, usage, rest: l.counted, marinated: l.marinated, unusable: l.unusable };
  });
}

export function registerDaily({ route, db, needUser, needBranch, HttpError, bad, can, notify, uploadDir, posData }) {
  // Artikel aus dem POS oder aus der Academy. Abgegebene Zählungen zeigen, was gezählt wurde; ein Entwurf der Academy-Liste wird mit ihr beendet.
  // Fällt die Kassenliste mitten im Entwurf weg, gilt wieder die vollständige Liste der Academy – ein halber Entwurf ist nie „vollständig“.
  const isDone = (st) => ['on_time', 'late_done'].includes(st.state);
  const posList = (branchId, st) => {
    if (st.count_id && db.prepare('SELECT 1 FROM daily_count_lines WHERE count_id = ?').get(st.count_id)) return null;
    if (!isDone(st)) return posData().dailyList(branchId);
    const old = db.prepare('SELECT pos_item_id, name, unit, NULL AS kind, stock_version, meat_item_id FROM daily_count_pos_lines WHERE count_id = ? ORDER BY name').all(st.count_id);
    return old.length ? old : null;
  };
  // --- Tägliche Inventur ---
  route('GET', '/api/daily', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const shift = ctx.query.get('shift');
    if (!DAILY_SHIFTS.includes(shift)) throw bad('shift');
    const date = berlinDate();
    const st = dailyStatus(db, branchId, date)[shift];
    const pos = posList(branchId, st);
    if (pos) {
      const got = new Map(st.count_id ? db.prepare('SELECT * FROM daily_count_pos_lines WHERE count_id = ?').all(st.count_id).map((l) => [l.pos_item_id, l]) : []);
      return { date, shift, ...st, source: 'pos', pos_mark: storeMark(db, branchId), items: pos.map((i) => ({ item_id: i.pos_item_id, name: i.name, unit: i.unit, category: i.kind || 'Artikel aus der Kasse', meat: !!i.meat_item_id, stock_version: i.stock_version,
        // Bestand hat sich seit dem Zwischenspeichern geändert: alte Menge nur zeigen, nie mit dem neuen Stand verschicken
        ...((l) => (l && !isDone(st) && l.stock_version !== i.stock_version ? { counted: null, marinated: null, unusable: null, recount: l.counted } : { counted: l?.counted ?? null, marinated: l?.marinated ?? null, unusable: l?.unusable ?? null }))(got.get(i.pos_item_id)) })) };
    }
    const lines = st.count_id ? new Map(db.prepare('SELECT * FROM daily_count_lines WHERE count_id = ?').all(st.count_id).map((l) => [l.item_id, l])) : new Map();
    return { date, shift, ...st, source: 'academy',
      items: dailyItems(db).map((i) => ({ item_id: i.id, name: i.name, unit: i.unit, category: i.category, meat: !!i.meat,
        counted: lines.get(i.id)?.counted ?? null, marinated: lines.get(i.id)?.marinated ?? null, unusable: lines.get(i.id)?.unusable ?? null })) };
  });

  route('POST', '/api/daily', async (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const shift = ctx.body.shift;
    if (!DAILY_SHIFTS.includes(shift)) throw bad('shift');
    const date = berlinDate();
    // Seite vom Vortag noch offen: Ihre Mengen sind keine Zählung von heute. Der Tag ist Pflicht (Entwurf und Abgabe, beide Listen):
    // Fehlt er, stammt die Seite aus einer älteren Fassung, und es ist offen, von welchem Tag
    if (ctx.body.date !== date) throw new HttpError(409, 'daily_day_changed', 'Diese Seite ist von einem anderen Tag oder veraltet. Es wurde nichts gespeichert. Bitte die Seite neu laden und neu zählen.');
    const st = dailyStatus(db, branchId, date)[shift];
    if (isDone(st)) throw new HttpError(409, 'daily_done', 'Diese Tagesinventur ist bereits abgeschlossen');
    const pos = posList(branchId, st);
    // Zwischen Öffnen und Speichern wurde die Liste umgestellt: nie Mengen einem falschen Artikel zuordnen
    if (ctx.body.source !== undefined && ctx.body.source !== (pos ? 'pos' : 'academy')) throw new HttpError(409, 'daily_list_changed', 'Die Artikelliste wurde gerade umgestellt. Bitte die Seite neu laden.');
    if (pos && ctx.body.source === undefined) throw new HttpError(409, 'daily_list_changed', 'Bitte die Seite neu laden: Es gilt jetzt die Artikelliste der Kasse.');
    // Seite vor einer Umkopplung geöffnet: Die Mengen gehören zur bisherigen POS-Filiale, auch wenn Artikelnummer und Bestandsversion zufällig passen
    if (pos && (!ctx.body.pos_mark || ctx.body.pos_mark !== storeMark(db, branchId))) throw new HttpError(409, 'pos_store_changed', STORE_CHANGED);
    const items = pos ? pos.map((i) => ({ id: i.pos_item_id, name: i.name, unit: i.unit, meat: i.meat_item_id ? 1 : 0, meat_item_id: i.meat_item_id ?? null, stock_version: i.stock_version })) : dailyItems(db);
    const given = new Map((Array.isArray(ctx.body.lines) ? ctx.body.lines : []).filter((l) => l.counted !== '' && l.counted != null).map((l) => [Number(l.item_id), l]));
    const num = (v) => (v === '' || v == null ? null : Number(v));
    for (const [, l] of given) for (const k of ['counted', 'marinated', 'unusable']) {
      const v = num(l[k]); if (v != null && (!Number.isFinite(v) || v < 0)) throw bad(k, 'Mengen müssen 0 oder größer sein');
      if (pos && v != null && (!Number.isSafeInteger(v) || v > 2_000_000_000)) throw bad(k, 'Artikel aus der Kasse bitte in ganzen Zahlen zählen');
    }
    const submit = !!ctx.body.submit;
    if (submit) {
      const missing = items.filter((i) => !given.has(i.id));
      if (missing.length) throw bad('daily_incomplete', `Noch nicht eingetragen: ${missing.map((m) => m.name).join(', ')}`);
    }
    // Ohne die gesehene Bestandsversion ist offen, wie alt die Menge ist: nie still die aktuelle annehmen, auch nicht im Entwurf
    if (pos && items.some((i) => given.has(i.id) && !int(given.get(i.id).stock_version))) throw new HttpError(409, 'stock_version_missing', STOCK_VERSION_MISSING);
    let submittedAt = null;
    const out = tx(db, () => {
      let id = st.count_id;
      if (!id) id = Number(db.prepare('INSERT INTO daily_counts (branch_id, work_date, shift, deadline) VALUES (?,?,?,?)').run(branchId, date, shift, st.deadline).lastInsertRowid);
      const up = db.prepare(`INSERT INTO daily_count_lines (count_id, item_id, counted, marinated, unusable, counted_by) VALUES (?,?,?,?,?,?)
        ON CONFLICT (count_id, item_id) DO UPDATE SET counted = excluded.counted, marinated = excluded.marinated, unusable = excluded.unusable, counted_by = excluded.counted_by`);
      const upPos = db.prepare(`INSERT INTO daily_count_pos_lines (count_id, pos_item_id, name, unit, counted, unusable, stock_version, counted_by, meat_item_id, marinated) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (count_id, pos_item_id) DO UPDATE SET name = excluded.name, unit = excluded.unit, counted = excluded.counted, unusable = excluded.unusable, stock_version = excluded.stock_version, counted_by = excluded.counted_by, meat_item_id = excluded.meat_item_id, marinated = excluded.marinated`);
      for (const i of items) {
        const l = given.get(i.id); if (!l) continue;
        if (pos) {
          // Stand des Bestands, den die zählende Person gesehen hat: Ändert er sich danach, lehnt das POS ab statt still zu überschreiben
          upPos.run(id, i.id, i.name, i.unit, Number(l.counted), num(l.unusable), l.stock_version, u.id, i.meat_item_id, i.meat ? num(l.marinated) : null);
          continue;
        }
        up.run(id, i.id, Number(l.counted), i.meat ? num(l.marinated) : null, num(l.unusable), u.id);
      }
      if (!submit) return { ok: true, saved: given.size };
      // Entwurfszeilen, die bei der Abgabe nicht mehr zur gültigen Liste gehören, gelten nicht als gezählt
      db.prepare('DELETE FROM daily_count_pos_lines WHERE count_id = ? AND pos_item_id NOT IN (SELECT value FROM json_each(?))').run(id, JSON.stringify(pos ? items.map((i) => i.id) : []));
      const now = new Date();
      const onTime = !!db.prepare('SELECT 1 FROM daily_counts WHERE id = ? AND kept_on_time = 1').get(id) || `${berlinDate(now)} ${berlinTime(now)}` <= `${date} ${st.deadline}`;
      db.prepare("UPDATE daily_counts SET status = 'submitted', submitted_by = ?, submitted_at = ?, on_time = ?, deadline = ?, note = ? WHERE id = ?")
        .run(u.id, now.toISOString(), onTime ? 1 : 0, st.deadline, String(ctx.body.note || '').slice(0, 300) || null, id);
      const unusable = items.filter((i) => num(given.get(i.id)?.unusable) > 0);
      if (unusable.length) notify(db, branchId, 'daily_inventory', `Nicht verwendbare Ware gemeldet: ${unusable.map((i) => `${i.name} (${num(given.get(i.id).unusable)} ${i.unit})`).join(', ')}`, `daily:${id}`);
      if (!onTime) notify(db, branchId, 'daily_inventory', `Tagesinventur ${shift === 'early' ? 'Frühschicht' : 'Spätschicht'} verspätet abgeschlossen (Frist ${st.deadline} Uhr)`, `daily:${id}`);
      audit(db, { actor: u.id, branch: branchId, action: 'daily_inventory', entity: 'daily_count', id, payload: { date, shift, on_time: onTime } });
      submittedAt = now.toISOString();
      return { ok: true, on_time: onTime, count_id: id };
    });
    // Gezählt nach der Liste der Academy, obwohl Kassenartikel gewählt sind (Bestand der Kasse fehlte beim Beginn der Zählung): gilt hier, geht aber nicht an die Kasse – nie still
    if (!pos && submit && posData().dailyExpected(branchId)) {
      notify(db, branchId, 'daily_inventory', 'Die Tagesinventur ging nicht an die Kasse: Der Bestand der Kasse fehlte beim Zählen. In der Academy ist sie abgeschlossen. Bitte den Bestand neu holen und die Kassenartikel bei Bedarf direkt in der Kasse zählen.', `daily:${out.count_id}`);
      return { ...out, pos: 'no_stock' };
    }
    if (!pos || !submit) return out;
    const result = await posData().proposeDaily(branchId, u.id, out.count_id);
    db.prepare('UPDATE daily_counts SET pos_result = ? WHERE id = ? AND submitted_at = ?').run(result, out.count_id, submittedAt); // nicht, wenn die Leitung inzwischen neu geöffnet hat
    return { ...out, pos: result };
  });

  // Kassenzählung des Tages wieder öffnen (z. B. weil die Kasse sie abgelehnt hat): nur die Leitung, mit Protokoll. Die neue Abgabe geht als neuer Vorschlag hinaus.
  route('POST', '/api/daily/reopen', async (ctx) => {
    const u = needUser(ctx), branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin'), shift = ctx.body.shift, date = berlinDate();
    if (!DAILY_SHIFTS.includes(shift)) throw bad('shift');
    const find = () => db.prepare("SELECT * FROM daily_counts WHERE branch_id = ? AND work_date = ? AND shift = ? AND status = 'submitted'").get(branchId, date, shift);
    // Vorher den Bestand neu holen, damit veraltete Mengen gleich als „neu zählen“ erscheinen. Kasse weg: trotzdem öffnen und es sagen
    const before = find(), fresh = before ? await posData().refreshStock(branchId) : false, c = find();
    if (before && c?.submitted_at !== before.submitted_at) throw new HttpError(409, 'daily_changed', 'Die Zählung wurde gerade geändert. Bitte die Seite neu laden.');
    if (!c || !db.prepare('SELECT 1 FROM daily_count_pos_lines WHERE count_id = ?').get(c.id)) throw new HttpError(409, 'not_reopenable', 'Nur eine heute abgegebene Zählung mit Kassenartikeln kann neu geöffnet werden');
    tx(db, () => {
      db.prepare("UPDATE daily_counts SET status = 'draft', submitted_by = NULL, submitted_at = NULL, on_time = NULL, pos_result = NULL, kept_on_time = ? WHERE id = ?").run(c.on_time ? 1 : 0, c.id);
      db.prepare("UPDATE pos_count_proposals SET status = 'rejected', error = 'replaced' WHERE branch_id = ? AND status = 'pending' AND external_id LIKE ?").run(branchId, `ac-${branchId}-daily-${date}-${shift}-%`);
      db.prepare("UPDATE pos_count_proposals SET error = 'replaced' WHERE branch_id = ? AND status = 'sent' AND error IS NOT 'store_changed' AND external_id LIKE ?").run(branchId, `ac-${branchId}-daily-${date}-${shift}-%`);
      audit(db, { actor: u.id, branch: branchId, action: 'daily_reopen', entity: 'daily_count', id: c.id, payload: { date, shift, submitted_by: c.submitted_by, submitted_at: c.submitted_at, on_time: c.on_time, pos_result: c.pos_result } });
    });
    return { ok: true, fresh_stock: fresh };
  });

  // Auswertung für die Leitung: wer, wann, rechtzeitig; Fleisch-Verbrauch
  route('GET', '/api/daily/report', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'shift_lead', 'admin');
    const days = [];
    const today = berlinDate();
    for (let k = 0; k < 14; k++) {
      const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - k);
      const date = d.toISOString().slice(0, 10);
      days.push({ date, ...dailyStatus(db, branchId, date) });
    }
    const last = db.prepare("SELECT * FROM daily_counts WHERE branch_id = ? AND status = 'submitted' ORDER BY submitted_at DESC LIMIT 1").get(branchId);
    const unusable = last ? db.prepare(`SELECT i.name, i.unit, l.unusable FROM daily_count_lines l JOIN items i ON i.id = l.item_id WHERE l.count_id = ? AND l.unusable > 0
      UNION ALL SELECT name, unit, unusable FROM daily_count_pos_lines WHERE count_id = ? AND unusable > 0`).all(last.id, last.id) : [];
    // heute abgegebene Kassenzählungen: Ausgang und Möglichkeit, sie neu zu öffnen
    // Der Ausgang kann sich nach der Abgabe noch ändern (später gesendet oder abgelehnt): Stand des letzten Vorschlags geht vor
    const pos = db.prepare("SELECT shift, COALESCE(CASE WHEN pos_result IN ('sent','pending','rejected') THEN (SELECT CASE WHEN p.error LIKE 'store_changed%' THEN 'store_changed' ELSE p.status END FROM pos_count_proposals p WHERE p.branch_id = c.branch_id AND p.external_id LIKE 'ac-' || c.branch_id || '-daily-' || c.work_date || '-' || c.shift || '-%' ORDER BY p.id DESC LIMIT 1) END, pos_result) AS result FROM daily_counts c WHERE branch_id = ? AND work_date = ? AND status = 'submitted' AND EXISTS (SELECT 1 FROM daily_count_pos_lines l WHERE l.count_id = c.id)").all(branchId, today);
    return { deadlines: { early: deadlineFor(db, branchId, 'early'), late: deadlineFor(db, branchId, 'late') }, days, unusable, pos,
      meat: last ? { date: last.work_date, shift: last.shift, lines: meatReport(db, branchId, last) } : null };
  });

  route('PUT', '/api/daily/settings', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    for (const shift of DAILY_SHIFTS) {
      const v = ctx.body[shift];
      if (v == null) continue;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad('deadline', 'Uhrzeit im Format HH:MM');
      db.prepare('INSERT INTO branch_settings (branch_id, key, value) VALUES (?,?,?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value').run(branchId, `daily_deadline_${shift}`, v);
    }
    audit(db, { actor: u.id, branch: branchId, action: 'daily_deadlines', entity: 'branch', id: branchId, payload: ctx.body });
    return { ok: true };
  });

  // Zählrhythmus je Artikel: täglich (Tagesinventur Früh/Spät) oder nur wöchentlich (Wocheninventur zählt immer alle Artikel)
  route('GET', '/api/items/rhythm', (ctx) => {
    needBranch(ctx, ctx.query.get('branch'), 'manager', 'shift_lead', 'admin');
    return db.prepare('SELECT id, name, unit, category, daily_count FROM items WHERE active = 1 ORDER BY daily_count DESC, category, name').all()
      .map((i) => ({ ...i, rhythm: i.daily_count ? 'daily' : 'weekly' }));
  });
  route('PUT', '/api/items/:id/rhythm', (ctx) => {
    // Zählrhythmus ist eine Eigenschaft des Artikels (gilt für alle Gesellschaften) → nur Zentrale (Betreiberentscheidung 23.12.2026)
    const u = needUser(ctx);
    if (!u.is_admin) throw new HttpError(403, 'forbidden', 'Nur die Zentrale ändert den Zählrhythmus');
    const branchId = needBranch(ctx, ctx.body.branch, 'admin');
    const rhythm = ctx.body.rhythm;
    if (!['daily', 'weekly'].includes(rhythm)) throw bad('rhythm', 'täglich oder wöchentlich');
    const item = db.prepare('SELECT id, name FROM items WHERE id = ? AND active = 1').get(Number(ctx.params.id));
    if (!item) throw bad('item');
    db.prepare('UPDATE items SET daily_count = ? WHERE id = ?').run(rhythm === 'daily' ? 1 : 0, item.id);
    audit(db, { actor: u.id, branch: branchId, action: 'item_rhythm', entity: 'item', id: item.id, payload: { rhythm } });
    return { ok: true };
  });

  // --- Schädlingskontrolle ---
  route('GET', '/api/pest', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const history = db.prepare(`SELECT p.*, u.display_name AS by FROM pest_checks p JOIN users u ON u.id = p.created_by WHERE branch_id = ? ORDER BY p.id DESC LIMIT 10`).all(branchId)
      .map((p) => ({ ...p, areas: db.prepare('SELECT * FROM pest_check_areas WHERE check_id = ?').all(p.id) }));
    return { areas: PEST_AREAS, guide: PEST_GUIDE, history };
  });
  route('POST', '/api/pest', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const given = new Map((Array.isArray(ctx.body.areas) ? ctx.body.areas : []).map((a) => [a.area, a]));
    const missing = PEST_AREAS.filter((a) => !given.has(a));
    if (missing.length) throw bad('pest_incomplete', `Noch nicht kontrolliert: ${missing.join(', ')}`);
    const findings = PEST_AREAS.filter((a) => given.get(a).finding);
    const infestation = findings.length > 0;
    // A warning must remain reportable immediately. The routine 'no findings'
    // document requires today's personal, approved photo run once activated.
    if(!infestation&&photoConfig(db,branchId).enabled){
      const runs=db.prepare("SELECT r.* FROM photo_control_runs r JOIN task_occurrences o ON o.id=r.occurrence_id JOIN task_templates t ON t.id=o.template_id WHERE r.branch_id=? AND r.owner_id=? AND r.work_date=? AND t.action='pest_check' AND r.status='approved'").all(branchId,u.id,berlinDate());
      if(!runs.some(r=>approvedPhotos(db,r,uploadDir)))throw new HttpError(409,'photo_control_required','Erst heutige Schädlings-Fotokontrolle freigeben lassen');
    }
    let media = null;
    if (ctx.body.media_id != null) {
      const m = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(ctx.body.media_id));
      if (!m || m.purged_at || ['photo_control', 'certificate'].includes(m.purpose) || m.branch_id !== branchId) throw bad('media', 'Foto ungültig');
      media = m.id;
    }
    if (infestation && !media) throw bad('photo_required', 'Bei Befall/Spuren ist ein Foto Pflicht');
    for (const a of findings) if (!String(given.get(a).note || '').trim()) throw bad('finding_note', `Bitte beschreiben, was im Bereich „${a}“ gefunden wurde`);
    return tx(db, () => {
      const id = Number(db.prepare('INSERT INTO pest_checks (branch_id, infestation, exterminator_needed, remarks, media_id, created_by) VALUES (?,?,?,?,?,?)')
        .run(branchId, infestation ? 1 : 0, ctx.body.exterminator_needed ? 1 : 0, String(ctx.body.remarks || '').slice(0, 500) || null, media, u.id).lastInsertRowid);
      const ins = db.prepare('INSERT INTO pest_check_areas (check_id, area, finding, note, measure, done) VALUES (?,?,?,?,?,?)');
      for (const a of PEST_AREAS) {
        const g = given.get(a);
        ins.run(id, a, g.finding ? 1 : 0, String(g.note || '').slice(0, 200) || null, String(g.measure || '').slice(0, 200) || null, g.done ? 1 : 0);
      }
      if (infestation) {
        db.prepare('INSERT INTO problems (branch_id, description, media_id, reported_by) VALUES (?,?,?,?)')
          .run(branchId, `Schädlingsbefall/Spuren: ${findings.map((a) => `${a} – ${given.get(a).note}`).join('; ')}${ctx.body.exterminator_needed ? ' · Schädlingsbekämpfer erforderlich' : ''}`, media, u.id);
        notify(db, branchId, 'pest', `Schädlingsbefall gemeldet: ${findings.join(', ')}`, `pest:${id}`);
      }
      audit(db, { actor: u.id, branch: branchId, action: 'pest_check', entity: 'pest_check', id, payload: { infestation, findings } });
      return { ok: true, id, infestation };
    });
  });

  // --- Handbuch & Einarbeitungsbestätigung ---
  route('GET', '/api/handbook', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const mine = db.prepare('SELECT o.*, t.display_name AS trainer FROM onboarding_confirmations o JOIN users t ON t.id = o.trainer_id WHERE user_id = ? AND branch_id = ? AND handbook_version = ?').get(u.id, branchId, HANDBOOK_VERSION);
    return { version: HANDBOOK_VERSION, chapters: HANDBOOK, areas: ONBOARDING_AREAS, statement: ONBOARDING_STATEMENT,
      confirmation: mine ? { ...mine, areas: JSON.parse(mine.areas) } : null };
  });
  route('GET', '/api/onboarding', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'trainer', 'manager', 'admin');
    const people = db.prepare(`SELECT DISTINCT u.id, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.branch_id = ? AND m.role IN ('employee','shift_lead') AND u.active = 1 ORDER BY u.display_name`).all(branchId);
    return { areas: ONBOARDING_AREAS, version: HANDBOOK_VERSION, people: people.map((p) => {
      const o = db.prepare('SELECT o.*, t.display_name AS trainer FROM onboarding_confirmations o JOIN users t ON t.id = o.trainer_id WHERE user_id = ? AND branch_id = ? AND handbook_version = ?').get(p.id, branchId, HANDBOOK_VERSION);
      return { ...p, confirmation: o ? { ...o, areas: JSON.parse(o.areas) } : null };
    }) };
  });
  // Schritt 1: Trainer bestätigt die Einweisung (Bereiche); Schritt 2: Mitarbeiter bestätigt selbst
  route('POST', '/api/onboarding', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'trainer', 'admin');
    const userId = Number(ctx.body.user_id);
    if (userId === u.id) throw new HttpError(403, 'self_onboarding', 'Eigene Einweisung kann nicht selbst bestätigt werden');
    if (!db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND branch_id = ?").get(userId, branchId)) throw bad('user');
    const areas = (Array.isArray(ctx.body.areas) ? ctx.body.areas : []).filter((a) => ONBOARDING_AREAS.includes(a));
    if (!areas.length) throw bad('areas', 'Mindestens einen Bereich auswählen');
    db.prepare(`INSERT INTO onboarding_confirmations (user_id, branch_id, handbook_version, areas, trainer_id, trainer_confirmed_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (user_id, branch_id, handbook_version) DO UPDATE SET areas = excluded.areas, trainer_id = excluded.trainer_id, trainer_confirmed_at = excluded.trainer_confirmed_at, employee_confirmed_at = NULL`)
      .run(userId, branchId, HANDBOOK_VERSION, JSON.stringify(areas), u.id, new Date().toISOString());
    audit(db, { actor: u.id, branch: branchId, action: 'onboarding_trainer', entity: 'user', id: userId, payload: { areas } });
    return { ok: true };
  });
  route('POST', '/api/onboarding/confirm', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const o = db.prepare('SELECT * FROM onboarding_confirmations WHERE user_id = ? AND branch_id = ? AND handbook_version = ?').get(u.id, branchId, HANDBOOK_VERSION);
    if (!o) throw new HttpError(409, 'no_onboarding', 'Die Einweisung muss zuerst vom Trainer eingetragen werden');
    if (o.employee_confirmed_at) return { ok: true, already: true };
    db.prepare('UPDATE onboarding_confirmations SET employee_confirmed_at = ? WHERE id = ?').run(new Date().toISOString(), o.id);
    audit(db, { actor: u.id, branch: branchId, action: 'onboarding_employee', entity: 'user', id: u.id, payload: { version: HANDBOOK_VERSION } });
    return { ok: true };
  });
  void can;
}
