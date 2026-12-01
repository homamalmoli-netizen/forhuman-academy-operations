import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';
import { seedBase } from '../server/seed.js';

test('Backup und Restore: Datenbank und Fotos, Prüfung vor dem Überschreiben, Sicherheitskopie', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-backup-'));
  const file = join(dir, 'app.db'), up = join(dir, 'uploads'), out = join(dir, 'backups');
  mkdirSync(up); writeFileSync(join(up, 'a.jpg'), 'DEMO');
  let db = openDb(file); seedBase(db);
  db.prepare("INSERT INTO branches (code, name) VALUES ('demo-a', 'DEMO vor Backup')").run(); db.close();
  const env = { ...process.env, DATABASE_FILE: file, UPLOAD_DIR: up };
  const target = execFileSync(process.execPath, ['--no-warnings', 'scripts/backup.js', out], { env }).toString().trim();
  assert.ok(existsSync(join(target, 'app.db')) && existsSync(join(target, 'uploads', 'a.jpg')));
  db = openDb(file); db.prepare("INSERT INTO branches (code, name) VALUES ('demo-b', 'DEMO nach Backup')").run(); db.close();
  writeFileSync(join(up, 'a.jpg'), 'GEÄNDERT');
  // Ohne --ja nur Prüfung
  assert.match(execFileSync(process.execPath, ['--no-warnings', 'scripts/restore.js', target], { env }).toString(), /Integrität ok/);
  db = openDb(file); assert.ok(db.prepare("SELECT 1 FROM branches WHERE name = 'DEMO nach Backup'").get()); db.close();
  execFileSync(process.execPath, ['--no-warnings', 'scripts/restore.js', target, '--ja'], { env });
  db = openDb(file);
  assert.ok(db.prepare("SELECT 1 FROM branches WHERE name = 'DEMO vor Backup'").get());
  assert.equal(db.prepare("SELECT 1 FROM branches WHERE name = 'DEMO nach Backup'").get(), undefined);
  db.close();
  assert.equal(readFileSync(join(up, 'a.jpg'), 'utf8'), 'DEMO');
  assert.ok(readdirSync(dir).some((f) => f.startsWith('app.db.vor-restore-')));
  // Beschädigtes Backup wird abgelehnt
  const bad = join(dir, 'kaputt'); mkdirSync(bad); writeFileSync(join(bad, 'app.db'), 'kein sqlite');
  assert.throws(() => execFileSync(process.execPath, ['--no-warnings', 'scripts/restore.js', bad, '--ja'], { env, stdio: 'pipe' }));
});
