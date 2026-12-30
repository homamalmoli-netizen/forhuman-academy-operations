# POS-Anbindung der Academy

Das POS führt bei Mitarbeitern, Schichtplan, Artikeln und Bestand. Die Academy ruft es ab (nie umgekehrt), speichert nur
Lesekopien und bucht dort nichts. Ohne Anbindung arbeitet die Academy allein weiter. Vertrag: gemeinsame Beispiele in
`test/fixtures/pos-vertrag-academy-v1.json` (byte-gleich im POS).

| Bereich | Verhalten |
|---|---|
| Verbindung | je Gesellschaft, nur der Betreiber; Schlüssel verschlüsselt (`POS_KEY_SECRET`) |
| Automatischer Abgleich | alle 15 Minuten, abschaltbar. Neue Personen werden nur gemeldet. Würden ungewöhnlich viele Konten gesperrt, hält er an |
| Mitarbeiter | nur im POS anlegen. In der Academy sind Neuanlagen dann gesperrt; die Selbstregistrierung ist ein Antrag, den der Betreiber einer Person im POS zuordnet. Name, Rolle und Filialen kommen aus dem POS |
| Sperren | fehlt eine Person im POS, wird ihr Konto gesperrt. Eine Massensperre von Hand gilt nur für genau die gesehene Liste |
| Schichtplan | „wer ist da“ in der Aufgabenverteilung: Öffnung = Beginn in den ersten zwei Stunden des Tages, Schließung = Ende in den letzten zwei Stunden, Betrieb = alle Eingeplanten. Eingetragene Abwesenheit geht vor |
| Tagesinventur | der Betreiber wählt je Gesellschaft Artikel des POS. Ohne Auswahl gilt die Liste der Academy. Die Abgabe geht als Zählvorschlag ans POS; gebucht wird nur dort. Hat sich der Bestand seit dem Öffnen geändert, lehnt das POS ab |
| Bestand | Anzeige aus dem POS; eigene Zählungen der Academy bleiben erhalten |
| Schulungsstand | bestanden, Datum, Bereiche. Automatisch bei Änderung, sonst einmal am Tag |

Keine Arbeitszeiten, Pausen, Lohn- oder Kontaktdaten. Fällt das POS aus, gelten die letzten Kopien (Schichten 8 Tage, Bestand
30 Tage); offene Zählungen werden später mit derselben Nummer gesendet.

## Kontolöschung

Gesperrte Konten werden 90 Tage nach der Sperre gelöscht: Name, Benutzername, Zugang, Rollen, Nachweise samt Dateien,
Führerschein-Angaben, Registrierung, POS-Kennung. HACCP- und Reinigungsnachweise bleiben und zeigen „Gelöschtes Konto“.
Betreiber und Gesellschafts-Admins werden nie automatisch gelöscht. Grenzen: Das unveränderliche Protokoll und bereits
erstellte Tagesberichte können ältere Namen enthalten; dafür ist eine Frist noch festzulegen (Datenschutz-Prüfung).
