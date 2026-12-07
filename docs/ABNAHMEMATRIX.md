# Abnahmematrix Issue #20 (Stand 01.12.2026, Branch `feat/erweiterungsmodule`)

Legende: ✅ vorhanden und getestet · 🟡 teilweise · ❌ fehlt · ⛔ blockiert (braucht Betreiber/externe Unterlagen oder Zugänge)

Grundsätze gelten weiter: kein POS, keine Arbeitszeit-/Anwesenheitserfassung, keine volle Warenwirtschaft, nur fiktive Demo-Daten, keine erfundenen Rezeptur-, Chemie-, Temperatur-, Geräte- oder Grenzwerte.

## A. Basis (Priorität laut finalem Auftrag)

| # | Anforderung | Status | Stand / was fehlt |
|---|---|---|---|
| 1 | Isolierte Demo mit Testzugängen aller Rollen | 🟡 ⛔ | Demo-Modus mit Rollen-Knöpfen (Betreiber, Filialleitung, Schichtführung, Trainer, Mitarbeiter, Fahrer), In-Memory, fiktive Daten. **Demo-URL blockiert:** braucht Server (Anleitung STRATO vorhanden). |
| 2 | DE/AR mobil, RTL | ✅ | DE/EN/AR/TR, Arabisch RTL, Handy-Screenshots 390×844. |
| 3 | Persönliche Konten und Aufgaben | ✅ | Einladungscode, eigenes Passwort, Zuweisung, „Akademie zuerst“-Freigabe. |
| 4 | Einfache Oberfläche Aufgaben / Akademie | ✅ | Navigation Aufgaben · Akademie · Mehr; Täglich/Wöchentlich/Monatlich. |
| 5 | Reinigung | ✅ ⛔ | Operationskalender früh/laufend/spät/wöchentlich/monatlich, Farbzonen, Mittel je Aufgabe, Nacharbeit, Abnahme. **Blockiert:** Farben, freigegebene Mittel mit SDB. |
| 6 | Abzugshaube / Fettfilter | ✅ | Tägliche Sichtkontrolle, wöchentliche Filterreinigung mit **Vorher/Nachher-Pflichtfoto**, Prüfpläne Lüftungsdecke (monatlich) und Abluftleitungen/Ventilatoren (halbjährlich, nur Fachpersonal) mit Quelle BGN ASI 2.15 im Wartungsmanager. ⛔ Hersteller-SOP der Haube. |
| 7 | HACCP-Messungen | ✅ ⛔ | HACCP-Übersicht (Messwerte 7 Tage, Grenzwert nur mit Quelle, Abweichungen, Temperaturen, verpasste Kontrollen); **Warensperre → Korrektur → Freigabe/Entsorgung** (Entsorgung bucht Warenverlust). ⛔ Grenzwerte aus HACCP-Plan. |
| 8 | Öl | ✅ | Zusätzlich Ölpreis je Filiale mit Gültigkeit, Verbrauch in Litern und Kosten je Fritteuse, Vormonat, Filialvergleich; ohne Preis „unbekannt“, nicht 0. |
| 9 | Akademie | ✅ ⛔ | 21 Bereiche × 3 Stufen (18 Pflicht für alle, dazu Fahrer, Filialleitung, Betreiber nur für die Rolle), 809 Fragen, Prüfung + Praxis, Zertifikate. 30-Themen-Curriculum abgeglichen: `docs/CURRICULUM.md`. ⛔ Gerätemodule (Henny Penny, Frymaster, HCW-5, DHC-22S, GGM) erst mit Herstellerunterlagen. |
| 10 | Handbuch-SOPs | ✅ ⛔ | Zusätzlich 16 Entwürfe DE/AR: Sinnesprüfung Hähnchen, TK/Brot/Gemüse/Saucen, Frittieröl, Gefahrstoffe, Schädlinge, Arbeitsplatzverhalten, Händewaschen, Kühllagerung, Wareneingang, Ausgabequalität, Leerlauf Küche/Fahrer, Störfälle, Schichtübergabe/Schließkontrolle, Reklamation, Rückruf/Chargen, Manager-Tagesabnahme – je mit Wann/Wer, Schritten, Richtig/Falsch, Fehlerkorrektur und Quelle (BfR, IHK, DGUV/BGN), ohne Werte. Hilfe-Knopf zeigt sie nach Freigabe. ⛔ fachliche Freigabe, Originalbilder, geprüfte AR-Übersetzung. |
| 11 | Bestandskontrolle, manuelle Nachbestellung | ✅ | Kontrolllisten, Mindest-/Zielmengen, Alarme, Nachbestellliste (Mengen, keine Preise). |
| 12 | Fahrer | ✅ | Fahrzeugkontrolle mit Fotos, Sperre, Führerscheinprüfung ohne Kopie. |
| 13 | Offline-Entwürfe | ✅ | Gilt erst nach Serverannahme als erledigt. |
| 14 | Filialleitung: Nachweisprüfung, Ablehnung, Nacharbeit | ✅ | Abnahme mit Nacharbeit. |
| 15 | Leitung: eigene Früh-/Spät-Checkliste, Eskalation an Betreiber | ✅ | Leitungsaufgaben „Frühkontrolle“ und „Tagesabschluss“; fehlende Schichtfreigabe 60 Min. nach Sollzeit → Betreiber. |
| 16 | Betreiber-Dashboard filialübergreifend | ✅ | Betreiber-Übersicht aller Filialen (Aufgaben, Überfälliges, Kontrollen, Störungen, kritisch, Bestandsalarme, Sperren, Nachschulung, Bericht) mit Sprung in die Filiale. |
| 17 | Automatischer täglicher Betreiberbericht | ✅ ⛔ | Je Mitarbeiter namentlich: zugewiesen/erledigt/offen/verspätet, Sollzeit vs. Serverzeit (Europe/Berlin), Fotos (fehlend markiert), Messwerte, Nacharbeit, Freigabe mit Zeitpunkt, fehlende Kontrollen, Störungen, Nachschulungen. Tagesabschluss einstellbar (auch nach Mitternacht), automatisch erzeugt, **versionierte Korrekturen**, Excel (CSV), PDF über Drucken, Aufbewahrung einstellbar, In-App-Benachrichtigung. ⛔ E-Mail/Push erst mit Dienst. |
| 18 | Kritische Alarme sofort | ✅ ⛔ | In-App sofort. **Blockiert:** Push/E-Mail/Telefon erst mit konfiguriertem Dienst. |
| 19 | Zentrales Störungsmanagement | ✅ | Kategorie, Priorität, Verantwortlicher, Frist, Korrektur durch Verantwortlichen, Nachkontrolle (nicht durch sich selbst), Historie, Auswertung wiederkehrender Mängel, Eskalation überfällig/kritisch. |
| 20 | Automatische Nachschulung bei wiederkehrenden Fehlern | ✅ | Wiederholte Nacharbeit (Schwelle je Filiale) → Vorschlag; Leitung ordnet Schulungsstufe an; Sicherheitsmängel nicht verwerfbar und nur mit praktischer Freigabe erledigt. |
| 21 | Rollen-/Filialtrennung | ✅ | Serverseitig, in Tests geprüft. |
| 22 | Backup / Restore | ✅ | `scripts/backup.js` (konsistent im Betrieb) und `scripts/restore.js` (Prüfung, Sicherheitskopie) mit Test. |
| 23 | CI am exakten Commit | ✅ | API-/Unit-Tests und Browser-E2E (Handy) in GitHub Actions, Screenshots als Artefakt je Commit. |

## B. Sechs Erweiterungsmodule (Abschnitt 2)

| # | Modul | Status | Stand / was fehlt |
|---|---|---|---|
| 24 | Wartungsmanager | ✅ | Geräte je Filiale, Seriennummer, Defekt mit Pflichtfoto, Sicherheitssperre (Freigabe nur Leitung, nicht selbst), Wartungstermin, Dienstleister, Kosten, Historie, Prüfpläne mit Erinnerung. |
| 25 | Ölmanager erweitert | ✅ | siehe #8. |
| 26 | Schädlingskontrolle | ✅ ⛔ | Kontrollstellen, Prüfung mit Foto, Befall → kritischer Alarm und Störung, Maßnahmen und Besuche der Fachfirma mit Nachweis. ⛔ Plan der Fachfirma. |
| 27 | Interne Filialinspektion | ✅ | Konfigurierbare Checkliste (Startliste als Vorschlag), 0–100 Punkte mit Gewichtung, normalisiert, kritische Mängel unabhängig vom Score → Betreiber, jeder Mangel → Störung mit Frist und Verantwortlichem, Nachkontrolle nur der Mängel. |
| 28 | Produktqualität | ✅ ⛔ | Sollvorgaben (Sollbild, Portion, Kriterien, Quelle) nur nach Freigabe prüfbar; Prüfung mit Foto, Abweichung + Korrektur → Störung. ⛔ Originalbilder, Portionen, Werte. |
| 29 | Warenverlust | ✅ | Artikel/Freitext, Menge/Einheit, Grund, Foto bei verdorben/Qualität/Kühlung, Wert aus manuellen Einkaufspreisen (Mitarbeiter sehen keine Preise; unbekannt ≠ 0), Tag/Woche/Monat mit Vorperiode, Filialvergleich. |

## C. Blocker beim Betreiber

1. Server bzw. Demo-URL (STRATO-VPS)
2. Push-/E-Mail-Dienst, falls Benachrichtigungen außerhalb der App gewünscht
3. Herstellerunterlagen der Geräte (Henny Penny, GGM, Frymaster, HCW-5, DHC-22S)
4. Rezepturen, Portionen, Sollbilder, Kerntemperatur- und Warmhaltewerte aus dem HACCP-Plan
5. Sicherheitsdatenblätter und Dosierungen der Reinigungsmittel, Farben der Utensilien
6. Einkaufspreise (für Warenverlust, Ölkosten)
7. Fachfirmen (Schädlingsbekämpfung, Wartung, Abluft)
8. Fachliche Freigabe der SOPs und geprüfte arabische Übersetzung, Originalfotos
9. Haltbarkeit mariniertes Fleisch mit Quelle; fehlende Mindestwerte einzelner Waren
10. Datenschutzhinweis für Mitarbeiter (Fotos, Berichte)

## D. Noch offen (Code)

1. Demo-URL (⛔ Server)


## Nachtrag 07.12. – Schulungsinhalte je Aufgabe (Auftrag Issue #20 vom 07.12.)
| Punkt | Status | Nachweis |
|---|---|---|
| Medienverwaltung Foto/Video: Upload, Vorschau, Zuordnung, Freigabe, Versionsstand | ✅ | `server/academy-media.js`, `test/academy-media.test.js`, Screenshot 99 |
| Anleitung nur mit freigegebenen Medien freigebbar | ✅ | `test/help.test.js`, `test/academy-media.test.js` |
| Einzeln abhakbare Pflichtschritte, serverseitige Abschlusssperre, Nachweis gespeichert | ✅ | `test/academy-media.test.js`, E2E „Pflichtschritte“, Screenshot 97 |
| Gerätegenaue Anleitung, Henny Penny (Druck) getrennt von Frymaster/GGM (offen) | ✅ ⛔ | Logik und Tests fertig; ⛔ Herstellerhandbücher fehlen → Blocker sichtbar (Screenshot 100) |
| Inventar vorhandener Medien, Liste fehlender Unterlagen | ✅ | `docs/MEDIEN-INVENTAR.md`, `#/manage/missing` (Screenshot 98) |
| Bebilderte Schritte und Videos je Lektion | ⛔ | keine Originalfotos/-videos im Repository – beim Betreiber angefordert |
| Öffentliche Demo-URL | ⛔ | Server fehlt |
| Entscheidung Warenwirtschaft entfernen vs. Bestandskontrollen behalten | ❓ | zur Betreiberentscheidung vorgelegt, nichts gelöscht |
| Design 2.0 nach Mockups | ⏳ | nächster Draft-PR; Mockup-Bilder vom Betreiber nötig |
