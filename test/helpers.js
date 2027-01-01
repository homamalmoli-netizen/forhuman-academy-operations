import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.js';
import { createApp, berlinDate } from '../server/app.js';
import { seedBase, seedDemo } from '../server/seed.js';
import { branchRecords } from '../server/companies.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function startServer({ demo = true, registrationMail = null, photoVision = null, pos = {}, control = {} } = {}) {
  const db = openDb(':memory:');
  if (demo) seedDemo(db); else seedBase(db);
  const uploadDir = mkdtempSync(join(tmpdir(), 'fh-test-'));
  const app = createApp({ db, demo, registrationMail, photoVision, pos, control, uploadDir, publicDir: join(root, 'public'), sharedDir: join(root, 'shared'), log: () => {} });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, uploadDir, posAuto: app.posAuto, routes: app.routes, base, close: () => new Promise((r) => server.close(r)), client: () => new Client(base) };
}

export class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, path, body, { raw, headers = {} } = {}) {
    const h = { 'x-fh-request': '1', ...headers };
    if (this.cookie) h.cookie = this.cookie;
    let payload;
    if (raw) { payload = raw.data; h['content-type'] = raw.type; } else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const res = await fetch(this.base + path, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  // Pflicht-Checkliste: ältere Tests haken automatisch alle Schritte ab (eigener Test prüft die Sperre mit checked explizit)
  // 100 % Lernpflicht: ältere Tests bestätigen die Lernschritte automatisch vor dem Prüfungsstart (eigener Test prüft die Sperre mit req())
  async post(p, b = {}) {
    if (/^\/api\/tasks\/\d+\/complete$/.test(p) && b && b.checked === undefined) b = { ...b, checked: Array.from({ length: 30 }, (_, i) => i) };
    const st = /^\/api\/train\/modules\/(\d+)\/start$/.exec(p);
    if (st) { const m = await this.get(`/api/train/modules/${st[1]}?branch=${b.branch}`); if (m.status === 200 && m.data.unlocked) for (let i = 0; i < m.data.steps_total; i++) await this.req('POST', `/api/train/modules/${st[1]}/steps/${i}/done`, { branch: b.branch }); }
    // Tag der Tagesinventur ist Pflicht: ältere Tests senden ihn automatisch (eigener Test prüft die Sperre mit req())
    if (p === '/api/daily' && b && b.date === undefined) b = { ...b, date: berlinDate() };
    return this.req('POST', p, b);
  }
  patch(p, b = {}) { return this.req('PATCH', p, b); }
  async as(persona) { const r = await this.post('/api/demo/session', { persona }); if (r.status !== 200) throw new Error('login ' + r.status); return this; }
  async photo(branch, purpose = 'evidence') {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
    const r = await this.req('POST', `/api/media?branch=${branch}&purpose=${purpose}`, undefined, { raw: { data: jpeg, type: 'image/jpeg' } });
    if (r.status !== 200) throw new Error('upload ' + r.status + JSON.stringify(r.data));
    return r.data.id;
  }
}

export const HALLE = 1, LEUNA = 2;

/** Testhilfe: Akademie-Stufe 1 aller mit der Station verknüpften Bereiche als bestanden eintragen (Stationsprüfung). */
export function passStationExam(db, userId, branchId, stationCode) {
  for (const m of db.prepare("SELECT m.id, m.version FROM train_modules m JOIN train_areas a ON a.id = m.area_id WHERE (',' || COALESCE(a.stations, '') || ',') LIKE ? AND m.level = 1").all(`%,${stationCode},%`)) {
    const att = Number(db.prepare("INSERT INTO train_attempts (user_id, module_id, module_version, branch_id, lang, plan, submitted_at, score, total, safety_ok, passed) VALUES (?,?,?,?,'de','[]',strftime('%Y-%m-%dT%H:%M:%fZ','now'),20,20,1,1)").run(userId, m.id, m.version, branchId).lastInsertRowid);
    db.prepare('INSERT OR IGNORE INTO train_certificates (user_id, module_id, module_version, branch_id, attempt_id, code) VALUES (?,?,?,?,?,?)').run(userId, m.id, m.version, branchId, att, `T-${userId}-${m.id}-${branchId}`);
  }
}

/** Demo-Filiale ohne Unterlagen (nur Einrichtung und Mitglieder): Nur so eine darf die Gesellschaft wechseln. */
export function emptyBranch(db, branchId) {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of branchRecords(db, branchId)) {
    const cols = db.prepare('SELECT name FROM pragma_table_info(?)').all(t).map((c) => c.name);
    if (cols.includes('branch_id')) db.prepare(`DELETE FROM "${t}" WHERE branch_id = ?`).run(branchId);
    if (cols.includes('user_id')) db.prepare(`DELETE FROM "${t}" WHERE user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)`).run(branchId);
  }
  db.exec('PRAGMA foreign_keys = ON');
}
