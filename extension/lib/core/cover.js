// SPDX-License-Identifier: GPL-2.0-or-later
//
// Cover-Art aus entity_picture. Home Assistant liefert meist einen Pfad über den
// eigenen Proxy (/api/media_player_proxy/…), Music Assistant manchmal eine volle URL
// zu seinem Bildserver. Der Token geht nur an den Home-Assistant-Server selbst,
// nie an fremde Hosts. Desktop-neutral; das Laden steckt der Aufrufer ein.

const origin = url => {
    const m = /^(https?:\/\/[^/?#]+)/i.exec(url ?? '');
    return m ? m[1].toLowerCase() : null;
};

/** State + Server-URL → {url, auth} oder null (kein Bild). */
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

/**
 * Kleiner LRU-Zwischenspeicher für geladene Cover.
 * load(source) → Promise<value>, evict(value) räumt ein verdrängtes Bild weg,
 * onLoaded(url) meldet, dass ein Bild jetzt da ist (Oberfläche neu zeichnen).
 */
export class CoverCache {
    constructor({load, evict = () => {}, onLoaded = () => {}, size = 16}) {
        this._load = load;
        this._evict = evict;
        this._onLoaded = onLoaded;
        this._size = size;
        this._items = new Map();   // url → value (Reihenfolge = zuletzt benutzt)
        this._pending = new Set();
        this._failed = new Set();  // nicht in Schleife neu versuchen
        this._closed = false;
    }

    /** Geladenes Bild oder null; startet das Laden bei Bedarf. */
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
        if (!this._pending.has(url) && !this._failed.has(url))
            this._start(source);
        return null;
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
            this._items.set(url, value);
            while (this._items.size > this._size) {
                const [oldUrl, oldValue] = this._items.entries().next().value;
                this._items.delete(oldUrl);
                this._evict(oldValue);
            }
            this._onLoaded(url);
        } catch {
            this._failed.add(url);
        } finally {
            this._pending.delete(url);
        }
    }

    /** Alles freigeben (disable). */
    clear() {
        this._closed = true;
        for (const value of this._items.values())
            this._evict(value);
        this._items.clear();
    }
}
