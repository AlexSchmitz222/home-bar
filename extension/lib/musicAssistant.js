// SPDX-License-Identifier: GPL-2.0-or-later
// Music Assistant über die Home-Assistant-Integration ansprechen.
// Vorteil: ein Login (HA-Token), eine Verbindung, kein separater MA-Port nötig.
const SEARCH_TYPES = [
    ['tracks', 'track'],
    ['albums', 'album'],
    ['artists', 'artist'],
    ['playlists', 'playlist'],
    ['radio', 'radio'],
    ['audiobooks', 'audiobook'],
    ['podcasts', 'podcast'],
];

export class MusicAssistant {
    constructor(ha) {
        this._ha = ha;
        this._entryId = null;
        this.playerIds = new Set();
    }

    // Findet alle Music-Assistant-Player und die Config-Entry-ID (für die Suche nötig).
    async init() {
        const [registry, entries] = await Promise.all([
            this._ha.getEntityRegistry(),
            this._ha.getConfigEntries('music_assistant'),
        ]);
        this.playerIds = new Set(registry
            .filter(e => e.platform === 'music_assistant' && e.entity_id.startsWith('media_player.'))
            .map(e => e.entity_id));
        this._entryId = entries.find(e => e.state === 'loaded')?.entry_id ?? entries[0]?.entry_id ?? null;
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
            throw new Error('Music Assistant nicht in Home Assistant gefunden');
        const res = await this._ha.callService('music_assistant', 'search', {
            data: {
                config_entry_id: this._entryId,
                name: query,
                limit,
                media_type: SEARCH_TYPES.map(([, type]) => type),
            },
            returnResponse: true,
        });
        const r = res?.response ?? {};
        const out = [];
        for (const [key, type] of SEARCH_TYPES) {
            for (const item of r[key] ?? []) {
                out.push({
                    type,
                    name: item.name,
                    subtitle: (item.artists ?? []).map(a => a.name).join(', '),
                    uri: item.uri,
                });
            }
        }
        return out;
    }

    // enqueue: 'play' | 'replace' | 'next' | 'add'
    play(entityId, item, enqueue = 'play') {
        return this._ha.callService('music_assistant', 'play_media', {
            target: {entity_id: entityId},
            data: {media_id: item.uri, media_type: item.type, enqueue},
        });
    }
}
