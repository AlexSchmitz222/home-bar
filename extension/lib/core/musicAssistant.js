// SPDX-License-Identifier: GPL-2.0-or-later
//
// Music Assistant über die Home-Assistant-Integration ansprechen.
// Vorteil: ein Login (HA-Token), eine Verbindung, kein separater MA-Port nötig.
// Desktop-neutral: braucht nur ein Objekt mit callService() (HAConnection).

export const SEARCH_TYPES = [
    ['tracks', 'track'],
    ['albums', 'album'],
    ['artists', 'artist'],
    ['playlists', 'playlist'],
    ['radio', 'radio'],
    ['audiobooks', 'audiobook'],
    ['podcasts', 'podcast'],
];

export const NOT_SET_UP =
    'Music Assistant ist in Home Assistant nicht eingerichtet ' +
    '(Einstellungen → Geräte & Dienste → Integration „Music Assistant“ hinzufügen)';
/** Fürs Menü: kurz, damit das Popup nicht bildschirmbreit wird. */
export const NOT_SET_UP_SHORT = 'Music Assistant in Home Assistant nicht eingerichtet';

/** MA-Player = media_player-Einträge der Plattform music_assistant (ohne deaktivierte). */
export function findPlayers(entityRegistry) {
    return entityRegistry
        .filter(e => e.platform === 'music_assistant' && e.entity_id.startsWith('media_player.') &&
            !e.disabled_by)
        .map(e => e.entity_id);
}

/** Config-Entry-ID für die Suche: bevorzugt ein geladener Eintrag. */
export function findEntryId(configEntries) {
    const entries = (configEntries ?? []).filter(e => e.domain === undefined || e.domain === 'music_assistant');
    return entries.find(e => e.state === 'loaded')?.entry_id ?? entries[0]?.entry_id ?? null;
}

/** Antwort von music_assistant.search → flache Liste {type, name, subtitle, uri}. */
export function parseSearchResponse(res) {
    const r = res?.response ?? {};
    const out = [];
    for (const [key, type] of SEARCH_TYPES) {
        for (const item of r[key] ?? []) {
            if (!item?.uri)
                continue;
            out.push({
                type,
                name: item.name ?? '?',
                subtitle: (item.artists ?? []).map(a => a.name).filter(Boolean).join(', '),
                uri: item.uri,
            });
        }
    }
    return out;
}

export class MusicAssistant {
    constructor(ha) {
        this._ha = ha;
        this._entryId = null;
        this.playerIds = new Set();
    }

    /** Aus bereits geladenen Daten (siehe loadSnapshot in home.js) übernehmen. */
    init({entityRegistry, maEntries}) {
        this.playerIds = new Set(findPlayers(entityRegistry));
        this._entryId = findEntryId(maEntries);
    }

    get available() {
        return this._entryId !== null;
    }

    isPlayer(entityId) {
        return this.playerIds.has(entityId);
    }

    // --- Steuerung (Standard-media_player-Dienste) ---------------------

    _player(service, entityId, data = {}) {
        return this._ha.callService('media_player', service, {target: {entity_id: entityId}, data});
    }

    playPause(id) {
        return this._player('media_play_pause', id);
    }

    next(id) {
        return this._player('media_next_track', id);
    }

    previous(id) {
        return this._player('media_previous_track', id);
    }

    setVolume(id, level) {
        return this._player('volume_set', id, {volume_level: Math.round(level * 100) / 100});
    }

    // Räume gruppieren: leader spielt, members laufen synchron mit (gleiche Player-Familie).
    join(leader, members) {
        return this._player('join', leader, {group_members: members});
    }

    unjoin(id) {
        return this._player('unjoin', id);
    }

    // --- Bibliothek / Suche --------------------------------------------

    async search(query, limit = 5) {
        if (!this._entryId)
            throw new Error(NOT_SET_UP);
        const res = await this._ha.callService('music_assistant', 'search', {
            data: {
                config_entry_id: this._entryId,
                name: query,
                limit,
                media_type: SEARCH_TYPES.map(([, type]) => type),
            },
            returnResponse: true,
        });
        return parseSearchResponse(res);
    }

    // enqueue: 'play' | 'replace' | 'next' | 'add'
    play(entityId, item, enqueue = 'play') {
        return this._ha.callService('music_assistant', 'play_media', {
            target: {entity_id: entityId},
            data: {media_id: item.uri, media_type: item.type, enqueue},
        });
    }
}
