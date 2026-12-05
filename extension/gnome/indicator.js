// SPDX-License-Identifier: GPL-2.0-or-later
//
// Panel menu (GNOME Shell UI). Decisions and labels come from core/; this file
// only displays them and reacts to clicks.
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import * as entities from '../core/entities.js';
import * as areas from '../core/areas.js';
import {describeError} from '../core/errors.js';
import * as ma from '../core/musicAssistant.js';
import {switchItem, syncSwitch} from './switchItem.js';
import {addMenuHeader, headerRow} from './settingsButton.js';
import {icon as namedIcon} from './icons.js';
import {_, format} from '../core/i18n.js';

const TYPE_ICONS = {
    track: 'audio-x-generic-symbolic',
    album: 'media-optical-symbolic',
    artist: 'avatar-default-symbolic',
    playlist: 'view-list-symbolic',
    radio: 'network-wireless-symbolic',
    audiobook: 'accessories-dictionary-symbolic',
    podcast: 'audio-input-microphone-symbolic',
};

export const HomeBarIndicator = GObject.registerClass(
class HomeBarIndicator extends PanelMenu.Button {
    _init(settings, ha, musicAssistant, openPreferences) {
        super._init(0.0, 'Home Bar');
        this._settings = settings;
        this._ha = ha;
        this._ma = musicAssistant;
        this._states = new Map();
        this._rooms = [];            // all rooms (from core/areas.listRooms)
        this._roomItems = new Map(); // room.id → {room, summary, toggle}
        this._lightItems = new Map(); // light entity_id → PopupSwitchMenuItem
        this._players = new Map();
        this._timeouts = new Set();
        this._loaded = false;

        this.add_child(new St.Icon({gicon: namedIcon('user-home-symbolic'), style_class: 'system-status-icon'}));

        // name and settings button at the top
        addMenuHeader(this.menu, headerRow('home-bar', 'Home Bar', () => {
            this.menu.close();
            openPreferences();
        }));

        this._status = new PopupMenu.PopupMenuItem(_('Connecting …'), {reactive: false});
        this._status.label.clutter_text.line_wrap = true;
        this.menu.addMenuItem(this._status);
        this._unlockItem = new PopupMenu.PopupImageMenuItem(_('Unlock keyring …'), namedIcon('dialog-password-symbolic'));
        this._unlockItem.connect('activate', () => this._unlockAction?.());
        this._unlockItem.visible = false;
        this.menu.addMenuItem(this._unlockItem);

        this._roomsTitle = new PopupMenu.PopupSeparatorMenuItem(_('Rooms'));
        this.menu.addMenuItem(this._roomsTitle);
        this._roomsSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._roomsSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Devices')));
        this._devices = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._devices);

        this._musicTitle = new PopupMenu.PopupSeparatorMenuItem(_('Music'));
        this.menu.addMenuItem(this._musicTitle);
        this._playersSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._playersSection);

        this._searchTitle = new PopupMenu.PopupSeparatorMenuItem(_('Search'));
        this.menu.addMenuItem(this._searchTitle);
        this._buildSearch();

        this._roomsTitle.visible = false;
        this._setSearchVisible(false);
    }

    // --- Status / data ------------------------------------------------

    setStatus(text) {
        this._status.visible = !!text;
        if (text)
            this._status.label.text = text;
    }

    /** fn: show the menu item “Unlock keyring …”; null hides it. */
    setUnlockAction(fn) {
        this._unlockAction = fn;
        this._unlockItem.visible = !!fn;
    }

    /** Current state of all entities (Map entity_id → state), also used by Quick Settings. */
    get states() {
        return this._states;
    }

    /** states: array from get_states, rooms: core/areas.listRooms(...) */
    setData(states, rooms) {
        this._states = new Map(states.map(s => [s.entity_id, s]));
        this._rooms = rooms;
        this._loaded = true;
        this.renderAll();
    }

    renderAll() {
        this._playerNames = entities.uniqueNames(this._ma.playerIds, this._states);
        this.renderRooms();
        this.renderDevices();
        this.renderPlayers();
        this._setSearchVisible(this._ma.available);
    }

    updateState(entityId, newState) {
        if (newState)
            this._states.set(entityId, newState);
        else
            this._states.delete(entityId);

        if (this._players.has(entityId))
            this._updatePlayer(entityId);
        // Groups appear on several players – sync all group switches
        if (this._ma.isPlayer(entityId))
            this._updateGroups();
        if (this._lightItems.has(entityId))
            this._updateLight(entityId);
        if (this._settings.get_strv('favorite-entities').includes(entityId))
            this.renderDevices();
    }

    _call(promise) {
        promise.catch(e => this._notifyError(e));
    }

    // --- Rooms ---------------------------------------------------------

    _visibleRooms() {
        return areas.visibleRooms(this._rooms, this._settings.get_strv('hidden-areas'));
    }

    renderRooms() {
        this._roomsSection.removeAll();
        this._roomItems.clear();
        this._lightItems.clear();
        this._forgetPlayers(id => !this._playersOutsideRooms().includes(id));

        const rooms = this._visibleRooms();
        this._roomsTitle.visible = rooms.length > 0;
        for (const room of rooms)
            this._addRoom(room);
    }

    _addRoom(room) {
        const sub = new PopupMenu.PopupSubMenuMenuItem(room.name, true);
        sub.icon.gicon = namedIcon('user-home-symbolic');

        const summary = new St.Label({
            style_class: 'home-bar-dim', y_align: Clutter.ActorAlign.CENTER,
        });
        // Insert before the expander arrow
        sub.insert_child_at_index(summary, sub.get_n_children() - 1);

        // One click: all lights of the room on/off – without opening the submenu
        const toggle = new St.Button({
            child: new St.Icon({gicon: namedIcon('display-brightness-symbolic'), style_class: 'popup-menu-icon'}),
            style_class: 'button home-bar-room-toggle',
            can_focus: true,
            accessible_name: format(_('Light %s'), room.name),
            y_align: Clutter.ActorAlign.CENTER,
            visible: room.lights.length > 0,
        });
        toggle.connect('clicked', () => {
            const service = areas.roomToggleService(room, this._states);
            this._call(this._ha.callService('light', service, {target: {entity_id: room.lights}}));
        });
        sub.insert_child_at_index(toggle, sub.get_n_children() - 1);

        for (const id of room.lights) {
            const s = this._states.get(id);
            const item = switchItem(entities.friendlyName(s, id), entities.isOn(s),
                on => this._ha.callService('light', entities.switchService(on), {target: {entity_id: id}}),
                {actual: () => entities.isOn(this._states.get(id)), onError: e => this._notifyError(e)});
            item.setSensitive(!entities.isUnavailable(s));
            sub.menu.addMenuItem(item);
            this._lightItems.set(id, item);
        }
        if (room.lights.length && room.players.length)
            sub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        for (const id of room.players)
            this._addPlayer(id, sub.menu, true);

        this._roomsSection.addMenuItem(sub);
        this._roomItems.set(room.id, {room, summary, toggle});
        this._updateRoom(room.id);
    }

    _roomOfLight(id) {
        return this._rooms.find(r => r.lights.includes(id));
    }

    _updateLight(id) {
        const s = this._states.get(id);
        const item = this._lightItems.get(id);
        syncSwitch(item, entities.isOn(s));
        item.setSensitive(!entities.isUnavailable(s));
        const room = this._roomOfLight(id);
        if (room)
            this._updateRoom(room.id);
    }

    _updateRoom(roomId) {
        const entry = this._roomItems.get(roomId);
        if (!entry)
            return;
        const {on, total, text} = areas.roomLightSummary(entry.room, this._states);
        entry.summary.text = text;
        entry.toggle.checked = on > 0;
        // No reachable light: keep the button visible (layout), but not clickable
        entry.toggle.reactive = total > 0;
        entry.toggle.can_focus = total > 0;
        entry.toggle.opacity = total > 0 ? 255 : 100;
    }

    /** Only for tools/devshell.sh: open the menu and the first room with players. */
    openForDebug() {
        this.menu.open();
        const items = this._roomsSection._getMenuItems();
        const rooms = this._visibleRooms();
        const i = Math.max(0, rooms.findIndex(r => r.players.length));
        items[i]?.setSubmenuShown?.(true);
    }

    // --- Devices (favorites) -------------------------------------------

    renderDevices() {
        this._devices.removeAll();
        const favorites = this._settings.get_strv('favorite-entities');
        if (!favorites.length) {
            this._devices.addMenuItem(new PopupMenu.PopupMenuItem(
                _('Choose favorites in the preferences'), {reactive: false}));
            return;
        }
        for (const id of favorites) {
            const s = this._states.get(id);
            const name = entities.friendlyName(s, id);

            switch (entities.deviceKind(id)) {
            case 'switch': {
                const item = switchItem(name, entities.isOn(s),
                    on => this._ha.callService('homeassistant', entities.switchService(on), {target: {entity_id: id}}),
                    {actual: () => entities.isOn(this._states.get(id)), onError: e => this._notifyError(e)});
                item.setSensitive(!entities.isUnavailable(s));
                this._devices.addMenuItem(item);
                break;
            }
            case 'scene': {
                const item = new PopupMenu.PopupImageMenuItem(name, namedIcon('starred-symbolic'));
                item.connect('activate', () =>
                    this._call(this._ha.callService('scene', 'turn_on', {target: {entity_id: id}})));
                this._devices.addMenuItem(item);
                break;
            }
            default:
                // Sensors and the like: display only
                this._devices.addMenuItem(new PopupMenu.PopupMenuItem(
                    entities.sensorText(s, id), {reactive: false}));
            }
        }
    }

    // --- Player --------------------------------------------------------

    _playersOutsideRooms() {
        return areas.playersOutsideRooms(this._ma.playerIds, this._visibleRooms());
    }

    renderPlayers() {
        this._playersSection.removeAll();
        this._forgetPlayers(id => this._playersOutsideRooms().includes(id));
        if (!this._loaded)
            return;

        const ids = this._playersOutsideRooms();
        this._musicTitle.visible = !this._ma.available || ids.length > 0 || this._ma.playerIds.size === 0;
        if (!this._ma.available) {
            this._addInfo(this._playersSection, _(ma.NOT_SET_UP_SHORT));
            return;
        }
        if (!this._ma.playerIds.size) {
            this._addInfo(this._playersSection, _('No Music Assistant players found'));
            return;
        }
        for (const id of ids)
            this._addPlayer(id, this._playersSection, false);
    }

    _addInfo(section, text) {
        const item = new PopupMenu.PopupMenuItem(text, {reactive: false});
        item.label.clutter_text.line_wrap = true;
        item.label.style_class = 'home-bar-dim';
        section.addMenuItem(item);
    }

    /** Forget items (clean up timeouts) whose menu is about to be rebuilt. */
    _forgetPlayers(predicate) {
        for (const [id, entry] of this._players) {
            if (!predicate(id))
                continue;
            if (entry.volTimeout)
                this._removeTimeout(entry.volTimeout);
            this._players.delete(id);
        }
    }

    /**
     * flat = true: as separate rows in the room submenu (submenus cannot be
     * nested); otherwise as a submenu of its own in the “Music” section.
     */
    _addPlayer(id, menu, flat) {
        let label;
        let icon;
        if (flat) {
            const head = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            icon = new St.Icon({gicon: namedIcon('audio-speakers-symbolic'), style_class: 'popup-menu-icon'});
            head.add_child(icon);
            label = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            head.add_child(label);
            menu.addMenuItem(head);
        } else {
            const sub = new PopupMenu.PopupSubMenuMenuItem('', true);
            sub.icon.gicon = namedIcon('audio-speakers-symbolic');
            icon = sub.icon;
            label = sub.label;
            menu.addMenuItem(sub);
            menu = sub.menu;
        }

        // One compact row: ⏮ ⏯ ⏭ and volume
        const row = new PopupMenu.PopupBaseMenuItem({activate: false});
        let playBtn = null;
        for (const [iconName, fn, name] of [
            ['media-skip-backward-symbolic', () => this._ma.previous(id), _('Previous')],
            ['media-playback-start-symbolic', () => this._ma.playPause(id), _('Play/Pause')],
            ['media-skip-forward-symbolic', () => this._ma.next(id), _('Next')],
        ]) {
            const btn = new St.Button({
                child: new St.Icon({gicon: namedIcon(iconName), style_class: 'popup-menu-icon'}),
                style_class: 'button home-bar-mini',
                can_focus: true,
                accessible_name: name,
                y_align: Clutter.ActorAlign.CENTER,
            });
            btn.connect('clicked', () => this._call(fn()));
            row.add_child(btn);
            playBtn ??= iconName === 'media-playback-start-symbolic' ? btn : null;
        }
        const slider = new Slider(0);
        slider.x_expand = true;
        slider.accessible_name = _('Volume');
        row.add_child(slider);
        menu.addMenuItem(row);

        const entry = {label, icon, slider, playBtn, volTimeout: 0, updating: false, groupItems: new Map()};
        slider.connect('notify::value', () => {
            if (entry.updating)
                return;
            // Debounce, so not every pixel triggers a service call
            if (entry.volTimeout)
                this._removeTimeout(entry.volTimeout);
            entry.volTimeout = this._addTimeout(200, () => {
                entry.volTimeout = 0;
                this._call(this._ma.setVolume(id, slider.value));
            });
        });

        // Grouping: switches for players of the same family
        const candidates = this._ma.groupCandidates(id, this._states);
        if (candidates.length) {
            const title = new PopupMenu.PopupMenuItem(_('Play together with'), {reactive: false});
            title.label.style_class = 'home-bar-dim';
            menu.addMenuItem(title);
            for (const other of candidates) {
                const name = this._playerNames?.get(other) ?? entities.friendlyName(this._states.get(other), other);
                const item = switchItem(name, ma.isGroupedWith(id, other, this._states),
                    on => this._ma.setGrouped(id, other, on, this._states),
                    {actual: () => ma.isGroupedWith(id, other, this._states), onError: e => this._notifyError(e)});
                item.setSensitive(!entities.isUnavailable(this._states.get(other)));
                menu.addMenuItem(item);
                entry.groupItems.set(other, item);
            }
        }

        this._players.set(id, entry);
        this._updatePlayer(id);
    }

    /** Redraw all players (e.g. when a cover has finished loading). */
    refreshPlayers() {
        for (const id of this._players.keys())
            this._updatePlayer(id);
    }

    _updatePlayer(id) {
        const entry = this._players.get(id);
        if (!entry)
            return;
        const s = this._states.get(id);
        entry.label.text = entities.playerLabel(s, id, this._playerNames?.get(id));
        entry.playBtn.child.gicon = namedIcon(entities.playButtonIcon(s));

        // Cover instead of the speaker icon as soon as it is loaded
        const cover = this.coverFor?.(s);
        if (cover) {
            entry.icon.gicon = cover.gicon;
            entry.icon.icon_size = 32;
        } else {
            entry.icon.gicon = null;
            entry.icon.gicon = namedIcon('audio-speakers-symbolic');
            entry.icon.icon_size = -1;
        }

        const volume = s?.attributes?.volume_level;
        if (typeof volume === 'number' && !entry.volTimeout) {
            entry.updating = true;
            entry.slider.value = volume;
            entry.updating = false;
        }
        this._updateSearchHint();
    }

    _updateGroups() {
        for (const [id, entry] of this._players) {
            for (const [other, item] of entry.groupItems) {
                syncSwitch(item, ma.isGroupedWith(id, other, this._states));
                item.setSensitive(!entities.isUnavailable(this._states.get(other)));
            }
        }
    }

    // --- Search --------------------------------------------------------

    _buildSearch() {
        this._searchItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._entry = new St.Entry({
            hint_text: _('Music, radio, audiobooks, podcasts …'),
            can_focus: true,
            x_expand: true,
            style_class: 'home-bar-search',
        });
        this._entry.clutter_text.connect('activate', () => this._search(this._entry.get_text()));
        this._searchItem.add_child(this._entry);
        this.menu.addMenuItem(this._searchItem);

        // Target player: the choice is remembered (search-target), empty = automatic
        this._targetItem = new PopupMenu.PopupSubMenuMenuItem('', true);
        this._targetItem.icon.gicon = namedIcon('audio-speakers-symbolic');
        // Fill it beforehand: an empty submenu cannot be opened (PopupSubMenu.open
        // returns early on isEmpty()). Only refresh it when opening.
        this._targetItem.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._fillTargets();
        });
        this.menu.addMenuItem(this._targetItem);
        this._targetSettingId = this._settings.connect('changed::search-target', () => {
            this._fillTargets();
            this._updateSearchHint();
        });

        this._searchSeq = 0;
        this._results = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._results);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (!open) {
                this._searchSeq++;
                this._results.removeAll();
            }
        });
    }

    _setSearchVisible(visible) {
        this._searchTitle.visible = visible;
        this._searchItem.visible = visible;
        this._targetItem.visible = visible && this._ma.playerIds.size > 0;
        if (visible) {
            this._fillTargets();
            this._updateSearchHint();
        }
    }

    _target() {
        return entities.targetPlayer(this._ma.playerIds, this._states, this._settings.get_string('search-target'));
    }

    _fillTargets() {
        const menu = this._targetItem.menu;
        menu.removeAll();
        const preferred = this._settings.get_string('search-target');
        for (const choice of entities.targetChoices(this._ma.playerIds, this._playerNames ?? new Map(), preferred)) {
            const item = new PopupMenu.PopupMenuItem(choice.label);
            item.setOrnament(choice.selected ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            item.connect('activate', () => this._settings.set_string('search-target', choice.id));
            menu.addMenuItem(item);
        }
    }

    _updateSearchHint() {
        const target = this._target();
        this._targetItem.label.text = entities.targetLabel(target, this._playerNames ?? new Map(),
            this._settings.get_string('search-target'));
        const name = this._states.get(target)?.attributes?.friendly_name;
        this._entry.hint_text = name
            ? format(_('Search & play on %s …'), name)
            : _('Music, radio, audiobooks, podcasts …');
    }

    async _search(query) {
        query = query.trim();
        const seq = ++this._searchSeq;
        this._results.removeAll();
        if (!query)
            return;

        this._results.addMenuItem(new PopupMenu.PopupMenuItem(_('Searching …'), {reactive: false}));
        try {
            const items = await this._ma.search(query, this._settings.get_int('search-limit'));
            // A newer search, a closed menu or a destroyed indicator: drop the answer
            if (seq !== this._searchSeq)
                return;
            this._results.removeAll();
            if (!items.length) {
                this._results.addMenuItem(new PopupMenu.PopupMenuItem(_('Nothing found'), {reactive: false}));
                return;
            }
            for (const it of items) {
                const label = it.subtitle ? `${it.name} – ${it.subtitle}` : it.name;
                const row = new PopupMenu.PopupImageMenuItem(label, namedIcon(TYPE_ICONS[it.type] ?? 'audio-x-generic-symbolic'));
                row.connect('activate', () => {
                    const target = this._target();
                    if (target)
                        this._call(this._ma.play(target, it));
                });
                this._results.addMenuItem(row);
            }
        } catch (e) {
            if (seq !== this._searchSeq)
                return;
            this._results.removeAll();
            this._notifyError(e);
        }
    }

    // --- Helpers -------------------------------------------------------

    notifyError(e) {
        this._notifyError(e);
    }

    _notifyError(e) {
        console.error('Home Bar:', e);
        this.setStatus(format(_('Error: %s'), describeError(e)));
    }

    _addTimeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
        return id;
    }

    _removeTimeout(id) {
        if (this._timeouts.delete(id))
            GLib.source_remove(id);
    }

    destroy() {
        this._searchSeq++;
        this._settings.disconnect(this._targetSettingId);
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        super.destroy();
    }
});
