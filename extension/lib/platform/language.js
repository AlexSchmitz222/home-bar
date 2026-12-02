// SPDX-License-Identifier: GPL-2.0-or-later
//
// Sprachwahl (GJS): Systemsprache über GNOMEs gettext oder eine gewählte Sprache aus
// dem eigenen kompilierten Katalog (warum, steht in core/i18n.js). Muster aus
// framework-port-advisor. ext: Extension bzw. ExtensionPreferences (path, metadata,
// gettext, ngettext).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {catalogTranslator, parseMo, setTranslator} from '../core/i18n.js';

/** Quellsprache aller Texte. */
export const SOURCE_LANGUAGE = 'en';

/** Sprachnamen in der jeweiligen Sprache; unbekannte Codes erscheinen als Code. */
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
    } catch {} // kein locale-Ordner: nur die Quellsprache
    return names;
}

/** Wählbare Sprachen: Quellsprache plus jede mitgelieferte Übersetzung. */
export function availableLanguages(ext) {
    const translated = listDir(GLib.build_filenamev([ext.path, 'locale']))
        .filter(lang => lang !== SOURCE_LANGUAGE && GLib.file_test(catalogPath(ext, lang), GLib.FileTest.EXISTS))
        .sort();
    return [SOURCE_LANGUAGE, ...translated];
}

/** Übersetzer für lang setzen ('' = Systemsprache). */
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
        console.warn(`Home Bar: Übersetzung „${lang}“ nicht verfügbar, nehme die Systemsprache: ${e}`);
        setTranslator(ext.gettext.bind(ext), ext.ngettext.bind(ext));
    }
}

/** Beim Deaktivieren: zurück auf die Quelltexte. */
export const resetLanguage = () => setTranslator();
