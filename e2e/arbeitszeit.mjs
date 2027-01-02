// Browser-E2E (Handy 390×844): Stempeln, Dienstplan planen und veröffentlichen, Arbeitszeit nachtragen und ändern. Nur fiktive Daten.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startServer, HALLE } from '../test/helpers.js';
import { berlinDate, addDays } from '../server/app.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const srv = await startServer(), { db } = srv, tag = (n) => addDays(berlinDate(), n); let browser;
try {
  const uid = db.prepare("SELECT id FROM users WHERE username = 'demo.mitarbeiter.halle'").get().id, zeiten = () => db.prepare('SELECT state, source FROM time_entries WHERE user_id = ? ORDER BY id').all(uid).map((r) => `${r.source}:${r.state}`);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] }); mkdirSync('docs/screenshots', { recursive: true });
  const errors = [];
  const auf = async (persona) => { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept()); await page.goto(srv.base); await page.click(`[data-persona=${persona}]`); await page.locator('header.top').waitFor(); return page; };
  const e = await auf('employee_halle'), m = await auf('manager_halle'), knopf = (x) => e.locator(`[data-do=${x}]`);
  await e.goto(`${srv.base}/#/me`); await knopf('start').click(); await knopf('break_start').click(); await knopf('break_end').waitFor(); await e.screenshot({ path: 'docs/screenshots/103-stempeln-pause-mobile.png' });
  await knopf('break_end').click(); await knopf('break_start').waitFor(); await knopf('end').click(); await knopf('start').waitFor(); assert.deepEqual(zeiten(), ['stamp:closed']);
  // Dienstplan: eintragen, erst nach dem Veröffentlichen sichtbar
  await m.goto(`${srv.base}/#/manage/plan/${tag(2)}`); const form = m.locator(`form[data-submit=plan-shift][data-date="${tag(2)}"]`); await m.locator(`details:has(form[data-date="${tag(2)}"]) > summary`).click();
  await form.locator('[name=user_id]').selectOption(String(uid)); await form.locator('[name=start]').fill('17:00'); await form.locator('[name=end]').fill('01:00'); await form.locator('[name=position]').fill('Theke (fiktiv)'); await form.locator('button').click();
  await m.locator('text=Veröffentlichen (1)').waitFor(); await e.goto(`${srv.base}/?x=1#/me`); await e.locator('#vacation').waitFor(); assert.doesNotMatch(await e.locator('main').innerText(), /Theke/);
  await m.screenshot({ path: 'docs/screenshots/104-dienstplan-leitung-mobile.png', fullPage: true }); await m.locator('[data-action=plan-publish]').click(); await m.locator('text=Veröffentlichen (0)').waitFor();
  await e.goto(`${srv.base}/?x=2#/me`); await e.locator('text=Theke (fiktiv)').first().waitFor(); assert.match(await e.locator('main').innerText(), /17:00 – 01:00/);
  // Arbeitszeit nachtragen und ändern; der alte Stand bleibt sichtbar
  await m.goto(`${srv.base}/#/manage/time/${tag(-2).slice(0, 7)}`); const neu = m.locator('form[data-submit=time-add]'); await neu.waitFor(); await neu.locator('[name=user_id]').selectOption(String(uid));
  for (const [f, v] of [['date', tag(-2)], ['start', '10:00'], ['end', '18:00'], ['break_minutes', '10'], ['reason', 'Handy vergessen (fiktiv)']]) await neu.locator(`[name=${f}]`).fill(v); await neu.locator('button').click(); await m.locator('.flash.ok').waitFor();
  const person = m.locator('details.card').first(); await person.locator('summary').first().click(); assert.match(await person.innerText(), /weniger als 30 Minuten Pause/);
  const zeile = person.locator('.time-row', { hasText: 'Handy vergessen' }); await zeile.locator('summary').click(); const k = zeile.locator('form[data-submit=time-correct]'); await k.locator('[name=break_minutes]').fill('30'); await k.locator('[name=reason]').fill('Pause ergänzt (fiktiv)'); await k.locator('button').click();
  await m.waitForFunction(() => /vorher \d\d\.\d\d\.\d{4} 10:00–18:00, Pause 10 min/.test(document.querySelector('main').textContent)); await person.locator('summary').first().click(); await m.screenshot({ path: 'docs/screenshots/105-arbeitszeiten-leitung-mobile.png', fullPage: true });
  // Zeitumstellung im Herbst: Nur in der doppelten Stunde fragt das Formular, welche gemeint ist
  await m.goto(`${srv.base}/?x=4#/manage/time/2026-10`); const herbst = m.locator('form[data-submit=time-add]'), welche = herbst.locator('[name=start_fold]'); await herbst.waitFor(); assert.equal(await welche.isVisible(), false); await herbst.locator('[name=user_id]').selectOption(String(uid));
  for (const [f, v] of [['date', '2026-10-25'], ['start', '02:15'], ['end', '03:15'], ['break_minutes', '0'], ['reason', 'Nachtschicht (fiktiv)']]) await herbst.locator(`[name=${f}]`).fill(v); assert.equal(await herbst.locator('[name=end_fold]').isVisible(), false); await welche.selectOption('first'); await herbst.screenshot({ path: 'docs/screenshots/109-zeitumstellung-mobile.png' });
  await herbst.locator('button').click(); await m.locator('.flash.ok').waitFor(); const nacht = db.prepare("SELECT id, started_at AS a FROM time_entries WHERE started_at LIKE '2026-10-25%'").get(); assert.equal(nacht.a, '2026-10-25T00:15:00.000Z');
  await m.locator('details.card summary').first().click(); await m.locator('.time-row summary').first().click(); const aendern = m.locator('form[data-submit=time-correct]'); assert.equal(await aendern.locator('[name=start_fold]').inputValue(), 'first'); await aendern.locator('[name=start]').fill('01:45'); assert.equal(await aendern.locator('[name=start_fold]').isVisible(), false); db.prepare("UPDATE time_entries SET state = 'void' WHERE id = ?").run(nacht.id);
  await e.goto(`${srv.base}/?x=3#/me`); await e.locator('details summary').first().click(); await e.locator('text=Pause ergänzt (fiktiv)').waitFor();
  assert.deepEqual(zeiten(), ['stamp:closed', 'manual:closed', 'manual:void']); assert.deepEqual(errors, []); assert.ok(HALLE);
  console.log('✅ Arbeitszeit: stempeln mit Pause, Dienstplan erst nach dem Veröffentlichen sichtbar, nachtragen und ändern mit Verlauf');
} finally { await browser?.close(); await srv.close(); }
