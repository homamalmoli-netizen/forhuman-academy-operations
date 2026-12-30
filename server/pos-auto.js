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

async function runCompany({ db, posApi, posData, cid }) {
  const res = { company_id: cid, done: [], errors: [], fresh: 0 }, still = () => posApi.conn(cid)?.enabled === 1;
  const step = async (name, fn) => { if (!still()) return; try { const r = await fn(); res.done.push(name); return r; } catch (e) { res.errors.push(`${name}:${/^[a-z_]{2,40}$/.test(e?.code || '') ? e.code : 'fehler'}`); } };
  const info = await step('info', () => posApi.info(cid));
  if (info) {
    if (info.data.staff) res.fresh = (await step('staff', () => posApi.syncStaff({ id: cid }, null)))?.fresh ?? 0;
    if (info.data.shifts) await step('shifts', () => posData.syncShifts(cid, null));
    if (info.data.stock) { await step('counts', () => posData.resendCounts(cid)); await step('stock', () => posData.syncStock(cid, null)); }
    if (info.data.training) await step('training', () => posData.pushTraining(cid, null));
  }
  const mass = res.errors.includes('staff:mass_lock');
  const note = [mass ? 'Mitarbeiter-Abgleich angehalten: Es würden ungewöhnlich viele Konten gesperrt. Bitte von Hand prüfen.' : '', res.fresh ? `${res.fresh} neue Mitarbeiter im POS warten auf Zuordnung.` : '',
    res.errors.some((e) => e !== 'staff:mass_lock') ? `Nicht abgeglichen: ${res.errors.filter((e) => e !== 'staff:mass_lock').join(', ')}` : ''].filter(Boolean).join(' ') || null;
  db.prepare('UPDATE pos_connections SET auto_at = ?, auto_note = ? WHERE company_id = ?').run(new Date().toISOString(), note, cid);
  // Betreiber einmal am Tag erinnern
  if (mass || res.fresh) {
    const branch = db.prepare('SELECT id FROM branches WHERE company_id = ? AND active = 1 ORDER BY id').get(cid), day = new Date().toISOString().slice(0, 10);
    if (branch) for (const a of db.prepare('SELECT id FROM users WHERE is_admin = 1 AND active = 1').all())
      db.prepare("INSERT OR IGNORE INTO notifications (branch_id, kind, message, ref, user_id, audience) VALUES (?,'pos',?,?,?,'admin')").run(branch.id, mass ? 'POS-Abgleich angehalten: ungewöhnlich viele Sperren – bitte prüfen' : 'Neue Mitarbeiter im POS warten auf Zuordnung', `remind:pos:${cid}:${mass ? 'mass' : 'fresh'}:${day}:${a.id}`, a.id);
  }
  return res;
}
