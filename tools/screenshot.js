// SPDX-License-Identifier: GPL-2.0-or-later
// Screenshot der Test-Shell aus tools/devshell.sh (nur deren eigener Session-Bus).
// Die Shell erlaubt Screenshots nur bestimmten Bus-Namen, daher meldet sich das
// Skript auf dem Test-Bus als org.gnome.SettingsDaemon.MediaKeys an (dort läuft kein gsd).
//
//   source ~/.cache/home-bar-devshell/env && gjs -m tools/screenshot.js /pfad/bild.png
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {exit, programArgs} from 'system';

const file = programArgs[0];
if (!file || !GLib.getenv('DBUS_SESSION_BUS_ADDRESS')?.includes('home-bar-devshell') &&
    !GLib.getenv('XDG_RUNTIME_DIR')?.includes('home-bar-devshell')) {
    printerr('Nur gegen die Test-Shell: erst ~/.cache/home-bar-devshell/env laden, dann Zieldatei angeben');
    exit(1);
}

const bus = Gio.DBus.session;
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
    new GLib.Variant('(su)', ['org.gnome.SettingsDaemon.MediaKeys', 4]), null, Gio.DBusCallFlags.NONE, -1, null);
const res = bus.call_sync('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot',
    'org.gnome.Shell.Screenshot', 'Screenshot', new GLib.Variant('(bbs)', [false, false, file]),
    null, Gio.DBusCallFlags.NONE, 10000, null);
const [ok, used] = res.deepUnpack();
print(ok ? used : 'fehlgeschlagen');
