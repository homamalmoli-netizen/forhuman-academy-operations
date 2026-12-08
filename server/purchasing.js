// Inventur → Bestellliste → an den Lieferanten (z. B. METRO) weiterleiten. Ohne Preise, ohne automatische Bestellung:
// die App erstellt die Liste und den Text; abgeschickt wird per E-Mail/Teilen durch die Leitung.
// Verbrauch und Reichweite werden nur aus echten Zählungen und Lieferungen berechnet (Schätzung, klar gekennzeichnet).
import { tx, audit } from './db.js';
import { berlinDate } from './app.js';
import { reorderList, latestStock, levelFor, usageOf } from './stock.js';
export { usageOf };

const csvSplit = (line, sep) => {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
};
const num = (v) => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? n : NaN; };
const HEAD = { artikel: 'name', name: 'name', einheit: 'unit', minimum: 'min_qty', mindestbestand: 'min_qty', ziel: 'target_qty', zielbestand: 'target_qty',
  lieferant: 'supplier', artikelnummer: 'article_no', 'art.-nr': 'article_no', ean: 'ean', gebinde: 'pack_info', lagerort: 'storage_hint', 'reichweite tage': 'cover_days', reichweite: 'cover_days' };

/** Modul „Inventur → Bestellliste“ je Filiale ein-/ausschaltbar (Betreiber). Standard: an. */
export const purchasingOn = (db, branchId) => (db.prepare("SELECT value FROM branch_settings WHERE branch_id = ? AND key = 'module_purchasing'").get(branchId)?.value ?? '1') === '1';

export function registerPurchasing({ route, db, needUser, needBranch, needAdmin, bad, notFound, HttpError }) {
  const setting = (b, k) => db.prepare('SELECT value FROM branch_settings WHERE branch_id = ? AND key = ?').get(b, k)?.value ?? null;
  const need = (branchId) => { if (!purchasingOn(db, branchId)) throw new HttpError(403, 'module_off', 'Modul Inventur & Bestellung ist für diese Filiale ausgeschaltet'); return branchId; };

  route('GET', '/api/purchasing/module', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'shift_lead', 'manager', 'admin');
    return { on: purchasingOn(db, branchId) };
  });
  route('PUT', '/api/purchasing/module', (ctx) => {
    const a = needAdmin(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'admin');
    db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?, 'module_purchasing', ?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value").run(branchId, ctx.body.on ? '1' : '0');
    audit(db, { actor: a.id, branch: branchId, action: 'module_purchasing', entity: 'branch', id: branchId, payload: { on: !!ctx.body.on } });
    return { ok: true, on: !!ctx.body.on };
  });

  // --- Lieferanten (Kontakt, Kundennummer) je Filiale ------------------------------------
  route('GET', '/api/suppliers', (ctx) => {
    const branchId = need(needBranch(ctx, ctx.query.get('branch'), 'shift_lead', 'manager', 'admin'));
    return db.prepare('SELECT * FROM suppliers WHERE branch_id = ? ORDER BY name').all(branchId);
  });
  route('PUT', '/api/suppliers', (ctx) => {
    const u = needUser(ctx);
    const branchId = need(needBranch(ctx, ctx.body.branch, 'manager', 'admin'));
    const t = (k, n) => String(ctx.body[k] ?? '').trim().slice(0, n) || null;
    const name = t('name', 60);
    if (!name) throw bad('name', 'Name des Lieferanten fehlt');
    const email = t('email', 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('email', 'E-Mail ungültig');
    db.prepare(`INSERT INTO suppliers (branch_id, name, email, phone, customer_no, order_note) VALUES (?,?,?,?,?,?)
      ON CONFLICT (branch_id, name) DO UPDATE SET email = excluded.email, phone = excluded.phone, customer_no = excluded.customer_no, order_note = excluded.order_note`)
      .run(branchId, name, email, t('phone', 40), t('customer_no', 40), t('order_note', 300));
    audit(db, { actor: u.id, branch: branchId, action: 'supplier_save', entity: 'supplier', payload: { name } });
    return { ok: true };
  });

  // --- Reichweite (wie lange reicht der Bestand) ----------------------------------------
  route('PUT', '/api/stock/settings', (ctx) => {
    const branchId = need(needBranch(ctx, ctx.body.branch, 'manager', 'admin'));
    const v = ctx.body.cover_days === '' || ctx.body.cover_days == null ? null : Number(ctx.body.cover_days);
    if (v != null && !(Number.isInteger(v) && v >= 1 && v <= 60)) throw bad('cover_days', 'Reichweite 1–60 Tage');
    if (v == null) db.prepare("DELETE FROM branch_settings WHERE branch_id = ? AND key = 'reorder_cover_days'").run(branchId);
    else db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?, 'reorder_cover_days', ?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value").run(branchId, String(v));
    return { ok: true };
  });

  // Lagerbestand: alle Artikel mit letztem Ist, Minimum, Ziel, Verbrauch/Tag und Reichweite
  route('GET', '/api/stock/overview', (ctx) => {
    const branchId = need(needBranch(ctx, ctx.query.get('branch'), 'shift_lead', 'manager', 'admin'));
    const items = db.prepare(`SELECT i.*, l.name list FROM control_items i JOIN control_lists l ON l.id = i.list_id
      WHERE l.branch_id = ? AND i.active = 1 AND l.active = 1 ORDER BY l.position, i.position`).all(branchId);
    const cover = Number(setting(branchId, 'reorder_cover_days')) || null;
    return { cover_days: cover, items: items.map((i) => {
      const s = latestStock(db, i.id);
      const use = usageOf(db, i.id);
      const outstanding = db.prepare("SELECT COALESCE(SUM(qty_ordered - qty_received), 0) q FROM stock_orders WHERE item_id = ? AND status IN ('ordered','partial')").get(i.id).q;
      return { id: i.id, name: i.name, unit: i.unit, list: i.list, supplier: i.supplier, article_no: i.article_no, ean: i.ean, pack_info: i.pack_info, image_media_id: i.image_media_id,
        qty: s ? s.qty : null, counted_at: s ? s.at : null, min_qty: i.min_qty, target_qty: i.target_qty, outstanding,
        level: s ? levelFor(i, s.qty) : 'unknown', per_day: use?.per_day ?? null, based_on_days: use?.based_on_days ?? null,
        days_left: s && use && use.per_day > 0 ? Math.round((s.qty / use.per_day) * 10) / 10 : null, cover_days: i.cover_days ?? cover };
    }) };
  });

  // --- Bestellliste je Lieferant als Text (zum Weiterleiten), ohne Preise ----------------
  function orderList(branchId, supplier) {
    const lines = reorderList(db, branchId).filter((r) => (r.supplier || 'Lieferant offen') === supplier && (r.suggest == null || r.suggest > 0));
    const sup = db.prepare('SELECT * FROM suppliers WHERE branch_id = ? AND name = ?').get(branchId, supplier) || { name: supplier };
    const branch = db.prepare('SELECT name FROM branches WHERE id = ?').get(branchId)?.name || '';
    const date = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium' }).format(new Date());
    const fmt = (n) => String(n).replace('.', ',');
    const text = [`Bestellung ForHuman Fried Chicken – Filiale ${branch}`, sup.customer_no ? `Kundennummer: ${sup.customer_no}` : null, `Datum: ${date}`, '',
      ...lines.map((r, k) => `${k + 1}. ${r.name}${r.article_no ? ` – Art.-Nr. ${r.article_no}` : ''} – ${r.suggest == null ? '___' : fmt(r.suggest)} ${r.unit}${r.pack_info ? ` (${r.pack_info})` : ''}`),
      '', sup.order_note || 'Bitte Liefertermin bestätigen. Vielen Dank!'].filter((x) => x !== null).join('\n');
    return { supplier: sup, lines, text, subject: `Bestellung ForHuman ${branch} – ${date}` };
  }
  route('GET', '/api/stock/orderlist', (ctx) => {
    const branchId = need(needBranch(ctx, ctx.query.get('branch'), 'shift_lead', 'manager', 'admin'));
    const supplier = String(ctx.query.get('supplier') || '').trim();
    if (!supplier) throw bad('supplier');
    return orderList(branchId, supplier);
  });

  // Alle Positionen einer Bestellliste auf einmal als bestellt erfassen (Mengen dürfen angepasst werden)
  route('POST', '/api/stock/orders/bulk', (ctx) => {
    const u = needUser(ctx);
    const branchId = need(needBranch(ctx, ctx.body.branch, 'manager', 'admin'));
    const lines = Array.isArray(ctx.body.lines) ? ctx.body.lines : [];
    if (!lines.length) throw bad('lines', 'Keine Positionen');
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const expected = day.test(ctx.body.expected_on || '') ? ctx.body.expected_on : null;
    const ids = tx(db, () => lines.map((l) => {
      const item = db.prepare('SELECT i.*, l.branch_id FROM control_items i JOIN control_lists l ON l.id = i.list_id WHERE i.id = ?').get(Number(l.item_id));
      if (!item || item.branch_id !== branchId) throw bad('item_id');
      const qty = Number(l.qty);
      if (!(qty > 0)) throw bad('qty', `Menge für ${item.name} größer 0`);
      return Number(db.prepare('INSERT INTO stock_orders (branch_id, item_id, supplier, qty_ordered, unit, ordered_on, expected_on, ordered_by, note) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(branchId, item.id, String(ctx.body.supplier || item.supplier || '').slice(0, 80) || null, qty, item.unit, berlinDate(), expected, u.id, 'Bestellliste').lastInsertRowid);
    }));
    audit(db, { actor: u.id, branch: branchId, action: 'stock_order_bulk', entity: 'stock_order', payload: { supplier: ctx.body.supplier, count: ids.length } });
    return { ok: true, ids };
  });

  // --- Artikelliste hochladen (CSV, z. B. aus einer METRO-Rechnung erstellt) --------------
  route('POST', '/api/controls/lists/:id/import', (ctx) => {
    const u = needUser(ctx);
    const list = db.prepare('SELECT * FROM control_lists WHERE id = ?').get(Number(ctx.params.id));
    if (!list) throw notFound();
    const branchId = need(needBranch(ctx, list.branch_id, 'manager', 'admin'));
    const raw = String(ctx.body.csv || '').replace(/^﻿/, '');
    const rows = raw.split(/\r?\n/).filter((l) => l.trim());
    if (rows.length < 2) throw bad('csv', 'Mindestens Kopfzeile und eine Zeile');
    const sep = rows[0].includes(';') ? ';' : ',';
    const head = csvSplit(rows[0], sep).map((h) => HEAD[h.toLowerCase()] || null);
    if (!head.includes('name') || !head.includes('unit')) throw bad('csv', 'Spalten „Artikel“ und „Einheit“ sind Pflicht');
    if (rows.length > 501) throw bad('csv', 'Höchstens 500 Artikel je Datei');
    let created = 0, updated = 0; const errors = [];
    tx(db, () => {
      rows.slice(1).forEach((line, k) => {
        const cells = csvSplit(line, sep);
        const r = {}; head.forEach((h, i) => { if (h) r[h] = cells[i] ?? ''; });
        const name = String(r.name || '').slice(0, 80), unit = String(r.unit || '').slice(0, 30);
        if (!name || !unit) { errors.push(`Zeile ${k + 2}: Artikel und Einheit fehlen`); return; }
        const v = { min_qty: num(r.min_qty), target_qty: num(r.target_qty), cover_days: num(r.cover_days) };
        if (Object.values(v).some((x) => Number.isNaN(x))) { errors.push(`Zeile ${k + 2}: Zahl ungültig`); return; }
        const t = (x, n) => (x == null || String(x).trim() === '' ? null : String(x).trim().slice(0, n));
        const fields = { name, unit, min_qty: v.min_qty, target_qty: v.target_qty, cover_days: v.cover_days != null ? Math.round(v.cover_days) : null,
          supplier: t(r.supplier, 80), article_no: t(r.article_no, 40), ean: t(r.ean, 20), pack_info: t(r.pack_info, 120), storage_hint: t(r.storage_hint, 300) };
        if (fields.ean && !/^\d{8,14}$/.test(fields.ean)) { errors.push(`Zeile ${k + 2}: EAN ungültig`); return; }
        const ex = (fields.article_no && db.prepare('SELECT i.id FROM control_items i JOIN control_lists l ON l.id = i.list_id WHERE l.branch_id = ? AND i.article_no = ?').get(branchId, fields.article_no))
          || db.prepare('SELECT id FROM control_items WHERE list_id = ? AND name = ?').get(list.id, name);
        // leere Zellen überschreiben vorhandene Werte nicht
        const keys = Object.keys(fields).filter((f) => fields[f] != null);
        if (ex) { db.prepare(`UPDATE control_items SET ${keys.map((f) => `${f} = ?`).join(', ')}, active = 1 WHERE id = ?`).run(...keys.map((f) => fields[f]), ex.id); updated++; }
        else {
          const pos = (db.prepare('SELECT MAX(position) p FROM control_items WHERE list_id = ?').get(list.id).p || 0) + 1;
          db.prepare(`INSERT INTO control_items (list_id, position, ${keys.join(', ')}) VALUES (?, ?, ${keys.map(() => '?').join(', ')})`).run(list.id, pos, ...keys.map((f) => fields[f]));
          created++;
        }
      });
      if (errors.length) throw new HttpError(400, 'csv_rows', errors.slice(0, 10).join(' · '));
    });
    audit(db, { actor: u.id, branch: branchId, action: 'control_items_import', entity: 'control_list', id: list.id, payload: { created, updated } });
    return { created, updated };
  });
}
