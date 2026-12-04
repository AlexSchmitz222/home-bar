// SPDX-License-Identifier: GPL-2.0-or-later
//
// Actions Home Bar offers to other extensions (keyboard shortcuts and swipes in Quick
// Actions) through the D-Bus interface io.github.alexschmitz222.Actions1 – which ones, and
// which Home Assistant service each one calls. Desktop-neutral; the D-Bus part is
// gnome/actions.js. Contract: Quick Actions, HACKING.md "Actions1".
//
// Action ids stay the same across restarts (they are stored in Quick Actions' settings):
//   open-menu                    the Home Bar menu
//   room:<area_id>               lights of a room on or off (like the room button)
//   room-brightness:<area_id>    brightness of a room's lights (along a swipe)
//   toggle:<entity_id>           a favorite light, switch, fan, helper or automation on or off
//   brightness:<entity_id>       brightness of a favorite light
//   run:<entity_id>              a scene (of a visible room or a favorite) or a favorite script

import {_, format} from './i18n.js';
import {roomToggleService, visibleRooms} from './areas.js';
import {SWITCHABLE, domainOf, friendlyName, isOn, isUnavailable, switchService} from './entities.js';

export const PROVIDER = 'HomeBar';
export const ACTIVATE = 'activate';
export const ADJUST = 'adjust';
export const OPEN_MENU = 'open-menu';

/**
 * The offered actions: [[id, kind, label]] (Actions1 ListActions), labels translated.
 * rooms: core/areas.listRooms; states: Map entity_id → state; favorites: entity ids.
 */
export function homeActions({rooms, states, favorites, hiddenAreas}) {
    const name = id => friendlyName(states.get(id), id);
    const list = [[OPEN_MENU, ACTIVATE, _('Show the Home Bar menu')]];
    const seen = new Set();
    const add = (id, kind, label) => {
        if (!seen.has(id)) {
            seen.add(id);
            list.push([id, kind, label]);
        }
    };
    for (const room of visibleRooms(rooms, hiddenAreas)) {
        if (room.lights.length) {
            add(`room:${room.id}`, ACTIVATE, format(_('Lights in %s on or off'), room.name));
            add(`room-brightness:${room.id}`, ADJUST, format(_('Brightness in %s'), room.name));
        }
        for (const id of room.scenes)
            add(`run:${id}`, ACTIVATE, format(_('Scene %s'), name(id)));
    }
    for (const id of favorites) {
        if (!states.has(id))
            continue;
        const domain = domainOf(id);
        if (domain === 'scene')
            add(`run:${id}`, ACTIVATE, format(_('Scene %s'), name(id)));
        else if (domain === 'script')
            add(`run:${id}`, ACTIVATE, format(_('Run %s'), name(id)));
        else if (SWITCHABLE.includes(domain))
            add(`toggle:${id}`, ACTIVATE, format(_('%s on or off'), name(id)));
        if (domain === 'light')
            add(`brightness:${id}`, ADJUST, format(_('Brightness of %s'), name(id)));
    }
    return list;
}

function split(id) {
    const at = typeof id === 'string' ? id.indexOf(':') : -1;
    return at > 0 ? [id.slice(0, at), id.slice(at + 1)] : [id, ''];
}

/**
 * Home Assistant call for an activate action: {domain, service, target} or null (unknown id,
 * entity gone or unreachable). Switches are set explicitly on or off, like in the menu.
 */
export function activateCall(id, {rooms, states}) {
    const [kind, ref] = split(id);
    if (kind === 'room') {
        const room = rooms.find(r => r.id === ref);
        if (!room?.lights.length)
            return null;
        return {domain: 'light', service: roomToggleService(room, states), target: {entity_id: room.lights}};
    }
    const state = states.get(ref);
    if (isUnavailable(state))
        return null;
    const domain = domainOf(ref);
    if (kind === 'toggle' && SWITCHABLE.includes(domain) && domain !== 'script') {
        return {domain: domain === 'light' ? 'light' : 'homeassistant',
            service: switchService(!isOn(state)), target: {entity_id: ref}};
    }
    if (kind === 'run' && (domain === 'scene' || domain === 'script'))
        return {domain, service: 'turn_on', target: {entity_id: ref}};
    return null;
}

/** Lights an adjust action changes, or null. */
export function brightnessTargets(id, {rooms, states}) {
    const [kind, ref] = split(id);
    if (kind === 'room-brightness')
        return rooms.find(r => r.id === ref)?.lights.length ? rooms.find(r => r.id === ref).lights : null;
    if (kind === 'brightness' && domainOf(ref) === 'light' && !isUnavailable(states.get(ref)))
        return [ref];
    return null;
}

/** Home Assistant call that changes the brightness of `lights` by `percent` (−100 … 100). */
export const brightnessCall = (lights, percent) => ({
    domain: 'light',
    service: 'turn_on',
    target: {entity_id: lights},
    data: {brightness_step_pct: percent},
});

/**
 * Collects small changes (0..1 = the whole range) into whole percent steps, so a slow swipe
 * still changes the light: add() returns the percent to send now (0 = nothing yet).
 */
export class PercentSteps {
    constructor() {
        this._rest = 0;
    }

    add(delta) {
        this._rest += delta * 100;
        const whole = Math.trunc(this._rest);
        this._rest -= whole;
        return Math.max(Math.min(whole, 100), -100);
    }
}
