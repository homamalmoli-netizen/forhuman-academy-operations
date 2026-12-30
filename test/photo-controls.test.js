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
