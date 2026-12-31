import {test,describe,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {startServer,HALLE} from './helpers.js';
import {HACCP_BANK} from '../server/training-haccp.js';
import { seedTraining } from '../server/training.js';

describe('HACCP-Fragen: verbindlich in Stufenprüfung und Abschlussprüfung',()=>{
 let srv,emp,admin,mod;
 before(async()=>{srv=await startServer();emp=await srv.client().as('employee_halle');admin=await srv.client().as('admin');
 mod=srv.db.prepare("SELECT m.id FROM train_modules m JOIN train_areas a ON m.area_id=a.id WHERE a.code='reinigung' AND level=1").get().id;});
 after(()=>srv.close());
 const plan=id=>JSON.parse(srv.db.prepare('SELECT plan FROM train_attempts WHERE id=?').get(id).plan);
 const question=id=>srv.db.prepare('SELECT * FROM train_questions WHERE id=?').get(id);
 test('original questions seeded exactly once in all three languages; existing question edits not overwritten',()=>{
   const expected=Object.values(HACCP_BANK).flat().length;
   const rows=()=>srv.db.prepare("SELECT * FROM train_questions WHERE seed_key LIKE 'haccp:%'").all();
   assert.equal(rows().length,expected);
   for(const q of rows()){const c=JSON.parse(q.content);assert.ok(q.safety);for(const l of ['de','en','ar']){assert.equal(c[l].options.length,3);assert.ok(c[l].explain);}}
   const q=rows()[0];srv.db.prepare('UPDATE train_questions SET status=? WHERE id=?').run('archived',q.id);
   seedTraining(srv.db);assert.equal(rows().length,expected);assert.equal(question(q.id).status,'archived');
   srv.db.prepare("UPDATE train_questions SET status='active' WHERE id=?").run(q.id);
 });
 test('seven HACCP principle questions never omitted from foundation exam, even with shuffled pool; wrong answer fails',async()=>{
   const info=(await emp.get(`/api/train/modules/${mod}?branch=${HALLE}&lang=ar`)).data;
   assert.equal(info.haccp_active,7);assert.equal(info.haccp_notes.length,7);
   assert.match(info.haccp_notes[0],/[؀-ۿ]/);
   for(let i=0;i<3;i++){
     const a=await emp.post(`/api/train/modules/${mod}/start`,{branch:HALLE,lang:'ar'});
     assert.equal(a.status,200);
     const p=plan(a.data.attempt_id);
     assert.equal(p.length,20);
     assert.equal(p.filter(x=>question(x.q).seed_key.startsWith('haccp:')).length,7);
     if(i===2){
       const index=p.findIndex(x=>question(x.q).seed_key.startsWith('haccp:'));
       const answers=p.map((q,j)=>j===index?q.order.findIndex(x=>x!==0):q.order.indexOf(0));
       const result=(await emp.post(`/api/train/attempts/${a.data.attempt_id}/submit`,{answers})).data;
       assert.equal(result.score,19);assert.equal(result.safety_ok,false);assert.equal(result.passed,false);
     }
   }
 });
 test('safety questions are never pushed out by HACCP questions, even with more than 20 of them',async()=>{
   const active=()=>srv.db.prepare("SELECT id,safety FROM train_questions WHERE module_id=? AND status='active'").all(mod);
   const start=async()=>plan((await emp.post(`/api/train/modules/${mod}/start`,{branch:HALLE})).data.attempt_id).map(x=>x.q);
   const check=async size=>{const safety=active().filter(q=>q.safety).map(q=>q.id);for(let i=0;i<5;i++){const p=await start();assert.equal(p.length,size);assert.equal(new Set(p).size,size);assert.ok(safety.every(id=>p.includes(id)));}};
   await check(20);
   const extra=active().filter(q=>!q.safety).slice(0,6).map(q=>q.id);
   for(const id of extra)srv.db.prepare('UPDATE train_questions SET safety=1 WHERE id=?').run(id);
   const n=active().filter(q=>q.safety).length;assert.ok(n>20);await check(n);
   for(const id of extra)srv.db.prepare('UPDATE train_questions SET safety=0 WHERE id=?').run(id);
 });
 test('archiving all HACCP questions blocks new exam',async()=>{
   srv.db.prepare("UPDATE train_questions SET status='archived' WHERE module_id=? AND seed_key LIKE 'haccp:%'").run(mod);
   assert.equal((await emp.post(`/api/train/modules/${mod}/start`,{branch:HALLE})).data.error,'haccp_missing');
   srv.db.prepare("UPDATE train_questions SET status='active' WHERE module_id=? AND seed_key LIKE 'haccp:%'").run(mod);
 });
 test('final exam includes at least one HACCP question for each affected mandatory area',async()=>{
   const u=(await emp.get('/api/me')).data.id;
   const {academyRequired}=await import('../server/readiness.js');
   const areas=academyRequired(srv.db,HALLE);
   for(const a of areas){
     const m=srv.db.prepare('SELECT id FROM train_modules WHERE area_id=? AND level=1').get(a.id);
     srv.db.prepare("UPDATE train_modules SET content_status='approved' WHERE id=?").run(m.id);
     const attempt=Number(srv.db.prepare("INSERT INTO train_attempts(user_id,module_id,module_version,branch_id,lang,plan,submitted_at,score,total,safety_ok,passed) VALUES(?,?,1,?,'de','[]',strftime('%Y-%m-%dT%H:%M:%fZ','now'),20,20,1,1)").run(u,m.id,HALLE).lastInsertRowid);
     srv.db.prepare('INSERT OR IGNORE INTO train_certificates(user_id,module_id,module_version,branch_id,attempt_id,code) VALUES(?,?,1,?,?,?)').run(u,m.id,HALLE,attempt,'TEST-HACCP-'+m.id);
   }
   const a=await emp.post('/api/train/final/start',{branch:HALLE});assert.equal(a.status,200);
   const p=JSON.parse(srv.db.prepare('SELECT plan FROM train_final_attempts WHERE id=?').get(a.data.attempt_id).plan);
   for(const area of areas.filter(a=>HACCP_BANK[a.code+':1'])) assert.ok(p.some(q=>question(q.q).seed_key?.startsWith('haccp:'+area.code+':1:')),area.code);
 });
});
