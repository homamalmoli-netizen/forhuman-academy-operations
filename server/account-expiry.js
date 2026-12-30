// Gesperrte Konten nach 90 Tagen löschen (Betreiberentscheidung 23.12.2026).
// Persönliche Daten verschwinden: Name, Benutzername, Zugang, Rollen, Nachweise samt Dateien, Führerschein-Angaben, Registrierung, POS-Kennung.
// Die leere Kontozeile bleibt, weil HACCP-, Reinigungs- und Prüfnachweise auf sie verweisen: Dort steht danach „Gelöschtes Konto“.
// Betreiber und Gesellschafts-Admins werden nie automatisch gelöscht. Wer vor Ablauf wieder freigegeben wird, bleibt unberührt.
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tx, audit } from './db.js';

export const ACCOUNT_KEEP_DAYS = 90;
export const DELETED_NAME = 'Gelöschtes Konto';

export function deleteExpiredAccounts(db, uploadDir, now = new Date()) {
  const cutoff = new Date(now.getTime() - ACCOUNT_KEEP_DAYS * 86_400_000).toISOString();
  const due = db.prepare(`SELECT id FROM users WHERE active = 0 AND is_admin = 0 AND deleted_at IS NULL AND deactivated_at IS NOT NULL AND deactivated_at < ?
    AND NOT EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = users.id)`).all(cutoff);
  for (const { id } of due) {
    const files = tx(db, () => {
      const media = db.prepare(`SELECT m.id, m.storage_key FROM media m WHERE m.purged_at IS NULL AND m.id IN (SELECT media_id FROM certificates WHERE user_id = ? AND media_id IS NOT NULL)`).all(id);
      for (const m of media) db.prepare('UPDATE media SET purged_at = ? WHERE id = ?').run(now.toISOString(), m.id);
      for (const table of ['sessions', 'invites', 'memberships', 'certificates', 'driver_profiles', 'staff_registrations']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
      db.prepare('DELETE FROM notifications WHERE user_id = ?').run(id);
      db.prepare('UPDATE users SET username = ?, display_name = ?, password_hash = NULL, pos_company_id = NULL, pos_staff_ref = NULL, pos_deactivated_at = NULL, deleted_at = ? WHERE id = ?')
        .run(`geloescht-${id}`, DELETED_NAME, now.toISOString(), id);
      audit(db, { action: 'account_deleted', entity: 'user', id, payload: { days: ACCOUNT_KEEP_DAYS, files: media.length } });
      return media;
    });
    for (const m of files) { try { unlinkSync(join(uploadDir, m.storage_key)); } catch { /* bereits entfernt */ } }
  }
  return due.length;
}
