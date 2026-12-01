// SPDX-License-Identifier: GPL-2.0-or-later
//
// Technische Fehlermeldungen (Soup, Gio, Home Assistant) in verständliches Deutsch
// übersetzen – für die Statuszeile im Menü und in den Einstellungen.

const RULES = [
    [/max-incoming-payload-size/i,
        'Antwort von Home Assistant zu groß'],
    [/resolv|Name or service not known|Unknown host|Temporary failure in name resolution/i,
        'Servername nicht gefunden – stimmt die URL? (.local-Namen brauchen mDNS/Avahi)'],
    [/refused/i,
        'Home Assistant nicht erreichbar – läuft der Server, stimmt der Port?'],
    [/No route to host|Network is unreachable|Host is unreachable/i,
        'Netzwerk nicht erreichbar'],
    [/timed? ?out|Zeitüberschreitung/i,
        'Zeitüberschreitung – Home Assistant antwortet nicht'],
    [/certificate|TLS/i,
        'TLS-Zertifikat wird nicht akzeptiert'],
    [/handshake|did not accept the WebSocket|Unexpected HTTP status|404/i,
        'Server nimmt keine WebSocket-Verbindung an – ist das die Home-Assistant-URL ' +
        '(bei Reverse-Proxy: WebSockets weiterleiten)?'],
    [/Connection reset|Broken pipe|closed/i,
        'Verbindung getrennt'],
];

/** Fehler (Error, GLib.Error oder Text) → kurzer deutscher Satz. */
export function describeError(err) {
    const text = typeof err === 'string' ? err : err?.message ?? String(err);
    for (const [pattern, friendly] of RULES) {
        if (pattern.test(text))
            return friendly;
    }
    return text;
}
