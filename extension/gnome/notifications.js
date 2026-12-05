// SPDX-License-Identifier: GPL-2.0-or-later
//
// Notifications from Home Assistant (GNOME adapter). Registers this computer as a Mobile
// App device (once; the webhook id is kept in the keyring), opens the push channel on the
// WebSocket connection after every connect, confirms each message and shows it as a GNOME
// notification. Buttons and dismissing report back over the device's webhook, as the
// companion apps do. Rules and message format: core/notifications.js.
//
// The state is written to the setting notifications-status for the preferences:
// '' (off or not connected), 'ok', or an error text.
//
// Notifications outlive the extension object: the shell disables extensions while the
// screen is locked and Home Bar restarts on settings changes, and shown notifications must
// not vanish then. So the source, the tags and the images live at module level (`shared`);
// buttons report through whichever instance is active.
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import * as core from '../core/notifications.js';
import {describeError} from '../core/errors.js';
import {_, format} from '../core/i18n.js';
import {createCoverLoader} from './covers.js';
import {deviceFacts} from './device.js';
import {postJson} from './glib.js';
import {clearWebhook, lookupWebhook, storeWebhook} from './secret.js';

const URGENCY = {
    [core.URGENCY.LOW]: MessageTray.Urgency.LOW,
    [core.URGENCY.NORMAL]: MessageTray.Urgency.NORMAL,
    [core.URGENCY.HIGH]: MessageTray.Urgency.HIGH,
};

export const STATUS_OK = 'ok';

const shared = {
    active: null,           // the running HomeNotifications, if any
    source: null,           // MessageTray.Source "Home Bar"
    byTag: new Map(),       // tag → shown notification
    tagSeq: new Map(),      // tag → number of the newest message for it (orders slow images)
    seq: 0,
    images: null,           // cover loader for notification images (one per shell session)
    imageUsers: new Map(),  // image url → number of notifications showing it
};

/** Report an event to Home Assistant through the running instance (none: Home Bar is off). */
function fire(body) {
    if (shared.active)
        shared.active._fire(body);
    else
        console.log('Home Bar: notification event not reported – not connected');
}

function openUri(uri) {
    try {
        Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
    } catch (e) {
        console.warn(`Home Bar: cannot open ${uri}: ${e.message}`);
    }
}

export class HomeNotifications {
    /**
     * ha: HAConnection, settings: Gio.Settings, baseUrl: HA server, getToken(): token,
     * appVersion: version of Home Bar, logo: Gio.Icon of the notification source.
     */
    constructor({ha, settings, baseUrl, getToken, appVersion, logo}) {
        this._ha = ha;
        this._settings = settings;
        this._baseUrl = baseUrl;
        this._getToken = getToken;
        this._appVersion = appVersion;
        this._logo = logo;
        this._generation = 0;
        this._webhook = null;
        this._unsubscribe = null;
        this._closing = false;
        // Created once per shell session: it deletes leftovers when created, which must not
        // hit the images of notifications that survived a restart of the extension
        shared.images ??= createCoverLoader(() => shared.active?._getToken() ?? '', 'notification-images');
        shared.active = this;
        this._readyId = ha.on('ready', () => this.reconnect());
        this._disconnectedId = ha.on('disconnected', () => {
            this._unsubscribe = null;   // the channel ended with the connection
            this._webhook = null;
            if (this._settings.get_boolean('notifications'))
                this._setStatus('');
        });
        this._settingsIds = [
            settings.connect('changed::notifications', () => this.reconnect()),
            settings.connect('changed::notifications-device-name', () => this._updateRegistration()),
        ];
        if (ha.ready)
            this.reconnect();
    }

    _setStatus(status) {
        if (this._settings.get_string('notifications-status') !== status)
            this._settings.set_string('notifications-status', status);
    }

    /** (Re)open the push channel – after connecting and when the switch changes. */
    async reconnect() {
        const generation = ++this._generation;
        this._unsubscribe?.();
        this._unsubscribe = null;
        this._webhook = null;
        if (!this._settings.get_boolean('notifications')) {
            this._setStatus('');
            return;
        }
        if (!this._ha.ready) {
            this._setStatus('');
            return;
        }
        const current = () => generation === this._generation && !this._closing;
        try {
            let webhook = await lookupWebhook();
            let fresh = false;
            if (!webhook && current()) {
                webhook = await this._register();
                fresh = true;
            }
            if (!current())
                return;
            try {
                await this._subscribe(webhook, current);
            } catch (e) {
                // Deleted in Home Assistant (or registered by another user): register again, once
                if (fresh || !core.shouldRegisterAgain(e) || !current())
                    throw e;
                console.log(`Home Bar: device registration gone (${e.code}), registering again`);
                webhook = await this._register();
                if (current())
                    await this._subscribe(webhook, current);
            }
            if (!current())
                return;
            this._setStatus(STATUS_OK);
            await this._updateRegistration();
        } catch (e) {
            if (!current())
                return;
            console.warn(`Home Bar: notifications not available: ${e.message}`);
            this._setStatus(describeError(e));
        }
    }

    async _register() {
        const device = deviceFacts(this._settings, this._appVersion);
        const url = core.registrationUrl(this._baseUrl);
        const {status, json} = await postJson(url, core.registrationPayload(device), this._getToken());
        if (status === 401 || status === 403)
            throw new Error(_('Home Assistant did not accept the token for registering this computer'));
        if (status === 404)
            throw new Error(_('The Mobile App integration is not set up in Home Assistant (it is part of default_config)'));
        if (status < 200 || status >= 300 || typeof json?.webhook_id !== 'string') {
            throw new Error(format(
                _('Registering this computer failed (HTTP %d). Remove the device “%s” in Home Assistant (Settings → Devices) and switch notifications on again.'),
                status, device.deviceName));
        }
        await storeWebhook(json.webhook_id);
        this._settings.set_string('notifications-registered', core.registrationKey(device));
        console.log('Home Bar: registered as a Mobile App device for notifications');
        return json.webhook_id;
    }

    async _subscribe(webhook, current) {
        const unsubscribe = await this._ha.subscribe(
            {type: core.CHANNEL_COMMAND, webhook_id: webhook, support_confirm: true},
            msg => this._onPush(webhook, msg));
        if (!current()) {
            unsubscribe();
            return;
        }
        this._webhook = webhook;
        this._unsubscribe = unsubscribe;
    }

    /** Name, version or model changed since the registration: tell Home Assistant. */
    async _updateRegistration() {
        const webhook = this._webhook;
        if (!webhook)
            return;
        const device = deviceFacts(this._settings, this._appVersion);
        const key = core.registrationKey(device);
        if (this._settings.get_string('notifications-registered') === key)
            return;
        try {
            const {status} = await postJson(core.webhookUrl(this._baseUrl, webhook), core.updateRegistrationBody(device));
            if (status >= 200 && status < 300)
                this._settings.set_string('notifications-registered', key);
            else
                await this._webhookStatus(status);
        } catch (e) {
            console.warn(`Home Bar: updating the device registration failed: ${e.message}`);
        }
    }

    /** A webhook answered 410/404: the device was deleted in Home Assistant – register again. */
    async _webhookStatus(status) {
        if (!core.registrationGone(status) || this._closing)
            return;
        console.log('Home Bar: device webhook gone, registering again');
        await clearWebhook().catch(() => {});
        this.reconnect();
    }

    _fire(body) {
        const url = core.webhookUrl(this._baseUrl, this._webhook);
        if (!url)
            return;
        postJson(url, body)
            .then(({status}) => this._webhookStatus(status))
            .catch(e => console.warn(`Home Bar: reporting a notification event failed: ${e.message}`));
    }

    _onPush(webhook, msg) {
        const note = core.parsePush(msg, this._baseUrl);
        // Confirm at once: without it Home Assistant drops the channel after 10 s
        if (note.confirmId) {
            this._ha.request({type: core.CONFIRM_COMMAND, webhook_id: webhook, confirm_id: note.confirmId})
                .catch(e => {
                    // Home Assistant drops an unconfirmed channel – open it again
                    console.warn(`Home Bar: confirming a notification failed: ${e.message}`);
                    if (!this._closing && this._webhook === webhook)
                        this.reconnect();
                });
        }
        const seq = ++shared.seq;
        if (note.tag)
            shared.tagSeq.set(note.tag, seq);
        if (note.kind === 'clear')
            shared.byTag.get(note.tag)?.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
        else if (note.kind === 'show')
            this._show(note, seq).catch(e => console.warn(`Home Bar: showing a notification failed: ${e.message}`));
    }

    _getSource() {
        if (!shared.source) {
            const source = new MessageTray.Source({title: 'Home Bar', icon: this._logo});
            source.connect('destroy', () => {
                if (shared.source === source)
                    shared.source = null;
            });
            Main.messageTray.add(source);
            shared.source = source;
        }
        return shared.source;
    }

    /** Images are files named after their URL: delete one only when no notification shows it. */
    async _loadImage(source) {
        shared.imageUsers.set(source.url, (shared.imageUsers.get(source.url) ?? 0) + 1);
        try {
            return await shared.images.load(source);
        } catch (e) {
            this._releaseImage(source.url, null);
            console.warn(`Home Bar: notification image not loadable: ${e.message}`);
            return null;
        }
    }

    _releaseImage(url, image) {
        const users = (shared.imageUsers.get(url) ?? 1) - 1;
        if (users > 0) {
            shared.imageUsers.set(url, users);
            return;
        }
        shared.imageUsers.delete(url);
        if (image)
            shared.images.evict(image);
    }

    async _show(note, seq) {
        const image = note.image ? await this._loadImage(note.image) : null;
        // Closed meanwhile, or a newer message (or a clear) for the same tag came in
        if (this._closing || (note.tag && shared.tagSeq.get(note.tag) !== seq)) {
            if (image)
                this._releaseImage(note.image.url, image);
            return;
        }

        // Replace first: removing the last notification closes the source, so get the
        // source only afterwards
        if (note.tag)
            shared.byTag.get(note.tag)?.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        const source = this._getSource();
        const notification = new MessageTray.Notification({
            source,
            title: note.heading,
            body: note.body,
            gicon: image?.gicon ?? null,
            urgency: URGENCY[note.urgency],
            resident: note.sticky,
        });
        const state = {handled: false};   // a button or a click, not dismissed
        for (const action of note.actions) {
            notification.addAction(action.title, () => {
                state.handled = true;
                if (action.uri)
                    openUri(action.uri);
                else
                    fire(core.actionEventBody(note, action));
            });
        }
        notification.connect('activated', () => {
            state.handled = true;
            if (note.link)
                openUri(note.link);
        });
        notification.connect('destroy', (_n, reason) => {
            if (note.tag && shared.byTag.get(note.tag) === notification)
                shared.byTag.delete(note.tag);
            if (image)
                this._releaseImage(note.image.url, image);
            // Dismissed by the user (not replaced or cleared by Home Bar)
            if (reason === MessageTray.NotificationDestroyedReason.DISMISSED && !state.handled)
                fire(core.clearedEventBody(note));
        });

        if (note.tag)
            shared.byTag.set(note.tag, notification);
        source.addNotification(notification);
    }

    /** Stops receiving; shown notifications stay (see the header). */
    destroy() {
        this._closing = true;
        this._generation++;
        this._ha.off(this._readyId);
        this._ha.off(this._disconnectedId);
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];
        this._unsubscribe?.();
        this._unsubscribe = null;
        this._webhook = null;
        this._setStatus('');
        if (shared.active === this)
            shared.active = null;
    }
}
