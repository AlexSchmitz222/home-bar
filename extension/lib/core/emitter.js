// SPDX-License-Identifier: GPL-2.0-or-later
//
// Minimaler Ereignis-Verteiler für den Kern – ohne GNOME-Abhängigkeit
// (statt Signals.EventEmitter aus resource:///), damit der Kern auch in den
// Einstellungen, in node-Tests und auf anderen Desktops läuft.

export class Emitter {
    constructor() {
        this._handlers = new Map();
        this._nextHandlerId = 1;
    }

    /** Gibt eine ID zurück, mit der sich der Handler über off() abmelden lässt. */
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
                // Ein fehlerhafter Handler darf die anderen nicht blockieren
                console.error(`Home Hub: Fehler im Handler für „${name}“:`, e);
            }
        }
    }
}
