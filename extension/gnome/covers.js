// SPDX-License-Identifier: GPL-2.0-or-later
//
// Platform adapter for cover art: load the image over HTTP (with the token only
// when core/cover.js allows it) and store it as a file in the cache. The file is
// used as the menu icon and as mpris:artUrl – so other programs never need the
// token. No shell imports.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const MAX_BYTES = 8 * 1024 * 1024;

/**
 * getToken() returns the current HA token; subfolder: own cache folder per user (its
 * leftovers are deleted at the start). → {load, evict, close} for core/cover.js
 */
export function createCoverLoader(getToken, subfolder = 'covers') {
    const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'home-bar', subfolder]);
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

    // Clean up leftovers of an earlier session (e.g. after a shell crash); loading
    // waits for it, so no fresh cover gets deleted along with them.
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
            // Batches one after the other on purpose: low priority, no rush
            /* eslint-disable no-await-in-loop */
            for (let batch = await call(it, 'next_files', 32); batch.length; batch = await call(it, 'next_files', 32)) {
                await Promise.all(batch.map(info => call(it.get_child(info), 'delete').catch(() => {})));
            }
            /* eslint-enable no-await-in-loop */
            await call(it, 'close').catch(() => {});
        } catch {
            // folder does not exist yet, or cancelled
        }
    })();

    return {
        async load({url, auth}) {
            await cleaned;
            let msg = null;
            try {
                msg = Soup.Message.new('GET', url);
            } catch {
                // invalid URL, handled below
            }
            if (!msg)
                throw new Error(`Invalid image URL: ${url}`);
            if (auth)
                msg.request_headers.append('Authorization', `Bearer ${getToken()}`);
            const bytes = await fetch(msg);
            const type = msg.response_headers.get_content_type()?.[0] ?? '';
            if (msg.status_code !== 200 || !type.startsWith('image/') || bytes.get_size() > MAX_BYTES)
                throw new Error(`Cover not loadable (${msg.status_code}, ${type})`);
            // SVG is parsed by a much larger library: only from the Home Assistant server itself
            if (type === 'image/svg+xml' && !auth)
                throw new Error('SVG images are only loaded from the Home Assistant server');

            GLib.mkdir_with_parents(dir, 0o700);
            const ext = {'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg'}[type] ?? '';
            const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, url, -1) + ext;
            const file = Gio.File.new_for_path(GLib.build_filenamev([dir, name]));
            await write(file, bytes);
            return {file, uri: file.get_uri(), gicon: new Gio.FileIcon({file})};
        },

        evict({file}) {
            file.delete_async(GLib.PRIORITY_LOW, null, (f, res) => {
                try {
                    f.delete_finish(res);
                } catch {
                    // already gone
                }
            });
        },

        close() {
            cancellable.cancel();
            session.abort();
        },
    };
}
