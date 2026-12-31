// Automatischer Abgleich mit dem POS, alle 15 Minuten je eingeschalteter Gesellschaft (Zeitgeber in index.js, nie in der Demo).
// Nichts Riskantes ohne Menschen: Neue Personen werden nur gemeldet, eine Massensperre hält an und wird gemeldet.
// Fällt das POS aus, arbeitet die Academy mit den letzten Lesekopien weiter; eine Gesellschaft hält die andere nie auf.
const running = new WeakMap();

export async function runPosAuto({ db, posApi, posData }) {
  if (running.get(db)) return []; // der vorige Lauf ist noch unterwegs
  running.set(db, true);
  try {
    const out = [];
    for (const { company_id: cid } of db.prepare('SELECT k.company_id FROM pos_connections k JOIN companies c ON c.id = k.company_id WHERE k.enabled = 1 AND k.auto_sync = 1 AND c.active = 1 ORDER BY k.company_id').all()) out.push(await runCompany({ db, posApi, posData, cid }));
    return out;
  } finally { running.delete(db); }
}

const STEP = { info: 'Verbindung', staff: 'Mitarbeiter', shifts: 'Schichtplan', counts: 'Zählungen', stock: 'Bestand', training: 'Schulungsstand' };
const WHY = { pos_unreachable: 'POS nicht erreichbar', pos_key: 'POS lehnt den Schlüssel ab', pos_disabled: 'im POS ausgeschaltet', pos_rate: 'zu viele Abrufe', pos_error: 'POS meldet einen Fehler', pos_response: 'Antwort des POS nicht lesbar', pos_version: 'unbekannte Fassung der Schnittstelle',
  pos_changed: 'Verbindung wurde gerade geändert', pos_not_configured: 'Adresse oder Schlüssel fehlt', pos_secret_missing: 'Server-Geheimnis fehlt', pos_rejected: 'vom POS abgelehnt' };
const plain = (e) => { const [a, b] = e.split(':'); return `${STEP[a] || a} (${WHY[b] || 'unbekannter Fehler'})`; };

async function runCompany({ db, posApi, posData, cid }) {
  const res = { company_id: cid, done: [], errors: [], fresh: 0, locked: 0, held: 0, exempt: 0, roles: 0, matches: 0, keptRoles: 0, unmapped: 0, waiting: 0 }, still = () => posApi.conn(cid)?.enabled === 1;
  const step = async (name, fn) => { if (!still()) return; try { const r = await fn(); res.done.push(name); return r; } catch (e) { res.errors.push(`${name}:${/^[a-z_]{2,40}$/.test(e?.code || '') ? e.code : 'fehler'}`); if (name === 'staff' && ['pos_response', 'pos_version'].includes(e?.code)) res.staffStop = String(e.message).slice(0, 200); } };
  const info = await step('info', () => posApi.info(cid));
  if (info) {
    if (info.data.staff) { const r = await step('staff', () => posApi.syncStaff({ id: cid }, null)); if (r) Object.assign(res, { fresh: r.fresh, locked: r.locked, held: r.held_leads, exempt: r.exempt, roles: r.role_loss, keptRoles: r.held_roles, unmapped: r.unmapped_returns, waiting: r.waiting_returns, matches: r.locked_matches.length }); }
    if (info.data.shifts) await step('shifts', () => posData.syncShifts(cid, null));
    if (info.data.stock) { await step('counts', () => posData.resendCounts(cid)); await step('stock', () => posData.syncStock(cid, null)); }
    if (info.data.training) await step('training', () => posData.pushTraining(cid, null));
  }
  const mass = res.errors.includes('staff:mass_lock');
  const note = [res.staffStop ? `Mitarbeiter-Abgleich gestoppt: ${res.staffStop}` : '', mass ? 'Mitarbeiter-Abgleich angehalten: Es würden ungewöhnlich viele Konten gesperrt. Bitte von Hand prüfen.' : '', res.fresh ? `${res.fresh} neue Mitarbeiter im POS warten auf Zuordnung.` : '',
    res.matches ? `${res.matches} Personen im POS heißen wie ein gesperrtes Konto – bitte beim Abgleich entscheiden.` : '', res.roles ? `Bei ${res.roles} Personen hat das POS Filialen oder Rollen entzogen.` : '',
    res.keptRoles ? `Bei ${res.keptRoles} Personen würden ungewöhnlich viele Rollen wegfallen. Diese Rollen bleiben, bis von Hand abgeglichen wird.` : '',
    res.unmapped ? `${res.unmapped} Personen sind ohne zugeordnete POS-Rolle ins POS zurückgekehrt und haben nur Mitarbeiter-Rechte. Bitte Rollen zuordnen.` : '',
    res.waiting ? `${res.waiting} Personen sind ohne zugeordnete POS-Rolle zurück im POS und hatten Leitungsrechte in einer Filiale ohne POS-Zuordnung. Sie bleiben gesperrt, bis von Hand abgeglichen wird.` : '',
    res.locked ? `${res.locked} Konten gesperrt, weil sie im POS nicht mehr aktiv sind.` : '', res.held ? `${res.held} Hochstufungen zur Filialleitung warten auf den Abgleich von Hand.` : '',
    res.exempt ? `${res.exempt} Konten fehlen im POS, sind aber von der Zentrale freigegeben.` : '',
    res.errors.some((e) => e !== 'staff:mass_lock') ? `Nicht abgeglichen: ${res.errors.filter((e) => e !== 'staff:mass_lock').map(plain).join(', ')}` : ''].filter(Boolean).join(' ') || null;
  db.prepare('UPDATE pos_connections SET auto_at = ?, auto_note = ? WHERE company_id = ?').run(new Date().toISOString(), note, cid);
  // Betreiber benachrichtigen: jede Sperre sofort, alles andere einmal am Tag
  const at = new Date().toISOString(), day = at.slice(0, 10), news = [
    res.staffStop && ['stop', day, `POS-Abgleich der Mitarbeiter gestoppt: ${res.staffStop} Ausgeschiedene werden bis dahin nicht gesperrt.`],
    mass && ['mass', day, 'POS-Abgleich angehalten: ungewöhnlich viele Sperren – bitte prüfen'],
    res.keptRoles && ['kept', day, 'POS-Abgleich: ungewöhnlich viele Rollenverluste zurückgehalten – bitte von Hand abgleichen'],
    !mass && (res.fresh || res.matches) && ['fresh', day, 'Neue Mitarbeiter im POS warten auf Zuordnung'],
    res.held && ['lead', day, 'Hochstufung zur Filialleitung im POS – bitte beim Mitarbeiter-Abgleich bestätigen'],
    res.unmapped && ['unmapped', at, `POS-Abgleich: ${res.unmapped} ${res.unmapped === 1 ? 'Person' : 'Personen'} ohne zugeordnete POS-Rolle zurück, nur Mitarbeiter-Rechte – bitte Rollen zuordnen`],
    res.waiting && ['waiting', day, 'POS-Abgleich: Rückkehr mit Leitungsrechten in einer Filiale ohne POS-Zuordnung – Konto bleibt gesperrt, bitte von Hand abgleichen'],
    res.roles && ['roles', at, `POS-Abgleich: ${res.roles} ${res.roles === 1 ? 'Person hat' : 'Personen haben'} Filialen oder Rollen verloren – bitte prüfen`],
    res.locked && ['locked', at, `POS-Abgleich: ${res.locked} ${res.locked === 1 ? 'Konto' : 'Konten'} gesperrt (im POS nicht mehr aktiv)`]].filter(Boolean);
  const branch = news.length && db.prepare('SELECT id FROM branches WHERE company_id = ? AND active = 1 ORDER BY id').get(cid);
  if (branch) for (const a of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all()) for (const [kind, when, text] of news)
    db.prepare("INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, user_id, audience) VALUES (?,'pos',?,?,?,'admin')").run(branch.id, text, `remind:pos:${cid}:${kind}:${when}:${a.id}`, a.id);
  return res;
}
