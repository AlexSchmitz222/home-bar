// SPDX-License-Identifier: GPL-2.0-or-later
//
// Toggle for the favorite room in Quick Settings (GNOME Shell UI).
// Click = all lights of the room on/off, menu = single lights, volume, scenes.
// Rules and texts come from core/areas.js.
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import * as entities from '../core/entities.js';
import * as areas from '../core/areas.js';
import {schedule} from './glib.js';
import {switchItem, syncSwitch} from './switchItem.js';
import {addToQuickMenuHeader, settingsButton} from './settingsButton.js';
import {icon as namedIcon} from './icons.js';
import {_} from '../core/i18n.js';

const ICON = 'display-brightness-symbolic';

const RoomToggle = GObject.registerClass(
class RoomToggle extends QuickMenuToggle {
    constructor({ha, ma, getStates, onError, openPreferences}) {
        super({title: 'Home Bar', gicon: namedIcon(ICON), toggleMode: false});
        this._ha = ha;
        this._ma = ma;
        this._getStates = getStates;
        this._onError = onError;
        this._openPreferences = openPreferences;
        this._room = null;
        this._lightItems = new Map(); // entity_id → PopupSwitchMenuItem
        this._players = new Map();    // entity_id → {label, slider, playBtn, cancel, updating}
        addToQuickMenuHeader(this.menu, settingsButton('home-bar', () => {
            Main.panel.closeQuickSettings();
            this._openPreferences();
        }));

        this.connect('clicked', () => {
            if (!this._room)
                return;
            // No reachable light (or none at all): open the menu instead of an empty call
            if (!areas.quickToggleState(this._room, this._getStates()).reactive) {
                this.menu.open();
                return;
            }
            const service = areas.roomToggleService(this._room, this._getStates());
            this._call(this._ha.callService('light', service, {target: {entity_id: this._room.lights}}));
        });
    }

    get room() {
        return this._room;
    }

    _call(promise) {
        promise.catch(e => this._onError(e));
    }

    /** Show a room (from core/areas.listRooms); null hides the toggle. */
    setRoom(room) {
        this._cancelVolumes();
        this._room = room;
        this._lightItems.clear();
        this._players.clear();
        this.menu.removeAll();
        this.visible = !!room;
        if (!room)
            return;

        this.title = room.name;
        this.menu.setHeader(namedIcon(ICON), 'Home Bar', room.name);
        const states = this._getStates();

        // Single lights only if there is more than one – otherwise the toggle is enough
        if (room.lights.length > 1) {
            for (const id of room.lights) {
                const s = states.get(id);
                const item = switchItem(entities.friendlyName(s, id), entities.isOn(s),
                    on => this._ha.callService('light', entities.switchService(on), {target: {entity_id: id}}),
                    {actual: () => entities.isOn(this._getStates().get(id)), onError: e => this._onError(e)});
                this.menu.addMenuItem(item);
                this._lightItems.set(id, item);
            }
        }

        if (room.players.length) {
            if (this._lightItems.size)
                this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Volume')));
            for (const id of room.players)
                this._addPlayer(id, room.players.length > 1);
        }

        if (room.scenes.length) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Scenes')));
            for (const id of room.scenes) {
                const item = new PopupMenu.PopupImageMenuItem(
                    entities.friendlyName(states.get(id), id), namedIcon('starred-symbolic'));
                item.connect('activate', () =>
                    this._call(this._ha.callService('scene', 'turn_on', {target: {entity_id: id}})));
                this.menu.addMenuItem(item);
            }
        }

        this._sync();
        for (const id of this._players.keys())
            this._updatePlayer(id);
    }

    /** An entity changed. */
    updateState(entityId) {
        if (!this._room)
            return;
        const item = this._lightItems.get(entityId);
        if (item) {
            const s = this._getStates().get(entityId);
            syncSwitch(item, entities.isOn(s));
            item.setSensitive(!entities.isUnavailable(s));
        }
        if (this._room.lights.includes(entityId))
            this._sync();
        if (this._players.has(entityId))
            this._updatePlayer(entityId);
    }

    _sync() {
        const states = this._getStates();
        const {checked, subtitle} = areas.quickToggleState(this._room, states);
        this.checked = checked;
        this.subtitle = subtitle;
        // header: the extension's name, as in all of its menus; below it the room
        this.menu.setHeader(namedIcon(ICON), 'Home Bar', subtitle ? `${this._room.name} – ${subtitle}` : this._room.name);
        for (const [id, item] of this._lightItems)
            item.setSensitive(!entities.isUnavailable(states.get(id)));
    }

    // Volume row: [name] / slider + play/pause
    _addPlayer(id, withName) {
        let label = null;
        if (withName) {
            label = new PopupMenu.PopupMenuItem('', {reactive: false});
            label.label.style_class = 'home-bar-dim';
            this.menu.addMenuItem(label);
        }
        const row = new PopupMenu.PopupBaseMenuItem({activate: false});
        row.add_child(new St.Icon({gicon: namedIcon('audio-volume-medium-symbolic'), style_class: 'popup-menu-icon'}));
        const slider = new Slider(0);
        slider.x_expand = true;
        row.add_child(slider);
        const playBtn = new St.Button({
            child: new St.Icon({gicon: namedIcon('media-playback-start-symbolic'), style_class: 'popup-menu-icon'}),
            style_class: 'button home-bar-mini',
            can_focus: true,
            accessible_name: _('Play/Pause'),
            y_align: Clutter.ActorAlign.CENTER,
        });
        playBtn.connect('clicked', () => this._call(this._ma.playPause(id)));
        row.add_child(playBtn);
        this.menu.addMenuItem(row);

        const entry = {label: label?.label ?? null, slider, playBtn, cancel: null, updating: false};
        slider.connect('notify::value', () => {
            if (entry.updating)
                return;
            // Debounce, so not every pixel triggers a service call
            entry.cancel?.();
            entry.cancel = schedule(200, () => {
                entry.cancel = null;
                this._call(this._ma.setVolume(id, slider.value));
            });
        });
        this._players.set(id, entry);
    }

    _updatePlayer(id) {
        const entry = this._players.get(id);
        const s = this._getStates().get(id);
        if (entry.label)
            entry.label.text = entities.friendlyName(s, id);
        entry.playBtn.child.gicon = namedIcon(entities.playButtonIcon(s));
        entry.playBtn.reactive = !entities.isUnavailable(s);
        const volume = s?.attributes?.volume_level;
        if (typeof volume === 'number' && !entry.cancel) {
            entry.updating = true;
            entry.slider.value = volume;
            entry.updating = false;
        }
    }

    _cancelVolumes() {
        for (const entry of this._players.values())
            entry.cancel?.();
    }

    destroy() {
        this._cancelVolumes();
        this._players.clear();
        super.destroy();
    }
});

/** Container for Quick Settings; the toggle stays invisible until a room is set. */
export const HomeBarQuickSettings = GObject.registerClass(
class HomeBarQuickSettings extends SystemIndicator {
    constructor(options) {
        super();
        this.toggle = new RoomToggle(options);
        this.toggle.visible = false;
        this.quickSettingsItems.push(this.toggle);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        super.destroy();
    }
});
