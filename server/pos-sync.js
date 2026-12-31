// POS-Anbindung (Hauptauftrag #20, Abschnitt 1) – Schritt 1–3: Verbindung, Filialen, Mitarbeiter-Abgleich.
// Die Academy ruft das POS ab (Server zu Server, `/api/academy/v1`, Schlüssel je Gesellschaft), nie umgekehrt.
// Vertrag: POS-Repository `docs/schnittstellen/academy.md`. Arbeitszeiten liefert das POS nicht – hier wird keine gespeichert.
// Der Schlüssel liegt nur verschlüsselt in der Datenbank, verlässt den Server nie und steht in keinem Protokoll.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { tx, audit } from './db.js';
import { issueInvite } from './accounts.js';

const ROLES = ['manager', 'shift_lead', 'trainer', 'employee'];
const ROLE_DE = { manager: 'Filialleitung', shift_lead: 'Schichtführer', trainer: 'Trainer', employee: 'Mitarbeiter' };
const MAX_BODY = 5 * 1024 * 1024;
const now = () => new Date().toISOString();

function cipherKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) return null;
  return createHash('sha256').update('fh-pos-key-v1|' + secret).digest();
}
export function sealKey(secret, plain) {
  const k = cipherKey(secret); if (!k) throw new Error('pos_secret_missing');
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}
export function openKey(secret, sealed) {
  const k = cipherKey(secret); if (!k) throw new Error('pos_secret_missing');
  const [v, iv, tag, ct] = String(sealed || '').split(':');
  if (v !== 'v1') throw new Error('pos_key_unreadable');
  const t = Buffer.from(tag || '', 'base64');
  if (t.length !== 16) throw new Error('pos_key_unreadable');
  const d = createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAuthTag(t);
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/** Nur https; http ausschließlich für lokale Tests (allowLocalHttp) auf 127.0.0.1/localhost. Keine Zugangsdaten, kein Pfad, keine Abfrage. */
export function normalizeBaseUrl(value, allowLocalHttp = false) {
  let u; try { u = new URL(String(value || '').trim()); } catch { return null; }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (allowLocalHttp && local && u.protocol === 'http:'))) return null;
  if (u.username || u.password || u.search || u.hash || !['', '/'].includes(u.pathname)) return null;
  return u.origin;
}

const usernameFrom = (first, last) => (`${first}.${last}`.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 30) || 'mitarbeiter');

export function registerPosSync({ route, db, needAdmin, HttpError, bad, notFound, pos = {} }) {
  const secret = pos.secret, allowLocalHttp = !!pos.allowLocalHttp, doFetch = pos.fetch || globalThis.fetch;
  const company = (id) => { const c = db.prepare('SELECT id, name, active FROM companies WHERE id = ?').get(Number(id)); if (!c) throw notFound(); return c; };
  const conn = (cid) => db.prepare('SELECT * FROM pos_connections WHERE company_id = ?').get(cid);
  const roleMap = (c) => { try { const m = JSON.parse(c?.role_map || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
  const view = (c) => {
    const k = conn(c.id);
    return { company_id: c.id, company_name: c.name, base_url: k?.base_url || '', key_set: !!k?.key_enc, enabled: !!k?.enabled, role_map: roleMap(k), last_ok_at: k?.last_ok_at || null, last_error: k?.last_error || null, last_sync_at: k?.last_sync_at || null,
      secret_ready: !!cipherKey(secret),
      branches: db.prepare('SELECT id, name, pos_store_id FROM branches WHERE company_id = ? AND active = 1 ORDER BY name').all(c.id),
      linked_staff: db.prepare('SELECT COUNT(*) AS n FROM users WHERE pos_company_id = ? AND active = 1').get(c.id).n };
  };

  // Ein Abruf beim POS. Fehlertexte enthalten nie den Schlüssel und nie die Antwort des POS.
  async function call(cid, path, { method = 'GET', body } = {}) {
    const k = conn(cid);
    if (!k?.base_url || !k.key_enc) throw new HttpError(409, 'pos_not_configured', 'POS-Adresse und Schlüssel fehlen');
    let key; try { key = openKey(secret, k.key_enc); } catch { throw new HttpError(409, 'pos_secret_missing', 'Server-Geheimnis POS_KEY_SECRET fehlt oder passt nicht zum gespeicherten Schlüssel'); }
    const fail = (status, code, msg) => { db.prepare('UPDATE pos_connections SET last_error = ? WHERE company_id = ?').run(`${now()} ${code}`, cid); return new HttpError(status, code, msg); };
    let res;
    try {
      res = await doFetch(`${k.base_url}/api/academy/v1${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch { throw fail(502, 'pos_unreachable', 'POS nicht erreichbar. Die Academy arbeitet weiter; später erneut versuchen.'); }
    if (res.status === 401) throw fail(502, 'pos_key', 'POS lehnt den Schlüssel ab (gesperrt oder falsch)');
    if (res.status === 403) throw fail(502, 'pos_disabled', 'Im POS ist die Academy-Schnittstelle oder diese Datenart ausgeschaltet');
    if (res.status === 429) throw fail(502, 'pos_rate', 'POS meldet zu viele Abrufe. Bitte später erneut versuchen.');
    if (!res.ok) throw fail(502, 'pos_error', `POS antwortet mit Fehler ${res.status}`);
    let data;
    try { const text = await res.text(); if (text.length > MAX_BODY) throw new Error('big'); data = JSON.parse(text); } catch { throw fail(502, 'pos_response', 'Antwort des POS nicht lesbar'); }
    db.prepare('UPDATE pos_connections SET last_ok_at = ?, last_error = NULL WHERE company_id = ?').run(now(), cid);
    return data;
  }
  const info = async (cid) => {
    const d = await call(cid, '/info');
    if (!Array.isArray(d?.stores)) throw new HttpError(502, 'pos_response', 'Antwort des POS nicht lesbar');
    return { stores: d.stores.filter((s) => Number.isInteger(s?.id)).map((s) => ({ id: s.id, name: String(s.name ?? '').slice(0, 80) })), data: { staff: !!d.data?.staff, shifts: !!d.data?.shifts, stock: !!d.data?.stock, training: !!d.data?.training } };
  };

  route('GET', '/api/pos/connections', (ctx) => { needAdmin(ctx); return db.prepare('SELECT id, name, active FROM companies WHERE active = 1 ORDER BY name').all().map(view); });

  route('PUT', '/api/pos/connections/:company', (ctx) => {
    const u = needAdmin(ctx), c = company(ctx.params.company), b = ctx.body, old = conn(c.id);
    const base = b.base_url !== undefined ? normalizeBaseUrl(b.base_url, allowLocalHttp) : old?.base_url;
    if (!base) throw bad('base_url', 'POS-Adresse muss mit https:// beginnen (nur Adresse, ohne Pfad)');
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') throw bad('enabled');
    let keyEnc = old?.key_enc || null;
    if (b.key !== undefined && b.key !== '') {
      if (typeof b.key !== 'string' || !/^fha_[A-Za-z0-9_-]{16,200}$/.test(b.key)) throw bad('key', 'Schlüssel hat nicht die Form fha_…');
      if (!cipherKey(secret)) throw new HttpError(409, 'pos_secret_missing', 'Auf dem Server fehlt POS_KEY_SECRET (mindestens 32 Zeichen). Ohne das wird kein Schlüssel gespeichert.');
      keyEnc = sealKey(secret, b.key);
    }
    if (old && base !== old.base_url && !(b.key !== undefined && b.key !== '')) keyEnc = null; // neue Adresse: alter Schlüssel wird nie dorthin geschickt
    const rm = b.role_map !== undefined ? b.role_map : roleMap(old);
    if (typeof rm !== 'object' || rm === null || Array.isArray(rm) || Object.keys(rm).length > 40 || Object.entries(rm).some(([k, v]) => k.length > 60 || !ROLES.includes(v))) throw bad('role_map', 'Rollen-Zuordnung ungültig');
    const enabled = (b.enabled ?? !!old?.enabled) && !!keyEnc ? 1 : 0;
    db.prepare(`INSERT INTO pos_connections (company_id, base_url, key_enc, enabled, role_map, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(company_id) DO UPDATE SET base_url = excluded.base_url, key_enc = excluded.key_enc, enabled = excluded.enabled, role_map = excluded.role_map, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(c.id, base, keyEnc, enabled, JSON.stringify(rm), u.id, now());
    audit(db, { actor: u.id, action: 'pos_connection', entity: 'company', id: c.id, payload: { enabled: !!enabled, key_changed: b.key !== undefined && b.key !== '', url_changed: !old || base !== old.base_url } });
    return view(c);
  });

  route('POST', '/api/pos/connections/:company/test', async (ctx) => {
    needAdmin(ctx); const c = company(ctx.params.company);
    const i = await info(c.id);
    return { ok: true, ...i, connection: view(c) };
  });

  // Filiale ↔ POS-Filiale. Nur Filialen, die das POS für diesen Schlüssel nennt; jede POS-Filiale höchstens einmal.
  route('PUT', '/api/branches/:id/pos-store', async (ctx) => {
    const u = needAdmin(ctx);
    const br = db.prepare('SELECT id, company_id, pos_store_id FROM branches WHERE id = ? AND active = 1').get(Number(ctx.params.id));
    if (!br) throw notFound();
    const v = ctx.body.pos_store_id;
    if (v !== null) {
      if (!Number.isInteger(v)) throw bad('pos_store_id');
      const i = await info(br.company_id);
      if (!i.stores.some((s) => s.id === v)) throw bad('pos_store_id', 'Diese POS-Filiale gehört nicht zum Schlüssel der Gesellschaft');
      if (db.prepare('SELECT 1 FROM branches WHERE company_id = ? AND pos_store_id = ? AND id <> ?').get(br.company_id, v, br.id)) throw new HttpError(409, 'duplicate', 'POS-Filiale ist schon einer anderen Filiale zugeordnet');
    }
    db.prepare('UPDATE branches SET pos_store_id = ? WHERE id = ?').run(v, br.id);
    audit(db, { actor: u.id, branch: br.id, action: 'pos_store', entity: 'branch', id: br.id, payload: { from: br.pos_store_id, to: v } });
    return { ok: true };
  });

  // --- Mitarbeiter-Abgleich -------------------------------------------------------------
  const TOP = ['manager', 'shift_lead', 'trainer', 'employee'];
  const topRole = (roles) => TOP.find((r) => roles.includes(r)) || null;
  // Was der Abgleich an den Rollen einer Person ändert – eine Quelle für Vorschau und Ausführung. Nur aktive Filialen mit
  // POS-Zuordnung werden angefasst. Ohne Zuordnung der POS-Rolle bleiben vorhandene Rollen; nur Filialen kommen dazu
  // (als Mitarbeiter) oder fallen weg.
  function roleDiff(cid, userId, a) {
    const has = (br) => db.prepare('SELECT role FROM memberships WHERE user_id = ? AND branch_id = ?').all(userId, br).map((m) => m.role).sort((x, y) => TOP.indexOf(x) - TOP.indexOf(y));
    return db.prepare('SELECT id, name FROM branches WHERE company_id = ? AND active = 1 AND pos_store_id IS NOT NULL ORDER BY id').all(cid).map((b) => {
      const from = has(b.id);
      const to = !a.branches.includes(b.id) ? [] : !a.role ? (from.length ? from : ['employee']) : ['shift_lead', 'trainer'].includes(a.role) ? [a.role, 'employee'] : [a.role];
      return { branch_id: b.id, branch: b.name, from: topRole(from), to: topRole(to), from_roles: from, to_roles: to };
    }).filter((d) => d.from_roles.join() !== d.to_roles.join());
  }
  async function staffPlan(cid) {
    const k = conn(cid);
    if (!k?.enabled) throw new HttpError(409, 'pos_not_enabled', 'POS-Anbindung dieser Gesellschaft ist ausgeschaltet');
    const d = await call(cid, '/staff');
    if (!Array.isArray(d?.staff) || d.staff.length > 5000) throw new HttpError(502, 'pos_response', 'Antwort des POS nicht lesbar');
    // Ungültige Kennung: abbrechen statt still verwerfen – sonst würde das zugehörige Konto fälschlich gesperrt
    if (d.staff.some((s) => typeof s?.staffRef !== 'string' || !/^[\w.:-]{6,120}$/.test(s.staffRef))) throw new HttpError(502, 'pos_response', 'POS liefert eine ungültige Mitarbeiter-Kennung. Es wurde nichts geändert.');
    const storeToBranch = new Map(db.prepare('SELECT id, pos_store_id FROM branches WHERE company_id = ? AND active = 1 AND pos_store_id IS NOT NULL').all(cid).map((b) => [b.pos_store_id, b.id]));
    const map = roleMap(k), seen = new Set(), active = [];
    for (const s of d.staff) {
      if (seen.has(s.staffRef)) continue; // doppelte Kennung: erster Eintrag gilt
      seen.add(s.staffRef);
      if (s.active !== true) continue;
      const branches = [...new Set((Array.isArray(s.storeIds) ? s.storeIds : []).map((id) => storeToBranch.get(id)).filter(Boolean))];
      const posRole = String(s.role ?? '').slice(0, 60);
      active.push({ staff_ref: s.staffRef, first: String(s.firstName ?? '').trim().slice(0, 40), last: String(s.lastName ?? '').trim().slice(0, 40), pos_role: posRole, role: ROLES.includes(map[posRole]) ? map[posRole] : null, branches });
    }
    const byRef = new Map(active.map((a) => [a.staff_ref, a]));
    const linked = db.prepare('SELECT id, pos_staff_ref, active, is_admin, display_name, pos_deactivated_at FROM users WHERE pos_company_id = ?').all(cid);
    const plan = { update: [], fresh: [], lock: [], locks: [], protected: [], conflicts: [], locked_matches: [], linked_active: 0, no_branch: 0, pos_roles: [...new Set(active.map((a) => a.pos_role).filter(Boolean))].sort(), role_map: map };
    const linkedRefs = new Set();
    for (const u of linked) {
      linkedRefs.add(u.pos_staff_ref);
      const a = byRef.get(u.pos_staff_ref);
      // Betreiber und Gesellschafts-Admins fasst der Abgleich nie an (weder ändern noch sperren)
      if (u.is_admin || db.prepare('SELECT 1 FROM company_admins WHERE user_id = ?').get(u.id)) { plan.protected.push(u.id); continue; }
      // Konto hat inzwischen Rollen in einer anderen Gesellschaft: überspringen und melden statt den ganzen Abgleich abzubrechen
      if (db.prepare('SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = ? AND b.company_id <> ?').get(u.id, cid)) { plan.conflicts.push(u.id); continue; }
      const posLocked = !u.active && !!u.pos_deactivated_at, manualLocked = !u.active && !u.pos_deactivated_at;
      if (u.active) plan.linked_active++;
      if (a && a.branches.length) {
        plan.update.push({ ...a, user_id: u.id, reactivate: posLocked, manual_locked: manualLocked, changes: roleDiff(cid, u.id, a), old_name: u.display_name });
      } else if (u.active) { plan.lock.push(u.id); plan.locks.push({ user_id: u.id, name: u.display_name }); } // fehlt im POS, dort deaktiviert oder ohne zugeordnete Filiale
    }
    const lockedUnlinked = db.prepare(`SELECT DISTINCT u.id, u.display_name FROM users u JOIN memberships m ON m.user_id = u.id JOIN branches b ON b.id = m.branch_id
      WHERE b.company_id = ? AND u.active = 0 AND u.pos_deactivated_at IS NOT NULL AND u.pos_staff_ref IS NULL ORDER BY u.id`).all(cid);
    for (const a of active) {
      if (linkedRefs.has(a.staff_ref)) continue;
      if (!a.branches.length) { plan.no_branch++; continue; }
      // Vom POS gesperrtes Konto gleichen Namens ohne Verknüpfung (z. B. nach Gesellschaftswechsel): melden; anlegen nur ausdrücklich je Person
      const old = name(a) && lockedUnlinked.find((u) => u.display_name.trim().toLowerCase() === name(a).toLowerCase());
      if (old) plan.locked_matches.push({ ...a, user_id: old.id, name: old.display_name }); else plan.fresh.push(a);
    }
    return plan;
  }
  const name = (a) => `${a.first} ${a.last}`.trim().slice(0, 80);

  route('GET', '/api/pos/connections/:company/staff', async (ctx) => {
    needAdmin(ctx); const c = company(ctx.params.company);
    const p = await staffPlan(c.id);
    return { update: p.update.length, lock: p.lock.length, locks: p.locks, no_branch: p.no_branch, linked_active: p.linked_active, protected: p.protected.length, conflicts: p.conflicts, locked_matches: p.locked_matches.map((m) => ({ staff_ref: m.staff_ref, user_id: m.user_id, name: m.name })),
      reactivate: p.update.filter((a) => a.reactivate).length, pos_roles: p.pos_roles, role_map: p.role_map,
      // Jeden Wechsel je Person und Filiale sichtbar machen (Filial- und Rollenverlust, Hochstufung zur Leitung), bevor abgeglichen wird
      role_changes: p.update.flatMap((a) => a.changes.map((d) => ({ user_id: a.user_id, name: name(a) || a.old_name, ...d }))),
      fresh: p.fresh.map((a) => ({ staff_ref: a.staff_ref, name: name(a) || 'Mitarbeiter', pos_role: a.pos_role, role: a.role || 'employee', branch_ids: a.branches })),
      // vorhandene Konten der Gesellschaft ohne POS-Verknüpfung – die Zentrale ordnet zu, es wird nichts geraten
      unlinked: db.prepare(`SELECT DISTINCT u.id, u.display_name, u.username FROM users u JOIN memberships m ON m.user_id = u.id JOIN branches b ON b.id = m.branch_id
        WHERE b.company_id = ? AND u.active = 1 AND u.is_admin = 0 AND u.pos_staff_ref IS NULL AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM memberships m2 JOIN branches b2 ON b2.id = m2.branch_id WHERE m2.user_id = u.id AND b2.company_id <> ?) ORDER BY u.display_name`).all(c.id, c.id) };
  });

  route('POST', '/api/pos/connections/:company/staff/sync', async (ctx) => {
    const actor = needAdmin(ctx), c = company(ctx.params.company), b = ctx.body;
    const links = Array.isArray(b.links) ? b.links : [], create = b.create === 'all' ? 'all' : (Array.isArray(b.create) ? b.create.map(String) : []), anyway = Array.isArray(b.create_anyway) ? b.create_anyway.map(String) : [];
    if (links.length > 500 || (create !== 'all' && create.length > 500) || anyway.length > 500) throw bad('size');
    const p = await staffPlan(c.id);
    // Schutz vor Massensperre (falscher Schlüssel-Umfang, leere Liste, fehlende Filialzuordnung): nur mit ausdrücklicher Bestätigung
    const mass = p.lock.length > 0 && (p.lock.length === p.linked_active || (p.lock.length > 3 && p.lock.length * 2 > p.linked_active));
    if (mass && b.confirm_mass_lock !== true) throw new HttpError(409, 'mass_lock', `Der Abgleich würde ${p.lock.length} von ${p.linked_active} Konten sperren. Bitte im POS und bei der Filialzuordnung prüfen und ausdrücklich bestätigen.`);
    // „Trotzdem neu anlegen“: nur einzeln genannte Personen, nie über create: 'all'
    const forced = p.locked_matches.filter((m) => anyway.includes(m.staff_ref)), matches = p.locked_matches.filter((m) => !forced.includes(m)).map((m) => m.user_id);
    const freshByRef = new Map(p.fresh.map((a) => [a.staff_ref, a]));
    const out = { created: 0, linked: 0, updated: 0, locked: 0, reactivated: 0, invites: [] };
    const taken = new Set(db.prepare('SELECT username FROM users').all().map((u) => u.username.toLowerCase()));
    tx(db, () => {
      const setRoles = (userId, a) => {
        for (const d of roleDiff(c.id, userId, a)) {
          db.prepare('DELETE FROM memberships WHERE user_id = ? AND branch_id = ?').run(userId, d.branch_id);
          for (const r of d.to_roles) db.prepare('INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(userId, d.branch_id, r);
        }
      };
      const linkLoss = [];
      // 1) vorhandene Konten verknüpfen (nur Konten ausschließlich dieser Gesellschaft, nie Betreiber oder Gesellschafts-Admins)
      for (const l of links) {
        const a = freshByRef.get(String(l?.staff_ref)), uid = Number(l?.user_id);
        const t = db.prepare(`SELECT u.id, u.display_name FROM users u WHERE u.id = ? AND u.active = 1 AND u.is_admin = 0 AND u.pos_staff_ref IS NULL
          AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = u.id AND b.company_id <> ?)
          AND EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = u.id AND b.company_id = ?)`).get(uid, c.id, c.id);
        if (!a || !t) throw bad('link', 'Zuordnung ungültig: Konto oder POS-Mitarbeiter passt nicht zu dieser Gesellschaft');
        for (const d of roleDiff(c.id, t.id, a)) if (d.from_roles.some((r) => !d.to_roles.includes(r))) linkLoss.push(`${t.display_name} – ${d.branch}: ${d.from_roles.map((r) => ROLE_DE[r]).join(', ')} → ${d.to_roles.map((r) => ROLE_DE[r]).join(', ') || 'kein Zugang'}`);
        db.prepare('UPDATE users SET pos_company_id = ?, pos_staff_ref = ?, display_name = COALESCE(NULLIF(?, \'\'), display_name) WHERE id = ?').run(c.id, a.staff_ref, name(a), t.id);
        setRoles(t.id, a); freshByRef.delete(a.staff_ref); out.linked++;
      }
      // Welche Konten zugeordnet werden, steht erst jetzt fest: Verluste nennen und nur mit ausdrücklicher Bestätigung ausführen (Abbruch = nichts gespeichert)
      if (linkLoss.length && b.confirm_link_loss !== true) throw new HttpError(409, 'link_role_loss', `Durch die Zuordnung gehen Rollen verloren: ${linkLoss.join('; ')}`);
      // 2) neue Konten nur für ausdrücklich gewählte (oder alle) – Zugang per Einladungscode, kein Passwort vom System
      for (const a of [...freshByRef.values(), ...forced]) {
        if (!forced.includes(a) && create !== 'all' && !create.includes(a.staff_ref)) continue;
        const base = usernameFrom(a.first, a.last); let username = base, n = 1;
        while (username.length < 3 || taken.has(username)) username = `${base}${++n}`;
        taken.add(username);
        const id = Number(db.prepare('INSERT INTO users (username, display_name, password_hash, created_by, pos_company_id, pos_staff_ref) VALUES (?,?,NULL,?,?,?)').run(username, name(a) || 'Mitarbeiter', actor.id, c.id, a.staff_ref).lastInsertRowid);
        setRoles(id, { ...a, role: a.role || 'employee' });
        out.invites.push({ user_id: id, username, ...issueInvite(db, id, 'invite', actor.id) }); out.created++;
      }
      // 3) verknüpfte Konten aktualisieren. Vom POS gesperrte kommen zurück; von der Leitung von Hand gesperrte bleiben gesperrt.
      for (const a of p.update) {
        db.prepare("UPDATE users SET display_name = COALESCE(NULLIF(?, ''), display_name), active = CASE WHEN ? THEN 1 ELSE active END, pos_deactivated_at = NULL WHERE id = ?").run(name(a), a.reactivate ? 1 : 0, a.user_id);
        setRoles(a.user_id, a); if (a.reactivate) out.reactivated++; else out.updated++;
      }
      // 4) fehlt im POS, dort deaktiviert oder ohne zugeordnete Filiale → sperren (Vorgabe des POS); Löschung nach Frist folgt gesondert
      for (const id of p.lock) {
        db.prepare('UPDATE users SET active = 0, pos_deactivated_at = ? WHERE id = ?').run(now(), id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        db.prepare('UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(now(), id);
        db.prepare("UPDATE task_occurrences SET assigned_to = NULL, assignment_mode = NULL WHERE assigned_to = ? AND status IN ('open','rework')").run(id);
        out.locked++;
      }
      db.prepare('UPDATE pos_connections SET last_sync_at = ? WHERE company_id = ?').run(now(), c.id);
      audit(db, { actor: actor.id, action: 'pos_staff_sync', entity: 'company', id: c.id, payload: { created: out.created, linked: out.linked, updated: out.updated, locked: out.locked, reactivated: out.reactivated, no_branch: p.no_branch, locked_ids: p.lock, conflict_ids: p.conflicts, locked_match_ids: matches, created_despite_locked_ids: forced.map((m) => m.user_id), protected: p.protected.length } });
    });
    return { ...out, no_branch: p.no_branch, conflicts: p.conflicts, locked_matches: matches, protected: p.protected.length };
  });

  // Falsche Verknüpfung lösen (Konto bleibt bestehen, Rollen unverändert; eine POS-Sperre hebt weiter nur die Zentrale auf)
  route('POST', '/api/pos/staff/:user/unlink', (ctx) => {
    const actor = needAdmin(ctx), id = Number(ctx.params.user);
    const u = db.prepare('SELECT id, pos_company_id FROM users WHERE id = ? AND pos_staff_ref IS NOT NULL').get(id);
    if (!u) throw notFound();
    db.prepare('UPDATE users SET pos_company_id = NULL, pos_staff_ref = NULL WHERE id = ?').run(id);
    audit(db, { actor: actor.id, action: 'pos_staff_unlink', entity: 'user', id, payload: { company_id: u.pos_company_id } });
    return { ok: true };
  });
}
