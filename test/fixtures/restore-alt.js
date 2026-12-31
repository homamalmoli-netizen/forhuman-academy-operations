// Wiederherstellung aus einem Backup-Ordner (von scripts/backup.js).
// Vorher den Dienst stoppen: systemctl stop forhuman-academy
// Aufruf: DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node scripts/restore.js /var/backups/forhuman/<zeitstempel> --ja
// Prüft das Backup (Integrität, Schema) und legt den aktuellen Stand vorher als Sicherheitskopie ab (*.vor-restore-<zeit>).
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, renameSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const [src, confirm] = process.argv.slice(2);
const file = process.env.DATABASE_FILE;
if (!src || !file) { console.error('Aufruf: DATABASE_FILE=… [UPLOAD_DIR=…] node scripts/restore.js <backupordner> --ja'); process.exit(1); }
const bdb = join(src, 'app.db');
if (!existsSync(bdb)) { console.error('Im Backup-Ordner fehlt app.db'); process.exit(1); }
const check = new DatabaseSync(bdb, { readOnly: true });
const ok = check.prepare('PRAGMA integrity_check').get();
const users = check.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type = 'table' AND name IN ('users','branches','task_occurrences')").get().c;
const version = check.prepare('PRAGMA user_version').get().user_version;
check.close();
if (Object.values(ok)[0] !== 'ok' || users !== 3) { console.error('Backup ist beschädigt oder keine ForHuman-Datenbank.'); process.exit(1); }
console.log(`Backup geprüft: Integrität ok, Schema-Version ${version}.`);
if (confirm !== '--ja') { console.log('Zum Wiederherstellen mit --ja aufrufen (Dienst vorher stoppen).'); process.exit(0); }
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
if (existsSync(file)) renameSync(file, `${file}.vor-restore-${stamp}`);
for (const ext of ['-wal', '-shm']) if (existsSync(file + ext)) rmSync(file + ext);
copyFileSync(bdb, file);
if (process.env.UPLOAD_DIR && existsSync(join(src, 'uploads'))) {
  if (existsSync(process.env.UPLOAD_DIR)) renameSync(process.env.UPLOAD_DIR, `${process.env.UPLOAD_DIR}.vor-restore-${stamp}`);
  cpSync(join(src, 'uploads'), process.env.UPLOAD_DIR, { recursive: true });
}
console.log('Wiederhergestellt. Dienst starten: systemctl start forhuman-academy');
