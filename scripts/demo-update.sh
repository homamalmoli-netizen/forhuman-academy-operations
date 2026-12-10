#!/usr/bin/env bash
# ForHuman Academy – isolierte DEMO auf dem eigenen Server installieren oder aktualisieren.
#
#   sudo bash demo-update.sh                  # installieren/aktualisieren, nur lokal erreichbar (127.0.0.1)
#   sudo bash demo-update.sh --tests          # vorher alle automatischen Tests im neuen Release
#   sudo bash demo-update.sh --public         # ausdrücklich öffentlich auf Port 3001 (nur erfundene Daten!)
#   bash demo-update.sh --check-path          # nur den Zielordner prüfen (ohne root, ändert nichts)
#
# Sicherheit:
#   - arbeitet NUR in einem eigenen, markierten Demo-Ordner (Standard /opt/forhuman-academy-demo):
#     Name muss mit „forhuman-academy-demo“ beginnen, kein Symlink, kein „..“, Marker-Datei + richtige GitHub-Quelle,
#     von keinem anderen systemd-Dienst benutzt. Sonst Abbruch, bevor irgendetwas verändert wird.
#   - jeder Stand wird in releases/<commit> ausgepackt, dort getestet und erst danach umgeschaltet;
#     schlägt der Schnelltest fehl, wird automatisch auf den vorigen Stand zurückgeschaltet.
#   - DEMO_MODE=1: Datenbank nur im Arbeitsspeicher, nur erfundene Daten. Keine Produktionsdatenbank, kein POS.
#   - Standard nur 127.0.0.1 (Zugriff per https-Proxy mit Passwort, siehe docs/DEMO-SERVER.md); öffentlich nur mit --public.
set -euo pipefail

REPO="https://github.com/homamalmoli-netizen/forhuman-academy-operations.git"
DIR="${DEMO_DIR:-/opt/forhuman-academy-demo}"
SERVICE="forhuman-academy-demo"
PORT="${DEMO_PORT:-3001}"
MARKER_TEXT="forhuman-academy-demo v2"
UNIT_DIRS="${DEMO_UNIT_DIRS:-/etc/systemd/system /lib/systemd/system /usr/lib/systemd/system}"
RUN_TESTS=0; PUBLIC=0; CHECK_ONLY=0
for a in "$@"; do
  case "$a" in
    --tests) RUN_TESTS=1 ;;
    --public) PUBLIC=1 ;;
    --check-path) CHECK_ONLY=1 ;;
    *) echo "Unbekannte Option: $a" >&2; exit 2 ;;
  esac
done

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mFEHLER: %s\033[0m\n' "$*" >&2; exit 1; }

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
    if [ ! -d "$DIR/repo/.git" ] || [ -L "$DIR/repo" ]; then fail "$DIR/repo fehlt oder ist ein Symlink – abgelehnt"; fi
    local origin
    origin=$(git -C "$DIR/repo" config --get remote.origin.url || true)
    [ "$origin" = "$REPO" ] || fail "Fremde Quelle in $DIR/repo ($origin) – abgelehnt"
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

check_dir
if [ "$CHECK_ONLY" -eq 1 ]; then echo "OK: $DIR ist als Demo-Ordner zulässig"; exit 0; fi

[ "$(id -u)" -eq 0 ] || fail "Bitte mit sudo starten: sudo bash $0"
command -v git >/dev/null || fail "git fehlt (Ubuntu/Debian: apt install -y git)"
command -v curl >/dev/null || fail "curl fehlt (Ubuntu/Debian: apt install -y curl)"
command -v tar >/dev/null || fail "tar fehlt"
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
  mkdir -m 0755 "$DIR"
  printf '%s\nNicht von Hand ändern – wird von scripts/demo-update.sh verwaltet.\n' "$MARKER_TEXT" > "$DIR/.forhuman-demo"
  git clone --quiet --no-checkout --branch main "$REPO" "$DIR/repo"
else
  git -C "$DIR/repo" fetch --quiet origin main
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
  chown -R root:root -- "$TMP_REL"; chmod -R go-w -- "$TMP_REL"
  mv -T -- "$TMP_REL" "$REL"
  NEW_REL=1
fi

if [ "$RUN_TESTS" -eq 1 ]; then
  say "Automatische Tests im neuen Release (vor dem Umschalten)"
  if ! ( cd "$REL" && sudo -u fhdemo env HOME=/tmp "$NODE_BIN" --no-warnings --test test/*.test.js > /tmp/fh-demo-tests.log 2>&1 ); then
    tail -n 20 /tmp/fh-demo-tests.log
    [ "$NEW_REL" -eq 1 ] && rm -rf -- "$REL"
    fail "Tests fehlgeschlagen – die laufende Demo bleibt unverändert"
  fi
  grep -E '^# (pass|fail)' /tmp/fh-demo-tests.log || true
fi

PREV=$(readlink "$DIR/current" 2>/dev/null || true)
say "Umschalten auf ${SHA:0:7}${PREV:+ (vorher ${PREV##*/})}"
ln -sfn "$REL" "$DIR/.current-new"
mv -T -- "$DIR/.current-new" "$DIR/current"

if [ "$PUBLIC" -eq 1 ]; then HOST=0.0.0.0; else HOST=127.0.0.1; fi
cat > "/etc/systemd/system/$SERVICE.service" <<UNIT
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

smoke() {
  local ok=0 _ jar fails=0
  for _ in $(seq 1 20); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" && { ok=1; break; }; sleep 1; done
  [ "$ok" -eq 1 ] || { echo "  ✗ Demo antwortet nicht"; return 1; }
  jar=$(mktemp)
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

say "Schnelltest"
if ! smoke; then
  journalctl -u "$SERVICE" -n 30 --no-pager || true
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    say "Zurückschalten auf ${PREV##*/}"
    ln -sfn "$PREV" "$DIR/.current-new"; mv -T -- "$DIR/.current-new" "$DIR/current"
    systemctl restart "$SERVICE"
    if smoke; then echo "  vorheriger Stand läuft wieder"; else echo "  ACHTUNG: auch der vorherige Stand antwortet nicht"; fi
  else
    systemctl stop "$SERVICE" || true
  fi
  fail "Schnelltest fehlgeschlagen – neuer Stand ${SHA:0:7} ist NICHT aktiv"
fi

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
