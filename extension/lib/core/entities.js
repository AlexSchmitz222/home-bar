// SPDX-License-Identifier: GPL-2.0-or-later
//
// Regeln rund um Entitäten: was schaltbar ist, wie etwas beschriftet wird,
// Favoritenlisten bearbeiten. Desktop-neutral (Icon-Namen sind freedesktop-Namen).

import {_, N_, format} from './i18n.js';

// Domains, die im Menü sinnvoll sind (schalten, auslösen oder anzeigen)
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

// Zustände für die Anzeige (übersetzt mit stateText)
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

/** Zustand übersetzt; unbekannte Zustände unverändert. */
export const stateText = state => (STATE_TEXT[state] ? _(STATE_TEXT[state]) : state);

export const domainOf = id => id.split('.')[0];

export const friendlyName = (state, id) => state?.attributes?.friendly_name || id;

export const isOn = state => state?.state === 'on';

/**
 * Dienst für einen Schalter: immer ausdrücklich an/aus statt „toggle“. Kommt ein
 * Klick doppelt an (oder eine Rückmeldung als Klick), bleibt der Zustand stabil.
 */
export const switchService = on => (on ? 'turn_on' : 'turn_off');

export const isUnavailable = state => !state || state.state === 'unavailable';

/** Wie ein Favorit im Menü erscheint: 'switch' | 'scene' | 'sensor' */
export function deviceKind(id) {
    const domain = domainOf(id);
    if (SWITCHABLE.includes(domain))
        return 'switch';
    if (domain === 'scene')
        return 'scene';
    return 'sensor';
}

/** „Temperatur Bad: 21.5 °C“ – Zustände übersetzt, Einheit angehängt. */
export function sensorText(state, id) {
    const name = friendlyName(state, id);
    if (!state)
        return `${name}: –`;
    const unit = state.attributes?.unit_of_measurement ?? '';
    const value = stateText(state.state);
    return `${name}: ${value} ${unit}`.trim();
}

/**
 * Anzeigenamen für eine Gruppe (z. B. alle Player): gleiche Namen bekommen den
 * Entity-Namen angehängt („Wohnzimmer · wohnzimmer_2“), damit man sie in HA findet.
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

/** Beschriftung eines Players: läuft etwas, dann Titel – Künstler, sonst der Zustand. */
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
 * Ziel für Suchergebnisse: der gewählte Player (wenn es ihn gibt und er erreichbar ist),
 * sonst der spielende, sonst der erste.
 */
export function targetPlayer(playerIds, states, preferred = '') {
    const ids = [...playerIds];
    if (preferred && playerIds.has(preferred) && !isUnavailable(states.get(preferred)))
        return preferred;
    return ids.find(id => states.get(id)?.state === 'playing') ?? ids[0] ?? null;
}

/**
 * Auswahl „Abspielen auf“: Automatisch + alle Player, alphabetisch.
 * names: Map id → Anzeigename (uniqueNames). → [{id, label, selected}]
 */
export function targetChoices(playerIds, names, preferred = '') {
    const chosen = playerIds.has(preferred) ? preferred : '';
    const players = [...playerIds]
        .map(id => ({id, label: names.get(id) ?? id, selected: id === chosen}))
        .sort((a, b) => a.label.localeCompare(b.label, 'de'));
    return [{id: '', label: _('Automatic (playing player)'), selected: chosen === ''}, ...players];
}

/** Zeile über der Suche: „Abspielen auf: Küche“ bzw. „… automatisch (Küche)“. */
export function targetLabel(target, names, preferred = '') {
    const name = target ? names.get(target) ?? target : null;
    if (!name)
        return _('Play on: no player');
    return preferred && preferred === target
        ? format(_('Play on: %s'), name)
        : format(_('Play on: automatic (%s)'), name);
}

/**
 * Auswahlliste „Gerät hinzufügen“: nur sinnvolle Domains, ohne bereits gewählte,
 * alphabetisch; areaNameOf(entityId) liefert optional den Raum für die Unterzeile.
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
        .sort((a, b) => a.title.localeCompare(b.title, 'de'));
}

/** Eintrag i eine Position nach oben schieben (neue Liste). */
export function moveUp(list, i) {
    if (i <= 0 || i >= list.length)
        return [...list];
    const l = [...list];
    [l[i - 1], l[i]] = [l[i], l[i - 1]];
    return l;
}

export const without = (list, item) => list.filter(x => x !== item);
