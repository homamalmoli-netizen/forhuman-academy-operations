// HTTP-API und Auslieferung der App. Nur Node-Bordmittel.
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join, normalize, extname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { tx, audit } from './db.js';
import {
  verifyPassword, hashPassword, createSession, destroySession, userFromToken, rolesIn, can, branchIdsFor,
  loginAllowed, loginFailed, loginSucceeded, tokenHash,
} from './auth.js';
import { classifyCode } from '../shared/codes.js';
import { seedTemplates, seedCalendar, seedStations } from './seed.js';
import { registerCleaningCalendar, cleaningInfo, ZONES } from './cleaning-calendar.js';
import { registerStations, stationDashboard, stationAccess, myStationIds } from './stations.js';
import { registerInventory, inventoryStatus, runReminders, openTrainings } from './inventory.js';
import { registerDaily, dailyStatus, nightDay, taskDay, workDay } from './daily.js';
import { registerMarinades } from './marinades.js';
import { registerOil, oilStatus, ensureOilTemplates, oilChangeDue } from './oil.js';
import { registerAssign, autoAssign, shiftCandidates } from './assign.js';
import { registerSelfRegistration } from './registration.js';
import { registerMetro } from './metro.js';
import { registerAccounts, certStatus, assertStaffNotInPos } from './accounts.js';
import { registerTraining } from './training.js';
import { registerControls, seedControls, berlinToUtc } from './controls.js';
import { registerStock } from './stock.js';
import { registerReadiness, workGate, taskGate } from './readiness.js';
import { registerGuides } from './guides.js';
import { registerMaterials, materialsFor, setTemplateMaterials } from './materials.js';
import { registerPurchasing } from './purchasing.js';
import { registerDrivers } from './drivers.js';
import { registerReports } from './reports.js';
import { registerHandover } from './handover.js';
import { registerWaste } from './waste.js';
import { registerOfficeSign } from './office-sign.js';
import { registerMaintenance } from './maintenance.js';
import { registerCompanies } from './companies.js';
import { queueFile, runFileDeletions } from './file-deletion.js';
import { registerRetained, evidenceDue, RETAIN_KEY } from './account-expiry.js';
import { registerPosSync } from './pos-sync.js';
import { registerPosData } from './pos-data.js';
import { runPosAuto } from './pos-auto.js';
import { stripMetadata } from './photo-quality.js';
import { CONTROL_PATH, controlHandler, controlSetup, registerControl } from './control.js';
import { createAi } from './ai-gateway.js';
import { registerPhotoControls, photoPolicy, photoConfig, approvedPhotos,photoLocked,photoLockBroken,photoTwins,reportPhotoTwin} from './photo-controls.js';
import { registerQuality } from './quality.js';
import { registerAcademyMedia, checklistFor, checkChecklist, resolveSop, unapprovedMedia } from './academy-media.js';
import { registerIncidents, event as problemEvent, checkRetraining, CATEGORIES as PROBLEM_CATEGORIES, PRIORITIES, TEMPLATE_CAT_TO_INCIDENT } from './incidents.js';

export const LANGS = ['de', 'ar', 'en', 'tr'];
const SHIFTS = ['open', 'run', 'close'];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };

export class HttpError extends Error {
  constructor(status, code, message, extra = null) { super(message || code); this.status = status; this.code = code; this.extra = extra; } // extra: nur unbedenkliche Zusatzangaben für die Oberfläche
}
const bad = (code, msg) => new HttpError(400, code, msg);
const forbidden = () => new HttpError(403, 'forbidden', 'Keine Berechtigung');
const notFound = () => new HttpError(404, 'not_found', 'Nicht gefunden');

export function berlinDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function isoWeekday(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  return ((d.getUTCDay() + 6) % 7) + 1;
}
const j = (s, fb = {}) => { try { return JSON.parse(s); } catch { return fb; } };
const pickLang = (obj, lang) => (obj && (obj[lang] || obj.de)) || null;

// --- Fachlogik -------------------------------------------------------------

export function generateTasks(db, branchId, date) {
  const dow = String(isoWeekday(date));
  const day = Number(date.slice(8, 10));
  ensureOilTemplates(db, branchId);
  const tpls = db.prepare('SELECT * FROM task_templates WHERE branch_id = ? AND active = 1').all(branchId);
  const ins = db.prepare('INSERT OR IGNORE INTO task_occurrences (template_id, branch_id, shift, work_date, position) VALUES (?,?,?,?,?)');
  const hasOpen = (tid) => !!db.prepare("SELECT 1 FROM task_occurrences WHERE template_id = ? AND status IN ('open','rework','problem')").get(tid);
  let created = 0;
  for (const t of tpls) {
    let due;
    if (t.fryer_id) {
      // Ölwechsel: fällig nach Intervall ab letztem tatsächlichem Wechsel oder sofort bei Sperre
      due = oilChangeDue(db, t.fryer_id, date) && !hasOpen(t.id);
    } else if (t.interval_days) {
      // Intervall ab letzter Erledigung (z. B. Wartung alle 14 Tage)
      const last = db.prepare("SELECT completed_at FROM task_occurrences WHERE template_id = ? AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1").get(t.id);
      const lastDate = last ? workDay(new Date(last.completed_at)) : null; // nach Mitternacht erledigt zählt zum Betriebstag
      due = !hasOpen(t.id) && (!lastDate || addDays(lastDate, t.interval_days) <= date);
    } else {
      due = t.frequency === 'monthly' ? t.month_day === day : t.weekdays.includes(dow);
    }
    if (due) created += ins.run(t.id, branchId, t.shift, date, t.position).changes;
  }
  return created;
}

/** Vor 06:00: offene Aufgabe des neuen Tages (Betrieb/Schließung), die es am laufenden Betriebstag auch gibt. Sie erscheint erst ab 06:00,
 *  sonst stünde dieselbe Aufgabe doppelt da. Öffnung bleibt sichtbar, weil Frühdienste vor 06:00 beginnen. */
export const laterTwin = (db, o, night) => !!night && o.work_date > night && o.shift !== 'open' && o.status === 'open'
  && !!db.prepare('SELECT 1 FROM task_occurrences WHERE template_id = ? AND work_date = ?').get(o.template_id, night);

export function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function qualification(db, userId, courseId, branchId, now = new Date()) {
  const c = db.prepare('SELECT id, version, safety_critical, valid_months FROM courses WHERE id = ?').get(courseId);
  if (!c) return { ok: false, exam: false, practical: false, needsPractical: false };
  const last = db.prepare('SELECT created_at FROM exam_attempts WHERE user_id = ? AND course_id = ? AND course_version = ? AND passed = 1 ORDER BY created_at DESC LIMIT 1').get(userId, courseId, c.version);
  let expiresAt = null, expired = false;
  if (last && c.valid_months) {
    const e = new Date(last.created_at.replace(' ', 'T') + (last.created_at.endsWith('Z') ? '' : 'Z'));
    e.setUTCMonth(e.getUTCMonth() + c.valid_months);
    expiresAt = e.toISOString();
    expired = e <= now;
  }
  const exam = !!last && !expired;
  const practical = !!db.prepare('SELECT 1 FROM practical_signoffs WHERE user_id = ? AND course_id = ? AND branch_id = ?').get(userId, courseId, branchId);
  const needsPractical = !!c.safety_critical;
  return { ok: exam && (!needsPractical || practical), exam, practical, needsPractical, expired, expires_at: expiresAt, valid_months: c.valid_months };
}

function notify(db, branchId, kind, message, ref) {
  db.prepare('INSERT INTO notifications (branch_id, kind, message, ref) VALUES (?,?,?,?)').run(branchId, kind, message, ref ?? null);
}

/** Verknüpfte Schulungslektion (Akademie-Stufe) einer Aufgabe – Titel in der Sprache der Person. */
function trainingLink(db, moduleId, lang) {
  if (!moduleId) return null;
  const m = db.prepare('SELECT m.id, m.level, a.title FROM train_modules m JOIN train_areas a ON a.id = m.area_id WHERE m.id = ?').get(moduleId);
  return m ? { id: m.id, level: m.level, title: pickLang(j(m.title), lang) } : null;
}

function taskView(db, row, lang, user) {
  const title = j(row.title), hint = j(row.hint);
  const q = row.required_course_id ? qualification(db, user.id, row.required_course_id, row.branch_id) : { ok: true };
  const stationOk = stationAccess(db, user, row.station_id, row.branch_id, taskDay(row.work_date));
  return {
    station_id: row.station_id ?? null, station: row.station_name ? pickLang(j(row.station_name), lang) : null,
    role: row.role || 'all', link: row.action || row.link || null,
    overdue: row.work_date < workDay(), previous_day: row.work_date === nightDay(), assigned_to: row.assigned_to ?? null, assigned_name: row.assigned_name ?? null, assignment_mode: row.assignment_mode ?? null,
    started_at: row.started_at ?? null, started_by: row.started_name ?? null, cleaning_agent: row.cleaning_agent ?? null, fryer_id: row.fryer_id ?? null,
    id: row.id, status: row.status, shift: row.shift, work_date: row.work_date, position: row.position, icon: row.icon,
    category: row.category, frequency: row.frequency,
    title: pickLang(title, lang), hint: pickLang(hint, lang), title_de: title.de,
    requires_photo: !!row.requires_photo, measure_unit: row.measure_unit, limit_min: row.limit_min, limit_max: row.limit_max,
    sop_id: row.sop_id, training: trainingLink(db, row.train_module_id, lang), required_course_id: row.required_course_id, qualified: q.ok && stationOk, course_ok: q.ok, station_ok: stationOk,
    completed_by: row.completed_by_name ?? null, completed_at: row.completed_at, measured_value: row.measured_value, note: row.note,
    photos: row.photos ? String(row.photos).split(',').map(Number) : [],
    photo_pair: !!row.photo_pair,
    photo_control: photoPolicy(db, row),
    materials: row.template_id ? materialsFor(db, row.template_id, lang) : [],
    checklist: ['open', 'rework'].includes(row.status) ? checklistFor(db, row, lang) : null, checklist_done: row.checklist ? j(row.checklist) : null,
    ...(row.category === 'cleaning' || row.zone || row.cleaning_product_id ? cleaningInfo(db, row.branch_id, row.zone, row.cleaning_product_id) : {}),
  };
}

const OCC_SELECT = `SELECT o.*, t.title, t.hint, t.icon, t.category, t.frequency, t.requires_photo, t.measure_unit, t.limit_min, t.limit_max,
  t.sop_id, t.train_module_id, t.required_course_id, t.station_id, t.role, t.link, t.action, t.carry_over, t.fryer_id, t.cleaning_agent, t.zone, t.cleaning_product_id, t.photo_pair, s.name AS station_name,
  (SELECT display_name FROM users WHERE id = o.assigned_to) AS assigned_name, (SELECT display_name FROM users WHERE id = o.started_by) AS started_name, s.position AS station_pos, u.display_name AS completed_by_name,
  (SELECT group_concat(e.media_id) FROM task_evidence e WHERE e.occurrence_id = o.id) AS photos
  FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id LEFT JOIN users u ON u.id = o.completed_by
  LEFT JOIN stations s ON s.id = t.station_id`;

function stockOf(db, branchId) {
  return db.prepare(`SELECT i.id, i.name, i.unit, i.category, i.metro_article_no, i.needs_temperature,
      COALESCE((SELECT SUM(qty_delta) FROM stock_movements m WHERE m.item_id = i.id AND m.branch_id = ?), 0) AS qty,
      COALESCE(s.min_qty, 0) AS min_qty
    FROM items i LEFT JOIN stock_settings s ON s.item_id = i.id AND s.branch_id = ? WHERE i.active = 1 ORDER BY i.name`).all(branchId, branchId)
    .map((r) => ({ ...r, below_min: r.qty < r.min_qty }));
}

// --- HTTP-Grundlagen ------------------------------------------------------

function parseCookies(h = '') {
  const out = {};
  for (const p of h.split(';')) { const i = p.indexOf('='); if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* unlesbares Cookie zählt nicht */ } } }
  return out;
}

function readBody(req, limit) {
  return new Promise((res, rej) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { rej(new HttpError(413, 'too_large', 'Datei zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks)));
    req.on('error', rej);
  });
}

function sniffMime(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.length > 5 && buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (buf.length > 12 && buf.subarray(4, 8).toString() === 'ftyp') return buf.subarray(8, 11).toString() === 'qt ' ? 'video/quicktime' : 'video/mp4';
  if (buf.length > 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  return null;
}

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

// Adresse für die Sperren gegen Durchprobieren. X-Real-IP zählt nur, wenn der Betreiber den lokalen Proxy ausdrücklich
// freigibt UND die Verbindung vom eigenen Rechner kommt; von außen ist der Header fälschbar.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export function clientIp(req, trustLocalProxy) {
  const remote = req.socket?.remoteAddress || '';
  const real = req.headers['x-real-ip'];
  return trustLocalProxy && LOOPBACK.has(remote) && isIP(real || '') ? real : remote;
}

// Schlüssel für die Sperren: IPv6 je /64 (ein Anschluss hat beliebig viele Einzeladressen), IPv4-mapped als IPv4.
export function limitIp(ip) {
  const addr = ip.split('%')[0];
  if (isIP(addr) !== 6) return ip;
  const [head, tail] = new URL(`http://[${addr}]`).hostname.slice(1, -1).split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const g = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (g.slice(0, 5).every((x) => x === '0') && g[5] === 'ffff') {
    return g.slice(6).flatMap((x) => { const n = parseInt(x, 16); return [n >> 8, n & 255]; }).join('.');
  }
  return g.slice(0, 4).join(':') + '::/64';
}

export function createApp({ db, demo = false, uploadDir, publicDir, sharedDir, trustedHosts = ['metro.de'], cookieSecure = false, registrationMail = null, photoVision = null, pos = {}, control = {}, log = () => {}, officeSign = null, trustLocalProxy = false }) {
  mkdirSync(uploadDir, { recursive: true });
  // ForHuman Zentrale und KI: ohne vollständige Einstellung aus, die Academy läuft unverändert
  const setup = controlSetup(control.env || {});
  if (setup.error) log('error', `ForHuman Zentrale: Schnittstelle bleibt aus – ${setup.error}`);
  const ai = createAi({ db, installationId: setup.config?.installationId, url: control.env?.AI_GATEWAY_URL, secret: control.secret, fetchImpl: control.fetch, log });
  const handleControl = controlHandler({ db, limitKey: (req) => limitIp(clientIp(req, trustLocalProxy)), config: setup.config, readBody, aiKey: ai.publicKey, log });
  photoVision ||= ai.photoVision;
  const routes = [];
  const route = (method, path, handler, opts = {}) => {
    handler.raw = !!opts.raw;
    const keys = [];
    // nosemgrep – nur eigene Weg-Muster aus dem Quelltext
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '(\\d+)'; }) + '$');
    routes.push({ method, path, re, keys, handler });
  };

  // Hilfsfunktionen innerhalb der App
  const needUser = (ctx, opts = {}) => {
    if (!ctx.user) throw new HttpError(401, 'unauthorized', 'Bitte anmelden');
    // Erstpasswort / zurückgesetztes Passwort: erst eigenes Passwort setzen
    if (ctx.user.must_change_password && !opts.allowPasswordChange) throw new HttpError(403, 'password_change_required', 'Bitte zuerst ein eigenes Passwort festlegen');
    return ctx.user;
  };
  const needBranch = (ctx, branchId, ...roles) => {
    const user = needUser(ctx);
    const b = Number(branchId);
    if (!Number.isInteger(b) || !db.prepare('SELECT 1 FROM branches WHERE id = ? AND active = 1').get(b)) throw bad('branch', 'Filiale fehlt');
    if (!can(user, b, ...(roles.length ? roles : ['employee', 'shift_lead', 'trainer', 'manager', 'admin']))) throw forbidden();
    return b;
  };
  const needAdmin = (ctx) => { const u = needUser(ctx); if (!u.is_admin) throw forbidden(); return u; };
  const lang = (ctx) => (LANGS.includes(ctx.query.get('lang')) ? ctx.query.get('lang') : ctx.user?.lang || 'de');
  const mediaInBranch = (mediaId, branchId) => {
    if (mediaId == null) return null;
    const m = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(mediaId));
    if (!m || m.branch_id !== branchId || m.purged_at || ['photo_control', 'certificate'].includes(m.purpose)) throw bad('media', 'Foto ungültig');
    return m.id;
  };

  const registration = registerSelfRegistration({ route, db, needAdmin, HttpError, bad, mailer: registrationMail, posApi: () => posApi });

  // --- Konfiguration, Anmeldung -------------------------------------------
  route('GET', '/api/config', (ctx) => ({
    demo, langs: LANGS, trusted_hosts: trustedHosts, registration_enabled: registration.enabled(),
    notification_channels: j(db.prepare("SELECT value FROM settings WHERE key = 'notification_channels'").get()?.value, []),
    has_admin: !!db.prepare('SELECT 1 FROM users WHERE is_admin = 1 AND active = 1').get(),
  }));

  if (demo) {
    const personas = {
      admin: 'demo.admin', manager_halle: 'demo.leitung.halle', manager_leuna: 'demo.leitung.leuna', trainer: 'demo.trainer',
      employee_halle: 'demo.mitarbeiter.halle', employee_leuna: 'demo.mitarbeiter.leuna', shift_lead_halle: 'demo.schichtfuehrer.halle', driver_halle: 'demo.fahrer.halle',
    };
    route('POST', '/api/demo/session', (ctx) => {
      const username = typeof ctx.body.persona === 'string' && Object.hasOwn(personas, ctx.body.persona) ? personas[ctx.body.persona] : null;
      if (!username) throw bad('persona');
      const u = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      ctx.setCookie(createSession(db, u.id));
      return { ok: true };
    });
  }

  route('POST', '/api/login', (ctx) => {
    const { username = '', password = '' } = ctx.body;
    if (typeof username !== 'string' || typeof password !== 'string') throw bad('login', 'Benutzername und Passwort eingeben');
    const key = `${String(username).toLowerCase()}|${ctx.ip}`;
    if (!loginAllowed(key)) throw new HttpError(429, 'rate_limited', 'Zu viele Versuche. Bitte 15 Minuten warten.');
    const u = db.prepare('SELECT id, password_hash FROM users WHERE username = ? AND active = 1').get(String(username));
    if (!u || !verifyPassword(password, u.password_hash)) { loginFailed(key); throw new HttpError(401, 'bad_login', 'Anmeldung fehlgeschlagen'); }
    loginSucceeded(key);
    ctx.setCookie(createSession(db, u.id));
    audit(db, { actor: u.id, action: 'login', entity: 'user', id: u.id });
    return { ok: true };
  });
  route('POST', '/api/logout', (ctx) => { destroySession(db, ctx.token); ctx.setCookie('', true); return { ok: true }; });
  route('GET', '/api/me', (ctx) => {
    const u = needUser(ctx, { allowPasswordChange: true });
    const branches = branchIdsFor(db, u).map((id) => {
      const b = db.prepare('SELECT id, code, name FROM branches WHERE id = ?').get(id);
      return { ...b, roles: rolesIn(u, id) };
    });
    return { id: u.id, username: u.username, display_name: u.display_name, is_admin: u.is_admin, lang: u.lang, must_change_password: u.must_change_password, branches, ...(u.is_admin ? { registration_pending: db.prepare("SELECT COUNT(*) AS n FROM staff_registrations WHERE status = 'pending'").get().n } : {}) };
  });
  route('PUT', '/api/me/lang', (ctx) => {
    const u = needUser(ctx);
    if (!LANGS.includes(ctx.body.lang)) throw bad('lang');
    db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(ctx.body.lang, u.id);
    return { ok: true };
  });

  // --- Medien (Fotos, Belege) ------------------------------------------------
  route('POST', '/api/media', async (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const purpose = ctx.query.get('purpose') || 'evidence';
    if (!['evidence', 'problem', 'goods', 'oil', 'receipt', 'certificate', 'product', 'sop'].includes(purpose)) throw bad('purpose');
    if (purpose === 'sop' && !u.is_admin) throw forbidden(); // Anleitungsfotos pflegt nur der Betreiber
    // Anleitungs-Videos (nur Betreiber) bis 80 MB, sonst Fotos/PDF bis 8 MB
    let buf = await readBody(ctx.req, purpose === 'sop' ? 80 * 1024 * 1024 : 8 * 1024 * 1024);
    const mime = sniffMime(buf);
    if (!mime || (mime === 'application/pdf' && !['receipt', 'certificate'].includes(purpose))) throw bad('file_type', 'Nur JPG, PNG oder WEBP (Beleg/Nachweis auch PDF, Anleitungen auch MP4/WEBM-Video)');
    if (mime.startsWith('video/') && purpose !== 'sop') throw bad('file_type', 'Videos nur für Anleitungen');
    if (!mime.startsWith('video/') && buf.length > 8 * 1024 * 1024) throw new HttpError(413, 'too_large', 'Datei zu groß');
    // Standort, Gerät und andere Zusatzdaten nie speichern – auch wenn die App das Foto nicht verkleinert hat
    if (mime.startsWith('image/')) { try { buf = stripMetadata(buf, mime); } catch { throw bad('file_type', 'Das Foto ist beschädigt oder nicht lesbar. Bitte neu aufnehmen.'); } }
    const key = randomBytes(18).toString('hex');
    writeFileSync(join(uploadDir, key), buf, { mode: 0o600 });
    const id = db.prepare('INSERT INTO media (branch_id, storage_key, mime, size, purpose, uploaded_by, title, source, lib_status) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(branchId, key, mime, buf.length, purpose, u.id, purpose === 'sop' ? String(ctx.query.get('title') || '').slice(0, 120) || null : null,
        purpose === 'sop' ? String(ctx.query.get('source') || '').slice(0, 200) || null : null, purpose === 'sop' ? 'draft' : null).lastInsertRowid;
    audit(db, { actor: u.id, branch: branchId, action: 'upload', entity: 'media', id: Number(id), payload: { purpose, mime, size: buf.length } });
    return { id: Number(id) };
  }, { raw: true });
  route('GET', '/api/media/:id', (ctx) => {
    needUser(ctx);
    const m = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(ctx.params.id));
    if (!m || m.purged_at) throw notFound();
    // Anleitungsfotos (SOP) sind filialübergreifend sichtbar – nur Arbeitsschritte, keine Personen
    if (m.purpose !== 'sop') needBranch(ctx, m.branch_id);
    // Persönliche Nachweise: nur die Person selbst und die Leitung der Filiale
    if (['certificate','photo_control'].includes(m.purpose) && m.uploaded_by !== ctx.user.id && !can(ctx.user, m.branch_id, 'manager', 'admin', ...(m.purpose === 'photo_control' ? ['shift_lead'] : []))) throw forbidden();
    // Nachweise gelöschter Konten sieht nur noch der Betreiber
    if (!ctx.user.is_admin && db.prepare('SELECT 1 FROM certificates c JOIN retained_records k ON k.user_id = c.user_id WHERE c.media_id = ?').get(m.id)) throw notFound();
    const file = join(uploadDir, m.storage_key);
    if (!existsSync(file)) throw notFound();
    const data = readFileSync(file);
    // Videos brauchen Teilabrufe (Range), sonst spielen iPhones sie nicht ab
    const range = /^bytes=(\d*)-(\d*)$/.exec(ctx.req.headers.range || '');
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, data.length - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      if (start >= data.length || start > end) { ctx.res.writeHead(416, { ...SEC_HEADERS, 'Content-Range': `bytes */${data.length}` }); ctx.res.end(); return undefined; }
      ctx.res.writeHead(206, { ...SEC_HEADERS, 'Content-Type': m.mime, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1, 'Cache-Control': ['photo_control','certificate'].includes(m.purpose) ? 'no-store' : 'private, max-age=3600' });
      ctx.res.end(data.subarray(start, end + 1));
      return undefined;
    }
    ctx.res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': m.mime, 'Accept-Ranges': 'bytes', 'Content-Length': data.length, 'Cache-Control': ['photo_control','certificate'].includes(m.purpose) ? 'no-store' : 'private, max-age=3600', 'Content-Disposition': 'inline' });
    ctx.res.end(data);
    return undefined;
  });

  route('GET', '/api/branches', (ctx) => {
    const u = needUser(ctx);
    return branchIdsFor(db, u).map((id) => db.prepare('SELECT b.id, b.code, b.name, b.company_id, c.name AS company_name FROM branches b JOIN companies c ON c.id = b.company_id WHERE b.id = ?').get(id));
  });

  // --- Mitarbeiter: Schicht ---------------------------------------------------
  // Einfache Übersicht für Mitarbeiter: Täglich (heute), Wöchentlich (diese Woche), Monatlich (dieser Monat).
  route('GET', '/api/tasks/overview', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const L = ctx.query.get('lang') || 'de';
    const today = berlinDate();
    const night = nightDay(), gate = workGate(db, u.id, branchId, null, today).ok ? { ok: true } : taskGate(db, u.id, branchId, null, workDay());
    if (!gate.ok) return { locked: true, gate };
    generateTasks(db, branchId, today);
    const lead = can(u, branchId, 'shift_lead', 'manager', 'admin');
    const title = (t) => { const x = j(t.title); return x[L] || x.de || ''; };
    const row = (t, o, date) => ({ id: o?.id || null, template_id: t.id, title: title(t), icon: t.icon, shift: t.shift, date,
      previous_day: !!night && date === night,
      status: o ? o.status : date < today ? 'missed' : 'upcoming', done_by: o?.done_by || null, done_at: o?.completed_at || null, mine: !o?.assigned_to || o.assigned_to === u.id });
    const tpls = db.prepare(`SELECT * FROM task_templates WHERE branch_id = ? AND active = 1 ${lead ? '' : "AND role = 'all'"} ORDER BY shift, position`).all(branchId);
    const occ = db.prepare(`SELECT o.*, cu.display_name done_by FROM task_occurrences o LEFT JOIN users cu ON cu.id = o.completed_by
      WHERE o.template_id = ? AND o.work_date = ?`);
    const dow = isoWeekday(today);
    const monday = addDays(today, 1 - dow);
    const shiftOrder = { open: 0, run: 1, close: 2 };
    // Vor 06:00: noch offene Aufgaben des laufenden Betriebstags, mit ihrem Datum
    const previous = (t) => { const o = night && occ.get(t.id, night); return o && ['open', 'rework'].includes(o.status) ? [row(t, o, night)] : []; };
    const daily = tpls.filter((t) => t.frequency === 'daily').flatMap((t) => { const o = occ.get(t.id, today); return [...previous(t), ...(o && !laterTwin(db, o, night) ? [row(t, o, today)] : [])]; })
      .sort((a, b) => shiftOrder[a.shift] - shiftOrder[b.shift]);
    const weekly = tpls.filter((t) => t.frequency === 'weekly' && !t.interval_days && !t.fryer_id).flatMap((t) =>
      [...(night < monday ? previous(t) : []), ...[...t.weekdays].map(Number).filter((d) => d >= 1 && d <= 7).map((d) => { const date = addDays(monday, d - 1); return row(t, occ.get(t.id, date), date); })])
      .sort((a, b) => a.date.localeCompare(b.date));
    const ym = today.slice(0, 8);
    const monthly = tpls.filter((t) => t.frequency === 'monthly' && t.month_day).map((t) => { const date = ym + String(t.month_day).padStart(2, '0'); return row(t, occ.get(t.id, date), date); })
      .sort((a, b) => a.date.localeCompare(b.date));
    const open = (arr) => arr.filter((x) => ['open', 'rework', 'missed'].includes(x.status) && x.date <= today).length;
    return { today, daily, weekly, monthly, open: { daily: open(daily), weekly: open(weekly), monthly: open(monthly) } };
  });

  route('GET', '/api/shift/next', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const shift = ctx.query.get('shift');
    if (!SHIFTS.includes(shift)) throw bad('shift');
    const date = berlinDate();
    // Serverseitige Sperre: ohne Freigabe bzw. Hygiene-Check keine regulären Aufgaben (Lernbereiche bleiben offen)
    // Vor 06:00 zählen die Aufgaben des laufenden Betriebstags mit dessen Hygiene-Check, Besetzung und Stationsplan
    const night = nightDay(), gate = workGate(db, u.id, branchId, shift, date), nightGate = night ? taskGate(db, u.id, branchId, shift, night) : gate;
    if (!gate.ok && !nightGate.ok) return { locked: true, gate: nightGate, next: null, tasks: [], personal: [], team_open: [] };
    generateTasks(db, branchId, date);
    runReminders(db, branchId, date);
    const plan = new Map((night ? [night, date] : [date]).map((d) => { const { active } = autoAssign(db, branchId, d, shift, notify);
      return [d, { active, personal: active && shiftCandidates(db, branchId, d, shift).includes(u.id), mine: myStationIds(db, u.id, branchId, shift, d) }]; }));
    const at = (t) => plan.get(taskDay(t.work_date));
    const rows = db.prepare(`${OCC_SELECT} WHERE o.branch_id = ? AND o.shift = ?
      AND (o.work_date = ? OR (o.work_date < ? AND (t.carry_over = 1 OR o.work_date = ?) AND o.status IN ('open','rework')))
      ORDER BY CASE o.status WHEN 'rework' THEN 0 ELSE 1 END, o.work_date, o.position`).all(branchId, shift, date, date, night ?? '')
      .filter((r) => (r.work_date === date ? gate : nightGate).ok && !laterTwin(db, r, night));
    // Frühdienst: Vom Vortag ist nichts offen, für die Öffnung des neuen Tages fehlt der Hygiene-Check (Betrieb/Schließung sind bis 06:00 einfach fertig)
    if (!gate.ok && !rows.length && shift === 'open') return { locked: true, gate, next: null, tasks: [], personal: [], team_open: [] };
    const L = lang(ctx);
    const mine = [...new Set([...plan.values()].flatMap((p) => p.mine))];
    const lead = can(u, branchId, 'shift_lead', 'manager', 'admin');
    // Struktur: mit Positionsplan sieht die Person nur ihre Stationen + allgemeine Aufgaben, ihre Stationen zuerst
    let tasks = rows.filter((r) => lead || (r.role || 'all') === 'all').map((r) => taskView(db, r, L, u));
    // Persönliche Ansicht: Ist die Verteilung aktiv und die Person eingeteilt, sieht sie nur ihre eigenen Aufgaben
    const personal = [...plan.values()].some((p) => p.personal);
    const teamOpen = personal ? tasks.filter((t) => at(t).personal && t.assigned_to && t.assigned_to !== u.id && ['open', 'rework'].includes(t.status)).length : 0;
    if (personal) tasks = tasks.filter((t) => !at(t).personal || t.assigned_to === u.id || (!t.assigned_to && !['open', 'rework'].includes(t.status) && t.completed_by === u.display_name));
    const otherCount = mine.length ? tasks.filter((t) => t.station_id && at(t).mine.length && !at(t).mine.includes(t.station_id)).length : 0;
    if (mine.length) {
      tasks = tasks.filter((t) => !t.station_id || !at(t).mine.length || at(t).mine.includes(t.station_id));
      const rank = (t) => (t.status === 'rework' ? 0 : t.station_id ? 1 : 2);
      tasks.sort((a, b) => rank(a) - rank(b) || a.work_date.localeCompare(b.work_date) || a.position - b.position);
    }
    const isDone = (t) => ['done', 'approved'].includes(t.status);
    const actionable = tasks.filter((t) => ['open', 'rework'].includes(t.status));
    const next = actionable.find((t) => t.qualified && t.photo_control?.status !== 'pending') || null;
    const groupMap = new Map();
    for (const t of tasks) {
      const key = t.station_id || 0;
      if (!groupMap.has(key)) groupMap.set(key, { station_id: t.station_id, station: t.station, done: 0, total: 0 });
      const g = groupMap.get(key); g.total++; if (isDone(t)) g.done++;
    }
    return {
      date, shift, my_station_ids: mine, personal, team_open: teamOpen, distribution_active: [...plan.values()].some((p) => p.active),
      total: tasks.length, done: tasks.filter(isDone).length,
      problems: tasks.filter((t) => t.status === 'problem').length,
      other_station_tasks: otherCount,
      groups: [...groupMap.values()].sort((a, b) => (a.station_id ? 0 : 1) - (b.station_id ? 0 : 1)),
      open_trainings: openTrainings(db, branchId).filter((o) => o.user_id === u.id).map((o) => ({ course_id: o.course_id, title: o.title, expired: o.expired })),
      blocked: actionable.filter((t) => !t.qualified).map((t) => ({ id: t.id, title: t.title, icon: t.icon, station: t.station, work_date: t.work_date, previous_day: t.previous_day,
        reason: !t.course_ok ? 'course' : 'station', required_course_id: t.required_course_id })),
      photo_pending: actionable.filter(t=>t.photo_control?.status==='pending').length,
      next,
    };
  });

  route('GET', '/api/tasks/:id', (ctx) => {
    const u = needUser(ctx);
    const row = db.prepare(`${OCC_SELECT} WHERE o.id = ?`).get(Number(ctx.params.id));
    if (!row) throw notFound();
    needBranch(ctx, row.branch_id);
    return taskView(db, row, lang(ctx), u);
  });

  // Hilfe direkt bei der Aufgabe: Text der Aufgabe und freigegebene Anleitung auf Deutsch und Arabisch (mit Fotos).
  route('GET', '/api/tasks/:id/help', (ctx) => {
    needUser(ctx);
    const row = db.prepare(`${OCC_SELECT} WHERE o.id = ?`).get(Number(ctx.params.id));
    if (!row) throw notFound();
    needBranch(ctx, row.branch_id);
    const title = j(row.title), hint = j(row.hint);
    const out = { task: { de: { title: title.de, hint: hint.de || null }, ar: { title: title.ar || null, hint: hint.ar || null } }, sop: null };
    const resolved = resolveSop(db, row);
    if (resolved.device) out.device = resolved.device; // gerätegenau: Typ, Blocker wenn keine freigegebene Geräte-Anleitung
    if (resolved.sop_id) {
      const sop = db.prepare('SELECT * FROM sops WHERE id = ?').get(resolved.sop_id);
      const v = db.prepare("SELECT * FROM sop_versions WHERE sop_id = ? AND status = 'approved' ORDER BY version_no DESC LIMIT 1").get(resolved.sop_id);
      if (v) {
        const c = j(v.content);
        const reviewed = v.reviewed_langs.split(',');
        out.sop = { id: sop.id, code: sop.code, version: v.version_no, safety_review: sop.safety_review,
          de: c.de || null, ar: c.ar || null, ar_reviewed: reviewed.includes('ar') };
      } else out.sop = { id: sop.id, code: sop.code, published: false };
    }
    return out;
  });

  route('POST', '/api/tasks/:id/complete', (ctx) => {
    const u = needUser(ctx);
    const row = db.prepare(`${OCC_SELECT} WHERE o.id = ?`).get(Number(ctx.params.id));
    if (!row) throw notFound();
    const branchId = needBranch(ctx, row.branch_id);
    if (!['open', 'rework'].includes(row.status)) throw new HttpError(409, 'not_open', 'Aufgabe ist nicht offen');
    { const g = taskGate(db, u.id, branchId, row.shift, row.work_date); if (!g.ok) throw new HttpError(403, g.reason, g.message); }
    const day = taskDay(row.work_date); // Nachweise zählen für den Betriebstag der Aufgabe: Was gestern Abend erfasst wurde, gilt bis 06:00
    if (row.required_course_id && !qualification(db, u.id, row.required_course_id, branchId).ok) throw new HttpError(403, 'not_qualified', 'Schulung oder praktische Freigabe fehlt');
    if (!stationAccess(db, u, row.station_id, branchId, day)) throw new HttpError(403, 'not_certified', 'Für diese Station nicht freigegeben');
    if (row.role === 'shift_lead' && !can(u, branchId, 'shift_lead', 'manager', 'admin')) throw new HttpError(403, 'shift_lead_only', 'Diese Aufgabe ist für Schichtführer');
    if (row.assigned_to && row.assigned_to !== u.id && !can(u, branchId, 'manager', 'shift_lead', 'admin')) throw new HttpError(403, 'assigned_other', 'Diese Aufgabe ist einer anderen Person zugewiesen');
    const action = row.action || row.link;
    if (action === 'oil_change') throw new HttpError(409, 'oil_change_missing', 'Ölwechsel im Ölmanager eintragen – die Aufgabe wird dann automatisch erledigt');
    if (action === 'oil_check') {
      const missing = db.prepare('SELECT * FROM fryers WHERE branch_id = ? AND blocked = 0').all(branchId).filter((f) => !oilStatus(db, f, day).measured_today && !oilStatus(db, f).measured_today);
      if (missing.length) throw new HttpError(409, 'oil_check_missing', `Noch nicht geprüft: ${missing.map((f) => f.name).join(', ')}`);
    }
    if (action === 'inventory' && inventoryStatus(db, branchId, day).state !== 'done' && inventoryStatus(db, branchId).state !== 'done') throw new HttpError(409, 'inventory_missing', 'Erst die Inventur dieser Woche abschließen');
    if (action === 'daily_early' || action === 'daily_late') {
      // Es zählt der Tag der Aufgabe: Nach Mitternacht hakt die Zählung des Vortags nicht die Aufgabe des neuen Tages ab
      const st = dailyStatus(db, branchId, row.work_date)[action === 'daily_early' ? 'early' : 'late'];
      if (!['on_time', 'late_done'].includes(st.state)) throw new HttpError(409, 'daily_missing', 'Erst die Tagesinventur abschließen');
    }
    if (action === 'marinade') {
      // Jede Marinier-Aufgabe braucht eine neue Charge im Protokoll seit der letzten erledigten Marinier-Aufgabe (sonst seit heute 0 Uhr)
      const last = db.prepare("SELECT MAX(completed_at) t FROM task_occurrences o JOIN task_templates t2 ON t2.id = o.template_id WHERE o.branch_id = ? AND t2.action = 'marinade' AND o.status = 'done'").get(branchId).t;
      const since = last && berlinDate(new Date(last)) >= day ? last : berlinToUtc(day, '00:00').toISOString(); // Mitternacht in Berlin, unabhängig von der Server-Zeitzone
      if (!db.prepare('SELECT 1 FROM marinade_batches WHERE branch_id = ? AND created_at > ?').get(branchId, since)) throw new HttpError(409, 'marinade_missing', 'Erst die Charge im Marinierprotokoll eintragen');
    }
    if (action === 'pest_check') {
      const lastPest = db.prepare('SELECT created_at FROM pest_checks WHERE branch_id = ? ORDER BY id DESC LIMIT 1').get(branchId);
      if (!lastPest || workDay(new Date(lastPest.created_at)) !== day) throw new HttpError(409, 'pest_missing', 'Erst die Schädlingskontrolle ausfüllen');
    }
    const policy = photoPolicy(db,row);
    const run = policy?.id ? db.prepare('SELECT * FROM photo_control_runs WHERE id=?').get(policy.id) : null;
    const strict = policy ? approvedPhotos(db,run,uploadDir) : null;
    if(policy && (!strict || run.owner_id!==u.id)) throw new HttpError(409,'photo_control_required','Alle Pflichtfotos und persönliche Freigabe erforderlich');
    const photo = policy ? strict.at(-1).media_id : mediaInBranch(ctx.body.media_id, branchId);
    if(row.requires_photo && !photo) throw bad('photo_required','Foto ist Pflicht');
    const before = !policy && row.photo_pair ? mediaInBranch(ctx.body.before_media_id,branchId) : null;
    if(!policy && row.photo_pair && (!before || !photo || before===photo)) throw bad('photo_pair_required','Vorher- und Nachher-Foto sind Pflicht und müssen verschieden sein');
    let value = null;
    if (row.measure_unit) {
      value = Number(ctx.body.value);
      if (ctx.body.value === '' || ctx.body.value == null || !Number.isFinite(value)) throw bad('value_required', 'Messwert fehlt');
    }
    const note = ctx.body.note ? String(ctx.body.note).slice(0, 500) : null;
    // Pflichtschritte der freigegebenen Anleitung: jeder einzeln abgehakt, sonst kein Abschluss
    const checklist = checkChecklist(db, row, ctx.body.checked, bad);
    return tx(db, () => {
      db.prepare("UPDATE task_occurrences SET status = 'done', completed_by = ?, completed_at = ?, measured_value = ?, note = ?, checklist = ? WHERE id = ?")
        .run(u.id, new Date().toISOString(), value, note, checklist ? JSON.stringify(checklist) : null, row.id);
      if(strict) for(const e of strict) db.prepare('INSERT INTO task_evidence(occurrence_id,media_id,created_by,kind) VALUES(?,?,?,?)').run(row.id,e.media_id,u.id,policy.slots[e.slot].phase);
      else {
        if (before) db.prepare("INSERT INTO task_evidence (occurrence_id, media_id, created_by, kind) VALUES (?,?,?,'before')").run(row.id, before, u.id);
        if (photo) db.prepare('INSERT INTO task_evidence (occurrence_id, media_id, created_by, kind) VALUES (?,?,?,?)').run(row.id, photo, u.id, row.photo_pair ? 'after' : null);
      }
      let deviation = null;
      const out = value != null && ((row.limit_min != null && value < row.limit_min) || (row.limit_max != null && value > row.limit_max));
      if (out) {
        const title = j(row.title).de;
        const pid = db.prepare("INSERT INTO problems (branch_id, occurrence_id, source, description, media_id, reported_by) VALUES (?,?,?,?,?,?)")
          .run(branchId, row.id, 'limit', `Grenzwert verletzt: ${title} = ${value} ${row.measure_unit} (freigegeben ${row.limit_min ?? '–'} bis ${row.limit_max ?? '–'})`, photo, u.id).lastInsertRowid;
        db.prepare("UPDATE task_occurrences SET status = 'problem' WHERE id = ?").run(row.id);
        notify(db, branchId, 'deviation', `Grenzwert verletzt: ${title}`, `problem:${pid}`);
        deviation = Number(pid);
      }
      audit(db, { actor: u.id, branch: branchId, action: 'complete', entity: 'task', id: row.id, payload: { value, photo, deviation } });
      return { ok: true, deviation };
    });
  });

  route('POST', '/api/tasks/:id/problem', (ctx) => {
    const u = needUser(ctx);
    const row = db.prepare('SELECT o.*, t.title FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.id = ?').get(Number(ctx.params.id));
    if (!row) throw notFound();
    const branchId = needBranch(ctx, row.branch_id);
    const desc = String(ctx.body.description || '').trim();
    if (desc.length < 2) throw bad('description', 'Bitte kurz beschreiben');
    const photo = mediaInBranch(ctx.body.media_id, branchId);
    return tx(db, () => {
      const cat = ctx.body.category && PROBLEM_CATEGORIES.includes(ctx.body.category) ? ctx.body.category : null;
      const prio = PRIORITIES.includes(ctx.body.priority) ? ctx.body.priority : 'normal';
      const pid = db.prepare('INSERT INTO problems (branch_id, occurrence_id, description, media_id, reported_by, category, priority) VALUES (?,?,?,?,?,?,?)')
        .run(branchId, row.id, desc.slice(0, 1000), photo, u.id, cat, prio).lastInsertRowid;
      problemEvent(db, Number(pid), u.id, 'reported', null);
      if (prio === 'critical') ctlNotify(db, branchId, 'critical', `Kritische Störung: ${desc.slice(0, 80)}`, `remind:prob-critical:${pid}`, null, 'manager');
      db.prepare("UPDATE task_occurrences SET status = 'problem' WHERE id = ?").run(row.id);
      notify(db, branchId, 'problem', `Problem gemeldet: ${j(row.title).de}`, `problem:${pid}`);
      audit(db, { actor: u.id, branch: branchId, action: 'report_problem', entity: 'problem', id: Number(pid), payload: { task: row.id } });
      return { ok: true, problem_id: Number(pid) };
    });
  });

  route('POST', '/api/problems', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const desc = String(ctx.body.description || '').trim();
    if (desc.length < 2) throw bad('description', 'Bitte kurz beschreiben');
    const photo = mediaInBranch(ctx.body.media_id, branchId);
    const cat = ctx.body.category || null;
    if (cat && !PROBLEM_CATEGORIES.includes(cat)) throw bad('category');
    const prio = ctx.body.priority || 'normal';
    if (!PRIORITIES.includes(prio)) throw bad('priority');
    const pid = db.prepare('INSERT INTO problems (branch_id, description, media_id, reported_by, category, priority) VALUES (?,?,?,?,?,?)').run(branchId, desc.slice(0, 1000), photo, u.id, cat, prio).lastInsertRowid;
    problemEvent(db, Number(pid), u.id, 'reported', null);
    notify(db, branchId, 'problem', 'Problem gemeldet', `problem:${pid}`);
    if (prio === 'critical') ctlNotify(db, branchId, 'critical', `Kritische Störung: ${desc.slice(0, 80)}`, `remind:prob-critical:${pid}`, null, 'manager');
    audit(db, { actor: u.id, branch: branchId, action: 'report_problem', entity: 'problem', id: Number(pid) });
    return { ok: true, problem_id: Number(pid) };
  });

  // --- Anleitungen -----------------------------------------------------------
  route('GET', '/api/sops/:id', (ctx) => {
    needUser(ctx);
    const sop = db.prepare('SELECT * FROM sops WHERE id = ?').get(Number(ctx.params.id));
    if (!sop) throw notFound();
    const v = db.prepare("SELECT * FROM sop_versions WHERE sop_id = ? AND status = 'approved' ORDER BY version_no DESC LIMIT 1").get(sop.id);
    if (!v) return { id: sop.id, code: sop.code, published: false };
    const L = lang(ctx);
    const content = j(v.content);
    const reviewed = v.reviewed_langs.split(',');
    const shownLang = content[L] ? L : 'de';
    return { id: sop.id, code: sop.code, icon: sop.icon, published: true, version: v.version_no, safety_review: sop.safety_review,
      lang: shownLang, translation_reviewed: reviewed.includes(shownLang), ...content[shownLang] };
  });

  // --- Manager: Probleme, Nacharbeit, Freigaben -------------------------------
  route('GET', '/api/problems', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const status = ctx.query.get('status');
    return db.prepare(`SELECT p.*, u.display_name AS reported_by_name, t.title AS task_title, o.status AS task_status, au.display_name AS assigned_name,
        CASE WHEN p.status != 'resolved' AND p.due_at < strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END AS overdue
      FROM problems p JOIN users u ON u.id = p.reported_by LEFT JOIN users au ON au.id = p.assigned_to LEFT JOIN task_occurrences o ON o.id = p.occurrence_id
      LEFT JOIN task_templates t ON t.id = o.template_id
      WHERE p.branch_id = ? AND (? IS NULL OR p.status = ?) ORDER BY p.id DESC LIMIT 200`).all(branchId, status, status)
      .map((p) => ({ ...p, task_title: p.task_title ? j(p.task_title).de : null }));
  });
  route('POST', '/api/problems/:id/rework', (ctx) => {
    const u = needUser(ctx);
    const p = db.prepare('SELECT * FROM problems WHERE id = ?').get(Number(ctx.params.id));
    if (!p) throw notFound();
    const branchId = needBranch(ctx, p.branch_id, 'manager', 'admin');
    if (p.status === 'resolved') throw new HttpError(409, 'resolved');
    return tx(db, () => {
      db.prepare("UPDATE problems SET status = 'rework', manager_note = ? WHERE id = ?").run(String(ctx.body.note || '').slice(0, 500), p.id);
      const occ = p.occurrence_id ? db.prepare('SELECT o.completed_by, t.category FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.id = ?').get(p.occurrence_id) : null;
      let cat = p.category;
      if (!cat && occ) { cat = TEMPLATE_CAT_TO_INCIDENT[occ.category] || 'other'; db.prepare('UPDATE problems SET category = ? WHERE id = ?').run(cat, p.id); }
      problemEvent(db, p.id, u.id, 'rework', String(ctx.body.note || '').slice(0, 300) || null, occ?.completed_by || null);
      if (occ?.completed_by) checkRetraining(db, branchId, occ.completed_by, cat || 'other', ctlNotify);
      if(p.occurrence_id){
        db.prepare("UPDATE task_occurrences SET status='rework',completed_by=NULL,completed_at=NULL WHERE id=?").run(p.occurrence_id);
        db.prepare("UPDATE photo_control_runs SET status='rework',round=round+1,review_note=? WHERE occurrence_id=?").run(String(ctx.body.note||'').slice(0,300),p.occurrence_id);
      }
      audit(db, { actor: u.id, branch: branchId, action: 'rework', entity: 'problem', id: p.id, payload: { note: ctx.body.note } });
      return { ok: true };
    });
  });
  route('POST', '/api/problems/:id/resolve', (ctx) => {
    const u = needUser(ctx);
    const p = db.prepare('SELECT * FROM problems WHERE id = ?').get(Number(ctx.params.id));
    if (!p) throw notFound();
    const branchId = needBranch(ctx, p.branch_id, 'manager', 'admin');
    const note = String(ctx.body.note || '').trim();
    if (note.length < 2) throw bad('note', 'Maßnahme beschreiben');
    return tx(db, () => {
      db.prepare("UPDATE problems SET status = 'resolved', manager_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?").run(note.slice(0, 500), u.id, new Date().toISOString(), p.id);
      problemEvent(db, p.id, u.id, 'resolved', note.slice(0, 300));
      if (p.occurrence_id) {
        const o = db.prepare(`${OCC_SELECT} WHERE o.id=?`).get(p.occurrence_id);
        if(o.status==='problem'){
          if(photoPolicy(db,o)){
            db.prepare("UPDATE task_occurrences SET status='rework',completed_by=NULL,completed_at=NULL WHERE id=?").run(o.id);
            db.prepare("UPDATE photo_control_runs SET status='rework',round=round+1,review_note='Störung bearbeitet – neue Fotokontrolle' WHERE occurrence_id=?").run(o.id);
          }else db.prepare("UPDATE task_occurrences SET status='approved' WHERE id=?").run(o.id);
        }
      }
      audit(db, { actor: u.id, branch: branchId, action: 'resolve', entity: 'problem', id: p.id, payload: { note } });
      return { ok: true };
    });
  });

  route('GET', '/api/shift/tasks', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'shift_lead', 'trainer', 'admin');
    const date = ctx.query.get('date') || berlinDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('date');
    if (date === berlinDate()) generateTasks(db, branchId, date);
    const shift = ctx.query.get('shift');
    const today = date === berlinDate(), night = today ? nightDay() : null;
    if (today && shift) for (const d of night ? [night, date] : [date]) autoAssign(db, branchId, d, shift, notify);
    return db.prepare(`${OCC_SELECT} WHERE o.branch_id = ? AND (? IS NULL OR o.shift = ?)
      AND (o.work_date = ? OR (? AND o.work_date < ? AND (t.carry_over = 1 OR o.work_date = ?) AND o.status IN ('open','rework'))) ORDER BY o.shift, o.work_date, o.position`)
      .all(branchId, shift, shift, date, today ? 1 : 0, date, night ?? '').filter((r) => !laterTwin(db, r, night)).map((r) => taskView(db, r, lang(ctx), u));
  });

  route('POST', '/api/shifts/approve', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const { date, shift } = ctx.body;
    if (!SHIFTS.includes(shift) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw bad('shift');
    if (db.prepare('SELECT 1 FROM shift_approvals WHERE branch_id = ? AND work_date = ? AND shift = ?').get(branchId, date, shift)) throw new HttpError(409, 'already_approved', 'Schicht ist bereits freigegeben');
    const open = db.prepare("SELECT COUNT(*) n FROM task_occurrences WHERE branch_id = ? AND work_date = ? AND shift = ? AND status IN ('open','rework','problem')").get(branchId, date, shift).n;
    const strictOpen=db.prepare(`${OCC_SELECT} WHERE o.branch_id=? AND o.work_date=? AND o.shift=? AND o.status IN ('open','rework','problem')`).all(branchId,date,shift).some(r=>photoPolicy(db,r));
    if(strictOpen)throw new HttpError(409,'photo_control_required','Offene Pflichtfotokontrollen verhindern die Schichtfreigabe');
    const note = String(ctx.body.note || '').trim();
    if (open && note.length < 2) throw bad('open_tasks', `Noch ${open} offene Aufgaben. Bitte Begründung angeben.`);
    return tx(db, () => {
      db.prepare('INSERT INTO shift_approvals (branch_id, work_date, shift, approved_by, note) VALUES (?,?,?,?,?)').run(branchId, date, shift, u.id, note || null);
      db.prepare("UPDATE task_occurrences SET status = 'approved' WHERE branch_id = ? AND work_date = ? AND shift = ? AND status = 'done'").run(branchId, date, shift);
      audit(db, { actor: u.id, branch: branchId, action: 'approve_shift', entity: 'shift', payload: { date, shift, open, note } });
      return { ok: true, open };
    });
  });

  route('GET', '/api/reports/shift', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    const date = ctx.query.get('date') || berlinDate();
    const shift = ctx.query.get('shift');
    if (!SHIFTS.includes(shift)) throw bad('shift');
    if (date === berlinDate()) generateTasks(db, branchId, date);
    const tasks = db.prepare(`${OCC_SELECT} WHERE o.branch_id = ? AND o.work_date = ? AND o.shift = ? ORDER BY o.position`).all(branchId, date, shift).map((r) => taskView(db, r, 'de', u));
    const problems = db.prepare(`SELECT p.id, p.description, p.status, p.manager_note, p.source FROM problems p JOIN task_occurrences o ON o.id = p.occurrence_id
      WHERE p.branch_id = ? AND o.work_date = ? AND o.shift = ?`).all(branchId, date, shift);
    const approval = db.prepare('SELECT a.*, u.display_name FROM shift_approvals a JOIN users u ON u.id = a.approved_by WHERE branch_id = ? AND work_date = ? AND shift = ?').get(branchId, date, shift);
    const branch = db.prepare('SELECT name FROM branches WHERE id = ?').get(branchId).name;
    return {
      branch, date, shift, generated_at: new Date().toISOString(),
      counts: {
        total: tasks.length, done: tasks.filter((t) => ['done', 'approved'].includes(t.status)).length,
        open: tasks.filter((t) => ['open', 'rework'].includes(t.status)).length, problems: tasks.filter((t) => t.status === 'problem').length,
        photos: tasks.reduce((n, t) => n + t.photos.length, 0),
      },
      measurements: tasks.filter((t) => t.measure_unit && t.measured_value != null).map((t) => ({ title: t.title, value: t.measured_value, unit: t.measure_unit, by: t.completed_by, at: t.completed_at })),
      tasks, problems, approval: approval || null,
      oil: db.prepare('SELECT * FROM fryers WHERE branch_id = ?').all(branchId).map((f) => ({ name: f.name, ...oilStatus(db, f) })),
    };
  });

  route('GET', '/api/dashboard', (ctx) => {
    const u = needUser(ctx);
    const ids = ctx.query.get('branch') ? [needBranch(ctx, ctx.query.get('branch'), 'manager', 'shift_lead', 'trainer', 'admin')]
      : branchIdsFor(db, u).filter((b) => can(u, b, 'manager', 'shift_lead', 'trainer', 'admin'));
    if (!ids.length) throw forbidden();
    const date = berlinDate();
    return ids.map((branchId) => {
      generateTasks(db, branchId, date);
      runReminders(db, branchId, date);
      const c = db.prepare(`SELECT shift, status, COUNT(*) n FROM task_occurrences WHERE branch_id = ? AND (work_date = ? OR (work_date = ? AND status IN ('open','rework'))) GROUP BY shift, status`).all(branchId, date, workDay());
      const by = {};
      for (const r of c) { by[r.shift] ??= { open: 0, done: 0, problem: 0 }; const k = ['done', 'approved'].includes(r.status) ? 'done' : r.status === 'problem' ? 'problem' : 'open'; by[r.shift][k] += r.n; }
      const overdue = db.prepare("SELECT COUNT(*) n FROM task_occurrences WHERE branch_id = ? AND work_date < ? AND status IN ('open','rework')").get(branchId, workDay()).n;
      const learners = db.prepare("SELECT DISTINCT user_id FROM memberships WHERE branch_id = ? AND role = 'employee'").all(branchId).map((r) => r.user_id);
      const courses = db.prepare('SELECT id FROM courses WHERE active = 1').all();
      let qualifiedCount = 0;
      for (const l of learners) for (const cr of courses) if (qualification(db, l, cr.id, branchId).ok) qualifiedCount++;
      return {
        branch: db.prepare('SELECT id, name FROM branches WHERE id = ?').get(branchId),
        date, shifts: by, overdue,
        open_problems: db.prepare("SELECT COUNT(*) n FROM problems WHERE branch_id = ? AND status <> 'resolved'").get(branchId).n,
        photos_today: db.prepare("SELECT COUNT(*) n FROM media WHERE branch_id = ? AND created_at >= ?").get(branchId, date).n,
        training: { learners: learners.length, courses: courses.length, qualified: qualifiedCount },
        stock_below_min: stockOf(db, branchId).filter((s) => s.below_min).length,
        unknown_codes: db.prepare("SELECT COUNT(*) n FROM unknown_codes WHERE branch_id = ? AND status = 'open'").get(branchId).n,
        oil: db.prepare('SELECT * FROM fryers WHERE branch_id = ?').all(branchId).map((f) => ({ id: f.id, name: f.name, ...oilStatus(db, f) })),
        notifications: db.prepare("SELECT * FROM notifications WHERE branch_id = ? AND (audience = 'manager' OR (audience = 'admin' AND user_id = ?)) ORDER BY CASE kind WHEN 'critical' THEN 0 ELSE 1 END, id DESC LIMIT 12").all(branchId, u.id),
        ...stationDashboard(db, branchId),
        inventory: inventoryStatus(db, branchId, date),
        daily: dailyStatus(db, branchId), // Betriebstag
        marinade_batches: db.prepare("SELECT COUNT(*) n, SUM(CASE WHEN use_by IS NOT NULL AND use_by <= ? THEN 1 ELSE 0 END) expired FROM marinade_batches WHERE branch_id = ? AND status = 'active'").get(new Date().toISOString(), branchId),
        last_pest_check: db.prepare('SELECT created_at, infestation FROM pest_checks WHERE branch_id = ? ORDER BY id DESC LIMIT 1').get(branchId) || null,
        open_trainings: openTrainings(db, branchId),
        certificates: (() => {
          const ppl = db.prepare("SELECT DISTINCT u.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = ? AND m.role IN ('employee','shift_lead','trainer') AND u.active = 1").all(branchId);
          return { missing_ifsg43: ppl.filter((p) => certStatus(db, p.id, branchId, 'ifsg43').state !== 'approved').length,
            pending: db.prepare("SELECT COUNT(*) n FROM certificates WHERE branch_id = ? AND status = 'pending' AND user_id NOT IN (SELECT user_id FROM retained_records)").get(branchId).n };
        })(),
      };
    });
  });

  // --- Vorlagen (Manager) ------------------------------------------------------
  route('GET', '/api/templates', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin'), twins = photoTwins(db, branchId);
    return db.prepare('SELECT t.*, s.name AS station_name FROM task_templates t LEFT JOIN stations s ON s.id = t.station_id WHERE t.branch_id = ? ORDER BY t.shift, t.position').all(branchId)
      .map((t) => ({ ...t, photo_locked: photoLocked(db, ctx.user, t, can), photo_twin: twins.has(t.id), title: j(t.title), hint: j(t.hint), station_name: t.station_name ? j(t.station_name).de : null }));
  });
  // Admin/Leitung pflegen jede Aufgabe vollständig: Texte DE/AR, Schicht, Häufigkeit, Bereich, Symbol, Station, Rolle,
  // Anleitung (SOP), Schulungslektion, Reinigung (Zone, Mittel), Foto-Pflicht, Messwert und Grenzwerte (nur mit Quelle).
  const CATS = ['routine', 'hygiene', 'cleaning', 'haccp', 'equipment', 'goods', 'pest', 'maintenance', 'safety'];
  const FREQS = ['daily', 'weekly', 'monthly'];
  const txt = (v, max) => String(v ?? '').trim().slice(0, max);
  function applyTemplate(t, b, branchId) {
    const f = {};
    const title = j(t.title), hint = j(t.hint);
    if (b.title_de !== undefined) { if (!txt(b.title_de, 120)) throw bad('title_de', 'Deutscher Titel ist Pflicht'); title.de = txt(b.title_de, 120); }
    if (b.title_ar !== undefined) { if (txt(b.title_ar, 120)) title.ar = txt(b.title_ar, 120); else delete title.ar; }
    if (b.hint_de !== undefined) hint.de = txt(b.hint_de, 200);
    if (b.hint_ar !== undefined) { if (txt(b.hint_ar, 200)) hint.ar = txt(b.hint_ar, 200); else delete hint.ar; }
    f.title = JSON.stringify(title); f.hint = JSON.stringify(hint);
    if (b.shift !== undefined && b.shift !== t.shift) {
      if (!SHIFTS.includes(b.shift)) throw bad('shift');
      f.shift = b.shift;
      f.position = (db.prepare('SELECT MAX(position) m FROM task_templates WHERE branch_id = ? AND shift = ?').get(branchId, b.shift).m || 0) + 10;
    }
    if (b.category !== undefined) { if (!CATS.includes(b.category)) throw bad('category'); f.category = b.category; }
    if (b.frequency !== undefined) { if (!FREQS.includes(b.frequency)) throw bad('frequency'); f.frequency = b.frequency; }
    if (b.month_day !== undefined) {
      const d = b.month_day === '' || b.month_day == null ? null : Number(b.month_day);
      if (d != null && !(Number.isInteger(d) && d >= 1 && d <= 28)) throw bad('month_day', 'Monatstag 1–28');
      f.month_day = d;
    }
    if ((f.frequency ?? t.frequency) === 'monthly' && (f.month_day !== undefined ? f.month_day : t.month_day) == null) throw bad('month_day', 'Monatlich: Tag 1–28 angeben');
    if (b.weekdays !== undefined) { const w = [...new Set(String(b.weekdays).replace(/[^1-7]/g, ''))].sort().join(''); if (!w) throw bad('weekdays', 'Mindestens ein Wochentag'); f.weekdays = w; }
    if (b.icon !== undefined) { if (!/^[a-zA-Z]{1,20}$/.test(String(b.icon))) throw bad('icon'); f.icon = String(b.icon); }
    if (b.measure_unit !== undefined) f.measure_unit = txt(b.measure_unit, 12) || null;
    if (b.sop_id !== undefined) {
      f.sop_id = b.sop_id === '' || b.sop_id == null ? null : Number(b.sop_id);
      if (f.sop_id && !db.prepare('SELECT 1 FROM sops WHERE id = ?').get(f.sop_id)) throw bad('sop_id', 'Anleitung nicht gefunden');
    }
    if (b.train_module_id !== undefined) {
      f.train_module_id = b.train_module_id === '' || b.train_module_id == null ? null : Number(b.train_module_id);
      if (f.train_module_id && !db.prepare('SELECT 1 FROM train_modules WHERE id = ?').get(f.train_module_id)) throw bad('train_module_id', 'Schulungslektion nicht gefunden');
    }
    if (b.station_id !== undefined) {
      f.station_id = b.station_id === null || b.station_id === '' ? null : Number(b.station_id);
      if (f.station_id && !db.prepare('SELECT 1 FROM stations WHERE id = ? AND branch_id = ?').get(f.station_id, branchId)) throw bad('station');
    }
    if (b.role !== undefined) f.role = b.role === 'shift_lead' ? 'shift_lead' : 'all';
    if (b.cleaning_agent !== undefined) f.cleaning_agent = txt(b.cleaning_agent, 120) || null;
    if (b.interval_days !== undefined) {
      f.interval_days = b.interval_days === '' || b.interval_days == null ? null : Number(b.interval_days);
      if (f.interval_days != null && !(Number.isInteger(f.interval_days) && f.interval_days >= 1 && f.interval_days <= 365)) throw bad('interval_days', 'Intervall 1–365 Tage');
    }
    if (b.carry_over !== undefined) f.carry_over = b.carry_over ? 1 : 0;
    const iv = f.interval_days !== undefined ? f.interval_days : t.interval_days;
    if (iv) f.carry_over = 1;
    if (b.zone !== undefined) { f.zone = b.zone === '' || b.zone == null ? null : String(b.zone); if (f.zone && !ZONES.includes(f.zone)) throw bad('zone'); }
    if (b.cleaning_product_id !== undefined) {
      f.cleaning_product_id = b.cleaning_product_id === '' || b.cleaning_product_id == null ? null : Number(b.cleaning_product_id);
      if (f.cleaning_product_id && !db.prepare('SELECT 1 FROM cleaning_products WHERE id = ?').get(f.cleaning_product_id)) throw bad('cleaning_product');
    }
    if (b.active != null) f.active = b.active ? 1 : 0;
    if (b.requires_photo != null) f.requires_photo = b.requires_photo ? 1 : 0;
    // nosemgrep – Schlüssel sind zwei feste Wörter
    for (const k of ['limit_min', 'limit_max']) if (b[k] !== undefined) { f[k] = b[k] === null || b[k] === '' ? null : Number(b[k]); if (f[k] != null && !Number.isFinite(f[k])) throw bad(k); }
    if (b.limit_source !== undefined) f.limit_source = txt(b.limit_source, 200) || null;
    const lim = (k) => (f[k] !== undefined ? f[k] : t[k]);
    if ((lim('limit_min') != null || lim('limit_max') != null) && !lim('limit_source')) throw bad('limit_source', 'Grenzwerte nur mit Quelle (HACCP-Plan / Herstellerangabe)');
    if (b.material_ids !== undefined) f.materials = setTemplateMaterials(db, t.id, b.material_ids, bad);
    const keys = Object.keys(f).filter((k) => k !== 'materials');
    db.prepare(`UPDATE task_templates SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => f[k]), t.id);
    return f;
  }
  route('GET', '/api/templates/:id', (ctx) => {
    const t = db.prepare('SELECT * FROM task_templates WHERE id = ?').get(Number(ctx.params.id));
    if (!t) throw notFound();
    const branchId = needBranch(ctx, t.branch_id, 'manager', 'admin');
    const sops = db.prepare('SELECT s.id, s.code, (SELECT content FROM sop_versions v WHERE v.sop_id = s.id ORDER BY version_no DESC LIMIT 1) AS content, (SELECT 1 FROM sop_versions v WHERE v.sop_id = s.id AND v.status = \'approved\') AS approved FROM sops s ORDER BY s.code').all()
      .map((s) => ({ id: s.id, code: s.code, title: j(s.content)?.de?.title || s.code, approved: !!s.approved }));
    const modules = db.prepare('SELECT m.id, m.level, a.title, a.position FROM train_modules m JOIN train_areas a ON a.id = m.area_id WHERE a.active = 1 ORDER BY a.position, m.level').all()
      .map((m) => ({ id: m.id, label: `${j(m.title).de} · Stufe ${m.level}` }));
    const stations = db.prepare('SELECT id, name FROM stations WHERE branch_id = ? ORDER BY position').all(branchId).map((x) => ({ id: x.id, name: j(x.name).de }));
    const products = db.prepare('SELECT id, name, status FROM cleaning_products ORDER BY name').all();
    const materials = db.prepare('SELECT id, name, kind, active FROM materials ORDER BY kind, id').all().map((m) => ({ ...m, name: j(m.name).de }));
    const material_ids = db.prepare('SELECT material_id FROM template_materials WHERE template_id = ?').all(t.id).map((r) => r.material_id);
    return { template: { ...t, photo_locked: photoLocked(db, ctx.user, t, can), title: j(t.title), hint: j(t.hint), material_ids }, sops, modules, stations, products, materials, zones: ZONES };
  });
  route('POST', '/api/templates', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const { shift, title_de } = ctx.body;
    if (!SHIFTS.includes(shift) || !String(title_de || '').trim()) throw bad('template', 'Schicht und Titel nötig');
    const pos = (db.prepare('SELECT MAX(position) m FROM task_templates WHERE branch_id = ? AND shift = ?').get(branchId, shift).m || 0) + 10;
    const id = Number(tx(db, () => {
      const nid = db.prepare("INSERT INTO task_templates (branch_id, shift, position, title, hint) VALUES (?,?,?,'{}','{}')").run(branchId, shift, pos).lastInsertRowid;
      const t = db.prepare('SELECT * FROM task_templates WHERE id = ?').get(nid);
      const { shift: _s, ...rest } = ctx.body;
      applyTemplate(t, { category: 'routine', icon: 'check', ...rest, carry_over: rest.carry_over }, branchId);
      return nid;
    }));
    audit(db, { actor: u.id, branch: branchId, action: 'create', entity: 'template', id, payload: ctx.body });
    const notice = reportPhotoTwin(db, u, branchId, id, can);
    return { id, ...(notice && { notice }) };
  });
  route('PATCH', '/api/templates/:id', (ctx) => {
    const u = needUser(ctx);
    const t = db.prepare('SELECT * FROM task_templates WHERE id = ?').get(Number(ctx.params.id));
    if (!t) throw notFound();
    const branchId = needBranch(ctx, t.branch_id, 'manager', 'admin');
    // Pflichtfotokontrolle: ob und wann die Aufgabe kommt, ändert nur, wer die Kontrolle verwaltet (PHOTO_LOCK_ROLES in photo-controls.js)
    const fields = tx(db, () => {
      const f = applyTemplate(t, ctx.body, branchId);
      if (photoLocked(db, u, t, can) && photoLockBroken(t, f)) throw new HttpError(403, 'photo_control_locked', 'Für diese Aufgabe gilt die Pflichtfotokontrolle. Bereich, Rhythmus, Rolle und Ausschalten ändert nur der Betreiber.');
      return f;
    });
    const notice = fields.title !== t.title || (fields.category ?? t.category) !== t.category ? reportPhotoTwin(db, u, branchId, t.id, can) : undefined;
    audit(db, { actor: u.id, branch: branchId, action: 'update', entity: 'template', id: t.id, payload: fields });
    return { ok: true, ...(notice && { notice }) };
  });
  route('POST', '/api/templates/:id/move', (ctx) => {
    const u = needUser(ctx);
    const t = db.prepare('SELECT * FROM task_templates WHERE id = ?').get(Number(ctx.params.id));
    if (!t) throw notFound();
    const branchId = needBranch(ctx, t.branch_id, 'manager', 'admin');
    const up = ctx.body.dir === 'up';
    const other = db.prepare(`SELECT * FROM task_templates WHERE branch_id = ? AND shift = ? AND position ${up ? '<' : '>'} ? ORDER BY position ${up ? 'DESC' : 'ASC'} LIMIT 1`).get(branchId, t.shift, t.position);
    if (!other) return { ok: true, moved: false };
    tx(db, () => {
      db.prepare('UPDATE task_templates SET position = ? WHERE id = ?').run(other.position, t.id);
      db.prepare('UPDATE task_templates SET position = ? WHERE id = ?').run(t.position, other.id);
      // heutige, noch offene Aufgaben übernehmen die neue Reihenfolge
      const today = berlinDate();
      db.prepare('UPDATE task_occurrences SET position = ? WHERE template_id = ? AND work_date >= ?').run(other.position, t.id, today);
      db.prepare('UPDATE task_occurrences SET position = ? WHERE template_id = ? AND work_date >= ?').run(t.position, other.id, today);
      audit(db, { actor: u.id, branch: branchId, action: 'reorder', entity: 'template', id: t.id, payload: { dir: ctx.body.dir } });
    });
    return { ok: true, moved: true };
  });

  // --- Academy -----------------------------------------------------------------
  const courseFor = (id) => { const c = db.prepare('SELECT * FROM courses WHERE id = ? AND active = 1').get(Number(id)); if (!c) throw notFound(); return c; };
  route('GET', '/api/courses', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.query.get('branch'));
    const L = lang(ctx);
    return db.prepare('SELECT * FROM courses WHERE active = 1 ORDER BY id').all().map((c) => {
      const content = j(c.content);
      const prog = db.prepare('SELECT * FROM course_progress WHERE user_id = ? AND course_id = ?').get(u.id, c.id);
      const last = db.prepare('SELECT score, total, passed, created_at FROM exam_attempts WHERE user_id = ? AND course_id = ? ORDER BY id DESC LIMIT 1').get(u.id, c.id);
      return { id: c.id, code: c.code, icon: c.icon, safety_critical: !!c.safety_critical, title: pickLang(content, L)?.title,
        langs: Object.keys(content), steps: (content.de?.steps || []).length,
        steps_done: prog && prog.course_version === c.version ? prog.steps_done : 0,
        last_attempt: last || null, required: !!c.required, ...qualification(db, u.id, c.id, branchId) };
    });
  });
  route('GET', '/api/courses/:id', (ctx) => {
    const u = needUser(ctx);
    needBranch(ctx, ctx.query.get('branch'));
    const c = courseFor(ctx.params.id);
    const content = j(c.content);
    const L = content[ctx.query.get('lang')] ? ctx.query.get('lang') : 'de';
    const prog = db.prepare('SELECT * FROM course_progress WHERE user_id = ? AND course_id = ?').get(u.id, c.id);
    const done = prog && prog.course_version === c.version ? prog.steps_done : 0;
    const { title, intro, steps } = content[L];
    return { id: c.id, code: c.code, icon: c.icon, safety_critical: !!c.safety_critical, pass_percent: c.pass_percent, version: c.version,
      lang: L, langs: Object.keys(content), translation_reviewed: c.reviewed_langs.split(',').includes(L),
      title, intro, steps, steps_done: done, exam_unlocked: done >= steps.length };
  });
  route('POST', '/api/courses/:id/progress', (ctx) => {
    const u = needUser(ctx);
    const c = courseFor(ctx.params.id);
    const content = j(c.content);
    const L = ctx.body.lang;
    if (!content[L]) throw bad('lang');
    const step = Number(ctx.body.step);
    const prog = db.prepare('SELECT * FROM course_progress WHERE user_id = ? AND course_id = ?').get(u.id, c.id);
    const done = prog && prog.course_version === c.version ? prog.steps_done : 0;
    // Schritte nur der Reihe nach bestätigen (serverseitig erzwungen)
    if (step !== done || step >= content[L].steps.length) throw new HttpError(409, 'step_order', 'Bitte Schritte der Reihe nach bestätigen');
    db.prepare(`INSERT INTO course_progress (user_id, course_id, course_version, lang, steps_done, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (user_id, course_id) DO UPDATE SET course_version = excluded.course_version, lang = excluded.lang, steps_done = excluded.steps_done, updated_at = excluded.updated_at`)
      .run(u.id, c.id, c.version, L, step + 1, new Date().toISOString());
    return { steps_done: step + 1, exam_unlocked: step + 1 >= content[L].steps.length };
  });
  route('GET', '/api/courses/:id/exam', (ctx) => {
    const u = needUser(ctx);
    const c = courseFor(ctx.params.id);
    const content = j(c.content);
    const L = content[ctx.query.get('lang')] ? ctx.query.get('lang') : 'de';
    const prog = db.prepare('SELECT * FROM course_progress WHERE user_id = ? AND course_id = ?').get(u.id, c.id);
    if (!prog || prog.course_version !== c.version || prog.steps_done < content[L].steps.length) throw new HttpError(403, 'exam_locked', 'Erst alle Lernschritte abschließen');
    return { id: c.id, lang: L, pass_percent: c.pass_percent, translation_reviewed: c.reviewed_langs.split(',').includes(L),
      questions: content[L].questions.map((q, i) => ({ index: i, q: q.q, image: q.image || null, options: q.options })) };
  });
  route('POST', '/api/courses/:id/exam', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const c = courseFor(ctx.params.id);
    const content = j(c.content);
    const L = content[ctx.body.lang] ? ctx.body.lang : 'de';
    const prog = db.prepare('SELECT * FROM course_progress WHERE user_id = ? AND course_id = ?').get(u.id, c.id);
    if (!prog || prog.course_version !== c.version || prog.steps_done < content[L].steps.length) throw new HttpError(403, 'exam_locked', 'Erst alle Lernschritte abschließen');
    const qs = content[L].questions;
    const answers = Array.isArray(ctx.body.answers) ? ctx.body.answers.map(Number) : [];
    if (answers.length !== qs.length) throw bad('answers', 'Bitte alle Fragen beantworten');
    const results = qs.map((q, i) => ({ index: i, correct: answers[i] === q.correct, correct_option: q.correct, given: answers[i] }));
    const score = results.filter((r) => r.correct).length;
    const passed = score * 100 >= c.pass_percent * qs.length;
    const id = db.prepare('INSERT INTO exam_attempts (user_id, course_id, course_version, branch_id, lang, score, total, passed, answers) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(u.id, c.id, c.version, branchId, L, score, qs.length, passed ? 1 : 0, JSON.stringify(answers)).lastInsertRowid;
    audit(db, { actor: u.id, branch: branchId, action: 'exam', entity: 'course', id: c.id, payload: { attempt: Number(id), score, total: qs.length, passed } });
    return { score, total: qs.length, passed, results, needs_practical: !!c.safety_critical, ...qualification(db, u.id, c.id, branchId) };
  });
  route('GET', '/api/training', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'trainer', 'manager', 'admin');
    const people = db.prepare(`SELECT DISTINCT u.id, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.branch_id = ? AND m.role IN ('employee','shift_lead') AND u.active = 1 ORDER BY u.display_name`).all(branchId);
    const courses = db.prepare('SELECT id, code, content, safety_critical, valid_months, required FROM courses WHERE active = 1').all();
    return { courses: courses.map((c) => ({ id: c.id, code: c.code, title: j(c.content).de.title, safety_critical: !!c.safety_critical, valid_months: c.valid_months, required: !!c.required })),
      people: people.map((p) => ({ ...p, status: Object.fromEntries(courses.map((c) => [c.id, qualification(db, p.id, c.id, branchId)])) })) };
  });
  route('POST', '/api/signoffs', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'trainer', 'admin');
    const userId = Number(ctx.body.user_id), courseId = Number(ctx.body.course_id);
    if (userId === u.id) throw new HttpError(403, 'self_signoff', 'Eigene Freigabe ist nicht erlaubt');
    if (!db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND branch_id = ?").get(userId, branchId)) throw forbidden();
    const q = qualification(db, userId, courseId, branchId);
    if (!q.exam) throw new HttpError(409, 'exam_missing', 'Erst Prüfung bestehen');
    db.prepare('INSERT OR IGNORE INTO practical_signoffs (user_id, course_id, branch_id, signed_by, note) VALUES (?,?,?,?,?)').run(userId, courseId, branchId, u.id, String(ctx.body.note || '').slice(0, 300) || null);
    audit(db, { actor: u.id, branch: branchId, action: 'practical_signoff', entity: 'course', id: courseId, payload: { user: userId } });
    return { ok: true };
  });

  // --- Wareneingang, METRO, Bestand -------------------------------------------
  route('GET', '/api/items', (ctx) => { needUser(ctx); return db.prepare('SELECT id, name, unit, category, metro_article_no, needs_temperature FROM items WHERE active = 1 ORDER BY name').all(); });
  route('POST', '/api/goods/scan', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const raw = String(ctx.body.code || '').slice(0, 500);
    const c = classifyCode(raw, trustedHosts);
    let item = null;
    if (c.gtin) item = db.prepare("SELECT i.* FROM item_codes k JOIN items i ON i.id = k.item_id WHERE k.code = ?").get(c.gtin);
    if (!item && c.kind === 'unknown') {
      // Exakter Abgleich mit hinterlegter METRO-Artikelnummer (keine Schätzung des Formats)
      item = db.prepare("SELECT i.* FROM item_codes k JOIN items i ON i.id = k.item_id WHERE k.code = ? AND k.kind = 'metro_article'").get(raw.trim());
      if (item) c.kind = 'metro_article';
    }
    const result = { ...c, item: item ? { id: item.id, name: item.name, unit: item.unit, needs_temperature: !!item.needs_temperature } : null };
    if (!item && (c.kind !== 'url' || c.gtin)) {
      const code = c.gtin || raw.trim();
      db.prepare('INSERT OR IGNORE INTO unknown_codes (branch_id, code, kind, seen_by) VALUES (?,?,?,?)').run(branchId, code, c.gtin ? 'gtin' : 'unknown', u.id);
      result.unknown_id = db.prepare('SELECT id FROM unknown_codes WHERE branch_id = ? AND code = ?').get(branchId, code).id;
    }
    // URLs werden nie automatisch geöffnet. Nur vertrauenswürdige https-Hosts dürfen nach Bestätigung geöffnet werden.
    if (c.kind === 'url') result.open_allowed = !!c.trusted;
    audit(db, { actor: u.id, branch: branchId, action: 'scan', entity: 'code', payload: { kind: result.kind, matched: !!item } });
    return result;
  });
  route('GET', '/api/goods/unknown', (ctx) => {
    const branchId = needBranch(ctx, ctx.query.get('branch'), 'manager', 'admin');
    return db.prepare("SELECT * FROM unknown_codes WHERE branch_id = ? AND status = 'open' ORDER BY id DESC").all(branchId);
  });
  route('POST', '/api/goods/unknown/:id/assign', (ctx) => {
    const u = needUser(ctx);
    const row = db.prepare('SELECT * FROM unknown_codes WHERE id = ?').get(Number(ctx.params.id));
    if (!row) throw notFound();
    const branchId = needBranch(ctx, row.branch_id, 'manager', 'admin');
    const itemId = Number(ctx.body.item_id);
    if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(itemId)) throw bad('item');
    const existing = db.prepare('SELECT item_id FROM item_codes WHERE code = ?').get(row.code);
    if (existing && existing.item_id !== itemId) throw new HttpError(409, 'code_taken', 'Code ist bereits einem anderen Artikel zugeordnet');
    tx(db, () => {
      db.prepare('INSERT OR IGNORE INTO item_codes (code, item_id, kind) VALUES (?,?,?)').run(row.code, itemId, row.kind === 'gtin' ? 'gtin' : 'other');
      db.prepare("UPDATE unknown_codes SET status = 'assigned', assigned_item_id = ? WHERE id = ?").run(itemId, row.id);
      audit(db, { actor: u.id, branch: branchId, action: 'assign_code', entity: 'item', id: itemId, payload: { code: row.code } });
    });
    return { ok: true };
  });
  route('POST', '/api/items', (ctx) => {
    // Betreiberentscheidung 23.12.2026: Artikel gelten für alle Gesellschaften und werden nur von der Zentrale gepflegt
    const u = needAdmin(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'admin');
    const name = String(ctx.body.name || '').trim(), unit = String(ctx.body.unit || '').trim();
    if (!name || !unit) throw bad('item', 'Name und Einheit nötig');
    const metro = String(ctx.body.metro_article_no || '').trim() || null;
    if (metro && db.prepare('SELECT 1 FROM items WHERE metro_article_no = ?').get(metro)) throw new HttpError(409, 'duplicate', 'METRO-Artikelnummer existiert bereits');
    return tx(db, () => {
      const id = Number(db.prepare('INSERT INTO items (name, unit, category, metro_article_no, needs_temperature) VALUES (?,?,?,?,?)')
        .run(name.slice(0, 120), unit.slice(0, 20), String(ctx.body.category || 'Ware').slice(0, 40), metro, ctx.body.needs_temperature ? 1 : 0).lastInsertRowid);
      if (metro) db.prepare("INSERT INTO item_codes (code, item_id, kind) VALUES (?,?,'metro_article')").run(metro, id);
      db.prepare('INSERT INTO stock_settings (branch_id, item_id, min_qty) VALUES (?,?,?)').run(branchId, id, Math.max(0, Number(ctx.body.min_qty) || 0));
      audit(db, { actor: u.id, branch: branchId, action: 'create', entity: 'item', id });
      return { id };
    });
  });
  route('POST', '/api/goods/documents', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const no = String(ctx.body.receipt_no || '').trim();
    if (!no) throw bad('receipt_no', 'Belegnummer fehlt');
    const media = mediaInBranch(ctx.body.media_id, branchId);
    const dup = db.prepare('SELECT id FROM receipt_documents WHERE branch_id = ? AND supplier = ? AND receipt_no = ?').get(branchId, ctx.body.supplier || 'METRO', no);
    if (dup) throw new HttpError(409, 'duplicate', 'Dieser Beleg wurde schon erfasst');
    const id = db.prepare('INSERT INTO receipt_documents (branch_id, supplier, receipt_no, media_id, created_by) VALUES (?,?,?,?,?)').run(branchId, ctx.body.supplier || 'METRO', no.slice(0, 60), media, u.id).lastInsertRowid;
    audit(db, { actor: u.id, branch: branchId, action: 'create', entity: 'receipt_document', id: Number(id) });
    return { id: Number(id) };
  });
  route('POST', '/api/goods/receipts', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.body;
    const branchId = needBranch(ctx, b.branch);
    const goodsCourse = db.prepare("SELECT id FROM courses WHERE code = 'C-GOODS' AND active = 1").get();
    if (goodsCourse && !qualification(db, u.id, goodsCourse.id, branchId).exam) throw new HttpError(403, 'not_qualified', 'Erst die Schulung „Wareneingang & Kühlkette“ bestehen');
    const item = db.prepare('SELECT * FROM items WHERE id = ? AND active = 1').get(Number(b.item_id));
    if (!item) throw bad('item', 'Artikel wählen');
    const qty = Number(b.quantity);
    if (!(qty > 0)) throw bad('quantity', 'Menge fehlt');
    if (!['accepted', 'rejected'].includes(b.decision)) throw bad('decision');
    if (b.best_before && !/^\d{4}-\d{2}-\d{2}$/.test(b.best_before)) throw bad('best_before');
    let temperature = null;
    if (item.needs_temperature) {
      temperature = Number(b.temperature);
      if (b.temperature === '' || b.temperature == null || !Number.isFinite(temperature)) throw bad('temperature', 'Temperatur ist für diesen Artikel Pflicht');
    }
    if (b.decision === 'rejected' && !String(b.reject_reason || '').trim()) throw bad('reject_reason', 'Grund für Ablehnung angeben');
    const photo = mediaInBranch(b.media_id, branchId);
    if (!photo) throw bad('photo_required', 'Foto der Lieferung ist Pflicht');
    const docId = b.document_id ? db.prepare('SELECT id FROM receipt_documents WHERE id = ? AND branch_id = ?').get(Number(b.document_id), branchId)?.id ?? null : null;
    return tx(db, () => {
      const rid = Number(db.prepare(`INSERT INTO goods_receipts (branch_id, item_id, document_id, scanned_code, quantity, unit, batch, best_before, temperature, condition_ok, decision, reject_reason, media_id, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(branchId, item.id, docId, b.code ? String(b.code).slice(0, 200) : null, qty, item.unit,
        b.batch ? String(b.batch).slice(0, 60) : null, b.best_before || null, temperature, b.condition_ok ? 1 : 0, b.decision,
        b.reject_reason ? String(b.reject_reason).slice(0, 300) : null, photo, u.id).lastInsertRowid);
      if (b.decision === 'accepted') db.prepare("INSERT INTO stock_movements (branch_id, item_id, qty_delta, type, receipt_id, created_by) VALUES (?,?,?,'receipt',?,?)").run(branchId, item.id, qty, rid, u.id);
      else notify(db, branchId, 'goods', `Lieferung abgelehnt: ${item.name}`, `receipt:${rid}`);
      audit(db, { actor: u.id, branch: branchId, action: 'goods_receipt', entity: 'goods_receipt', id: rid, payload: { item: item.id, qty, decision: b.decision } });
      return { id: rid, stock: stockOf(db, branchId).find((s) => s.id === item.id) };
    });
  });
  route('GET', '/api/stock', (ctx) => stockOf(db, needBranch(ctx, ctx.query.get('branch'))));
  route('POST', '/api/stock/movement', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch);
    const type = ctx.body.type;
    if (!['waste', 'consumption'].includes(type)) throw bad('type');
    const qty = Number(ctx.body.quantity);
    if (!(qty > 0)) throw bad('quantity');
    if (type === 'waste' && !String(ctx.body.note || '').trim()) throw bad('note', 'Grund für Verderb angeben');
    if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(Number(ctx.body.item_id))) throw bad('item');
    db.prepare('INSERT INTO stock_movements (branch_id, item_id, qty_delta, type, note, created_by) VALUES (?,?,?,?,?,?)').run(branchId, Number(ctx.body.item_id), -qty, type, String(ctx.body.note || '').slice(0, 200) || null, u.id);
    audit(db, { actor: u.id, branch: branchId, action: type, entity: 'item', id: Number(ctx.body.item_id), payload: { qty } });
    return stockOf(db, branchId).find((s) => s.id === Number(ctx.body.item_id));
  });
  route('POST', '/api/stock/count', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const counted = Number(ctx.body.counted);
    if (!Number.isFinite(counted) || counted < 0) throw bad('counted');
    const cur = stockOf(db, branchId).find((s) => s.id === Number(ctx.body.item_id));
    if (!cur) throw bad('item');
    const diff = Math.round((counted - cur.qty) * 1000) / 1000;
    if (diff !== 0) db.prepare("INSERT INTO stock_movements (branch_id, item_id, qty_delta, type, note, created_by) VALUES (?,?,?,'count',?,?)").run(branchId, cur.id, diff, `Inventur: gezählt ${counted}, Soll ${cur.qty}`, u.id);
    audit(db, { actor: u.id, branch: branchId, action: 'stock_count', entity: 'item', id: cur.id, payload: { counted, before: cur.qty, diff } });
    return { diff, stock: stockOf(db, branchId).find((s) => s.id === cur.id) };
  });
  route('PATCH', '/api/stock/:id', (ctx) => {
    const u = needUser(ctx);
    const branchId = needBranch(ctx, ctx.body.branch, 'manager', 'admin');
    const min = Number(ctx.body.min_qty);
    if (!Number.isFinite(min) || min < 0) throw bad('min_qty');
    db.prepare('INSERT INTO stock_settings (branch_id, item_id, min_qty) VALUES (?,?,?) ON CONFLICT (branch_id, item_id) DO UPDATE SET min_qty = excluded.min_qty').run(branchId, Number(ctx.params.id), min);
    audit(db, { actor: u.id, branch: branchId, action: 'set_min', entity: 'item', id: Number(ctx.params.id), payload: { min } });
    return { ok: true };
  });

  // --- Admin --------------------------------------------------------------------
  route('GET', '/api/admin/users', (ctx) => {
    needAdmin(ctx);
    return db.prepare('SELECT id, username, display_name, is_admin, active, pos_company_id FROM users WHERE deleted_at IS NULL ORDER BY display_name').all().map((u) => ({
      ...u, memberships: db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ?').all(u.id) }));
  });
  route('POST', '/api/admin/users', (ctx) => {
    const a = needAdmin(ctx);
    const { username, display_name, password, memberships = [] } = ctx.body;
    const emergency = ctx.body.emergency === true; // Notfallkonto: ausdrücklich vom Betreiber, trotz aktiver POS-Anbindung
    if (!/^[a-z0-9._-]{3,40}$/i.test(username || '')) throw bad('username', 'Benutzername: 3–40 Zeichen a-z 0-9 . _ -');
    if (String(password || '').length < 10) throw bad('password', 'Passwort mindestens 10 Zeichen');
    if (!String(display_name || '').trim()) throw bad('display_name');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'duplicate', 'Benutzer existiert');
    return tx(db, () => {
      const id = Number(db.prepare('INSERT INTO users (username, display_name, password_hash, must_change_password, created_by) VALUES (?,?,?,1,?)').run(username, String(display_name).slice(0, 80), hashPassword(password), a.id).lastInsertRowid);
      for (const m of memberships) {
        if (!['manager', 'shift_lead', 'trainer', 'employee'].includes(m.role) || !db.prepare('SELECT 1 FROM branches WHERE id = ?').get(Number(m.branch_id))) throw bad('membership');
        if (!emergency) assertStaffNotInPos(db, Number(m.branch_id), HttpError);
        db.prepare('INSERT OR IGNORE INTO memberships (user_id, branch_id, role) VALUES (?,?,?)').run(id, Number(m.branch_id), m.role);
      }
      audit(db, { actor: a.id, action: 'create', entity: 'user', id, payload: { username, memberships, ...(emergency ? { emergency } : {}) } });
      return { id };
    });
  });
  route('POST', '/api/admin/branches', (ctx) => {
    const a = needAdmin(ctx);
    const code = String(ctx.body.code || '').toLowerCase().trim(), name = String(ctx.body.name || '').trim();
    if (!/^[a-z0-9-]{2,30}$/.test(code) || !name) throw bad('branch', 'Kürzel und Name nötig');
    if (db.prepare('SELECT 1 FROM branches WHERE code = ?').get(code)) throw new HttpError(409, 'duplicate');
    // Gesellschaft der neuen Filiale: ausdrücklich gewählt, sonst nur wenn es genau eine aktive gibt (nie stillschweigend eine falsche)
    const activeCompanies = db.prepare('SELECT id FROM companies WHERE active = 1').all().map((c) => c.id);
    const companyId = ctx.body.company_id !== undefined && ctx.body.company_id !== '' ? Number(ctx.body.company_id) : (activeCompanies.length === 1 ? activeCompanies[0] : null);
    if (!activeCompanies.includes(companyId)) throw bad('company', 'Bitte eine aktive Gesellschaft für die Filiale wählen');
    const id = Number(db.prepare('INSERT INTO branches (code, name, company_id) VALUES (?,?,?)').run(code, name.slice(0, 60), companyId).lastInsertRowid);
    seedStations(db, id);
    seedTemplates(db, id);
    seedCalendar(db, id);
    seedControls(db, id);
    audit(db, { actor: a.id, branch: id, action: 'create', entity: 'branch', id });
    return { id };
  });
  route('GET', '/api/admin/sops', (ctx) => {
    needAdmin(ctx);
    return db.prepare('SELECT * FROM sops ORDER BY code').all().map((s) => ({
      ...s, versions: db.prepare('SELECT id, version_no, status, content, reviewed_langs, approved_at FROM sop_versions WHERE sop_id = ? ORDER BY version_no DESC').all(s.id)
        .map((v) => ({ ...v, content: j(v.content) })) }));
  });
  route('POST', '/api/admin/sops/:id/versions', (ctx) => {
    const a = needAdmin(ctx);
    const sop = db.prepare('SELECT * FROM sops WHERE id = ?').get(Number(ctx.params.id));
    if (!sop) throw notFound();
    const content = ctx.body.content;
    if (!content || !content.de || !String(content.de.title || '').trim() || !Array.isArray(content.de.steps) || !content.de.steps.length) throw bad('content', 'Deutscher Titel und mindestens ein Schritt nötig');
    const clean = {};
    for (const l of LANGS) {
      if (!content[l]?.title) continue;
      clean[l] = { title: String(content[l].title).slice(0, 120), steps: (content[l].steps || []).filter((s) => String(s.text || '').trim()).slice(0, 20)
        .map((s) => {
          const step = { icon: String(s.icon || 'check').slice(0, 20), text: String(s.text).slice(0, 400) };
          if (s.media_id != null && s.media_id !== '') {
            const m = db.prepare("SELECT id FROM media WHERE id = ? AND purpose = 'sop' AND purged_at IS NULL AND mime NOT LIKE 'video/%'").get(Number(s.media_id));
            if (!m) throw bad('media', 'Foto für Anleitung ungültig (nur Anleitungsfotos)');
            step.media_id = m.id;
          }
          if (s.video_id != null && s.video_id !== '') {
            const m = db.prepare("SELECT id FROM media WHERE id = ? AND purpose = 'sop' AND purged_at IS NULL AND mime LIKE 'video/%'").get(Number(s.video_id));
            if (!m) throw bad('video', 'Video für Anleitung ungültig');
            step.video_id = m.id;
          }
          // Richtig/Falsch-Beispiel: je ein Foto (optional) und eine kurze Beschriftung; fehlendes Foto blockiert nicht (Platzhalter)
          for (const k of ['good', 'bad']) {
            const id = s[k + '_id'];
            if (id != null && id !== '') {
              const m = db.prepare("SELECT id FROM media WHERE id = ? AND purpose = 'sop' AND purged_at IS NULL AND mime NOT LIKE 'video/%'").get(Number(id));
              if (!m) throw bad(k + '_id', 'Beispielfoto ungültig (nur Anleitungsfotos)');
              step[k + '_id'] = m.id;
            }
            const note = String(s[k + '_note'] || '').trim().slice(0, 200);
            if (note) step[k + '_note'] = note;
          }
          return step;
        }) };
    }
    // Übersetzungen zeigen dieselben Fotos/Videos/Beispiele wie Deutsch (gleiche Schrittnummer)
    for (const l of Object.keys(clean)) if (l !== 'de') clean[l].steps.forEach((st, i) => { const d = clean.de?.steps[i]; if (d) for (const k of ['media_id', 'video_id', 'good_id', 'bad_id']) if (d[k] && !st[k]) st[k] = d[k]; });
    const reviewed = (Array.isArray(ctx.body.reviewed_langs) ? ctx.body.reviewed_langs : ['de']).filter((l) => clean[l]);
    const no = (db.prepare('SELECT MAX(version_no) m FROM sop_versions WHERE sop_id = ?').get(sop.id).m || 0) + 1;
    db.prepare("INSERT INTO sop_versions (sop_id, version_no, status, content, reviewed_langs, created_by) VALUES (?,?,'draft',?,?,?)").run(sop.id, no, JSON.stringify(clean), reviewed.join(',') || 'de', a.id);
    audit(db, { actor: a.id, action: 'create_version', entity: 'sop', id: sop.id, payload: { version: no } });
    return { version_no: no };
  });
  route('POST', '/api/admin/sops/:id/publish', (ctx) => {
    const a = needAdmin(ctx);
    const sop = db.prepare('SELECT * FROM sops WHERE id = ?').get(Number(ctx.params.id));
    if (!sop) throw notFound();
    const v = db.prepare("SELECT * FROM sop_versions WHERE sop_id = ? AND version_no = ? AND status = 'draft'").get(sop.id, Number(ctx.body.version_no));
    if (!v) throw bad('version', 'Entwurf nicht gefunden');
    const open = unapprovedMedia(db, j(v.content));
    if (open.length) throw new HttpError(409, 'media_not_approved', `Erst die Fotos/Videos freigeben (Medienverwaltung): Nr. ${open.join(', ')}`);
    tx(db, () => {
      db.prepare("UPDATE sop_versions SET status = 'archived' WHERE sop_id = ? AND status = 'approved'").run(sop.id);
      db.prepare("UPDATE sop_versions SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?").run(a.id, new Date().toISOString(), v.id);
      audit(db, { actor: a.id, action: 'publish', entity: 'sop', id: sop.id, payload: { version: v.version_no } });
    });
    return { ok: true };
  });
  route('PATCH', '/api/admin/sops/:id', (ctx) => {
    const a = needAdmin(ctx);
    if (!['pending', 'verified', 'not_required'].includes(ctx.body.safety_review)) throw bad('safety_review');
    db.prepare('UPDATE sops SET safety_review = ? WHERE id = ?').run(ctx.body.safety_review, Number(ctx.params.id));
    audit(db, { actor: a.id, action: 'safety_review', entity: 'sop', id: Number(ctx.params.id), payload: { value: ctx.body.safety_review } });
    return { ok: true };
  });
  route('GET', '/api/audit', (ctx) => {
    const u = needUser(ctx);
    const b = ctx.query.get('branch');
    if (b) needBranch(ctx, b, 'manager', 'admin'); else if (!u.is_admin) throw forbidden();
    return db.prepare(`SELECT a.*, u.display_name AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE (? IS NULL OR a.branch_id = ?) ORDER BY a.id DESC LIMIT 200`).all(b ? Number(b) : null, b ? Number(b) : null);
  });
  route('GET', '/api/admin/settings', (ctx) => { needAdmin(ctx); return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value])); });
  route('PUT', '/api/admin/settings', (ctx) => {
    const a = needAdmin(ctx);
    const days = Number(ctx.body.photo_retention_days);
    if (!Number.isInteger(days) || days < 30 || days > 3650) throw bad('photo_retention_days', '30–3650 Tage');
    // Aufbewahrung der Nachweise gelöschter Konten: leer = noch nicht festgelegt (dann bleiben sie), sonst Tage ab der Sperre
    const raw = ctx.body[RETAIN_KEY], keep = raw === undefined ? undefined : raw === '' || raw === null ? null : Number(raw);
    if (keep != null && (!Number.isInteger(keep) || keep < 90 || keep > 7300)) throw bad(RETAIN_KEY, 'Nachweise: 90–7300 Tage oder leer');
    // Eine kürzere Frist kann aufbewahrte Nachweise sofort löschbar machen: erst die Zahl der Personen nennen und genau diese bestätigen lassen
    const affected = keep ? evidenceDue(db, keep) : 0;
    if (affected && ctx.body.confirm_evidence !== affected) throw new HttpError(409, 'evidence_confirm', `Mit dieser Frist werden die Nachweise von ${affected} ${affected === 1 ? 'Person' : 'Personen'} beim nächsten Lauf endgültig gelöscht.`, { affected });
    db.prepare("UPDATE settings SET value = ? WHERE key = 'photo_retention_days'").run(String(days));
    if (keep === null) db.prepare('DELETE FROM settings WHERE key = ?').run(RETAIN_KEY);
    else if (keep !== undefined) db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(RETAIN_KEY, String(keep));
    audit(db, { actor: a.id, action: 'settings', entity: 'settings', payload: { photo_retention_days: days, ...(keep !== undefined ? { [RETAIN_KEY]: keep } : {}) } });
    return { ok: true };
  });

  registerRetained({ route, db, needAdmin, notFound, uploadDir });
  registerStations({ route, db, needUser, needBranch, lang, HttpError, bad, forbidden, notFound, j, pickLang });
  registerInventory({ route, db, needUser, needBranch, HttpError, bad });
  registerDaily({ route, db, needUser, needBranch, HttpError, bad, can, notify, uploadDir, posData: () => posData });
  registerMarinades({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound, notify });
  registerOil({ route, db, needUser, needBranch, HttpError, bad, notFound, notify });
  registerAssign({ route, db, needUser, needBranch, HttpError, bad, notFound, notify });
  registerMetro({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound });
  registerAccounts({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound, notify });
  registerTraining({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound });
  const { notify: ctlNotify } = registerControls({ route, db, needUser, needBranch, HttpError, bad, notFound, can, mediaInBranch });
  registerStock({ route, db, needUser, needBranch, HttpError, bad, notFound, notify: ctlNotify, SEC_HEADERS });
  registerPurchasing({ route, db, needUser, needBranch, needAdmin, bad, notFound, HttpError });
  registerReadiness({ route, db, needUser, needBranch, HttpError, bad, notFound, notify: ctlNotify });
  registerGuides({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound });
  registerMaterials({ route, db, needUser, needAdmin, bad, notFound });
  registerCleaningCalendar({ route, db, needUser, needBranch, bad });
  registerPhotoControls({route,db,needUser,needBranch,needAdmin,bad,notFound,forbidden,HttpError,can,readBody,uploadDir,notify:(...args)=>ctlNotify(db,...args),berlinDate,qualification,photoVision});
  registerQuality({ route, db, needUser, needBranch, HttpError, bad, notFound, forbidden, can, branchIdsFor, mediaInBranch, notify: ctlNotify, needAdmin, uploadDir });
  registerAcademyMedia({ route, db, needUser, needBranch, needAdmin, bad, notFound, HttpError, audit, branchIdsFor });
  registerMaintenance({ route, db, needUser, needBranch, HttpError, bad, notFound, can, mediaInBranch, notify: ctlNotify });
  registerCompanies({ route, db, needUser, needAdmin, HttpError, bad, notFound, forbidden });
  const posApi = registerPosSync({ route, db, needAdmin, HttpError, bad, notFound, pos });
  const posData = registerPosData({ route, db, needAdmin, needBranch, HttpError, bad, notFound, posApi, qualification, berlinDate });
  registerControl({ route, db, needAdmin, HttpError, notFound, setup, ai });
  registerWaste({ route, db, needUser, needBranch, bad, notFound, can, mediaInBranch, branchIdsFor, forbidden, notify: ctlNotify });
  registerOfficeSign({ route, db, needUser, HttpError, bad, forbidden, officeSign });
  registerReports({ route, db, needUser, needBranch, bad, notFound, forbidden, can, branchIdsFor, SEC_HEADERS });
  registerHandover({ route, db, needBranch, needAdmin, can, lang, HttpError, bad, notFound, notify: ctlNotify });
  registerIncidents({ route, db, needUser, needBranch, HttpError, bad, notFound, forbidden, can, branchIdsFor, notify: ctlNotify, mediaInBranch, j });
  registerDrivers({ route, db, needUser, needBranch, HttpError, bad, notFound, notify: ctlNotify, mediaInBranch, can });
  route('PATCH', '/api/courses/:id', (ctx) => {
    const a = needAdmin(ctx);
    const c = db.prepare('SELECT * FROM courses WHERE id = ?').get(Number(ctx.params.id));
    if (!c) throw notFound();
    const vm = ctx.body.valid_months === '' || ctx.body.valid_months == null ? null : Number(ctx.body.valid_months);
    if (vm != null && !(Number.isInteger(vm) && vm >= 1 && vm <= 60)) throw bad('valid_months', '1–60 Monate oder leer');
    const req = ctx.body.required != null ? (ctx.body.required ? 1 : 0) : c.required;
    db.prepare('UPDATE courses SET valid_months = ?, required = ? WHERE id = ?').run(vm, req, c.id);
    audit(db, { actor: a.id, action: 'course_settings', entity: 'course', id: c.id, payload: { valid_months: vm, required: req } });
    return { ok: true };
  });

  // --- Request-Verarbeitung ----------------------------------------------------
  const pubRoot = resolve(publicDir);
  function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? '/index.html' : pathname;
    let root = pubRoot;
    if (rel.startsWith('/shared/')) { root = resolve(sharedDir); rel = rel.slice('/shared'.length); }
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) return false;
    let target = file;
    if (!existsSync(target) || statSync(target).isDirectory()) {
      if (extname(rel)) return false;
      target = join(pubRoot, 'index.html'); // App-Routen
    }
    const headers = { ...SEC_HEADERS, 'Content-Type': MIME[extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (target.endsWith('sw.js')) headers['Service-Worker-Allowed'] = '/';
    res.writeHead(200, headers);
    res.end(readFileSync(target));
    return true;
  }

  /** Automatischer POS-Abgleich aller eingeschalteten Gesellschaften (Zeitgeber in index.js) */
  handler.posAuto = () => runPosAuto({ db, posApi, posData });
  /** Alle Wege – damit der Trennungstest keinen vergisst */
  handler.routes = routes.map((r) => ({ method: r.method, path: r.path }));
  return handler;

  async function handler(req, res) {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { res.writeHead(400, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('{"error":"bad_request","message":"Ungültige Anfrage"}'); }
    if (url.pathname === CONTROL_PATH || url.pathname.startsWith(`${CONTROL_PATH}/`)) return handleControl(req, res, url.pathname);
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies.fh_session;
    const ctx = {
      req, res, query: url.searchParams, params: {}, body: {}, token,
      ip: limitIp(clientIp(req, trustLocalProxy)),
      tokenHash: () => tokenHash(token),
      user: null,
      setCookie(value, clear = false) {
        const attrs = ['Path=/', 'HttpOnly', 'SameSite=Strict', clear ? 'Max-Age=0' : 'Max-Age=43200'];
        if (cookieSecure) attrs.push('Secure');
        res.setHeader('Set-Cookie', `fh_session=${value}; ${attrs.join('; ')}`);
      },
    };
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method === 'GET' && serveStatic(req, res, url.pathname)) return;
        throw notFound();
      }
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw notFound();
      const m = url.pathname.match(r.re);
      r.keys.forEach((k, i) => { ctx.params[k] = m[i + 1]; });
      if (req.method !== 'GET') {
        // CSRF-Schutz: nur Same-Site-Cookie + eigener Header (von Formularen fremder Seiten nicht setzbar)
        if (req.headers['x-fh-request'] !== '1') throw new HttpError(403, 'csrf', 'Ungültige Anfrage');
        if (!r.handler.raw) {
          const buf = await readBody(req, 256 * 1024);
          if (buf.length) { try { ctx.body = JSON.parse(buf.toString('utf8')); } catch { throw bad('json'); } }
          if (typeof ctx.body !== 'object' || ctx.body === null) ctx.body = {};
        }
      }
      ctx.user = userFromToken(db, token);
      const out = await r.handler(ctx);
      if (out === undefined) return;
      res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    } catch (err) {
      // Datenbank-Sperre „ein Konto – eine Gesellschaft“ (Trigger) als verständliche Ablehnung statt Serverfehler
      const e = !(err instanceof HttpError) && String(err?.message).includes('company_mismatch') ? new HttpError(409, 'company_mismatch', 'Dieses Konto gehört zu einer anderen Gesellschaft. Für eine zweite Gesellschaft ein eigenes Konto anlegen.') : err;
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) log('error', e);
      if (!res.headersSent) res.writeHead(status, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ...(e instanceof HttpError ? e.extra : null), error: e instanceof HttpError ? e.code : 'server_error', message: e instanceof HttpError ? e.message : 'Serverfehler' }));
    }
  };
}

/** Fotos nach Aufbewahrungsfrist löschen (Datenschutz). Nachweis-Datensatz bleibt, Datei wird entfernt. */
export function purgeExpiredMedia(db, uploadDir, now = new Date()) {
  const days = Number(db.prepare("SELECT value FROM settings WHERE key = 'photo_retention_days'").get()?.value || 365);
  const cutoff = new Date(now.getTime() - days * 86400e3).toISOString();
  const rows = db.prepare(`SELECT id, storage_key FROM media WHERE purged_at IS NULL AND created_at < ?
    AND NOT EXISTS (SELECT 1 FROM certificates c JOIN users u ON u.id=c.user_id
      WHERE c.media_id=media.id AND c.status IN ('approved','pending')
        AND (c.type='ifsg43' OR (c.type='metro_hygiene' AND c.status='approved') OR u.active=0 OR EXISTS (SELECT 1 FROM retained_records k WHERE k.user_id=c.user_id)))`).all(cutoff); // Nachweise gelöschter Konten: eigene Frist
  if (rows.length) tx(db, () => {
    for (const r of rows) {
      queueFile(db, r.id, r.storage_key);
      db.prepare('UPDATE media SET purged_at = ? WHERE id = ?').run(now.toISOString(), r.id);
      db.prepare("UPDATE photo_control_evidence SET digest='' WHERE media_id=?").run(r.id);
    }
  });
  runFileDeletions(db, uploadDir);
  if (rows.length) audit(db, { action: 'purge_media', entity: 'media', payload: { count: rows.length, days } });
  return rows.length;
}
