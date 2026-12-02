// SPDX-License-Identifier: GPL-2.0-or-later
//
// Load the complete state from Home Assistant (states, registries, Music Assistant
// entry). Registry commands (config/*) need an admin token; without the rights the
// rest still loads and warnings explains what is missing. Desktop-neutral.
import {describeError} from './errors.js';
import {_, format, ngettext} from './i18n.js';

/** ha: HAConnection (or anything with the same get* methods). */
export async function loadSnapshot(ha) {
    const warnings = [];
    const soft = (promise, what) => promise.catch(e => {
        warnings.push(format(_('%s could not be loaded: %s'), what, describeError(e)));
        return [];
    });
    const [states, entityRegistry, deviceRegistry, areas, maEntries] = await Promise.all([
        ha.getStates(),
        soft(ha.getEntityRegistry(), _('Entity registry')),
        soft(ha.getDeviceRegistry(), _('Device registry')),
        soft(ha.getAreaRegistry(), _('Areas')),
        ha.getConfigEntries('music_assistant').catch(() => []),
    ]);
    return {states, entityRegistry, deviceRegistry, areas, maEntries, warnings};
}

/** Short text for the status line in the preferences. */
export function snapshotSummary({states, areas}, maAvailable, maPlayers) {
    const parts = [format(ngettext('Connected, %d entity', 'Connected, %d entities', states.length), states.length)];
    if (areas.length)
        parts.push(format(ngettext('%d area', '%d areas', areas.length), areas.length));
    parts.push(maAvailable
        ? format(ngettext('%d Music Assistant player', '%d Music Assistant players', maPlayers), maPlayers)
        : _('without Music Assistant'));
    return parts.join(', ');
}
