// SPDX-License-Identifier: GPL-2.0-or-later
//
// Rooms: assign lights, Music Assistant players and scenes to Home Assistant areas.
// An entity belongs to the area set on itself, otherwise to the area of its device.
// Desktop-neutral.

import {_, compareText, format, ngettext} from './i18n.js';

/** Entities users see in HA (not disabled/hidden, no config/diagnostic entities). */
export function usableEntity(e) {
    return !e.disabled_by && !e.hidden_by && !e.entity_category;
}

/** Map entity_id → area_id (entity before device). */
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
 * All rooms with their lights, players and scenes, sorted by name.
 * states: Map entity_id → state (only existing entities count).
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
    const byName = (a, b) => compareText(states.get(a)?.attributes?.friendly_name ?? a,
        states.get(b)?.attributes?.friendly_name ?? b);
    for (const room of rooms.values()) {
        room.lights.sort(byName);
        room.players.sort(byName);
        room.scenes.sort(byName);
    }
    return [...rooms.values()].sort((a, b) => compareText(a.name, b.name));
}

export const isEmptyRoom = room => !room.lights.length && !room.players.length;

/** Rooms for the menu: not empty and not hidden. */
export function visibleRooms(rooms, hiddenAreas) {
    const hidden = new Set(hiddenAreas);
    return rooms.filter(r => !isEmptyRoom(r) && !hidden.has(r.id));
}

/** Players without a (visible) room – they stay under “Music”. */
export function playersOutsideRooms(playerIds, rooms) {
    const inRooms = new Set(rooms.flatMap(r => r.players));
    return [...playerIds].filter(id => !inRooms.has(id));
}

/** Light state of a room: {on, total, text}. Unreachable lights do not count. */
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

/** One click on the room: any light on → all off, otherwise all on. */
export function roomToggleService(room, states) {
    return roomLightSummary(room, states).on > 0 ? 'turn_off' : 'turn_on';
}

/** Description for the preferences: “3 lights, 1 player”. */
export function roomContents(room) {
    const parts = [];
    if (room.lights.length)
        parts.push(format(ngettext('%d light', '%d lights', room.lights.length), room.lights.length));
    if (room.players.length)
        parts.push(format(ngettext('%d player', '%d players', room.players.length), room.players.length));
    return parts.join(', ') || _('No lights or players');
}

/**
 * State of the Quick Settings toggle for a room:
 * {checked, reactive, subtitle}. Without a reachable light the toggle cannot be clicked.
 */
export function quickToggleState(room, states) {
    if (!room.lights.length)
        return {checked: false, reactive: false, subtitle: _('No lights')};
    const {on, total, text} = roomLightSummary(room, states);
    return {checked: on > 0, reactive: total > 0, subtitle: text};
}

/** Choices for the Quick Settings room: rooms with lights or players. */
export function pickableRooms(rooms) {
    return rooms.filter(r => !isEmptyRoom(r)).map(r => ({
        id: r.id, title: r.name, subtitle: roomContents(r), icon: 'user-home-symbolic',
    }));
}
