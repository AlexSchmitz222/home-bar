#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Startet Home Bar in einer verschachtelten, abgeschotteten GNOME Shell.
#
# Eigener Session-Bus, eigenes XDG_RUNTIME_DIR, eigene Einstellungen (dconf),
# eigener Datenordner und eigener Test-Schlüsselbund unter ~/.cache/home-bar-devshell.
# Die echte Sitzung, ihre Extensions-Liste und ihr Schlüsselbund bleiben unberührt.
# Der Test-Schlüsselbund hat kein Passwort; mit --reset wird alles gelöscht.
#
#   tools/devshell.sh            Shell starten, Einstellungen öffnen
#   tools/devshell.sh --reset    Testzustand löschen
#   HOME_BAR_DEBUG=open tools/devshell.sh   Menü nach dem Laden aufklappen (für tools/screenshot.js)
#   HOME_BAR_DEBUG=quick tools/devshell.sh  Schnelleinstellungen mit dem Raum-Menü aufklappen
#   source ~/.cache/home-bar-devshell/env   Werkzeuge (gsettings, gnome-extensions)
#                                           gegen die Test-Shell laufen lassen
#
# Benötigt /usr/libexec/mutter-devkit (Debian/Ubuntu: mutter-dev-bin).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE="${HOME_BAR_DEVSHELL:-$HOME/.cache/home-bar-devshell}"
UUID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$DIR/extension/metadata.json")"

if [[ "${1:-}" == "--reset" ]]; then
    rm -rf "$STATE"
    echo "Testzustand gelöscht: $STATE"
    exit 0
fi

if [[ "${1:-}" != "--inner" ]]; then
    [[ -x /usr/libexec/mutter-devkit ]] ||
        echo "Hinweis: mutter-devkit fehlt (Paket mutter-dev-bin) – die Shell läuft dann unsichtbar." >&2

    # Fenster der Test-Shell auf dem echten Desktop anzeigen (absoluter Socket-Pfad,
    # weil XDG_RUNTIME_DIR gleich umgebogen wird)
    REAL_RUNTIME="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    if [[ -n "${WAYLAND_DISPLAY:-}" && "$WAYLAND_DISPLAY" != /* ]]; then
        export WAYLAND_DISPLAY="$REAL_RUNTIME/$WAYLAND_DISPLAY"
    fi

    # Aus einem Snap (z. B. VS Code) gestartet? Dessen Schema- und Modulpfade
    # passen nicht zur System-Shell und lassen sie beim Start abstürzen.
    unset GSETTINGS_SCHEMA_DIR GIO_MODULE_DIR GTK_PATH GTK_EXE_PREFIX GTK_IM_MODULE_FILE \
        GDK_PIXBUF_MODULE_FILE GDK_PIXBUF_MODULEDIR LOCPATH GIO_LAUNCHED_DESKTOP_FILE \
        GIO_LAUNCHED_DESKTOP_FILE_PID
    while IFS='=' read -r name _; do unset "$name"; done < <(env | grep -E '^SNAP')
    export XDG_DATA_DIRS=/usr/local/share:/usr/share

    # WICHTIG: vor dbus-run-session setzen, damit auch die per D-Bus gestarteten
    # Dienste (dconf-service, gnome-keyring) nur den Testzustand sehen.
    mkdir -p "$STATE"/{config,data,cache,runtime}
    chmod 700 "$STATE" "$STATE/runtime"
    export XDG_CONFIG_HOME="$STATE/config"
    export XDG_DATA_HOME="$STATE/data"
    export XDG_CACHE_HOME="$STATE/cache"
    export XDG_RUNTIME_DIR="$STATE/runtime"
    # mutter-devkit überträgt das Bild per PipeWire – nur diese Sockets teilen
    for sock in pipewire-0 pipewire-0-manager; do
        [[ -S "$REAL_RUNTIME/$sock" ]] && ln -sfn "$REAL_RUNTIME/$sock" "$XDG_RUNTIME_DIR/$sock"
    done
    export GSETTINGS_BACKEND=dconf
    unset DBUS_SESSION_BUS_ADDRESS GNOME_KEYRING_CONTROL SSH_AUTH_SOCK

    glib-compile-schemas "$DIR/extension/schemas"
    echo "Log: $STATE/shell.log"
    exec dbus-run-session -- "$0" --inner
fi

# ---- ab hier innerhalb des eigenen Session-Busses

# Sicherheitsnetz: nie gegen die echte Sitzung schreiben
case "$XDG_CONFIG_HOME:$XDG_RUNTIME_DIR" in
    "$STATE/config:$STATE/runtime") ;;
    *) echo "Abbruch: Testumgebung nicht abgeschottet" >&2; exit 1 ;;
esac

# Umgebung für Werkzeuge außerhalb (gsettings, gnome-extensions, gdbus)
cat >"$STATE/env" <<EOF
unset GSETTINGS_SCHEMA_DIR GIO_MODULE_DIR
export DBUS_SESSION_BUS_ADDRESS='$DBUS_SESSION_BUS_ADDRESS'
export XDG_CONFIG_HOME='$XDG_CONFIG_HOME' XDG_DATA_HOME='$XDG_DATA_HOME'
export XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_RUNTIME_DIR='$XDG_RUNTIME_DIR'
export XDG_DATA_DIRS='$XDG_DATA_DIRS' GSETTINGS_BACKEND=dconf
EOF

mkdir -p "$XDG_DATA_HOME/gnome-shell/extensions"
ln -sfn "$DIR/extension" "$XDG_DATA_HOME/gnome-shell/extensions/$UUID"

# Test-Schlüsselbund „login“ mit festem Passwort anlegen bzw. entsperren und als
# Standard setzen – sonst fragt die Test-Shell beim ersten Speichern nach einem
# neuen Schlüsselbund und beim nächsten Start nach dessen Passwort.
KEYRINGS="$XDG_DATA_HOME/keyrings"
mkdir -p "$KEYRINGS" && chmod 700 "$KEYRINGS"
eval "$(printf 'home-bar-devshell' | gnome-keyring-daemon --unlock --components=secrets)"
printf 'login' >"$KEYRINGS/default"
export GNOME_KEYRING_CONTROL

gsettings set org.gnome.shell enabled-extensions "['$UUID']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'

# Einstellungen öffnen, sobald die Extension läuft (nicht im Screenshot-Modus,
# sonst schließt das Fenster das aufgeklappte Menü)
[[ "${HOME_BAR_DEBUG:-}" == open || "${HOME_BAR_DEBUG:-}" == quick ]] || (
    for _ in $(seq 60); do
        sleep 1
        if gnome-extensions info "$UUID" 2>/dev/null | grep -q 'ACTIVE'; then
            gnome-extensions prefs "$UUID" || true
            break
        fi
    done
) &

export HOME_BAR_DEBUG="${HOME_BAR_DEBUG:-1}"
exec gnome-shell --devkit >"$STATE/shell.log" 2>&1
