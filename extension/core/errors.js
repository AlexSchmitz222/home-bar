// SPDX-License-Identifier: GPL-2.0-or-later
//
// Turn technical error messages (Soup, Gio, Home Assistant) into understandable
// sentences – for the status line in the menu and in the preferences.

import {_, N_} from './i18n.js';

const RULES = [
    [/max-incoming-payload-size/i,
        N_('Response from Home Assistant too large')],
    [/resolv|Name or service not known|Unknown host|Temporary failure in name resolution/i,
        N_('Server name not found – is the URL correct? (.local names need mDNS/Avahi)')],
    [/refused/i,
        N_('Home Assistant not reachable – is the server running, is the port correct?')],
    [/No route to host|Network is unreachable|Host is unreachable/i,
        N_('Network unreachable')],
    // Also matches the German GLib message, which a German system locale produces
    [/timed? ?out|Zeitüberschreitung/i,
        N_('Timeout – Home Assistant is not responding')],
    [/certificate|TLS/i,
        N_('TLS certificate not accepted')],
    [/handshake|did not accept the WebSocket|Unexpected HTTP status|404/i,
        N_('Server does not accept a WebSocket connection – is this the Home Assistant URL (behind a reverse proxy: forward WebSockets)?')],
    [/Connection reset|Broken pipe|closed/i,
        N_('Connection lost')],
];

/** Error (Error, GLib.Error or text) → short sentence in the chosen language. */
export function describeError(err) {
    const text = typeof err === 'string' ? err : err?.message ?? String(err);
    for (const [pattern, friendly] of RULES) {
        if (pattern.test(text))
            return _(friendly);
    }
    return text;
}
