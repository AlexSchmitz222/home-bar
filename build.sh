#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Packt, installiert oder veröffentlicht Home Bar.
#
#   ./build.sh            ZIP nach dist/ packen
#   ./build.sh install    packen und für diesen Benutzer installieren (ersetzt einen Dev-Symlink)
#   ./build.sh release    ZIP nach releases/<uuid>-v<version>.shell-extension.zip (überschreibt nie)
#   ./build.sh test       node-Tests des Kerns + Smoke-Test der Einstellungen
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
MODE="${1:-pack}"

# Aus einem Snap (z. B. VS Code) gestartet? Dessen Schema-Pfad stört gsettings/gjs.
unset GSETTINGS_SCHEMA_DIR

meta() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' extension/metadata.json "$1"; }
UUID="$(meta uuid)"
VERSION="$(meta version)"
ZIP="dist/$UUID.shell-extension.zip"

translations() {
    python3 tools/i18n.py compile >/dev/null   # po/*.po → extension/locale/<sprache>/LC_MESSAGES/*.mo
}

run_tests() {
    echo "→ Tests"
    python3 tools/i18n.py check               # jede Übersetzung vollständig?
    translations
    glib-compile-schemas extension/schemas
    node --test tests/
    GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/prefs_smoke.js
}

pack() {
    echo "→ Packen ($UUID v$VERSION)"
    mkdir -p dist
    glib-compile-schemas extension/schemas
    translations
    gnome-extensions pack extension --force --out-dir=dist \
        --extra-source=lib --extra-source=ui --extra-source=locale
    # Kontrolle: alle Module drin, keine Entwicklungsreste
    local missing=0
    for f in $(cd extension && find lib ui locale -name '*.js' -o -name '*.mo'); do
        unzip -l "$ZIP" "$f" >/dev/null || { echo "  fehlt im ZIP: $f" >&2; missing=1; }
    done
    [[ $missing == 0 ]] || exit 1
    echo "  $ZIP"
}

case "$MODE" in
pack)
    pack
    ;;
test)
    run_tests
    ;;
install)
    run_tests
    pack
    TARGET="$HOME/.local/share/gnome-shell/extensions/$UUID"
    if [[ -L "$TARGET" ]]; then
        # Nur den Link entfernen – nie dem Link ins Repo folgen
        echo "→ Entwicklungs-Symlink entfernen: $TARGET"
        rm "$TARGET"
    fi
    echo "→ Installieren"
    gnome-extensions install --force "$ZIP"
    echo
    echo "Installiert nach $TARGET"
    echo "Unter Wayland einmal ab- und wieder anmelden, dann:"
    echo "  gnome-extensions enable $UUID"
    echo "  gnome-extensions prefs $UUID     # URL und Token eintragen"
    ;;
release)
    run_tests
    OUT="releases/$UUID-v$VERSION.shell-extension.zip"
    if [[ -e "$OUT" ]]; then
        echo "$OUT existiert schon – für ein neues Release \"version\" in extension/metadata.json hochzählen." >&2
        exit 1
    fi
    pack
    mkdir -p releases
    cp "$ZIP" "$OUT"
    echo "→ Release: $OUT"
    ;;
*)
    echo "Unbekannter Modus: $MODE (pack | install | release | test)" >&2
    exit 1
    ;;
esac
