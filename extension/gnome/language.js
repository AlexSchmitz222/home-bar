// SPDX-License-Identifier: GPL-2.0-or-later
//
// Language choice (GJS): system language through GNOME's gettext, or a chosen language
// from the extension's own compiled catalog (core/i18n.js explains why). Pattern from
// framework-port-advisor. ext: Extension or ExtensionPreferences (path, metadata,
// gettext, ngettext).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {catalogTranslator, parseMo, setTranslator} from '../core/i18n.js';

/** Source language of all texts. */
export const SOURCE_LANGUAGE = 'en';

/** Language names in their own language; unknown codes are shown as the code. */
export const LANGUAGE_NAMES = {en: 'English', de: 'Deutsch'};

function catalogPath(ext, lang) {
    return GLib.build_filenamev([ext.path, 'locale', lang, 'LC_MESSAGES', `${ext.metadata['gettext-domain']}.mo`]);
}

function listDir(path) {
    const names = [];
    try {
        const it = Gio.File.new_for_path(path).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info = it.next_file(null); info; info = it.next_file(null))
            names.push(info.get_name());
        it.close(null);
    } catch {
        // no locale folder: only the source language
    }
    return names;
}

/** Selectable languages: the source language plus every bundled translation. */
export function availableLanguages(ext) {
    const translated = listDir(GLib.build_filenamev([ext.path, 'locale']))
        .filter(lang => lang !== SOURCE_LANGUAGE && GLib.file_test(catalogPath(ext, lang), GLib.FileTest.EXISTS))
        .sort();
    return [SOURCE_LANGUAGE, ...translated];
}

/** Install the translator for lang ('' = system language). */
export function applyLanguage(ext, lang) {
    if (!lang) {
        setTranslator(ext.gettext.bind(ext), ext.ngettext.bind(ext));
        return;
    }
    if (lang === SOURCE_LANGUAGE) {
        setTranslator(undefined, undefined, lang);
        return;
    }
    try {
        const [, bytes] = GLib.file_get_contents(catalogPath(ext, lang));
        const [gettext, ngettext] = catalogTranslator(parseMo(bytes));
        setTranslator(gettext, ngettext, lang);
    } catch (e) {
        console.warn(`Home Bar: translation "${lang}" not available, using the system language: ${e}`);
        setTranslator(ext.gettext.bind(ext), ext.ngettext.bind(ext));
    }
}

/** On disable: back to the source texts. */
export const resetLanguage = () => setTranslator();
