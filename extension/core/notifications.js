// SPDX-License-Identifier: GPL-2.0-or-later
//
// Notifications from Home Assistant. Home Bar registers as a device of the Mobile App
// integration, like the companion apps, with "local push": Home Assistant then offers
// notify.mobile_app_<device> and sends each notification over the WebSocket connection
// Home Bar already has (mobile_app/push_notification_channel). Nothing goes through the
// cloud. Desktop-neutral – the adapter (gnome/notifications.js) does HTTP, keyring and UI.
//
// The notification data follows the companion apps' conventions where they make sense
// on a desktop: title, message, data.tag (replace / clear), data.actions (buttons),
// data.image, data.url or data.clickAction (opened on click), data.sticky,
// data.importance / data.priority.

import {coverSource} from './cover.js';
import {normalizeBaseUrl} from './haConnection.js';

export const APP_ID = 'io.github.alexschmitz222.HomeBar';
export const APP_NAME = 'Home Bar';
export const ACTION_EVENT = 'mobile_app_notification_action';
export const CLEARED_EVENT = 'mobile_app_notification_cleared';
export const CHANNEL_COMMAND = 'mobile_app/push_notification_channel';
export const CONFIRM_COMMAND = 'mobile_app/push_notification_confirm';
/** Error codes of the channel command after which Home Bar registers again. */
export const REGISTER_AGAIN_CODES = ['not_found', 'unauthorized'];
/** At most this many buttons per notification, as on a phone. */
export const MAX_ACTIONS = 3;

/** Special messages of the companion apps that are commands, not notifications. */
const COMMANDS = /^(command_\w+|request_location_update(s)?|remove_channel|update_widgets|TTS)$/;

export const URGENCY = {LOW: 'low', NORMAL: 'normal', HIGH: 'high'};

/** Letters NFKD does not split; Home Assistant transliterates them (unidecode). */
const TRANSLITERATE = {
    'ß': 'ss', 'ø': 'o', 'Ø': 'o', 'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'ł': 'l', 'Ł': 'l',
    'đ': 'd', 'Đ': 'd', 'ð': 'd', 'Ð': 'd', 'þ': 'th', 'Þ': 'th', 'ı': 'i', 'ŧ': 't', 'ħ': 'h',
};

/**
 * The slug Home Assistant derives from a device name ("Colin's Laptop" → "colin_s_laptop").
 * Latin letters as Home Assistant does; other scripts are not transliterated here.
 */
export function slugify(name) {
    return String(name ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')   // combining accents
        .replace(/[ßøØæÆœŒłŁđĐðÐþÞıŧħ]/g, c => TRANSLITERATE[c])
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
}

/** The action to call in Home Assistant, e.g. "notify.mobile_app_framework_laptop". */
export function notifyService(deviceName) {
    const slug = slugify(deviceName);
    return slug ? `notify.mobile_app_${slug}` : null;
}

/** Device id as Home Assistant stores it: 32 hex digits, generated once. */
export function newDeviceId(randomUuid) {
    return randomUuid().replace(/-/g, '').toLowerCase();
}

/** What Home Assistant shows about the device (Settings → Devices). */
export function deviceInfo({deviceName, appVersion, manufacturer, model, osVersion}) {
    const info = {
        app_version: String(appVersion || '0'),
        device_name: deviceName,
        manufacturer: manufacturer || 'Unknown',
        model: model || 'Linux',
    };
    if (osVersion)
        info.os_version = osVersion;
    return info;
}

/** Body of POST /api/mobile_app/registrations. */
export function registrationPayload({deviceId, ...device}) {
    return {
        device_id: deviceId,
        app_id: APP_ID,
        app_name: APP_NAME,
        os_name: 'Linux',
        supports_encryption: false,
        app_data: {push_websocket_channel: true},
        ...deviceInfo(device),
    };
}

/** Webhook body that updates name, version and model of a registered device. */
export function updateRegistrationBody(device) {
    return {type: 'update_registration', data: {...deviceInfo(device), app_data: {push_websocket_channel: true}}};
}

/** Fingerprint of what was registered, to update only after a change. */
export function registrationKey(device) {
    return JSON.stringify(deviceInfo(device));
}

export function registrationUrl(baseUrl) {
    const base = normalizeBaseUrl(baseUrl);
    return base ? `${base}/api/mobile_app/registrations` : null;
}

export function webhookUrl(baseUrl, webhookId) {
    const base = normalizeBaseUrl(baseUrl);
    return base && webhookId ? `${base}/api/webhook/${encodeURIComponent(webhookId)}` : null;
}

/** HTTP status of a webhook call → the registration is gone (deleted in Home Assistant). */
export const registrationGone = status => status === 410 || status === 404;

/** Links: absolute http(s) URLs, or paths on the Home Assistant server ("/lovelace/0"). */
export function resolveLink(link, baseUrl) {
    if (typeof link !== 'string' || !link)
        return null;
    if (/^https?:\/\//i.test(link))
        return link;
    const base = normalizeBaseUrl(baseUrl);
    return link.startsWith('/') && base ? base + link : null;
}

const text = value => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');

function urgencyOf(data) {
    const level = String(data.importance ?? data.priority ?? '').toLowerCase();
    if (['high', 'max', 'critical', 'time-sensitive'].includes(level) || data.push?.['interruption-level'] === 'critical')
        return URGENCY.HIGH;
    if (['low', 'min', 'passive'].includes(level))
        return URGENCY.LOW;
    return URGENCY.NORMAL;
}

function actionsOf(data, baseUrl) {
    if (!Array.isArray(data.actions))
        return [];
    return data.actions
        .filter(a => a && typeof a.action === 'string' && a.action && text(a.title))
        .filter(a => a.action !== 'REPLY')        // needs a text field – not offered
        .map(a => ({
            id: a.action,
            title: text(a.title),
            // "URI" opens a link instead of reporting back (companion app convention)
            uri: a.action === 'URI' ? resolveLink(a.uri, baseUrl) : null,
        }))
        .filter(a => a.id !== 'URI' || a.uri)
        .slice(0, MAX_ACTIONS);
}

/**
 * A message from the push channel → what to do:
 *   {kind: 'show', heading, title, body, tag, actions: [{id, title, uri}], link, image, urgency, sticky, data}
 *   (heading: what to show as title – the title, or "Home Bar" without one)
 *   {kind: 'clear', tag}
 *   {kind: 'ignore'}
 * plus confirmId (to confirm receipt; null without).
 */
export function parsePush(msg, baseUrl) {
    const confirmId = typeof msg?.hass_confirm_id === 'string' ? msg.hass_confirm_id : null;
    const data = msg?.data && typeof msg.data === 'object' ? msg.data : {};
    const message = text(msg?.message);
    const tag = text(data.tag) || null;
    if (message === 'clear_notification')
        return {kind: tag ? 'clear' : 'ignore', tag, confirmId};
    if (COMMANDS.test(message))
        return {kind: 'ignore', confirmId};
    const title = text(msg?.title);
    if (!title && !message)
        return {kind: 'ignore', confirmId};
    const image = typeof data.image === 'string' ? coverSource({attributes: {entity_picture: data.image}}, baseUrl) : null;
    return {
        kind: 'show',
        confirmId,
        heading: title || APP_NAME,
        title,
        body: message,
        tag,
        actions: actionsOf(data, baseUrl),
        link: resolveLink(data.url ?? data.clickAction, baseUrl),
        image,
        urgency: urgencyOf(data),
        sticky: data.sticky === true || data.sticky === 'true' || data.persistent === true,
        data,
    };
}

/** Event data sent back to Home Assistant (title, message and tag, like the apps do). */
function eventData(note) {
    const data = {};
    if (note.title)
        data.title = note.title;
    if (note.body)
        data.message = note.body;
    if (note.tag)
        data.tag = note.tag;
    return data;
}

/** Webhook body for a pressed button: event mobile_app_notification_action. */
export function actionEventBody(note, action) {
    const data = {...eventData(note), action: action.id};
    if (note.data?.action_data && typeof note.data.action_data === 'object')
        data.action_data = note.data.action_data;
    return {type: 'fire_event', data: {event_type: ACTION_EVENT, event_data: data}};
}

/** Webhook body for a notification the user dismissed: event mobile_app_notification_cleared. */
export function clearedEventBody(note) {
    return {type: 'fire_event', data: {event_type: CLEARED_EVENT, event_data: eventData(note)}};
}

/** Error of the channel command → register again (device deleted, or token of another user)? */
export function shouldRegisterAgain(error) {
    return REGISTER_AGAIN_CODES.includes(error?.code);
}
