// Browser smoke test for self-service applications, with only fictitious emails.
// Run on CI with the same Playwright and Chrome configuration as e2e/run.mjs.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { startServer } from '../test/helpers.js';

const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const inbox = [];
const srv = await startServer({ registrationMail: {
  origin: 'https://academy.example.invalid',
  send: async (mail) => inbox.push(mail),
} });
let browser;
const errors = [];
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const employee = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  employee.on('pageerror', (e) => errors.push(e.message));
  await employee.goto(srv.base);
  await employee.getByText('Personal – selbst registrieren', { exact: true }).click();
  await employee.locator('input[name=name]').fill('Browser Test');
  await employee.locator('input[name=email]').fill('browser@example.invalid');
  await employee.locator('form[data-submit=self-registration] button').click();
  await employee.getByText('Anfrage angenommen.', { exact: false }).waitFor();
  const token = inbox[0].body.match(/#\/verify-registration\/([A-Za-z0-9_-]+)/)[1];
  await employee.goto(srv.base + '/#/verify-registration/' + token);
  await employee.locator('form[data-submit=verify-registration] button').click();
  await employee.getByText('E-Mail bestätigt. Bitte auf', { exact: false }).waitFor();
  const admin = await browser.newPage({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  admin.on('pageerror', (e) => errors.push(e.message));
  await admin.goto(srv.base);
  await admin.locator('[data-persona=admin]').click();
  await admin.locator('header.top').waitFor();
  await admin.goto(srv.base + '/#/manage/staff');
  const step = admin.locator('form[data-submit=registration-pos]');
  await step.locator('[name=branch]').selectOption('2'); await step.locator('button').click();
  const app = admin.locator('form[data-submit=registration-approve]');
  await app.locator('[name=employee_no]').fill('0217');
  await app.locator('[name=branch]').selectOption('2');
  await app.locator('button').click();
  await admin.getByText('Aktivierungslink an Versand übergeben.', { exact: false }).waitFor();
  const code = inbox[1].body.match(/#\/activate\/([A-Z2-9-]+)/)[1];
  await employee.goto(srv.base + '/#/activate/' + code);
  const redeem = employee.locator('form[data-submit=redeem]');
  await redeem.locator('[name=password]').fill('definitely-new-password');
  await redeem.locator('[name=password2]').fill('definitely-new-password');
  await redeem.locator('button').click();
  await employee.waitForURL(/#\/welcome/);
  const me = await employee.evaluate(async () => await (await fetch('/api/me')).json());
  assert.equal(me.username, '0217');
  assert.deepEqual(me.branches.map(b => b.id), [2]);
  assert.deepEqual(errors, []);
  console.log('✅ Personal: mobile Selbstregistrierung, Verifikation, Admin-Freigabe, mobile Aktivierung und Leuna-Zuordnung');
} finally {
  if (browser) await browser.close();
  await srv.close();
}
