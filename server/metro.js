// Externe Schulung: nur Verlinkung, separate persönliche Zuweisung und menschlich geprüfter Nachweis.
// Kein Nachbau fremder Inhalte, keine METRO-API, keine automatische Anerkennung durch Klick.
import { tx, audit } from './db.js';
import { berlinDate } from './app.js';
import { certLinks } from './accounts.js';

export const METRO_LINKS = {
  checklist: 'https://www.metro.de/wissen/reinigen-hygiene/haccp',
  training: 'https://www.metro.de/wissen/reinigen-hygiene/hygienetrainings',
  cleaning: 'https://www.metro.de/marktplatz/c/reinigung',
};
export function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function addMonths(date, months) {
  const d = new Date(date + 'T12:00:00Z'), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
  const end = new Date(d); end.setUTCMonth(end.getUTCMonth() + 1, 0);
  d.setUTCDate(Math.min(day, end.getUTCDate()));
  return d.toISOString().slice(0,10);
}
const addDays = (date, days) => {
  const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0,10);
};
export function metroResources(db) {
  let saved = {};
  try { saved = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='metro_resources'").get()?.value || '{}'); } catch { /* defaults */ }
  return { ...METRO_LINKS, ...saved, course: certLinks(db).metro_hygiene.url };
}

function assignmentState(db, a, today = berlinDate()) {
  // A certificate can only satisfy the assignment in its own branch and after being assigned.
  const proofs = db.prepare(`SELECT id, issued_on, valid_until, status, reviewed_by, reviewed_at FROM certificates
    WHERE branch_id=? AND user_id=? AND type='metro_hygiene' AND issued_on>=? AND uploaded_at>=?
    ORDER BY issued_on DESC, id DESC`).all(a.branch_id,a.user_id,a.assigned_on,a.created_at)
    .filter(p=>validDate(p.issued_on) && p.issued_on <= today && (!p.valid_until || (validDate(p.valid_until) && p.valid_until>=p.issued_on)))
    .map(p=>{const renewal=addMonths(p.issued_on,a.renewal_months);return {...p,expires_on:p.valid_until && p.valid_until<renewal?p.valid_until:renewal};});
  const approved=proofs.find(p=>p.status==='approved' && p.reviewed_by && p.reviewed_at && p.reviewed_by!==a.user_id && p.expires_on>=today);
  const expired=proofs.find(p=>p.status==='approved' && p.reviewed_by && p.reviewed_at && p.reviewed_by!==a.user_id);
  const latest=proofs[0];
  const state=approved ? (approved.expires_on<=addDays(today,14)?'renewal_due':'complete') :
    latest?.status==='pending'?'pending_review':latest?.status==='rejected'?'rejected':expired?'expired':'open';
  const proof=approved||latest||null;
  return {...a,state,overdue:!approved && (expired ? expired.expires_on<today : a.due_on<today),
    certificate_id:proof?.id??null, expires_on:approved?.expires_on??expired?.expires_on??null};
}
export function metroAssignment(db, userId, branchId, today=berlinDate()) {
  const a=db.prepare('SELECT * FROM metro_assignments WHERE user_id=? AND branch_id=? AND cancelled_at IS NULL').get(userId,branchId);
  return a?assignmentState(db,a,today):null;
}
const isMember=(db,userId,branchId)=>!!db.prepare(`SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id
  WHERE u.id=? AND m.branch_id=? AND u.active=1 AND m.role IN ('employee','shift_lead','trainer','manager')`).get(userId,branchId);

export function runMetroReminders(db,branchId,today=berlinDate()) {
  const rows=db.prepare('SELECT * FROM metro_assignments WHERE branch_id=? AND cancelled_at IS NULL').all(branchId);
  let count=0;
  // At most weekly reminder per assignment and state; ref is covered by the existing partial unique index.
  const weekStart=addDays(today,-((new Date(today+'T12:00:00Z').getUTCDay()+6)%7));
  for (const a of rows) {
    if(!isMember(db,a.user_id,branchId))continue;
    const s=assignmentState(db,a,today);
    if(s.state==='complete'||(!s.overdue&&s.state!=='renewal_due'&&s.due_on>addDays(today,7)))continue;
    count+=db.prepare("INSERT OR IGNORE INTO notifications (branch_id,kind,message,ref) VALUES (?,'training',?,?)")
      .run(branchId,'METRO-Schulung: persönliche Frist / Nachweis unter Leitung → Nachweise prüfen.',`remind:metro:${a.id}:${s.state}:${weekStart}`).changes;
  }
  return count;
}

export function registerMetro({route,db,needUser,needBranch,needAdmin,HttpError,bad,notFound}) {
  route('GET','/api/metro',(ctx)=>{
    const u=needUser(ctx), branch=needBranch(ctx,ctx.query.get('branch'));
    return {resources:metroResources(db),assignment:metroAssignment(db,u.id,branch)};
  });
  route('GET','/api/metro/assignments',(ctx)=>{
    needUser(ctx);const branch=needBranch(ctx,ctx.query.get('branch'),'manager','admin');
    return db.prepare(`SELECT a.*,u.display_name FROM metro_assignments a JOIN users u ON u.id=a.user_id
      WHERE a.branch_id=? AND a.cancelled_at IS NULL ORDER BY a.due_on,a.id`).all(branch).map(a=>assignmentState(db,a));
  });
  route('POST','/api/metro/assignments',(ctx)=>{
    const u=needUser(ctx),b=ctx.body,branch=needBranch(ctx,b.branch,'manager','admin');
    const target=Number(b.user_id),months=Number(b.renewal_months),today=berlinDate();
    if(!isMember(db,target,branch))throw bad('user','Aktiven Mitarbeiter dieser Filiale auswählen');
    if(!validDate(b.due_on)||b.due_on<today)throw bad('due_on','Gültige Frist ab heute angeben');
    if(!Number.isInteger(months)||months<1||months>36)throw bad('renewal_months','Wiederholung 1–36 Monate');
    return tx(db,()=>{
      const existing=db.prepare('SELECT id FROM metro_assignments WHERE branch_id=? AND user_id=? AND cancelled_at IS NULL').get(branch,target);
      if(existing)throw new HttpError(409,'already_assigned','METRO-Schulung bereits zugewiesen');
      const id=Number(db.prepare('INSERT INTO metro_assignments(branch_id,user_id,assigned_by,assigned_on,due_on,renewal_months) VALUES (?,?,?,?,?,?)')
        .run(branch,target,u.id,today,b.due_on,months).lastInsertRowid);
      audit(db,{actor:u.id,branch,action:'metro_assigned',entity:'metro_assignment',id,payload:{user_id:target,due_on:b.due_on,renewal_months:months}});
      return {id};
    });
  });
  route('POST','/api/metro/assignments/:id/cancel',(ctx)=>{
    const u=needUser(ctx),id=Number(ctx.params.id);
    const a=db.prepare('SELECT * FROM metro_assignments WHERE id=?').get(id);
    if(!a)throw notFound();
    const branch=needBranch(ctx,a.branch_id,'manager','admin');
    return tx(db,()=>{
      if(!db.prepare("UPDATE metro_assignments SET cancelled_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),cancelled_by=? WHERE id=? AND cancelled_at IS NULL").run(u.id,id).changes)
        throw new HttpError(409,'cancelled','Bereits aufgehoben');
      audit(db,{actor:u.id,branch,action:'metro_cancelled',entity:'metro_assignment',id});
      return {ok:true};
    });
  });
  route('PUT','/api/admin/metro-resources',(ctx)=>{
    const u=needAdmin(ctx),links={};
    for(const k of Object.keys(METRO_LINKS)){
      const s=String(ctx.body[k]??'').trim();
      if(s){
        let url;try{url=new URL(s);}catch{throw bad('url','Nur gültige HTTPS-Links');}
        if(url.protocol!=='https:'||url.username||url.password||s.length>2000)throw bad('url','Nur HTTPS-Links ohne Zugangsdaten');
      }
      links[k]=s;
    }
    tx(db,()=>{
      db.prepare("INSERT INTO settings (key,value) VALUES ('metro_resources',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(links));
      audit(db,{actor:u.id,action:'metro_resources',entity:'settings',payload:{keys:Object.keys(links)}});
    });
    return {ok:true};
  });
}
