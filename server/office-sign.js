// Digitale Unterschrift über das ForHuman Digital Office (Schnittstelle /api/integrations/sign/v1).
// Die Akademie unterschreibt nichts selbst und speichert keine Verträge: sie schickt einen Auftrag an das Office und fragt den Stand ab.
// Formvorschriften, Prüfprotokoll, Archiv und E-Mails liegen allein im Office (eine Stelle, keine doppelte Logik).
// Ohne Einstellung (OFFICE_SIGN_URL + OFFICE_SIGN_KEY) ist die Funktion aus; die Akademie läuft unverändert weiter.
// Nur die Zentrale (Admin) darf senden. Der Schlüssel steht nur in der Server-Umgebung – nie in der Datenbank, im Protokoll oder im Browser.
import { randomBytes } from 'node:crypto';
import { audit } from './db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANGS = ['de', 'en', 'ar', 'hu'];

/** Einstellung aus der Umgebung: nur https (außer in Tests über fetchImpl), Schlüssel im Format des Office. Ungültig = aus. */
export function officeSignFromEnv(env = process.env) {
  const url = String(env.OFFICE_SIGN_URL || '').replace(/\/+$/, ''), key = String(env.OFFICE_SIGN_KEY || '');
  if (!url || !key) return null;
  try { const u = new URL(url); if (u.protocol !== 'https:' || u.username || u.password) return null; } catch { return null; }
  if (!/^sgn_[A-Za-z0-9_-]{40,50}$/.test(key)) return null;
  // Zuordnung: Nummer der Gesellschaft hier ↔ unveränderliche Kennung (`tenantId`) derselben Gesellschaft im Office. Nur vollständig und gültig; ohne sie bleibt Senden gesperrt
  const tenantId = String(env.OFFICE_SIGN_TENANT_ID || '').trim().toLowerCase(), company = String(env.OFFICE_SIGN_COMPANY_ID || '').trim();
  return { url, key, ...(UUID.test(tenantId) && /^[1-9]\d{0,8}$/.test(company) ? { tenantId, companyId: Number(company) } : {}) };
}

export function registerOfficeSign({ route, db, needUser, HttpError, bad, forbidden, officeSign }) {
  const needAdmin = (ctx) => { const u = needUser(ctx); if (!u.is_admin) throw forbidden(); return u; };
  const cfg = () => { if (!officeSign) throw new HttpError(503, 'office_sign_off', 'Die Verbindung zum Digital Office ist nicht eingerichtet'); return officeSign; };
  // Der Schlüssel gehört zu EINER Gesellschaft im Office. Bei mehreren liefe ein Vertrag unter der falschen: dann nichts Neues senden.
  // Gesendete Verträge bleiben sichtbar und lassen sich zurückziehen, aber nur bei nachgewiesener Zuordnung (assertAccess): Es sind Personaldaten.
  const several = () => db.prepare('SELECT COUNT(*) AS n FROM companies c WHERE active = 1 OR EXISTS (SELECT 1 FROM branches b WHERE b.company_id = c.id)').get().n > 1;
  const LOCK = {
    office_several_companies: 'Senden gesperrt: Es gibt mehrere Gesellschaften, die Verbindung zum Digital Office gilt aber nur für eine. Bitte den Vertrag direkt im Digital Office senden.',
    office_company_unset: 'Gesperrt: Am Server fehlt die Zuordnung, zu welcher Gesellschaft der Schlüssel des Digital Office gehört. Bitte dort die „Kennung der Gesellschaft“ aus dem Digital Office eintragen.',
    office_company_unverified: 'Gesperrt: Das Digital Office nennt keine Kennung der Gesellschaft. Es kann nicht geprüft werden, zu welcher Gesellschaft die Verträge gehören. Bitte das Digital Office aktualisieren.',
    office_company_mismatch: 'Gesperrt: Der Schlüssel des Digital Office gehört zu einer anderen Gesellschaft als diese Academy. Bitte Schlüssel und Zuordnung am Server prüfen.' };
  /** Zuordnung am Server: eingetragen und eine Gesellschaft dieser Academy (auch eine inzwischen ruhende: ihre Verträge bleiben erreichbar). */
  const mapped = () => (!officeSign.tenantId || !officeSign.companyId ? 'office_company_unset' : db.prepare('SELECT 1 FROM companies WHERE id = ?').get(officeSign.companyId) ? null : 'office_company_mismatch');
  /** Grund, warum gar nichts aus dem Office gezeigt oder dort geändert werden darf, oder null. health = frische Antwort des Office; der Name der Gesellschaft entscheidet nie. */
  const accessReason = (health) => mapped() || (typeof health.tenantId !== 'string' || !UUID.test(health.tenantId) ? 'office_company_unverified' : health.tenantId.toLowerCase() === officeSign.tenantId.toLowerCase() ? null : 'office_company_mismatch');
  /** Grund, warum nichts Neues gesendet werden darf, oder null. */
  const localLock = () => (several() ? 'office_several_companies' : mapped() || (db.prepare('SELECT 1 FROM companies WHERE id = ? AND active = 1').get(officeSign.companyId) ? null : 'office_company_mismatch'));
  const lockReason = (health) => accessReason(health) || localLock();
  const assertOpen = (reason) => { if (reason) throw new HttpError(409, reason, LOCK[reason]); };
  /** Ein Aufruf beim Office. Fehler des Office kommen als verständliche Meldung zurück – nie mit Schlüssel oder Adresse. */
  async function call(method, path, body, { pdf = false } = {}) {
    const c = cfg();
    let res;
    try {
      res = await (c.fetchImpl || fetch)(`${c.url}/api/integrations/sign/v1${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${c.key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch { throw new HttpError(502, 'office_unreachable', 'Das Digital Office ist nicht erreichbar'); }
    if (pdf && res.ok) { const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > 40 * 1024 * 1024 || buf.subarray(0, 5).toString() !== '%PDF-') throw new HttpError(502, 'office_answer', 'Antwort des Digital Office nicht verständlich'); return buf; }
    let data; try { data = await res.json(); } catch { data = null; }
    // 2xx ohne lesbare Antwort (z. B. falsche Adresse liefert eine Webseite): nie als Erfolg werten
    if (res.ok && (data === null || typeof data !== 'object')) throw new HttpError(502, 'office_answer', 'Antwort des Digital Office nicht verständlich');
    if (res.ok) return data;
    // Meldung des Office zeigen, aber nie mit Schlüssel oder Adresse; vor nachgewiesener Zuordnung (/health) gar nicht
    const msg = path !== '/health' && data && typeof data.error === 'string' ? data.error.replaceAll(c.key, '…').replaceAll(c.url, '…').replaceAll(new URL(c.url).host, '…').slice(0, 600) : 'Das Digital Office hat den Auftrag abgelehnt';
    if (res.status === 401) throw new HttpError(502, 'office_key', 'Der Schlüssel für das Digital Office ist ungültig oder gesperrt');
    if (res.status === 403) throw new HttpError(409, 'office_disabled', msg);
    if (res.status === 404) throw new HttpError(404, 'not_found', 'Nicht gefunden');
    if (res.status === 422 || res.status === 400 || res.status === 409 || res.status === 413 || res.status === 415) throw new HttpError(422, data && data.blocked ? 'office_blocked' : 'office_rejected', msg);
    throw new HttpError(502, 'office_error', 'Das Digital Office meldet einen Fehler');
  }
  /** Vor JEDEM Zugriff auf Vorlagen, Verträge, PDF und Zurückziehen: Der Schlüssel muss nachweislich zur zugeordneten Gesellschaft gehören. */
  const assertAccess = async () => { cfg(); assertOpen(mapped()); assertOpen(accessReason(await call('GET', '/health'))); };
  const list = (x) => { if (!Array.isArray(x)) throw new HttpError(502, 'office_answer', 'Antwort des Digital Office nicht verständlich'); return x; };
  const short = (e) => ({ id: e.id, ref: e.externalRef, title: e.title, status: e.status, level: e.levelLabel, sentAt: e.sentAt, signedAt: e.signedAt,
    signers: (e.signers || []).map((s) => ({ position: s.position, name: s.name, email: s.email, status: s.status, openedAt: s.openedAt, signedAt: s.signedAt })) });

  route('GET', '/api/office-sign', async (ctx) => {
    needAdmin(ctx);
    if (!officeSign) return { configured: false };
    try { const h = await call('GET', '/health'), reason = lockReason(h), access = !accessReason(h); return { configured: true, ok: true, access, company: access ? h.company || null : null, locked: !!reason, ...(reason ? { reason, reason_text: LOCK[reason] } : {}) }; }
    catch (e) { return { configured: true, ok: false, message: e instanceof HttpError ? e.message : 'Das Digital Office ist nicht erreichbar' }; }
  });
  route('GET', '/api/office-sign/templates', async (ctx) => {
    needAdmin(ctx); await assertAccess();
    return { templates: list(await call('GET', '/templates')).filter((t) => t.digital).map((t) => ({ id: t.id, name: t.name, title: t.title, kind: t.kind, fields: t.fields })) };
  });
  route('GET', '/api/office-sign/envelopes', async (ctx) => { needAdmin(ctx); await assertAccess(); return { envelopes: list(await call('GET', '/envelopes')).map(short) }; });
  route('POST', '/api/office-sign/send', async (ctx) => {
    const u = needAdmin(ctx);
    cfg(); assertOpen(localLock());
    const b = ctx.body;
    const templateId = String(b.templateId || '').slice(0, 60);
    if (!templateId) throw bad('templateId');
    const values = {};
    if (b.values && typeof b.values === 'object') for (const [k, v] of Object.entries(b.values).slice(0, 60)) { if (/^[a-z0-9_]{1,40}$/.test(k)) values[k] = String(v ?? '').slice(0, 4000); }
    if (!Array.isArray(b.signers) || !b.signers.length || b.signers.length > 10) throw bad('signers');
    const signers = b.signers.map((s) => {
      const name = String(s?.name || '').trim().slice(0, 200), email = String(s?.email || '').trim().slice(0, 200);
      if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('signers');
      return { name, email, ...(LANGS.includes(s.lang) ? { lang: s.lang } : {}) };
    });
    // Eigene Nummer: bei einer Wiederholung (z. B. Netzabbruch) mit derselben Nummer verschickt das Office nicht doppelt
    const ref = /^[A-Za-z0-9._-]{6,80}$/.test(String(b.ref || '')) ? String(b.ref) : `ACA-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    // Vor jedem Versand frisch beim Office nachfragen, zu welcher Gesellschaft der Schlüssel gehört
    assertOpen(lockReason(await call('GET', '/health')));
    // Protokoll VOR dem Aufruf (ohne Personendaten der Unterzeichner: Vorlage, Nummer, Anzahl): schlägt es fehl, geht nichts hinaus.
    // Lehnt das Office danach ab, bleibt der Eintrag als Versuch stehen; die Nummer verbindet ihn mit dem Vorgang im Office.
    audit(db, { actor: u.id, action: 'office_sign_send', entity: 'office_sign', payload: { ref, template: templateId, signers: signers.length } });
    const out = await call('POST', '/envelopes', { externalRef: ref, templateId, values, signers, signOrder: b.signOrder === 'gleichzeitig' ? 'gleichzeitig' : 'nacheinander' });
    // Einladung konnte nicht zugestellt werden (Postfach des Office): nicht als „gesendet“ melden
    return { envelope: short(out), mailFailed: Array.isArray(out.mailFailed) ? out.mailFailed.map((n) => String(n).slice(0, 200)).slice(0, 10) : [] };
  });
  route('POST', '/api/office-sign/withdraw', async (ctx) => {
    const u = needAdmin(ctx);
    const id = String(ctx.body.id || '');
    if (!UUID.test(id)) throw bad('id');
    await assertAccess();
    audit(db, { actor: u.id, action: 'office_sign_withdraw', entity: 'office_sign', payload: { office_id: id } }); // vor dem Aufruf: kein Zurückziehen ohne Eintrag
    const out = await call('POST', `/envelopes/${id}/withdraw`, {});
    return { envelope: short(out) };
  });
  // Unterschriebenes PDF: wird nur durchgereicht, nicht in der Akademie gespeichert (das Archiv ist das Office)
  route('GET', '/api/office-sign/pdf', async (ctx) => {
    needAdmin(ctx);
    const id = String(ctx.query.get('id') || '');
    if (!UUID.test(id)) throw bad('id');
    await assertAccess();
    const buf = await call('GET', `/envelopes/${id}/pdf`, null, { pdf: true });
    ctx.res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="vertrag-unterschrieben.pdf"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    ctx.res.end(buf);
  });
}
