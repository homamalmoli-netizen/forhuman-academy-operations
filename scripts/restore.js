// Wiederherstellung aus einem Backup-Ordner (von scripts/backup.js).
// Vorher den Dienst stoppen: systemctl stop forhuman-academy
// Aufruf: DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node scripts/restore.js /var/backups/forhuman/<zeitstempel> --ja
// Prüft das Backup (Integrität, Schema) und legt den aktuellen Stand vorher als Sicherheitskopie ab (*.vor-restore-<zeit>).
// Eigentümer und Rechte von Datenbank und Fotos bleiben erhalten.
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, renameSync, cpSync, rmSync, statSync, chmodSync, lchownSync, readdirSync, readFileSync, writeFileSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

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
const neu = `${file}.neu-${stamp}`, newUp = up && `${up}.neu-${stamp}`;
// An „restore-laeuft“ erkennt docs/SERVER-ZUGANG.md (R3) diese sichere Fassung: Namen nicht ändern.
// Merker mit dem Zeitstempel der fertigen Sicherheitskopie. Gibt es ihn beim Start, wurde ein früherer Lauf beim Austauschen abgebrochen.
const marker = `${file}.restore-laeuft`;
const open = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : null;
const copy = (from, to, o) => { copyFileSync(from, to); own(to, o); if (o.mode !== null) chmodSync(to, o.mode); const h = openSync(to, 'r+'); fsyncSync(h); closeSync(h); };
// „.neu-…“ sind immer nur halbfertige Dateien dieses Skripts
const clean = () => { for (const p of [file, up]) if (p) for (const f of readdirSync(dirname(p))) if (f.startsWith(`${basename(p)}.neu-`)) rmSync(join(dirname(p), f), { recursive: true, force: true }); };
const hasDb = existsSync(file), hasWal = existsSync(`${file}-wal`) && (hasDb || !open);
// 1. Alles fertig danebenlegen, auch die Kopie des aktuellen Stands. Schlägt etwas fehl, bleibt der aktuelle Stand unberührt.
//    -wal gehört zur alten Datenbank: Der Server schließt sie beim Stoppen nicht, die letzten Einträge stehen oft nur dort.
try {
  clean();
  const o = like(file);
  copy(bdb, neu, o);
  if (hasDb) copy(file, `${neu}-alt`, o);
  if (hasWal) copy(`${file}-wal`, `${neu}-alt-wal`, o);
  if (up) {
    const u = like(up);
    cpSync(join(src, 'uploads'), newUp, { recursive: true });
    for (const f of readdirSync(newUp, { recursive: true })) own(join(newUp, f), u);
    own(newUp, u); if (u.mode !== null) chmodSync(newUp, u.mode);
  }
} catch (e) {
  clean();
  console.error(`Nicht wiederhergestellt, der aktuelle Stand ist unverändert: ${e.message}${e.code === 'EPERM' ? ' – bitte mit sudo starten.' : ''}`); process.exit(1);
}
// 2. Sicherheitskopie benennen, -wal zuerst: Gibt es die Datenbank-Kopie, ist sie vollständig. Erst danach wird etwas ausgetauscht.
const old = `${file}.vor-restore-${stamp}`;
if (hasWal) renameSync(`${neu}-alt-wal`, `${old}-wal`);
if (hasDb) renameSync(`${neu}-alt`, old);
if (!open) { writeFileSync(`${neu}-m`, `${stamp}\n`); renameSync(`${neu}-m`, marker); }
// 3. Austauschen. Bricht das ab, macht der nächste Lauf fertig; die alten Fotos behalten den Zeitstempel ihrer Datenbank.
if (up && existsSync(up)) {
  const first = open && `${up}.vor-restore-${open}`;
  renameSync(up, first && !existsSync(first) ? first : `${up}.vor-restore-${stamp}`);
}
for (const ext of ['', '-wal', '-shm']) rmSync(file + ext, { force: true });
if (up) renameSync(newUp, up);
renameSync(neu, file);
rmSync(marker);
console.log('Wiederhergestellt. Dienst starten: systemctl start forhuman-academy');
