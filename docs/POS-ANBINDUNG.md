# POS-Anbindung der Academy

Das POS führt bei Mitarbeitern, Schichtplan, Artikeln und Bestand. Die Academy ruft es ab (nie umgekehrt), speichert nur
Lesekopien und bucht dort nichts. Ohne Anbindung arbeitet die Academy allein weiter. Vertrag: gemeinsame Beispiele in
`test/fixtures/pos-vertrag-academy-v1.json` (byte-gleich im POS).

| Bereich | Verhalten |
|---|---|
| Verbindung | je Gesellschaft, nur der Betreiber; Schlüssel verschlüsselt (`POS_KEY_SECRET`) |
| Automatischer Abgleich | alle 15 Minuten, abschaltbar. Neue Personen werden nur gemeldet. Er sperrt höchstens 2 Konten und entzieht höchstens 2 Personen Rollen (oder je 10 %) in 24 Stunden und meldet jeden Fall. Sind es mehr Rollen, bleiben diese bis zum Abgleich von Hand. Sind es mehr Sperren, hält er ganz an und wartet auf den Betreiber. Unlesbare Angaben und doppelte Mitarbeiter-Kennungen brechen ab, nichts wird geändert. Neue Leitungsrechte, auch in einer weiteren Filiale, bestätigt der Betreiber von Hand |
| Mitarbeiter | nur im POS anlegen; Notfallkonten legt nur der Betreiber ausdrücklich an. Rollen ändert der Abgleich nur in Filialen, die einer POS-Filiale zugeordnet sind. In der Academy sind Neuanlagen dann gesperrt; die Selbstregistrierung ist ein Antrag, den der Betreiber einer Person im POS zuordnet. Name, Rolle und Filialen kommen aus dem POS |
| Sperren | fehlt eine Person im POS, wird ihr Konto gesperrt. Gibt der Betreiber sie frei, gilt das, bis sie wieder im POS steht. Eine Massensperre von Hand gilt nur für genau die gesehene Liste |
| Schichtplan | „wer ist da“ in der Aufgabenverteilung: Öffnung = Beginn in den ersten zwei Stunden des Tages, Schließung = Ende in den letzten zwei Stunden, Betrieb = alle Eingeplanten. Reine Nachtdienste (Beginn 22 bis 5 Uhr) zählen nicht für Öffnung und Schließung. Eingetragene Abwesenheit geht vor; Zuweisungen von Hand bleiben, auch wenn die Person nicht im Plan steht |
| Tagesinventur | der Betreiber wählt je Gesellschaft Artikel des POS. Ohne Auswahl gilt die Liste der Academy. Die Abgabe geht als Zählvorschlag ans POS; gebucht wird nur dort. Ob sich der Bestand seit dem Zählen geändert hat, prüft das POS erst beim Übernehmen; das Ergebnis steht dort, nicht in der Academy. Kommt ein Vorschlag nicht an, bekommt die Leitung eine Meldung. Sie kann die Zählung des Tages neu öffnen; der Bestand wird dabei neu geholt, die alte Zählung ist in der Kasse abzulehnen. Ändert sich der Bestand zwischen Entwurf und Abgabe, muss neu gezählt werden |
| Fleisch-Auswertung | läuft mit Kassenartikeln weiter, wenn der Betreiber ihnen bei der Auswahl den Fleischartikel der Academy zuordnet (g/kg und ml/l werden umgerechnet). Ohne Zuordnung fehlt der Artikel in der Auswertung |
| Bestand | Anzeige aus dem POS; eigene Zählungen der Academy bleiben erhalten |
| Schulungsstand | bestanden, Datum, Bereiche. Automatisch bei Änderung, sonst einmal am Tag |

Keine Arbeitszeiten, Pausen, Lohn- oder Kontaktdaten. Fällt das POS aus, gelten die letzten Kopien (Schichten 8 Tage, Bestand
30 Tage); offene Zählungen werden später mit derselben Nummer gesendet.

## Kontolöschung

Gesperrte Konten werden 90 Tage nach der Sperre gelöscht: Name, Benutzername, Zugang, Rollen, Registrierung, POS-Kennung, Meldungen
über die Person, ihr Name in Störungsverläufen, abgelehnte und nie gespeicherte Nachweise. HACCP- und Reinigungsnachweise bleiben und
zeigen „Gelöschtes Konto“. Heißt noch jemand so, steht in alten Texten neutral „[Name entfernt]“. Betreiber und Gesellschafts-Admins
werden nie automatisch gelöscht.

**Betriebliche Nachweise haben eine eigene Frist.** Belehrungen, Hygieneschulung, sonstige Nachweise und Führerscheinprüfung bleiben mit
dem Namen getrennt gespeichert, sichtbar nur für den Betreiber (Verwaltung → Benutzer & Filialen → Datenschutz). Die Frist (90 bis 7300 Tage ab
der Sperre) legt der Betreiber nach fachlicher Klärung fest. **Ohne Festlegung wird davon nichts gelöscht.** Vorzeitig löschen kann nur der Betreiber.

**Dateien:** Jede Löschung steht als Auftrag in der Datenbank, bis die Datei wirklich weg ist. Fehler werden protokolliert, stündlich
wiederholt und dem Betreiber angezeigt.

Grenzen: Das unveränderliche Protokoll und bereits erstellte Tagesberichte können ältere Namen enthalten; ein früherer Name kann in alten
Störungsverläufen stehen bleiben. Dafür ist eine Regel noch festzulegen (Datenschutz-Prüfung).
