// Schulungsinhalte je Aufgabe (Issue #20, Auftrag 07.12. „Schulungsinhalte zuerst“):
// - Medienverwaltung: Fotos und Videos für Anleitungen hochladen, Vorschau, Zuordnung, Freigabe, Vorgänger (Versionsstand)
// - Pflicht-Checkliste: die Schritte der freigegebenen Anleitung werden bei der Aufgabe einzeln abgehakt (Serversperre)
// - Gerätegenau: Fritteusen haben einen Typ (Druck = Henny Penny, offen = Frymaster/GGM); die Anleitung wird nach
//   Gerätetyp/Hersteller gewählt, nie vermischt. Fehlt eine freigegebene Geräte-Anleitung, ist das ein Blocker.
// - Fehlende Unterlagen: Liste, was der Betreiber noch liefern muss (Handbücher, Originalfotos, Videos, Freigaben)
// Keine Herstellerangaben werden erfunden: ohne freigegebene Anleitung gibt es keine Checkliste, nur den Blocker.
const j = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

export const FRYER_TYPES = { pressure: 'Druckfritteuse', open: 'Offene Fritteuse' };

/** Freigegebene Version einer Anleitung oder null. */
export function approvedSop(db, sopId) {
  if (!sopId) return null;
  const sop = db.prepare('SELECT * FROM sops WHERE id = ?').get(sopId);
  if (!sop) return null;
  const v = db.prepare("SELECT * FROM sop_versions WHERE sop_id = ? AND status = 'approved' ORDER BY version_no DESC LIMIT 1").get(sopId);
  return v ? { sop, version: v, content: j(v.content, {}) } : null;
}

/** Passt eine Anleitung (applies_to) zu einer Fritteuse? Je genauer, desto höher die Punktzahl; 0 = passt nicht. */
function matchScore(applies, fryer) {
  if (!applies || applies.kind !== 'fryer') return 0;
  if (applies.fryer_type && applies.fryer_type !== fryer.fryer_type) return 0;
  if (applies.manufacturer && String(applies.manufacturer).toLowerCase() !== String(fryer.manufacturer || '').toLowerCase()) return 0;
  if (applies.model && String(applies.model).toLowerCase() !== String(fryer.model || '').toLowerCase()) return 0;
  return 1 + (applies.fryer_type ? 1 : 0) + (applies.manufacturer ? 2 : 0) + (applies.model ? 4 : 0);
}

/** Geräte-Anleitung für eine Fritteuse: genaueste passende Anleitung; approved = freigegeben. */
export function deviceGuide(db, fryer) {
  if (!fryer) return null;
  const cands = db.prepare('SELECT * FROM sops WHERE applies_to IS NOT NULL').all()
    .map((s) => ({ s, score: matchScore(j(s.applies_to), fryer) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const typeLabel = fryer.fryer_type ? FRYER_TYPES[fryer.fryer_type] : 'Typ nicht festgelegt';
  for (const c of cands) {
    const a = approvedSop(db, c.s.id);
    if (a) return { sop_id: c.s.id, code: c.s.code, approved: true, safety_review: c.s.safety_review, type: fryer.fryer_type, type_label: typeLabel };
  }
  const draft = cands[0]?.s;
  return { sop_id: draft?.id ?? null, code: draft?.code ?? null, approved: false, type: fryer.fryer_type, type_label: typeLabel,
    blocker: !fryer.fryer_type ? 'Fritteusen-Typ (Druck/offen) ist nicht festgelegt.'
      : `Freigegebene Anleitung für ${fryer.manufacturer || 'dieses Gerät'} (${typeLabel}) fehlt – Herstellerhandbuch nötig.` };
}

/** Welche Anleitung gehört zur Aufgabe: zuerst die fest verknüpfte, sonst die des Geräts (Fritteuse). */
export function resolveSop(db, row) {
  if (row.sop_id) return { sop_id: row.sop_id, via: 'task' };
  if (row.fryer_id) {
    const f = db.prepare('SELECT * FROM fryers WHERE id = ?').get(row.fryer_id);
    const g = deviceGuide(db, f);
    return { sop_id: g?.sop_id ?? null, via: 'device', device: g };
  }
  return { sop_id: null, via: null };
}

/** Pflicht-Checkliste aus der freigegebenen Anleitung (ohne Quellenzeile). null = keine Checkliste. */
export function checklistFor(db, row, lang = 'de') {
  const r = resolveSop(db, row);
  const a = approvedSop(db, r.sop_id);
  if (!a) return null;
  const pick = (L) => (a.content[L]?.steps || []).filter((s) => s.icon !== 'book');
  const de = pick('de');
  if (!de.length) return null;
  const loc = pick(lang);
  return { sop_id: a.sop.id, version: a.version.version_no,
    steps: de.map((s, i) => ({ text: (loc[i] || s).text, media_id: s.media_id ?? null, video_id: s.video_id ?? null,
      good_id: s.good_id ?? null, bad_id: s.bad_id ?? null, good_note: (loc[i] || s).good_note || s.good_note || null, bad_note: (loc[i] || s).bad_note || s.bad_note || null })) };
}

/** Serverseitige Prüfung beim Abschließen: alle Pflichtschritte abgehakt? Gibt den Nachweis zum Speichern zurück. */
export function checkChecklist(db, row, checked, bad) {
  const cl = checklistFor(db, row, 'de');
  if (!cl) return null;
  const done = new Set((Array.isArray(checked) ? checked : []).map(Number).filter((n) => Number.isInteger(n)));
  const missing = cl.steps.map((_, i) => i).filter((i) => !done.has(i));
  if (missing.length) throw bad('checklist_incomplete', `Noch nicht abgehakt: Schritt ${missing.map((i) => i + 1).join(', ')}`);
  return { sop_id: cl.sop_id, version: cl.version, steps: cl.steps.length, at: new Date().toISOString() };
}

/** Medien einer Anleitungsversion (Fotos und Videos aller Sprachen). */
function mediaOf(content) {
  const ids = new Set();
  for (const L of Object.keys(content || {})) for (const s of content[L]?.steps || []) for (const k of ['media_id', 'video_id', 'good_id', 'bad_id']) if (s[k]) ids.add(Number(s[k]));
  return [...ids];
}

/** Freigabe einer Anleitung nur, wenn alle ihre Fotos/Videos in der Medienverwaltung freigegeben sind. */
export function unapprovedMedia(db, content) {
  return mediaOf(content).filter((id) => db.prepare("SELECT lib_status FROM media WHERE id = ?").get(id)?.lib_status !== 'approved');
}

export function registerAcademyMedia({ route, db, needUser, needBranch, needAdmin, bad, notFound, HttpError, audit, branchIdsFor }) {
  // --- Medienverwaltung (nur Betreiber) --------------------------------------------------------
  route('GET', '/api/admin/media-library', (ctx) => {
    needAdmin(ctx);
    const usage = new Map();
    for (const v of db.prepare("SELECT v.sop_id, v.version_no, v.status, v.content, s.code FROM sop_versions v JOIN sops s ON s.id = v.sop_id WHERE v.status IN ('draft','approved')").all()) {
      const c = j(v.content, {});
      (c.de?.steps || []).forEach((st, i) => {
        for (const id of [st.media_id, st.video_id, st.good_id, st.bad_id].filter(Boolean)) {
          const arr = usage.get(Number(id)) || [];
          arr.push({ sop_id: v.sop_id, code: v.code, title: c.de.title, version: v.version_no, status: v.status, step: i + 1 });
          usage.set(Number(id), arr);
        }
      });
    }
    return db.prepare(`SELECT m.id, m.mime, m.size, m.title, m.source, m.lib_status, m.review_note, m.replaces_id, m.created_at, m.reviewed_at,
        u.display_name AS uploaded_by_name, r.display_name AS reviewed_by_name
      FROM media m JOIN users u ON u.id = m.uploaded_by LEFT JOIN users r ON r.id = m.reviewed_by
      WHERE m.purpose = 'sop' AND m.purged_at IS NULL ORDER BY m.id DESC`).all()
      .map((m) => ({ ...m, kind: m.mime.startsWith('video/') ? 'video' : 'image', used_in: usage.get(m.id) || [] }));
  });
  route('PATCH', '/api/admin/media/:id', (ctx) => {
    const a = needAdmin(ctx);
    const m = db.prepare("SELECT * FROM media WHERE id = ? AND purpose = 'sop'").get(Number(ctx.params.id));
    if (!m) throw notFound();
    const b = ctx.body;
    const replaces = b.replaces_id != null && b.replaces_id !== '' ? Number(b.replaces_id) : m.replaces_id;
    if (replaces && (replaces === m.id || !db.prepare("SELECT 1 FROM media WHERE id = ? AND purpose = 'sop'").get(replaces))) throw bad('replaces_id', 'Vorgänger ungültig');
    db.prepare('UPDATE media SET title = ?, source = ?, replaces_id = ? WHERE id = ?')
      .run(b.title !== undefined ? String(b.title || '').slice(0, 120) || null : m.title, b.source !== undefined ? String(b.source || '').slice(0, 200) || null : m.source, replaces || null, m.id);
    audit(db, { actor: a.id, action: 'media_edit', entity: 'media', id: m.id, payload: { title: b.title, source: b.source, replaces } });
    return { ok: true };
  });
  route('POST', '/api/admin/media/:id/review', (ctx) => {
    const a = needAdmin(ctx);
    const m = db.prepare("SELECT * FROM media WHERE id = ? AND purpose = 'sop'").get(Number(ctx.params.id));
    if (!m) throw notFound();
    const approve = ctx.body.approve === true;
    const note = String(ctx.body.note || '').trim().slice(0, 300);
    if (approve && !String(m.title || '').trim()) throw bad('title', 'Erst einen Titel eintragen (was zeigt das Foto/Video?)');
    if (approve && !String(m.source || '').trim()) throw bad('source', 'Erst die Quelle eintragen (eigene Aufnahme, Hersteller …)');
    if (approve && ctx.body.no_people !== true) throw bad('no_people', 'Bestätigen: keine Personen oder Gesichter zu sehen');
    if (!approve && !note) throw bad('note', 'Grund für die Ablehnung angeben');
    db.prepare('UPDATE media SET lib_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?')
      .run(approve ? 'approved' : 'rejected', a.id, new Date().toISOString(), note || null, m.id);
    audit(db, { actor: a.id, action: approve ? 'media_approve' : 'media_reject', entity: 'media', id: m.id, payload: { note } });
    return { ok: true };
  });

  // --- Gerätegenaue Anleitung ------------------------------------------------------------------
  route('GET', '/api/fryers/:id/guide', (ctx) => {
    needUser(ctx);
    const f = db.prepare('SELECT * FROM fryers WHERE id = ?').get(Number(ctx.params.id));
    if (!f) throw notFound();
    needBranch(ctx, f.branch_id);
    return { fryer: { id: f.id, name: f.name, manufacturer: f.manufacturer, model: f.model, model_verified: !!f.model_verified, fryer_type: f.fryer_type }, guide: deviceGuide(db, f) };
  });
  route('PUT', '/api/admin/fryers/:id/type', (ctx) => {
    const a = needAdmin(ctx);
    const f = db.prepare('SELECT * FROM fryers WHERE id = ?').get(Number(ctx.params.id));
    if (!f) throw notFound();
    const t = ctx.body.fryer_type;
    if (!['pressure', 'open'].includes(t)) throw bad('fryer_type', 'Druckfritteuse oder offene Fritteuse wählen');
    db.prepare('UPDATE fryers SET fryer_type = ? WHERE id = ?').run(t, f.id);
    audit(db, { actor: a.id, branch: f.branch_id, action: 'set_fryer_type', entity: 'fryer', id: f.id, payload: { fryer_type: t } });
    return { ok: true };
  });
  route('PUT', '/api/admin/sops/:id/applies', (ctx) => {
    const a = needAdmin(ctx);
    const sop = db.prepare('SELECT * FROM sops WHERE id = ?').get(Number(ctx.params.id));
    if (!sop) throw notFound();
    const b = ctx.body;
    if (b.kind == null || b.kind === '') { db.prepare('UPDATE sops SET applies_to = NULL WHERE id = ?').run(sop.id); return { ok: true }; }
    if (b.kind !== 'fryer') throw bad('kind', 'Zurzeit nur Fritteusen');
    if (b.fryer_type && !['pressure', 'open'].includes(b.fryer_type)) throw bad('fryer_type');
    const v = { kind: 'fryer', fryer_type: b.fryer_type || null, manufacturer: String(b.manufacturer || '').trim().slice(0, 60) || null, model: String(b.model || '').trim().slice(0, 60) || null };
    if (!v.fryer_type && !v.manufacturer) throw bad('applies', 'Mindestens Typ oder Hersteller angeben – Druck- und offene Fritteusen nie vermischen');
    db.prepare('UPDATE sops SET applies_to = ? WHERE id = ?').run(JSON.stringify(v), sop.id);
    audit(db, { actor: a.id, action: 'set_sop_applies', entity: 'sop', id: sop.id, payload: v });
    return { ok: true };
  });

  // --- Fehlende Unterlagen (für den Betreiber) ----------------------------------------------------
  route('GET', '/api/admin/academy/missing', (ctx) => {
    const a = needAdmin(ctx);
    const branches = branchIdsFor(db, a);
    const name = (id) => db.prepare('SELECT name FROM branches WHERE id = ?').get(id)?.name || '';
    const out = [];
    const add = (group, item, need, severity = 'normal') => out.push({ group, item, need, severity });
    for (const f of db.prepare(`SELECT * FROM fryers WHERE branch_id IN (${branches.map(() => '?').join(',') || 'NULL'}) ORDER BY branch_id, name`).all(...branches)) {
      const label = `${name(f.branch_id)} · ${f.name} (${f.manufacturer || 'Hersteller?'} ${f.model || ''})`.trim();
      if (!f.fryer_type) add('Geräte', label, 'Typ festlegen: Druckfritteuse (Henny Penny) oder offene Fritteuse (Frymaster/GGM)', 'high');
      if (!f.model_verified) add('Geräte', label, 'Typenschild fotografieren: genaues Modell bestätigen', 'normal');
      const g = deviceGuide(db, f);
      if (!g.approved) add('Geräte', label, f.fryer_type === 'pressure' ? 'Henny-Penny-Herstellerhandbuch und Original-Fotos/Videos für Druckfritteuse (sicherheitskritisch)' : 'Herstellerhandbuch und Original-Fotos/Videos', f.fryer_type === 'pressure' ? 'high' : 'normal');
    }
    for (const d of db.prepare(`SELECT * FROM devices WHERE active = 1 AND kind <> 'fryer' AND branch_id IN (${branches.map(() => '?').join(',') || 'NULL'}) ORDER BY branch_id, name`).all(...branches)) {
      add('Geräte', `${name(d.branch_id)} · ${d.name}`, `Herstellerunterlagen${d.kind === 'hood' ? ' und Reinigungsanleitung (Abzugshaube/Fettfilter)' : ''}`, 'normal');
    }
    for (const s of db.prepare('SELECT * FROM sops ORDER BY category, code').all()) {
      const appr = approvedSop(db, s.id);
      const latest = db.prepare('SELECT * FROM sop_versions WHERE sop_id = ? ORDER BY version_no DESC LIMIT 1').get(s.id);
      const c = j((appr?.version || latest)?.content, {});
      const title = `${c.de?.title || s.code} (${s.code})`;
      if (!appr) add('Anleitungen', title, 'Fachliche Prüfung und Freigabe durch den Betreiber');
      else if (s.safety_review === 'pending') add('Anleitungen', title, 'Fachliche/Hersteller-Prüfung bestätigen', 'high');
      const steps = (c.de?.steps || []).filter((x) => x.icon !== 'book');
      const noPhoto = steps.filter((x) => !x.media_id).length;
      if (noPhoto) add('Fotos', title, `Original-Fotos für ${noPhoto} von ${steps.length} Schritten (ohne Personen)`);
      if (steps.length && !steps.some((x) => x.video_id)) add('Videos', title, 'Kurzes Original-Video (optional, falls vorhanden)', 'low');
      if (c.ar && !String((appr?.version || latest)?.reviewed_langs || '').split(',').includes('ar')) add('Übersetzung', title, 'Arabische Übersetzung fachlich prüfen lassen', 'low');
    }
    const media = db.prepare("SELECT COUNT(*) n FROM media WHERE purpose = 'sop' AND purged_at IS NULL AND lib_status = 'draft'").get().n;
    if (media) add('Medien', `${media} hochgeladene Fotos/Videos`, 'In der Medienverwaltung prüfen und freigeben', 'normal');
    const rank = { high: 0, normal: 1, low: 2 };
    return out.sort((x, y) => rank[x.severity] - rank[y.severity]);
  });
}
