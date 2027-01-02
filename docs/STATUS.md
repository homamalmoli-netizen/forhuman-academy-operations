# Umsetzungsstand und offene Punkte (ehrlich)

Stand dieses Pull Requests. „Umgesetzt“ heißt: programmiert **und** durch automatische Tests abgedeckt (`npm test`, `npm run e2e`).

## Umgesetzt und getestet

- Rollen Admin / Filialleitung / Trainer / Mitarbeiter, Filialen Halle und Leuna, Filialtrennung serverseitig (Aufgaben, Probleme, Fotos, Berichte, Bestand, Öl)
- Mitarbeiter-Modus mit genau einer nächsten Aufgabe, Pflichtfoto, Messwert, Problem melden, Nacharbeit, Vorlesen, feste Anleitungen (kein Chatbot)
- Automatische Aufgaben je Filiale/Schicht/Wochentag/Monatstag ohne Dubletten; Leitung ändert Reihenfolge, Foto-Pflicht, aktiv/aus, legt neue Aufgaben an
- Schichtbericht mit Fotos, Messwerten, Problemen, Öl-Status; Schichtfreigabe (mit Begründung, wenn etwas offen ist)
- Academy-Ablauf nach #9 inkl. serverseitiger Sperre der Prüfung, Bildfragen, Ergebnis, Wiederholung, praktischer Freigabe, Qualifikations-Sperre für Aufgaben und Ölmanager
- SOP-Versionierung mit Freigabe und Sicherheitsstatus
- Wareneingang mit Code-Erkennung (GTIN/GS1/Digital Link/METRO-Nummer aus Artikelstamm), unbekannte Codes, sichere Links, Bestand, Verderb, Inventur, Mindestbestand, Nachbestellliste, Beleg-Dublettenschutz
- Ölmanager mit TPM, Filtern, Wechsel, Pflichtfoto, Warnungen nur bei hinterlegtem Grenzwert mit Quelle
- Dashboard, In-App-Benachrichtigungen, unveränderliches Audit-Protokoll
- DE / AR (RTL) / EN / TR, Kennzeichnung ungeprüfter Übersetzungen
- Demo ohne Login, isoliert (In-Memory, eigener Foto-Ordner); Produktion ohne Demo-Zugang und ohne Standardkonten
- Sichere Admin-Erstfreigabe per Server-Kommando (Passwort verdeckt)
- Offline: keine falsche Erfolgsmeldung, Eingaben bleiben auf dem Bildschirm
- Stationen mit Stationscheck (kritische Punkte), Stationsfreigabe, Stufen 1–5, Rolle Schichtführer
- Positionsplan je Schicht nur mit freigegebenen Personen bzw. Einarbeitung neben Freigegebenen; Aufgaben nach Station strukturiert
- Haltezeit-/Garzeit-Timer mit Ablaufwarnung; abgelaufen → nur Entsorgen; Übersicht zählt nicht entsorgte Ware
- Tagesinventur Früh (17:00) / Spät (23:00) mit Pünktlichkeits-Übersicht und Erinnerungen; Fleisch-Auswertung
- Schädlingskontrolle nach Betreiber-Vorlage; Mitarbeiter-Handbuch mit digitaler Einarbeitungsbestätigung
- Marinaden-Protokoll mit fester, versionierter Rezeptur, Chargen-Etikett, Restmengen und Entsorgung
- Ölwechsel nach Intervall ab tatsächlichem Wechsel, Sperre bei unzulässigem Öl, Messwert-Import
- Reinigungsplan als eigener Menüpunkt, persönliche faire Aufgabenverteilung, Nachreinigung, Wochenbericht

## Nicht umgesetzt / bewusst offen

| Punkt | Grund / was nötig ist |
|---|---|
| **Öffentlich erreichbare Demo-Adresse** | Aus dieser Entwicklungsumgebung kann ich keinen Server ins Internet stellen. Demo läuft lokal mit `npm run demo`; für eine Adresse: VPS oder Replit (siehe unten) |
| Abgleich mit dem Replit-Projekt | Kein Zugriff auf das Replit-Projekt aus dieser Sitzung. Dieser Branch ist vom Prototyp in PR #2 abgeleitet und ersetzt ihn vollständig |
| Echte Videos und Fotos in Schulungen | Müssen vom ForHuman-Team erstellt oder lizenziert werden. Aktuell Symbole statt Fotos |
| Geräte-Anleitungen (GGM, Frymaster, Henny Penny) | Herstellerhandbücher / genaues GGM-Modell fehlen. Inhalte sind als „Entwurf – nicht zur Anwendung“ markiert; keine Drücke, Temperaturen, Ölwechsel-Schritte erfunden |
| Echte Marinaden-Rezepturen, Toleranzen, Verwendungsfristen | Trägt der Betreiber selbst in der App ein (Leitung → Rezepturen). Nur in der Datenbank, nie im Repository |
| Kassenbuch / Kassenabschluss (Handbuch Kap. 9) | Gehört ins Kassensystem (POS); hier nur als Regeltext im Handbuch |
| Einheiten der Tagesinventur | Aus der Vorlage übernommen (Fleisch/Pommes/Panade/Marinade kg, Saucen/Öl L, Rest Stück) – bitte prüfen |
| Haltezeiten und Garzeiten je Produkt | Nur aus Herstellerangabe / freigegebener Rezeptur / HACCP-Plan. In Produktion leer; Demo-Werte sind als fiktiv markiert |
| Stationscheck-Listen | Eigene Entwürfe von mir (Hygiene, Sicherheit, Ablauf). Bitte fachlich prüfen und an Ihre Abläufe anpassen; Bearbeiten in der App folgt noch (aktuell in `server/seed.js`) |
| VITO Live-Anbindung | Offizielle Schnittstelle nicht verifiziert (siehe docs/VITO.md); Import als Fallback gebaut |
| Reinigungsmittel je Aufgabe | Feld vorhanden, leer – Eintrag laut Ihrem freigegebenen Reinigungsplan |
| HACCP-Grenzwerte, Öl-Grenzwert (TPM) | Nur aus Ihrem HACCP-Plan bzw. Herstellerangabe. Felder sind vorhanden, standardmäßig leer |
| Reinigungsmittel-Register (METRO, Dr. Becher), Dosierungen, Sicherheitsdatenblätter (#7, #8) | Konkrete Produkte, Etiketten und SDB fehlen; App verweist auf Etikett/SDB |
| METRO-Schnittstelle, automatische Belegerkennung (OCR) | Keine verifizierte METRO-API; OCR nicht eingebaut. Beleg wird als Foto/PDF mit Belegnummer gespeichert, Zuordnung manuell |
| E-Mail- / Push-Benachrichtigungen (#6) | Kein Kanal konfiguriert; Meldungen erscheinen in der App. Für E-Mail wird ein SMTP-Zugang benötigt |
| Zertifikate als PDF | Noch nicht gebaut |
| Arbeiten ohne Netz mit späterer Synchronisierung | Bewusst nicht: Ohne Verbindung wird nichts gespeichert und das klar angezeigt |
| Muttersprachliche Prüfung AR/EN/TR | Übersetzungen sind Entwürfe; vor Echtbetrieb prüfen und in der App als geprüft markieren |
| Offizielles ForHuman-Logo | Platzhalter-Signet in `public/logo.svg`; Datei durch Ihr Logo ersetzen |
| Technik-Abweichung vom Auftrag | Statt React/TypeScript + PostgreSQL: reines JavaScript ohne Build-Schritt und SQLite (Node-Bordmittel). Grund: in dieser Umgebung keine Paketinstallation möglich; Vorteil: keine Abhängigkeiten, einfacher Betrieb auf einem VPS. Wechsel auf PostgreSQL ist bei Bedarf möglich |
| Kamera-Scanner | Nutzt die Browser-Funktion `BarcodeDetector` (u. a. Chrome auf Android). Auf iPhone/Safari aktuell nicht verfügbar → Nummer eintippen. Für iPhone wäre eine Scanner-Bibliothek nötig |

## Was Sie als Eigentümer tun müssen

1. **Hosting:** STRATO VPS (Linux) bestellen oder vorhandenen Server nennen; Domain per DNS darauf zeigen. Anleitung: `docs/DEPLOYMENT.md`.
2. **Erster Admin:** auf dem Server `scripts/create-admin.js` ausführen (Passwort nur dort eingeben).
3. **Fachfreigaben:** HACCP-Plan, Herstellerhandbücher, genaues GGM-Modell, Reinigungsmittel mit SDB bereitstellen – dann SOPs prüfen und in der App auf „geprüft“ setzen.
4. **Medien:** eigene Fotos/Videos je Arbeitsschritt.
5. **Übersetzungen prüfen** lassen (AR, TR, EN).
6. **Repository privat stellen**, bevor echte Inhalte (Rezepte, interne Dokumente) dazukommen.

## Zugänge & Nachweise (Block 2)
- Jeder Mitarbeiter bekommt ein eigenes Konto. Die Leitung legt es an und erhält einen **Einladungscode** (7 Tage gültig, nur einmal angezeigt, nur als Hash gespeichert). Die Person meldet sich mit dem Code an und legt ihr Passwort selbst fest (mind. 10 Zeichen).
- Passwort zurücksetzen = neuer Code; das alte Passwort und alle Sitzungen werden ungültig. Deaktivieren sperrt sofort.
- Von der Leitung direkt gesetzte Startpasswörter müssen beim ersten Login geändert werden.
- **Nachweise:** Belehrung nach §43 IfSG, METRO-Hygieneschulung, Folgebelehrungen. Upload als Foto/PDF, privat (nur Person, Leitung, Betreiber). Leitung bestätigt oder lehnt mit Begründung ab; keine Selbstprüfung.
- Die METRO-Schulung ersetzt die §43-Belehrung nicht. Fristen für Folgebelehrungen sind **nicht** fest eingebaut – bitte mit dem Fachberater festlegen. Offizielle Links pflegt der Betreiber.

## Schulungsbereiche (Block 3)
- 10 Bereiche (Fleisch & Hähnchen, Küche, Lager & Wareneingang, Inventur, Öl/Filter/Geräte, Reinigung & HACCP, Burger/Wraps/Menüs, Verpackung & Ausgabe, Verkaufstheke, Ladenbetrieb) × 3 Stufen (Grundlagen, Praxis, Verantwortung), Texte in DE/EN/AR.
- Prüfung: bis zu 20 Fragen je Stufe. Fragen und Antworten mischt der Server, die Lösungen gehen nicht an den Browser. Bestanden ab 80 % und nur, wenn **alle Sicherheitsfragen richtig** sind. Falsche Antworten werden mit der richtigen Antwort und einer Erklärung angezeigt. Wiederholen ist jederzeit möglich.
- Die nächste Stufe wird erst nach bestandener Prüfung frei. Danach folgt die praktische Freigabe durch Trainer oder Leitung (nie durch die Person selbst) und dann das Zertifikat mit Prüfcode.
- Jeder Bereich zeigt die zugehörigen Stationen. Die Leitung sieht eine Übersicht aller Mitarbeiter und Bereiche mit der höchsten zertifizierten Stufe.
- „Wie mache ich das?“ durchsucht Schulungen, das Handbuch und freigegebene Anleitungen.
- Der Betreiber bearbeitet Lernschritte, Video-Link (nur https), offene Punkte und Fragen (Status aktiv, offen oder archiviert) und markiert geprüfte Übersetzungen.

**Ehrlicher Stand der Inhalte:** 600 allgemeine Fragen (10 Bereiche × 3 Stufen × 20), davon 175 Sicherheitsfragen. Sie behandeln Hygiene, Sicherheit, Abläufe, Dokumentation und Verantwortung. Rezeptwerte, Garzeiten, Geräteabläufe und Grenzwerte sind **nicht** erfunden; die Fragen verweisen auf „Vorgabe der Filiale“, „Herstelleranleitung“ oder den HACCP-Plan. Jede mitgelieferte Frage hat einen festen Schlüssel: Neue Fragen kommen auch in bestehende Datenbanken. Fragen, die der Betreiber geändert oder archiviert hat, werden dabei nie überschrieben. Rezepte, Garzeiten, Geräteabläufe und Grenzwerte sind bewusst **nicht** erfunden; sie stehen als offene Punkte im Modul. Die Übersetzungen ins Englische und Arabische sind Entwürfe und müssen fachlich geprüft werden.

## Zählrhythmus, Marinieren, Wareneingang
- Jeder Artikel wird entweder „täglich“ gezählt (Tagesinventur Früh und Spät) oder „nur wöchentlich“. Die Leitung stellt das unter **Leitung → Bestand & Codes → Zählrhythmus** um.
- Standard: Saucen und Marinaden nur wöchentlich, alle anderen Artikel täglich. Die Wocheninventur zählt immer alle Artikel.
- Täglich in Früh- und Spätschicht gibt es die Aufgabe „Fleisch marinieren“. Erledigen lässt sie sich erst, wenn eine neue Charge im Marinierprotokoll eingetragen ist.
- Wöchentlich (Standard: Montag, Schichtführer) gibt es die Aufgabe „Wareneingang der Woche prüfen“. Der Wochentag lässt sich unter **Leitung → Vorlagen** ändern.

## Kontrolllisten (Issue #20, Nachtrag des Betreibers)
- Einfache Ist-Mengen-Kontrolle als persönliche Aufgabe. Keine Buchungen, keine Einkaufspreise, keine automatischen Bestellungen, keine POS-Anbindung, keine Zeiterfassung. Wareneingang und Inventur bleiben zusätzlich bestehen (Entscheidung des Betreibers).
- Listen je Filiale: Regal 1, Regal 2 (Saucen), Reinigungsmittel/Hygiene (wöchentlich, Standard Montag); Tiefkühlware (alle 3 Kalendertage ab Startdatum); Küche/Burger-Zutaten und frische Ware (täglich); mariniertes Fleisch (täglich 17:10 und 23:30). Rhythmus, Wochentag, Intervall, Startdatum, Uhrzeiten, Pflichtfoto, Einheiten und Mindestwerte stellt die Leitung je Filiale ein.
- Artikel aus der Betreiberliste. Fehlende Mindestwerte und ungeklärte Einheiten sind als **offen** markiert und nicht erfunden; es betrifft z. B. Granatapfel Sauce, Tiefkühlware, Fleisch/Pommes, Eisberg und Tomaten. Vom Betreiber bestätigt: Marinade in Tüten, Panade (Mehl) in kg, Bacon und Sucuk in Packungen à 500 g.
- Pflichtfelder: Jede Position braucht eine Menge; 0 ist gültig, ein leeres Feld wird abgelehnt. Liegt die Menge unter dem Mindestwert, erscheint ein Nachbestellhinweis, und die Leitung wird informiert.
- Mariniertes Fleisch: kg je Teil, mild und pikant getrennt, Marinierzeit, Kühltemperatur, Pflichtfoto. Eine Verbrauchsfrist wird nur berechnet, wenn die Leitung Stunden **mit Quelle** hinterlegt; sonst steht „laut freigegebenem Plan – noch nicht hinterlegt“.
- Zuweisung: faire Verteilung an anwesende Mitarbeiter, Neuverteilung bei Abwesenheit, Leitung kann umverteilen. „Nicht zuweisbar“ wird ab 60 Minuten vor Fälligkeit an die Leitung gemeldet.
- Erinnerung (Standard, je Filiale änderbar): 10 Minuten vorher, bei Fälligkeit und 5 Minuten danach an die verantwortliche Person; 10 Minuten danach an die Filialleitung. Der Minutentakt läuft auf dem Server, der Zustand liegt in der Datenbank. Nach einem Neustart wird nur die zuletzt erreichte Stufe gesendet; nach Erledigung kommt nichts mehr.
- **Kein automatischer Telefonanruf** (Entscheidung des Betreibers). Externe Push- oder E-Mail-Kanäle sind nicht eingerichtet; die Erinnerungen erscheinen in der App.
- Managerkontrolle: Bestätigen oder Nacharbeit mit Begründung; die Person, die eine Kontrolle erledigt hat, kann sie nicht selbst bestätigen.
- Temperatur-Alarm beim marinierten Fleisch: Liegt die eingetragene Kühltemperatur über dem Höchstwert, geht sofort eine Meldung an die Filialleitung, und die Kontrolle wird in der Übersicht markiert. Standard ist +4 °C (DIN 10508, Geflügelfleisch und -zubereitungen). Der Wert ist je Filiale nur mit Quellenangabe änderbar.

## Bestandsalarme und Nachbestellliste (Issue #20, Nachträge vom 27.11.)
- Produktkatalog aus den Betreiberangaben: neue Mindestwerte (Saucen 10 Flaschen, Aviko-Pommes 40 kg, Brioche 80 Stück mit zusätzlicher dringender Schwelle 60, Red und Schwarz je 60), Produktnamen und Gebinde laut Etikett, METRO bei Sweet und Smoky Sauce, zeitkritische Gruppen (Saucen, Marinaden, Fleisch, Pommes). Neue Listen: Verpackung (wöchentlich), Getränke (täglich). Rohes und mariniertes Fleisch getrennt. Fehlende Mindestwerte bleiben offen, Bilder sind Platzhalter, bis Fotos hochgeladen werden.
- Sofort-Alarm bei jeder Unterschreitung an die Filialleitung und persönlich an jeden Betreiber, mit Filiale, Ist, Minimum, Fehlmenge, Mitarbeiter und Zeit. Bestand 0 ist immer **kritisch** und muss bestätigt werden; ohne Bestätigung kommt nach 30 Minuten eine erneute Meldung. Exakt am Minimum gibt es keinen Alarm.
- Deduplizierung: Dieselbe Kontrolle ohne Verschlechterung meldet nicht erneut; eine Verschlechterung oder eine neue Kontrollperiode meldet neu; ausreichender Bestand löst den Alarm auf.
- Zusatzkontrolle jederzeit für jede Liste, sofort ausgewertet.
- Nachbestellliste je Lieferant (METRO zuerst): Vorschlag = Zielbestand (sonst Minimum) − Ist − bereits bestellt. **Keine Preise, keine automatische Bestellung.** Die Leitung erfasst eine Bestellung (Menge, Lieferant, erwartetes Datum). Bei der Lieferung tragen Mitarbeiter die erhaltene Menge und den aktuellen Bestand ein (Pflicht, 0 gültig); Teillieferungen bleiben offen. Eine Bestellung allein schließt keinen Alarm. Export als CSV.

## Einarbeitungs-Freigabe und Hygiene-Check (Issue #20)
- Serverseitige Sperre: Ohne Freigabe durch die Leitung gibt es keine regulären Aufgaben; Abschließen, Starten und Kontrolllisten werden abgelehnt. Lernen, Handbuch und Nachweise bleiben offen. Leitung, Trainer und Betreiber sind ausgenommen.
- Voraussetzungen (blockierend):
  - Belehrung nach §43 IfSG bestätigt; bei Aufnahme der Tätigkeit höchstens 3 Monate alt, sonst nur mit Notiz „früher rechtzeitig aufgenommen“
  - Arbeitgeberbelehrung nach §43 Abs. 4 IfSG innerhalb von 2 Jahren
  - Einweisung und Handbuch bestätigt
  - Pflichtschulungen bestanden
- Hygieneschulung der letzten 12 Monate: ForHuman-Standard, nur Hinweis, nicht blockierend.
- Freigabe nur durch die Leitung, nie durch die Person selbst; Entzug nur mit Grund.
- Täglicher Hygiene-Check vor jeder Schicht: 12 betriebliche Punkte, jeweils Ja oder Nein ohne Vorauswahl, keine medizinischen Fragen, kein Freitext.
  - Bei „Nein“ prüft die Leitung vertraulich; die Meldung enthält nur den Namen, keine Details.
  - „Mögliches Tätigkeitsverbot“ kann die Leitung nicht übersteuern, nur „heute nicht mit Lebensmitteln“.
  - Die Antworten werden nach der Aufbewahrungsfrist gelöscht (Standard 30 Tage).
- Beide Sperren sind im Echtbetrieb standardmäßig an und unter **Leitung → Einarbeitung & Hygiene** schaltbar. In der Demo sind die fiktiven Mitarbeiter freigegeben und der Hygiene-Check ist aus.
- Kein Rechtsrat: Fristen und Formulierungen bitte mit Fachberatung bzw. Gesundheitsamt bestätigen.

## Anleitungen je Bereich und Reinigungsmittel (Issue #20)
- 13 Bereichsanleitungen als **gesperrte Entwürfe**: Fleisch annehmen/prüfen/lagern, Marinieren, Fritteuse, Öl/Filter, Pommes, Burger/Wraps, Verpackung, Ausgabe, Reinigung, Lager (FIFO/FEFO), Inventur/Kontrolllisten, Kühlgeräte/Temperaturen, Notfall/Problem. Für Mitarbeiter und die Hilfesuche sind sie erst nach Freigabe sichtbar, auch in der Demo. Fotos, Videos und filialspezifische Werte ergänzt der Betreiber.
- Reinigungsmittel-Stamm mit Name, Hersteller, Produktlink, Artikelnummer, Anwendung, Dosierung, Einwirkzeit, Schutzausrüstung, Materialhinweisen, Sicherheitsdatenblatt und zugehöriger Anleitung. Die fachlichen Felder sind leer und nicht erfunden. Freigabe nur mit Anwendung, Dosierung, Einwirkzeit, Schutzausrüstung und Link zum Sicherheitsdatenblatt (auch in der Datenbank erzwungen). Jede Änderung setzt den Eintrag auf Entwurf zurück. Mitarbeiter sehen nur Freigegebenes (Mehr → Reinigungsmittel).

## Fahrer & Fahrzeuge (Issue #20)
- Fahrer sind normale Mitarbeiter mit Fahrer-Eintrag je Filiale. Fahrzeuge legt die Leitung an (Anzahl frei, Demo: 2 in Halle, 1 in Leuna – fiktiv).
- Je Fahrzeug und Schicht (Früh/Spät): **Startkontrolle** (Licht, Reifen, Bremsen, Warnleuchten, Sitz/Spiegel, Schäden, Thermotaschen, Papiere) und **Endkontrolle mit Übergabe** (Innenraum, Müll, Thermotaschen, keine Speisen, Schlüssel, neue Schäden). Tank- und Innenraumfoto sind jeweils Pflicht.
- Nur der Fahrer selbst gibt seine Kontrolle ab; die Endkontrolle nur, wer die Startkontrolle gemacht hat. Keine Bestätigung durch andere.
- „Nein“ bei Licht, Reifen, Bremsen oder Warnleuchten **sperrt das Fahrzeug** und meldet es der Leitung als kritisch. Entsperren nur durch die Leitung mit Notiz zur Behebung.
- Führerscheinkontrolle: gespeichert werden nur Klasse, Datum und prüfende Person – **keine Kopie, keine Nummer**. Nicht selbst prüfbar. Ein Prüfintervall legt der Betreiber fest (leer = kein Intervall); die App gibt keinen Wert vor.
- Offen beim Betreiber: echte Fahrzeuge, wer Fahrer ist, gewünschtes Prüfintervall.

## Offline-Entwürfe (Issue #20)
- Kontrolllisten, Hygiene-Check und Fahrzeugkontrollen werden ohne Netz auf dem Gerät gespeichert (IndexedDB), inklusive Fotos. Ein gelber Balken zeigt „Nicht gesendet: n“.
- **Ein Entwurf gilt nicht als erledigt.** Erst wenn der Server die Abgabe annimmt, verschwindet er. Pünktlichkeit zählt nach Eingang beim Server.
- Lehnt der Server ab (z. B. Frist vorbei, schon abgeschlossen), bleibt der Entwurf mit Meldung sichtbar und muss neu erfasst oder verworfen werden.
- Andere Aufgaben bleiben wie bisher: ohne Netz klare Fehlermeldung, nichts gespeichert.

## Hilfe direkt bei der Aufgabe (Issue #20)
- Jede Aufgabe hat einen Knopf „Hilfe“: Aufgabe und freigegebene Anleitung **Deutsch und Arabisch nebeneinander**, mit Vorlesen je Sprache. Nicht freigegebene Anleitungen werden nicht gezeigt.
- Der Betreiber kann jedem Anleitungsschritt ein Foto geben (nur Arbeitsschritt, keine Personen). Diese Fotos sind filialübergreifend sichtbar.
- Offen: echte Fotos und geprüfte arabische Übersetzungen der Anleitungen.

## Akademie: Arbeitsschutz & Erste Hilfe, Allergene (Issue #20)
- Zwei neue Bereiche mit je 3 Stufen (48 Fragen, DE/EN/AR). Quellen: DGUV Vorschrift 1 § 26, BGN ASI 0.90 und 9.30, BGN-Unterweisung Brandschutz, ASR A2.3, LMIV Anhang II. Keine erfundenen Zahlen.
- Allergene der Marinaden als Auswahl der 14 Hauptallergene (LMIV Anhang II) in der Rezeptur; Mitarbeiter sehen sie unter „Mehr → Allergene“ (ohne Mengen).
- Offen: vollständige Allergenliste aller Produkte, Standorte von Verbandkasten/Löschern/Sammelstelle, Ersthelfer je Schicht.

## Einfache Oberfläche: Aufgaben | Akademie (30.11.)
- Unten nur noch drei Knöpfe: **Aufgaben**, **Akademie**, **Mehr** (Leitung zusätzlich „Leitung“). Reinigung, Timer, Kontrolllisten, Fahrzeug und Problem melden sind Knöpfe auf der Aufgaben-Seite.
- **Aufgaben:** oben die nächste Aufgabe groß, darunter drei Kacheln **Täglich / Wöchentlich / Monatlich** mit Anzahl offen. Die Listen zeigen je Tag (Woche/Monat) bzw. je Schicht (heute), was erledigt ist (mit Name), offen, verpasst oder noch kommt. Schichtführer-Aufgaben sehen nur Schichtführer und Leitung.
- **Akademie:** alles zum Lernen an einem Ort (Schulungsbereiche, Schulungen, Handbuch, „Wie mache ich das?“, Allergene, Reinigungsmittel, Willkommen & Nachweise).
- **Akademie zuerst:** Neue Mitarbeiter sehen statt Aufgaben „Zuerst die Akademie“ mit ihrem Weg. Pflicht ist Stufe 1 der Pflicht-Bereiche (Prüfung + praktische Freigabe), dazu die bisherigen Punkte (§43, Belehrung, Einweisung, Pflichtkurse). Erst dann kann die Leitung freigeben.
- Standard: Stufe 1 **aller** Bereiche ist Pflicht. Die Leitung kann die Pflicht-Bereiche je Filiale einschränken (Einstellung `academy_required`). Bereits freigegebene Mitarbeiter bleiben freigegeben.

## Operationskalender Reinigung (30.11., Issue #20)
- Aufbau nach öffentlichem Vorbild großer Systemgastronomie (nur Organisation, keine Chemiewerte): **früh** (Handwaschplätze, Arbeitsflächen, Geräte/Kühlung, Gastraum/WC), **laufend** (Rohgeflügel-Station nach Benutzung, Zangen/Werkzeuge, Verschüttetes), **spät** (Haube/Fettfilter Sichtprüfung – keine Kanalreinigung durch Mitarbeiter, Müll, WC), **wöchentlich** (Dichtungen/Griffe, Sockel/Ecken), **monatlich** (Grundreinigung, Schäden/Schädlingsspuren, Wartungsbedarf für Fachfirma). Zusammen mit den bestehenden Reinigungsaufgaben.
- Neue Kalender-Aufgaben werden auch in bestehenden Filialen ergänzt (ohne Doppelte).
- **Farbzonen der Utensilien:** Rohgeflügel, Lebensmittelkontakt, allgemeine Flächen, WC. Die Farben legt die Leitung fest (Leitung → Aufgaben-Vorlagen); die App gibt keine vor. Jede Reinigungsaufgabe zeigt Zone und Farbe.
- **Reinigungsmittel je Aufgabe:** Die Leitung verknüpft ein Mittel. Dosierung, Einwirkzeit, Schutzausrüstung, Anwendung und Sicherheitsdatenblatt erscheinen nur bei freigegebenem Mittel; sonst „noch nicht freigegeben – nicht schätzen“. Produktfoto pflegt der Betreiber.
- Bestehend: Pflichtfoto je Aufgabe einstellbar, namentliche Zuweisung, Frist/Überfällig, Nacharbeit und Abnahme durch die Leitung, Anleitung DE/AR.
- Offen: echte Farben, freigegebene Mittel mit Sicherheitsdatenblatt, Fotos, fachliche Freigabe der Reinigungsanleitungen.

## Automatische Tests (CI)
- `.github/workflows/test.yml` führt bei jedem Pull Request und auf `main` alle Tests aus (Node 24).

## Erweiterungsmodule (01.12., Issue #20 Abschnitt 2 und Nachträge)
- **Täglicher Betreiberbericht** je Filiale und filialübergreifend: je Mitarbeiter Soll- und Serverzeit, verspätet, Fotos (fehlend markiert), Messwerte, Nacharbeit, Freigabe mit Zeit, fehlende Kontrollen, Störungen, Nachschulungen. Tagesabschluss einstellbar (auch nach Mitternacht, Standard 00:00), automatisch erzeugt und versioniert, Korrektur nur als neue Version mit Grund, Excel (CSV), PDF über Drucken, Aufbewahrung einstellbar. Keine Arbeitszeit- oder Anwesenheitsdaten.
- **Störungsmanagement:** Kategorie, Priorität, Verantwortlicher, Frist, Korrektur, Nachkontrolle (nicht durch sich selbst), Verlauf, wiederkehrende Mängel, Eskalation (überfällig → Leitung, kritisch ohne Verantwortlichen nach 30 Min. → Betreiber).
- **Nachschulung:** wiederholte Nacharbeit (Standard 3 in 30 Tagen, einstellbar) → Vorschlag; Leitung ordnet Schulungsstufe an; Sicherheitsmängel brauchen praktische Freigabe.
- **Betreiber-Übersicht** aller Filialen.
- **Warenverlust** mit manuell gepflegten Einkaufspreisen (nur Leitung sieht Preise; unbekannter Preis ≠ 0); **Ölkosten** je Fritteuse/Filiale.
- **Wartungsmanager:** Geräte, Seriennummer, Defekt mit Foto, Sicherheitssperre, Dienstleister, Kosten, Historie, Prüfpläne (Haube nach BGN ASI 2.15). **Fettfilter: Vorher/Nachher-Pflichtfoto.**
- **Interne Inspektion** (0–100, Gewichtung Hygiene 25 / Produkt 25 / Reinigung 20 / Service 10 / Organisation 10 / Fahrzeuge 10, normalisiert; kritische Mängel unabhängig vom Score), Mängel → Störungen, Nachkontrolle.
- **Schädlings-Kontrollstellen**, Maßnahmen und Fachfirma-Nachweise; **Warensperre** (sperren → Korrektur → freigeben/entsorgen → Warenverlust); **HACCP-Übersicht**; **Produktqualität** nur gegen freigegebene Sollbilder.
- **Leitung:** Aufgaben Frühkontrolle und Tagesabschluss; fehlende Schichtfreigabe 60 Min. nach Sollzeit → Betreiber.
- Mitarbeiter: Knopf **„Melden & Prüfen“** auf der Aufgaben-Seite (Problem, Gerät defekt, Ware sperren, Warenverlust, Produktqualität, Kontrollstellen) und „Dir zugewiesene Störungen“.
- **Backup/Restore** (`scripts/backup.js`, `scripts/restore.js`), **CI** mit API- und Browser-Tests.
- **Handbuch:** 11 SOP-Entwürfe DE/AR mit Quellen, ohne Werte – Freigabe durch den Betreiber.

## Curriculum-Abgleich und Sinnesprüfung (02.12.)
- 9 neue Akademie-Bereiche (je 3 Stufen, 162 Fragen DE/EN/AR): **Ware prüfen (Geruch, Farbe, Oberfläche)**, Kundenservice & Reklamation, Team/Stoßzeiten/Stress, Reinigungsmittel & Gefahrstoffe, Schädlinge erkennen, Warenverlust – Pflicht für alle; **Fahrer & Fahrzeug**, **Filialleitung**, **Betreiber** nur für die jeweilige Rolle.
- „Akademie zuerst“: 18 Pflicht-Bereiche (Stufe 1).
- 5 neue SOP-Entwürfe: Hähnchen prüfen, TK/Brot/Gemüse/Saucen prüfen, Frittieröl mit den Sinnen prüfen, Reinigungsmittel sicher verwenden, Schädlinge erkennen – mit Quellen (BfR, Verbraucherzentrale, Lebensmittelüberwachung/DGF, BGN, IHK), ohne Werte.
- Zuordnung der 30 Curriculum-Themen: `docs/CURRICULUM.md`. Gerätemodule erst mit Herstellerhandbüchern.
- Fix: Lernschritte der Akademie waren auf dem Handy zu schmal (ein Wort pro Zeile).

## Schulungsinhalte je Aufgabe (07.12., Issue #20)
- Medienverwaltung für Fotos und Videos (Upload, Vorschau, Zuordnung, Freigabe, Vorgänger); Anleitung erst freigebbar, wenn ihre Medien freigegeben sind; Videos mit Teilabruf (iPhone).
- Pflichtschritte je Aufgabe aus der freigegebenen Anleitung, einzeln abhakbar, serverseitige Abschlusssperre, Nachweis (Anleitung, Version, Zeit) gespeichert.
- Gerätegenaue Anleitung: Druckfritteuse (Henny Penny) strikt getrennt von offenen Fritteusen (Frymaster/GGM); fehlende Geräte-Anleitung = Blocker.
- „Fehlende Unterlagen“ für den Betreiber, Inventar: `docs/MEDIEN-INVENTAR.md`.
- Anleitungs-Editor: 12 Schritte, Foto und Video je Schritt, „Gilt für Gerät“.

## Design 2.0 (08.12., Issue #20)
- Ab 900 px schwarze Seitenleiste mit Logo, rote aktive Navigation; auf dem Handy untere Leiste (Start, Aufgaben, Akademie, Mehr).
- Neue Startseite: Begrüßung, Lernakademie mit Fortschrittsring, Schulung fortsetzen (nächste Lektion), heutige Aufgaben, Prüfungen, Zertifikate (gold), Lernfortschritt je Bereich – alles aus vorhandenen Daten.
- Akademie: Bereiche mit großen Symbolen und Fortschrittsbalken, Zertifikatskarten; Kursseite mit Schritt-für-Schritt und Statuskarte (Desktop rechts, Handy darunter).
- Arabisch: echte RTL über logische CSS-Eigenschaften, Seitenleiste rechts, gespiegelte Pfeile. E2E prüft 360/390/768/1024/1440 px in DE und AR auf Überlauf und Überlagerung.
- Keine Hero-Fotos: es gibt keine freigegebenen Originalbilder – Platz ist vorbereitet (Grafik statt Foto).

## Design 3 (08.12.2026, nach den drei ChatGPT-Entwürfen)
- Schwarze Kopfleiste mit Wortmarke FORHUMAN + rotes ACADEMY-Schild, rote/goldene Schräge
- Start: Hero mit roter Schräge und Fortschrittsring, weiße Fortschrittskarte (Stufen, Prüfungen, Zertifikate), rote Karte „Nächste Lektion“ mit Goldrand, Kacheln mit rotem/goldenem Symbolblock
- Seitenleiste (ab 900 px): großes Logo, rote aktive Punkte, zusätzliche Links (Schulungsbereiche, Zertifikate, Handbuch, Hilfe), Goldkarte „Meine Zertifikate“
- Kursseite: Pfad, Titel mit Schild, Videofeld (nur freigegebene Videos, sonst Hinweis), Schrittkarten; rechts Kursfortschritt, Kursmodule, Abschlussprüfung, Zertifikatsstatus
- Untere Leiste (Handy): schwarz, aktiver Punkt rot
- Fehler behoben: Link „Zertifikate“ (#/train#certs) führte zur Aufgabenseite; jetzt #/train/certs
- Offen: offizielles ForHuman-Logo als Datei (public/logo.svg ist ein Platzhalter), echte Fotos ohne Personen für Hero und Schritte

## Teil 1 (08.12.2026): Aufgaben vollständig bearbeitbar
- Leitung → Aufgaben-Vorlagen → „Bearbeiten“: Titel/Hinweis DE+AR, Schicht, Häufigkeit, Wochentage, Monatstag, Intervall, Station, Rolle, Bereich, Symbol, Anleitung (SOP), Schulungslektion, Farbzone, Reinigungsmittel, Foto-Pflicht, aktiv, Messwert und Grenzwerte (nur mit Quelle)
- Neue Aufgabe öffnet direkt die Bearbeitung
- Jede Aufgabe zeigt „Anleitung“ und – wenn verknüpft – „Schulung“ (direkt zur Akademie-Stufe)
- Migration 26: task_templates.train_module_id; Tests: test/templates-edit.test.js, E2E Screenshots 101/102

## Teil 2 (08.12.2026): Richtig/Falsch-Beispiele
- Je Anleitungsschritt ein Beispiel „richtig“ (grüner Rahmen, ✓) und „falsch“ (roter Rahmen, ✗) mit Foto und kurzer Beschriftung
- Ohne Foto: Platzhalter „Foto folgt“ – blockiert die Entwicklung nicht
- Freigabe der Anleitung erst, wenn alle Beispielfotos in der Medienverwaltung freigegeben sind (keine Personen, Quelle Pflicht)
- Übersetzungen (AR) zeigen dieselben Fotos wie Deutsch; Beschriftung je Sprache
- Sichtbar bei der Anleitung, bei „Anleitung“ zur Aufgabe und in der Pflicht-Checkliste
- Tests: test/examples.test.js, E2E Screenshots 103/104

## Teil 3 (08.12.2026): Material und METRO-Reinigungsmittel
- Leitung → Material (Betreiber): Name DE/AR, Art, Farbe, Zone, Bezugsquelle (z. B. METRO), Artikelnummer, Hinweis DE/AR, Produktfoto, aktiv
- Zuordnung zur Aufgabe unter „Aufgaben-Vorlagen → Bearbeiten“; die Aufgabe zeigt „Material“ mit Foto/Symbol und Farbe
- Reinigungsmittel: Feld Bezugsquelle, Produktfoto hochladbar
- Produktfotos (Material und Mittel) erscheinen erst nach Freigabe in der Medienverwaltung
- Keine Dosierungen beim Material – nur beim freigegebenen Reinigungsmittel
- Migration 27; Tests: test/materials.test.js, calendar.test angepasst; E2E Screenshots 105/106

## Teil 4 (08.12.2026): 100 % Lernpflicht, Inhaltsfreigabe, Stationsprüfung, Abschlussprüfung
- 100 % Lernpflicht: Prüfung einer Stufe erst nach „Alle Schritte gelernt“ (Server prüft Schrittzahl und Inhaltsversion; neue Version → erneut lernen)
- Inhaltsfreigabe je Stufe durch den Betreiber (Lernschritte, ≥5 aktive Fragen, keine offenen Punkte); jede Inhaltsänderung setzt zurück. Zertifikate zählen für die Freigabe zur Arbeit erst mit freigegebenem Inhalt („Inhalt nicht freigegeben“). Lernen und Üben bleiben möglich.
- Stationsprüfung: Stationscheck (Trainer) erst, wenn alle mit der Station verknüpften Akademie-Bereiche Stufe 1 bestanden und freigegeben sind; je Filiale schaltbar (Leitung → Einarbeitung & Hygiene), Standard an
- Kumulative Abschlussprüfung (#/final): erst bei 100 % der Pflichtbereiche; 2 Fragen je Bereich (mit Sicherheitsfrage, falls vorhanden), gemischt; 80 % und alle Sicherheitsfragen richtig → Gesamtzertifikat (FH-G-…)
- Demo: Inhalte vom Demo-Betreiber freigegeben, Stationsprüfung aus (im Echtbetrieb: Entwurf bzw. an)
- Migration 28; Tests: test/final-exam.test.js; E2E Screenshots 52 (Lernpflicht), 107, 108

## Inventur → Bestellliste → METRO (08.12.2026)
- Leitung → Kontrolllisten: Artikelliste je Liste als CSV hochladen (Artikel; Einheit; Minimum; Ziel; Lieferant; Artikelnummer; EAN; Gebinde; Lagerort; Reichweite Tage). Vorhandene Artikel werden per Artikelnummer/Name aktualisiert, leere Zellen ändern nichts, fehlerhafte Datei wird ganz abgelehnt. Keine Preise.
- Nach jeder Inventur (Kontrollliste) entsteht automatisch die Bestellliste: unter Minimum, Bestand 0, oder Reichweite kürzer als gewünscht
- Leitung → Lagerbestand & Reichweite: Ist, Min/Ziel, Verbrauch pro Tag und „reicht noch X Tage“ (Schätzung aus mindestens zwei Zählungen + Lieferungen; sonst „–“)
- Einstellung „Bestellung soll reichen für X Tage“ je Filiale (und je Artikel); Vorschlag = größerer Wert aus Zielbestand und Reichweite, abzüglich Ist und bereits bestellt
- Bestellliste je Lieferant: Mengen anpassen, Text per E-Mail / Teilen (WhatsApp) / Kopieren / Drucken / CSV weiterleiten, danach „Alle als bestellt erfassen“ (Wareneingang sieht die Bestellung)
- Lieferant-Kontakt (E-Mail, Telefon, Kundennummer, Schlusssatz) nur in der App-Datenbank, nicht im Code
- Die App bestellt nie selbst
- Migration 29; Tests: test/purchasing.test.js; E2E Screenshots 109/110

## Abnahmebefunde 08.12. (ChatGPT) umgesetzt
- Lernpflicht: jeder Lernschritt einzeln „Verstanden – Schritt gelernt“ (Server speichert je Schritt und Inhaltsversion); kein pauschales „alles gelernt“ mehr; Prüfung erst bei 100 %
- Stationsprüfung immer an, nicht abschaltbar (Einstellung entfernt); Demo: Mitarbeiter A hat die Stationsprüfung „Burger & Wraps“ (Demo-Zertifikat), damit der Stationscheck vorführbar bleibt
- Modul „Inventur → Bestellliste“ je Filiale ein-/ausschaltbar (nur Betreiber, unter Lagerbestand); aus = Lagerübersicht, Bestelllisten, Lieferanten und Artikel-Import gesperrt (403 module_off), Kontrolllisten und Wareneingang laufen weiter
- Migration 30; Tests: final-exam, purchasing, stations, api angepasst

## Digitale Unterschrift über das Digital Office (Branch claude/office-sign)
- Neu: Leitung → Einstellungen → „Digitale Unterschrift“ (nur Betreiber/Admin): Vorlage aus dem Digital Office wählen, Felder füllen, an eine Person senden, Stand sehen, zurückziehen, unterschriebenes PDF laden
- Die Akademie unterschreibt und speichert nichts selbst: Formvorschriften, Sperren, Prüfprotokoll, Archiv und E-Mails liegen allein im Digital Office (Schnittstelle `/api/integrations/sign/v1`, Office-PR #94)
- Aus, solange `OFFICE_SIGN_URL` (nur https) und `OFFICE_SIGN_KEY` nicht gesetzt sind; Schlüssel nur in der Server-Umgebung, nie in Datenbank, Protokoll oder Browser
- Bei mehr als einer aktiven Gesellschaft ist das Senden gesperrt (`office_several_companies`), weil der Schlüssel nur zu einer gehört; Gesendetes bleibt sichtbar. Offen: Schlüssel je Gesellschaft
- Vor jedem Versand prüft der Server die Zuordnung: `OFFICE_SIGN_COMPANY_ID` (Academy) ↔ `OFFICE_SIGN_TENANT_ID` = `tenantId` aus `GET /health` des Office (unveränderlich, erst ab Office-PR #125). Fehlt etwas oder passt es nicht, geht nichts hinaus; der Name entscheidet nie
- Protokoll (audit_log) ohne Namen/E-Mail der Unterzeichner; keine Migration
- Tests: test/office-sign.test.js (gegen nachgebaute Office-Schnittstelle, fiktive Daten)
- Offen: braucht Office-PR #94 im Betrieb und einen dort erzeugten Schlüssel (System „academy“)

## Verbindung zur ForHuman Zentrale und KI-Vorprüfung (30.12.2026, Entwurf)
- Kopplung je Gesellschaft per Einmal-Code, Zustandsmeldung, eigenes Schlüsselpaar; Einzelheiten `docs/ZENTRALE.md`
- KI nur über das Gateway der Zentrale; der lokale Weg (Ollama) aus #46 ist entfernt. Erste Funktion: Vorprüfung von Pflichtfotos als Hinweis
- Freigabe von Pflichtfotos jetzt auch durch die Schichtleitung (Entscheidung Betreiber 23.12.2026), nie der eigenen Fotos
- Migration am Ende der Liste; Tests: `test/control.test.js`, `test/ai-gateway.test.js`, `test/photo-controls.test.js`
- Gegenstück in der Zentrale ist dort eingeführt. Offen: echte KI, Datenschutz-Prüfung vor echten Fotos

## Gemeinsamer Stand (31.12.2026, Entwurf)
Fasst #43, #44, #45, #46, #47, #51, #52, #53 und #55 samt den Korrekturen aus #60 (eigene Lösung), #61 und #62 auf dem Hauptstand zusammen und ergänzt, was der Betreiber am 23.12.2026 entschieden hatte.

| Bereich (Hauptauftrag #20) | Technisch | Nachweis |
|---|---|---|
| 1 POS-Anbindung | fertig | `test/pos-*.test.js`, `e2e/pos-sync.mjs`, `e2e/kasse-inventur.mjs` (nachgebautes POS). Zusätzlich einmalige lokale Probe gegen die echte POS-Software, nicht im Repository |
| 2 Franchise-Verwaltung | fertig | `test/trennung.test.js`: jeder Weg mit fremden Angaben; `test/trennung-gezielt.test.js`: gültige Eingaben gegen echte Datensätze, auch zwischen Filialen derselben Gesellschaft; `test/companies.test.js` |
| 3 Personal und Schulungen | fertig | `test/registration.test.js`, `metro`, `haccp-exam`, `health-checklist`, `account-expiry` |
| 4 HACCP | fertig | Kontrollen, Reinigung, Schädlinge, Schichtübergabe; Grenzwerte bleiben leer bis zur fachlichen Freigabe |
| 5 KI-Fotokontrolle | fertig, KI aus | `test/ai-gateway.test.js`, `e2e/zentrale.mjs`; Freigabe nur durch einen Menschen |
| 6 Technik | fertig | Sicherung und Wiederherstellung `test/backup.test.js`; Update einer gefüllten Datenbank `test/migration.test.js`; Handy und Tablet `e2e/tablet.mjs` |

**Paket A5 Beschwerden (01./02.01.2027, Migration 45):**
- Mitarbeiter wählen Thema und Leserkreis und sehen die Namen der Lesenden vorher: Leitung der Filiale (mit Gesellschafts-Admin), nur Gesellschafts-Admins, oder nur der Betreiber. Geht es um die Leitung, steht die Filiale nicht zur Auswahl. Leitungen melden nach oben, Gesellschafts-Admins nur an den Betreiber.
- Der Leserkreis wird beim Senden mit Namen festgeschrieben (`complaint_readers`). Neue Rollen lesen nichts Altes, wer seine Rolle verliert, liest nicht mehr, auch der Betreiber sieht nur, was an ihn geht. Ist niemand übrig, wird die Person gebeten, neu zu wählen; still weitergegeben wird nie.
- Setzt jemand anderes den Zugang der Person neu (Code), sind ihre älteren Beschwerden für dieses Konto ausgeblendet. Eine lesende Person gibt sie nach persönlicher Rückfrage frei, erst wenn der Code eingelöst ist. Setzt jemand anderes den Zugang einer **lesenden** Person neu, fällt sie aus dem Kreis, bis die Person sie neu wählt. Wählbar sind nur Konten mit eingelöstem Code. So öffnet „Passwort zurücksetzen“ keine bestehende Beschwerde, auch dem Betreiber nicht.
- Grenzen: Ist der Zugang der Person neu gesetzt und zugleich niemand mehr im Kreis, kann niemand freigeben; die Person schreibt dann eine neue Beschwerde. Wer das Passwort eines Kontos kennt, kann mitlesen.
- Hinweise gehen nur an die Lesenden und nennen keinen Inhalt. Adressen enthalten eine zufällige Kennung, das Protokoll in der App zeigt Beschwerden nicht. Nachrichten sind unveränderlich.
- **Nicht anonym** und nicht verschlüsselt: Wer den Server verwaltet, kann die Datenbank lesen. Das steht auch in der App.
- **Fachlich offen:** Aufbewahrungsfrist (nach der Kontolöschung bleiben die Texte ohne Kontonamen), Datenschutz-Hinweis, ob das Hinweisgeberschutzgesetz eine eigene Meldestelle verlangt.
- Tests: `test/complaints.test.js`, `e2e/beschwerde.mjs`.

**Korrekturen zu A5 aus der unabhängigen Prüfung von `d0851307` (02.01.2027, drei P2 und ein P3, keine neue Migration):**
- Absenden und Weitergeben sind an die angezeigten Personen **und** ihren Zugangsstand gebunden. Wurde inzwischen ein Zugang neu gesetzt, geht nichts hinaus und die Person wählt neu (der Text bleibt stehen). Nach einem Neustart des Servers ist ebenfalls neu zu wählen.
- „Gesendet“ nach doppeltem Absenden gibt es nur, wenn die erste Beschwerde bei genau denselben Menschen mit demselben Zugangsstand liegt, nicht abgeschlossen und nie weitergegeben wurde. Sonst entsteht eine neue Beschwerde mit neuem Hinweis.
- Hinweise auf Beschwerden sieht nur, wer die Beschwerde in diesem Moment lesen darf; nach Rollenentzug ist auch ein alter Hinweis weg.
- Konten mit Startpasswort sind erst nach der Wahl eines eigenen Passworts als Lesende wählbar; Freischalten wartet ebenso darauf.

**Korrekturen zu A4 aus der GitHub-Prüfung (02.01.2027, 15 Hinweise, in Migration 44 eingearbeitet, da noch nirgends im Einsatz):**
- Rechnung: netto erst am Ende runden; gestempelte Pausen zählen nur innerhalb der geänderten Zeit; nicht vorhandene Uhrzeiten der Zeitumstellung werden abgelehnt; Ruhezeit-Hinweis schaut weiter zurück.
- Verlauf: zeigt altes Datum und alten Stand; der Name der ändernden Leitung bleibt auch nach ihrer Kontolöschung; gerade geänderte alte Zeiten sieht die Person.
- Nachtragen auch für gesperrte und ausgetretene Personen. Arbeitet die Person inzwischen woanders, darf das nur der Admin der Gesellschaft oder der Betreiber. Anmeldung wird vor jeder Schreibarbeit geprüft.
- Bekannt (P3): Hat eine ausgetretene Person in einer anderen Gesellschaft gearbeitet, kann die Meldung „schon eingetragen“ das in Randfällen verraten.
- Dienstplan: Übernimmt die Kasse, werden kommende eigene Schichten wieder Entwurf; Veröffentlichen prüft Doppelplanung neu; beendete Schichten sind nicht planbar; abgelaufene Entwürfe halten nichts auf.
- Schicht entfernt oder geändert, Urlaub heute: automatisch verteilte Aufgaben der Person werden gelöst.

**Korrekturen zu A4 aus der unabhängigen Prüfung von `638996c7` (02.01.2027, drei P2, keine neue Migration):**
- Aufgabenverteilung: Es gilt immer genau ein Plan, der der Kasse oder der eigene. Wechselt er (Kasse verbunden, getrennt oder anders zugeordnet), verlieren nicht mehr Eingeplante ihre automatisch verteilten offenen Aufgaben; von Hand Zugewiesenes bleibt.
- Doppelte Stunde im Herbst: Das Formular fragt „erste Stunde (Sommerzeit)“ oder „zweite Stunde (Winterzeit)“, der Server lehnt ohne Auswahl ab. Gilt für Nachtragen, Ändern und Dienstplan; beim Kopieren der Vorwoche wird die Schicht genannt und ausgelassen.
- Nachtragen für Ausgetretene, die nie gestempelt haben: Als Nachweis zählen eine begonnene veröffentlichte Schicht oder das Protokoll (Konto angelegt, Rolle vergeben oder entzogen, Abgleich mit der Kasse). Nach einem Wechsel der Gesellschaft zählt nur das Protokoll danach. Grenze: Wer vor dieser Korrektur ohne jede dieser Spuren ausgetreten ist, bleibt ausgeschlossen.
- Offen zur Entscheidung (P3): Die Meldung „schon eingetragen“ kann in Randfällen verraten, dass die Person zur selben Zeit woanders gearbeitet hat (ohne Ort und Inhalt).

**Paket A4 Zeiterfassung und Dienstplan ohne Kasse (01.01.2027, Migration 44):**
- Gilt nur für Filialen, die nicht mit der Kasse verbunden sind. Mit Kasse führt die Kasse beides; hier wird dann nichts gestempelt, nachgetragen oder geplant.
- Mein Bereich: Arbeit und Pause beginnen und beenden, immer mit Serverzeit. Nach 16 Stunden ohne Ende gilt die Zeit als ungeklärt, die Leitung trägt nach.
- Leitung → Arbeitszeiten: Monat je Person, nachtragen, ändern, ungültig markieren (immer mit Grund, alter Stand bleibt sichtbar, nichts wird gelöscht), Ausgabe als CSV. Nie die eigene Zeit; die einer Leitung nur der Gesellschafts-Admin oder der Betreiber.
- Leitung → Dienstplan: Woche planen, Vorwoche als Entwurf übernehmen, veröffentlichen. Urlaub und Doppelplanung sind gesperrt. Nur Veröffentlichtes sehen Mitarbeiter und Aufgabenverteilung.
- Hinweise zu Pausen, 10 Stunden und 11 Stunden Ruhe sind eine Hilfe, keine Rechtsprüfung.
- Nach der Kontolöschung bleibt der Name nur bei den Arbeitszeiten (`time_holders`). Ebenso bleibt der Name der ändernden Leitung im Verlauf. **Fachlich offen:** wie lange Arbeitszeiten und Namen aufbewahrt werden; automatisch gelöscht wird davon nichts.
- Nicht enthalten: Lohnarten, Zuschläge, Monatsabschluss, Stempeln ohne Internet, Schutz vor Stempeln außerhalb der Filiale, Übergabe ans Digital Office oder an DATEV.
- Tests: `test/work-time.test.js`, `e2e/arbeitszeit.mjs`.

**Paket A1 „Mein Bereich“ (01.01.2027, Migration 43):**
- Eigene Seite für jede Person: Dienstplan der nächsten 14 Tage (Lesekopie aus der Kasse), eigene offene Aufgaben (gleiche Sperre wie unter „Aufgaben“), Urlaub beantragen und zurückziehen.
- Leitung → Urlaub: genehmigen, ablehnen (Grund Pflicht), Genehmigung zurücknehmen. Nie über den eigenen Urlaub; über den einer Leitung (egal in welcher Filiale) entscheidet nur der Gesellschafts-Admin oder der Betreiber. Arbeitet jemand in mehreren Filialen, sehen alle die Tage, die Texte nur die zuständige Leitung. Ein laufender Urlaub wird gekürzt statt gelöscht.
- Genehmigter Urlaub nimmt die Person aus der Aufgabenverteilung, außer sie ist ausdrücklich als anwesend eingetragen. Der Dienstplan in der Kasse ändert sich nicht.
- Kein Urlaubskonto und keine Krankmeldung. Ohne Kasse kommt der Dienstplan aus Paket A4. Übergabe der Anträge ans Digital Office: noch nicht gebaut.
- Kontolöschung nach 90 Tagen entfernt die Texte; Zeitraum und Entscheidung bleiben ohne Namen. Aufbewahrung fachlich zu bestätigen.
- Tests: `test/my-area.test.js`, `e2e/mein-bereich.mjs`.

**Korrekturen aus der internen unabhängigen Prüfung (01.01.2027, keine Migration):**
- Filiale einer POS-Filiale zuordnen: Ändern sich während des Abrufs bei der Kasse Gesellschaft, Schlüssel, Adresse oder Zuordnung, wird nichts gespeichert (`pos_changed`).
- Datei-Ordner: Eine neue, leere Datenbank überschreibt nie die Kennung einer laufenden Installation.
- Digital Office: Fehlertexte zeigen nie Schlüssel oder Adresse. Registrierung „erneut senden“ verschickt ohne Rolle keinen Code.
- Bekannt, nicht geändert: Eine als Entwurf gespeicherte Spätschicht-Inventur lässt sich nach Mitternacht nicht mehr abgeben.

**Korrekturen aus der ChatGPT-Prüfung Runde 5 (01.01.2027, Migration 42):**
- Altbestand mit Lücken im Protokoll: Jede Spur einer anderen Gesellschaft entwertet einmalig Passwort, Anmeldungen und offene Codes (Entfernung als Gesellschafts-Admin, eigene Handlungen dort, frühere Kassen-Verknüpfung, Code oder Zurücksetzen durch eine Leitung, die heute woanders ist). Dasselbe gilt für Konten, deren Anlage nicht belegt ist oder die ohne Rolle angelegt wurden. Der Betreiber erzeugt dann einen neuen Code.
- Gesellschafts-Admin: Recht und Protokolleintrag werden nur noch zusammen gespeichert.
- Filialauswahl beim Vergeben von Rollen und Zugängen: immer mit Gesellschaft und Kürzel, nichts ist vorausgewählt; vor dem Vergeben einer Rolle nennt eine Rückfrage Person, Rolle, Filiale und Gesellschaft. Test: `e2e/benutzer.mjs`.

**Korrekturen aus der ChatGPT-Prüfung Runde 4 (01.01.2027, Migration 41):**
- Altbestand: Konten, die vor dem Update eine Gesellschaft verlassen oder gewechselt haben, verlieren einmalig Passwort, Anmeldungen und offene Codes. Erkannt wird das am fehlenden Gesellschaftsbezug oder am Protokoll. Der Betreiber vergibt unter Benutzer & Filialen eine Rolle und erzeugt einen neuen Code. Wer in einer Filiale war, die selbst die Gesellschaft gewechselt hat, braucht ebenfalls einmal einen neuen Code. Andere Konten behalten ihren Zugang.
- Tagesinventur: Der Tag ist bei Entwurf und Abgabe Pflicht. Seiten aus einer älteren Fassung müssen neu geladen werden.

**Korrekturen aus der ChatGPT-Prüfung Runde 3 (01.01.2027, Migration 40):**
- Kommt ein Konto in eine andere Gesellschaft, auf welchem Weg auch immer, verfallen offene Einladungs-/Reset-Codes, Anmeldungen und das Passwort; ohne Rolle lässt sich kein Code einlösen. Das gilt auch beim Wechsel einer ganzen Filiale. Neue Codes erzeugt der Betreiber unter Benutzer & Filialen („Neuer Code“).
- Den Datei-Ordner kennzeichnet die App nur noch bei einer neuen Installation selbst. Gibt es schon Dateien, bestätigt ihn der Betreiber einmal (Benutzer & Filialen → Datenschutz); bis dahin wird nichts gelöscht.
- Digital Office: Auch Vorlagen, Vertragsliste, PDF und Zurückziehen nur bei nachgewiesener Zuordnung der Gesellschaft.
- Zählungen tragen den Zuordnungsstand zur Kasse: Nach jeder Umstellung (Filiale, Adresse, Schlüssel), auch nach dem Zurückkoppeln, wird neu gezählt. Eine Seite vom Vortag wird abgelehnt.
- Bekannte Grenze: Wird unter derselben Adresse mit demselben Schlüssel eine andere oder zurückgespielte Kasse betrieben, erkennt die Academy das nicht. Dafür müsste die Kasse eine feste Kennung liefern.

**Korrekturen aus der ChatGPT-Prüfung Runde 2 (31.12.2026):** Dateien werden nur im Ordner mit gültiger Kennung gelöscht (Prüfung vor jeder Datei).
Wechselt die POS-Filiale oder die POS-Adresse, werden wartende Zählvorschläge gestoppt (`store_changed`; war einer schon unterwegs: `store_changed_unknown`,
bleibt sichtbar), die Leitung wird informiert und zählt neu; die Zuordnung wird zusätzlich vor jedem Versand geprüft. Die Bestandsversion ist je Kassenartikel Pflicht
(`stock_version_missing`, auch im Entwurf). Jede Zählung nennt außerdem die Marke der POS-Filiale (`pos_mark`): Eine vor der Umkopplung geöffnete Seite wird
abgelehnt (`pos_store_changed`), auch wenn Artikelnummer und Bestandsversion zufällig gleich sind. Keine Migration.

**Fachlich offen (blockiert den echten Betrieb, nicht die Programmierung):** HACCP-Grenzwerte, Verbrauchsfristen, rechtliche
Arbeitssperren, Datenschutz-Prüfung mit Hinweis an die Mitarbeiter, echte Medien und Herstellerunterlagen.
**Nicht getestet:** echte Handys mit Kamera, POS-Testserver im Netz (dort Zugangsschutz vor der App), echte KI.

**Sicherheitsnachweise (laufen bei jedem Testlauf in der CI):** `test/auth-sicherheit.test.js` (Passwörter, Sitzungen, Anmeldebremse, Rechte des
Gesellschafts-Admins in `server/auth.js`), `test/trennung.test.js`, `test/trennung-gezielt.test.js`, `test/geheimnisse.test.js` (Suche nach Geheimnissen im Quelltext), `e2e/einschleusen.mjs` (fremde Texte auf jeder Seite nur als Text), `scripts/sicherheit.sh` (Scanner Semgrep, eigener CI-Schritt).
**Zusätzlich vom Betreiber festzulegen:** Aufbewahrungsfrist für Nachweise gelöschter Konten.
