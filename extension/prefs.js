// SPDX-License-Identifier: GPL-2.0-or-later
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {buildPreferences} from './gnome/prefsUi.js';
import {applyLanguage, availableLanguages} from './gnome/language.js';

export default class HomeBarPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        applyLanguage(this, settings.get_string('language'));
        buildPreferences(window, settings, availableLanguages(this));
    }
}
