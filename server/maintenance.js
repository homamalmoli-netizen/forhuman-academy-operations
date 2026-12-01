// Wartungsmanager (Issue #20, Abschnitt 2): Geräte je Filiale mit Seriennummer, Defektmeldung mit Foto,
// Sicherheitssperre, Wartungstermin, Dienstleister, Reparaturkosten und Historie; Prüfpläne je Gerät.
// Keine erfundenen Geräte- oder Wartungsvorgaben: Prüfpläne legt die Leitung an. Für Abzugshauben schlägt die App
// die Prüfungen aus BGN ASI 2.15 vor (Quelle mitgespeichert); Arbeiten an Abluftleitungen nur durch Fachpersonal.
import { audit, tx } from './db.js';
import { berlinDate } from './app.js';

export const KINDS = ['fryer', 'cooling', 'freezer', 'hood', 'ventilation', 'oven', 'grill', 'dishwasher', 'ice', 'coffee', 'other'];
const ASI = 'BGN ASI 2.15 – https://vorschriften.bgn-branchenwissen.de/daten/asi/A2_15/3.htm';
export const HOOD_PLANS = [
  { title: 'Lüftungsdecke / Haube prüfen und bedarfsgerecht reinigen', interval_months: 1, specialist: 0, source: ASI },
  { title: 'Abluftleitungen und Ventilatoren prüfen, bedarfsgerecht reinigen (Fachpersonal)', interval_months: 6, specialist: 1, source: ASI },
];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const addMonths = (d, m) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCMonth(x.getUTCMonth() + m); return x.toISOString().slice(0, 10); };
export const planDue = (p) => (p.last_done_on ? addMonths(p.last_done_on, p.interval_months) : null);

/** Scheduler: fällige Prüfpläne und Wartungstermine an die Leitung (einmal je Fälligkeit). */
export function remindMaintenance(db, branchId, notify, today = berlinDate()) {
  for (const p of db.prepare('SELECT p.*, d.name device FROM device_plans p JOIN devices d ON d.id = p.device_id WHERE d.branch_id = ? AND d.active = 1 AND p.active = 1').all(branchId)) {
    const due = planDue(p);
    if (!due || due <= today) notify?.(db, branchId, 'maintenance', `Prüfung fällig: ${p.device} – ${p.title}`, `remind:plan:${p.id}:${due || 'nie'}`, null, 'manager');
  }
  for (const d of db.prepare('SELECT * FROM devices WHERE branch_id = ? AND active = 1 AND next_service_on IS NOT NULL AND next_service_on <= ?').all(branchId, today))
    notify?.(db, branchId, 'maintenance', `Wartungstermin: ${d.name} (${d.next_service_on})`, `remind:service:${d.id}:${d.next_service_on}`, null, 'manager');
}

export function registerMaintenance({ route, db, needUser, needBranch, HttpError, bad, notFound, can, mediaInBranch, notify }) {
  const dev = (id) => { const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(id)); if (!d) throw notFound(); return d; };
  const str = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);

  route('GET', '/api/devices', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const lead = can(u, branchId, 'manager', 'admin', 'shift_lead');
    const today = berlinDate();
    return db.prepare('SELECT * FROM devices WHERE branch_id = ? AND active = 1 ORDER BY blocked DESC, name').all(branchId).map((d) => ({
      id: d.id, name: d.name, kind: d.kind, location: d.location, blocked: !!d.blocked, blocked_reason: d.blocked_reason,
      ...(lead ? { manufacturer: d.manufacturer, model: d.model, serial: d.serial, provider: d.provider, next_service_on: d.next_service_on,
        plans: db.prepare('SELECT * FROM device_plans WHERE device_id = ? AND active = 1').all(d.id).map((p) => ({ ...p, specialist: !!p.specialist, due_on: planDue(p), overdue: !planDue(p) || planDue(p) <= today })) } : {}),
    }));
  });

  route('GET', '/api/devices/:id', (ctx) => {
    needUser(ctx);
    const d = dev(ctx.params.id);
    needBranch(ctx, d.branch_id, 'manager', 'admin', 'shift_lead');
    const events = db.prepare('SELECT e.*, u.display_name by_name FROM maintenance_events e JOIN users u ON u.id = e.created_by WHERE e.device_id = ? ORDER BY e.id DESC').all(d.id);
    return { ...d, blocked: !!d.blocked, events, plans: db.prepare('SELECT * FROM device_plans WHERE device_id = ?').all(d.id).map((p) => ({ ...p, due_on: planDue(p) })),
      cost_cents: events.reduce((s, e) => s + (e.cost_cents || 0), 0) };
  });

  route('POST', '/api/devices', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch, 'manager', 'admin');
    const name = str(b.name, 80); if (!name) throw bad('name', 'Bezeichnung angeben');
    if (!KINDS.includes(b.kind)) throw bad('kind');
    const id = Number(db.prepare('INSERT INTO devices (branch_id, name, kind, manufacturer, model, serial, location, provider) VALUES (?,?,?,?,?,?,?,?)')
      .run(branchId, name, b.kind, str(b.manufacturer, 80), str(b.model, 80), str(b.serial, 80), str(b.location, 80), str(b.provider, 120)).lastInsertRowid);
    if (b.kind === 'hood' && b.with_plans !== false) for (const p of HOOD_PLANS)
      db.prepare('INSERT INTO device_plans (device_id, title, interval_months, specialist, source) VALUES (?,?,?,?,?)').run(id, p.title, p.interval_months, p.specialist, p.source);
    audit(db, { actor: u.id, branch: branchId, action: 'device_add', entity: 'device', id });
    return { id };
  });

  route('PUT', '/api/devices/:id', (ctx) => {
    const u = needUser(ctx);
    const d = dev(ctx.params.id);
    const branchId = needBranch(ctx, d.branch_id, 'manager', 'admin');
    const b = ctx.body;
    if (b.kind !== undefined && !KINDS.includes(b.kind)) throw bad('kind');
    if (b.next_service_on && !DATE.test(b.next_service_on)) throw bad('next_service_on');
    const f = (k, n) => (b[k] !== undefined ? str(b[k], n) : d[k]);
    db.prepare('UPDATE devices SET name = ?, kind = ?, manufacturer = ?, model = ?, serial = ?, location = ?, provider = ?, next_service_on = ?, active = ? WHERE id = ?')
      .run(f('name', 80) || d.name, b.kind ?? d.kind, f('manufacturer', 80), f('model', 80), f('serial', 80), f('location', 80), f('provider', 120),
        b.next_service_on !== undefined ? (b.next_service_on || null) : d.next_service_on, b.active !== undefined ? (b.active ? 1 : 0) : d.active, d.id);
    audit(db, { actor: u.id, branch: branchId, action: 'device_edit', entity: 'device', id: d.id, payload: b });
    return { ok: true };
  });

  // Defekt melden (alle Mitarbeiter): Foto Pflicht; Sicherheitsmangel sperrt das Gerät sofort
  route('POST', '/api/devices/:id/defect', (ctx) => {
    const u = needUser(ctx);
    const d = dev(ctx.params.id);
    const branchId = needBranch(ctx, d.branch_id);
    const desc = str(ctx.body.description, 500); if (!desc || desc.length < 3) throw bad('description', 'Kurz beschreiben, was defekt ist');
    const media = mediaInBranch(ctx.body.media_id, branchId); if (!media) throw bad('photo', 'Foto vom Defekt ist Pflicht');
    const safety = !!ctx.body.safety;
    return tx(db, () => {
      const id = Number(db.prepare("INSERT INTO maintenance_events (device_id, branch_id, type, description, safety, media_id, created_by) VALUES (?,?,'defect',?,?,?,?)").run(d.id, branchId, desc, safety ? 1 : 0, media, u.id).lastInsertRowid);
      if (safety) {
        db.prepare('UPDATE devices SET blocked = 1, blocked_reason = ?, blocked_at = ?, blocked_event_id = ? WHERE id = ?').run(desc, new Date().toISOString(), id, d.id);
        if (d.fryer_id) db.prepare('UPDATE fryers SET blocked = 1, blocked_reason = ? WHERE id = ?').run(`Gerät gesperrt: ${desc}`, d.fryer_id);
        notify(db, branchId, 'critical', `Gerät gesperrt: ${d.name} – ${desc}`, `remind:dev-block:${id}`, null, 'manager');
      } else notify(db, branchId, 'maintenance', `Defekt gemeldet: ${d.name} – ${desc}`, `remind:dev-defect:${id}`, null, 'manager');
      audit(db, { actor: u.id, branch: branchId, action: 'device_defect', entity: 'device', id: d.id, payload: { safety } });
      return { id, blocked: safety };
    });
  });

  // Wartung / Reparatur / Prüfung erfassen (Leitung): Dienstleister, Kosten, Datum; optional Prüfplan erledigt
  route('POST', '/api/devices/:id/service', (ctx) => {
    const u = needUser(ctx);
    const d = dev(ctx.params.id);
    const branchId = needBranch(ctx, d.branch_id, 'manager', 'admin', 'shift_lead');
    const b = ctx.body;
    if (!['service', 'repair', 'inspection'].includes(b.type)) throw bad('type');
    const desc = str(b.description, 500); if (!desc) throw bad('description');
    const done = b.done_on || berlinDate(); if (!DATE.test(done) || done > berlinDate()) throw bad('done_on');
    let cost = null;
    if (b.cost !== undefined && b.cost !== '' && b.cost != null) { const e = Number(String(b.cost).replace(',', '.')); if (!(e >= 0) || e > 1e6) throw bad('cost'); cost = Math.round(e * 100); }
    if (cost != null && !can(u, branchId, 'manager', 'admin')) throw bad('cost', 'Kosten trägt die Leitung ein');
    const media = b.media_id != null ? mediaInBranch(b.media_id, branchId) : null;
    let plan = null;
    if (b.plan_id) { plan = db.prepare('SELECT * FROM device_plans WHERE id = ? AND device_id = ?').get(Number(b.plan_id), d.id); if (!plan) throw bad('plan_id'); }
    if (plan?.specialist && !str(b.provider, 120)) throw bad('provider', 'Diese Prüfung macht Fachpersonal – Dienstleister angeben');
    return tx(db, () => {
      const id = Number(db.prepare('INSERT INTO maintenance_events (device_id, branch_id, type, description, media_id, provider, cost_cents, done_on, plan_id, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(d.id, branchId, b.type, desc, media, str(b.provider, 120) || d.provider, cost, done, plan?.id ?? null, u.id).lastInsertRowid);
      if (plan) db.prepare('UPDATE device_plans SET last_done_on = ? WHERE id = ?').run(done, plan.id);
      if (b.next_service_on !== undefined) { if (b.next_service_on && !DATE.test(b.next_service_on)) throw bad('next_service_on'); db.prepare('UPDATE devices SET next_service_on = ? WHERE id = ?').run(b.next_service_on || null, d.id); }
      audit(db, { actor: u.id, branch: branchId, action: 'device_service', entity: 'device', id: d.id, payload: { type: b.type, cost } });
      return { id };
    });
  });

  // Sperre aufheben: nur Leitung, mit Notiz; nicht durch die meldende Person (außer Betreiber)
  route('POST', '/api/devices/:id/unblock', (ctx) => {
    const u = needUser(ctx);
    const d = dev(ctx.params.id);
    const branchId = needBranch(ctx, d.branch_id, 'manager', 'admin');
    if (!d.blocked) throw new HttpError(409, 'not_blocked');
    const note = str(ctx.body.note, 300); if (!note) throw bad('note', 'Wie wurde der Mangel behoben?');
    const rep = d.blocked_event_id ? db.prepare('SELECT created_by FROM maintenance_events WHERE id = ?').get(d.blocked_event_id) : null;
    if (rep && rep.created_by === u.id && !can(u, branchId, 'admin')) throw new HttpError(403, 'self', 'Eigene Meldung nicht selbst freigeben');
    tx(db, () => {
      db.prepare('UPDATE devices SET blocked = 0, blocked_reason = NULL, blocked_at = NULL, blocked_event_id = NULL WHERE id = ?').run(d.id);
      db.prepare("INSERT INTO maintenance_events (device_id, branch_id, type, description, created_by) VALUES (?,?,'unblock',?,?)").run(d.id, branchId, note, u.id);
    });
    audit(db, { actor: u.id, branch: branchId, action: 'device_unblock', entity: 'device', id: d.id, payload: { note } });
    return { ok: true };
  });

  route('POST', '/api/devices/:id/plans', (ctx) => {
    const u = needUser(ctx);
    const d = dev(ctx.params.id);
    const branchId = needBranch(ctx, d.branch_id, 'manager', 'admin');
    const title = str(ctx.body.title, 120); if (!title) throw bad('title');
    const m = Number(ctx.body.interval_months); if (!(Number.isInteger(m) && m >= 1 && m <= 60)) throw bad('interval_months', '1–60 Monate');
    const id = Number(db.prepare('INSERT INTO device_plans (device_id, title, interval_months, specialist, source) VALUES (?,?,?,?,?)').run(d.id, title, m, ctx.body.specialist ? 1 : 0, str(ctx.body.source, 300)).lastInsertRowid);
    audit(db, { actor: u.id, branch: branchId, action: 'device_plan', entity: 'device', id: d.id });
    return { id };
  });
}
