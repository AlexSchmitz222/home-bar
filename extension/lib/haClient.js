// SPDX-License-Identifier: GPL-2.0-or-later
// Schlanker Home-Assistant-WebSocket-Client (Soup 3).
// Signale: 'ready', 'disconnected', 'error' (msg), 'state-changed' (data)
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

const RECONNECT_SECONDS = 10;

export class HAClient extends Signals.EventEmitter {
    constructor(baseUrl, token) {
        super();
        this._wsUrl = `${baseUrl.replace(/\/+$/, '').replace(/^http/, 'ws')}/api/websocket`;
        this._token = token;
        this._session = new Soup.Session();
        this._decoder = new TextDecoder();
        this._conn = null;
        this._cancellable = null;
        this._nextId = 1;
        this._pending = new Map();
        this._reconnectId = 0;
        this._stopped = true;
        this.ready = false;
    }

    // Hinweis: connect()/disconnect() gehören dem EventEmitter, daher start()/stop().
    start() {
        this._stopped = false;
        this._open();
    }

    stop() {
        this._stopped = true;
        if (this._reconnectId) {
            GLib.source_remove(this._reconnectId);
            this._reconnectId = 0;
        }
        this._cancellable?.cancel();
        this._conn?.close(Soup.WebsocketCloseCode.NORMAL, null);
        this._cleanup();
    }

    _open() {
        let msg;
        try {
            msg = Soup.Message.new('GET', this._wsUrl);
        } catch (e) {
            msg = null;
        }
        if (!msg) {
            this.emit('error', `Ungültige URL: ${this._wsUrl}`);
            return;
        }

        this._cancellable = new Gio.Cancellable();
        this._session.websocket_connect_async(msg, null, [], GLib.PRIORITY_DEFAULT,
            this._cancellable, (session, res) => {
                try {
                    this._conn = session.websocket_connect_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        this._scheduleReconnect(`Keine Verbindung: ${e.message}`);
                    return;
                }
                this._conn.connect('message', (_c, type, bytes) => {
                    if (type !== Soup.WebsocketDataType.TEXT)
                        return;
                    try {
                        this._onMessage(JSON.parse(this._decoder.decode(bytes.toArray())));
                    } catch (e) {
                        logError(e, 'Home Hub: Nachricht nicht lesbar');
                    }
                });
                this._conn.connect('closed', () => {
                    this._cleanup();
                    if (!this._stopped)
                        this._scheduleReconnect('Verbindung getrennt');
                });
                this._conn.connect('error', (_c, err) => logError(err, 'Home Hub: WebSocket-Fehler'));
            });
    }

    _onMessage(msg) {
        switch (msg.type) {
        case 'auth_required':
            this._send({type: 'auth', access_token: this._token});
            break;
        case 'auth_ok':
            this.ready = true;
            this.request({type: 'subscribe_events', event_type: 'state_changed'})
                .catch(e => logError(e, 'Home Hub: Abo fehlgeschlagen'));
            this.emit('ready');
            break;
        case 'auth_invalid':
            this._stopped = true; // kein Reconnect-Loop mit falschem Token
            this.emit('error', 'Token ungültig, bitte in den Einstellungen neu eintragen');
            this._conn?.close(Soup.WebsocketCloseCode.NORMAL, null);
            break;
        case 'result': {
            const p = this._pending.get(msg.id);
            if (!p)
                return;
            this._pending.delete(msg.id);
            if (msg.success)
                p.resolve(msg.result);
            else
                p.reject(new Error(msg.error?.message ?? 'Unbekannter Fehler'));
            break;
        }
        case 'event':
            if (msg.event?.event_type === 'state_changed')
                this.emit('state-changed', msg.event.data);
            break;
        }
    }

    _send(obj) {
        this._conn.send_text(JSON.stringify(obj));
    }

    _cleanup() {
        const wasReady = this.ready;
        this.ready = false;
        this._conn = null;
        for (const p of this._pending.values())
            p.reject(new Error('Verbindung getrennt'));
        this._pending.clear();
        if (wasReady)
            this.emit('disconnected');
    }

    _scheduleReconnect(reason) {
        this.emit('error', `${reason} – neuer Versuch in ${RECONNECT_SECONDS} s`);
        if (this._stopped || this._reconnectId)
            return;
        this._reconnectId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, RECONNECT_SECONDS, () => {
            this._reconnectId = 0;
            this._open();
            return GLib.SOURCE_REMOVE;
        });
    }

    request(payload) {
        if (!this._conn || !this.ready)
            return Promise.reject(new Error('Nicht verbunden'));
        const id = this._nextId++;
        return new Promise((resolve, reject) => {
            this._pending.set(id, {resolve, reject});
            this._send({...payload, id});
        });
    }

    // --- Komfortfunktionen ---------------------------------------------

    getStates() {
        return this.request({type: 'get_states'});
    }

    getEntityRegistry() {
        return this.request({type: 'config/entity_registry/list'});
    }

    getConfigEntries(domain) {
        return this.request({type: 'config_entries/get', domain});
    }

    callService(domain, service, {data = {}, target = null, returnResponse = false} = {}) {
        const payload = {type: 'call_service', domain, service, service_data: data};
        if (target)
            payload.target = target;
        if (returnResponse)
            payload.return_response = true;
        return this.request(payload);
    }
}
