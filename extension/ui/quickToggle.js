// SPDX-License-Identifier: GPL-2.0-or-later
//
// Schalter für den Lieblingsraum in den Schnelleinstellungen (GNOME-Shell-Oberfläche).
// Klick = alle Lichter des Raums an/aus, Menü = einzelne Lichter, Lautstärke, Szenen.
// Regeln und Texte kommen aus lib/core/areas.js.
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import * as entities from '../lib/core/entities.js';
import * as areas from '../lib/core/areas.js';
import {schedule} from '../lib/platform/glib.js';
import {switchItem, syncSwitch} from './switchItem.js';
import {_} from '../lib/core/i18n.js';

const ICON = 'display-brightness-symbolic';

const RoomToggle = GObject.registerClass(
class RoomToggle extends QuickMenuToggle {
    constructor({ha, ma, getStates, onError, openPreferences}) {
        super({title: 'Home Bar', iconName: ICON, toggleMode: false});
        this._ha = ha;
        this._ma = ma;
        this._getStates = getStates;
        this._onError = onError;
        this._openPreferences = openPreferences;
        this._room = null;
        this._lightItems = new Map(); // entity_id → PopupSwitchMenuItem
        this._players = new Map();    // entity_id → {label, slider, playBtn, cancel, updating}

        this.connect('clicked', () => {
            if (!this._room)
                return;
            // Kein Licht erreichbar (oder keins da): statt eines leeren Aufrufs das Menü öffnen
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

    /** Raum (aus core/areas.listRooms) anzeigen; null blendet den Schalter aus. */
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
        this.menu.setHeader(ICON, room.name, '');
        const states = this._getStates();

        // Einzelne Lichter nur, wenn es mehr als eins gibt – sonst reicht der Schalter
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
                    entities.friendlyName(states.get(id), id), 'starred-symbolic');
                item.connect('activate', () =>
                    this._call(this._ha.callService('scene', 'turn_on', {target: {entity_id: id}})));
                this.menu.addMenuItem(item);
            }
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction(_('Home Bar Preferences'), () => this._openPreferences());

        this._sync();
        for (const id of this._players.keys())
            this._updatePlayer(id);
    }

    /** Eine Entität hat sich geändert. */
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
        this.menu.setHeader(ICON, this._room.name, subtitle);
        for (const [id, item] of this._lightItems)
            item.setSensitive(!entities.isUnavailable(states.get(id)));
    }

    // Lautstärkezeile: [Name] / Slider + Abspielen/Pause
    _addPlayer(id, withName) {
        let label = null;
        if (withName) {
            label = new PopupMenu.PopupMenuItem('', {reactive: false});
            label.label.style_class = 'home-bar-dim';
            this.menu.addMenuItem(label);
        }
        const row = new PopupMenu.PopupBaseMenuItem({activate: false});
        row.add_child(new St.Icon({icon_name: 'audio-volume-medium-symbolic', style_class: 'popup-menu-icon'}));
        const slider = new Slider(0);
        slider.x_expand = true;
        row.add_child(slider);
        const playBtn = new St.Button({
            child: new St.Icon({icon_name: 'media-playback-start-symbolic', style_class: 'popup-menu-icon'}),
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
            // Entprellen, damit nicht jeder Pixel einen Dienstaufruf auslöst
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
        entry.playBtn.child.icon_name = entities.playButtonIcon(s);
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

/** Träger für die Schnelleinstellungen; Schalter ist unsichtbar, bis ein Raum gesetzt ist. */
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
