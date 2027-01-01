// Trennung von Gesellschaften und Filialen über ALLE Wege: Ein fremdes Konto ruft jeden Weg mit Filiale, Konten und Nummern der anderen
// Gesellschaft auf. Nichts von dort darf in einer Antwort stehen, und an deren Daten darf sich nichts ändern. Neue Wege sind automatisch dabei.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, emptyBranch, HALLE, LEUNA } from './helpers.js';

const SPUR = 'KANARIE';
/** Eigene Gesellschaft für Leuna; alles in Halle trägt eine Markierung, die nirgends auftauchen darf. */
async function welt() {
  const s = await startServer();
  try { return await aufbau(s); } catch (e) { await s.close(); throw e; }
}
async function aufbau(s) {
  const { db } = s, admin = await s.client().as('admin');
  const uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id;
  const cid = (await admin.post('/api/companies', { name: 'Zweite GmbH (fiktiv)', kind: 'franchise' })).data.id;
  // Wer in beiden Filialen arbeitet, bleibt nur in Halle (ein Konto – eine Gesellschaft)
  db.prepare('DELETE FROM memberships WHERE branch_id = ? AND user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)').run(LEUNA, HALLE); emptyBranch(db, LEUNA);
  assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200);
  const halle = db.prepare('SELECT DISTINCT user_id AS id FROM memberships WHERE branch_id = ?').all(HALLE).map((r) => r.id);
  const e = await s.client().as('employee_halle'), m = await s.client().as('manager_halle');
  for (const b of [HALLE, LEUNA]) await admin.get(`/api/shift/tasks?branch=${b}&shift=open`);
  const photo = await e.photo(HALLE, 'problem'); await e.photo(HALLE, 'certificate');
  await e.post('/api/problems', { branch: HALLE, description: `${SPUR} Störung`, media_id: photo });
  await m.post('/api/pest/points', { branch: HALLE, code: `${SPUR}-1`, location: `${SPUR}-Ort`, kind: 'monitor' });
  db.prepare(`INSERT INTO certificates (user_id, branch_id, type, note, uploaded_by) VALUES (?,?,'ifsg_followup',?,?)`).run(halle[0], HALLE, `${SPUR} Nachweis`, halle[0]);
  db.prepare("INSERT INTO notifications (branch_id, kind, message) VALUES (?, 'x', ?)").run(HALLE, `${SPUR} Meldung`);
  db.prepare('INSERT INTO pos_stock (branch_id, pos_item_id, name, unit, quantity, counted, stock_version, fetched_at) VALUES (?,1,?,?,1,1,1,?)').run(HALLE, `${SPUR} Bestand`, 'g', new Date().toISOString());
  for (const id of halle) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(`${SPUR}-Person-${id}`, id);
  db.prepare('UPDATE branches SET name = ? WHERE id = ?').run(`${SPUR}-Filiale`, HALLE); db.prepare('UPDATE companies SET name = ? WHERE id = 1').run(`${SPUR}-Firma`);
  // Gesellschafts-Admin der zweiten Gesellschaft: höchste Rolle, die ein Franchisenehmer bekommt
  assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${uid('demo.leitung.leuna')}`)).status, 200);
  return { s, db, admin, uid, cid, halle };
}
const spalten = (db, t) => db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
/** Alles, was zur ersten Gesellschaft gehört: Zeilen mit Filiale Halle, Konten und deren Rollen, die Gesellschaft selbst */
function bestand(db, halle) {
  const out = {}, tabellen = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name).filter((t) => !['audit_log', 'sessions', 'registration_rate'].includes(t));
  for (const t of tabellen) {
    const c = spalten(db, t);
    if (c.includes('branch_id')) out[t] = db.prepare(`SELECT * FROM "${t}" WHERE branch_id = ?`).all(HALLE);
    else if (c.includes('user_id')) out[t] = db.prepare(`SELECT * FROM "${t}"`).all().filter((r) => halle.includes(r.user_id));
  }
  out.users = db.prepare('SELECT * FROM users').all().filter((r) => halle.includes(r.id)); out.companies = db.prepare('SELECT * FROM companies WHERE id = 1').all(); out.branches = db.prepare('SELECT * FROM branches WHERE id = ?').all(HALLE);
  return JSON.stringify(out);
}

for (const rolle of ['manager_leuna', 'employee_leuna']) {
  test(`jeder Weg mit fremden Angaben: ${rolle} sieht und ändert nichts der anderen Gesellschaft`, async () => {
    const { s, db, halle, uid } = await welt();
    try {
      const fremd = await s.client().as(rolle), opfer = uid('demo.mitarbeiter.halle'), vorher = bestand(db, halle), lecks = [], fehler = [];
      // Nummern aus Halle für :id – aus jeder Tabelle mit Filiale einige, dazu die ersten
      const ids = new Set([1, 2, 3, opfer, ...halle]);
      for (const { name: t } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) { const c = spalten(db, t); if (c.includes('id') && c.includes('branch_id')) for (const r of db.prepare(`SELECT id FROM "${t}" WHERE branch_id = ? ORDER BY id DESC LIMIT 4`).all(HALLE)) ids.add(r.id); }
      // Zweimal: mit der fremden Filiale und – der übliche Trick – mit der eigenen Filiale, aber fremden Konten und Nummern
      for (const filiale of [HALLE, LEUNA]) {
      const body = { branch: filiale, branch_id: filiale, user_id: opfer, owner_id: opfer, company_id: 1, shift: 'early', source: 'academy', status: 'absent', role: 'manager', roles: ['manager'], active: false, note: 'fremd', reason: 'fremd', decision: 'approved', no_people: true, submit: true, lines: [], description: 'fremd', kind: 'monitor', code: 'fremd', location: 'fremd', name: 'fremd', title: 'fremd', enabled: true, views: 2, result: 'clear', slot: 0, on: false, value: 1, items: [1] };
      for (const r of s.routes) {
        if (r.path === '/api/logout' || r.path === '/api/demo/session' || r.path === '/api/login') continue; // betreffen nur die eigene Sitzung
        for (const id of r.path.includes(':') ? ids : [0]) {
          const path = r.path.replace(/:\w+/g, String(id)), url = `${path}?branch=${filiale}&user=${opfer}&user_id=${opfer}&company=1&shift=open&date=2026-12-30&slot=0&privacy=1&lang=de`;
          const a = await fremd.req(r.method, url, r.method === 'GET' ? undefined : body);
          if (a.status >= 500 && !(a.status === 503 && r.path.startsWith('/api/registration'))) fehler.push(`${r.method} ${r.path} (${id}): ${a.status}`);
          if (JSON.stringify(a.data).includes(SPUR)) lecks.push(`${r.method} ${r.path} (${id})`);
        }
        if (r.method === 'GET' && !r.path.includes(':')) { const a = await fremd.get(r.path); if (JSON.stringify(a.data).includes(SPUR)) lecks.push(`${r.method} ${r.path} (ohne Filiale)`); }
      }
      }
      assert.ok(s.routes.length > 250, `nur ${s.routes.length} Wege geprüft`);
      assert.deepEqual([...new Set(lecks)], [], 'fremde Daten in Antworten'); assert.deepEqual([...new Set(fehler)], [], 'Serverfehler');
      const nachher = bestand(db, halle);
      if (vorher !== nachher) { const a = JSON.parse(vorher), b = JSON.parse(nachher); assert.deepEqual(Object.keys(a).filter((t) => JSON.stringify(a[t]) !== JSON.stringify(b[t])), [], 'veränderte Tabellen der anderen Gesellschaft'); }
    } finally { await s.close(); }
  });
}

test('Gegenprobe: Die Markierung ist für Berechtigte sichtbar, der Test kann also Lecks finden', async () => {
  const { s } = await welt();
  try {
    const m = await s.client().as('manager_halle'), sicht = [];
    for (const r of s.routes) if (r.method === 'GET' && !r.path.includes(':') && JSON.stringify((await m.get(`${r.path}?branch=${HALLE}&shift=open`)).data).includes(SPUR)) sicht.push(r.path);
    assert.ok(sicht.length >= 15, sicht.join(' '));
  } finally { await s.close(); }
});

test('freie Texte verraten keine Namen: „Verantwortlich #Nummer“ wird nie aufgelöst; Nachweisfotos sind nirgends Beleg', async () => {
  const { s, db, halle } = await welt();
  try {
    const l = await s.client().as('manager_leuna'), foto = await l.photo(LEUNA, 'problem'); await l.post('/api/problems', { branch: LEUNA, description: 'Verantwortlich #5', media_id: foto }); const p = db.prepare('SELECT MAX(id) i FROM problems').get().i;
    for (const id of halle) for (const [w, b] of [['fix', {}], ['resolve', {}], ['verify', { ok: false }], ['rework', {}]]) await l.post(`/api/problems/${p}/${w}`, { note: `Verantwortlich #${id}`, ...b });
    const ev = await l.get(`/api/problems/${p}/events`); assert.ok(ev.data.length > 0 && ev.data.some((e) => e.note?.includes('#'))); assert.ok(!JSON.stringify(ev.data).includes(SPUR));
    assert.equal((await l.req('PATCH', `/api/problems/${p}`, { assigned_to: halle[0] })).status, 400);
    const nachweis = await l.photo(LEUNA, 'certificate'), PEST = (await l.get(`/api/pest?branch=${LEUNA}`)).data.areas.map((area, i) => ({ area, finding: i === 0, note: 'x' }));
    assert.equal((await l.post('/api/pest', { branch: LEUNA, areas: PEST, media_id: nachweis })).status, 400);
    const putz = (media_id) => l.post('/api/cleaning/log', { branch: LEUNA, area: 'Panierstation nach Benutzung', media_id }); assert.equal((await putz(nachweis)).status, 400); assert.equal((await putz(foto)).status, 200, 'normales Foto geht weiter');
  } finally { await s.close(); }
});
