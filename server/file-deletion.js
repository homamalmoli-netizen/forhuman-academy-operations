// Dateien verlässlich löschen: Der Auftrag steht in der Datenbank, bis die Datei wirklich weg ist.
// Schlägt das Löschen fehl (Rechte, Datenträger), wird es bei jedem Lauf wiederholt, einmal protokolliert und dem Betreiber angezeigt.
import { randomUUID } from 'node:crypto';
import { unlinkSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { audit, tx } from './db.js';

// Kennung des Datei-Ordners: steht in der Datenbank und als kleine Datei im Ordner. Passt sie nicht, ist der Datenträger nicht eingehängt
// oder es ist der falsche Ordner; dann gilt keine Datei als gelöscht. Wird sie einmal vergeben, legt die App sie nie von selbst neu an.
const MARKE = '.ordner-kennung', KEY = 'upload_dir_id', stored = (db) => db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY)?.value;
export function markUploadDir(db, uploadDir) {
  try {
    tx(db, () => { // Sperre: Starten zwei Prozesse zugleich, vergibt nur einer die Kennung
      if (stored(db)) return;
      // Kennt die Datenbank schon Dateien, muss mindestens eine davon hier liegen; sonst ist es der falsche Ordner
      const known = [...db.prepare('SELECT storage_key FROM media WHERE purged_at IS NULL ORDER BY id DESC LIMIT 200').all(), ...db.prepare('SELECT storage_key FROM file_deletions LIMIT 200').all()];
      if (known.length && !known.some((m) => existsSync(join(uploadDir, m.storage_key)))) { console.error('Datei-Ordner enthält keine der bekannten Dateien – ist der Datenträger eingehängt?'); return; }
      const id = randomUUID(); writeFileSync(join(uploadDir, MARKE), id); db.prepare('INSERT INTO settings (key, value) VALUES (?,?)').run(KEY, id);
    });
  } catch (e) { console.error(`Datei-Ordner nicht beschreibbar (${e?.code || 'Fehler'}) – Löschungen warten, die App läuft weiter`); }
}
const isRightFolder = (db, uploadDir) => { try { return readFileSync(join(uploadDir, MARKE), 'utf8').trim() === (stored(db) ?? null); } catch { return false; } };

/** In derselben Transaktion aufrufen, in der die Datei als gelöscht vermerkt wird. */
export const queueFile = (db, mediaId, storageKey) => db.prepare('INSERT OR IGNORE INTO file_deletions (storage_key, media_id) VALUES (?,?)').run(storageKey, mediaId);

/** Offene Aufträge ausführen. Rückgabe: Anzahl der noch nicht gelöschten Dateien. */
export function runFileDeletions(db, uploadDir, unlink = unlinkSync) {
  // Sicherheitsnetz: nie eine Datei löschen, die noch als vorhanden geführt wird
  for (const f of db.prepare('SELECT f.* FROM file_deletions f WHERE NOT EXISTS (SELECT 1 FROM media m WHERE m.storage_key = f.storage_key AND m.purged_at IS NULL)').all()) {
    try {
      // Vor jeder Datei: nur im nachweislich richtigen Ordner löschen. Im falschen kann eine fremde Datei gleich heißen, und „Datei fehlt“ sagt dort nichts
      if (!isRightFolder(db, uploadDir)) throw Object.assign(new Error('Ordner'), { code: 'ORDNER_FEHLT' });
      unlink(join(uploadDir, f.storage_key));
    } catch (e) {
      if (e?.code !== 'ENOENT') {
        db.prepare("UPDATE file_deletions SET tries = tries + 1, last_error = ?, last_try_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE storage_key = ?").run(String(e?.code || 'Fehler').slice(0, 40), f.storage_key);
        if (!f.tries) { audit(db, { action: 'file_delete_failed', entity: 'media', id: f.media_id, payload: { error: String(e?.code || 'Fehler') } }); console.error(`Datei zu Medium ${f.media_id} nicht gelöscht (${e?.code || 'Fehler'}), wird wiederholt`); }
        continue;
      }
    }
    db.prepare('DELETE FROM file_deletions WHERE storage_key = ?').run(f.storage_key);
    if (f.tries) audit(db, { action: 'file_delete_done', entity: 'media', id: f.media_id, payload: { tries: f.tries + 1 } });
  }
  return db.prepare('SELECT COUNT(*) AS n FROM file_deletions').get().n;
}
