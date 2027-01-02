// Browser-E2E (Handy 390×844): Beschwerde senden, vertraulich an die Zentrale geben, antworten, abschließen. Nur fiktive Daten.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startServer } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const srv = await startServer(), { db } = srv; let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] }); mkdirSync('docs/screenshots', { recursive: true });
  const errors = [], auf = async (persona) => { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept()); await page.goto(srv.base); await page.click(`[data-persona=${persona}]`); await page.locator('header.top').waitFor(); return page; };
  const e = await auf('employee_halle'), m = await auf('manager_halle'), a = await auf('admin'), stand = () => ({ ...db.prepare('SELECT level, status FROM complaints WHERE id = 1').get() });
  await e.goto(`${srv.base}/#/me`); await e.locator('a[href="#/complaints"]').click(); const form = e.locator('form[data-submit=complaint-new]'); await form.waitFor(); assert.equal(await e.locator('#cmp-levels').isVisible(), false);
  // Geht es um die Leitung, steht sie nicht zur Auswahl; sonst mit Namen, und nichts ist vorausgewählt
  await form.locator('[name=category]').selectOption('lead'); assert.equal(await form.locator('[value=branch]').count(), 0); await form.locator('[name=category]').selectOption('team'); assert.match(await e.locator('#cmp-levels').innerText(), /Lesen können: .*Filialleitung Halle/); assert.equal(await form.locator('input:checked').count(), 0);
  await e.screenshot({ path: 'docs/screenshots/106-beschwerde-neu-mobile.png', fullPage: true });
  // Auswahl inzwischen veraltet: Text bleibt stehen, nichts wird gesendet
  await form.locator('[value=branch]').check(); await form.locator('[name=text]').fill('Streit in der Schicht (fiktiv)\nzweite Zeile'); db.prepare("UPDATE users SET active = 0 WHERE username = 'demo.leitung.halle'").run(); await form.locator('button').click(); await e.locator('.flash.error').first().waitFor();
  assert.match(await form.locator('[name=text]').inputValue(), /zweite Zeile/); assert.equal(db.prepare('SELECT COUNT(*) n FROM complaints').get().n, 0); db.prepare("UPDATE users SET active = 1 WHERE username = 'demo.leitung.halle'").run();
  await form.locator('button').click(); await e.locator('.cmp-msg.own').waitFor(); assert.match(await e.locator('main').innerText(), /Noch nicht gelesen/);
  await m.goto(`${srv.base}/#/manage/complaints`); await m.locator('.cmp-row').click(); const antwort = m.locator('form[data-submit=complaint-message]'); await antwort.waitFor(); await antwort.locator('textarea').fill('Wir reden morgen (fiktiv)'); await antwort.locator('button[value=send]').click(); await m.locator('.cmp-msg.own').waitFor(); await m.screenshot({ path: 'docs/screenshots/107-beschwerde-leitung-mobile.png', fullPage: true });
  const ref = db.prepare('SELECT ref FROM complaints').get().ref; await e.goto(`${srv.base}/?x=1#/complaints/${ref}`); await e.locator('text=Wir reden morgen (fiktiv)').waitFor(); await e.locator('details summary').click(); await e.locator('form[data-submit=complaint-raise] [value=operator]').check(); await e.locator('form[data-submit=complaint-raise] button').click(); await e.locator('text=Weitergegeben an').waitFor(); assert.deepEqual(stand(), { level: 'operator', status: 'open' });
  await m.goto(`${srv.base}/?x=2#/manage/complaints`); await m.locator('text=Nichts offen.').waitFor(); await m.goto(`${srv.base}/?x=3#/manage/complaints/${ref}`); await m.locator('.mgr-menu').waitFor(); assert.doesNotMatch(await m.locator('main').innerText(), /Streit in der Schicht/);
  await a.goto(`${srv.base}/#/manage/complaints/${ref}`); await a.locator('form[data-submit=complaint-message] textarea').fill('Geklärt (fiktiv)'); await a.locator('button[value=close]').click(); await a.locator('text=Abgeschlossen. Schreibt').waitFor(); assert.equal(stand().status, 'closed');
  await e.goto(`${srv.base}/?x=4#/complaints/${ref}`); await e.locator('select[data-change=lang]').selectOption('ar'); await e.waitForFunction(() => document.documentElement.dir === 'rtl' && document.body.innerText.includes('مغلقة')); await e.screenshot({ path: 'docs/screenshots/108-beschwerde-ar-mobile.png', fullPage: true });
  assert.deepEqual(errors, []); console.log('✅ Beschwerde: Auswahl mit Namen, Text geht nicht verloren, Weitergabe an die Zentrale nimmt der Leitung den Zugang, Abschluss');
} finally { await browser?.close(); await srv.close(); }
