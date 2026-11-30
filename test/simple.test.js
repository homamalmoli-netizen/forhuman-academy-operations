import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, HALLE } from './helpers.js';
import { ONBOARDING_AREAS } from '../server/handbook.js';
import { berlinDate } from '../server/app.js';

function key(db, attemptId) {
  const plan = JSON.parse(db.prepare('SELECT plan FROM train_attempts WHERE id = ?').get(attemptId).plan);
  return plan.map((p) => p.order.indexOf(0));
}

describe('Einfach: Akademie zuerst, Aufgaben täglich/wöchentlich/monatlich', () => {
  let srv, mgr, trainer, emp, neu, neuId;
  before(async () => {
    srv = await startServer({ demo: true });
    mgr = await srv.client().as('manager_halle');
    trainer = await srv.client().as('trainer');
    emp = await srv.client().as('employee_halle');
    const r = (await mgr.post('/api/staff', { branch: HALLE, username: 'neu.akademie', display_name: 'Neu Akademie (fiktiv)', role: 'employee' })).data;
    neuId = r.user_id;
    neu = srv.client();
    await neu.post('/api/invite/redeem', { code: r.invite_code, password: 'eigenes-passwort-1' });
    srv.db.prepare('UPDATE courses SET required = 0').run();
  });
  after(() => srv.close());

  test('Standard: Stufe 1 aller Bereiche ist Pflicht vor der Freigabe', async () => {
    const me = (await neu.get(`/api/readiness/me?branch=${HALLE}`)).data;
    const ac = me.items.find((i) => i.key === 'academy');
    assert.equal(ac.blocking, true); assert.equal(ac.ok, false);
    assert.equal(ac.academy.total, 12); assert.equal(ac.academy.done, 0);
    assert.ok(ac.academy.modules.every((m) => m.title.de && m.title.ar));
  });

  test('Leitung legt Pflicht-Bereiche fest; Freigabe erst nach Prüfung und Praxis', async () => {
    assert.equal((await mgr.req('PUT', '/api/readiness/settings', { branch: HALLE, academy_required: ['gibtsnicht'] })).data.error, 'academy_required');
    assert.equal((await mgr.req('PUT', '/api/readiness/settings', { branch: HALLE, academy_required: ['reinigung', 'allergene'] })).status, 200);
    // übrige Pflichtpunkte erfüllen
    const cert = (await neu.post('/api/certificates', { branch: HALLE, type: 'ifsg43', issued_on: berlinDate(), media_id: await neu.photo(HALLE, 'certificate') })).data;
    await mgr.post(`/api/certificates/${cert.id}/review`, { status: 'approved' });
    await mgr.post('/api/certificates/followup', { branch: HALLE, user_id: neuId, issued_on: berlinDate() });
    await trainer.post('/api/onboarding', { branch: HALLE, user_id: neuId, areas: ONBOARDING_AREAS });
    await neu.post('/api/onboarding/confirm', { branch: HALLE });
    let me = (await neu.get(`/api/readiness/me?branch=${HALLE}`)).data;
    const ac = me.items.find((i) => i.key === 'academy').academy;
    assert.equal(ac.total, 2);
    assert.equal((await mgr.post(`/api/readiness/${neuId}/release`, { branch: HALLE })).data.error, 'not_ready');
    for (const m of ac.modules) {
      const id = (await neu.post(`/api/train/modules/${m.id}/start`, { branch: HALLE, lang: 'de' })).data.attempt_id;
      assert.equal((await neu.post(`/api/train/attempts/${id}/submit`, { answers: key(srv.db, id) })).data.passed, true);
    }
    me = (await neu.get(`/api/readiness/me?branch=${HALLE}`)).data;
    assert.deepEqual(me.items.find((i) => i.key === 'academy').academy.modules.map((m) => m.state), ['needs_practical', 'needs_practical']);
    assert.equal((await mgr.post(`/api/readiness/${neuId}/release`, { branch: HALLE })).data.error, 'not_ready');
    for (const m of ac.modules) assert.equal((await trainer.post(`/api/train/modules/${m.id}/signoff`, { branch: HALLE, user_id: neuId })).status, 200);
    assert.equal((await mgr.post(`/api/readiness/${neuId}/release`, { branch: HALLE })).status, 200);
  });

  test('Aufgaben-Übersicht: gesperrt ohne Freigabe; sonst Täglich, Wöchentlich, Monatlich', async () => {
    const other = (await mgr.post('/api/staff', { branch: HALLE, username: 'neu.gesperrt', display_name: 'Neu Gesperrt (fiktiv)', role: 'employee' })).data;
    const c = srv.client(); await c.post('/api/invite/redeem', { code: other.invite_code, password: 'eigenes-passwort-2' });
    const l = (await c.get(`/api/tasks/overview?branch=${HALLE}`)).data;
    assert.equal(l.locked, true); assert.equal(l.gate.reason, 'not_released');
    const o = (await emp.get(`/api/tasks/overview?branch=${HALLE}&lang=ar`)).data;
    assert.ok(o.daily.length > 0 && o.daily.every((t) => t.date === o.today && t.id));
    assert.match(o.daily[0].title, /[؀-ۿ]/);
    assert.ok(o.weekly.length > 0, 'wöchentliche Aufgaben vorhanden');
    assert.ok(o.weekly.every((t) => ['open', 'done', 'missed', 'upcoming', 'rework', 'problem', 'skipped'].includes(t.status)));
    assert.ok(Array.isArray(o.monthly));
    // Schichtführer-Aufgaben (z. B. Inventur) sieht der Mitarbeiter nicht
    const lead = (await mgr.get(`/api/tasks/overview?branch=${HALLE}`)).data;
    assert.ok(lead.weekly.length > o.weekly.length);
    // Erledigt erscheint mit Name
    const t = o.daily.find((x) => x.status === 'open' && x.shift === 'open');
    const occ = (await emp.get(`/api/shift/next?branch=${HALLE}&shift=open`)).data.next;
    assert.equal((await emp.post(`/api/tasks/${occ.id}/complete`, occ.requires_photo ? { media_id: await emp.photo(HALLE) } : {})).status, 200);
    const o2 = (await emp.get(`/api/tasks/overview?branch=${HALLE}`)).data;
    const done = o2.daily.find((x) => x.id === occ.id);
    assert.equal(done.status, 'done'); assert.ok(done.done_by);
    assert.ok(t);
  });
});
