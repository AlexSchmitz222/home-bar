// SPDX-License-Identifier: GPL-2.0-or-later
//
// Minimal event emitter for the core – without GNOME dependencies (instead of
// Signals.EventEmitter from resource:///), so the core also runs in the preferences,
// in node tests and on other desktops.

export class Emitter {
    constructor() {
        this._handlers = new Map();
        this._nextHandlerId = 1;
    }

    /** Returns an ID that removes the handler again via off(). */
    on(name, fn) {
        const id = this._nextHandlerId++;
        this._handlers.set(id, {name, fn});
        return id;
    }

    off(id) {
        this._handlers.delete(id);
    }

    offAll() {
        this._handlers.clear();
    }

    emit(name, ...args) {
        for (const h of [...this._handlers.values()]) {
            if (h.name !== name)
                continue;
            try {
                h.fn(...args);
            } catch (e) {
                // A failing handler must not block the others
                console.error(`Home Bar: error in handler for "${name}":`, e);
            }
        }
    }
}
