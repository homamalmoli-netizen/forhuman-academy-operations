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
- Eine zweite Person (Schichtleitung oder Leitung) prüft alle Fotos, bestätigt
  Datenschutz, gibt frei oder verlangt eine frische Runde. Eigene Freigabe
  gesperrt. Nach Freigabe schließt der Mitarbeiter seine bestehende Aufgabe
  inkl. Pflichtcheckliste ab. Neue Zuweisung/Nachreinigung erzwingt neue Bilder.
  Offene strikte Fotoaufgaben blockieren Schichtfreigabe. Alte Aufgabenberichte
  bleiben unverändert. Normale Sichtkontrolle ist keine Schädlingsfreiheits-
  bescheinigung, professionelle Überwachung bleibt erforderlich.
- Fotos sind nur für Uploader, Schichtleitung und Leitung der Filiale abrufbar, keine
  HTTP-Zwischenspeicherung; vorhandene Medien-Aufbewahrungsfrist greift,
  gelöschte Bilder/Digests sind für neue Freigaben nicht gültig. Vor
  Produktivfreigabe Aufbewahrung, Backup-Löschung und Betriebsdatenschutz prüfen.
  Keine Personen/privaten Dinge/Unterlagen fotografieren. Die App kann das
  nicht sicher erkennen oder erzwingen. Es gibt keine Gesichtserkennung.

## KI-Vorprüfung (über die ForHuman Zentrale)

Der frühere Weg über ein lokales Modell ist entfernt. Eine KI-Vorprüfung geht nur noch über das
KI-Gateway der ForHuman Zentrale (`docs/ZENTRALE.md`). Ohne Einrichtung und Kopplung ist sie aus;
in der Demo immer.

- Die Schichtleitung (oder Leitung) bestätigt je Foto, dass keine Personen oder privaten Dinge zu sehen
  sind, und startet die Prüfung selbst. Nichts läuft automatisch.
- Übertragen werden das Foto ohne Metadaten, der Name des Blickwinkels, die Kennungen von Installation und
  Firma und die Benutzernummer der prüfenden Person (ohne Namen). Keine Filiale, keine Namen.
- Mögliche Ergebnisse: Schmutz, Schädlingsspuren, unklar, nichts Sichtbares, private Inhalte.
- Das Ergebnis ist nur ein Hinweis. Freigeben kann nur ein Mensch, nie die eigenen Fotos. Bei einem
  Verdacht der KI muss die Freigabe begründet werden. Meldet der Mitarbeiter selbst einen Verdacht, ist die Freigabe gesperrt.
- Je Foto höchstens zwei KI-Versuche; nach einem brauchbaren Ergebnis keiner mehr. Auch eine unbrauchbare oder
  verlorene Antwort kostet. Während die KI prüft, kann der Vorgang nicht freigegeben werden.
- Vor dem echten Einsatz: Datenschutz-Prüfung, Hinweis an die Mitarbeiter und Probe mit freigegebenen Testfotos.
  Aus Fotos folgt keine Aussage über Lebensmittelsicherheit oder Schädlingsfreiheit.

## Test und offene Punkte

API/Unit: siehe `test/photo-controls.test.js`, einschließlich Mock-Vision-
Ergebnis (kein tatsächlich trainiertes/ausgeführtes Modell). Die mobile E2E
nutzt eine fiktive Browserkamera. Reale iOS/Android-Kamera, Gerätegruppen
und QR-Aufkleber pro physischer Station müssen noch abgenommen bzw. ergänzt
werden. Kein Produktiv-Rollout ohne Betreiberfreigabe.
