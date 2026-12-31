// Browser-E2E Sicherheit: Fremde Texte (Namen, Notizen, Meldungen, Artikel aus der Kasse) werden auf jeder Seite nur als Text gezeigt, nie als HTML.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer, HALLE } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const FALLE = `<i data-falle></i>"><i data-falle></i>'><i data-falle></i>`, SPALTEN = ['name', 'display_name', 'note', 'description', 'message', 'holder_name', 'review_note', 'licence_note', 'auto_note', 'last_error', 'position', 'area', 'corrective_action', 'text', 'reason', 'location', 'supplier', 'unit'];
// dieselben Seiten wie im Handy- und Tablet-Test
const seiten = (was) => JSON.parse(readFileSync(new URL('./tablet.mjs', import.meta.url), 'utf8').match(new RegExp(`const ${was} = (\\[.*?\\])(?:\\.map|;)`))[1].replace(/'/g, '"')).map((p) => (was === 'MANAGE' ? `manage/${p}` : p));
const srv = await startServer(); let browser;
try {
  const { db } = srv, uid = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, voll = [];
  const emp = await srv.client().as('employee_halle'); assert.equal((await emp.post('/api/problems', { branch: HALLE, description: 'Test', media_id: await emp.photo(HALLE, 'problem') })).status, 200);
  db.prepare("INSERT INTO notifications (branch_id, kind, message) VALUES (?,'x','Test')").run(HALLE); db.prepare("INSERT INTO certificates (user_id, branch_id, type, note, uploaded_by) VALUES (?,?,'ifsg_followup','Test',?)").run(uid, HALLE, uid);
  for (const { name: t } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) for (const c of db.prepare(`PRAGMA table_info("${t}")`).all()) {
    if (c.type !== 'TEXT' || !SPALTEN.includes(c.name)) continue;
    try { if (db.prepare(`UPDATE "${t}" SET "${c.name}" = "${c.name}" || ? WHERE "${c.name}" IS NOT NULL AND substr("${c.name}", 1, 1) NOT IN ('{', '[')`).run(FALLE).changes) voll.push(`${t}.${c.name}`); } catch { /* feste Werte oder unveränderlich */ }
  }
  for (const t of ['users.display_name', 'branches.name', 'items.name', 'problems.description', 'notifications.message']) assert.ok(voll.includes(t), `${t} nicht präpariert`);
  // Schichtübergabe mit präparierter Notiz und präpariertem Namen: Seite und Verlauf
  const mgr = await srv.client().as('manager_halle'), h = (await mgr.get(`/api/handover?branch=${HALLE}&shift=open`)).data;
  assert.equal((await mgr.post('/api/handover', { branch: HALLE, date: h.date, shift: 'open', state: h.state, version: 0, note: `Test ${FALLE}` })).status, 200);
  const hid = db.prepare('SELECT MAX(id) AS id FROM shift_handovers').get().id;
  // Verlauf länger als eine Seite: „Mehr laden“ fügt weitere Zeilen per outerHTML ein, auch dort nur Text
  const spalten = db.prepare('PRAGMA table_info(shift_handovers)').all().map((c) => c.name).filter((c) => c !== 'id'), alt = db.prepare('SELECT * FROM shift_handovers WHERE id = ?').get(hid);
  const kopie = db.prepare(`INSERT INTO shift_handovers (${spalten.join(',')}) VALUES (${spalten.map(() => '?').join(',')})`);
  for (let i = 1; i <= 45; i++) kopie.run(...spalten.map((c) => (c === 'work_date' ? new Date(Date.UTC(2026, 0, i)).toISOString().slice(0, 10) : alt[c])));
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const funde = []; let n = 0, gesehen = 0, mehr = 0;
  for (const [persona, pages] of [['employee_halle', seiten('EMPLOYEE')], ['admin', [...seiten('MANAGE'), 'manage/users', 'handover', `handover/${hid}`, '']]]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); await page.goto(srv.base); await page.locator(`[data-persona=${persona}]`).click(); await page.locator('header.top').waitFor();
    for (const p of pages) {
      await page.goto(`${srv.base}/?n=${++n}#/${p}`, { waitUntil: 'networkidle' }); await page.locator('main').waitFor();
      const [html, text] = await page.evaluate(() => [document.querySelectorAll('[data-falle]').length, document.body.innerText.includes('data-falle')]); if (html) funde.push(`${persona} ${p}: ${html}`); if (text) gesehen++; if (p.startsWith('handover')) assert.ok(text, `${p}: präparierter Text nicht sichtbar`);
      if (p === 'handover') for (const neu of [20, 6]) {
        const zeilen = page.locator('a.ctl-row[href^="#/handover/"]'), vorher = await zeilen.count(); await page.locator('[data-action=ho-more]').click();
        await page.waitForFunction((v) => document.querySelectorAll('a.ctl-row[href^="#/handover/"]').length > v, vorher); mehr++;
        assert.equal(await zeilen.count(), vorher + neu); assert.ok((await zeilen.last().innerText()).includes('data-falle'), 'nachgeladene Zeile zeigt den präparierten Namen als Text');
        const n2 = await page.evaluate(() => document.querySelectorAll('[data-falle]').length); if (n2) funde.push(`${persona} ${p} Mehr laden: ${n2}`);
      }
    }
    await ctx.close();
  }
  assert.equal(mehr, 2, '„Mehr laden“ nicht geprüft'); assert.deepEqual(funde, []); assert.ok(gesehen > 15, `Text nur auf ${gesehen} Seiten sichtbar – Test prüft zu wenig`);
  console.log(`✅ Sicherheit: fremde Texte aus ${voll.length} Feldern auf ${n} Seiten nur als Text (auf ${gesehen} sichtbar)`);
} finally { if (browser) await browser.close(); await srv.close(); }
