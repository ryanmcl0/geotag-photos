/*
 * Videos on the site (localhost only): every clip of the footage index next to the photos it belongs to, per trip
 * in the galleries (one collapsed "Videos" section, plus a "videos" strip under each day) and per building on the
 * Urbex pages; played in the page, and added to post drafts like photos.
 *
 * Everything comes from the small local helper tools/footage_local.py (127.0.0.1:8792, started by serve.sh), which
 * reads the video project's footage index and streams the files off the drive. No helper (the live site, a phone on
 * the LAN, or the SSD not connected) = nothing renders, and a post's video items show "Local only".
 *
 * Drone flights show as their clean parts (clip.clean, timestamps from tools/clean_parts.py): one card per part, that
 * plays, skims and posts only those seconds of the untouched original. "Full flights" shows the whole files instead.
 *
 * A video in a post draft is {trip: <gallery slug>, id: "video:<clip id>", ar, dur, t0?, t1?, parts?, speed?}: t0/t1
 * are the part that goes out (Instagram takes 3 to 60 s in a carousel), or span the pieces in `parts`
 * ([[start, end], ...]) that ./post.py pull joins into one video; speed (over 1) is how many times faster it plays;
 * pull cuts it from the original to the post's shape (at the ✂ framing, else centred). A clean part's id is
 * "video:<clip id>~<its start in tenths of a second>", so two parts of one flight can sit in the same post.
 */
window.FootageSite = (function () {
    'use strict';

    const HOST = location.hostname;
    const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(HOST) || HOST.endsWith('.local') ||
        /^10\./.test(HOST) || /^192\.168\./.test(HOST) || /^172\.(1[6-9]|2\d|3[01])\./.test(HOST);
    // the helper only listens on this Mac, so only a page opened on this Mac can reach it
    const ON_MAC = ['localhost', '127.0.0.1', '[::1]'].includes(HOST);
    const PORT = (() => {
        try { return parseInt(localStorage.getItem('footage_helper_port'), 10) || 8792; } catch (e) { return 8792; }
    })();
    const API = `http://127.0.0.1:${PORT}/footage`;
    const PREFIX = 'video:';
    const PART_MARK = '~';
    const CAROUSEL_MAX = 60;           // seconds: Instagram's limit for a video inside a carousel
    const SPEED_MAX = 8;               // functions/api/posts.ts validPart and tools/post_video.py hold the same limit
    const SPEEDS = [1, 1.5, 2, 3, 4];  // the presets beside the slider
    // the kinds of footage, in the order the toggles show them (the index's device buckets: camera = the Sony
    // bodies, action = DJI Osmo and GoPro)
    const DEVICES = [['phone', 'Phone', '📱'], ['action', 'Action (DJI · GoPro)', '🎥'], ['camera', 'Sony camera', '📷'],
        ['drone', 'Drone', '🛸'], ['360', '360', '🌐'], ['other', 'Other', '🎞']];
    const DEV = Object.fromEntries(DEVICES.map(([k, label, icon]) => [k, { label, icon }]));

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = text;
        return e;
    }

    const isVideoRef = ref => !!(ref && typeof ref.id === 'string' && ref.id.startsWith(PREFIX));
    const clipIdOf = ref => (isVideoRef(ref) ? ref.id.slice(PREFIX.length).split(PART_MARK)[0] : null);
    /** The clean part a post item was added as (its start in tenths of a second), else null. */
    const partMarkOf = ref => {
        const m = isVideoRef(ref) ? ref.id.split(PART_MARK)[1] : undefined;
        return m === undefined ? null : Number(m);
    };
    /** A clip's poster; with a part ({t0, t1}) a frame from inside it. */
    const posterUrl = (cid, part) => `${API}/poster/${encodeURIComponent(cid)}` +
        (part && part.t1 > part.t0 ? `?a=${part.t0.toFixed(2)}&b=${part.t1.toFixed(2)}` : '');
    /** The poster of a post's video item. */
    const refPosterUrl = ref => posterUrl(clipIdOf(ref), partMarkOf(ref) !== null ? ref : null);
    const thumbUrl = (cid, n) => `${API}/thumb/${encodeURIComponent(cid)}/${n}`;
    const playUrl = (cid, original) => `${API}/${original ? 'source' : 'play'}/${encodeURIComponent(cid)}`;
    const liveUrl = (cid, t) => `${API}/live/${encodeURIComponent(cid)}?t=${Math.max(0, t || 0).toFixed(2)}`;

    function fmtDur(s) {
        s = Math.max(0, Math.round(s || 0));
        const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
        return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
    }
    const fmtTime = s => {
        const tenths = Math.round(Math.max(0, s || 0) * 10);     // whole tenths: 29.7 never reads 29.6
        return fmtDur(Math.floor(tenths / 10)) + '.' + String(tenths % 10);
    };
    function fmtDay(iso) {
        if (!iso) return '';
        try {
            return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
        } catch (e) { return iso; }
    }
    // a card is a clip, or one clean part of a drone flight: the clip with `part` on it ({t0, t1, move, score, top})
    const lenOf = c => (c.part ? c.part.t1 - c.part.t0 : c.dur || 0);
    const cardKey = c => (c.part ? c.id + PART_MARK + Math.round(c.part.t0 * 10) : c.id);
    const hours = list => list.reduce((a, c) => a + lenOf(c), 0) / 3600;
    const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const nameCount = list => {
        const parts = list.filter(c => c.part).length;
        return [list.length > parts || !parts ? some(list.length - parts, 'clip') : '',
            parts ? some(parts, 'clean part') : ''].filter(Boolean).join(' + ');
    };
    const countText = list => nameCount(list) +
        (list.length ? ` · ${hours(list) >= 1 ? hours(list).toFixed(1) + ' h' : Math.round(hours(list) * 60) + ' min'}` : '');

    // ── the helper ──
    const cache = new Map();
    function get(path) {
        if (!ON_MAC) return Promise.resolve(null);
        if (!cache.has(path)) {
            cache.set(path, fetch(API + path, { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null))
                .catch(() => null));
        }
        return cache.get(path);
    }
    const status = () => get('/status');
    const forTrip = slug => get(`/trip/${encodeURIComponent(slug)}`).then(d => (d && d.clips) || []);
    const forPage = key => get(`/page/${key.split('/').map(encodeURIComponent).join('/')}`)
        .then(d => (d && d.clips) || []);

    /** Pieces of a clip in order, [[start, end], ...] rounded to 1/100 s, empty ones dropped. */
    function normParts(ps) {
        return (ps || []).map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100])
            .filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
    }
    /** A post item's pieces: its `parts`, else its one part t0..t1, else none (the whole clip). */
    function partsOfRef(ref) {
        if (Array.isArray(ref.parts) && ref.parts.length) return normParts(ref.parts);
        if (typeof ref.t0 === 'number' && typeof ref.t1 === 'number' && ref.t1 > ref.t0) return [[ref.t0, ref.t1]];
        return [];
    }
    /** A usable speed: 1 to SPEED_MAX, in hundredths. */
    const normSpeed = v => (typeof v === 'number' && isFinite(v)
        ? Math.round(Math.max(1, Math.min(SPEED_MAX, v)) * 100) / 100 : 1);
    const speedText = v => `${String(Math.round(v * 100) / 100)}×`;
    /** The post-draft item for a card, trimmed to the chosen pieces when given ([[start, end], ...] or {t0, t1}; none
     *  given: a clean part goes out as it is, a clip whole): t0/t1 span them, and `parts` lists them when there are
     *  several (./post.py pull joins them). speed: how many times faster it plays. */
    function refFor(clip, slug, trim, speed) {
        const ref = { trip: slug || (clip.trips || [])[0] || 'video', id: PREFIX + cardKey(clip) };
        if (!trim && clip.part) trim = clip.part;
        if (typeof clip.ar === 'number') ref.ar = clip.ar;
        if (clip.dur) ref.dur = Math.round(clip.dur * 100) / 100;
        const ps = normParts(Array.isArray(trim) ? trim
            : trim && typeof trim.t0 === 'number' && typeof trim.t1 === 'number' ? [[trim.t0, trim.t1]] : null);
        if (ps.length) {
            ref.t0 = ps[0][0];
            ref.t1 = ps[ps.length - 1][1];
            if (ps.length > 1) ref.parts = ps;
        }
        if (normSpeed(speed) > 1) ref.speed = normSpeed(speed);
        return ref;
    }
    const postsOn = () => !!(window.Posts && Posts.enabled && Posts.add);

    // ── grouping: the gallery's days (Day N folders), else place folders, else dates ──
    function groupClips(clips) {
        const TD = window.TripDays;
        const split = TD ? TD.group(clips, c => c.day || '') : { days: [], rest: clips };
        const groups = split.days.map(g => ({
            key: 'day' + g.n, n: g.n, label: g.info.label,
            sub: [fmtDay(g.date), g.info.regions.join(', ')].filter(Boolean).join(' · '),
            date: g.date, clips: g.photos.slice()
        }));
        const byDate = new Map();
        groups.forEach(g => { if (g.date && !byDate.has(g.date)) byDate.set(g.date, g); });
        const other = new Map();
        const put = (key, label, sub, c) => {
            if (!other.has(key)) other.set(key, { key, label, sub, clips: [] });
            other.get(key).clips.push(c);
        };
        split.rest.forEach(c => {
            if (c.folder) put('f:' + c.folder, c.folder, fmtDay(c.date), c);
            else if (c.date && byDate.has(c.date)) byDate.get(c.date).clips.push(c);
            else if (c.date) put('d:' + c.date, fmtDay(c.date), '', c);
            else put('other', 'Undated', 'no folder, and the camera clock is off', c);
        });
        const first = g => g.clips.reduce((m, c) => (c.time && c.time < m ? c.time : m), '~');
        const byTime = (a, b) => (a.time || '~').localeCompare(b.time || '~');
        groups.forEach(g => g.clips.sort(byTime));
        const rest = [...other.values()].sort((a, b) =>
            (a.key === 'other') - (b.key === 'other') || first(a).localeCompare(first(b)));
        return groups.concat(rest);
    }

    /** The photo groups' share of the clips, for the per-day strips: a clip in a Day N folder goes with that day's
     *  photos, any other with the group holding photos of its date. Unmatched clips stay in the master section only. */
    function assign(clips, groups) {
        const out = new Map(groups.map(g => [g, []]));
        const byDay = new Map(), byDate = new Map();
        groups.forEach(g => {
            if (g.dayN != null) byDay.set(g.dayN, g);
            (g.photos || []).forEach(p => { if (p.date && !byDate.has(p.date)) byDate.set(p.date, g); });
        });
        clips.forEach(c => {
            const d = c.day && window.TripDays ? TripDays.parse(c.day) : null;
            const g = (d && byDay.get(d.n)) || (!d && c.date ? byDate.get(c.date) : null);
            if (g) out.get(g).push(c);
        });
        return out;
    }

    // ── cards ──
    function card(clip, slug, list, idx, opts) {
        const ref = refFor(clip, slug);
        const c = el('div', 'photo-cell footage-card');
        c.dataset.trip = ref.trip;
        c.dataset.id = ref.id;
        if ((clip.ar || 1.7) < 1) c.classList.add('portrait');
        const img = el('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = '';
        img.src = posterUrl(clip.id, clip.part);
        img.addEventListener('error', () => { c.classList.add('no-poster'); img.remove(); }, { once: true });
        c.appendChild(img);
        const dev = DEV[clip.device] || DEV.other;
        const tag = el('span', 'footage-dev', dev.icon);
        tag.title = dev.label + (clip.model ? ` · ${clip.model}` : '');
        c.appendChild(tag);
        const long = clip.part && lenOf(clip) > CAROUSEL_MAX;
        c.appendChild(el('span', 'footage-dur' + (long ? ' long' : ''), fmtDur(lenOf(clip))));
        if (clip.part && clip.part.move) c.appendChild(el('span', 'footage-move', moveText(clip.part)));
        if (clip.play === 'live') {
            const n = el('span', 'footage-note', 'converts');
            n.title = 'This file does not play in a browser as it is: it is converted live while you watch';
            c.appendChild(n);
        }
        c.title = [clip.part ? partText(clip) : null, long ? `Over ${CAROUSEL_MAX} s: trim it or speed it up in the player` : null,
            clip.device === 'drone' && !clip.clean ? 'Not analysed yet: the whole flight' : null,
            clip.name, clip.sub, clip.time ? clip.time.replace('T', ' ') : null,
            clip.private ? `private: ${clip.why || ''}` : null].filter(Boolean).join('\n');
        if (postsOn()) {
            const add = el('button', 'footage-add', '+');
            add.type = 'button';
            add.title = 'Add to the current post (open it to choose the part)';
            add.addEventListener('click', e => {
                e.stopPropagation();
                Posts.add([ref]);
            });
            c.appendChild(add);
        }
        if (clip.part) hoverPart(c, clip);
        // hover: run through the index's frames
        else if (clip.thumbs > 1) {
            let shown = -1;
            c.addEventListener('mousemove', e => {
                const im = c.querySelector('img');
                if (!im) return;
                const r = c.getBoundingClientRect();
                const n = Math.max(0, Math.min(clip.thumbs - 1, Math.floor((e.clientX - r.left) / r.width * clip.thumbs)));
                if (n !== shown) { shown = n; im.src = thumbUrl(clip.id, n); }
            });
            c.addEventListener('mouseleave', () => {
                const im = c.querySelector('img');
                if (im) im.src = posterUrl(clip.id);
                shown = -1;
            });
        }
        c.addEventListener('click', () => openPlayer(list, idx, Object.assign({ slug }, opts)));
        return c;
    }

    const moveText = part => (part.move || '').replace(/-/g, ' ');
    /** "Clean part 0:06.2 to 0:29.1 of a 0:32 flight · push in · smooth up to 2.3×". */
    function partText(c) {
        const p = c.part;
        return [`Clean part ${fmtTime(p.t0)} to ${fmtTime(p.t1)} of a ${fmtDur(c.dur)} flight`, moveText(p) || null,
            p.note || null, p.top ? `smooth up to ${speedText(p.top)}` : null].filter(Boolean).join(' · ');
    }
    /** Hover over a clean part: the pointer's place on the card is the place in the part. The picture is the video
     *  itself (the index only has a few frames per flight), loaded once the pointer rests on the card. */
    function hoverPart(c, clip) {
        if (clip.play === 'live') return;
        let v = null, timer = 0, want = clip.part.t0, busy = false;
        const line = el('i', 'footage-scrub');
        c.appendChild(line);
        const seek = () => {
            if (!v || busy || want === null || v.readyState < 1) return;
            busy = true;
            v.currentTime = want;
            want = null;
        };
        c.addEventListener('mouseenter', () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                v = el('video', 'footage-hover');
                v.muted = true;
                v.playsInline = true;
                v.preload = 'auto';
                v.addEventListener('loadedmetadata', seek);
                v.addEventListener('seeked', () => { busy = false; if (v) v.classList.add('on'); seek(); });
                v.src = playUrl(clip.id);
                c.insertBefore(v, line);
            }, 120);
        });
        c.addEventListener('mousemove', e => {
            const r = c.getBoundingClientRect();
            const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
            line.style.width = `${f * 100}%`;
            want = clip.part.t0 + f * lenOf(clip);
            seek();
        });
        c.addEventListener('mouseleave', () => {
            clearTimeout(timer);
            busy = false;
            if (!v) return;
            const old = v;
            v = null;
            old.removeAttribute('src');
            old.load();                   // lets go of the file
            old.remove();
        });
    }

    function grid(clips, slug, opts) {
        const g = el('div', 'footage-grid');
        clips.forEach((c, i) => g.appendChild(card(c, slug, clips, i, opts)));
        if (window.Posts && Posts.onGridRender) Posts.onGridRender(g, clips.map(c => refFor(c, slug)));
        return g;
    }

    // ── which kinds of footage show: one toggle each, remembered in this browser, the same on every page ──
    const KINDS_KEY = 'footage_kinds_off';
    const kindsOff = new Set((() => {
        try { return JSON.parse(localStorage.getItem(KINDS_KEY)) || []; } catch (e) { return []; }
    })());
    const kindListeners = new Set();
    const kindOn = c => !kindsOff.has(c.device in DEV ? c.device : 'other');

    // ── drone flights: their clean parts, or the full files; the parts in filming order or the smoothest first ──
    const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
    const DRONE_KEY = 'footage_drone_shows', ORDER_KEY = 'footage_clean_order';
    let fullFlights = lsGet(DRONE_KEY) === 'full';
    let smoothest = lsGet(ORDER_KEY) === 'smooth';
    const analysed = c => Array.isArray(c.clean);
    /** The cards for some clips: the kinds switched on, each drone flight as its clean parts (none = no card; not
     *  analysed yet = the whole flight). */
    const shownOf = clips => clips.filter(kindOn).flatMap(c =>
        (fullFlights || !analysed(c) ? [c] : c.clean.map(part => Object.assign({}, c, { part }))));
    /** One day's cards in the chosen order: the smoothest parts first, everything else after them as filmed. */
    const inOrder = list => (!smoothest || fullFlights ? list
        : list.filter(c => c.part).sort((a, b) => (b.part.score || 0) - (a.part.score || 0))
            .concat(list.filter(c => !c.part)));
    function setKindsOff(next) {
        kindsOff.clear();
        next.forEach(k => kindsOff.add(k));
        try { localStorage.setItem(KINDS_KEY, JSON.stringify([...kindsOff])); } catch (e) { /* private mode */ }
        repaint();
    }
    const repaint = () => kindListeners.forEach(fn => fn());
    /** What drone footage shows, on every page: "Clean parts | Full flights", and the parts' order. */
    function droneBar(clips) {
        const bar = el('div', 'reel-chips footage-drone');
        const drone = clips.filter(c => c.device === 'drone');
        const flights = drone.filter(analysed);
        if (!flights.length) return bar;
        const parts = flights.reduce((n, c) => n + c.clean.length, 0);
        const none = flights.filter(c => !c.clean.length).length;
        const chip = (text, on, title, fn) => {
            const b = el('button', 'reel-chip' + (on ? ' active' : ''), text);
            b.type = 'button';
            b.title = title;
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            b.addEventListener('click', fn);
            return b;
        };
        const paint = () => {
            bar.replaceChildren();
            bar.hidden = kindsOff.has('drone');
            const show = full => () => { fullFlights = full; lsSet(DRONE_KEY, full ? 'full' : 'clean'); repaint(); };
            const order = on => () => { smoothest = on; lsSet(ORDER_KEY, on ? 'smooth' : 'filmed'); repaint(); };
            bar.append(el('span', 'footage-drone-label', '🛸'),
                chip(`Clean parts (${parts})`, !fullFlights,
                    'Only the smooth stretches of each flight: no corrections, take-offs or landings', show(false)),
                chip(`Full flights (${drone.length})`, fullFlights, 'Every drone file from start to end', show(true)));
            if (fullFlights) return;
            bar.append(el('span', 'footage-drone-gap'),
                chip('Filming order', !smoothest, 'The parts as they were filmed', order(false)),
                chip('Smoothest first', smoothest, 'Within each day, the smoothest parts first', order(true)));
            if (none) {
                bar.appendChild(el('span', 'footage-drone-note',
                    `${some(none, 'flight')} without a clean part: under Full flights`));
            }
        };
        paint();
        onKinds(bar, paint);
        return bar;
    }

    /** A listener for the toggles that stops when its element leaves the page. */
    function onKinds(elem, fn) {
        const wrapped = () => { if (!elem.isConnected) kindListeners.delete(wrapped); else fn(); };
        kindListeners.add(wrapped);
    }

    /** The toggles: one per kind of footage on this page (Phone, Action, Sony, Drone, 360), each on or off. */
    function toggles(clips) {
        const counts = {};
        clips.forEach(c => { const k = c.device in DEV ? c.device : 'other'; counts[k] = (counts[k] || 0) + 1; });
        const kinds = DEVICES.map(d => d[0]).filter(k => counts[k]);
        const bar = el('div', 'reel-chips footage-toggles');
        if (kinds.length < 2) return bar;
        const paint = () => {
            bar.replaceChildren();
            const allOn = kinds.every(k => !kindsOff.has(k));
            const all = el('button', 'reel-chip' + (allOn ? ' active' : ''), 'All');
            all.type = 'button';
            all.title = 'Show every kind of footage';
            all.addEventListener('click', () => setKindsOff([...kindsOff].filter(k => !kinds.includes(k))));
            bar.appendChild(all);
            kinds.forEach(k => {
                const on = !kindsOff.has(k);
                const b = el('button', 'reel-chip footage-toggle' + (on ? ' on' : ''));
                b.type = 'button';
                b.setAttribute('aria-pressed', on ? 'true' : 'false');
                b.title = (on ? 'Showing ' : 'Hiding ') + DEV[k].label + ': click to ' + (on ? 'hide' : 'show') +
                    ' it (alt-click: only this)';
                b.append(el('span', 'footage-box', on ? '✓' : ''), document.createTextNode(
                    ` ${DEV[k].icon} ${DEV[k].label} (${counts[k]})`));
                b.addEventListener('click', e => {
                    if (e.altKey) { setKindsOff(DEVICES.map(d => d[0]).filter(x => x !== k)); return; }
                    const next = new Set(kindsOff);
                    if (next.has(k)) next.delete(k); else next.add(k);
                    setKindsOff([...next]);
                });
                bar.appendChild(b);
            });
        };
        paint();
        onKinds(bar, paint);
        return bar;
    }

    function head(label, sub, list) {
        const h = el('div', 'reels-day-head');
        h.appendChild(el('span', 'reels-day-label', label));
        if (sub) h.appendChild(el('span', 'reels-day-sub', sub));
        h.appendChild(el('span', 'reels-day-count', countText(list)));
        return h;
    }

    /** A collapsible section: <details> whose body is filled on first open. */
    function master(title, clips, fill, opts) {
        opts = opts || {};
        const d = el('details', 'reels-master footage-master');
        d.clipIds = new Set(clips.map(c => c.id));   // so the gallery can open the section holding a video it was sent to
        const s = el('summary', 'reels-master-head');
        s.appendChild(el('span', 'reels-master-title', title));
        s.appendChild(el('span', 'reels-master-count', countText(clips)));
        if (opts.note) s.appendChild(el('span', 'reels-master-note', opts.note));
        d.appendChild(s);
        const body = el('div', 'reels-master-body');
        d.appendChild(body);
        let filled = false;
        d.addEventListener('toggle', () => { if (d.open && !filled) { filled = true; fill(body); } });
        return d;
    }

    function fillGrouped(body, clips, slug) {
        const flow = el('div');
        const paint = () => {
            flow.replaceChildren();
            const shown = shownOf(clips);
            if (!shown.length) {
                flow.appendChild(el('p', 'reels-day-sub', clips.some(kindOn)
                    ? 'No clean parts here: the whole files are under Full flights.' : 'No footage of the kinds switched on.'));
                return;
            }
            groupClips(shown).forEach(g => {
                flow.appendChild(head(g.label, g.sub, g.clips));
                flow.appendChild(grid(inOrder(g.clips), slug));
            });
        };
        body.append(toggles(clips), droneBar(clips));
        body.appendChild(flow);
        paint();
        onKinds(flow, paint);
    }

    /** Gallery: one collapsed "Videos" section for the trip, day by day. null when it has none (or no helper). */
    async function tripSection(slug, clips) {
        clips = clips || await forTrip(slug);
        if (!clips.length) return null;
        return master('🎬 Videos', clips, body => fillGrouped(body, clips, slug),
            { note: 'originals on the drive · localhost only' });
    }

    /** A building page: its clips (folder names matched like its photos). null when none. */
    async function pageSection(key) {
        const clips = await forPage(key);
        if (!clips.length) return null;
        const d = master('🎬 Videos', clips, body => fillGrouped(body, clips, null),
            { note: 'matched by folder or file name · localhost only' });
        d.classList.add('reels-place');
        return d;
    }

    /** Under a gallery day's banner: "🎬 12 videos", opening to that day's clips of the kinds switched on. */
    function dayStrip(clips, slug) {
        const d = el('details', 'footage-strip');
        d.clipIds = new Set(clips.map(c => c.id));   // see master()
        const s = el('summary');
        d.appendChild(s);
        let gridEl = null;
        const paint = () => {
            const files = clips.filter(kindOn);
            const shown = shownOf(clips);
            d.hidden = !files.length;
            s.textContent = (shown.length ? `🎬 ${countText(shown).replace('clip', 'video')}`
                : `🎬 no clean parts (${some(files.length, 'full flight')})`) +
                (files.length < clips.length ? ` (of ${clips.length})` : '');
            if (gridEl) { gridEl.remove(); gridEl = null; }
            if (!d.open) return;
            gridEl = shown.length ? grid(inOrder(shown), slug) : droneBar(clips);
            d.appendChild(gridEl);
        };
        d.addEventListener('toggle', () => {
            if (d.open && !gridEl) paint();
        });
        paint();
        onKinds(d, paint);
        return d;
    }

    // ── the player ──
    let player = null;
    /**
     * Full-screen player over the page. list: clips, idx: the one to start on. opts.parts [[start, end], ...]: the
     * pieces already chosen, opts.speed the speed; opts.onTrim(t0, t1, parts, speed): called by "Save" (Posts page:
     * the draft's item is changed in place) instead of offering "+ Post"; parts is set only when there are several
     * pieces, speed only when it is over 1.
     *
     * A clean part of a drone flight opens with that part chosen and the timeline zoomed in on it (a little room each
     * side); "Full flight" shows the whole timeline. The clean stretches are marked under the bar.
     *
     * Speed: presets and a slider, 1× to SPEED_MAX, played at once and rendered into the post's video by the pull.
     *
     * Its own controls rather than the browser's, so the timeline can show what goes out: one bright band per piece
     * of the clip (several pieces are joined into one video by ./post.py pull). The selected piece has start and end
     * handles, each draggable (the picture follows while dragging); click a piece to select it; click or drag
     * anywhere else on the bar to move the playhead. N adds a piece at the playhead, S splits the piece under it
     * (split twice and remove the middle to cut a bit out), Delete removes the selected piece. Playing previews the
     * pieces back to back. A file the browser can't play is converted live by the helper and the same bar seeks it
     * (each jump restarts the conversion there).
     */
    function openPlayer(list, idx, opts) {
        opts = opts || {};
        if (player) player.close();
        const trims = new Map();          // card → [[start, end], ...] chosen in this player (in order)
        const speeds = new Map();         // card → its speed, when it is not 1
        if (opts.parts && opts.parts.length && list[idx]) trims.set(cardKey(list[idx]), normParts(opts.parts));
        if (list[idx] && normSpeed(opts.speed) > 1) speeds.set(cardKey(list[idx]), normSpeed(opts.speed));
        let zoomed = true;                // a clean part's timeline: that part, or the full flight
        let sel = 0;                      // the selected piece
        let i = idx;
        let original = false;
        let live = null;                  // seconds offset while playing the live conversion
        let drag = null;                  // the timeline's seconds while something on it is dragged: they stay put
        const btn = (cls, text, title) => {
            const b = el('button', cls, text);
            b.type = 'button';
            if (title) b.title = title;
            return b;
        };

        const ov = el('div', 'footage-player');
        const top = el('div', 'fp-top');
        const title = el('div', 'fp-title');
        const meta = el('div', 'fp-meta');
        const info = el('div', 'fp-info');
        info.append(title, meta);
        const origBtn = btn('fp-btn', 'Original', 'Play the full-quality original instead of the small proxy');
        const finder = btn('fp-btn', 'Show in Finder');
        const x = btn('fp-btn fp-close', '✕', 'Close (Esc)');
        const tbtns = el('div', 'fp-buttons');
        tbtns.append(origBtn, finder, x);
        top.append(info, tbtns);

        const stage = el('div', 'fp-stage');
        const prev = btn('fp-nav fp-prev', '‹', 'Previous clip (←)');
        const next = btn('fp-nav fp-next', '›', 'Next clip (→)');
        const col = el('div', 'fp-col');
        const vid = el('video');
        vid.autoplay = true;
        vid.playsInline = true;
        // the controls under the picture: play, time, the timeline with the post's pieces, sound
        const ctl = el('div', 'fp-controls');
        const playBtn = btn('fp-play', '❚❚', 'Play / pause (space)');
        const timeText = el('span', 'fp-time');
        const bar = el('div', 'fp-bar');
        const bands = el('div', 'fp-bands');
        const cleanMarks = el('div', 'fp-cleans');
        const hIn = el('div', 'fp-handle fp-in');
        const hOut = el('div', 'fp-handle fp-out');
        hIn.title = 'Start of the selected piece: drag it';
        hOut.title = 'End of the selected piece: drag it';
        const head = el('div', 'fp-head');
        const tip = el('div', 'fp-tip');
        bar.append(el('div', 'fp-rail'), cleanMarks, bands, head, hIn, hOut, tip);
        const muteBtn = btn('fp-mute', '🔊', 'Sound on / off (M)');
        const zoomBtn = btn('fp-btn fp-zoom', '');
        ctl.append(playBtn, timeText, bar, zoomBtn, muteBtn);
        // the speed: presets, a slider, and how fast the shot can go before its movements look jumpy
        const speedRow = el('div', 'fp-speed');
        const presets = SPEEDS.map(v => {
            const b = btn('fp-btn fp-preset', speedText(v), v === 1 ? 'Normal speed' : `Play and post it ${speedText(v)} as fast`);
            b.addEventListener('click', () => setSpeed(v));
            return b;
        });
        const slider = el('input', 'fp-slider');
        Object.assign(slider, { type: 'range', min: '1', max: String(SPEED_MAX), step: '0.1', title: 'Speed ([ slower, ] faster)' });
        slider.setAttribute('aria-label', 'Speed');
        const speedNow = el('b', 'fp-speed-now');
        const speedHint = el('span', 'fp-speed-hint');
        speedRow.append(el('span', 'fp-speed-label', 'Speed'), ...presets, slider, speedNow, speedHint);
        const liveNote = el('div', 'fp-live-note',
            'Converted live: this file does not play in a browser as it is, so each jump restarts the conversion there');
        col.append(vid, ctl, speedRow, liveNote);
        stage.append(prev, col, next);

        const bottom = el('div', 'fp-bottom');
        const inBtn = btn('fp-btn', '⟦ Start here', 'The selected piece starts at this moment (I)');
        const outBtn = btn('fp-btn', 'End here ⟧', 'The selected piece ends at this moment (O)');
        const newBtn = btn('fp-btn', '+ Piece', 'Add a piece from this moment; the pieces are joined into one video (N)');
        const splitBtn = btn('fp-btn', '✂ Split', 'Split the piece under the playhead in two (S)');
        const delBtn = btn('fp-btn', 'Remove piece', 'Remove the selected piece (Delete)');
        const clearBtn = btn('fp-btn fp-quiet', 'Whole clip', 'Forget the pieces: the clip goes out from its start');
        const part = el('span', 'fp-part');
        const addBtn = btn('fp-btn fp-primary', opts.onTrim ? 'Save' : '+ Post');
        bottom.append(inBtn, outBtn, newBtn, splitBtn, delBtn, clearBtn, part);
        if (opts.onTrim || postsOn()) bottom.append(addBtn);
        const hint = el('div', 'fp-hint',
            (opts.onTrim ? '' : '← → clips · ') + 'I / O start and end · N new piece · S split · ⌫ remove piece · ' +
            ', . one frame · [ ] speed · space plays · M sound · Esc closes');
        ov.append(top, stage, bottom, hint);

        const clip = () => list[i];
        const now = () => (live !== null ? live + vid.currentTime : vid.currentTime);
        const dur = () => clip().dur || (isFinite(vid.duration) ? vid.duration : 0);
        const speed = () => speeds.get(cardKey(clip())) || 1;
        // null: nothing chosen (the whole clip); a clean part is chosen by itself
        const pieces = () => trims.get(cardKey(clip())) ||
            (clip().part ? [[clip().part.t0, clip().part.t1]] : null);
        // the seconds the timeline covers: the whole clip, or a clean part and its pieces with some room around them
        const view = () => {
            const d = dur();
            const p = clip().part;
            if (!p || !zoomed) return [0, d || 1];
            const ps = pieces();
            const a = Math.min(p.t0, ps[0][0]), b = Math.max(p.t1, ps[ps.length - 1][1]);
            const room = Math.max(2, (b - a) * 0.15);
            return [Math.max(0, a - room), Math.min(d || b + room, b + room)];
        };
        const pct = t => {
            const [a, b] = drag || view();
            return `${Math.max(0, Math.min(100, ((t - a) / (b - a || 1)) * 100))}%`;
        };
        const total = ps => ps.reduce((s, [a, b]) => s + b - a, 0);
        const r1 = t => Math.round(t * 10) / 10;
        // the piece at time t (the later one where two touch), else -1
        const pieceAt = (ps, t) => {
            for (let k = ps.length - 1; k >= 0; k--) if (ps[k][0] <= t && t < ps[k][1]) return k;
            return -1;
        };
        function setPieces(ps, select) {
            ps = normParts(ps);
            if (ps.length) trims.set(cardKey(clip()), ps); else trims.delete(cardKey(clip()));
            sel = Math.max(0, Math.min(select === undefined ? sel : select, ps.length - 1));
            paintPart();
        }

        function paintBar() {
            const ps = pieces();
            const d = dur();
            // nothing chosen: the band shows what goes out anyway (the start, at most CAROUSEL_MAX s)
            const show = ps || [[0, Math.min(d, CAROUSEL_MAX * speed())]];
            while (bands.children.length > show.length) bands.lastChild.remove();
            while (bands.children.length < show.length) bands.appendChild(el('div', 'fp-band'));
            const bad = part.classList.contains('bad');
            show.forEach(([a, b], k) => {
                const bd = bands.children[k];
                bd.style.left = pct(a);
                bd.style.width = `calc(${pct(b)} - ${pct(a)})`;
                bd.className = 'fp-band' + (!ps ? ' implied' : '') + (ps && k === sel ? ' sel' : '') + (bad ? ' bad' : '');
            });
            const s = ps && ps[sel];
            hIn.hidden = hOut.hidden = !s;
            if (s) {
                hIn.style.left = pct(s[0]);
                hOut.style.left = pct(s[1]);
            }
            head.style.left = pct(now());
            [...cleanMarks.children].forEach((m, k) => {
                const p = clip().clean[k];
                m.style.left = pct(p.t0);
                m.style.width = `calc(${pct(p.t1)} - ${pct(p.t0)})`;
            });
            timeText.textContent = `${fmtTime(now())} / ${fmtDur(d)}`;
            playBtn.textContent = vid.paused ? '▶' : '❚❚';
            muteBtn.textContent = vid.muted ? '🔇' : '🔊';
        }
        function paintSpeed() {
            const v = speed();
            presets.forEach((b, k) => b.classList.toggle('on', Math.abs(SPEEDS[k] - v) < 0.005));
            slider.value = String(v);
            speedNow.textContent = speedText(v);
            // the clean stretch the selected piece lies in says how fast it can go
            const ps = pieces();
            const s = ps && ps[Math.min(sel, ps.length - 1)];
            const home = s && (clip().clean || []).find(p => p.t0 <= s[0] + 0.5 && s[1] - 0.5 <= p.t1);
            const top = home && home.top;
            speedHint.textContent = top ? (v > top + 0.005 ? `may look jumpy over ${speedText(top)}` : `smooth up to ${speedText(top)}`) : '';
            speedHint.classList.toggle('over', !!top && v > top + 0.005);
        }
        function setSpeed(v) {
            v = normSpeed(v);
            if (v > 1) speeds.set(cardKey(clip()), v); else speeds.delete(cardKey(clip()));
            vid.defaultPlaybackRate = vid.playbackRate = v;
            paintPart();
        }
        function paintPart() {
            const ps = pieces();
            const d = dur();
            const v = speed();
            const at = v > 1 ? ` at ${speedText(v)}` : '';
            paintSpeed();
            zoomBtn.hidden = !clip().part;
            zoomBtn.textContent = zoomed ? 'Full flight' : 'This part';
            zoomBtn.title = zoomed ? 'Show the whole flight on the timeline' : 'Zoom the timeline in on the clean part';
            if (ps) {
                const len = total(ps) / v;
                const span = ps.map(([a, b]) => `${fmtTime(a)} – ${fmtTime(b)}`).join(' · ');
                part.textContent = ps.length === 1 ? `Post part: ${span}${at} (${len.toFixed(1)} s)`
                    : `Post: ${ps.length} pieces joined${at}, ${len.toFixed(1)} s · piece ${sel + 1}: ${fmtTime(ps[sel][0])} – ${fmtTime(ps[sel][1])}`;
                part.classList.toggle('bad', len < 3 || len > CAROUSEL_MAX);
                part.title = (len > CAROUSEL_MAX ? `Over ${CAROUSEL_MAX} s: Instagram takes at most ${CAROUSEL_MAX} s in a carousel. ` +
                        'Trim it or speed it up'
                    : len < 3 ? 'Under 3 s: Instagram takes at least 3 s' : '') + (ps.length > 1 ? `\n${span}` : '');
            } else {
                part.textContent = d > CAROUSEL_MAX * v
                    ? `Whole clip (${fmtDur(d)})${at}: the first ${fmtDur(CAROUSEL_MAX * v)} of it go out unless you choose a part`
                    : `Whole clip (${fmtDur(d)})${at}` + (v > 1 ? ` (${(d / v).toFixed(1)} s)` : '');
                part.classList.toggle('bad', d > 0 && d / v < 3);
                part.title = '';
            }
            const chosen = trims.has(cardKey(clip()));
            clearBtn.textContent = clip().part ? 'Reset' : 'Whole clip';
            clearBtn.title = clip().part ? 'Back to the clean part as it was found'
                : 'Forget the pieces: the clip goes out from its start';
            clearBtn.disabled = !chosen;
            delBtn.disabled = !chosen;
            splitBtn.disabled = !ps || pieceAt(ps, now()) < 0;
            paintBar();
        }
        function setLive(from) {
            live = Math.max(0, Math.min(from, Math.max(0, dur() - 0.5)));
            vid.src = liveUrl(clip().id, live);
            col.classList.add('live');
            paintBar();
        }
        function seekTo(t) {
            t = Math.max(0, Math.min(t, dur() || t));
            if (live !== null) setLive(t);
            else vid.currentTime = t;
            paintBar();
        }
        function load() {
            const c = clip();
            live = null;
            sel = 0;
            col.classList.remove('live');
            zoomed = true;
            cleanMarks.replaceChildren(...(c.clean || []).map(() => el('i', 'fp-clean')));
            vid.defaultPlaybackRate = vid.playbackRate = speed();
            const dev = DEV[c.device] || DEV.other;
            title.textContent = `${dev.icon} ${c.name}`;
            meta.textContent = [c.part ? partText(c) : fmtDur(c.dur), c.w && c.h ? `${c.w}×${c.h}` : null, c.fps ? `${Math.round(c.fps)} fps` : null,
                c.time ? c.time.replace('T', ' ').slice(0, 16) : 'clock off', c.sub || null,
                c.private ? 'private' : null, `${i + 1} / ${list.length}`].filter(Boolean).join(' · ');
            origBtn.hidden = c.play !== 'proxy';
            origBtn.classList.toggle('on', original);
            prev.disabled = i === 0;
            next.disabled = i === list.length - 1;
            const ps = pieces();
            const start = ps ? ps[0][0] : 0;
            if (c.play === 'live') setLive(start);
            else vid.src = playUrl(c.id, original) + (ps ? `#t=${start}` : '');
            paintPart();
        }
        vid.addEventListener('error', () => {
            // the browser could not play it (codec, or a proxy that is not there): convert it live from here on
            if (live === null && vid.getAttribute('src')) setLive(vid.currentTime || 0);
        });
        // preview what goes out: at a piece's end, on to the next piece (over the gap), and stop after the last
        const slack = () => 0.6 * speed();      // how far past an end still counts as just having reached it
        function follow() {
            const ps = pieces();
            if (!ps || vid.paused || vid.seeking || dragging) return;
            const t = now();
            const k = ps.findIndex(([, b]) => t >= b && t < b + slack());
            if (k < 0 || pieceAt(ps, t) >= 0) return;
            if (k + 1 < ps.length) seekTo(ps[k + 1][0]);
            else vid.pause();
        }
        vid.addEventListener('timeupdate', () => {
            const ps = pieces();
            follow();
            splitBtn.disabled = !ps || pieceAt(ps, now()) < 0;
            paintBar();
        });
        // timeupdate comes 4 times a second, at 4× that is a second of footage: while playing, every screen frame looks
        let ticking = false;
        const tick = () => {
            ticking = !vid.paused && ov.isConnected;
            if (!ticking) return;
            follow();
            head.style.left = pct(now());
            requestAnimationFrame(tick);
        };
        vid.addEventListener('play', () => { if (!ticking) { ticking = true; requestAnimationFrame(tick); } });
        ['play', 'pause', 'volumechange', 'loadedmetadata', 'durationchange'].forEach(ev =>
            vid.addEventListener(ev, paintBar));
        const togglePlay = () => {
            const ps = pieces();
            // stopped at the last piece's end: play starts from the first piece again (scrubbed further on: from there)
            if (vid.paused && ps) {
                const e = ps[ps.length - 1][1];
                if (now() >= e - 0.05 && now() < e + slack()) seekTo(ps[0][0]);
            }
            if (vid.paused) vid.play().catch(() => {}); else vid.pause();
        };
        playBtn.addEventListener('click', togglePlay);
        vid.addEventListener('click', togglePlay);
        muteBtn.addEventListener('click', () => { vid.muted = !vid.muted; });

        // ── the timeline: click/drag the playhead (a click on a piece selects it), drag the selected piece's ends ──
        let dragging = null;              // 'head' | 'in' | 'out'
        let wasPlaying = false;
        const timeAt = e => {
            const r = bar.getBoundingClientRect();
            const [a, b] = drag || view();
            return a + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (b - a);
        };
        // how far the selected piece may stretch: from the previous piece's end to the next one's start
        const room = (ps, k) => [k > 0 ? ps[k - 1][1] : 0, k + 1 < ps.length ? ps[k + 1][0] : (dur() || Infinity)];
        function setEnd(which, at) {
            const ps = (pieces() || [[0, Math.min(dur(), CAROUSEL_MAX * speed())]]).map(p => p.slice());
            const k = Math.min(sel, ps.length - 1);
            const [lo, hi] = room(ps, k);
            at = r1(at);
            if (which === 'in') ps[k][0] = Math.max(lo, Math.min(at, ps[k][1] - 0.5));
            else ps[k][1] = Math.min(hi, Math.max(at, ps[k][0] + 0.5));
            setPieces(ps, k);
        }
        bar.addEventListener('pointerdown', e => {
            e.preventDefault();
            dragging = e.target === hIn ? 'in' : e.target === hOut ? 'out' : 'head';
            drag = view();
            wasPlaying = !vid.paused;
            if (dragging !== 'head' || live === null) vid.pause();
            bar.setPointerCapture(e.pointerId);
            if (dragging === 'head') {
                const at = timeAt(e);
                const ps = pieces();
                const k = ps ? pieceAt(ps, at) : -1;
                if (k >= 0 && k !== sel) { sel = k; paintPart(); }
                if (live === null) seekTo(at); else head.style.left = pct(at);
            }
        });
        bar.addEventListener('pointermove', e => {
            const at = timeAt(e);
            tip.textContent = fmtTime(at);
            tip.style.left = pct(at);
            if (!dragging) return;
            if (dragging === 'head') {
                if (live === null) seekTo(at); else head.style.left = pct(at);
            } else {
                setEnd(dragging, at);
                // the picture follows the handle (not during a live conversion: every jump restarts it)
                if (live === null) vid.currentTime = pieces()[sel][dragging === 'in' ? 0 : 1];
            }
        });
        const endDrag = e => {
            if (!dragging) return;
            const what = dragging;
            const at = timeAt(e);
            dragging = drag = null;
            paintBar();
            if (what === 'head') {
                if (live !== null) setLive(at);
                if (wasPlaying) vid.play().catch(() => {});
            } else if (live !== null) {
                setLive(pieces()[sel][what === 'in' ? 0 : 1]);
            }
        };
        bar.addEventListener('pointerup', endDrag);
        bar.addEventListener('pointercancel', endDrag);

        // I / O: the selected piece starts / ends here (the first piece is made when there is none)
        function mark(which) {
            const at = r1(now());
            const d = dur();
            let ps = pieces();
            if (!ps) {
                const t = which === 'in'
                    ? [at, Math.min(d || at + 15, at + Math.min(15, CAROUSEL_MAX))]
                    : [Math.max(0, at - Math.min(15, at)), at];
                setPieces([t], 0);
                return;
            }
            ps = ps.map(p => p.slice());
            const k0 = pieceAt(ps, at);
            const k = k0 >= 0 ? k0 : sel;
            const [lo, hi] = room(ps, k);
            if (which === 'in') {
                ps[k][0] = Math.max(lo, at);
                if (ps[k][1] <= ps[k][0] + 0.5) ps[k][1] = Math.min(hi, ps[k][0] + 5);
            } else {
                ps[k][1] = Math.min(hi, at);
                if (ps[k][0] >= ps[k][1] - 0.5) ps[k][0] = Math.max(lo, ps[k][1] - 5);
            }
            if (ps[k][1] - ps[k][0] < 0.5) return;
            setPieces(ps, k);
        }
        // N: a new piece from the playhead (or from the end of the piece it is in), up to 5 s or the next piece
        function newPiece() {
            const d = dur();
            const ps = (pieces() || []).map(p => p.slice());
            let at = r1(now());
            const k = pieceAt(ps, at);
            if (k >= 0) at = ps[k][1];
            const nextStart = ps.filter(([a]) => a >= at).reduce((m, [a]) => Math.min(m, a), d || at + 5);
            const end = Math.min(at + 5, nextStart, d || at + 5);
            if (end - at < 0.5) return;
            ps.push([at, end]);
            const sorted = normParts(ps);
            setPieces(sorted, sorted.findIndex(([a]) => Math.abs(a - at) < 0.01));
            if (live === null) seekTo(at);
        }
        // S: the piece under the playhead becomes two, touching at the playhead
        function split() {
            const ps = (pieces() || []).map(p => p.slice());
            const at = r1(now());
            const k = pieceAt(ps, at);
            if (k < 0 || at - ps[k][0] < 0.2 || ps[k][1] - at < 0.2) return;
            ps.splice(k, 1, [ps[k][0], at], [at, ps[k][1]]);
            setPieces(ps, k + 1);
        }
        function removePiece() {
            const ps = (pieces() || []).slice();
            if (!ps.length) return;
            ps.splice(sel, 1);
            setPieces(ps, Math.min(sel, ps.length - 1));
        }
        const step = n => {
            if (live !== null) return;
            vid.pause();
            seekTo(vid.currentTime + n / (clip().fps || 30));
        };
        inBtn.addEventListener('click', () => mark('in'));
        outBtn.addEventListener('click', () => mark('out'));
        newBtn.addEventListener('click', newPiece);
        splitBtn.addEventListener('click', split);
        delBtn.addEventListener('click', removePiece);
        clearBtn.addEventListener('click', () => { trims.delete(cardKey(clip())); sel = 0; paintPart(); });
        zoomBtn.addEventListener('click', () => { zoomed = !zoomed; paintPart(); });
        slider.addEventListener('input', () => setSpeed(Number(slider.value)));
        slider.addEventListener('change', () => slider.blur());      // the keys go back to the player
        origBtn.addEventListener('click', () => {
            original = !original;
            const at = now();
            load();
            vid.addEventListener('loadedmetadata', () => seekTo(at), { once: true });
        });
        finder.addEventListener('click', () => {
            fetch(`${API}/reveal/${encodeURIComponent(clip().id)}`, { method: 'POST' }).catch(() => {});
        });
        addBtn.addEventListener('click', () => {
            const ps = pieces();
            if (opts.onTrim) {
                opts.onTrim(ps ? ps[0][0] : undefined, ps ? ps[ps.length - 1][1] : undefined,
                    ps && ps.length > 1 ? ps : undefined, speed() > 1 ? speed() : undefined);
                close();
                return;
            }
            Posts.add([refFor(clip(), opts.slug, ps, speed())]);
        });
        const go = d => {
            const n = i + d;
            if (n < 0 || n >= list.length) return;
            i = n;
            load();
        };
        prev.addEventListener('click', () => go(-1));
        next.addEventListener('click', () => go(1));
        const onKey = e => {
            if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
            if (e.metaKey || e.ctrlKey) return;
            const k = e.key;
            if (k === 'Escape') close();
            else if (k === 'ArrowLeft' && !opts.onTrim) go(-1);
            else if (k === 'ArrowRight' && !opts.onTrim) go(1);
            else if (k === 'i' || k === 'I') mark('in');
            else if (k === 'o' || k === 'O') mark('out');
            else if (k === 'n' || k === 'N') newPiece();
            else if (k === 's' || k === 'S') split();
            else if (k === 'Delete' || k === 'Backspace') removePiece();
            else if (k === ',') step(-1);
            else if (k === '.') step(1);
            else if (k === '[') setSpeed(Math.round((speed() - 0.25) * 4) / 4);
            else if (k === ']') setSpeed(Math.round((speed() + 0.25) * 4) / 4);
            else if (k === 'm' || k === 'M') vid.muted = !vid.muted;
            else if (k === ' ') togglePlay();
            else return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        function close() {
            vid.pause();
            vid.removeAttribute('src');
            vid.load();
            document.removeEventListener('keydown', onKey, true);
            ov.remove();
            player = null;
        }
        x.addEventListener('click', close);
        ov.addEventListener('click', e => { if (e.target === ov || e.target === stage) close(); });
        document.addEventListener('keydown', onKey, true);
        if (opts.onTrim) { prev.hidden = next.hidden = true; }
        document.body.appendChild(ov);
        player = { close };
        load();
    }

    /** Posts page: open a draft's video item (its clip fetched from the helper), editing its pieces in place. */
    async function openRef(ref, onTrim) {
        const cid = clipIdOf(ref);
        const c = cid && await get(`/clip/${encodeURIComponent(cid)}`);
        if (!c) {
            alert('This video plays only on this Mac\'s local site, with the footage helper running and the drive connected.');
            return;
        }
        const mark = partMarkOf(ref);
        const ps = partsOfRef(ref);
        const part = mark === null ? null : (c.clean || []).find(p => Math.round(p.t0 * 10) === mark) ||
            (ps.length ? { t0: ps[0][0], t1: ps[ps.length - 1][1] } : null);
        openPlayer([part ? Object.assign({}, c, { part }) : c], 0, { parts: ps, speed: ref.speed, onTrim, slug: ref.trip });
    }

    /** The seconds a post item lasts once cut and sped up. */
    const outSeconds = ref => {
        const ps = partsOfRef(ref);
        const v = normSpeed(ref.speed);
        return ps.length ? ps.reduce((s, [a, b]) => s + b - a, 0) / v
            : Math.min((ref.dur || CAROUSEL_MAX * v) / v, CAROUSEL_MAX);
    };
    /** How a post item reads: "0:12–0:27 · 15 s" for a chosen part, "3 pieces · 25 s" for joined pieces, else the
     *  clip's length; sped up: "0:12–0:27 · 2× · 8 s". */
    function partLabel(ref) {
        const ps = partsOfRef(ref);
        const v = normSpeed(ref.speed);
        const at = v > 1 ? ` · ${speedText(v)}` : '';
        const len = `${Math.round(outSeconds(ref))} s`;
        if (ps.length > 1) return `${ps.length} pieces${at} · ${len}`;
        if (ps.length) return `${fmtDur(ps[0][0])}–${fmtDur(ps[0][1])}${at} · ${len}`;
        if (ref.dur > CAROUSEL_MAX * v) return `first ${fmtDur(CAROUSEL_MAX * v)} of ${fmtDur(ref.dur)}${at}`;
        return ref.dur ? fmtDur(ref.dur) + (at && `${at} · ${len}`) : 'video' + at;
    }
    const partOk = ref => outSeconds(ref) >= 3 && outSeconds(ref) <= CAROUSEL_MAX;

    return {
        isLocal: LOCAL, onMac: ON_MAC, api: API, PREFIX, CAROUSEL_MAX,
        status, forTrip, forPage, tripSection, pageSection, dayStrip, assign, groupClips,
        grid, openPlayer, openRef, refFor, isVideoRef, clipIdOf, posterUrl, refPosterUrl, playUrl, fmtDur, partLabel, partOk,
        partsOfRef, normSpeed
    };
})();
