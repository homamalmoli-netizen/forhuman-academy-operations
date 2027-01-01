// Gesellschaften und Franchisenehmer (Hauptauftrag #20, Abschnitt 2).
// Ebene über der Filiale: Betreiber (is_admin) verwaltet alle Gesellschaften zentral;
// ein Gesellschafts-Admin hat Leitungsrechte nur in den Filialen seiner Gesellschaft.
// Trennung zusätzlich in der Datenbank erzwungen (Trigger in db.js): ein Konto – eine Gesellschaft.
import { tx, audit } from './db.js';
import { needsCode } from './accounts.js';

const KINDS = ['own', 'franchise'];

// Wechsel einer Filiale zu einer anderen Gesellschaft: nur ohne Unterlagen, sonst sähe die neue Gesellschaft die der alten.
// Aufgezählt ist, was NICHT als Unterlage zählt (Einrichtung, POS-Kopien, Zugänge, Meldungen). Jede andere Tabelle sperrt, auch künftige.
const BRANCH_SETUP = new Set(['memberships', 'audit_log', 'branch_settings', 'control_lists', 'stations', 'task_templates', 'products', 'fryers', 'devices', 'stock_settings', 'pos_shifts', 'pos_stock', 'notifications']);
const PERSON_SETUP = new Set(['memberships', 'sessions', 'invites', 'company_admins', 'pos_shifts', 'notifications']);
// Was die App für jede Filiale von selbst anlegt, zählt erst, wenn jemand daran gearbeitet hat
const TOUCHED = {
  task_occurrences: "(status <> 'open' OR completed_by IS NOT NULL OR started_by IS NOT NULL OR assignment_mode = 'manual' OR EXISTS (SELECT 1 FROM task_evidence e WHERE e.occurrence_id = task_occurrences.id))",
  control_runs: "(status <> 'open' OR completed_by IS NOT NULL OR assignment_mode = 'manager' OR EXISTS (SELECT 1 FROM control_run_lines l WHERE l.run_id = control_runs.id))",
  daily_reports: 'generated_by IS NOT NULL',
};
const tablesWith = (db, col) => db.prepare("SELECT t.name FROM sqlite_master t WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%' AND EXISTS (SELECT 1 FROM pragma_table_info(t.name) c WHERE c.name = ?) ORDER BY t.name").all(col).map((t) => t.name);
/** Tabellen mit Unterlagen dieser Filiale oder ihrer Mitglieder (auch aus anderen Filialen oder ohne Filialbezug). Leer = Wechsel möglich. */
export function branchRecords(db, branchId) {
  const has = (sql) => !!db.prepare(sql).get(branchId);
  return [...new Set([
    ...tablesWith(db, 'branch_id').filter((t) => !BRANCH_SETUP.has(t) && has(`SELECT 1 FROM "${t}" WHERE branch_id = ? AND ${TOUCHED[t] || '1'} LIMIT 1`)),
    ...tablesWith(db, 'user_id').filter((t) => !PERSON_SETUP.has(t) && has(`SELECT 1 FROM "${t}" WHERE user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?) LIMIT 1`)),
  ])];
}
/** Ein Konto mit Unterlagen aus einer anderen Gesellschaft bekommt hier keinen Zugang: Die neue Leitung sähe sonst alte Nachweise und Prüfungen. */
export function assertNoForeignRecords(db, userId, companyId, HttpError) {
  const both = new Set(tablesWith(db, 'user_id'));
  for (const t of tablesWith(db, 'branch_id')) {
    if (!both.has(t) || PERSON_SETUP.has(t)) continue;
    if (db.prepare(`SELECT 1 FROM "${t}" x JOIN branches b ON b.id = x.branch_id WHERE x.user_id = ? AND b.company_id <> ? LIMIT 1`).get(userId, companyId)) throw new HttpError(409, 'account_other_company', 'Dieses Konto hat Unterlagen (z. B. Nachweise oder Prüfungen) aus einer anderen Gesellschaft. Bitte für die neue Gesellschaft ein neues Konto anlegen.');
  }
}
const mismatch = (e, HttpError) => (String(e.message).includes('company_mismatch')
  ? new HttpError(409, 'company_mismatch', 'Dieses Konto oder diese Filiale gehört bereits zu einer anderen Gesellschaft. Für eine zweite Gesellschaft ein eigenes Konto anlegen.')
  : String(e.message).includes('UNIQUE') ? new HttpError(409, 'duplicate', 'Diesen Namen gibt es schon') : e);

export function registerCompanies({ route, db, needUser, needAdmin, HttpError, bad, notFound }) {
  const company = (id) => { const c = db.prepare('SELECT id, name, kind, active FROM companies WHERE id = ?').get(Number(id)); if (!c) throw notFound(); return c; };
  const name = (v) => { const n = String(v ?? '').trim(); if (n.length < 2 || n.length > 120) throw bad('name', 'Name fehlt (2–120 Zeichen)'); return n; };
  const view = (c, full) => ({
    ...c, active: !!c.active,
    branches: db.prepare('SELECT id, code, name, active FROM branches WHERE company_id = ? ORDER BY name').all(c.id).map((b) => ({ ...b, active: !!b.active })),
    staff: db.prepare('SELECT COUNT(DISTINCT m.user_id) AS n FROM memberships m JOIN branches b ON b.id = m.branch_id JOIN users u ON u.id = m.user_id WHERE b.company_id = ? AND u.active = 1').get(c.id).n,
    ...(full ? { admins: db.prepare('SELECT u.id, u.display_name, u.username FROM company_admins a JOIN users u ON u.id = a.user_id WHERE a.company_id = ? ORDER BY u.display_name').all(c.id) } : {}),
  });

  // Betreiber: alle Gesellschaften. Gesellschafts-Admin: nur die eigene. Alle anderen: nichts.
  route('GET', '/api/companies', (ctx) => {
    const u = needUser(ctx);
    if (u.is_admin) return db.prepare('SELECT id, name, kind, active FROM companies ORDER BY name').all().map((c) => view(c, true));
    return (u.company_ids || []).map((id) => view(company(id), false));
  });

  route('POST', '/api/companies', (ctx) => {
    const u = needAdmin(ctx);
    const kind = ctx.body.kind ?? 'own';
    if (!KINDS.includes(kind)) throw bad('kind');
    try {
      const id = Number(db.prepare('INSERT INTO companies (name, kind) VALUES (?,?)').run(name(ctx.body.name), kind).lastInsertRowid);
      audit(db, { actor: u.id, action: 'company_create', entity: 'company', id, payload: { kind } });
      return view(company(id), true);
    } catch (e) { throw mismatch(e, HttpError); }
  });

  route('PATCH', '/api/companies/:id', (ctx) => {
    const u = needAdmin(ctx);
    const c = company(ctx.params.id), b = ctx.body;
    if (b.kind !== undefined && !KINDS.includes(b.kind)) throw bad('kind');
    if (b.active !== undefined && typeof b.active !== 'boolean') throw bad('active');
    if (b.active === false && db.prepare('SELECT 1 FROM branches WHERE company_id = ? AND active = 1').get(c.id)) throw new HttpError(409, 'company_in_use', 'Gesellschaft hat noch aktive Filialen');
    try {
      db.prepare('UPDATE companies SET name = ?, kind = ?, active = ? WHERE id = ?').run(b.name !== undefined ? name(b.name) : c.name, b.kind ?? c.kind, b.active === undefined ? c.active : (b.active ? 1 : 0), c.id);
    } catch (e) { throw mismatch(e, HttpError); }
    audit(db, { actor: u.id, action: 'company_update', entity: 'company', id: c.id, payload: { kind: b.kind, active: b.active, renamed: b.name !== undefined } });
    return view(company(c.id), true);
  });

  // Filiale einer Gesellschaft zuordnen. Nur möglich, solange kein Konto dadurch in zwei Gesellschaften landen würde.
  route('PUT', '/api/branches/:id/company', (ctx) => {
    const u = needAdmin(ctx);
    const br = db.prepare('SELECT id, company_id FROM branches WHERE id = ?').get(Number(ctx.params.id));
    if (!br) throw notFound();
    const c = company(ctx.body.company_id);
    if (!c.active) throw bad('company', 'Gesellschaft ist deaktiviert');
    if (c.id !== br.company_id) {
      const blocking = db.prepare(`SELECT DISTINCT m.user_id FROM memberships m WHERE m.branch_id = ? AND (
          EXISTS (SELECT 1 FROM memberships o JOIN branches ob ON ob.id = o.branch_id WHERE o.user_id = m.user_id AND o.branch_id <> m.branch_id AND ob.company_id <> ?)
          OR EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = m.user_id AND a.company_id <> ?)) ORDER BY m.user_id`).all(br.id, c.id, c.id).map((r) => r.user_id);
      if (blocking.length) { const e = new HttpError(409, 'company_mismatch', `Wechsel nicht möglich: ${blocking.length} Konto/Konten hätten danach Rollen in zwei Gesellschaften (Konto-Nr. ${blocking.join(', ')}). Erst dort die Rollen entfernen.`); e.blocking = blocking; throw e; }
    }
    try {
      tx(db, () => {
        // Prüfung in derselben Transaktion wie der Wechsel: dazwischen kann keine Unterlage entstehen
        if (c.id !== br.company_id && branchRecords(db, br.id).length) throw new HttpError(409, 'branch_in_use', 'Wechsel nicht möglich: Zu dieser Filiale oder ihren Mitarbeitern gibt es schon Unterlagen (z. B. Nachweise, Fotos, Störungen). Sie bleiben bei der bisherigen Gesellschaft. Bitte für die neue Gesellschaft eine neue Filiale anlegen.');
        // Automatisch Angelegtes der alten Gesellschaft (Meldungen, Berichte, unbearbeitete Aufgaben) kann Namen enthalten und geht nicht mit
        if (c.id !== br.company_id) for (const t of ['notifications', ...Object.keys(TOUCHED)]) db.prepare(`DELETE FROM ${t} WHERE branch_id = ?`).run(br.id);
        // Offene Einladungs-/Reset-Codes der Filialmitglieder verfallen: die alte Gesellschaft darf kein Konto der neuen mehr übernehmen.
        // Hier nur wegen der Zahl im Protokoll; erzwungen wird es in der Datenbank (Trigger home_branch_move), dort enden auch die Anmeldungen.
        const revoked = c.id === br.company_id ? 0 : Number(db.prepare("UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE used_at IS NULL AND user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)").run(br.id).changes);
        db.prepare('UPDATE branches SET company_id = ?, pos_store_id = CASE WHEN company_id = ? THEN pos_store_id ELSE NULL END WHERE id = ?').run(c.id, c.id, br.id);
        // POS-Verknüpfung der mitwechselnden Konten lösen: sonst führt sie der Abgleich der alten Gesellschaft als Konflikt und der neue legt sie doppelt an.
        // Eine POS-Sperre (pos_deactivated_at) bleibt bestehen; aufheben kann sie nur die Zentrale.
        const unlinked = db.prepare('SELECT id FROM users WHERE pos_company_id <> ? AND id IN (SELECT user_id FROM memberships WHERE branch_id = ?) ORDER BY id').all(c.id, br.id).map((r) => r.id);
        for (const id of unlinked) db.prepare('UPDATE users SET pos_company_id = NULL, pos_staff_ref = NULL, pos_lock_exempt = 0 WHERE id = ?').run(id);
        audit(db, { actor: u.id, branch: br.id, action: 'branch_company', entity: 'branch', id: br.id, payload: { from: br.company_id, to: c.id, pos_unlinked_ids: unlinked, invites_revoked: revoked } });
      });
    } catch (e) { throw mismatch(e, HttpError); }
    // Passwörter und Codes der Mitglieder sind verfallen (Trigger home_branch_move): so viele Personen brauchen einen neuen Code
    const codes = c.id === br.company_id ? 0 : db.prepare('SELECT COUNT(DISTINCT m.user_id) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = ? AND u.is_admin = 0 AND u.active = 1').get(br.id).n;
    return { ok: true, branch_id: br.id, company_id: c.id, new_codes_needed: codes };
  });

  route('PUT', '/api/companies/:id/admins/:user', (ctx) => {
    const u = needAdmin(ctx);
    const c = company(ctx.params.id);
    const t = db.prepare('SELECT id, is_admin FROM users WHERE id = ? AND active = 1').get(Number(ctx.params.user));
    if (!t) throw notFound();
    if (t.is_admin) throw bad('user', 'Der Betreiber sieht bereits alle Gesellschaften');
    try {
      tx(db, () => {
        assertNoForeignRecords(db, t.id, c.id, HttpError);
        db.prepare('INSERT OR IGNORE INTO company_admins (company_id, user_id, created_by) VALUES (?,?,?)').run(c.id, t.id, u.id);
        // Offene Einladungs-/Reset-Codes verfallen: wer vorher einen Code erzeugt hat, darf das Konto danach nicht mehr übernehmen
        db.prepare("UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ? AND used_at IS NULL").run(t.id);
        // In derselben Transaktion: Ein Recht ohne Protokolleintrag gibt es nicht
        audit(db, { actor: u.id, action: 'company_admin_add', entity: 'company', id: c.id, payload: { user_id: t.id } });
      });
    } catch (e) { throw mismatch(e, HttpError); }
    return { ...view(company(c.id), true), ...(needsCode(db, t.id) ? { new_code_needed: true } : {}) };
  });

  route('DELETE', '/api/companies/:id/admins/:user', (ctx) => {
    const u = needAdmin(ctx);
    const c = company(ctx.params.id);
    tx(db, () => {
      const n = db.prepare('DELETE FROM company_admins WHERE company_id = ? AND user_id = ?').run(c.id, Number(ctx.params.user)).changes;
      // Als Gesellschafts-Admin war das Konto vor der Löschung geschützt: Die Frist gesperrter Konten beginnt erst jetzt
      if (n) db.prepare('UPDATE users SET deactivated_at = ? WHERE id = ? AND active = 0').run(new Date().toISOString(), Number(ctx.params.user));
      if (n) audit(db, { actor: u.id, action: 'company_admin_remove', entity: 'company', id: c.id, payload: { user_id: Number(ctx.params.user) } });
    });
    return view(company(c.id), true);
  });
}
