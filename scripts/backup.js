// Konsistentes Backup im laufenden Betrieb: Datenbank per VACUUM INTO, Fotos als Kopie.
// Aufruf: DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node scripts/backup.js /var/backups/forhuman
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const file = process.env.DATABASE_FILE;
if (!dir || !file) { console.error('Aufruf: DATABASE_FILE=… [UPLOAD_DIR=…] node scripts/backup.js <zielordner>'); process.exit(1); }
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const target = join(dir, stamp);
mkdirSync(target, { recursive: true });
const db = new DatabaseSync(file);
db.exec(`VACUUM INTO '${join(target, 'app.db').replace(/'/g, "''")}'`);
db.close();
if (process.env.UPLOAD_DIR && existsSync(process.env.UPLOAD_DIR)) cpSync(process.env.UPLOAD_DIR, join(target, 'uploads'), { recursive: true });
console.log(target);
