import {test,describe,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {startServer,HALLE,LEUNA} from './helpers.js';
import {berlinDate,generateTasks,purgeExpiredMedia} from '../server/app.js';
import {inspectPhoto} from '../server/photo-quality.js';

const sig=Buffer.from([137,80,78,71,13,10,26,10]);
function crc(buf){let c=-1;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^-1)>>>0;}
function chunk(type,d){const t=Buffer.from(type),b=Buffer.alloc(d.length+12);b.writeUInt32BE(d.length);t.copy(b,4);d.copy(b,8);b.writeUInt32BE(crc(b.subarray(4,8+d.length)),8+d.length);return b;}
function png(seed,{dark=false,metadata=false}={}){
 const w=320,h=240,header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
 const raw=Buffer.alloc((w*3+1)*h);let x=seed+1;for(let y=0;y<h;y++)for(let j=0;j<w*3;j++){x=(Math.imul(x,1664525)+1013904223)|0;raw[y*(w*3+1)+j+1]=dark?3:40+((x>>>24)%180);}
 return Buffer.concat([sig,chunk('IHDR',header),...(metadata?[chunk('tEXt',Buffer.from('GPS\0private'))]:[]),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
describe('Detailed photo controls: signed review, rework, pest points and privacy',()=>{
 let srv,emp,admin,manager,other,tid,id,point,pointRun;
 const capture=(c,id,slot,seed,opts={})=>c.req('POST',`/api/photo-controls/${id}/capture?slot=${slot}&privacy=1`,undefined,{raw:{data:png(seed,opts),type:'image/png'}});
 const getRun=()=>emp.get('/api/photo-controls/'+id);
 before(async()=>{
  srv=await startServer();emp=await srv.client().as('employee_halle');other=await srv.client().as('employee_leuna');admin=await srv.client().as('admin');manager=await srv.client().as('manager_halle');
 });
 after(()=>srv.close());
 test('quality parser rejects darkness and corrupt payloads; canonical hashes ignore metadata',()=>{
  assert.throws(()=>inspectPhoto(png(1,{dark:true})),/photo_quality/);
  assert.throws(()=>inspectPhoto(Buffer.from('not an image')),/photo_format/);
  const a=inspectPhoto(png(1)),b=inspectPhoto(png(1,{metadata:true}));
  assert.equal(a.digest,b.digest);assert.ok(!b.bytes.includes(Buffer.from('private')));
 });
 test('admin-only activation isolated by branch; creates daily pest and staff-room tasks once',async()=>{
  assert.equal((await emp.req('PUT','/api/photo-controls/config',{branch:HALLE,enabled:true,views:4})).status,403);
  for(let i=0;i<2;i++)assert.equal((await admin.req('PUT','/api/photo-controls/config',{branch:HALLE,enabled:true,views:4})).status,200);
  assert.equal((await other.get('/api/photo-controls/config?branch='+LEUNA)).data.enabled,false);
  assert.equal(srv.db.prepare("SELECT COUNT(*) n FROM task_templates WHERE branch_id=? AND seed_key='photo:pest-daily'").get(HALLE).n,1);
  generateTasks(srv.db,HALLE,berlinDate());
  tid=srv.db.prepare("SELECT o.id FROM task_occurrences o JOIN task_templates t ON t.id=o.template_id WHERE o.branch_id=? AND o.work_date=? AND json_extract(t.title,'$.de')='Spülbecken reinigen'").get(HALLE,berlinDate()).id;
  const task=(await emp.get('/api/tasks/'+tid+'?lang=ar')).data;
  assert.equal(task.photo_control.slots.length,8);
  assert.match(task.photo_control.slots[0].text.ar,/الحوض/);
  assert.equal((await emp.post('/api/tasks/'+tid+'/complete',{media_id:await emp.photo(HALLE)})).data.error,'photo_control_required');
  const r=await emp.post('/api/photo-controls/task/'+tid);assert.equal(r.status,200,JSON.stringify(r.data));id=r.data.id;
  assert.equal((await other.get('/api/photo-controls/'+id)).status,403);
  assert.equal((await other.post('/api/photo-controls/task/'+tid)).status,403);
 });
 test('each angle mandatory, before first, exact duplicate blocked, private media, no self approval',async()=>{
  assert.equal((await capture(emp,id,4,10)).data.error,'photo_before_first');
  assert.equal((await capture(emp,id,0,10,{dark:true})).data.error,'photo_quality');
  let r=await capture(emp,id,0,10);assert.equal(r.status,200,JSON.stringify(r.data));const media=r.data.id;
  assert.equal((await other.get('/api/media/'+media)).status,403);
  assert.equal((await manager.get('/api/media/'+media)).headers.get('cache-control'),'no-store');
  assert.equal((await capture(emp,id,1,10,{metadata:true})).data.error,'photo_duplicate');
  assert.equal((await emp.post('/api/photo-controls/'+id+'/submit',{result:'clear'})).data.error,'photo_incomplete');
  for(let i=1;i<8;i++){r=await capture(emp,id,i,10+i);assert.equal(r.status,200,JSON.stringify(r.data));}
  assert.equal((await emp.post('/api/photo-controls/'+id+'/submit',{result:'clear'})).status,200);
  assert.equal((await emp.post('/api/tasks/'+tid+'/complete',{})).data.error,'photo_control_required');
  assert.equal((await emp.post('/api/photo-controls/'+id+'/review',{decision:'approved',no_people:true})).status,403);
  assert.equal((await manager.post('/api/photo-controls/'+id+'/review',{decision:'approved'})).data.error,'photo_review');
 });
 test('rework needs a fresh complete round, approved photos enable task completion',async()=>{
  assert.equal((await manager.post('/api/photo-controls/'+id+'/review',{decision:'rework',note:'Abfluss neu fotografieren'})).status,200);
  assert.equal((await getRun()).data.round,2);assert.equal((await getRun()).data.evidence.length,0);
  assert.equal((await capture(emp,id,0,10)).data.error,'photo_duplicate');
  for(let i=0;i<8;i++){const r=await capture(emp,id,i,30+i);assert.equal(r.status,200,JSON.stringify(r.data));}
  assert.equal((await emp.post('/api/photo-controls/'+id+'/submit',{result:'clear'})).status,200);
  assert.equal((await manager.post('/api/photo-controls/'+id+'/review',{decision:'approved',no_people:true})).status,200);
  const r=await emp.post('/api/tasks/'+tid+'/complete',{});assert.equal(r.status,200,JSON.stringify(r.data));
  assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM task_evidence WHERE occurrence_id=?').get(tid).n,8);
  assert.equal((await manager.post('/api/tasks/'+tid+'/return',{note:'Nochmal prüfen'})).status,200);
  assert.equal((await emp.post('/api/tasks/'+tid+'/complete',{})).data.error,'photo_control_required');
 });
 test('pest station normal check requires two photos and a second person; suspect not blocked',async()=>{
  point=(await manager.post('/api/pest/points',{branch:HALLE,code:'P-01',location:'Unter der Spüle',kind:'monitor'})).data.id;
  assert.equal((await emp.post(`/api/pest/points/${point}/check`,{result:'ok'})).data.error,'photo_control_required');
  assert.equal((await emp.post(`/api/pest/points/${point}/check`,{result:'activity',media_id:await emp.photo(HALLE,'problem'),note:'Verdacht'})).status,200);
  pointRun=(await emp.post('/api/photo-controls/point/'+point)).data.id;
  assert.equal((await other.post('/api/photo-controls/point/'+point)).status,403);
  for(let i=0;i<2;i++)assert.equal((await capture(emp,pointRun,i,50+i)).status,200);
  assert.equal((await emp.post('/api/photo-controls/'+pointRun+'/submit',{result:'suspect',note:'Sichtbare Spuren'})).status,200);
  assert.equal((await manager.post('/api/photo-controls/'+pointRun+'/review',{decision:'approved',no_people:true})).data.error,'photo_review');
  assert.ok(srv.db.prepare("SELECT 1 FROM problems WHERE branch_id=? AND category='pest' AND description LIKE 'Fotokontrolle%'").get(HALLE));
  assert.equal((await manager.post('/api/photo-controls/'+pointRun+'/review',{decision:'rework',note:'Fachbetrieb prüfen lassen'})).status,200);
  for(let i=0;i<2;i++)assert.equal((await capture(emp,pointRun,i,55+i)).status,200);
  assert.equal((await emp.post('/api/photo-controls/'+pointRun+'/submit',{result:'clear'})).status,200);
  assert.equal((await manager.post('/api/photo-controls/'+pointRun+'/review',{decision:'approved',no_people:true})).status,200);
  assert.equal((await emp.post(`/api/pest/points/${point}/check`,{result:'ok'})).status,200);
  assert.equal((await emp.post(`/api/pest/points/${point}/check`,{result:'ok'})).data.error,'photo_used');
 });
 test('a later hazard report keeps its own new photo, never the approved control photo',async()=>{
  const approved=srv.db.prepare("SELECT media_id FROM pest_point_checks WHERE point_id=? AND result='ok'").get(point).media_id;
  for(const result of ['activity','damaged','missing']){
   assert.equal((await emp.post(`/api/pest/points/${point}/check`,{result})).data.error,'photo');
   const media=await emp.photo(HALLE,'problem'),r=await emp.post(`/api/pest/points/${point}/check`,{result,media_id:media});
   assert.equal(r.status,200,JSON.stringify(r.data));
   assert.equal(srv.db.prepare('SELECT media_id FROM pest_point_checks WHERE id=?').get(r.data.id).media_id,media);
   assert.equal(srv.db.prepare('SELECT media_id FROM problems WHERE id=?').get(r.data.problem_id).media_id,media);
   assert.notEqual(media,approved);
  }
 });
 test('reassigned task hands the photo run to the new person in a new round; old evidence stays, no self approval',async()=>{
  const uid=name=>srv.db.prepare('SELECT id FROM users WHERE username=?').get(name).id;
  const A=uid('demo.mitarbeiter.halle'),M=uid('demo.leitung.halle');
  const t=srv.db.prepare("SELECT o.id,o.shift FROM task_occurrences o JOIN task_templates t ON t.id=o.template_id WHERE o.branch_id=? AND o.work_date=? AND o.status='open' AND t.seed_key='photo:staff-room'").get(HALLE,berlinDate());
  const assign=user_id=>admin.post(`/api/tasks/${t.id}/assign`,{user_id});
  const ev=()=>srv.db.prepare('SELECT round,slot,media_id FROM photo_control_evidence WHERE run_id=? ORDER BY round,slot').all(run);
  assert.equal((await assign(A)).status,200);
  const run=(await emp.post('/api/photo-controls/task/'+t.id)).data.id;
  for(let i=0;i<8;i++)assert.equal((await capture(emp,run,i,200+i)).status,200);
  assert.equal((await emp.post('/api/photo-controls/'+run+'/submit',{result:'clear'})).status,200);
  const old=ev();
  assert.equal((await assign(A)).status,200);
  assert.equal((await emp.get('/api/photo-controls/'+run)).data.status,'pending','gleiche Person: nichts ändert sich');
  for(const x of [M,null])assert.equal((await assign(x)).data.error,'photo_pending');
  assert.equal((await admin.post('/api/photo-controls/'+run+'/review',{decision:'rework',note:'Neu fotografieren'})).status,200);
  assert.equal((await assign(M)).status,200);
  const opened=await manager.post('/api/photo-controls/task/'+t.id);
  assert.equal(opened.status,200,JSON.stringify(opened.data));assert.equal(opened.data.id,run);
  const r=(await manager.get('/api/photo-controls/'+run)).data;
  assert.deepEqual([r.owner_id,r.round,r.status,r.evidence.length],[M,3,'rework',0]);
  assert.deepEqual(ev(),old,'alte Nachweise unverändert');
  assert.equal((await manager.get('/api/media/'+old[0].media_id)).status,200);
  assert.equal((await capture(emp,run,0,220)).status,403);
  assert.equal((await manager.post('/api/photo-controls/'+run+'/review',{decision:'approved',no_people:true})).status,403);
  for(let i=0;i<8;i++)assert.equal((await capture(manager,run,i,230+i)).status,200);
  assert.equal((await manager.post('/api/photo-controls/'+run+'/submit',{result:'clear'})).status,200);
  assert.equal((await manager.post('/api/photo-controls/'+run+'/review',{decision:'approved',no_people:true})).status,403);
  assert.equal((await admin.post('/api/photo-controls/'+run+'/review',{decision:'approved',no_people:true})).status,200);
  assert.equal(ev().length,16);
  const log=srv.db.prepare("SELECT payload FROM audit_log WHERE action='photo_handover' AND entity_id=?").all(run).map(x=>JSON.parse(x.payload));
  assert.deepEqual(log.map(x=>[x.from,x.to,x.round,x.status]),[[A,M,2,'rework']]);
  // Automatische Verteilung: begonnene Fotokontrolle bleibt bei der Person, bei Abwesenheit geht sie über
  const S=uid('demo.schichtfuehrer.halle'),lead=await srv.client().as('shift_lead_halle');
  const state=()=>{const x=srv.db.prepare('SELECT owner_id,round FROM photo_control_runs WHERE id=?').get(run);return [srv.db.prepare('SELECT assigned_to FROM task_occurrences WHERE id=?').get(t.id).assigned_to,x.owner_id,x.round];};
  assert.equal((await assign(S)).status,200);
  assert.deepEqual(state(),[S,S,4]);
  srv.db.prepare("UPDATE task_occurrences SET assignment_mode='auto' WHERE id=?").run(t.id);
  assert.equal((await lead.post('/api/presence',{branch:HALLE,shift:t.shift})).status,200);
  assert.equal((await emp.post('/api/presence',{branch:HALLE,shift:t.shift})).status,200);
  assert.deepEqual(state(),[S,S,4]);
  assert.equal((await manager.post('/api/presence',{branch:HALLE,shift:t.shift,user_id:S,status:'absent'})).status,200);
  assert.deepEqual(state(),[A,A,5]);
  assert.equal((await emp.post('/api/photo-controls/task/'+t.id)).status,200);
  // Eingereicht mit Verdacht: weder Abwesenheit noch Folgetag nehmen der Leitung die Prüfung weg
  for(let i=0;i<8;i++)assert.equal((await capture(emp,run,i,240+i)).status,200);
  assert.equal((await emp.post('/api/photo-controls/'+run+'/submit',{result:'suspect',note:'Spuren am Boden'})).status,200);
  const full=()=>{const x=srv.db.prepare('SELECT status,finding FROM photo_control_runs WHERE id=?').get(run);return [...state(),x.status,x.finding];};
  const waiting=[A,A,5,'pending','Spuren am Boden'];
  const presence=(user_id,status)=>manager.post('/api/presence',{branch:HALLE,shift:t.shift,user_id,status});
  assert.equal((await presence(S,'present')).status,200);
  assert.equal((await presence(A,'absent')).status,200);
  assert.deepEqual(full(),waiting,'Abwesenheit');
  srv.db.prepare('DELETE FROM shift_presence WHERE user_id=?').run(A);
  srv.db.prepare("UPDATE task_occurrences SET work_date=date(work_date,'-1 day') WHERE id=?").run(t.id);
  assert.equal((await presence(S,'present')).status,200);
  assert.deepEqual(full(),waiting,'Folgetag');
  assert.equal((await assign(S)).data.error,'photo_pending');
  assert.deepEqual(full(),waiting);
  assert.equal((await manager.post('/api/photo-controls/'+run+'/review',{decision:'rework',note:'Fachbetrieb prüfen lassen'})).status,200);
  assert.equal((await presence(S,'present')).status,200);
  assert.deepEqual(full(),[S,S,7,'rework','Spuren am Boden'],'nach Entscheidung: Übergabe, Befund bleibt');
 });
 test('retention makes files unavailable; no fabricated evidence',async()=>{
  const r=(await emp.get('/api/photo-controls/'+pointRun)).data;
  const media=r.evidence[0].media_id;
  purgeExpiredMedia(srv.db,srv.uploadDir,new Date(Date.now()+366*86400e3));
  assert.equal((await emp.get('/api/media/'+media)).status,404);
 });
});

test('AI pre-check cannot release a photo; concern requires human justification; paid once; shift lead reviews, never own or foreign photos',async()=>{
 let calls=0;
 const srv=await startServer({photoVision:async(bytes,point)=>{calls++;assert.ok(bytes.subarray(0,8).equals(sig));assert.ok(point);return 'possible_pest';}});
 try{
  const a=await srv.client().as('admin'),m=await srv.client().as('manager_halle'),e=await srv.client().as('employee_halle'),l=await srv.client().as('shift_lead_halle'),f=await srv.client().as('manager_leuna');
  await a.req('PUT','/api/photo-controls/config',{branch:HALLE,enabled:true,views:2});
  const p=(await m.post('/api/pest/points',{branch:HALLE,code:'AI-01',location:'Demo',kind:'monitor'})).data.id;
  const r=(await e.post('/api/photo-controls/point/'+p)).data.id;
  for(let i=0;i<2;i++)assert.equal((await e.req('POST',`/api/photo-controls/${r}/capture?slot=${i}&privacy=1`,undefined,{raw:{data:png(100+i),type:'image/png'}})).status,200);
  await e.post('/api/photo-controls/'+r+'/submit',{result:'clear'});
  assert.equal((await e.post('/api/photo-controls/'+r+'/analyze',{slot:0,no_people:true})).status,403);
  assert.equal((await m.post('/api/photo-controls/'+r+'/analyze',{slot:0})).data.error,'privacy');
  assert.equal(calls,0);
  assert.equal((await m.post('/api/photo-controls/'+r+'/analyze',{slot:0,no_people:true})).data.result,'possible_pest');
  assert.equal(calls,1);
  assert.equal((await l.post('/api/photo-controls/'+r+'/analyze',{slot:0,no_people:true})).data.result,'possible_pest');assert.equal(calls,1); // schon ausgewertet: kein zweiter Aufruf
  assert.equal((await l.post('/api/photo-controls/'+r+'/analyze',{slot:1,no_people:true})).status,200);assert.equal(calls,2);
  for(const x of ['analyze','review'])assert.equal((await f.post(`/api/photo-controls/${r}/${x}`,{slot:0,no_people:true,decision:'approved'})).status,403);
  const seen=(await l.get('/api/photo-controls/'+r)).data;assert.equal((await l.get('/api/media/'+seen.evidence[0].media_id)).status,200);
  assert.ok((await l.get('/api/photo-controls?branch='+HALLE)).data.some(x=>x.id===r));
  assert.equal((await l.post('/api/photo-controls/'+r+'/reset',{note:'x'})).status,403);
  assert.equal((await e.get('/api/photo-controls/'+r)).data.status,'pending');
  assert.equal((await m.post('/api/photo-controls/'+r+'/review',{decision:'approved',no_people:true})).data.error,'note');
  assert.equal((await l.post('/api/photo-controls/'+r+'/review',{decision:'approved',no_people:true,note:'Vor Ort geprüft: Schatten'})).status,200);
  const p2=(await m.post('/api/pest/points',{branch:HALLE,code:'AI-02',location:'Demo',kind:'monitor'})).data.id,own=(await l.post('/api/photo-controls/point/'+p2)).data.id;
  for(let i=0;i<2;i++)assert.equal((await l.req('POST',`/api/photo-controls/${own}/capture?slot=${i}&privacy=1`,undefined,{raw:{data:png(200+i),type:'image/png'}})).status,200);
  await l.post('/api/photo-controls/'+own+'/submit',{result:'clear'});
  assert.equal((await l.post('/api/photo-controls/'+own+'/review',{decision:'approved',no_people:true})).status,403);
  assert.equal((await l.post('/api/photo-controls/'+own+'/analyze',{slot:0,no_people:true})).status,403);
 }finally{await srv.close();}
});

test('AI attempts are limited per photo, refusals are free, no approval or lost finding while the AI is running',async()=>{
 const {AiError}=await import('../server/ai-gateway.js');
 let next,calls=0;const srv=await startServer({photoVision:async()=>{calls++;return next();}});
 try{
  const a=await srv.client().as('admin'),m=await srv.client().as('manager_halle'),e=await srv.client().as('employee_halle');
  await a.req('PUT','/api/photo-controls/config',{branch:HALLE,enabled:true,views:2});
  const p=(await m.post('/api/pest/points',{branch:HALLE,code:'AI-03',location:'Demo',kind:'monitor'})).data.id,r=(await e.post('/api/photo-controls/point/'+p)).data.id;
  for(let i=0;i<2;i++)await e.req('POST',`/api/photo-controls/${r}/capture?slot=${i}&privacy=1`,undefined,{raw:{data:png(300+i),type:'image/png'}});
  await e.post('/api/photo-controls/'+r+'/submit',{result:'clear'});
  const run=(slot=0)=>m.post('/api/photo-controls/'+r+'/analyze',{slot,no_people:true}),ok={decision:'approved',no_people:true};
  next=()=>{throw new AiError('budget_erschoepft');};for(let i=0;i<4;i++)assert.match((await run()).data.message,/Budget/);
  next=()=>{throw new AiError('antwort_ungueltig');};for(let i=0;i<5;i++)assert.equal((await run()).status,409);
  assert.equal(calls,6);assert.equal((await run()).data.error,'vision_tries');
  let free;next=()=>new Promise(x=>{free=()=>x('possible_pest');});const waiting=run(1);while(!free)await new Promise(x=>setTimeout(x,5));
  assert.equal((await m.post('/api/photo-controls/'+r+'/review',ok)).data.error,'vision_busy');
  free();assert.equal((await waiting).data.result,'possible_pest');
  assert.equal((await m.post('/api/photo-controls/'+r+'/review',ok)).data.error,'note');
  assert.equal((await m.post('/api/photo-controls/'+r+'/review',{...ok,note:'Vor Ort geprüft'})).status,200);
 }finally{await srv.close();}
});
