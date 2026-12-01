// Warenverlust und Ölkosten (Issue #20, Abschnitt 2).
// Keine volle Warenwirtschaft, keine POS-Anbindung. Einkaufspreise pflegt die Leitung manuell (je Filiale, mit Gültigkeit);
// Mitarbeiter sehen keine Preise. Ein unbekannter Preis ergibt einen unbekannten Wert – niemals 0.
import { audit } from './db.js';
import { berlinDate, addDays } from './app.js';
import { berlinToUtc } from './controls.js';

export const REASONS = ['expired', 'spoiled', 'overproduction', 'dropped', 'quality', 'returned', 'cooling_failure', 'other'];
const PHOTO_REASONS = ['spoiled', 'quality', 'cooling_failure']; // Foto Pflicht
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const priceAt = (db, branchId, itemId, iso) => itemId == null ? null
  : db.prepare('SELECT price_cents FROM item_prices WHERE branch_id = ? AND item_id = ? AND valid_from <= ? ORDER BY valid_from DESC, id DESC LIMIT 1').get(branchId, itemId, iso.slice(0, 10))?.price_cents ?? null;
export const oilPriceAt = (db, branchId, iso) =>
  db.prepare('SELECT price_cents_per_l FROM oil_prices WHERE branch_id = ? AND valid_from <= ? ORDER BY valid_from DESC, id DESC LIMIT 1').get(branchId, iso.slice(0, 10))?.price_cents_per_l ?? null;

function period(kind, ref = berlinDate()) {
  if (kind === 'day') return { from: ref, to: addDays(ref, 1), prevFrom: addDays(ref, -1) };
  if (kind === 'week') { const dow = ((new Date(ref + 'T12:00:00Z').getUTCDay() + 6) % 7); const mon = addDays(ref, -dow); return { from: mon, to: addDays(mon, 7), prevFrom: addDays(mon, -7) }; }
  const first = ref.slice(0, 8) + '01';
  const next = new Date(first + 'T12:00:00Z'); next.setUTCMonth(next.getUTCMonth() + 1);
  const prev = new Date(first + 'T12:00:00Z'); prev.setUTCMonth(prev.getUTCMonth() - 1);
  return { from: first, to: next.toISOString().slice(0, 10), prevFrom: prev.toISOString().slice(0, 10) };
}
const utc = (d) => berlinToUtc(d, '00:00').toISOString();

function wasteSummary(db, branchId, from, to) {
  const rows = db.prepare('SELECT * FROM waste_entries WHERE branch_id = ? AND created_at >= ? AND created_at < ?').all(branchId, utc(from), utc(to));
  const known = rows.filter((r) => r.value_cents != null);
  const by = (key) => Object.values(rows.reduce((acc, r) => {
    const k = r[key]; acc[k] ||= { key: k, entries: 0, qty: 0, unit: r.unit, value_cents: 0, unknown: 0 };
    acc[k].entries++; acc[k].qty += r.qty; if (r.value_cents == null) acc[k].unknown++; else acc[k].value_cents += r.value_cents; return acc;
  }, {})).sort((a, b) => b.value_cents - a.value_cents || b.entries - a.entries);
  return { from, to, entries: rows.length, value_cents: known.reduce((s, r) => s + r.value_cents, 0), unknown_price_entries: rows.length - known.length,
    by_reason: by('reason'), by_item: by('item_name') };
}

export function registerWaste({ route, db, needUser, needBranch, bad, notFound, can, mediaInBranch, branchIdsFor, forbidden, notify }) {
  route('POST', '/api/waste', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch);
    let item = null;
    if (b.item_id != null && b.item_id !== '') { item = db.prepare('SELECT * FROM items WHERE id = ? AND active = 1').get(Number(b.item_id)); if (!item) throw bad('item_id'); }
    const name = item ? item.name : String(b.item_name || '').trim().slice(0, 80);
    if (!name) throw bad('item', 'Artikel wählen oder eintragen');
    const qty = Number(String(b.qty ?? '').replace(',', '.'));
    if (!(qty > 0) || qty > 100000) throw bad('qty', 'Menge größer 0');
    const unit = item ? item.unit : String(b.unit || '').trim().slice(0, 20);
    if (!unit) throw bad('unit', 'Einheit angeben');
    if (!REASONS.includes(b.reason)) throw bad('reason');
    const media = b.media_id != null ? mediaInBranch(b.media_id, branchId) : null;
    if (PHOTO_REASONS.includes(b.reason) && !media) throw bad('photo', 'Bei diesem Grund ist ein Foto Pflicht');
    const now = new Date().toISOString();
    const price = item ? priceAt(db, branchId, item.id, berlinDate()) : null;
    const id = Number(db.prepare('INSERT INTO waste_entries (branch_id, item_id, item_name, qty, unit, reason, media_id, note, price_cents, value_cents, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(branchId, item?.id ?? null, name, qty, unit, b.reason, media, String(b.note || '').trim().slice(0, 300) || null, price, price == null ? null : Math.round(price * qty), u.id, now).lastInsertRowid);
    if (b.reason === 'cooling_failure') notify?.(db, branchId, 'critical', `Warenverlust durch Kühlungsausfall: ${qty} ${unit} ${name}`, `remind:waste:${id}`, null, 'manager');
    audit(db, { actor: u.id, branch: branchId, action: 'waste', entity: 'waste', id, payload: { item: name, qty, unit, reason: b.reason } });
    return { id };
  });

  // Liste: Mitarbeiter sehen die eigenen Einträge ohne Preise; Leitung alle mit Wert
  route('GET', '/api/waste', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const lead = can(u, branchId, 'manager', 'admin');
    const date = ctx.query.get('date') || berlinDate();
    if (!DATE.test(date)) throw bad('date');
    const rows = db.prepare(`SELECT w.*, u.display_name by_name FROM waste_entries w JOIN users u ON u.id = w.created_by WHERE w.branch_id = ? AND w.created_at >= ? AND w.created_at < ? ${lead ? '' : 'AND w.created_by = ?'} ORDER BY w.id DESC`)
      .all(...[branchId, utc(date), utc(addDays(date, 1)), ...(lead ? [] : [u.id])]);
    return rows.map((r) => lead ? r : { ...r, price_cents: undefined, value_cents: undefined });
  });

  route('GET', '/api/waste/summary', (ctx) => {
    const u = needUser(ctx);
    const kind = ['day', 'week', 'month'].includes(ctx.query.get('period')) ? ctx.query.get('period') : 'week';
    const ref = ctx.query.get('date') || berlinDate();
    if (!DATE.test(ref)) throw bad('date');
    const p = period(kind, ref);
    const ids = ctx.query.get('branch') ? [needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin')] : branchIdsFor(db, u).filter((b) => can(u, b, 'manager', 'admin'));
    if (!ids.length) throw forbidden();
    return { period: kind, branches: ids.map((b) => ({ branch: db.prepare('SELECT id, name FROM branches WHERE id = ?').get(b),
      current: wasteSummary(db, b, p.from, p.to), previous: wasteSummary(db, b, p.prevFrom, p.from) })) };
  });

  // --- Einkaufspreise (nur Leitung) ---
  route('GET', '/api/prices', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const today = berlinDate();
    return db.prepare('SELECT id, name, unit, category FROM items WHERE active = 1 ORDER BY category, name').all()
      .map((i) => ({ ...i, price_cents: priceAt(db, branchId, i.id, today) }));
  });
  route('PUT', '/api/prices/:itemId', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(ctx.params.itemId)); if (!item) throw notFound();
    const euros = Number(String(ctx.body.price ?? '').replace(',', '.'));
    if (!(euros >= 0) || euros > 100000 || String(ctx.body.price ?? '').trim() === '') throw bad('price', 'Preis in € je Einheit');
    const from = ctx.body.valid_from || berlinDate();
    if (!DATE.test(from)) throw bad('valid_from');
    db.prepare('INSERT INTO item_prices (branch_id, item_id, price_cents, valid_from, note, set_by) VALUES (?,?,?,?,?,?)').run(branchId, item.id, Math.round(euros * 100), from, String(ctx.body.note || '').slice(0, 120) || null, u.id);
    audit(db, { actor: u.id, branch: branchId, action: 'item_price', entity: 'item', id: item.id, payload: { price: euros, valid_from: from } });
    return { ok: true };
  });

  // --- Ölpreis und Ölkosten ---
  route('PUT', '/api/oil/price', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const euros = Number(String(ctx.body.price_per_l ?? '').replace(',', '.'));
    if (!(euros >= 0) || euros > 1000 || String(ctx.body.price_per_l ?? '').trim() === '') throw bad('price_per_l', 'Preis in € je Liter');
    const from = ctx.body.valid_from || berlinDate();
    if (!DATE.test(from)) throw bad('valid_from');
    db.prepare('INSERT INTO oil_prices (branch_id, price_cents_per_l, valid_from, note, set_by) VALUES (?,?,?,?,?)').run(branchId, Math.round(euros * 100), from, String(ctx.body.note || '').slice(0, 120) || null, u.id);
    audit(db, { actor: u.id, branch: branchId, action: 'oil_price', entity: 'branch', id: branchId, payload: { price_per_l: euros, valid_from: from } });
    return { ok: true };
  });
  route('GET', '/api/oil/costs', (ctx) => {
    const u = needUser(ctx);
    const kind = ['week', 'month'].includes(ctx.query.get('period')) ? ctx.query.get('period') : 'month';
    const p = period(kind, ctx.query.get('date') || berlinDate());
    const ids = ctx.query.get('branch') ? [needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin')] : branchIdsFor(db, u).filter((b) => can(u, b, 'manager', 'admin'));
    if (!ids.length) throw forbidden();
    const calc = (b, from, to) => {
      const ev = db.prepare("SELECT e.*, f.name fryer FROM oil_events e JOIN fryers f ON f.id = e.fryer_id WHERE e.branch_id = ? AND e.type IN ('topup','change') AND e.quantity_l IS NOT NULL AND e.created_at >= ? AND e.created_at < ?").all(b, utc(from), utc(to));
      const fry = {};
      let known = 0, unknownL = 0;
      for (const e of ev) {
        const price = oilPriceAt(db, b, e.created_at);
        fry[e.fryer] ||= { fryer: e.fryer, changes: 0, topups: 0, litres: 0, cost_cents: 0, unknown_litres: 0 };
        const f = fry[e.fryer]; f.litres += e.quantity_l; e.type === 'change' ? f.changes++ : f.topups++;
        if (price == null) { f.unknown_litres += e.quantity_l; unknownL += e.quantity_l; } else { const c = Math.round(price * e.quantity_l); f.cost_cents += c; known += c; }
      }
      const litres = ev.reduce((s, e) => s + e.quantity_l, 0);
      return { from, to, litres: Math.round(litres * 10) / 10, cost_cents: known, unknown_price_litres: Math.round(unknownL * 10) / 10, fryers: Object.values(fry) };
    };
    return { period: kind, branches: ids.map((b) => ({ branch: db.prepare('SELECT id, name FROM branches WHERE id = ?').get(b), price_cents_per_l: oilPriceAt(db, b, new Date().toISOString()),
      current: calc(b, p.from, p.to), previous: calc(b, p.prevFrom, p.from) })) };
  });
}
