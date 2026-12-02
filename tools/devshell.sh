#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Runs Home Bar in a nested, isolated GNOME Shell.
#
# Own session bus, own XDG_RUNTIME_DIR, own settings (dconf), own data folder and
# own test keyring under ~/.cache/home-bar-devshell. The real session, its list of
# extensions and its keyring stay untouched. The test keyring has a fixed password;
# --reset deletes everything.
#
#   tools/devshell.sh            start the shell, open the preferences
#   tools/devshell.sh --reset    delete the test state
#   HOME_BAR_DEBUG=open tools/devshell.sh   open the menu after loading (for tools/screenshot.js)
#   HOME_BAR_DEBUG=quick tools/devshell.sh  open Quick Settings with the room menu
#   source ~/.cache/home-bar-devshell/env   run tools (gsettings, gnome-extensions)
#                                           against the test shell
#
# Needs /usr/libexec/mutter-devkit (Debian/Ubuntu: mutter-dev-bin).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE="${HOME_BAR_DEVSHELL:-$HOME/.cache/home-bar-devshell}"
UUID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$DIR/extension/metadata.json")"

if [[ "${1:-}" == "--reset" ]]; then
    rm -rf "$STATE"
    echo "Test state deleted: $STATE"
    exit 0
fi

if [[ "${1:-}" != "--inner" ]]; then
    [[ -x /usr/libexec/mutter-devkit ]] ||
        echo "Note: mutter-devkit is missing (package mutter-dev-bin) – the shell will run invisibly." >&2

    # Show the test shell's window on the real desktop (absolute socket path,
    # because XDG_RUNTIME_DIR is redirected below)
    REAL_RUNTIME="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    if [[ -n "${WAYLAND_DISPLAY:-}" && "$WAYLAND_DISPLAY" != /* ]]; then
        export WAYLAND_DISPLAY="$REAL_RUNTIME/$WAYLAND_DISPLAY"
    fi

    # Started from a snap (e.g. VS Code)? Its schema and module paths do not fit
    # the system shell and make it crash on start.
    unset GSETTINGS_SCHEMA_DIR GIO_MODULE_DIR GTK_PATH GTK_EXE_PREFIX GTK_IM_MODULE_FILE \
        GDK_PIXBUF_MODULE_FILE GDK_PIXBUF_MODULEDIR LOCPATH GIO_LAUNCHED_DESKTOP_FILE \
        GIO_LAUNCHED_DESKTOP_FILE_PID
    while IFS='=' read -r name _; do unset "$name"; done < <(env | grep -E '^SNAP')
    export XDG_DATA_DIRS=/usr/local/share:/usr/share

    # IMPORTANT: set these before dbus-run-session, so services started over D-Bus
    # (dconf-service, gnome-keyring) only see the test state as well.
    mkdir -p "$STATE"/{config,data,cache,runtime}
    chmod 700 "$STATE" "$STATE/runtime"
    export XDG_CONFIG_HOME="$STATE/config"
    export XDG_DATA_HOME="$STATE/data"
    export XDG_CACHE_HOME="$STATE/cache"
    export XDG_RUNTIME_DIR="$STATE/runtime"
    # mutter-devkit sends the picture over PipeWire – share only these sockets
    for sock in pipewire-0 pipewire-0-manager; do
        [[ -S "$REAL_RUNTIME/$sock" ]] && ln -sfn "$REAL_RUNTIME/$sock" "$XDG_RUNTIME_DIR/$sock"
    done
    export GSETTINGS_BACKEND=dconf
    unset DBUS_SESSION_BUS_ADDRESS GNOME_KEYRING_CONTROL SSH_AUTH_SOCK

    glib-compile-schemas "$DIR/extension/schemas"
    echo "Log: $STATE/shell.log"
    exec dbus-run-session -- "$0" --inner
fi

# ---- from here on inside the own session bus

# Safety net: never write to the real session
case "$XDG_CONFIG_HOME:$XDG_RUNTIME_DIR" in
    "$STATE/config:$STATE/runtime") ;;
    *) echo "Aborting: test environment is not isolated" >&2; exit 1 ;;
esac

# Environment for tools outside (gsettings, gnome-extensions, gdbus)
cat >"$STATE/env" <<EOF
unset GSETTINGS_SCHEMA_DIR GIO_MODULE_DIR
export DBUS_SESSION_BUS_ADDRESS='$DBUS_SESSION_BUS_ADDRESS'
export XDG_CONFIG_HOME='$XDG_CONFIG_HOME' XDG_DATA_HOME='$XDG_DATA_HOME'
export XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_RUNTIME_DIR='$XDG_RUNTIME_DIR'
export XDG_DATA_DIRS='$XDG_DATA_DIRS' GSETTINGS_BACKEND=dconf
EOF

mkdir -p "$XDG_DATA_HOME/gnome-shell/extensions"
ln -sfn "$DIR/extension" "$XDG_DATA_HOME/gnome-shell/extensions/$UUID"

# Create or unlock the test keyring "login" with a fixed password and make it the
# default – otherwise the test shell asks for a new keyring on the first save and
# for its password on the next start.
KEYRINGS="$XDG_DATA_HOME/keyrings"
mkdir -p "$KEYRINGS" && chmod 700 "$KEYRINGS"
eval "$(printf 'home-bar-devshell' | gnome-keyring-daemon --unlock --components=secrets)"
printf 'login' >"$KEYRINGS/default"
export GNOME_KEYRING_CONTROL

gsettings set org.gnome.shell enabled-extensions "['$UUID']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'

# Open the preferences once the extension runs (not in screenshot mode, the window
# would close the opened menu)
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
