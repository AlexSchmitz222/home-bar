// SPDX-License-Identifier: GPL-2.0-or-later
//
// Räume: Lichter und Music-Assistant-Player den Home-Assistant-Bereichen zuordnen.
// Eine Entität gehört zum Bereich, der an ihr selbst eingetragen ist, sonst zum
// Bereich ihres Geräts. Desktop-neutral.

import {_, format, ngettext} from './i18n.js';

/** Entitäten, die Nutzer in HA sehen (nicht deaktiviert/versteckt, keine Konfig/Diagnose). */
export function usableEntity(e) {
    return !e.disabled_by && !e.hidden_by && !e.entity_category;
}

/** Map entity_id → area_id (Entität vor Gerät). */
export function entityAreaMap(entityRegistry, deviceRegistry) {
    const deviceArea = new Map(deviceRegistry.map(d => [d.id, d.area_id]));
    const map = new Map();
    for (const e of entityRegistry) {
        const area = e.area_id || (e.device_id ? deviceArea.get(e.device_id) : null);
        if (area)
            map.set(e.entity_id, area);
    }
    return map;
}

/**
 * Alle Räume mit ihren Lichtern und Playern, alphabetisch.
 * states: Map entity_id → State (nur existierende Entitäten zählen).
 * → [{id, name, icon, lights: [entity_id], players: [entity_id], scenes: [entity_id]}]
 */
export function listRooms({areas, entityRegistry, deviceRegistry, playerIds, states}) {
    const areaOf = entityAreaMap(entityRegistry, deviceRegistry);
    const rooms = new Map(areas.map(a => [a.area_id, {
        id: a.area_id, name: a.name, icon: a.icon ?? null, lights: [], players: [], scenes: [],
    }]));
    for (const e of entityRegistry) {
        const room = rooms.get(areaOf.get(e.entity_id));
        if (!room || !usableEntity(e) || !states.has(e.entity_id))
            continue;
        if (e.entity_id.startsWith('light.'))
            room.lights.push(e.entity_id);
        else if (playerIds.has(e.entity_id))
            room.players.push(e.entity_id);
        else if (e.entity_id.startsWith('scene.'))
            room.scenes.push(e.entity_id);
    }
    const byName = (a, b) => (states.get(a)?.attributes?.friendly_name ?? a)
        .localeCompare(states.get(b)?.attributes?.friendly_name ?? b, 'de');
    for (const room of rooms.values()) {
        room.lights.sort(byName);
        room.players.sort(byName);
        room.scenes.sort(byName);
    }
    return [...rooms.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export const isEmptyRoom = room => !room.lights.length && !room.players.length;

/** Räume fürs Menü: nicht leer und nicht ausgeblendet. */
export function visibleRooms(rooms, hiddenAreas) {
    const hidden = new Set(hiddenAreas);
    return rooms.filter(r => !isEmptyRoom(r) && !hidden.has(r.id));
}

/** Player ohne (sichtbaren) Raum – die erscheinen weiter unter „Musik“. */
export function playersOutsideRooms(playerIds, rooms) {
    const inRooms = new Set(rooms.flatMap(r => r.players));
    return [...playerIds].filter(id => !inRooms.has(id));
}

/** Lichtzustand eines Raums: {on, total, text}. Nicht erreichbare Lichter zählen nicht. */
export function roomLightSummary(room, states) {
    const available = room.lights.filter(id => {
        const s = states.get(id)?.state;
        return s === 'on' || s === 'off';
    });
    const on = available.filter(id => states.get(id).state === 'on').length;
    const total = available.length;
    let text = '';
    if (room.lights.length && !total)
        text = _('Light unreachable');
    else if (total && on === 0)
        text = _('Light off');
    else if (total && on === total)
        text = total === 1 ? _('Light on') : _('All lights on');
    else if (total)
        text = format(_('%d of %d lights on'), on, total);
    return {on, total, text};
}

/** Ein Klick auf den Raum: irgendein Licht an → alle aus, sonst alle an. */
export function roomToggleService(room, states) {
    return roomLightSummary(room, states).on > 0 ? 'turn_off' : 'turn_on';
}

/** Beschreibung für die Einstellungen: „3 Lichter, 1 Player“. */
export function roomContents(room) {
    const parts = [];
    if (room.lights.length)
        parts.push(format(ngettext('%d light', '%d lights', room.lights.length), room.lights.length));
    if (room.players.length)
        parts.push(format(ngettext('%d player', '%d players', room.players.length), room.players.length));
    return parts.join(', ') || _('No lights or players');
}

/**
 * Zustand des Schnelleinstellungs-Schalters für einen Raum:
 * {checked, reactive, subtitle}. Ohne erreichbares Licht ist der Schalter nicht klickbar.
 */
export function quickToggleState(room, states) {
    if (!room.lights.length)
        return {checked: false, reactive: false, subtitle: _('No lights')};
    const {on, total, text} = roomLightSummary(room, states);
    return {checked: on > 0, reactive: total > 0, subtitle: text};
}

/** Auswahlliste für den Schnelleinstellungs-Raum: Räume mit Lichtern oder Playern. */
export function pickableRooms(rooms) {
    return rooms.filter(r => !isEmptyRoom(r)).map(r => ({
        id: r.id, title: r.name, subtitle: roomContents(r), icon: 'user-home-symbolic',
    }));
}
