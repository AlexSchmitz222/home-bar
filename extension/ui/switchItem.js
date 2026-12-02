// SPDX-License-Identifier: GPL-2.0-or-later
//
// Schalter-Menüeintrag, der nur auf echte Klicks reagiert.
// PopupSwitchMenuItem.setToggleState() löst (z. B. in GNOME 50) selbst „toggled“ aus.
// Würde das Nachziehen eines Zustands aus Home Assistant einen Dienstaufruf
// auslösen, schaltet jede Rückmeldung die Lampe erneut – sie flackert endlos.
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const syncing = new WeakSet();

/**
 * onUserToggle(on) → Promise läuft nur bei Bedienung, nicht bei syncSwitch().
 * Scheitert der Aufruf, springt der Schalter auf actual() zurück (was wirklich gilt)
 * und onError(e) meldet den Fehler – sonst zeigte er einen Zustand, den es nicht gibt.
 */
export function switchItem(label, on, onUserToggle, {actual, onError}) {
    const item = new PopupMenu.PopupSwitchMenuItem(label, on);
    item.connect('toggled', (_item, state) => {
        if (syncing.has(item))
            return;
        Promise.resolve(onUserToggle(state)).catch(e => {
            syncSwitch(item, actual());
            onError(e);
        });
    });
    return item;
}

/** Zustand aus Home Assistant anzeigen, ohne einen Dienstaufruf auszulösen. */
export function syncSwitch(item, on) {
    syncing.add(item);
    try {
        item.setToggleState(on);
    } finally {
        syncing.delete(item);
    }
}
