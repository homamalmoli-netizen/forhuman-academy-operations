// Update auf einen vorhandenen, gefüllten Datenbestand: Der Dienst muss starten, nichts darf verloren gehen, Verknüpfungen bleiben geprüft.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { openDb } from '../server/db.js';

const HAUPTSTAND = 30; // Schema des Hauptstands vor der Zusammenführung vom 31.12.2026
function gefuellt(file, upTo) {
  const db = openDb(file, { upTo });
  db.exec(`INSERT INTO branches (id, code, name) VALUES (1,'a','Filiale A (fiktiv)'),(2,'b','Filiale B (fiktiv)');
    INSERT INTO users (id, username, display_name, active, is_admin) VALUES (1,'chef','Chef (fiktiv)',1,1),(2,'ada','Ada (fiktiv)',1,0),(3,'alt','Alt (fiktiv)',0,0);
    INSERT INTO memberships (user_id, branch_id, role) VALUES (2,1,'employee'),(2,2,'employee'),(3,2,'manager');
    INSERT INTO notifications (branch_id, kind, message) VALUES (1,'x','Meldung');
    INSERT INTO items (id, name, unit, category, daily_count, meat) VALUES (900,'Fleisch (fiktiv)','kg','Fleisch',1,1);
    INSERT INTO daily_counts (id, branch_id, work_date, shift, deadline, status, submitted_by, submitted_at, on_time) VALUES (1,1,'2026-12-01','early','17:00','submitted',2,'2026-12-01T10:00:00.000Z',1);
    INSERT INTO daily_count_lines (count_id, item_id, counted, counted_by) VALUES (1,900,5,2);
    INSERT INTO audit_log (actor_id, branch_id, action, entity) VALUES (2,1,'test','x');`);
  db.close();
}
for (const von of [HAUPTSTAND, HAUPTSTAND + 1, HAUPTSTAND + 3]) {
  test(`gefüllte Datenbank auf Stand ${von} läuft bis zum neuesten Stand durch`, () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fh-mig-')), 'app.db'); gefuellt(file, von);
    for (let i = 0; i < 2; i++) { // zweiter Start ändert nichts mehr
      const db = openDb(file);
      assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'Fremdschlüssel sind im Betrieb an'); assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0); assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(db.prepare('SELECT id, company_id FROM branches ORDER BY id').all().map((r) => ({ ...r })), [{ id: 1, company_id: 1 }, { id: 2, company_id: 1 }]);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM memberships').get().n, 3); assert.equal(db.prepare('SELECT counted FROM daily_count_lines').get().counted, 5); assert.equal(db.prepare('SELECT COUNT(*) n FROM audit_log').get().n, 1);
      const alt = db.prepare('SELECT deactivated_at FROM users WHERE id = 3').get().deactivated_at; assert.ok(Date.now() - Date.parse(alt) < 60_000, 'Löschfrist alter Sperren beginnt erst mit dem Update');
      assert.throws(() => db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (99,1,'employee')").run(), /FOREIGN KEY/);
      db.close();
    }
  });
}
test('verletzte Verknüpfung: Schritt wird zurückgenommen, der Start bricht ab', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'fh-mig-')), 'app.db'); gefuellt(file, HAUPTSTAND);
  let db = openDb(file, { upTo: HAUPTSTAND }); db.exec("PRAGMA foreign_keys = OFF; INSERT INTO memberships (user_id, branch_id, role) VALUES (77,1,'employee')"); db.close();
  assert.throws(() => openDb(file), /Verknüpfung verletzt/);
  db = openDb(file, { upTo: HAUPTSTAND }); assert.equal(db.prepare('SELECT version FROM schema_version').get().version, HAUPTSTAND); db.close();
});
test('zwei Prozesse starten gleichzeitig beim Update: beide laufen, Schema ist einmal angewendet', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'fh-mig-')), 'app.db'); gefuellt(file, HAUPTSTAND);
  const start = () => new Promise((ok) => { const p = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `import { openDb } from ${JSON.stringify(new URL('../server/db.js', import.meta.url).href)}; openDb(process.argv[1]).close();`, file]); let err = ''; p.stderr.on('data', (d) => { err += d; }); p.on('close', (code) => ok({ code, err })); });
  assert.deepEqual(await Promise.all([start(), start(), start()]), Array(3).fill({ code: 0, err: '' }));
  const db = openDb(file); assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_version').get().n, 1); assert.equal(db.prepare('SELECT COUNT(*) n FROM memberships').get().n, 3); db.close();
});

test('Gesellschaftswechsel vor dem Update: Codes der alten Leitung verfallen, Codes der eigenen Leitung und des Betreibers bleiben', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-home-')), file = join(dir, 'a.db'); let db = openDb(file, { upTo: 39 });
  db.exec(`INSERT INTO companies (id, name) VALUES (2, 'B (fiktiv)'); INSERT INTO branches (id, code, name, company_id) VALUES (901, 'x-a', 'A', 1), (902, 'x-b', 'B', 2);
    INSERT INTO users (id, username, display_name, is_admin) VALUES (901, 'x.betreiber', 'F', 1), (902, 'x.leitung.a', 'F', 0), (903, 'x.gewechselt', 'F', 0), (904, 'x.bleibt', 'F', 0), (905, 'x.ohne', 'F', 0);
    INSERT INTO memberships (user_id, branch_id, role) VALUES (902, 901, 'manager'), (903, 902, 'employee'), (904, 901, 'employee');
    INSERT INTO invites (user_id, code_hash, purpose, created_by, expires_at) VALUES (903, 'a', 'reset', 902, '2999-01-01'), (903, 'b', 'reset', 901, '2999-01-01'), (904, 'c', 'invite', 902, '2999-01-01'), (905, 'd', 'invite', 902, '2999-01-01');
    INSERT INTO audit_log (actor_id, branch_id, action, entity, entity_id) VALUES (902, 901, 'create_account', 'user', 904);`);
  db.close(); db = openDb(file, { upTo: 40 });
  assert.deepEqual(db.prepare('SELECT code_hash c FROM invites WHERE used_at IS NULL ORDER BY c').all().map((r) => r.c), ['b', 'c']);
  assert.deepEqual(db.prepare('SELECT home_company_id h FROM users WHERE id BETWEEN 902 AND 905 ORDER BY id').all().map((r) => r.h), [1, 2, 1, null]); db.close();
  // Migration 41/42: Wer schon gewechselt hat, braucht in jedem Fall einen ganz neuen Code; das belegte Konto behält seinen
  db = openDb(file); assert.deepEqual(db.prepare('SELECT code_hash c FROM invites WHERE used_at IS NULL ORDER BY c').all().map((r) => r.c), ['c']); db.close();
});
