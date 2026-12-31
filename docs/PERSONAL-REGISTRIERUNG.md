# Personal: Selbstregistrierung und Freigabe

Gilt für Gesellschaften ohne verbundene Kasse. Ist die Kasse verbunden, wird die Registrierung zu „Konto beantragen“:
Der Betreiber ordnet den Antrag einer Person im POS zu, Name, Rolle und Filialen kommen von dort (`docs/POS-ANBINDUNG.md`).
Im POS selbst entsteht dadurch nichts.
Dieses Repository betreibt eine Organisation je Datenbank, mit getrennten Filialrollen.
Die Mitarbeiternummer ist der eindeutige Benutzername der Organisation (3–40 Zeichen,
a-z, Ziffern, Punkt, Unterstrich, Bindestrich; führende Nullen bleiben erhalten).
Eine Mehrmandanten-Datenbank ist hier nicht implementiert.

## Ablauf

1. Auf der Startseite „Personal – selbst registrieren“ öffnen, Namen und E-Mail angeben.
   Die Anfrage landet separat in der Datenbank, ohne Benutzerkonto, Rollen oder Session.
2. E-Mail-Link anklicken und auf der Academy-Seite ausdrücklich bestätigen. Token nur
   als SHA-256-Hash gespeichert, 24 Stunden gültig; Link im URL-Fragment, nicht in Serverlogs.
3. Betreiber sieht den Hinweis auf neue Anträge und unter Leitung → Mitarbeiter & Zugänge
   die Registrierungen. Filialleitungen und Mitarbeiter haben keinen Zugriff darauf.
4. Betreiber prüft die Identität und weist eine eindeutige Mitarbeiternummer, aktive Filiale
   und Rolle zu. Nur bestätigte E-Mails können freigegeben werden. Doppelte und parallele
   Freigaben werden transaktional verhindert.
5. Die freigegebene Person erhält ihre Nummer und den einmaligen Einladungslink
   (7 Tage gültig), legt selbst ein Passwort fest und erhält erst dann eine Sitzung.
   Kein Klartextpasswort per Mail oder in der Datenbank.
6. Bei Versandfehler zeigt die Verwaltung den Fehler; ein erneuter Versand erzeugt einen
   neuen Link und entwertet den alten. Zustellung im Posteingang ist durch die Annahme
   durch die lokale Mail-Queue allein nicht nachgewiesen.
7. Betreiber kann offene Anträge ablehnen. Unbestätigte Anträge nach 30 Tagen,
   abgelehnte nach 90 Tagen werden automatisch gelöscht; Protokoll enthält keine
   E-Mail-Adresse, Namen oder Tokens. Bestätigte offene Anträge und freigegebene
   Zuordnungen sind durch den Betreiber im Rahmen des betrieblichen Löschkonzepts zu prüfen.

## Konfiguration und Grenzen

Ohne konfigurierte Mail-Infrastruktur bleibt die öffentliche Registrierung bewusst
deaktiviert; bestehende persönliche Zugänge funktionieren weiter. Demo versendet
grundsätzlich keine echten E-Mails. Vor Produktivfreigabe:

- Lokalen, authentifizierten Mail-Relay (sendmail-kompatibles Programm) einrichten.
- `ACADEMY_MAIL_FROM` auf eine genehmigte Absenderadresse setzen.
- `ACADEMY_PUBLIC_URL` auf den tatsächlichen HTTPS-Ursprung setzen (keine Pfade,
  Parameter oder Fragmente); `ACADEMY_SENDMAIL` optional auf das lokale Programm
  (Standard /usr/sbin/sendmail). Keine Benutzereingaben als Mailprogramm-Argumente.
- `COOKIE_SECURE=1` am HTTPS-Produktionssystem aktivieren.
- SPF/DKIM/DMARC, Zustellbarkeit, Absender und Datenschutzinformation vom Betreiber prüfen.
- Der öffentliche Endpunkt begrenzt Anträge je IP auf 12/Stunde und
  Bestätigungsversuche auf 30/Stunde, die bestehende Code-Einlösung begrenzt
  Fehlversuche je IP. Hinter nginx `TRUST_LOCAL_PROXY=1` und `X-Real-IP` setzen
  (siehe DEPLOYMENT.md), sonst teilen sich alle Nutzer dessen IP; vor Pilotbetrieb mit den tatsächlichen Zugangswegen testen.
- Datensicherung und Migration 31 auf isoliertem Testsystem prüfen.
- Browser-/Mobilgeräte-Abnahme sowie echte Mail-Zustellung und Aktivierung mit
  einem genehmigten Testpostfach prüfen. Übersetzungen vor Freigabe prüfen.

Die automatisierten Tests verwenden ausschließlich erfundene Adressen und einen
injizierten Mail-Empfänger im Arbeitsspeicher. Sie prüfen keine externe Zustellbarkeit.
