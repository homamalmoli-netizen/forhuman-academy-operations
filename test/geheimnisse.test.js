// Durchsucht bei jedem Testlauf den ganzen Quelltext nach Geheimnissen und echten Kontaktdaten. Das Repository ist öffentlich.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MUSTER = [['privater Schlüssel', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s*[A-Za-z0-9+/]{40}/], ['AWS', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/], ['GitHub', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/], ['KI-Anbieter', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/], ['Stripe', /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ['Google', /\bAIza[A-Za-z0-9_-]{35}\b/], ['Slack', /\bxox[abprs]-[A-Za-z0-9-]{20,}/], ['Zugang in Adresse', /\bhttps?:\/\/[^\s/:@'"`$]+:[^\s/@'"`$]+@(?![\w.-]*\bexample\b)/], ['IBAN', /\bDE\d{2} ?(?:\d{4} ?){4}\d{2}\b/]];
function* dateien(dir) { for (const d of readdirSync(dir, { withFileTypes: true })) { if (['node_modules', '.git', 'data', 'uploads', 'backups'].includes(d.name)) continue; const p = join(dir, d.name); if (d.isDirectory()) yield* dateien(p); else if (/\.(js|mjs|json|md|html|css|yml|yaml|sh|txt|service|conf|example|webmanifest)$|^\.env|^[A-Z]\w*file$/.test(d.name)) yield p; } }
test('keine Geheimnisse im Quelltext', () => {
  let n = 0; const funde = [];
  for (const f of dateien(ROOT)) { n++; const text = readFileSync(f, 'utf8'); for (const [was, re] of MUSTER) if (re.test(text)) funde.push(`${relative(ROOT, f)}: ${was}`); if (/(^|\/)\.env$/.test(f)) funde.push(`${relative(ROOT, f)}: .env-Datei`); }
  assert.ok(n > 100, `nur ${n} Dateien durchsucht`); assert.deepEqual(funde, []);
});
test('Gegenprobe: jedes Muster erkennt ein zusammengesetztes Beispiel', () => {
  const x = 'A1b2'.repeat(12), bsp = [`-----BEGIN PRIVATE${' '}KEY-----\n${x}`, `AK${'IA'}ABCDEFGHIJKLMNOP`, `gh${'p_'}${x}`, `s${'k-ant-'}${x}`, `s${'k_live_'}${x}`, `AI${'za'}${x.slice(0, 35)}`, `xo${'xb-'}${x}`, `https://nutzer${':'}geheim@server.invalid`, `DE${'89'} 3704 0044 0532 0130 00`];
  MUSTER.forEach(([was, re], i) => assert.ok(re.test(bsp[i]), was));
});
