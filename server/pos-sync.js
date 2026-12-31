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

/** Kennzeichen der zu sperrenden Konten: Die Bestätigung gilt nur für genau die gesehene Liste. */
const lockToken = (ids) => createHash('sha256').update([...ids].sort((a, b) => a - b).join(',')).digest('hex').slice(0, 24);

export function registerPosSync({ route, db, needAdmin, HttpError, bad, notFound, pos = {} }) {
  const secret = pos.secret, allowLocalHttp = !!pos.allowLocalHttp, doFetch = pos.fetch || globalThis.fetch;
  const company = (id) => { const c = db.prepare('SELECT id, name, active FROM companies WHERE id = ?').get(Number(id)); if (!c) throw notFound(); return c; };
  const conn = (cid) => db.prepare('SELECT * FROM pos_connections WHERE company_id = ?').get(cid);
  const roleMap = (c) => { try { const m = JSON.parse(c?.role_map || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
  const view = (c) => {
    const k = conn(c.id);
    return { company_id: c.id, company_name: c.name, base_url: k?.base_url || '', key_set: !!k?.key_enc, enabled: !!k?.enabled, role_map: roleMap(k), last_ok_at: k?.last_ok_at || null, last_error: k?.last_error || null, last_sync_at: k?.last_sync_at || null, auto_sync: k ? !!k.auto_sync : true, auto_at: k?.auto_at || null, auto_note: k?.auto_note || null,
      secret_ready: !!cipherKey(secret),
      branches: db.prepare('SELECT id, name, pos_store_id FROM branches WHERE company_id = ? AND active = 1 ORDER BY name').all(c.id),
      linked_staff: db.prepare('SELECT COUNT(*) AS n FROM users WHERE pos_company_id = ? AND active = 1').get(c.id).n };
  };

  // Ein Abruf beim POS. Fehlertexte enthalten nie den Schlüssel und nie die Antwort des POS.
  // raw: fachliche Ablehnungen des POS (400/404/409/422) kommen als { status } zurück statt als Fehler (für Zählvorschlag und Schulungsstand).
  async function call(cid, path, { method = 'GET', body, raw = false } = {}) {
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
    if (raw && [400, 404, 409, 422].includes(res.status)) return { status: res.status, data: null };
    if (!res.ok) throw fail(502, 'pos_error', `POS antwortet mit Fehler ${res.status}`);
    let data;
    try { const text = await res.text(); if (text.length > MAX_BODY) throw new Error('big'); data = JSON.parse(text); } catch { throw fail(502, 'pos_response', 'Antwort des POS nicht lesbar'); }
    // Vertrag: jede Leseantwort trägt version 1 – eine andere Fassung wird nicht geraten, sondern abgelehnt
    if (method === 'GET' && data?.version !== 1) throw fail(502, 'pos_version', 'POS liefert eine unbekannte Fassung der Schnittstelle');
    // Während des Abrufs abgeschaltet, umgezogen oder neuer Schlüssel: Antwort verwerfen
    const k2 = conn(cid);
    if (!k2 || k2.base_url !== k.base_url || k2.key_enc !== k.key_enc || (k.enabled && !k2.enabled)) throw new HttpError(409, 'pos_changed', 'Die POS-Verbindung wurde während des Abrufs geändert. Es wurde nichts übernommen.');
    db.prepare('UPDATE pos_connections SET last_ok_at = ?, last_error = NULL WHERE company_id = ?').run(now(), cid);
    return raw ? { status: res.status, data } : data;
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
    if (b.auto_sync !== undefined && typeof b.auto_sync !== 'boolean') throw bad('auto_sync');
    let keyEnc = old?.key_enc || null;
    if (b.key !== undefined && b.key !== '') {
      if (typeof b.key !== 'string' || !/^fha_[A-Za-z0-9_-]{16,200}$/.test(b.key)) throw bad('key', 'Schlüssel hat nicht die Form fha_…');
      if (!cipherKey(secret)) throw new HttpError(409, 'pos_secret_missing', 'Auf dem Server fehlt POS_KEY_SECRET (mindestens 32 Zeichen). Ohne das wird kein Schlüssel gespeichert.');
      keyEnc = sealKey(secret, b.key);
    }
    if (old && base !== old.base_url && !(b.key !== undefined && b.key !== '')) keyEnc = null; // neue Adresse: alter Schlüssel wird nie dorthin geschickt
    // Nur ausdrücklich genannte POS-Rollen ändern (null = Zuordnung entfernen). Nicht genannte bleiben, auch wenn ein zweites Fenster sie nicht kennt.
    const want = b.role_map ?? {}, before = new Map(Object.entries(roleMap(old))), merged = new Map(before);
    if (typeof want !== 'object' || Array.isArray(want) || Object.entries(want).some(([k, v]) => !k || k.length > 60 || (v !== null && !ROLES.includes(v)))) throw bad('role_map', 'Rollen-Zuordnung ungültig');
    for (const [k, v] of Object.entries(want)) if (v === null) merged.delete(k); else merged.set(k, v);
    if (merged.size > 200) throw bad('role_map', 'Zu viele Rollen-Zuordnungen');
    const rm = Object.fromEntries(merged), roleChanges = Object.keys(want).filter((k) => before.get(k) !== merged.get(k)).map((k) => ({ pos_role: k, from: before.get(k) ?? null, to: merged.get(k) ?? null }));
    const enabled = (b.enabled ?? !!old?.enabled) && !!keyEnc ? 1 : 0;
    db.prepare(`INSERT INTO pos_connections (company_id, base_url, key_enc, enabled, role_map, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(company_id) DO UPDATE SET base_url = excluded.base_url, key_enc = excluded.key_enc, enabled = excluded.enabled, role_map = excluded.role_map, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(c.id, base, keyEnc, enabled, JSON.stringify(rm), u.id, now());
    if (b.auto_sync !== undefined) db.prepare('UPDATE pos_connections SET auto_sync = ? WHERE company_id = ?').run(b.auto_sync ? 1 : 0, c.id);
    audit(db, { actor: u.id, action: 'pos_connection', entity: 'company', id: c.id, payload: { enabled: !!enabled, auto_sync: b.auto_sync, key_changed: b.key !== undefined && b.key !== '', url_changed: !old || base !== old.base_url, ...(roleChanges.length ? { role_map_changes: roleChanges } : {}) } });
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
  // (als Mitarbeiter) oder fallen weg. Ausnahme: Wer aus der POS-Sperre zurückkommt (unmapped_return), ist ohne Zuordnung nur Mitarbeiter –
  // in allen Filialen der Gesellschaft. Leitungsrechte in nicht gekoppelten Filialen kann der Betreiber dabei je Filiale ausdrücklich belassen (keep);
  // der automatische Abgleich entscheidet das nie selbst, er lässt das Konto gesperrt und meldet es.
  function roleDiff(cid, userId, a) {
    const has = (br) => db.prepare('SELECT role FROM memberships WHERE user_id = ? AND branch_id = ?').all(userId, br).map((m) => m.role).sort((x, y) => TOP.indexOf(x) - TOP.indexOf(y));
    return db.prepare('SELECT id, name, (active = 1 AND pos_store_id IS NOT NULL) AS coupled FROM branches WHERE company_id = ? ORDER BY id').all(cid).map((b) => {
      const from = has(b.id);
      if (!b.coupled) {
        const to = a.unmapped_return && from.length && !a.keep?.includes(b.id) ? ['employee'] : from;
        return { branch_id: b.id, branch: b.name, from: topRole(from), to: topRole(to), from_roles: from, to_roles: to, uncoupled: true };
      }
      const to = !a.branches.includes(b.id) ? [] : !a.role ? (from.length && !a.unmapped_return ? from : ['employee']) : ['shift_lead', 'trainer'].includes(a.role) ? [a.role, 'employee'] : [a.role];
      return { branch_id: b.id, branch: b.name, from: topRole(from), to: topRole(to), from_roles: from, to_roles: to };
    }).filter((d) => d.from_roles.join() !== d.to_roles.join());
  }
  const uncoupledLoss = (cid, a) => (a.unmapped_return ? roleDiff(cid, a.user_id, a).filter((d) => d.uncoupled) : []);
  async function staffPlan(cid) {
    const k = conn(cid);
    if (!k?.enabled) throw new HttpError(409, 'pos_not_enabled', 'POS-Anbindung dieser Gesellschaft ist ausgeschaltet');
    const d = await call(cid, '/staff');
    if (!Array.isArray(d?.staff) || d.staff.length > 5000) throw new HttpError(502, 'pos_response', 'Antwort des POS nicht lesbar');
    // Ungültige Kennung: abbrechen statt still verwerfen – sonst würde das zugehörige Konto fälschlich gesperrt
    if (d.staff.some((s) => typeof s?.staffRef !== 'string' || !/^[\w.:-]{6,120}$/.test(s.staffRef))) throw new HttpError(502, 'pos_response', 'POS liefert eine ungültige Mitarbeiter-Kennung. Es wurde nichts geändert.');
    // Dasselbe gilt für Angaben in falscher Form: active muss true/false sein, aktive Personen brauchen eine Liste von Filialnummern
    if (d.staff.some((s) => typeof s.active !== 'boolean' || (s.active && !(Array.isArray(s.storeIds) && s.storeIds.every(Number.isInteger))))) throw new HttpError(502, 'pos_response', 'POS liefert unlesbare Mitarbeiter-Angaben. Es wurde nichts geändert.');
    // Doppelte Kennung: Es ist nicht erkennbar, welcher Eintrag stimmt – ganz abbrechen, bevor Konten oder Rechte geändert werden
    if (new Set(d.staff.map((s) => s.staffRef)).size !== d.staff.length) throw new HttpError(502, 'pos_response', 'POS liefert eine Mitarbeiter-Kennung doppelt. Es wurde nichts geändert. Bitte im POS prüfen.');
    const storeToBranch = new Map(db.prepare('SELECT id, pos_store_id FROM branches WHERE company_id = ? AND active = 1 AND pos_store_id IS NOT NULL').all(cid).map((b) => [b.pos_store_id, b.id]));
    const map = roleMap(k), active = [];
    for (const s of d.staff) {
      if (s.active !== true) continue;
      const branches = [...new Set(s.storeIds.map((id) => storeToBranch.get(id)).filter(Boolean))];
      const posRole = String(s.role ?? '').slice(0, 60);
      active.push({ staff_ref: s.staffRef, first: String(s.firstName ?? '').trim().slice(0, 40), last: String(s.lastName ?? '').trim().slice(0, 40), pos_role: posRole, role: ROLES.includes(map[posRole]) ? map[posRole] : null, branches });
    }
    const byRef = new Map(active.map((a) => [a.staff_ref, a]));
    const linked = db.prepare('SELECT id, pos_staff_ref, active, is_admin, display_name, pos_deactivated_at, pos_lock_exempt, manual_locked_at FROM users WHERE pos_company_id = ?').all(cid);
    const plan = { update: [], fresh: [], lock: [], locks: [], mark: [], protected: [], conflicts: [], locked_matches: [], linked_active: 0, no_branch: 0, exempt: 0, pos_roles: [...new Set(active.map((a) => a.pos_role).filter(Boolean))].sort(), role_map: map };
    const linkedRefs = new Set();
    for (const u of linked) {
      linkedRefs.add(u.pos_staff_ref);
      const a = byRef.get(u.pos_staff_ref);
      // Betreiber und Gesellschafts-Admins fasst der Abgleich nie an (weder ändern noch sperren)
      if (u.is_admin || db.prepare('SELECT 1 FROM company_admins WHERE user_id = ?').get(u.id)) { plan.protected.push(u.id); continue; }
      // Konto hat inzwischen Rollen in einer anderen Gesellschaft: überspringen und melden statt den ganzen Abgleich abzubrechen
      if (db.prepare('SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = ? AND b.company_id <> ?').get(u.id, cid)) { plan.conflicts.push(u.id); continue; }
      // Ältere Handsperren ohne Zeitpunkt: gesperrt ohne POS-Markierung
      const manualLocked = !u.active && (!!u.manual_locked_at || !u.pos_deactivated_at), posLocked = !u.active && !manualLocked;
      if (u.active) plan.linked_active++;
      if (a && a.branches.length) {
        // Leitungsrechte in einer Filiale, in der die Person sie noch nicht hat (auch wenn sie anderswo schon Leitung ist)
        // POS-Sperre endet, aber die POS-Rolle ist nicht zugeordnet: nie die alten Rechte zurückgeben, auch nicht hinter einer Handsperre
        a.unmapped_return = !u.active && !!u.pos_deactivated_at && !a.role;
        const changes = roleDiff(cid, u.id, a).map((d) => ({ ...d, new_lead: d.to_roles.includes('manager') && !d.from_roles.includes('manager') }));
        plan.update.push({ ...a, user_id: u.id, reactivate: posLocked, manual_locked: manualLocked, changes, new_lead: changes.some((d) => d.new_lead), old_name: u.display_name });
      } else if (u.active && u.pos_lock_exempt) plan.exempt++; // Zentrale hat ausdrücklich freigegeben: gilt, bis die Person wieder im POS steht
      else if (u.active) { plan.lock.push(u.id); plan.locks.push({ user_id: u.id, name: u.display_name }); } // fehlt im POS, dort deaktiviert oder ohne zugeordnete Filiale
      else if (!u.pos_deactivated_at) plan.mark.push(u.id); // schon von Hand gesperrt: nur merken, dass auch das POS sperrt
    }
    const lockedUnlinked = db.prepare(`SELECT DISTINCT u.id, u.display_name FROM users u JOIN memberships m ON m.user_id = u.id JOIN branches b ON b.id = m.branch_id
      WHERE b.company_id = ? AND u.active = 0 AND u.deleted_at IS NULL AND u.pos_staff_ref IS NULL ORDER BY u.id`).all(cid);
    for (const a of active) {
      if (linkedRefs.has(a.staff_ref)) continue;
      if (!a.branches.length) { plan.no_branch++; continue; }
      // Gesperrtes Konto (vom POS oder von Hand) gleichen Namens ohne Verknüpfung (z. B. nach Gesellschaftswechsel): melden; anlegen nur ausdrücklich je Person
      const old = name(a) && lockedUnlinked.find((u) => u.display_name.trim().toLowerCase() === name(a).toLowerCase());
      if (old) plan.locked_matches.push({ ...a, user_id: old.id, name: old.display_name }); else plan.fresh.push(a);
    }
    return plan;
  }
  const name = (a) => `${a.first} ${a.last}`.trim().slice(0, 80);

  route('GET', '/api/pos/connections/:company/staff', async (ctx) => {
    needAdmin(ctx); const c = company(ctx.params.company);
    const p = await staffPlan(c.id);
    return { update: p.update.length, lock: p.lock.length, locks: p.locks, lock_token: lockToken(p.lock), exempt: p.exempt, no_branch: p.no_branch, linked_active: p.linked_active, protected: p.protected.length, conflicts: p.conflicts, locked_matches: p.locked_matches.map((m) => ({ staff_ref: m.staff_ref, user_id: m.user_id, name: m.name })),
      reactivate: p.update.filter((a) => a.reactivate).length, unmapped_returns: p.update.filter((a) => a.unmapped_return).map((a) => ({ user_id: a.user_id, name: name(a) || a.old_name, pos_role: a.pos_role })), pos_roles: p.pos_roles, role_map: p.role_map,
      // Jeden Wechsel je Person und Filiale sichtbar machen (Filial- und Rollenverlust, Hochstufung zur Leitung), bevor abgeglichen wird
      role_changes: p.update.flatMap((a) => a.changes.map((d) => ({ user_id: a.user_id, name: name(a) || a.old_name, ...d }))),
      fresh: p.fresh.map((a) => ({ staff_ref: a.staff_ref, name: name(a) || 'Mitarbeiter', pos_role: a.pos_role, role: a.role || 'employee', branch_ids: a.branches })),
      // vorhandene Konten der Gesellschaft ohne POS-Verknüpfung – die Zentrale ordnet zu, es wird nichts geraten
      unlinked: db.prepare(`SELECT DISTINCT u.id, u.display_name, u.username FROM users u JOIN memberships m ON m.user_id = u.id JOIN branches b ON b.id = m.branch_id
        WHERE b.company_id = ? AND u.active = 1 AND u.is_admin = 0 AND u.pos_staff_ref IS NULL AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM memberships m2 JOIN branches b2 ON b2.id = m2.branch_id WHERE m2.user_id = u.id AND b2.company_id <> ?) ORDER BY u.display_name`).all(c.id, c.id) };
  });

  route('POST', '/api/pos/connections/:company/staff/sync', (ctx) => { const actor = needAdmin(ctx); return syncStaff(company(ctx.params.company), actor.id, ctx.body); });
  /** actorId null = automatischer Abgleich: verknüpft und legt nichts an, bestätigt keine Massensperre */
  async function syncStaff(c, actorId, b = {}) {
    const links = Array.isArray(b.links) ? b.links : [], create = b.create === 'all' ? 'all' : (Array.isArray(b.create) ? b.create.map(String) : []), anyway = Array.isArray(b.create_anyway) ? b.create_anyway.map(String) : [];
    if (links.length > 500 || (create !== 'all' && create.length > 500) || anyway.length > 500) throw bad('size');
    const p = await staffPlan(c.id);
    // Ohne Zuordnung zurück, mit Leitungsrechten in einer nicht gekoppelten Filiale: von Hand nur Mitarbeiter, außer der Betreiber belässt sie ausdrücklich
    // („Konto:Filiale“). Automatisch weder Rechte zurückgeben noch wegnehmen: Konto bleibt gesperrt, bis ein Mensch entscheidet.
    const keepU = Array.isArray(b.keep_uncoupled) ? b.keep_uncoupled.map(String) : [], waiting = actorId ? [] : p.update.filter((a) => uncoupledLoss(c.id, a).length).map((a) => a.user_id);
    if (keepU.length > 500) throw bad('size');
    if (waiting.length) p.update = p.update.filter((a) => !waiting.includes(a.user_id));
    const kept = p.update.flatMap((a) => { const ids = uncoupledLoss(c.id, a).map((d) => d.branch_id).filter((id) => keepU.includes(`${a.user_id}:${id}`)); a.keep = ids; return ids.map((id) => ({ id: a.user_id, branch: id })); });
    // Schutz vor Massensperre (falscher Schlüssel-Umfang, leere Liste, fehlende Filialzuordnung): nur mit ausdrücklicher Bestätigung
    const mass = p.lock.length > 0 && (p.lock.length === p.linked_active || (p.lock.length > 3 && p.lock.length * 2 > p.linked_active));
    if (mass && b.confirm_mass_lock === true && b.lock_token !== lockToken(p.lock)) throw new HttpError(409, 'mass_lock_changed', 'Die Liste der zu sperrenden Konten hat sich seit der Vorschau geändert. Bitte neu prüfen.');
    if (mass && b.confirm_mass_lock !== true) throw new HttpError(409, 'mass_lock', `Der Abgleich würde ${p.lock.length} von ${p.linked_active} Konten sperren. Bitte im POS und bei der Filialzuordnung prüfen und ausdrücklich bestätigen.`);
    // Hochstufung zur Leitung nie automatisch: Rolle bleibt, der Betreiber bestätigt sie beim Abgleich von Hand
    const held = new Set(actorId ? [] : p.update.filter((a) => a.new_lead).map((a) => a.user_id));
    const logged = (id, d) => ({ id, branch: d.branch_id, from: d.from, to: d.to, from_roles: d.from_roles, to_roles: d.to_roles });
    const wanted = (a) => (held.has(a.user_id) ? { ...a, role: null } : a);
    // Verlust: eine Rolle fällt weg, ohne dass die Person dort Leitung wird. Zurückgehaltene Hochstufungen zählen nicht.
    const losers = p.update.filter((a) => roleDiff(c.id, a.user_id, wanted(a)).some((d) => !d.to_roles.includes('manager') && d.from_roles.some((r) => !d.to_roles.includes(r))));
    // Wer gerade aus der POS-Sperre zurückkommt, bekommt immer die Rollen des POS: nie alte Rechte zurückgeben. Dasselbe gilt für von Hand Gesperrte,
    // sonst hätten sie nach der Freigabe wieder die alten
    const keepable = losers.filter((a) => !a.reactivate && !a.manual_locked).map((a) => a.user_id);
    // Automatisch nur einzelne Fälle: je höchstens 2 oder 10 % der Konten in 24 Stunden, sonst entscheidet ein Mensch. Sperren und Rollen zählen getrennt:
    // Zu viele Rollenverluste halten nur diese Rollen zurück; wer ausgeschieden ist, wird trotzdem gesperrt.
    const recent = (key) => db.prepare("SELECT COALESCE(SUM(json_extract(payload, ?)), 0) AS n FROM audit_log WHERE action = 'pos_staff_sync' AND entity_id = ? AND json_extract(payload, '$.auto') = 1 AND at > ?").get(`$.${key}`, c.id, new Date(Date.now() - 86_400_000).toISOString()).n;
    const tooMany = (key, n) => { if (actorId || !n) return false; const r = recent(key); return r + n > Math.max(2, Math.floor((p.linked_active + r) / 10)); };
    if (tooMany('locked', p.lock.length)) throw new HttpError(409, 'mass_lock', 'Der automatische Abgleich würde ungewöhnlich viele Konten sperren. Bitte von Hand prüfen.');
    const keepRoles = new Set(tooMany('role_loss', keepable.length) ? keepable : []), lost = losers.length - keepRoles.size;
    // Änderungen je Filiale fürs Protokoll: höchste Rolle vorher und nachher
    const roleChanges = p.update.filter((a) => !keepRoles.has(a.user_id)).flatMap((a) => roleDiff(c.id, a.user_id, wanted(a)).map((d) => logged(a.user_id, d)));
    const unmapped = p.update.filter((a) => a.unmapped_return).map((a) => a.user_id);
    // „Trotzdem neu anlegen“: nur einzeln genannte Personen, nie über create: 'all'
    const linkRefs = new Set(links.map((l) => String(l?.staff_ref)));
    const forced = p.locked_matches.filter((m) => anyway.includes(m.staff_ref) && !linkRefs.has(m.staff_ref)), matches = p.locked_matches.filter((m) => !forced.includes(m) && !linkRefs.has(m.staff_ref)).map((m) => m.user_id);
    // Zuordnen geht auch für Personen, die wie ein gesperrtes Konto heißen: Es kann daneben schon ihr richtiges, aktives Konto geben
    const linkable = new Map([...p.fresh, ...p.locked_matches].map((a) => [a.staff_ref, a]));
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
        const a = linkable.get(String(l?.staff_ref)), uid = Number(l?.user_id);
        const t = db.prepare(`SELECT u.id, u.display_name FROM users u WHERE u.id = ? AND u.active = 1 AND u.is_admin = 0 AND u.pos_staff_ref IS NULL
          AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = u.id AND b.company_id <> ?)
          AND EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = u.id AND b.company_id = ?)`).get(uid, c.id, c.id);
        if (!a || !t) throw bad('link', 'Zuordnung ungültig: Konto oder POS-Mitarbeiter passt nicht zu dieser Gesellschaft');
        for (const d of roleDiff(c.id, t.id, a)) { roleChanges.push(logged(t.id, d)); if (d.from_roles.some((r) => !d.to_roles.includes(r))) linkLoss.push(`${t.display_name} – ${d.branch}: ${d.from_roles.map((r) => ROLE_DE[r]).join(', ')} → ${d.to_roles.map((r) => ROLE_DE[r]).join(', ') || 'kein Zugang'}`); }
        db.prepare('UPDATE users SET pos_company_id = ?, pos_staff_ref = ?, display_name = COALESCE(NULLIF(?, \'\'), display_name) WHERE id = ?').run(c.id, a.staff_ref, name(a), t.id);
        setRoles(t.id, a); freshByRef.delete(a.staff_ref); linkable.delete(a.staff_ref); out.linked++;
      }
      // Welche Konten zugeordnet werden, steht erst jetzt fest: Verluste nennen und nur mit ausdrücklicher Bestätigung ausführen (Abbruch = nichts gespeichert)
      if (linkLoss.length && b.confirm_link_loss !== true) throw new HttpError(409, 'link_role_loss', `Durch die Zuordnung gehen Rollen verloren: ${linkLoss.join('; ')}`);
      // 2) neue Konten nur für ausdrücklich gewählte (oder alle) – Zugang per Einladungscode, kein Passwort vom System
      for (const a of [...freshByRef.values(), ...forced]) {
        if (!forced.includes(a) && create !== 'all' && !create.includes(a.staff_ref)) continue;
        const base = usernameFrom(a.first, a.last); let username = base, n = 1;
        while (username.length < 3 || taken.has(username)) username = `${base}${++n}`;
        taken.add(username);
        const id = Number(db.prepare('INSERT INTO users (username, display_name, password_hash, created_by, pos_company_id, pos_staff_ref) VALUES (?,?,NULL,?,?,?)').run(username, name(a) || 'Mitarbeiter', actorId, c.id, a.staff_ref).lastInsertRowid);
        setRoles(id, { ...a, role: a.role || 'employee' });
        out.invites.push({ user_id: id, username, ...issueInvite(db, id, 'invite', actorId) }); out.created++;
      }
      // 3) verknüpfte Konten aktualisieren. Vom POS gesperrte kommen zurück; von der Leitung von Hand gesperrte bleiben gesperrt.
      for (const a of p.update) {
        db.prepare("UPDATE users SET display_name = COALESCE(NULLIF(?, ''), display_name), active = CASE WHEN ? THEN 1 ELSE active END, pos_deactivated_at = NULL, pos_lock_exempt = 0 WHERE id = ?").run(name(a), a.reactivate ? 1 : 0, a.user_id);
        if (!keepRoles.has(a.user_id)) setRoles(a.user_id, wanted(a)); if (a.reactivate) out.reactivated++; else out.updated++;
      }
      // 4) fehlt im POS, dort deaktiviert oder ohne zugeordnete Filiale → sperren (Vorgabe des POS); Löschung nach Frist folgt gesondert
      for (const id of p.lock) {
        db.prepare('UPDATE users SET active = 0, pos_deactivated_at = ? WHERE id = ?').run(now(), id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        db.prepare('UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(now(), id);
        db.prepare("UPDATE task_occurrences SET assigned_to = NULL, assignment_mode = NULL WHERE assigned_to = ? AND status IN ('open','rework')").run(id);
        out.locked++;
      }
      for (const id of p.mark) db.prepare('UPDATE users SET pos_deactivated_at = ?, manual_locked_at = COALESCE(manual_locked_at, ?) WHERE id = ?').run(now(), now(), id);
      db.prepare('UPDATE pos_connections SET last_sync_at = ? WHERE company_id = ?').run(now(), c.id);
      if (actorId || out.locked || p.mark.length || out.reactivated || unmapped.length || roleChanges.length) audit(db, { actor: actorId, action: 'pos_staff_sync', entity: 'company', id: c.id, payload: { auto: !actorId, created: out.created, linked: out.linked, updated: out.updated, locked: out.locked, reactivated: out.reactivated, no_branch: p.no_branch, locked_ids: p.lock, marked_ids: p.mark, role_loss: keepRoles.size ? 0 : keepable.length, held_role_ids: [...keepRoles], held_lead_ids: [...held], unmapped_return_ids: unmapped, kept_uncoupled: kept, waiting_return_ids: waiting, role_changes: roleChanges, conflict_ids: p.conflicts, locked_match_ids: matches, created_despite_locked_ids: forced.map((m) => m.user_id), protected: p.protected.length } });
    });
    return { ...out, fresh: freshByRef.size - (out.created - forced.length), role_loss: lost, held_roles: keepRoles.size, unmapped_returns: unmapped.length, waiting_returns: waiting.length, no_branch: p.no_branch, conflicts: p.conflicts, locked_matches: matches, protected: p.protected.length, exempt: p.exempt, held_leads: held.size };
  }

  // Falsche Verknüpfung lösen (Konto bleibt bestehen, Rollen unverändert; eine POS-Sperre hebt weiter nur die Zentrale auf)
  route('POST', '/api/pos/staff/:user/unlink', (ctx) => {
    const actor = needAdmin(ctx), id = Number(ctx.params.user);
    const u = db.prepare('SELECT id, pos_company_id FROM users WHERE id = ? AND pos_staff_ref IS NOT NULL').get(id);
    if (!u) throw notFound();
    db.prepare('UPDATE users SET pos_company_id = NULL, pos_staff_ref = NULL, pos_lock_exempt = 0 WHERE id = ?').run(id);
    audit(db, { actor: actor.id, action: 'pos_staff_unlink', entity: 'user', id, payload: { company_id: u.pos_company_id } });
    return { ok: true };
  });
  return { call, conn, info, syncStaff, staffPlan, personName: name, usernameFrom };
}
