// End-to-End-Test im echten Browser (Chrome, Handy-Ansicht 390×844) mit Screenshots.
// Startet eine Demo-Instanz und eine Produktions-Instanz (temporäre Datenbank) und prüft die Abläufe über die Oberfläche.
// Aufruf: npm run e2e   (benötigt Playwright + Chrome; Pfad über PLAYWRIGHT_MODULE / CHROME_PATH änderbar)
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(process.env.PLAYWRIGHT_MODULE || '/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const shots = join(root, 'docs', 'screenshots');
mkdirSync(shots, { recursive: true });

function start(env, port) {
  const p = spawn(process.execPath, ['--no-warnings', join(root, 'server/index.js')], { env: { ...process.env, ...env, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  return new Promise((res) => p.stdout.on('data', (d) => { if (String(d).includes('Port')) res(p); }));
}

// Kleines echtes JPEG als "Kamerafoto" (1×1 Pixel)
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const tmp = mkdtempSync(join(tmpdir(), 'fh-e2e-'));
const photoPath = join(tmp, 'foto.jpg');
writeFileSync(photoPath, JPEG);

const results = [];
const pages = [];
async function step(name, fn) {
  try { await fn(); results.push(['✅', name]); console.log('✅', name); }
  catch (e) {
    results.push(['❌', name, e.message.split('\n')[0]]); console.log('❌', name, '\n   ', e.message.split('\n').slice(0, 4).join('\n    '));
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: join(tmp, `fail-${results.length}-${i}.png`) }).catch(() => {});
  }
}

const demo = await start({ DEMO_MODE: '1' }, 3931);
const prod = await start({ DATABASE_FILE: join(tmp, 'prod.db'), UPLOAD_DIR: join(tmp, 'uploads') }, 3932);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const D = 'http://127.0.0.1:3931';

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, locale: 'de-DE' });
  const page = await ctx.newPage();
  page.errors = [];
  pages.push(page);
  page.on('pageerror', (e) => page.errors.push(String(e)));
  return page;
}
const nav = (page, hash) => page.evaluate((h) => { location.hash = h; }, hash);
const shot = (page, name) => page.screenshot({ path: join(shots, name + '.png'), fullPage: false });
// Erledigt drücken; vorher alle Pflichtschritte der Checkliste abhaken (falls die Aufgabe eine freigegebene Anleitung hat)
const done = async (page) => {
  await page.locator('.done-btn').first().waitFor();
  await page.waitForTimeout(100); // Karte vollständig gezeichnet
  const boxes = page.locator('.checklist input[type=checkbox]');
  for (let i = 0, n = await boxes.count(); i < n; i++) if (!(await boxes.nth(i).isChecked())) await boxes.nth(i).check({ force: true }); // Meldung oben kann den ersten Haken überdecken
  await page.click('.done-btn');
};
const shotFull = (page, name) => page.screenshot({ path: join(shots, name + '.png'), fullPage: true });

// Leitung: Bereich über das gruppierte Menü öffnen (klappt es bei Bedarf auf)
async function mgo(page, key) {
  const menu = page.locator('details.mgr-menu');
  await menu.waitFor();
  if (!(await menu.evaluate((d) => d.open))) await menu.locator('summary').click();
  const link = menu.locator(`a[href="#/manage/${key}"]`);
  await link.evaluate((el) => el.scrollIntoView({ block: 'center' })); // nicht unter der festen Leiste unten
  await link.click();
}

try {
  const p = await newPage();

  await step('Startseite: Sprache wählen und Demo ohne Login', async () => {
    await p.goto(D + '/');
    await p.getByText('Demo ausprobieren als').waitFor();
    await shot(p, '01-start');
  });

  await step('Öffnung: eine Aufgabe pro Bildschirm, Erledigt', async () => {
    await p.click('[data-persona=employee_halle]');
    await p.locator('.task-title', { hasText: 'Licht einschalten' }).waitFor();
    assert.equal(await p.locator('.task-card').count(), 1);
    await shot(p, '02-mitarbeiter-naechste-aufgabe');
    await done(p);
    await p.locator('.task-title', { hasText: 'Rundgang' }).waitFor();
  });

  await step('Pflichtfoto: ohne Foto abgelehnt, mit Foto gespeichert', async () => {
    await done(p);
    await p.locator('.flash.error', { hasText: 'Foto ist Pflicht' }).waitFor();
    await p.setInputFiles('input[data-change=photo]', photoPath);
    await p.locator('.photo-field.ready').waitFor();
    await shot(p, '03-pflichtfoto-bereit');
    await done(p);
    await p.locator('.task-title', { hasText: 'Hände waschen' }).waitFor();
  });

  await step('Hilfe/Anleitung öffnen (feste, freigegebene Anleitung statt Chatbot, DE + AR)', async () => {
    await p.click('a.act[href^="#/taskhelp/"]');
    await p.locator('.help-col[lang=de] h3', { hasText: 'Hände waschen' }).waitFor();
    await p.locator('.help-col[lang=ar] h3').waitFor();
    await shot(p, '04-anleitung');
    await p.goBack();
    await done(p);
  });

  await step('Messwert Kühlschrank mit Foto', async () => {
    await p.locator('.task-title', { hasText: 'Kühlschrank' }).waitFor();
    await p.fill('#value', '4');
    await p.setInputFiles('input[data-change=photo]', photoPath);
    await p.locator('.photo-field.ready').waitFor();
    await shot(p, '05-messwert-temperatur');
    await done(p);
    await p.locator('.task-title', { hasText: 'Tiefkühler' }).waitFor();
  });

  await step('Problem melden mit Foto', async () => {
    await p.click('a.act.warn');
    await p.fill('textarea[name=description]', 'Tiefkühler-Tür schließt nicht richtig');
    await p.setInputFiles('input[data-change=photo]', photoPath);
    await p.locator('.photo-field.ready').waitFor();
    await shot(p, '06-problem-melden');
    await p.click('form[data-submit=problem] button.primary');
    await p.locator('.flash.ok', { hasText: 'Problem gemeldet' }).waitFor();
  });

  await step('Sprachwechsel Arabisch: RTL und übersetzte Aufgabe', async () => {
    await p.selectOption('select[data-change=lang]', 'ar');
    await p.waitForFunction(() => document.documentElement.dir === 'rtl');
    // auf die neu gerenderte, übersetzte Karte warten (nicht den alten deutschen Stand lesen)
    await p.waitForFunction(() => /[\u0600-\u06FF]/.test(document.querySelector('.task-title')?.textContent || ''), null, { timeout: 15000 });
    await shot(p, '07-arabisch-rtl');
    await p.selectOption('select[data-change=lang]', 'tr');
    await p.waitForFunction(() => document.documentElement.dir === 'ltr');
    await shot(p, '08-tuerkisch');
    await p.selectOption('select[data-change=lang]', 'de');
    await p.waitForFunction(() => document.documentElement.lang === 'de' && !/[\u0600-\u06FF]/.test(document.querySelector('main')?.textContent || ''), null, { timeout: 15000 });
  });

  await step('Fritteuse gesperrt ohne Qualifikation', async () => {
    await p.locator('text=Brauchen Schulung/Freigabe').waitFor();
    await p.locator('li', { hasText: 'Fritteuse bereit machen' }).waitFor();
  });

  await step('Academy: Sprache wählen, Schritte, Prüfung gesperrt, Bildfrage, Ergebnis', async () => {
    await nav(p, '#/learn');
    await p.locator('a.course', { hasText: 'Hochdruckfritteuse' }).click();
    await p.locator('button:has-text("Prüfung erst nach allen Schritten")').waitFor();
    await shot(p, '09-academy-lernschritt');
    for (let i = 0; i < 4; i++) { await p.click('button[data-action=learn-step]'); await p.waitForTimeout(150); }
    await p.click('a:has-text("Prüfung starten")');
    await p.locator('.q-image').first().waitFor();
    await p.check('input[name=q0][value="0"]'); await p.check('input[name=q1][value="0"]'); await p.check('input[name=q2][value="1"]');
    await shotFull(p, '10-pruefung-bildfrage');
    await p.click('form[data-submit=exam] button.primary');
    await p.locator('.exam-result.fail').waitFor();
    await shot(p, '11-pruefung-nicht-bestanden');
    await p.click('a:has-text("Wiederholen")');
    await p.click('a:has-text("Prüfung starten")');
    await p.check('input[name=q0][value="1"]'); await p.check('input[name=q1][value="2"]'); await p.check('input[name=q2][value="0"]');
    await p.click('form[data-submit=exam] button.primary');
    await p.locator('.exam-result.ok').waitFor();
    await p.locator('text=Praktische Freigabe fehlt').waitFor();
    await shot(p, '12-pruefung-bestanden-praxis-fehlt');
  });

  await step('Wareneingang: bekannter GTIN mit Charge/MHD, Annahme mit Foto bucht Bestand', async () => {
    await nav(p, '#/goods');
    await p.fill('input[name=code]', '(01)02000000000015(10)CH-77(17)270115');
    await p.click('form[data-submit=scan] button.primary');
    await p.locator('.match', { hasText: 'Hähnchenschenkel' }).waitFor();
    assert.equal(await p.inputValue('input[name=batch]'), 'CH-77');
    assert.equal(await p.inputValue('input[name=best_before]'), '2027-01-15');
    await p.fill('input[name=quantity]', '12');
    await p.fill('input[name=temperature]', '3');
    await p.setInputFiles('input[data-change=photo]', photoPath);
    await p.locator('.photo-field.ready').waitFor();
    await shotFull(p, '13-wareneingang-scan');
    await p.click('button[value=accepted]');
    await p.locator('.flash.ok').waitFor();
    await p.locator('#stock td', { hasText: '37 kg' }).waitFor();
  });

  await step('Scanner: unbekannter Code und nicht vertrauenswürdiger Link', async () => {
    await p.fill('input[name=code]', '4006381333931');
    await p.click('form[data-submit=scan] button.primary');
    await p.locator('.scan-result', { hasText: 'Unbekannter Code' }).waitFor();
    await p.fill('input[name=code]', 'https://phish.example/metro');
    await p.click('form[data-submit=scan] button.primary');
    await p.locator('text=Link nicht vertrauenswürdig').waitFor();
    await shot(p, '14-unbekannter-link');
  });

  await step('Ölmanager: kein Grenzwert → keine Freigabe (nur Hinweis)', async () => {
    await nav(p, '#/oil');
    await p.locator('.fryer').first().waitFor();
    await shot(p, '15-oelmanager');
    // Ohne praktische Freigabe gesperrt
    const f0 = p.locator('form[data-submit=oil]').first();
    await f0.locator('input[name=tpm]').fill('15');
    await f0.locator('input[data-change=photo]').setInputFiles(photoPath);
    await f0.locator('.photo-field.ready').waitFor();
    await f0.locator('button[value=tpm]').click();
    await p.locator('.flash.error', { hasText: 'Freigabe' }).waitFor();
  });
  assert.deepEqual(p.errors, [], 'JavaScript-Fehler auf der Mitarbeiterseite: ' + p.errors.join('; '));

  // --- Trainer gibt praktisch frei ---
  const tr = await newPage();
  await step('Trainer: praktische Freigabe nach bestandener Prüfung', async () => {
    await tr.goto(D + '/');
    await tr.click('[data-persona=trainer]');
    await mgo(tr, 'training');
    await tr.locator('button[data-action=signoff]').first().waitFor();
    await shot(tr, '16-trainer-freigabe');
    await tr.click('button[data-action=signoff]');
    await tr.locator('.flash.ok', { hasText: 'Praktische Freigabe' }).waitFor();
  });

  // --- Filialleitung Halle ---
  const m = await newPage();
  await step('Leitung: Übersicht mit offenen Aufgaben, Problemen, Öl, Bestand', async () => {
    await m.goto(D + '/');
    await m.click('[data-persona=manager_halle]');
    await m.locator('.stats').first().waitFor();
    await shotFull(m, '17-leitung-uebersicht');
    assert.equal(await m.locator('select[data-change=branch]').count(), 0, 'Halle-Leitung sieht keine Filialauswahl');
  });

  await step('Leitung: Problem mit Foto ansehen und Nacharbeit anfordern', async () => {
    await mgo(m, 'problems');
    await m.locator('.problem img.evidence').first().waitFor();
    await m.fill('form[data-submit=problem-action] input[name=note]', 'Tür prüfen und neu schließen');
    await shot(m, '18-leitung-problem');
    await m.click('form[data-submit=problem-action] button[value=rework]');
    await m.locator('.flash.ok').waitFor();
  });

  await step('Mitarbeiter sieht Nacharbeit zuerst und erledigt sie', async () => {
    await p.click('a.tab[href="#/shift"]');
    await p.locator('.task-card.rework').waitFor();
    await shot(p, '19-nacharbeit');
    await p.fill('#value', '-19');
    await p.setInputFiles('input[data-change=photo]', photoPath);
    await p.locator('.photo-field.ready').waitFor();
    await done(p);
    await p.locator('.flash.ok').waitFor();
  });

  await step('Leitung: Schichtbericht mit Fotos und Freigabe', async () => {
    await mgo(m, 'report');
    await m.locator('img.mini').first().waitFor();
    await shotFull(m, '20-schichtbericht');
    await m.fill('form[data-submit=approve-shift] input[name=note]', 'Restliche Aufgaben übernimmt die nächste Schicht');
    await m.click('form[data-submit=approve-shift] button');
    await m.locator('.banner.ok', { hasText: 'Freigegeben' }).waitFor();
  });

  await step('Leitung: Vorlagen-Reihenfolge ändern', async () => {
    await mgo(m, 'templates');
    const firstRun = m.locator('h2:has-text("Betrieb") + ul li').nth(1);
    const title = await firstRun.locator('b').innerText();
    await firstRun.locator('button[data-dir=up]').click();
    await m.locator('h2:has-text("Betrieb") + ul li >> nth=0', { hasText: title }).waitFor();
    await shot(m, '21-vorlagen');
  });

  await step('Leitung sieht unbekannte Codes, nur die Zentrale ordnet zu; Nachbestellliste', async () => {
    await mgo(m, 'stock');
    await m.locator('h2', { hasText: 'Unbekannte Codes' }).waitFor();
    assert.equal(await m.locator('form[data-submit=assign-code]').count(), 0, 'Filialleitung darf nicht zuordnen');
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await mgo(ad, 'stock');
    await ad.selectOption('form[data-submit=assign-code] select', { index: 2 });
    await ad.click('form[data-submit=assign-code] button');
    await ad.locator('.flash.ok', { hasText: 'zugeordnet' }).waitFor();
    assert.deepEqual(ad.errors, []);
    await shotFull(m, '22-bestand-codes');
  });

  await step('Zugänge: Leitung legt Konto an, Einladungscode, Mitarbeiter setzt eigenes Passwort', async () => {
    await mgo(m, 'staff');
    await m.fill('form[data-submit=staff-new] input[name=display_name]', 'Neuer Mitarbeiter (fiktiv)');
    await m.fill('form[data-submit=staff-new] input[name=username]', 'neu.e2e');
    await m.click('form[data-submit=staff-new] button');
    const code = (await m.locator('.invite-code').innerText()).trim();
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    await shot(m, '48-zugang-einladungscode');
    const n = await newPage();
    await n.goto(D + '/');
    await n.locator('summary', { hasText: 'Einladungscode' }).click();
    await n.fill('form[data-submit=redeem] input[name=code]', code);
    await n.fill('form[data-submit=redeem] input[name=password]', 'mein-sicheres-pw-1');
    await n.fill('form[data-submit=redeem] input[name=password2]', 'mein-sicheres-pw-1');
    await n.click('form[data-submit=redeem] button');
    await n.locator('h1', { hasText: 'Gesundheitspass & Checkliste' }).waitFor(); // seit PR #47 heißt die Startseite neuer Mitarbeiter so
    await n.selectOption('form[data-submit=certificate] select[name=type]', 'ifsg43');
    await n.fill('form[data-submit=certificate] input[name=issued_on]', '2026-11-01');
    await n.setInputFiles('form[data-submit=certificate] input[data-change=photo]', photoPath);
    await n.locator('form[data-submit=certificate] .photo-field.ready').waitFor();
    await n.click('form[data-submit=certificate] button.primary');
    await n.locator('.flash.ok', { hasText: 'Nachweis gesendet' }).waitFor();
    await shotFull(n, '49-willkommen-nachweise');
  });

  await step('Nachweise: Leitung prüft und bestätigt §43-Belehrung', async () => {
    await mgo(m, 'certs');
    const f = m.locator('form[data-submit=cert-review]', { hasText: 'Neuer Mitarbeiter' });
    await f.waitFor();
    await shotFull(m, '50-nachweise-pruefen');
    await f.locator('button[value=approved]').click();
    await m.locator('.flash.ok').waitFor();
  });
  assert.deepEqual(m.errors, [], 'JavaScript-Fehler auf der Leitungsseite: ' + m.errors.join('; '));

  const l = await newPage();
  await step('Filialtrennung in der Oberfläche: Leitung Leuna sieht nur Leuna', async () => {
    await l.goto(D + '/');
    await l.click('[data-persona=manager_leuna]');
    await l.locator('h1', { hasText: 'Leuna' }).waitFor();
    assert.equal(await l.locator('h1', { hasText: 'Halle' }).count(), 0);
    await mgo(l, 'problems');
    await l.locator('text=Keine Einträge.').waitFor();
  });


  // --- Stationen, Positionsplan, Stationscheck, Timer ---
  const sl = await newPage();
  await step('Schichtführer: Positionsplan nur mit freigegebenen Personen', async () => {
    await sl.goto(D + '/');
    await sl.click('[data-persona=shift_lead_halle]');
    await mgo(sl, 'positions');
    await sl.locator('.plan-station').first().waitFor();
    const theke = sl.locator('.plan-station', { hasText: 'Kasse & Theke' });
    await theke.locator('select[name=user_id]').selectOption({ label: '✓ Demo Mitarbeiter A (fiktiv)' });
    await theke.locator('form[data-submit=plan-add] button').click();
    await sl.locator('.plan-station', { hasText: 'Kasse & Theke' }).locator('li', { hasText: 'Mitarbeiter A' }).waitFor();
    const pommes = sl.locator('.plan-station', { hasText: 'Pommes-Fritteuse' });
    await pommes.locator('select[name=user_id]').selectOption({ label: '○ Demo Mitarbeiter A (fiktiv)' });
    await pommes.locator('form[data-submit=plan-add] button').click();
    await sl.locator('.plan-station', { hasText: 'Pommes-Fritteuse' }).locator('li', { hasText: 'Mitarbeiter A' }).waitFor();
    await sl.click('button[data-action=plan-save]');
    await sl.locator('.flash.error', { hasText: 'nicht freigegeben' }).waitFor();
    await sl.locator('.plan-station', { hasText: 'Pommes-Fritteuse' }).locator('button[data-action=plan-remove]').click();
    await sl.locator('.plan-station', { hasText: 'Pommes-Fritteuse' }).locator('li', { hasText: 'Mitarbeiter A' }).waitFor({ state: 'detached' });
    const pom2 = sl.locator('.plan-station', { hasText: 'Pommes-Fritteuse' });
    await pom2.locator('select[name=user_id]').selectOption({ label: '✓ Demo Schichtführer Halle (fiktiv)' });
    await pom2.locator('form[data-submit=plan-add] button').click();
    await sl.locator('.plan-station', { hasText: 'Pommes-Fritteuse' }).locator('li', { hasText: 'Schichtführer' }).waitFor();
    await sl.click('button[data-action=plan-save]');
    await sl.locator('.flash.ok', { hasText: 'Positionsplan gespeichert' }).waitFor();
    await shotFull(sl, '26-positionsplan');
  });

  await step('Mitarbeiter: eigene Station oben, Aufgaben nach Station strukturiert', async () => {
    await nav(p, '#/learn');
    await p.click('a.tab[href="#/shift"]');
    await p.click('button[data-shift=open]');
    await p.locator('.station-head', { hasText: 'Kasse & Theke' }).waitFor();
    await p.locator('.groups .group').first().waitFor();
    await shot(p, '27-meine-station-aufgaben');
  });

  const tr2 = await newPage();
  await step('Trainer: Stationscheck – kritischer Punkt nicht erfüllt, dann bestanden', async () => {
    await tr2.goto(D + '/');
    await tr2.click('[data-persona=trainer]');
    await mgo(tr2, 'observe');
    await tr2.selectOption('select[data-change=observe-station]', { label: 'Burger & Wraps' });
    await tr2.locator('form[data-submit=observe]').waitFor();
    const fill = async (failCritical) => {
      await tr2.selectOption('form[data-submit=observe] select[name=user_id]', { label: 'Demo Mitarbeiter A (fiktiv)' });
      const items = tr2.locator('.checklist li');
      const n = await items.count();
      for (let i = 0; i < n; i++) {
        const li = items.nth(i);
        const crit = (await li.getAttribute('class'))?.includes('critical');
        await li.locator(failCritical && crit && i === 0 ? 'label.no' : 'label.yes').click();
      }
    };
    await fill(true);
    await shotFull(tr2, '28-stationscheck');
    await tr2.click('form[data-submit=observe] button.primary');
    await tr2.locator('.flash.error', { hasText: 'Nicht bestanden' }).waitFor();
    await fill(false);
    await tr2.click('form[data-submit=observe] button.primary');
    await tr2.locator('.flash.ok', { hasText: 'Bestanden' }).waitFor();
    await mgo(tr2, 'stations');
    await tr2.locator('.matrix').waitFor();
    await shotFull(tr2, '29-stationen-stufen');
  });

  await step('Mitarbeiter: Stufe und Stationen in „Lernen“', async () => {
    await nav(p, '#/learn');
    await p.locator('.level-card').waitFor();
    await shot(p, '30-stufe-stationen');
  });

  await step('Timer: Haltezeit starten, Ablauf → nur Entsorgen', async () => {
    await nav(p, '#/timer');
    await p.locator('.product', { hasText: 'Burger-Filet' }).locator('button[data-kind=hold]').click();
    await p.locator('.timer', { hasText: 'Burger-Filet' }).waitFor();
    await p.locator('.product', { hasText: 'DEMO Test-Timer' }).locator('button[data-kind=hold]').click();
    await p.locator('.timer', { hasText: 'DEMO Test-Timer' }).waitFor();
    await shot(p, '31-timer-laeuft');
    await p.locator('.timer.expired', { hasText: 'DEMO Test-Timer' }).waitFor({ timeout: 75000 });
    assert.equal(await p.locator('.timer.expired button[data-end=done]').isDisabled(), true);
    await shot(p, '32-timer-abgelaufen');
    await p.locator('.timer.expired button[data-end=discarded]').click();
    await p.locator('.flash.ok').waitFor();
    assert.equal(await p.locator('.timer', { hasText: 'DEMO Test-Timer' }).count(), 0);
  });

  await step('Leitung: Haltezeiten nur mit Quelle', async () => {
    await mgo(m, 'products');
    const f = m.locator('form[data-submit=product]').first();
    await f.locator('input[name=value_source]').fill('');
    await f.locator('button').click();
    await m.locator('.flash.error', { hasText: 'Quelle' }).waitFor();
    await shot(m, '33-haltezeiten');
  });

  await step('Wöchentliche Inventur: Erinnerung, unvollständig abgelehnt, vollständig abgeschlossen', async () => {
    await mgo(sl, 'dashboard');
    await sl.locator('.stat', { hasText: 'Inventur 20' }).waitFor();
    // Die automatische Erinnerung prüft test/inventory.test.js. Hier nicht, weil die Liste nur die 12 neuesten Meldungen zeigt
    // und je nach Uhrzeit andere Erinnerungen davor stehen.
    await sl.locator('.stat.bad', { hasText: 'Inventur 20' }).waitFor();
    await sl.locator('.stat', { hasText: 'Inventur 20' }).locator('a').click();
    await sl.locator('form[data-submit=inventory]').waitFor();
    const inputs = sl.locator('form[data-submit=inventory] input[type=number]');
    const n = await inputs.count();
    await inputs.nth(0).fill('20');
    await sl.click('button[value=submit]');
    await sl.locator('.flash.error', { hasText: 'Noch nicht gezählt' }).waitFor();
    for (let i = 1; i < n; i++) await inputs.nth(i).fill(String(10 + i));
    await shotFull(sl, '34-inventur');
    await sl.click('button[value=submit]');
    await sl.locator('.flash.ok', { hasText: 'Inventur' }).waitFor();
    await sl.locator('.inv-head .badge', { hasText: 'Erledigt' }).waitFor();
  });

  await step('Mitarbeiter: offene Pflichtschulungen werden auf der Aufgabenseite erinnert', async () => {
    await p.click('a.tab[href="#/shift"]');
    await p.locator('.banner-card', { hasText: 'Offene Pflichtschulungen' }).waitFor();
    await shot(p, '35-erinnerung-schulung');
  });

  await step('Tagesinventur Frühschicht: vollständig ausfüllen, Abgabe mit Zeit und Name', async () => {
    await nav(p, '#/goods');
    await p.click('a[href="#/daily/early"]');
    await p.locator('form[data-submit=daily]').waitFor();
    await p.click('button[value=submit]');
    await p.locator('.flash.error', { hasText: 'Noch nicht eingetragen' }).waitFor();
    const inputs = p.locator('form[data-submit=daily] input[name^=c]');
    const n = await inputs.count();
    for (let i = 0; i < n; i++) await inputs.nth(i).fill(String(5 + i));
    await p.locator('form[data-submit=daily] .meat input[name^=m]').first().fill('3');
    await shotFull(p, '36-tagesinventur');
    await p.click('button[value=submit]');
    await p.locator('.flash', { hasText: 'Tagesinventur' }).waitFor();
    await p.locator('.inv-head .badge', { hasText: 'Demo Mitarbeiter A' }).waitFor();
  });

  await step('Schädlingskontrolle: 10 Bereiche, Befund mit Foto wird an Leitung gemeldet', async () => {
    await nav(p, '#/goods');
    await p.click('a[href="#/pest"]');
    await p.locator('form[data-submit=pest]').waitFor();
    const areas = p.locator('.pest-area');
    assert.equal(await areas.count(), 10);
    for (let i = 0; i < 10; i++) await areas.nth(i).locator(i === 1 ? 'label.no' : 'label.yes').click();
    await areas.nth(1).locator('input[name=n1]').fill('Angenagte Verpackung im Regal');
    await areas.nth(1).locator('input[name=m1]').fill('Ware aussortiert, Leitung informiert');
    await p.setInputFiles('form[data-submit=pest] input[data-change=photo]', photoPath);
    await p.locator('form[data-submit=pest] .photo-field.ready').waitFor();
    await shotFull(p, '37-schaedlingskontrolle');
    await p.click('form[data-submit=pest] button.primary');
    await p.locator('.flash.error', { hasText: 'Befall gemeldet' }).waitFor();
  });

  await step('Handbuch: Trainer trägt Einweisung ein, Mitarbeiter bestätigt', async () => {
    await mgo(tr2, 'onboarding');
    const f = tr2.locator('form[data-submit=onboarding-trainer]', { hasText: 'Demo Mitarbeiter A' });
    for (const a of ['Persönliche Hygiene', 'HACCP', 'Fleischinventur', 'Reinigung']) await f.locator(`input[value="${a}"]`).check();
    await f.locator('button').click();
    await tr2.locator('.flash.ok', { hasText: 'Einweisung eingetragen' }).waitFor();
    await nav(p, '#/learn');
    await p.click('a[href="#/handbook"]');
    await p.locator('details.chapter').first().click();
    await p.click('button[data-action=onboarding-confirm]');
    await p.locator('.banner.ok', { hasText: 'Bestätigt' }).waitFor();
    await shotFull(p, '38-handbuch');
  });

  await step('Leitung: Tagesinventur-Übersicht – wer hat rechtzeitig abgegeben', async () => {
    await mgo(m, 'daily');
    await m.locator('td', { hasText: 'Demo Mitarbeiter A' }).first().waitFor();
    await shotFull(m, '39-tagesinventur-leitung');
  });

  await step('Marinieren: feste Rezeptur, Mengen berechnet, Charge mit Etikett', async () => {
    await nav(p, '#/goods');
    await p.click('a[href="#/marinade"]');
    await p.locator('form[data-submit=batch]').waitFor();
    await p.fill('input[name=meat_kg]', '4');
    await p.press('input[name=meat_kg]', 'Tab');
    await p.locator('td', { hasText: '200 g' }).waitFor();
    await p.fill('input[name=a0]', '200'); await p.fill('input[name=a1]', '80'); await p.fill('input[name=a2]', '400');
    await shotFull(p, '40-marinieren');
    await p.click('form[data-submit=batch] button.primary');
    await p.locator('.ok-card .label-card', { hasText: 'MAR-HAL-' }).waitFor();
    await shot(p, '41-marinade-etikett');
  });

  await step('Reinigungsplan: eigener Menüpunkt mit Status, Verantwortlichem, „nach Benutzung“', async () => {
    await nav(p, '#/cleaning');
    await p.locator('.clean-list').first().waitFor();
    await p.locator('.event-grid button').first().click();
    await p.locator('.flash.ok').waitFor();
    const startBtn = p.locator('.clean-row', { hasText: 'Küche reinigen' }).locator('button[data-action=task-start]');
    await startBtn.click();
    await p.locator('.clean-row.st-in_progress').first().waitFor();
    await shot(p, '43-reinigungsplan');
  });

  await step('Persönliche Aufgaben: Schichtführer teilt ein, Mitarbeiter sieht nur seine Aufgaben', async () => {
    await sl.click('a.tab[href="#/manage"]');
    await mgo(sl, 'staffing');
    await sl.locator('a.seg[href="#/manage/staffing/close"]').click();
    const row = sl.locator('tr', { hasText: 'Demo Mitarbeiter A' });
    await row.locator('button[data-status=present]').click();
    await sl.locator('.flash.ok', { hasText: 'neu verteilt' }).waitFor();
    await sl.locator('tr', { hasText: 'Demo Schichtführer' }).locator('button[data-status=present]').click();
    await sl.locator('.flash.ok', { hasText: 'neu verteilt' }).waitFor();
    await shotFull(sl, '44-besetzung-verteilung');
    await p.click('a.tab[href="#/shift"]');
    await p.click('button[data-shift=close]');
    await p.locator('.personal-head', { hasText: 'Meine Aufgaben' }).waitFor();
    await shot(p, '45-meine-aufgaben');
  });

  await step('Öl: tägliche Prüfung „nicht zulässig“ sperrt Fritteuse, Wechsel hebt Sperre auf', async () => {
    await nav(p, '#/oil');
    const f0 = p.locator('form[data-submit=oil]').first();
    await f0.locator('input[name=tpm]').fill('11');
    await f0.locator('input[name=temperature]').fill('170');
    await f0.locator('label.no').click();
    await f0.locator('input[data-change=photo]').setInputFiles(photoPath);
    await f0.locator('.photo-field.ready').waitFor();
    await f0.locator('button[value=tpm]').click();
    await p.locator('.banner.danger', { hasText: 'GESPERRT' }).waitFor();
    await shot(p, '46-fritteuse-gesperrt');
    const ch = p.locator('form[data-submit=oil-change]').first();
    await ch.locator('input[name=quantity_l]').fill('25');
    await ch.locator('button').last().click();
    await p.locator('.flash.ok').waitFor();
    assert.equal(await p.locator('.banner.danger', { hasText: 'GESPERRT' }).count(), 0);
    await p.locator('.fryer', { hasText: 'Nächster Ölwechsel' }).first().waitFor();
  });

  await step('Wochenbericht je Filiale', async () => {
    await mgo(sl, 'week');
    await sl.locator('h1', { hasText: 'Wochenbericht' }).waitFor();
    await shotFull(sl, '47-wochenbericht');
  });

  await step('Schulungsbereiche: 18 Pflicht-Bereiche × 3 Stufen (inkl. Ware prüfen, Gefahrstoffe, Schädlinge), Stufe 2 gesperrt', async () => {
    await nav(p, '#/train');
    await p.locator('.area').first().waitFor();
    assert.equal(await p.locator('.area').count(), 18);
    assert.equal(await p.locator('.area').first().locator('.level-pill').count(), 3);
    await shotFull(p, '51-schulungsbereiche');
  });

  await step('Akademie „Ware prüfen“: Geruch, Farbe, Oberfläche mit Quelle', async () => {
    await p.locator('.area', { hasText: 'Ware prüfen' }).locator('.level-pill').first().click();
    await p.getByText('schmierig', { exact: false }).first().waitFor();
    await p.locator('button[data-action=train-step]').first().waitFor();
    await shotFull(p, '94-akademie-ware-pruefen');
    await nav(p, '#/train');
    await p.locator('.area').first().waitFor();
  });

  await step('Schulung: Lernschritte, Prüfung mit gemischten Fragen, Ergebnis mit Erklärungen', async () => {
    await p.locator('.area').first().locator('.level-pill').first().click();
    await p.locator('button[data-action=train-step]').first().waitFor();
    await p.locator('button[data-action=train-step]').first().click();
    await p.locator('.step-cards li.done').first().waitFor();
    await shotFull(p, '52-schulung-stufe');
    assert.equal(await p.locator('button[data-action=train-start]').count(), 0, 'Prüfung erst nach allen Lernschritten');
    for (let n = 0; n < 40 && await p.locator('button[data-action=train-step]').count(); n++) {
      const before = await p.locator('.step-cards li.done').count();
      await p.locator('button[data-action=train-step]').first().click();
      await p.waitForFunction((b) => document.querySelectorAll('.step-cards li.done').length > b, before);
    }
    await p.locator('button[data-action=train-start]').waitFor();
    await p.click('button[data-action=train-start]');
    await p.locator('form[data-submit=train-exam] fieldset').first().waitFor();
    const n = await p.locator('form[data-submit=train-exam] fieldset').count();
    assert.equal(n, 20);
    await shot(p, '53-schulung-pruefung');
    for (let i = 0; i < n; i++) await p.locator(`input[name=q${i}]`).first().check();
    await p.click('form[data-submit=train-exam] button.primary');
    await p.locator('.exam-result').waitFor();
    await shotFull(p, '54-schulung-ergebnis');
  });

  await step('Hilfe „Wie mache ich das?“ – Suche in Schulung, Handbuch, Anleitungen', async () => {
    await nav(p, '#/help');
    await p.fill('form[data-submit=help] input[name=q]', 'Öl filtern');
    await p.click('form[data-submit=help] button');
    await p.locator('.course-list .course').first().waitFor();
    await shotFull(p, '55-hilfe-suche');
  });

  await step('Kontrollliste: Mitarbeiter trägt Ist-Mengen ein (0 gültig) und schließt ab', async () => {
    await nav(p, '#/controls');
    const link = p.locator('a.course:not(:has-text("Mariniertes"))').first();
    await link.waitFor();
    await shot(p, '57-meine-kontrollen');
    await link.click();
    await p.locator('form[data-submit=control]').waitFor();
    const inputs = p.locator('form[data-submit=control] input[type=number]');
    const n = await inputs.count();
    for (let i = 0; i < n; i++) await inputs.nth(i).fill(i === 0 ? '0' : '100');
    await shotFull(p, '58-kontrollliste-ausfuellen');
    await p.click('form[data-submit=control] button.primary');
    await p.locator('.flash').waitFor();
    assert.match(await p.locator('.flash').innerText(), /Gespeichert/);
  });

  await step('Zusatzkontrolle Saucen jederzeit: Unterbestand wird sofort gemeldet', async () => {
    await nav(p, '#/controls');
    await p.locator('button[data-action=ctl-extra]', { hasText: 'Regal 2' }).click();
    await p.locator('form[data-submit=control]').waitFor();
    const inputs = p.locator('form[data-submit=control] input[type=number]');
    const n = await inputs.count();
    for (let i = 0; i < n; i++) await inputs.nth(i).fill(i === 0 ? '9' : '20');
    await p.click('form[data-submit=control] button.primary');
    await p.locator('.flash.warn').waitFor();
    await shot(p, '61-unterbestand-gemeldet');
  });

  await step('Kontrollliste mariniertes Fleisch auf Arabisch (RTL)', async () => {
    await p.selectOption('select[data-change=lang]', 'ar').catch(() => {});
    await nav(p, '#/controls');
    await p.locator('button[data-action=ctl-extra]', { hasText: 'Mariniertes' }).click();
    await p.locator('form[data-submit=control] input[name=temperature]').waitFor();
    assert.equal(await p.evaluate(() => document.documentElement.dir), 'rtl');
    await shotFull(p, '59-mariniert-arabisch');
    await p.selectOption('select[data-change=lang]', 'de').catch(() => {});
  });
  assert.deepEqual(p.errors.concat(sl.errors, tr2.errors), [], 'JavaScript-Fehler: ' + p.errors.concat(sl.errors, tr2.errors).join('; '));

  const a = await newPage();
  await step('Admin: Anleitung (SOP) mit Prüfstatus und Versionen', async () => {
    await a.goto(D + '/');
    await a.click('[data-persona=admin]');
    await mgo(a, 'sops');
    await a.locator('select[data-change=sop-review]').first().waitFor();
    await shotFull(a, '23-admin-sop');
    await mgo(a, 'recipes');
    await a.locator('h2', { hasText: 'DEMO Marinade' }).waitFor();
    await a.click('a[href="#/manage/recipes/neu"]');
    await a.locator('form[data-submit=recipe]').waitFor();
    await shotFull(a, '42-rezeptur-bearbeiten');
  });

  await step('Nachbestellliste je Lieferant, Bestellung erfassen, Lieferung mit Bestandsbestätigung', async () => {
    await nav(a, '#/manage/controls');
    await a.locator('.alert-row').first().waitFor();
    await shotFull(a, '62-bestandsalarme');
    await nav(a, '#/manage/reorder');
    const f = a.locator('form[data-submit=order]').first();
    await f.waitFor();
    await shotFull(a, '63-nachbestellliste');
    await f.locator('button').click();
    await a.locator('.flash.ok', { hasText: 'Bestellung erfasst' }).waitFor();
    await nav(a, '#/receive');
    const r = a.locator('form[data-submit=receive]').first();
    await r.waitFor();
    await r.locator('input[name=qty]').fill('5');
    await r.locator('input[name=stock_after]').fill('14');
    await shot(a, '64-lieferung-annehmen');
    await r.locator('button').click();
    await a.locator('.flash.ok').waitFor();
    await nav(a, '#/manage/dashboard');
  });

  await step('Einarbeitung & Hygiene: Leitung schaltet Hygiene-Check ein, Mitarbeiter füllt ihn vor Schichtbeginn aus', async () => {
    await nav(a, '#/manage/readiness');
    await a.locator('form[data-submit=readiness-settings]').waitFor();
    await a.check('form[data-submit=readiness-settings] input[name=gate_hygiene]');
    await a.click('form[data-submit=readiness-settings] button');
    await a.locator('.flash.ok').waitFor();
    await shotFull(a, '65-einarbeitung-hygiene-leitung');
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('form[data-submit=hygiene]').waitFor();
    await shotFull(e, '66-hygiene-check');
    for (const f of await e.locator('form[data-submit=hygiene] fieldset').all()) await f.locator('input[value=yes]').check();
    await e.click('form[data-submit=hygiene] button.primary');
    await e.locator('form[data-submit=hygiene]').waitFor({ state: 'detached' });
    await a.uncheck('form[data-submit=readiness-settings] input[name=gate_hygiene]');
    await a.click('form[data-submit=readiness-settings] button');
    await a.locator('.flash.ok').waitFor();
  });

  await step('Betreiber: Reinigungsmittel-Stamm – Entwürfe ohne erfundene Dosierung, Freigabe erst mit Sicherheitsdatenblatt', async () => {
    await nav(a, '#/manage/chem');
    await a.locator('details', { hasText: 'aro Vollglanz' }).waitFor();
    await shotFull(a, '67-reinigungsmittel-stamm');
    await nav(a, '#/manage/dashboard');
  });

  await step('Leitung: Kontrolllisten – Tagesübersicht, Unterbestand, Mindestwerte, Intervalle', async () => {
    await mgo(a, 'controls');
    await a.locator('h2', { hasText: 'Unter Mindestbestand' }).waitFor();
    await shotFull(a, '60-leitung-kontrolllisten');
  });

  await step('Betreiber: Schulungsbereiche – Übersicht, Fragenpool, Inhalte und Fragen bearbeiten', async () => {
    await mgo(a, 'academy');
    await a.locator('h2', { hasText: 'Fragenpool' }).waitFor();
    await a.locator('a[href^="#/manage/academy/"]').nth(1).click();
    await a.locator('form[data-submit=train-module]').waitFor();
    await shotFull(a, '56-schulung-bearbeiten');
  });


  // --- Fahrer, Offline-Entwürfe, Hilfe, Allergene ---
  const dv = await newPage();
  const fillCheck = async (pg) => {
    for (const f of await pg.locator('form[data-submit=vehicle] fieldset').all()) await f.locator('input[value=yes]').check();
    await pg.selectOption('select[name=fuel_level]', '3_4');
    await pg.setInputFiles('input[data-purpose=fuel]', photoPath);
    await pg.locator('.photo-field.ready').first().waitFor();
    await pg.setInputFiles('input[data-purpose=interior]', photoPath);
    await pg.locator('.photo-field.ready').nth(1).waitFor();
  };
  await step('Fahrer: Startkontrolle mit Tank- und Innenraumfoto', async () => {
    await dv.goto(D + '/');
    await dv.click('[data-persona=driver_halle]');
    await dv.locator('header.top').waitFor();
    await nav(dv, '#/drive');
    await dv.locator('section.vehicle').first().waitFor();
    await shotFull(dv, '68-fahrer-fahrzeuge');
    await dv.locator('section.vehicle').first().locator('a', { hasText: 'Startkontrolle' }).click();
    await dv.locator('form[data-submit=vehicle]').waitFor();
    await fillCheck(dv);
    await shotFull(dv, '69-fahrer-startkontrolle');
    await dv.click('form[data-submit=vehicle] button.primary');
    await dv.locator('.flash.ok').waitFor();
    await dv.locator('section.vehicle').first().locator('a', { hasText: 'Endkontrolle' }).waitFor();
  });

  await step('Offline: Endkontrolle wird als Entwurf gespeichert (nicht erledigt) und bei Netz gesendet', async () => {
    await dv.locator('section.vehicle').first().locator('a', { hasText: 'Endkontrolle' }).click();
    await dv.locator('form[data-submit=vehicle]').waitFor();
    await dv.context().setOffline(true);
    await fillCheck(dv);
    await dv.locator('.photo-field.ready', { hasText: 'noch nicht gesendet' }).first().waitFor();
    await dv.click('form[data-submit=vehicle] button.primary');
    await dv.locator('.flash.warn', { hasText: 'NICHT erledigt' }).waitFor();
    await dv.locator('.sync-banner').waitFor();
    assert.equal(await dv.locator('.draft.pending').count(), 1);
    await shotFull(dv, '70-offline-entwurf');
    await dv.context().setOffline(false);
    await dv.locator('.flash.ok', { hasText: 'Gesendet' }).waitFor();
    assert.equal(await dv.locator('.sync-banner').count(), 0);
    await nav(dv, '#/drive');
    await dv.locator('section.vehicle').first().locator('.badge.ok').waitFor();
  });

  await step('Fahrer: Sicherheitsmangel sperrt das Fahrzeug', async () => {
    await dv.locator('section.vehicle').nth(1).locator('a', { hasText: 'Startkontrolle' }).click();
    await dv.locator('form[data-submit=vehicle]').waitFor();
    await fillCheck(dv);
    await dv.locator('fieldset', { hasText: 'Bremsen' }).locator('input[value=no]').check();
    await dv.fill('textarea[name=note]', 'Bremse quietscht stark (fiktiv)');
    await dv.click('form[data-submit=vehicle] button.primary');
    await dv.locator('.flash.error', { hasText: 'gesperrt' }).waitFor();
    await dv.locator('section.vehicle.blocked').waitFor();
    await shotFull(dv, '71-fahrzeug-gesperrt');
  });

  await step('Leitung: Fahrer & Fahrzeuge – Kontrollen, Sperre aufheben, Führerscheinkontrolle', async () => {
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    await nav(mg, '#/manage/drivers');
    await mg.locator('form[data-submit=vehicle-unblock]').waitFor();
    await shotFull(mg, '72-leitung-fahrer');
    await mg.fill('form[data-submit=vehicle-unblock] input[name=note]', 'Werkstatt hat Bremse geprüft (fiktiv)');
    await mg.click('form[data-submit=vehicle-unblock] button');
    await mg.locator('.flash.ok').waitFor();
    assert.equal(await mg.locator('form[data-submit=vehicle-unblock]').count(), 0);
  });

  await step('Hilfe direkt bei der Aufgabe: Deutsch und Arabisch nebeneinander', async () => {
    const hp = await newPage();
    await hp.goto(D + '/');
    await hp.click('[data-persona=employee_leuna]');
    await hp.locator('.task-title').waitFor();
    await hp.locator('a.act', { hasText: 'Anleitung' }).click();
    await hp.locator('.help-col[lang=ar]').waitFor();
    assert.match(await hp.locator('.help-col[lang=ar] h2').innerText(), /[؀-ۿ]/);
    await shotFull(hp, '73-hilfe-de-ar');
    await nav(hp, '#/allergens');
    await hp.locator('.alg-chips').first().waitFor();
    await shotFull(hp, '74-allergene');
  });


  // --- Einfache Oberfläche: Aufgaben | Akademie ---
  await step('Einfach: unten Start, Aufgaben, Akademie, Mehr – Aufgaben täglich, wöchentlich, monatlich', async () => {
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    const tabs = await e.locator('nav.tabs a.tab span').allInnerTexts();
    assert.deepEqual(tabs, ['Start', 'Aufgaben', 'Akademie', 'Mehr']);
    await shotFull(e, '75-aufgaben-start');
    await e.click('a.period-tile[href="#/tasks/weekly"]');
    await e.locator('.segs.three .seg.on', { hasText: 'Wöchentlich' }).waitFor();
    await e.locator('.task-list').first().waitFor();
    await shotFull(e, '76-aufgaben-woche');
    await e.click('a.seg[href="#/tasks/daily"]');
    await e.locator('.list-head').first().waitFor();
    await shotFull(e, '77-aufgaben-heute');
    await e.click('nav.tabs a.tab[href="#/academy"]');
    await e.locator('.academy-ok').waitFor();
    await shotFull(e, '78-akademie-start');
  });

  await step('Neuer Mitarbeiter: zuerst die Akademie, Aufgaben erst nach Freigabe', async () => {
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    const code = await mg.evaluate(() => fetch('/api/staff', { method: 'POST', headers: { 'x-fh-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ branch: 1, username: 'neu.akademie.e2e', display_name: 'Neu Akademie (fiktiv)', role: 'employee' }) }).then((x) => x.json()).then((x) => x.invite_code));
    const n = await newPage();
    await n.goto(D + '/');
    await n.locator('summary', { hasText: 'Einladungscode' }).click();
    await n.fill('form[data-submit=redeem] input[name=code]', code);
    await n.fill('form[data-submit=redeem] input[name=password]', 'mein-sicheres-pw-2');
    await n.fill('form[data-submit=redeem] input[name=password2]', 'mein-sicheres-pw-2');
    await n.click('form[data-submit=redeem] button');
    await n.locator('header.top').waitFor();
    await nav(n, '#/shift');
    await n.locator('.lock-card', { hasText: 'Zuerst die Akademie' }).waitFor();
    await shotFull(n, '79-gesperrt-zuerst-akademie');
    await n.click('.lock-card a.primary');
    await n.locator('.academy-first .path li').first().waitFor();
    assert.ok(await n.locator('.academy-first .path li').count() >= 12);
    await shotFull(n, '80-akademie-weg');
  });


  // --- Operationskalender Reinigung ---
  await step('Reinigung: Leitung legt Farben der Utensilien fest, Aufgabe zeigt Zone und Mittel-Hinweis', async () => {
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    await nav(mg, '#/manage/templates');
    await mg.locator('form[data-submit=zone-colors]').waitFor();
    await mg.selectOption('form[data-submit=zone-colors] select[name=raw_poultry]', 'red');
    await mg.selectOption('form[data-submit=zone-colors] select[name=food_contact]', 'blue');
    await mg.selectOption('form[data-submit=zone-colors] select[name=general]', 'green');
    await mg.selectOption('form[data-submit=zone-colors] select[name=wc]', 'yellow');
    await mg.click('form[data-submit=zone-colors] button');
    await mg.locator('.flash.ok').waitFor();
    await shot(mg, '81-farben-utensilien');
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, '#/tasks/daily');
    await e.locator('a.task-row', { hasText: 'Arbeitsflächen vor Arbeitsbeginn' }).click();
    await e.locator('.clean-box .zone-dot.c-blue').waitFor();
    await shotFull(e, '82-reinigung-aufgabe-zone');
    await nav(e, '#/cleaning');
    await e.locator('.zone-dot').first().waitFor();
    await shotFull(e, '83-reinigungsplan-zonen');
  });

  await step('Spülbecken: Pflichtfoto, Zone Lebensmittelkontakt, Anleitung DE/AR erst nach Freigabe', async () => {
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await mgo(ad, 'sops');
    await ad.locator('select[data-change=sop-review]').first().waitFor();
    await ad.locator('section.card', { hasText: 'hb-spuelbecken' }).locator('button[data-action=sop-publish]').click();
    await ad.locator('section.card', { hasText: 'hb-spuelbecken' }).getByText('Freigegeben: Version 1').waitFor();
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, '#/tasks/daily');
    // Die Schließ-Aufgabe kann von früheren Schritten schon erledigt sein; die Aufgabe im Betrieb ist immer offen.
    const sinkRow = e.locator('a.task-row', { hasText: 'Spülbecken' }).first();
    await sinkRow.click();
    await e.locator('.clean-box .zone-dot').first().waitFor();
    await shotFull(e, '95-spuelbecken-aufgabe');
    await e.locator('a[href^="#/taskhelp/"]').first().click();
    await e.locator('.help-col[lang=de]').getByText('Erst reinigen, dann desinfizieren', { exact: false }).waitFor();
    await e.locator('.help-col[lang=ar] h3').waitFor();
    await shotFull(e, '96-spuelbecken-anleitung');
  });

  await step('Admin: Aufgabe vollständig bearbeiten (DE/AR, Anleitung, Schulung) – Mitarbeiter sieht Anleitung und Schulung direkt', async () => {
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    await nav(mg, '#/manage/templates');
    await mg.locator('.tpl-list li', { hasText: 'Arbeitsflächen vor Arbeitsbeginn' }).first().locator('a[href^="#/manage/tpl/"]').click();
    await mg.locator('form[data-submit=tpl-edit]').waitFor();
    await mg.fill('form[data-submit=tpl-edit] input[name=title_ar]', 'تنظيف أسطح العمل قبل البدء');
    await mg.selectOption('form[data-submit=tpl-edit] select[name=train_module_id]', { index: 1 });
    await shotFull(mg, '101-aufgabe-bearbeiten');
    await mg.click('form[data-submit=tpl-edit] button.primary');
    await mg.locator('.flash.ok').waitFor();
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, '#/tasks/daily');
    await e.locator('a.task-row', { hasText: 'Arbeitsflächen vor Arbeitsbeginn' }).first().click();
    await e.locator('a.act', { hasText: 'Anleitung' }).waitFor();
    await e.locator('a.act', { hasText: 'Schulung' }).waitFor();
    await shotFull(e, '102-aufgabe-anleitung-schulung');
    await e.locator('a.act', { hasText: 'Schulung' }).click();
    await e.locator('.course-layout').waitFor();
  });

  await step('Richtig/Falsch: Beispielfotos mit grünem Haken und rotem X, Platzhalter ohne Foto', async () => {
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await ad.locator('header.top').waitFor();
    const sopId = await ad.evaluate(async () => {
      const H = { 'x-fh-request': '1' };
      const J = { ...H, 'content-type': 'application/json' };
      const png = (r, g, b) => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; const x = c.getContext('2d'); x.fillStyle = `rgb(${r},${g},${b})`; x.fillRect(0, 0, 320, 240); x.fillStyle = '#fff'; x.fillRect(110, 70, 100, 100); return new Promise((res) => c.toBlob(res, 'image/jpeg')); };
      const up = async (blob, t) => (await fetch(`/api/media?branch=1&purpose=sop&title=${t}`, { method: 'POST', headers: { ...H, 'content-type': 'image/jpeg' }, body: blob }).then((r) => r.json())).id;
      const g = await up(await png(60, 140, 90), 'richtig'), b = await up(await png(170, 60, 60), 'falsch');
      for (const id of [g, b]) {
        await fetch(`/api/admin/media/${id}`, { method: 'PATCH', headers: J, body: JSON.stringify({ source: 'Testbild (fiktiv, keine Personen)' }) });
        await fetch(`/api/admin/media/${id}/review`, { method: 'POST', headers: J, body: JSON.stringify({ approve: true, no_people: true }) });
      }
      const sops = await fetch('/api/admin/sops', { headers: H }).then((r) => r.json());
      const s = sops.find((x) => x.code === 'hb-spuelbecken');
      const c = s.versions[0].content;
      c.de.steps[0] = { ...c.de.steps[0], good_id: g, good_note: 'Becken leer und vorgereinigt', bad_id: b, bad_note: 'Geschirr noch im Becken' };
      c.de.steps[1] = { ...c.de.steps[1], good_note: 'Mittel laut Etikett', bad_note: 'Nach Gefühl dosiert' };
      const v = await fetch(`/api/admin/sops/${s.id}/versions`, { method: 'POST', headers: J, body: JSON.stringify({ content: c, reviewed_langs: ['de'] }) }).then((r) => r.json());
      await fetch(`/api/admin/sops/${s.id}/publish`, { method: 'POST', headers: J, body: JSON.stringify({ version_no: v.version_no }) });
      return s.id;
    });
    await nav(ad, `#/manage/sops/${sopId}`);
    await ad.locator('details.ex-edit[open]').first().waitFor();
    await ad.locator('details.ex-edit[open]').first().scrollIntoViewIfNeeded();
    await shot(ad, '103-richtig-falsch-editor');
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, `#/sop/${sopId}`);
    await e.locator('.ex-good img').first().waitFor();
    await e.locator('.ex-bad .ex-mark').first().waitFor();
    await e.locator('.ex-ph').first().waitFor();
    await shotFull(e, '104-richtig-falsch-anleitung');
  });

  await step('Material: Betreiber legt Tuch (METRO) an, ordnet es der Aufgabe zu, Mitarbeiter sieht es bei der Aufgabe', async () => {
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await ad.locator('header.top').waitFor();
    await nav(ad, '#/manage/materials');
    const f = ad.locator('form[data-submit=material-save]').last();
    await f.locator('input[name=name_de]').fill('Mikrofasertuch blau (Demo)');
    await f.locator('input[name=name_ar]').fill('قطعة قماش زرقاء');
    await f.locator('select[name=kind]').selectOption('cloth');
    await f.locator('select[name=color]').selectOption('blue');
    await f.locator('select[name=zone]').selectOption('food_contact');
    await f.locator('input[name=supplier]').fill('METRO');
    await f.locator('input[name=note_de]').fill('Nur für Flächen mit Lebensmittelkontakt');
    await f.locator('button.primary').click();
    await ad.locator('.flash.ok').waitFor();
    await ad.locator('details summary', { hasText: 'Mikrofasertuch blau' }).waitFor();
    await shotFull(ad, '105-material-verwaltung');
    await nav(ad, '#/manage/templates');
    await ad.locator('.tpl-list li', { hasText: 'Arbeitsflächen vor Arbeitsbeginn' }).first().locator('a[href^="#/manage/tpl/"]').click();
    await ad.locator('form[data-submit=tpl-edit]').waitFor();
    await ad.locator('form[data-submit=tpl-edit] label.check', { hasText: 'Mikrofasertuch blau' }).locator('input').check();
    await ad.click('form[data-submit=tpl-edit] button.primary');
    await ad.locator('.flash.ok').waitFor();
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, '#/tasks/daily');
    await e.locator('a.task-row', { hasText: 'Arbeitsflächen vor Arbeitsbeginn' }).first().click();
    await e.locator('.mat-box', { hasText: 'Mikrofasertuch blau' }).waitFor();
    await shotFull(e, '106-aufgabe-material');
  });

  await step('Abschlussprüfung erst bei 100 %; Betreiber gibt Inhalte frei; Stationsprüfung schaltbar', async () => {
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, '#/final');
    await e.locator('.final-card').waitFor();
    await e.locator('.mod-list li').first().waitFor();
    assert.equal(await e.locator('button[data-action=final-start]').count(), 0, 'gesperrt unter 100 %');
    await shotFull(e, '107-abschlusspruefung-gesperrt');
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await ad.locator('header.top').waitFor();
    const mod = await ad.evaluate(async () => (await fetch('/api/train?branch=1&lang=de', { headers: { 'x-fh-request': '1' } }).then((r) => r.json()))[1].levels[0].id);
    await nav(ad, `#/manage/academy/${mod}`);
    await ad.locator('button[data-action=train-approval]').waitFor();
    await ad.click('button[data-action=train-approval]');
    await ad.locator('.flash.ok').waitFor();
    await ad.locator('button[data-action=train-approval][data-val="1"]').waitFor();
    await ad.locator('#editor').scrollIntoViewIfNeeded();
    await shot(ad, '108-inhalt-freigabe');
    await nav(e, `#/train/${mod}`);
    await e.locator('.banner', { hasText: 'nicht vom Betreiber freigegeben' }).waitFor();
    await ad.click('button[data-action=train-approval][data-val="1"]');
    await ad.locator('button[data-action=train-approval][data-val="0"]').waitFor();
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    await nav(mg, '#/manage/readiness');
    await mg.getByText('nicht abschaltbar', { exact: false }).first().waitFor();
    assert.equal(await mg.locator('input[name=station_exam_required]').count(), 0);
  });

  await step('Inventur → Bestellliste: Artikel per CSV hochladen, Lagerbestand mit Reichweite, Bestellliste für METRO weiterleiten', async () => {
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    await nav(mg, '#/manage/controls');
    const det = mg.locator('details.card').filter({ has: mg.locator('form[data-submit=ctl-import]') }).first();
    await det.locator(':scope > summary').click();
    await det.locator('form[data-submit=ctl-import] textarea[name=csv]').fill('Artikel;Einheit;Minimum;Ziel;Lieferant;Artikelnummer;Gebinde\nDEMO Pommes 9 kg;Karton;3;8;METRO;DEMO-001;9 kg');
    await det.locator('form[data-submit=ctl-import] button').click();
    await mg.locator('.flash.ok', { hasText: 'Import' }).waitFor();
    await nav(mg, '#/manage/lager');
    await mg.locator('table.lager').waitFor();
    await shotFull(mg, '109-lagerbestand-reichweite');
    await nav(mg, '#/manage/reorder');
    await mg.locator('h1', { hasText: 'Nachbestellliste' }).waitFor();
    const tile = mg.locator('a.tile[href^="#/manage/order/"]').first();
    if (await tile.count()) {
      await tile.click();
      await mg.locator('form[data-submit=supplier-save]').waitFor();
      await shotFull(mg, '110-bestellliste-metro');
    }
  });

  await step('Design 2.0: Start, Lernfortschritt, Kursseite in DE und AR bei 360/390/768/1024/1440 px – keine Überlagerung, AR-Seitenleiste rechts', async () => {
    const d2 = await newPage();
    await d2.goto(D + '/');
    await d2.click('[data-persona=employee_halle]');
    await d2.locator('a.tab[href="#/home"]').waitFor();
    const modId = await d2.evaluate(async () => (await fetch('/api/train?branch=1&lang=de', { headers: { 'x-fh-request': '1' } }).then((r) => r.json()))[0].levels[0].id);
    const views = [['home', '#/home', '.home-hero'], ['lernfortschritt', '#/train', '.area-list'], ['kurs', '#/train/' + modId, '.course-layout']];
    for (const lang of ['de', 'ar']) {
      await d2.selectOption('select[data-change=lang]', lang);
      await d2.waitForTimeout(300);
      for (const w of [360, 390, 768, 1024, 1440]) {
        await d2.setViewportSize({ width: w, height: w >= 900 ? 900 : 844 });
        for (const [name, hash, sel] of views) {
          await nav(d2, hash);
          await d2.locator(sel).first().waitFor();
          await d2.waitForTimeout(150);
          const m = await d2.evaluate(() => {
            const nav = document.querySelector('nav.tabs').getBoundingClientRect(), main = document.querySelector('main').getBoundingClientRect();
            const overlap = !(nav.right <= main.left + 1 || nav.left >= main.right - 1 || nav.bottom <= main.top + 1 || nav.top >= main.bottom - 1);
            return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, side: nav.height > nav.width, overlap, navLeft: nav.left, mainLeft: main.left, dir: document.documentElement.dir };
          });
          assert.ok(m.sw <= m.iw + 1, `${lang} ${w}px ${name}: horizontal überlaufend (${m.sw} > ${m.iw})`);
          if (w >= 900) {
            assert.ok(m.side, `${lang} ${w}px: Seitenleiste statt unterer Leiste`);
            assert.ok(!m.overlap, `${lang} ${w}px ${name}: Seitenleiste überlagert Inhalt`);
            if (lang === 'ar') assert.ok(m.navLeft > m.mainLeft, 'AR: Seitenleiste rechts');
            else assert.ok(m.navLeft < m.mainLeft, 'DE: Seitenleiste links');
          } else assert.ok(!m.side, `${w}px: untere Leiste`);
          if (w === 390 || w === 1440) await shotFull(d2, `d2-${name}-${lang}-${w}`);
        }
      }
    }
    // Tastatur: Navigation per Tab erreichbar
    await d2.setViewportSize({ width: 1440, height: 900 });
    await d2.selectOption('select[data-change=lang]', 'de');
    await nav(d2, '#/home');
    await d2.locator('.home-hero').waitFor();
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) { await d2.keyboard.press('Tab'); reached = await d2.evaluate(() => document.activeElement?.matches?.('a.tab[href="#/academy"]') || false); }
    assert.ok(reached, 'Akademie-Link per Tastatur erreichbar');
  });

  await step('Pflichtschritte: ohne Abhaken kein Abschluss (Serversperre), mit Abhaken erledigt', async () => {
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await nav(e, '#/tasks/daily');
    await e.locator('a.task-row').first().waitFor();
    const id = await e.evaluate(async () => {
      const ids = [...document.querySelectorAll('a.task-row')].map((a) => (a.getAttribute('href') || '').split('/').pop()).filter(Boolean);
      for (const i of ids) { const t = await fetch('/api/tasks/' + i + '?lang=de', { headers: { 'x-fh-request': '1' } }).then((r) => r.json()); if (t.checklist && t.status === 'open' && !t.requires_photo && !t.measure_unit && t.qualified) return i; }
      return null;
    });
    assert.ok(id, 'offene Aufgabe mit Checkliste');
    await nav(e, '#/task/' + id);
    await e.locator('.checklist .check-step').first().waitFor();
    await e.click('.done-btn');
    await e.locator('.flash.error', { hasText: 'Noch nicht abgehakt' }).waitFor();
    await e.locator('.checklist input[type=checkbox]').first().check({ force: true });
    await shotFull(e, '97-pflichtschritte');
    await done(e);
    await e.locator('.flash.ok').waitFor();
  });

  await step('Betreiber: Medien hochladen und freigeben, fehlende Unterlagen, Fritteuse gerätegenau', async () => {
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await mgo(ad, 'missing');
    await ad.locator('details[open] .miss-list li', { hasText: 'Henny-Penny-Herstellerhandbuch' }).first().waitFor();
    await shotFull(ad, '98-fehlende-unterlagen');
    await mgo(ad, 'media');
    const jpeg = join(mkdtempSync(join(tmpdir(), 'fh-up-')), 'testbild.jpg');
    writeFileSync(jpeg, Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64'));
    await ad.setInputFiles('form[data-submit=media-upload] input[name=file]', jpeg);
    await ad.fill('form[data-submit=media-upload] input[name=title]', 'Fettfilter einsetzen (Testbild)');
    await ad.fill('form[data-submit=media-upload] input[name=source]', 'Testbild E2E – kein Originalfoto');
    await ad.click('form[data-submit=media-upload] button');
    await ad.locator('.media-item', { hasText: 'Fettfilter einsetzen' }).waitFor();
    const item = ad.locator('.media-item', { hasText: 'Fettfilter einsetzen' }).first();
    await item.locator('input[name=no_people]').check();
    await item.locator('button[value=approve]').click();
    await ad.locator('.media-item', { hasText: 'Fettfilter einsetzen' }).first().locator('.badge.ok', { hasText: 'freigegeben' }).waitFor({ timeout: 15000 }).catch(async (e) => { throw new Error('Freigabe nicht sichtbar: ' + (await ad.locator('.flash').allInnerTexts()).join(' / ')); });
    await shotFull(ad, '99-medienverwaltung');
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=shift_lead_halle]');
    await e.locator('a.tab[href="#/shift"]').waitFor(); // erst angemeldet, dann navigieren
    await nav(e, '#/oil');
    await e.locator('.fryer .meta b', { hasText: 'Druckfritteuse' }).first().waitFor({ timeout: 15000 }).catch(() => { throw new Error('Fritteusen-Typ nicht sichtbar'); });
    await e.locator('.fryer .banner.danger').first().waitFor();
    await shotFull(e, '100-fritteuse-geraetegenau');
  });


  // --- Betrieb: Melden & Prüfen, Störungen, Tagesbericht, Inspektion, HACCP, Wartung, Warenverlust ---
  await step('Mitarbeiter: Melden & Prüfen – Warenverlust erfassen, Ware sperren, Gerät defekt', async () => {
    const e = await newPage();
    await e.goto(D + '/');
    await e.click('[data-persona=employee_halle]');
    await e.locator('.period-tiles').waitFor();
    await e.click('a.tool-btn[href="#/report"]');
    await e.locator('.more-grid a[href="#/waste"]').waitFor();
    await shot(e, '84-melden-pruefen');
    await e.click('.more-grid a[href="#/waste"]');
    await e.selectOption('form[data-submit=waste-entry] select[name=item_id]', { index: 1 });
    await e.fill('form[data-submit=waste-entry] input[name=qty]', '2');
    await e.selectOption('form[data-submit=waste-entry] select[name=reason]', 'dropped');
    await e.click('form[data-submit=waste-entry] button.primary');
    await e.locator('.flash.ok').waitFor();
    await shotFull(e, '85-warenverlust-erfassen');
    await nav(e, '#/hold');
    await e.fill('form[data-submit=hold] input[name=item_name]', 'DEMO Hähnchen (fiktiv)');
    await e.fill('form[data-submit=hold] input[name=reason]', 'Kühlung zu warm (fiktiv)');
    await e.click('form[data-submit=hold] button.primary');
    await e.locator('.flash.warn').waitFor();
    await nav(e, '#/devices');
    await e.locator('a.task-row').first().click();
    await e.fill('form[data-submit=device-defect] textarea', 'Tür schließt nicht (fiktiv)');
    await e.setInputFiles('input[data-purpose=problem]', photoPath);
    await e.locator('.photo-field.ready').waitFor();
    await e.check('form[data-submit=device-defect] input[name=safety]');
    await shotFull(e, '86-geraet-defekt');
    await e.click('form[data-submit=device-defect] button.primary');
    await e.locator('.flash.error').waitFor();
  });

  await step('Leitung: Störung zuweisen, Tagesbericht, HACCP-Sperre entscheiden, Inspektion, Wartung, Warenverlust', async () => {
    const mg = await newPage();
    await mg.goto(D + '/');
    await mg.click('[data-persona=manager_halle]');
    await mg.locator('header.top').waitFor();
    await nav(mg, '#/manage/problems');
    await mg.locator('form[data-submit=problem-edit]').first().waitFor();
    await mg.selectOption('form[data-submit=problem-edit] select[name=priority] >> nth=0', 'high');
    await mg.click('form[data-submit=problem-edit] button >> nth=0');
    await mg.locator('.flash.ok').waitFor();
    await shotFull(mg, '87-stoerungen');
    await nav(mg, '#/manage/dayreport');
    await mg.locator('details.person').first().waitFor();
    await shotFull(mg, '88-tagesbericht');
    await nav(mg, '#/manage/haccp');
    await mg.locator('form[data-submit=hold-decide]').first().waitFor();
    await shotFull(mg, '89-haccp-sperre');
    await mg.fill('form[data-submit=hold-decide] input[name=correction] >> nth=0', 'Temperatur nicht nachweisbar, entsorgt (fiktiv)');
    await mg.click('form[data-submit=hold-decide] button[value=disposed] >> nth=0');
    await mg.locator('.flash.ok').waitFor();
    await nav(mg, '#/manage/inspect');
    await mg.click('form[data-submit=insp-new] button');
    await mg.locator('form[data-submit=insp-save] fieldset').first().waitFor();
    for (const f of await mg.locator('form[data-submit=insp-save] fieldset').all()) await f.locator('input[value=ok]').check();
    const last = mg.locator('form[data-submit=insp-save] fieldset').last();
    await last.locator('input[value=fail]').check();
    await last.locator('input[type=text], input:not([type])').last().fill('Thermotasche verschmutzt (fiktiv)');
    await mg.click('form[data-submit=insp-save] button[value=finish]');
    await mg.locator('.flash', { hasText: 'Score' }).waitFor();
    await shotFull(mg, '90-inspektion');
    await nav(mg, '#/manage/devices');
    await mg.locator('a.device-row').first().waitFor();
    await mg.locator('a.device-row.blocked').first().click();
    await mg.locator('form[data-submit=device-unblock]').waitFor();
    await shotFull(mg, '91-wartung-geraet');
    await nav(mg, '#/manage/waste/day');
    await mg.locator('.stats').waitFor();
    await shotFull(mg, '92-warenverlust-leitung');
  });

  await step('Betreiber: Übersicht aller Filialen im Vergleich', async () => {
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await ad.locator('header.top').waitFor();
    await nav(ad, '#/manage/ops');
    await ad.locator('.ops-branch').nth(1).waitFor();
    assert.equal(await ad.locator('.ops-branch').count(), 2);
    await shotFull(ad, '93-betreiber-uebersicht');
  });

  await step('Betreiber: Gesellschaft anlegen; Filialwechsel wird abgelehnt, solange ein Konto in beiden Gesellschaften wäre', async () => {
    const ad = await newPage();
    await ad.goto(D + '/');
    await ad.click('[data-persona=admin]');
    await ad.locator('header.top').waitFor();
    await nav(ad, '#/manage/users');
    await ad.locator('.company-card').first().waitFor();
    assert.equal(await ad.locator('.company-card').count(), 1);
    await ad.fill('form[data-submit=company-new] input[name=name]', 'Franchise Test GmbH (fiktiv)');
    await ad.selectOption('form[data-submit=company-new] select[name=kind]', 'franchise');
    await ad.click('form[data-submit=company-new] button');
    await ad.locator('.company-card', { hasText: 'Franchise Test GmbH (fiktiv)' }).waitFor();
    assert.equal(await ad.locator('.company-card').count(), 2);
    await ad.selectOption('form[data-submit=branch-company] select[name=branch_id]', { label: 'Leuna (Gesellschaft 1)' });
    await ad.selectOption('form[data-submit=branch-company] select[name=company_id]', { label: 'Franchise Test GmbH (fiktiv)' });
    await ad.click('form[data-submit=branch-company] button');
    await ad.locator('.flash.error', { hasText: 'zwei Gesellschaften' }).waitFor();
    await ad.locator('#companies').scrollIntoViewIfNeeded();
    await shotFull(ad, '94-gesellschaften');
    assert.deepEqual(ad.errors, [], 'JavaScript-Fehler: ' + ad.errors.join('; '));
  });

  // --- Produktion: keine Demo, keine Umgehung ---
  const pr = await newPage();
  await step('Produktion: nur Anmeldung, keine Demo-Buttons, keine Standardkonten', async () => {
    await pr.goto('http://127.0.0.1:3932/');
    await pr.locator('form[data-submit=login]').waitFor();
    assert.equal(await pr.locator('[data-persona]').count(), 0);
    await pr.locator('text=Noch kein Betreiber-Konto').waitFor();
    await shot(pr, '24-produktion-login');
    await pr.fill('input[name=username]', 'demo.admin');
    await pr.fill('input[name=password]', 'irgendwas');
    await pr.click('form[data-submit=login] button');
    await pr.locator('.flash.error').waitFor();
    const r = await pr.evaluate(() => fetch('/api/demo/session', { method: 'POST', headers: { 'x-fh-request': '1', 'content-type': 'application/json' }, body: '{"persona":"admin"}' }).then((x) => x.status));
    assert.equal(r, 404);
  });

  await step('Offline: keine falsche Erfolgsmeldung', async () => {
    const o = await newPage();
    await o.goto(D + '/');
    await o.click('[data-persona=employee_leuna]');
    await o.locator('.task-title').waitFor();
    await o.context().setOffline(true);
    await done(o);
    await o.locator('.flash.error', { hasText: 'NICHT gespeichert' }).waitFor();
    assert.equal(await o.locator('.flash.ok').count(), 0);
    assert.equal(await o.locator('.done-btn').count(), 1, 'Aufgabe bleibt sichtbar');
    assert.equal(await o.locator('#offline-banner').isVisible(), true);
    await shot(o, '25-offline-nicht-gespeichert');
    await o.context().setOffline(false);
    await done(o);
    await o.locator('.flash.ok').waitFor();
  });
} finally {
  await browser.close();
  demo.kill(); prod.kill();
}

const failed = results.filter((r) => r[0] === '❌');
writeFileSync(join(root, 'docs', 'E2E_RESULTS.md'), `# End-to-End-Ergebnis\n\nAusgeführt: ${new Date().toISOString()} · Chrome · Handy-Ansicht 390×844\n\n${results.map((r) => `- ${r[0]} ${r[1]}${r[2] ? ` – ${r[2]}` : ''}`).join('\n')}\n\n**${results.length - failed.length} von ${results.length} bestanden.** Screenshots: \`docs/screenshots/\`\n`);
console.log(`\n${results.length - failed.length}/${results.length} bestanden`);
process.exit(failed.length ? 1 : 0);
