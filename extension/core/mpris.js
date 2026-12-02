// SPDX-License-Identifier: GPL-2.0-or-later
//
// Music Assistant players as MPRIS players: which are exported, which properties
// they have and what MPRIS commands trigger in Home Assistant.
// Desktop-neutral – the D-Bus export is an adapter in gnome/mpris.js.
//
// Contract with media-deck (its HACKING.md, “Other sources”): bus name
// org.mpris.MediaPlayer2.homebar.<player>, path /org/mpris/MediaPlayer2, plus the
// interface io.github.alexschmitz222.MediaDeck1 with DeviceName (s) and Remote (b).

export const BUS_PREFIX = 'org.mpris.MediaPlayer2.homebar.';
export const NO_TRACK = '/org/mpris/MediaPlayer2/TrackList/NoTrack';
const TRACK_PATH = '/io/github/alexschmitz222/HomeBar/track/';

// MediaPlayerEntityFeature in Home Assistant
export const FEATURES = {PAUSE: 1, SEEK: 2, VOLUME_SET: 4, PREVIOUS_TRACK: 16, NEXT_TRACK: 32, PLAY: 16384, STOP: 4096};

const has = (state, bit) => ((state?.attributes?.supported_features ?? 0) & bit) !== 0;

/** media_player.wohn_zimmer → org.mpris.MediaPlayer2.homebar.wohn_zimmer (valid D-Bus name). */
export function busName(entityId) {
    let part = entityId.split('.').slice(1).join('_').replace(/[^A-Za-z0-9_]/g, '_') || 'player';
    if (/^[0-9]/.test(part))
        part = `_${part}`;
    return BUS_PREFIX + part;
}

/** Only players with something to show (playing or paused) – not every speaker in the house. */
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

/** Stable track ID from the content (valid object path). */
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
 * Metadata as plain values; the adapter sets the types (o, s, as, x).
 * artUrl: local file URI of the cover or null.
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

/** Position in µs; while playing, extrapolated from media_position_updated_at. */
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

/** All properties of org.mpris.MediaPlayer2.Player except Position (queried live). */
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

/** Properties of the extra interface for media-deck. */
export const deckProperties = deviceName => ({DeviceName: deviceName, Remote: true});

/**
 * Display names of a player: Identity = player name (title in GNOME's media widget),
 * DeviceName = room; if several players share the room, with the player name so they
 * can be told apart. Without a room: the player name.
 */
export function playerNames({playerName, roomName = null, playersInRoom = 1}) {
    let deviceName = playerName;
    if (roomName)
        deviceName = playersInRoom > 1 ? `${roomName} · ${playerName}` : roomName;
    return {identity: `${playerName} (Home Bar)`, deviceName};
}

/** From this deviation (µs) on, a position change counts as a jump (Seeked signal). */
export const SEEK_THRESHOLD_US = 2e6;

/** Names of the properties that changed. */
export function changedKeys(before, after) {
    return Object.keys(after).filter(k => JSON.stringify(before?.[k]) !== JSON.stringify(after[k]));
}

/**
 * MPRIS command → Home Assistant service {domain, service, data} or null (unsupported).
 * args: command arguments (Seek: offset in µs, SetPosition: [trackId, position in µs]).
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
            return null; // ignore, as the MPRIS specification says
        return media('media_seek', {seek_position: us / 1e6});
    }
    default:
        return null;
    }
}

/**
 * Keeps the exported players in sync with the Home Assistant states.
 * server: {add(id, busName, props), update(id, changes), seeked(id, µs), remove(id)} –
 * props/changes per interface: {root, player, deck}. names(id) → {identity, deviceName}
 * (see playerNames), artUrl(state) → URI|null.
 */
export class MprisSync {
    constructor({server, names, artUrl = () => null, now = () => Date.now()}) {
        this._server = server;
        this._names = names;
        this._artUrl = artUrl;
        this._now = now;
        this._exported = new Map(); // id → {root, player, deck}
        this._states = new Map();   // id → last state (for position jumps)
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

    /** Position jumped (seeking, new track)? Then emit Seeked – clients would extrapolate wrongly otherwise. */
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
