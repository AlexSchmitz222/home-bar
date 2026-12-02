// SPDX-License-Identifier: GPL-2.0-or-later
// Tests für den desktop-neutralen Kern. Start: node --test tests/
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {HAConnection, connectOnce, normalizeBaseUrl, websocketUrl} from '../extension/lib/core/haConnection.js';
import {describeError} from '../extension/lib/core/errors.js';
import * as ma from '../extension/lib/core/musicAssistant.js';
import * as entities from '../extension/lib/core/entities.js';
import * as areas from '../extension/lib/core/areas.js';
import {loadSnapshot, snapshotSummary} from '../extension/lib/core/home.js';
import * as keyring from '../extension/lib/core/keyring.js';
import {coverSource, CoverCache, RETRY_MS} from '../extension/lib/core/cover.js';
import * as mpris from '../extension/lib/core/mpris.js';
import {setTranslator} from '../extension/lib/core/i18n.js';
import {useGerman} from './german.mjs';

// Die Tests prüfen die Texte, die deutschsprachige Nutzer sehen (aus po/de.po)
useGerman();

// ------------------------------------------------------------ Attrappen

/** Timer, die nur auf Zuruf laufen. */
function fakeClock() {
    const timers = [];
    return {
        timers,
        schedule(ms, fn) {
            const t = {ms, fn, active: true};
            timers.push(t);
            return () => (t.active = false);
        },
        /** Alle aktiven Timer mit genau dieser Dauer auslösen. */
        fire(ms) {
            for (const t of timers.filter(x => x.active && x.ms === ms)) {
                t.active = false;
                t.fn();
            }
        },
        pending: () => timers.filter(t => t.active).map(t => t.ms),
    };
}

/** Socket-Attrappe: zeichnet Gesendetes auf, Server-Antworten per server(). */
function fakeSockets() {
    const sockets = [];
    const openSocket = (url, handlers) => {
        const s = {url, handlers, sent: [], closed: false};
        s.send = text => s.sent.push(JSON.parse(text));
        s.close = () => (s.closed = true);
        s.server = msg => handlers.onMessage(JSON.stringify(msg));
        sockets.push(s);
        return s;
    };
    return {sockets, openSocket, last: () => sockets.at(-1)};
}

function connected(token = 'geheim') {
    const clock = fakeClock();
    const net = fakeSockets();
    const conn = new HAConnection('http://ha.local:8123', {openSocket: net.openSocket, schedule: clock.schedule, token});
    const events = [];
    for (const name of ['ready', 'error', 'disconnected', 'auth-invalid', 'state-changed'])
        conn.on(name, arg => events.push([name, arg]));
    conn.start();
    const sock = net.last();
    sock.server({type: 'auth_required'});
    sock.server({type: 'auth_ok', ha_version: '2026.11.0'});
    return {conn, clock, net, sock, events};
}

const flush = () => new Promise(r => setImmediate(r));

// ------------------------------------------------------------ URL

test('normalizeBaseUrl: Schema ergänzen, Pfade abschneiden, Unsinn ablehnen', () => {
    assert.equal(normalizeBaseUrl('homeassistant.local:8123'), 'http://homeassistant.local:8123');
    assert.equal(normalizeBaseUrl(' https://ha.example.org/lovelace/0 '), 'https://ha.example.org');
    assert.equal(normalizeBaseUrl('http://192.168.1.10:8123/'), 'http://192.168.1.10:8123');
    assert.equal(normalizeBaseUrl('wss://ha.example.org/api/websocket'), 'https://ha.example.org');
    assert.equal(normalizeBaseUrl('http://[fd00::1]:8123'), 'http://[fd00::1]:8123');
    assert.equal(normalizeBaseUrl(''), null);
    assert.equal(normalizeBaseUrl('ftp://ha'), null);
    assert.equal(normalizeBaseUrl('http://mit leerzeichen'), null);
    assert.equal(websocketUrl('https://ha.example.org'), 'wss://ha.example.org/api/websocket');
    assert.equal(websocketUrl('ha.local:8123'), 'ws://ha.local:8123/api/websocket');
});

// ------------------------------------------------------------ Verbindung

test('Anmeldung, Abo und Request/Antwort', async () => {
    const {conn, sock, events} = connected();
    assert.deepEqual(sock.sent[0], {type: 'auth', access_token: 'geheim'});
    assert.equal(sock.sent[1].type, 'subscribe_events');
    assert.deepEqual(events[0], ['ready', '2026.11.0']);
    assert.ok(conn.ready);

    const p = conn.getStates();
    const req = sock.sent.at(-1);
    assert.equal(req.type, 'get_states');
    sock.server({type: 'result', id: req.id, success: true, result: [{entity_id: 'light.a'}]});
    assert.deepEqual(await p, [{entity_id: 'light.a'}]);

    const q = conn.callService('light', 'toggle', {target: {entity_id: 'light.a'}});
    const call = sock.sent.at(-1);
    assert.deepEqual(call.target, {entity_id: 'light.a'});
    sock.server({type: 'result', id: call.id, success: false, error: {message: 'Service not found'}});
    await assert.rejects(q, /Service not found/);
});

test('Gebündelte Nachrichten (Array) und state_changed', () => {
    const {sock, events} = connected();
    sock.server([
        {type: 'event', event: {event_type: 'state_changed', data: {entity_id: 'light.a'}}},
        {type: 'event', event: {event_type: 'state_changed', data: {entity_id: 'light.b'}}},
    ]);
    assert.deepEqual(events.filter(e => e[0] === 'state-changed').map(e => e[1].entity_id), ['light.a', 'light.b']);
});

test('Request-Timeout und offene Requests beim Trennen', async () => {
    const {conn, clock, sock, events} = connected();
    const slow = conn.getStates();
    clock.fire(30_000);
    await assert.rejects(slow, /Zeitüberschreitung/);

    const cut = conn.getEntityRegistry();
    sock.handlers.onClose();
    await assert.rejects(cut, /Verbindung getrennt/);
    assert.ok(events.some(e => e[0] === 'disconnected'));
    assert.equal(conn.ready, false);
    await assert.rejects(conn.getStates(), /Nicht verbunden/);
});

test('Wiederverbinden mit wachsender Pause, Zähler nach Erfolg zurück', () => {
    const {conn, clock, net, sock, events} = connected();
    sock.handlers.onClose();
    assert.deepEqual(clock.pending().filter(ms => ms >= 5000 && ms !== 30_000), [5000]);
    clock.fire(5000);
    assert.equal(net.sockets.length, 2);
    net.last().handlers.onFail(new Error('Could not connect: Connection refused'));
    assert.match(events.at(-1)[1], /nicht erreichbar.*neuer Versuch in 10 s/);
    clock.fire(10_000);
    net.last().server({type: 'auth_ok'});
    assert.ok(conn.ready);
    net.last().handlers.onClose();
    assert.match(events.at(-1)[1], /in 5 s/);
});

test('Falscher Token: kein Reconnect-Loop', () => {
    const clock = fakeClock();
    const net = fakeSockets();
    const conn = new HAConnection('http://ha', {openSocket: net.openSocket, schedule: clock.schedule, token: 'x'});
    const events = [];
    conn.on('auth-invalid', () => events.push('auth-invalid'));
    conn.on('error', t => events.push(t));
    conn.start();
    net.last().server({type: 'auth_invalid', message: 'Invalid access token'});
    assert.deepEqual(events[0], 'auth-invalid');
    assert.match(events[1], /Token ungültig/);
    assert.ok(net.last().closed);
    assert.deepEqual(clock.pending(), []);
});

test('Ungültige URL: Fehler statt Socket', () => {
    const net = fakeSockets();
    const conn = new HAConnection('ftp://x', {openSocket: net.openSocket, schedule: fakeClock().schedule});
    const errors = [];
    conn.on('error', t => errors.push(t));
    conn.start();
    assert.equal(net.sockets.length, 0);
    assert.match(errors[0], /Ungültige URL/);
});

test('stop(): Socket zu, keine späten Ereignisse alter Sockets', () => {
    const {conn, clock, sock, events} = connected();
    conn.stop();
    assert.ok(sock.closed);
    assert.equal(events.at(-1)[0], 'disconnected');
    const before = events.length;
    sock.handlers.onClose();
    sock.server({type: 'event', event: {event_type: 'state_changed', data: {}}});
    assert.equal(events.length, before);
    assert.deepEqual(clock.pending().filter(ms => ms < 30_000), []);
});

test('connectOnce: ready → auflösen, Fehler → ablehnen ohne Wiederholungshinweis', async () => {
    const clock = fakeClock();
    const net = fakeSockets();
    const ok = new HAConnection('http://ha', {openSocket: net.openSocket, schedule: clock.schedule, token: 't'});
    const p = connectOnce(ok, clock.schedule);
    net.last().server({type: 'auth_ok'});
    assert.equal(await p, ok);

    const bad = new HAConnection('http://ha', {openSocket: net.openSocket, schedule: clock.schedule, token: 't'});
    const q = connectOnce(bad, clock.schedule);
    net.last().handlers.onFail(new Error('Error resolving “ha”: Name or service not known'));
    await assert.rejects(q, e => /Servername nicht gefunden/.test(e.message) && !/neuer Versuch/.test(e.message));
    assert.ok(bad._stopped);

    const slow = new HAConnection('http://ha', {openSocket: net.openSocket, schedule: clock.schedule, token: 't'});
    const r = connectOnce(slow, clock.schedule, 10_000);
    clock.fire(10_000);
    await assert.rejects(r, /Zeitüberschreitung/);
});

// ------------------------------------------------------------ Fehlertexte

test('Token: gesperrter Schlüsselbund wartet statt aufzugeben', () => {
    assert.deepEqual(keyring.tokenDecision({token: 'x'}), {connect: true});
    const locked = keyring.tokenDecision({token: null, locked: true});
    assert.match(locked.status, /^Schlüsselbund gesperrt/);
    assert.equal(locked.retryMs, 1000);
    assert.equal(keyring.tokenDecision({token: null, locked: true, attempt: 500}).retryMs, 5000);
    assert.match(keyring.tokenDecision({token: null, error: 'kaputt'}).status, /nicht lesbar: kaputt/);
    const none = keyring.tokenDecision({token: null});
    assert.match(none.status, /^Kein Token/);
    assert.ok(none.retryMs > locked.retryMs);
});

test('describeError', () => {
    assert.equal(describeError('Received WebSocket payload from the server larger than configured max-incoming-payload-size'),
        'Antwort von Home Assistant zu groß');
    assert.match(describeError(new Error('Could not connect to ha: Connection refused')), /nicht erreichbar/);
    assert.match(describeError({message: 'The server did not accept the WebSocket handshake.'}), /WebSocket/);
    assert.equal(describeError('etwas anderes'), 'etwas anderes');
});

// ------------------------------------------------------------ Music Assistant

test('Music Assistant: Player, Eintrag, Suche', async () => {
    const registry = [
        {entity_id: 'media_player.kueche', platform: 'music_assistant'},
        {entity_id: 'media_player.alt', platform: 'music_assistant', disabled_by: 'user'},
        {entity_id: 'media_player.tv', platform: 'cast'},
        {entity_id: 'button.ma_x', platform: 'music_assistant'},
    ];
    assert.deepEqual(ma.findPlayers(registry), ['media_player.kueche']);
    assert.equal(ma.findEntryId([]), null);
    assert.equal(ma.findEntryId([{entry_id: 'a', state: 'setup_error'}, {entry_id: 'b', state: 'loaded'}]), 'b');
    assert.equal(ma.findEntryId([{entry_id: 'a', state: 'not_loaded'}]), 'a');

    assert.deepEqual(ma.parseSearchResponse({response: {
        tracks: [{name: 'Song', uri: 'library://track/1', artists: [{name: 'A'}, {name: 'B'}]}],
        radio: [{name: 'Sender', uri: 'library://radio/2'}, {name: 'kaputt'}],
    }}), [
        {type: 'track', name: 'Song', subtitle: 'A, B', uri: 'library://track/1'},
        {type: 'radio', name: 'Sender', subtitle: '', uri: 'library://radio/2'},
    ]);

    const m = new ma.MusicAssistant({callService: async () => ({})});
    m.init({entityRegistry: registry, maEntries: []});
    assert.equal(m.available, false);
    await assert.rejects(m.search('x'), /nicht eingerichtet/);
});

test('Music Assistant: Gruppieren', async () => {
    const G = ma.FEATURE_GROUPING;
    const p = (members = [], features = G) => ({state: 'idle', attributes: {supported_features: features, group_members: members}});
    const ids = new Set(['media_player.wohn', 'media_player.kueche', 'media_player.bad', 'media_player.cast', 'media_player.alt']);
    const states = new Map([
        ['media_player.wohn', p(['media_player.wohn', 'media_player.kueche'])],  // Leiter
        ['media_player.kueche', p([])],                                         // meldet Gruppe nicht selbst
        ['media_player.bad', p()],
        ['media_player.cast', p()],
        ['media_player.alt', p([], 0)],                                         // kann nicht gruppieren
    ]);
    const families = ma.playerFamilies(ids,
        [...ids].map(id => ({entity_id: id, device_id: id === 'media_player.cast' ? 'd2' : (id === 'media_player.bad' ? null : 'd1')})),
        [{id: 'd1', manufacturer: 'Sonos'}, {id: 'd2', manufacturer: 'Google'}]);
    assert.equal(families.get('media_player.wohn'), 'Sonos');
    assert.equal(families.has('media_player.bad'), false);

    assert.deepEqual(ma.groupOf('media_player.kueche', states), ['media_player.wohn', 'media_player.kueche']);
    assert.deepEqual(ma.groupOf('media_player.bad', states), ['media_player.bad']);
    assert.ok(ma.isGroupedWith('media_player.kueche', 'media_player.wohn', states));

    // andere Familie (cast) und nicht gruppierbar (alt) fallen raus, unbekannte Familie (bad) bleibt
    assert.deepEqual(ma.groupCandidates('media_player.wohn', ids, states, families),
        ['media_player.kueche', 'media_player.bad']);
    assert.deepEqual(ma.groupCandidates('media_player.alt', ids, states, families), []);

    // Küche ist Mitglied: Bad kommt zum Leiter Wohnzimmer; Wohnzimmer lösen = Küche verlässt die Gruppe
    assert.deepEqual(ma.groupAction('media_player.kueche', 'media_player.bad', true, states),
        {service: 'join', entity: 'media_player.wohn', members: ['media_player.bad']});
    assert.deepEqual(ma.groupAction('media_player.kueche', 'media_player.wohn', false, states),
        {service: 'unjoin', entity: 'media_player.kueche'});
    assert.deepEqual(ma.groupAction('media_player.wohn', 'media_player.kueche', false, states),
        {service: 'unjoin', entity: 'media_player.kueche'});

    // Bad allein, Küche in einer Gruppe: Bad kommt in deren Gruppe, statt den Leiter abzuwerben
    assert.deepEqual(ma.groupAction('media_player.bad', 'media_player.kueche', true, states),
        {service: 'join', entity: 'media_player.wohn', members: ['media_player.bad']});

    const calls = [];
    const m = new ma.MusicAssistant({callService: async (...a) => calls.push(a)});
    await m.setGrouped('media_player.bad', 'media_player.cast', true, states);
    assert.deepEqual(calls[0], ['media_player', 'join',
        {target: {entity_id: 'media_player.bad'}, data: {group_members: ['media_player.cast']}}]);
});

// ------------------------------------------------------------ Entitäten

test('Entitäten: Art, Beschriftung, Favoriten', () => {
    assert.equal(entities.deviceKind('light.a'), 'switch');
    assert.equal(entities.deviceKind('scene.abend'), 'scene');
    assert.equal(entities.deviceKind('sensor.t'), 'sensor');
    assert.equal(entities.sensorText({state: '21.5', attributes: {friendly_name: 'Bad', unit_of_measurement: '°C'}}, 'sensor.t'),
        'Bad: 21.5 °C');
    assert.equal(entities.sensorText({state: 'unavailable', attributes: {}}, 'sensor.t'), 'sensor.t: nicht erreichbar');
    assert.equal(entities.sensorText(undefined, 'sensor.t'), 'sensor.t: –');

    const playing = {state: 'playing', attributes: {friendly_name: 'Küche', media_title: 'Song', media_artist: 'A'}};
    assert.equal(entities.playerLabel(playing, 'media_player.k'), 'Küche: Song – A');
    assert.equal(entities.playerLabel({state: 'idle', attributes: {friendly_name: 'Bad'}}, 'x'), 'Bad (bereit)');
    assert.equal(entities.playButtonIcon(playing), 'media-playback-pause-symbolic');

    const named = new Map([
        ['media_player.wohnzimmer', {attributes: {friendly_name: 'Wohnzimmer'}}],
        ['media_player.wohnzimmer_2', {attributes: {friendly_name: 'Wohnzimmer'}}],
        ['media_player.bad', {attributes: {friendly_name: 'Bad'}}],
    ]);
    assert.deepEqual([...entities.uniqueNames(named.keys(), named).values()],
        ['Wohnzimmer · wohnzimmer', 'Wohnzimmer · wohnzimmer_2', 'Bad']);
    assert.equal(entities.playerLabel({state: 'idle', attributes: {friendly_name: 'X'}}, 'x', 'X · x_2'), 'X · x_2 (bereit)');

    const states = new Map([['p.a', {state: 'idle'}], ['p.b', {state: 'playing'}]]);
    assert.equal(entities.targetPlayer(new Set(['p.a', 'p.b']), states), 'p.b');
    assert.equal(entities.targetPlayer(new Set(), states), null);
    // Gewählter Player hat Vorrang, außer er ist weg oder nicht erreichbar
    assert.equal(entities.targetPlayer(new Set(['p.a', 'p.b']), states, 'p.a'), 'p.a');
    assert.equal(entities.targetPlayer(new Set(['p.a', 'p.b']), states, 'p.weg'), 'p.b');
    const down = new Map([...states, ['p.a', {state: 'unavailable'}]]);
    assert.equal(entities.targetPlayer(new Set(['p.a', 'p.b']), down, 'p.a'), 'p.b');

    const names = new Map([['p.a', 'Wohnzimmer'], ['p.b', 'Bad']]);
    assert.deepEqual(entities.targetChoices(new Set(['p.a', 'p.b']), names, 'p.a').map(c => [c.label, c.selected]),
        [['Automatisch (spielender Player)', false], ['Bad', false], ['Wohnzimmer', true]]);
    assert.equal(entities.targetChoices(new Set(['p.a']), names, 'p.weg')[0].selected, true);
    assert.equal(entities.targetLabel('p.a', names, 'p.a'), 'Abspielen auf: Wohnzimmer');
    assert.equal(entities.targetLabel('p.b', names, ''), 'Abspielen auf: automatisch (Bad)');
    assert.equal(entities.targetLabel(null, names, ''), 'Abspielen auf: kein Player');

    const picks = entities.pickableEntities([
        {entity_id: 'light.z', attributes: {friendly_name: 'Zimmer'}},
        {entity_id: 'light.a', attributes: {friendly_name: 'Äpfel'}},
        {entity_id: 'update.x', attributes: {}},
        {entity_id: 'scene.s', attributes: {friendly_name: 'Szene'}},
    ], ['scene.s'], id => (id === 'light.z' ? 'Büro' : null));
    assert.deepEqual(picks.map(p => p.id), ['light.a', 'light.z']);
    assert.equal(picks[1].subtitle, 'Büro · light.z');

    // Schalter senden immer an/aus, nie „toggle“ – sonst flackert es bei Rückmeldungen
    assert.equal(entities.switchService(true), 'turn_on');
    assert.equal(entities.switchService(false), 'turn_off');

    assert.deepEqual(entities.moveUp(['a', 'b', 'c'], 2), ['a', 'c', 'b']);
    assert.deepEqual(entities.moveUp(['a', 'b'], 0), ['a', 'b']);
    assert.deepEqual(entities.without(['a', 'b'], 'a'), ['b']);
});

// ------------------------------------------------------------ Räume

const AREAS = [
    {area_id: 'wohn', name: 'Wohnzimmer'},
    {area_id: 'bad', name: 'Bad'},
    {area_id: 'keller', name: 'Keller'},
];
const DEVICES = [{id: 'dev1', area_id: 'wohn'}, {id: 'dev2', area_id: 'bad'}];
const REGISTRY = [
    {entity_id: 'light.decke', device_id: 'dev1'},                          // über Gerät → Wohnzimmer
    {entity_id: 'light.stehlampe', device_id: 'dev2', area_id: 'wohn'},     // Entität schlägt Gerät
    {entity_id: 'light.spiegel', device_id: 'dev2'},                        // Bad
    {entity_id: 'light.versteckt', area_id: 'bad', hidden_by: 'user'},
    {entity_id: 'light.diagnose', area_id: 'bad', entity_category: 'diagnostic'},
    {entity_id: 'light.geist', area_id: 'bad'},                             // kein State
    {entity_id: 'media_player.wohn', area_id: 'wohn', platform: 'music_assistant'},
    {entity_id: 'media_player.flur', platform: 'music_assistant'},          // ohne Raum
    {entity_id: 'switch.x', area_id: 'keller'},
    {entity_id: 'scene.lesen', area_id: 'wohn'},
    {entity_id: 'scene.abend', device_id: 'dev1'},
];
const st = (state, name) => ({state, attributes: {friendly_name: name}});
const STATES = new Map([
    ['light.decke', st('on', 'Decke')],
    ['light.stehlampe', st('off', 'Stehlampe')],
    ['light.spiegel', st('unavailable', 'Spiegel')],
    ['light.versteckt', st('on', 'V')],
    ['light.diagnose', st('on', 'D')],
    ['media_player.wohn', st('idle', 'Wohnzimmer-Box')],
    ['media_player.flur', st('idle', 'Flur')],
    ['switch.x', st('on', 'X')],
    ['scene.lesen', st('unknown', 'Lesen')],
    ['scene.abend', st('unknown', 'Abend')],
]);
const PLAYERS = new Set(['media_player.wohn', 'media_player.flur']);

test('Räume: Zuordnung Entität/Gerät, Filter, Sortierung', () => {
    const rooms = areas.listRooms({areas: AREAS, entityRegistry: REGISTRY, deviceRegistry: DEVICES,
        playerIds: PLAYERS, states: STATES});
    assert.deepEqual(rooms.map(r => r.name), ['Bad', 'Keller', 'Wohnzimmer']);
    const [bad, keller, wohn] = rooms;
    assert.deepEqual(wohn.lights, ['light.decke', 'light.stehlampe']);
    assert.deepEqual(wohn.players, ['media_player.wohn']);
    assert.deepEqual(wohn.scenes, ['scene.abend', 'scene.lesen']);
    assert.deepEqual(bad.lights, ['light.spiegel']);
    assert.ok(areas.isEmptyRoom(keller));

    assert.deepEqual(areas.visibleRooms(rooms, []).map(r => r.id), ['bad', 'wohn']);
    assert.deepEqual(areas.visibleRooms(rooms, ['wohn']).map(r => r.id), ['bad']);
    assert.deepEqual(areas.playersOutsideRooms(PLAYERS, areas.visibleRooms(rooms, [])), ['media_player.flur']);
    assert.deepEqual(areas.playersOutsideRooms(PLAYERS, areas.visibleRooms(rooms, ['wohn'])).sort(),
        ['media_player.flur', 'media_player.wohn']);

    assert.equal(areas.roomContents(wohn), '2 Lichter, 1 Player');
    assert.equal(areas.roomContents(bad), '1 Licht');
});

test('Räume: Lichtzusammenfassung und Ein-Klick-Schalten', () => {
    const room = {lights: ['light.decke', 'light.stehlampe', 'light.spiegel']};
    assert.deepEqual(areas.roomLightSummary(room, STATES), {on: 1, total: 2, text: '1 von 2 Lichtern an'});
    assert.equal(areas.roomToggleService(room, STATES), 'turn_off');

    const off = new Map([['light.a', st('off')], ['light.b', st('off')]]);
    assert.equal(areas.roomLightSummary({lights: ['light.a', 'light.b']}, off).text, 'Licht aus');
    assert.equal(areas.roomToggleService({lights: ['light.a', 'light.b']}, off), 'turn_on');
    const on = new Map([['light.a', st('on')]]);
    assert.equal(areas.roomLightSummary({lights: ['light.a']}, on).text, 'Licht an');
    assert.equal(areas.roomLightSummary({lights: ['light.spiegel']}, STATES).text, 'Licht nicht erreichbar');
    assert.equal(areas.roomLightSummary({lights: []}, STATES).text, '');
});

test('Räume: Schnelleinstellungs-Schalter und Auswahl', () => {
    const wohn = {lights: ['light.decke', 'light.stehlampe']};
    assert.deepEqual(areas.quickToggleState(wohn, STATES), {checked: true, reactive: true, subtitle: '1 von 2 Lichtern an'});
    assert.deepEqual(areas.quickToggleState({lights: ['light.spiegel']}, STATES),
        {checked: false, reactive: false, subtitle: 'Licht nicht erreichbar'});
    assert.deepEqual(areas.quickToggleState({lights: []}, STATES),
        {checked: false, reactive: false, subtitle: 'keine Lichter'});

    const rooms = areas.listRooms({areas: AREAS, entityRegistry: REGISTRY, deviceRegistry: DEVICES,
        playerIds: PLAYERS, states: STATES});
    assert.deepEqual(areas.pickableRooms(rooms).map(r => [r.id, r.subtitle]),
        [['bad', '1 Licht'], ['wohn', '2 Lichter, 1 Player']]);
});

// ------------------------------------------------------------ Gesamtstand

test('loadSnapshot: fehlende Admin-Rechte bremsen nur die Registries', async () => {
    const denied = () => Promise.reject(new Error('Unauthorized'));
    const ha = {
        getStates: async () => [{entity_id: 'light.a'}],
        getEntityRegistry: denied,
        getDeviceRegistry: denied,
        getAreaRegistry: async () => AREAS,
        getConfigEntries: denied,
    };
    const snap = await loadSnapshot(ha);
    assert.equal(snap.states.length, 1);
    assert.deepEqual(snap.entityRegistry, []);
    assert.deepEqual(snap.maEntries, []);
    assert.equal(snap.warnings.length, 2);
    assert.match(snap.warnings[0], /Entitäten-Registry nicht ladbar: Unauthorized/);
    assert.equal(snapshotSummary(snap, false, 0), 'Verbunden, 1 Entität, 3 Räume, ohne Music Assistant');

    await assert.rejects(loadSnapshot({...ha, getStates: denied}), /Unauthorized/);
});

test('Emitter: fehlerhafter Handler blockiert die anderen nicht', async () => {
    const {Emitter} = await import('../extension/lib/core/emitter.js');
    const e = new Emitter();
    const seen = [];
    const origError = console.error;
    console.error = () => {};
    e.on('x', () => {
        throw new Error('kaputt');
    });
    const id = e.on('x', v => seen.push(v));
    e.emit('x', 1);
    e.off(id);
    e.emit('x', 2);
    console.error = origError;
    assert.deepEqual(seen, [1]);
});

await flush();

// ------------------------------------------------------------ Cover

test('Cover: Quelle, Token nur an den eigenen Server', () => {
    const base = 'http://ha.local:8123';
    const at = pic => ({attributes: {entity_picture: pic}});
    assert.deepEqual(coverSource(at('/api/media_player_proxy/media_player.x?token=a'), base),
        {url: 'http://ha.local:8123/api/media_player_proxy/media_player.x?token=a', auth: true});
    assert.deepEqual(coverSource(at('http://ma.local:8095/imageproxy?path=x'), base),
        {url: 'http://ma.local:8095/imageproxy?path=x', auth: false});
    assert.equal(coverSource(at('HTTP://HA.local:8123/x'), base).auth, true);
    assert.equal(coverSource(at('http://ha.local:8123.evil.com/x'), base).auth, false);
    assert.equal(coverSource({attributes: {}}, base), null);
    assert.equal(coverSource(at('relativ.jpg'), base), null);
});

test('Cover: Zwischenspeicher lädt einmal, verdrängt alte, merkt Fehler', async () => {
    const loads = [];
    const evicted = [];
    const loaded = [];
    const cache = new CoverCache({
        size: 2,
        load: async ({url}) => {
            loads.push(url);
            if (url === 'kaputt')
                throw new Error('404');
            return `bild:${url}`;
        },
        evict: v => evicted.push(v),
        onLoaded: url => loaded.push(url),
    });
    const tick = () => new Promise(r => setTimeout(r, 0));
    assert.equal(cache.get({url: 'a'}), null);
    assert.equal(cache.get({url: 'a'}), null);   // läuft schon
    await tick();
    assert.equal(cache.get({url: 'a'}), 'bild:a');
    assert.deepEqual(loaded, ['a']);
    cache.get({url: 'b'});
    await tick();
    cache.get({url: 'a'});                        // a zuletzt benutzt → b fliegt zuerst
    cache.get({url: 'c'});
    await tick();
    assert.deepEqual(evicted, ['bild:b']);
    cache.get({url: 'kaputt'});
    await tick();
    cache.get({url: 'kaputt'});
    await tick();
    assert.deepEqual(loads, ['a', 'b', 'c', 'kaputt']);
    cache.clear();
    assert.deepEqual(evicted.sort(), ['bild:a', 'bild:b', 'bild:c']);
    assert.equal(cache.get({url: 'a'}), null);
});

// ------------------------------------------------------------ MPRIS

const F = mpris.FEATURES;
const playing = (extra = {}) => ({
    state: 'playing',
    attributes: {
        supported_features: F.PAUSE | F.PLAY | F.NEXT_TRACK | F.PREVIOUS_TRACK | F.SEEK,
        media_title: 'Song', media_artist: 'Band', media_album_name: 'Platte',
        media_duration: 200, media_position: 10, media_position_updated_at: '2026-12-02T12:00:00Z',
        volume_level: 0.4, ...extra,
    },
});
const T0 = Date.parse('2026-12-02T12:00:00Z');

test('MPRIS: Busname, Export-Regel, Eigenschaften', () => {
    assert.equal(mpris.busName('media_player.wohn_zimmer'), 'org.mpris.MediaPlayer2.homebar.wohn_zimmer');
    assert.equal(mpris.busName('media_player.2og-bad'), 'org.mpris.MediaPlayer2.homebar._2og_bad');
    assert.ok(mpris.shouldExport(playing()));
    assert.ok(mpris.shouldExport({state: 'paused'}));
    assert.ok(!mpris.shouldExport({state: 'idle'}));
    assert.ok(!mpris.shouldExport(undefined));

    const props = mpris.playerProperties(playing(), 'file:///tmp/c');
    assert.equal(props.PlaybackStatus, 'Playing');
    assert.deepEqual(props.Metadata['xesam:artist'], ['Band']);
    assert.equal(props.Metadata['mpris:length'], 200e6);
    assert.equal(props.Metadata['mpris:artUrl'], 'file:///tmp/c');
    assert.match(props.Metadata['mpris:trackid'], /^\/io\/github\/alexschmitz222\/HomeBar\/track\/[0-9a-f]+$/);
    assert.equal(props.Volume, 0.4);
    assert.ok(props.CanSeek && props.CanGoNext && props.CanPause);
    assert.equal(mpris.playerProperties({state: 'unavailable'}).CanControl, false);
    assert.equal(mpris.trackId({state: 'idle', attributes: {}}), mpris.NO_TRACK);
    assert.equal(mpris.trackId(playing()), mpris.trackId(playing({volume_level: 1})));
    assert.notEqual(mpris.trackId(playing()), mpris.trackId(playing({media_title: 'Anderer'})));

    // Position läuft beim Abspielen weiter, nicht über das Ende hinaus
    assert.equal(mpris.position(playing(), T0 + 5000), 15e6);
    assert.equal(mpris.position({...playing(), state: 'paused'}, T0 + 5000), 10e6);
    assert.equal(mpris.position(playing(), T0 + 999e3), 200e6);
});

test('MPRIS: Befehle → Home-Assistant-Dienste', () => {
    const s = playing();
    assert.deepEqual(mpris.commandToService('PlayPause', [], s, T0), {domain: 'media_player', service: 'media_play_pause', data: {}});
    assert.deepEqual(mpris.commandToService('Seek', [5e6], s, T0).data, {seek_position: 15});
    assert.deepEqual(mpris.commandToService('Seek', [-60e6], s, T0).data, {seek_position: 0});
    assert.deepEqual(mpris.commandToService('Volume', [1.7], s, T0).data, {volume_level: 1});
    assert.deepEqual(mpris.commandToService('SetPosition', [mpris.trackId(s), 30e6], s, T0).data, {seek_position: 30});
    assert.equal(mpris.commandToService('SetPosition', ['/falsch', 30e6], s, T0), null);
    assert.equal(mpris.commandToService('SetPosition', [mpris.trackId(s), 999e6], s, T0), null);
    assert.equal(mpris.commandToService('OpenUri', ['x'], s, T0), null);
});

test('MPRIS: Abgleich meldet an, ändert nur Geändertes, meldet ab', () => {
    const calls = [];
    const sync = new mpris.MprisSync({
        server: {
            add: (id, name, props) => calls.push(['add', id, name, props.deck]),
            update: (id, changes) => calls.push(['update', id, changes]),
            seeked: (id, us) => calls.push(['seeked', id, us]),
            remove: id => calls.push(['remove', id]),
        },
        names: () => mpris.playerNames({playerName: 'Box', roomName: 'Wohnzimmer'}),
        now: () => T0,
    });
    sync.update('media_player.wohn', {state: 'idle'});
    assert.equal(calls.length, 0);
    sync.update('media_player.wohn', playing());
    assert.deepEqual(calls[0], ['add', 'media_player.wohn', 'org.mpris.MediaPlayer2.homebar.wohn',
        {DeviceName: 'Wohnzimmer', Remote: true}]);
    sync.update('media_player.wohn', playing());
    assert.equal(calls.length, 1); // nichts geändert
    sync.update('media_player.wohn', playing({volume_level: 0.8}));
    assert.deepEqual(calls[1], ['update', 'media_player.wohn', {player: {Volume: 0.8}}]);
    sync.update('media_player.wohn', {state: 'off'});
    assert.deepEqual(calls[2], ['remove', 'media_player.wohn']);
    sync.update('media_player.wohn', playing());
    sync.removeAll();
    assert.deepEqual(calls.at(-1), ['remove', 'media_player.wohn']);
    assert.deepEqual(sync.exportedIds, []);
});

// ------------------------------------------------------------ Sprache

test('Sprache: ohne Übersetzer Englisch, Mehrzahl und Platzhalter übersetzt', () => {
    const room = {lights: ['light.a', 'light.b'], players: ['p']};
    try {
        setTranslator();
        assert.equal(areas.roomContents(room), '2 lights, 1 player');
        assert.equal(keyring.tokenDecision({token: null}).status, 'No token – please enter one in the preferences');
        assert.equal(entities.targetLabel('p.a', new Map([['p.a', 'Bad']]), ''), 'Play on: automatic (Bad)');
    } finally {
        useGerman();
    }
    assert.equal(areas.roomContents(room), '2 Lichter, 1 Player');
    assert.equal(areas.roomContents({lights: ['light.a'], players: []}), '1 Licht');
    assert.equal(entities.targetLabel('p.a', new Map([['p.a', 'Bad']]), ''), 'Abspielen auf: automatisch (Bad)');
});

// ------------------------------------------------------------ Befunde aus dem Code-Review

test('Cover: angeheftete Bilder werden nicht verdrängt, Fehler nach Wartezeit erneut versucht', async () => {
    let now = 0;
    const evicted = [];
    let fail = true;
    const loads = [];
    const cache = new CoverCache({
        size: 1,
        now: () => now,
        load: async ({url}) => {
            loads.push(url);
            if (url === 'wackelt' && fail)
                throw new Error('502');
            return url;
        },
        evict: v => evicted.push(v),
    });
    const tick = () => new Promise(r => setTimeout(r, 0));
    cache.get({url: 'pausiert'});
    await tick();
    cache.pin(['pausiert']);           // pausierter Player zeigt dieses Cover noch
    cache.get({url: 'b'});
    await tick();
    cache.pin(['pausiert', 'c']);      // jetzt spielt ein anderer Player mit Cover c
    cache.get({url: 'c'});
    await tick();
    assert.ok(!evicted.includes('pausiert'));
    assert.deepEqual(evicted, ['b']);
    assert.equal(cache.get({url: 'c'}), 'c');

    cache.get({url: 'wackelt'});
    await tick();
    fail = false;
    cache.get({url: 'wackelt'});      // noch in der Wartezeit
    await tick();
    assert.equal(loads.filter(u => u === 'wackelt').length, 1);
    now += RETRY_MS + 1;
    cache.get({url: 'wackelt'});
    await tick();
    assert.equal(loads.filter(u => u === 'wackelt').length, 2);   // nach der Wartezeit erneut geladen

    // forgetFailures: sofort erneut versuchen (z. B. nach Neuverbindung)
    fail = true;
    cache.get({url: 'neu'});
    loads.length = 0;
    await tick();
    cache.forgetFailures();
    cache.get({url: 'neu'});
    await tick();
    assert.equal(loads.filter(u => u === 'neu').length, 1);
});

test('MPRIS: Namen unterscheidbar, Seeked bei Sprüngen', () => {
    assert.deepEqual(mpris.playerNames({playerName: 'Sonos', roomName: 'Wohnzimmer', playersInRoom: 1}),
        {identity: 'Sonos (Home Bar)', deviceName: 'Wohnzimmer'});
    assert.deepEqual(mpris.playerNames({playerName: 'Sonos', roomName: 'Wohnzimmer', playersInRoom: 2}),
        {identity: 'Sonos (Home Bar)', deviceName: 'Wohnzimmer · Sonos'});
    assert.deepEqual(mpris.playerNames({playerName: 'Küche'}), {identity: 'Küche (Home Bar)', deviceName: 'Küche'});

    let now = T0;
    const seeks = [];
    const sync = new mpris.MprisSync({
        server: {add() {}, update() {}, remove() {}, seeked: (id, us) => seeks.push(us)},
        names: () => ({identity: 'x', deviceName: 'x'}),
        now: () => now,
    });
    sync.update('p', playing());
    now = T0 + 5000;
    sync.update('p', playing({volume_level: 0.9}));       // läuft normal weiter: kein Sprung
    assert.deepEqual(seeks, []);
    sync.update('p', playing({media_position: 120, media_position_updated_at: new Date(now).toISOString()}));
    assert.deepEqual(seeks, [120e6]);                     // gespult
    sync.update('p', playing({media_title: 'Neu', media_position: 0, media_position_updated_at: new Date(now).toISOString()}));
    assert.deepEqual(seeks, [120e6, 0]);                  // neuer Titel
});

test('Sortierung folgt der gewählten Sprache', () => {
    const names = new Map([['a', 'Zimmer'], ['b', 'Äpfel'], ['c', 'Bad']]);
    const order = () => entities.targetChoices(new Set(names.keys()), names).slice(1).map(c => c.label);
    assert.deepEqual(order(), ['Äpfel', 'Bad', 'Zimmer']);       // de: Ä wie A
    try {
        setTranslator(undefined, undefined, 'sv');                  // schwedisch: Ä nach Z
        assert.deepEqual(order(), ['Bad', 'Zimmer', 'Äpfel']);
    } finally {
        useGerman();
    }
});
