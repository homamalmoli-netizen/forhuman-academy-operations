// Persönliche Zugänge: Leitung legt Konten an (keine Sammelkonten), Einladungscode statt Passwortversand,
// Passwort selbst setzen, Zurücksetzen per neuem Code, Deaktivieren. Nachweise: §43 IfSG-Belehrung, METRO-Hygieneschulung,
// betriebliche Folgebelehrung; privat gespeichert, Prüfung durch die Leitung. METRO ersetzt §43 nicht.
import { randomBytes, createHash } from 'node:crypto';
import { tx, audit } from './db.js';
import { hashPassword, verifyPassword, createSession, rolesIn, can, loginAllowed, loginFailed, loginSucceeded } from './auth.js';
import { berlinDate } from './app.js';
import { openTrainings } from './inventory.js';
import { HANDBOOK_VERSION } from './handbook.js';
import { assertNoForeignRecords } from './companies.js';

const sha = (t) => createHash('sha256').update(t).digest('hex');
const INVITE_DAYS = 7;
// Lesbarer Code ohne verwechselbare Zeichen
function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  let c = '';
  for (let i = 0; i < 12; i++) c += alphabet[bytes[i] % alphabet.length];
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}

export const CERT_TYPES = { ifsg43: 'Belehrung nach §43 Infektionsschutzgesetz', metro_hygiene: 'METRO-Hygieneschulung', ifsg_followup: 'Betriebliche Folgebelehrung (§43)', other: 'Sonstiger Nachweis' };
const DEFAULT_LINKS = {
  ifsg43: { text: 'Die Erstbelehrung nach §43 IfSG erfolgt beim zuständigen Gesundheitsamt bzw. einer beauftragten Stelle. Bescheinigung fotografieren und hier hochladen. Bereits vorhandene Bescheinigung hochladen; keine neue Erstbelehrung nur wegen eines Filialwechsels. Zuständigkeit nach Wohnort bzw. Vorgaben des Gesundheitsamts prüfen.', url: '' },
  metro_hygiene: { text: 'Teilnahmebescheinigung der METRO-Hygieneschulung hochladen. Hinweis: Die METRO-Schulung ersetzt die Belehrung nach §43 IfSG nicht.', url: 'https://www.metro.de/wissen/etraining/haccp' },
};

// Amtliche Einstiegsseiten: Halle bietet Online-Belehrung an, die Gemeinde-Seite
// für den Saalekreis verlinkt den durch das Gesundheitsamt angebotenen Online-Dienst.
const LOCAL_IFSG_LINKS = {
  halle: { url: 'https://halle.de/serviceportal/dienstleistungen/leistung/belehrung-und-bescheinigung-nach-43-i-v-m-42-infektionsschutzgesetz-ehem-gesundheitszeugnis/383569749', authority: 'Gesundheitsamt Halle (Saale)' },
  leuna: { url: 'https://www.muecheln.de/dienstleistung/anzeigen/id/383569749/bescheinigung-nach-dem-infektionsschutzgesetz-f%C3%BCr-t%C3%A4tigkeiten-mit-lebensmitteln-beantragen.html', authority: 'Gesundheitsamt Saalekreis' },
};
const readJson = (value) => { try { return JSON.parse(value || '{}') || {}; } catch { return {}; } };
export function certLinks(db, branchId = null) {
  const saved = readJson(db.prepare("SELECT value FROM settings WHERE key = 'cert_links'").get()?.value);
  const local = LOCAL_IFSG_LINKS[db.prepare('SELECT code FROM branches WHERE id = ?').get(branchId)?.code] || {};
  const override = branchId == null ? {} : readJson(db.prepare("SELECT value FROM branch_settings WHERE branch_id = ? AND key = 'ifsg_link'").get(branchId)?.value);
  return {
    ifsg43: { ...DEFAULT_LINKS.ifsg43, ...saved.ifsg43, ...local, ...override, authority: override.url || (!Object.hasOwn(override, 'url') && saved.ifsg43?.url) ? null : local.authority,
      // Leere Filial-URL setzt den amtlichen Standard; bisherige globale Sonderlinks bleiben bis zur Filialkonfiguration erhalten.
      url: override.url || (Object.hasOwn(override, 'url') ? local.url : saved.ifsg43?.url || local.url) || '' },
    metro_hygiene: { ...DEFAULT_LINKS.metro_hygiene, ...saved.metro_hygiene },
  };
}

export function certStatus(db, userId, branchId, type, today = berlinDate()) {
  // §43-Nachweis muss für die jeweilige Betriebsstätte einsehbar und geprüft sein.
  const rows = db.prepare(`SELECT c.*, m.purged_at FROM certificates c LEFT JOIN media m ON m.id=c.media_id
    WHERE c.user_id = ? AND c.type = ? AND (? <> 'ifsg43' OR c.branch_id = ?) ORDER BY c.id DESC`)
    .all(userId, type, type, branchId).filter(r => type !== 'ifsg43' || (r.media_id && !r.purged_at));
  const approved = rows.find((r) => r.status === 'approved' && (!r.valid_until || r.valid_until >= today));
  if (approved) return { state: 'approved', id: approved.id, issued_on: approved.issued_on, valid_until: approved.valid_until, ...(type === 'ifsg43' ? { media_id: approved.media_id } : {}) };
  const expired = rows.find((r) => r.status === 'approved' && r.valid_until && r.valid_until < today);
  if (rows[0]?.status === 'pending') return { state: 'pending', id: rows[0].id };
  if (rows[0]?.status === 'rejected') return { state: 'rejected', id: rows[0].id, review_note: rows[0].review_note };
  if (expired) return { state: 'expired', id: expired.id, valid_until: expired.valid_until };
  return { state: 'missing' };
}

export function issueInvite(db, userId, purpose, by) {
  db.prepare('UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(new Date().toISOString(), userId); // alte Codes ungültig
  const code = newCode();
  const expires = new Date(Date.now() + INVITE_DAYS * 86400e3).toISOString();
  db.prepare('INSERT INTO invites (user_id, code_hash, purpose, created_by, expires_at) VALUES (?,?,?,?,?)').run(userId, sha(code.replace(/-/g, '')), purpose, by, expires);
  return { invite_code: code, expires_at: expires };
}

/** Kein Passwort und kein offener Code (z. B. nach dem Wechsel der Gesellschaft): Die Person braucht einen neuen Code */
export const needsCode = (db, userId) => !!db.prepare('SELECT 1 FROM users u WHERE u.id = ? AND u.is_admin = 0 AND u.active = 1 AND u.password_hash IS NULL AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.user_id = u.id AND i.used_at IS NULL AND i.expires_at > ?)').get(userId, new Date().toISOString());
/** Betreiberentscheidung 23.12.2026: Ist die POS-Anbindung der Gesellschaft aktiv, werden Mitarbeiter nur noch im POS angelegt. */
export function assertStaffNotInPos(db, branchId, HttpError) {
  if (db.prepare('SELECT 1 FROM branches b JOIN pos_connections p ON p.company_id = b.company_id WHERE b.id = ? AND p.enabled = 1').get(branchId)) {
    throw new HttpError(409, 'pos_staff_only', 'Für diese Gesellschaft ist die POS-Anbindung aktiv. Bitte den Mitarbeiter im POS anlegen; danach übernimmt ihn der Mitarbeiter-Abgleich. Notfallkonten legt nur der Betreiber unter Benutzer & Filialen an.');
  }
}

export function registerAccounts({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound, notify, setCookie }) {
  const manageable = (actor, targetId) => {
    if (db.prepare('SELECT 1 FROM users WHERE id = ? AND deleted_at IS NOT NULL').get(targetId)) throw notFound(); // gelöschtes Konto
    if (actor.is_admin) return true;
    const t = db.prepare('SELECT is_admin FROM users WHERE id = ?').get(targetId);
    if (!t || t.is_admin) return false;
    // Gesellschafts-Admins (Franchisenehmer) verwaltet nur der Betreiber – sonst könnte eine Filialleitung deren Konto per Reset übernehmen
    if (db.prepare('SELECT 1 FROM company_admins WHERE user_id = ?').get(targetId)) return false;
    const tb = db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ?').all(targetId);
    if (tb.some((m) => m.role === 'manager')) return false; // Filialleitungen verwaltet nur der Betreiber
    return tb.some((m) => can(actor, m.branch_id, 'manager'));
  };

  route('GET', '/api/staff', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const people = db.prepare(`SELECT DISTINCT u.id, u.username, u.display_name, u.active, u.must_change_password, u.password_hash IS NOT NULL AS has_password
      FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = ? ORDER BY u.active DESC, u.display_name`).all(branchId);
    return people.map((p) => ({ ...p, active: !!p.active, has_password: !!p.has_password, must_change_password: !!p.must_change_password,
      roles: db.prepare('SELECT role FROM memberships WHERE user_id = ? AND branch_id = ?').all(p.id, branchId).map((r) => r.role),
      invite: db.prepare('SELECT purpose, expires_at, used_at FROM invites WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(p.id) || null,
      ifsg43: certStatus(db, p.id, branchId, 'ifsg43').state, metro_hygiene: certStatus(db, p.id, branchId, 'metro_hygiene').state }));
  });

  route('POST', '/api/staff', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch, 'manager', 'admin');
    const role = b.role;
    const allowed = u.is_admin ? ['employee', 'shift_lead', 'trainer', 'manager'] : ['employee', 'shift_lead', 'trainer'];
    if (!allowed.includes(role)) throw bad('role', 'Rolle nicht erlaubt');
    const username = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('username', 'Benutzername: 3–40 Zeichen a-z 0-9 . _ -');
    if (!String(b.display_name || '').trim()) throw bad('display_name', 'Name fehlt');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'duplicate', 'Benutzername ist vergeben');
    return tx(db, () => {
      assertStaffNotInPos(db, branchId, HttpError);
      const id = Number(db.prepare('INSERT INTO users (username, display_name, password_hash, must_change_password, created_by) VALUES (?,?,NULL,1,?)')
        .run(username, String(b.display_name).trim().slice(0, 80), u.id).lastInsertRowid);
      db.prepare('INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(id, branchId, role);
      if (role === 'shift_lead' || role === 'trainer') db.prepare("INSERT OR IGNORE INTO memberships (user_id, branch_id, role) VALUES (?,?,'employee')").run(id, branchId);
      const inv = issueInvite(db, id, 'invite', u.id);
      audit(db, { actor: u.id, branch: branchId, action: 'create_account', entity: 'user', id, payload: { role } });
      return { user_id: id, username, ...inv };
    });
  });

  route('POST', '/api/staff/:id/reset', (ctx) => {
    const u = needUser(ctx);
    const id = Number(ctx.params.id);
    if (!manageable(u, id) || id === u.id) throw new HttpError(403, 'forbidden', 'Keine Berechtigung');
    // Ohne Rolle ließe sich der Code nicht einlösen (siehe /api/invite/redeem)
    if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND is_admin = 1 UNION SELECT 1 FROM memberships WHERE user_id = ? UNION SELECT 1 FROM company_admins WHERE user_id = ?').get(id, id, id)) throw new HttpError(409, 'role_first', 'Dieses Konto hat keine Rolle. Bitte zuerst eine Rolle vergeben, danach den Code erzeugen.');
    return tx(db, () => {
      db.prepare('UPDATE users SET password_hash = NULL, must_change_password = 1 WHERE id = ?').run(id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      const inv = issueInvite(db, id, 'reset', u.id);
      audit(db, { actor: u.id, action: 'reset_password', entity: 'user', id });
      return inv;
    });
  });

  route('POST', '/api/staff/:id/active', (ctx) => {
    const u = needUser(ctx);
    const id = Number(ctx.params.id);
    if (!manageable(u, id) || id === u.id) throw new HttpError(403, 'forbidden', 'Keine Berechtigung');
    const active = ctx.body.active ? 1 : 0;
    // Vom POS gesperrt (fehlt dort): nur der Betreiber darf den Zustand ändern. Die POS-Sperre endet erst mit der Freigabe, nicht durch erneutes Deaktivieren.
    if (!u.is_admin && db.prepare('SELECT 1 FROM users WHERE id = ? AND pos_deactivated_at IS NOT NULL').get(id)) throw new HttpError(403, 'pos_locked', 'Dieses Konto wurde durch den POS-Abgleich gesperrt. Freigabe nur durch die Zentrale.');
    tx(db, () => {
      // Eine POS-Sperre endet nur durch Freigabe der Zentrale oder Rückkehr im POS, nie durch erneutes Sperren
      db.prepare('UPDATE users SET active = ?, pos_lock_exempt = (? = 1 AND (pos_deactivated_at IS NOT NULL OR (active = 1 AND pos_lock_exempt = 1))), pos_deactivated_at = CASE WHEN ? = 0 THEN pos_deactivated_at END WHERE id = ?').run(active, active, active, id);
      if (!active) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        db.prepare('UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(new Date().toISOString(), id);
        db.prepare("UPDATE task_occurrences SET assigned_to = NULL, assignment_mode = NULL WHERE assigned_to = ? AND status IN ('open','rework')").run(id);
      }
      audit(db, { actor: u.id, action: active ? 'activate' : 'deactivate', entity: 'user', id });
    });
    return { ok: true };
  });

  route('PUT', '/api/staff/:id/roles', (ctx) => {
    const u = needUser(ctx);
    const id = Number(ctx.params.id);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    if (!manageable(u, id) || id === u.id) throw new HttpError(403, 'forbidden', 'Keine Berechtigung');
    const allowed = u.is_admin ? ['employee', 'shift_lead', 'trainer', 'manager'] : ['employee', 'shift_lead', 'trainer'];
    // Bei verbundener Kasse: Wer weder dort verknüpft ist noch hier schon dazugehört, kommt auch nicht über eine Rolle in die Gesellschaft
    if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND pos_staff_ref IS NOT NULL').get(id) && !db.prepare('SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = ? AND b.company_id = (SELECT company_id FROM branches WHERE id = ?)').get(id, branchId)) assertStaffNotInPos(db, branchId, HttpError);
    const roles = [...new Set((Array.isArray(ctx.body.roles) ? ctx.body.roles : []).filter((r) => allowed.includes(r)))];
    tx(db, () => {
      const before = db.prepare('SELECT role FROM memberships WHERE user_id = ? AND branch_id = ? ORDER BY role').all(id, branchId).map((r) => r.role); // belegt später, dass die Person hier war
      if (roles.length) assertNoForeignRecords(db, id, db.prepare('SELECT company_id FROM branches WHERE id = ?').get(branchId).company_id, HttpError);
      db.prepare(`DELETE FROM memberships WHERE user_id = ? AND branch_id = ? ${u.is_admin ? '' : "AND role <> 'manager'"}`).run(id, branchId);
      for (const r of roles) db.prepare('INSERT OR IGNORE INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(id, branchId, r);
      audit(db, { actor: u.id, branch: branchId, action: 'set_roles', entity: 'user', id, payload: { roles, before } });
    });
    return { ok: true, ...(roles.length && needsCode(db, id) ? { new_code_needed: true } : {}) };
  });

  // Einladung/Reset einlösen: eigenes Passwort setzen und anmelden (öffentlich)
  route('POST', '/api/invite/redeem', (ctx) => {
    const key = 'invite|' + ctx.ip;
    if (!loginAllowed(key)) throw new HttpError(429, 'rate_limited', 'Zu viele Versuche. Bitte 15 Minuten warten.');
    const code = String(ctx.body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const pw = String(ctx.body.password || '');
    if (code.length !== 12) { loginFailed(key); throw bad('code', 'Code prüfen (12 Zeichen)'); }
    if (pw.length < 10 || pw.length > 256) throw bad('password', 'Passwort 10–256 Zeichen');
    const result = tx(db, () => {
      const inv = db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(sha(code));
      if (!inv || inv.used_at || inv.expires_at <= new Date().toISOString()) {
        loginFailed(key);
        throw new HttpError(400, 'invalid_code', 'Code ungültig oder abgelaufen – bitte die Leitung um einen neuen Code bitten');
      }
      const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(inv.user_id);
      if (!user) { loginFailed(key); throw new HttpError(400, 'invalid_code', 'Code ungültig oder abgelaufen'); }
      // Ohne Rolle in seiner Gesellschaft ist das Konto zwischen zwei Zuordnungen: Die bisherige Leitung darf es jetzt nicht mehr übernehmen.
      // Beim Wechsel in eine andere Gesellschaft verfällt der Code (Trigger home_membership); kommt die Person in dieselbe zurück, gilt er weiter
      if (!user.is_admin && user.home_company_id !== null && !db.prepare('SELECT 1 FROM memberships WHERE user_id = ? UNION SELECT 1 FROM company_admins WHERE user_id = ?').get(user.id, user.id)) {
        loginFailed(key); throw new HttpError(400, 'invalid_code', 'Code ungültig oder abgelaufen – bitte die Leitung um einen neuen Code bitten');
      }
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(pw), user.id);
      db.prepare('UPDATE invites SET used_at = ? WHERE id = ?').run(new Date().toISOString(), inv.id);
      const session = createSession(db, user.id);
      audit(db, { actor: user.id, action: 'redeem_' + inv.purpose, entity: 'user', id: user.id });
      return { session, username: user.username };
    });
    loginSucceeded(key);
    ctx.setCookie(result.session);
    return { ok: true, username: result.username };
  });

  route('POST', '/api/password', (ctx) => {
    const u = needUser(ctx, { allowPasswordChange: true });
    const row = db.prepare('SELECT password_hash, must_change_password FROM users WHERE id = ?').get(u.id);
    const next = String(ctx.body.new_password || '');
    if (next.length < 10) throw bad('password', 'Passwort mindestens 10 Zeichen');
    if (!verifyPassword(ctx.body.old_password || '', row.password_hash)) throw new HttpError(400, 'old_password', 'Bisheriges Passwort ist falsch');
    if (verifyPassword(next, row.password_hash)) throw bad('password', 'Bitte ein neues Passwort wählen');
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(next), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(u.id, ctx.tokenHash());
    audit(db, { actor: u.id, action: 'change_password', entity: 'user', id: u.id });
    return { ok: true };
  });

  // --- Nachweise ---
  const certView = (c) => ({ ...c, type_label: CERT_TYPES[c.type], user: db.prepare('SELECT display_name FROM users WHERE id = ?').get(c.user_id).display_name,
    reviewer: c.reviewed_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(c.reviewed_by).display_name : null });

  route('GET', '/api/welcome', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const handbook = db.prepare('SELECT employee_confirmed_at FROM onboarding_confirmations WHERE user_id = ? AND branch_id = ? AND handbook_version = ?').get(u.id, branchId, HANDBOOK_VERSION);
    return {
      name: u.display_name, ifsg43: certStatus(db, u.id, branchId, 'ifsg43'), metro_hygiene: certStatus(db, u.id, branchId, 'metro_hygiene'),
      handbook_confirmed: !!handbook?.employee_confirmed_at, open_trainings: openTrainings(db, branchId).filter((o) => o.user_id === u.id).length,
      links: certLinks(db, branchId), certificates: db.prepare('SELECT * FROM certificates WHERE user_id = ? ORDER BY id DESC').all(u.id).map(certView),
    };
  });

  route('POST', '/api/certificates', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch);
    if (!['ifsg43', 'metro_hygiene', 'other'].includes(b.type)) throw bad('type', 'Art des Nachweises wählen');
    const date = (v) => {
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
      const d = new Date(v + 'T12:00:00Z');
      return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === v ? v : null;
    };
    if (!date(b.issued_on)) throw bad('issued_on', 'Ausstellungsdatum angeben');
    if (b.issued_on > berlinDate()) throw bad('issued_on', 'Datum liegt in der Zukunft');
    if (b.valid_until && (!date(b.valid_until) || b.valid_until < b.issued_on)) throw bad('valid_until', 'Gültiges Ablaufdatum ab Ausstellungsdatum angeben');
    const m = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(b.media_id));
    if (!m || m.purged_at || m.uploaded_by !== u.id || m.purpose !== 'certificate' || m.branch_id !== branchId) throw bad('media', 'Bitte den Nachweis fotografieren oder als PDF hochladen');
    const id = Number(db.prepare('INSERT INTO certificates (user_id, branch_id, type, issued_on, valid_until, media_id, note, uploaded_by) VALUES (?,?,?,?,?,?,?,?)')
      .run(u.id, branchId, b.type, b.issued_on, date(b.valid_until), m.id, String(b.note || '').slice(0, 200) || null, u.id).lastInsertRowid);
    notify(db, branchId, 'certificate', `Neuer Nachweis zur Prüfung: ${CERT_TYPES[b.type]} – ${u.display_name}`, `cert:${id}`);
    audit(db, { actor: u.id, branch: branchId, action: 'upload_certificate', entity: 'certificate', id, payload: { type: b.type } });
    return { id };
  });

  route('GET', '/api/certificates', (ctx) => {
    needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const people = db.prepare(`SELECT DISTINCT u.id, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.branch_id = ? AND m.role IN ('employee','shift_lead','trainer') AND u.active = 1 ORDER BY u.display_name`).all(branchId);
    return {
      pending: db.prepare("SELECT * FROM certificates WHERE branch_id = ? AND status = 'pending' AND user_id NOT IN (SELECT user_id FROM retained_records) ORDER BY id").all(branchId).map(certView),
      people: people.map((p) => ({ ...p, ifsg43: certStatus(db, p.id, branchId, 'ifsg43'), metro_hygiene: certStatus(db, p.id, branchId, 'metro_hygiene'),
        last_followup: db.prepare("SELECT issued_on FROM certificates WHERE user_id = ? AND branch_id = ? AND type = 'ifsg_followup' AND status = 'approved' ORDER BY issued_on DESC LIMIT 1").get(p.id, branchId)?.issued_on ?? null })),
      links: certLinks(db, branchId),
    };
  });

  route('POST', '/api/certificates/:id/review', (ctx) => {
    const u = needUser(ctx);
    const c = db.prepare('SELECT * FROM certificates WHERE id = ?').get(Number(ctx.params.id));
    if (!c || db.prepare('SELECT 1 FROM retained_records WHERE user_id = ?').get(c.user_id)) throw notFound();
    const branchId = needBranch(ctx, c.branch_id, 'manager', 'admin');
    if (c.user_id === u.id) throw new HttpError(403, 'self_review', 'Eigene Nachweise prüft eine andere Person');
    if (c.status !== 'pending') throw new HttpError(409, 'reviewed', 'Bereits geprüft');
    const status = ctx.body.status === 'approved' ? 'approved' : ctx.body.status === 'rejected' ? 'rejected' : null;
    if (!status) throw bad('status');
    const note = String(ctx.body.note || '').trim();
    if (status === 'approved' && !db.prepare('SELECT 1 FROM media WHERE id=? AND purged_at IS NULL').get(c.media_id)) throw bad('media', 'Nachweis nicht mehr verfügbar – erneut hochladen');
    if (status === 'rejected' && note.length < 2) throw bad('note', 'Grund für die Ablehnung angeben');
    tx(db, () => {
      if (!db.prepare("UPDATE certificates SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'").run(status, u.id, new Date().toISOString(), note || null, c.id).changes) throw new HttpError(409,'reviewed','Bereits geprüft');
      audit(db, { actor: u.id, branch: branchId, action: 'review_certificate', entity: 'certificate', id: c.id, payload: { status } });
    });
    return { ok: true };
  });

  // Betriebliche Folgebelehrung dokumentieren (durch Leitung, ohne Datei)
  route('POST', '/api/certificates/followup', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const userId = Number(ctx.body.user_id);
    if (!db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND branch_id = ?').get(userId, branchId)) throw bad('user');
    if (u.id === userId) throw new HttpError(403, 'self_review', 'Eigene Belehrung dokumentiert eine andere Leitung');
    const issued = new Date(String(ctx.body.issued_on || '') + 'T12:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ctx.body.issued_on || '') || !Number.isFinite(issued.getTime()) || issued.toISOString().slice(0, 10) !== ctx.body.issued_on || ctx.body.issued_on > berlinDate()) throw bad('issued_on', 'Datum der Belehrung angeben');
    const id = Number(db.prepare("INSERT INTO certificates (user_id, branch_id, type, issued_on, status, note, uploaded_by, reviewed_by, reviewed_at) VALUES (?,?,'ifsg_followup',?,'approved',?,?,?,?)")
      .run(userId, branchId, ctx.body.issued_on, String(ctx.body.note || '').slice(0, 200) || null, u.id, u.id, new Date().toISOString()).lastInsertRowid);
    audit(db, { actor: u.id, branch: branchId, action: 'followup_instruction', entity: 'user', id: userId, payload: { date: ctx.body.issued_on } });
    return { id };
  });

  route('PUT', '/api/admin/cert-links', (ctx) => {
    const a = needAdmin(ctx);
    const branchId = ctx.body.branch == null ? null : needBranch(ctx, ctx.body.branch, 'admin');
    const clean = {};
    for (const k of ['ifsg43', 'metro_hygiene']) {
      const v = ctx.body[k] || {};
      const url = String(v.url || '').trim();
      if (url) {
        let parsed;
        try { parsed = new URL(url); } catch { throw bad('url', 'Nur gültige HTTPS-Links'); }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || /\s/.test(url) || url.length > 2000) throw bad('url', 'Nur HTTPS-Links ohne Zugangsdaten');
      }
      clean[k] = { text: String(v.text || DEFAULT_LINKS[k].text).slice(0, 500), url };
    }
    if (branchId != null) {
      db.prepare("INSERT INTO branch_settings (branch_id, key, value) VALUES (?, 'ifsg_link', ?) ON CONFLICT (branch_id, key) DO UPDATE SET value=excluded.value").run(branchId, JSON.stringify(clean.ifsg43));
      const saved = readJson(db.prepare("SELECT value FROM settings WHERE key='cert_links'").get()?.value);
      db.prepare("INSERT INTO settings (key, value) VALUES ('cert_links', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ ...saved, metro_hygiene: clean.metro_hygiene }));
    } else db.prepare("INSERT INTO settings (key, value) VALUES ('cert_links', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value").run(JSON.stringify(clean));
    audit(db, { actor: a.id, branch: branchId, action: 'cert_links', entity: 'settings', payload: clean });
    return { ok: true };
  });

  void rolesIn; void setCookie;
}
