// Gesperrte Konten nach 90 Tagen löschen (Betreiberentscheidung 23.12.2026).
// Persönliche Daten verschwinden: Name, Benutzername, Zugang, Rollen, Registrierung, POS-Kennung, Meldungen über die Person und ihr Name in
// Störungsverläufen, abgelehnte und nie gespeicherte Nachweisdateien.
// Betriebliche Nachweise (Belehrungen, Hygieneschulung, Führerscheinprüfung) haben eine EIGENE Aufbewahrungsfrist: Sie bleiben mit dem Namen
// getrennt gespeichert und sind nur für den Betreiber sichtbar. Die Frist legt der Betreiber fest; ohne Festlegung wird nichts davon gelöscht.
// Die leere Kontozeile bleibt, weil HACCP-, Reinigungs- und Prüfnachweise auf sie verweisen: Dort steht danach „Gelöschtes Konto“.
// Betreiber und Gesellschafts-Admins werden nie automatisch gelöscht. Wer vor Ablauf wieder freigegeben wird, bleibt unberührt.
import { tx, audit } from './db.js';
import { dropVacationNotes } from './my-area.js';
import { keepTimeRecords } from './work-time.js';
import { queueFile, runFileDeletions, uploadDirState, confirmUploadDir } from './file-deletion.js';

export const RETAIN_KEY = 'evidence_retention_days';
export const ACCOUNT_KEEP_DAYS = 90;
export const DELETED_NAME = 'Gelöschtes Konto';
// Heißt noch jemand so, wäre „Gelöschtes Konto“ eine falsche Zuordnung: Der Name verschwindet trotzdem, aber neutral
export const NAME_REMOVED = '[Name entfernt]';

/** Name in Freitexten entfernen. Meldungen mit Kennzeichen gehören eindeutig zu einer Person und werden nur für diese geändert. Übrige Texte:
 *  ein voller Name (mit Leerzeichen) als ganzes Wort; heißt noch jemand so, durch eine neutrale Angabe ersetzt. */
function removeName(db, id, name) {
  // nosemgrep – Name wird vollständig maskiert
  const word = (before, after) => new RegExp(`${before}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${after}`, 'gu');
  const owner = (sql) => (key) => db.prepare(sql).get(Number(key))?.u;
  const cert = owner('SELECT user_id AS u FROM certificates WHERE id = ?'), retrain = owner('SELECT user_id AS u FROM retrainings WHERE id = ?'), check = owner('SELECT user_id AS u FROM vehicle_checks WHERE id = ?'), run = owner('SELECT completed_by AS u FROM control_runs WHERE id = ?');
  const drop = db.prepare('DELETE FROM notifications WHERE id = ?'), write = db.prepare('UPDATE notifications SET message = ? WHERE id = ?');
  const full = /\S\s+\S/.test(name), other = db.prepare('SELECT 1 FROM users WHERE id <> ? AND deleted_at IS NULL AND display_name = ?').get(id, name), instead = other ? NAME_REMOVED : DELETED_NAME;
  for (const n of db.prepare("SELECT id, message, ref FROM notifications WHERE ref LIKE 'cert:%' OR ref LIKE 'remind:hyg:%' OR ref LIKE 'remind:retrain:%' OR ref LIKE 'remind:vehnote:%' OR ref LIKE 'ctl:%:temp' OR instr(message, ?) > 0").all(name)) {
    const p = String(n.ref ?? '').split(':');
    const [who, how] = p[0] === 'cert' ? [cert(p[1]), 'drop'] : p[1] === 'hyg' ? [Number(p[2]), 'drop'] : p[1] === 'retrain' ? [retrain(p[2]), 'drop'] : p[1] === 'vehnote' ? [check(p[2]), 'veh'] : p[0] === 'ctl' && p[2] === 'temp' ? [run(p[1]), 'temp'] : [undefined, 'text'];
    if (how !== 'text' && who !== undefined && who !== id) continue; // Meldung über eine andere Person
    if (how === 'drop' && who === id) { drop.run(n.id); continue; }
    let text = n.message;
    if (how === 'veh' && who === id) text = text.replace(/gemeldet von .*? – /, `gemeldet von ${DELETED_NAME} – `);
    else if (how === 'temp' && who === id) text = text.replace(/eingetragen von .*?\. Sofort/, `eingetragen von ${DELETED_NAME}. Sofort`);
    else if (full) text = text.replace(word('(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'), instead);
    if (text !== n.message) write.run(text, n.id);
  }
  // Ältere Störungsverläufe tragen den Namen im Text (der Server schrieb „…, Verantwortlich NAME, Frist …“), neue nur die Kontonummer
  for (const e of db.prepare("SELECT id, note FROM problem_events WHERE action = 'update' AND instr(note, ?) > 0").all(`Verantwortlich ${name}`))
    db.prepare('UPDATE problem_events SET note = ? WHERE id = ?').run(e.note.replace(word('(?<=Verantwortlich )', '(?=, Frist |$)'), instead), e.id);
}

export function deleteExpiredAccounts(db, uploadDir, now = new Date()) {
  const cutoff = new Date(now.getTime() - ACCOUNT_KEEP_DAYS * 86_400_000).toISOString();
  const due = db.prepare(`SELECT id, display_name, deactivated_at FROM users WHERE active = 0 AND is_admin = 0 AND deleted_at IS NULL AND deactivated_at IS NOT NULL AND deactivated_at < ?
    AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = users.id)`).all(cutoff);
  let done = 0;
  for (const { id, display_name, deactivated_at } of due) {
    let files = 0;
    try {
      tx(db, () => {
        // Abgelehnte Nachweise und nie gespeicherte Dateien gehen sofort, gültige und noch ungeprüfte Nachweise in die getrennte Aufbewahrung
        const keep = db.prepare("SELECT 1 FROM certificates WHERE user_id = ? AND status <> 'rejected' UNION ALL SELECT 1 FROM driver_profiles WHERE user_id = ? AND licence_checked_on IS NOT NULL").get(id, id);
        if (keep) db.prepare('INSERT INTO retained_records (user_id, holder_name, locked_at) VALUES (?,?,?)').run(id, display_name, deactivated_at);
        files = dropFiles(db, id, "status <> 'rejected'", now);
        db.prepare("DELETE FROM certificates WHERE user_id = ? AND status = 'rejected'").run(id);
        db.prepare('DELETE FROM driver_profiles WHERE user_id = ? AND licence_checked_on IS NULL').run(id);
        removeName(db, id, display_name);
        for (const table of ['sessions', 'invites', 'memberships', 'staff_registrations']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
        db.prepare('DELETE FROM notifications WHERE user_id = ?').run(id);
        keepTimeRecords(db, id, display_name, now.toISOString()); // Arbeitszeiten behalten den Namen getrennt vom Konto
        for (const v of db.prepare("SELECT id FROM vacation_requests WHERE user_id = ? AND status = 'requested'").all(id)) { db.prepare("UPDATE vacation_requests SET status = 'withdrawn', decided_at = ? WHERE id = ?").run(now.toISOString(), v.id); dropVacationNotes(db, v.id); }
        db.prepare('UPDATE vacation_requests SET note = NULL, decision_note = NULL WHERE user_id = ?').run(id); // die Tage bleiben, ohne Namen und Texte
        db.prepare('UPDATE metro_assignments SET cancelled_at = ? WHERE user_id = ? AND cancelled_at IS NULL').run(now.toISOString(), id);
        let username = `geloescht-${id}`;
        for (let n = 2; db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id <> ?').get(username, id); n++) username = `geloescht-${id}-${n}`;
        db.prepare('UPDATE users SET username = ?, display_name = ?, password_hash = NULL, pos_company_id = NULL, pos_staff_ref = NULL, pos_deactivated_at = NULL, pos_lock_exempt = 0, deleted_at = ? WHERE id = ?')
          .run(username, DELETED_NAME, now.toISOString(), id);
        audit(db, { action: 'account_deleted', entity: 'user', id, payload: { days: ACCOUNT_KEEP_DAYS, files, evidence_kept: !!keep } });
      });
    } catch (e) { console.error(`Kontolöschung ${id} fehlgeschlagen, nächster Versuch beim nächsten Lauf: ${e?.code || 'Fehler'}`); continue; } // ein Konto hält die anderen nicht auf
    done++;
  }
  deleteExpiredEvidence(db, now);
  runFileDeletions(db, uploadDir);
  return done;
}

/** Nachweisdateien einer Person zum Löschen vormerken, außer denen, die ein behaltener Nachweis (Bedingung) oder ein anderer Mensch braucht */
function dropFiles(db, id, keepWhere, now) {
  const media = db.prepare(`SELECT id, storage_key FROM media WHERE purged_at IS NULL AND ((purpose = 'certificate' AND uploaded_by = ?) OR id IN (SELECT media_id FROM certificates WHERE user_id = ? AND media_id IS NOT NULL))
    AND id NOT IN (SELECT media_id FROM certificates WHERE media_id IS NOT NULL AND (user_id <> ? OR ${keepWhere}))`).all(id, id, id);
  for (const m of media) { queueFile(db, m.id, m.storage_key); db.prepare('UPDATE media SET purged_at = ? WHERE id = ?').run(now.toISOString(), m.id); }
  return media.length;
}

function dropEvidence(db, id, now, actor = null) {
  return tx(db, () => {
    const files = dropFiles(db, id, '0', now);
    for (const table of ['certificates', 'driver_profiles', 'retained_records']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
    audit(db, { actor, action: 'evidence_deleted', entity: 'user', id, payload: { files } });
  });
}

const keepDays = (db) => { const v = Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(RETAIN_KEY)?.value); return Number.isInteger(v) && v >= ACCOUNT_KEEP_DAYS ? v : null; };
const until = (lockedAt, days) => new Date(Date.parse(lockedAt) + days * 86_400_000).toISOString();

const dueRows = (db, days, now) => db.prepare('SELECT user_id, locked_at FROM retained_records').all().filter((r) => until(r.locked_at, days) < now.toISOString());
/** Wie viele Personen eine Frist sofort beträfe */
export const evidenceDue = (db, days, now = new Date()) => dueRows(db, days, now).length;

/** Aufbewahrte Nachweise nach der vom Betreiber festgelegten Frist löschen; ohne Festlegung passiert nichts. */
export function deleteExpiredEvidence(db, now = new Date()) {
  const days = keepDays(db); if (days === null) return 0;
  const due = dueRows(db, days, now);
  for (const r of due) { try { dropEvidence(db, r.user_id, now); } catch (e) { console.error(`Nachweise zu Konto ${r.user_id} nicht gelöscht: ${e?.code || 'Fehler'}`); } }
  return due.length;
}

export function registerRetained({ route, db, needAdmin, notFound, uploadDir, HttpError }) {
  // Nur für den Betreiber: aufbewahrte Nachweise gelöschter Konten und Dateien, deren Löschung noch offen ist
  route('GET', '/api/admin/retained', (ctx) => {
    needAdmin(ctx); const days = keepDays(db);
    return { retention_days: days, folder: uploadDirState(db, uploadDir), failed_files: db.prepare('SELECT COUNT(*) AS n FROM file_deletions WHERE tries > 0').get().n,
      people: db.prepare('SELECT * FROM retained_records ORDER BY locked_at').all().map((r) => ({ user_id: r.user_id, name: r.holder_name, locked_at: r.locked_at, delete_after: days === null ? null : until(r.locked_at, days),
        certificates: db.prepare('SELECT id, type, issued_on, valid_until, status, media_id FROM certificates WHERE user_id = ? ORDER BY id').all(r.user_id),
        licence_checked_on: db.prepare('SELECT MAX(licence_checked_on) AS d FROM driver_profiles WHERE user_id = ?').get(r.user_id).d })) };
  });
  // Datei-Ordner einmalig bestätigen (nur nötig, wenn es beim ersten Start dieses Stands schon Dateien gab)
  route('POST', '/api/admin/upload-folder/confirm', (ctx) => {
    const a = needAdmin(ctx); confirmUploadDir(db, uploadDir, ctx.body, a.id, HttpError);
    return { ok: true, open_files: runFileDeletions(db, uploadDir) };
  });
  // Vorzeitig löschen (z. B. berechtigter Löschantrag): ausdrücklich, nur durch den Betreiber
  route('POST', '/api/admin/retained/:id/delete', (ctx) => {
    const a = needAdmin(ctx), id = Number(ctx.params.id);
    if (!db.prepare('SELECT 1 FROM retained_records WHERE user_id = ?').get(id)) throw notFound();
    dropEvidence(db, id, new Date(), a.id); return { ok: true, open_files: runFileDeletions(db, uploadDir) };
  });
}
