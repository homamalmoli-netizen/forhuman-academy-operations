# Echtbetrieb (z. B. STRATO VPS unter forhumanfriedchicken.org)

## Hosting-Voraussetzung

Die App ist ein dauerhaft laufender Node.js-Server. **Klassisches STRATO-Webhosting reicht nicht** (für PHP ausgelegt, kein Root-Zugang).
Nötig ist ein **STRATO VPS / V-Server mit Linux** (Ubuntu oder Debian). Die Domain bei STRATO wird per DNS (A-Record) auf den Server gezeigt.

- Node.js ab 22.13, empfohlen aktuelle LTS
- Keine weiteren Pakete nötig (`npm install` entfällt)
- Speicher: Datenbank (SQLite-Datei) + Fotos; Fotos werden auf ca. 1600 px verkleinert

## Einrichtung (einmalig, auf dem Server)

```bash
# 0. Node.js (aktuelle LTS, mind. 22.13) und einen eigenen Systembenutzer anlegen
#    Node z. B. über die offiziellen Pakete von nodejs.org bzw. NodeSource installieren, dann prüfen:
node --version
sudo useradd --system --create-home --shell /usr/sbin/nologin forhuman
# 1. Code holen
git clone https://github.com/homamalmoli-netizen/forhuman-academy-operations.git /opt/forhuman-academy
# 2. Daten außerhalb des Code-Ordners anlegen
sudo mkdir -p /var/lib/forhuman/uploads && sudo chown -R forhuman:forhuman /var/lib/forhuman && sudo chmod 700 /var/lib/forhuman
# 3. Ersten Betreiber anlegen – Passwort wird verdeckt abgefragt (min. 12 Zeichen), nie im Repository
cd /opt/forhuman-academy
sudo -u forhuman DATABASE_FILE=/var/lib/forhuman/app.db node --no-warnings scripts/create-admin.js betreiber "Name des Betreibers"
```

Danach anmelden, unter **Leitung → Benutzer & Filialen** die Filialen anlegen und unter **Leitung → Mitarbeiter & Zugänge** Konten erstellen. Jede Person bekommt einen Einladungscode und legt ihr Passwort selbst fest.
Es gibt keine Standardpasswörter und keinen Demo-Zugang im Echtbetrieb.

## Dienst starten (systemd)

`/etc/systemd/system/forhuman-academy.service`:

```ini
[Unit]
Description=ForHuman Academy & Operations
After=network.target

[Service]
User=forhuman
WorkingDirectory=/opt/forhuman-academy
Environment=DATABASE_FILE=/var/lib/forhuman/app.db
Environment=UPLOAD_DIR=/var/lib/forhuman/uploads
Environment=PORT=3000
Environment=HOST=127.0.0.1
Environment=COOKIE_SECURE=1
Environment=TRUSTED_QR_HOSTS=metro.de
# Optional: digitale Unterschrift über das Digital Office (ohne diese zwei Zeilen ist die Funktion aus)
# Environment=OFFICE_SIGN_URL=https://office.example.de
# Schlüssel NICHT hier eintragen, sondern in einer Datei nur für root: EnvironmentFile=/etc/forhuman/academy.env  (OFFICE_SIGN_KEY=sgn_…)
# Pflicht: zu welcher Gesellschaft der Schlüssel gehört. Ohne beide Zeilen oder bei Abweichung ist alles gesperrt (Vorlagen, Verträge, PDF, Senden, Zurückziehen).
# Environment=OFFICE_SIGN_TENANT_ID=…   (Digital Office → Verträge → Digitale Unterschrift → Einstellungen → „Kennung der Gesellschaft“; ab Office-PR #125)
# Environment=OFFICE_SIGN_COMPANY_ID=1  (Nummer derselben Gesellschaft in der Academy: sudo -u forhuman sqlite3 -readonly /var/lib/forhuman/app.db 'SELECT id, name FROM companies')
ExecStart=/usr/bin/node --no-warnings server/index.js
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now forhuman-academy
```

## HTTPS (Pflicht)

Reverse Proxy (nginx oder Caddy) vor Port 3000, Zertifikat über Let's Encrypt. Beispiel nginx:

```nginx
server {
  server_name forhumanfriedchicken.org;
  client_max_body_size 10m;
  location / { proxy_pass http://127.0.0.1:3000; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; }
  listen 443 ssl; # Zertifikat per certbot --nginx
}
```

`COOKIE_SECURE=1` setzt das Sitzungs-Cookie nur über HTTPS.

## Öffentliche Demo getrennt betreiben (optional)

Eigener Dienst, eigene Subdomain (z. B. `demo.forhumanfriedchicken.org`), eigener Port:

```ini
Environment=DEMO_MODE=1
Environment=PORT=3001
```

Die Demo ignoriert `DATABASE_FILE`/`UPLOAD_DIR`, nutzt nur Arbeitsspeicher und einen temporären Ordner und hat keinen Zugriff auf die echte Datenbank. Neustart setzt sie zurück.

## Backup

```bash
# täglich, konsistent trotz laufendem Betrieb
sqlite3 /var/lib/forhuman/app.db ".backup '/var/backups/forhuman/app-$(date +%F).db'"
rsync -a /var/lib/forhuman/uploads/ /var/backups/forhuman/uploads/
```

Wiederherstellung testen: Backup-Datei als `DATABASE_FILE` in einer Testinstanz starten.

**Datei-Ordner umziehen:** immer mit der versteckten Datei `.ordner-kennung` kopieren. Fehlt sie, gelten Dateien nie als gelöscht und die App zeigt
offene Löschungen an (Schutz, falls der Datenträger nicht eingehängt ist).

**Nach einer echten Wiederherstellung:** Eine ältere Sicherung bringt inzwischen gelöschte Daten zurück. Vorzeitig gelöschte Nachweise und
andere Löschanträge seit dem Tag der Sicherung bitte erneut ausführen (Liste außerhalb der App führen, nur Datum und Kontonummer).

## Aktualisieren

```bash
cd /opt/forhuman-academy && git pull && sudo systemctl restart forhuman-academy
```

Datenbank-Migrationen laufen beim Start automatisch (Tabelle `schema_version`).

## Datenschutz

- Fotos liegen privat in `UPLOAD_DIR`, nur angemeldete Personen derselben Filiale können sie öffnen.
- Aufbewahrungsfrist (Standard 365 Tage, 30–3650 einstellbar unter Leitung → Benutzer & Filialen → Datenschutz): danach wird die Datei gelöscht, der Nachweis-Eintrag bleibt.
- **Datei-Ordner einmalig bestätigen:** Gab es beim ersten Start dieses Stands schon Dateien, löscht die App nichts, bis der Betreiber den Ordner unter Leitung → Benutzer & Filialen → Datenschutz bestätigt. Dort stehen Pfad und Zahl der gefundenen Dateien. Steht dort „andere Installation“, obwohl es der richtige Ordner ist (z. B. nach dem Zurückspielen einer älteren Datenbank), am Server die Datei `.ordner-kennung` im Ordner umbenennen und neu bestätigen. Meldet das Protokoll beim Start „gehört schon zu einer anderen Datenbank“, zuerst `DATABASE_FILE` und `UPLOAD_DIR` prüfen: Meist ist einer der beiden Pfade falsch.
- Vor Echtbetrieb: Datenschutzhinweis für Mitarbeiter, Verzeichnis der Verarbeitungstätigkeiten und ggf. Betriebsvereinbarung klären (Fotos von Arbeitsergebnissen, keine Zeiterfassung).

## POS-Anbindung (optional)

- ForHuman Zentrale und KI (optional, ohne Einstellung aus): siehe `docs/ZENTRALE.md`
- `POS_KEY_SECRET` (mindestens 32 zufällige Zeichen) als Umgebungsvariable setzen, z. B. `openssl rand -base64 48`. Damit wird der POS-Schlüssel (`fha_…`) verschlüsselt gespeichert. Ohne die Variable lässt sich kein Schlüssel speichern; die Academy läuft dann ohne POS weiter.
- Das Geheimnis getrennt von der Datenbank sichern. Geht es verloren, muss im POS ein neuer Schlüssel erzeugt und in der Academy neu eingetragen werden.
- Einrichten: Leitung › Benutzer & Filialen › POS-Anbindung (nur Betreiber). Nur `https`-Adressen. In der Demo (`DEMO_MODE=1`) ist die Anbindung abgeschaltet.
- Datenarten (jede im POS einzeln einzuschalten): Mitarbeiterliste (Abgleich), Schichtplan (Soll, Lesekopie 7 Tage zurück bis 27 Tage voraus), Lagerbestand (Lesekopie ohne Preise), Zählung als Vorschlag (`POST /counts`, gebucht wird nur im POS), Schulungsstand ans POS (bestanden, Datum, Kurznamen der Bereiche). Knöpfe „Schichtplan holen“, „Lagerbestand holen“, „Schulungsstand ans POS melden“ beim Betreiber; bisher kein automatischer Lauf.
- Vertrag und gemeinsame Beispiele: `test/fixtures/pos-vertrag-academy-v1.json` (byte-gleich im POS-Repository; beide Seiten prüfen die SHA-256). Abweichende Antworten des POS werden nicht übernommen (`pos_response`), eine andere Fassung als `version: 1` auch nicht (`pos_version`).
- Nicht gespeichert werden Ist-Arbeitszeiten, Pausen, Personalnummer, Preise, Lieferanten – der Vertrag enthält sie nicht.
- Der Mitarbeiter-Abgleich läuft bisher nur auf Knopfdruck.
- **Gesellschaft einer Filiale vor der ersten Nutzung festlegen.** Sobald es Unterlagen zur Filiale oder zu ihren Mitarbeitern gibt, ist der Wechsel gesperrt (`branch_in_use`): Die Unterlagen gehören der bisherigen Gesellschaft. Übernimmt eine andere Gesellschaft den Standort, legt der Betreiber dort eine neue Filiale an. Automatisch angelegte, unbearbeitete Aufgaben und Meldungen zählen nicht. Ebenso bekommt ein Konto mit Unterlagen aus einer Gesellschaft in einer anderen keine Rolle (`account_other_company`); dort ein neues Konto anlegen.
- Bei eingeschalteter Anbindung werden Mitarbeiter dieser Gesellschaft nur noch im POS angelegt. Ausnahme: Notfallkonto durch den Betreiber (Leitung › Benutzer & Filialen, Häkchen „Notfallkonto“). Betreiberkonten weiter über `npm run create-admin`.
