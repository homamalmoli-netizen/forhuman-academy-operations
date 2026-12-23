# POS-Anbindung der Academy – Entwurf (Hauptauftrag #20, Abschnitt 1)

Stand 23.12.2026. **Entwurf, nichts davon ist programmiert.** Grundlage ist die vorhandene Schnittstelle im POS (PR #545 im POS-Repository, in `claude/pilot` zusammengeführt, noch nicht in `main`; dort beschrieben in `docs/schnittstellen/academy.md`). Am POS wird für diesen Entwurf nichts geändert.

## Was das POS schon anbietet

Die Academy ruft das POS ab, nie umgekehrt. Server zu Server, nur https, Schlüssel `fha_…` je Gesellschaft, Grundzustand aus, jede Datenart einzeln schaltbar.

| Auftrag #20 | POS-Aufruf (`/api/academy/v1`) | Inhalt |
|---|---|---|
| Filialen | `GET /info` | Filialen des Schlüssels (`id`, `name`), eingeschaltete Datenarten |
| Mitarbeiter | `GET /staff` | `staffRef`, Vorname, Nachname, Rolle, Filialen, aktiv |
| Schichtpläne | `GET /shifts?from&to` | `staffRef`, Filiale, Beginn, Ende, Position (höchstens 35 Tage) |
| Lagerbestand | `GET /stock` | je Filiale: Artikel, Einheit, Bestand, Mindestbestand, bestellt, Bestellmenge, `stockVersion` |
| Inventur | `POST /counts` | Zählung als Vorschlag; gebucht wird nur im POS durch eine berechtigte Person |
| Schulungsstand | `POST /training` | je `staffRef`: bestanden, Datum, bis zu 20 Bereiche |

Nie geliefert werden u. a. Personalnummer/PIN, Passwörter, E-Mail, Telefon, Arbeitszeiten, Pausen, Lohn, Einkaufspreise, Lieferanten. **Arbeitszeiten kommen also gar nicht in die Academy – keine doppelte Zeiterfassung.**

## Was in der Academy zu bauen ist

Ein neues Modul `server/pos-sync.js`, sonst nur Anpassungen an Vorhandenem. Ohne hinterlegten Schlüssel bleibt alles wie heute (Academy läuft allein weiter).

1. **Verbindung** – Einstellungen je Gesellschaft: POS-Adresse und Schlüssel (nur auf dem Server, verschlüsselt abgelegt, nie im Browser, nie im Protokoll). Test-Knopf ruft `/info`. Nur der Betreiber darf das einstellen.
2. **Filialen** – `branches` bekommt `pos_store_id`. Zuordnung einmalig durch den Betreiber (Halle ↔ Halle, NOVA ↔ …). Keine automatische Neuanlage ohne Bestätigung.
3. **Mitarbeiter** – `users` bekommt `pos_staff_ref` (je Gesellschaft eindeutig). Abgleich alle 15 Minuten und auf Knopfdruck:
   - neu im POS → Konto in der Academy anlegen (Name, Rolle, Filialen), Zugang per vorhandenem Einladungscode;
   - geändert → Name, Rolle, Filialen übernehmen;
   - fehlt oder `active: false` → Konto sperren und nach der Löschfrist löschen (Vorgabe des POS).
   - Vorhandene Konten werden einmalig von der Leitung zugeordnet, nicht geraten.
   - Rollen: POS-Rolle wird auf die vorhandenen Academy-Rollen abgebildet; Tabelle legt der Betreiber fest.
4. **Schichtplan** – neue Tabelle `pos_shifts` (nur Lesekopie, 7 Tage zurück bis 28 Tage voraus). Die vorhandene Aufgabenverteilung (`server/assign.js`) und der Positionsplan nutzen sie als „wer ist heute da“. Eigene Verfügbarkeitseingabe der Academy wird bei aktiver Anbindung ausgeblendet.
5. **Lagerbestand** – `items` bekommt `pos_item_id`. Bei aktiver Anbindung zeigt die Academy Bestand, Mindestbestand, Reichweite und Bestellliste aus dem POS (`reorderQuantity`) statt eigener Zahlen. Eigene Bestandsbuchungen (`stock_movements`, Wareneingang) werden dann gesperrt, damit es nur eine Wahrheit gibt.
6. **Inventur** – die vorhandene Tages- und Wocheninventur bleibt als Zähl-Oberfläche. Beim Absenden geht die Zählung als Vorschlag ans POS (`POST /counts`, mit `stockVersion`). Antwort 409 → „Bestand hat sich geändert, bitte neu zählen“. Pünktlichkeit (bis 17:00 / 23:00) wertet weiter die Academy aus.
7. **Schulungsstand zurück** – nach jeder bestandenen Prüfung, Freigabe oder abgelaufenen Frist: `POST /training` je Mitarbeiter mit Datum und Bereichen. Fehlgeschlagene Meldungen kommen in eine Warteschlange und werden wiederholt.
8. **Protokoll** – jeder Abgleich mit Zeit, Anzahl, Ergebnis im vorhandenen `audit_log`, ohne Schlüssel und ohne Namen.

## Lücken zwischen Auftrag und vorhandener POS-Schnittstelle

| Punkt | Lücke | Vorschlag |
|---|---|---|
| „Erforderliche Freigaben zurückmelden“ | Das POS nimmt nur `passed`, Datum und Bereichs-Kurznamen an, keine eigene Freigabe-Art | Freigaben als Bereiche melden (z. B. „Fritteuse“, „Kasse“, „Einarbeitung“). Soll das POS daraus sperren (z. B. keine Schicht ohne Freigabe), braucht es einen eigenen POS-Auftrag |
| Gesundheitspass | Gültig/abgelaufen wäre eine neue Datenart Richtung POS | Erst nach Datenschutz-Klärung; bis dahin bleibt der Nachweis nur in der Academy |
| Artikelliste | Academy-Zählvorlage und POS-Artikel sind zwei Listen | POS-Liste führt; Academy-Artikel einmalig zuordnen, Rest nur noch in der Academy zählen, wenn bewusst gewollt |
| POS-Stand | Schnittstelle ist im POS noch nicht in `main` und nicht auf dem Testserver eingeschaltet | Freigabe und Einschalten im POS-Projekt nach dessen Regeln |
| Testserver | Vor dem POS-Testserver liegt Basic-Auth; der Schlüssel nutzt dieselbe Kopfzeile | Im POS-Projekt klären, Schutz nicht abschalten |
| Franchise | Schlüssel gelten je Gesellschaft; die Academy kennt noch keine Gesellschaften | Abschnitt 2 (Gesellschaften) vor oder zusammen mit der Anbindung bauen |

## Reihenfolge und Tests

1. Verbindung und Filialen (mit nachgebautem POS als Test-Gegenstelle, fiktive Daten).
2. Mitarbeiter-Abgleich inklusive Sperren und Löschen.
3. Schulungsstand zurück.
4. Schichtplan lesen und in der Aufgabenverteilung nutzen.
5. Lagerbestand lesen, eigene Buchungen sperren.
6. Inventur als Vorschlag senden.
7. Abnahme gegen eine echte POS-Testumgebung.

Tests je Schritt: Schlüssel falsch/gesperrt (401/403), POS nicht erreichbar (Academy arbeitet weiter, klare Meldung), fremde Filiale (404), 409 bei Inventur, 429, Wiederholung ohne Dubletten, Filial- und Gesellschaftstrennung, kein Schlüssel in Antworten oder Protokollen, keine Arbeitszeit-Felder in der Datenbank.

## Betreiberentscheidungen vom 23.12.2026

1. Mitarbeiter werden künftig nur im POS angelegt. Die Selbstregistrierung (PR #43) wird zu „Konto beantragen“; die Leitung ordnet es einem POS-Mitarbeiter zu.
2. Die Artikelliste des POS führt auch für die tägliche Inventur.
3. Gesperrte Konten werden in der Academy nach 90 Tagen gelöscht.

## Noch offen vor dem Bau

1. Rollen-Zuordnung POS → Academy.
2. Soll das POS aus fehlenden Freigaben Folgen ziehen (eigener POS-Auftrag)?
3. Organisatorisch: Mitarbeiterinformation, Verarbeitungsverzeichnis, Hoster-Vertrag für die Academy.
