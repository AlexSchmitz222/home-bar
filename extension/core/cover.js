// SPDX-License-Identifier: GPL-2.0-or-later
//
// Cover art from entity_picture. Home Assistant usually returns a path through its
// own proxy (/api/media_player_proxy/…), Music Assistant sometimes a full URL to its
// image server. The token is only sent to the Home Assistant server itself, never to
// other hosts. Desktop-neutral; the caller plugs in the loading.

const origin = url => {
    const m = /^(https?:\/\/[^/?#]+)/i.exec(url ?? '');
    return m ? m[1].toLowerCase() : null;
};

/** State + server URL → {url, auth} or null (no image). */
export function coverSource(state, baseUrl) {
    const pic = state?.attributes?.entity_picture;
    if (!pic || typeof pic !== 'string')
        return null;
    if (/^https?:\/\//i.test(pic))
        return {url: pic, auth: origin(pic) === origin(baseUrl)};
    if (pic.startsWith('/') && origin(baseUrl))
        return {url: origin(baseUrl) + pic, auth: true};
    return null;
}

/** After an error, wait this long before loading the same image again. */
export const RETRY_MS = 60 * 1000;
const MAX_FAILED = 64;

/**
 * Small LRU cache for loaded covers.
 * load(source) → Promise<value>, evict(value) disposes of an evicted image,
 * onLoaded(url) reports that an image is now available (redraw the UI).
 * Pinned URLs (pin) are never evicted – a player still shows their file (menu,
 * mpris:artUrl), even when it is paused and gets no more updates.
 */
export class CoverCache {
    constructor({load, evict = () => {}, onLoaded = () => {}, size = 16, now = () => Date.now()}) {
        this._load = load;
        this._evict = evict;
        this._onLoaded = onLoaded;
        this._size = size;
        this._now = now;
        this._items = new Map();   // url → value (order = least recently used first)
        this._pending = new Set();
        this._failed = new Map();  // url → time of the error (retried after RETRY_MS)
        this._pinned = new Set();
        this._closed = false;
    }

    /** Loaded image or null; starts loading when needed. */
    get(source) {
        if (!source || this._closed)
            return null;
        const {url} = source;
        if (this._items.has(url)) {
            const value = this._items.get(url);
            this._items.delete(url);
            this._items.set(url, value);
            return value;
        }
        const failedAt = this._failed.get(url);
        if (failedAt !== undefined && this._now() - failedAt < RETRY_MS)
            return null;
        if (!this._pending.has(url))
            this._start(source);
        return null;
    }

    /** These URLs are in use and must not be evicted. */
    pin(urls) {
        this._pinned = new Set(urls);
        this._trim();
    }

    /** Forget errors (e.g. after reconnecting) – everything may be tried again. */
    forgetFailures() {
        this._failed.clear();
    }

    _trim() {
        // Oldest unpinned first; if everything is pinned, the cache may grow
        for (const [url, value] of this._items) {
            if (this._items.size <= this._size)
                break;
            if (this._pinned.has(url))
                continue;
            this._items.delete(url);
            this._evict(value);
        }
    }

    async _start(source) {
        const {url} = source;
        this._pending.add(url);
        try {
            const value = await this._load(source);
            if (this._closed) {
                this._evict(value);
                return;
            }
            this._failed.delete(url);
            this._items.set(url, value);
            this._trim();
            this._onLoaded(url);
        } catch {
            this._failed.delete(url);
            this._failed.set(url, this._now());
            if (this._failed.size > MAX_FAILED)
                this._failed.delete(this._failed.keys().next().value);
        } finally {
            this._pending.delete(url);
        }
    }

    /** Release everything (disable). */
    clear() {
        this._closed = true;
        for (const value of this._items.values())
            this._evict(value);
        this._items.clear();
        this._failed.clear();
    }
}
