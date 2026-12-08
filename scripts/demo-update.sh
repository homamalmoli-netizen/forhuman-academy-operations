#!/usr/bin/env bash
# ForHuman Academy – isolierte DEMO auf dem eigenen Server installieren oder aktualisieren.
#
#   sudo bash demo-update.sh            # installieren/aktualisieren + Schnelltest
#   sudo bash demo-update.sh --tests    # zusätzlich alle automatischen Tests (ca. 1–2 Minuten)
#
# Sicherheit:
#   - eigener Ordner /opt/forhuman-academy-demo (frischer Stand von GitHub main), eigener Dienst forhuman-academy-demo
#   - DEMO_MODE=1: Datenbank nur im Arbeitsspeicher, nur erfundene Daten, Neustart setzt alles zurück
#   - fasst KEINE Produktionsdatenbank, KEINEN anderen Dienst und KEIN Kassensystem (POS) an
#   - läuft als eigener Systembenutzer ohne Login (fhdemo)
set -euo pipefail

REPO="https://github.com/homamalmoli-netizen/forhuman-academy-operations.git"
DIR="${DEMO_DIR:-/opt/forhuman-academy-demo}"
SERVICE="forhuman-academy-demo"
PORT="${DEMO_PORT:-3001}"
RUN_TESTS=0
[ "${1:-}" = "--tests" ] && RUN_TESTS=1

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mFEHLER: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Bitte mit sudo starten: sudo bash $0"
command -v git >/dev/null || fail "git fehlt (Ubuntu/Debian: apt install -y git)"
command -v curl >/dev/null || fail "curl fehlt (Ubuntu/Debian: apt install -y curl)"
command -v node >/dev/null || fail "Node.js fehlt (mindestens Version 22.13)"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]')
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
  fail "Node.js $(node -v) ist zu alt – mindestens 22.13 nötig"
fi
NODE_BIN=$(command -v node)

say "Vorhandene ForHuman-Dienste (nur zur Info, werden nicht verändert)"
systemctl list-units --type=service --all --no-pager 2>/dev/null | grep -iE 'forhuman|academy|akademie' || echo "  (keine gefunden)"

# Port darf nicht von einem fremden Dienst belegt sein
if command -v ss >/dev/null && ss -ltn "( sport = :$PORT )" 2>/dev/null | grep -q LISTEN; then
  if ! systemctl is-active --quiet "$SERVICE"; then
    fail "Port $PORT ist schon belegt (anderer Dienst). Anderen Port wählen: sudo DEMO_PORT=3002 bash $0"
  fi
fi

say "Systembenutzer fhdemo"
id fhdemo >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin fhdemo
echo "  ok"

say "Programmstand von GitHub (main) nach $DIR"
if [ -d "$DIR/.git" ]; then
  # eigener Demo-Ordner: er spiegelt immer genau GitHub main (hier wird nie von Hand gearbeitet)
  git -C "$DIR" fetch --quiet origin main
  git -C "$DIR" checkout --quiet -B main origin/main
  git -C "$DIR" reset --quiet --hard origin/main
else
  [ -e "$DIR" ] && fail "$DIR existiert, ist aber kein Git-Ordner – bitte prüfen oder DEMO_DIR=... setzen"
  git clone --quiet --branch main "$REPO" "$DIR"
fi
chown -R root:root "$DIR"
chmod -R go-w "$DIR"
echo "  Stand: $(git -C "$DIR" log -1 --format='%h %s' | cut -c1-90)"

if [ "$RUN_TESTS" -eq 1 ]; then
  say "Automatische Tests (eigene Test-Datenbanken, nichts Produktives)"
  ( cd "$DIR" && sudo -u fhdemo env HOME=/tmp "$NODE_BIN" --no-warnings --test test/*.test.js 2>&1 | tail -n 8 ) || fail "Tests fehlgeschlagen – Demo wurde nicht neu gestartet"
fi

say "Dienst $SERVICE (DEMO_MODE=1, Port $PORT)"
cat > "/etc/systemd/system/$SERVICE.service" <<UNIT
[Unit]
Description=ForHuman Academy DEMO (nur erfundene Daten, Arbeitsspeicher)
After=network.target

[Service]
User=fhdemo
WorkingDirectory=$DIR
Environment=DEMO_MODE=1
Environment=PORT=$PORT
Environment=HOST=0.0.0.0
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
ok=0
for _ in $(seq 1 20); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" && { ok=1; break; }; sleep 1; done
[ "$ok" -eq 1 ] || { journalctl -u "$SERVICE" -n 30 --no-pager; fail "Demo antwortet nicht"; }
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT
check() { # Beschreibung, Rolle, Pfad
  if curl -fsS -c "$JAR" -b "$JAR" -H 'x-fh-request: 1' -H 'content-type: application/json' -d "{\"persona\":\"$2\"}" "http://127.0.0.1:$PORT/api/demo/session" >/dev/null \
    && curl -fsS -b "$JAR" -H 'x-fh-request: 1' "http://127.0.0.1:$PORT$3" >/dev/null; then echo "  ✓ $1"; else echo "  ✗ $1"; return 1; fi
}
FAILS=0
check "Anmeldung Mitarbeiter"                employee_halle "/api/me"                       || FAILS=$((FAILS+1))
check "Aufgaben (Mitarbeiter)"               employee_halle "/api/tasks/overview?branch=1"  || FAILS=$((FAILS+1))
check "Akademie Deutsch"                     employee_halle "/api/train?branch=1&lang=de"   || FAILS=$((FAILS+1))
check "Akademie Arabisch"                    employee_halle "/api/train?branch=1&lang=ar"   || FAILS=$((FAILS+1))
check "Abschlussprüfung (Status)"            employee_halle "/api/train/final?branch=1"     || FAILS=$((FAILS+1))
check "Leitung: Nachbestellliste"            manager_halle  "/api/stock/reorder?branch=1"   || FAILS=$((FAILS+1))
check "Leitung: Lagerbestand & Reichweite"   manager_halle  "/api/stock/overview?branch=1"  || FAILS=$((FAILS+1))
check "Betreiber: Material"                  admin          "/api/materials"                || FAILS=$((FAILS+1))
check "Betreiber: Medienverwaltung"          admin          "/api/admin/media-library"      || FAILS=$((FAILS+1))
[ "$FAILS" -eq 0 ] || { journalctl -u "$SERVICE" -n 30 --no-pager; fail "$FAILS Schnelltest(s) fehlgeschlagen"; }

IP=$(curl -fsS --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
say "Fertig – Demo läuft"
cat <<TXT
  Adresse (Handy und Computer):   http://$IP:$PORT
  Dienst:                         $SERVICE   (Status: systemctl status $SERVICE)
  Daten:                          nur erfunden, im Arbeitsspeicher – Neustart setzt alles zurück
  Anmeldung:                      eine Rolle antippen (Betreiber, Leitung, Trainer, Mitarbeiter, Fahrer) – kein Passwort

  Wenn die Adresse nicht öffnet: Port $PORT in der Firewall freigeben
    ufw:     sudo ufw allow $PORT/tcp
    Hoster:  im Kundenmenü (z. B. STRATO „Firewall“) TCP $PORT erlauben
  Schöne Adresse mit https (z. B. demo.forhumanfriedchicken.org): siehe docs/DEMO-SERVER.md
TXT
