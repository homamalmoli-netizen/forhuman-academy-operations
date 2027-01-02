// Startpunkt. Produktion: DATABASE_FILE + UPLOAD_DIR setzen. Demo: DEMO_MODE=1 (immer In-Memory, isoliert).
import { officeSignFromEnv } from './office-sign.js';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { openDb } from './db.js';
import { createApp, purgeExpiredMedia } from './app.js';
import { runReminders } from './inventory.js';
import { runControlReminders } from './controls.js';
import { runDailyReports } from './reports.js';
import { escalateProblems } from './incidents.js';
import { remindMaintenance } from './maintenance.js';
import { escalateLeaderControl } from './quality.js';
import { registrationMailer, pruneRegistrations } from './registration.js';
import { seedBase, seedDemo } from './seed.js';
import { deleteExpiredAccounts } from './account-expiry.js';
import { sweepForgotten } from './work-time.js';
import { remindOrphans } from './complaints.js';
import { runFileDeletions } from './file-deletion.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const demo = process.env.DEMO_MODE === '1';
const port = Number(process.env.PORT || (demo ? 3001 : 3000));

let db, uploadDir;
if (demo) {
  // Demo ist von Produktion getrennt: eigene In-Memory-Datenbank, eigener temporärer Upload-Ordner.
  db = openDb(':memory:');
  seedDemo(db);
  uploadDir = mkdtempSync(join(tmpdir(), 'fh-demo-uploads-'));
} else {
  if (!process.env.DATABASE_FILE || !process.env.UPLOAD_DIR) {
    console.error('DATABASE_FILE und UPLOAD_DIR müssen gesetzt sein (außerhalb des Web-Verzeichnisses). Siehe docs/DEPLOYMENT.md');
    process.exit(1);
  }
  db = openDb(process.env.DATABASE_FILE);
  seedBase(db);
  uploadDir = process.env.UPLOAD_DIR;
}

const handler = createApp({
  db, demo, uploadDir,
  publicDir: join(root, 'public'), sharedDir: join(root, 'shared'),
  trustedHosts: (process.env.TRUSTED_QR_HOSTS || 'metro.de').split(',').map((s) => s.trim()).filter(Boolean),
  cookieSecure: process.env.COOKIE_SECURE === '1',
  // In der öffentlichen Demo (jeder bekommt dort eine Admin-Sitzung) gibt es nie eine echte Verbindung zum Office
  officeSign: demo ? null : officeSignFromEnv(),
  registrationMail: registrationMailer(process.env, demo),
  // In der öffentlichen Demo (jeder ist Admin) gibt es keine POS-Anbindung
  pos: demo ? {} : { secret: process.env.POS_KEY_SECRET },
  // … und keine Verbindung zur ForHuman Zentrale und damit keine KI
  control: demo ? {} : { env: process.env, secret: process.env.POS_KEY_SECRET },
  log: (lvl, e) => console.error(new Date().toISOString(), lvl, e),
});

if (!demo) {
  purgeExpiredMedia(db, uploadDir);
  pruneRegistrations(db);
  setInterval(() => pruneRegistrations(db), 24 * 3600e3).unref();
  setInterval(() => purgeExpiredMedia(db, uploadDir), 24 * 3600e3).unref();
  // Gesperrte Konten nach 90 Tagen löschen
  const accountRun = () => { try { deleteExpiredAccounts(db, uploadDir); } catch (e) { console.error('accounts', e?.name); } };
  accountRun();
  setInterval(accountRun, 24 * 3600e3).unref();
  // Nicht beendete Arbeitszeiten stündlich als ungeklärt melden
  setInterval(() => { try { sweepForgotten(db); } catch (e) { console.error('time', e?.name); } try { remindOrphans(db); } catch (e) { console.error('complaints', e?.name); } }, 3600e3).unref();
  // Fehlgeschlagene Dateilöschungen stündlich wiederholen
  setInterval(() => { try { runFileDeletions(db, uploadDir); } catch (e) { console.error('files', e?.name); } }, 3600e3).unref();
  // POS-Abgleich alle 15 Minuten (nur eingeschaltete Gesellschaften)
  const posRun = () => handler.posAuto().catch((e) => console.error('pos', e?.name));
  setTimeout(posRun, 30e3).unref();
  setInterval(posRun, 15 * 60e3).unref();
}

// Erinnerungen regelmäßig prüfen (Inventur fällig/überfällig, offene Pflichtschulungen)
const reminderRun = () => { for (const b of db.prepare('SELECT id FROM branches WHERE active = 1').all()) { try { runReminders(db, b.id); } catch (e) { console.error('reminder', e); } } };
reminderRun();
setInterval(reminderRun, 10 * 60e3).unref(); // alle 10 Minuten (Fristen 17:00 / 23:00)
// Kontrolllisten: Erinnerungsstufen (−10 / 0 / +5 / +10 Minuten) brauchen einen Minutentakt; Zustand liegt in der Datenbank (übersteht Neustarts)
const ctlNotify = (d, branchId, kind, message, ref, userId = null, audience = 'manager') =>
  d.prepare('INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, user_id, audience) VALUES (?,?,?,?,?,?)').run(branchId, kind, message, ref, userId, audience).changes;
const controlRun = () => { for (const b of db.prepare('SELECT id FROM branches WHERE active = 1').all()) { try { runControlReminders(db, b.id, new Date(), ctlNotify); } catch (e) { console.error('control', e); } } };
controlRun();
setInterval(controlRun, 60e3).unref();
// Tagesbericht nach Tagesabschluss und Eskalation überfälliger/kritischer Störungen
const opsRun = () => {
  try { runDailyReports(db, new Date(), ctlNotify); } catch (e) { console.error('report', e); }
  for (const b of db.prepare('SELECT id FROM branches WHERE active = 1').all()) { try { escalateProblems(db, b.id, new Date(), ctlNotify); remindMaintenance(db, b.id, ctlNotify); escalateLeaderControl(db, b.id, new Date(), ctlNotify); } catch (e) { console.error('escalate', e); } }
};
opsRun();
setInterval(opsRun, 5 * 60e3).unref();

createServer(handler).listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log(`ForHuman Academy & Operations ${demo ? 'DEMO (fiktive Daten, In-Memory)' : 'PRODUKTION'} auf Port ${port}`);
});
