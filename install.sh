#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Installiert Home Hub als Symlink, damit Änderungen im Repo direkt greifen.
# Kann beliebig oft erneut ausgeführt werden.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$DIR/extension/metadata.json")"
EXT_LINK="$HOME/.local/share/gnome-shell/extensions/$UUID"

echo "→ Abhängigkeit prüfen (libsecret-Typelib)"
if ! gjs -c "imports.gi.versions.Secret = '1'; imports.gi.Secret" 2>/dev/null; then
    echo "  Fehlt: bitte gir1.2-secret-1 (Debian/Ubuntu) bzw. libsecret (Fedora/Arch) installieren" >&2
    exit 1
fi

echo "→ Einstellungs-Schema kompilieren"
glib-compile-schemas "$DIR/extension/schemas"

echo "→ Extension verlinken: $EXT_LINK"
mkdir -p "$(dirname "$EXT_LINK")"
ln -sfn "$DIR/extension" "$EXT_LINK"

echo
echo "Fertig. Unter Wayland einmal ab- und anmelden, dann:"
echo "  gnome-extensions enable $UUID"
echo "  gnome-extensions prefs $UUID"
