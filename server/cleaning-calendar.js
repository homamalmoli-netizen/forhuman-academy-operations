// Operationskalender Reinigung (Issue #20): Farbzonen der Utensilien und freigegebenes Reinigungsmittel je Aufgabe.
// Das Farbschema legt der Betreiber je Filiale fest – die App gibt keine Farben vor.
// Dosierung, Einwirkzeit, Schutzausrüstung und Anwendung zeigt die App nur aus einem FREIGEGEBENEN Reinigungsmittel
// (Pflichtfelder aus Etikett/Sicherheitsdatenblatt); für Entwürfe nur den Namen und den Hinweis „noch nicht freigegeben“.
import { audit } from './db.js';

export const ZONES = ['raw_poultry', 'food_contact', 'general', 'wc'];
export const COLORS = ['red', 'green', 'blue', 'yellow', 'white', 'black', 'purple', 'orange', 'grey', 'brown'];

export function colorScheme(db, branchId) {
  const rows = db.prepare("SELECT key, value FROM branch_settings WHERE branch_id = ? AND key LIKE 'zone_color_%'").all(branchId);
  return Object.fromEntries(ZONES.map((z) => [z, rows.find((r) => r.key === 'zone_color_' + z)?.value || null]));
}

export function productView(db, id) {
  if (!id) return null;
  const p = db.prepare('SELECT * FROM cleaning_products WHERE id = ?').get(id);
  if (!p) return null;
  const base = { id: p.id, name: p.name, manufacturer: p.manufacturer, approved: p.status === 'approved', supplier: p.supplier ?? null, article_no: p.article_no ?? null,
    image_media_id: p.image_media_id && db.prepare('SELECT lib_status FROM media WHERE id = ?').get(p.image_media_id)?.lib_status === 'approved' ? p.image_media_id : null };
  return base.approved ? { ...base, application: p.application, dosage: p.dosage, contact_time: p.contact_time, ppe: p.ppe, sds_url: p.sds_url } : base;
}

export function cleaningInfo(db, branchId, zone, productId) {
  return { zone: zone || null, zone_color: zone ? colorScheme(db, branchId)[zone] : null, product: productView(db, productId) };
}

export function registerCleaningCalendar({ route, db, needUser, needBranch, bad }) {
  route('GET', '/api/cleaning/colors', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    return { zones: ZONES, colors: COLORS, scheme: colorScheme(db, branchId) };
  });
  route('PUT', '/api/cleaning/colors', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const sc = ctx.body.scheme || {};
    const vals = ZONES.map((z) => [z, sc[z] === '' || sc[z] == null ? '' : String(sc[z])]);
    if (vals.some(([, c]) => c && !COLORS.includes(c))) throw bad('color', 'Unbekannte Farbe');
    const used = vals.map(([, c]) => c).filter(Boolean);
    if (new Set(used).size !== used.length) throw bad('color_twice', 'Jede Zone braucht eine eigene Farbe');
    const put = db.prepare('INSERT INTO branch_settings (branch_id, key, value) VALUES (?,?,?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value');
    for (const [z, c] of vals) put.run(branchId, 'zone_color_' + z, c);
    audit(db, { actor: u.id, branch: branchId, action: 'zone_colors', entity: 'branch', id: branchId, payload: Object.fromEntries(vals) });
    return { ok: true, scheme: colorScheme(db, branchId) };
  });
}
