import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE, LEUNA } from './helpers.js';

// Issue #20, Auftrag 07.12.: Medienverwaltung, Pflicht-Checkliste mit Serversperre, gerätegenaue Anleitung, fehlende Unterlagen
const mp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(400, 7)]);

describe('Schulungsinhalte je Aufgabe: Medien, Checkliste, Gerät', () => {
  let srv, adm, emp, empL, mgr;
  before(async () => {
    srv = await startServer({ demo: true });
    adm = await srv.client().as('admin');
    emp = await srv.client().as('employee_halle');
    empL = await srv.client().as('employee_leuna');
    mgr = await srv.client().as('manager_halle');
    await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`);
  });
  after(() => srv.close());

  test('Medienverwaltung: Video nur für Anleitungen und nur Betreiber; Freigabe braucht Titel, Quelle, keine Personen; Teilabruf für Video', async () => {
    const raw = { data: mp4(), type: 'video/mp4' };
    assert.equal((await emp.req('POST', `/api/media?branch=${HALLE}&purpose=evidence`, undefined, { raw })).data.error, 'file_type');
    assert.equal((await emp.req('POST', `/api/media?branch=${HALLE}&purpose=sop`, undefined, { raw })).status, 403);
    const up = await adm.req('POST', `/api/media?branch=${HALLE}&purpose=sop&title=${encodeURIComponent('Filter einsetzen')}`, undefined, { raw });
    assert.equal(up.status, 200);
    const vid = up.data.id;
    let lib = (await adm.get('/api/admin/media-library')).data;
    const item = lib.find((m) => m.id === vid);
    assert.equal(item.kind, 'video'); assert.equal(item.lib_status, 'draft'); assert.equal(item.title, 'Filter einsetzen');
    assert.equal((await mgr.get('/api/admin/media-library')).status, 403);
    assert.equal((await adm.post(`/api/admin/media/${vid}/review`, { approve: true, no_people: true })).data.error, 'source');
    await adm.req('PATCH', `/api/admin/media/${vid}`, { source: 'Eigene Aufnahme Filiale Halle' });
    assert.equal((await adm.post(`/api/admin/media/${vid}/review`, { approve: true })).data.error, 'no_people');
    assert.equal((await adm.post(`/api/admin/media/${vid}/review`, { approve: false })).data.error, 'note');
    assert.equal((await adm.post(`/api/admin/media/${vid}/review`, { approve: true, no_people: true })).status, 200);
    lib = (await adm.get('/api/admin/media-library')).data;
    assert.equal(lib.find((m) => m.id === vid).lib_status, 'approved');
    // Anleitung mit Video je Schritt; Mitarbeiter anderer Filiale darf es ansehen; Teilabruf (Range) für iPhone
    const sop = srv.db.prepare("SELECT id FROM sops WHERE code = 'SOP-HANDS'").get();
    const v = (await adm.post(`/api/admin/sops/${sop.id}/versions`, { content: { de: { title: 'Hände waschen', steps: [{ icon: 'hands', text: 'Video ansehen', video_id: vid }] } } })).data.version_no;
    assert.equal((await adm.post(`/api/admin/sops/${sop.id}/publish`, { version_no: v })).status, 200);
    assert.equal((await adm.post(`/api/admin/sops/${sop.id}/versions`, { content: { de: { title: 'x', steps: [{ icon: 'hands', text: 'x', media_id: vid }] } } })).data.error, 'media', 'Video ist kein Foto');
    const part = await empL.req('GET', `/api/media/${vid}`, undefined, { headers: { range: 'bytes=0-9' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 0-9/${mp4().length}`);
    const used = (await adm.get('/api/admin/media-library')).data.find((m) => m.id === vid).used_in;
    assert.ok(used.some((u) => u.code === 'SOP-HANDS' && u.status === 'approved' && u.step === 1));
  });

  test('Pflicht-Checkliste: Schritte der freigegebenen Anleitung einzeln abhaken, sonst Serversperre; Nachweis gespeichert', async () => {
    const sop = srv.db.prepare("SELECT id FROM sops WHERE code = 'SOP-HANDS'").get();
    const occ = srv.db.prepare("SELECT o.id, o.template_id FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.branch_id = ? AND o.status = 'open' AND t.requires_photo = 0 AND t.measure_unit IS NULL AND t.action IS NULL AND t.link IS NULL AND t.station_id IS NULL AND t.required_course_id IS NULL AND t.photo_pair = 0 AND t.role = 'all' AND o.assigned_to IS NULL LIMIT 1").get(HALLE);
    srv.db.prepare('UPDATE task_templates SET sop_id = ? WHERE id = ?').run(sop.id, occ.template_id);
    const view = (await emp.get(`/api/tasks/${occ.id}?lang=ar`)).data;
    assert.ok(view.checklist && view.checklist.steps.length >= 1, 'Checkliste aus der Anleitung');
    const n = view.checklist.steps.length;
    srv.db.prepare("INSERT INTO sop_versions (sop_id, version_no, status, content, reviewed_langs, approved_by, approved_at) SELECT ?, MAX(version_no) + 1, 'approved', ?, 'de', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM sop_versions WHERE sop_id = ?")
      .run(sop.id, JSON.stringify({ de: { title: 'Hände waschen', steps: [{ icon: 'hands', text: 'Nass machen' }, { icon: 'hands', text: 'Einseifen' }, { icon: 'book', text: 'Quelle: Test' }] } }), sop.id);
    srv.db.prepare("UPDATE sop_versions SET status = 'archived' WHERE sop_id = ? AND status = 'approved' AND version_no < (SELECT MAX(version_no) FROM sop_versions WHERE sop_id = ?)").run(sop.id, sop.id);
    const v2 = (await emp.get(`/api/tasks/${occ.id}`)).data;
    assert.equal(v2.checklist.steps.length, 2, 'Quellenzeile ist kein Pflichtschritt');
    assert.ok(n >= 1);
    const r1 = await emp.req('POST', `/api/tasks/${occ.id}/complete`, { checked: [0] });
    assert.equal(r1.data.error, 'checklist_incomplete');
    assert.match(r1.data.message, /Schritt 2/);
    assert.equal((await emp.req('POST', `/api/tasks/${occ.id}/complete`, { checked: [0, 1] })).status, 200);
    const saved = JSON.parse(srv.db.prepare('SELECT checklist FROM task_occurrences WHERE id = ?').get(occ.id).checklist);
    assert.equal(saved.steps, 2); assert.equal(saved.sop_id, sop.id);
  });

  test('Gerätegenau: Henny Penny (Druck) nie mit Frymaster/GGM (offen) vermischt; ohne freigegebene Geräte-Anleitung ein Blocker', async () => {
    const hp = srv.db.prepare("SELECT * FROM fryers WHERE branch_id = ? AND manufacturer = 'Henny Penny'").get(HALLE);
    const fm = srv.db.prepare("SELECT * FROM fryers WHERE branch_id = ? AND manufacturer = 'Frymaster'").get(HALLE);
    assert.equal(hp.fryer_type, 'pressure'); assert.equal(fm.fryer_type, 'open');
    let g = (await emp.get(`/api/fryers/${hp.id}/guide`)).data.guide;
    assert.equal(g.approved, false); assert.match(g.blocker, /Henny Penny/);
    // Anleitung nur für offene Fritteusen: passt NICHT zur Druckfritteuse
    const open = srv.db.prepare("SELECT id FROM sops WHERE code = 'SOP-HANDS'").get();
    assert.equal((await adm.req('PUT', `/api/admin/sops/${open.id}/applies`, { kind: 'fryer' })).data.error, 'applies');
    assert.equal((await adm.req('PUT', `/api/admin/sops/${open.id}/applies`, { kind: 'fryer', fryer_type: 'open' })).status, 200);
    g = (await emp.get(`/api/fryers/${hp.id}/guide`)).data.guide;
    assert.equal(g.approved, false, 'offene Anleitung gilt nie für die Druckfritteuse');
    const gf = (await emp.get(`/api/fryers/${fm.id}/guide`)).data.guide;
    assert.equal(gf.approved, true); assert.equal(gf.sop_id, open.id);
    // Aufgabe an der Frymaster ohne eigene Anleitung bekommt die Geräte-Anleitung in der Hilfe
    const occ = srv.db.prepare('SELECT o.id, t.id AS tid FROM task_occurrences o JOIN task_templates t ON t.id = o.template_id WHERE o.branch_id = ? LIMIT 1').get(HALLE);
    srv.db.prepare('UPDATE task_templates SET sop_id = NULL, fryer_id = ? WHERE id = ?').run(fm.id, occ.tid);
    const h = (await emp.get(`/api/tasks/${occ.id}/help`)).data;
    assert.equal(h.sop.id, open.id); assert.equal(h.device.type, 'open');
    srv.db.prepare('UPDATE task_templates SET fryer_id = ? WHERE id = ?').run(hp.id, occ.tid);
    const h2 = (await emp.get(`/api/tasks/${occ.id}/help`)).data;
    assert.equal(h2.sop, null); assert.match(h2.device.blocker, /Druckfritteuse/);
    assert.equal((await empL.get(`/api/fryers/${hp.id}/guide`)).status, 403, 'fremde Filiale');
    assert.equal((await mgr.req('PUT', `/api/admin/fryers/${hp.id}/type`, { fryer_type: 'open' })).status, 403);
  });

  test('Fehlende Unterlagen: Henny-Penny-Handbuch zuerst (sicherheitskritisch), Fotos je Anleitung, Freigaben', async () => {
    const list = (await adm.get('/api/admin/academy/missing')).data;
    assert.equal(list[0].severity, 'high');
    assert.ok(list.some((x) => /Henny-Penny-Herstellerhandbuch/.test(x.need)));
    assert.ok(list.some((x) => x.group === 'Fotos'));
    assert.ok(list.some((x) => x.group === 'Anleitungen' && /hb-spuelbecken/.test(x.item)));
    assert.equal((await mgr.get('/api/admin/academy/missing')).status, 403);
  });
});
