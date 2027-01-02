// Browser-E2E: Handy und Tablet (hoch und quer), Deutsch und Arabisch – jede wichtige Seite lädt ohne Fehler und ohne seitliches Scrollen.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startServer } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const EMPLOYEE = ['complaints', 'complaints/probe-0000-kanarie-1', 'me', 'shift', 'tasks', 'more', 'daily/early', 'inventory', 'cleaning', 'oil', 'marinade', 'photocontrols', 'pest', 'pestpoints', 'train', 'final', 'handbook', 'problem/', 'controls', 'receive', 'waste', 'quality', 'timer'];
const MANAGE = ['complaints', 'plan', 'time', 'vacation', 'ops', 'dayreport', 'dashboard', 'positions', 'observe', 'stations', 'staff', 'certs', 'staffing', 'week', 'daily', 'onboarding', 'problems', 'haccp', 'inspect', 'pestctl', 'photocontrols', 'devices', 'waste', 'prices', 'retrain', 'report', 'templates', 'products', 'readiness', 'chem', 'controls', 'reorder', 'lager', 'academy', 'drivers', 'training', 'stock', 'oil', 'audit', 'standards', 'recipes', 'sops', 'media', 'materials', 'missing', 'users', 'sign'].map((x) => `manage/${x}`);
const srv = await startServer(); let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  mkdirSync('docs/screenshots', { recursive: true });
  const bad = []; let n = 0;
  for (const [persona, pages] of [['employee_halle', EMPLOYEE], ['admin', MANAGE]]) for (const [name, width, height] of [['Handy', 390, 844], ['Tablet hoch', 820, 1180], ['Tablet quer', 1180, 820]]) for (const lang of ['de', 'ar']) {
    if (persona === 'admin' && lang === 'ar' && name !== 'Handy') continue; // Verwaltung ist deutsch; Arabisch einmal prüfen
    const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' }), page = await ctx.newPage(); let where = '';
    page.on('pageerror', (e) => bad.push(`${where}: Fehler ${e.message}`)); page.on('response', (r) => { if (r.status() >= 500) bad.push(`${where}: ${r.status()} ${new URL(r.url()).pathname}`); });
    await page.goto(srv.base); await page.locator(`[data-persona=${persona}]`).click(); await page.locator('header.top').waitFor();
    if (lang !== 'de') { await page.locator('select[data-change=lang]').selectOption(lang); await page.waitForFunction(() => document.documentElement.dir === 'rtl'); }
    for (const p of pages) {
      where = `${name} ${lang} ${p}`; await page.goto(`${srv.base}/?n=${++n}#/${p}`, { waitUntil: 'networkidle' }); await page.locator('main').waitFor();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (over > 1) bad.push(`${where}: ${over}px zu breit`);
      if (!(await page.locator('main').innerText()).trim()) bad.push(`${where}: leer`);
      if (name === 'Tablet hoch' && lang === 'de' && ['shift', 'manage/ops'].includes(p)) await page.screenshot({ path: `docs/screenshots/tablet-${p.replace('/', '-')}.png` });
    }
    await ctx.close();
  }
  assert.deepEqual(bad, []);
  console.log(`✅ Handy und Tablet: ${n} Ansichten ohne Fehler und ohne seitliches Scrollen (Deutsch und Arabisch)`);
} finally { if (browser) await browser.close(); await srv.close(); }
