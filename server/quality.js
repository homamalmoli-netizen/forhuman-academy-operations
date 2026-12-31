import {photoConfig,approvedPhotos} from './photo-controls.js';
// Interne Filialinspektion, Schädlings-Kontrollstellen, Warensperre (HACCP), Produktqualität, Leitungskontrolle (Issue #20).
// Wiederverwendung: Mängel aus Inspektion, Schädlingsbefall und Qualitätsabweichungen werden zu Störungen (problems)
// mit Frist, Verantwortlichem und Nachkontrolle; entsorgte gesperrte Ware wird automatisch als Warenverlust erfasst.
// Keine erfundenen Grenzwerte: Produktqualität nur gegen freigegebene Sollvorgaben; Temperaturen ohne freigegebenen Wert
// werden nur dokumentiert.
import { audit, tx } from './db.js';
import { berlinDate, addDays } from './app.js';
import { berlinToUtc } from './controls.js';
import { workDay } from './daily.js';
import { event as problemEvent } from './incidents.js';
import { priceAt } from './waste.js';

export const AREAS = ['hygiene', 'product', 'cleaning', 'service', 'organisation', 'vehicles'];
// Vorgeschlagene Gewichtung laut Betreiber-Auftrag (Issue #20); je Filiale änderbar, nicht zutreffende Bereiche werden normalisiert
export const DEFAULT_WEIGHTS = { hygiene: 25, product: 25, cleaning: 20, service: 10, organisation: 10, vehicles: 10 };
const AREA_TO_CAT = { hygiene: 'hygiene', product: 'quality', cleaning: 'cleaning', service: 'other', organisation: 'other', vehicles: 'vehicle' };
// Startliste (Vorschlag, vom Betreiber bearbeitbar) – nur Prüffragen, keine Werte
export const STARTER_ITEMS = [
  ['hygiene', 'Handwaschplätze vollständig ausgestattet', 0], ['hygiene', 'Arbeitskleidung sauber, Haare bedeckt, kein Schmuck', 0],
  ['hygiene', 'Rohgeflügel getrennt und unten gelagert, abgedeckt und beschriftet', 1], ['hygiene', 'Keine Lebensmittel mit Bodenkontakt', 1],
  ['hygiene', 'Kühlung läuft, Kontrollen heute dokumentiert', 1], ['product', 'Produkte entsprechen freigegebenem Sollbild', 0],
  ['product', 'Haltezeiten eingehalten, abgelaufene Ware entsorgt', 1], ['cleaning', 'Reinigungsplan heute erledigt und abgenommen', 0],
  ['cleaning', 'Abzugshaube und Fettfilter sichtbar sauber', 0], ['cleaning', 'Reinigungsmittel nur freigegeben und beschriftet', 1],
  ['service', 'Gastraum und WC sauber', 0], ['service', 'Gäste werden freundlich bedient', 0],
  ['organisation', 'Nachweise (§43, Einweisung) vollständig', 0], ['organisation', 'Fluchtwege frei, Feuerlöscher zugänglich', 1],
  ['vehicles', 'Fahrzeugkontrollen heute vollständig', 0], ['vehicles', 'Thermotaschen sauber', 0],
];
const setting = (db, b, k) => db.prepare('SELECT value FROM branch_settings WHERE branch_id = ? AND key = ?').get(b, k)?.value ?? null;
export function weights(db, branchId) {
  try { const w = JSON.parse(setting(db, branchId, 'inspection_weights') || 'null'); if (w) return { ...DEFAULT_WEIGHTS, ...w }; } catch { /* Standard */ }
  return { ...DEFAULT_WEIGHTS };
}
export function seedInspectionItems(db) {
  if (db.prepare('SELECT COUNT(*) c FROM inspection_items').get().c) return;
  STARTER_ITEMS.forEach(([a, t, c], i) => db.prepare('INSERT INTO inspection_items (area, text, critical, position) VALUES (?,?,?,?)').run(a, t, c, i));
}

/** Punktzahl 0–100: je Bereich Anteil „in Ordnung“, gewichtet; Bereiche ohne Antworten (nur „entfällt“) werden herausgerechnet. */
export function scoreInspection(answers, w) {
  const areas = {};
  for (const a of answers) {
    if (a.result === 'na') continue;
    areas[a.area] ||= { ok: 0, total: 0 };
    areas[a.area].total++; if (a.result === 'ok') areas[a.area].ok++;
  }
  const used = Object.keys(areas);
  const wsum = used.reduce((s, k) => s + (w[k] || 0), 0);
  const area_scores = Object.fromEntries(used.map((k) => [k, Math.round((areas[k].ok / areas[k].total) * 1000) / 10]));
  const score = wsum ? Math.round(used.reduce((s, k) => s + (areas[k].ok / areas[k].total) * (w[k] || 0), 0) / wsum * 1000) / 10 : null;
  return { score, area_scores, critical_fails: answers.filter((a) => a.result === 'fail' && a.critical).length };
}

export function registerQuality({ route, db, needUser, needBranch, HttpError, bad, notFound, forbidden, can, branchIdsFor, mediaInBranch, notify, needAdmin, uploadDir }) {
  const str = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);
  const mkProblem = (branchId, u, desc, cat, prio, media, extra = {}) => {
    const id = Number(db.prepare('INSERT INTO problems (branch_id, description, media_id, reported_by, category, priority, source, inspection_id, assigned_to, due_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(branchId, desc.slice(0, 1000), media ?? null, u.id, cat, prio, 'employee', extra.inspection_id ?? null, extra.assigned_to ?? null, extra.due_at ?? null).lastInsertRowid);
    problemEvent(db, id, u.id, 'reported', extra.note ?? null);
    if (prio === 'critical') notify(db, branchId, 'critical', `Kritisch: ${desc.slice(0, 80)}`, `remind:prob-critical:${id}`, null, 'manager');
    return id;
  };

  // ---------------- Interne Inspektion ----------------
  route('GET', '/api/inspection/items', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin', 'shift_lead');
    return { items: db.prepare('SELECT * FROM inspection_items WHERE active = 1 ORDER BY area, position').all(), weights: weights(db, branchId) };
  });
  route('POST', '/api/inspection/items', (ctx) => {
    const a = needAdmin(ctx);
    const area = ctx.body.area; if (!AREAS.includes(area)) throw bad('area');
    const text = str(ctx.body.text, 200); if (!text) throw bad('text');
    const id = Number(db.prepare('INSERT INTO inspection_items (area, text, critical, position) VALUES (?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM inspection_items))').run(area, text, ctx.body.critical ? 1 : 0).lastInsertRowid);
    audit(db, { actor: a.id, action: 'inspection_item', entity: 'inspection_item', id });
    return { id };
  });
  route('PUT', '/api/inspection/items/:id', (ctx) => {
    needAdmin(ctx);
    const it = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(Number(ctx.params.id)); if (!it) throw notFound();
    db.prepare('UPDATE inspection_items SET text = ?, critical = ?, active = ? WHERE id = ?').run(str(ctx.body.text, 200) || it.text, ctx.body.critical !== undefined ? (ctx.body.critical ? 1 : 0) : it.critical, ctx.body.active !== undefined ? (ctx.body.active ? 1 : 0) : it.active, it.id);
    return { ok: true };
  });
  route('PUT', '/api/inspection/weights', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const w = ctx.body.weights || {};
    const clean = Object.fromEntries(AREAS.map((k) => [k, w[k] === undefined ? DEFAULT_WEIGHTS[k] : Number(w[k])]));
    if (Object.values(clean).some((v) => !(Number.isFinite(v) && v >= 0 && v <= 100))) throw bad('weights', '0–100 je Bereich');
    if (!Object.values(clean).some((v) => v > 0)) throw bad('weights', 'Mindestens ein Bereich > 0');
    db.prepare('INSERT INTO branch_settings (branch_id, key, value) VALUES (?,?,?) ON CONFLICT (branch_id, key) DO UPDATE SET value = excluded.value').run(branchId, 'inspection_weights', JSON.stringify(clean));
    audit(db, { actor: u.id, branch: branchId, action: 'inspection_weights', entity: 'branch', id: branchId, payload: clean });
    return { ok: true, weights: clean };
  });

  route('POST', '/api/inspections', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    let follow = null;
    if (ctx.body.followup_of) { follow = db.prepare("SELECT * FROM inspections WHERE id = ? AND branch_id = ? AND status = 'done'").get(Number(ctx.body.followup_of), branchId); if (!follow) throw bad('followup_of'); }
    const id = Number(db.prepare('INSERT INTO inspections (branch_id, inspector, followup_of) VALUES (?,?,?)').run(branchId, u.id, follow?.id ?? null).lastInsertRowid);
    return { id };
  });

  const loadInsp = (ctx, id, ...roles) => { const i = db.prepare('SELECT * FROM inspections WHERE id = ?').get(Number(id)); if (!i) throw notFound(); needBranch(ctx, i.branch_id, ...roles); return i; };
  route('GET', '/api/inspections/:id', (ctx) => {
    needUser(ctx);
    const i = loadInsp(ctx, ctx.params.id, 'manager', 'admin', 'shift_lead');
    const items = db.prepare('SELECT * FROM inspection_items WHERE active = 1 OR id IN (SELECT item_id FROM inspection_answers WHERE inspection_id = ?) ORDER BY area, position').all(i.id);
    const ans = Object.fromEntries(db.prepare('SELECT * FROM inspection_answers WHERE inspection_id = ?').all(i.id).map((a) => [a.item_id, a]));
    // Nachkontrolle: nur die Punkte, die in der ursprünglichen Inspektion nicht in Ordnung waren
    const only = i.followup_of ? new Set(db.prepare("SELECT item_id FROM inspection_answers WHERE inspection_id = ? AND result = 'fail'").all(i.followup_of).map((r) => r.item_id)) : null;
    return { ...i, area_scores: i.area_scores ? JSON.parse(i.area_scores) : null, weights: weights(db, i.branch_id),
      items: items.filter((it) => !only || only.has(it.id)).map((it) => ({ ...it, critical: !!it.critical, answer: ans[it.id] || null })) };
  });
  route('PUT', '/api/inspections/:id/answers', (ctx) => {
    needUser(ctx);
    const i = loadInsp(ctx, ctx.params.id, 'manager', 'admin');
    if (i.status !== 'draft') throw new HttpError(409, 'done', 'Inspektion ist abgeschlossen');
    const list = Array.isArray(ctx.body.answers) ? ctx.body.answers : [];
    tx(db, () => {
      for (const a of list) {
        if (!['ok', 'fail', 'na'].includes(a.result)) throw bad('result');
        const it = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(Number(a.item_id)); if (!it) throw bad('item_id');
        const media = a.media_id != null ? mediaInBranch(a.media_id, i.branch_id) : null;
        if (a.result === 'fail' && !str(a.note, 300)) throw bad('note', `Mangel beschreiben: ${it.text}`);
        db.prepare('INSERT INTO inspection_answers (inspection_id, item_id, result, note, media_id) VALUES (?,?,?,?,?) ON CONFLICT (inspection_id, item_id) DO UPDATE SET result = excluded.result, note = excluded.note, media_id = COALESCE(excluded.media_id, media_id)')
          .run(i.id, it.id, a.result, str(a.note, 300), media);
      }
    });
    return { ok: true };
  });
  // Abschluss: Punktzahl, kritische Mängel unabhängig vom Score → Störung (kritisch) und Eskalation an den Betreiber; jeder Mangel → Nacharbeit mit Frist
  route('POST', '/api/inspections/:id/finish', (ctx) => {
    const u = needUser(ctx);
    const i = loadInsp(ctx, ctx.params.id, 'manager', 'admin');
    if (i.status !== 'draft') throw new HttpError(409, 'done');
    const answers = db.prepare('SELECT a.*, it.area, it.critical, it.text FROM inspection_answers a JOIN inspection_items it ON it.id = a.item_id WHERE a.inspection_id = ?').all(i.id);
    const expected = i.followup_of ? db.prepare("SELECT COUNT(*) c FROM inspection_answers WHERE inspection_id = ? AND result = 'fail'").get(i.followup_of).c : db.prepare('SELECT COUNT(*) c FROM inspection_items WHERE active = 1').get().c;
    if (answers.length < expected) throw bad('incomplete', `Noch ${expected - answers.length} Punkte offen`);
    const due = ctx.body.due_date ? String(ctx.body.due_date) : addDays(berlinDate(), 3);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw bad('due_date');
    const who = ctx.body.assigned_to ? Number(ctx.body.assigned_to) : null;
    if (who && !db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND branch_id = ?').get(who, i.branch_id)) throw bad('assigned_to');
    const r = scoreInspection(answers, weights(db, i.branch_id));
    return tx(db, () => {
      db.prepare("UPDATE inspections SET status = 'done', score = ?, critical_fails = ?, area_scores = ?, finished_at = ? WHERE id = ?").run(r.score, r.critical_fails, JSON.stringify(r.area_scores), new Date().toISOString(), i.id);
      for (const a of answers.filter((x) => x.result === 'fail')) {
        const pid = mkProblem(i.branch_id, u, `Inspektion: ${a.text} – ${a.note}`, AREA_TO_CAT[a.area], a.critical ? 'critical' : 'high', a.media_id,
          { inspection_id: i.id, assigned_to: who, due_at: berlinToUtc(due, '23:59').toISOString() });
        db.prepare('UPDATE inspection_answers SET problem_id = ? WHERE inspection_id = ? AND item_id = ?').run(pid, i.id, a.item_id);
      }
      if (r.critical_fails) for (const ad of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all())
        notify(db, i.branch_id, 'critical', `Inspektion: ${r.critical_fails} kritische(r) Mangel/Mängel (Score ${r.score ?? '–'})`, `remind:insp:${i.id}:${ad.id}`, ad.id, 'admin');
      audit(db, { actor: u.id, branch: i.branch_id, action: 'inspection_done', entity: 'inspection', id: i.id, payload: r });
      return r;
    });
  });
  route('GET', '/api/inspections', (ctx) => {
    const u = needUser(ctx);
    const ids = ctx.query.get('branch') ? [needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin')] : branchIdsFor(db, u).filter((b) => can(u, b, 'manager', 'admin'));
    if (!ids.length) throw forbidden();
    return db.prepare(`SELECT i.id, i.branch_id, b.name branch, i.status, i.score, i.critical_fails, i.followup_of, i.started_at, i.finished_at, u.display_name inspector,
        (SELECT COUNT(*) FROM problems p WHERE p.inspection_id = i.id AND p.verified_at IS NULL) open_items
      FROM inspections i JOIN branches b ON b.id = i.branch_id JOIN users u ON u.id = i.inspector WHERE i.branch_id IN (SELECT value FROM json_each(?)) ORDER BY i.id DESC LIMIT 100`).all(JSON.stringify(ids));
  });

  // ---------------- Schädlings-Kontrollstellen ----------------
  route('GET', '/api/pest/points', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    return db.prepare(`SELECT p.*, (SELECT result FROM pest_point_checks c WHERE c.point_id = p.id ORDER BY c.id DESC LIMIT 1) last_result,
      (SELECT created_at FROM pest_point_checks c WHERE c.point_id = p.id ORDER BY c.id DESC LIMIT 1) last_at FROM pest_points p WHERE p.branch_id = ? AND p.active = 1 ORDER BY p.code`).all(branchId);
  });
  route('POST', '/api/pest/points', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const code = str(ctx.body.code, 20), loc = str(ctx.body.location, 120);
    if (!code || !loc) throw bad('code', 'Nummer und Ort angeben');
    if (!['bait', 'trap', 'monitor', 'uv', 'other'].includes(ctx.body.kind)) throw bad('kind');
    if (db.prepare('SELECT 1 FROM pest_points WHERE branch_id = ? AND code = ?').get(branchId, code)) throw bad('code', 'Nummer schon vergeben');
    const id = Number(db.prepare('INSERT INTO pest_points (branch_id, code, location, kind) VALUES (?,?,?,?)').run(branchId, code, loc, ctx.body.kind).lastInsertRowid);
    audit(db, { actor: u.id, branch: branchId, action: 'pest_point', entity: 'pest_point', id });
    return { id };
  });
  route('POST', '/api/pest/points/:id/check', (ctx) => {
    const u = needUser(ctx);
    const p = db.prepare('SELECT * FROM pest_points WHERE id = ? AND active = 1').get(Number(ctx.params.id)); if (!p) throw notFound();
    const branchId = needBranch(ctx, p.branch_id);
    const res = ctx.body.result; if (!['ok', 'activity', 'damaged', 'missing'].includes(res)) throw bad('result');
    const cfg=photoConfig(db,branchId);
    const run=cfg.enabled?db.prepare('SELECT * FROM photo_control_runs WHERE pest_point_id=? AND work_date=?').get(p.id,workDay()):null;
    const strict=run?.owner_id===u.id?approvedPhotos(db,run,uploadDir):null;
    // Never block a hazard report; a normal check requires the approved photo evidence.
    if(cfg.enabled&&res==='ok'&&!strict)throw new HttpError(409,'photo_control_required','Kontrollstation vollständig fotografieren und freigeben lassen');
    // Freigabefoto nur für die Normalkontrolle; eine Meldung zeigt immer das dazu neu aufgenommene Foto.
    const media = res === 'ok' && strict ? strict.at(-1).media_id : ctx.body.media_id != null ? mediaInBranch(ctx.body.media_id, branchId) : null;
    if (res !== 'ok' && !media) throw bad('photo', 'Foto ist Pflicht, wenn etwas nicht in Ordnung ist');
    return tx(db, () => {
      if(res==='ok'&&strict&&db.prepare("SELECT 1 FROM pest_point_checks WHERE point_id=? AND media_id=? AND result='ok'").get(p.id,media))throw new HttpError(409,'photo_used','Kontrolle bereits gespeichert');
      let pid = null;
      if (res !== 'ok') pid = mkProblem(branchId, u, `Kontrollstelle ${p.code} (${p.location}): ${{ activity: 'Befall/Spuren', damaged: 'beschädigt', missing: 'fehlt' }[res]}${ctx.body.note ? ' – ' + String(ctx.body.note).slice(0, 200) : ''}`, 'pest', res === 'activity' ? 'critical' : 'high', media);
      const id = Number(db.prepare('INSERT INTO pest_point_checks (point_id, branch_id, result, media_id, note, problem_id, created_by) VALUES (?,?,?,?,?,?,?)').run(p.id, branchId, res, media, str(ctx.body.note, 300), pid, u.id).lastInsertRowid);
      return { id, problem_id: pid };
    });
  });
  route('POST', '/api/pest/actions', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    if (!['measure', 'provider_visit'].includes(ctx.body.kind)) throw bad('kind');
    const desc = str(ctx.body.description, 500); if (!desc) throw bad('description');
    if (ctx.body.kind === 'provider_visit' && !str(ctx.body.provider, 120)) throw bad('provider', 'Fachfirma angeben');
    const done = ctx.body.done_on || berlinDate(); if (!/^\d{4}-\d{2}-\d{2}$/.test(done)) throw bad('done_on');
    const media = ctx.body.media_id != null ? mediaInBranch(ctx.body.media_id, branchId) : null;
    const id = Number(db.prepare('INSERT INTO pest_actions (branch_id, kind, description, provider, media_id, done_on, created_by) VALUES (?,?,?,?,?,?,?)').run(branchId, ctx.body.kind, desc, str(ctx.body.provider, 120), media, done, u.id).lastInsertRowid);
    return { id };
  });
  route('GET', '/api/pest/log', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin', 'shift_lead');
    return {
      checks: db.prepare('SELECT c.*, p.code, p.location, u.display_name by_name FROM pest_point_checks c JOIN pest_points p ON p.id = c.point_id JOIN users u ON u.id = c.created_by WHERE c.branch_id = ? ORDER BY c.id DESC LIMIT 100').all(branchId),
      actions: db.prepare('SELECT a.*, u.display_name by_name FROM pest_actions a JOIN users u ON u.id = a.created_by WHERE a.branch_id = ? ORDER BY a.done_on DESC, a.id DESC LIMIT 100').all(branchId),
    };
  });

  // ---------------- Warensperre (HACCP): sperren → Korrektur → freigeben oder entsorgen ----------------
  route('POST', '/api/holds', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch);
    let item = null;
    if (b.item_id) { item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(b.item_id)); if (!item) throw bad('item_id'); }
    const name = item ? item.name : str(b.item_name, 80); if (!name) throw bad('item');
    const reason = str(b.reason, 300); if (!reason) throw bad('reason', 'Grund der Sperre angeben');
    const source = ['temperature', 'goods', 'inspection', 'quality', 'manual'].includes(b.source) ? b.source : 'manual';
    const qty = b.qty === '' || b.qty == null ? null : Number(String(b.qty).replace(',', '.'));
    if (qty != null && !(qty > 0)) throw bad('qty');
    const media = b.media_id != null ? mediaInBranch(b.media_id, branchId) : null;
    let occ = null;
    if (b.occurrence_id) { occ = db.prepare('SELECT id FROM task_occurrences WHERE id = ? AND branch_id = ?').get(Number(b.occurrence_id), branchId); if (!occ) throw bad('occurrence_id'); }
    const id = Number(db.prepare('INSERT INTO holds (branch_id, item_id, item_name, qty, unit, reason, source, occurrence_id, media_id, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(branchId, item?.id ?? null, name, qty, item ? item.unit : str(b.unit, 20), reason, source, occ?.id ?? null, media, u.id).lastInsertRowid);
    notify(db, branchId, 'critical', `Ware gesperrt: ${name} – ${reason}`, `remind:hold:${id}`, null, 'manager');
    audit(db, { actor: u.id, branch: branchId, action: 'hold', entity: 'hold', id, payload: { name, reason, source } });
    return { id };
  });
  route('GET', '/api/holds', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const all = ctx.query.get('all') === '1';
    return db.prepare(`SELECT h.*, u.display_name by_name, d.display_name decided_name FROM holds h JOIN users u ON u.id = h.created_by LEFT JOIN users d ON d.id = h.decided_by
      WHERE h.branch_id = ? ${all ? '' : "AND h.status = 'blocked'"} ORDER BY h.id DESC LIMIT 200`).all(branchId);
  });
  route('POST', '/api/holds/:id/decide', (ctx) => {
    const u = needUser(ctx);
    const h = db.prepare('SELECT * FROM holds WHERE id = ?').get(Number(ctx.params.id)); if (!h) throw notFound();
    const branchId = needBranch(ctx, h.branch_id, 'manager', 'admin');
    if (h.status !== 'blocked') throw new HttpError(409, 'decided');
    const decision = ctx.body.decision; if (!['released', 'disposed'].includes(decision)) throw bad('decision');
    const corr = str(ctx.body.correction, 500); if (!corr || corr.length < 3) throw bad('correction', 'Korrektur / Begründung angeben');
    if (h.created_by === u.id && decision === 'released' && !can(u, branchId, 'admin')) throw new HttpError(403, 'self', 'Eigene Sperre nicht selbst freigeben');
    return tx(db, () => {
      let wasteId = null;
      if (decision === 'disposed' && h.qty) {
        const price = h.item_id ? priceAt(db, branchId, h.item_id, berlinDate()) : null;
        const reason = h.source === 'temperature' ? 'cooling_failure' : h.source === 'quality' ? 'quality' : 'spoiled';
        wasteId = Number(db.prepare('INSERT INTO waste_entries (branch_id, item_id, item_name, qty, unit, reason, media_id, note, price_cents, value_cents, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run(branchId, h.item_id, h.item_name, h.qty, h.unit || 'Stück', reason, h.media_id, `Aus Warensperre #${h.id}: ${corr}`.slice(0, 300), price, price == null ? null : Math.round(price * h.qty), u.id).lastInsertRowid);
      }
      db.prepare('UPDATE holds SET status = ?, correction = ?, decided_by = ?, decided_at = ?, waste_id = ? WHERE id = ?').run(decision, corr, u.id, new Date().toISOString(), wasteId, h.id);
      audit(db, { actor: u.id, branch: branchId, action: 'hold_' + decision, entity: 'hold', id: h.id, payload: { correction: corr } });
      return { ok: true, waste_id: wasteId };
    });
  });

  // HACCP-Übersicht: Messwerte mit freigegebenen Grenzen, Abweichungen, gesperrte Ware, verpasste Kontrollen (7 Tage)
  route('GET', '/api/haccp/overview', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin', 'shift_lead');
    const from = addDays(berlinDate(), -6);
    const measures = db.prepare(`SELECT o.id, o.work_date, o.measured_value, o.completed_at, t.title, t.measure_unit, t.limit_min, t.limit_max, t.limit_source, u.display_name by_name
      FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id LEFT JOIN users u ON u.id = o.completed_by
      WHERE o.branch_id = ? AND o.work_date >= ? AND o.measured_value IS NOT NULL ORDER BY o.completed_at DESC`).all(branchId, from)
      .map((m) => { const out = (m.limit_min != null && m.measured_value < m.limit_min) || (m.limit_max != null && m.measured_value > m.limit_max);
        return { ...m, title: (() => { try { return JSON.parse(m.title).de; } catch { return m.title; } })(), has_limit: m.limit_min != null || m.limit_max != null, deviation: out }; });
    const temps = db.prepare("SELECT r.id, r.due_date, r.temperature, r.temp_alarm, l.name list FROM control_runs r JOIN control_lists l ON l.id = r.list_id WHERE r.branch_id = ? AND r.due_date >= ? AND r.temperature IS NOT NULL ORDER BY r.completed_at DESC").all(branchId, from);
    return { from, measures, temperatures: temps, deviations: measures.filter((m) => m.deviation).length + temps.filter((t) => t.temp_alarm).length,
      holds: db.prepare("SELECT * FROM holds WHERE branch_id = ? AND status = 'blocked' ORDER BY id DESC").all(branchId),
      controls_missed: db.prepare("SELECT COUNT(*) c FROM control_runs WHERE branch_id = ? AND due_date >= ? AND status != 'done' AND due_at < ?").get(branchId, from, new Date().toISOString()).c };
  });

  // ---------------- Produktqualität ----------------
  route('GET', '/api/quality/standards', (ctx) => {
    const u = needUser(ctx);
    return db.prepare(`SELECT * FROM product_standards ${u.is_admin ? '' : "WHERE status = 'approved'"} ORDER BY category, name`).all();
  });
  route('POST', '/api/quality/standards', (ctx) => {
    const a = needAdmin(ctx);
    const name = str(ctx.body.name, 80); if (!name) throw bad('name');
    if (!['chicken', 'fries', 'burger', 'wrap', 'sauce', 'drink', 'packaging', 'other'].includes(ctx.body.category)) throw bad('category');
    const id = Number(db.prepare('INSERT INTO product_standards (name, category, portion, criteria, source) VALUES (?,?,?,?,?)').run(name, ctx.body.category, str(ctx.body.portion, 200), str(ctx.body.criteria, 1000), str(ctx.body.source, 300)).lastInsertRowid);
    audit(db, { actor: a.id, action: 'quality_standard', entity: 'product_standard', id });
    return { id };
  });
  route('PUT', '/api/quality/standards/:id', (ctx) => {
    const a = needAdmin(ctx);
    const s = db.prepare('SELECT * FROM product_standards WHERE id = ?').get(Number(ctx.params.id)); if (!s) throw notFound();
    let img = s.image_media_id;
    if (ctx.body.image_media_id !== undefined) {
      img = ctx.body.image_media_id ? Number(ctx.body.image_media_id) : null;
      if (img && !db.prepare("SELECT 1 FROM media WHERE id = ? AND purpose = 'sop'").get(img)) throw bad('media', 'Sollbild als Anleitungsfoto hochladen');
    }
    // Jede Änderung setzt auf Entwurf zurück – erneute Freigabe nötig
    db.prepare("UPDATE product_standards SET name = ?, portion = ?, criteria = ?, source = ?, image_media_id = ?, status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = ?")
      .run(str(ctx.body.name, 80) || s.name, ctx.body.portion !== undefined ? str(ctx.body.portion, 200) : s.portion, ctx.body.criteria !== undefined ? str(ctx.body.criteria, 1000) : s.criteria, ctx.body.source !== undefined ? str(ctx.body.source, 300) : s.source, img, s.id);
    audit(db, { actor: a.id, action: 'quality_standard_edit', entity: 'product_standard', id: s.id });
    return { ok: true };
  });
  route('POST', '/api/quality/standards/:id/approve', (ctx) => {
    const a = needAdmin(ctx);
    const s = db.prepare('SELECT * FROM product_standards WHERE id = ?').get(Number(ctx.params.id)); if (!s) throw notFound();
    if (!s.image_media_id || !s.criteria) throw bad('incomplete', 'Freigabe nur mit Sollbild und Kriterien');
    db.prepare("UPDATE product_standards SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?").run(a.id, new Date().toISOString(), s.id);
    return { ok: true };
  });
  route('POST', '/api/quality/checks', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const s = db.prepare("SELECT * FROM product_standards WHERE id = ? AND status = 'approved'").get(Number(ctx.body.standard_id));
    if (!s) throw new HttpError(409, 'no_standard', 'Nur gegen freigegebene Sollvorgaben prüfen');
    const res = ctx.body.result; if (!['ok', 'deviation'].includes(res)) throw bad('result');
    const media = ctx.body.media_id != null ? mediaInBranch(ctx.body.media_id, branchId) : null;
    if (!media) throw bad('photo', 'Foto vom Produkt ist Pflicht');
    const dev = str(ctx.body.deviation, 300), corr = str(ctx.body.correction, 300);
    if (res === 'deviation' && (!dev || !corr)) throw bad('deviation', 'Abweichung und Korrektur beschreiben');
    return tx(db, () => {
      const pid = res === 'deviation' ? mkProblem(branchId, u, `Produktqualität ${s.name}: ${dev} – Korrektur: ${corr}`, 'quality', 'normal', media) : null;
      const id = Number(db.prepare('INSERT INTO quality_checks (branch_id, standard_id, result, deviation, correction, media_id, problem_id, created_by) VALUES (?,?,?,?,?,?,?,?)').run(branchId, s.id, res, dev, corr, media, pid, u.id).lastInsertRowid);
      return { id, problem_id: pid };
    });
  });
  route('GET', '/api/quality/checks', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin', 'shift_lead');
    return db.prepare('SELECT c.*, s.name standard, u.display_name by_name FROM quality_checks c JOIN product_standards s ON s.id = c.standard_id JOIN users u ON u.id = c.created_by WHERE c.branch_id = ? ORDER BY c.id DESC LIMIT 100').all(branchId);
  });
}

/** Leitungskontrolle: Schicht mit Sollzeit ohne Freigabe der Leitung 60 Minuten nach Soll → Eskalation an den Betreiber. */
export function escalateLeaderControl(db, branchId, now = new Date(), notify) {
  const today = berlinDate(now);
  for (const date of [addDays(today, -1), today]) for (const sh of ['open', 'run', 'close']) {
    const t = setting(db, branchId, 'due_' + sh);
    if (!t || !/^\d{2}:\d{2}$/.test(t)) continue;
    const due = berlinToUtc(t < '06:00' ? addDays(date, 1) : date, t);
    if (now.getTime() < due.getTime() + 60 * 60e3) continue;
    if (!db.prepare('SELECT 1 FROM task_occurrences WHERE branch_id = ? AND work_date = ? AND shift = ? LIMIT 1').get(branchId, date, sh)) continue;
    if (db.prepare('SELECT 1 FROM shift_approvals WHERE branch_id = ? AND work_date = ? AND shift = ?').get(branchId, date, sh)) continue;
    for (const a of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all())
      notify?.(db, branchId, 'leader', `Leitungskontrolle fehlt: Schicht ${({ open: 'Öffnung', run: 'Betrieb', close: 'Schließung' })[sh]} am ${date} nicht freigegeben`, `remind:leader:${branchId}:${date}:${sh}:${a.id}`, a.id, 'admin');
  }
}
