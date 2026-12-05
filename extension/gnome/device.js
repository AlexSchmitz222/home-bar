// SPDX-License-Identifier: GPL-2.0-or-later
//
// What Home Assistant learns about this computer when Home Bar registers it for
// notifications: name (setting, else the host name), manufacturer and model (DMI),
// operating system. No shell imports – the preferences use it too.
import GLib from 'gi://GLib';

import {newDeviceId} from '../core/notifications.js';

function readDmi(name) {
    try {
        const [ok, bytes] = GLib.file_get_contents(`/sys/class/dmi/id/${name}`);
        return ok ? new TextDecoder().decode(bytes).trim() : '';
    } catch {
        return '';
    }
}

/** The device name: the setting, or the host name. */
export function deviceName(settings) {
    return settings.get_string('notifications-device-name').trim() || GLib.get_host_name();
}

/** The stable device id (generated once and kept in the settings). */
export function deviceId(settings) {
    let id = settings.get_string('notifications-device-id');
    if (!id) {
        id = newDeviceId(() => GLib.uuid_string_random());
        settings.set_string('notifications-device-id', id);
    }
    return id;
}

/** Everything core/notifications.js needs for registrationPayload(). */
export function deviceFacts(settings, appVersion) {
    return {
        deviceId: deviceId(settings),
        deviceName: deviceName(settings),
        appVersion,
        manufacturer: readDmi('sys_vendor'),
        model: readDmi('product_name'),
        osVersion: GLib.get_os_info('PRETTY_NAME') ?? '',
    };
}
