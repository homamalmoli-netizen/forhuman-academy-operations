// POS-Anbindung Schritt 4–7 (Hauptauftrag #20, Abschnitt 1): Schichtplan und Lagerbestand lesen, Zählung als Vorschlag senden,
// Schulungsstand melden. Gegenstelle: POS `/api/academy/v1` (Vertrag: POS-Repository `docs/schnittstellen/academy.md`,
// gemeinsame Beispiele: test/fixtures/pos-vertrag-academy-v1.json – byte-gleich im POS).
// Grundsätze: Das POS führt. Die Academy speichert nur Lesekopien (Soll-Schichten, Bestand), bucht nichts im POS und sendet
// Zählungen nur als Vorschlag. Keine Ist-Arbeitszeiten, keine Personalnummer, keine Preise – diese Felder gibt es im Vertrag nicht,
// und unbekannte Felder einer Antwort werden nie gespeichert.
import { createHash, randomBytes } from 'node:crypto';
import { tx, audit } from './db.js';

const now = () => new Date().toISOString();
const REF = /^st_[A-Za-z0-9_-]{22}$/;
export const STOCK_VERSION_MISSING = 'Es fehlt, auf welchem Bestand die Zählung beruht. Bitte die Seite neu laden und neu zählen.';
export const int = (v, min = 0) => Number.isSafeInteger(v) && v >= min && v <= 2_000_000_000;
const iso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && v.length <= 40 && !Number.isNaN(Date.parse(v));
const text = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;
const AREA = /^[\p{L}\p{N} .+&()/-]+$/u;
export const MAX_AREAS = 20, MAX_TRAINING_RECORDS = 200, MAX_COUNT_LINES = 500, SHIFT_PAST_DAYS = 7, SHIFT_DAYS = 35;

/** Umrechnung Einheit der Kasse → Einheit der Academy; null = passt nicht zusammen */
export function unitFactor(from, to) {
  const a = String(from ?? '').trim().toLowerCase(), b = String(to ?? '').trim().toLowerCase(), base = { g: ['m', 1], kg: ['m', 1000], ml: ['v', 1], l: ['v', 1000] };
  if (a === b) return 1;
  return base[a] && base[b] && base[a][0] === base[b][0] ? base[a][1] / base[b][1] : null;
}

export class PosContractError extends Error {}
const must = (ok, what) => { if (!ok) throw new PosContractError(what); };

/** Antwort `GET /shifts` streng prüfen: genau die Felder des Vertrags, sonst wird nichts übernommen. */
export function parseShifts(d) {
  must(d && d.version === 1 && Array.isArray(d.shifts) && d.shifts.length <= 20000, 'shifts');
  return d.shifts.map((s) => {
    must(s && REF.test(s.staffRef) && int(s.storeId, 1) && iso(s.startsAt) && iso(s.endsAt) && (s.position === null || text(s.position, 80)), 'shift');
    must(Date.parse(s.endsAt) >= Date.parse(s.startsAt), 'shift_order');
    return { staffRef: s.staffRef, storeId: s.storeId, startsAt: new Date(s.startsAt).toISOString(), endsAt: new Date(s.endsAt).toISOString(), position: s.position };
  });
}
/** Antwort `GET /stock` streng prüfen. Mengen sind ganze Zahlen in der Grundeinheit des POS. */
export function parseStock(d) {
  must(d && d.version === 1 && Array.isArray(d.stores) && d.stores.length <= 500, 'stock');
  return d.stores.map((st) => {
    must(st && int(st.storeId, 1) && Array.isArray(st.items) && st.items.length <= 5000, 'stock_store');
    const seen = new Set();
    return { storeId: st.storeId, items: st.items.map((i) => {
      must(i && int(i.itemId, 1) && !seen.has(i.itemId) && text(i.name, 200) && text(i.unit, 20) && (i.kind == null || text(i.kind, 40)), 'stock_item');
      must(Number.isSafeInteger(i.quantity) && typeof i.counted === 'boolean' && int(i.stockVersion) && (i.minQuantity == null || int(i.minQuantity)) && int(i.onOrder) && int(i.reorderQuantity), 'stock_numbers');
      seen.add(i.itemId);
      return { itemId: i.itemId, name: i.name, kind: i.kind ?? null, unit: i.unit, quantity: i.quantity, counted: i.counted, stockVersion: i.stockVersion,
        minQuantity: i.minQuantity ?? null, onOrder: i.onOrder, reorderQuantity: i.reorderQuantity };
    }) };
  });
}
/** Kurzname eines Schulungsbereichs, wie ihn das POS annimmt (höchstens 40 Zeichen, nur Buchstaben, Ziffern und . + & ( ) / -). */
export function areaName(title) {
  const t = String(title ?? '').replace(/[^\p{L}\p{N} .+&()/-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return t && AREA.test(t) ? t : null;
}
/** Body für `POST /counts` – genau die Felder des Vertrags. */
export function countPayload({ storeId, externalId, countedAt, countedBy, lines }) {
  must(int(storeId, 1) && /^[A-Za-z0-9_-]{8,80}$/.test(externalId) && iso(countedAt) && REF.test(countedBy), 'count');
  must(Array.isArray(lines) && lines.length >= 1 && lines.length <= MAX_COUNT_LINES && new Set(lines.map((l) => l.itemId)).size === lines.length, 'count_lines');
  return { storeId, externalId, countedAt, countedBy, lines: lines.map((l) => { must(int(l.itemId, 1) && int(l.quantity) && int(l.stockVersion), 'count_line'); return { itemId: l.itemId, quantity: l.quantity, stockVersion: l.stockVersion }; }) };
}
/** Body für `POST /training` – genau die Felder des Vertrags, jede Kennung nur einmal. */
export function trainingPayload(records) {
  must(Array.isArray(records) && records.length >= 1 && records.length <= MAX_TRAINING_RECORDS && new Set(records.map((r) => r.staffRef)).size === records.length, 'training');
  return { records: records.map((r) => {
    must(REF.test(r.staffRef) && typeof r.passed === 'boolean' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Array.isArray(r.areas) && r.areas.length <= MAX_AREAS && r.areas.every((a) => areaName(a) === a), 'training_record');
    return { staffRef: r.staffRef, passed: r.passed, date: r.date, areas: r.areas };
  }) };
}
/** Marke der POS-Filiale, zu der ein gezeigter Bestand gehört. Artikelnummer und Bestandsversion können in zwei POS-Filialen zufällig gleich sein; die Marke ist es nie.
 *  Enthält den Zuordnungsstand (pos_rev): Nach jeder Umstellung gilt eine alte Seite nicht mehr, auch nicht nach dem Zurückkoppeln – der Bestand kann sich inzwischen geändert haben. */
export function storeMark(db, branchId) {
  const b = db.prepare('SELECT b.company_id, b.pos_store_id, b.pos_rev, c.base_url FROM branches b JOIN pos_connections c ON c.company_id = b.company_id WHERE b.id = ?').get(branchId);
  return b?.pos_store_id ? createHash('sha256').update(JSON.stringify([b.company_id, b.base_url, b.pos_store_id, b.pos_rev])).digest('base64url').slice(0, 22) : null;
}
export const STORE_CHANGED = 'Die Zuordnung zur Kasse wurde geändert oder die Seite ist veraltet. Es wurde nichts gespeichert. Bitte die Seite neu laden und neu zählen.';
const dayPlus = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const tellLead = (db, branchId, message, ref) => db.prepare("INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, audience) VALUES (?,'daily_inventory',?,?,'manager')").run(branchId, message, `remind:pos:${ref}`);
/** Wartenden Zählvorschlag endgültig stoppen: Er gehört zur bisherigen POS-Filiale. War er schon einmal unterwegs, ist offen, ob er dort ankam –
 *  das bleibt als eigener Stand sichtbar (store_changed_unknown), statt ihn als „nicht gesendet“ auszugeben. */
function stopCount(db, row, actor = null) {
  const unknown = !!row.tried_at;
  if (!db.prepare("UPDATE pos_count_proposals SET status = 'rejected', error = ? WHERE id = ? AND status = 'pending'").run(unknown ? 'store_changed_unknown' : 'store_changed', row.id).changes) return;
  tellLead(db, row.branch_id, unknown ? 'Die Zuordnung zur Kasse wurde geändert, während eine Zählung noch offen war. Es ist unklar, ob sie noch angekommen ist: Bitte in der Kasse der bisherigen POS-Filiale prüfen und dort ablehnen. Danach neu zählen.'
    : 'Die Zuordnung zur Kasse wurde geändert. Eine wartende Zählung wurde deshalb nicht gesendet. Bitte neu zählen.', `count:${row.id}:store`);
  audit(db, { actor, branch: row.branch_id, action: 'pos_count_stopped', entity: 'pos_count_proposal', id: row.id, payload: { unknown } });
}
/** Filiale bekommt eine andere (oder keine) POS-Filiale: in derselben Transaktion aufrufen wie die Änderung. */
export function detachCounts(db, branchId, actor) {
  for (const row of db.prepare("SELECT * FROM pos_count_proposals WHERE branch_id = ? AND status = 'pending'").all(branchId)) stopCount(db, row, actor);
  // Gezählte Mengen der laufenden Tagesinventur gehören zum alten Bestand: -1 passt nie zu einer Bestandsversion, sie erscheinen als „neu zählen“
  db.prepare("UPDATE daily_count_pos_lines SET stock_version = -1 WHERE count_id IN (SELECT id FROM daily_counts WHERE branch_id = ? AND work_date >= date('now', '-1 day'))").run(branchId);
}

export function registerPosData({ route, db, needAdmin, needBranch, HttpError, bad, notFound, posApi, qualification, berlinDate }) {
  const { call, conn } = posApi;
  const LEAD = ['shift_lead', 'manager', 'admin'];
  const company = (id) => { const c = db.prepare('SELECT id FROM companies WHERE id = ?').get(Number(id)); if (!c) throw notFound(); return c.id; };
  const enabled = (cid) => { if (!conn(cid)?.enabled) throw new HttpError(409, 'pos_not_enabled', 'POS-Anbindung dieser Gesellschaft ist ausgeschaltet'); };
  const unreadable = () => new HttpError(502, 'pos_response', 'Antwort des POS passt nicht zum Vertrag. Es wurde nichts übernommen.');
  const strict = (fn, d) => { try { return fn(d); } catch (e) { if (e instanceof PosContractError) throw unreadable(); throw e; } };
  const storeMap = (cid) => new Map(db.prepare('SELECT id, pos_store_id FROM branches WHERE company_id = ? AND active = 1 AND pos_store_id IS NOT NULL').all(cid).map((b) => [b.pos_store_id, b.id]));
  // Filiale mit POS-Zuordnung; die Gesellschaft kommt immer aus der Filiale, nie aus der Anfrage
  const posBranch = (branchId) => {
    const b = db.prepare('SELECT id, company_id, pos_store_id, pos_rev FROM branches WHERE id = ? AND active = 1').get(branchId);
    if (!b?.company_id || !b.pos_store_id) throw new HttpError(409, 'pos_store_missing', 'Diese Filiale ist keiner POS-Filiale zugeordnet');
    enabled(b.company_id);
    return b;
  };

  // Feste Fristen für die Lesekopien (zusätzlich zu den Triggern in db.js): Schichten 8 Tage nach Beginn, Bestand 30 Tage nach Abruf,
  // Zählvorschläge 90 Tage nach Anlage. Läuft bei jedem Lesen und Abgleichen.
  const purge = () => {
    const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
    db.prepare('DELETE FROM pos_shifts WHERE starts_at < ?').run(ago(SHIFT_PAST_DAYS + 1));
    db.prepare('DELETE FROM pos_stock WHERE fetched_at < ?').run(ago(30));
    db.prepare('DELETE FROM pos_count_proposals WHERE created_at < ?').run(ago(90));
  };
  const companyOf = (branchId) => db.prepare('SELECT company_id FROM branches WHERE id = ?').get(branchId)?.company_id ?? -1;

  // --- Schichtplan (Soll) ------------------------------------------------------------------
  route('POST', '/api/pos/connections/:company/shifts/sync', (ctx) => { const actor = needAdmin(ctx), cid = company(ctx.params.company); enabled(cid); return syncShifts(cid, actor.id); });
  async function syncShifts(cid, actorId) {
    const today = berlinDate(), from = dayPlus(today, -SHIFT_PAST_DAYS), to = dayPlus(from, SHIFT_DAYS - 1);
    const rows = strict(parseShifts, await call(cid, `/shifts?from=${from}&to=${to}`));
    const stores = storeMap(cid);
    const users = new Map(db.prepare('SELECT id, pos_staff_ref FROM users WHERE pos_company_id = ? AND active = 1 AND pos_staff_ref IS NOT NULL').all(cid).map((u) => [u.pos_staff_ref, u.id]));
    const keep = rows.filter((s) => stores.has(s.storeId) && users.has(s.staffRef)), at = now();
    purge();
    tx(db, () => {
      db.prepare('DELETE FROM pos_shifts WHERE company_id = ?').run(cid); // Lesekopie: immer ganz ersetzen, nichts Älteres bleibt liegen
      const ins = db.prepare('INSERT INTO pos_shifts (company_id, branch_id, user_id, starts_at, ends_at, position, fetched_at) VALUES (?,?,?,?,?,?,?)');
      for (const s of keep) ins.run(cid, stores.get(s.storeId), users.get(s.staffRef), s.startsAt, s.endsAt, s.position, at);
      if (actorId) audit(db, { actor: actorId, action: 'pos_shifts_sync', entity: 'company', id: cid, payload: { from, to, shifts: keep.length, skipped: rows.length - keep.length } });
    });
    return { from, to, shifts: keep.length, skipped: rows.length - keep.length };
  }

  route('GET', '/api/pos/shifts', (ctx) => {
    const b = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    const date = ctx.query.get('date') || berlinDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('date');
    purge();
    const rows = db.prepare(`SELECT s.user_id, u.display_name AS name, s.starts_at, s.ends_at, s.position, s.fetched_at FROM pos_shifts s JOIN users u ON u.id = s.user_id
      WHERE s.branch_id = ? AND s.company_id = ? AND s.starts_at >= ? AND s.starts_at < ? ORDER BY s.starts_at, s.id`).all(b, companyOf(b), `${dayPlus(date, -1)}T00:00:00.000Z`, `${dayPlus(date, 2)}T00:00:00.000Z`);
    return { date, shifts: rows.filter((r) => berlinDate(new Date(r.starts_at)) === date) };
  });

  // --- Lagerbestand ------------------------------------------------------------------------
  async function syncStock(cid, actorId) {
    const data = strict(parseStock, await call(cid, '/stock'));
    const stores = storeMap(cid), at = now();
    let items = 0, branches = 0;
    tx(db, () => {
      for (const st of data) {
        const branch = stores.get(st.storeId);
        if (!branch) continue;
        branches++;
        db.prepare('DELETE FROM pos_stock WHERE branch_id = ?').run(branch);
        const ins = db.prepare('INSERT INTO pos_stock (branch_id, pos_item_id, name, kind, unit, quantity, counted, stock_version, min_quantity, on_order, reorder_quantity, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const i of st.items) { ins.run(branch, i.itemId, i.name, i.kind, i.unit, i.quantity, i.counted ? 1 : 0, i.stockVersion, i.minQuantity, i.onOrder, i.reorderQuantity, at); items++; }
      }
      if (actorId) audit(db, { actor: actorId, action: 'pos_stock_sync', entity: 'company', id: cid, payload: { branches, items } });
    });
    return { branches, items };
  }
  route('POST', '/api/pos/connections/:company/stock/sync', async (ctx) => {
    const actor = needAdmin(ctx), cid = company(ctx.params.company); enabled(cid);
    return syncStock(cid, actor.id);
  });
  // Leitung der Filiale holt den Bestand frisch (vor dem Zählen nötig: die Bestandsversion gehört zur Zählung)
  route('POST', '/api/pos/stock/refresh', async (ctx) => {
    const b = posBranch(needBranch(ctx, ctx.query.get('branch'), ...LEAD));
    return syncStock(b.company_id, ctx.user.id);
  });
  route('GET', '/api/pos/stock', (ctx) => {
    const b = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    purge();
    const items = db.prepare('SELECT pos_item_id, name, kind, unit, quantity, counted, stock_version, min_quantity, on_order, reorder_quantity, fetched_at FROM pos_stock WHERE branch_id = ? ORDER BY name, pos_item_id').all(b);
    return { fetched_at: items[0]?.fetched_at ?? null, pos_mark: storeMark(db, b), items: items.map(({ fetched_at: _f, counted, ...i }) => ({ ...i, counted: !!counted, below_min: i.min_quantity != null && i.quantity < i.min_quantity })) };
  });

  // --- Zählung als Vorschlag ---------------------------------------------------------------
  const countView = (r) => ({ id: r.id, branch_id: r.branch_id, status: r.status, pos_id: r.pos_id, error: r.error, created_at: r.created_at, sent_at: r.sent_at, lines: JSON.parse(r.payload).lines.length });
  // Senden. Gleiche externalId und gleicher Inhalt bei jeder Wiederholung – das POS legt nie doppelt an (Antwort `replayed`).
  async function sendCount(row, companyId) {
    const open = () => db.prepare('SELECT status FROM pos_count_proposals WHERE id = ?').get(row.id)?.status === 'pending';
    if (!open()) return; // inzwischen durch eine neue Zählung ersetzt
    // Vor jedem Versand, gleich auf welchem Weg: Der Vorschlag muss noch zur aktuellen POS-Filiale und zum selben Zuordnungsstand gehören (Adresse, Schlüssel, Filiale)
    const at = db.prepare('SELECT pos_store_id, pos_rev FROM branches WHERE id = ?').get(row.branch_id);
    if (at?.pos_store_id !== JSON.parse(row.payload).storeId || at.pos_rev !== row.pos_rev) return tx(db, () => stopCount(db, db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(row.id)));
    db.prepare('UPDATE pos_count_proposals SET tried_at = ? WHERE id = ?').run(now(), row.id); // vor dem Aufruf: ab hier kann er angekommen sein
    // Während des Sendens ersetzt: bleibt „ersetzt“; kam er trotzdem an, steht das dabei (dann in der Kasse ablehnen)
    const set = (status, extra = {}) => { if (open()) db.prepare('UPDATE pos_count_proposals SET status = ?, pos_id = ?, error = ?, sent_at = ?, tried_at = ? WHERE id = ?').run(status, extra.posId ?? null, extra.error ?? null, status === 'sent' ? now() : null, now(), row.id);
      else if (status === 'sent') db.prepare("UPDATE pos_count_proposals SET status = 'sent', pos_id = ?, sent_at = ? WHERE id = ? AND error = 'replaced'").run(extra.posId, now(), row.id);
      // Während des Sendens umgekoppelt und doch angekommen: liegt jetzt in der Kasse der bisherigen POS-Filiale
      if (status === 'sent' && db.prepare("UPDATE pos_count_proposals SET status = 'sent', error = 'store_changed', pos_id = ?, sent_at = ? WHERE id = ? AND error = 'store_changed_unknown'").run(extra.posId, now(), row.id).changes)
        tellLead(db, row.branch_id, 'Die Zuordnung zur Kasse wurde geändert, während eine Zählung gesendet wurde. Sie ist noch in der bisherigen POS-Filiale angekommen: Bitte dort ablehnen und neu zählen.', `count:${row.id}:arrived`); };
    let r;
    try { r = await call(companyId, '/counts', { method: 'POST', body: JSON.parse(row.payload), raw: true }); }
    catch (e) { if (!(e instanceof HttpError)) throw e; set('pending', { error: e.code }); return; } // nicht erreichbar, 401/403/429/5xx: bleibt offen, später erneut senden
    if ([400, 404, 409, 422].includes(r.status) && open()) tellLead(db, row.branch_id, `Die Kasse hat eine Zählung nicht angenommen (${r.status === 409 ? 'zu viele offene Zählungen oder schon vorhanden' : r.status === 404 ? 'Artikel, Filiale oder Person gilt dort nicht mehr' : 'Angaben ungültig'}). Bitte prüfen und neu zählen.`, `count:${row.id}`);
    if ((r.status === 200 || r.status === 201) && int(r.data?.id, 1)) set('sent', { posId: r.data.id });
    else if (r.status === 409) set('rejected', { error: 'pos_conflict' });      // zu viele offene Vorschläge oder Nummer schon mit anderem Inhalt vorhanden; der Bestandsvergleich folgt im POS erst beim Übernehmen
    else if (r.status === 404) set('rejected', { error: 'pos_unknown' });       // Filiale, Artikel oder Mitarbeiter-Kennung gilt im POS nicht (mehr)
    else if (r.status === 400 || r.status === 422) set('rejected', { error: 'pos_invalid' });
    else set('pending', { error: 'pos_response' });
  }
  route('POST', '/api/pos/counts', async (ctx) => {
    const b = posBranch(needBranch(ctx, ctx.body.branch_id, 'shift_lead', 'manager'));
    const me = db.prepare('SELECT id, pos_company_id, pos_staff_ref FROM users WHERE id = ?').get(ctx.user.id);
    if (!me?.pos_staff_ref || me.pos_company_id !== b.company_id) throw new HttpError(409, 'pos_not_linked', 'Dein Konto ist nicht mit einem POS-Mitarbeiter dieser Gesellschaft verknüpft');
    const ck = ctx.body.client_key;
    // Schlüssel vom Browser (je Absenden einmal erzeugt): Doppelklick oder erneutes Absenden derselben Zählung legt nichts Zweites an
    if (ck !== undefined && (typeof ck !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(ck) || ck.startsWith('daily-'))) throw bad('client_key'); // „daily-“ gehört der Tagesinventur
    if (!ctx.body.pos_mark || ctx.body.pos_mark !== storeMark(db, b.id)) throw new HttpError(409, 'pos_store_changed', STORE_CHANGED); // gezählt am Bestand einer anderen POS-Filiale
    return proposeCount(b, me, ctx.body.lines, `ac-${b.id}-${ck ?? randomBytes(12).toString('base64url')}`);
  });
  /** Vorschlag anlegen und senden. stock_version je Zeile: Stand, den die zählende Person gesehen hat. Fehlt er, nie den aktuellen annehmen: Die Menge kann älter sein */
  async function proposeCount(b, me, lines, externalId) {
    if (!Array.isArray(lines) || !lines.length || lines.length > MAX_COUNT_LINES) throw bad('lines', `1 bis ${MAX_COUNT_LINES} Positionen`);
    const out = [];
    for (const l of lines) {
      if (!int(l?.pos_item_id, 1) || !int(l?.quantity)) throw bad('lines', 'Menge als ganze Zahl ab 0 (Grundeinheit); 0 ist gültig, leer nicht');
      const s = db.prepare('SELECT 1 FROM pos_stock WHERE branch_id = ? AND pos_item_id = ?').get(b.id, l.pos_item_id);
      if (!s) throw bad('lines', 'Artikel gehört nicht zum POS-Bestand dieser Filiale – bitte Bestand neu holen');
      if (!int(l.stock_version)) throw new HttpError(409, 'stock_version_missing', STOCK_VERSION_MISSING);
      out.push({ itemId: l.pos_item_id, quantity: l.quantity, stockVersion: l.stock_version });
    }
    if (new Set(out.map((l) => l.itemId)).size !== out.length) throw bad('lines', 'Jeder Artikel nur einmal');
    const twin = db.prepare('SELECT * FROM pos_count_proposals WHERE external_id = ? AND company_id = ?').get(externalId, b.company_id);
    if (twin) return countView(twin);
    const payload = countPayload({ storeId: b.pos_store_id, externalId, countedAt: now(), countedBy: me.pos_staff_ref, lines: out });
    const id = tx(db, () => {
      const rowId = Number(db.prepare('INSERT INTO pos_count_proposals (branch_id, company_id, external_id, payload, created_by, created_at, pos_rev) VALUES (?,?,?,?,?,?,?)').run(b.id, b.company_id, payload.externalId, JSON.stringify(payload), me.id, now(), b.pos_rev).lastInsertRowid);
      audit(db, { actor: me.id, branch: b.id, action: 'pos_count_propose', entity: 'pos_count_proposal', id: rowId, payload: { lines: out.length } });
      return rowId;
    });
    await sendCount(db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(id), b.company_id);
    return countView(db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(id));
  }
  route('POST', '/api/pos/counts/:id/retry', async (ctx) => {
    const row = db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(Number(ctx.params.id));
    if (!row || row.company_id !== companyOf(row.branch_id)) throw notFound(); // Vorschlag der früheren Gesellschaft der Filiale: für die neue nicht vorhanden
    const b = posBranch(needBranch(ctx, row.branch_id, 'shift_lead', 'manager'));
    const get = () => db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(row.id), moved = (r) => { if (/^store_changed/.test(r.error || '')) throw new HttpError(409, 'pos_store_changed', 'Diese Zählung gehört zur bisherigen POS-Filiale und wird nicht mehr gesendet. Bitte neu zählen.'); return r; };
    moved(row);
    if (row.status !== 'pending') throw new HttpError(409, 'not_pending', 'Dieser Zählvorschlag ist schon entschieden');
    await sendCount(row, b.company_id);
    return countView(moved(get()));
  });
  route('GET', '/api/pos/counts', (ctx) => {
    const b = needBranch(ctx, ctx.query.get('branch'), ...LEAD);
    purge();
    return db.prepare('SELECT * FROM pos_count_proposals WHERE branch_id = ? AND company_id = ? ORDER BY id DESC LIMIT 100').all(b, companyOf(b)).map(countView);
  });

  // --- Schulungsstand ans POS --------------------------------------------------------------
  // Je verknüpfter, im POS aktiver Person ein Eintrag: bestanden = alle Pflichtkurse gültig; Datum = letzte bestandene Prüfung;
  // Bereiche = Kurznamen der gültigen Kurse. Keine Punktzahlen, keine Fehlversuche, kein Freitext.
  function trainingRecords(cid, activeRefs) {
    const courses = db.prepare('SELECT id, code, content, required FROM courses WHERE active = 1').all().map((c) => {
      let title = c.code; try { title = JSON.parse(c.content)?.de?.title || c.code; } catch { /* Kursname bleibt der Code */ }
      return { id: c.id, required: !!c.required, area: areaName(title) };
    });
    const out = [];
    for (const u of db.prepare('SELECT id, pos_staff_ref FROM users WHERE pos_company_id = ? AND active = 1 AND pos_staff_ref IS NOT NULL ORDER BY id').all(cid)) {
      if (!activeRefs.has(u.pos_staff_ref) || !REF.test(u.pos_staff_ref)) continue;
      const last = db.prepare('SELECT MAX(created_at) AS at FROM exam_attempts WHERE user_id = ? AND passed = 1').get(u.id)?.at;
      if (!last) continue; // noch keine bestandene Prüfung: nichts zu melden
      const branches = db.prepare('SELECT DISTINCT m.branch_id FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = ? AND b.company_id = ?').all(u.id, cid).map((m) => m.branch_id);
      const ok = (c) => branches.some((br) => qualification(db, u.id, c.id, br).ok);
      const valid = courses.filter(ok), required = courses.filter((c) => c.required);
      const date = berlinDate(new Date(last.replace(' ', 'T') + (last.endsWith('Z') ? '' : 'Z')));
      out.push({ staffRef: u.pos_staff_ref, passed: required.length > 0 && required.every((c) => valid.includes(c)), date: date > berlinDate() ? berlinDate() : date,
        areas: [...new Set(valid.map((c) => c.area).filter(Boolean))].sort().slice(0, MAX_AREAS) });
    }
    return out;
  }
  route('POST', '/api/pos/connections/:company/training/push', (ctx) => { const actor = needAdmin(ctx), cid = company(ctx.params.company); enabled(cid); return pushTraining(cid, actor.id); });
  async function pushTraining(cid, actorId) {
    const staff = await call(cid, '/staff');
    if (!Array.isArray(staff?.staff)) throw unreadable();
    const records = trainingRecords(cid, new Set(staff.staff.filter((s) => s?.active === true && typeof s.staffRef === 'string').map((s) => s.staffRef)));
    const out = { sent: 0, ignored: 0, unknown: 0, calls: 0 };
    // Automatisch nur bei Änderung senden, sonst einmal am Tag
    const print = createHash('sha256').update(JSON.stringify(records)).digest('hex'), k = conn(cid);
    if (!actorId && k.training_hash === print && k.last_training_at && Date.now() - Date.parse(k.last_training_at) < 86_400_000) return { ...out, unchanged: true };
    // Das POS nimmt einen Stapel ganz oder gar nicht an (404, wenn eine Kennung nicht mehr gilt): dann halbieren, höchstens 40 Aufrufe je Lauf.
    const queue = [];
    for (let i = 0; i < records.length; i += MAX_TRAINING_RECORDS) queue.push(records.slice(i, i + MAX_TRAINING_RECORDS));
    while (queue.length) {
      const batch = queue.shift();
      if (out.calls >= 40) { out.unknown += batch.length; continue; }
      out.calls++;
      const r = await call(cid, '/training', { method: 'POST', body: trainingPayload(batch), raw: true });
      if (r.status === 200 && r.data?.ok === true) { out.sent += batch.length; out.ignored += int(r.data.ignored) ? r.data.ignored : 0; }
      else if (r.status === 404 && batch.length > 1) { const half = Math.ceil(batch.length / 2); queue.unshift(batch.slice(0, half), batch.slice(half)); }
      else if (r.status === 404) out.unknown++;
      else throw new HttpError(502, 'pos_rejected', 'POS hat den Schulungsstand abgelehnt. Es wurde nichts weiter gesendet.');
    }
    db.prepare('UPDATE pos_connections SET last_training_at = ?, training_hash = ? WHERE company_id = ?').run(now(), print, cid);
    audit(db, { actor: actorId, action: 'pos_training_push', entity: 'company', id: cid, payload: out }); // nur Zahlen, keine Namen
    return out;
  }

  // --- Tagesinventur mit den Artikeln des POS (Betreiberentscheidung 23.12.2026) -----------
  // Welche Artikel täglich gezählt werden, legt die Zentrale je Gesellschaft fest. Ohne Auswahl gilt weiter die Liste der Academy.
  const selected = (cid) => { try { return JSON.parse(conn(cid)?.daily_items || '[]'); } catch { return []; } };
  const meatMap = (cid) => { try { return JSON.parse(conn(cid)?.daily_meat || '{}'); } catch { return {}; } };
  const meatItems = () => db.prepare('SELECT id, name, unit FROM items WHERE active = 1 AND meat = 1 ORDER BY name').all();
  route('GET', '/api/pos/connections/:company/daily-items', (ctx) => {
    needAdmin(ctx); const cid = company(ctx.params.company), on = new Set(selected(cid));
    return db.prepare('SELECT s.pos_item_id, MIN(s.name) AS name, MIN(s.unit) AS unit, MIN(s.kind) AS kind FROM pos_stock s JOIN branches b ON b.id = s.branch_id WHERE b.company_id = ? GROUP BY s.pos_item_id ORDER BY name').all(cid).map((i) => ({ ...i, daily: on.has(i.pos_item_id), meat_item_id: meatMap(cid)[i.pos_item_id] ?? null,
      meat_options: meatItems().filter((m) => unitFactor(i.unit, m.unit) !== null) }));
  });
  route('PUT', '/api/pos/connections/:company/daily-items', (ctx) => {
    const u = needAdmin(ctx), cid = company(ctx.params.company), ids = ctx.body.items; enabled(cid);
    if (!Array.isArray(ids) || ids.length > MAX_COUNT_LINES || new Set(ids).size !== ids.length || !ids.every((i) => int(i, 1))) throw bad('items', `Höchstens ${MAX_COUNT_LINES} Artikel`);
    const known = new Set(db.prepare('SELECT DISTINCT s.pos_item_id AS id FROM pos_stock s JOIN branches b ON b.id = s.branch_id WHERE b.company_id = ?').all(cid).map((r) => r.id));
    if (!ids.every((i) => known.has(i))) throw bad('items', 'Artikel gehört nicht zum Bestand dieser Gesellschaft – bitte Bestand neu holen');
    // Fleisch: welcher Kassenartikel welchem Fleischartikel der Academy entspricht (je höchstens einmal, Einheit muss passen)
    const meat = ctx.body.meat ?? {}, options = new Map(meatItems().map((m) => [m.id, m]));
    if (typeof meat !== 'object' || Array.isArray(meat) || new Set(Object.values(meat)).size !== Object.keys(meat).length) throw bad('meat', 'Jeder Fleischartikel darf nur einmal zugeordnet werden');
    for (const [k, v] of Object.entries(meat)) {
      const units = db.prepare('SELECT DISTINCT s.unit FROM pos_stock s JOIN branches b ON b.id = s.branch_id WHERE b.company_id = ? AND s.pos_item_id = ?').all(cid, Number(k));
      if (!ids.includes(Number(k)) || !options.has(v) || !units.every((x) => unitFactor(x.unit, options.get(v).unit) !== null)) throw bad('meat', 'Fleisch-Zuordnung ungültig: Artikel oder Einheit passt nicht');
    }
    db.prepare('UPDATE pos_connections SET daily_items = ?, daily_meat = ? WHERE company_id = ?').run(JSON.stringify(ids), JSON.stringify(meat), cid);
    audit(db, { actor: u.id, action: 'pos_daily_items', entity: 'company', id: cid, payload: { items: ids.length } });
    return { ok: true, items: ids.length };
  });
  /** Artikel der Tagesinventur aus dem POS oder null (dann gilt die Liste der Academy) */
  const dailyList = (branchId) => {
    const b = db.prepare('SELECT company_id, pos_store_id FROM branches WHERE id = ?').get(branchId);
    if (!b?.pos_store_id || !conn(b.company_id)?.enabled) return null;
    const on = new Set(selected(b.company_id)); if (!on.size) return null;
    const meat = meatMap(b.company_id);
    const list = db.prepare('SELECT pos_item_id, name, unit, kind, stock_version FROM pos_stock WHERE branch_id = ? ORDER BY kind, name, pos_item_id').all(branchId).filter((i) => on.has(i.pos_item_id)).map((i) => ({ ...i, meat_item_id: meat[i.pos_item_id] ?? null }));
    return list.length ? list : null;
  };
  /** Abgegebene Tagesinventur als Zählvorschlag ans POS. Wirft nie: Die Abgabe in der Academy gilt in jedem Fall. */
  async function proposeDaily(branchId, userId, countId) {
    const code = await sendDaily(branchId, userId, countId);
    // 'pending' geht später von selbst hinaus, 'rejected' meldet sendCount – alles andere kommt nie an und braucht die Leitung
    if (!['sent', 'pending', 'rejected'].includes(code)) tellLead(db, branchId, `Tagesinventur nicht an die Kasse gesendet: ${code === 'pos_not_linked' ? 'Das Konto der zählenden Person ist dort keiner Person zugeordnet' : code === 'pos_not_enabled' ? 'Die Anbindung ist ausgeschaltet' : code === 'pos_store_missing' ? 'Der Filiale ist keine POS-Filiale zugeordnet' : 'Artikel oder Angaben passen nicht mehr zum Bestand der Kasse'}. Bitte prüfen und neu zählen.`, `daily:${countId}:${now()}`);
    return code;
  }
  async function sendDaily(branchId, userId, countId) {
    try {
      const b = posBranch(branchId), me = db.prepare('SELECT id, pos_company_id, pos_staff_ref FROM users WHERE id = ?').get(userId);
      if (!me?.pos_staff_ref || me.pos_company_id !== b.company_id) return 'pos_not_linked';
      const lines = db.prepare('SELECT pos_item_id, counted AS quantity, stock_version FROM daily_count_pos_lines WHERE count_id = ? ORDER BY pos_item_id').all(countId);
      // Tag, Schicht und Zeitpunkt der Abgabe statt nur der laufenden Nummer: Nach dem Einspielen einer Sicherung wiederholen sich Nummern, und das POS hielte die neue Zählung für eine alte
      const c = db.prepare('SELECT work_date, shift, submitted_at FROM daily_counts WHERE id = ?').get(countId);
      return (await proposeCount(b, me, lines, `ac-${b.id}-daily-${c.work_date}-${c.shift}-${Date.parse(c.submitted_at).toString(36)}`)).status;
    } catch (e) { return e instanceof HttpError ? e.code : 'pos_error'; }
  }
  /** Offene Vorschläge (POS war nicht erreichbar) noch einmal senden – gleicher Schlüssel, nie doppelt */
  async function resendCounts(cid) {
    purge();
    for (const row of db.prepare("SELECT * FROM pos_count_proposals WHERE company_id = ? AND status = 'pending' ORDER BY tried_at IS NOT NULL, tried_at, id LIMIT 20").all(cid)) if (row.company_id === companyOf(row.branch_id)) await sendCount(row, cid);
  }
  /** Bestand der Gesellschaft dieser Filiale neu holen; false, wenn die Kasse nicht antwortet */
  const refreshStock = async (branchId) => { try { const cid = companyOf(branchId); enabled(cid); await syncStock(cid, null); return true; } catch { return false; } };
  /** Kassenartikel sind für die Tagesinventur gewählt, der Bestand der Kasse fehlt aber gerade (z. B. direkt nach einem Schlüsselwechsel) */
  const stockMissing = (branchId) => {
    const b = db.prepare('SELECT company_id, pos_store_id FROM branches WHERE id = ?').get(branchId);
    return !!b?.pos_store_id && !!conn(b.company_id)?.enabled && selected(b.company_id).length > 0 && !db.prepare('SELECT 1 FROM pos_stock WHERE branch_id = ? LIMIT 1').get(branchId);
  };
  return { refreshStock, stockMissing, syncShifts, syncStock, pushTraining, resendCounts, dailyList, proposeDaily };
}
