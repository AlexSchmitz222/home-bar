// SPDX-License-Identifier: GPL-2.0-or-later
//
// Music-Assistant-Player als MPRIS-Player: welche angemeldet werden, welche
// Eigenschaften sie haben und was MPRIS-Befehle in Home Assistant auslösen.
// Desktop-neutral – der D-Bus-Export steckt als Adapter in lib/platform/mpris.js.
//
// Vertrag mit media-deck (dort HACKING.md, „Other sources“): Busname
// org.mpris.MediaPlayer2.homebar.<player>, Pfad /org/mpris/MediaPlayer2, dazu die
// Schnittstelle io.github.alexschmitz222.MediaDeck1 mit DeviceName (s) und Remote (b).

export const BUS_PREFIX = 'org.mpris.MediaPlayer2.homebar.';
export const NO_TRACK = '/org/mpris/MediaPlayer2/TrackList/NoTrack';
const TRACK_PATH = '/io/github/alexschmitz222/HomeBar/track/';

// MediaPlayerEntityFeature in Home Assistant
export const FEATURES = {PAUSE: 1, SEEK: 2, VOLUME_SET: 4, PREVIOUS_TRACK: 16, NEXT_TRACK: 32, PLAY: 16384, STOP: 4096};

const has = (state, bit) => ((state?.attributes?.supported_features ?? 0) & bit) !== 0;

/** media_player.wohn_zimmer → org.mpris.MediaPlayer2.homebar.wohn_zimmer (gültiger D-Bus-Name). */
export function busName(entityId) {
    let part = entityId.split('.').slice(1).join('_').replace(/[^A-Za-z0-9_]/g, '_') || 'player';
    if (/^[0-9]/.test(part))
        part = `_${part}`;
    return BUS_PREFIX + part;
}

/** Nur Player mit etwas zum Anzeigen (spielt oder pausiert) – nicht alle Lautsprecher im Haus. */
export const shouldExport = state => ['playing', 'paused', 'buffering'].includes(state?.state);

export function playbackStatus(state) {
    switch (state?.state) {
    case 'playing':
    case 'buffering':
        return 'Playing';
    case 'paused':
        return 'Paused';
    default:
        return 'Stopped';
    }
}

/** Stabile Track-ID aus dem Inhalt (gültiger Objektpfad). */
export function trackId(state) {
    const a = state?.attributes ?? {};
    const key = a.media_content_id ?? [a.media_title, a.media_artist, a.media_album_name].join('|');
    if (!a.media_title && !a.media_content_id)
        return NO_TRACK;
    let h = 5381;
    for (const ch of String(key))
        h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
    return TRACK_PATH + h.toString(16);
}

/**
 * Metadata als einfache Werte; die Typen (o, s, as, x) setzt der Adapter.
 * artUrl: lokale Datei-URI des Covers oder null.
 */
export function metadata(state, artUrl = null) {
    const a = state?.attributes ?? {};
    const m = {'mpris:trackid': trackId(state)};
    if (a.media_title)
        m['xesam:title'] = a.media_title;
    if (a.media_artist)
        m['xesam:artist'] = [a.media_artist];
    if (a.media_album_name)
        m['xesam:album'] = a.media_album_name;
    if (typeof a.media_duration === 'number' && a.media_duration > 0)
        m['mpris:length'] = Math.round(a.media_duration * 1e6);
    if (artUrl)
        m['mpris:artUrl'] = artUrl;
    return m;
}

/** Position in µs; beim Abspielen seit media_position_updated_at weitergerechnet. */
export function position(state, nowMs) {
    const a = state?.attributes ?? {};
    if (typeof a.media_position !== 'number')
        return 0;
    let seconds = a.media_position;
    const updated = Date.parse(a.media_position_updated_at ?? '');
    if (state.state === 'playing' && !Number.isNaN(updated))
        seconds += Math.max(0, (nowMs - updated) / 1000);
    if (typeof a.media_duration === 'number' && a.media_duration > 0)
        seconds = Math.min(seconds, a.media_duration);
    return Math.round(seconds * 1e6);
}

/** Alle Eigenschaften von org.mpris.MediaPlayer2.Player außer Position (die wird live abgefragt). */
export function playerProperties(state, artUrl = null) {
    const unavailable = !state || state.state === 'unavailable';
    return {
        PlaybackStatus: playbackStatus(state),
        Metadata: metadata(state, artUrl),
        Volume: state?.attributes?.volume_level ?? 0,
        Rate: 1,
        MinimumRate: 1,
        MaximumRate: 1,
        CanControl: !unavailable,
        CanPlay: !unavailable && (has(state, FEATURES.PLAY) || has(state, FEATURES.PAUSE)),
        CanPause: !unavailable && has(state, FEATURES.PAUSE),
        CanGoNext: !unavailable && has(state, FEATURES.NEXT_TRACK),
        CanGoPrevious: !unavailable && has(state, FEATURES.PREVIOUS_TRACK),
        CanSeek: !unavailable && has(state, FEATURES.SEEK) && typeof state?.attributes?.media_duration === 'number',
    };
}

/** Eigenschaften der Zusatz-Schnittstelle für media-deck. */
export const deckProperties = deviceName => ({DeviceName: deviceName, Remote: true});

/**
 * Anzeigenamen eines Players: Identity = Name des Players (Titel in GNOMEs Medienanzeige),
 * DeviceName = Raum; teilen sich mehrere Player den Raum, mit Player-Name, damit sie
 * unterscheidbar bleiben. Ohne Raum: der Player-Name.
 */
export function playerNames({playerName, roomName = null, playersInRoom = 1}) {
    let deviceName = playerName;
    if (roomName)
        deviceName = playersInRoom > 1 ? `${roomName} · ${playerName}` : roomName;
    return {identity: `${playerName} (Home Bar)`, deviceName};
}

/** Ab dieser Abweichung (µs) gilt eine Positionsänderung als Sprung (Signal Seeked). */
export const SEEK_THRESHOLD_US = 2e6;

/** Namen der Eigenschaften, die sich geändert haben. */
export function changedKeys(before, after) {
    return Object.keys(after).filter(k => JSON.stringify(before?.[k]) !== JSON.stringify(after[k]));
}

/**
 * MPRIS-Befehl → Home-Assistant-Dienst {domain, service, data} oder null (nicht unterstützt).
 * args: Befehlsargumente (Seek: Versatz in µs, SetPosition: [trackId, Position in µs]).
 */
export function commandToService(method, args, state, nowMs) {
    const media = (service, data = {}) => ({domain: 'media_player', service, data});
    switch (method) {
    case 'Play':
        return media('media_play');
    case 'Pause':
        return media('media_pause');
    case 'PlayPause':
        return media('media_play_pause');
    case 'Stop':
        return media('media_stop');
    case 'Next':
        return media('media_next_track');
    case 'Previous':
        return media('media_previous_track');
    case 'Volume':
        return media('volume_set', {volume_level: Math.round(Math.min(1, Math.max(0, args[0])) * 100) / 100});
    case 'Seek': {
        const target = (position(state, nowMs) + args[0]) / 1e6;
        return media('media_seek', {seek_position: Math.max(0, target)});
    }
    case 'SetPosition': {
        const [id, us] = args;
        const duration = state?.attributes?.media_duration ?? 0;
        if (id !== trackId(state) || us < 0 || (duration && us / 1e6 > duration))
            return null; // laut MPRIS-Spezifikation ignorieren
        return media('media_seek', {seek_position: us / 1e6});
    }
    default:
        return null;
    }
}

/**
 * Hält die angemeldeten Player mit den Home-Assistant-Zuständen im Gleichstand.
 * server: {add(id, busName, props), update(id, changes), seeked(id, µs), remove(id)} –
 * props/changes je Schnittstelle: {root, player, deck}. names(id) → {identity, deviceName}
 * (siehe playerNames), artUrl(state) → URI|null.
 */
export class MprisSync {
    constructor({server, names, artUrl = () => null, now = () => Date.now()}) {
        this._server = server;
        this._names = names;
        this._artUrl = artUrl;
        this._now = now;
        this._exported = new Map(); // id → {root, player, deck}
        this._states = new Map();   // id → letzter State (für Sprünge der Position)
    }

    get exportedIds() {
        return [...this._exported.keys()];
    }

    _props(id, state) {
        const {identity, deviceName} = this._names(id);
        return {
            root: {Identity: identity},
            player: playerProperties(state, this._artUrl(state)),
            deck: deckProperties(deviceName),
        };
    }

    /** Position gesprungen (Spulen, neuer Titel)? Dann Seeked senden – Clients rechnen sonst falsch weiter. */
    _checkSeek(id, before, state) {
        if (!before)
            return;
        const now = this._now();
        const expected = position(before, now);
        const actual = position(state, now);
        if (trackId(before) !== trackId(state) || Math.abs(actual - expected) > SEEK_THRESHOLD_US)
            this._server.seeked(id, actual);
    }

    update(id, state) {
        const before = this._exported.get(id);
        const beforeState = this._states.get(id);
        if (!shouldExport(state)) {
            if (before) {
                this._exported.delete(id);
                this._states.delete(id);
                this._server.remove(id);
            }
            return;
        }
        const after = this._props(id, state);
        this._exported.set(id, after);
        this._states.set(id, state);
        if (!before) {
            this._server.add(id, busName(id), after);
            return;
        }
        const changes = {};
        for (const iface of ['root', 'player', 'deck']) {
            const keys = changedKeys(before[iface], after[iface]);
            if (keys.length)
                changes[iface] = Object.fromEntries(keys.map(k => [k, after[iface][k]]));
        }
        if (Object.keys(changes).length)
            this._server.update(id, changes);
        this._checkSeek(id, beforeState, state);
    }

    removeAll() {
        for (const id of this._exported.keys())
            this._server.remove(id);
        this._exported.clear();
        this._states.clear();
    }
}
