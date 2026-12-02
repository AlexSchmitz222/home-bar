// SPDX-License-Identifier: GPL-2.0-or-later
//
// Wiring for cover art and MPRIS export: connects the rules from core/ (cover.js,
// mpris.js) with the adapters in gnome/ (covers.js, mpris.js). No shell UI – what
// happens when a cover is loaded or on “Raise” is plugged in by the caller.
import {coverSource, CoverCache} from '../core/cover.js';
import * as mpris from '../core/mpris.js';
import {createCoverLoader} from './covers.js';
import {MprisServer} from './mpris.js';

export class Media {
    /**
     * ha: HAConnection, getStates() → Map, baseUrl: server URL, getToken() → token,
     * names(id) → {identity, deviceName} (core/mpris.playerNames), onCoverLoaded() → redraw the UI,
     * onRaise() → open the menu, exportMpris: export players over MPRIS.
     */
    constructor({ha, getStates, baseUrl, getToken, names, onCoverLoaded, onRaise, exportMpris}) {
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
                names,
                artUrl: state => this.cover(state)?.uri ?? null,
            });
        }
    }

    /** Loaded cover {gicon, uri} or null (loads in the background). */
    cover(state) {
        return this._covers.get(coverSource(state, this._baseUrl));
    }

    /** Pin the covers of all players: the menu and media widget still show their files. */
    _pinCovers() {
        const states = this._getStates();
        const urls = [...this._playerIds]
            .map(id => coverSource(states.get(id), this._baseUrl)?.url)
            .filter(Boolean);
        this._covers.pin(urls);
    }

    /** Set the player list after (re)loading and sync all of them once. */
    setPlayers(playerIds) {
        // After reconnecting, retry everything (e.g. HA had just restarted)
        this._covers.forgetFailures();
        for (const id of this._playerIds) {
            if (!playerIds.has(id))
                this._sync?.update(id, undefined);
        }
        this._playerIds = new Set(playerIds);
        this._pinCovers();
        for (const id of this._playerIds)
            this._sync?.update(id, this._getStates().get(id));
    }

    /** A player changed. */
    update(id) {
        if (!this._playerIds.has(id))
            return;
        this._pinCovers();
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
            .catch(e => console.warn(`Home Bar: MPRIS command ${method} failed: ${e.message}`));
    }

    destroy() {
        this._sync?.removeAll();
        this._server?.destroy();
        this._covers.clear();
        this._loader.close();
    }
}
