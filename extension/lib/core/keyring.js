// SPDX-License-Identifier: GPL-2.0-or-later
//
// Was nach der Token-Abfrage passiert. Bei Anmeldung per Fingerabdruck (oder
// Auto-Login) ist der Schlüsselbund nach dem Start der Shell noch gesperrt –
// dann nicht aufgeben, sondern warten, bis er entsperrt ist. Desktop-neutral.

import {_, N_, format} from './i18n.js';

export const KEYRING_LOCKED = N_('Keyring locked – Home Bar connects as soon as it is unlocked');
export const NO_TOKEN = N_('No token – please enter one in the preferences');

/** Gesperrt: anfangs jede Sekunde nachsehen (Entsperren soll sofort wirken), später seltener. */
export const lockedRetryMs = attempt => (attempt < 120 ? 1000 : 5000);

/**
 * {token, locked, error, attempt} → {connect: true} | {status, retryMs}
 * Ohne Token wird trotzdem selten nachgesehen, falls „gesperrt“ nicht erkennbar war;
 * ein neu gespeicherter Token löst ohnehin sofort einen Neustart aus (token-serial).
 */
export function tokenDecision({token, locked = false, error = null, attempt = 0}) {
    if (token)
        return {connect: true};
    if (locked)
        return {status: _(KEYRING_LOCKED), retryMs: lockedRetryMs(attempt)};
    if (error)
        return {status: format(_('Keyring not readable: %s'), error), retryMs: 10000};
    return {status: _(NO_TOKEN), retryMs: 30000};
}
