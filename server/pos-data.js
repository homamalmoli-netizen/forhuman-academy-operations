// POS-Anbindung Schritt 4–7 (Hauptauftrag #20, Abschnitt 1): Schichtplan und Lagerbestand lesen, Zählung als Vorschlag senden,
// Schulungsstand melden. Gegenstelle: POS `/api/academy/v1` (Vertrag: POS-Repository `docs/schnittstellen/academy.md`,
// gemeinsame Beispiele: test/fixtures/pos-vertrag-academy-v1.json – byte-gleich im POS).
// Grundsätze: Das POS führt. Die Academy speichert nur Lesekopien (Soll-Schichten, Bestand), bucht nichts im POS und sendet
// Zählungen nur als Vorschlag. Keine Ist-Arbeitszeiten, keine Personalnummer, keine Preise – diese Felder gibt es im Vertrag nicht,
// und unbekannte Felder einer Antwort werden nie gespeichert.
import { randomBytes } from 'node:crypto';
import { tx, audit } from './db.js';

const now = () => new Date().toISOString();
const REF = /^st_[A-Za-z0-9_-]{22}$/;
const int = (v, min = 0) => Number.isSafeInteger(v) && v >= min && v <= 2_000_000_000;
const iso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && v.length <= 40 && !Number.isNaN(Date.parse(v));
const text = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;
const AREA = /^[\p{L}\p{N} .+&()/-]+$/u;
export const MAX_AREAS = 20, MAX_TRAINING_RECORDS = 200, MAX_COUNT_LINES = 500, SHIFT_PAST_DAYS = 7, SHIFT_DAYS = 35;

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
const dayPlus = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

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
    const b = db.prepare('SELECT id, company_id, pos_store_id FROM branches WHERE id = ? AND active = 1').get(branchId);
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
  route('POST', '/api/pos/connections/:company/shifts/sync', async (ctx) => {
    const actor = needAdmin(ctx), cid = company(ctx.params.company); enabled(cid);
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
      audit(db, { actor: actor.id, action: 'pos_shifts_sync', entity: 'company', id: cid, payload: { from, to, shifts: keep.length, skipped: rows.length - keep.length } });
    });
    return { from, to, shifts: keep.length, skipped: rows.length - keep.length };
  });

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
      audit(db, { actor: actorId, action: 'pos_stock_sync', entity: 'company', id: cid, payload: { branches, items } });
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
    const items = db.prepare('SELECT pos_item_id, name, kind, unit, quantity, counted, min_quantity, on_order, reorder_quantity, fetched_at FROM pos_stock WHERE branch_id = ? ORDER BY name, pos_item_id').all(b);
    return { fetched_at: items[0]?.fetched_at ?? null, items: items.map(({ fetched_at: _f, counted, ...i }) => ({ ...i, counted: !!counted, below_min: i.min_quantity != null && i.quantity < i.min_quantity })) };
  });

  // --- Zählung als Vorschlag ---------------------------------------------------------------
  const countView = (r) => ({ id: r.id, branch_id: r.branch_id, status: r.status, pos_id: r.pos_id, error: r.error, created_at: r.created_at, sent_at: r.sent_at, lines: JSON.parse(r.payload).lines.length });
  // Senden. Gleiche externalId und gleicher Inhalt bei jeder Wiederholung – das POS legt nie doppelt an (Antwort `replayed`).
  async function sendCount(row, companyId) {
    const set = (status, extra = {}) => db.prepare('UPDATE pos_count_proposals SET status = ?, pos_id = ?, error = ?, sent_at = ? WHERE id = ?').run(status, extra.posId ?? null, extra.error ?? null, status === 'sent' ? now() : null, row.id);
    let r;
    try { r = await call(companyId, '/counts', { method: 'POST', body: JSON.parse(row.payload), raw: true }); }
    catch (e) { if (!(e instanceof HttpError)) throw e; set('pending', { error: e.code }); return; } // nicht erreichbar, 401/403/429/5xx: bleibt offen, später erneut senden
    if ((r.status === 200 || r.status === 201) && int(r.data?.id, 1)) set('sent', { posId: r.data.id });
    else if (r.status === 409) set('rejected', { error: 'pos_conflict' });      // Bestand hat sich geändert / zu viele offene Vorschläge
    else if (r.status === 404) set('rejected', { error: 'pos_unknown' });       // Filiale, Artikel oder Mitarbeiter-Kennung gilt im POS nicht (mehr)
    else if (r.status === 400 || r.status === 422) set('rejected', { error: 'pos_invalid' });
    else set('pending', { error: 'pos_response' });
  }
  route('POST', '/api/pos/counts', async (ctx) => {
    const b = posBranch(needBranch(ctx, ctx.body.branch_id, 'shift_lead', 'manager'));
    const me = db.prepare('SELECT id, pos_company_id, pos_staff_ref FROM users WHERE id = ?').get(ctx.user.id);
    if (!me?.pos_staff_ref || me.pos_company_id !== b.company_id) throw new HttpError(409, 'pos_not_linked', 'Dein Konto ist nicht mit einem POS-Mitarbeiter dieser Gesellschaft verknüpft');
    const lines = ctx.body.lines;
    if (!Array.isArray(lines) || !lines.length || lines.length > MAX_COUNT_LINES) throw bad('lines', `1 bis ${MAX_COUNT_LINES} Positionen`);
    const out = [];
    for (const l of lines) {
      if (!int(l?.pos_item_id, 1) || !int(l?.quantity)) throw bad('lines', 'Menge als ganze Zahl ab 0 (Grundeinheit); 0 ist gültig, leer nicht');
      const s = db.prepare('SELECT stock_version FROM pos_stock WHERE branch_id = ? AND pos_item_id = ?').get(b.id, l.pos_item_id);
      if (!s) throw bad('lines', 'Artikel gehört nicht zum POS-Bestand dieser Filiale – bitte Bestand neu holen');
      out.push({ itemId: l.pos_item_id, quantity: l.quantity, stockVersion: s.stock_version });
    }
    if (new Set(out.map((l) => l.itemId)).size !== out.length) throw bad('lines', 'Jeder Artikel nur einmal');
    // Schlüssel vom Browser (je Absenden einmal erzeugt): Doppelklick oder erneutes Absenden derselben Zählung legt nichts Zweites an
    const ck = ctx.body.client_key;
    if (ck !== undefined && (typeof ck !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(ck))) throw bad('client_key');
    const externalId = `ac-${b.id}-${ck ?? randomBytes(12).toString('base64url')}`;
    const twin = db.prepare('SELECT * FROM pos_count_proposals WHERE external_id = ? AND company_id = ?').get(externalId, b.company_id);
    if (twin) return countView(twin);
    const payload = countPayload({ storeId: b.pos_store_id, externalId, countedAt: now(), countedBy: me.pos_staff_ref, lines: out });
    const id = tx(db, () => {
      const rowId = Number(db.prepare('INSERT INTO pos_count_proposals (branch_id, company_id, external_id, payload, created_by, created_at) VALUES (?,?,?,?,?,?)').run(b.id, b.company_id, payload.externalId, JSON.stringify(payload), me.id, now()).lastInsertRowid);
      audit(db, { actor: me.id, branch: b.id, action: 'pos_count_propose', entity: 'pos_count_proposal', id: rowId, payload: { lines: out.length } });
      return rowId;
    });
    await sendCount(db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(id), b.company_id);
    return countView(db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(id));
  });
  route('POST', '/api/pos/counts/:id/retry', async (ctx) => {
    const row = db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(Number(ctx.params.id));
    if (!row || row.company_id !== companyOf(row.branch_id)) throw notFound(); // Vorschlag der früheren Gesellschaft der Filiale: für die neue nicht vorhanden
    const b = posBranch(needBranch(ctx, row.branch_id, 'shift_lead', 'manager'));
    if (row.status !== 'pending') throw new HttpError(409, 'not_pending', 'Dieser Zählvorschlag ist schon entschieden');
    await sendCount(row, b.company_id);
    return countView(db.prepare('SELECT * FROM pos_count_proposals WHERE id = ?').get(row.id));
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
  route('POST', '/api/pos/connections/:company/training/push', async (ctx) => {
    const actor = needAdmin(ctx), cid = company(ctx.params.company); enabled(cid);
    const staff = await call(cid, '/staff');
    if (!Array.isArray(staff?.staff)) throw unreadable();
    const records = trainingRecords(cid, new Set(staff.staff.filter((s) => s?.active === true && typeof s.staffRef === 'string').map((s) => s.staffRef)));
    const out = { sent: 0, ignored: 0, unknown: 0, calls: 0 };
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
    db.prepare('UPDATE pos_connections SET last_training_at = ? WHERE company_id = ?').run(now(), cid);
    audit(db, { actor: actor.id, action: 'pos_training_push', entity: 'company', id: cid, payload: out }); // nur Zahlen, keine Namen
    return out;
  });
}
