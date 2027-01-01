// Browser-E2E (Handy 390×844): Mein Bereich – Dienstplan, Aufgaben, Urlaub beantragen; Leitung lehnt ab und genehmigt. Nur fiktive Daten.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startServer, HALLE } from '../test/helpers.js';
import { berlinDate, addDays } from '../server/app.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const srv = await startServer(), { db } = srv, tag = (n) => addDays(berlinDate(), n); let browser;
try {
  const uid = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id;
  db.prepare("INSERT INTO pos_connections (company_id, base_url, key_enc, enabled, role_map, updated_at) VALUES (1,'https://kasse.example.invalid','x',1,'{}','2027-01-01T08:00:00.000Z')").run(); db.prepare('UPDATE branches SET pos_store_id = 11 WHERE id = ?').run(HALLE);
  db.prepare("INSERT INTO pos_shifts (company_id, branch_id, user_id, starts_at, ends_at, position, fetched_at) VALUES (1,?,?,?,?,'Fritteuse (fiktiv)','2027-01-01T08:00:00.000Z')").run(HALLE, uid, `${tag(3)}T10:00:00.000Z`, `${tag(3)}T16:00:00.000Z`);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] }); mkdirSync('docs/screenshots', { recursive: true });
  const errors = [], fragen = [];
  const auf = async (persona) => { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => { fragen.push(d.message()); d.accept(); }); await page.goto(srv.base); await page.click(`[data-persona=${persona}]`); await page.locator('header.top').waitFor(); return page; };
  const e = await auf('employee_halle'), m = await auf('manager_halle'), stand = () => db.prepare('SELECT status FROM vacation_requests WHERE user_id = ? ORDER BY id').all(uid).map((r) => r.status);
  await e.goto(`${srv.base}/#/more`); await e.locator('a.big-btn[href="#/me"]').click(); const form = e.locator('form[data-submit=vacation-new]'); await form.waitFor();
  assert.match(await e.locator('main').innerText(), /Fritteuse \(fiktiv\)/);
  const beantrage = async (von, bis, text) => { await form.locator('[name=from]').fill(tag(von)); await form.locator('[name=to]').fill(tag(bis)); await form.locator('[name=note]').fill(text); await form.locator('button').click(); };
  await beantrage(2, 4, 'Reise (fiktiv)'); await e.locator('.flash.ok').waitFor(); await e.locator('.vac-row').first().waitFor();
  await beantrage(3, 3, 'noch einmal'); await e.locator('text=Für diese Tage gibt es schon einen Antrag').first().waitFor(); assert.deepEqual(stand(), ['requested']);
  await e.goto(`${srv.base}/?x=1#/me`); await form.waitFor(); await beantrage(20, 21, ''); await e.locator('.vac-row').nth(1).waitFor();
  await e.screenshot({ path: 'docs/screenshots/100-mein-bereich-mobile.png', fullPage: true });
  await m.goto(`${srv.base}/#/manage/vacation`); const antraege = m.locator('form[data-submit=vacation-decide]'); await antraege.first().waitFor(); assert.equal(await antraege.count(), 2);
  assert.match(await antraege.first().innerText(), /Schon für 1 Schicht eingeplant/); await m.screenshot({ path: 'docs/screenshots/101-urlaub-leitung-mobile.png', fullPage: true });
  await antraege.first().locator('button[value=rejected]').click(); await m.locator('text=Bitte einen Grund angeben').first().waitFor(); assert.deepEqual(stand(), ['requested', 'requested'], 'ohne Grund keine Ablehnung');
  await antraege.first().locator('[name=reason]').fill('Zu wenig Personal (fiktiv)'); await antraege.first().locator('button[value=rejected]').click(); await m.locator('.flash.ok').waitFor(); await m.waitForFunction(() => document.querySelectorAll('form[data-submit=vacation-decide]').length === 1);
  await antraege.first().locator('button[value=approved]').click(); await m.waitForFunction(() => !document.querySelector('form[data-submit=vacation-decide]')); assert.deepEqual(stand(), ['rejected', 'approved']); assert.ok(fragen.at(-1).startsWith('Genehmigen?'));
  await e.goto(`${srv.base}/?x=2#/me`); await e.locator('.vac-row').first().waitFor(); const text = await e.locator('main').innerText(); assert.match(text, /genehmigt/); assert.match(text, /Zu wenig Personal \(fiktiv\)/);
  await e.locator('select[data-change=lang]').selectOption('ar'); await e.waitForFunction(() => document.documentElement.dir === 'rtl' && document.body.innerText.includes('تمت الموافقة')); await e.screenshot({ path: 'docs/screenshots/102-mein-bereich-ar-mobile.png', fullPage: true });
  // Gemeinsames Gerät: Ein fehlgeschlagener Antrag darf nach dem Abmelden nicht bei der nächsten Person im Formular stehen
  await form.locator('[name=from]').fill(tag(40)); await form.locator('[name=to]').fill(tag(39)); await form.locator('[name=note]').fill('PRIVAT A (fiktiv)'); await form.evaluate((f) => { f.noValidate = true; }); await form.locator('button').click(); await e.locator('.flash.error').first().waitFor();
  await e.click('[data-action=logout]'); await e.locator('[data-persona=shift_lead_halle]').click(); await e.locator('header.top').waitFor(); await e.evaluate(() => { location.hash = '#/me'; }); await form.waitFor(); assert.deepEqual([await form.locator('[name=note]').inputValue(), await form.locator('[name=from]').inputValue()], ['', '']);
  assert.deepEqual(errors, []);
  console.log('✅ Mein Bereich: Dienstplan, Urlaub beantragen, ablehnen mit Grund, genehmigen; Deutsch und Arabisch');
} finally { await browser?.close(); await srv.close(); }
