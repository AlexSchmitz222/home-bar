// SPDX-License-Identifier: GPL-2.0-or-later
// Secrets in the GNOME keyring (libsecret) instead of plain text in GSettings: the token and
// the webhook id of the device registration (it lets anyone fire events as this device).
import Secret from 'gi://Secret';

const SCHEMA = new Secret.Schema(
    'org.gnome.shell.extensions.home-bar',
    Secret.SchemaFlags.NONE,
    {account: Secret.SchemaAttributeType.STRING},
);
const ATTRS = {account: 'home-assistant'};
const WEBHOOK_ATTRS = {account: 'mobile-app-webhook'};

export function lookupToken() {
    return lookup(ATTRS);
}

function lookup(attrs) {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(SCHEMA, attrs, null, (_src, res) => {
            try {
                resolve(Secret.password_lookup_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function defaultCollection() {
    return new Promise((resolve, reject) => {
        Secret.Collection.for_alias(null, 'default', Secret.CollectionFlags.NONE, null, (_src, res) => {
            try {
                resolve(Secret.Collection.for_alias_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** Is the default keyring (usually “Login”) locked? Never asks for the password. */
export async function keyringLocked() {
    return (await defaultCollection())?.get_locked() ?? false;
}

/** Unlock the default keyring – shows the system's password prompt. */
export async function unlockKeyring() {
    const collection = await defaultCollection();
    if (!collection)
        return false;
    return new Promise((resolve, reject) => {
        collection.get_service().unlock([collection], null, (service, res) => {
            try {
                const [count] = service.unlock_finish(res);
                resolve(count > 0);
            } catch (e) {
                reject(e);
            }
        });
    });
}

export function storeToken(token) {
    return store(ATTRS, 'Home Assistant Token (Home Bar)', token);
}

function store(attrs, label, secret) {
    return new Promise((resolve, reject) => {
        Secret.password_store(SCHEMA, attrs, Secret.COLLECTION_DEFAULT,
            label, secret, null, (_src, res) => {
                try {
                    resolve(Secret.password_store_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}

export function clearToken() {
    return clear(ATTRS);
}

export const lookupWebhook = () => lookup(WEBHOOK_ATTRS);
export const storeWebhook = id => store(WEBHOOK_ATTRS, 'Home Assistant device webhook (Home Bar)', id);
export const clearWebhook = () => clear(WEBHOOK_ATTRS);

function clear(attrs) {
    return new Promise((resolve, reject) => {
        Secret.password_clear(SCHEMA, attrs, null, (_src, res) => {
            try {
                resolve(Secret.password_clear_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}
