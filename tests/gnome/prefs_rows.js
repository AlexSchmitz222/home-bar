// SPDX-License-Identifier: GPL-2.0-or-later
//
// Checks that the preferences rebuild their dynamic rows (favorites, Quick Settings room)
// on settings changes without throwing. Run via tools/build.sh test, or:
//   GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/gnome/prefs_rows.js
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {buildPreferences} from '../../extension/gnome/prefsUi.js';

const path = GLib.build_filenamev([GLib.get_current_dir(), 'extension']);
const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([path, 'metadata.json']));
const metadata = JSON.parse(new TextDecoder().decode(bytes));
// Stand-in for ExtensionPreferences: no translator, so the English source strings show
const ext = {path, metadata, gettext: s => s, ngettext: (s, p, n) => n === 1 ? s : p};

Adw.init();
const settings = new Gio.Settings({schema_id: metadata['settings-schema']});
settings.set_string('language', '');
settings.set_strv('favorite-entities', ['light.kueche', 'scene.abend']);

buildPreferences(new Adw.PreferencesWindow(), settings, ext);

// Reordering/removing favorites must rebuild the rows without throwing
settings.set_strv('favorite-entities', ['scene.abend']);
settings.set_strv('favorite-entities', []);
// Setting/removing the Quick Settings room rebuilds the row
settings.set_string('quick-room', 'wohn');
settings.set_string('quick-room', '');
print('OK: dynamic rows rebuilt');
