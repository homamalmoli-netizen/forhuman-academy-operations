# Server mit dem privaten GitHub-Projekt verbinden (Handy mit Termius oder Windows-Laptop)

Das Projekt ist privat. Der Server braucht deshalb einen **eigenen Schlüssel**, mit dem er den Code **nur lesen** darf.
Dauer: etwa 10 Minuten, einmal je Server. Die App läuft dabei weiter.

**Wichtig**

- Kein Passwort und keinen Token in Termius, GitHub oder einen Chat schreiben.
- Nur die Zeile zeigen, die mit `ssh-ed25519` beginnt. Den geheimen Teil (`deploy_key` ohne `.pub`) nie anzeigen oder verschicken.
- Befehle immer ganz kopieren (Kasten antippen und halten → Kopieren) und in Termius einfügen (lange drücken → Paste), dann Enter. Am Laptop: siehe Schritt 1.
- Immer nur **einen** Kasten einfügen. Erst weitermachen, wenn wieder eine Zeile mit `$` oder `#` am Ende da ist.
- Fragt der Server nach einem Passwort, ist das Server-Passwort gemeint. Beim Tippen sieht man nichts, das ist normal.
- Steht am Ende etwas anderes als unter „Das musst du sehen“: anhalten, Bildschirmfoto machen, nachfragen.

## Schritt 1 – Mit dem Server verbinden

### Mit dem Handy

Termius öffnen → **Hosts** → deinen Server antippen.

**Das musst du sehen:** eine Zeile, die mit `$` oder `#` endet.

### Mit dem Windows-Laptop

1. **Start** antippen → `PowerShell` tippen → **Windows PowerShell** öffnen.
2. Diesen Kasten einfügen (Rechtsklick ins Fenster). `BENUTZER` und `SERVER-ADRESSE` vorher ersetzen; beides steht in Termius beim Host:

```
ssh BENUTZER@SERVER-ADRESSE
```

Beim ersten Mal fragt der Laptop, ob es wirklich dein Server ist, und zeigt einen Wert, der mit `SHA256:` beginnt. Zum Vergleichen in Termius auf dem Handy diesen Kasten einfügen:

```
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

Sind beide Werte gleich, am Laptop `yes` tippen, Enter, dann das Server-Passwort. Sind sie verschieden: `no` tippen und nachfragen.

**Das musst du sehen:** eine Zeile, die mit `$` oder `#` endet. Vorne steht nicht mehr `PS C:\`.

Ab jetzt alle Kästen in dieses Fenster einfügen. Steht vorne wieder `PS C:\`, ist die Verbindung weg: zuerst neu verbinden.
Kennt Windows `ssh` nicht: **Einstellungen** → nach `Optionale Features` suchen → **OpenSSH-Client** hinzufügen, PowerShell neu öffnen.

## Schritt 2 – Programme prüfen

```
sudo apt update && sudo apt install -y git curl openssh-client
```

**Das musst du sehen:** am Ende wieder `$` oder `#`, kein Text mit `E:` am Anfang.

Jetzt prüfen, ob Node.js neu genug ist (mindestens 22.13):

```
sudo node -e 'const [a,b]=process.versions.node.split(".").map(Number); console.log(a>22||(a===22&&b>=13)?"Node passt":"Node ist zu alt", process.version)'
```

**Das musst du sehen:** `Node passt` und dahinter die Version.
Steht dort `Node ist zu alt` oder `command not found`: **anhalten** und nachfragen. Mit altem Node startet der neue Stand nicht.

## Schritt 3 – Schlüssel auf dem Server anlegen

```
sudo sh -c 'umask 077; K=/etc/forhuman-academy/deploy_key; mkdir -p /etc/forhuman-academy && chmod 700 /etc/forhuman-academy && { test -f $K || ssh-keygen -q -t ed25519 -N "" -C forhuman-academy-server -f $K; } && cat $K.pub'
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
sudo systemctl cat forhuman-academy | grep -E 'User=|DATABASE_FILE|UPLOAD_DIR|WorkingDirectory'
```

**Das musst du sehen:** `DATABASE_FILE=/var/lib/forhuman/app.db`, `UPLOAD_DIR=/var/lib/forhuman/uploads`, `WorkingDirectory=/opt/forhuman-academy` und eine Zeile mit `User=`. Dahinter steht der Benutzer der App, meist `forhuman`. Ein anderer Name ist in Ordnung.
Fehlt eine Zeile oder steht dort ein anderer Ordner: **anhalten** und nachfragen.

**A2. Prüfen, ob am Code von Hand etwas geändert wurde**

```
sudo sh -c 'chown -R root:root /opt/forhuman-academy && git -C /opt/forhuman-academy status --short && echo Ende'
```

**Das musst du sehen:** nur das Wort `Ende`.
Stehen davor weitere Zeilen: **anhalten** und nachfragen.

**A3. Sicherung machen und alten Stand notieren**

```
sudo mkdir -p -m 700 /var/backups/forhuman
```

```
sudo sh -c 'cd /opt/forhuman-academy && S=$(DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node --no-warnings scripts/backup.js /var/backups/forhuman) && git rev-parse HEAD > "$S/stand.txt" && echo "Sicherung: $S" && echo "Stand: $(cat "$S/stand.txt")"'
```

**Das musst du sehen:** zwei Zeilen, `Sicherung: /var/backups/forhuman/2026-…` und `Stand:` mit einer langen Reihe aus Zahlen und Buchstaben.
**Bildschirmfoto machen.** Beides brauchst du, falls du zurück musst. Ohne diese zwei Zeilen nicht weitermachen.

**A4. Auf den neuen Zugang umstellen**

```
sudo sh -c 'cd /opt/forhuman-academy && git remote set-url origin git@github.com:homamalmoli-netizen/forhuman-academy-operations.git && git config core.sshCommand "ssh -F /dev/null -i /etc/forhuman-academy/deploy_key -o IdentitiesOnly=yes -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=/etc/forhuman-academy/known_hosts" && git fetch origin main'
```

Beim ersten Mal **fragt der Server**, ob er wirklich mit GitHub spricht. Das ist eine Frage, kein Befehl – nicht kopieren:

> Are you sure you want to continue connecting (yes/no/[fingerprint])?

Hier **nicht `yes` tippen.** Stattdessen:

1. Im Browser GitHubs offizielle Seite öffnen:
   <https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints>
2. Den Wert kopieren, hinter dem **(Ed25519)** steht. Er beginnt mit `SHA256:`.
3. Den Wert als Antwort in dasselbe Fenster einfügen, Enter. Der Server vergleicht selbst.

**Das musst du sehen:** eine Zeile mit `main -> FETCH_HEAD`.
Kommt stattdessen `Please type 'yes', 'no' or the fingerprint:`, passte der Wert nicht: noch einmal genau kopieren. Klappt es wieder nicht, mit `Strg`+`C` abbrechen und nachfragen.

Jetzt prüfen, dass der Schlüssel **nur lesen** darf (ändert an der App nichts):

```
sudo bash -c 'bash <(git -C /opt/forhuman-academy show FETCH_HEAD:scripts/demo-update.sh) --check-access'
```

**Das musst du sehen:** `Zugang steht. An der App wurde nichts verändert.`
Kommt etwas anderes, nicht weitermachen: Die Tabelle ganz unten erklärt die Meldungen.

**A5. Neuen Stand holen und neu starten**

```
sudo sh -c 'umask 022 && git -C /opt/forhuman-academy pull --ff-only origin main && systemctl restart forhuman-academy && echo Neu gestartet'
```

**Das musst du sehen:** am Ende `Neu gestartet`. Fehlt das: **anhalten** und nachfragen.

```
sleep 5; systemctl is-active forhuman-academy; curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/
```

**Das musst du sehen:** `active` und `200`. Danach die App im Browser öffnen, anmelden und kurz prüfen, ob Mitarbeiter und Aufgaben da sind.

Kommt etwas anderes, nichts löschen. Zuerst diese Ausgabe als Bildschirmfoto sichern (enthält keine Passwörter):

```
sudo journalctl -u forhuman-academy -n 30 --no-pager
```

Dann weiter mit **Zurück zum alten Stand**.

### Später aktualisieren (Fall A)

Schritt 1 bis 4, A1 und A4 sind nur einmal nötig. Bei jedem neuen Stand:

1. **A2** – muss nur `Ende` zeigen.
2. **A3** – neue Sicherung, Bildschirmfoto.
3. **A5** – neuen Stand holen, neu starten, prüfen.

Läuft auf demselben Server auch die Demo, danach **Fall B**, „Später aktualisieren“.

### Zurück zum alten Stand (Fall A)

Nur wenn nach **A5** die App nicht richtig läuft. Alter Code **und** Sicherung gehören zusammen, deshalb alle Schritte der Reihe nach machen.

- Alles, was nach der Sicherung aus A3 eingetragen wurde, ist danach nicht mehr in der App. Es bleibt als Kopie auf dem Server.
- Vorher **keine** neue Sicherung machen: Der Rückweg nimmt immer die letzte.
- Verbindung weg, bevor R6 fertig ist? Einfach wieder bei **R1** anfangen. Nach R6 nicht noch einmal machen.

**R1. Nachsehen, wohin es zurückgeht**

```
sudo sh -c 'D=$(dirname "$(ls /var/backups/forhuman/*/stand.txt | tail -n 1)") && echo "Sicherung: $D" && echo "Stand: $(cat "$D/stand.txt")"'
```

**Das musst du sehen:** dieselben zwei Zeilen wie auf deinem Bildschirmfoto aus A3. Sonst **anhalten** und nachfragen.

**R2. App stoppen**

```
sudo systemctl stop forhuman-academy; systemctl is-active forhuman-academy
```

**Das musst du sehen:** `inactive` oder `failed`. Steht dort `active`: anhalten.

**R3. Daten aus der Sicherung zurückholen**

```
sudo sh -c 'D=$(dirname "$(ls /var/backups/forhuman/*/stand.txt | tail -n 1)") && cd /opt/forhuman-academy || exit 1; for Q in FETCH_HEAD origin/main HEAD ORIG_HEAD; do C=$(git show "$Q:scripts/restore.js" 2>/dev/null) || continue; case "$C" in *restore-laeuft*) printf "%s\n" "$C" | DATABASE_FILE=/var/lib/forhuman/app.db UPLOAD_DIR=/var/lib/forhuman/uploads node --no-warnings --input-type=module - "$D" --ja; exit;; esac; done; echo "ABBRUCH: Die neue Fassung von restore.js fehlt. Es wurde nichts geändert. Weiter in der Anleitung bei: Wenn R3 mit ABBRUCH endet."; exit 1'
```

**Das musst du sehen:** `Backup geprüft: Integrität ok` und `Wiederhergestellt.` Sonst anhalten, die App **nicht** starten und nachfragen.
Steht dort `ABBRUCH`: weiter bei „Wenn R3 mit ABBRUCH endet“ (unter R6).

**R4. Alten Code zurückholen**

```
sudo sh -c 'umask 022; D=$(dirname "$(ls /var/backups/forhuman/*/stand.txt | tail -n 1)") && git -C /opt/forhuman-academy reset --hard "$(cat "$D/stand.txt")"'
```

**Das musst du sehen:** eine Zeile mit `HEAD is now at` und dem Anfang deines alten Stands.

**R5. Daten wieder der App geben**

```
sudo sh -c 'U=$(systemctl show -p User --value forhuman-academy) && test -n "$U" && chown -R "$U:" /var/lib/forhuman && echo Rechte ok'
```

**Das musst du sehen:** `Rechte ok`. Ohne diesen Schritt kann die App nichts speichern.

**R6. App starten und prüfen**

```
sudo systemctl start forhuman-academy; sleep 5; systemctl is-active forhuman-academy; curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/
```

**Das musst du sehen:** `active` und `200`. Danach im Browser anmelden, Mitarbeiter und Aufgaben prüfen und testweise eine Aufgabe abhaken.

Erst wieder aktualisieren, wenn der Fehler gefunden ist.

### Wenn R3 mit ABBRUCH endet

Auf dem Server fehlt die sichere Fassung des Rückwegs. R3 hat nichts geändert. R4 bis R6 **nicht** machen.
Damit die App nicht ausbleibt, sie so wieder starten, wie sie vor R2 war (nur wenn du R4 noch nicht gemacht hast, sonst nachfragen):

```
sudo sh -c 'F=/var/lib/forhuman/app.db; if [ -s $F ] && [ ! -e $F.restore-laeuft ]; then systemctl start forhuman-academy; sleep 5; systemctl is-active forhuman-academy; else echo "NICHT gestartet: Daten nicht vollständig. Nachfragen."; exit 1; fi'
```

**Das musst du sehen:** `active`. Der Fehler, wegen dem du zurück wolltest, ist noch da. Bildschirmfoto machen und nachfragen.
Bei `NICHT gestartet` die App aus lassen und nachfragen.

## Fall B – Demo installieren oder umstellen

Gibt es `/opt/forhuman-academy` (Fall A)? Dann zuerst Fall A fertig machen, **B1 auslassen** und in B2 und B3 `/opt/forhuman-academy-werkzeug` durch `/opt/forhuman-academy` ersetzen.

**B1. Das Skript holen** (nur beim ersten Mal)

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

Bricht die Verbindung mittendrin ab: neu verbinden und B3 noch einmal starten. Das Skript stellt dann zuerst den letzten geprüften Stand wieder her. Bis dahin kann der neue, noch ungeprüfte Stand laufen.

### Später aktualisieren (Fall B)

Erst das Skript holen:

```
sudo git -C /opt/forhuman-academy-werkzeug pull --ff-only origin main
```

Dann die Demo aktualisieren:

```
sudo bash /opt/forhuman-academy-werkzeug/scripts/demo-update.sh --tests
```

Gibt es `/opt/forhuman-academy` (Fall A), stattdessen erst „Später aktualisieren (Fall A)“ und dann nur diesen Kasten:

```
sudo bash /opt/forhuman-academy/scripts/demo-update.sh --tests
```

## Wenn etwas nicht klappt

| Meldung | Bedeutung und Lösung |
|---|---|
| `Permission denied (publickey)` oder „Noch kein Zugang zu GitHub“ | Schlüssel fehlt bei GitHub oder wurde nicht ganz kopiert. Schritt 4 wiederholen. |
| `Repository not found` | Schlüssel steht im falschen Projekt. Dort löschen, dann Schritt 4. |
| „darf bei GitHub auch schreiben“ | Schlüssel bei GitHub löschen und ohne „Allow write access“ neu eintragen. |
| „ließ sich nicht prüfen, ob der Schlüssel nur lesen darf“ | Verbindung gestört. Ein paar Minuten warten und denselben Kasten noch einmal. Kommt es wieder: nachfragen. |
| „Node.js … ist zu alt“ | Schritt 2, zweiter Kasten. Anhalten und nachfragen. |
| „Fingerabdruck noch nicht hinterlegt“ | Im Skript fehlt noch GitHubs Prüfwert. Das muss im Projekt ergänzt werden, nicht auf dem Server. |
| „passt NICHT zum hinterlegten Fingerabdruck“ oder `REMOTE HOST IDENTIFICATION HAS CHANGED` | Nicht weitermachen, nichts bestätigen, nachfragen. |
| „antwortet nicht wie erwartet“ | Verbindung gestört, oder GitHub sperrt nach vielen Versuchen kurz. Ein paar Minuten warten, dann denselben Kasten noch einmal. Kommt es wieder: nachfragen. |
| „ist nicht erreichbar“ oder `Connection timed out` | Internet oder Firewall des Servers (ausgehend Port 22). |
| „Auch der letzte geprüfte Stand … antwortet nicht richtig“ | Die Demo läuft vermutlich nicht. Denselben Kasten noch einmal starten. Kommt es wieder: Bildschirmfoto, nachfragen. |
| `ssh-keygen: not found` | Schritt 2 wiederholen. |

Bei allen Meldungen in dieser Tabelle läuft die App mit dem bisherigen Stand weiter. Ausnahme: Steht in der Meldung `ACHTUNG` oder „abgeschaltet“, gilt, was dort steht.
