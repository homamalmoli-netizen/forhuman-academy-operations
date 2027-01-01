// Dateien verlässlich löschen: Der Auftrag steht in der Datenbank, bis die Datei wirklich weg ist.
// Schlägt das Löschen fehl (Rechte, Datenträger), wird es bei jedem Lauf wiederholt, einmal protokolliert und dem Betreiber angezeigt.
import { randomUUID } from 'node:crypto';
import { unlinkSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { audit, tx } from './db.js';

// Kennung des Datei-Ordners: steht in der Datenbank und als kleine Datei im Ordner. Passt sie nicht, ist der Datenträger nicht eingehängt
// oder es ist der falsche Ordner; dann gilt keine Datei als gelöscht. Wird sie einmal vergeben, legt die App sie nie von selbst neu an.
// Von selbst vergibt die App sie nur, solange es noch keine Dateien gibt (neue Installation). Danach kann sie den richtigen Ordner nicht beweisen:
// Gleichnamige Dateien liegen auch in Kopien. Dann bestätigt ihn der Betreiber einmal ausdrücklich; bis dahin warten alle Löschungen.
const MARKE = '.ordner-kennung', KEY = 'upload_dir_id', stored = (db) => db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY)?.value;
const knowsFiles = (db) => !!db.prepare('SELECT 1 FROM media WHERE purged_at IS NULL UNION ALL SELECT 1 FROM file_deletions LIMIT 1').get();
// Nie überschreiben (wx): Eine vorhandene Kennung gehört zu einer anderen Datenbank, deren Löschungen sonst für immer warten
const setMark = (db, uploadDir) => { const id = randomUUID(); db.prepare('INSERT INTO settings (key, value) VALUES (?,?)').run(KEY, id); const f = join(uploadDir, MARKE);
  try { writeFileSync(f, id, { flag: 'wx' }); } catch (e) { if (e?.code === 'ENOSPC') try { unlinkSync(f); } catch { /* war nicht angelegt */ } throw e; } }; // halb geschriebene eigene Datei nicht liegen lassen
export function markUploadDir(db, uploadDir) {
  try {
    tx(db, () => { // Sperre: Starten zwei Prozesse zugleich, vergibt nur einer die Kennung
      if (stored(db)) return;
      if (knowsFiles(db)) { console.error('Datei-Ordner noch nicht bestätigt – Löschungen warten. Bitte in der Verwaltung unter „Benutzer & Filialen → Datenschutz“ den Ordner prüfen und bestätigen.'); return; }
      setMark(db, uploadDir);
    });
  } catch (e) { if (e?.code === 'EEXIST') return console.error('Datei-Ordner gehört schon zu einer anderen Datenbank – bitte DATABASE_FILE und UPLOAD_DIR prüfen. Löschungen warten, die App läuft weiter'); console.error(`Datei-Ordner nicht beschreibbar (${e?.code || 'Fehler'}) – Löschungen warten, die App läuft weiter`); }
}
/** Stand für den Betreiber: bestätigt, noch offen oder falscher Ordner; bei „offen“, wie viele bekannte Dateien hier liegen (Name und Größe). */
export function uploadDirState(db, uploadDir) {
  if (stored(db)) return { state: isRightFolder(db, uploadDir) ? 'ok' : 'wrong' };
  // Auch Dateien, die noch auf ihre Löschung warten, müssen hier liegen: Im falschen Ordner gälten sie sonst als schon gelöscht
  const files = db.prepare('SELECT storage_key, size FROM media WHERE purged_at IS NULL UNION SELECT f.storage_key, m.size FROM file_deletions f LEFT JOIN media m ON m.storage_key = f.storage_key').all();
  const here = (m) => { try { const size = statSync(join(uploadDir, m.storage_key)).size; return m.size === null || size === m.size; } catch { return false; } };
  return { state: 'unconfirmed', path: resolve(uploadDir), known: files.length, found: files.filter(here).length, waiting: db.prepare('SELECT COUNT(*) AS n FROM file_deletions').get().n };
}
/** Der Betreiber bestätigt genau den gesehenen Stand (Pfad und Zahlen). Fehlen bekannte Dateien (z. B. nach einem alten Datenträgerschaden), muss er das
 *  zusätzlich ausdrücklich bestätigen (missing_ok = Zahl der fehlenden); liegt keine einzige hier, wird der Ordner nie bestätigt. */
export function confirmUploadDir(db, uploadDir, seen, actorId, HttpError) {
  return tx(db, () => {
    const now = uploadDirState(db, uploadDir);
    if (now.state !== 'unconfirmed') throw new HttpError(409, 'folder_done', 'Der Datei-Ordner ist schon bestätigt');
    if (seen?.path !== now.path || seen.known !== now.known || seen.found !== now.found) throw new HttpError(409, 'folder_changed', 'Der Stand hat sich geändert. Bitte die Seite neu laden und noch einmal prüfen.');
    if (!now.found) throw new HttpError(409, 'folder_empty', 'In diesem Ordner liegt keine der bekannten Dateien. Er wird nicht bestätigt. Bitte am Server prüfen, ob der richtige Datenträger eingehängt ist.');
    const missing = now.known - now.found;
    if (missing && seen.missing_ok !== missing) throw new HttpError(409, 'folder_incomplete', `In diesem Ordner fehlen ${missing} von ${now.known} bekannten Dateien. Bitte zuerst am Server prüfen, ob der richtige Datenträger eingehängt ist.`);
    if (existsSync(join(uploadDir, MARKE))) throw new HttpError(409, 'folder_foreign', 'Dieser Ordner gehört schon zu einer anderen Installation. Bitte am Server prüfen.');
    try { setMark(db, uploadDir); } catch (e) { if (!e?.code || e.code.startsWith?.('ERR_SQLITE')) throw e; throw new HttpError(409, 'folder_readonly', 'In den Datei-Ordner kann nicht geschrieben werden. Bitte am Server prüfen.'); }
    audit(db, { actor: actorId, action: 'upload_dir_confirm', entity: 'settings', payload: { known: now.known, missing, waiting: now.waiting } });
    return { ok: true };
  });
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
