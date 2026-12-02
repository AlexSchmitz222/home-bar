// SPDX-License-Identifier: GPL-2.0-or-later
//
// What happens after looking up the token. With fingerprint login (or auto-login)
// the keyring is still locked when the shell starts – then do not give up, but wait
// until it is unlocked. Desktop-neutral.

import {_, N_, format} from './i18n.js';

export const KEYRING_LOCKED = N_('Keyring locked – Home Bar connects as soon as it is unlocked');
export const NO_TOKEN = N_('No token – please enter one in the preferences');

/** Locked: check every second at first (unlocking should take effect at once), later less often. */
export const lockedRetryMs = attempt => (attempt < 120 ? 1000 : 5000);

/**
 * {token, locked, error, attempt} → {connect: true} | {status, retryMs}
 * Without a token we still check now and then, in case “locked” was not detectable;
 * a newly saved token restarts everything anyway (token-serial).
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
