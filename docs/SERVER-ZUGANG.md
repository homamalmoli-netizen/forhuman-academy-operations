# Server mit dem privaten GitHub-Projekt verbinden (Handy, Termius)

Das Projekt ist privat. Der Server braucht deshalb einen **eigenen Schlüssel**, mit dem er den Code **nur lesen** darf.
Dauer: etwa 10 Minuten, einmal je Server. Die App läuft dabei weiter.

**Wichtig**

- Kein Passwort und keinen Token in Termius, GitHub oder einen Chat schreiben.
- Nur die Zeile zeigen, die mit `ssh-ed25519` beginnt. Den geheimen Teil (`deploy_key` ohne `.pub`) nie anzeigen oder verschicken.
- Befehle immer ganz kopieren (Kasten antippen und halten → Kopieren) und in Termius einfügen (lange drücken → Paste), dann Enter.
- Steht am Ende etwas anderes als unter „Das musst du sehen“: anhalten, Bildschirmfoto machen, nachfragen.

## Schritt 1 – Mit dem Server verbinden

Termius öffnen → **Hosts** → deinen Server antippen.

**Das musst du sehen:** eine Zeile, die mit `$` oder `#` endet.

## Schritt 2 – Programme prüfen

```
sudo apt update && sudo apt install -y git curl openssh-client
```

Fragt der Server nach einem Passwort, ist das Server-Passwort gemeint. Beim Tippen sieht man nichts, das ist normal.

**Das musst du sehen:** am Ende wieder `$` oder `#`, kein Text mit `E:` am Anfang.

## Schritt 3 – Schlüssel auf dem Server anlegen

```
sudo mkdir -p -m 700 /etc/forhuman-academy
sudo sh -c 'test -f /etc/forhuman-academy/deploy_key || ssh-keygen -q -t ed25519 -N "" -C "forhuman-academy-server" -f /etc/forhuman-academy/deploy_key'
sudo cat /etc/forhuman-academy/deploy_key.pub
```

**Das musst du sehen:** eine Zeile, die mit `ssh-ed25519 AAAA` beginnt. Diese ganze Zeile kopieren.

Ein schon vorhandener Schlüssel wird nicht überschrieben.

## Schritt 4 – Schlüssel bei GitHub eintragen

Im **Browser** (Safari/Chrome), nicht in der GitHub-App:

1. Bei GitHub anmelden und diese Adresse öffnen:
   <https://github.com/homamalmoli-netizen/forhuman-academy-operations/settings/keys/new>
   (Anderer Weg: Projekt öffnen → **Settings** → links bzw. im Menü **Deploy keys** → **Add deploy key**.)
2. **Title:** Name des Servers, z. B. `Academy Server`.
3. **Key:** die kopierte Zeile einfügen.
4. **Allow write access:** **nicht** ankreuzen.
5. **Add key** antippen. GitHub fragt eventuell noch einmal nach deinem GitHub-Passwort.

**Das musst du sehen:** den Schlüssel in der Liste mit dem Hinweis **Read-only**.

Jeder Server bekommt seinen eigenen Schlüssel. Wird ein Server abgeschaltet, hier seinen Schlüssel löschen.

## Schritt 5 – Was läuft schon auf dem Server?

```
ls -d /opt/forhuman-academy /opt/forhuman-academy-demo
```

| Das siehst du | Weiter mit |
|---|---|
| `/opt/forhuman-academy` | **Fall A** (Echtbetrieb ist schon da) |
| nur `/opt/forhuman-academy-demo` | **Fall B** |
| zweimal `No such file or directory` | **Fall B** für die Demo, [DEPLOYMENT.md](DEPLOYMENT.md) für den Echtbetrieb |

„No such file or directory“ ist hier kein Fehler.

## Fall A – Echtbetrieb läuft schon (`/opt/forhuman-academy`)

Mitarbeiter, Aufgaben und Fotos liegen getrennt vom Code in `/var/lib/forhuman`. Geändert wird nur, **woher** der Code kommt.
Nichts löschen und den Ordner nicht neu anlegen.

**A1. Prüfen, wo die Daten liegen**

```
sudo systemctl cat forhuman-academy | grep -E 'DATABASE_FILE|UPLOAD_DIR|WorkingDirectory'
```

**Das musst du sehen:** `DATABASE_FILE=/var/lib/forhuman/app.db`, `UPLOAD_DIR=/var/lib/forhuman/uploads` und `WorkingDirectory=/opt/forhuman-academy`.
Steht dort etwas anderes: **anhalten** und nachfragen.

**A2. Sicherung machen**

```
sudo mkdir -p -m 700 /var/backups/forhuman
cd /opt/forhuman-academy && sudo DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node --no-warnings scripts/backup.js /var/backups/forhuman
```

**Das musst du sehen:** eine Zeile wie `/var/backups/forhuman/2026-12-31T…`. Ohne diese Zeile nicht weitermachen.

**A3. Prüfen, ob am Code von Hand etwas geändert wurde**

```
sudo chown -R root:root /opt/forhuman-academy
sudo git -C /opt/forhuman-academy status --short
sudo git -C /opt/forhuman-academy rev-parse HEAD
```

**Das musst du sehen:** nur **eine** lange Zeile aus Zahlen und Buchstaben. Das ist der alte Stand; bitte notieren.
Stehen davor weitere Zeilen: **anhalten** und nachfragen.

**A4. Auf den neuen Zugang umstellen**

```
sudo git -C /opt/forhuman-academy remote set-url origin git@github.com:homamalmoli-netizen/forhuman-academy-operations.git
sudo git -C /opt/forhuman-academy config core.sshCommand "ssh -F /dev/null -i /etc/forhuman-academy/deploy_key -o IdentitiesOnly=yes -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=/etc/forhuman-academy/known_hosts"
sudo git -C /opt/forhuman-academy fetch origin main
```

Beim ersten Mal fragt der Server, ob er wirklich mit GitHub spricht:

```
Are you sure you want to continue connecting (yes/no/[fingerprint])?
```

**Nicht `yes` tippen.** Stattdessen:

1. Im Browser GitHubs offizielle Seite öffnen:
   <https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints>
2. Den Wert kopieren, hinter dem **(Ed25519)** steht. Er beginnt mit `SHA256:`.
3. In Termius einfügen, Enter. Der Server vergleicht selbst.

**Das musst du sehen:** eine Zeile mit `main -> FETCH_HEAD`.
Kommt stattdessen `Please type 'yes', 'no' or the fingerprint:`, passte der Wert nicht: noch einmal genau kopieren. Klappt es wieder nicht, mit `Strg`+`C` abbrechen und nachfragen.

**A5. Neuen Stand holen und neu starten**

```
sudo sh -c 'umask 022 && git -C /opt/forhuman-academy pull --ff-only origin main' && sudo systemctl restart forhuman-academy
sleep 5; systemctl is-active forhuman-academy; curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/
```

**Das musst du sehen:** `active` und `200`. Danach die App im Browser öffnen, anmelden und kurz prüfen, ob Mitarbeiter und Aufgaben da sind.

Kommt etwas anderes, nichts löschen. Diese Ausgabe zeigen (enthält keine Passwörter):

```
sudo journalctl -u forhuman-academy -n 30 --no-pager
```

**Später aktualisieren:** A2 (Sicherung) und dann A5.

Zurück zum alten Stand nur mit Hilfe: Der neue Stand kann die Datenbank umgebaut haben. Dann gehören alter Code **und** die Sicherung aus A2 zusammen.

## Fall B – Demo installieren oder umstellen

**B1. Das Skript holen** (nur beim ersten Mal, und nur wenn es `/opt/forhuman-academy` nicht gibt)

```
sudo git clone -c core.sshCommand="ssh -F /dev/null -i /etc/forhuman-academy/deploy_key -o IdentitiesOnly=yes -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=/etc/forhuman-academy/known_hosts" git@github.com:homamalmoli-netizen/forhuman-academy-operations.git /opt/forhuman-academy-werkzeug
```

Bei der Frage `Are you sure …` genauso vorgehen wie in **A4**: Wert von GitHubs Seite einfügen, nicht `yes`.

**Das musst du sehen:** `Cloning into '/opt/forhuman-academy-werkzeug'...` und am Ende `done.`

**B2. Zugang prüfen** (ändert an der App nichts)

```
sudo bash /opt/forhuman-academy-werkzeug/scripts/demo-update.sh --check-access
```

**Das musst du sehen:** `Zugang steht. An der App wurde nichts verändert.`

**B3. Installieren oder aktualisieren**

```
sudo bash /opt/forhuman-academy-werkzeug/scripts/demo-update.sh --tests
```

**Das musst du sehen:** `Fertig – Demo läuft`. Eine ältere Demo wird dabei von selbst auf den neuen Zugang umgestellt.

Gibt es `/opt/forhuman-academy` (Fall A), in B2 und B3 diesen Ordner statt `/opt/forhuman-academy-werkzeug` nehmen.

**Später aktualisieren:** erst das Skript, dann die Demo:

```
sudo git -C /opt/forhuman-academy-werkzeug pull --ff-only origin main
sudo bash /opt/forhuman-academy-werkzeug/scripts/demo-update.sh --tests
```

## Wenn etwas nicht klappt

| Meldung | Bedeutung und Lösung |
|---|---|
| `Permission denied (publickey)` oder „Noch kein Zugang zu GitHub“ | Schlüssel fehlt bei GitHub oder wurde nicht ganz kopiert. Schritt 4 wiederholen. |
| `Repository not found` | Schlüssel steht im falschen Projekt. Dort löschen, dann Schritt 4. |
| „darf bei GitHub auch schreiben“ | Schlüssel bei GitHub löschen und ohne „Allow write access“ neu eintragen. |
| „Fingerabdruck noch nicht hinterlegt“ | Im Skript fehlt noch GitHubs Prüfwert. Das muss im Projekt ergänzt werden, nicht auf dem Server. |
| „passt NICHT zum hinterlegten Fingerabdruck“ oder `REMOTE HOST IDENTIFICATION HAS CHANGED` | Nicht weitermachen, nichts bestätigen, nachfragen. |
| „ist nicht erreichbar“ oder `Connection timed out` | Internet oder Firewall des Servers (ausgehend Port 22). |
| `ssh-keygen: not found` | Schritt 2 wiederholen. |

In allen Fällen läuft die App mit dem bisherigen Stand weiter.
