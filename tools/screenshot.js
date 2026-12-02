// SPDX-License-Identifier: GPL-2.0-or-later
// Screenshot of the test shell from tools/devshell.sh (only its own session bus).
// The shell allows screenshots only for certain bus names, so the script takes the
// name org.gnome.SettingsDaemon.MediaKeys on the test bus (no gsd runs there).
//
//   source ~/.cache/home-bar-devshell/env && gjs -m tools/screenshot.js /path/image.png
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {exit, programArgs} from 'system';

const file = programArgs[0];
if (!file || !GLib.getenv('DBUS_SESSION_BUS_ADDRESS')?.includes('home-bar-devshell') &&
    !GLib.getenv('XDG_RUNTIME_DIR')?.includes('home-bar-devshell')) {
    printerr('Only against the test shell: source ~/.cache/home-bar-devshell/env first, then give a target file');
    exit(1);
}

const bus = Gio.DBus.session;
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
    new GLib.Variant('(su)', ['org.gnome.SettingsDaemon.MediaKeys', 4]), null, Gio.DBusCallFlags.NONE, -1, null);
const res = bus.call_sync('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot',
    'org.gnome.Shell.Screenshot', 'Screenshot', new GLib.Variant('(bbs)', [false, false, file]),
    null, Gio.DBusCallFlags.NONE, 10000, null);
const [ok, used] = res.deepUnpack();
print(ok ? used : 'failed');
