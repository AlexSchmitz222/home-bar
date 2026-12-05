// SPDX-License-Identifier: GPL-2.0-or-later
//
// Platform adapter (GLib/Soup) for the core: WebSocket, HTTP (JSON) and timers.
// Used by the shell extension and the preferences alike; no shell imports.
// For another desktop or runtime, only this file needs replacing.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {HAConnection} from '../core/haConnection.js';

// Soup limits messages to 128 KiB – get_states and the registries of larger
// installations are much bigger.
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
// Detect dead connections (Wi-Fi gone, suspend) instead of waiting forever
const KEEPALIVE_SECONDS = 30;
// … and treat a missing pong as a dead connection (without it pings are only sent)
const KEEPALIVE_PONG_SECONDS = 10;

/** schedule(ms, fn) → cancel(); cancel() is harmless even after firing. */
export function schedule(ms, fn) {
    let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        id = 0;
        fn();
        return GLib.SOURCE_REMOVE;
    });
    return () => {
        if (id)
            GLib.source_remove(id);
        id = 0;
    };
}

/** See the adapter description in core/haConnection.js. */
export function openSocket(url, {onOpen, onMessage, onClose, onFail}) {
    const session = new Soup.Session();
    const cancellable = new Gio.Cancellable();
    const decoder = new TextDecoder();
    let conn = null;
    let handlerIds = [];
    let closedByUs = false;

    const detach = () => {
        handlerIds.forEach(id => conn?.disconnect(id));
        handlerIds = [];
    };

    let msg = null;
    try {
        msg = Soup.Message.new('GET', url);
    } catch {
        // invalid URL, handled below
    }
    if (!msg) {
        // Report asynchronously, so the caller already has the socket
        schedule(0, () => onFail(new Error(`Invalid URL: ${url}`)));
        return {send() {}, close() {}};
    }

    session.websocket_connect_async(msg, null, [], GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
        try {
            conn = s.websocket_connect_finish(res);
        } catch (e) {
            if (!closedByUs)
                onFail(e);
            return;
        }
        if (closedByUs) {
            conn.close(Soup.WebsocketCloseCode.NORMAL, null);
            return;
        }
        conn.max_incoming_payload_size = MAX_PAYLOAD_BYTES;
        conn.keepalive_interval = KEEPALIVE_SECONDS;
        if ('keepalive_pong_timeout' in conn)
            conn.keepalive_pong_timeout = KEEPALIVE_PONG_SECONDS;
        handlerIds = [
            conn.connect('message', (_c, type, bytes) => {
                if (type === Soup.WebsocketDataType.TEXT)
                    onMessage(decoder.decode(bytes.toArray()));
            }),
            conn.connect('closed', () => {
                detach();
                if (!closedByUs)
                    onClose();
            }),
            conn.connect('error', (_c, err) => console.warn(`Home Bar: WebSocket error: ${err.message}`)),
        ];
        onOpen();
    });

    return {
        send: text => {
            if (conn?.get_state() === Soup.WebsocketState.OPEN)
                conn.send_text(text);
        },
        close: () => {
            closedByUs = true;
            cancellable.cancel();
            detach();
            if (conn?.get_state() === Soup.WebsocketState.OPEN)
                conn.close(Soup.WebsocketCloseCode.NORMAL, null);
            conn = null;
        },
    };
}

const HTTP_TIMEOUT_S = 20;

/**
 * POST a JSON body; token: sent as Bearer token if given (only to the HA server).
 * → Promise<{status, json}> (json: null if the answer is not JSON). Rejects on network errors.
 */
export function postJson(url, body, token = null) {
    let msg = null;
    try {
        msg = Soup.Message.new('POST', url);
    } catch {
        // invalid URL, handled below
    }
    if (!msg)
        return Promise.reject(new Error(`Invalid URL: ${url}`));
    if (token)
        msg.request_headers.append('Authorization', `Bearer ${token}`);
    msg.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body))));
    const session = new Soup.Session({timeout: HTTP_TIMEOUT_S});
    return new Promise((resolve, reject) => {
        session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            let bytes;
            try {
                bytes = s.send_and_read_finish(res);
            } catch (e) {
                reject(e);
                return;
            }
            let json = null;
            try {
                json = JSON.parse(new TextDecoder().decode(bytes.toArray()));
            } catch {
                // empty or not JSON
            }
            resolve({status: msg.status_code, json});
        });
    });
}

export function createConnection(baseUrl, token = '') {
    return new HAConnection(baseUrl, {openSocket, schedule, token});
}
