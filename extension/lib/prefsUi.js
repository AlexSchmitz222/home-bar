// SPDX-License-Identifier: GPL-2.0-or-later
//
// Einstellungsfenster (GTK/Adwaita-Oberfläche). Absichtlich ohne resource:///-Importe,
// damit es sich auch außerhalb von gnome-extensions testen lässt (tests/prefs_smoke.js).
// Logik kommt aus lib/core/, Netzwerk und Schlüsselbund aus lib/platform/.
//
// Grundsatz: nichts abtippen müssen. Favoriten und Räume werden aus Listen der
// echten Home-Assistant-Daten gewählt, nicht als ID eingetippt.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import * as entities from './core/entities.js';
import * as areas from './core/areas.js';
import {connectOnce, normalizeBaseUrl} from './core/haConnection.js';
import {describeError} from './core/errors.js';
import {loadSnapshot, snapshotSummary} from './core/home.js';
import {findEntryId, findPlayers} from './core/musicAssistant.js';
import {createConnection, schedule} from './platform/glib.js';
import {lookupToken, storeToken, clearToken} from './platform/secret.js';

// ---------------------------------------------------------------- Helfer

function iconButton(iconName, tooltip, onClick) {
    const b = new Gtk.Button({
        icon_name: iconName, tooltip_text: tooltip,
        valign: Gtk.Align.CENTER, css_classes: ['flat'],
    });
    b.connect('clicked', onClick);
    return b;
}

/** Einmal verbinden, alles Nötige laden, wieder trennen – derselbe Weg wie die Extension. */
async function fetchHome(baseUrl, token) {
    const conn = createConnection(baseUrl, token);
    await connectOnce(conn, schedule);
    try {
        return await loadSnapshot(conn);
    } finally {
        conn.stop();
    }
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

    // Daten aus HA, gefüllt nach erfolgreichem Verbindungstest
    let states = new Map();
    let rooms = [];
    let areaOfEntity = new Map();
    let refreshFavorites = () => {};
    let refreshRooms = () => {};
    let refreshQuick = () => {};

    const areaNameOf = id => rooms.find(r => r.id === areaOfEntity.get(id))?.name ?? null;

    async function load() {
        const token = await lookupToken().catch(() => null);
        if (!token)
            throw new Error('Kein Token gespeichert');
        const snap = await fetchHome(settings.get_string('server-url'), token);
        const playerIds = new Set(findPlayers(snap.entityRegistry));
        states = new Map(snap.states.map(s => [s.entity_id, s]));
        rooms = areas.listRooms({...snap, playerIds, states}); // alle Bereiche, auch leere
        // Raum jeder Entität (nicht nur Licht/Player) – für die Favoriten-Unterzeilen
        areaOfEntity = areas.entityAreaMap(snap.entityRegistry, snap.deviceRegistry);
        refreshFavorites();
        refreshRooms();
        refreshQuick();
        const maAvailable = findEntryId(snap.maEntries) !== null;
        return [snapshotSummary(snap, maAvailable, playerIds.size), ...snap.warnings].join('\n');
    }

    // ------------------------------------------------ Seite: Verbindung
    const connPage = new Adw.PreferencesPage({title: 'Verbindung', icon_name: 'network-server-symbolic'});
    window.add(connPage);

    const status = new Adw.ActionRow({title: 'Status', subtitle: 'Noch nicht geprüft', subtitle_lines: 0});
    const statusIcon = new Gtk.Image({icon_name: 'dialog-question-symbolic'});
    status.add_prefix(statusIcon);
    const setStatus = (ok, text) => {
        status.subtitle = text;
        statusIcon.icon_name = ok ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic';
    };
    const test = async () => {
        status.subtitle = 'Prüfe …';
        statusIcon.icon_name = 'content-loading-symbolic';
        try {
            setStatus(true, await load());
        } catch (e) {
            setStatus(false, describeError(e));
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
        const normalized = normalizeBaseUrl(url.text);
        if (!normalized) {
            setStatus(false, 'Ungültige URL – Beispiel: http://homeassistant.local:8123');
            return;
        }
        url.text = normalized;
        settings.set_string('server-url', normalized);
        test();
    });
    ha.add(url);

    const tokenTitle = saved => saved ? 'Zugriffstoken (gespeichert)' : 'Zugriffstoken';
    const token = new Adw.PasswordEntryRow({title: tokenTitle(false), show_apply_button: true});
    token.connect('apply', async () => {
        const value = token.text.trim();
        if (!value)
            return;
        try {
            await storeToken(value);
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

    // Räume: ein Schalter pro Raum, nichts abtippen
    const roomGroup = new Adw.PreferencesGroup({
        title: 'Räume',
        description: 'Räume aus Home Assistant mit ihren Lichtern und Music-Assistant-Playern. ' +
            'Ausgeschaltete Räume erscheinen nicht im Menü.',
    });
    menuPage.add(roomGroup);
    let roomRows = [];
    refreshRooms = () => {
        roomRows.forEach(r => roomGroup.remove(r));
        const shown = rooms.filter(r => !areas.isEmptyRoom(r));
        const empty = rooms.length - shown.length;
        const hidden = settings.get_strv('hidden-areas');
        roomRows = shown.map(room => {
            const row = new Adw.SwitchRow({
                title: room.name, subtitle: areas.roomContents(room), use_markup: false,
                active: !hidden.includes(room.id),
            });
            row.connect('notify::active', () => {
                const list = entities.without(settings.get_strv('hidden-areas'), room.id);
                settings.set_strv('hidden-areas', row.active ? list : [...list, room.id]);
            });
            return row;
        });
        if (!rooms.length) {
            const row = new Adw.ActionRow({
                title: 'Noch keine Räume geladen',
                subtitle: 'Werden nach dem Verbindungstest angezeigt',
            });
            row.add_suffix(iconButton('view-refresh-symbolic', 'Laden', test));
            roomRows.push(row);
        } else if (empty) {
            roomRows.push(new Adw.ActionRow({
                title: `${empty} weitere Räume ohne Lichter oder Player`,
                subtitle: 'Werden im Menü nicht angezeigt', sensitive: false,
            }));
        }
        roomRows.forEach(r => roomGroup.add(r));
    };
    refreshRooms();

    // Schnelleinstellungen: ein Raum, aus der Liste gewählt
    const quickGroup = new Adw.PreferencesGroup({
        title: 'Schnelleinstellungen',
        description: 'Schalter für einen Raum im Systemmenü oben rechts: Klick schaltet das Licht, ' +
            'der Pfeil öffnet Lautstärke und Szenen.',
    });
    menuPage.add(quickGroup);
    refreshQuick = dynamicRows(menuPage, quickGroup, settings, 'quick-room', () => {
        const id = settings.get_string('quick-room');
        const room = rooms.find(r => r.id === id);
        let subtitle = 'Aus – kein Schalter';
        if (id)
            subtitle = room ? areas.roomContents(room) : 'Raum wird geladen …';
        const row = new Adw.ActionRow({
            title: id ? room?.name ?? 'Raum' : 'Raum wählen …',
            subtitle, use_markup: false, activatable: true,
        });
        row.add_prefix(new Gtk.Image({icon_name: 'user-home-symbolic'}));
        if (id) {
            row.add_suffix(iconButton('user-trash-symbolic', 'Schalter entfernen',
                () => settings.set_string('quick-room', '')));
        }
        row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        row.connect('activated', async () => {
            if (!rooms.length) {
                try {
                    await load();
                } catch (e) {
                    toast(`Räume nicht ladbar: ${describeError(e)}`);
                    return;
                }
            }
            const items = areas.pickableRooms(rooms);
            if (!items.length) {
                toast('Keine Räume mit Lichtern oder Playern gefunden');
                return;
            }
            choose(window, 'Raum für die Schnelleinstellungen', items,
                it => settings.set_string('quick-room', it.id));
        });
        return [row];
    });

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
            const area = areaNameOf(id);
            const row = new Adw.ActionRow({
                title: entities.friendlyName(s, id),
                subtitle: s ? [area, id].filter(Boolean).join(' · ') : `${id} · noch nicht geladen`,
                use_markup: false,
            });
            row.add_prefix(new Gtk.Image({
                icon_name: entities.DOMAIN_ICONS[entities.domainOf(id)] ?? 'emblem-system-symbolic',
            }));
            const up = iconButton('go-up-symbolic', 'Nach oben', () => setFavorites(entities.moveUp(favs, i)));
            up.sensitive = i > 0;
            row.add_suffix(up);
            row.add_suffix(iconButton('user-trash-symbolic', 'Entfernen',
                () => setFavorites(entities.without(favs, id))));
            return row;
        });

        const add = new Adw.ButtonRow({title: 'Gerät hinzufügen …', start_icon_name: 'list-add-symbolic'});
        add.connect('activated', async () => {
            if (!states.size) {
                try {
                    await load();
                } catch (e) {
                    toast(`Entitäten nicht ladbar: ${describeError(e)}`);
                    return;
                }
            }
            choose(window, 'Gerät hinzufügen', entities.pickableEntities(states.values(), favs, areaNameOf),
                it => setFavorites([...favs, it.id]));
        });
        rows.push(add);
        return rows;
    });

    const mediaGroup = new Adw.PreferencesGroup({title: 'Medienanzeige'});
    menuPage.add(mediaGroup);
    const mprisRow = new Adw.SwitchRow({
        title: 'Player in der Medienanzeige zeigen',
        subtitle: 'Spielende Music-Assistant-Player erscheinen in GNOMEs Medienanzeige, auf dem ' +
            'Sperrbildschirm und in media-deck; die Medientasten steuern sie dann mit.',
    });
    settings.bind('mpris-export', mprisRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    mediaGroup.add(mprisRow);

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
