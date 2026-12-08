# Demo auf dem eigenen Server (isoliert, nur erfundene Daten)

Ein Befehl installiert oder aktualisiert die Demo. Sie läuft getrennt von allem anderen:

- eigener Ordner `/opt/forhuman-academy-demo` mit genau dem Stand von GitHub `main`
- eigener Dienst `forhuman-academy-demo`, eigener Systembenutzer `fhdemo`, Port 3001
- `DEMO_MODE=1`: Datenbank nur im Arbeitsspeicher, nur erfundene Daten, Neustart setzt alles zurück
- **keine** Produktionsdatenbank, **kein** anderer Dienst, **kein** Kassensystem (POS) wird angefasst

## 1. Auf dem Server anmelden

Am Computer ein Terminal öffnen (Windows: „PowerShell“, Mac: „Terminal“):

```
ssh BENUTZER@SERVER-ADRESSE
```

Benutzer und Adresse stehen im Kundenmenü des Hosters (z. B. STRATO → Server → Zugangsdaten). Das Passwort nie in GitHub oder in einen Chat schreiben.

## 2. Demo installieren oder aktualisieren

```
curl -fsSL https://raw.githubusercontent.com/homamalmoli-netizen/forhuman-academy-operations/main/scripts/demo-update.sh -o demo-update.sh
sudo bash demo-update.sh --tests
```

Das Skript

1. prüft Node.js (mindestens 22.13), git und curl,
2. zeigt vorhandene ForHuman-Dienste an (nur zur Info),
3. holt den aktuellen Stand von GitHub `main`,
4. führt alle automatischen Tests aus (`--tests`, eigene Test-Datenbanken),
5. richtet den Demo-Dienst ein und startet ihn neu,
6. testet Anmeldung, Aufgaben, Akademie DE/AR, Abschlussprüfung, Nachbestellliste, Lagerbestand, Material und Medien,
7. zeigt am Ende die **Demo-Adresse** (z. B. `http://203.0.113.10:3001`).

Später aktualisieren: dieselben zwei Zeilen noch einmal.

## 3. Öffnen

Adresse auf dem Handy und am Computer öffnen, eine Rolle antippen (Betreiber, Leitung, Trainer, Mitarbeiter, Fahrer). Kein Passwort – es gibt nur erfundene Daten.

Öffnet die Adresse nicht: Port 3001 freigeben (`sudo ufw allow 3001/tcp` und ggf. in der Firewall des Hosters).

## 4. Optional: eigene Adresse mit https

DNS: Eintrag `demo` → IP des Servers. Dann z. B. mit nginx:

```nginx
server {
  server_name demo.forhumanfriedchicken.org;
  location / { proxy_pass http://127.0.0.1:3001; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; }
  listen 80;
}
```

```
sudo certbot --nginx -d demo.forhumanfriedchicken.org
```

Soll die Demo nicht für alle sichtbar sein: in nginx zusätzlich `auth_basic` setzen (Passwort nur persönlich weitergeben).

## Hilfe

```
systemctl status forhuman-academy-demo
journalctl -u forhuman-academy-demo -n 50 --no-pager
```

Die Ausgabe (ohne Passwörter) an Claude oder ChatGPT schicken.
