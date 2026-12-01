#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Installiert Home Hub für diesen Benutzer.
#
#   ./install.sh          gepackt installieren (empfohlen, siehe build.sh install)
#   ./install.sh --dev    als Symlink aufs Repo – nur zum Entwickeln
#
# Kann beliebig oft erneut ausgeführt werden.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$DIR/extension/metadata.json")"
TARGET="$HOME/.local/share/gnome-shell/extensions/$UUID"
unset GSETTINGS_SCHEMA_DIR

echo "→ Abhängigkeit prüfen (libsecret-Typelib)"
if ! gjs -c "imports.gi.versions.Secret = '1'; imports.gi.Secret" 2>/dev/null; then
    echo "  Fehlt: bitte gir1.2-secret-1 (Debian/Ubuntu) bzw. libsecret (Fedora/Arch) installieren" >&2
    exit 1
fi

if [[ "${1:-}" != "--dev" ]]; then
    exec "$DIR/build.sh" install
fi

echo "→ Einstellungs-Schema kompilieren"
glib-compile-schemas "$DIR/extension/schemas"

if [[ -e "$TARGET" && ! -L "$TARGET" ]]; then
    echo "  $TARGET ist eine gepackte Installation – erst ./uninstall.sh" >&2
    exit 1
fi
echo "→ Extension verlinken: $TARGET"
mkdir -p "$(dirname "$TARGET")"
ln -sfn "$DIR/extension" "$TARGET"

echo
echo "Fertig (Entwicklungsmodus). Unter Wayland einmal ab- und anmelden, dann:"
echo "  gnome-extensions enable $UUID"
echo "  gnome-extensions prefs $UUID"
echo "Zum Testen ohne Abmelden: tools/devshell.sh"
