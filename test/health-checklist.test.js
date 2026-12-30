import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { berlinDate, purgeExpiredMedia } from '../server/app.js';
import { readiness } from '../server/readiness.js';

test('Gesundheitspass: amtliche Filiallinks, persönliche Checkliste, Prüfung und Nachweisaufbewahrung', async (t) => {
  const srv = await startServer({ demo: true });
  t.after(() => srv.close());
  const admin = await srv.client().as('admin');
  const emp = await srv.client().as('employee_halle');
  const mgr = await srv.client().as('manager_halle');
  const mgr2 = await srv.client().as('manager_leuna');
  const leuna = await srv.client().as('employee_leuna');
  const uid = srv.db.prepare("SELECT id FROM users WHERE username='demo.mitarbeiter.halle'").get().id;
  const welcome = async (c, b) => (await c.get(`/api/welcome?branch=${b}`)).data;
  const check = async (c, b) => (await c.get(`/api/readiness/me?branch=${b}`)).data.items;
  assert.match((await welcome(emp, HALLE)).links.ifsg43.url, /^https:\/\/halle.de\//);
  assert.match((await welcome(leuna, LEUNA)).links.ifsg43.url, /^https:\/\/www.muecheln.de\//);
  assert.equal((await check(emp, HALLE)).find(i=>i.key==='ifsg43').state, 'missing');

  // Filialbezogene Linkpflege nur durch Betreiber.
  const link = { branch: HALLE, ifsg43: { url: 'https://example.org/halle' }, metro_hygiene: { url: 'https://www.metro.de/wissen/etraining/haccp' } };
  assert.equal((await mgr.req('PUT','/api/admin/cert-links',link)).status,403);
  assert.equal((await admin.req('PUT','/api/admin/cert-links',{...link,ifsg43:{url:'javascript:alert(1)'}})).status,400);
  assert.equal((await admin.req('PUT','/api/admin/cert-links',link)).status,200);
  assert.equal((await welcome(emp, HALLE)).links.ifsg43.url,link.ifsg43.url);
  assert.match((await welcome(leuna, LEUNA)).links.ifsg43.url, /^https:\/\/www.muecheln.de\//);
  assert.equal((await admin.req('PUT','/api/admin/cert-links',{...link,ifsg43:{url:''}})).status,200);
  assert.match((await welcome(emp, HALLE)).links.ifsg43.url, /^https:\/\/halle.de\//);

  // Upload ist noch keine Freigabe. Die andere Filialleitung darf nicht prüfen.
  const media = await emp.photo(HALLE, 'certificate');
  const c = await emp.post('/api/certificates',{branch:HALLE,type:'ifsg43',issued_on:berlinDate(),media_id:media});
  assert.equal(c.status,200);
  assert.equal((await check(emp, HALLE)).find(i=>i.key==='ifsg43').state,'pending');
  assert.equal((await mgr2.post(`/api/certificates/${c.data.id}/review`,{status:'approved'})).status,403);
  assert.equal((await mgr.post(`/api/certificates/${c.data.id}/review`,{status:'approved'})).status,200);
  assert.equal((await check(emp, HALLE)).find(i=>i.key==='ifsg43').ok,true);
  assert.equal((await mgr.get(`/api/certificates?branch=${HALLE}`)).data.people.find(p=>p.id===uid).ifsg43.media_id,media);
  srv.db.prepare("INSERT INTO memberships (user_id,branch_id,role) VALUES (?,?,'employee')").run(uid, LEUNA);
  assert.equal((await check(emp, LEUNA)).find(i=>i.key==='ifsg43').state,'missing');

  // Folgebelehrung pro Filiale, Ablauf nach zwei Kalenderjahren.
  assert.equal((await mgr.post('/api/certificates/followup',{branch:HALLE,user_id:uid,issued_on:'2024-02-31'})).status,400);
  assert.equal((await mgr.post('/api/certificates/followup',{branch:HALLE,user_id:uid,issued_on:'2024-02-29'})).status,200);
  const item = (day,b=HALLE)=>readiness(srv.db,uid,b,day).items.find(i=>i.key==='employer_instruction');
  assert.equal(item('2026-02-28').due_on,'2026-02-28');
  assert.equal(item('2026-02-28').ok,true);
  assert.equal(item('2026-03-01').state,'expired');
  assert.equal(item('2026-02-28',LEUNA).state,'missing');

  // Aktive §43-Bescheinigungen bleiben von Foto-Löschfrist ausgenommen.
  purgeExpiredMedia(srv.db,srv.uploadDir,new Date(Date.now()+366*86400e3));
  assert.equal(srv.db.prepare('SELECT purged_at FROM media WHERE id=?').get(media).purged_at,null);
  assert.equal((await emp.get(`/api/media/${media}`)).status,200);
  assert.equal((await mgr2.get(`/api/media/${media}`)).status,403);
  assert.equal((await mgr.get(`/api/media/${media}`)).status,200);
  // Ein bereits früher gelöschter Nachweis zählt nicht als erfüllt.
  srv.db.prepare("UPDATE media SET purged_at='2026-01-01' WHERE id=?").run(media);
  assert.equal((await check(emp, HALLE)).find(i=>i.key==='ifsg43').state,'missing');
});
