// Browser-E2E (Handy 390×844): gleichnamige Filialen zweier Gesellschaften sind beim Vergeben von Rollen und Codes unterscheidbar. Nur fiktive Daten.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startServer } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const srv = await startServer(); let browser;
try {
  const admin = await srv.client().as('admin');
  const firma = (await admin.post('/api/companies', { name: 'Zweite GmbH (fiktiv)', kind: 'franchise' })).data, cid = firma.id ?? srv.db.prepare("SELECT id FROM companies WHERE name = 'Zweite GmbH (fiktiv)'").get().id;
  const eins = srv.db.prepare('SELECT name FROM companies WHERE id = 1').get().name;
  const b1 = (await admin.post('/api/admin/branches', { code: 'innen-eins', name: 'Innenstadt', company_id: 1 })).data.id, b2 = (await admin.post('/api/admin/branches', { code: 'innen-zwei', name: 'Innenstadt', company_id: cid })).data.id;
  const konto = async (n) => (await admin.post('/api/admin/users', { username: n, display_name: 'Alex Gleich (fiktiv)', password: 'start-passwort-1', memberships: [] })).data.id, u1 = await konto('alex.eins'), u2 = await konto('alex.zwei');
  const rollen = (id) => srv.db.prepare('SELECT branch_id, role FROM memberships WHERE user_id = ?').all(id).map((m) => [m.branch_id, m.role]);

  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(), errors = [], fragen = []; let ja = true;
  page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => { fragen.push(d.message()); return ja ? d.accept() : d.dismiss(); });
  await page.goto(srv.base); await page.click('[data-persona=admin]'); await page.locator('a.tab[href="#/manage"]').waitFor(); await page.goto(srv.base + '/#/manage/users');

  const form = page.locator(`form[data-submit=user-role][data-id="${u2}"]`), wahl = form.locator('select[name=branch_id]'); await form.waitFor();
  assert.equal(await wahl.inputValue(), '', 'keine Filiale vorausgewählt');
  // Jede Filialauswahl auf der Seite: eindeutige Beschriftung mit Gesellschaft und Kürzel, nichts vorausgewählt
  for (const sel of await page.locator('select[name=branch_id]').all()) {
    const t = (await sel.locator('option').allTextContents()).map((x) => x.trim()); assert.equal(new Set(t).size, t.length, `doppelte Beschriftung: ${t}`); assert.equal(await sel.inputValue(), '');
    assert.ok(t.some((x) => x.includes('Innenstadt') && x.includes(eins) && x.includes('innen-eins'))); assert.ok(t.some((x) => x.includes('Innenstadt') && x.includes('Zweite GmbH (fiktiv)') && x.includes('innen-zwei')));
  }
  await form.locator('button').click(); assert.equal(await wahl.evaluate((e) => e.validity.valueMissing), true); assert.deepEqual([rollen(u2), fragen], [[], []], 'ohne Auswahl wird nichts gespeichert');
  // Abbrechen speichert nichts, die Rückfrage nennt Person, Filiale und Gesellschaft
  ja = false; await wahl.selectOption(String(b2)); await form.locator('button').click(); await page.waitForTimeout(300); assert.deepEqual(rollen(u2), []);
  for (const x of ['alex.zwei', 'Innenstadt', 'Zweite GmbH (fiktiv)', 'innen-zwei', 'Mitarbeiter']) assert.ok(fragen[0].includes(x), `Rückfrage nennt ${x}: ${fragen[0]}`);
  // Am Handy schneidet das Feld lange Namen ab: darunter steht die Auswahl vollständig
  const ziel = form.locator('[data-target]'); assert.equal(await ziel.innerText(), 'Innenstadt · Zweite GmbH (fiktiv) (innen-zwei)'); assert.ok(await ziel.evaluate((e) => e.scrollWidth <= e.clientWidth || getComputedStyle(e).display === 'inline'));
  await form.scrollIntoViewIfNeeded(); mkdirSync('docs/screenshots', { recursive: true }); await page.screenshot({ path: 'docs/screenshots/99-rolle-vergeben-mobile.png' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'kein seitliches Scrollen');
  ja = true; await form.locator('button').click(); const ok = page.locator('.flash').filter({ hasText: 'alex.zwei' }); await ok.waitFor(); assert.match(await ok.innerText(), /Innenstadt.*Zweite GmbH \(fiktiv\).*innen-zwei/s);
  assert.deepEqual([rollen(u2), rollen(u1)], [[[b2, 'employee']], []]);
  // Liste und neuer Code: richtiges Konto trotz gleichem Anzeigenamen
  const zeile = page.locator('table.tbl tr', { hasText: 'alex.zwei' }); assert.match(await zeile.innerText(), /Innenstadt.*Zweite GmbH \(fiktiv\)/s);
  await zeile.locator('[data-action=staff-reset]').click(); const karte = page.locator('.invite-card'); await karte.waitFor(); assert.ok(fragen.at(-1).includes('alex.zwei')); assert.ok((await karte.innerText()).includes('alex.zwei'));
  const code = (await karte.locator('.invite-code').innerText()).trim(), neu = await srv.client().post('/api/invite/redeem', { code, password: 'fiktives-passwort-2' }); assert.deepEqual([neu.status, neu.data.username], [200, 'alex.zwei']);
  // Neuer Benutzer: gleiche bewusste Auswahl
  const nf = page.locator('form[data-submit=user-new]'); await nf.locator('[name=display_name]').fill('Neu (fiktiv)'); await nf.locator('[name=username]').fill('neu.person'); await nf.locator('[name=password]').fill('start-passwort-1');
  await nf.locator('button.primary').click(); assert.equal(srv.db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'neu.person'").get().n, 0);
  await nf.locator('select[name=branch_id]').selectOption(String(b1)); await nf.locator('button.primary').click(); await page.locator('.flash').filter({ hasText: 'innen-eins' }).waitFor();
  assert.deepEqual(rollen(srv.db.prepare("SELECT id FROM users WHERE username = 'neu.person'").get().id), [[b1, 'employee']]);
  // Filialumschalter oben: gleichnamige Filialen unterscheidbar
  const oben = (await page.locator('select[data-change=branch] option').allTextContents()).map((x) => x.trim()); assert.equal(new Set(oben).size, oben.length, `Umschalter: ${oben}`);
  assert.deepEqual(errors, []);
  console.log('✅ Benutzer & Filialen: gleichnamige Filialen unterscheidbar, bewusste Auswahl, Rückfrage, Code für das richtige Konto');
} finally { if (browser) await browser.close(); await srv.close(); }
