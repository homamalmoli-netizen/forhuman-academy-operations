// Verbindung zur ForHuman Zentrale (Vertrag v1): Zustand melden und Gesellschaften per Einmal-Code koppeln.
// Die Zentrale meldet sich mit einem kurz gültigen Ed25519-Token. Ohne CONTROL_INSTALLATION_ID + CONTROL_PUBLIC_KEY ist alles aus (404).
// Eine Benutzeranmeldung öffnet diese Wege nie. Token und Codes werden nie protokolliert. Fällt die Zentrale aus, läuft die Academy normal weiter.
import { createHash, createPublicKey, randomInt, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tx, audit } from './db.js';

export const CONTROL_ISSUER = 'forhuman-control-center';
export const CONTROL_PATH = '/api/control/v1';
export const PAIR_MINUTES = 15;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O und 1/I
const PER_MINUTE = 60, FAILS_PER_MINUTE = 20, MAX_LIFETIME_S = 300, SKEW_S = 30;
const B64URL = /^[A-Za-z0-9_-]+$/;
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Beide Werte oder keiner. Eine falsche Einstellung schaltet nur diese Schnittstelle ab, nie die Academy. Meldungen nennen nie einen Wert. */
export function controlSetup(env = process.env) {
  const id = (env.CONTROL_INSTALLATION_ID || '').trim(), pub = (env.CONTROL_PUBLIC_KEY || '').trim();
  const off = (error) => ({ config: null, error });
  if (!id && !pub) return off(null);
  if (!id || !pub) return off('CONTROL_INSTALLATION_ID und CONTROL_PUBLIC_KEY müssen beide gesetzt sein');
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(id)) return off('CONTROL_INSTALLATION_ID ist ungültig');
  if (!/^[A-Za-z0-9+/]{40,200}={0,2}$/.test(pub)) return off('CONTROL_PUBLIC_KEY muss Base64 in einer Zeile sein (kein PEM)');
  try {
    const publicKey = createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' });
    if (publicKey.asymmetricKeyType !== 'ed25519') return off('CONTROL_PUBLIC_KEY muss ein Ed25519-Schlüssel sein');
    return { config: { installationId: id, publicKey }, error: null };
  } catch { return off('CONTROL_PUBLIC_KEY ist kein gültiger öffentlicher Schlüssel'); }
}

const parse = (part) => { try { const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
const text = (v, min = 1) => typeof v === 'string' && v.length >= min && v.length <= 100;

/** Signatur, Aussteller, Installation, Zweck und Laufzeit. null = abgelehnt. */
export function verifyControlToken(token, cfg, scope, nowMs) {
  const parts = token.length > 4096 ? [] : token.split('.');
  if (parts.length !== 3 || !parts.every((p) => B64URL.test(p))) return null;
  const [h, p, s] = parts, sig = Buffer.from(s, 'base64url');
  if (parse(h)?.alg !== 'EdDSA') return null;
  try { if (sig.length !== 64 || !verify(null, Buffer.from(`${h}.${p}`), cfg.publicKey, sig)) return null; } catch { return null; }
  const c = parse(p);
  if (!c || c.iss !== CONTROL_ISSUER || c.aud !== cfg.installationId || c.scope !== scope || !text(c.jti, 8)) return null;
  for (const k of ['org', 'company', 'sub']) if (c[k] !== undefined && !text(c[k])) return null;
  if (!Number.isSafeInteger(c.exp) || !Number.isSafeInteger(c.iat)) return null;
  const now = Math.floor(nowMs / 1000);
  return c.exp <= now || c.iat > now + SKEW_S || c.exp <= c.iat || c.exp - c.iat > MAX_LIFETIME_S ? null : c;
}

/** Schreibweise egal: Groß/klein, Leerzeichen und Striche zählen nicht. */
export const pairingHash = (code) => createHash('sha256').update(code.toUpperCase().replace(/[\s-]/g, '')).digest('hex');
export const newPairingCode = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')).join('-');

/** Weg für die Zentrale: läuft VOR Sitzung und CSRF-Prüfung und reicht nie an die angemeldeten Wege weiter. */
export function controlHandler({ db, config, readBody, aiKey = () => null, limitKey = (req) => req.socket?.remoteAddress || '', log = () => {}, now = Date.now }) {
  const failures = new Map(), valid = new Map();
  const count = (map, key, t) => { if (map.size > 5000) map.clear(); let e = map.get(key); if (!e || t - e.at > 60_000) map.set(key, e = { n: 0, at: t }); return ++e.n; };
  return async function control(req, res, path) {
    const send = (status, body, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(JSON.stringify(body)); };
    const tooMany = () => send(429, { error: 'Zu viele Anfragen – bitte kurz warten' }, { 'Retry-After': '60' });
    try {
      const scope = { 'GET /health': 'health', 'POST /pairing': 'pairing' }[`${req.method} ${path.slice(CONTROL_PATH.length)}`];
      if (!config || !scope) return send(404, { error: 'Nicht gefunden' });
      // Erst das Token prüfen, dann bremsen: Abgelehnte Aufrufe können die Zentrale nicht aussperren
      const t = now(), m = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.headers.authorization || ''), claims = m && verifyControlToken(m[1], config, scope, t);
      if (!claims) return count(failures, limitKey(req), t) > FAILS_PER_MINUTE ? tooMany() : send(401, { error: 'Nicht berechtigt' });
      if (count(valid, scope, t) > PER_MINUTE) return tooMany();
      if (scope === 'health') {
        db.prepare('SELECT 1').get();
        const key = aiKey();
        return send(200, { ok: true, system: 'academy', contract: 'v1', installation: config.installationId, version: VERSION, time: new Date(t).toISOString(), ...(key ? { aiKey: key } : {}) });
      }
      let body = null; try { body = JSON.parse((await readBody(req, 2048)).toString('utf8')); } catch { /* unten abgelehnt */ }
      const code = body?.code;
      if (typeof code !== 'string' || code.length < 6 || code.length > 64 || Object.keys(body).length !== 1 || !claims.org || !claims.company) return send(400, { error: 'Ungültige Eingabe' });
      const out = pair(db, code, claims, new Date(t));
      return out.status === 201 ? send(201, { contract: 'v1', ref: out.ref, name: out.name })
        : send(out.status, { error: { 404: 'Code ungültig oder abgelaufen', 409: 'Diese Gesellschaft ist schon gekoppelt', 410: 'Dieser Aufruf wurde schon einmal ausgeführt' }[out.status] });
    } catch (e) {
      log('error', `Zentrale: Anfrage fehlgeschlagen (${e?.name || 'Fehler'})`); // nie den Inhalt
      if (!res.headersSent) send(500, { error: 'Fehler' });
    }
  };
}

/** Alles in EINER Transaktion: Token-Nummer verbrauchen, Code verbrauchen, Kopplung anlegen, Protokoll. Ist schon gekoppelt, bleibt der Code gültig. */
function pair(db, code, claims, at) {
  return tx(db, () => {
    db.prepare('DELETE FROM control_jti WHERE at < ?').run(new Date(at.getTime() - 86400e3).toISOString()); // Token gelten höchstens 5 Minuten
    if (!db.prepare('INSERT OR IGNORE INTO control_jti (jti, at) VALUES (?,?)').run(claims.jti, at.toISOString()).changes) return { status: 410 };
    const c = db.prepare(`SELECT c.id, c.name, k.created_by FROM control_pairing_codes k JOIN companies c ON c.id = k.company_id WHERE k.code_hash = ? AND k.expires_at > ? AND c.active = 1`).get(pairingHash(code), at.toISOString());
    if (!c) return { status: 404 };
    if (db.prepare('SELECT 1 FROM control_couplings WHERE company_id = ? OR control_company = ?').get(c.id, claims.company)) return { status: 409 };
    db.prepare('DELETE FROM control_pairing_codes WHERE company_id = ?').run(c.id);
    db.prepare('INSERT INTO control_couplings (company_id, control_org, control_company, paired_at) VALUES (?,?,?,?)').run(c.id, claims.org, claims.company, at.toISOString());
    audit(db, { actor: c.created_by, action: 'control_paired', entity: 'company', id: c.id, payload: { org: claims.org, company: claims.company } });
    return { status: 201, ref: String(c.id), name: c.name };
  });
}

/** Bereich „ForHuman Zentrale“ für den Betreiber. */
export function registerControl({ route, db, needAdmin, HttpError, notFound, setup, ai }) {
  const company = (id) => { const c = db.prepare('SELECT id, name, active FROM companies WHERE id = ?').get(Number(id)); if (!c) throw notFound(); return c; };
  const coupling = (id) => db.prepare('SELECT paired_at FROM control_couplings WHERE company_id = ?').get(id);
  route('GET', '/api/control/couplings', (ctx) => {
    needAdmin(ctx);
    const now = new Date().toISOString();
    return { available: !!setup.config, setup_error: setup.error, ai: { state: ai.state(), public_key: setup.config ? ai.publicKey() : null },
      companies: db.prepare('SELECT id, name, active FROM companies WHERE active = 1 OR id IN (SELECT company_id FROM control_couplings) ORDER BY name').all().map((c) => ({
        company_id: c.id, company_name: c.name, active: !!c.active, coupled: !!coupling(c.id), paired_at: coupling(c.id)?.paired_at ?? null,
        code_valid_until: db.prepare('SELECT expires_at FROM control_pairing_codes WHERE company_id = ? AND expires_at > ?').get(c.id, now)?.expires_at ?? null })) };
  });
  // Der Code wird nur einmal gezeigt; gespeichert ist nur sein Fingerabdruck. Ein neuer Code macht den alten ungültig.
  route('POST', '/api/control/couplings/:company/code', (ctx) => {
    const u = needAdmin(ctx), c = company(ctx.params.company);
    if (!setup.config) throw new HttpError(409, 'control_off', 'Die Verbindung zur ForHuman Zentrale ist auf diesem Server nicht eingerichtet');
    if (!c.active) throw new HttpError(409, 'company_inactive', 'Gesellschaft ist deaktiviert');
    const code = newPairingCode(), expires_at = new Date(Date.now() + PAIR_MINUTES * 60_000).toISOString();
    return tx(db, () => {
      if (coupling(c.id)) throw new HttpError(409, 'already_coupled', 'Diese Gesellschaft ist schon gekoppelt');
      db.prepare('INSERT INTO control_pairing_codes (company_id, code_hash, expires_at, created_by) VALUES (?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, created_by = excluded.created_by').run(c.id, pairingHash(code), expires_at, u.id);
      audit(db, { actor: u.id, action: 'control_code', entity: 'company', id: c.id });
      return { code, expires_at };
    });
  });
  route('POST', '/api/control/ai-key/renew', (ctx) => {
    const u = needAdmin(ctx);
    const public_key = tx(db, () => {
      const key = ai.renewKey();
      if (!key) throw new HttpError(409, 'key_ok', 'Der KI-Schlüssel ist lesbar oder die Verbindung ist nicht eingerichtet – nichts geändert');
      audit(db, { actor: u.id, action: 'control_ai_key_renewed', entity: 'control' });
      return key;
    });
    ai.reload();
    return { public_key };
  });
  // Lösen geht auch bei ausgeschalteter Schnittstelle
  route('DELETE', '/api/control/couplings/:company', (ctx) => {
    const u = needAdmin(ctx), c = company(ctx.params.company);
    return tx(db, () => {
      const n = db.prepare('DELETE FROM control_couplings WHERE company_id = ?').run(c.id).changes + db.prepare('DELETE FROM control_pairing_codes WHERE company_id = ?').run(c.id).changes;
      if (!n) throw notFound();
      audit(db, { actor: u.id, action: 'control_uncoupled', entity: 'company', id: c.id });
      return { ok: true };
    });
  });
}
