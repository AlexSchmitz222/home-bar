// SPDX-License-Identifier: GPL-2.0-or-later
//
// Einstellungsfenster. Absichtlich ohne resource:///-Importe, damit es sich
// auch außerhalb von gnome-extensions testen lässt (siehe tests/prefs_smoke.js).
//
// Grundsatz: nichts abtippen müssen. Favoriten werden aus einer durchsuchbaren
// Liste der echten Home-Assistant-Entitäten gewählt, nicht als Entity-ID eingetippt.
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Soup from 'gi://Soup?version=3.0';

import {lookupToken, storeToken, clearToken} from './secret.js';

// Domains, die im Menü sinnvoll sind (schalten, auslösen oder anzeigen)
const DOMAIN_ICONS = {
    light: 'display-brightness-symbolic',
    switch: 'system-shutdown-symbolic',
    fan: 'weather-windy-symbolic',
    input_boolean: 'object-select-symbolic',
    scene: 'starred-symbolic',
    script: 'media-playback-start-symbolic',
    automation: 'emblem-system-symbolic',
    sensor: 'utilities-system-monitor-symbolic',
    binary_sensor: 'dialog-information-symbolic',
    climate: 'weather-clear-symbolic',
};

// ---------------------------------------------------------------- Helfer

const domainOf = id => id.split('.')[0];

function iconButton(iconName, tooltip, onClick) {
    const b = new Gtk.Button({
        icon_name: iconName, tooltip_text: tooltip,
        valign: Gtk.Align.CENTER, css_classes: ['flat'],
    });
    b.connect('clicked', onClick);
    return b;
}

/** Alle Zustände per REST holen (für die Auswahlliste und Anzeigenamen). */
function fetchStates(baseUrl, token) {
    return new Promise((resolve, reject) => {
        let msg;
        try {
            msg = Soup.Message.new('GET', `${baseUrl.replace(/\/+$/, '')}/api/states`);
        } catch {
            msg = null;
        }
        if (!msg) {
            reject(new Error('Ungültige URL'));
            return;
        }
        msg.request_headers.append('Authorization', `Bearer ${token}`);
        const session = new Soup.Session({timeout: 10});
        session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            try {
                const bytes = s.send_and_read_finish(res);
                if (msg.status_code === 401)
                    throw new Error('Token ungültig');
                if (msg.status_code !== 200)
                    throw new Error(`HTTP ${msg.status_code}`);
                resolve(JSON.parse(new TextDecoder().decode(bytes.toArray())));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** Durchsuchbare Auswahlliste als Dialog. items: [{id, title, subtitle, icon}] */
function choose(parent, title, items, onPick) {
    const dialog = new Adw.Dialog({title, content_width: 440, content_height: 600});
    const view = new Adw.ToolbarView();
    view.add_top_bar(new Adw.HeaderBar());

    const search = new Gtk.SearchEntry({
        placeholder_text: 'Suchen …',
        margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
    });
    const list = new Gtk.ListBox({
        css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE,
        margin_start: 12, margin_end: 12, margin_bottom: 12, valign: Gtk.Align.START,
    });
    for (const it of items) {
        const row = new Adw.ActionRow({
            title: it.title, subtitle: it.subtitle ?? '', use_markup: false, activatable: true,
        });
        if (it.icon)
            row.add_prefix(new Gtk.Image({icon_name: it.icon}));
        row.connect('activated', () => {
            onPick(it);
            dialog.close();
        });
        list.append(row);
    }
    list.set_filter_func(row => {
        const q = search.text.trim().toLowerCase();
        return !q || `${row.title} ${row.subtitle}`.toLowerCase().includes(q);
    });
    search.connect('search-changed', () => list.invalidate_filter());
    search.connect('activate', () => {  // Enter nimmt den ersten Treffer
        for (let r = list.get_first_child(); r; r = r.get_next_sibling()) {
            if (r.get_child_visible()) {
                r.emit('activated');
                return;
            }
        }
    });

    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    box.append(search);
    box.append(new Gtk.ScrolledWindow({vexpand: true, child: list}));
    view.set_content(box);
    dialog.set_child(view);
    dialog.present(parent);
    search.grab_focus();
}

/** Zeilen einer Gruppe bei jeder Einstellungsänderung neu aufbauen. */
function dynamicRows(page, group, settings, key, build) {
    let rows = [];
    const refresh = () => {
        rows.forEach(r => group.remove(r));
        rows = build();
        rows.forEach(r => group.add(r));
    };
    const id = settings.connect(`changed::${key}`, refresh);
    page.connect('destroy', () => settings.disconnect(id));
    refresh();
    return refresh;
}

// ---------------------------------------------------------------- Fenster

export function buildPreferences(window, settings) {
    window.search_enabled = false;
    const toast = title => window.add_toast?.(new Adw.Toast({title}));

    // Zustände aus HA, gefüllt nach erfolgreichem Verbindungstest/Laden
    let states = new Map();
    let refreshFavorites = () => {};

    async function loadStates() {
        const token = await lookupToken().catch(() => null);
        if (!token)
            throw new Error('Kein Token gespeichert');
        const list = await fetchStates(settings.get_string('server-url'), token);
        states = new Map(list.map(s => [s.entity_id, s]));
        refreshFavorites();
        return list.length;
    }

    // ------------------------------------------------ Seite: Verbindung
    const connPage = new Adw.PreferencesPage({title: 'Verbindung', icon_name: 'network-server-symbolic'});
    window.add(connPage);

    const status = new Adw.ActionRow({title: 'Status', subtitle: 'Noch nicht geprüft'});
    const statusIcon = new Gtk.Image({icon_name: 'dialog-question-symbolic'});
    status.add_prefix(statusIcon);
    const setStatus = (ok, text) => {
        status.subtitle = text;
        statusIcon.icon_name = ok ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic';
    };
    const test = async () => {
        status.subtitle = 'Prüfe …';
        try {
            const n = await loadStates();
            setStatus(true, `Verbunden, ${n} Entitäten`);
        } catch (e) {
            setStatus(false, e.message);
        }
    };
    status.add_suffix(iconButton('view-refresh-symbolic', 'Verbindung testen', test));

    const statusGroup = new Adw.PreferencesGroup();
    statusGroup.add(status);
    connPage.add(statusGroup);

    const ha = new Adw.PreferencesGroup({
        title: 'Home Assistant',
        description: 'Music Assistant läuft über die Home-Assistant-Integration – ein Token reicht. ' +
            'Token erstellen: Home Assistant → Profil → Sicherheit → Langlebige Zugriffstoken.',
    });
    connPage.add(ha);

    const url = new Adw.EntryRow({
        title: 'Server-URL', text: settings.get_string('server-url'), show_apply_button: true,
    });
    url.connect('apply', () => {
        settings.set_string('server-url', url.text.trim());
        test();
    });
    ha.add(url);

    const tokenTitle = saved => saved ? 'Zugriffstoken (gespeichert)' : 'Zugriffstoken';
    const token = new Adw.PasswordEntryRow({title: tokenTitle(false), show_apply_button: true});
    token.connect('apply', async () => {
        try {
            await storeToken(token.text.trim());
            token.text = '';
            token.title = tokenTitle(true);
            settings.set_int('token-serial', settings.get_int('token-serial') + 1);
            toast('Token im Schlüsselbund gespeichert');
            test();
        } catch (e) {
            toast(`Speichern fehlgeschlagen: ${e.message}`);
        }
    });
    ha.add(token);

    const clear = new Adw.ButtonRow({title: 'Token entfernen', css_classes: ['destructive-action']});
    clear.connect('activated', async () => {
        await clearToken().catch(() => {});
        token.title = tokenTitle(false);
        settings.set_int('token-serial', settings.get_int('token-serial') + 1);
        setStatus(false, 'Kein Token');
    });
    ha.add(clear);

    // ------------------------------------------------ Seite: Menü
    const menuPage = new Adw.PreferencesPage({title: 'Menü', icon_name: 'view-list-symbolic'});
    window.add(menuPage);

    const favGroup = new Adw.PreferencesGroup({
        title: 'Geräte',
        description: 'Diese Entitäten erscheinen im Panel-Menü – in dieser Reihenfolge.',
    });
    menuPage.add(favGroup);

    const setFavorites = list => settings.set_strv('favorite-entities', list);

    refreshFavorites = dynamicRows(menuPage, favGroup, settings, 'favorite-entities', () => {
        const favs = settings.get_strv('favorite-entities');
        const rows = favs.map((id, i) => {
            const s = states.get(id);
            const row = new Adw.ActionRow({
                title: s?.attributes?.friendly_name ?? id,
                subtitle: s ? id : `${id} · noch nicht geladen`,
                use_markup: false,
            });
            row.add_prefix(new Gtk.Image({icon_name: DOMAIN_ICONS[domainOf(id)] ?? 'emblem-system-symbolic'}));
            const up = iconButton('go-up-symbolic', 'Nach oben', () => {
                const l = [...favs];
                [l[i - 1], l[i]] = [l[i], l[i - 1]];
                setFavorites(l);
            });
            up.sensitive = i > 0;
            row.add_suffix(up);
            row.add_suffix(iconButton('user-trash-symbolic', 'Entfernen',
                () => setFavorites(favs.filter(f => f !== id))));
            return row;
        });

        const add = new Adw.ButtonRow({title: 'Gerät hinzufügen …', start_icon_name: 'list-add-symbolic'});
        add.connect('activated', async () => {
            if (!states.size) {
                try {
                    await loadStates();
                } catch (e) {
                    toast(`Entitäten nicht ladbar: ${e.message}`);
                    return;
                }
            }
            const items = [...states.values()]
                .filter(s => domainOf(s.entity_id) in DOMAIN_ICONS && !favs.includes(s.entity_id))
                .map(s => ({
                    id: s.entity_id,
                    title: s.attributes?.friendly_name ?? s.entity_id,
                    subtitle: s.entity_id,
                    icon: DOMAIN_ICONS[domainOf(s.entity_id)],
                }))
                .sort((a, b) => a.title.localeCompare(b.title, 'de'));
            choose(window, 'Gerät hinzufügen', items, it => setFavorites([...favs, it.id]));
        });
        rows.push(add);
        return rows;
    });

    const searchGroup = new Adw.PreferencesGroup({title: 'Musiksuche'});
    menuPage.add(searchGroup);
    const limit = Adw.SpinRow.new_with_range(1, 20, 1);
    limit.title = 'Treffer pro Medientyp';
    limit.value = settings.get_int('search-limit');
    limit.connect('notify::value', () => settings.set_int('search-limit', limit.value));
    searchGroup.add(limit);

    // Beim Öffnen still im Hintergrund prüfen, damit Namen statt IDs erscheinen
    lookupToken().then(t => {
        token.title = tokenTitle(!!t);
        if (t)
            test();
    }).catch(() => {});
}
