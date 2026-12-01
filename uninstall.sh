#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$DIR/extension/metadata.json")"

gnome-extensions disable "$UUID" 2>/dev/null || true
rm -f "$HOME/.local/share/gnome-shell/extensions/$UUID"
echo "Entfernt. Der Token bleibt im Schlüsselbund (Seahorse: „Home Assistant Token (Home Hub)“)."
