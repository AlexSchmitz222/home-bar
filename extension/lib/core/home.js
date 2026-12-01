// SPDX-License-Identifier: GPL-2.0-or-later
//
// Gesamtstand aus Home Assistant laden (States, Registries, Music-Assistant-Eintrag).
// Registry-Befehle (config/*) brauchen einen Admin-Token; fehlen die Rechte, läuft
// der Rest weiter und warnings erklärt, was fehlt. Desktop-neutral.
import {describeError} from './errors.js';

/** ha: HAConnection (oder etwas mit denselben get*-Methoden). */
export async function loadSnapshot(ha) {
    const warnings = [];
    const soft = (promise, what) => promise.catch(e => {
        warnings.push(`${what} nicht ladbar: ${describeError(e)}`);
        return [];
    });
    const [states, entityRegistry, deviceRegistry, areas, maEntries] = await Promise.all([
        ha.getStates(),
        soft(ha.getEntityRegistry(), 'Entitäten-Registry'),
        soft(ha.getDeviceRegistry(), 'Geräte-Registry'),
        soft(ha.getAreaRegistry(), 'Räume'),
        ha.getConfigEntries('music_assistant').catch(() => []),
    ]);
    return {states, entityRegistry, deviceRegistry, areas, maEntries, warnings};
}

/** Kurztext für die Statuszeile der Einstellungen. */
export function snapshotSummary({states, areas}, maAvailable, maPlayers) {
    const parts = [`Verbunden, ${states.length} Entitäten`];
    if (areas.length)
        parts.push(`${areas.length} Räume`);
    parts.push(maAvailable ? `${maPlayers} Music-Assistant-Player` : 'ohne Music Assistant');
    return parts.join(', ');
}
