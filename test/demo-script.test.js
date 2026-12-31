import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, existsSync, readFileSync, readdirSync, statSync, readlinkSync, renameSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Review 09.12. (PR #41, P0): Demo-Skript darf nur einen eigenen, markierten Demo-Ordner verändern.
// Geprüft wird die Ordnerprüfung allein (--check-path, ohne root, verändert nichts).
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'demo-update.sh');
const REPO = 'https://github.com/homamalmoli-netizen/forhuman-academy-operations.git';
const hasTools = spawnSync('bash', ['--version']).status === 0 && spawnSync('git', ['--version']).status === 0;

describe('Demo-Skript: nur eigener markierter Demo-Ordner', { skip: !hasTools && 'bash/git fehlt' }, () => {
  let base, units;
  const run = (dir, args = ['--check-path']) => spawnSync('bash', [SCRIPT, ...args], { env: { ...process.env, DEMO_DIR: dir, DEMO_UNIT_DIRS: units }, encoding: 'utf8' });
  const gitRepo = (dir, origin) => { mkdirSync(dir, { recursive: true }); execFileSync('git', ['init', '-q', dir]); execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]); };
  const markedDemo = (dir, origin = REPO) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, '.forhuman-demo'), 'forhuman-academy-demo v2\n'); gitRepo(join(dir, 'repo'), origin); };
  before(() => { base = realpathSync(mkdtempSync(join(tmpdir(), 'fh-demo-check-'))); units = join(base, 'units'); mkdirSync(units); });
  after(() => rmSync(base, { recursive: true, force: true }));

  test('neuer, noch nicht vorhandener Demo-Ordner ist erlaubt', () => {
    const r = run(join(base, 'forhuman-academy-demo'));
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /zulässig/);
  });

  test('fremder (produktiver) Checkout wird abgelehnt – auch wenn er wie ein Demo-Ordner heißt', () => {
    const prod = join(base, 'forhuman-academy-demo-prod');
    gitRepo(prod, REPO); // echter Checkout ohne Marker, z. B. falsch gesetztes DEMO_DIR
    const r = run(prod);
    assert.equal(r.status, 1); assert.match(r.stderr, /kein markierter Demo-Ordner/);
  });

  test('falscher Ordnername (z. B. Produktivordner) wird abgelehnt', () => {
    for (const d of [join(base, 'forhuman-academy'), join(base, 'pos'), '/opt', '/']) {
      const r = run(d);
      assert.equal(r.status, 1, d); assert.match(r.stderr, /Demo-Ordner|Ende/, d);
    }
  });

  test('relative Pfade, „..“ und Symlinks werden abgelehnt', () => {
    assert.match(run('forhuman-academy-demo').stderr, /absoluter Pfad/);
    assert.match(run(`${base}/x/../forhuman-academy-demo`).stderr, /„\.\.“/);
    const real = join(base, 'real'); mkdirSync(real);
    const link = join(base, 'link'); symlinkSync(real, link);
    assert.match(run(join(link, 'forhuman-academy-demo')).stderr, /Symlink/);
    const target = join(base, 'forhuman-academy-demo-target'); markedDemo(target);
    const linkDemo = join(base, 'forhuman-academy-demo-link'); symlinkSync(target, linkDemo);
    assert.match(run(linkDemo).stderr, /Symlink/);
  });

  test('markierter Ordner mit fremder Quelle (origin) wird abgelehnt, mit richtiger Quelle erlaubt', () => {
    const foreign = join(base, 'forhuman-academy-demo-foreign'); markedDemo(foreign, 'https://example.com/fremd.git');
    const r1 = run(foreign);
    assert.equal(r1.status, 1); assert.match(r1.stderr, /Fremde Quelle/);
    const ok = join(base, 'forhuman-academy-demo-ok'); markedDemo(ok);
    assert.equal(run(ok).status, 0);
  });

  test('current darf nur auf ein eigenes Release zeigen', () => {
    const d = join(base, 'forhuman-academy-demo-cur'); markedDemo(d);
    symlinkSync('/etc', join(d, 'current'));
    const r = run(d);
    assert.equal(r.status, 1); assert.match(r.stderr, /eigenes Release/);
  });

  test('Ordner, den ein anderer systemd-Dienst benutzt, wird abgelehnt', () => {
    const d = join(base, 'forhuman-academy-demo-used'); markedDemo(d);
    writeFileSync(join(units, 'forhuman-academy.service'), `[Service]\nWorkingDirectory=${d}\nExecStart=/usr/bin/node server/index.js\n`);
    const r = run(d);
    assert.equal(r.status, 1); assert.match(r.stderr, /forhuman-academy\.service/);
    rmSync(join(units, 'forhuman-academy.service'));
  });

  test('abgebrochener erster Klon (Marker da, repo fehlt oder leer) blockiert nicht mehr', () => {
    const d = join(base, 'forhuman-academy-demo-halb'); mkdirSync(d); writeFileSync(join(d, '.forhuman-demo'), 'forhuman-academy-demo v2\n');
    assert.equal(run(d).status, 0, 'repo fehlt');
    mkdirSync(join(d, 'repo'));
    assert.equal(run(d).status, 0, 'repo leer');
    symlinkSync('/etc', join(d, 'current'));
    assert.equal(run(d).status, 1, 'mit current, aber ohne Quelle: abgelehnt');
  });

  test('neue Quelle (SSH) ist erlaubt', () => {
    const d = join(base, 'forhuman-academy-demo-ssh'); markedDemo(d, 'git@github.com:homamalmoli-netizen/forhuman-academy-operations.git');
    const r = run(d); assert.equal(r.status, 0, r.stderr);
  });

  test('ohne root: Abbruch nach der Prüfung, bevor etwas angelegt wird', { skip: process.getuid?.() === 0 && 'läuft als root' }, () => {
    const d = join(base, 'forhuman-academy-demo-noroot');
    const r = run(d, []);
    assert.equal(r.status, 1); assert.match(r.stderr, /sudo/);
    assert.equal(existsSync(d), false, 'Ordner wurde nicht angelegt');
  });
});

describe('Skript und Anleitungen: kein Zugang ohne Anmeldung mehr, kein Token', () => {
  const root = join(dirname(SCRIPT), '..');
  const code = readFileSync(SCRIPT, 'utf8');
  test('kein raw.githubusercontent.com, kein Klon über https, keine festen Dateien in /tmp', () => {
    for (const f of ['scripts/demo-update.sh', 'docs/DEPLOYMENT.md', 'docs/DEMO-SERVER.md', 'docs/SERVER-ZUGANG.md', 'README.md']) {
      const t = readFileSync(join(root, f), 'utf8');
      assert.doesNotMatch(t, /raw\.githubusercontent\.com/, f);
      assert.doesNotMatch(t, /git clone[^\n]*https:/, f);
      assert.doesNotMatch(t, /gh[pousr]_[A-Za-z0-9]|github_pat_|https:\/\/[^/\s]*@github/, f);
    }
    assert.doesNotMatch(code, /\/tmp\/[a-z]/);
  });
  test('Fingerabdruck ist entweder offen (leer) oder vollständig', () => {
    const v = code.match(/^GITHUB_ED25519_FINGERPRINT="(.*)"$/m)[1];
    assert.match(v, /^(SHA256:[A-Za-z0-9+/]{43})?$/);
  });
});

describe('Anleitung SERVER-ZUGANG.md', { skip: !hasTools && 'bash/git fehlt' }, () => {
  const root = join(dirname(SCRIPT), '..');
  const boxes = (t) => [...t.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].filter((m) => !['ini', 'nginx'].includes(m[1])).map((m) => m[2].trim());
  const doc = readFileSync(join(root, 'docs/SERVER-ZUGANG.md'), 'utf8');

  test('Kästen mit sudo haben nur eine Zeile (die Passwortfrage verschluckt sonst den Rest)', () => {
    for (const f of ['docs/SERVER-ZUGANG.md', 'docs/DEMO-SERVER.md', 'docs/DEPLOYMENT.md']) {
      const all = boxes(readFileSync(join(root, f), 'utf8')).filter((b) => /\bsudo\b/.test(b));
      assert.ok(all.length > 0, f);
      for (const b of all) { assert.equal(b.split('\n').length, 1, `${f}: ${b}`); assert.equal(spawnSync('bash', ['-n', '-c', b]).status, 0, `${f}: ${b}`); }
    }
  });

  test('Frage des Servers steht nicht als Befehl da; Weg für den Windows-Laptop: je Kasten ein Befehl', () => {
    for (const b of boxes(doc)) assert.doesNotMatch(b, /Are you sure/);
    assert.match(doc, /Are you sure you want to continue connecting/);
    const a = doc.indexOf('## Schritt 1'), win = doc.slice(a, doc.indexOf('## Schritt 2', a));
    assert.match(win, /PowerShell/);
    const b = boxes(win); assert.ok(b.some((x) => /^ssh \S+@\S+$/.test(x)));
    for (const x of b) assert.equal(x.split('\n').length, 1, x);
  });

  // „ab“: So oft wird der Rückweg begonnen und nach so vielen Schritten abgebrochen, bevor er bei R1 neu startet.
  // „fetch“: Zustand von FETCH_HEAD beim Rückweg (weg, leer, zeigt auf den alten Stand); „nurHead“: auch origin/main fehlt.
  for (const [lage, ab, fetch, nurHead] of [['in einem Zug', []], ['zweimal hintereinander', [6]], ['nach R3 abgebrochen, neu ab R1', [3]], ['nach R4 abgebrochen, neu ab R1', [4]],
    ['FETCH_HEAD fehlt', [], 'weg'], ['FETCH_HEAD leer', [], 'leer'], ['FETCH_HEAD zeigt auf den alten Stand', [], 'alt'], ['FETCH_HEAD und origin/main fehlen, nach R4 abgebrochen', [4], 'weg', true]])
  test(`Fall A: Sicherung (A2, A3), Update (A5) und Rückweg (R1–R6) laufen genau so, wie sie dastehen – ${lage}`, () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'fh-rueckweg-')));
    try {
      const app = join(base, 'app'), data = join(base, 'data'), backups = join(base, 'backups'), bin = join(base, 'bin'), log = join(base, 'log');
      for (const d of [join(app, 'scripts'), join(data, 'uploads'), bin]) mkdirSync(d, { recursive: true });
      const stub = (n, body) => writeFileSync(join(bin, n), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      stub('sudo', 'exec "$@"'); stub('sleep', ':'); stub('curl', 'echo 200'); stub('chown', `echo "chown $*" >> '${log}'`);
      stub('systemctl', `echo "systemctl $*" >> '${log}'; case "$1" in stop) echo inactive > '${base}/dienst' ;; start|restart) echo active > '${base}/dienst' ;; is-active) cat '${base}/dienst' ;; show) echo appdienst ;; esac`);
      const env = { PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`, HOME: base, LANG: 'C.UTF-8' };
      const go = (cmd) => { const r = spawnSync('bash', ['-c', cmd.replaceAll('/opt/forhuman-academy', app).replaceAll('/var/lib/forhuman', data).replaceAll('/var/backups/forhuman', backups)], { env, encoding: 'utf8' }); return r.stdout + r.stderr; };
      const section = (from, to) => { const a = doc.indexOf(from), b = doc.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, from); return boxes(doc.slice(a, b)); };
      const git = (...a) => execFileSync('git', ['-C', app, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
      const sql = (q, f = 'app.db') => execFileSync(process.execPath, ['--no-warnings', '-e', "const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(process.argv[1]); if (process.argv[2].startsWith('SELECT')) console.log(JSON.stringify(d.prepare(process.argv[2]).all())); else d.exec(process.argv[2]); d.close();", join(data, f), q], { encoding: 'utf8' }).trim();
      const neu = (f) => writeFileSync(join(app, 'scripts', f), readFileSync(join(root, 'scripts', f)));
      // Ausgangsstand wie auf dem Server: mit dem alten restore.js, das die -wal löscht
      neu('backup.js'); writeFileSync(join(app, 'scripts/restore.js'), readFileSync(join(root, 'test/fixtures/restore-alt.js')));
      writeFileSync(join(app, 'package.json'), '{"type":"module"}'); writeFileSync(join(app, 'code.txt'), 'alt');
      execFileSync('git', ['init', '-q', '-b', 'main', app]); git('add', '-A'); git('commit', '-qm', 'alt'); const alt = git('rev-parse', 'HEAD');
      const origin = join(base, 'origin.git'); execFileSync('git', ['clone', '-q', '--bare', app, origin]); git('remote', 'add', 'origin', origin);
      sql("CREATE TABLE users (n TEXT); CREATE TABLE branches (n TEXT); CREATE TABLE task_occurrences (n TEXT); INSERT INTO users VALUES ('DEMO alt')");
      writeFileSync(join(data, 'uploads', 'a.jpg'), 'alt'); writeFileSync(join(base, 'dienst'), 'active');

      assert.match(boxes(doc.slice(doc.indexOf('**A1.'), doc.indexOf('**A2.')))[0], /User=/, 'A1 zeigt den Dienstbenutzer');
      const a2 = section('**A2.', '**A3.'); assert.equal(a2.length, 1); assert.equal(go(a2[0]), 'Ende\n');
      writeFileSync(join(app, 'code.txt'), 'von Hand'); assert.match(go(a2[0]), /code\.txt/); git('checkout', '-q', '--', 'code.txt');
      const a3 = section('**A3.', '**A4.'); assert.equal(a3.length, 2); go(a3[0]); const noted = go(a3[1]);
      assert.match(noted, new RegExp(`^Sicherung: ${backups}/\\d{4}-\\S+\nStand: ${alt}\n$`));

      // Update: neuer Code mit neuem restore.js, umgebaute Datenbank, neues Foto
      writeFileSync(join(app, 'code.txt'), 'neu'); neu('restore.js'); git('commit', '-qam', 'neu'); git('push', '-q', 'origin', 'HEAD:main'); git('reset', '-q', '--hard', alt);
      const back = section('### Zurück zum alten Stand (Fall A)', '### Wenn R3 mit ABBRUCH endet'); assert.equal(back.length, 6);
      const daten = back.findIndex((x) => x.includes('restore.js')), code = back.findIndex((x) => x.includes('reset --hard'));
      const fetchHead = (z) => { const f = join(app, '.git/FETCH_HEAD'); if (z === 'weg') rmSync(f, { force: true }); else writeFileSync(f, z === 'leer' ? '' : `${alt}\t\tbranch 'main' of ${origin}\n`); };
      // Nirgends die neue Fassung von restore.js: klare Meldung, Fehlercode, Daten bleiben, wie sie sind
      git('update-ref', '-d', 'refs/remotes/origin/main'); rmSync(join(app, '.git/ORIG_HEAD'), { force: true });
      const inhalt = () => readdirSync(data, { recursive: true }).sort().map((f) => [f, statSync(join(data, f)).isFile() ? readFileSync(join(data, f), 'base64') : '']);
      const vorher = inhalt();
      for (const z of ['weg', 'leer', 'alt']) {
        fetchHead(z); const o = go(`${back[daten]}; echo "Exit $?"`);
        assert.match(o, /ABBRUCH[^\n]*nichts geändert/, z); assert.match(o, /^Exit 1$/m, z); assert.doesNotMatch(o, /fatal|Wiederhergestellt/, z);
        assert.deepEqual(inhalt(), vorher, z);
      }
      // Danach darf die App wieder an – aber nie nach einem halben Austausch (Merker da oder Datenbank weg)
      const wieder = section('### Wenn R3 mit ABBRUCH endet', '## Fall B'); assert.equal(wieder.length, 1);
      const dienst = (v) => { if (v) writeFileSync(join(base, 'dienst'), v); return readFileSync(join(base, 'dienst'), 'utf8').trim(); };
      const db = join(data, 'app.db');
      dienst('inactive'); writeFileSync(`${db}.restore-laeuft`, 'x'); assert.match(go(wieder[0]), /NICHT gestartet/); assert.equal(dienst(), 'inactive'); rmSync(`${db}.restore-laeuft`);
      renameSync(db, `${db}-weg`); assert.match(go(wieder[0]), /NICHT gestartet/); assert.equal(dienst(), 'inactive'); assert.equal(existsSync(db), false); renameSync(`${db}-weg`, db);
      assert.equal(go(wieder[0]), 'active\n'); assert.equal(dienst(), 'active'); assert.deepEqual(inhalt(), vorher);
      const a5 = section('**A5.', '### Später aktualisieren (Fall A)'); assert.match(go(a5[0]), /Neu gestartet/); assert.equal(readFileSync(join(app, 'code.txt'), 'utf8'), 'neu');
      sql('ALTER TABLE users ADD COLUMN neu TEXT'); writeFileSync(join(data, 'uploads', 'a.jpg'), 'neu');
      // Der Server schließt die Datenbank beim Stoppen nicht: letzte Einträge stehen nur in der -wal
      spawnSync(process.execPath, ['--no-warnings', '-e', "const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(process.argv[1]); d.exec(\"PRAGMA journal_mode=WAL; INSERT INTO users (n) VALUES ('DEMO letzter Eintrag')\"); process.kill(process.pid, 'SIGKILL');", join(data, 'app.db')]);
      assert.ok(statSync(join(data, 'app.db-wal')).size > 0, 'offene, gefüllte -wal');

      if (fetch) fetchHead(fetch);
      if (nurHead) git('update-ref', '-d', 'refs/remotes/origin/main');
      assert.ok(daten > 0 && daten < code, 'erst die Daten, dann der Code');
      for (const n of ab) back.slice(0, n).forEach(go);
      writeFileSync(log, '');
      const out = back.map(go);
      assert.equal(out[0], noted); assert.match(out[1], /^inactive$/m); assert.match(out[code], /HEAD is now at/);
      assert.match(out[daten], /Integrität ok[\s\S]*Wiederhergestellt\./); assert.equal(out[4], 'Rechte ok\n'); assert.equal(out[5], 'active\n200\n');
      assert.equal(git('rev-parse', 'HEAD'), alt); assert.equal(readFileSync(join(app, 'code.txt'), 'utf8'), 'alt');
      assert.equal(sql('SELECT * FROM users'), '[{"n":"DEMO alt"}]'); assert.equal(readFileSync(join(data, 'uploads', 'a.jpg'), 'utf8'), 'alt');
      const copies = readdirSync(data).filter((f) => /^app\.db\.vor-restore-.*Z$/.test(f)).map((f) => sql('SELECT n FROM users', f));
      assert.ok(copies.some((c) => c.includes('DEMO letzter Eintrag')), `letzte Einträge fehlen in der Kopie: ${copies}`);
      const l = readFileSync(log, 'utf8');
      assert.ok(l.includes(`chown -R appdienst: ${data}\n`), 'Dienstbenutzer aus systemd, nicht fest'); assert.ok(l.indexOf('systemctl stop') < l.indexOf('chown -R appdienst') && l.indexOf('chown -R appdienst') < l.indexOf('systemctl start'));
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});

// Ganzer Ablauf gegen einen lokalen SSH-Git-Server als Ersatz für GitHub. Root-Befehle (useradd, systemctl …) sind Attrappen.
// Übersprungen wird nur, wo das technisch nicht geht (z. B. Dienstbenutzer ohne Shell auf dem Server) – in der CI nie.
const SSHD = ['/usr/sbin/sshd', ...(process.env.PATH || '').split(':').map((d) => join(d, 'sshd'))].find((f) => existsSync(f));
const me = (() => { try { return userInfo(); } catch { return { uid: -1, username: '', shell: '' }; } })();
const noSsh = !SSHD || spawnSync('ssh', ['-V']).status !== 0 ? 'OpenSSH (ssh, sshd) fehlt'
  : me.uid === 0 ? 'läuft als root' : !me.shell || /nologin|false/.test(me.shell) ? 'Benutzer ohne Shell' : false;

describe('Demo-Skript: privates Projekt über Deploy-Key', { skip: !process.env.CI && noSsh }, () => {
  let base, bin, keys, units, sshd, port, appPort, script, hostFp, env, work, bare, writable;
  const freePort = () => new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const waitPort = async (p) => { for (let i = 0; i < 100; i++) { if (await new Promise((r) => { const c = connect(p, '127.0.0.1', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); })) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`Port ${p} antwortet nicht`); };
  const sh = (name, body) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const git = (...a) => execFileSync('git', ['-C', work, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const commit = (n, server) => { if (server) writeFileSync(join(work, 'server/index.js'), server); writeFileSync(join(work, 'stand.txt'), String(n)); git('add', '-A'); git('commit', '-qm', `Stand ${n}`); git('push', '-q', bare, 'HEAD:main'); return git('rev-parse', 'HEAD'); };
  const makeScript = (fp) => { // nur die Konstanten austauschen, die Logik bleibt die echte
    let t = readFileSync(SCRIPT, 'utf8');
    for (const [k, v] of Object.entries({ GITHUB_HOST: '"127.0.0.1"', GITHUB_PORT: port, GITHUB_TIMEOUT: 2, GITHUB_USER: `"${me.username}"`, GITHUB_ED25519_FINGERPRINT: `"${fp}"`, KEY_DIR: `"${keys}"`, UNIT_TARGET: `"${units}"` })) {
      const re = new RegExp(`^${k}=.*$`, 'm'); assert.match(t, re, k); t = t.replace(re, () => `${k}=${v}`);
    }
    const f = join(base, 'demo-update.sh'); writeFileSync(f, t); return f;
  };
  const demo = () => join(base, 'forhuman-academy-demo');
  const run = (args = [], { umask = '022', fp = hostFp } = {}) => { script = makeScript(fp); return spawnSync('bash', ['-c', `umask ${umask}; exec bash "$0" "$@"`, script, ...args], { env, encoding: 'utf8', timeout: 90000 }); };
  const allow = () => writeFileSync(join(base, 'authorized_keys'), `restrict,command="${join(base, 'forced')}" ${readFileSync(join(keys, 'deploy_key.pub'), 'utf8')}`, { mode: 0o600 });
  const deny = () => writeFileSync(join(base, 'authorized_keys'), '', { mode: 0o600 });
  const calls = () => (existsSync(join(base, 'calls')) ? readFileSync(join(base, 'calls'), 'utf8') : '');
  const APP = `import { createServer } from 'node:http';\ncreateServer((q, r) => r.end('{}')).listen(Number(process.env.PORT), process.env.HOST);\n`;

  before(async () => {
    assert.equal(noSsh, false, 'In der CI muss dieser Teil laufen');
    base = realpathSync(mkdtempSync(join(tmpdir(), 'fh-demo-ssh-')));
    bin = join(base, 'bin'); keys = join(base, 'keys'); units = join(base, 'units'); work = join(base, 'work'); bare = join(base, 'server.git'); writable = join(base, 'writable');
    for (const d of [bin, units, join(work, 'server'), join(work, 'test')]) mkdirSync(d, { recursive: true });
    port = await freePort(); appPort = await freePort();
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    writeFileSync(join(work, 'package.json'), '{"type":"module"}');
    writeFileSync(join(work, 'test/ok.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
    commit(1, APP);
    // Ersatz für GitHub: nur der eingetragene Schlüssel, nur dieses eine Projekt, Schreiben nur wenn „erlaubt“
    writeFileSync(join(base, 'forced'), `#!/bin/bash
case "$SSH_ORIGINAL_COMMAND" in
  "git-upload-pack 'homamalmoli-netizen/forhuman-academy-operations.git'") exec git-upload-pack '${bare}' ;;
  "git-receive-pack 'homamalmoli-netizen/forhuman-academy-operations.git'")
    [ -e '${writable}' ] && exec git-receive-pack '${bare}'
    case "$(cat '${base}/stoerung' 2>/dev/null)" in
      weg) kill -9 $PPID ;;
      haengt) exec sleep 8 ;;
      unklar) echo 'ERROR: Internal error' >&2; exit 1 ;;
    esac
    echo 'ERROR: The key you are authenticating with has been marked as read only.' >&2; exit 1 ;;
  *) echo 'ERROR: Repository not found.' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    deny();
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(base, 'host')]);
    hostFp = execFileSync('ssh-keygen', ['-lf', join(base, 'host.pub')], { encoding: 'utf8' }).split(' ')[1];
    writeFileSync(join(base, 'sshd_config'), `ListenAddress 127.0.0.1\nPort ${port}\nHostKey ${join(base, 'host')}\nAuthorizedKeysFile ${join(base, 'authorized_keys')}\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nStrictModes no\nUsePAM no\nPidFile none\n`);
    // OpenSSH ab 9.8 sperrt eine Adresse nach mehreren abgelehnten Anmeldungen kurz ganz (PerSourcePenalties). Hier kommen alle
    // Läufe von 127.0.0.1, die absichtlich abgelehnten würden also die erlaubten mitsperren. Ältere Versionen kennen die Option nicht.
    const cfg = join(base, 'sshd_config');
    if (/^persourcepenalties /m.test(spawnSync(SSHD, ['-T', '-f', cfg], { encoding: 'utf8' }).stdout)) writeFileSync(cfg, 'PerSourcePenalties no\n', { flag: 'a' });
    sshd = spawn(SSHD, ['-D', '-e', '-f', join(base, 'sshd_config')], { stdio: 'ignore' });
    await waitPort(port);
    // Attrappen
    sh('id', '[ "$1" = -u ] && echo 0; exit 0');
    for (const n of ['useradd', 'journalctl']) sh(n, `echo "${n} $*" >> '${base}/calls'`);
    sh('chown', 'exit 0'); sh('ss', 'exit 0');
    sh('sudo', 'shift 2; exec "$@"');
    sh('systemctl', `echo "systemctl $*" >> '${base}/calls'
stop() { [ -f '${base}/pid' ] && kill "$(cat '${base}/pid')" 2>/dev/null; rm -f '${base}/pid'; sleep 0.2; }
case "$1" in
  stop|disable) stop ;;
  restart) stop; U='${units}/forhuman-academy-demo.service'; cd "$(sed -n 's/^WorkingDirectory=//p' "$U")" || exit 1
    env $(sed -n 's/^Environment=//p' "$U") node server/index.js >/dev/null 2>&1 & echo $! > '${base}/pid'
    if [ -e '${base}/abbruch' ]; then rm '${base}/abbruch'; kill -HUP $PPID; fi ;; # Verbindung weg, bevor der Schnelltest lief
esac
exit 0`);
    env = { PATH: `${bin}:${process.env.PATH}`, HOME: base, LANG: 'C.UTF-8', TMPDIR: base, DEMO_DIR: demo(), DEMO_PORT: String(appPort), DEMO_UNIT_DIRS: units };
    if (process.env.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH;
  });
  after(() => {
    sshd?.kill();
    if (base && existsSync(join(base, 'pid'))) try { process.kill(Number(readFileSync(join(base, 'pid'), 'utf8'))); } catch { /* schon beendet */ }
    if (base) rmSync(base, { recursive: true, force: true });
  });

  test('Fingerabdruck nicht hinterlegt: Abbruch, nichts angelegt', () => {
    const r = run([], { fp: '' });
    assert.equal(r.status, 1); assert.match(r.stderr, /noch nicht hinterlegt/);
    assert.equal(existsSync(keys), false); assert.equal(existsSync(demo()), false); assert.equal(calls(), '');
  });

  test('falscher Host-Schlüssel: Abbruch, nichts gespeichert', () => {
    const r = run([], { fp: `SHA256:${'A'.repeat(43)}` });
    assert.equal(r.status, 1); assert.match(r.stderr, /passt NICHT/);
    assert.equal(existsSync(join(keys, 'known_hosts')), false); assert.equal(existsSync(demo()), false); assert.equal(calls(), '');
  });

  test('Schlüssel noch nicht eingetragen: zeigt nur den öffentlichen Teil und den Weg, App unberührt', () => {
    rmSync(keys, { recursive: true });
    const r = run([], { umask: '000' });
    assert.equal(r.status, 1); assert.match(r.stderr, /Noch kein Zugang/);
    const pub = readFileSync(join(keys, 'deploy_key.pub'), 'utf8').trim();
    assert.ok(r.stdout.includes(pub)); assert.match(r.stdout, /settings\/keys\/new/); assert.match(r.stdout, /NICHT ankreuzen/);
    const secret = readFileSync(join(keys, 'deploy_key'), 'utf8').split('\n').filter((l) => l && !l.startsWith('-----'));
    for (const l of secret) assert.equal((r.stdout + r.stderr).includes(l), false, 'geheimer Teil in der Ausgabe');
    assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE KEY/);
    assert.equal(statSync(keys).mode & 0o777, 0o700); assert.equal(statSync(join(keys, 'deploy_key')).mode & 0o777, 0o600);
    assert.equal(existsSync(demo()), false); assert.equal(calls(), '');
    run(); assert.equal(readFileSync(join(keys, 'deploy_key.pub'), 'utf8').trim(), pub, 'Schlüssel bleibt beim zweiten Lauf gleich');
  });

  test('Schlüssel mit Schreibrecht wird abgelehnt', () => {
    allow(); writeFileSync(writable, '');
    const r = run(['--check-access']); rmSync(writable);
    assert.equal(r.status, 1); assert.match(r.stderr, /auch schreiben/); assert.equal(calls(), '');
  });

  test('Prüfung „nur lesen“ gestört (Verbindung weg, Zeitüberschreitung, unklare Antwort): Abbruch statt durchlassen', { timeout: 90000 }, () => {
    for (const s of ['weg', 'haengt', 'unklar']) {
      writeFileSync(join(base, 'stoerung'), s);
      const r = run(); rmSync(join(base, 'stoerung'));
      assert.equal(r.status, 1, s); assert.match(r.stderr, /ließ sich nicht prüfen/, s); assert.doesNotMatch(r.stdout + r.stderr, /auch schreiben/, s);
      assert.equal(existsSync(demo()), false, s); assert.equal(calls(), '', s);
    }
  });

  test('GitHub sperrt kurz (zu viele Versuche): Abbruch mit Grund und Rat, kein falscher Hinweis auf den Schlüssel', async () => {
    // So antwortet OpenSSH ab 9.8 einer gesperrten Adresse: eine Zeile statt der Begrüßung, dann Ende
    const p = await freePort(), old = port;
    const block = spawn(process.execPath, ['-e', `require('node:net').createServer((s) => { s.on('error', () => {}); s.end('Not allowed at this time\\r\\n'); }).listen(${p}, '127.0.0.1')`], { stdio: 'ignore' });
    try {
      await waitPort(p); port = p;
      const r = run();
      assert.equal(r.status, 1); assert.match(r.stderr, /kex_exchange_identification|Connection (closed|reset) by/, 'der Grund steht da');
      assert.match(r.stderr, /antwortet nicht wie erwartet[^\n]*gesperrt[^\n]*ein paar Minuten[^\n]*unverändert/);
      assert.doesNotMatch(r.stdout + r.stderr, /Noch kein Zugang|settings\/keys/);
      assert.equal(existsSync(demo()), false); assert.equal(calls(), '');
    } finally { port = old; block.kill(); }
  });

  test('--check-access: prüft nur, App unberührt', () => {
    const r = run(['--check-access']);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Zugang steht/);
    assert.equal(existsSync(demo()), false); assert.equal(calls(), '');
  });

  test('nach abgebrochenem erstem Klon: Installation läuft durch, auch bei umask 077, mit Tests', () => {
    // Zustand, den das alte Skript nach einem Abbruch hinterließ: Marker + halber Klon ohne Stand
    mkdirSync(join(demo(), 'repo'), { recursive: true }); writeFileSync(join(demo(), '.forhuman-demo'), 'forhuman-academy-demo v2\n');
    execFileSync('git', ['init', '-q', join(demo(), 'repo')]); execFileSync('git', ['-C', join(demo(), 'repo'), 'remote', 'add', 'origin', REPO]);
    const r = run(['--tests'], { umask: '077' });
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /Fertig/); assert.match(r.stdout, /^# pass 1$/m); assert.match(r.stdout, /^# fail 0$/m);
    assert.equal(existsSync(join(demo(), '.rueckfall')), false, 'nach bestandenem Schnelltest kein Merker mehr');
    const rel = readlinkSync(join(demo(), 'current'));
    for (const d of [demo(), join(demo(), 'releases'), rel, join(rel, 'server')]) assert.equal(statSync(d).mode & 0o777, 0o755, d);
    for (const f of [join(rel, 'server/index.js'), join(units, 'forhuman-academy-demo.service')]) assert.equal(statSync(f).mode & 0o777, 0o644, f);
    assert.deepEqual(readdirSync(base).filter((f) => f.startsWith('tmp.') || f.startsWith('.forhuman')), [], 'keine Reste');
  });

  test('alte Installation (https-Quelle, unlesbare Ordner) wird umgestellt und aktualisiert', () => {
    execFileSync('git', ['-C', join(demo(), 'repo'), 'remote', 'set-url', 'origin', REPO]);
    const sha = commit(2);
    const r = run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(readlinkSync(join(demo(), 'current')).endsWith(sha));
    assert.match(execFileSync('git', ['-C', join(demo(), 'repo'), 'config', 'remote.origin.url'], { encoding: 'utf8' }), /^[^/:]+@127\.0\.0\.1:/);
  });

  test('Zugang entzogen: laufende App bleibt genau so', async () => {
    const cur = readlinkSync(join(demo(), 'current')); const before = calls(); const unit = readFileSync(join(units, 'forhuman-academy-demo.service'), 'utf8');
    commit(3); deny();
    const r = run(); allow();
    assert.equal(r.status, 1); assert.match(r.stderr, /unverändert/);
    assert.equal(readlinkSync(join(demo(), 'current')), cur); assert.equal(readFileSync(join(units, 'forhuman-academy-demo.service'), 'utf8'), unit);
    assert.doesNotMatch(calls().slice(before.length), /restart|stop|enable|useradd/);
    assert.equal((await fetch(`http://127.0.0.1:${appPort}/`)).status, 200);
  });

  test('defekter neuer Stand: automatisch zurück auf den vorigen', { timeout: 90000 }, async () => {
    const cur = readlinkSync(join(demo(), 'current'));
    commit(4, 'process.exit(1);\n');
    const r = run();
    assert.equal(r.status, 1); assert.match(r.stdout, /vorheriger Stand läuft wieder/);
    assert.equal(readlinkSync(join(demo(), 'current')), cur);
    assert.equal((await fetch(`http://127.0.0.1:${appPort}/`)).status, 200);
  });

  test('Abbruch zwischen Umschalten und Schnelltest: der geprüfte Stand bleibt Rückfall', { timeout: 90000 }, async () => {
    const cur = readlinkSync(join(demo(), 'current'));
    const sha = commit('4b', 'process.exit(2);\n');
    writeFileSync(join(base, 'abbruch'), '');
    const r1 = run();
    assert.equal(r1.status, 143, r1.stdout + r1.stderr);
    assert.ok(readlinkSync(join(demo(), 'current')).endsWith(sha), 'neuer Stand ist ungeprüft aktiv');
    assert.equal(readFileSync(join(demo(), '.rueckfall'), 'utf8').trim(), cur);
    const r2 = run();
    assert.equal(r2.status, 1); assert.match(r2.stdout, /abgebrochen/); assert.match(r2.stdout, /vorheriger Stand läuft wieder/);
    assert.equal(readlinkSync(join(demo(), 'current')), cur);
    assert.equal(existsSync(join(demo(), '.rueckfall')), false);
    assert.equal((await fetch(`http://127.0.0.1:${appPort}/`)).status, 200);
  });

  test('Abbruch, danach scheitert der nächste Lauf früh: geprüfter Stand läuft wieder, --check-access warnt nur', { timeout: 90000 }, async () => {
    const cur = readlinkSync(join(demo(), 'current'));
    const sha = commit('4c', `${APP}// ungeprüft\n`);
    writeFileSync(join(base, 'abbruch'), ''); assert.equal(run().status, 143);
    const before = calls();
    const c = run(['--check-access']);
    assert.equal(c.status, 0, c.stderr); assert.match(c.stdout, /ungeprüfte/); assert.equal(calls(), before, 'nur prüfen heißt nur prüfen');
    deny(); const c2 = run(['--check-access']);
    assert.equal(c2.status, 1); assert.match(c2.stderr, /ungeprüfte/); assert.doesNotMatch(c2.stderr, /App ist unverändert/); assert.equal(calls(), before);
    assert.ok(readlinkSync(join(demo(), 'current')).endsWith(sha));
    const r = run(); allow();
    assert.equal(r.status, 1); assert.match(r.stderr, /Noch kein Zugang/); assert.match(r.stderr, /letzten geprüften Stand/); assert.doesNotMatch(r.stderr, /unverändert/);
    assert.equal(readlinkSync(join(demo(), 'current')), cur); assert.equal(existsSync(join(demo(), '.rueckfall')), false);
    assert.match(calls().slice(before.length), /systemctl restart/);
    assert.equal((await fetch(`http://127.0.0.1:${appPort}/`)).status, 200);
  });

  test('auch der geprüfte Stand antwortet nicht: ehrliche Meldung, Merker bleibt, bis er wieder läuft', { timeout: 90000 }, async () => {
    const cur = readlinkSync(join(demo(), 'current')), file = join(cur, 'server/index.js'), good = readFileSync(file, 'utf8');
    const marker = () => readFileSync(join(demo(), '.rueckfall'), 'utf8').trim();
    const honest = (r, l) => {
      assert.equal(r.status, 1, l); assert.match(r.stderr, /ACHTUNG[^\n]*geprüfte Stand[^\n]*antwortet nicht/, l);
      assert.doesNotMatch(r.stdout + r.stderr, /steht wieder auf|läuft wieder|unverändert/, l);
      assert.equal(marker(), cur, l); assert.equal(readlinkSync(join(demo(), 'current')), cur, l);
    };
    commit('4c2', 'process.exit(4);\n'); writeFileSync(join(base, 'abbruch'), ''); assert.equal(run().status, 143);
    writeFileSync(file, 'process.exit(5);\n');
    sh('sleep', 'PATH=/usr/bin:/bin exec sleep 0.05'); // hier antwortet nichts, Warten bringt nichts
    deny(); honest(run(), 'früher Abbruch'); honest(run(), 'noch ein früher Abbruch');
    const before = calls(); const c = run(['--check-access']);
    assert.equal(c.status, 1); assert.match(c.stderr, /ACHTUNG/); assert.doesNotMatch(c.stderr, /unverändert/); assert.equal(calls(), before); assert.equal(marker(), cur);
    allow(); const r = run(); honest(r, 'neuer Stand auch defekt'); assert.match(r.stderr, /Schnelltest fehlgeschlagen/);
    rmSync(join(bin, 'sleep')); writeFileSync(file, good);
    deny(); const ok = run(); allow();
    assert.equal(ok.status, 1); assert.match(ok.stderr, /steht wieder auf dem letzten geprüften Stand/); assert.equal(existsSync(join(demo(), '.rueckfall')), false);
    assert.equal((await fetch(`http://127.0.0.1:${appPort}/`)).status, 200);
  });

  test('erste Installation scheitert oder bricht ab: Dienst ist aus und startet auch nach einem Neustart nicht', { timeout: 90000 }, async () => {
    const old = env; env = { ...env, DEMO_DIR: join(base, 'forhuman-academy-demo-erst') };
    const off = async (from, r) => {
      assert.match(calls().slice(from), /systemctl disable --now forhuman-academy-demo/, r.stdout + r.stderr);
      assert.equal(existsSync(join(env.DEMO_DIR, 'current')), false); assert.equal(existsSync(join(env.DEMO_DIR, '.rueckfall')), false);
      await assert.rejects(fetch(`http://127.0.0.1:${appPort}/`));
    };
    commit('4d', 'process.exit(3);\n');
    let from = calls().length; const r1 = run();
    assert.equal(r1.status, 1); await off(from, r1);
    commit('4e', APP); writeFileSync(join(base, 'abbruch'), ''); assert.equal(run().status, 143);
    deny(); from = calls().length; const r2 = run(); allow();
    assert.equal(r2.status, 1); assert.match(r2.stderr, /noch keinen geprüften Stand/); await off(from, r2);
    env = old;
  });

  test('erste Installation ohne vorhandenen Ordner', () => {
    commit(5, APP); env = { ...env, DEMO_DIR: join(base, 'forhuman-academy-demo-neu') };
    const r = run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(statSync(env.DEMO_DIR).mode & 0o777, 0o755); assert.ok(existsSync(join(env.DEMO_DIR, 'repo/.git')));
  });
});
