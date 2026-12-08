import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';

// Issue #20, Auftrag 08.12.: Richtig/Falsch-Bilder je Anleitungsschritt (grüner Haken / rotes X)
const jpeg = () => ({ data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 3)]), type: 'image/jpeg' });

describe('Richtig/Falsch-Beispiele in Anleitungen', () => {
  let srv, adm, emp;
  before(async () => {
    srv = await startServer({ demo: true });
    adm = await srv.client().as('admin');
    emp = await srv.client().as('employee_halle');
  });
  after(() => srv.close());

  test('Beispiele speichern; Freigabe erst mit freigegebenen Fotos; Platzhalter ohne Foto erlaubt; Übersetzung übernimmt Fotos', async () => {
    const sop = srv.db.prepare("SELECT id FROM sops WHERE code = 'SOP-HANDS'").get();
    const good = (await adm.req('POST', `/api/media?branch=${HALLE}&purpose=sop&title=richtig`, undefined, { raw: jpeg() })).data.id;
    const badImg = (await adm.req('POST', `/api/media?branch=${HALLE}&purpose=sop&title=falsch`, undefined, { raw: jpeg() })).data.id;
    const ev = (await emp.req('POST', `/api/media?branch=${HALLE}&purpose=evidence`, undefined, { raw: jpeg() })).data.id;
    assert.equal((await adm.post(`/api/admin/sops/${sop.id}/versions`, { content: { de: { title: 'Hände', steps: [{ text: 'Waschen', good_id: ev }] } } })).data.error, 'good_id');
    const content = { de: { title: 'Hände waschen', steps: [
      { icon: 'hands', text: 'Hände gründlich waschen', good_id: good, good_note: 'Ganze Hand eingeseift', bad_id: badImg, bad_note: 'Nur Fingerspitzen' },
      { icon: 'check', text: 'Abtrocknen', good_note: 'Einmalhandtuch', bad_note: 'Schürze' }] },
      ar: { title: 'غسل اليدين', steps: [{ icon: 'hands', text: 'اغسل يديك جيدًا', good_note: 'اليد كاملة' }, { icon: 'check', text: 'جفف' }] } };
    const v = (await adm.post(`/api/admin/sops/${sop.id}/versions`, { content, reviewed_langs: ['de'] })).data.version_no;
    assert.equal((await adm.post(`/api/admin/sops/${sop.id}/publish`, { version_no: v })).data.error, 'media_not_approved');
    for (const id of [good, badImg]) {
      await adm.req('PATCH', `/api/admin/media/${id}`, { source: 'Eigene Aufnahme (fiktiv)' });
      assert.equal((await adm.post(`/api/admin/media/${id}/review`, { approve: true, no_people: true })).status, 200);
    }
    assert.equal((await adm.post(`/api/admin/sops/${sop.id}/publish`, { version_no: v })).status, 200);
    const de = (await emp.get(`/api/sops/${sop.id}?lang=de`)).data;
    assert.equal(de.steps[0].good_id, good); assert.equal(de.steps[0].bad_id, badImg);
    assert.equal(de.steps[0].bad_note, 'Nur Fingerspitzen');
    assert.equal(de.steps[1].good_id, undefined); assert.equal(de.steps[1].good_note, 'Einmalhandtuch');
    const ar = (await emp.get(`/api/sops/${sop.id}?lang=ar`)).data;
    assert.equal(ar.steps[0].good_id, good, 'Arabisch zeigt dieselben Fotos');
    assert.equal(ar.steps[0].good_note, 'اليد كاملة');
    const lib = (await adm.get('/api/admin/media-library')).data;
    assert.ok(lib.find((m) => m.id === good).used_in.length >= 1);
  });
});
