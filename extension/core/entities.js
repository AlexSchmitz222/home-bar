// SPDX-License-Identifier: GPL-2.0-or-later
//
// Rules around entities: what can be switched, how things are labelled, editing the
// favorites list. Desktop-neutral (icon names are freedesktop names).

import {_, N_, compareText, format} from './i18n.js';

// Domains that make sense in the menu (switch, trigger or display)
export const DOMAIN_ICONS = {
    light: 'display-brightness-symbolic',
    switch: 'system-shutdown-symbolic',
    fan: 'weather-windy-symbolic',
    input_boolean: 'object-select-symbolic',
    scene: 'starred-symbolic',
    script: 'media-playback-start-symbolic',
    automation: 'emblem-system-symbolic',
    sensor: 'utilities-system-monitor-symbolic',
    binary_sensor: 'dialog-information-symbolic',
    climate: 'weather-clear-symbolic',
};

export const SWITCHABLE = ['light', 'switch', 'fan', 'input_boolean', 'automation', 'script'];

// States for display (translated with stateText)
export const STATE_TEXT = {
    // Translators: state of a device
    on: N_('on'),
    // Translators: state of a device
    off: N_('off'),
    playing: N_('playing'),
    paused: N_('paused'),
    idle: N_('ready'),
    standby: N_('standby'),
    buffering: N_('loading'),
    unavailable: N_('unavailable'),
    unknown: N_('unknown'),
};

/** Translated state; unknown states unchanged. */
export const stateText = state => (STATE_TEXT[state] ? _(STATE_TEXT[state]) : state);

export const domainOf = id => id.split('.')[0];

export const friendlyName = (state, id) => state?.attributes?.friendly_name || id;

export const isOn = state => state?.state === 'on';

/**
 * Service for a switch: always explicit on/off instead of “toggle”. If a click
 * arrives twice (or feedback is taken for a click), the state stays stable.
 */
export const switchService = on => (on ? 'turn_on' : 'turn_off');

export const isUnavailable = state => !state || state.state === 'unavailable';

/** How a favorite appears in the menu: 'switch' | 'scene' | 'sensor' */
export function deviceKind(id) {
    const domain = domainOf(id);
    if (SWITCHABLE.includes(domain))
        return 'switch';
    if (domain === 'scene')
        return 'scene';
    return 'sensor';
}

/** “Bathroom temperature: 21.5 °C” – states translated, unit appended. */
export function sensorText(state, id) {
    const name = friendlyName(state, id);
    if (!state)
        return `${name}: –`;
    const unit = state.attributes?.unit_of_measurement ?? '';
    const value = stateText(state.state);
    return `${name}: ${value} ${unit}`.trim();
}

/**
 * Display names for a group (e.g. all players): equal names get the entity name
 * appended (“Living room · living_room_2”), so they can be found in HA.
 */
export function uniqueNames(ids, states) {
    const names = new Map([...ids].map(id => [id, friendlyName(states.get(id), id)]));
    const counts = new Map();
    for (const n of names.values())
        counts.set(n, (counts.get(n) ?? 0) + 1);
    for (const [id, n] of names) {
        if (counts.get(n) > 1)
            names.set(id, `${n} · ${id.split('.').slice(1).join('.')}`);
    }
    return names;
}

/** Label of a player: title – artist while playing, otherwise the state. */
export function playerLabel(state, id, displayName = null) {
    const a = state?.attributes ?? {};
    const name = displayName ?? friendlyName(state, id);
    const nowPlaying = [a.media_title, a.media_artist].filter(Boolean).join(' – ');
    if (nowPlaying && state?.state === 'playing')
        return `${name}: ${nowPlaying}`;
    return `${name} (${state?.state ? stateText(state.state) : '?'})`;
}

export const playButtonIcon = state => state?.state === 'playing'
    ? 'media-playback-pause-symbolic'
    : 'media-playback-start-symbolic';

/**
 * Target for search results: the chosen player (if it exists and is reachable),
 * otherwise the playing one, otherwise the first.
 */
export function targetPlayer(playerIds, states, preferred = '') {
    const ids = [...playerIds];
    if (preferred && playerIds.has(preferred) && !isUnavailable(states.get(preferred)))
        return preferred;
    return ids.find(id => states.get(id)?.state === 'playing') ?? ids[0] ?? null;
}

/**
 * Choices for “Play on”: automatic + all players, sorted by name.
 * names: Map id → display name (uniqueNames). → [{id, label, selected}]
 */
export function targetChoices(playerIds, names, preferred = '') {
    const chosen = playerIds.has(preferred) ? preferred : '';
    const players = [...playerIds]
        .map(id => ({id, label: names.get(id) ?? id, selected: id === chosen}))
        .sort((a, b) => compareText(a.label, b.label));
    return [{id: '', label: _('Automatic (playing player)'), selected: chosen === ''}, ...players];
}

/** Row above the search: “Play on: Kitchen” or “… automatic (Kitchen)”. */
export function targetLabel(target, names, preferred = '') {
    const name = target ? names.get(target) ?? target : null;
    if (!name)
        return _('Play on: no player');
    return preferred && preferred === target
        ? format(_('Play on: %s'), name)
        : format(_('Play on: automatic (%s)'), name);
}

/**
 * Choices for “Add device”: only useful domains, without those already chosen,
 * sorted by name; areaNameOf(entityId) optionally returns the room for the subtitle.
 */
export function pickableEntities(states, favorites, areaNameOf = () => null) {
    return [...states]
        .filter(s => domainOf(s.entity_id) in DOMAIN_ICONS && !favorites.includes(s.entity_id))
        .map(s => {
            const area = areaNameOf(s.entity_id);
            return {
                id: s.entity_id,
                title: friendlyName(s, s.entity_id),
                subtitle: area ? `${area} · ${s.entity_id}` : s.entity_id,
                icon: DOMAIN_ICONS[domainOf(s.entity_id)],
            };
        })
        .sort((a, b) => compareText(a.title, b.title));
}

/** Move entry i up by one position (new list). */
export function moveUp(list, i) {
    if (i <= 0 || i >= list.length)
        return [...list];
    const l = [...list];
    [l[i - 1], l[i]] = [l[i], l[i - 1]];
    return l;
}

export const without = (list, item) => list.filter(x => x !== item);
