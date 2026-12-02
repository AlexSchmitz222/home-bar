// SPDX-License-Identifier: GPL-2.0-or-later
//
// Lebenszyklus der GNOME-Shell-Extension: Token holen, verbinden, Menü anlegen.
// Logik steckt in lib/core/ (desktop-neutral), Plattformzugriffe in lib/platform/.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {listRooms} from './lib/core/areas.js';
import {describeError} from './lib/core/errors.js';
import {tokenDecision} from './lib/core/keyring.js';
import {loadSnapshot} from './lib/core/home.js';
import {MusicAssistant} from './lib/core/musicAssistant.js';
import {createConnection, schedule} from './lib/platform/glib.js';
import {keyringLocked, lookupToken, unlockKeyring} from './lib/platform/secret.js';
import {HomeBarIndicator} from './ui/indicator.js';
import {HomeBarQuickSettings} from './ui/quickToggle.js';
import {Media} from './lib/media.js';
import {friendlyName, uniqueNames} from './lib/core/entities.js';
import {playerNames} from './lib/core/mpris.js';
import {_, format} from './lib/core/i18n.js';
import {applyLanguage, resetLanguage} from './lib/platform/language.js';

export default class HomeBarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        applyLanguage(this, this._settings.get_string('language'));
        this._generation = 0;
        this._settingsIds = [
            this._settings.connect('changed::server-url', () => this._restart()),
            this._settings.connect('changed::token-serial', () => this._restart()),
            this._settings.connect('changed::favorite-entities', () => this._indicator?.renderDevices()),
            this._settings.connect('changed::hidden-areas', () => this._indicator?.renderAll()),
            this._settings.connect('changed::quick-room', () => this._renderQuickRoom()),
            this._settings.connect('changed::mpris-export', () => this._restart()),
            // Alle Texte entstehen beim Aufbau – neu aufbauen übersetzt alles
            this._settings.connect('changed::language', () => {
                applyLanguage(this, this._settings.get_string('language'));
                this._restart();
            }),
        ];
        this._start();
    }

    disable() {
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = null;
        this._stop();
        this._settings = null;
        resetLanguage();
    }

    async _start() {
        const generation = ++this._generation;

        // Indicator sofort anlegen, damit ein gesperrter Schlüsselbund (z. B. bei
        // Auto-Login) nicht wie ein stummes „Verbinde …“ aussieht.
        this._ha = createConnection(this._settings.get_string('server-url'));
        this._ma = new MusicAssistant(this._ha);
        this._indicator = new HomeBarIndicator(this._settings, this._ha, this._ma);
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

    /** Token holen; bei gesperrtem Schlüsselbund später erneut versuchen. */
    async _acquireToken(generation, attempt = 0) {
        this._cancelRetry = null;
        let token = null;
        let locked = false;
        let error = null;
        try {
            // Erst nachsehen, ob gesperrt – lookupToken() könnte sonst bei jedem
            // Versuch eine Passwortabfrage öffnen.
            locked = await keyringLocked().catch(() => false);
            if (!locked)
                token = await lookupToken();
        } catch (e) {
            error = e.message;
            console.error('Home Bar: Schlüsselbund nicht lesbar:', e);
        }
        // Während des Wartens deaktiviert oder neu gestartet? Dann abbrechen.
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

        // Cover-Art und MPRIS-Export (Player in der Medienanzeige, media-deck, Medientasten)
        this._media = new Media({
            ha: this._ha,
            getStates: () => this._indicator.states,
            baseUrl: this._settings.get_string('server-url'),
            getToken: () => token,
            names: id => {
                const room = this._rooms.find(r => r.players.includes(id));
                return playerNames({
                    // eindeutig, auch wenn zwei Player gleich heißen (wie im Menü)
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

    /** Menüeintrag „Schlüsselbund entsperren …“: Abfrage zeigen, danach sofort neu versuchen. */
    async _unlock() {
        const generation = this._generation;
        try {
            await unlockKeyring();
        } catch (e) {
            console.error('Home Bar: Entsperren fehlgeschlagen:', e);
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
            this._renderQuickRoom();
            this._media?.setPlayers(this._ma.playerIds);
            this._indicator.setStatus(snap.warnings.join('\n') || null);
            if (debug === 'open') // tools/devshell.sh: Menü für Screenshots aufklappen
                this._indicator.openForDebug();
            if (debug === 'quick') // … bzw. die Schnelleinstellungen mit dem Raum-Menü
                this._openQuickForDebug(rooms);
        } catch (e) {
            if (generation !== this._generation)
                return;
            console.error('Home Bar: Laden fehlgeschlagen:', e);
            this._indicator.setStatus(format(_('Loading failed: %s'), describeError(e)));
        }
    }

    // Nur mit HOME_BAR_DEBUG (tools/devshell.sh): Zusammenfassung ohne Token/Inhalte
    _debugSummary(snap, rooms) {
        const withStuff = rooms.filter(r => r.lights.length || r.players.length);
        console.log(`Home Bar [debug]: HA ${this._ha.haVersion}, ${snap.states.length} States, ` +
            `${snap.entityRegistry.length}/${snap.deviceRegistry.length} Entitäten/Geräte in der Registry, ` +
            `${snap.areas.length} Räume (${withStuff.length} mit Licht/Player), ` +
            `${rooms.reduce((n, r) => n + r.lights.length, 0)} Lichter in Räumen, ` +
            `${this._ma.playerIds.size} MA-Player, MA ${this._ma.available ? 'eingerichtet' : 'fehlt'}` +
            `${snap.warnings.length ? `, Warnungen: ${snap.warnings.join('; ')}` : ''}`);
        const states = new Map(snap.states.map(s => [s.entity_id, s.state]));
        const tally = {};
        for (const id of rooms.flatMap(r => r.lights))
            tally[states.get(id)] = (tally[states.get(id)] ?? 0) + 1;
        const allLights = snap.states.filter(s => s.entity_id.startsWith('light.'));
        console.log(`Home Bar [debug]: Licht-Zustände in Räumen: ${JSON.stringify(tally)}, ` +
            `Lichter gesamt: ${allLights.length}, davon erreichbar: ` +
            `${allLights.filter(s => s.state === 'on' || s.state === 'off').length}`);
    }

    /** Schalter in den Schnelleinstellungen für den gewählten Raum (ausgeblendet, wenn keiner). */
    _renderQuickRoom() {
        if (!this._quick)
            return;
        const id = this._settings.get_string('quick-room');
        this._quick.toggle.setRoom(this._rooms.find(r => r.id === id) ?? null);
    }

    /** Nur HOME_BAR_DEBUG=quick: ohne gewählten Raum den ersten mit Licht und Player zeigen (ungespeichert). */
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
