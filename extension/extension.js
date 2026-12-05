// SPDX-License-Identifier: GPL-2.0-or-later
//
// Lifecycle of the GNOME Shell extension: get the token, connect, build the menu.
// Logic lives in core/ (desktop-neutral), platform access and UI in gnome/.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {listRooms} from './core/areas.js';
import {describeError} from './core/errors.js';
import {tokenDecision} from './core/keyring.js';
import {loadSnapshot} from './core/home.js';
import {MusicAssistant} from './core/musicAssistant.js';
import {createConnection, schedule} from './gnome/glib.js';
import {keyringLocked, lookupToken, unlockKeyring} from './gnome/secret.js';
import {HomeBarIndicator} from './gnome/indicator.js';
import {HomeBarQuickSettings} from './gnome/quickToggle.js';
import {Media} from './gnome/media.js';
import {HomeNotifications} from './gnome/notifications.js';
import {friendlyName, uniqueNames} from './core/entities.js';
import {playerNames} from './core/mpris.js';
import {_, format} from './core/i18n.js';
import {applyLanguage, resetLanguage} from './gnome/language.js';
import {ActionsService} from './gnome/actions.js';
import {setIconsDir} from './gnome/icons.js';
import {OPEN_MENU, PROVIDER, PercentSteps, activateCall, brightnessCall, brightnessTargets, homeActions} from './core/actions.js';

/** Brightness changes from a swipe are sent to Home Assistant at most this often. */
const BRIGHTNESS_INTERVAL_MS = 150;

export default class HomeBarExtension extends Extension {
    enable() {
        setIconsDir(this.dir.get_child('icons'), 'home-bar');
        this._settings = this.getSettings();
        applyLanguage(this, this._settings.get_string('language'));
        this._generation = 0;
        this._settingsIds = [
            this._settings.connect('changed::server-url', () => this._restart()),
            this._settings.connect('changed::token-serial', () => this._restart()),
            this._settings.connect('changed::favorite-entities', () => {
                this._indicator?.renderDevices();
                this._actions?.changed();
            }),
            this._settings.connect('changed::hidden-areas', () => {
                this._indicator?.renderAll();
                this._actions?.changed();
            }),
            this._settings.connect('changed::quick-room', () => this._renderQuickRoom()),
            this._settings.connect('changed::mpris-export', () => this._restart()),
            // All texts are created while building – rebuilding translates everything
            this._settings.connect('changed::language', () => {
                applyLanguage(this, this._settings.get_string('language'));
                this._restart();
            }),
        ];
        this._startActions();
        this._start();
    }

    disable() {
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = null;
        this._stopActions();
        this._stop();
        this._settings = null;
        resetLanguage();
        setIconsDir(null);
    }

    async _start() {
        const generation = ++this._generation;

        // Create the indicator right away, so a locked keyring (e.g. with auto-login)
        // does not look like a silent “Connecting …”.
        this._ha = createConnection(this._settings.get_string('server-url'));
        this._ma = new MusicAssistant(this._ha);
        this._indicator = new HomeBarIndicator(this._settings, this._ha, this._ma, () => this.openPreferences());
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._rooms = [];
        this._quick = new HomeBarQuickSettings({
            ha: this._ha,
            ma: this._ma,
            getStates: () => this._indicator.states,
            onError: e => this._indicator.notifyError(e),
            openPreferences: () => this.openPreferences(),
        });
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._quick);
        this._indicator.setStatus(_('Waiting for keyring …'));
        this._acquireToken(generation);
    }

    /** Get the token; retry later while the keyring is locked. */
    async _acquireToken(generation, attempt = 0) {
        this._cancelRetry = null;
        let token = null;
        let locked = false;
        let error = null;
        try {
            // Check for a lock first – otherwise lookupToken() could open a password
            // prompt on every attempt.
            locked = await keyringLocked().catch(() => false);
            if (!locked)
                token = await lookupToken();
        } catch (e) {
            error = e.message;
            console.error('Home Bar: cannot read the keyring:', e);
        }
        // Disabled or restarted while waiting? Then stop.
        if (generation !== this._generation || !this._settings)
            return;

        const decision = tokenDecision({token, locked, error, attempt});
        this._indicator.setUnlockAction(locked ? () => this._unlock() : null);
        if (!decision.connect) {
            this._indicator.setStatus(decision.status);
            this._cancelRetry = schedule(decision.retryMs, () => this._acquireToken(generation, attempt + 1));
            return;
        }
        this._ha.setToken(token);
        this._indicator.setStatus(_('Connecting …'));

        // Cover art and MPRIS export (players in the media widget, media-deck, media keys)
        this._media = new Media({
            ha: this._ha,
            getStates: () => this._indicator.states,
            baseUrl: this._settings.get_string('server-url'),
            getToken: () => token,
            names: id => {
                const room = this._rooms.find(r => r.players.includes(id));
                return playerNames({
                    // unique, even if two players have the same name (as in the menu)
                    playerName: uniqueNames(this._ma.playerIds, this._indicator.states).get(id) ??
                        friendlyName(this._indicator.states.get(id), id),
                    roomName: room?.name,
                    playersInRoom: room?.players.length ?? 1,
                });
            },
            onCoverLoaded: () => this._indicator?.refreshPlayers(),
            onRaise: () => this._indicator?.menu.open(),
            exportMpris: this._settings.get_boolean('mpris-export'),
        });
        this._indicator.coverFor = state => this._media?.cover(state) ?? null;

        // Notifications from Home Assistant (Mobile App device with local push)
        this._notifications = new HomeNotifications({
            ha: this._ha,
            settings: this._settings,
            baseUrl: this._settings.get_string('server-url'),
            getToken: () => token,
            appVersion: this.metadata['version-name'] ?? '0',
            logo: new Gio.FileIcon({file: this.dir.get_child('icons').get_child('logo.svg')}),
        });

        this._ha.on('ready', () => this._load(generation));
        this._ha.on('state-changed', data => {
            this._indicator.updateState(data.entity_id, data.new_state);
            this._quick.toggle.updateState(data.entity_id);
            this._media?.update(data.entity_id);
        });
        this._ha.on('disconnected', () => this._indicator.setStatus(_('Connection lost …')));
        this._ha.on('error', text => this._indicator.setStatus(text));
        this._ha.start();
    }

    /** Menu item “Unlock keyring …”: show the prompt, then retry at once. */
    async _unlock() {
        const generation = this._generation;
        try {
            await unlockKeyring();
        } catch (e) {
            console.error('Home Bar: unlocking failed:', e);
        }
        if (generation !== this._generation || !this._cancelRetry)
            return;
        this._cancelRetry();
        this._acquireToken(generation);
    }

    async _load(generation) {
        this._indicator.setStatus(_('Loading data …'));
        try {
            const snap = await loadSnapshot(this._ha);
            if (generation !== this._generation)
                return;
            this._ma.init(snap);
            const states = new Map(snap.states.map(s => [s.entity_id, s]));
            const rooms = listRooms({...snap, playerIds: this._ma.playerIds, states});
            const debug = GLib.getenv('HOME_BAR_DEBUG');
            if (debug)
                this._debugSummary(snap, rooms);
            this._indicator.setData(snap.states, rooms);
            this._rooms = rooms;
            this._actions?.changed();
            this._renderQuickRoom();
            this._media?.setPlayers(this._ma.playerIds);
            this._indicator.setStatus(snap.warnings.join('\n') || null);
            if (debug === 'open') // tools/devshell.sh: open the menu for screenshots
                this._indicator.openForDebug();
            if (debug === 'quick') // … or Quick Settings with the room menu
                this._openQuickForDebug(rooms);
        } catch (e) {
            if (generation !== this._generation)
                return;
            console.error('Home Bar: loading failed:', e);
            this._indicator.setStatus(format(_('Loading failed: %s'), describeError(e)));
        }
    }

    // ---- actions for other extensions (Quick Actions shortcuts and swipes, see core/actions.js)

    _startActions() {
        this._brightness = new Map();   // action id → {steps, pending, timer}
        try {
            this._actions = new ActionsService(PROVIDER, {
                list: () => this._offeredActions(),
                activate: id => this._activateAction(id),
                adjust: (id, delta) => this._adjustAction(id, delta),
            });
        } catch (e) {
            console.warn(`Home Bar: actions for other extensions are not available: ${e.message}`);
            this._actions = null;
        }
    }

    _stopActions() {
        for (const entry of this._brightness?.values() ?? [])
            entry.cancel?.();
        this._brightness = null;
        this._actions?.destroy();
        this._actions = null;
    }

    _offeredActions() {
        return homeActions({
            ...this._home(),
            favorites: this._settings.get_strv('favorite-entities'),
            hiddenAreas: this._settings.get_strv('hidden-areas'),
        });
    }

    /** Only what ListActions offers can be called (not any entity, not a hidden room). */
    _isOffered(id) {
        return this._offeredActions().some(([offered]) => offered === id);
    }

    _home() {
        return {rooms: this._rooms ?? [], states: this._indicator?.states ?? new Map()};
    }

    _send({domain, service, target, data}) {
        this._ha.callService(domain, service, {target, data}).catch(e => this._indicator?.notifyError(e));
    }

    _activateAction(id) {
        if (id === OPEN_MENU) {
            this._indicator?.menu.toggle();
            return Boolean(this._indicator);
        }
        const call = this._isOffered(id) ? activateCall(id, this._home()) : null;
        if (!call || !this._ha?.ready)
            return false;
        this._send(call);
        return true;
    }

    /** Brightness along a swipe: whole percent steps, sent at most every BRIGHTNESS_INTERVAL_MS. */
    _adjustAction(id, delta) {
        if (!this._isOffered(id) || !brightnessTargets(id, this._home()) || !this._ha?.ready)
            return false;
        if (delta === 0)
            return true;
        let entry = this._brightness.get(id);
        if (!entry) {
            entry = {steps: new PercentSteps(), pending: 0, cancel: null};
            this._brightness.set(id, entry);
        }
        entry.pending += delta;
        entry.cancel ??= schedule(BRIGHTNESS_INTERVAL_MS, () => {
            entry.cancel = null;
            const percent = entry.steps.add(entry.pending);
            entry.pending = 0;
            const lights = brightnessTargets(id, this._home());
            if (percent !== 0 && lights && this._ha?.ready)
                this._send(brightnessCall(lights, percent));
        });
        return true;
    }

    // Only with HOME_BAR_DEBUG (tools/devshell.sh): summary without token or content
    _debugSummary(snap, rooms) {
        const withStuff = rooms.filter(r => r.lights.length || r.players.length);
        console.log(`Home Bar [debug]: HA ${this._ha.haVersion}, ${snap.states.length} states, ` +
            `${snap.entityRegistry.length}/${snap.deviceRegistry.length} entities/devices in the registry, ` +
            `${snap.areas.length} rooms (${withStuff.length} with lights/players), ` +
            `${rooms.reduce((n, r) => n + r.lights.length, 0)} lights in rooms, ` +
            `${this._ma.playerIds.size} MA players, MA ${this._ma.available ? 'set up' : 'missing'}` +
            `${snap.warnings.length ? `, warnings: ${snap.warnings.join('; ')}` : ''}`);
        const states = new Map(snap.states.map(s => [s.entity_id, s.state]));
        const tally = {};
        for (const id of rooms.flatMap(r => r.lights))
            tally[states.get(id)] = (tally[states.get(id)] ?? 0) + 1;
        const allLights = snap.states.filter(s => s.entity_id.startsWith('light.'));
        console.log(`Home Bar [debug]: light states in rooms: ${JSON.stringify(tally)}, ` +
            `lights in total: ${allLights.length}, reachable: ` +
            `${allLights.filter(s => s.state === 'on' || s.state === 'off').length}`);
    }

    /** Quick Settings toggle for the chosen room (hidden if there is none). */
    _renderQuickRoom() {
        if (!this._quick)
            return;
        const id = this._settings.get_string('quick-room');
        this._quick.toggle.setRoom(this._rooms.find(r => r.id === id) ?? null);
    }

    /** Only HOME_BAR_DEBUG=quick: without a chosen room, show the first one with lights and players (not saved). */
    _openQuickForDebug(rooms) {
        if (!this._quick.toggle.room) {
            const room = rooms.find(r => r.lights.length && r.players.length) ??
                rooms.find(r => r.lights.length);
            this._quick.toggle.setRoom(room ?? null);
        }
        Main.panel.statusArea.quickSettings.menu.open();
        this._quick.toggle.menu.open();
    }

    _stop() {
        this._generation++;
        this._cancelRetry?.();
        this._cancelRetry = null;
        this._notifications?.destroy();
        this._notifications = null;
        this._ha?.offAll();
        this._ha?.stop();
        this._media?.destroy();
        this._media = null;
        this._quick?.destroy();
        this._indicator?.destroy();
        this._ha = null;
        this._ma = null;
        this._quick = null;
        this._indicator = null;
        this._rooms = [];
    }

    _restart() {
        this._stop();
        this._start();
    }
}
