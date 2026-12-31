// Schichtübergabe am Handy (390×844): übergeben, Selbstbestätigung gesperrt, zweite Schichtleitung bestätigt, Verlauf, DE/AR/EN/TR
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startServer, HALLE } from '../test/helpers.js';
import { createSession } from '../server/auth.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const OUT = process.env.SCREENSHOT_DIR || 'docs/screenshots';
mkdirSync(OUT, { recursive: true });
const srv = await startServer();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = async () => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    return page;
  };
  const shot = (page, name) => page.screenshot({ path: `${OUT}/uebergabe-${name}.png`, fullPage: true });
  const fits = async (page, name) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name + ': nichts ragt über den Rand');

  const emp = await srv.client().as('employee_halle');
  await emp.post('/api/problems', { branch: HALLE, description: 'Kühlung brummt laut (fiktiv)', category: 'cooling', priority: 'critical' });

  // Zweite Schichtleitung der Filiale – bekommt später die Meldung und bestätigt
  const id = Number(srv.db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('lead.zwei', 'Zweite Schichtleitung (fiktiv)', 'x')").run().lastInsertRowid);
  srv.db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?, ?, 'shift_lead')").run(id, HALLE);
  const a = await phone();
  await a.goto(srv.base); await a.locator('[data-persona=shift_lead_halle]').click(); await a.locator('header.top').waitFor();
  await a.goto(srv.base + '/#/more'); await a.locator('a.big-btn[href="#/handover"]').click();
  await a.locator('.ho-sec').first().waitFor();
  assert.equal(await a.locator('.ho-sec').count(), 4);
  assert.ok(await a.locator('[data-sec=tasks] li').count() > 0, 'offene Aufgaben stehen automatisch da');
  // Schichtleitung: nur Art und Schwere der Störung, kein Text
  await a.locator('[data-sec=problems] li', { hasText: 'Kühlung zu warm' }).getByText('Details bei der Leitung').waitFor();
  assert.equal(await a.getByText('Kühlung brummt laut').count(), 0);
  await a.getByText('Bitte keine Namen und keine Gesundheitsangaben schreiben.').waitFor();
  await fits(a, 'Übergabe'); await shot(a, '1-stand-de');

  // Ohne Notiz geht es nicht; Notiz bleibt stehen, wenn sich der Stand inzwischen geändert hat
  let asked = 0; a.on('dialog', (d) => { asked++; d.accept(); });
  const give = a.locator('form[data-submit=handover-give]');
  await give.locator('button').click(); assert.equal(asked, 0, 'Pflichtnotiz fehlt');
  await emp.post('/api/problems', { branch: HALLE, description: 'Licht im Lager defekt (fiktiv)', category: 'equipment' });
  await give.locator('textarea').fill('Kühlung beobachten, Techniker kommt morgen (fiktiv)'); await give.locator('button').click();
  await a.locator('.flash.error').waitFor(); await a.locator('[data-sec=problems] li', { hasText: 'Gerät defekt' }).waitFor();
  assert.equal(await give.locator('textarea').inputValue(), 'Kühlung beobachten, Techniker kommt morgen (fiktiv)');
  await give.locator('button').click();
  await a.waitForURL(/#\/handover\/\d+$/); await a.locator('.flash.ok').waitFor();
  await a.getByText('Das ist deine eigene Übergabe').waitFor();
  assert.equal(await a.locator('form[data-submit=handover-accept]').count(), 0, 'keine Selbstbestätigung');
  await fits(a, 'Übergeben'); await shot(a, '2-uebergeben-de');
  const link = new URL(a.url()).hash;

  // Zweite Schichtleitung, eigenes Konto
  const b = await phone();
  await b.context().addCookies([{ name: 'fh_session', value: createSession(srv.db, id), url: srv.base }]);
  await b.goto(srv.base + '/#/handover');
  assert.ok((await (await b.request.get(`${srv.base}/api/controls/mine?branch=${HALLE}`)).json()).reminders.some((r) => r.message.includes('bitte bestätigen')), 'Meldung kommt an');
  await b.locator('.banner-card a.ctl-row').click();
  await b.getByText('Techniker kommt morgen').waitFor();
  await fits(b, 'Bestätigen'); await shot(b, '3-bestaetigen-de');
  for (const [l, title, dir] of [['en', 'Read and taken over', 'ltr'], ['tr', 'Okudum ve devraldım', 'ltr'], ['ar', 'قرأت واستلمت', 'rtl']]) {
    await b.locator('select[data-change=lang]').selectOption(l);
    await b.getByText(title).waitFor(); assert.equal(await b.evaluate(() => document.documentElement.dir), dir);
    await fits(b, l); await shot(b, `4-bestaetigen-${l}`);
  }
  await b.locator('select[data-change=lang]').selectOption('de'); await b.getByText('Gelesen und übernommen').waitFor();
  await b.locator('form[data-submit=handover-accept] textarea').fill('Gelesen (fiktiv)');
  await b.locator('form[data-submit=handover-accept] button').click();
  await b.locator('.flash.ok').waitFor();
  assert.equal(await b.locator('form[data-submit=handover-accept]').count(), 0, 'danach nichts mehr änderbar');
  await shot(b, '5-bestaetigt-de');

  // Beide sehen den Verlauf; die Schicht lässt sich nicht noch einmal übergeben
  await a.goto(srv.base + '/#/handover'); await a.locator(`main a.ctl-row[href="${link}"]`).first().waitFor();
  assert.equal(await a.locator('form[data-submit=handover-give]').count(), 0);
  await a.getByText('Verlauf dieser Filiale').waitFor(); await a.getByText('Zweite Schichtleitung (fiktiv)').first().waitFor();
  await fits(a, 'Verlauf'); await shot(a, '6-verlauf-de');

  // Betreiber: sieht den Störungstext, schwärzt eine Notiz, Frist ist leer und lässt sich einstellen
  const d = await phone(); d.on('dialog', (x) => x.accept());
  await d.goto(srv.base); await d.locator('[data-persona=admin]').click(); await d.locator('header.top').waitFor();
  await d.goto(srv.base + '/' + link); await d.getByText('Kühlung brummt laut (fiktiv)').waitFor();
  await d.locator('[data-action=ho-redact][data-field=note]').click(); await d.locator('main p.note', { hasText: 'Notiz vom Betreiber geschwärzt' }).waitFor();
  assert.equal(await d.getByText('Techniker kommt morgen').count(), 0); await fits(d, 'Betreiber'); await shot(d, '7-geschwaerzt-de');
  await d.goto(srv.base + '/#/handover'); const keep = d.locator('form[data-submit=handover-keep]'); await keep.waitFor();
  assert.equal(await keep.locator('input').inputValue(), '', 'Standard: keine Frist');
  await keep.locator('input').fill('365'); await keep.locator('button').click(); await d.locator('.flash.ok').waitFor(); assert.equal(await keep.locator('input').inputValue(), '365');
  await fits(d, 'Frist'); await shot(d, '8-frist-betreiber-de');

  // Mitarbeiter ohne Leitungsrolle: kein Menüpunkt
  const c = await phone();
  await c.goto(srv.base); await c.locator('[data-persona=employee_halle]').click(); await c.locator('header.top').waitFor();
  await c.goto(srv.base + '/#/more'); await c.locator('.more-grid').waitFor();
  assert.equal(await c.locator('a[href="#/handover"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log('✅ Schichtübergabe am Handy: übergeben, keine Selbstbestätigung, zweite Schichtleitung bestätigt, Verlauf, DE/EN/TR/AR');
} finally { if (browser) await browser.close(); await srv.close(); }
