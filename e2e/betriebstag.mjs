// Browser-E2E (Handy 390×844): Nach Mitternacht bleiben offene Aufgaben des Betriebstags sichtbar und erledigbar, mit Datum, in allen Sprachen. Uhr gestellt, nur fiktive Daten.
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from '../test/helpers.js';
import { berlinToUtc } from '../server/controls.js';
import { generateTasks } from '../server/app.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const GESTERN = '2027-01-14', HEUTE = '2027-01-15', TEXT = { de: 'noch von gestern', en: 'still from yesterday', ar: 'لا تزال من أمس', tr: 'dünden kalan' };
mock.timers.enable({ apis: ['Date'], now: berlinToUtc(HEUTE, '00:30').getTime() });
const srv = await startServer(); let browser;
try {
  const { db } = srv; db.prepare('UPDATE task_templates SET active = 0').run();
  const vid = Number(db.prepare("INSERT INTO task_templates (branch_id, shift, position, category, icon, title, hint, frequency, weekdays) VALUES (?,'close',1,'cleaning','clean',?,'{}','daily','1234567')")
    .run(HALLE, JSON.stringify({ de: 'Theke wischen', en: 'Wipe counter', ar: 'مسح المنضدة', tr: 'Tezgahı sil' })).lastInsertRowid);
  generateTasks(db, HALLE, GESTERN);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', timezoneId: 'Europe/Berlin' }), page = await ctx.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(srv.base); await page.locator('[data-persona=manager_halle]').click(); await page.locator('header.top').waitFor();
  const gehe = async (hash) => { await page.goto(`${srv.base}/?n=${Math.random()}#/${hash}`, { waitUntil: 'networkidle' }); await page.locator('main').waitFor(); };
  for (const [lang, text] of Object.entries(TEXT)) {
    await page.evaluate((l) => { localStorage.setItem('fh_lang', l); localStorage.setItem('fh_shift', 'close'); }, lang);
    for (const hash of ['shift', 'tasks/daily', 'cleaning', 'manage/staffing/close']) {
      await gehe(hash); if (hash === 'shift') await page.locator('[data-action=set-shift][data-shift=close]').click();
      const tag = page.locator('[data-previous-day]'); await tag.first().waitFor();
      assert.equal(await tag.count(), 1, `${lang} ${hash}: genau einmal`);
      const inhalt = await tag.innerText(); assert.ok(inhalt.toLowerCase().includes(text.toLowerCase()) && inhalt.includes('14.1.2027'), `${lang} ${hash}: ${inhalt}`);
      if (hash !== 'manage/staffing/close') assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), `${lang} ${hash}: seitliches Scrollen`);
    }
  }
  await page.evaluate(() => localStorage.setItem('fh_lang', 'de')); await gehe('shift'); await page.locator('[data-action=set-shift][data-shift=close]').click();
  await page.locator('[data-previous-day]').waitFor(); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.locator('[data-action=complete]').click(); await page.locator('.done-card').waitFor();
  assert.deepEqual(db.prepare('SELECT work_date, status FROM task_occurrences WHERE template_id = ? ORDER BY work_date').all(vid).map((o) => [o.work_date, o.status]), [[GESTERN, 'done'], [HEUTE, 'open']]);
  assert.deepEqual(errors, []);
  console.log('✅ Betriebstag: offene Aufgaben von gestern bis 06:00 mit Datum in 4 Sprachen, einmal angezeigt und erledigbar');
} finally { if (browser) await browser.close(); await srv.close(); mock.timers.reset(); }
