// SPDX-License-Identifier: GPL-2.0-or-later
//
// Lebenszyklus der GNOME-Shell-Extension: Token holen, verbinden, Menü anlegen.
// Logik steckt in lib/core/ (desktop-neutral), Plattformzugriffe in lib/platform/.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {listRooms} from './lib/core/areas.js';
import {describeError} from './lib/core/errors.js';
import {loadSnapshot} from './lib/core/home.js';
import {MusicAssistant} from './lib/core/musicAssistant.js';
import {createConnection} from './lib/platform/glib.js';
import {lookupToken} from './lib/platform/secret.js';
import {HomeBarIndicator} from './ui/indicator.js';

export default class HomeBarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._generation = 0;
        this._settingsIds = [
            this._settings.connect('changed::server-url', () => this._restart()),
            this._settings.connect('changed::token-serial', () => this._restart()),
            this._settings.connect('changed::favorite-entities', () => this._indicator?.renderDevices()),
            this._settings.connect('changed::hidden-areas', () => this._indicator?.renderAll()),
        ];
        this._start();
    }

    disable() {
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = null;
        this._stop();
        this._settings = null;
    }

    async _start() {
        const generation = ++this._generation;

        // Indicator sofort anlegen, damit ein gesperrter Schlüsselbund (z. B. bei
        // Auto-Login) nicht wie ein stummes „Verbinde …“ aussieht.
        this._ha = createConnection(this._settings.get_string('server-url'));
        this._ma = new MusicAssistant(this._ha);
        this._indicator = new HomeBarIndicator(this._settings, this._ha, this._ma);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._indicator.setStatus('Warte auf Schlüsselbund …');

        let token = null;
        let keyringError = null;
        try {
            token = await lookupToken();
        } catch (e) {
            keyringError = e;
            console.error('Home Bar: Schlüsselbund nicht lesbar:', e);
        }
        // Während des Wartens deaktiviert oder neu gestartet? Dann abbrechen.
        if (generation !== this._generation || !this._settings)
            return;

        if (!token) {
            this._indicator.setStatus(keyringError
                ? `Schlüsselbund nicht lesbar: ${keyringError.message}`
                : 'Kein Token – bitte in den Einstellungen eintragen');
            return;
        }
        this._ha.setToken(token);
        this._indicator.setStatus('Verbinde …');

        this._ha.on('ready', () => this._load(generation));
        this._ha.on('state-changed', data =>
            this._indicator.updateState(data.entity_id, data.new_state));
        this._ha.on('disconnected', () => this._indicator.setStatus('Verbindung getrennt …'));
        this._ha.on('error', text => this._indicator.setStatus(text));
        this._ha.start();
    }

    async _load(generation) {
        this._indicator.setStatus('Lade Daten …');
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
            this._indicator.setStatus(snap.warnings.join('\n') || null);
            if (debug === 'open') // tools/devshell.sh --open: Menü für Screenshots aufklappen
                this._indicator.openForDebug();
        } catch (e) {
            if (generation !== this._generation)
                return;
            console.error('Home Bar: Laden fehlgeschlagen:', e);
            this._indicator.setStatus(`Fehler beim Laden: ${describeError(e)}`);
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

    _stop() {
        this._generation++;
        this._ha?.offAll();
        this._ha?.stop();
        this._indicator?.destroy();
        this._ha = null;
        this._ma = null;
        this._indicator = null;
    }

    _restart() {
        this._stop();
        this._start();
    }
}
