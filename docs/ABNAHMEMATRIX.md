# Abnahmematrix Issue #20 (Stand 01.12.2026, `main` @ ffdaac6)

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
| 6 | Abzugshaube / Fettfilter | 🟡 | Tägliche Sichtkontrolle ✅, wöchentliche Filterreinigung ✅, Fachfirma-Hinweis ✅. **Fehlt:** Vorher/Nachher-Pflichtfoto, monatliche Prüfung Lüftungsdecke, halbjährliche Prüfung Abluftleitungen/Ventilatoren durch Fachpersonal (Quelle BGN ASI 2.15). |
| 7 | HACCP-Messungen | 🟡 | Messwerte an Aufgaben, Grenzwert nur mit Quelle, Abweichung → Meldung; Kühltemperatur-Alarm mariniertes Fleisch. **Fehlt:** HACCP-Übersicht für die Leitung, Warensperre → Korrektur → Freigabe als Ablauf. |
| 8 | Öl | 🟡 | TPM, Filtern, Nachfüllen/Wechsel in Litern, Grenzwert mit Quelle, Sperre, Import. **Fehlt:** Ölpreis, Verbrauch/Kosten je Fritteuse und Filialvergleich. |
| 9 | Akademie | ✅ 🟡 | 12 Bereiche × 3 Stufen, 648 Fragen, Prüfung + Praxis, Zertifikate. **Abgleich 30-Themen-Curriculum offen:** u. a. Gerätemodelle (Henny Penny, Frymaster, HCW-5, DHC-22S), Stress, Kundenservice, Warenverlust, Filialleitung, Betreiber. ⛔ Herstellerunterlagen. |
| 10 | Handbuch-SOPs | 🟡 ⛔ | Händewaschen, Flächen, Schließen, Fritteuse GGM, 13 Bereichs-Entwürfe, Hilfe DE/AR. **Fehlt als SOP:** Kühllagerung, Wareneingang, Ausgabequalität, Leerlauf Küche/Fahrer, Störfälle, Schichtübergabe/Schließkontrolle, Reklamation, Rückruf/Chargen, Manager-Tagesabnahme. ⛔ fachliche Freigabe, Originalbilder. |
| 11 | Bestandskontrolle, manuelle Nachbestellung | ✅ | Kontrolllisten, Mindest-/Zielmengen, Alarme, Nachbestellliste (Mengen, keine Preise). |
| 12 | Fahrer | ✅ | Fahrzeugkontrolle mit Fotos, Sperre, Führerscheinprüfung ohne Kopie. |
| 13 | Offline-Entwürfe | ✅ | Gilt erst nach Serverannahme als erledigt. |
| 14 | Filialleitung: Nachweisprüfung, Ablehnung, Nacharbeit | ✅ | Abnahme mit Nacharbeit. |
| 15 | Leitung: eigene Früh-/Spät-Checkliste, Eskalation an Betreiber | 🟡 | Schichtführer-Aufgaben vorhanden. **Fehlt:** persönliche Leitungscheckliste, Eskalation bei fehlender Leitungskontrolle. |
| 16 | Betreiber-Dashboard filialübergreifend | 🟡 | Dashboard je Filiale, Wochenbericht, Schichtbericht. **Fehlt:** Vergleich der Filialen, Drilldown. |
| 17 | Automatischer täglicher Betreiberbericht | ❌ | Je Mitarbeiter zugewiesen/erledigt/offen/verspätet, Soll- vs. Serverzeit, Fotos, Messwerte, Nacharbeit, Freigabe, fehlende Kontrollen; Tagesabschluss nach Filialschluss über Mitternacht; versionierte Korrekturen; PDF/Excel. |
| 18 | Kritische Alarme sofort | ✅ ⛔ | In-App sofort. **Blockiert:** Push/E-Mail/Telefon erst mit konfiguriertem Dienst. |
| 19 | Zentrales Störungsmanagement | 🟡 | Meldungen offen/Nacharbeit/gelöst mit Foto. **Fehlt:** Kategorie, Priorität, Verantwortlicher, Frist, Nachkontrolle, Historie, Auswertung wiederkehrender Mängel. |
| 20 | Automatische Nachschulung bei wiederkehrenden Fehlern | ❌ | Mit Leitungsprüfung, praktische Freigabe bei Sicherheitsmängeln. |
| 21 | Rollen-/Filialtrennung | ✅ | Serverseitig, in Tests geprüft. |
| 22 | Backup / Restore | 🟡 | Tägliches Backup (Anleitung). **Fehlt:** Restore-Skript mit Test. |
| 23 | CI am exakten Commit | 🟡 | API-/Unit-Tests bei jedem PR (GitHub Actions). **Fehlt:** Browser-E2E in CI. |

## B. Sechs Erweiterungsmodule (Abschnitt 2)

| # | Modul | Status | Stand / was fehlt |
|---|---|---|---|
| 24 | Wartungsmanager | ❌ | Geräte je Filiale, Seriennummer, Defektfoto, Sicherheitssperre, Termin, Dienstleister, Kosten, Historie (heute nur Fritteusen). |
| 25 | Ölmanager erweitert | 🟡 | siehe #8: Preis, Verbrauch, Kostenvergleich fehlen. |
| 26 | Schädlingskontrolle | 🟡 | Kontrolle mit Foto und Alarm. **Fehlt:** Kontrollstellen, Maßnahmen, Fachfirma, Nachweise. |
| 27 | Interne Filialinspektion | ❌ | Konfigurierbare Checkliste, 0–100 Punkte, Gewichtung (Vorschlag Hygiene 25, Produkt 25, Reinigung 20, Service 10, Organisation 10, Fahrzeuge 10, normalisiert), kritische Mängel unabhängig vom Score, Nacharbeit mit Frist, Nachkontrolle. |
| 28 | Produktqualität | ❌ ⛔ | Gerüst möglich; **blockiert:** freigegebene Sollbilder, Portionen, Temperatur-/Warmhaltewerte. |
| 29 | Warenverlust | ❌ | Artikel, Menge, Grund, Foto, Wert aus manuell gepflegten Einkaufspreisen (unbekannt ≠ 0), Tag/Woche/Monat. |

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

## D. Vorgeschlagene Reihenfolge

1. Täglicher Betreiberbericht (#17) und zentrales Störungsmanagement (#19) – darauf bauen die übrigen Module auf
2. Warenverlust (#29) und Ölkosten (#25)
3. Wartungsmanager (#24) mit Haube/Abluft-Prüfungen (#6)
4. Interne Inspektion (#27) und Leitungscheckliste mit Eskalation (#15)
5. Schädlingskontrollstellen (#26), HACCP-Sperrablauf (#7)
6. SOP-Entwürfe (#10), Curriculum-Abgleich (#9), Nachschulung (#20)
7. Browser-E2E in CI (#23), Restore (#22), Filialvergleich (#16)
8. Produktqualität als Gerüst (#28), Werte nach Freigabe
