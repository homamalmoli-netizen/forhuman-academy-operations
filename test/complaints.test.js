// Beschwerden (A5): Wer darf lesen, wer nicht, und was verraten Meldungen und Protokoll? Nur fiktive Daten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, emptyBranch, HALLE, LEUNA } from './helpers.js';
import { remindOrphans } from '../server/complaints.js';
import { deleteExpiredAccounts } from '../server/account-expiry.js';

const GEHEIM = 'GEHEIMTEXT bitte nicht weitergeben (fiktiv)';
const mit = (fn) => async () => {
  const s = await startServer(), { db } = s, as = (p) => s.client().as(p), uid = (n) => db.prepare('SELECT id FROM users WHERE username = ?').get(n).id;
  const admin = await as('admin'), chefin = uid('demo.leitung.leuna'); // Gesellschafts-Admin; bleibt Leitung nur in Leuna
  assert.equal((await admin.req('PUT', `/api/companies/1/admins/${chefin}`)).status, 200);
  // Wie das Formular: schickt die angezeigten Lesenden mit
  let nr = 0; const wahl = async (c, b, category, level) => { const o = (await c.get(`/api/my/complaints?branch=${b}`)).data.options; return (Object.hasOwn(o ?? {}, category) ? o[category] : []).find((x) => x.level === level); }, wer = async (...x) => (await wahl(...x))?.reader_ids;
  const neu = async (c, mehr) => { const b = { branch: HALLE, category: 'team', level: 'branch', text: `${GEHEIM} ${++nr}`, ...mehr }; const o = await wahl(c, b.branch, b.category, b.level); return c.post('/api/my/complaints', { readers: o?.reader_ids, mark: o?.mark, ...b }); };
  const hoch = async (c, id, level) => { const o = (await c.get(`/api/complaints/${id}`)).data.raise_to.find((x) => x.level === level); return c.post(`/api/complaints/${id}/raise`, { level, readers: o?.reader_ids, mark: o?.mark }); };
  const liest = async (c, id) => (await c.get(`/api/complaints/${id}`)).status === 200, inListe = async (c, id) => (await c.get('/api/complaints')).data.list.some((x) => x.id === id);
  try { await fn({ s, db, uid, chefin, neu, hoch, wer, wahl, liest, inListe, admin, e: await as('employee_halle'), el: await as('employee_leuna'), lead: await as('shift_lead_halle'), m: await as('manager_halle'), g: await as('manager_leuna') }); } finally { await s.close(); }
};

test('Jede Stufe liest genau der Kreis, der vorher mit Namen angezeigt wurde', mit(async ({ e, el, lead, m, g, admin, neu, liest, inListe }) => {
  const o = (await e.get(`/api/my/complaints?branch=${HALLE}`)).data.options; assert.deepEqual(o.team.map((x) => x.level), ['branch', 'company', 'operator']); assert.deepEqual(o.lead.map((x) => x.level), ['company', 'operator'], 'geht es um die Leitung, liest sie nicht mit');
  assert.ok(o.team[0].readers.some((n) => /Filialleitung Halle/.test(n))); assert.ok(o.team[0].readers.length === 2, 'Leitung und Gesellschafts-Admin'); assert.ok(!o.team[1].readers.some((n) => /Filialleitung Halle/.test(n)));
  const soll = { branch: [true, true, false], company: [false, true, false], operator: [false, false, true] };
  for (const level of Object.keys(soll)) {
    const id = (await neu(e, { level })).data.id, ist = []; for (const c of [m, g, admin]) { ist.push(await liest(c, id)); assert.equal(await inListe(c, id), ist.at(-1)); } assert.deepEqual(ist, soll[level], level);
    assert.equal(await liest(e, id), true); for (const c of [lead, el]) { assert.equal(await liest(c, id), false); assert.equal(await inListe(c, id), false); }
    for (const c of [lead, el, ...(level === 'branch' ? [admin] : [m])]) { assert.equal((await c.post(`/api/complaints/${id}/message`, { text: 'x' })).status, 404); assert.equal((await c.post(`/api/complaints/${id}/raise`, { level: 'operator' })).status, 404); }
  }
  assert.equal((await neu(e, { category: 'lead' })).data.error, 'complaint_level');
}));

test('Leitung und Gesellschafts-Admin melden nach oben, nie an sich selbst oder Gleichrangige', mit(async ({ db, uid, m, g, admin, neu, liest }) => {
  const zweite = uid('demo.schichtfuehrer.halle'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(zweite, HALLE);
  assert.equal((await neu(m)).data.error, 'complaint_level'); const a = (await neu(m, { level: 'company' })).data.id; assert.deepEqual([await liest(g, a), await liest(admin, a)], [true, false]);
  assert.equal((await neu(g, { branch: LEUNA, level: 'company' })).data.error, 'complaint_level'); const b = (await neu(g, { branch: LEUNA, level: 'operator' })).data.id; assert.deepEqual([await liest(admin, b), await liest(m, b)], [true, false]);
  assert.equal((await neu(admin, { level: 'operator' })).data.error, 'complaint_operator');
}));

test('Der Leserkreis steht fest: neue Rollen lesen nicht mit, verlorene Rollen nicht mehr, niemand rückt still nach', mit(async ({ db, uid, chefin, e, g, m, lead, admin, neu, hoch, wer, liest, inListe }) => {
  const halle = uid('demo.leitung.halle'), sf = uid('demo.schichtfuehrer.halle'), lst = async () => (await e.get(`/api/my/complaints?branch=${HALLE}`)).data.list;
  const lead1 = (await neu(e, { category: 'lead', level: 'company' })).data.id, team = (await neu(e)).data.id;
  // Die beschuldigte Leitung wird Gesellschafts-Admin, ein Kollege wird Leitung: beide lesen nichts Altes
  assert.equal((await admin.req('PUT', `/api/companies/1/admins/${halle}`)).status, 200); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(sf, HALLE);
  assert.deepEqual([await liest(m, lead1), await inListe(m, lead1), await liest(lead, team), await inListe(lead, team)], [false, false, false, false]); assert.deepEqual([await liest(g, lead1), await liest(m, team)], [true, true]);
  // Geht es um die Leitung, wird sie auch als Gesellschafts-Admin nicht angeboten
  assert.deepEqual(await wer(e, HALLE, 'lead', 'company'), [chefin]);
  // Einzige Leserin verliert die Rolle: Der Betreiber rückt nicht nach, die Person erfährt es einmal und wählt selbst
  remindOrphans(db); assert.equal((await admin.req('DELETE', `/api/companies/1/admins/${chefin}`)).status, 200); assert.deepEqual([await liest(g, lead1), await liest(m, lead1), await liest(admin, lead1)], [false, false, false]);
  remindOrphans(db); remindOrphans(db); assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'complaint' AND message LIKE '%Entscheidung%'").get().n, 1); assert.equal((await lst()).find((x) => x.id === lead1).orphan, true);
  assert.equal((await hoch(e, lead1, 'operator')).status, 200); assert.equal(await liest(admin, lead1), true); assert.equal((await lst()).find((x) => x.id === lead1).orphan, false);
}));

test('Nur an die Menschen, die im Formular standen', mit(async ({ db, uid, e, neu, wer }) => {
  const alt = await wer(e, HALLE, 'team', 'branch'); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(uid('demo.schichtfuehrer.halle'), HALLE);
  for (const readers of [alt, [], undefined, [1]]) assert.equal((await neu(e, { readers })).data.error, 'complaint_readers'); assert.equal(db.prepare('SELECT COUNT(*) n FROM complaints').get().n, 0); assert.equal((await neu(e)).status, 200);
}));

test('Passwort zurücksetzen öffnet der Leitung keine Beschwerde; wer sie liest, gibt sie wieder frei', mit(async ({ s, db, e, m, g, admin, neu, liest, uid }) => {
  const id = (await neu(e, { category: 'lead', level: 'company' })).data.id, konto = uid('demo.mitarbeiter.halle'); await g.post(`/api/complaints/${id}/message`, { text: 'Antwort (fiktiv)' });
  const code = (await m.post(`/api/staff/${konto}/reset`)).data.invite_code, falsch = s.client(); assert.equal((await falsch.post('/api/invite/redeem', { code, password: 'neues-passwort-1' })).status, 200);
  assert.equal(await liest(falsch, id), false); assert.equal((await falsch.post(`/api/complaints/${id}/message`, { text: 'im fremden Namen' })).status, 404); assert.equal((await falsch.post(`/api/complaints/${id}/unlock`)).status, 404);
  const sicht = [(await falsch.get(`/api/my/complaints?branch=${HALLE}`)).data.list, (await falsch.get(`/api/controls/mine?branch=${HALLE}`)).data.reminders.filter((x) => /Antwort/.test(x.message))]; assert.deepEqual(sicht, [[], []], 'auch nicht, dass es eine gibt');
  assert.equal((await g.get(`/api/complaints/${id}`)).data.author_state, 'locked'); assert.equal((await g.get('/api/complaints')).data.list[0].locked, true); const mark = async () => (await g.get(`/api/complaints/${id}`)).data.author_mark; await g.post(`/api/complaints/${id}/message`, { text: 'noch eine (fiktiv)' }); assert.deepEqual((await falsch.get(`/api/controls/mine?branch=${HALLE}`)).data.reminders.filter((x) => /Antwort/.test(x.message)), []);
  for (const c of [m, admin]) assert.equal((await c.post(`/api/complaints/${id}/unlock`)).status, 404); 
  // Zu früh: Solange der Code offen ist, könnte ihn noch die Leitung einlösen; und nur, was die lesende Person gesehen hat
  const alt = await mark(), c2 = (await m.post(`/api/staff/${konto}/reset`)).data.invite_code; for (const x of [alt, await mark()]) assert.equal((await g.post(`/api/complaints/${id}/unlock`, { mark: x })).data.error, 'complaint_unlock');
  assert.equal((await falsch.post('/api/invite/redeem', { code: c2, password: 'neues-passwort-1' })).status, 200); assert.equal((await g.post(`/api/complaints/${id}/unlock`, { mark: alt })).data.error, 'complaint_unlock'); assert.equal((await g.post(`/api/complaints/${id}/unlock`, { mark: await mark() })).status, 200); assert.equal(await liest(falsch, id), true);
  // Selbst geändertes Passwort sperrt nichts
  assert.equal((await falsch.post('/api/password', { current: 'neues-passwort-1', password: 'neues-passwort-2' })).status < 500, true); assert.equal(db.prepare('SELECT login_epoch n FROM users WHERE id = ?').get(konto).n, 2);
}));

test('Meldungen und Protokoll verraten nichts an andere', mit(async ({ db, uid, e, lead, m, g, admin, neu }) => {
  const id = (await neu(e, { level: 'operator', category: 'lead' })).data.id;
  for (const c of [lead, m, g, e]) { const alles = []; for (const p of [`/api/dashboard?branch=${HALLE}`, `/api/audit?branch=${HALLE}`, `/api/controls/mine?branch=${HALLE}`, '/api/complaints']) alles.push((await c.get(p)).data); assert.doesNotMatch(JSON.stringify(alles), /GEHEIMTEXT|[Bb]eschwerde|complaint/); }
  assert.doesNotMatch(JSON.stringify((await admin.get('/api/audit')).data), /complaint/); assert.match(id, /^[\w-]{20}$/, 'keine fortlaufende Nummer');
  assert.match(JSON.stringify((await admin.get(`/api/dashboard?branch=${HALLE}`)).data), /Beschwerde/); assert.doesNotMatch(JSON.stringify(db.prepare('SELECT message, ref FROM notifications WHERE kind = \'complaint\'').all()), /GEHEIMTEXT|Mitarbeiter A/);
  const a = db.prepare("SELECT actor_id, branch_id, payload FROM audit_log WHERE entity = 'complaint'").all().map((r) => ({ ...r })); assert.deepEqual(a, [{ actor_id: null, branch_id: null, payload: '{}' }]);
  await admin.post(`/api/complaints/${id}/message`, { text: 'Danke, ich kümmere mich (fiktiv)' }); const r = (await e.get(`/api/controls/mine?branch=${HALLE}`)).data.reminders.map((x) => x.message).join(); assert.match(r, /neue Antwort für dich/); assert.doesNotMatch(r, /[Bb]eschwerde|kümmere/);
  assert.equal((await m.post(`/api/notifications/${db.prepare("SELECT id FROM notifications WHERE kind = 'complaint' AND user_id = ?").get(uid('demo.admin')).id}/read`)).status, 404);
}));

test('Ablauf: gelesen, Antwort, Abschluss nur mit Text, erneutes Schreiben öffnet wieder, Weitergabe nimmt der alten Stelle den Zugang', mit(async ({ db, e, m, g, admin, neu, hoch, liest }) => {
  const id = (await neu(e)).data.id, z = async (c = e) => (await c.get(`/api/complaints/${id}`)).data; assert.equal((await z()).seen_at, null, 'eigenes Ansehen zählt nicht'); await z(m); assert.ok((await z()).seen_at);
  assert.equal((await m.post(`/api/complaints/${id}/message`, { text: ' ', close: true, seen: 1 })).data.error, 'text'); assert.equal((await e.post(`/api/complaints/${id}/message`, { text: 'weg', close: true })).data.error, 'close');
  await m.post(`/api/complaints/${id}/message`, { text: 'Wir reden morgen' }); assert.equal((await m.post(`/api/complaints/${id}/message`, { text: 'Geklärt', close: true, seen: 1 })).data.error, 'complaint_newer'); assert.equal((await z()).status, 'in_progress'); await m.post(`/api/complaints/${id}/message`, { text: 'Geklärt', close: true, seen: 2 }); assert.equal((await z()).status, 'closed');
  assert.equal((await m.post(`/api/complaints/${id}/message`, { text: 'noch was' })).data.error, 'complaint_closed'); await e.post(`/api/complaints/${id}/message`, { text: 'Nein, ist es nicht' }); assert.equal((await z()).status, 'open');
  for (const level of ['x', undefined]) assert.equal((await e.post(`/api/complaints/${id}/raise`, { level })).data.error, 'level'); assert.equal((await e.post(`/api/complaints/${id}/raise`, { level: 'operator', readers: [2] })).data.error, 'complaint_readers');
  assert.equal((await hoch(e, id, 'operator')).status, 200); assert.equal((await e.post(`/api/complaints/${id}/raise`, { level: 'branch' })).data.error, 'level'); assert.deepEqual([await liest(m, id), await liest(g, id), await liest(admin, id)], [false, false, true]); assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'complaint' AND user_id IN (SELECT id FROM users WHERE username LIKE 'demo.leitung%')").get().n, 0);
  assert.deepEqual((await z()).messages.map((x) => x.kind), ['text', 'text', 'closed', 'text', 'raised']); assert.throws(() => db.prepare("UPDATE complaint_messages SET body = 'x'").run(), /unveränderlich/);
}));

test('Angaben, Grenze und Kontolöschung; fremde Gesellschaft ist ausgeschlossen und die Filiale kann nicht wechseln', mit(async ({ s, db, uid, chefin, e, m, admin, neu, liest }) => {
  for (const [feld, x] of [['text', { text: 'kurz' }], ['text', { text: 'x'.repeat(4001) }], ['category', { category: 'x' }], ['level', { level: 'x' }]]) assert.equal((await neu(e, x)).data.error, feld); assert.equal((await neu(e, { branch: LEUNA })).status, 403);
  const erste = (await neu(e)).data.id, gleich = { text: 'Zweimal abgeschickt (fiktiv)' }, d = [await neu(e, gleich), await neu(e, gleich)].map((r) => r.data.id); assert.equal(d[0], d[1]); db.prepare("UPDATE complaints SET status = 'closed' WHERE ref = ?").run(d[0]); for (let n = 1; n < 10; n++) assert.equal((await neu(e)).status, 200); assert.equal((await neu(e)).data.error, 'complaint_limit');
  assert.equal((await admin.req('DELETE', `/api/companies/1/admins/${chefin}`)).status, 200); const cid = (await admin.post('/api/companies', { name: 'Zweite GmbH (fiktiv)', kind: 'franchise' })).data.id;
  db.prepare('DELETE FROM memberships WHERE branch_id = ? AND user_id IN (SELECT user_id FROM memberships WHERE branch_id = ?)').run(LEUNA, HALLE); emptyBranch(db, LEUNA); assert.equal((await admin.req('PUT', `/api/branches/${LEUNA}/company`, { company_id: cid })).status, 200); assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${chefin}`)).status, 200);
  const g2 = await s.client().as('manager_leuna'); assert.equal(await liest(g2, erste), false); assert.deepEqual((await g2.get('/api/complaints')).data.list, []); assert.equal((await admin.req('PUT', `/api/branches/${HALLE}/company`, { company_id: cid })).data.error, 'branch_in_use');
  const id = uid('demo.mitarbeiter.halle'); await m.post(`/api/staff/${id}/active`, { active: false }); assert.equal(deleteExpiredAccounts(db, s.uploadDir, new Date(Date.now() + 91 * 86_400_000)), 1); assert.equal((await m.get(`/api/complaints/${erste}`)).data.name, 'Gelöschtes Konto');
}));

test('Auch über das Konto einer lesenden Person liest niemand mit; die Person wählt neu', mit(async ({ s, db, chefin, e, g, admin, neu, hoch, wer, liest, inListe }) => {
  const id = (await neu(e, { level: 'company' })).data.id, code = (await admin.post(`/api/staff/${chefin}/reset`)).data.invite_code, falsch = s.client();
  // Code noch offen: weder bei der Neuwahl noch bei einer neuen Beschwerde wählbar
  assert.deepEqual((await e.get(`/api/complaints/${id}`)).data.raise_to.map((x) => x.level), ['operator']); assert.equal(await wer(e, HALLE, 'team', 'company'), undefined); assert.equal((await e.post(`/api/complaints/${id}/raise`, { level: 'company', readers: [chefin] })).data.error, 'complaint_readers');
  assert.equal((await falsch.post('/api/invite/redeem', { code, password: 'neues-passwort-1' })).status, 200);
  assert.deepEqual([await liest(falsch, id), await inListe(falsch, id)], [false, false]); for (const p of ['message', 'unlock']) assert.equal((await falsch.post(`/api/complaints/${id}/${p}`, { text: 'x', mark: 0 })).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'complaint' AND user_id = ?").get(chefin).n, 0, 'auch kein Hinweis'); assert.equal(await liest(g, id), false);
  const d = (await e.get(`/api/complaints/${id}`)).data; assert.equal(d.orphan, true); assert.deepEqual(d.raise_to.map((x) => x.level), ['company', 'operator']); assert.equal((await hoch(e, id, 'company')).status, 200); assert.equal(await liest(falsch, id), true, 'neu gewählt');
}));

test('Neu wählen ersetzt den Kreis, nie unter die erlaubte Stufe; Erinnerung nur einmal und nicht bei neu gesetztem Zugang; gleicher Text an andere Lesende ist eine neue Beschwerde', mit(async ({ db, uid, e, m, lead, admin, neu, wer, wahl, liest, inListe }) => {
  const sf = uid('demo.schichtfuehrer.halle'), rolle = (an) => db.prepare(an ? "INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')" : "DELETE FROM memberships WHERE user_id = ? AND branch_id = ? AND role = 'manager'").run(sf, HALLE), konto = uid('demo.mitarbeiter.halle');
  rolle(true); const gleich = { text: 'Derselbe Text an andere (fiktiv)' }, a = (await neu(e, gleich)).data.id; rolle(false); const b = (await neu(e, gleich)).data.id; assert.notEqual(a, b);
  assert.deepEqual([await liest(lead, a), await inListe(lead, a)], [false, false], 'Rolle verloren'); assert.equal((await e.post(`/api/complaints/${a}/raise`, { level: 'branch', readers: await wer(e, HALLE, 'team', 'branch'), mark: (await wahl(e, HALLE, 'team', 'branch')).mark })).status, 200); rolle(true); assert.deepEqual([await liest(lead, a), await inListe(lead, a), await liest(m, a)], [false, false, true], 'bei der Neuwahl nicht mehr dabei');
  rolle(false); db.prepare("INSERT INTO memberships (user_id, branch_id, role) VALUES (?,?,'manager')").run(konto, HALLE); assert.equal((await e.post(`/api/complaints/${a}/raise`, { level: 'branch', readers: [uid('demo.leitung.halle')] })).data.error, 'level', 'inzwischen selbst Leitung'); db.prepare("DELETE FROM memberships WHERE user_id = ? AND role = 'manager'").run(konto);
  const leer = () => db.prepare("SELECT COUNT(*) n FROM notifications WHERE message LIKE '%Entscheidung%'").get().n, o = (await neu(e, { level: 'operator' })).data.id; db.prepare("UPDATE users SET login_epoch = login_epoch + 1 WHERE username = 'demo.admin'").run();
  db.prepare('UPDATE users SET login_epoch = login_epoch + 1 WHERE id = ?').run(konto); remindOrphans(db); assert.equal(leer(), 0, 'Zugang neu gesetzt: kein Hinweis'); db.prepare('UPDATE users SET login_epoch = login_epoch - 1 WHERE id = ?').run(konto);
  remindOrphans(db); assert.equal(leer(), 1); db.prepare("UPDATE notifications SET read_at = 'x' WHERE message LIKE '%Entscheidung%'").run(); remindOrphans(db); assert.equal(leer(), 1, 'nur einmal, auch nach dem Lesen'); assert.ok(o && admin);
}));

test('Ohne Anmeldung beginnt kein Schreibvorgang', mit(async ({ s, db, e, neu }) => {
  const id = (await neu(e)).data.id, fremd = s.client(), echt = db.exec.bind(db); let n = 0; db.exec = (q) => { if (/^BEGIN/.test(q)) n++; return echt(q); };
  for (const p of ['raise', 'message', 'unlock']) assert.equal((await fremd.post(`/api/complaints/${id}/${p}`, { text: 'x' })).status, 401, p);
  assert.equal(n, 0); assert.equal((await e.post(`/api/complaints/${id}/message`, { text: 'x' })).status, 200); assert.ok(n > 0);
}));

// --- Befunde der unabhängigen Prüfung zu d0851307 (P2-A5-1 bis -3, P3) ------------------------------
const neuerZugang = async (s, db, admin, wen, pw = 'neues-passwort-1') => { const code = (await admin.post(`/api/staff/${wen}/reset`)).data.invite_code, c = s.client(); assert.equal((await c.post('/api/invite/redeem', { code, password: pw })).status, 200); return c; };

test('Zugang einer lesenden Person wechselt zwischen Anzeige und Absenden: nichts geht hinaus, erst neu wählen', mit(async ({ s, db, chefin, e, admin, neu, hoch, wahl, liest }) => {
  const n = () => db.prepare('SELECT COUNT(*) n FROM complaints').get().n, text = 'Vertraulich (fiktiv), lang genug', senden = (o) => e.post('/api/my/complaints', { branch: HALLE, category: 'team', level: 'company', text, readers: o.reader_ids, mark: o.mark });
  const alt = await wahl(e, HALLE, 'team', 'company'); const neueChefin = await neuerZugang(s, db, admin, chefin); const frisch = await wahl(e, HALLE, 'team', 'company');
  assert.deepEqual(frisch.reader_ids, alt.reader_ids, 'dieselben Personen'); assert.notEqual(frisch.mark, alt.mark); assert.equal((await senden(alt)).data.error, 'complaint_readers'); for (const mark of [undefined, '', 'x', { a: 1 }]) assert.equal((await senden({ ...alt, mark })).data.error, 'complaint_readers'); assert.equal(n(), 0);
  // Siegel einer anderen Auswahl gilt nicht
  assert.equal((await senden({ ...frisch, mark: (await wahl(e, HALLE, 'pay', 'company')).mark })).data.error, 'complaint_readers'); assert.equal((await senden(frisch)).status, 200); assert.equal(n(), 1);
  // Dasselbe beim Weitergeben
  const id = (await neu(e)).data.id, o = (await e.get(`/api/complaints/${id}`)).data.raise_to.find((x) => x.level === 'company'); await neuerZugang(s, db, admin, chefin, 'neues-passwort-2');
  assert.equal((await e.post(`/api/complaints/${id}/raise`, { level: 'company', readers: o.reader_ids, mark: o.mark })).data.error, 'complaint_readers'); assert.equal(db.prepare('SELECT level FROM complaints WHERE ref = ?').get(id).level, 'branch'); assert.equal((await hoch(e, id, 'company')).status, 200); assert.ok(neueChefin); assert.equal(await liest(e, id), true);
}));

test('„Gesendet“ heißt: Die gewählten Menschen können es lesen. Alte Fassung ohne wirksame Lesende zählt nicht als doppelt', mit(async ({ s, db, chefin, e, g, admin, neu, hoch, liest }) => {
  const x = { level: 'company', text: 'Zweimal derselbe Text (fiktiv)' }, a = (await neu(e, x)).data.id; assert.equal((await neu(e, x)).data.id, a, 'Doppelklick'); const c = await neuerZugang(s, db, admin, chefin);
  const b = (await neu(e, x)).data.id; assert.notEqual(b, a); assert.deepEqual([await liest(c, a), await liest(c, b)], [false, true]); assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'complaint' AND user_id = ? AND ref LIKE ?").get(chefin, `complaint:${b}:%`).n, 1);
  // Weitergegebenes, Abgeschlossenes und gleicher Text in einer Antwort sind nicht dieselbe Erstanfrage
  const y = { text: 'Noch ein Text (fiktiv)' }, d = (await neu(e, y)).data.id; await hoch(e, d, 'company'); assert.notEqual((await neu(e, { ...y, level: 'company' })).data.id, d);
  const z = { text: 'Dritter Text (fiktiv)' }, f = (await neu(e, z)).data.id; await e.post(`/api/complaints/${f}/message`, { text: 'Vierter Text (fiktiv)' }); assert.notEqual((await neu(e, { text: 'Vierter Text (fiktiv)' })).data.id, f); db.prepare("UPDATE complaints SET status = 'closed' WHERE ref = ?").run(f); assert.notEqual((await neu(e, z)).data.id, f); assert.ok(g);
}));

test('Rolle entzogen: Auch ein alter, ungelesener Hinweis auf die Beschwerde ist nicht mehr zu sehen', mit(async ({ db, uid, e, m, admin, neu, liest }) => {
  const halle = uid('demo.leitung.halle'), zweite = uid('demo.leitung.leuna'); assert.equal((await admin.req('PUT', `/api/companies/1/admins/${halle}`)).status, 200);
  // Halle ist Gesellschafts-Admin und Filialleitung zugleich und verliert nur die erste Rolle
  const id = (await neu(e, { level: 'company' })).data.id, hinweise = async (c) => (await c.get(`/api/dashboard?branch=${HALLE}`)).data.flatMap((x) => x.notifications).filter((x) => x.kind === 'complaint'); const nr = (await hinweise(m))[0].id; assert.equal(await liest(m, id), true);
  await neu(e, { level: 'company' }); assert.equal((await hinweise(m)).length, 2); assert.equal((await admin.req('DELETE', `/api/companies/1/admins/${halle}`)).status, 200); assert.equal(await liest(m, id), false);
  const d = (await m.get(`/api/dashboard?branch=${HALLE}`)).data; assert.equal(d.length, 1, 'bleibt Filialleitung'); assert.doesNotMatch(JSON.stringify(d), /[Bb]eschwerde|complaint/); assert.equal((await m.post(`/api/notifications/${nr}/read`)).status, 404);
  // Eine Beschwerde an die Filiale sieht sie weiterhin
  await neu(e); assert.equal((await hinweise(m)).length, 1); assert.ok(zweite);
}));

test('Startpasswort vom Betreiber: erst nach eigenem Passwort als Lesende wählbar, auch auf der Stufe Betreiber; Freischalten ebenso', mit(async ({ db, uid, chefin, e, g, admin, neu, wer, liest }) => {
  const muss = (wen, an) => db.prepare('UPDATE users SET must_change_password = ? WHERE id = ?').run(an, wen), chef = uid('demo.admin'), konto = uid('demo.mitarbeiter.halle');
  for (const [wen, level] of [[chef, 'operator'], [chefin, 'company']]) { assert.deepEqual(await wer(e, HALLE, 'team', level), [wen]); muss(wen, 1); assert.equal(await wer(e, HALLE, 'team', level), undefined, level); muss(wen, 0); }
  const id = (await neu(e, { level: 'company' })).data.id; db.prepare('UPDATE users SET login_epoch = login_epoch + 1, must_change_password = 1 WHERE id = ?').run(konto); const mark = (await g.get(`/api/complaints/${id}`)).data.author_mark;
  assert.equal((await g.post(`/api/complaints/${id}/unlock`, { mark })).data.error, 'complaint_unlock'); muss(konto, 0); assert.equal((await g.post(`/api/complaints/${id}/unlock`, { mark })).status, 200); assert.equal(await liest(e, id), true); assert.ok(admin);
}));
