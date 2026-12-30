// Update einer vorhandenen, gefüllten Datenbank vom Stand 30 (Hauptstand vor den Gesellschaften) auf den heutigen Stand
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';

const schema = (db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();

test('Update mit vorhandenen Filialen und Konten: Daten bleiben, Filialen gehören zur Gesellschaft 1, Sperren greifen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-mig-')), file = join(dir, 'a.db');
  try {
    const alt = openDb(file, { upTo: 30 });
    alt.exec("INSERT INTO branches (id, code, name) VALUES (1, 'A', 'Filiale A'), (2, 'B', 'Filiale B')");
    const add = alt.prepare('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)');
    add.run(1, 'eins', 'Person Eins', 'x'); add.run(2, 'zwei', 'Person Zwei', 'x');
    alt.exec("INSERT INTO memberships (user_id, branch_id, role) VALUES (1, 1, 'employee'), (1, 2, 'employee'), (2, 2, 'employee')");
    const vorher = alt.prepare('SELECT * FROM memberships ORDER BY user_id, branch_id').all();
    assert.equal(alt.prepare('SELECT version FROM schema_version').get().version, 30);
    alt.close();

    const db = openDb(file), leer = openDb();
    assert.deepEqual(db.prepare('SELECT version FROM schema_version').get(), leer.prepare('SELECT version FROM schema_version').get());
    assert.deepEqual(schema(db), schema(leer)); // aktualisiert = neu angelegt
    assert.deepEqual(db.prepare('SELECT id, name, company_id FROM branches ORDER BY id').all().map((b) => ({ ...b })), [{ id: 1, name: 'Filiale A', company_id: 1 }, { id: 2, name: 'Filiale B', company_id: 1 }]);
    assert.deepEqual(db.prepare('SELECT * FROM memberships ORDER BY user_id, branch_id').all(), vorher);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1); // Verweisprüfung läuft nach dem Update wieder
    assert.throws(() => db.exec('UPDATE branches SET company_id = 99 WHERE id = 2'), /company_mismatch|FOREIGN KEY/);
    db.exec("INSERT INTO companies (id, name, kind) VALUES (2, 'Gesellschaft 2', 'franchise'); INSERT INTO branches (id, code, name, company_id) VALUES (3, 'C', 'Filiale C', 2)");
    assert.throws(() => db.exec("INSERT INTO memberships (user_id, branch_id, role) VALUES (1, 3, 'employee')"), /company_mismatch/);
    db.close(); leer.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
