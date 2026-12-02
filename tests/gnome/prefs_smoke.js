// SPDX-License-Identifier: GPL-2.0-or-later
// Builds the preferences window without showing it and checks the basic structure.
// Run: GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/gnome/prefs_smoke.js
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import {buildPreferences} from '../../extension/gnome/prefsUi.js';

Adw.init();
const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.home-bar'});
settings.set_strv('favorite-entities', ['light.kueche', 'scene.abend']);

const win = new Adw.PreferencesWindow();
buildPreferences(win, settings);

const pages = [];
const walk = w => {
    for (let c = w.get_first_child(); c; c = c.get_next_sibling()) {
        if (c instanceof Adw.PreferencesPage)
            pages.push(c);
        else
            walk(c);
    }
};
walk(win);
// libadwaita creates an internal search page without a title – only count our pages
const titles = pages.map(p => p.title).filter(Boolean);
print('Pages:', titles.join(', '));
// Without a translator: English source texts
if (titles.join() !== 'Connection,Menu')
    throw new Error('Unerwartete Seiten');

// Reordering/removing favorites must rebuild the rows without throwing
settings.set_strv('favorite-entities', ['scene.abend']);
settings.set_strv('favorite-entities', []);
// Setting/removing the Quick Settings room rebuilds the row
settings.set_string('quick-room', 'wohn');
settings.set_string('quick-room', '');
print('OK');
