// SPDX-License-Identifier: GPL-2.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {HAClient} from './lib/haClient.js';
import {MusicAssistant} from './lib/musicAssistant.js';
import {lookupToken} from './lib/secret.js';
import {HomeHubIndicator} from './ui/indicator.js';

export default class HomeHubExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._generation = 0;
        this._settingsIds = [
            this._settings.connect('changed::server-url', () => this._restart()),
            this._settings.connect('changed::token-serial', () => this._restart()),
            this._settings.connect('changed::favorite-entities', () => this._indicator?.renderDevices()),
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

        let token = null;
        try {
            token = await lookupToken();
        } catch (e) {
            logError(e, 'Home Hub: Schlüsselbund nicht lesbar');
        }
        // Während des Wartens deaktiviert oder neu gestartet? Dann abbrechen.
        if (generation !== this._generation || !this._settings)
            return;

        this._ha = new HAClient(this._settings.get_string('server-url'), token ?? '');
        this._ma = new MusicAssistant(this._ha);
        this._indicator = new HomeHubIndicator(this, this._ha, this._ma);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        if (!token) {
            this._indicator.setStatus('Kein Token – bitte in den Einstellungen eintragen');
            return;
        }

        this._ha.connect('ready', async () => {
            try {
                await this._ma.init();
                this._indicator.setStates(await this._ha.getStates());
                this._indicator.setStatus(this._ma.available ? null : 'Music Assistant nicht gefunden');
            } catch (e) {
                logError(e, 'Home Hub');
                this._indicator.setStatus(`Fehler beim Laden: ${e.message}`);
            }
        });
        this._ha.connect('state-changed', (_src, data) =>
            this._indicator.updateState(data.entity_id, data.new_state));
        this._ha.connect('disconnected', () => this._indicator.setStatus('Verbindung getrennt …'));
        this._ha.connect('error', (_src, msg) => this._indicator.setStatus(msg));

        this._ha.start();
    }

    _stop() {
        this._generation++;
        this._ha?.disconnectAll();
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
