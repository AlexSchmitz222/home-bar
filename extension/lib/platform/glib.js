// SPDX-License-Identifier: GPL-2.0-or-later
//
// Plattform-Adapter (GLib/Soup) für den Kern: WebSocket und Timer.
// Wird von Shell-Extension und Einstellungen gleichermaßen genutzt; keine
// Shell-Importe. Für einen anderen Desktop/Laufzeit nur diese Datei ersetzen.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {HAConnection} from '../core/haConnection.js';

// Soup begrenzt Nachrichten auf 128 KiB – get_states und die Registries
// größerer Installationen sind deutlich größer.
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
// Tote Verbindungen (WLAN weg, Suspend) erkennen statt ewig zu warten
const KEEPALIVE_SECONDS = 30;

/** schedule(ms, fn) → cancel(); cancel() ist auch nach dem Auslösen harmlos. */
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

/** Siehe Adapter-Beschreibung in core/haConnection.js. */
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
    } catch {}
    if (!msg) {
        // Asynchron melden, damit der Aufrufer den Socket schon kennt
        schedule(0, () => onFail(new Error(`Ungültige URL: ${url}`)));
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
            conn.connect('error', (_c, err) => console.warn(`Home Hub: WebSocket-Fehler: ${err.message}`)),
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

export function createConnection(baseUrl, token = '') {
    return new HAConnection(baseUrl, {openSocket, schedule, token});
}
