// SPDX-License-Identifier: GPL-2.0-or-later
//
// Plattform-Adapter: Player als MPRIS auf dem Session-Bus anmelden.
// Jeder Player braucht eine eigene Busverbindung, weil MPRIS für alle denselben
// Objektpfad vorschreibt. Was angemeldet wird und mit welchen Werten, entscheidet
// core/mpris.js (MprisSync); hier wird nur exportiert. Keine Shell-Importe.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const PATH = '/org/mpris/MediaPlayer2';

const ROOT_XML = `<node><interface name="org.mpris.MediaPlayer2">
  <method name="Raise"/><method name="Quit"/>
  <property name="CanQuit" type="b" access="read"/>
  <property name="CanRaise" type="b" access="read"/>
  <property name="HasTrackList" type="b" access="read"/>
  <property name="Identity" type="s" access="read"/>
  <property name="SupportedUriSchemes" type="as" access="read"/>
  <property name="SupportedMimeTypes" type="as" access="read"/>
</interface></node>`;

const PLAYER_XML = `<node><interface name="org.mpris.MediaPlayer2.Player">
  <method name="Next"/><method name="Previous"/><method name="Pause"/>
  <method name="PlayPause"/><method name="Stop"/><method name="Play"/>
  <method name="Seek"><arg direction="in" type="x" name="Offset"/></method>
  <method name="SetPosition"><arg direction="in" type="o" name="TrackId"/><arg direction="in" type="x" name="Position"/></method>
  <method name="OpenUri"><arg direction="in" type="s" name="Uri"/></method>
  <signal name="Seeked"><arg type="x" name="Position"/></signal>
  <property name="PlaybackStatus" type="s" access="read"/>
  <property name="Rate" type="d" access="readwrite"/>
  <property name="Metadata" type="a{sv}" access="read"/>
  <property name="Volume" type="d" access="readwrite"/>
  <property name="Position" type="x" access="read"/>
  <property name="MinimumRate" type="d" access="read"/>
  <property name="MaximumRate" type="d" access="read"/>
  <property name="CanGoNext" type="b" access="read"/>
  <property name="CanGoPrevious" type="b" access="read"/>
  <property name="CanPlay" type="b" access="read"/>
  <property name="CanPause" type="b" access="read"/>
  <property name="CanSeek" type="b" access="read"/>
  <property name="CanControl" type="b" access="read"/>
</interface></node>`;

const DECK_XML = `<node><interface name="io.github.alexschmitz222.MediaDeck1">
  <property name="DeviceName" type="s" access="read"/>
  <property name="Remote" type="b" access="read"/>
</interface></node>`;

const TYPES = {
    Identity: 's', CanQuit: 'b', CanRaise: 'b', HasTrackList: 'b',
    SupportedUriSchemes: 'as', SupportedMimeTypes: 'as',
    PlaybackStatus: 's', Rate: 'd', Volume: 'd', Position: 'x', MinimumRate: 'd', MaximumRate: 'd',
    CanGoNext: 'b', CanGoPrevious: 'b', CanPlay: 'b', CanPause: 'b', CanSeek: 'b', CanControl: 'b',
    DeviceName: 's', Remote: 'b',
};
const META_TYPES = {
    'mpris:trackid': 'o', 'mpris:length': 'x', 'mpris:artUrl': 's',
    'xesam:title': 's', 'xesam:album': 's', 'xesam:artist': 'as',
};

function packMetadata(meta) {
    const out = {};
    for (const [k, v] of Object.entries(meta)) {
        if (META_TYPES[k])
            out[k] = new GLib.Variant(META_TYPES[k], v);
    }
    return out;
}

const pack = (name, value) => name === 'Metadata'
    ? new GLib.Variant('a{sv}', packMetadata(value))
    : new GLib.Variant(TYPES[name], value);

/**
 * Adresse des Session-Busses ohne blockierenden Aufruf: aus der Umgebung der Shell,
 * sonst der übliche systemd-Pfad. (Gio.dbus_address_get_for_bus_sync könnte blockieren
 * oder einen Bus starten.)
 */
function sessionBusAddress() {
    const env = GLib.getenv('DBUS_SESSION_BUS_ADDRESS');
    if (env)
        return env;
    const runtime = GLib.getenv('XDG_RUNTIME_DIR');
    return runtime ? `unix:path=${GLib.build_filenamev([runtime, 'bus'])}` : null;
}

/**
 * onCommand(id, method, args) – Methodenaufruf oder Volume-Setzen von außen
 * (method 'Raise' | 'Play' | … | 'Volume'); getPosition(id) → µs.
 */
export class MprisServer {
    constructor({onCommand, getPosition}) {
        this._onCommand = onCommand;
        this._getPosition = getPosition;
        this._players = new Map(); // id → Eintrag
        this._address = null;
    }

    add(id, busName, props) {
        this.remove(id);
        const entry = {props: structuredCloneProps(props), connection: null, exported: [], ownerId: 0, closed: false};
        this._players.set(id, entry);
        this._address ??= sessionBusAddress();
        if (!this._address) {
            console.warn('Home Bar: Adresse des Session-Busses unbekannt – MPRIS-Export aus');
            return;
        }
        const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
        Gio.DBusConnection.new_for_address(this._address, flags, null, null, (_src, res) => {
            let connection;
            try {
                connection = Gio.DBusConnection.new_for_address_finish(res);
            } catch (e) {
                console.warn(`Home Bar: MPRIS-Verbindung für ${id} fehlgeschlagen: ${e.message}`);
                return;
            }
            if (entry.closed) {
                connection.close(null, null);
                return;
            }
            entry.connection = connection;
            this._export(id, entry, busName);
        });
    }

    _export(id, entry, busName) {
        const command = (method, ...args) => this._onCommand(id, method, args);
        const p = entry.props;
        const root = {
            Raise: () => command('Raise'),
            Quit: () => {},
            get CanQuit() { return false; },
            get CanRaise() { return true; },
            get HasTrackList() { return false; },
            get Identity() { return p.root.Identity; },
            get SupportedUriSchemes() { return []; },
            get SupportedMimeTypes() { return []; },
        };
        const player = {
            Next: () => command('Next'),
            Previous: () => command('Previous'),
            Pause: () => command('Pause'),
            PlayPause: () => command('PlayPause'),
            Stop: () => command('Stop'),
            Play: () => command('Play'),
            Seek: offset => command('Seek', offset),
            SetPosition: (trackId, position) => command('SetPosition', trackId, position),
            OpenUri: () => {},
        };
        // Lese-Eigenschaften aus dem jeweils aktuellen Stand; Position live, Volume auch schreibbar
        const getPosition = this._getPosition;
        for (const name of Object.keys(p.player)) {
            Object.defineProperty(player, name, {
                get: () => (name === 'Metadata' ? packMetadata(p.player.Metadata) : p.player[name]),
                set: name === 'Volume' ? v => command('Volume', v) : () => {},
            });
        }
        Object.defineProperty(player, 'Position', {get: () => getPosition(id)});
        const deck = {
            get DeviceName() { return p.deck.DeviceName; },
            get Remote() { return p.deck.Remote; },
        };

        for (const [xml, impl, key] of [[ROOT_XML, root, 'root'], [PLAYER_XML, player, 'player'], [DECK_XML, deck, 'deck']]) {
            const obj = Gio.DBusExportedObject.wrapJSObject(xml, impl);
            obj.export(entry.connection, PATH);
            entry.exported.push([key, obj]);
        }
        entry.ownerId = Gio.bus_own_name_on_connection(entry.connection, busName,
            Gio.BusNameOwnerFlags.NONE, null,
            () => console.warn(`Home Bar: Busname ${busName} nicht verfügbar`));
    }

    /** changes: {root?, player?, deck?} mit geänderten Werten. */
    update(id, changes) {
        const entry = this._players.get(id);
        if (!entry)
            return;
        for (const [iface, values] of Object.entries(changes))
            Object.assign(entry.props[iface], values);
        for (const [key, obj] of entry.exported) {
            for (const [name, value] of Object.entries(changes[key] ?? {}))
                obj.emit_property_changed(name, pack(name, value));
        }
    }

    /** Sprung der Wiedergabeposition melden (Signal Seeked). */
    seeked(id, positionUs) {
        const player = this._players.get(id)?.exported.find(([key]) => key === 'player')?.[1];
        player?.emit_signal('Seeked', new GLib.Variant('(x)', [positionUs]));
    }

    remove(id) {
        const entry = this._players.get(id);
        if (!entry)
            return;
        this._players.delete(id);
        entry.closed = true;
        if (entry.ownerId)
            Gio.bus_unown_name(entry.ownerId);
        for (const [, obj] of entry.exported)
            obj.unexport();
        entry.connection?.close(null, null);
    }

    destroy() {
        for (const id of [...this._players.keys()])
            this.remove(id);
    }
}

/** Eigene Kopie der Werte, damit update() den Stand von MprisSync nicht verändert. */
function structuredCloneProps(props) {
    return JSON.parse(JSON.stringify(props));
}
