# Demo auf dem eigenen Server (isoliert, nur erfundene Daten)

Ein Befehl installiert oder aktualisiert die Demo. Sie läuft getrennt von allem anderen:

- eigener, markierter Ordner `/opt/forhuman-academy-demo` (Marker `.forhuman-demo`, Quelle nur GitHub `main`)
- das Skript verändert nichts außerhalb dieses Ordners: fremde Ordner, Symlinks, fremde Quellen oder Ordner anderer Dienste lehnt es ab, bevor es irgendetwas tut
- jeder Stand kommt in einen eigenen Release-Ordner, wird dort getestet und erst danach umgeschaltet; schlägt der Schnelltest fehl, schaltet es automatisch auf den vorigen Stand zurück
- eigener Dienst `forhuman-academy-demo`, eigener Systembenutzer `fhdemo`, Port 3001 – standardmäßig **nur intern** (127.0.0.1)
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

1. prüft den Zielordner (nur eigener markierter Demo-Ordner) – vorher wird nichts verändert,
2. prüft Node.js (mindestens 22.13), git, curl und tar,
3. zeigt vorhandene ForHuman-Dienste an (nur zur Info),
4. holt den aktuellen Stand von GitHub `main` und packt ihn in `releases/<commit>` aus,
5. führt dort alle automatischen Tests aus (`--tests`) – bei Fehler bleibt die laufende Demo unverändert,
6. schaltet um und startet den Demo-Dienst neu,
7. testet Anmeldung, Aufgaben, Akademie DE/AR, Abschlussprüfung, Nachbestellliste, Lagerbestand, Material und Medien – bei Fehler automatisch zurück auf den vorigen Stand.

Nur prüfen, ohne etwas zu ändern: `bash demo-update.sh --check-path`

Später aktualisieren: dieselben zwei Zeilen noch einmal.

## 3. Öffnen

Die Demo läuft zunächst nur intern. Drei Wege:

- **Empfohlen (Handy + Computer):** eigene Adresse mit https und Passwort – Schritt 4.
- **Schnell nur am Computer:** `ssh -L 3001:127.0.0.1:3001 BENUTZER@SERVER-ADRESSE`, dann im Browser `http://localhost:3001`.
- **Ausdrücklich öffentlich ohne Passwort** (nur erfundene Daten): `sudo bash demo-update.sh --public`, Port 3001 freigeben (`sudo ufw allow 3001/tcp`). Das Skript zeigt dann die Adresse.

In der Demo eine Rolle antippen (Betreiber, Leitung, Trainer, Mitarbeiter, Fahrer).

## 4. Eigene Adresse mit https und Passwort (empfohlen)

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

Passwort davor (empfohlen):

```
sudo apt install -y apache2-utils
sudo htpasswd -c /etc/nginx/.forhuman-demo betreiber
```

und im `location /`-Block ergänzen:

```nginx
auth_basic "ForHuman Demo";
auth_basic_user_file /etc/nginx/.forhuman-demo;
```

`sudo nginx -t && sudo systemctl reload nginx`. Passwort nur persönlich weitergeben, nie in GitHub oder einen Chat.

## Hilfe

```
systemctl status forhuman-academy-demo
journalctl -u forhuman-academy-demo -n 50 --no-pager
```

Die Ausgabe (ohne Passwörter) an Claude oder ChatGPT schicken.
