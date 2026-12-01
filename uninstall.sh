#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$DIR/extension/metadata.json")"
TARGET="$HOME/.local/share/gnome-shell/extensions/$UUID"

gnome-extensions disable "$UUID" 2>/dev/null || true
if [[ -L "$TARGET" ]]; then
    rm "$TARGET"                        # Entwicklungs-Symlink (nie dem Link folgen)
elif [[ -d "$TARGET" ]]; then
    gnome-extensions uninstall "$UUID" 2>/dev/null || rm -rf "$TARGET"
fi
echo "Entfernt. Der Token bleibt im Schlüsselbund (Seahorse: „Home Assistant Token (Home Hub)“)."
