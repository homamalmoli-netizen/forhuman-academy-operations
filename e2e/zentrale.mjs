// Browser-E2E (Handy 390×844): Betreiber koppelt eine Gesellschaft mit der ForHuman Zentrale; Schichtleitung nutzt die KI-Vorprüfung und gibt frei.
// Zentrale und KI sind nachgebaut, Schlüssel nur für diesen Lauf, nur fiktive Daten.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { startServer, HALLE } from '../test/helpers.js';
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const keys = generateKeyPairSync('ed25519'), ID = 'inst-academy-e2e', b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
let calls = 0;
const ki = createServer((req, res) => { req.resume(); req.on('end', () => { calls++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ content: [{ type: 'text', text: '{"result":"possible_dirt"}' }] })); }); });
await new Promise((r) => ki.listen(0, '127.0.0.1', r));
const srv = await startServer({ control: { secret: 'e2e-geheimnis-nur-fuer-automatische-tests-0123456789', env: { CONTROL_INSTALLATION_ID: ID, CONTROL_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), AI_GATEWAY_URL: `http://127.0.0.1:${ki.address().port}/ai/v1` } } });
const redeem = async (code) => {
  const iat = Math.floor(Date.now() / 1000), part = `${b64({ alg: 'EdDSA' })}.${b64({ iss: 'forhuman-control-center', aud: ID, scope: 'pairing', org: randomUUID(), company: randomUUID(), iat, exp: iat + 60, jti: randomUUID() })}`;
  return (await fetch(`${srv.base}/api/control/v1/pairing`, { method: 'POST', headers: { authorization: `Bearer ${part}.${sign(null, Buffer.from(part), keys.privateKey).toString('base64url')}`, 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).status;
};
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const errors = [], as = async (persona) => { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }), page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); await page.goto(srv.base); await page.locator(`[data-persona=${persona}]`).click(); await page.locator('header.top').waitFor(); return page; };
  const breit = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  mkdirSync('docs/screenshots', { recursive: true });

  const page = await as('admin'); await page.goto(srv.base + '/#/manage/users');
  const card = page.locator('.control-card').first(), shown = page.getByTestId('control-code');
  await card.getByText('nicht gekoppelt').waitFor();
  await card.getByTestId('control-code-create').click(); await shown.waitFor(); const alt = await shown.innerText();
  assert.match(alt, /^([A-Z2-9]{4}-){2}[A-Z2-9]{4}$/); assert.ok(await breit(page) <= 0, 'kein seitliches Scrollen');
  await card.scrollIntoViewIfNeeded(); await page.screenshot({ path: 'docs/screenshots/97-zentrale-code-mobile.png' });
  await card.getByTestId('control-code-create').click(); await page.waitForFunction((x) => document.querySelector('[data-testid=control-code]')?.innerText !== x, alt); const neu = await shown.innerText();
  assert.equal(await redeem(alt), 404, 'ersetzter Code gilt nicht'); assert.equal(await redeem(neu), 201);
  await page.locator('form[data-submit=control-refresh] button').click(); await card.getByText('Gekoppelt seit').waitFor(); assert.equal(await shown.count(), 0, 'benutzter Code verschwindet');
  assert.ok(!(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]))).includes(neu), 'Code nirgends gespeichert');

  const admin = await srv.client().as('admin'), emp = await srv.client().as('employee_halle');
  await admin.req('PUT', '/api/photo-controls/config', { branch: HALLE, enabled: true, views: 2 });
  const point = (await admin.post('/api/pest/points', { branch: HALLE, code: 'E2E-1', location: 'Spüle', kind: 'monitor' })).data.id, run = (await emp.post(`/api/photo-controls/point/${point}`)).data.id;
  const png = await page.evaluate(async (seed) => { const out = []; for (let n = 0; n < 2; n++) { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d', { alpha: false }); for (let i = 0; i < 640; i += 8) for (let j = 0; j < 480; j += 8) { x.fillStyle = `hsl(${(i * 7 + j * 13 + n * 40 + seed) % 360} 50% ${35 + ((i + j) % 40)}%)`; x.fillRect(i, j, 8, 8); } out.push(c.toDataURL('image/png').split(',')[1]); } return out; }, 5);
  for (let i = 0; i < 2; i++) assert.equal((await emp.req('POST', `/api/photo-controls/${run}/capture?slot=${i}&privacy=1`, undefined, { raw: { data: Buffer.from(png[i], 'base64'), type: 'image/png' } })).status, 200);
  assert.equal((await emp.post(`/api/photo-controls/${run}/submit`, { result: 'clear' })).status, 200);

  const lead = await as('shift_lead_halle'); await lead.goto(srv.base + `/#/photocontrols/${run}`);
  const ai = lead.locator('form[data-submit=pc-ai]'); await ai.first().waitFor(); assert.equal(await ai.count(), 2); assert.equal(calls, 0, 'nichts läuft von selbst');
  await ai.first().locator('input[name=no_people]').check(); await ai.first().locator('button').click();
  await lead.getByText('Mögliche sichtbare Verschmutzung').waitFor(); assert.equal(await ai.count(), 1, 'ausgewertetes Foto wird nicht noch einmal angeboten'); assert.equal(calls, 1);
  assert.ok(await lead.getByText('Mögliche sichtbare Verschmutzung').evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right), 'KI-Hinweis ganz lesbar');
  assert.ok(await breit(lead) <= 0); await lead.screenshot({ path: 'docs/screenshots/98-ki-vorpruefung-mobile.png', fullPage: true });
  const review = lead.locator('form[data-submit=pc-review]'); await review.locator('input[name=no_people]').check(); await review.locator('button[value=approved]').click();
  await lead.locator('.flash').filter({ hasText: /begründen/ }).waitFor(); // Verdacht: nur mit Begründung
  await review.locator('textarea[name=note]').fill('Vor Ort geprüft: Schatten'); await review.locator('input[name=no_people]').check(); await review.locator('button[value=approved]').click();
  await lead.getByText('Fotos freigegeben').first().waitFor();

  await page.goto(srv.base + '/#/manage/users'); await page.reload(); await card.locator('summary', { hasText: 'Kopplung lösen' }).click(); await card.getByTestId('control-uncouple').click(); await card.getByText('nicht gekoppelt').waitFor();
  assert.deepEqual(errors, []);
  console.log('✅ ForHuman Zentrale: koppeln, KI-Vorprüfung durch die Schichtleitung, Freigabe nur mit Begründung, lösen');
} finally { if (browser) await browser.close(); await srv.close(); await new Promise((r) => ki.close(r)); }
