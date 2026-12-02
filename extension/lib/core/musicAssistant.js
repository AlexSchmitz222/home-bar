// SPDX-License-Identifier: GPL-2.0-or-later
//
// Music Assistant über die Home-Assistant-Integration ansprechen.
// Vorteil: ein Login (HA-Token), eine Verbindung, kein separater MA-Port nötig.
// Desktop-neutral: braucht nur ein Objekt mit callService() (HAConnection).

import {_, N_} from './i18n.js';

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
    N_('Music Assistant is not set up in Home Assistant (Settings → Devices & services → add the “Music Assistant” integration)');
/** Fürs Menü: kurz, damit das Popup nicht bildschirmbreit wird. */
export const NOT_SET_UP_SHORT = N_('Music Assistant not set up in Home Assistant');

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

// --- Gruppieren (mehrere Player spielen synchron) ----------------------

/** MediaPlayerEntityFeature.GROUPING in Home Assistant */
export const FEATURE_GROUPING = 524288;

export const canGroup = state => ((state?.attributes?.supported_features ?? 0) & FEATURE_GROUPING) !== 0;

/**
 * Gruppe, in der ein Player steckt (Leiter zuerst), aus group_members.
 * Ohne Gruppe: nur der Player selbst.
 */
export function groupOf(id, states) {
    const own = states.get(id)?.attributes?.group_members ?? [];
    if (own.length > 1)
        return own;
    // Manche Player melden die Gruppe nur am Leiter
    for (const [otherId, s] of states) {
        const members = s?.attributes?.group_members ?? [];
        if (otherId !== id && members.length > 1 && members.includes(id))
            return members;
    }
    return [id];
}

export const isGroupedWith = (a, b, states) => groupOf(a, states).includes(b);

/**
 * Familie eines Players (Hersteller des Geräts, z. B. „Sonos“): nur innerhalb einer
 * Familie laufen Player synchron. → Map entity_id → Familie (fehlt, wenn unbekannt)
 */
export function playerFamilies(playerIds, entityRegistry, deviceRegistry) {
    const maker = new Map(deviceRegistry.map(d => [d.id, d.manufacturer]));
    const out = new Map();
    for (const e of entityRegistry) {
        const family = e.device_id ? maker.get(e.device_id) : null;
        if (playerIds.has(e.entity_id) && family)
            out.set(e.entity_id, family);
    }
    return out;
}

/**
 * Player, mit denen id gruppiert werden kann: andere MA-Player, die Gruppieren
 * können, aus derselben Familie (unbekannte Familie schließt nichts aus).
 * Bereits gruppierte bleiben drin, damit man sie wieder lösen kann.
 */
export function groupCandidates(id, playerIds, states, families) {
    if (!canGroup(states.get(id)))
        return [];
    const family = families.get(id);
    return [...playerIds].filter(other => {
        if (other === id || !canGroup(states.get(other)))
            return false;
        const f = families.get(other);
        return !family || !f || f === family || isGroupedWith(id, other, states);
    });
}

/**
 * Was ein Schalter „id zusammen mit other“ auslöst:
 * an  → join beim Leiter der bestehenden Gruppe (erst die von id, dann die von other),
 *       sonst führt id
 * aus → unjoin desjenigen, der nicht Leiter ist (sonst other)
 * → {service: 'join', entity, members} | {service: 'unjoin', entity}
 */
export function groupAction(id, other, on, states) {
    const group = groupOf(id, states);
    if (on) {
        const otherGroup = groupOf(other, states);
        if (group.length === 1 && otherGroup.length > 1)
            return {service: 'join', entity: otherGroup[0], members: [id]};
        return {service: 'join', entity: group[0], members: [other]};
    }
    return {service: 'unjoin', entity: group[0] === other ? id : other};
}

export class MusicAssistant {
    constructor(ha) {
        this._ha = ha;
        this._entryId = null;
        this.playerIds = new Set();
        this.families = new Map();
    }

    /** Aus bereits geladenen Daten (siehe loadSnapshot in home.js) übernehmen. */
    init({entityRegistry, deviceRegistry = [], maEntries}) {
        this.playerIds = new Set(findPlayers(entityRegistry));
        this.families = playerFamilies(this.playerIds, entityRegistry, deviceRegistry);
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

    groupCandidates(id, states) {
        return groupCandidates(id, this.playerIds, states, this.families);
    }

    /** Schalter „id zusammen mit other“ umgelegt. */
    setGrouped(id, other, on, states) {
        const action = groupAction(id, other, on, states);
        return action.service === 'join'
            ? this.join(action.entity, action.members)
            : this.unjoin(action.entity);
    }

    // --- Bibliothek / Suche --------------------------------------------

    async search(query, limit = 5) {
        if (!this._entryId)
            throw new Error(_(NOT_SET_UP));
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
