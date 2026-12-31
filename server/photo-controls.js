import {randomBytes} from 'node:crypto';
import {writeFileSync,unlinkSync,existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tx,audit} from './db.js';
import {VISION_RESULTS,aiFree,aiText} from './ai-gateway.js';
import {inspectPhoto} from './photo-quality.js';
import {taskGate} from './readiness.js';
import {workDay,taskDay} from './daily.js';
import {event as problemEvent} from './incidents.js';
import {stationAccess} from './stations.js';

// Endgültige Freigabe durch die Schichtleitung (Betreiber, 23.12.2026) – nie der eigenen Fotos
const MAX_AI_TRIES=2; // je Foto: unbrauchbare oder verlorene Antworten kosten trotzdem
const REVIEWERS=['shift_lead','manager','admin'];
const label=(de,ar,en=de,tr=en)=>({de,ar,en,tr});
const points={
 sink:[label('Becken einschließlich Innenecken und Fugen','الحوض والزوايا الداخلية والفواصل','Basin, internal corners and seams'),label('Abfluss und Sieb (Nahaufnahme)','المصرف والمصفاة عن قرب','Drain and strainer close-up'),label('Armatur und Rand','الصنبور وحافة الحوض','Tap and rim'),label('Unter dem Becken, sofern sicher zugänglich','أسفل الحوض إذا كان الوصول آمناً','Under sink if safely accessible')],
 floor:[label('Bodenecken und Wandanschlüsse','زوايا الأرضية والتقاء الجدران','Floor corners and wall junctions'),label('Bodenabfluss und Fugen','مصرف الأرضية والفواصل','Floor drain and seams'),label('Unter sicher zugänglichen Regalen','أسفل الرفوف التي يمكن الوصول إليها بأمان','Under safely accessible shelves'),label('Hinter Türen','خلف الأبواب','Behind doors')],
 hood:[label('Sichtbare Fettfilter','فلاتر الدهون الظاهرة','Visible grease filters'),label('Haubenkanten und sichtbare Außenflächen','حواف الشفاط والأسطح الخارجية الظاهرة','Hood edges and visible exterior'),label('Seitliche Flächen','الأسطح الجانبية','Side surfaces'),label('Sichtbare Fugen','الفواصل الظاهرة','Visible seams')],
 equipment:[label('Sichtbare Unterseite, nur sicher zugänglich','الجزء السفلي الظاهر إذا كان الوصول آمناً','Safely accessible underside'),label('Sichtbare Rückseite und Umgebung','الجزء الخلفي الظاهر والمحيط','Visible rear and surroundings'),label('Kanten und Fugen','الحواف والفواصل','Edges and seams'),label('Außenflächen und Griffe','الأسطح الخارجية والمقابض','Exterior and handles')],
 cold:[label('Türdichtungen und Griffe','حشوات الأبواب والمقابض','Door seals and handles'),label('Regale, Innenecken und Boden','الرفوف والزوايا الداخلية والأرضية','Shelves, interior corners and floor'),label('Türrahmen','إطار الباب','Door frame'),label('Sichtbarer Bereich unter Regalen','الجزء الظاهر أسفل الرفوف','Visible area under shelves')],
 wc:[label('WC und Rand','المرحاض والحافة','Toilet and rim'),label('Waschbecken, Abfluss und Bodenfugen','الحوض والمصرف وفواصل الأرضية','Sink, drain and floor seams'),label('Türgriff','مقبض الباب','Door handle'),label('Bodenecken','زوايا الأرضية','Floor corners')],
 waste:[label('Behälter, Deckel und Griffe','الحاوية والغطاء والمقابض','Bin, lid and handles'),label('Boden, Wandanschluss und Umgebung','الأرضية والتقاء الجدار والمحيط','Floor, wall junction and surroundings'),label('Unter dem Behälter','أسفل الحاوية','Under bin'),label('Abstellfläche','منطقة وضع الحاوية','Bin standing area')],
 general:[label('Übersicht der Arbeitsfläche oder des Bereichs','صورة عامة لسطح العمل أو المنطقة','Overview of work surface or area'),label('Kanten, Fugen und schwer sichtbare Stellen','الحواف والفواصل والأماكن غير الواضحة','Edges, seams and less visible spots'),label('Griffe und Kontaktflächen','المقابض وأسطح التلامس','Handles and contact surfaces'),label('Sicher zugängliche Unterseite','الجزء السفلي الذي يمكن الوصول إليه بأمان','Safely accessible underside')],
 pest:[label('Küche: Spülen, Abflüsse und Ecken','المطبخ: الأحواض والمصارف والزوايا','Kitchen: sinks, drains and corners'),label('Lager: Verpackungen, Regale, Wandränder','المخزن: العبوات والرفوف وحواف الجدران','Storage: packaging, shelves, wall edges'),label('Kühlraum und Türen','غرفة التبريد والأبواب','Cold room and doors'),label('Müllbereich und Eintrittsstellen','منطقة النفايات ومداخل الآفات','Waste and entry points'),label('Personalraum und WC: nur leere Räume, keine privaten Gegenstände','غرفة الموظفين والحمام: بدون أشخاص أو أغراض خاصة','Staff room and WC: vacant, no private items'),label('Gastraum, Theke und Fenster','صالة الضيوف والكاونتر والنوافذ','Dining room, counter and windows'),label('Außenbereich und Türspalten','الخارج وفجوات الأبواب','Exterior and door gaps')],
 point:[label('Kontrollstation mit Nummer und unmittelbarem Umfeld','محطة المراقبة ورقمها ومحيطها','Monitoring station with number and immediate surroundings'),label('Sichtbare Spuren oder Zustand aus sicherem Abstand','آثار ظاهرة أو حالة المحطة من مسافة آمنة','Visible signs or condition from safe distance')]
};
const setting=(db,b)=>db.prepare("SELECT value FROM branch_settings WHERE branch_id=? AND key='strict_photos'").get(b)?.value;
export function photoConfig(db,b){try{return JSON.parse(setting(db,b)||'null')||{enabled:false,views:4};}catch{return {enabled:false,views:4};}}
function templateGroup(row){
 if(row.category==='pest')return 'pest';
 if(row.category!=='cleaning'||row.fryer_id||row.action==='oil_change')return null;
 const t=JSON.parse(row.title).de||'';
 if(/Spülbecken/i.test(t))return 'sink';
 if(/Boden|Sockel|Ecken/i.test(t))return 'floor';
 if(/Abzugshaube|Fettfilter/i.test(t))return 'hood';
 if(/Fritteus|Gerät|Wärmevitrine/i.test(t))return 'equipment';
 if(/Kühl/i.test(t))return 'cold';
 if(/WC|Toilett/i.test(t))return 'wc';
 if(/Müll/i.test(t))return 'waste';
 return 'general';
}
// Wer darf an einer Aufgabe mit Pflichtfotokontrolle ändern, ob und wann sie kommt? EINZIGE Stelle dafür.
// Vorläufig nur der Betreiber (Entscheidung des Inhabers steht aus). Soll die Filialleitung es dürfen: 'manager' ergänzen.
const PHOTO_LOCK_ROLES=['admin'];
const PHOTO_LOCK_FIELDS=['category','active','frequency','weekdays','month_day','interval_days','role'];
const photoControlled=(db,t)=>!!photoConfig(db,t.branch_id).enabled&&!!templateGroup(t);
export const photoLocked=(db,u,t,can)=>photoControlled(db,t)&&!can(u,t.branch_id,...PHOTO_LOCK_ROLES);
/** next = geprüfte neue Werte. Einschalten ist immer erlaubt. */
export function photoLockBroken(t,next){
 const v=(k,x)=>x==null?null:k==='weekdays'?[...String(x)].sort().join(''):x;
 return PHOTO_LOCK_FIELDS.some(k=>next[k]!==undefined&&v(k,next[k])!==v(k,t[k])&&!(k==='active'&&next[k]));
}
const titleKey=t=>{try{return String(JSON.parse(t.title).de||'').trim().toLowerCase().replace(/\s+/g,' ');}catch{return '';}};
/** Vorlagen ohne Pflichtfotos, die heißen wie eine mit Pflichtfotos (möglicher Ersatz): Nummern */
export function photoTwins(db,branchId){
 if(!photoConfig(db,branchId).enabled)return new Set();
 const all=db.prepare('SELECT * FROM task_templates WHERE branch_id=?').all(branchId),names=new Set(all.filter(templateGroup).map(titleKey));
 return new Set(all.filter(t=>!templateGroup(t)&&titleKey(t)&&names.has(titleKey(t))).map(t=>t.id));
}
/** Betreiber benachrichtigen (je Vorlage und Name einmal). Gibt den Hinweis für die Anzeige zurück. */
export function reportPhotoTwin(db,u,branchId,id,can){
 if(can(u,branchId,...PHOTO_LOCK_ROLES)||!photoTwins(db,branchId).has(id))return undefined;
 const t=db.prepare('SELECT * FROM task_templates WHERE id=?').get(id),name=JSON.parse(t.title).de;
 for(const a of db.prepare('SELECT id FROM users WHERE is_admin=1 AND active=1').all())
  db.prepare("INSERT OR IGNORE INTO notifications(branch_id,kind,message,ref,user_id,audience) VALUES(?,'photo_control',?,?,?,'admin')")
   .run(branchId,`Aufgabe „${name}“ ohne Pflichtfotos heißt wie eine Aufgabe mit Pflichtfotokontrolle. Bitte prüfen.`,`photo:twin:${id}:${titleKey(t)}:${a.id}`,a.id);
 return 'Eine Aufgabe mit Pflichtfotokontrolle heißt genauso. Der Betreiber wurde informiert.';
}
export function photoPolicy(db,row){
 const existing=db.prepare('SELECT * FROM photo_control_runs WHERE occurrence_id=?').get(row.id);
 const c=photoConfig(db,row.branch_id),g=templateGroup(row);
 if(!existing&&(!c.enabled||!g||!['open','rework','problem'].includes(row.status)))return null;
 const slots=existing?JSON.parse(existing.slots):slotsFor(g,c.views);
 return {id:existing?.id??null,status:existing?.status||'open',slots,owner_id:existing?.owner_id??null};
}
function slotsFor(g,views){
 const list=points[g].slice(0,['pest','point'].includes(g)?points[g].length:views);
 return ['pest','point'].includes(g)?list.map(text=>({phase:'check',text})):['before','after'].flatMap(phase=>list.map(text=>({phase,text})));
}
export function approvedPhotos(db,run,uploadDir){
 if(!run||run.status!=='approved')return null;
 const rows=db.prepare('SELECT e.*,m.purged_at,m.storage_key FROM photo_control_evidence e JOIN media m ON m.id=e.media_id WHERE run_id=? AND round=? ORDER BY slot').all(run.id,run.round);
 if(rows.length!==JSON.parse(run.slots).length||rows.some(e=>e.purged_at||!existsSync(join(uploadDir,e.storage_key))))return null;
 return rows;
}
/** Person, deren eingereichte Fotos noch auf die Entscheidung der Leitung warten, sonst null. */
export function pendingPhotoOwner(db,occurrenceId){return db.prepare("SELECT owner_id FROM photo_control_runs WHERE occurrence_id=? AND status='pending'").get(occurrenceId)?.owner_id??null;}
/** Aufgabe hat eine neue Person: Fotolauf mit neuer Runde übergeben (in der Transaktion der Zuweisung). Fotos und Prüfungen alter Runden bleiben. */
export function handOverPhotoRun(db,occurrenceId,owner,actor=null){
 const r=db.prepare('SELECT * FROM photo_control_runs WHERE occurrence_id=?').get(occurrenceId);
 if(!r||r.owner_id===owner)return;
 db.prepare("UPDATE photo_control_runs SET owner_id=?,status='rework',round=round+1,review_note='Neu zugewiesen – neue Fotos nötig',reviewed_at=NULL,reviewed_by=NULL,submitted_at=NULL WHERE id=?").run(owner,r.id);
 audit(db,{actor,branch:r.branch_id,action:'photo_handover',entity:'photo_control',id:r.id,payload:{round:r.round,from:r.owner_id,to:owner,status:r.status,finding:r.finding}});
}
export function registerPhotoControls({route,db,needUser,needBranch,needAdmin,bad,notFound,forbidden,HttpError,can,readBody,uploadDir,notify,berlinDate,qualification,photoVision}){
 const aiReady=b=>!!photoVision&&(photoVision.ready?photoVision.ready(b):true);
 const conflict=(code,msg)=>new HttpError(409,code,msg);
 const load=id=>{const r=db.prepare('SELECT * FROM photo_control_runs WHERE id=?').get(Number(id));if(!r)throw notFound();return r;};
 const task=id=>{const r=db.prepare('SELECT o.*,t.title,t.category,t.role,t.station_id,t.required_course_id,t.fryer_id,t.action FROM task_occurrences o JOIN task_templates t ON t.id=o.template_id WHERE o.id=?').get(Number(id));if(!r)throw notFound();return r;};
 const work=(ctx,t)=>{
   const u=needUser(ctx);needBranch(ctx,t.branch_id);
   if(!['open','rework'].includes(t.status))throw conflict('not_open');
   const g=taskGate(db,u.id,t.branch_id,t.shift,t.work_date);if(!g.ok)throw new HttpError(403,g.reason,g.message);
   if(t.required_course_id&&!qualification(db,u.id,t.required_course_id,t.branch_id).ok)throw forbidden();
   if(!stationAccess(db,u,t.station_id,t.branch_id,taskDay(t.work_date)))throw forbidden();
   if(t.role==='shift_lead'&&!can(u,t.branch_id,'shift_lead','manager','admin'))throw forbidden();
   if(t.assigned_to&&t.assigned_to!==u.id&&!can(u,t.branch_id,'manager','shift_lead','admin'))throw forbidden();
   return u;
 };
 const allowed=(ctx,r,edit=false)=>{
   const u=needUser(ctx);needBranch(ctx,r.branch_id);
   if(edit){if(r.owner_id!==u.id)throw forbidden();if(r.occurrence_id)work(ctx,task(r.occurrence_id));else if(r.work_date!==workDay())throw conflict('photo_day');}
   else if(r.owner_id!==u.id&&!can(u,r.branch_id,...REVIEWERS))throw forbidden();
   return u;
 };
 const details=r=>({...r,slots:JSON.parse(r.slots),title:r.occurrence_id?JSON.parse(task(r.occurrence_id).title):{de:db.prepare('SELECT code||\' · \'||location title FROM pest_points WHERE id=?').get(r.pest_point_id)?.title},
   owner:db.prepare('SELECT display_name FROM users WHERE id=?').get(r.owner_id)?.display_name,
   evidence:db.prepare('SELECT e.slot,e.media_id,e.quality,e.ai_result,e.ai_tries>='+MAX_AI_TRIES+' AS ai_done,e.ai_checked_at,m.created_at,m.purged_at FROM photo_control_evidence e JOIN media m ON m.id=e.media_id WHERE run_id=? AND round=? ORDER BY slot').all(r.id,r.round).map(e=>({...e,quality:JSON.parse(e.quality)})),
   ai_status:aiReady(r.branch_id)?'available':'not_configured'});
 route('GET','/api/photo-controls/config',ctx=>{const b=needBranch(ctx,ctx.query.get('branch'));return photoConfig(db,b);});
 route('PUT','/api/photo-controls/config',ctx=>{
   const u=needAdmin(ctx),b=needBranch(ctx,ctx.body.branch),views=Number(ctx.body.views);
   if(!Number.isInteger(views)||views<2||views>4)throw bad('views','2–4 Blickwinkel pro Phase');
   // Activation explicit; snapshots of in-flight checks cannot be weakened.
   if(ctx.body.enabled!==true)throw bad('enabled','Aktivierung ausdrücklich bestätigen');
   tx(db,()=>{
     db.prepare("INSERT INTO branch_settings(branch_id,key,value) VALUES(?,'strict_photos',?) ON CONFLICT(branch_id,key) DO UPDATE SET value=excluded.value").run(b,JSON.stringify({enabled:true,views}));
     const add=(key,cat,icon,title,hint,action=null)=>db.prepare("INSERT OR IGNORE INTO task_templates(branch_id,shift,position,category,icon,title,hint,frequency,weekdays,carry_over,seed_key,action) VALUES(?,'close',999,?,?,?,?,'daily','1234567',1,?,?)").run(b,cat,icon,JSON.stringify(title),JSON.stringify(hint),key,action);
     add('photo:pest-daily','pest','bug',label('Tägliche Schädlings-Fotokontrolle','فحص الآفات اليومي بالصور','Daily pest photo check'),label('Sichtkontrolle; auffällige Spuren sofort melden. Keine Fallen öffnen oder Mittel selbst anwenden.','افحص بالنظر وأبلغ فوراً عن الآثار. لا تفتح المصائد ولا تستخدم المبيدات بنفسك.','Visual check; report signs immediately. Do not open traps or apply pesticides.'),'pest_check');
     add('photo:staff-room','cleaning','clean',label('Personalraum reinigen','تنظيف غرفة الموظفين','Clean staff room'),label('Nur leeren Raum ohne private Gegenstände fotografieren.','صوّر الغرفة الفارغة فقط دون أغراض شخصية.','Photograph only the vacant room without personal items.'));
     audit(db,{actor:u.id,branch:b,action:'photo_control_config',entity:'branch',id:b,payload:{views}});
   });return {ok:true};
 });
 route('POST','/api/photo-controls/task/:id',ctx=>{
   const t=task(ctx.params.id),u=work(ctx,t),p=photoPolicy(db,t);
   if(!p)throw bad('photo_not_required');
   const id=tx(db,()=>{if(p.id)return p.id;return Number(db.prepare('INSERT INTO photo_control_runs(branch_id,occurrence_id,work_date,owner_id,slots) VALUES(?,?,?,?,?)').run(t.branch_id,t.id,t.work_date,u.id,JSON.stringify(p.slots)).lastInsertRowid);});
   const r=load(id);allowed(ctx,r);return {id};
 });
 route('POST','/api/photo-controls/point/:id',ctx=>{
   const u=needUser(ctx),p=db.prepare('SELECT * FROM pest_points WHERE id=? AND active=1').get(Number(ctx.params.id));if(!p)throw notFound();
   needBranch(ctx,p.branch_id);if(!photoConfig(db,p.branch_id).enabled)throw bad('photo_not_required');
   const date=workDay();const id=tx(db,()=>{
     const r=db.prepare('SELECT id FROM photo_control_runs WHERE pest_point_id=? AND work_date=?').get(p.id,date);if(r)return r.id;
     return Number(db.prepare('INSERT INTO photo_control_runs(branch_id,pest_point_id,work_date,owner_id,slots) VALUES(?,?,?,?,?)').run(p.branch_id,p.id,date,u.id,JSON.stringify(slotsFor('point',2))).lastInsertRowid);});
   allowed(ctx,load(id));return {id};
 });
 route('GET','/api/photo-controls',ctx=>{
   const u=needUser(ctx),b=needBranch(ctx,ctx.query.get('branch'));
   const all=can(u,b,...REVIEWERS);
   return db.prepare('SELECT * FROM photo_control_runs WHERE branch_id=? AND (?=1 OR owner_id=?) ORDER BY CASE status WHEN \'pending\' THEN 0 WHEN \'rework\' THEN 1 ELSE 2 END,id DESC LIMIT 200').all(b,all?1:0,u.id).map(details);
 });
 route('POST','/api/photo-controls/:id/reset',ctx=>{
   const r=load(ctx.params.id),u=needUser(ctx);needBranch(ctx,r.branch_id,'manager','admin');
   if(r.occurrence_id&&!['open','rework'].includes(task(r.occurrence_id).status))throw conflict('not_open');
   if(r.pest_point_id&&r.work_date!==workDay())throw conflict('photo_day');
   const note=String(ctx.body.note||'').trim().slice(0,500);if(!note)throw bad('note','Bitte eine kurze Begründung eintragen');
   const owner=Number(ctx.body.owner_id||r.owner_id);
   if(!db.prepare('SELECT 1 FROM users u WHERE u.id=? AND u.active=1 AND (u.is_admin=1 OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.branch_id=?))').get(owner,r.branch_id))throw bad('owner_id');
   return tx(db,()=>{
     db.prepare('INSERT INTO photo_control_reviews(run_id,round,reviewer_id,decision,note) VALUES(?,?,?,?,?)').run(r.id,r.round,u.id,'reset',note);
     db.prepare("UPDATE photo_control_runs SET owner_id=?,status='rework',round=round+1,review_note=?,reviewed_at=NULL,reviewed_by=NULL,submitted_at=NULL,finding=NULL WHERE id=?").run(owner,note,r.id);
     if(r.occurrence_id)db.prepare("UPDATE task_occurrences SET assigned_to=?,assignment_mode='manual' WHERE id=?").run(owner,r.occurrence_id);
     notify(r.branch_id,'photo_review','Neue Fotokontrolle zugewiesen',null,owner,'staff');
     audit(db,{actor:u.id,branch:r.branch_id,action:'photo_reset',entity:'photo_control',id:r.id,payload:{round:r.round,owner}});return {ok:true};
   });
 });
 route('GET','/api/photo-controls/:id',ctx=>{const r=load(ctx.params.id);allowed(ctx,r);return details(r);});
 route('POST','/api/photo-controls/:id/capture',async ctx=>{
   const r=load(ctx.params.id),u=allowed(ctx,r,true),slot=Number(ctx.query.get('slot'));
   const slots=JSON.parse(r.slots);if(!ctx.query.has('slot')||!Number.isInteger(slot)||slot<0||slot>=slots.length)throw bad('slot');
   if(ctx.query.get('privacy')!=='1')throw bad('privacy','Keine Personen oder privaten Gegenstände');
   if(!['open','rework'].includes(r.status))throw conflict('photo_locked');
   const buf=await readBody(ctx.req,5*1024*1024);let checked;try{checked=inspectPhoto(buf);}catch(e){throw bad(e.message==='photo_quality'?'photo_quality':'photo_format','Foto zu dunkel, zu unscharf oder ungültig. Neu aufnehmen.');}
   const key=randomBytes(18).toString('hex'),file=join(uploadDir,key);
   try{return tx(db,()=>{
     const fresh=load(r.id);allowed(ctx,fresh,true);
     if(!['open','rework'].includes(fresh.status)||fresh.round!==r.round)throw conflict('photo_locked');
     const prior=db.prepare('SELECT slot FROM photo_control_evidence WHERE run_id=? AND round=?').all(r.id,r.round);
     if(prior.some(e=>e.slot===slot))throw conflict('photo_slot_taken');
     if(slots[slot].phase==='after'&&slots.some((s,i)=>s.phase==='before'&&!prior.some(e=>e.slot===i)))throw conflict('photo_before_first');
     if(db.prepare('SELECT 1 FROM photo_control_evidence e JOIN media m ON m.id=e.media_id WHERE e.digest=? AND m.branch_id=? AND m.purged_at IS NULL').get(checked.digest,r.branch_id))throw conflict('photo_duplicate','Bild bereits verwendet. Neues Foto aufnehmen.');
     writeFileSync(file,checked.bytes,{mode:0o600,flag:'wx'});
     const id=Number(db.prepare("INSERT INTO media(branch_id,storage_key,mime,size,purpose,uploaded_by) VALUES(?,?,'image/png',?,'photo_control',?)").run(r.branch_id,key,checked.bytes.length,u.id).lastInsertRowid);
     db.prepare('INSERT INTO photo_control_evidence(run_id,round,slot,media_id,digest,quality) VALUES(?,?,?,?,?,?)').run(r.id,r.round,slot,id,checked.digest,JSON.stringify(checked.quality));
     audit(db,{actor:u.id,branch:r.branch_id,action:'photo_capture',entity:'photo_control',id:r.id,payload:{slot,round:r.round,media_id:id}});
     return {id,quality:checked.quality};
   });}catch(e){if(existsSync(file))unlinkSync(file);throw e;}
 },{raw:true});
 route('POST','/api/photo-controls/:id/submit',ctx=>{
   const r=load(ctx.params.id),u=allowed(ctx,r,true);
   if(!['open','rework'].includes(r.status))throw conflict('photo_locked');
   const slots=JSON.parse(r.slots),evidence=db.prepare('SELECT e.slot,m.purged_at,m.storage_key FROM photo_control_evidence e JOIN media m ON m.id=e.media_id WHERE run_id=? AND round=?').all(r.id,r.round);
   if(evidence.length!==slots.length||evidence.some(e=>e.purged_at||!existsSync(join(uploadDir,e.storage_key))))throw bad('photo_incomplete','Alle Pflichtfotos fehlen noch oder sind unvollständig');
   if(!['clear','suspect'].includes(ctx.body.result))throw bad('result');
   const note=String(ctx.body.note||'').trim().slice(0,500);if(ctx.body.result==='suspect'&&!note)throw bad('note','Bitte eine kurze Begründung eintragen');
   return tx(db,()=>{
     db.prepare("UPDATE photo_control_runs SET status='pending',finding=?,submitted_at=? WHERE id=?").run(ctx.body.result==='suspect'?note:null,new Date().toISOString(),r.id);
     notify(r.branch_id,ctx.body.result==='suspect'?'critical':'photo_review',ctx.body.result==='suspect'?'Auffälligkeit in Fotokontrolle – sofort prüfen':'Fotokontrolle wartet auf Freigabe',null,null,'manager');
     if(ctx.body.result==='suspect'){
       const category=r.pest_point_id||task(r.occurrence_id).category==='pest'?'pest':'cleaning';
       const pid=Number(db.prepare("INSERT INTO problems(branch_id,description,reported_by,category,priority) VALUES(?,?,?,?,'critical')").run(r.branch_id,'Fotokontrolle #'+r.id+': '+note,u.id,category).lastInsertRowid);
       problemEvent(db,pid,u.id,'reported',null);
     }
     audit(db,{actor:u.id,branch:r.branch_id,action:'photo_submit',entity:'photo_control',id:r.id,payload:{round:r.round,suspect:ctx.body.result==='suspect'}});return {ok:true};
   });
 });
 const visionBusy=new Map(); // Filiale → Vorgang, dessen Foto gerade geprüft wird
 route('POST','/api/photo-controls/:id/analyze',async ctx=>{
   const r=load(ctx.params.id),u=needUser(ctx);needBranch(ctx,r.branch_id,...REVIEWERS);
   if(r.owner_id===u.id)throw forbidden();
   if(r.status!=='pending')throw conflict('photo_not_pending');
   if(!aiReady(r.branch_id))throw conflict('vision_not_configured','KI ist für diese Gesellschaft nicht eingerichtet');
   if(ctx.body.no_people!==true)throw bad('privacy','Foto vor Analyse auf Personen/private Gegenstände prüfen');
   const slot=Number(ctx.body.slot),e=db.prepare('SELECT e.*,m.storage_key,m.purged_at FROM photo_control_evidence e JOIN media m ON m.id=e.media_id WHERE run_id=? AND round=? AND slot=?').get(r.id,r.round,slot);
   if(!e||e.purged_at||!existsSync(join(uploadDir,e.storage_key)))throw bad('photo_missing');
   if(e.ai_result)return {result:e.ai_result}; // Foto ist unveränderlich: nie zweimal bezahlen
   if(visionBusy.has(r.branch_id))throw conflict('vision_busy','Die KI prüft gerade ein anderes Foto dieser Filiale');
   if(e.ai_tries>=MAX_AI_TRIES)throw conflict('vision_tries','Für dieses Foto gab es schon zwei KI-Versuche. Bitte selbst prüfen.');
   // Versuch vor dem Aufruf zählen: Auch ein Abbruch mittendrin kann bezahlt sein
   const tries=n=>db.prepare('UPDATE photo_control_evidence SET ai_tries=ai_tries+? WHERE media_id=?').run(n,e.media_id);
   tries(1);visionBusy.set(r.branch_id,r.id);let result;
   try{result=await photoVision(readFileSync(join(uploadDir,e.storage_key)),JSON.parse(r.slots)[slot].text.en,{branchId:r.branch_id,userId:u.id});}
   catch(e2){if(aiFree(e2))tries(-1);throw conflict('vision_unavailable',aiText(e2?.code));}
   finally{visionBusy.delete(r.branch_id);}
   if(!VISION_RESULTS.includes(result))throw conflict('vision_response');
   return tx(db,()=>{
     const fresh=load(r.id);if(fresh.round!==r.round||fresh.status!=='pending'||db.prepare('SELECT purged_at FROM media WHERE id=?').get(e.media_id)?.purged_at)throw conflict('photo_locked');
     db.prepare('UPDATE photo_control_evidence SET ai_result=?,ai_checked_at=? WHERE media_id=?').run(result,new Date().toISOString(),e.media_id);
     if(['possible_dirt','possible_pest','privacy_concern'].includes(result))notify(r.branch_id,'photo_review','KI-Hinweis: möglicher sichtbarer Mangel – menschliche Prüfung nötig',null,null,'manager');
     audit(db,{actor:u.id,branch:r.branch_id,action:'photo_ai',entity:'photo_control',id:r.id,payload:{round:r.round,slot,result}});return {result};
   });
 });
 route('POST','/api/photo-controls/:id/review',ctx=>{
   const r=load(ctx.params.id),u=needUser(ctx);needBranch(ctx,r.branch_id,...REVIEWERS);
   if(r.owner_id===u.id)throw forbidden();if(r.status!=='pending')throw conflict('photo_not_pending');
   if(visionBusy.get(r.branch_id)===r.id)throw conflict('vision_busy','Die KI prüft gerade ein Foto dieses Vorgangs. Bitte kurz warten.');
   const decision=ctx.body.decision,note=String(ctx.body.note||'').trim().slice(0,500);
   if(!['approved','rework'].includes(decision))throw bad('decision');
   if(decision==='approved'&&(r.finding||ctx.body.no_people!==true))throw bad('photo_review','Verdacht erst klären / keine Personen bestätigen');
   if(decision==='rework'&&!note)throw bad('note','Bitte eine kurze Begründung eintragen');
   if(decision==='approved'){
     const photos=approvedPhotos(db,{...r,status:'approved'},uploadDir);if(!photos)throw bad('photo_incomplete');
     if(photos.some(e=>e.ai_result==='privacy_concern'))throw bad('privacy','Privatsphäre prüfen und neues Foto verlangen');
     if(photos.some(e=>['possible_dirt','possible_pest','unclear'].includes(e.ai_result))&&!note)throw bad('note','KI-Auffälligkeit fachlich prüfen und Entscheidung begründen');
   }
   return tx(db,()=>{
     db.prepare('INSERT INTO photo_control_reviews(run_id,round,reviewer_id,decision,note) VALUES(?,?,?,?,?)').run(r.id,r.round,u.id,decision,note||null);
     db.prepare('UPDATE photo_control_runs SET status=?,reviewed_by=?,reviewed_at=?,review_note=?,round=round+? WHERE id=?').run(decision,u.id,new Date().toISOString(),note||null,decision==='rework'?1:0,r.id);
     notify(r.branch_id,'photo_review',decision==='approved'?'Fotokontrolle freigegeben':'Neue Fotos/Nachreinigung erforderlich',null,r.owner_id,'staff');
     audit(db,{actor:u.id,branch:r.branch_id,action:'photo_review',entity:'photo_control',id:r.id,payload:{round:r.round,decision}});return {ok:true};
   });
 });
}
