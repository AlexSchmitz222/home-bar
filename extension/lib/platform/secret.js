// SPDX-License-Identifier: GPL-2.0-or-later
// Token-Ablage im GNOME-Schlüsselbund (libsecret) statt im Klartext in GSettings.
import Secret from 'gi://Secret';

const SCHEMA = new Secret.Schema(
    'org.gnome.shell.extensions.home-bar',
    Secret.SchemaFlags.NONE,
    {account: Secret.SchemaAttributeType.STRING}
);
const ATTRS = {account: 'home-assistant'};

export function lookupToken() {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(SCHEMA, ATTRS, null, (_src, res) => {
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

/** Ist der Standard-Schlüsselbund (meist „Anmeldung“) gesperrt? Fragt nie nach dem Passwort. */
export async function keyringLocked() {
    return (await defaultCollection())?.get_locked() ?? false;
}

/** Standard-Schlüsselbund entsperren – zeigt die Passwortabfrage des Systems. */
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
    return new Promise((resolve, reject) => {
        Secret.password_store(SCHEMA, ATTRS, Secret.COLLECTION_DEFAULT,
            'Home Assistant Token (Home Bar)', token, null, (_src, res) => {
                try {
                    resolve(Secret.password_store_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}

export function clearToken() {
    return new Promise((resolve, reject) => {
        Secret.password_clear(SCHEMA, ATTRS, null, (_src, res) => {
            try {
                resolve(Secret.password_clear_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}
