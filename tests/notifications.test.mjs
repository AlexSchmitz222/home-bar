// SPDX-License-Identifier: GPL-2.0-or-later
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {HAConnection} from '../extension/core/haConnection.js';
import * as n from '../extension/core/notifications.js';

const BASE = 'http://ha.local:8123';

function connected() {
    const timers = [];
    const schedule = (ms, fn) => {
        const t = {ms, fn, active: true};
        timers.push(t);
        return () => (t.active = false);
    };
    let sock = null;
    const openSocket = (url, handlers) => {
        sock = {sent: [], closed: false, handlers};
        sock.send = text => sock.sent.push(JSON.parse(text));
        sock.close = () => (sock.closed = true);
        sock.server = msg => handlers.onMessage(JSON.stringify(msg));
        return sock;
    };
    const conn = new HAConnection(BASE, {openSocket, schedule, token: 't'});
    conn.start();
    sock.server({type: 'auth_required'});
    sock.server({type: 'auth_ok', ha_version: '2026.11.1'});
    return {conn, sock: () => sock};
}

// ------------------------------------------------------------ connection: subscriptions

test('subscribe: events go to the handler, not to state-changed', async () => {
    const {conn, sock} = connected();
    const got = [];
    const states = [];
    conn.on('state-changed', d => states.push(d));
    const p = conn.subscribe({type: n.CHANNEL_COMMAND, webhook_id: 'w', support_confirm: true}, e => got.push(e));
    const req = sock().sent.at(-1);
    assert.equal(req.type, n.CHANNEL_COMMAND);
    sock().server({type: 'result', id: req.id, success: true, result: null});
    const unsubscribe = await p;
    sock().server({type: 'event', id: req.id, event: {message: 'Hallo', hass_confirm_id: 'c1'}});
    assert.deepEqual(got, [{message: 'Hallo', hass_confirm_id: 'c1'}]);
    assert.deepEqual(states, []);

    unsubscribe();
    assert.deepEqual(sock().sent.at(-1), {type: 'unsubscribe_events', subscription: req.id, id: req.id + 1});
    sock().server({type: 'event', id: req.id, event: {message: 'late'}});
    assert.equal(got.length, 1);
});

test('subscribe: an error carries Home Assistant\'s code', async () => {
    const {conn, sock} = connected();
    const p = conn.subscribe({type: n.CHANNEL_COMMAND, webhook_id: 'gone'}, () => {});
    const req = sock().sent.at(-1);
    sock().server({type: 'result', id: req.id, success: false, error: {code: 'not_found', message: 'Webhook ID not found'}});
    await assert.rejects(p, e => e.code === 'not_found' && n.shouldRegisterAgain(e));
    assert.equal(n.shouldRegisterAgain(Object.assign(new Error('x'), {code: 'unknown_error'})), false);
});

test('subscriptions end with the connection', async () => {
    const {conn, sock} = connected();
    const got = [];
    const p = conn.subscribe({type: n.CHANNEL_COMMAND, webhook_id: 'w'}, e => got.push(e));
    const req = sock().sent.at(-1);
    sock().server({type: 'result', id: req.id, success: true});
    await p;
    sock().handlers.onClose();
    assert.equal(conn.ready, false);
    sock().server({type: 'event', id: req.id, event: {message: 'x'}});
    assert.deepEqual(got, []);
});

// ------------------------------------------------------------ registration

test('slug and notify action like Home Assistant', () => {
    assert.equal(n.slugify('Colin\'s Framework Laptop'), 'colin_s_framework_laptop');
    assert.equal(n.slugify('Büro-PC  (2)'), 'buro_pc_2');
    assert.equal(n.slugify('Søren\'s Łódź Æble Straße'), 'soren_s_lodz_aeble_strasse');
    assert.equal(n.notifyService('Framework Laptop'), 'notify.mobile_app_framework_laptop');
    assert.equal(n.notifyService('  '), null);
    assert.equal(n.newDeviceId(() => 'AB12-CD34'), 'ab12cd34');
});

test('registration payload: local push only, no encryption', () => {
    const device = {deviceId: 'abc', deviceName: 'Laptop', appVersion: '1.9.0',
        manufacturer: 'Framework', model: 'Laptop 13', osVersion: 'Ubuntu 26.04'};
    assert.deepEqual(n.registrationPayload(device), {
        device_id: 'abc', app_id: n.APP_ID, app_name: 'Home Bar', os_name: 'Linux',
        supports_encryption: false, app_data: {push_websocket_channel: true},
        app_version: '1.9.0', device_name: 'Laptop', manufacturer: 'Framework', model: 'Laptop 13',
        os_version: 'Ubuntu 26.04',
    });
    const minimal = n.registrationPayload({deviceId: 'abc', deviceName: 'X'});
    assert.equal(minimal.manufacturer, 'Unknown');
    assert.equal(minimal.model, 'Linux');
    assert.equal('os_version' in minimal, false);
    assert.equal(n.updateRegistrationBody(device).type, 'update_registration');
    assert.equal(n.updateRegistrationBody(device).data.device_name, 'Laptop');
    assert.notEqual(n.registrationKey(device), n.registrationKey({...device, deviceName: 'Other'}));
    assert.equal(n.registrationKey(device), n.registrationKey({...device, deviceId: 'other id'}));
});

test('URLs', () => {
    assert.equal(n.registrationUrl('ha.local:8123/lovelace'), 'http://ha.local:8123/api/mobile_app/registrations');
    assert.equal(n.webhookUrl(BASE, 'ab/c'), 'http://ha.local:8123/api/webhook/ab%2Fc');
    assert.equal(n.webhookUrl(BASE, ''), null);
    assert.equal(n.registrationGone(410), true);
    assert.equal(n.registrationGone(200), false);
    assert.equal(n.resolveLink('/lovelace/0', BASE), 'http://ha.local:8123/lovelace/0');
    assert.equal(n.resolveLink('https://example.org/x', BASE), 'https://example.org/x');
    assert.equal(n.resolveLink('entityId:light.a', BASE), null);
    assert.equal(n.resolveLink('javascript:alert(1)', BASE), null);
});

// ------------------------------------------------------------ messages

test('parsePush: a full notification', () => {
    const note = n.parsePush({
        title: 'Waschmaschine', message: 'Fertig', hass_confirm_id: 'c1',
        data: {
            tag: 'wash', url: '/lovelace/home', image: '/api/camera_proxy/camera.door', importance: 'high',
            actions: [
                {action: 'DONE', title: 'Ausgeräumt'},
                {action: 'URI', title: 'Öffnen', uri: '/lovelace/laundry'},
                {action: 'REPLY', title: 'Antworten'},
                {action: 'A', title: 'a'}, {action: 'B', title: 'b'},
            ],
        },
    }, BASE);
    assert.equal(note.kind, 'show');
    assert.equal(note.confirmId, 'c1');
    assert.equal(note.heading, 'Waschmaschine');
    assert.equal(note.title, 'Waschmaschine');
    assert.equal(note.body, 'Fertig');
    assert.equal(note.tag, 'wash');
    assert.equal(note.link, 'http://ha.local:8123/lovelace/home');
    assert.deepEqual(note.image, {url: 'http://ha.local:8123/api/camera_proxy/camera.door', auth: true});
    assert.equal(note.urgency, n.URGENCY.HIGH);
    assert.equal(note.sticky, false);
    assert.deepEqual(note.actions, [
        {id: 'DONE', title: 'Ausgeräumt', uri: null},
        {id: 'URI', title: 'Öffnen', uri: 'http://ha.local:8123/lovelace/laundry'},
        {id: 'A', title: 'a', uri: null},
    ]);
});

test('parsePush: message only, clear, commands, nothing', () => {
    const plain = n.parsePush({message: 'Tür offen'}, BASE);
    assert.equal(plain.heading, 'Home Bar');
    assert.equal(plain.title, '');
    assert.equal(plain.body, 'Tür offen');
    assert.equal(plain.confirmId, null);
    assert.deepEqual(plain.actions, []);
    assert.equal(plain.image, null);
    assert.equal(plain.urgency, n.URGENCY.NORMAL);
    assert.equal(n.parsePush({message: 'x', data: {priority: 'low', sticky: 'true'}}, BASE).urgency, n.URGENCY.LOW);
    assert.equal(n.parsePush({message: 'x', data: {sticky: 'true'}}, BASE).sticky, true);
    assert.deepEqual(n.parsePush({message: 'clear_notification', data: {tag: 'wash'}, hass_confirm_id: 'c'}, BASE),
        {kind: 'clear', tag: 'wash', confirmId: 'c'});
    assert.equal(n.parsePush({message: 'clear_notification'}, BASE).kind, 'ignore');
    assert.equal(n.parsePush({message: 'command_volume_level', hass_confirm_id: 'c'}, BASE).kind, 'ignore');
    assert.equal(n.parsePush({message: 'request_location_update'}, BASE).kind, 'ignore');
    assert.equal(n.parsePush({}, BASE).kind, 'ignore');
    assert.equal(n.parsePush(null, BASE).kind, 'ignore');
    // An image from another host is loaded without the token
    assert.deepEqual(n.parsePush({message: 'x', data: {image: 'https://cdn.example.org/a.jpg'}}, BASE).image,
        {url: 'https://cdn.example.org/a.jpg', auth: false});
});

test('events back to Home Assistant', () => {
    const note = n.parsePush({title: 'T', message: 'M', data: {tag: 'x', action_data: {room: 'Küche'}}}, BASE);
    assert.deepEqual(n.actionEventBody(note, {id: 'DONE'}), {
        type: 'fire_event',
        data: {event_type: n.ACTION_EVENT, event_data: {title: 'T', message: 'M', tag: 'x', action: 'DONE', action_data: {room: 'Küche'}}},
    });
    assert.deepEqual(n.clearedEventBody(n.parsePush({message: 'M'}, BASE)), {
        type: 'fire_event', data: {event_type: n.CLEARED_EVENT, event_data: {message: 'M'}},
    });
});
