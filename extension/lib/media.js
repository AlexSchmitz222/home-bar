// SPDX-License-Identifier: GPL-2.0-or-later
//
// Verdrahtung für Cover-Art und MPRIS-Export: verbindet die Regeln aus lib/core/
// (cover.js, mpris.js) mit den Adaptern aus lib/platform/. Keine Shell-Oberfläche –
// was beim Laden eines Covers oder bei „Raise“ passiert, steckt der Aufrufer ein.
import {coverSource, CoverCache} from './core/cover.js';
import * as mpris from './core/mpris.js';
import {createCoverLoader} from './platform/covers.js';
import {MprisServer} from './platform/mpris.js';

export class Media {
    /**
     * ha: HAConnection, getStates() → Map, baseUrl: Server-URL, getToken() → Token,
     * deviceName(id) → Raum/Name, onCoverLoaded() → Oberfläche neu zeichnen,
     * onRaise() → Menü öffnen, exportMpris: Player als MPRIS anmelden.
     */
    constructor({ha, getStates, baseUrl, getToken, deviceName, onCoverLoaded, onRaise, exportMpris}) {
        this._ha = ha;
        this._getStates = getStates;
        this._baseUrl = baseUrl;
        this._onRaise = onRaise;
        this._playerIds = new Set();

        this._loader = createCoverLoader(getToken);
        this._covers = new CoverCache({
            load: source => this._loader.load(source),
            evict: value => this._loader.evict(value),
            onLoaded: () => {
                onCoverLoaded();
                for (const id of this._playerIds)
                    this._sync?.update(id, this._getStates().get(id));
            },
        });

        if (exportMpris) {
            this._server = new MprisServer({
                onCommand: (id, method, args) => this._command(id, method, args),
                getPosition: id => mpris.position(this._getStates().get(id), Date.now()),
            });
            this._sync = new mpris.MprisSync({
                server: this._server,
                deviceName,
                artUrl: state => this.cover(state)?.uri ?? null,
            });
        }
    }

    /** Geladenes Cover {gicon, uri} oder null (lädt im Hintergrund nach). */
    cover(state) {
        return this._covers.get(coverSource(state, this._baseUrl));
    }

    /** Player-Liste nach dem Laden setzen und alle einmal abgleichen. */
    setPlayers(playerIds) {
        for (const id of this._playerIds) {
            if (!playerIds.has(id))
                this._sync?.update(id, undefined);
        }
        this._playerIds = new Set(playerIds);
        for (const id of this._playerIds)
            this._sync?.update(id, this._getStates().get(id));
    }

    /** Ein Player hat sich geändert. */
    update(id) {
        if (this._playerIds.has(id))
            this._sync?.update(id, this._getStates().get(id));
    }

    _command(id, method, args) {
        if (method === 'Raise') {
            this._onRaise();
            return;
        }
        const call = mpris.commandToService(method, args, this._getStates().get(id), Date.now());
        if (!call)
            return;
        this._ha.callService(call.domain, call.service, {target: {entity_id: id}, data: call.data})
            .catch(e => console.warn(`Home Bar: MPRIS-Befehl ${method} fehlgeschlagen: ${e.message}`));
    }

    destroy() {
        this._sync?.removeAll();
        this._server?.destroy();
        this._covers.clear();
        this._loader.close();
    }
}
