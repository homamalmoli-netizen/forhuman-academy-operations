# Medien- und Unterlagen-Inventar (Akademie)

Stand 07.12. · Auftrag Issue #20 „Schulungsinhalte zuerst“.

## Was im Repository vorhanden ist
| Art | Bestand | Bewertung |
|---|---|---|
| Original-Fotos von Arbeitsschritten | **keine** | nur `public/logo.svg`; `docs/screenshots/` sind App-Screenshots aus den Tests, keine Schulungsfotos |
| Videos | **keine** | – |
| Herstellerhandbücher | **keine** | Henny Penny, Frymaster, GGM, HCW-5, DHC-22S, Abzugshaube fehlen |
| Anleitungen (Text, DE/AR) | 17 Handbuch-Entwürfe `hb-*`, 12 Bereichs-Anleitungen `bereich-*`, Grund-SOPs | ohne Grenzwerte und Herstellerangaben; Freigabe durch Betreiber offen |
| Akademie-Fragen | 809 in 21 Bereichen | Arabisch/Englisch ungeprüft |

## Was die App jetzt damit macht
- **Medienverwaltung** (`#/manage/media`, nur Betreiber): Foto oder Video (MP4/WEBM, bis 80 MB) hochladen mit Titel und Quelle, Vorschau, Anzeige „verwendet in Anleitung/Version/Schritt“, Freigabe nur mit Titel + Quelle + Bestätigung „keine Personen“, Ablehnung mit Grund, Vorgänger (Versionsstand).
- Eine Anleitung lässt sich **erst freigeben, wenn alle ihre Fotos/Videos freigegeben sind**.
- **Pflichtschritte**: Hat eine Aufgabe eine freigegebene Anleitung (direkt oder über das Gerät), werden deren Schritte bei der Aufgabe einzeln abgehakt. Der Server lehnt den Abschluss ab, solange ein Schritt fehlt, und speichert Anleitung, Version und Zeitpunkt.
- **Gerätegenau**: Fritteusen haben einen Typ (Druckfritteuse = Henny Penny / offene Fritteuse = Frymaster, GGM). Eine Anleitung gilt nur für den eingestellten Typ/Hersteller; eine Anleitung für offene Fritteusen erscheint nie bei der Druckfritteuse. Ohne freigegebene Geräte-Anleitung: roter Hinweis „nur nach Einweisung durch die Leitung“ und Eintrag in „Fehlende Unterlagen“.
- **Fehlende Unterlagen** (`#/manage/missing`): automatisch erzeugte Liste je Gerät, Anleitung, Foto, Video, Übersetzung – sicherheitskritische zuerst.

## Beim Betreiber anzufordern (Kurzliste)
1. Henny-Penny-Handbuch (Druckfritteuse) inkl. Ölwechsel/Filterung – **sicherheitskritisch, zuerst**
2. Frymaster- und GGM-Handbücher (offene Fritteusen), Typenschild-Fotos aller Fritteusen
3. Abzugshaube/Fettfilter: Herstelleranleitung, Reinigungsfirma
4. Original-Fotos je Schritt (ohne Personen) für Reinigung, Marinieren/Panieren, Pommes, Ölwechsel, Fahrzeugreinigung, Managerkontrollen
5. Vorhandene Videos (z. B. Einweisungen), mit Quelle
6. Fachliche Freigabe der Anleitungen, Prüfung der arabischen Texte

Die vollständige, aktuelle Liste zeigt die App unter „Fehlende Unterlagen“.
