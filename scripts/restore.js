// Wiederherstellung aus einem Backup-Ordner (von scripts/backup.js).
// Vorher den Dienst stoppen: systemctl stop forhuman-academy
// Aufruf: DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node scripts/restore.js /var/backups/forhuman/<zeitstempel> --ja
// Prüft das Backup (Integrität, Schema) und legt den aktuellen Stand vorher als Sicherheitskopie ab (*.vor-restore-<zeit>).
// Eigentümer und Rechte von Datenbank und Fotos bleiben erhalten.
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, renameSync, cpSync, rmSync, statSync, chmodSync, lchownSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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
// Eigentümer und Rechte wie vorher: Als root (sudo) kopiert, gehörte die Datenbank sonst root und die App könnte nichts mehr speichern.
// Gibt es das Ziel noch nicht, zählt der Eigentümer des Ordners darüber.
const like = (target) => { const s = statSync(existsSync(target) ? target : dirname(target)); return { uid: s.uid, gid: s.gid, mode: existsSync(target) ? s.mode & 0o777 : null }; };
const own = (p, o) => lchownSync(p, o.uid, o.gid);
const up = process.env.UPLOAD_DIR && existsSync(join(src, 'uploads')) ? resolve(process.env.UPLOAD_DIR) : null;
const newDb = `${file}.neu-${stamp}`, newUp = up && `${up}.neu-${stamp}`;
// Erst alles fertig danebenlegen, dann umbenennen: Schlägt Kopieren oder Zuordnen fehl, bleibt der aktuelle Stand unberührt.
try {
  const o = like(file);
  copyFileSync(bdb, newDb); own(newDb, o); if (o.mode !== null) chmodSync(newDb, o.mode);
  if (up) {
    const u = like(up);
    cpSync(join(src, 'uploads'), newUp, { recursive: true });
    for (const f of readdirSync(newUp, { recursive: true })) own(join(newUp, f), u);
    own(newUp, u); if (u.mode !== null) chmodSync(newUp, u.mode);
  }
} catch (e) {
  rmSync(newDb, { force: true }); if (up) rmSync(newUp, { recursive: true, force: true });
  console.error(`Nicht wiederhergestellt, der aktuelle Stand ist unverändert: ${e.message}${e.code === 'EPERM' ? ' – bitte mit sudo starten.' : ''}`); process.exit(1);
}
const old = `${file}.vor-restore-${stamp}`;
if (existsSync(file)) renameSync(file, old);
// -wal gehört zur alten Datenbank (letzte Einträge) und bleibt deshalb bei der Sicherheitskopie
for (const ext of ['-wal', '-shm']) if (existsSync(file + ext)) renameSync(file + ext, old + ext);
renameSync(newDb, file);
if (up) {
  if (existsSync(up)) renameSync(up, `${up}.vor-restore-${stamp}`);
  renameSync(newUp, up);
}
console.log('Wiederhergestellt. Dienst starten: systemctl start forhuman-academy');
