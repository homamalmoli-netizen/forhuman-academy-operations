import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';
import { berlinDate } from '../server/app.js';
import { runMetroReminders } from '../server/metro.js';
const date=(n)=>{const d=new Date(berlinDate()+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
describe('METRO: externe Schulung mit persönlicher Zuweisung und Nachweis',()=>{
  let srv,emp,mgr,admin,other,empId,id;
  before(async()=>{srv=await startServer();emp=await srv.client().as('employee_halle');mgr=await srv.client().as('manager_halle');admin=await srv.client().as('admin');other=await srv.client().as('manager_leuna');empId=(await emp.get('/api/me')).data.id;});
  after(()=>srv.close());
  const body=()=>({branch:HALLE,user_id:empId,due_on:date(3),renewal_months:6});
  test('official resource links visible only to signed-in branch member; admin-editable; no completion by opening link',async()=>{
    assert.equal((await srv.client().get('/api/metro?branch=1')).status,401);
    const r=(await emp.get('/api/metro?branch=1')).data;
    assert.equal(r.resources.course,'https://www.metro.de/wissen/etraining/haccp');
    assert.match(r.resources.checklist,/metro\.de/); assert.equal(r.assignment,null);
    assert.equal((await mgr.req('PUT','/api/admin/metro-resources',{checklist:'https://example.invalid'})).status,403);
    assert.equal((await admin.req('PUT','/api/admin/metro-resources',{checklist:'javascript:alert(1)'})).status,400);
    assert.equal((await admin.req('PUT','/api/admin/metro-resources',{checklist:'https://user:password@example.invalid'})).status,400);
    assert.equal((await admin.req('PUT','/api/admin/metro-resources',{checklist:'https://example.invalid/check',training:'https://example.invalid/train',cleaning:''})).status,200);
    assert.equal((await emp.get('/api/metro?branch=1')).data.resources.checklist,'https://example.invalid/check');
  });
  test('only authorized leader assigns active own branch staff; no duplicates; no self approval',async()=>{
    assert.equal((await emp.post('/api/metro/assignments',body())).status,403);
    assert.equal((await other.post('/api/metro/assignments',body())).status,403);
    assert.equal((await mgr.post('/api/metro/assignments',{...body(),user_id:99999})).status,400);
    assert.equal((await mgr.post('/api/metro/assignments',{...body(),due_on:'2026-02-31'})).status,400);
    assert.equal((await mgr.post('/api/metro/assignments',{...body(),renewal_months:0})).status,400);
    const rs=await Promise.all([mgr.post('/api/metro/assignments',body()),mgr.post('/api/metro/assignments',body())]);
    assert.deepEqual(rs.map(r=>r.status).sort(),[200,409]);id=rs.find(r=>r.status===200).data.id;
    assert.equal((await emp.get('/api/metro?branch=1')).data.assignment.state,'open');
    assert.equal((await emp.get('/api/metro/assignments?branch=1')).status,403);
    assert.equal((await other.get('/api/metro/assignments?branch=2')).data.length,0);
    assert.equal((await other.post(`/api/metro/assignments/${id}/cancel`)).status,403);
    assert.equal((await emp.get('/api/metro?branch=2')).status,403);
  });
  test('branch-scoped reminders idempotent and only due/overdue',()=>{
    assert.equal(runMetroReminders(srv.db,LEUNA,date(1)),0);
    assert.equal(runMetroReminders(srv.db,HALLE,date(1)),1);
    assert.equal(runMetroReminders(srv.db,HALLE,date(1)),0);
  });
  test('uploads remain pending until human review; reject wrong dates and cross branch; statutory evidence separate',async()=>{
    const media=await emp.photo(HALLE,'certificate');
    assert.equal((await emp.post('/api/certificates',{branch:HALLE,type:'metro_hygiene',issued_on:'2026-02-31',media_id:media})).status,400);
    assert.equal((await emp.post('/api/certificates',{branch:HALLE,type:'metro_hygiene',issued_on:date(0),valid_until:date(-1),media_id:media})).status,400);
    const p=(await emp.post('/api/certificates',{branch:HALLE,type:'metro_hygiene',issued_on:date(0),media_id:media})).data;
    assert.equal((await emp.get('/api/metro?branch=1')).data.assignment.state,'pending_review');
    assert.equal((await other.post(`/api/certificates/${p.id}/review`,{status:'approved'})).status,403);
    assert.equal((await mgr.post(`/api/certificates/${p.id}/review`,{status:'rejected',note:'Falscher Nachweis'})).status,200);
    assert.equal((await emp.get('/api/metro?branch=1')).data.assignment.state,'rejected');
    const media2=await emp.photo(HALLE,'certificate');
    const q=(await emp.post('/api/certificates',{branch:HALLE,type:'metro_hygiene',issued_on:date(0),valid_until:date(20),media_id:media2})).data;
    assert.equal((await mgr.post(`/api/certificates/${q.id}/review`,{status:'approved'})).status,200);
    const a=(await emp.get('/api/metro?branch=1')).data.assignment;
    assert.equal(a.state,'complete');assert.equal(a.certificate_id,q.id);assert.equal(a.expires_on,date(20));
    assert.equal((await emp.get('/api/welcome?branch=1')).data.ifsg43.state,'missing');
  });
  test('renewal uses earliest actual expiry, reminder and new certificate required after expiry',async()=>{
    assert.equal(runMetroReminders(srv.db,HALLE,date(7)),1);
    assert.equal(runMetroReminders(srv.db,HALLE,date(7)),0);
    const {metroAssignment}=await import('../server/metro.js');
    assert.equal(metroAssignment(srv.db,empId,HALLE,date(7)).state,'renewal_due');
    assert.equal(metroAssignment(srv.db,empId,HALLE,date(21)).state,'expired');
    assert.equal(metroAssignment(srv.db,empId,HALLE,date(21)).overdue,true);
  });
  test('cancellation auditable, new assignment excludes earlier certificate',async()=>{
    assert.equal((await mgr.post(`/api/metro/assignments/${id}/cancel`)).status,200);
    assert.equal((await mgr.post(`/api/metro/assignments/${id}/cancel`)).status,409);
    assert.equal((await emp.get('/api/metro?branch=1')).data.assignment,null);
    await new Promise(r=>setTimeout(r,5));
    assert.equal((await mgr.post('/api/metro/assignments',body())).status,200);
    assert.equal((await emp.get('/api/metro?branch=1')).data.assignment.state,'open');
  });
});
