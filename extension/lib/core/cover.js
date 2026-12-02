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

/** Nach einem Fehler so lange warten, bevor dasselbe Bild erneut geladen wird. */
export const RETRY_MS = 60 * 1000;
const MAX_FAILED = 64;

/**
 * Kleiner LRU-Zwischenspeicher für geladene Cover.
 * load(source) → Promise<value>, evict(value) räumt ein verdrängtes Bild weg,
 * onLoaded(url) meldet, dass ein Bild jetzt da ist (Oberfläche neu zeichnen).
 * Angeheftete URLs (pin) werden nie verdrängt – deren Datei zeigt noch ein Player
 * an (Menü, mpris:artUrl), auch wenn er pausiert und keine Updates mehr bekommt.
 */
export class CoverCache {
    constructor({load, evict = () => {}, onLoaded = () => {}, size = 16, now = () => Date.now()}) {
        this._load = load;
        this._evict = evict;
        this._onLoaded = onLoaded;
        this._size = size;
        this._now = now;
        this._items = new Map();   // url → value (Reihenfolge = zuletzt benutzt)
        this._pending = new Set();
        this._failed = new Map();  // url → Zeitpunkt des Fehlers (erneuter Versuch nach RETRY_MS)
        this._pinned = new Set();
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
        const failedAt = this._failed.get(url);
        if (failedAt !== undefined && this._now() - failedAt < RETRY_MS)
            return null;
        if (!this._pending.has(url))
            this._start(source);
        return null;
    }

    /** Diese URLs sind gerade in Gebrauch und dürfen nicht verdrängt werden. */
    pin(urls) {
        this._pinned = new Set(urls);
        this._trim();
    }

    /** Fehler vergessen (z. B. nach einer Neuverbindung) – alles darf es erneut versuchen. */
    forgetFailures() {
        this._failed.clear();
    }

    _trim() {
        // Älteste nicht angeheftete zuerst; sind alle angeheftet, darf es mehr werden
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

    /** Alles freigeben (disable). */
    clear() {
        this._closed = true;
        for (const value of this._items.values())
            this._evict(value);
        this._items.clear();
        this._failed.clear();
    }
}
