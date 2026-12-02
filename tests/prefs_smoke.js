// SPDX-License-Identifier: GPL-2.0-or-later
// Baut das Einstellungsfenster ohne es anzuzeigen und prüft die Grundstruktur.
// Start: GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/prefs_smoke.js
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import {buildPreferences} from '../extension/lib/prefsUi.js';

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
// libadwaita legt intern eine Such-Seite ohne Titel an – nur eigene Seiten zählen
const titles = pages.map(p => p.title).filter(Boolean);
print('Seiten:', titles.join(', '));
// Ohne Übersetzer: englische Quelltexte
if (titles.join() !== 'Connection,Menu')
    throw new Error('Unerwartete Seiten');

// Favoriten umsortieren/entfernen muss die Zeilen neu aufbauen, ohne zu werfen
settings.set_strv('favorite-entities', ['scene.abend']);
settings.set_strv('favorite-entities', []);
// Schnelleinstellungs-Raum setzen/entfernen baut die Zeile neu auf
settings.set_string('quick-room', 'wohn');
settings.set_string('quick-room', '');
print('OK');
