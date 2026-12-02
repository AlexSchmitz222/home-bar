// SPDX-License-Identifier: GPL-2.0-or-later
//
// Was nach der Token-Abfrage passiert. Bei Anmeldung per Fingerabdruck (oder
// Auto-Login) ist der Schlüsselbund nach dem Start der Shell noch gesperrt –
// dann nicht aufgeben, sondern warten, bis er entsperrt ist. Desktop-neutral.

export const KEYRING_LOCKED =
    'Schlüsselbund gesperrt – Home Bar verbindet sich, sobald er entsperrt ist';
export const NO_TOKEN = 'Kein Token – bitte in den Einstellungen eintragen';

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
        return {status: KEYRING_LOCKED, retryMs: lockedRetryMs(attempt)};
    if (error)
        return {status: `Schlüsselbund nicht lesbar: ${error}`, retryMs: 10000};
    return {status: NO_TOKEN, retryMs: 30000};
}
