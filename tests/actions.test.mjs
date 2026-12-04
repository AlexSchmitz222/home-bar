// SPDX-License-Identifier: GPL-2.0-or-later
// Tests for the actions Home Bar offers to other extensions (core/actions.js).
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
    OPEN_MENU, PercentSteps, activateCall, brightnessCall, brightnessTargets, homeActions,
} from '../extension/core/actions.js';
import {useGerman} from './german.mjs';

useGerman();

const state = (id, s, name) => [id, {entity_id: id, state: s, attributes: {friendly_name: name}}];
const STATES = new Map([
    state('light.sofa', 'on', 'Sofa'),
    state('light.decke', 'off', 'Decke'),
    state('light.flur', 'unavailable', 'Flur'),
    state('scene.abend', 'scening', 'Abend'),
    state('script.gute_nacht', 'off', 'Gute Nacht'),
    state('switch.kaffee', 'off', 'Kaffeemaschine'),
]);
const ROOMS = [
    {id: 'wohnzimmer', name: 'Wohnzimmer', lights: ['light.sofa', 'light.decke'], players: [], scenes: ['scene.abend']},
    {id: 'keller', name: 'Keller', lights: ['light.flur'], players: [], scenes: []},
    {id: 'leer', name: 'Leer', lights: [], players: [], scenes: []},
];
const home = {rooms: ROOMS, states: STATES};

test('homeActions: menu, visible rooms with lights and scenes, favorites', () => {
    const list = homeActions({...home, hiddenAreas: ['keller'],
        favorites: ['switch.kaffee', 'light.sofa', 'script.gute_nacht', 'scene.abend', 'light.weg']});
    assert.deepEqual(list.map(([id, kind]) => `${kind} ${id}`), [
        `activate ${OPEN_MENU}`,
        'activate room:wohnzimmer',
        'adjust room-brightness:wohnzimmer',
        'activate run:scene.abend',            // once, although also a favorite
        'activate toggle:switch.kaffee',
        'activate toggle:light.sofa',
        'adjust brightness:light.sofa',
        'activate run:script.gute_nacht',
    ]);
    const labels = new Map(list.map(([id, , label]) => [id, label]));
    assert.equal(labels.get(OPEN_MENU), 'Home-Bar-Menü anzeigen');
    assert.equal(labels.get('room:wohnzimmer'), 'Licht in Wohnzimmer an oder aus');
    assert.equal(labels.get('room-brightness:wohnzimmer'), 'Helligkeit in Wohnzimmer');
    assert.equal(labels.get('run:scene.abend'), 'Szene Abend');
    assert.equal(labels.get('toggle:switch.kaffee'), 'Kaffeemaschine an oder aus');
    assert.equal(labels.get('brightness:light.sofa'), 'Helligkeit von Sofa');
    assert.equal(labels.get('run:script.gute_nacht'), 'Gute Nacht ausführen');
});

test('activateCall: room like the room button, switches explicit, scenes and scripts turn on', () => {
    assert.deepEqual(activateCall('room:wohnzimmer', home),
        {domain: 'light', service: 'turn_off', target: {entity_id: ['light.sofa', 'light.decke']}});
    assert.deepEqual(activateCall('toggle:light.decke', home),
        {domain: 'light', service: 'turn_on', target: {entity_id: 'light.decke'}});
    assert.deepEqual(activateCall('toggle:switch.kaffee', home),
        {domain: 'homeassistant', service: 'turn_on', target: {entity_id: 'switch.kaffee'}});
    assert.deepEqual(activateCall('run:scene.abend', home),
        {domain: 'scene', service: 'turn_on', target: {entity_id: 'scene.abend'}});
    assert.deepEqual(activateCall('run:script.gute_nacht', home),
        {domain: 'script', service: 'turn_on', target: {entity_id: 'script.gute_nacht'}});
    assert.equal(activateCall('toggle:light.flur', home), null);    // unreachable
    assert.equal(activateCall('toggle:light.gone', home), null);
    assert.equal(activateCall('run:light.sofa', home), null);
    assert.equal(activateCall('room:leer', home), null);
    assert.equal(activateCall(OPEN_MENU, home), null);              // handled by the frontend
    assert.equal(activateCall('nonsense', home), null);
});

test('brightness: targets, call and whole percent steps', () => {
    assert.deepEqual(brightnessTargets('room-brightness:wohnzimmer', home), ['light.sofa', 'light.decke']);
    assert.deepEqual(brightnessTargets('brightness:light.sofa', home), ['light.sofa']);
    assert.equal(brightnessTargets('brightness:light.flur', home), null);
    assert.equal(brightnessTargets('brightness:switch.kaffee', home), null);
    assert.equal(brightnessTargets('room-brightness:leer', home), null);
    assert.deepEqual(brightnessCall(['light.sofa'], -5),
        {domain: 'light', service: 'turn_on', target: {entity_id: ['light.sofa']}, data: {brightness_step_pct: -5}});

    const steps = new PercentSteps();
    assert.equal(steps.add(0.004), 0);
    assert.equal(steps.add(0.007), 1);      // 0.4 % + 0.7 % = 1.1 %
    assert.equal(steps.add(-0.05), -4);     // 0.1 % − 5 % = −4.9 %
    assert.equal(steps.add(3), 100);
});
