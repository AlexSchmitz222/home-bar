// SPDX-License-Identifier: GPL-2.0-or-later
//
// Preferences window (GTK/Adwaita UI). Deliberately without resource:/// imports, so it
// can be tested outside gnome-extensions (tests/gnome/prefs_smoke.js).
// Logic comes from core/, network and keyring from the other gnome/ adapters.
//
// Principle: never make users type anything. Favorites and rooms are chosen from lists
// of the real Home Assistant data, not typed in as IDs.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import * as entities from '../core/entities.js';
import * as areas from '../core/areas.js';
import {connectOnce, normalizeBaseUrl} from '../core/haConnection.js';
import {describeError} from '../core/errors.js';
import {_, format, ngettext} from '../core/i18n.js';
import {loadSnapshot, snapshotSummary} from '../core/home.js';
import {findEntryId, findPlayers} from '../core/musicAssistant.js';
import {createConnection, schedule} from './glib.js';
import {LANGUAGE_NAMES, applyLanguage, availableLanguages} from './language.js';
import {lookupToken, storeToken, clearToken} from './secret.js';

// ---------------------------------------------------------------- Helpers

function iconButton(iconName, tooltip, onClick) {
    const b = new Gtk.Button({
        icon_name: iconName, tooltip_text: tooltip,
        valign: Gtk.Align.CENTER, css_classes: ['flat'],
    });
    b.connect('clicked', onClick);
    return b;
}

/** Connect once, load everything needed, disconnect – the same path as the extension. */
async function fetchHome(baseUrl, token) {
    const conn = createConnection(baseUrl, token);
    await connectOnce(conn, schedule);
    try {
        return await loadSnapshot(conn);
    } finally {
        conn.stop();
    }
}

/** Searchable choice list as a dialog. items: [{id, title, subtitle, icon}] */
function choose(parent, title, items, onPick) {
    const dialog = new Adw.Dialog({title, content_width: 440, content_height: 600});
    const view = new Adw.ToolbarView();
    view.add_top_bar(new Adw.HeaderBar());

    const search = new Gtk.SearchEntry({
        placeholder_text: _('Search …'),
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
    search.connect('activate', () => {  // Enter takes the first match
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

/** Rebuild the rows of a group on every settings change. */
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

// ---------------------------------------------------------------- Window

/**
 * Fills a preferences window for `ext` (ExtensionPreferences or a stand-in with path,
 * metadata, gettext and ngettext) with the given settings, in the chosen language.
 */
export function buildPreferences(window, settings, ext) {
    applyLanguage(ext, settings.get_string('language'));
    const languages = availableLanguages(ext);
    window.search_enabled = false;
    const toast = title => window.add_toast?.(new Adw.Toast({title}));

    // Data from HA, filled after a successful connection test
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
            throw new Error(_('No token saved'));
        const snap = await fetchHome(settings.get_string('server-url'), token);
        const playerIds = new Set(findPlayers(snap.entityRegistry));
        states = new Map(snap.states.map(s => [s.entity_id, s]));
        rooms = areas.listRooms({...snap, playerIds, states}); // all areas, including empty ones
        // Room of every entity (not only lights/players) – for the favorite subtitles
        areaOfEntity = areas.entityAreaMap(snap.entityRegistry, snap.deviceRegistry);
        refreshFavorites();
        refreshRooms();
        refreshQuick();
        const maAvailable = findEntryId(snap.maEntries) !== null;
        return [snapshotSummary(snap, maAvailable, playerIds.size), ...snap.warnings].join('\n');
    }

    // ------------------------------------------------ Page: Connection
    const connPage = new Adw.PreferencesPage({title: _('Connection'), icon_name: 'network-server-symbolic'});
    window.add(connPage);

    const status = new Adw.ActionRow({title: _('Status'), subtitle: _('Not checked yet'), subtitle_lines: 0});
    const statusIcon = new Gtk.Image({icon_name: 'dialog-question-symbolic'});
    status.add_prefix(statusIcon);
    const setStatus = (ok, text) => {
        status.subtitle = text;
        statusIcon.icon_name = ok ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic';
    };
    const test = async () => {
        status.subtitle = _('Checking …');
        statusIcon.icon_name = 'content-loading-symbolic';
        try {
            setStatus(true, await load());
        } catch (e) {
            setStatus(false, describeError(e));
        }
    };
    status.add_suffix(iconButton('view-refresh-symbolic', _('Test connection'), test));

    const statusGroup = new Adw.PreferencesGroup();
    statusGroup.add(status);
    connPage.add(statusGroup);

    const ha = new Adw.PreferencesGroup({
        title: 'Home Assistant',
        description: _('Music Assistant runs through the Home Assistant integration – one token is enough. Create a token: Home Assistant → Profile → Security → Long-lived access tokens.'),
    });
    connPage.add(ha);

    const url = new Adw.EntryRow({
        title: _('Server URL'), text: settings.get_string('server-url'), show_apply_button: true,
    });
    url.connect('apply', () => {
        const normalized = normalizeBaseUrl(url.text);
        if (!normalized) {
            setStatus(false, _('Invalid URL – example: http://homeassistant.local:8123'));
            return;
        }
        url.text = normalized;
        settings.set_string('server-url', normalized);
        test();
    });
    ha.add(url);

    const tokenTitle = saved => saved ? _('Access token (saved)') : _('Access token');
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
            toast(_('Token saved in the keyring'));
            test();
        } catch (e) {
            toast(format(_('Saving failed: %s'), e.message));
        }
    });
    ha.add(token);

    const clear = new Adw.ButtonRow({title: _('Remove token'), css_classes: ['destructive-action']});
    clear.connect('activated', async () => {
        await clearToken().catch(() => {});
        token.title = tokenTitle(false);
        settings.set_int('token-serial', settings.get_int('token-serial') + 1);
        setStatus(false, _('No token'));
    });
    ha.add(clear);

    // Language: system language or any bundled translation
    const langGroup = new Adw.PreferencesGroup({title: _('Language')});
    connPage.add(langGroup);
    const langOptions = [['', _('System language')], ...languages.map(code => [code, LANGUAGE_NAMES[code] ?? code])];
    const langRow = new Adw.ComboRow({
        title: _('Language'),
        subtitle: _('Applies to the menu immediately and to this window when reopened'),
        model: Gtk.StringList.new(langOptions.map(([, label]) => label)),
    });
    const syncLang = () => {
        const i = langOptions.findIndex(([code]) => code === settings.get_string('language'));
        langRow.selected = Math.max(0, i);
    };
    syncLang();
    langRow.connect('notify::selected', () => settings.set_string('language', langOptions[langRow.selected][0]));
    langGroup.add(langRow);

    // ------------------------------------------------ Page: Menu
    const menuPage = new Adw.PreferencesPage({title: _('Menu'), icon_name: 'view-list-symbolic'});
    window.add(menuPage);

    // Rooms: one switch per room, nothing to type
    const roomGroup = new Adw.PreferencesGroup({
        title: _('Rooms'),
        description: _('Rooms from Home Assistant with their lights and Music Assistant players. Rooms switched off do not appear in the menu.'),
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
                title: _('No rooms loaded yet'),
                subtitle: _('Shown after the connection test'),
            });
            row.add_suffix(iconButton('view-refresh-symbolic', _('Load'), test));
            roomRows.push(row);
        } else if (empty) {
            roomRows.push(new Adw.ActionRow({
                title: format(ngettext('%d more room without lights or players', '%d more rooms without lights or players', empty), empty),
                subtitle: _('Not shown in the menu'), sensitive: false,
            }));
        }
        roomRows.forEach(r => roomGroup.add(r));
    };
    refreshRooms();

    // Quick Settings: one room, chosen from the list
    const quickGroup = new Adw.PreferencesGroup({
        title: _('Quick Settings'),
        description: _('Toggle for one room in the system menu at the top right: a click switches the light, the arrow opens volume and scenes.'),
    });
    menuPage.add(quickGroup);
    refreshQuick = dynamicRows(menuPage, quickGroup, settings, 'quick-room', () => {
        const id = settings.get_string('quick-room');
        const room = rooms.find(r => r.id === id);
        let subtitle = _('Off – no toggle');
        if (id)
            subtitle = room ? areas.roomContents(room) : _('Loading room …');
        const row = new Adw.ActionRow({
            title: id ? room?.name ?? _('Room') : _('Choose room …'),
            subtitle, use_markup: false, activatable: true,
        });
        row.add_prefix(new Gtk.Image({icon_name: 'user-home-symbolic'}));
        if (id) {
            row.add_suffix(iconButton('user-trash-symbolic', _('Remove toggle'),
                () => settings.set_string('quick-room', '')));
        }
        row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        row.connect('activated', async () => {
            if (!rooms.length) {
                try {
                    await load();
                } catch (e) {
                    toast(format(_('Rooms could not be loaded: %s'), describeError(e)));
                    return;
                }
            }
            const items = areas.pickableRooms(rooms);
            if (!items.length) {
                toast(_('No rooms with lights or players found'));
                return;
            }
            choose(window, _('Room for Quick Settings'), items,
                it => settings.set_string('quick-room', it.id));
        });
        return [row];
    });

    const favGroup = new Adw.PreferencesGroup({
        title: _('Devices'),
        description: _('These entities appear in the panel menu – in this order.'),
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
                subtitle: s ? [area, id].filter(Boolean).join(' · ') : format(_('%s · not loaded yet'), id),
                use_markup: false,
            });
            row.add_prefix(new Gtk.Image({
                icon_name: entities.DOMAIN_ICONS[entities.domainOf(id)] ?? 'emblem-system-symbolic',
            }));
            const up = iconButton('go-up-symbolic', _('Move up'), () => setFavorites(entities.moveUp(favs, i)));
            up.sensitive = i > 0;
            row.add_suffix(up);
            row.add_suffix(iconButton('user-trash-symbolic', _('Remove'),
                () => setFavorites(entities.without(favs, id))));
            return row;
        });

        const add = new Adw.ButtonRow({title: _('Add device …'), start_icon_name: 'list-add-symbolic'});
        add.connect('activated', async () => {
            if (!states.size) {
                try {
                    await load();
                } catch (e) {
                    toast(format(_('Entities could not be loaded: %s'), describeError(e)));
                    return;
                }
            }
            choose(window, _('Add device'), entities.pickableEntities(states.values(), favs, areaNameOf),
                it => setFavorites([...favs, it.id]));
        });
        rows.push(add);
        return rows;
    });

    const mediaGroup = new Adw.PreferencesGroup({title: _('Media controls')});
    menuPage.add(mediaGroup);
    const mprisRow = new Adw.SwitchRow({
        title: _('Show players in the media controls'),
        subtitle: _('Playing Music Assistant players appear in GNOME’s media controls, on the lock screen and in media-deck; the media keys control them as well.'),
    });
    settings.bind('mpris-export', mprisRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    mediaGroup.add(mprisRow);

    const searchGroup = new Adw.PreferencesGroup({title: _('Music search')});
    menuPage.add(searchGroup);
    const limit = Adw.SpinRow.new_with_range(1, 20, 1);
    limit.title = _('Results per media type');
    limit.value = settings.get_int('search-limit');
    limit.connect('notify::value', () => settings.set_int('search-limit', limit.value));
    searchGroup.add(limit);

    // Quietly test in the background on opening, so names appear instead of IDs
    lookupToken().then(t => {
        token.title = tokenTitle(!!t);
        if (t)
            test();
    }).catch(() => {});
}
