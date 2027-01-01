// Browser-E2E (Handy 390×844): Zentrale wählt Artikel der Kasse für die Tagesinventur, Mitarbeiter zählt, Vorschlag geht ans POS;
// Antrag auf ein Konto wird einer Person im POS zugeordnet. Nachgebautes POS, nur fiktive Daten.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { startServer, HALLE } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const REF = (c) => `st_${c.repeat(22)}`, counts = [], mails = [];
const item = (itemId, name, unit) => ({ itemId, name, kind: 'Ware', unit, quantity: 5000, counted: true, stockVersion: 2, minQuantity: 6000, onOrder: 0, reorderQuantity: 2000 });
const pos = createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
  const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); }, p = req.url.replace('/api/academy/v1', '').split('?')[0];
  if (p === '/info') return send(200, { version: 1, stores: [{ id: 11, name: 'POS Halle (fiktiv)' }], data: { staff: true, shifts: true, stock: true, training: false } });
  if (p === '/staff') return send(200, { version: 1, staff: ['A', 'B'].map((c) => ({ staffRef: REF(c), firstName: c === 'A' ? 'Emp' : 'Ada', lastName: c === 'A' ? 'Halle' : 'Beispiel', role: 'kitchen', storeIds: [11], active: true })) });
  if (p === '/shifts') return send(200, { version: 1, shifts: [] });
  if (p === '/stock') return send(200, { version: 1, stores: [{ storeId: 11, items: [item(501, 'Pommes (fiktiv)', 'g'), item(502, 'Frittieröl (fiktiv)', 'ml')] }] });
  if (p === '/counts') { counts.push(JSON.parse(raw)); return send(201, { id: counts.length, status: 'open', replayed: false }); }
  send(404, {});
}); });
await new Promise((r) => pos.listen(0, '127.0.0.1', r));
const srv = await startServer({ pos: { secret: 'e2e-geheimnis-nur-fuer-automatische-tests-0123456789', allowLocalHttp: true }, registrationMail: { origin: 'https://academy.example.invalid', send: async (m) => { mails.push(m); } } });
let browser;
try {
  const api = await srv.client().as('admin');
  await api.req('PUT', '/api/pos/connections/1', { base_url: `http://127.0.0.1:${pos.address().port}`, key: `fha_${'k'.repeat(43)}`, enabled: true }); await api.req('PUT', `/api/branches/${HALLE}/pos-store`, { pos_store_id: 11 });
  srv.db.prepare("UPDATE users SET pos_company_id = 1, pos_staff_ref = ? WHERE username = 'demo.mitarbeiter.halle'").run(REF('A'));
  const app = srv.client(); await app.post('/api/registration', { name: 'Ada B.', email: 'ada@example.invalid', lang: 'de' }); await app.post('/api/registration/verify', { token: mails[0].body.match(/verify-registration\/([\w-]+)/)[1] });
  await srv.posAuto();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [], as = async (persona) => { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); await page.goto(srv.base); await page.locator(`[data-persona=${persona}]`).click(); await page.locator('header.top').waitFor(); return page; };
  const breit = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  mkdirSync('docs/screenshots', { recursive: true });

  const admin = await as('admin'); await admin.goto(srv.base + '/#/manage/users');
  const card = admin.locator('.pos-card').first(); await card.getByText('1 neue Mitarbeiter im POS warten auf Zuordnung').waitFor(); assert.ok(await card.locator('[name=auto_sync]').isChecked());
  await card.getByTestId('pos-daily-load').click(); const pick = card.locator('form[data-submit=pos-daily-save]'); await pick.waitFor();
  for (const n of ['Pommes (fiktiv)', 'Frittieröl (fiktiv)']) await pick.locator('label.check', { hasText: n }).click(); assert.equal(await pick.locator('[name=meat502]').count(), 0, 'ml ist kein Fleisch'); await pick.locator('[name=meat501]').selectOption({ index: 1 }); assert.ok(await breit(admin) <= 0); await pick.locator('button').click(); await admin.locator('.flash.ok', { hasText: '2 Artikel aus der Kasse' }).waitFor();

  const emp = await as('employee_halle'); await emp.goto(srv.base + '/#/daily/early');
  const form = emp.locator('form[data-submit=daily]'); await emp.getByText('Artikel aus der Kasse – bitte').waitFor(); assert.equal(await form.locator('.daily-row').count(), 2);
  // Vergessener Artikel: Meldung in der Sprache der Person, die übrigen Eingaben bleiben stehen
  await form.evaluate((f) => { const b = document.createElement('button'); b.type = 'button'; b.id = 'gesperrt'; b.disabled = true; f.append(b); }); // steht für einen fachlich gesperrten Knopf
  await form.locator('[name=c501]').fill('4200'); await form.locator('button[value=submit]').click(); await emp.locator('.flash.error', { hasText: 'Noch nicht eingetragen: Frittieröl' }).waitFor(); assert.equal(await form.locator('[name=c501]').inputValue(), '4200');
  await form.locator('button[value=submit]:enabled').waitFor(); assert.ok(await form.locator('#gesperrt').isDisabled(), 'gesperrter Knopf bleibt gesperrt'); await form.evaluate(() => document.getElementById('gesperrt').remove());
  await form.locator('[name=c502]').fill('0'); assert.ok(await breit(emp) <= 0);
  await emp.screenshot({ path: 'docs/screenshots/99-tagesinventur-kasse-mobile.png', fullPage: true });
  await form.locator('button[value=submit]').click(); await emp.locator('.flash', { hasText: 'An die Kasse gesendet.' }).waitFor();
  assert.deepEqual(counts[0].lines, [{ itemId: 501, quantity: 4200, stockVersion: 2 }, { itemId: 502, quantity: 0, stockVersion: 2 }]);

  await admin.goto(srv.base + '/#/manage/daily'); await admin.getByText('an die Kasse übergeben – übernommen wird dort').waitFor(); assert.ok(await breit(admin) <= 0);
  await admin.locator('form[data-submit=daily-reopen] button').click(); await admin.getByText('Zählung ist wieder offen').waitFor(); await emp.goto(srv.base + '/#/daily/late'); await emp.goto(srv.base + '/#/daily/early'); await emp.waitForFunction(() => { const i = document.querySelector('form[data-submit=daily] [name=c501]'); return i && !i.disabled && i.value === '4200'; }); // die Spätschicht hat dasselbe Feld, dort leer
  await admin.goto(srv.base + '/#/manage/lager'); await admin.getByText('Bestand aus der Kasse').waitFor(); assert.ok(await breit(admin) <= 0);
  await admin.goto(srv.base + '/#/manage/staff'); const step = admin.locator('form[data-submit=registration-pos]'); await step.locator('[name=branch]').selectOption(String(HALLE)); await step.locator('button').click();
  const ok = admin.locator('form[data-submit=registration-approve]'); await ok.locator('[name=staff_ref]').selectOption({ label: 'Ada Beispiel' }); assert.ok(await breit(admin) <= 0); await admin.screenshot({ path: 'docs/screenshots/100-konto-beantragt-mobile.png' });
  await ok.locator('button').click(); await admin.getByText('Aktivierungslink an Versand übergeben.').waitFor(); assert.equal(srv.db.prepare('SELECT username FROM users WHERE pos_staff_ref = ?').get(REF('B')).username, 'ada.beispiel');
  assert.deepEqual(errors, []);
  console.log('✅ Kasse: Tagesinventur mit Kassenartikeln, Vorschlag ans POS, Konto beantragt und zugeordnet');
} finally { if (browser) await browser.close(); await srv.close(); await new Promise((r) => pos.close(r)); }
