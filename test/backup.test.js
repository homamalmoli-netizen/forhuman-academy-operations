import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync, mkdirSync, readFileSync, existsSync, chownSync, chmodSync, statSync } from 'node:fs';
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

test('Restore: Eigentümer und Rechte bleiben, letzte Einträge (-wal) bleiben in der Sicherheitskopie, Fehler ändert nichts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-restore-'));
  const file = join(dir, 'app.db'), up = join(dir, 'uploads'), log = join(dir, 'log'), hook = join(dir, 'hook.mjs');
  mkdirSync(join(up, 'b'), { recursive: true }); writeFileSync(join(up, 'b', 'a.jpg'), 'DEMO');
  const db = openDb(file); seedBase(db); db.close();
  const env = { ...process.env, DATABASE_FILE: file, UPLOAD_DIR: up };
  const target = execFileSync(process.execPath, ['--no-warnings', 'scripts/backup.js', join(dir, 'backups')], { env }).toString().trim();
  chmodSync(file, 0o600); chmodSync(up, 0o700); writeFileSync(`${file}-wal`, '');
  // Als root mit echtem fremdem Eigentümer. Ohne root darf das System das nicht: dann zählt, welche Zuordnung verlangt wird.
  const root = process.getuid?.() === 0;
  if (root) for (const f of [file, up, join(up, 'b'), join(up, 'b', 'a.jpg')]) chownSync(f, 12345, 12346);
  const want = root ? [12345, 12346] : [statSync(file).uid, statSync(file).gid];
  writeFileSync(hook, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const real = fs.lchownSync;
fs.lchownSync = (p, u, g) => { if (process.env.FAIL) throw Object.assign(new Error('nicht erlaubt'), { code: 'EPERM' }); fs.appendFileSync(${JSON.stringify(log)}, p + ' ' + u + ':' + g + '\\n'); real(p, u, g); };
syncBuiltinESMExports();`);
  const restore = (extra = {}) => execFileSync(process.execPath, ['--no-warnings', '--import', hook, 'scripts/restore.js', target, '--ja'], { env: { ...env, ...extra }, stdio: 'pipe' });

  const before = readdirSync(dir).sort();
  assert.throws(() => restore({ FAIL: '1' }), /unverändert[\s\S]*sudo/);
  assert.deepEqual(readdirSync(dir).sort(), before, 'bei Fehler: nichts umbenannt, keine Reste');

  restore();
  for (const f of [file, up, join(up, 'b'), join(up, 'b', 'a.jpg')]) { const s = statSync(f); assert.deepEqual([s.uid, s.gid], want, f); }
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 6, 'Datenbank, Fotoordner, Unterordner, Foto, Kopie der alten Datenbank und -wal'); for (const l of lines) assert.ok(l.endsWith(` ${want.join(':')}`), l);
  assert.equal(statSync(file).mode & 0o777, 0o600); assert.equal(statSync(up).mode & 0o777, 0o700);
  const names = readdirSync(dir);
  assert.ok(names.some((f) => /^app\.db\.vor-restore-.*-wal$/.test(f))); assert.equal(names.includes('app.db-wal'), false);
  assert.equal(names.some((f) => f.includes('.neu-')), false);
});

test('Restore: harter Abbruch an jeder Stelle, dann zweiter Lauf: alte Datenbank, -wal und Fotos bleiben zusammen', { timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-abbruch-'));
  const src = join(dir, 'backup'), hook = join(dir, 'hook.mjs');
  mkdirSync(join(src, 'uploads'), { recursive: true }); writeFileSync(join(src, 'uploads', 'a.jpg'), 'BACKUP');
  const node = (...a) => spawnSync(process.execPath, ['--no-warnings', ...a], { encoding: 'utf8' });
  const js = (code, ...a) => node('-e', `const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(process.argv[1]); ${code}`, ...a);
  const schema = 'CREATE TABLE users (n TEXT); CREATE TABLE branches (n TEXT); CREATE TABLE task_occurrences (n TEXT);';
  js(`d.exec("${schema} INSERT INTO users VALUES ('BACKUP')"); d.close()`, join(src, 'app.db'));
  const read = (f) => js("console.log(d.prepare('SELECT n FROM users').all().map((x) => x.n).join()); d.close()", f).stdout.trim();
  // Beendet den Prozess hart vor der N-ten verändernden Dateiaktion
  writeFileSync(hook, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
let n = 0;
for (const f of ['renameSync', 'rmSync', 'copyFileSync', 'cpSync', 'writeFileSync', 'lchownSync', 'chmodSync']) { const real = fs[f]; fs[f] = (...a) => { if (++n === Number(process.env.KILL)) process.kill(process.pid, 'SIGKILL'); return real(...a); }; }
syncBuiltinESMExports();`);
  let kills = 0;
  for (let k = 1; ; k++) {
    const data = join(dir, `d${k}`), file = join(data, 'app.db'), up = join(data, 'uploads');
    mkdirSync(up, { recursive: true }); writeFileSync(join(up, 'a.jpg'), 'ALT');
    js(`d.exec("PRAGMA journal_mode=WAL; ${schema}"); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.exec("INSERT INTO users VALUES ('LETZTER')"); process.kill(process.pid, 'SIGKILL')`, file);
    assert.ok(statSync(`${file}-wal`).size > 0);
    const env = { ...process.env, DATABASE_FILE: file, UPLOAD_DIR: up };
    const go = (KILL) => spawnSync(process.execPath, ['--no-warnings', '--import', hook, 'scripts/restore.js', src, '--ja'], { env: { ...env, KILL }, encoding: 'utf8' });
    const first = go(String(k)); if (first.signal === 'SIGKILL') { kills++; const second = go('0'); assert.equal(second.status, 0, `Abbruch ${k}: ${second.stderr}`); } else assert.equal(first.status, 0, first.stderr);
    const names = readdirSync(data), info = `Abbruch ${k}: ${names.join(' ')}`;
    assert.equal(read(file), 'BACKUP', info); assert.equal(readFileSync(join(up, 'a.jpg'), 'utf8'), 'BACKUP', info);
    assert.deepEqual(names.filter((f) => /\.neu-|laeuft/.test(f)), [], info);
    // Jede Kopie ist für sich vollständig; die mit den letzten Einträgen hat unter demselben Zeitstempel auch die alten Fotos
    const sets = names.filter((f) => /^app\.db\.vor-restore-.*Z$/.test(f)).map((f) => [f.replace('app.db.vor-restore-', ''), read(join(data, f))]);
    for (const [s, v] of sets) assert.ok(v === 'LETZTER' || v === 'BACKUP', `${info}: Kopie ${s} unvollständig („${v}“)`);
    assert.ok(sets.some(([s, v]) => { const f = join(data, `uploads.vor-restore-${s}`, 'a.jpg'); return v === 'LETZTER' && existsSync(f) && readFileSync(f, 'utf8') === 'ALT'; }), info);
    if (first.signal !== 'SIGKILL') break;
  }
  assert.ok(kills >= 8, `nur ${kills} Abbruchstellen geprüft`);
});
