#!/usr/bin/env bash
# Sicherheitsprüfung des Quelltexts mit Semgrep (semgrep==1.190.0). Rot, sobald ein Befund offen ist.
# Ausgenommen, jeweils mit eigenem Nachweis:
#  html-in-template-string  Die Oberfläche baut HTML aus Vorlagen; fremde Texte laufen durch esc() → e2e/einschleusen.mjs prüft die Hauptseiten, Störungsverlauf, Akten, POS-Vorschau und Fehlermeldung
#  javascript-confirm       Rückfragen im Browser sind gewollt
#  github-actions-mutable-action-tag  nur offizielle GitHub-Aktionen, Rechte der CI: nur lesen
set -euo pipefail
cd "$(dirname "$0")/.."
RULES="${SEMGREP_RULES_DIR:-$(mktemp -d)}"
if [ ! -d "$RULES/javascript" ]; then
  git -C "$RULES" init -q
  git -C "$RULES" config core.sparseCheckout true
  printf 'javascript/\ngeneric/secrets/\nyaml/github-actions/\n' > "$RULES/.git/info/sparse-checkout"
  git -C "$RULES" fetch -q --depth 1 --filter=blob:none https://github.com/semgrep/semgrep-rules 58d30412abfcfc47500ad2c6ffd5915741b18916
  git -C "$RULES" checkout -q FETCH_HEAD
fi
P="$(echo "$RULES" | sed 's#^/##; s#/#.#g')"
semgrep scan --metrics=off --disable-version-check --error --severity ERROR --severity WARNING \
  --config "$RULES/javascript" --config "$RULES/generic/secrets" --config "$RULES/yaml/github-actions" \
  $(cd "$RULES" && grep -rlE 'id: (html-in-template-string|javascript-confirm|github-actions-mutable-action-tag)$' --include=*.yaml --include=*.yml . | sed "s#^\./##" | while read -r f; do
      d="$(dirname "$f" | tr / .)"; for id in html-in-template-string javascript-confirm github-actions-mutable-action-tag; do grep -q "id: $id\$" "$f" && echo "--exclude-rule $P.$d.$id"; done; done) \
  server public shared scripts .github
