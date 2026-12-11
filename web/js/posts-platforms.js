/*
 * Posts ▸ Reels: where each reel stands on Instagram, TikTok and rednote (localhost only, owner 2026-12-11: the Posts
 * page shows, per reel, whether it is posted, planned or not there yet on each of the three).
 *
 * Read from web/phone/reels/platforms.json (local-only like directives.json: web/phone/ is never deployed), written by
 * the video project's tools/reelbot/crosspost.py status and by queue_sync.py at every pass:
 *
 *   { version: 1, made: ISO, reels: { <SSD path of the reel>: { key, no_instagram?: true,
 *       ig: { status: posted | planned | none, at },
 *       tiktok: { status: todo | ready | scheduled | posted | failed | skip, at, url? },
 *       xhs: { … the same, rednote } } } }
 *
 * Three small chips per reel: on each Reviewed row (posts-review.js) and in the Queue's schedule table
 * (posts-queue.js, by the reel's key): "IG 20 Dec 12:00" (planned), "IG posted", "TikTok 16 Dec 20:00 ✓ scheduled",
 * "rednote posted"; grey when it is not there; a reel he wants on TikTok + rednote only shows "IG: not posted there".
 * A reel is found by its path, else by its file name (as the post queue matches reels). A missing or broken file
 * (the dev server answers a missing one with its HTML page) = no chips at all. Nothing here is sent anywhere.
 */
window.PostsPlatforms = (function () {
    'use strict';

    const SRC = '/phone/reels/platforms.json';
    const NAMES = { ig: 'IG', tiktok: 'TikTok', xhs: 'rednote' };
    let doc;                          // undefined: not read yet; null: no file
    let loadP = null;
    let byName = null;                // file name → entry (built once per load)
    let byKey = null;                 // key → entry

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = text;
        return e;
    }

    function valid(d) {
        return !!d && typeof d === 'object' && d.version === 1 && !!d.reels && typeof d.reels === 'object' &&
            !Array.isArray(d.reels);
    }

    const fileName = p => String(p || '').split('/').pop();

    function take(d) {
        doc = valid(d) ? d : null;
        byName = new Map();
        byKey = new Map();
        if (doc) {
            Object.entries(doc.reels).forEach(([path, e]) => {
                if (!e || typeof e !== 'object') return;
                if (!byName.has(fileName(path))) byName.set(fileName(path), e);
                if (e.key && !byKey.has(e.key)) byKey.set(e.key, e);
            });
        }
        return doc;
    }

    function load(force) {
        if (!loadP || force) {
            loadP = fetch(SRC, { cache: 'no-store' })
                .then(r => (r.ok ? r.text() : null))
                .then(t => { try { return t ? JSON.parse(t) : null; } catch (e) { return null; } })
                .catch(() => null)
                .then(d => {
                    const before = doc && doc.made;
                    take(d);
                    if ((doc && doc.made) !== before) {
                        try { document.dispatchEvent(new CustomEvent('reels:changed', { detail: 'platforms' })); } catch (e) { /* no DOM */ }
                    }
                    return doc;
                });
        }
        return loadP;
    }

    // the entry of a reel by its path, else its file name; null when there is none (or no file)
    function forPath(path) {
        if (!doc || !path) return null;
        const e = doc.reels[path];
        if (e && typeof e === 'object') return e;
        return byName.get(fileName(path)) || null;
    }
    function forKey(key) { return doc && key ? byKey.get(key) || null : null; }

    // '20 Dec 12:00' in UK time, or '' for no time
    function when(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d)) return '';
        try {
            const day = d.toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short' });
            const time = d.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false });
            return `${day} ${time}`;
        } catch (e) { return ''; }
    }

    // one chip's words: {platform, text, cls (on | plan | none | bad), title, url?}. Pure, for the tests.
    function chip(platform, x, noIg) {
        const name = NAMES[platform];
        const st = (x && x.status) || (platform === 'ig' ? 'none' : 'todo');
        const t = when(x && x.at);
        const out = { platform, url: x && typeof x.url === 'string' && /^https:\/\//.test(x.url) ? x.url : null };
        if (platform === 'ig' && noIg && st !== 'posted') {
            return Object.assign(out, { text: 'IG: not posted there', cls: 'none', title: 'You marked it TikTok + rednote only' });
        }
        if (st === 'posted') return Object.assign(out, { text: `${name} posted`, cls: 'on', title: t ? `Posted ${t} UK` : 'Posted' });
        if (st === 'planned') return Object.assign(out, { text: t ? `${name} ${t}` : `${name} planned`, cls: 'plan', title: 'Planned by the bot (UK time)' });
        if (st === 'scheduled') {
            return Object.assign(out, { text: t ? `${name} ${t} ✓ scheduled` : `${name} ✓ scheduled`, cls: 'plan',
                title: `Scheduled on ${name} (UK time)` });
        }
        if (st === 'ready') return Object.assign(out, { text: `${name} file ready`, cls: 'none', title: 'Staged for upload, not up yet' });
        if (st === 'failed') return Object.assign(out, { text: `${name} failed`, cls: 'bad', title: 'The upload did not go through' });
        if (st === 'skip') return Object.assign(out, { text: `${name} skipped`, cls: 'none', title: 'Left out on purpose' });
        return Object.assign(out, { text: name, cls: 'none', title: `Not on ${name} yet` });
    }

    function chipsOf(e) {
        if (!e) return [];
        return ['ig', 'tiktok', 'xhs'].map(p => chip(p, e[p], !!e.no_instagram));
    }

    // the three chips as one line, or null when the reel has no entry
    function chipsEl(e) {
        const list = chipsOf(e);
        if (!list.length) return null;
        const box = el('div', 'plat-chips');
        list.forEach(c => {
            const a = el(c.url ? 'a' : 'span', 'plat-chip plat-' + c.cls, c.text);
            a.title = c.title;
            if (c.url) { a.href = c.url; a.target = '_blank'; a.rel = 'noopener'; }
            box.appendChild(a);
        });
        return box;
    }

    return { load, valid, take, forPath, forKey, chip, chipsOf, chipsEl, when,
        made: () => (doc ? doc.made || '' : null) };
})();
