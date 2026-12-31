// Migration „Gesellschaften“ auf einer Datenbank mit Bestand. Nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, openDb } from '../server/db.js';

const AT = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE companies'));
const COLUMN = 'ALTER TABLE branches ADD COLUMN company_id INTEGER NOT NULL DEFAULT 1;';

// Datenbankdatei auf dem Stand genau vor der Gesellschaften-Migration
function before(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (0)');
  for (const m of MIGRATIONS.slice(0, AT)) db.exec(m);
  db.prepare('UPDATE schema_version SET version = ?').run(AT);
  return db;
}
function withFile(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'fh-mig-'));
  try { fn(join(dir, 'test.db')); } finally { rmSync(dir, { recursive: true, force: true }); }
}
function guarded(db) {
  db.prepare("INSERT INTO companies (id, name) VALUES (2, 'Franchise Test GmbH (fiktiv)')").run();
  assert.throws(() => db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('falsch', 'Falsch (fiktiv)', 99)").run());
  const id = Number(db.prepare("INSERT INTO branches (code, name, company_id) VALUES ('neu', 'Neu (fiktiv)', 2)").run().lastInsertRowid);
  assert.throws(() => db.prepare('UPDATE branches SET company_id = 99 WHERE id = ?').run(id));
  assert.throws(() => db.prepare('DELETE FROM companies WHERE id = 2').run());
  assert.throws(() => db.prepare('UPDATE companies SET id = 3 WHERE id = 2').run());
  assert.equal(db.prepare('SELECT company_id FROM branches WHERE id = ?').get(id).company_id, 2);
  db.prepare('UPDATE branches SET company_id = 1 WHERE id = ?').run(id);
  assert.equal(db.prepare('DELETE FROM companies WHERE id = 2').run().changes, 1, 'Gesellschaft ohne Filiale bleibt löschbar');
}

test('Update mit vorhandener Filiale, Mitarbeitern und Aufgaben: App-Datenbank startet, Daten bleiben', () => withFile((file) => {
  const old = before(file);
  old.exec(`INSERT INTO branches (id, code, name) VALUES (1, 'a', 'Filiale A (fiktiv)'), (2, 'b', 'Filiale B (fiktiv)');
    INSERT INTO users (id, username, display_name) VALUES (1, 'fiktiv.eins', 'Fiktiv Eins'), (2, 'fiktiv.zwei', 'Fiktiv Zwei');
    INSERT INTO memberships (user_id, branch_id, role) VALUES (1, 1, 'manager'), (1, 2, 'employee'), (2, 2, 'employee');`);
  const tpl = Number(old.prepare("INSERT INTO task_templates (branch_id, shift, position, title) VALUES (?,'open',1,'{}')").run(1).lastInsertRowid);
  old.prepare("INSERT INTO task_occurrences (template_id, branch_id, shift, work_date, position) VALUES (?,?,'open','2026-12-23',1)").run(tpl, 1);
  const tables = ['branches', 'users', 'memberships', 'task_templates', 'task_occurrences'];
  const count = (db) => tables.map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  const n = count(old);
  assert.ok(n.every((x) => x > 0));
  old.close();
  const db = openDb(file);
  try {
    assert.equal(db.prepare('SELECT version FROM schema_version').get().version, MIGRATIONS.length);
    assert.deepEqual(count(db), n);
    assert.deepEqual(db.prepare('SELECT company_id FROM branches ORDER BY id').all().map((b) => b.company_id), [1, 1]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    guarded(db);
  } finally { db.close(); }
  openDb(file).close(); // zweiter Start
}));

test('Testdatenbank, die die alte Fassung leer durchlaufen hat, startet weiter und bleibt geschützt', () => withFile((file) => {
  const old = before(file);
  assert.ok(MIGRATIONS[AT].includes(COLUMN));
  old.exec(MIGRATIONS[AT].replace(COLUMN, COLUMN.replace(';', ' REFERENCES companies(id);'))
    .replace(/CREATE TRIGGER (branches_company_exists|branches_company_exists_upd|companies_in_use|companies_in_use_upd) [\s\S]*?END;/g, ''));
  old.prepare('UPDATE schema_version SET version = ?').run(AT + 1);
  assert.equal(old.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%company_exists%'").get().n, 0);
  old.close();
  const db = openDb(file);
  try { guarded(db); } finally { db.close(); }
}));
