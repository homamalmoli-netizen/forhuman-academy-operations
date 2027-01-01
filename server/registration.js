// Self-service applications are not user accounts. Only the operator can approve them.
// One deployment = one organization; existing users.username is globally unique.
import { randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { tx, audit } from './db.js';
import { issueInvite, assertStaffNotInPos } from './accounts.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i;

// A local, operator-configured MTA handles transport. No credentials or tokens in logs.
// No email in demo mode; tests inject their own in-memory relay.
export function registrationMailer(env, demo) {
  if (demo || !env.ACADEMY_MAIL_FROM || !env.ACADEMY_PUBLIC_URL) return null;
  const from = env.ACADEMY_MAIL_FROM.trim();
  const url = new URL(env.ACADEMY_PUBLIC_URL);
  if (!EMAIL.test(from) || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('ACADEMY_MAIL_FROM / ACADEMY_PUBLIC_URL ungültig (HTTPS-Ursprung erforderlich)');
  }
  const bin = env.ACADEMY_SENDMAIL || '/usr/sbin/sendmail';
  return { origin: url.origin, send: ({ to, subject, body }) => new Promise((resolve, reject) => {
    const child = execFile(bin, ['-i', '-t'], { timeout: 10000 }, (err) => err ? reject(new Error('mail relay failed')) : resolve());
    child.stdin.on('error', () => {}); // execFile callback reports the transport failure
    child.stdin.end(`From: ${from}\nTo: ${to}\nSubject: ${subject}\nMIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: 8bit\n\n${body}\n`);
  }) };
}

export function pruneRegistrations(db, date = new Date()) {
  const cutoff = (days) => new Date(date.getTime() - days * 86400e3).toISOString();
  db.prepare("DELETE FROM staff_registrations WHERE status = 'pending' AND created_at < ? AND verified_at IS NULL").run(cutoff(30));
  db.prepare("DELETE FROM staff_registrations WHERE status = 'rejected' AND reviewed_at < ?").run(cutoff(90));
  db.prepare('DELETE FROM registration_rate WHERE window_start < ?').run(cutoff(1));
}

export function registerSelfRegistration({ route, db, needAdmin, HttpError, bad, mailer, posApi = () => null }) {
  const enabled = () => !!mailer && !!db.prepare('SELECT 1 FROM users WHERE is_admin = 1 AND active = 1').get();
  const unavailable = () => { if (!enabled()) throw new HttpError(503, 'registration_unavailable', 'Registrierung derzeit nicht verfügbar. Bitte Betreiber kontaktieren.'); };
  const limit = (ctx, action, max) => {
    const key = hash(action + ':' + ctx.ip);
    const start = new Date(Date.now() - 3600e3).toISOString();
    const count = tx(db, () => {
      db.prepare('DELETE FROM registration_rate WHERE window_start < ?').run(start);
      const old = db.prepare('SELECT count FROM registration_rate WHERE key = ?').get(key);
      if (old && old.count >= max) return max + 1;
      if (old) db.prepare('UPDATE registration_rate SET count = count + 1 WHERE key = ?').run(key);
      else db.prepare('INSERT INTO registration_rate (key, window_start, count) VALUES (?,?,1)').run(key, now());
      return (old?.count || 0) + 1;
    });
    if (count > max) throw new HttpError(429, 'rate_limited', 'Zu viele Versuche. Bitte später erneut versuchen.');
  };
  const getRow = (id) => db.prepare('SELECT * FROM staff_registrations WHERE id = ?').get(id);
  const notifyAdmins = (id) => {
    for (const a of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all()) {
      for (const b of db.prepare('SELECT id FROM branches WHERE active = 1').all()) {
        db.prepare("INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, user_id, audience) VALUES (?,'registration','Neue Mitarbeiterregistrierung unter Mitarbeiter & Zugänge prüfen',?,?,'admin')").run(b.id, `registration:${id}:${a.id}`, a.id);
      }
    }
  };
  const send = async (id, version, mail) => {
    let success = false;
    try { await mailer.send(mail); success = true; } catch { /* details and tokens must not go into logs */ }
    db.prepare('UPDATE staff_registrations SET delivery_state = ? WHERE id = ? AND delivery_version = ?').run(success ? 'sent' : 'failed', id, version);
    return success;
  };
  const verification = (r) => {
    const token = randomBytes(32).toString('base64url');
    db.prepare("UPDATE staff_registrations SET verify_hash = ?, verify_expires = ?, delivery_state = 'sending', delivery_version = delivery_version + 1, delivered_at = ? WHERE id = ?")
      .run(hash(token), new Date(Date.now() + 24 * 3600e3).toISOString(), now(), r.id);
    return { id: r.id, version: r.delivery_version + 1, mail: { to: r.email, subject: 'ForHuman Academy - E-Mail bestaetigen',
      body: `Bitte bestätigen Sie Ihre E-Mail-Adresse / Please verify your email / يرجى تأكيد بريدك الإلكتروني:\n${mailer.origin}/#/verify-registration/${token}\n\n24 Stunden gültig. Noch kein Mitarbeiterzugang. Wenn Sie dies nicht angefordert haben, ignorieren Sie die Nachricht.` } };
  };
  const activation = (r, actor) => {
    const inv = issueInvite(db, r.user_id, 'invite', actor);
    db.prepare("UPDATE staff_registrations SET delivery_state = 'sending', delivery_version = delivery_version + 1, delivered_at = ? WHERE id = ?").run(now(), r.id);
    return { id: r.id, version: r.delivery_version + 1, mail: { to: r.email, subject: 'ForHuman Academy - Zugang freigegeben',
      body: `Ihre Mitarbeiternummer / Employee number / رقم الموظف: ${r.employee_no}\nEigenes Passwort setzen / Set your password / اختر كلمة المرور:\n${mailer.origin}/#/activate/${inv.invite_code}\n\nEinmalig, 7 Tage gültig. Bitte nicht weitergeben.` } };
  };
  route('POST', '/api/registration', async (ctx) => {
    unavailable(); limit(ctx, 'apply', 12);
    const name = typeof ctx.body.name === 'string' ? ctx.body.name.trim() : '';
    const email = typeof ctx.body.email === 'string' ? ctx.body.email.trim().toLowerCase() : '';
    const lang = ['de','ar','en','tr'].includes(ctx.body.lang) ? ctx.body.lang : 'de';
    if (name.length < 2 || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw bad('name', 'Namen angeben (2–80 Zeichen)');
    if (email.length > 254 || !EMAIL.test(email)) throw bad('email', 'Gültige E-Mail-Adresse angeben');
    const pending = tx(db, () => {
      let r = db.prepare('SELECT * FROM staff_registrations WHERE email = ?').get(email);
      if (r) {
        // Do not leak or overwrite an existing application. Resend only after a cooldown.
        if (r.status !== 'pending' || r.verified_at || (r.delivered_at && Date.now() - Date.parse(r.delivered_at) < 120000)) return null;
      } else {
        const id = Number(db.prepare('INSERT INTO staff_registrations (display_name, email, lang) VALUES (?,?,?)').run(name, email, lang).lastInsertRowid);
        r = getRow(id);
        audit(db, { action: 'registration_requested', entity: 'staff_registration', id });
        notifyAdmins(id);
      }
      return verification(r);
    });
    if (pending) await send(pending.id, pending.version, pending.mail);
    return { ok: true }; // identical response for duplicates and delivery failures
  });
  route('POST', '/api/registration/verify', (ctx) => {
    limit(ctx, 'verify', 30);
    const token = typeof ctx.body.token === 'string' ? ctx.body.token : '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw bad('token', 'Link ungültig oder abgelaufen');
    return tx(db, () => {
      const r = db.prepare("SELECT id FROM staff_registrations WHERE verify_hash = ? AND verify_expires > ? AND status = 'pending' AND verified_at IS NULL").get(hash(token), now());
      if (!r) throw bad('token', 'Link ungültig oder abgelaufen');
      db.prepare('UPDATE staff_registrations SET verified_at = ?, verify_hash = NULL, verify_expires = NULL WHERE id = ?').run(now(), r.id);
      audit(db, { action: 'registration_verified', entity: 'staff_registration', id: r.id });
      return { ok: true };
    });
  });
  route('GET', '/api/admin/registrations', (ctx) => {
    needAdmin(ctx);
    return db.prepare(`SELECT r.id, r.display_name, r.email, r.lang, r.status, r.created_at, r.verified_at, r.reviewed_at, r.employee_no, r.branch_id, r.role, r.delivery_state,
      CASE WHEN u.password_hash IS NOT NULL THEN 1 ELSE 0 END AS activated
      FROM staff_registrations r LEFT JOIN users u ON u.id = r.user_id
      WHERE r.status = 'pending' OR (r.status = 'approved' AND u.password_hash IS NULL AND u.active = 1) ORDER BY r.created_at DESC`).all();
  });
  // Ist die Gesellschaft mit der Kasse verbunden, ist die Registrierung nur ein Antrag: Die Person muss im POS stehen und wird hier zugeordnet.
  const posOn = (branchId) => db.prepare('SELECT b.company_id AS id FROM branches b JOIN pos_connections k ON k.company_id = b.company_id WHERE b.id = ? AND b.active = 1 AND k.enabled = 1').get(branchId)?.id ?? null;
  route('GET', '/api/admin/registrations/pos-staff', async (ctx) => {
    needAdmin(ctx);
    const cid = posOn(Number(ctx.query.get('branch')));
    if (!cid) return { pos: false, people: [] };
    const plan = await posApi().staffPlan(cid);
    const view = (locked) => (a) => ({ staff_ref: a.staff_ref, name: posApi().personName(a) || 'Mitarbeiter', role: a.role || 'employee', branch_ids: a.branches, ...(locked ? { locked: true } : {}) });
    return { pos: true, people: [...plan.fresh.map(view(false)), ...plan.locked_matches.map(view(true))] };
  });
  async function approveFromPos(ctx, admin, id, cid) {
    const ref = ctx.body.staff_ref;
    if (typeof ref !== 'string' || !ref) throw new HttpError(409, 'pos_staff_needed', 'Diese Gesellschaft ist mit der Kasse verbunden. Bitte den passenden Mitarbeiter aus dem POS auswählen.');
    const plan = await posApi().staffPlan(cid), locked = plan.locked_matches.find((x) => x.staff_ref === ref);
    // Es gibt ein gesperrtes Konto gleichen Namens: neues Konto nur, wenn der Betreiber ausdrücklich bestätigt, dass es eine andere Person ist
    if (locked && ctx.body.confirm_locked !== true) throw new HttpError(409, 'pos_locked_match', 'Es gibt ein gesperrtes Konto mit diesem Namen. Ist es dieselbe Person, bitte dieses Konto freigeben und den Antrag ablehnen. Ist es eine andere Person, bitte bestätigen.');
    const a = locked ?? plan.fresh.find((x) => x.staff_ref === ref);
    if (!a) throw new HttpError(409, 'pos_staff_gone', 'Diese Person ist im POS nicht (mehr) frei zuordenbar. Bitte neu laden.');
    const role = a.role || 'employee';
    return tx(db, () => {
      const r = getRow(id);
      if (!r || r.status !== 'pending' || !r.verified_at) throw new HttpError(409, 'not_pending', 'Antrag nicht offen oder E-Mail nicht bestätigt');
      if (db.prepare('SELECT 1 FROM users WHERE pos_company_id = ? AND pos_staff_ref = ?').get(cid, ref)) throw new HttpError(409, 'pos_staff_gone', 'Diese Person hat schon ein Konto');
      const base = posApi().usernameFrom(a.first, a.last); let no = base, n = 1;
      while (no.length < 3 || db.prepare('SELECT 1 FROM users WHERE username = ?').get(no) || db.prepare('SELECT 1 FROM staff_registrations WHERE employee_no = ?').get(no)) no = `${base}${++n}`;
      const user = Number(db.prepare('INSERT INTO users (username, display_name, lang, created_by, must_change_password, pos_company_id, pos_staff_ref) VALUES (?,?,?,?,1,?,?)').run(no, posApi().personName(a) || r.display_name, r.lang, admin.id, cid, ref).lastInsertRowid);
      const add = db.prepare('INSERT OR IGNORE INTO memberships (user_id, branch_id, role) VALUES (?,?,?)');
      for (const b of a.branches) { add.run(user, b, role); if (['trainer', 'shift_lead'].includes(role)) add.run(user, b, 'employee'); }
      db.prepare("UPDATE staff_registrations SET status = 'approved', reviewed_by = ?, reviewed_at = ?, employee_no = ?, branch_id = ?, role = ?, user_id = ? WHERE id = ?").run(admin.id, now(), no, a.branches[0], role, user, id);
      audit(db, { actor: admin.id, branch: a.branches[0], action: 'registration_approved', entity: 'staff_registration', id, payload: { user_id: user, role, pos: true, ...(locked ? { despite_locked_id: locked.user_id } : {}) } });
      return activation(getRow(id), admin.id);
    });
  }
  route('POST', '/api/admin/registrations/:id/approve', async (ctx) => {
    const admin = needAdmin(ctx); unavailable();
    const id = Number(ctx.params.id);
    const cid = posOn(Number(ctx.body.branch));
    if (cid) { const d = await approveFromPos(ctx, admin, id, cid); return { ok: true, mail_sent: await send(d.id, d.version, d.mail) }; }
    const no = typeof ctx.body.employee_no === 'string' ? ctx.body.employee_no.trim().toLowerCase() : '';
    const branch = Number(ctx.body.branch), role = ctx.body.role;
    if (!/^[a-z0-9._-]{3,40}$/.test(no)) throw bad('employee_no', 'Mitarbeiternummer: 3–40 Zeichen a-z 0-9 . _ -');
    if (!['employee','shift_lead','trainer','manager'].includes(role)) throw bad('role');
    const delivery = tx(db, () => {
      const r = getRow(id);
      if (!r || r.status !== 'pending' || !r.verified_at) throw new HttpError(409, 'not_pending', 'Antrag nicht offen oder E-Mail nicht bestätigt');
      if (!db.prepare('SELECT 1 FROM branches WHERE id = ? AND active = 1').get(branch)) throw bad('branch');
      assertStaffNotInPos(db, branch, HttpError);
      if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(no)) throw new HttpError(409, 'duplicate', 'Mitarbeiternummer bereits vergeben');
      const user = Number(db.prepare('INSERT INTO users (username, display_name, lang, created_by, must_change_password) VALUES (?,?,?,?,1)').run(no, r.display_name, r.lang, admin.id).lastInsertRowid);
      db.prepare('INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(user, branch, role);
      if (['trainer','shift_lead'].includes(role)) db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'employee')").run(user, branch);
      db.prepare("UPDATE staff_registrations SET status = 'approved', reviewed_by = ?, reviewed_at = ?, employee_no = ?, branch_id = ?, role = ?, user_id = ? WHERE id = ?").run(admin.id, now(), no, branch, role, user, id);
      audit(db, { actor: admin.id, branch, action: 'registration_approved', entity: 'staff_registration', id, payload: { user_id: user, role } });
      return activation(getRow(id), admin.id);
    });
    return { ok: true, mail_sent: await send(delivery.id, delivery.version, delivery.mail) };
  });
  route('POST', '/api/admin/registrations/:id/resend', async (ctx) => {
    const admin = needAdmin(ctx); unavailable();
    const delivery = tx(db, () => {
      const r = getRow(Number(ctx.params.id));
      if (!r || r.status !== 'approved' || !db.prepare('SELECT 1 FROM users WHERE id = ? AND password_hash IS NULL AND active = 1').get(r.user_id)) throw new HttpError(409, 'not_pending', 'Kein offener Zugang');
      if (!db.prepare('SELECT 1 FROM memberships WHERE user_id = ? UNION SELECT 1 FROM company_admins WHERE user_id = ?').get(r.user_id, r.user_id)) throw new HttpError(409, 'role_first', 'Dieses Konto hat keine Rolle. Bitte zuerst eine Rolle vergeben.'); // der Code ließe sich nicht einlösen
      if (r.delivery_state === 'sending' && Date.now() - Date.parse(r.delivered_at) < 15000) throw new HttpError(409, 'sending', 'Versand läuft');
      audit(db, { actor: admin.id, action: 'registration_invite_resent', entity: 'staff_registration', id: r.id });
      return activation(r, admin.id);
    });
    return { ok: true, mail_sent: await send(delivery.id, delivery.version, delivery.mail) };
  });
  route('POST', '/api/admin/registrations/:id/reject', (ctx) => {
    const admin = needAdmin(ctx);
    return tx(db, () => {
      const r = getRow(Number(ctx.params.id));
      if (!r || r.status !== 'pending') throw new HttpError(409, 'not_pending', 'Antrag nicht offen');
      db.prepare("UPDATE staff_registrations SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, verify_hash = NULL, verify_expires = NULL WHERE id = ?").run(admin.id, now(), r.id);
      audit(db, { actor: admin.id, action: 'registration_rejected', entity: 'staff_registration', id: r.id });
      return { ok: true };
    });
  });
  return { enabled };
}
