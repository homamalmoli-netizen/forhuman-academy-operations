#!/usr/bin/env bash
# ForHuman Academy – isolierte DEMO auf dem eigenen Server installieren oder aktualisieren.
#
#   sudo bash demo-update.sh                  # installieren/aktualisieren, nur lokal erreichbar (127.0.0.1)
#   sudo bash demo-update.sh --tests          # vorher alle automatischen Tests im neuen Release
#   sudo bash demo-update.sh --public         # ausdrücklich öffentlich auf Port 3001 (nur erfundene Daten!)
#   bash demo-update.sh --check-path          # nur den Zielordner prüfen (ohne root, ändert nichts)
#   sudo bash demo-update.sh --check-access   # nur den Zugang zu GitHub einrichten/prüfen (App bleibt unberührt)
#
# Zugang zu GitHub (das Projekt ist privat):
#   - eigener Deploy-Key je Server, nur lesend, in /etc/forhuman-academy (nur root). Das Skript legt ihn bei Bedarf an
#     und zeigt ausschließlich den öffentlichen Teil. Kein Passwort, kein Token.
#   - GitHubs Host-Schlüssel wird gegen den unten fest hinterlegten Fingerabdruck geprüft.
#   - ohne Zugang: Abbruch, bevor an der laufenden App etwas verändert wird.
#
# Sicherheit:
#   - arbeitet NUR in einem eigenen, markierten Demo-Ordner (Standard /opt/forhuman-academy-demo):
#     Name muss mit „forhuman-academy-demo“ beginnen, kein Symlink, kein „..“, Marker-Datei + richtige GitHub-Quelle,
#     von keinem anderen systemd-Dienst benutzt. Sonst Abbruch, bevor irgendetwas verändert wird.
#   - jeder Stand wird in releases/<commit> ausgepackt, dort getestet und erst danach umgeschaltet;
#     schlägt der Schnelltest fehl, wird automatisch auf den vorigen Stand zurückgeschaltet.
#     Bricht ein Lauf nach dem Umschalten ab, merkt sich .rueckfall den letzten geprüften Stand; der nächste Lauf stellt ihn zuerst wieder her.
#   - DEMO_MODE=1: Datenbank nur im Arbeitsspeicher, nur erfundene Daten. Keine Produktionsdatenbank, kein POS.
#   - Standard nur 127.0.0.1 (Zugriff per https-Proxy mit Passwort, siehe docs/DEMO-SERVER.md); öffentlich nur mit --public.
set -euo pipefail
umask 022   # Release und Dienstdatei müssen für den Demo-Benutzer lesbar sein, auch wenn root sonst 077 nutzt

GITHUB_HOST="github.com"
GITHUB_PORT=22
GITHUB_USER="git"
GITHUB_TIMEOUT=30   # Sekunden je Versuch bei der Prüfung „nur lesen“
GITHUB_PATH="homamalmoli-netizen/forhuman-academy-operations"
# SHA256-Fingerabdruck von GitHubs Ed25519-Host-Schlüssel, Format SHA256:… (50 Zeichen).
# Eingetragen am 31.12.2026 aus der offiziellen Dokumentation und gegen den dort genannten Schlüssel nachgerechnet.
# Nur von der offiziellen Seite übernehmen, nie aus ssh-keyscan oder aus dem Gedächtnis:
# https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints
# Ist der Wert leer, bricht das Skript vor jeder Verbindung ab.
GITHUB_ED25519_FINGERPRINT="SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"
KEY_DIR="/etc/forhuman-academy"
UNIT_TARGET="/etc/systemd/system"

REPO="$GITHUB_USER@$GITHUB_HOST:$GITHUB_PATH.git"
OLD_REPO="https://github.com/$GITHUB_PATH.git"   # frühere Quelle ohne Anmeldung, wird umgestellt
KEY="$KEY_DIR/deploy_key"
KNOWN_HOSTS="$KEY_DIR/known_hosts"
DIR="${DEMO_DIR:-/opt/forhuman-academy-demo}"
SERVICE="forhuman-academy-demo"
PORT="${DEMO_PORT:-3001}"
MARKER_TEXT="forhuman-academy-demo v2"
UNIT_DIRS="${DEMO_UNIT_DIRS:-/etc/systemd/system /lib/systemd/system /usr/lib/systemd/system}"
RUN_TESTS=0; PUBLIC=0; CHECK_ONLY=0; ACCESS_ONLY=0
for a in "$@"; do
  case "$a" in
    --tests) RUN_TESTS=1 ;;
    --public) PUBLIC=1 ;;
    --check-path) CHECK_ONLY=1 ;;
    --check-access) ACCESS_ONLY=1 ;;
    *) echo "Unbekannte Option: $a" >&2; exit 2 ;;
  esac
done

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mFEHLER: %s\033[0m\n' "$*" >&2; exit 1; }

TMP_FILES=()
cleanup() { if [ "${#TMP_FILES[@]}" -gt 0 ]; then rm -rf -- "${TMP_FILES[@]}"; fi; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# --- Zielordner prüfen: vor JEDER Veränderung ------------------------------------------
check_dir() {
  case "$DIR" in /*) ;; *) fail "DEMO_DIR muss ein absoluter Pfad sein: $DIR" ;; esac
  case "$DIR" in */..|*/../*|*/.|*/./*|*//*|*/) fail "DEMO_DIR darf kein „..“, „.“, „//“ oder „/“ am Ende enthalten: $DIR" ;; esac
  local base parent canon
  base=$(basename "$DIR"); parent=$(dirname "$DIR")
  [[ "$base" =~ ^forhuman-academy-demo[a-z0-9-]*$ ]] || fail "Nur ein eigener Demo-Ordner ist erlaubt (Name beginnt mit „forhuman-academy-demo“): $DIR"
  [ -d "$parent" ] || fail "Übergeordneter Ordner fehlt: $parent"
  canon="$(cd "$parent" && pwd -P)/$base"
  [ "$canon" = "$DIR" ] || fail "Pfad enthält einen Symlink (wirklich: $canon) – abgelehnt"
  if [ -e "$DIR" ] || [ -L "$DIR" ]; then
    [ ! -L "$DIR" ] || fail "$DIR ist ein Symlink – abgelehnt"
    [ -d "$DIR" ] || fail "$DIR ist kein Ordner – abgelehnt"
    if [ ! -f "$DIR/.forhuman-demo" ] || [ -L "$DIR/.forhuman-demo" ] || [ "$(head -n1 "$DIR/.forhuman-demo")" != "$MARKER_TEXT" ]; then
      fail "$DIR ist kein markierter Demo-Ordner (Marker .forhuman-demo fehlt) – es wird nichts verändert"
    fi
    # repo ist nur ein Zwischenspeicher: fehlt er (abgebrochener erster Lauf), wird er später neu geholt.
    if [ -e "$DIR/repo" ] || [ -L "$DIR/repo" ]; then
      if [ ! -d "$DIR/repo" ] || [ -L "$DIR/repo" ]; then fail "$DIR/repo ist kein Ordner oder ein Symlink – abgelehnt"; fi
      local origin=""
      # --file: sonst würde git bei fehlendem .git in den übergeordneten Ordnern weitersuchen
      if [ -f "$DIR/repo/.git/config" ]; then origin=$(git config --file "$DIR/repo/.git/config" --get remote.origin.url || true); fi
      case "$origin" in
        "$REPO"|"$OLD_REPO") ;;
        "") [ ! -e "$DIR/current" ] || fail "Quelle in $DIR/repo fehlt – abgelehnt" ;;
        *) fail "Fremde Quelle in $DIR/repo ($origin) – abgelehnt" ;;
      esac
    fi
    if [ -e "$DIR/current" ] || [ -L "$DIR/current" ]; then
      local cur; cur=$(readlink "$DIR/current" || true)
      [[ "$cur" =~ ^$DIR/releases/[0-9a-f]{40}$ ]] || fail "$DIR/current zeigt nicht auf ein eigenes Release ($cur) – abgelehnt"
    fi
  fi
  # Kein anderer systemd-Dienst darf diesen Ordner benutzen
  local d f
  for d in $UNIT_DIRS; do
    for f in "$d"/*.service; do
      [ -f "$f" ] || continue
      [ "$(basename "$f")" = "$SERVICE.service" ] && continue
      if grep -qE "^(WorkingDirectory|ExecStart)=.*$DIR(/|$| )" "$f" 2>/dev/null; then fail "$DIR wird von $(basename "$f") benutzt – abgelehnt"; fi
    done
  done
  return 0
}

# --- Zugang zu GitHub: verändert nur $KEY_DIR, nie die App --------------------------------
ensure_key() {
  command -v ssh >/dev/null && command -v ssh-keygen >/dev/null && command -v ssh-keyscan >/dev/null \
    || fail "ssh fehlt (Ubuntu/Debian: apt install -y openssh-client)"
  [ ! -L "$KEY_DIR" ] || fail "$KEY_DIR ist ein Symlink – abgelehnt"
  [ -d "$KEY_DIR" ] || mkdir -m 0700 "$KEY_DIR"
  [ -O "$KEY_DIR" ] || fail "$KEY_DIR gehört nicht root – abgelehnt"
  chmod 0700 "$KEY_DIR"
  local f
  for f in "$KEY" "$KEY.pub" "$KNOWN_HOSTS"; do
    [ ! -L "$f" ] || fail "$f ist ein Symlink – abgelehnt"
    if [ -e "$f" ]; then
      if [ ! -f "$f" ] || [ ! -O "$f" ]; then fail "$f ist keine Datei von root – abgelehnt"; fi
    fi
  done
  if [ ! -e "$KEY" ]; then
    say "Neuen Schlüssel für diesen Server anlegen"
    local tmp; tmp=$(mktemp -d "$KEY_DIR/.neu.XXXXXX"); TMP_FILES+=("$tmp")
    ssh-keygen -q -t ed25519 -N '' -C "forhuman-academy-$(uname -n)" -f "$tmp/k"
    mv -f -- "$tmp/k.pub" "$KEY.pub"; mv -f -- "$tmp/k" "$KEY"
    echo "  ok"
  fi
  chmod 0600 "$KEY"
  local pub
  pub=$(ssh-keygen -y -P '' -f "$KEY" 2>/dev/null) || fail "$KEY ist beschädigt oder mit Passwort geschützt. Datei umbenennen und neu starten, dann wird ein neuer Schlüssel angelegt."
  # öffentlichen Teil immer passend zum geheimen Teil halten
  if [ ! -f "$KEY.pub" ] || [ "$(cut -d' ' -f1,2 "$KEY.pub")" != "$(printf '%s' "$pub" | cut -d' ' -f1,2)" ]; then printf '%s\n' "$pub" > "$KEY.pub"; fi
}

host_key_ok() { # $1 = known_hosts-Datei: mindestens ein Eintrag, und JEDER muss der hinterlegte Schlüssel sein
  [ -s "$1" ] || return 1
  local fps; fps=$(ssh-keygen -l -E sha256 -f "$1" 2>/dev/null | awk '{print $2}' | sort -u) || return 1
  [ "$fps" = "$GITHUB_ED25519_FINGERPRINT" ]
}

ensure_host_key() {
  host_key_ok "$KNOWN_HOSTS" && return 0
  local tmp; tmp=$(mktemp "$KEY_DIR/.hosts.XXXXXX"); TMP_FILES+=("$tmp")
  ssh-keyscan -T 15 -p "$GITHUB_PORT" -t ed25519 "$GITHUB_HOST" 2>/dev/null > "$tmp" || true
  [ -s "$tmp" ] || fail "$GITHUB_HOST ist nicht erreichbar (Internet oder Firewall, ausgehend Port $GITHUB_PORT) oder sperrt kurz nach vielen Versuchen. In ein paar Minuten noch einmal starten. $APP_NOTE"
  host_key_ok "$tmp" || fail "Der Host-Schlüssel von $GITHUB_HOST passt NICHT zum hinterlegten Fingerabdruck. Nicht weitermachen und Hilfe holen. $APP_NOTE"
  mv -f -- "$tmp" "$KNOWN_HOSTS"
}

show_key() {
  cat <<TXT

  Dieser Server darf den Code noch nicht lesen. So geht es weiter:

  1. Diese eine Zeile kopieren (öffentlicher Teil, darf man zeigen):

$(cat "$KEY.pub")

  2. Im Browser bei GitHub anmelden und öffnen:
     https://github.com/$GITHUB_PATH/settings/keys/new
     (oder: Projekt → Settings → Deploy keys → Add deploy key)
  3. Title: Name des Servers. Key: die kopierte Zeile einfügen.
  4. „Allow write access“ NICHT ankreuzen.
  5. Auf „Add key“ tippen und diesen Befehl noch einmal starten.
TXT
}

ensure_access() {
  [[ "$GITHUB_ED25519_FINGERPRINT" =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] \
    || fail "Im Skript ist GitHubs Fingerabdruck noch nicht hinterlegt (GITHUB_ED25519_FINGERPRINT). Es wurde nichts verändert."
  ensure_key
  ensure_host_key
  local ssh_opts=(-F /dev/null -p "$GITHUB_PORT" -i "$KEY" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes
    -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 -o UpdateHostKeys=no
    -o "UserKnownHostsFile=$KNOWN_HOSTS" -o GlobalKnownHostsFile=/dev/null)
  export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh ${ssh_opts[*]}"
  local err; err=$(mktemp); TMP_FILES+=("$err")
  if ! git ls-remote --exit-code "$REPO" refs/heads/main >/dev/null 2>"$err"; then
    if grep -qiE 'permission denied|repository not found' "$err"; then
      show_key
      fail "Noch kein Zugang zu GitHub. $APP_NOTE"
    fi
    # ohne gits allgemeine Schlusszeilen, sonst fehlt der eigentliche Grund
    { grep -vE '^(fatal: Could not read from remote|Please make sure you have|and the repository exists|$)' "$err" || true; } | tail -n 3 | sed 's/^/  /' >&2
    fail "GitHub antwortet nicht wie erwartet (Verbindung gestört oder nach vielen Versuchen kurz gesperrt?). In ein paar Minuten noch einmal starten. $APP_NOTE"
  fi
  # Darf der Schlüssel schreiben? Dann meldet der Schreibdienst seinen Stand (Länge + Commit). Es wird nichts gesendet.
  # Weiter geht es nur, wenn GitHub das Schreiben ausdrücklich ablehnt. Keine oder eine unklare Antwort zählt nicht als „nur lesen“.
  local answer try
  for try in 1 2 3; do
    [ "$try" -eq 1 ] || sleep 2
    answer=$(timeout --foreground -k 5 "$GITHUB_TIMEOUT" ssh "${ssh_opts[@]}" "$GITHUB_USER@$GITHUB_HOST" "git-receive-pack '$GITHUB_PATH.git'" </dev/null 2>"$err" | head -c 44 | tr -d '\0' || true)
    if [[ "$answer" =~ ^[0-9a-f]{44}$ ]]; then
      fail "Der Schlüssel darf bei GitHub auch schreiben. Bitte unter Settings → Deploy keys löschen und ohne „Allow write access“ neu eintragen. $APP_NOTE"
    fi
    if [ -z "$answer" ] && grep -qiE '^ERROR: .*(read[- ]only|denied to )' "$err"; then return 0; fi
  done
  tail -n 3 "$err" | sed 's/^/  /' >&2
  fail "Es ließ sich nicht prüfen, ob der Schlüssel nur lesen darf (Verbindung gestört?). In ein paar Minuten noch einmal starten. $APP_NOTE"
}

# --- Rückfall ---------------------------------------------------------------------------
# .rueckfall gibt es nur zwischen Umschalten und bestandenem Schnelltest (auch dem nach dem Zurückschalten). Liegt sie beim
# Start noch da, wurde der letzte Lauf abgebrochen oder auch der geprüfte Stand antwortete nicht. In der Datei steht der letzte geprüfte Stand (leer = es gab noch keinen).
FALLBACK="$DIR/.rueckfall"
APP_NOTE="Die laufende App ist unverändert."

smoke() {
  local ok=0 _ jar fails=0
  for _ in $(seq 1 20); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" && { ok=1; break; }; sleep 1; done
  [ "$ok" -eq 1 ] || { echo "  ✗ Demo antwortet nicht"; return 1; }
  jar=$(mktemp); TMP_FILES+=("$jar")
  local desc role path
  while IFS='|' read -r desc role path; do
    if curl -fsS -c "$jar" -b "$jar" -H 'x-fh-request: 1' -H 'content-type: application/json' -d "{\"persona\":\"$role\"}" "http://127.0.0.1:$PORT/api/demo/session" >/dev/null \
      && curl -fsS -b "$jar" -H 'x-fh-request: 1' "http://127.0.0.1:$PORT$path" >/dev/null; then echo "  ✓ $desc"; else echo "  ✗ $desc"; fails=$((fails+1)); fi
  done <<'LIST'
Anmeldung Mitarbeiter|employee_halle|/api/me
Aufgaben (Mitarbeiter)|employee_halle|/api/tasks/overview?branch=1
Akademie Deutsch|employee_halle|/api/train?branch=1&lang=de
Akademie Arabisch|employee_halle|/api/train?branch=1&lang=ar
Abschlussprüfung (Status)|employee_halle|/api/train/final?branch=1
Leitung: Nachbestellliste|manager_halle|/api/stock/reorder?branch=1
Leitung: Lagerbestand & Reichweite|manager_halle|/api/stock/overview?branch=1
Betreiber: Material|admin|/api/materials
Betreiber: Medienverwaltung|admin|/api/admin/media-library
LIST
  rm -f "$jar"
  [ "$fails" -eq 0 ]
}

go_back() { # $1 = geprüftes Release; leer = keins: Dienst aus, auch nach einem Neustart des Servers. Setzt APP_NOTE.
  if [ -n "$1" ]; then
    ln -sfn "$1" "$DIR/.current-new"; mv -T -- "$DIR/.current-new" "$DIR/current"
    systemctl restart "$SERVICE" || true
    if ! smoke; then # Merker bleibt: Der nächste Lauf versucht es wieder und meldet nicht „unverändert“
      APP_NOTE="ACHTUNG: Auch der letzte geprüfte Stand (${1##*/}) antwortet nicht richtig. Die App läuft vermutlich nicht. Diesen Befehl noch einmal starten; kommt es wieder, Hilfe holen."
      return 0
    fi
    echo "  vorheriger Stand läuft wieder"
    APP_NOTE="Die App steht wieder auf dem letzten geprüften Stand (${1##*/})."
  else
    if [ -f "$UNIT_TARGET/$SERVICE.service" ]; then systemctl disable --now "$SERVICE" || fail "Der Dienst $SERVICE ließ sich nicht abschalten. Bitte Hilfe holen: Es läuft vielleicht ein ungeprüfter Stand."; fi
    rm -f -- "$DIR/current"
    APP_NOTE="Die Demo ist abgeschaltet, es gibt noch keinen geprüften Stand."
  fi
  rm -f -- "$FALLBACK"   # zuletzt: Bricht das Zurückschalten ab, holt der nächste Lauf es nach
}

repair() {
  if [ ! -f "$FALLBACK" ] || [ -L "$FALLBACK" ]; then return 0; fi
  local good; good=$(head -n1 "$FALLBACK")
  if [ -n "$good" ] && { [[ ! "$good" =~ ^$DIR/releases/[0-9a-f]{40}$ ]] || [ ! -d "$good" ]; }; then
    APP_NOTE="ACHTUNG: Der letzte Lauf wurde abgebrochen und sein Rückfall fehlt. Es läuft vielleicht der neue, ungeprüfte Stand."
    echo "  $APP_NOTE"
  elif [ "$ACCESS_ONLY" -eq 1 ]; then
    APP_NOTE="ACHTUNG: Der letzte Lauf wurde abgebrochen oder endete ohne laufende App. Es läuft vielleicht der neue, ungeprüfte Stand oder gar keiner. Bitte das Skript ohne --check-access starten."
    echo "  $APP_NOTE"
  else
    say "Der letzte Lauf wurde abgebrochen oder endete ohne laufende App – zuerst zurück auf den geprüften Stand"
    go_back "$good"
    echo "  $APP_NOTE"
  fi
}

check_dir
if [ "$CHECK_ONLY" -eq 1 ]; then echo "OK: $DIR ist als Demo-Ordner zulässig"; exit 0; fi

[ "$(id -u)" -eq 0 ] || fail "Bitte mit sudo starten: sudo bash $0"
command -v git >/dev/null || fail "git fehlt (Ubuntu/Debian: apt install -y git)"
command -v curl >/dev/null || fail "curl fehlt (Ubuntu/Debian: apt install -y curl)"
command -v tar >/dev/null || fail "tar fehlt"

repair

say "Zugang zu GitHub prüfen (nur lesen)"
ensure_access
echo "  ok"
if [ "$ACCESS_ONLY" -eq 1 ]; then echo "  Zugang steht. An der App wurde nichts verändert."; exit 0; fi

command -v node >/dev/null || fail "Node.js fehlt (mindestens Version 22.13)"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]')
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
  fail "Node.js $(node -v) ist zu alt – mindestens 22.13 nötig"
fi
NODE_BIN=$(command -v node)

say "Vorhandene ForHuman-Dienste (nur zur Info, werden nicht verändert)"
systemctl list-units --type=service --all --no-pager 2>/dev/null | grep -iE 'forhuman|academy|akademie' || echo "  (keine gefunden)"

if command -v ss >/dev/null && ss -ltn "( sport = :$PORT )" 2>/dev/null | grep -q LISTEN && ! systemctl is-active --quiet "$SERVICE"; then
  fail "Port $PORT ist schon belegt (anderer Dienst). Anderen Port wählen: sudo DEMO_PORT=3002 bash $0"
fi

say "Systembenutzer fhdemo"
id fhdemo >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin fhdemo
echo "  ok"

say "Quelle holen (GitHub main) – nur in $DIR/repo"
if [ ! -d "$DIR" ]; then
  # Ordner samt Marker erst daneben fertig machen, dann in einem Schritt umbenennen:
  # so gibt es auch bei einem Abbruch nie einen Demo-Ordner ohne Marker.
  NEW_DIR=$(mktemp -d "$(dirname "$DIR")/.forhuman-demo-neu.XXXXXX"); TMP_FILES+=("$NEW_DIR")
  chmod 0755 "$NEW_DIR"
  printf '%s\nNicht von Hand ändern – wird von scripts/demo-update.sh verwaltet.\n' "$MARKER_TEXT" > "$NEW_DIR/.forhuman-demo"
  mv -T -- "$NEW_DIR" "$DIR"
fi
if git --git-dir="$DIR/repo/.git" rev-parse --verify --quiet 'refs/remotes/origin/main^{commit}' >/dev/null 2>&1; then
  git -C "$DIR/repo" remote set-url origin "$REPO"
  git -C "$DIR/repo" fetch --quiet origin main
else
  # erster Lauf, oder ein früherer Klon wurde abgebrochen: vollständig daneben holen, dann einsetzen
  rm -rf -- "$DIR/.repo-neu"
  git clone --quiet --no-checkout --branch main "$REPO" "$DIR/.repo-neu"
  rm -rf -- "$DIR/repo"
  mv -T -- "$DIR/.repo-neu" "$DIR/repo"
fi
SHA=$(git -C "$DIR/repo" rev-parse origin/main)
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || fail "Unerwarteter Stand: $SHA"
echo "  Stand: ${SHA:0:7} $(git -C "$DIR/repo" log -1 --format='%s' "$SHA" | cut -c1-80)"

REL="$DIR/releases/$SHA"
NEW_REL=0
if [ ! -d "$REL" ]; then
  say "Neues Release auspacken: releases/${SHA:0:7}"
  mkdir -p "$DIR/releases"
  TMP_REL="$DIR/releases/.tmp-$SHA"
  rm -rf -- "$TMP_REL"
  mkdir "$TMP_REL"
  git -C "$DIR/repo" archive "$SHA" | tar -x -C "$TMP_REL"
  chown -R root:root -- "$TMP_REL"
  mv -T -- "$TMP_REL" "$REL"
  NEW_REL=1
fi
# auch früher mit umask 077 angelegte Ordner für den Demo-Benutzer lesbar machen (nur lesen, nie schreiben)
chmod 0755 "$DIR" "$DIR/releases"
chmod -R u=rwX,go=rX -- "$REL"

if [ "$RUN_TESTS" -eq 1 ]; then
  say "Automatische Tests im neuen Release (vor dem Umschalten)"
  TEST_LOG=$(mktemp); TMP_FILES+=("$TEST_LOG")
  # Format fest vorgeben: ohne Angabe schreibt Node 22 „# pass“, Node 24 aber „ℹ pass“
  if ! ( cd "$REL" && sudo -u fhdemo env HOME=/tmp "$NODE_BIN" --no-warnings --test --test-reporter=tap test/*.test.js > "$TEST_LOG" 2>&1 ); then
    tail -n 20 "$TEST_LOG"
    [ "$NEW_REL" -eq 1 ] && rm -rf -- "$REL"
    fail "Tests fehlgeschlagen. $APP_NOTE"
  fi
  grep -E '^# (pass|fail)' "$TEST_LOG" || true
fi

PREV=$(readlink "$DIR/current" 2>/dev/null || true)
# Merker noch da (siehe repair): „current“ taugt nur als Rückfall, wenn es genau der notierte geprüfte Stand ist
if [ -e "$FALLBACK" ] && { [ ! -d "$PREV" ] || [ "$PREV" != "$(head -n1 "$FALLBACK")" ]; }; then PREV=""; fi
printf '%s\n' "$PREV" > "$FALLBACK.neu"
mv -T -- "$FALLBACK.neu" "$FALLBACK"
say "Umschalten auf ${SHA:0:7}${PREV:+ (vorher ${PREV##*/})}"
ln -sfn "$REL" "$DIR/.current-new"
mv -T -- "$DIR/.current-new" "$DIR/current"

if [ "$PUBLIC" -eq 1 ]; then HOST=0.0.0.0; else HOST=127.0.0.1; fi
cat > "$UNIT_TARGET/$SERVICE.service" <<UNIT
[Unit]
Description=ForHuman Academy DEMO (nur erfundene Daten, Arbeitsspeicher)
After=network.target

[Service]
User=fhdemo
WorkingDirectory=$DIR/current
Environment=DEMO_MODE=1
Environment=PORT=$PORT
Environment=HOST=$HOST
Environment=NODE_ENV=production
ExecStart=$NODE_BIN --no-warnings server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadOnlyPaths=$DIR

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet "$SERVICE"
systemctl restart "$SERVICE"

say "Schnelltest"
if ! smoke; then
  journalctl -u "$SERVICE" -n 30 --no-pager || true
  if [ -d "$PREV" ]; then say "Zurückschalten auf ${PREV##*/}"; else PREV=""; fi
  go_back "$PREV"
  fail "Schnelltest fehlgeschlagen – neuer Stand ${SHA:0:7} ist NICHT aktiv. $APP_NOTE"
fi
rm -f -- "$FALLBACK"

# alte Releases aufräumen (nur 40-stellige Commit-Ordner in $DIR/releases, die letzten 3 bleiben)
while IFS= read -r o; do
  [ -n "$o" ] && [ "$o" != "$REL" ] && [ "$o" != "$PREV" ] && rm -rf -- "$o"
done < <(find "$DIR/releases" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9a-f]{40}' -printf '%T@ %p\n' | sort -rn | awk 'NR>3 {print $2}')

say "Fertig – Demo läuft (Stand ${SHA:0:7})"
if [ "$PUBLIC" -eq 1 ]; then
  IP=$(curl -fsS --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
  cat <<TXT
  Adresse (Handy und Computer):   http://$IP:$PORT
  ACHTUNG: öffentlich ohne Passwort erreichbar – nur erfundene Daten. Port $PORT ggf. freigeben (sudo ufw allow $PORT/tcp).
  Besser: https mit Passwort, siehe docs/DEMO-SERVER.md (dann ohne --public neu starten).
TXT
else
  cat <<TXT
  Die Demo läuft nur intern auf 127.0.0.1:$PORT (nicht öffentlich).
  Zugang fürs Handy: https-Adresse mit Passwort einrichten – Schritt 4 in docs/DEMO-SERVER.md.
  Schnell am Computer testen (ohne Freigabe):  ssh -L $PORT:127.0.0.1:$PORT BENUTZER@SERVER   →  dann http://localhost:$PORT
TXT
fi
echo "  Dienst: $SERVICE   (Status: systemctl status $SERVICE)"
