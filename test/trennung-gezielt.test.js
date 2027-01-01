// Trennung gezielt: gültige, vollständige Eingaben gegen echte Datensätze der Filiale Halle – aus einer anderen Gesellschaft und aus der
// Nachbarfiliale derselben Gesellschaft. Verglichen wird die ganze Datenbank vor und nach jedem Aufruf (auch Tabellen ohne Filiale).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, emptyBranch, HALLE, LEUNA } from './helpers.js';
import { createSession } from '../server/auth.js';
import { berlinDate } from '../server/app.js';
const today = berlinDate();

async function welt(s, andere) {
 const { db } = s, admin = await s.client().as('admin');
 const uid = (n) => db.prepare('select id from users where username=?').get(n).id;
 const ins = (t, o) => { const k = Object.keys(o); return Number(db.prepare(`insert into ${t} (${k}) values (${k.map(() => '?')})`).run(...Object.values(o)).lastInsertRowid); };
 db.prepare('delete from memberships where branch_id=? and user_id in (select user_id from memberships where branch_id=?)').run(LEUNA,HALLE);
 let cid=1;
 if(andere){emptyBranch(db,LEUNA);cid=(await admin.post('/api/companies',{name:'Zweite GmbH (fiktiv)',kind:'franchise'})).data.id;const r=await admin.req('PUT',`/api/branches/${LEUNA}/company`,{company_id:cid});if(r.status!==200)throw new Error('Aufbau')}
 const M=await s.client().as('manager_halle'),E=await s.client().as('employee_halle');
 const opfer=uid('demo.mitarbeiter.halle'),lead=uid('demo.schichtfuehrer.halle');
 await M.get("/api/shift/tasks?branch=1&shift=open");
 // Objekte Halle
 const cph=await E.photo(HALLE,'certificate'),pph=await E.photo(HALLE,'problem');
 const cert=(await E.post('/api/certificates',{branch:1,type:'ifsg43',issued_on:today,media_id:cph})).data.id;
 const hold=(await E.post('/api/holds',{branch:1,item_name:'Testware',reason:'Test',qty:2})).data.id;
 const prob=(await E.post('/api/problems',{branch:1,description:'Test Defekt',media_id:pph})).data.id??db.prepare('select max(id) i from problems').get().i;
 const metro=(await M.post('/api/metro/assignments',{branch:1,user_id:opfer,due_on:today,renewal_months:12})).data.id;
 const hyg=ins('hygiene_checks',{branch_id:1,user_id:opfer,work_date:today,shift:'open',answers:'{}',all_ok:0,review_status:'pending'});
 await M.post('/api/drivers',{branch:1,user_id:lead});
 const cl=db.prepare('select id from control_lists where branch_id=1 and active=1').get()?.id;
 const run=(await E.post(`/api/controls/lists/${cl}/extra`)).data.id;
 const it=db.prepare('select id from control_items where list_id=?').get(cl)?.id??ins('control_items',{list_id:cl,name:'T',unit:'kg',position:1});
 const occ=db.prepare("select id from task_occurrences where branch_id=1 and status='open'").get().id;
 const pc=ins('photo_control_runs',{branch_id:1,occurrence_id:occ,work_date:today,owner_id:opfer,slots:'[{"text":{"de":"x","en":"x"}}]',status:'pending'});
 const pcm=ins('media',{...(({id,...r})=>r)(db.prepare('select * from media where id=?').get(pph)),purpose:'photo_control',storage_key:'pc-test'});
 const count=ins('pos_count_proposals',{branch_id:1,company_id:1,external_id:'ac-1-test-xxxx',payload:'{"lines":[]}',created_by:uid('demo.leitung.halle'),created_at:new Date().toISOString()});
 const fr=db.prepare('select id from fryers where branch_id=1').get()?.id;
 const pt=(await M.post('/api/pest/points',{branch:1,code:'T1',location:'Ort',kind:'monitor'})).data.id;
 const dev=(await M.post('/api/devices',{branch:1,name:'Gerät',kind:'fridge',location:'x'})).data.id??db.prepare('select id from devices where branch_id=1').get()?.id;
 const insp=(await M.post('/api/inspections',{branch:1})).data.id??db.prepare('select max(id) i from inspections').get().i;
 const retr=ins('retrainings',{branch_id:1,user_id:opfer,reason:'Test',source:'manager',status:'proposed',module_id:db.prepare('select id from train_modules').get().id});
 const prod=db.prepare('select id from products where branch_id=1').get()?.id;
 const tpl=db.prepare('select id from task_templates where branch_id=1').get()?.id;
 const st=db.prepare('select id from stations where branch_id=1').get().id;
 const sup=db.prepare("select name from sqlite_master where name='suppliers'").get();
 const ord=(await M.post('/api/stock/orders',{branch:1,item_id:it,qty:1})).data.id;
 const mar=db.prepare("select id from items").all()[0].id;const rec=db.prepare("select name from sqlite_master where name like 'marinade%'").all().map(x=>x.name);
 const batch=ins('marinade_batches',{branch_id:1,marinade_id:db.prepare('select id from marinades').get().id,recipe_version:1,meat_item_id:mar,meat_kg:5,ingredients:'[]',batch_code:'MAR-T',remaining_kg:5,created_by:opfer,status:'active'});
 const veh=ins('vehicles',{branch_id:1,label:'Auto Test'});
 const alert=ins('stock_alerts',{branch_id:1,item_id:it,level:'zero',qty:0,reported_by:opfer,status:'open'});
 const note=ins('notifications',{branch_id:1,kind:'x',message:'geheim'});
 const personal=ins('notifications',{branch_id:2,kind:'x',message:'persoenlich',user_id:uid('demo.leitung.leuna')});
 // Angriffe: [Methode, Pfad, Body, "eigene Filiale im Body erwartet Ablehnung"]
 const A=(fil)=>[
  ['GET',`/api/media/${cph}`],['GET',`/api/media/${pph}`],['GET',`/api/media/${pcm}`],
  ['POST',`/api/certificates/${cert}/review`,{status:'approved',note:'ok'}],
  ['POST',`/api/certificates/followup`,{branch:fil,user_id:opfer,issued_on:today}],
  ['POST',`/api/certificates`,{branch:fil,type:'ifsg43',issued_on:today,media_id:cph}],
  ['POST',`/api/metro/assignments`,{branch:fil,user_id:lead,due_on:today,renewal_months:12}],
  ['POST',`/api/metro/assignments/${metro}/cancel`,{}],
  ['POST',`/api/holds/${hold}/decide`,{decision:'disposed',correction:'entsorgt'}],
  ['POST',`/api/hygiene/${hyg}/review`,{decision:'blocked'}],
  ['POST',`/api/problems`,{branch:fil,description:'mit fremdem Foto',media_id:pph}],
  ['PATCH',`/api/problems/${prob}`,{priority:'high'}],['PATCH',`/api/problems/${prob}`,{assigned_to:lead}],['GET',`/api/problems/${prob}/events`],
  ['POST',`/api/problems/${prob}/resolve`,{note:'erledigt'}],
  ['GET',`/api/photo-controls/${pc}`],['POST',`/api/photo-controls/${pc}/review`,{decision:'rework',note:'neu bitte'}],['POST',`/api/photo-controls/${pc}/reset`,{note:'neu',owner_id:lead}],
  ['POST',`/api/pos/counts/${count}/retry`,{}],['GET',`/api/pos/counts?branch=${HALLE}`],['GET',`/api/pos/shifts?branch=${HALLE}`],['GET',`/api/pos/stock?branch=${HALLE}`],
  ['POST',`/api/staff/${opfer}/roles`,{}],['PUT',`/api/staff/${opfer}/roles`,{branch:fil,roles:['employee','trainer']}],
  ['POST',`/api/staff/${opfer}/reset`,{}],['POST',`/api/staff/${opfer}/active`,{active:false}],['POST',`/api/staff/${opfer}/active`,{active:true}],
  ['POST',`/api/drivers`,{branch:fil,user_id:opfer,licence_class:'B',licence_checked_on:today}],['POST',`/api/drivers/${lead}/deactivate`,{branch:fil}],
  ['POST',`/api/presence`,{branch:fil,shift:'open',user_id:opfer,status:'absent'}],
  ['POST',`/api/tasks/${occ}/assign`,{user_id:null}],['POST',`/api/tasks/${occ}/start`,{}],
  ['PUT',`/api/positions`,{branch:fil,date:today,shift:'open',assignments:[{station_id:st,user_id:opfer,training:false}]}],
  ['POST',`/api/readiness/${opfer}/release`,{branch:fil,prior_activity:true,note:'x'}],
  ['POST',`/api/retrainings`,{branch:fil,user_id:opfer,reason:'Test',module_id:db.prepare('select id from train_modules').get().id}],
  ['POST',`/api/retrainings/${retr}/review`,{approve:false,note:'nein'}],
  ['POST',`/api/controls/runs/${run}/assign`,{user_id:opfer}],['PUT',`/api/controls/lists/${cl}`,{due_times:'10:00'}],['POST',`/api/controls/lists/${cl}/items`,{name:'Neu'}],
  ['POST',`/api/stock/orders`,{branch:fil,item_id:it,qty:1}],['POST',`/api/stock/orders/${ord}/receive`,{qty:1}],['POST',`/api/stock/orders/${ord}/cancel`,{reason:'nein'}],['POST',`/api/stock/alerts/${alert}/ack`,{}],
  ['POST',`/api/marinades/batches/${batch}/rest`,{remaining_kg:2}],['POST',`/api/marinades/batches/${batch}/discard`,{reason:'weg'}],
  ['POST',`/api/oil/${fr}/event`,{type:'filter'}],['PATCH',`/api/oil/${fr}`,{name:'Neu'}],
  ['POST',`/api/pest/points/${pt}/check`,{result:'clear'}],['POST',`/api/devices/${dev}/service`,{type:'service',note:'x'}],['PUT',`/api/devices/${dev}`,{name:'Neu',kind:'fridge'}],
  ['GET',`/api/inspections/${insp}`],['PUT',`/api/inspections/${insp}/answers`,{answers:[]}],
  ['PATCH',`/api/products/${prod}`,{name:'Neu'}],['PUT',`/api/vehicles/${veh}`,{label:'Neu'}],['POST',`/api/notifications/${note}/read`,{}],['POST',`/api/notifications/${personal}/read`,{}],
  ['GET',`/api/reports/week?branch=1`],['GET',`/api/reports/daily?branch=1&date=${today}`],['GET',`/api/reports/daily.csv?branch=1&date=${today}`],['GET',`/api/daily?branch=1&shift=early`],['GET',`/api/daily/report?branch=1`],['GET',`/api/inventory?branch=1`],['GET','/api/reports/daily/summary'],['GET','/api/ops/overview'],['GET',`/api/staff?branch=1`],['GET',`/api/certificates?branch=1`],
  ['PUT','/api/admin/cert-links',{branch:fil}],['PUT',`/api/branches/2/company`,{company_id:1}],['PUT',`/api/companies/1/admins/${uid('demo.leitung.leuna')}`],['PATCH',`/api/companies/1`,{name:'Neu GmbH'}],
 ];
 const konten = [];
 for (const p of ['manager_leuna', 'employee_leuna']) konten.push([p, await s.client().as(p)]);
 if (andere) { const id = ins('users', { username: 'fremd.admin', display_name: 'Fremd Admin (fiktiv)', password_hash: 'x' }); assert.equal((await admin.req('PUT', `/api/companies/${cid}/admins/${id}`)).status, 200); const c = s.client(); c.cookie = 'fh_session=' + createSession(db, id); konten.push(['Gesellschafts-Admin', c]); }
 return { A, konten, M };
}
const tabellen = (db) => db.prepare("select name from sqlite_master where type='table' and name not in ('sessions','audit_log')").all().map((t) => t.name);
const bild = (db, namen) => new Map(namen.map((t) => [t, db.prepare(`select * from "${t}"`).all().map((r) => JSON.stringify(r))]));
/** Geänderte Zeilen, die nicht eindeutig zur eigenen Filiale gehören */
function fremdeAenderung(vor, nach, halle) {
 const out = [];
 for (const [t, a] of vor) { const b = nach.get(t), x = new Set(a), y = new Set(b); for (const z of [...a.filter((r) => !y.has(r)), ...b.filter((r) => !x.has(r))]) { const r = JSON.parse(z); if (r.branch_id !== LEUNA || ['user_id', 'assigned_to', 'owner_id'].some((k) => halle.includes(r[k]))) out.push(`${t}: ${z.slice(0, 120)}`); } }
 return out;
}

for (const andere of [true, false]) {
 test(`gezielte Angriffe mit gültigen Eingaben: ${andere ? 'andere Gesellschaft' : 'Nachbarfiliale derselben Gesellschaft'}`, async () => {
  const s = await startServer({ pos: { secret: 'x'.repeat(40), allowLocalHttp: true } });
  try {
   const { A, konten, M } = await welt(s, andere), namen = tabellen(s.db), befund = [];
   // Konten, die nur zu Halle gehören: Auch eine Zeile der eigenen Filiale darf nicht auf sie zeigen
   const halle = s.db.prepare('select distinct user_id u from memberships where branch_id = ? and user_id not in (select user_id from memberships where branch_id = ?)').all(HALLE, LEUNA).map((r) => r.u); assert.ok(halle.length > 2);
   for (const [wer, c] of konten) for (const filiale of [HALLE, LEUNA]) for (const [m, p, b] of A(filiale)) {
    const vor = bild(s.db, namen), a = await c.req(m, p, m === 'GET' ? undefined : b), was = `${wer} Filiale ${filiale} ${m} ${p} -> ${a.status}`;
    if (a.status >= 500) befund.push(was);
    if (a.status < 300 && filiale === HALLE && !/summary|overview|read$/.test(p)) befund.push(`angenommen: ${was}`);
    for (const x of fremdeAenderung(vor, bild(s.db, namen), halle)) befund.push(`${was} änderte ${x}`);
   }
   assert.deepEqual(befund, []);
   // Gegenprobe: Dieselben Eingaben gelingen der berechtigten Leitung – die Ablehnungen kommen also von der Trennung
   let ok = 0; for (const [m, p, b] of A(HALLE)) if ((await M.req(m, p, m === 'GET' ? undefined : b)).status < 300) ok++;
   assert.ok(ok >= 45, `nur ${ok} von ${A(HALLE).length} Eingaben sind für Berechtigte gültig`);
  } finally { await s.close(); }
 });
}
