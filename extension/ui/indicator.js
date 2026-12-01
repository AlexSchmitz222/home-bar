// SPDX-License-Identifier: GPL-2.0-or-later
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const TYPE_ICONS = {
    track: 'audio-x-generic-symbolic',
    album: 'media-optical-symbolic',
    artist: 'avatar-default-symbolic',
    playlist: 'view-list-symbolic',
    radio: 'network-wireless-symbolic',
    audiobook: 'accessories-dictionary-symbolic',
    podcast: 'audio-input-microphone-symbolic',
};

const STATE_DE = {
    playing: 'spielt',
    paused: 'pausiert',
    idle: 'bereit',
    off: 'aus',
    unavailable: 'nicht erreichbar',
};

const SWITCHABLE = ['light', 'switch', 'fan', 'input_boolean', 'automation', 'script'];

export const HomeHubIndicator = GObject.registerClass(
class HomeHubIndicator extends PanelMenu.Button {
    _init(extension, ha, ma) {
        super._init(0.0, 'Home Hub');
        this._settings = extension.getSettings();
        this._ha = ha;
        this._ma = ma;
        this._states = new Map();
        this._players = new Map();
        this._timeouts = new Set();

        this.add_child(new St.Icon({icon_name: 'user-home-symbolic', style_class: 'system-status-icon'}));

        this._status = new PopupMenu.PopupMenuItem('Verbinde …', {reactive: false});
        this.menu.addMenuItem(this._status);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Geräte'));
        this._devices = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._devices);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Musik'));
        this._playersSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._playersSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Suche'));
        this._buildSearch();
    }

    // --- Status / Daten ------------------------------------------------

    setStatus(text) {
        this._status.visible = !!text;
        if (text)
            this._status.label.text = text;
    }

    setStates(states) {
        this._states = new Map(states.map(s => [s.entity_id, s]));
        this.renderDevices();
        this.renderPlayers();
    }

    updateState(entityId, newState) {
        if (newState)
            this._states.set(entityId, newState);
        else
            this._states.delete(entityId);

        if (this._ma.isPlayer(entityId))
            this._updatePlayer(entityId);
        else if (this._settings.get_strv('favorite-entities').includes(entityId))
            this.renderDevices(); // einfach & robust; bei vielen Favoriten gezielt updaten
    }

    // --- Geräte --------------------------------------------------------

    renderDevices() {
        this._devices.removeAll();
        const favorites = this._settings.get_strv('favorite-entities');
        if (!favorites.length) {
            this._devices.addMenuItem(new PopupMenu.PopupMenuItem(
                'Favoriten in den Einstellungen festlegen', {reactive: false}));
            return;
        }
        for (const id of favorites) {
            const s = this._states.get(id);
            const name = s?.attributes?.friendly_name ?? id;
            const domain = id.split('.')[0];

            if (SWITCHABLE.includes(domain)) {
                const item = new PopupMenu.PopupSwitchMenuItem(name, s?.state === 'on');
                item.connect('toggled', () => {
                    this._ha.callService('homeassistant', 'toggle', {target: {entity_id: id}})
                        .catch(e => this._notifyError(e));
                });
                this._devices.addMenuItem(item);
            } else if (domain === 'scene') {
                const item = new PopupMenu.PopupImageMenuItem(name, 'starred-symbolic');
                item.connect('activate', () => {
                    this._ha.callService('scene', 'turn_on', {target: {entity_id: id}})
                        .catch(e => this._notifyError(e));
                });
                this._devices.addMenuItem(item);
            } else {
                // Sensoren & Co.: nur anzeigen
                const unit = s?.attributes?.unit_of_measurement ?? '';
                this._devices.addMenuItem(new PopupMenu.PopupMenuItem(
                    `${name}: ${s?.state ?? '–'} ${unit}`.trim(), {reactive: false}));
            }
        }
    }

    // --- Player --------------------------------------------------------

    renderPlayers() {
        this._playersSection.removeAll();
        this._players.clear();

        if (!this._ma.playerIds.size) {
            this._playersSection.addMenuItem(new PopupMenu.PopupMenuItem(
                'Keine Music-Assistant-Player gefunden', {reactive: false}));
            return;
        }

        for (const id of this._ma.playerIds) {
            const sub = new PopupMenu.PopupSubMenuMenuItem('', true);
            sub.icon.icon_name = 'audio-speakers-symbolic';

            // Steuerleiste
            const controls = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            const box = new St.BoxLayout({x_expand: true, x_align: Clutter.ActorAlign.CENTER, style_class: 'home-hub-controls'});
            for (const [icon, fn] of [
                ['media-skip-backward-symbolic', () => this._ma.previous(id)],
                ['media-playback-start-symbolic', () => this._ma.playPause(id)],
                ['media-skip-forward-symbolic', () => this._ma.next(id)],
            ]) {
                const btn = new St.Button({
                    child: new St.Icon({icon_name: icon}),
                    style_class: 'button home-hub-button',
                    can_focus: true,
                });
                btn.connect('clicked', () => fn().catch(e => this._notifyError(e)));
                box.add_child(btn);
            }
            controls.add_child(box);
            sub.menu.addMenuItem(controls);

            // Lautstärke
            const volItem = new PopupMenu.PopupBaseMenuItem({activate: false});
            volItem.add_child(new St.Icon({icon_name: 'audio-volume-medium-symbolic', style_class: 'popup-menu-icon'}));
            const slider = new Slider(0);
            slider.x_expand = true;
            volItem.add_child(slider);
            sub.menu.addMenuItem(volItem);

            const entry = {sub, slider, playBtn: box.get_child_at_index(1), volTimeout: 0, updating: false};
            slider.connect('notify::value', () => {
                if (entry.updating)
                    return;
                // Entprellen, damit nicht jeder Pixel einen Dienstaufruf auslöst
                if (entry.volTimeout)
                    this._removeTimeout(entry.volTimeout);
                entry.volTimeout = this._addTimeout(200, () => {
                    entry.volTimeout = 0;
                    this._ma.setVolume(id, slider.value).catch(e => this._notifyError(e));
                });
            });

            this._players.set(id, entry);
            this._playersSection.addMenuItem(sub);
            this._updatePlayer(id);
        }
    }

    _updatePlayer(id) {
        const entry = this._players.get(id);
        if (!entry)
            return;
        const s = this._states.get(id);
        const a = s?.attributes ?? {};
        const name = a.friendly_name ?? id;
        const nowPlaying = [a.media_title, a.media_artist].filter(Boolean).join(' – ');

        entry.sub.label.text = nowPlaying && s?.state === 'playing'
            ? `${name}: ${nowPlaying}`
            : `${name} (${STATE_DE[s?.state] ?? s?.state ?? '?'})`;

        entry.playBtn.child.icon_name = s?.state === 'playing'
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';

        if (typeof a.volume_level === 'number' && !entry.volTimeout) {
            entry.updating = true;
            entry.slider.value = a.volume_level;
            entry.updating = false;
        }
        this._updateSearchHint();
    }

    // Ziel für Suchergebnisse: spielender Player, sonst der erste
    _targetPlayer() {
        const ids = [...this._ma.playerIds];
        return ids.find(id => this._states.get(id)?.state === 'playing') ?? ids[0] ?? null;
    }

    // --- Suche ---------------------------------------------------------

    _buildSearch() {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._entry = new St.Entry({
            hint_text: 'Musik, Radio, Hörbücher, Podcasts …',
            can_focus: true,
            x_expand: true,
            style_class: 'home-hub-search',
        });
        this._entry.clutter_text.connect('activate', () => this._search(this._entry.get_text()));
        item.add_child(this._entry);
        this.menu.addMenuItem(item);

        this._results = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._results);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (!open)
                this._results.removeAll();
        });
    }

    _updateSearchHint() {
        const target = this._targetPlayer();
        const name = this._states.get(target)?.attributes?.friendly_name;
        this._entry.hint_text = name
            ? `Suchen & abspielen auf ${name} …`
            : 'Musik, Radio, Hörbücher, Podcasts …';
    }

    async _search(query) {
        query = query.trim();
        this._results.removeAll();
        if (!query)
            return;

        this._results.addMenuItem(new PopupMenu.PopupMenuItem('Suche …', {reactive: false}));
        try {
            const items = await this._ma.search(query, this._settings.get_int('search-limit'));
            this._results.removeAll();
            if (!items.length) {
                this._results.addMenuItem(new PopupMenu.PopupMenuItem('Nichts gefunden', {reactive: false}));
                return;
            }
            for (const it of items) {
                const label = it.subtitle ? `${it.name} – ${it.subtitle}` : it.name;
                const row = new PopupMenu.PopupImageMenuItem(label, TYPE_ICONS[it.type] ?? 'audio-x-generic-symbolic');
                row.connect('activate', () => {
                    const target = this._targetPlayer();
                    if (target)
                        this._ma.play(target, it).catch(e => this._notifyError(e));
                });
                this._results.addMenuItem(row);
            }
        } catch (e) {
            this._results.removeAll();
            this._notifyError(e);
        }
    }

    // --- Hilfen --------------------------------------------------------

    _notifyError(e) {
        logError(e, 'Home Hub');
        this.setStatus(`Fehler: ${e.message}`);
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
        GLib.source_remove(id);
        this._timeouts.delete(id);
    }

    destroy() {
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        super.destroy();
    }
});
