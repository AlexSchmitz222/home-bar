// SPDX-License-Identifier: GPL-2.0-or-later
//
// Switch menu item that only reacts to real clicks.
// PopupSwitchMenuItem.setToggleState() emits “toggled” itself (e.g. in GNOME 50).
// If syncing a state from Home Assistant triggered a service call, every update
// would switch the lamp again – it would flicker forever.
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const syncing = new WeakSet();

/**
 * onUserToggle(on) → Promise runs only on user interaction, not on syncSwitch().
 * If the call fails, the switch jumps back to actual() (the real state) and
 * onError(e) reports the error – otherwise it would show a state that does not exist.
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

/** Show a state from Home Assistant without triggering a service call. */
export function syncSwitch(item, on) {
    syncing.add(item);
    try {
        item.setToggleState(on);
    } finally {
        syncing.delete(item);
    }
}
