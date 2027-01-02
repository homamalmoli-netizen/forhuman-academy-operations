// Browser-E2E Sicherheit: Fremde Texte (Namen, Notizen, Meldungen, Artikel aus der Kasse) werden auf jeder Seite nur als Text gezeigt, nie als HTML.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer, HALLE } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const FALLE = `<i data-falle></i>"><i data-falle></i>'><i data-falle></i>`, SPALTEN = ['name', 'display_name', 'note', 'description', 'message', 'holder_name', 'review_note', 'licence_note', 'auto_note', 'last_error', 'position', 'area', 'corrective_action', 'text', 'reason', 'decision_note', 'location', 'supplier', 'unit'];
// dieselben Seiten wie im Handy- und Tablet-Test
const seiten = (was) => JSON.parse(readFileSync(new URL('./tablet.mjs', import.meta.url), 'utf8').match(new RegExp(`const ${was} = (\\[.*?\\])(?:\\.map|;)`))[1].replace(/'/g, '"')).map((p) => (was === 'MANAGE' ? `manage/${p}` : p));
const srv = await startServer(); let browser;
try {
  const { db } = srv, uid = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, voll = [];
  const emp = await srv.client().as('employee_halle'); assert.equal((await emp.post('/api/problems', { branch: HALLE, description: 'Test', media_id: await emp.photo(HALLE, 'problem') })).status, 200);
  db.prepare("INSERT INTO notifications (branch_id, kind, message) VALUES (?,'x','Test')").run(HALLE); db.prepare("INSERT INTO certificates (user_id, branch_id, type, note, uploaded_by) VALUES (?,?,'ifsg_followup','Test',?)").run(uid, HALLE, uid);
  db.prepare("INSERT OR IGNORE INTO retained_records (user_id, holder_name, locked_at) VALUES (?,'Test','2026-01-01T00:00:00.000Z')").run(uid); db.prepare("INSERT OR IGNORE INTO pos_connections (company_id, base_url, enabled, updated_at) VALUES (1,'https://pos.example.invalid',1,'2026-12-01T00:00:00.000Z')").run();
  db.prepare("INSERT INTO problem_events (problem_id, actor, action, note) SELECT id, ?, 'fix', 'Test' FROM problems").run(uid);
  db.prepare("INSERT INTO vacation_requests (branch_id, user_id, from_date, to_date, note, status, decision_note) VALUES (?,?,'2099-01-01','2099-01-02','Test','requested',NULL), (?,?,'2099-02-01','2099-02-02','Test','rejected','Test')").run(HALLE, uid, HALLE, uid);
  db.prepare("INSERT INTO complaints (ref, author_epoch, branch_id, user_id, category, level, status, created_at, updated_at) VALUES ('probe-0000-kanarie-1',0,?,?,'team','operator','open','2027-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z')").run(HALLE, uid); db.prepare("INSERT INTO complaint_readers (complaint_id, user_id, epoch) SELECT 1, id, login_epoch FROM users WHERE is_admin = 1").run(); db.prepare("INSERT INTO complaint_messages (complaint_id, author_id, kind, body) VALUES (1,?,'text',?)").run(uid, `Test${FALLE}`);
  { const jetzt = new Date(), vor = (h) => new Date(jetzt - h * 3600e3).toISOString(); db.prepare("INSERT INTO time_entries (branch_id, user_id, started_at, ended_at, source, state) VALUES (?,?,?,?,'manual','closed')").run(HALLE, uid, vor(3), vor(1)); db.prepare("INSERT INTO time_changes (entry_id, changed_by, changed_by_name, reason, before) VALUES (1,?,?,?,'{}')").run(uid, `Name${FALLE}`, `Test${FALLE}`);
    db.prepare("INSERT INTO academy_shifts (branch_id, user_id, starts_at, ends_at, position, published, updated_by, updated_at) VALUES (?,?,?,?,'Test',1,?,?)").run(HALLE, uid, vor(-1), vor(-5), uid, vor(0)); }
  for (const { name: t } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) for (const c of db.prepare(`PRAGMA table_info("${t}")`).all()) {
    if (c.type !== 'TEXT' || !SPALTEN.includes(c.name)) continue;
    try { if (db.prepare(`UPDATE "${t}" SET "${c.name}" = "${c.name}" || ? WHERE "${c.name}" IS NOT NULL AND substr("${c.name}", 1, 1) NOT IN ('{', '[')`).run(FALLE).changes) voll.push(`${t}.${c.name}`); } catch { /* feste Werte oder unveränderlich */ }
  }
  for (const t of ['users.display_name', 'branches.name', 'items.name', 'problems.description', 'notifications.message']) assert.ok(voll.includes(t), `${t} nicht präpariert`);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const funde = []; let n = 0, gesehen = 0;
  for (const [persona, pages] of [['employee_halle', seiten('EMPLOYEE')], ['admin', [...seiten('MANAGE'), 'manage/complaints/probe-0000-kanarie-1', 'manage/users', '']]]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); await page.goto(srv.base); await page.locator(`[data-persona=${persona}]`).click(); await page.locator('header.top').waitFor();
    for (const p of pages) {
      await page.goto(`${srv.base}/?n=${++n}#/${p}`, { waitUntil: 'networkidle' }); await page.locator('main').waitFor();
      const [html, text] = await page.evaluate(() => [document.querySelectorAll('[data-falle]').length, document.body.innerText.includes('data-falle')]); if (html) funde.push(`${persona} ${p}: ${html}`); if (text) gesehen++;
    }
    await ctx.close();
  }
  // Was erst nach einem Klick erscheint: Störungsverlauf, aufbewahrte Nachweise, POS-Vorschau, Fehlermeldung des Servers
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(), json = (body, status = 200) => (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const pruefe = async (wo, wurzel) => { await page.locator(wurzel, { hasText: 'data-falle' }).first().waitFor(); const x = await page.locator('[data-falle]').count(); if (x) funde.push(`${wo}: ${x}`); };
  await page.goto(srv.base); await page.locator('[data-persona=admin]').click(); await page.locator('header.top').waitFor();
  await page.goto(`${srv.base}/?n=${++n}#/manage/problems`, { waitUntil: 'networkidle' }); await page.locator('details[data-history] summary').first().click(); await pruefe('Störungsverlauf', '.history'); assert.match(await page.locator('.history').first().innerText(), /– Test/);
  await page.route('**/api/pos/connections/1/staff', json({ update: 1, reactivate: 0, lock: 1, locks: [{ user_id: 1, name: FALLE }], lock_token: 'x', no_branch: 0, exempt: 0, linked_active: 2, protected: 0, conflicts: [], pos_roles: [FALLE], role_map: {},
    locked_matches: [{ staff_ref: 'ref-falle-1', user_id: 1, name: FALLE }], role_changes: [{ user_id: 1, name: FALLE, branch: FALLE, from_roles: ['employee'], to_roles: [], new_lead: false }], fresh: [{ staff_ref: `ref"${FALLE}`, name: FALLE, pos_role: FALLE, role: 'employee', branch_ids: [1] }], unlinked: [{ id: 1, display_name: FALLE, username: FALLE }] }));
  await page.goto(`${srv.base}/?n=${++n}#/manage/users`, { waitUntil: 'networkidle' }); await pruefe('Akten', 'form[data-submit=retained-delete]'); await page.locator('form[data-submit=pos-staff-preview] button').first().click(); await pruefe('POS-Vorschau', 'form.pos-sync');
  await page.route('**/api/admin/settings', (r) => (r.request().method() === 'PUT' ? json({ error: 'x', message: FALLE }, 400)(r) : r.continue())); await page.locator('form[data-submit=settings] button').click(); await pruefe('Fehlermeldung', '.flash.error');
  await ctx.close();
  assert.deepEqual(funde, []); assert.ok(gesehen > 15, `Text nur auf ${gesehen} Seiten sichtbar – Test prüft zu wenig`);
  console.log(`✅ Sicherheit: fremde Texte aus ${voll.length} Feldern auf ${n} Seiten nur als Text (auf ${gesehen} sichtbar), dazu Störungsverlauf, Akten, POS-Vorschau und Fehlermeldung`);
} finally { if (browser) await browser.close(); await srv.close(); }
