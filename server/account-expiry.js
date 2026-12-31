// Gesperrte Konten nach 90 Tagen löschen (Betreiberentscheidung 23.12.2026).
// Persönliche Daten verschwinden: Name, Benutzername, Zugang, Rollen, Nachweise samt Dateien, Führerschein-Angaben, Registrierung, POS-Kennung,
// Meldungen über die Person und ihr Name in Störungsverläufen.
// Die leere Kontozeile bleibt, weil HACCP-, Reinigungs- und Prüfnachweise auf sie verweisen: Dort steht danach „Gelöschtes Konto“.
// Betreiber und Gesellschafts-Admins werden nie automatisch gelöscht. Wer vor Ablauf wieder freigegeben wird, bleibt unberührt.
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tx, audit } from './db.js';

export const ACCOUNT_KEEP_DAYS = 90;
export const DELETED_NAME = 'Gelöschtes Konto';

/** Name in Freitexten entfernen. Meldungen mit Kennzeichen gehören eindeutig zu einer Person und werden nur für diese geändert. Übrige Texte:
 *  nur ein voller Name (mit Leerzeichen) als ganzes Wort und nur, wenn niemand sonst so heißt – sonst würde eine andere Person umbenannt. */
function removeName(db, id, name) {
  const word = (before, after) => new RegExp(`${before}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${after}`, 'gu');
  const owner = (sql) => (key) => db.prepare(sql).get(Number(key))?.u;
  const cert = owner('SELECT user_id AS u FROM certificates WHERE id = ?'), retrain = owner('SELECT user_id AS u FROM retrainings WHERE id = ?'), check = owner('SELECT user_id AS u FROM vehicle_checks WHERE id = ?'), run = owner('SELECT completed_by AS u FROM control_runs WHERE id = ?');
  const drop = db.prepare('DELETE FROM notifications WHERE id = ?'), write = db.prepare('UPDATE notifications SET message = ? WHERE id = ?');
  const unique = /\S\s+\S/.test(name) && !db.prepare('SELECT 1 FROM users WHERE id <> ? AND deleted_at IS NULL AND display_name = ?').get(id, name);
  for (const n of db.prepare("SELECT id, message, ref FROM notifications WHERE ref LIKE 'cert:%' OR ref LIKE 'remind:hyg:%' OR ref LIKE 'remind:retrain:%' OR ref LIKE 'remind:vehnote:%' OR ref LIKE 'ctl:%:temp' OR instr(message, ?) > 0").all(name)) {
    const p = String(n.ref ?? '').split(':');
    const [who, how] = p[0] === 'cert' ? [cert(p[1]), 'drop'] : p[1] === 'hyg' ? [Number(p[2]), 'drop'] : p[1] === 'retrain' ? [retrain(p[2]), 'drop'] : p[1] === 'vehnote' ? [check(p[2]), 'veh'] : p[0] === 'ctl' && p[2] === 'temp' ? [run(p[1]), 'temp'] : [undefined, 'text'];
    if (how !== 'text' && who !== undefined && who !== id) continue; // Meldung über eine andere Person
    if (how === 'drop' && who === id) { drop.run(n.id); continue; }
    let text = n.message;
    if (how === 'veh' && who === id) text = text.replace(/gemeldet von .*? – /, `gemeldet von ${DELETED_NAME} – `);
    else if (how === 'temp' && who === id) text = text.replace(/eingetragen von .*?\. Sofort/, `eingetragen von ${DELETED_NAME}. Sofort`);
    else if (unique) text = text.replace(word('(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'), DELETED_NAME);
    if (text !== n.message) write.run(text, n.id);
  }
  // Ältere Störungsverläufe tragen den Namen im Text (der Server schrieb „…, Verantwortlich NAME, Frist …“), neue nur die Kontonummer
  if (!db.prepare('SELECT 1 FROM users WHERE id <> ? AND deleted_at IS NULL AND display_name = ?').get(id, name))
    for (const e of db.prepare("SELECT id, note FROM problem_events WHERE action = 'update' AND instr(note, ?) > 0").all(`Verantwortlich ${name}`))
      db.prepare('UPDATE problem_events SET note = ? WHERE id = ?').run(e.note.replace(word('(?<=Verantwortlich )', '(?=, Frist |$)'), DELETED_NAME), e.id);
}

export function deleteExpiredAccounts(db, uploadDir, now = new Date()) {
  const cutoff = new Date(now.getTime() - ACCOUNT_KEEP_DAYS * 86_400_000).toISOString();
  const due = db.prepare(`SELECT id, display_name FROM users WHERE active = 0 AND is_admin = 0 AND deleted_at IS NULL AND deactivated_at IS NOT NULL AND deactivated_at < ?
    AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = users.id)`).all(cutoff);
  let done = 0;
  for (const { id, display_name } of due) {
    let files;
    try {
      files = tx(db, () => {
        // auch hochgeladene Nachweise, die nie gespeichert wurden
        const media = db.prepare(`SELECT id, storage_key FROM media WHERE purged_at IS NULL AND ((purpose = 'certificate' AND uploaded_by = ?)
          OR id IN (SELECT media_id FROM certificates WHERE user_id = ? AND media_id IS NOT NULL)) AND id NOT IN (SELECT media_id FROM certificates WHERE user_id <> ? AND media_id IS NOT NULL)`).all(id, id, id);
        for (const m of media) db.prepare('UPDATE media SET purged_at = ? WHERE id = ?').run(now.toISOString(), m.id);
        removeName(db, id, display_name);
        for (const table of ['sessions', 'invites', 'memberships', 'certificates', 'driver_profiles', 'staff_registrations']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
        db.prepare('DELETE FROM notifications WHERE user_id = ?').run(id);
        let username = `geloescht-${id}`;
        for (let n = 2; db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id <> ?').get(username, id); n++) username = `geloescht-${id}-${n}`;
        db.prepare('UPDATE users SET username = ?, display_name = ?, password_hash = NULL, pos_company_id = NULL, pos_staff_ref = NULL, pos_deactivated_at = NULL, pos_lock_exempt = 0, deleted_at = ? WHERE id = ?')
          .run(username, DELETED_NAME, now.toISOString(), id);
        audit(db, { action: 'account_deleted', entity: 'user', id, payload: { days: ACCOUNT_KEEP_DAYS, files: media.length } });
        return media;
      });
    } catch (e) { console.error(`Kontolöschung ${id} fehlgeschlagen, nächster Versuch beim nächsten Lauf: ${e?.code || 'Fehler'}`); continue; } // ein Konto hält die anderen nicht auf
    for (const m of files) { try { unlinkSync(join(uploadDir, m.storage_key)); } catch { /* bereits entfernt */ } }
    done++;
  }
  return done;
}
