// SPDX-License-Identifier: GPL-2.0-or-later
//
// Home Assistant WebSocket protocol: authentication, requests by ID (with timeout),
// event subscriptions, reconnecting. Desktop-neutral – socket and timers are plugged
// in as adapters (GNOME: gnome/glib.js, tests: fakes).
//
// Events (on/off): 'ready' (haVersion), 'disconnected', 'error' (text, text without
// retry hint), 'auth-invalid', 'state-changed' (data)
//
// Adapter:
//   openSocket(url, {onOpen, onMessage(text), onClose(), onFail(err)}) → {send(text), close()}
//   schedule(ms, fn) → cancel()
import {Emitter} from './emitter.js';
import {describeError} from './errors.js';
import {_, format} from './i18n.js';

export const REQUEST_TIMEOUT_MS = 30_000;
export const RECONNECT_DELAYS_S = [5, 10, 30, 60];

/**
 * Input from the preferences → base URL (“http://host:8123”) or null.
 * A missing scheme becomes http://, leftover paths such as /lovelace are removed.
 */
export function normalizeBaseUrl(input) {
    let text = (input ?? '').trim();
    if (!text || /\s/.test(text))
        return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text))
        text = `http://${text}`;
    const m = text.match(/^(https?|wss?):\/\/([^/?#\s]+)/i);
    if (!m)
        return null;
    const scheme = {ws: 'http', wss: 'https'}[m[1].toLowerCase()] ?? m[1].toLowerCase();
    const host = m[2];
    if (!/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i.test(host))
        return null;
    return `${scheme}://${host}`;
}

export function websocketUrl(baseUrl) {
    const base = normalizeBaseUrl(baseUrl);
    return base ? `${base.replace(/^http/, 'ws')}/api/websocket` : null;
}

export class HAConnection extends Emitter {
    constructor(baseUrl, {openSocket, schedule, token = ''}) {
        super();
        this._baseUrl = baseUrl;
        this._openSocket = openSocket;
        this._schedule = schedule;
        this._token = token;
        this._socket = null;
        this._nextId = 1;
        this._pending = new Map();
        this._subscriptions = new Map();   // request id → handler of its events
        this._cancelReconnect = null;
        this._attempt = 0;
        this._stopped = true;
        this.ready = false;
        this.haVersion = null;
    }

    setToken(token) {
        this._token = token;
    }

    start() {
        this._stopped = false;
        this._open();
    }

    stop() {
        this._stopped = true;
        this._cancelReconnect?.();
        this._cancelReconnect = null;
        const socket = this._socket;
        this._cleanup('Verbindung beendet');
        socket?.close();
    }

    _open() {
        const url = websocketUrl(this._baseUrl);
        if (!url) {
            this._stopped = true;
            this.emit('error', format(_('Invalid URL “%s” – example: http://homeassistant.local:8123'), this._baseUrl));
            return;
        }
        const socket = this._openSocket(url, {
            onOpen: () => {},
            onMessage: text => socket === this._socket && this._onText(text),
            onClose: () => {
                if (socket !== this._socket)
                    return;
                this._cleanup('Verbindung getrennt');
                if (!this._stopped)
                    this._scheduleReconnect('Verbindung getrennt');
            },
            onFail: err => {
                if (socket !== this._socket)
                    return;
                this._socket = null;
                if (!this._stopped)
                    this._scheduleReconnect(err);
            },
        });
        this._socket = socket;
    }

    _onText(text) {
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            return;
        }
        // HA may bundle several messages in an array
        for (const msg of Array.isArray(data) ? data : [data])
            this._onMessage(msg);
    }

    _onMessage(msg) {
        switch (msg?.type) {
        case 'auth_required':
            this._send({type: 'auth', access_token: this._token});
            break;
        case 'auth_ok':
            this.ready = true;
            this._attempt = 0;
            this.haVersion = msg.ha_version ?? null;
            this.request({type: 'subscribe_events', event_type: 'state_changed'})
                .catch(e => this.emit('error', format(_('Subscription failed: %s'), describeError(e))));
            this.emit('ready', this.haVersion);
            break;
        case 'auth_invalid':
            this._stopped = true; // no reconnect loop with a wrong token
            this.emit('auth-invalid');
            this.emit('error', _('Invalid token – please enter a new one in the preferences'));
            this.stop();
            break;
        case 'result': {
            const p = this._pending.get(msg.id);
            if (!p)
                return;
            this._pending.delete(msg.id);
            p.cancelTimeout();
            if (msg.success) {
                p.resolve(msg.result);
            } else {
                this._subscriptions.delete(msg.id);
                const error = new Error(msg.error?.message ?? _('Unknown error from Home Assistant'));
                error.code = msg.error?.code ?? null;
                p.reject(error);
            }
            break;
        }
        case 'event':
            if (this._subscriptions.has(msg.id))
                this._subscriptions.get(msg.id)(msg.event);
            else if (msg.event?.event_type === 'state_changed')
                this.emit('state-changed', msg.event.data);
            break;
        }
    }

    _send(obj) {
        this._socket?.send(JSON.stringify(obj));
    }

    _cleanup(reason) {
        const wasReady = this.ready;
        this.ready = false;
        this._socket = null;
        for (const p of this._pending.values()) {
            p.cancelTimeout();
            p.reject(new Error(reason));
        }
        this._pending.clear();
        this._subscriptions.clear();   // they end with the connection; subscribe again on 'ready'
        if (wasReady)
            this.emit('disconnected');
    }

    _scheduleReconnect(reason) {
        if (this._stopped || this._cancelReconnect)
            return;
        const delay = RECONNECT_DELAYS_S[Math.min(this._attempt, RECONNECT_DELAYS_S.length - 1)];
        this._attempt++;
        // Second argument: the same text without the retry hint (for connectOnce)
        const text = describeError(reason);
        this.emit('error', format(_('%s – retrying in %d s'), text, delay), text);
        this._cancelReconnect = this._schedule(delay * 1000, () => {
            this._cancelReconnect = null;
            if (!this._stopped)
                this._open();
        });
    }

    request(payload, timeoutMs = REQUEST_TIMEOUT_MS, onEvent = null) {
        if (!this._socket || !this.ready)
            return Promise.reject(new Error(_('Not connected')));
        const id = this._nextId++;
        if (onEvent)
            this._subscriptions.set(id, onEvent);
        return new Promise((resolve, reject) => {
            const cancelTimeout = this._schedule(timeoutMs, () => {
                this._subscriptions.delete(id);
                if (this._pending.delete(id))
                    reject(new Error(_('Timeout – Home Assistant is not responding')));
            });
            this._pending.set(id, {resolve, reject, cancelTimeout});
            this._send({...payload, id});
        });
    }

    /**
     * A command that answers with events (e.g. a push channel): onEvent(event) for each.
     * Resolves with unsubscribe() once Home Assistant accepted it; rejects with an Error
     * carrying `code` (Home Assistant's error code). Ends with the connection.
     */
    async subscribe(payload, onEvent) {
        const id = this._nextId;   // request() takes this id synchronously
        await this.request(payload, REQUEST_TIMEOUT_MS, onEvent);
        return () => {
            if (!this._subscriptions.delete(id) || !this.ready)
                return;
            this.request({type: 'unsubscribe_events', subscription: id}).catch(() => {});
        };
    }

    // --- Convenience -----------------------------------------------------

    getStates() {
        return this.request({type: 'get_states'});
    }

    getEntityRegistry() {
        return this.request({type: 'config/entity_registry/list'});
    }

    getDeviceRegistry() {
        return this.request({type: 'config/device_registry/list'});
    }

    getAreaRegistry() {
        return this.request({type: 'config/area_registry/list'});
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

/**
 * Connect once and wait for 'ready' (for “Test connection” in the preferences).
 * Resolves with the connection or rejects on the first error.
 */
export function connectOnce(conn, schedule, timeoutMs = 10_000) {
    return new Promise((resolve, reject) => {
        const ids = [];
        let cancelTimeout = null;
        let done = false;
        const finish = (ok, value) => {
            if (done)
                return;
            done = true;
            ids.forEach(id => conn.off(id));
            cancelTimeout?.();
            if (ok) {
                resolve(conn);
            } else {
                conn.stop();
                reject(new Error(value));
            }
        };
        ids.push(conn.on('ready', () => finish(true)));
        // Without “– retrying in …”: nothing is retried here
        ids.push(conn.on('error', (text, plain) => finish(false, plain ?? text)));
        cancelTimeout = schedule(timeoutMs, () => {
            cancelTimeout = null;
            finish(false, _('Timeout – Home Assistant is not responding'));
        });
        conn.start();
    });
}
