// SPDX-License-Identifier: GPL-2.0-or-later
//
// Plattform-Adapter für Cover-Art: Bild per HTTP laden (Token nur, wenn
// core/cover.js es erlaubt), als Datei im Cache ablegen. Die Datei dient als
// Symbol im Menü und als mpris:artUrl – so müssen andere Programme den Token
// nicht kennen. Keine Shell-Importe.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const MAX_BYTES = 8 * 1024 * 1024;

/** getToken() liefert den aktuellen HA-Token. → {load, evict, close} für core/cover.js */
export function createCoverLoader(getToken) {
    const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'home-bar', 'covers']);
    const session = new Soup.Session({timeout: 20});
    const cancellable = new Gio.Cancellable();

    const fetch = msg => new Promise((resolve, reject) => {
        session.send_and_read_async(msg, GLib.PRIORITY_LOW, cancellable, (s, res) => {
            try {
                resolve(s.send_and_read_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });

    const write = (file, bytes) => new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable, (f, res) => {
                try {
                    resolve(f.replace_contents_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });

    // Reste einer früheren Sitzung (z. B. nach einem Absturz der Shell) wegräumen;
    // Laden wartet darauf, damit kein frisches Cover mitgelöscht wird.
    const cleaned = (async () => {
        const call = (obj, method, ...args) => new Promise((resolve, reject) => {
            obj[`${method}_async`](...args, GLib.PRIORITY_LOW, cancellable, (o, res) => {
                try {
                    resolve(o[`${method}_finish`](res));
                } catch (e) {
                    reject(e);
                }
            });
        });
        try {
            const folder = Gio.File.new_for_path(dir);
            const it = await call(folder, 'enumerate_children', 'standard::name', Gio.FileQueryInfoFlags.NONE);
            for (let batch = await call(it, 'next_files', 32); batch.length; batch = await call(it, 'next_files', 32)) {
                await Promise.all(batch.map(info => call(it.get_child(info), 'delete').catch(() => {})));
            }
            await call(it, 'close').catch(() => {});
        } catch {} // Ordner gibt es noch nicht, oder abgebrochen
    })();

    return {
        async load({url, auth}) {
            await cleaned;
            let msg = null;
            try {
                msg = Soup.Message.new('GET', url);
            } catch {}
            if (!msg)
                throw new Error(`Ungültige Bild-URL: ${url}`);
            if (auth)
                msg.request_headers.append('Authorization', `Bearer ${getToken()}`);
            const bytes = await fetch(msg);
            const type = msg.response_headers.get_content_type()?.[0] ?? '';
            if (msg.status_code !== 200 || !type.startsWith('image/') || bytes.get_size() > MAX_BYTES)
                throw new Error(`Cover nicht ladbar (${msg.status_code}, ${type})`);

            GLib.mkdir_with_parents(dir, 0o700);
            const ext = {'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif'}[type] ?? '';
            const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, url, -1) + ext;
            const file = Gio.File.new_for_path(GLib.build_filenamev([dir, name]));
            await write(file, bytes);
            return {file, uri: file.get_uri(), gicon: new Gio.FileIcon({file})};
        },

        evict({file}) {
            file.delete_async(GLib.PRIORITY_LOW, null, (f, res) => {
                try {
                    f.delete_finish(res);
                } catch {}
            });
        },

        close() {
            cancellable.cancel();
            session.abort();
        },
    };
}
