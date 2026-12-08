// Material je Aufgabe (Tücher, Bürsten, Eimer, Schwämme, Schaber, Handschuhe …) – vom Betreiber gepflegt.
// Produktfotos nur aus der Medienverwaltung und nur angezeigt, wenn freigegeben (keine Personen, Quelle Pflicht).
// Keine Dosierungen hier: die stehen ausschließlich beim freigegebenen Reinigungsmittel (Etikett/Sicherheitsdatenblatt).
import { audit } from './db.js';
import { ZONES } from './cleaning-calendar.js';

export const MATERIAL_KINDS = ['cloth', 'brush', 'bucket', 'sponge', 'scraper', 'gloves', 'bottle', 'other'];
const COLORS = ['red', 'green', 'blue', 'yellow', 'white', 'black', 'purple', 'orange', 'grey', 'brown'];
const j = (s, fb = {}) => { try { return JSON.parse(s); } catch { return fb; } };
const pick = (o, L) => o?.[L] || o?.de || '';
const approvedImage = (db, id) => (id && db.prepare('SELECT lib_status FROM media WHERE id = ? AND purged_at IS NULL').get(id)?.lib_status === 'approved' ? id : null);

/** Materialien einer Aufgabenvorlage für die Mitarbeiter-Ansicht (nur aktive; Foto nur wenn freigegeben). */
export function materialsFor(db, templateId, lang) {
  return db.prepare('SELECT m.* FROM template_materials tm JOIN materials m ON m.id = tm.material_id WHERE tm.template_id = ? AND m.active = 1 ORDER BY m.kind, m.id').all(templateId)
    .map((m) => ({ id: m.id, kind: m.kind, color: m.color, zone: m.zone, name: pick(j(m.name), lang), note: pick(j(m.note), lang) || null,
      article_no: m.article_no, supplier: m.supplier, image_media_id: approvedImage(db, m.image_media_id) }));
}

/** Zuordnung setzen (ersetzt die bisherige Liste). Wirft bei unbekannten IDs. */
export function setTemplateMaterials(db, templateId, ids, bad) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  for (const id of list) if (!db.prepare('SELECT 1 FROM materials WHERE id = ?').get(id)) throw bad('material_ids', 'Material nicht gefunden');
  db.prepare('DELETE FROM template_materials WHERE template_id = ?').run(templateId);
  const ins = db.prepare('INSERT INTO template_materials (template_id, material_id) VALUES (?,?)');
  for (const id of list) ins.run(templateId, id);
  return list;
}

export function registerMaterials({ route, db, needUser, needAdmin, bad, notFound }) {
  const clean = (b, cur = {}) => {
    const name = { ...j(cur.name) }, note = { ...j(cur.note) };
    for (const L of ['de', 'ar', 'en', 'tr']) {
      if (b['name_' + L] !== undefined) { const v = String(b['name_' + L] || '').trim().slice(0, 80); if (v) name[L] = v; else delete name[L]; }
      if (b['note_' + L] !== undefined) { const v = String(b['note_' + L] || '').trim().slice(0, 200); if (v) note[L] = v; else delete note[L]; }
    }
    if (!name.de) throw bad('name_de', 'Deutscher Name ist Pflicht');
    const kind = b.kind !== undefined ? b.kind : cur.kind || 'other';
    if (!MATERIAL_KINDS.includes(kind)) throw bad('kind');
    const color = b.color !== undefined ? (b.color || null) : cur.color ?? null;
    if (color && !COLORS.includes(color)) throw bad('color');
    const zone = b.zone !== undefined ? (b.zone || null) : cur.zone ?? null;
    if (zone && !ZONES.includes(zone)) throw bad('zone');
    const img = b.image_media_id !== undefined ? (b.image_media_id === '' || b.image_media_id == null ? null : Number(b.image_media_id)) : cur.image_media_id ?? null;
    if (img && !db.prepare("SELECT 1 FROM media WHERE id = ? AND purpose = 'sop' AND purged_at IS NULL AND mime NOT LIKE 'video/%'").get(img)) throw bad('image_media_id', 'Produktfoto ungültig (Medienverwaltung, nur Fotos)');
    const txt = (k, max) => (b[k] !== undefined ? String(b[k] || '').trim().slice(0, max) || null : cur[k] ?? null);
    const active = b.active !== undefined ? (b.active ? 1 : 0) : cur.active ?? 1;
    return { name: JSON.stringify(name), note: JSON.stringify(note), kind, color, zone, image_media_id: img, article_no: txt('article_no', 40), supplier: txt('supplier', 60), active };
  };

  route('GET', '/api/materials', (ctx) => {
    const u = needUser(ctx);
    const rows = db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM template_materials tm WHERE tm.material_id = m.id) AS used FROM materials m ${u.is_admin ? '' : 'WHERE m.active = 1'} ORDER BY m.kind, m.id`).all();
    return rows.map((m) => ({ ...m, name: j(m.name), note: j(m.note), image_approved: !!approvedImage(db, m.image_media_id) }));
  });
  route('POST', '/api/materials', (ctx) => {
    const a = needAdmin(ctx);
    const v = clean(ctx.body);
    const id = Number(db.prepare('INSERT INTO materials (name, note, kind, color, zone, image_media_id, article_no, supplier, active) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(v.name, v.note, v.kind, v.color, v.zone, v.image_media_id, v.article_no, v.supplier, v.active).lastInsertRowid);
    audit(db, { actor: a.id, action: 'create', entity: 'material', id, payload: ctx.body });
    return { id };
  });
  route('PUT', '/api/materials/:id', (ctx) => {
    const a = needAdmin(ctx);
    const cur = db.prepare('SELECT * FROM materials WHERE id = ?').get(Number(ctx.params.id));
    if (!cur) throw notFound();
    const v = clean(ctx.body, cur);
    db.prepare('UPDATE materials SET name=?, note=?, kind=?, color=?, zone=?, image_media_id=?, article_no=?, supplier=?, active=? WHERE id = ?')
      .run(v.name, v.note, v.kind, v.color, v.zone, v.image_media_id, v.article_no, v.supplier, v.active, cur.id);
    audit(db, { actor: a.id, action: 'update', entity: 'material', id: cur.id, payload: ctx.body });
    return { ok: true };
  });
}
