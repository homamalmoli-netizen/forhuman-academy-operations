import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

  test('ohne root: Abbruch nach der Prüfung, bevor etwas angelegt wird', { skip: process.getuid?.() === 0 && 'läuft als root' }, () => {
    const d = join(base, 'forhuman-academy-demo-noroot');
    const r = run(d, []);
    assert.equal(r.status, 1); assert.match(r.stderr, /sudo/);
    assert.equal(existsSync(d), false, 'Ordner wurde nicht angelegt');
  });
});
