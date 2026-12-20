# ForHuman: Pflichtfotokontrolle und Schädlingsmonitoring (Issue #20)

## Bedienung und Aktivierung

Separater Draft auf Basis von PR #45 (abhängig von #43–45), keine Bereitstellung.
Voreinstellung **aus**, damit unbestätigte Kontrollpunkte nicht in einem laufenden
Betrieb Aufgaben blockieren. Admin: Leitung → Fotokontrolle → Filiale auswählen,
2–4 Blickwinkel je Phase festlegen (Vorschlag 4, insgesamt 8 Vorher/Nachher-Fotos).
Aktivierung bewusst pro Filiale. Bestehende Reinigungsaufgaben werden verwendet;
tägliche Schädlingssichtkontrolle und Personalraum werden einmalig ergänzt.
Die Einstellungen müssen vor Aktivierung auf sichere Erreichbarkeit, tatsächlichen
Geräte-/Raumbestand und Datenschutz geprüft werden.

- Mitarbeiter öffnet die Aufgabe und fotografiert jeden vorgegebenen Blickwinkel,
  zuerst alle Vorher-, danach alle Nachher-Fotos. Spülbecken, Abfluss/Sieb,
  Innenecken, Fugen, Armatur, Unterseite; Böden, Geräte, Kühlraum, WC, Müll,
  Abzugshaube sowie Arbeitsflächen. Keine gefährlichen Demontagearbeiten.
- Kontrollstationen haben zwei Pflichtbilder (Station/Nummer und sichtbare Spuren).
  Tägliche Schädlingsaufgabe enthält sieben separate Übersichts-Blickwinkel.
  Bestehende wöchentliche und monatliche Aufgaben werden berücksichtigt.
  Normale Schädlingskontrolle verlangt freigegebene Fotobelege; akute
  Verdachtsmeldungen bleiben über bestehenden Meldeweg sofort möglich.
- DE/AR (auch EN, TR-Fallback für neue dynamische Texte); fachliche und
  sprachliche Abnahme erforderlich.
- Kamera-only im regulären Browser, Metadaten entfernen, serverseitig dekodierter
  pixelbasierter SHA-256, serverseitiger Zeitstempel, Filiale/Person/Aufgabe/Runde.
  Exakte Wiederverwendung innerhalb der Filiale wird während der Aufbewahrung
  abgelehnt. Kein Beweis der Echtheit oder Aufnahmezeit; veränderte, abfotografierte
  oder manipulierte Bilder sind damit nicht zuverlässig erkennbar.
- Lokale technische Qualitätsheuristik (Größe, Helligkeit, Kontrast, Detail).
  Keine Aussage über Hygiene oder tatsächliche Schädlinge ohne Sichtprüfung.
- Zweite berechtigte Person der Filialleitung prüft alle Fotos, bestätigt
  Datenschutz, gibt frei oder verlangt eine frische Runde. Eigene Freigabe
  gesperrt. Nach Freigabe schließt der Mitarbeiter seine bestehende Aufgabe
  inkl. Pflichtcheckliste ab. Neue Zuweisung/Nachreinigung erzwingt neue Bilder.
  Offene strikte Fotoaufgaben blockieren Schichtfreigabe. Alte Aufgabenberichte
  bleiben unverändert. Normale Sichtkontrolle ist keine Schädlingsfreiheits-
  bescheinigung, professionelle Überwachung bleibt erforderlich.
- Fotos sind nur für Uploader und berechtigte Filialleitung abrufbar, keine
  HTTP-Zwischenspeicherung; vorhandene Medien-Aufbewahrungsfrist greift,
  gelöschte Bilder/Digests sind für neue Freigaben nicht gültig. Vor
  Produktivfreigabe Aufbewahrung, Backup-Löschung und Betriebsdatenschutz prüfen.
  Keine Personen/privaten Dinge/Unterlagen fotografieren. Die App kann das
  nicht sicher erkennen oder erzwingen. Es gibt keine Gesichtserkennung.

## Optionale lokale Vision-KI

Kein Anbieter eingerichtet, keine externe API, keine erfundenen Prüfresultate.
Die Schnittstelle verwendet die Ollama-API (https://docs.ollama.com/api/generate)
direkt und ausschließlich auf 127.0.0.1:11434 ohne Weiterleitungen/HTTP-Proxy.
Nur explizit durch Betreiber freigeschaltetes lokales Vision-Modell:
`PHOTO_LOCAL_AI_MODEL=<installierter-lokaler-modellname>`,
`PHOTO_LOCAL_AI_OFFLINE_CONFIRMED=1`. Ollama muss ohne Cloud-Funktionen und
mit gesperrtem ausgehendem Netzwerk betrieben werden. Die App kann die
Netzwerkpolitik eines separat betriebenen Daemons nicht garantieren. Keine
echten Mitarbeiterfotos in einer Demo. In Demo immer deaktiviert.

Leitung prüft vorher Datenschutz und kann pro Bild Analyse auslösen.
Nur begrenzte Ergebnis-Enums (sichtbarer Verdacht auf Schmutz/Schädlinge,
unklar, keine sichtbare Auffälligkeit, Privatsphärenhinweis). Bei möglichem
Mangel oder unklarem Resultat menschliche Entscheidung mit Begründung,
kein autonomer Abschluss. Bei fehlendem Modell/Timeout kein KI-Ergebnis.
KI muss mit tatsächlichen freigegebenen ForHuman-Testfotos evaluiert werden;
keine mikrobielle Sicherheit, Schadorganismenfreiheit oder fachliche
Freigabe aus Fotos ableiten.

## Test und offene Punkte

API/Unit: siehe `test/photo-controls.test.js`, einschließlich Mock-Vision-
Ergebnis (kein tatsächlich trainiertes/ausgeführtes Modell). Die mobile E2E
nutzt eine fiktive Browserkamera. Reale iOS/Android-Kamera, Gerätegruppen
und QR-Aufkleber pro physischer Station müssen noch abgenommen bzw. ergänzt
werden. Kein Produktiv-Rollout ohne Betreiberfreigabe.
