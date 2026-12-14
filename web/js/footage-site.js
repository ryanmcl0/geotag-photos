/*
 * Videos on the site (localhost only): every clip of the footage index next to the photos it belongs to, per trip
 * in the galleries (one collapsed "Videos" section, plus a "videos" strip under each day) and per building on the
 * Urbex pages; played in the page, and added to post drafts like photos.
 *
 * Everything comes from the small local helper tools/footage_local.py (127.0.0.1:8792, started by serve.sh), which
 * reads the video project's footage index and streams the files off the drive. No helper (the live site, a phone on
 * the LAN, or the SSD not connected) = nothing renders, and a post's video items show "Local only".
 *
 * A video in a post draft is {trip: <gallery slug>, id: "video:<clip id>", ar, dur, t0?, t1?, parts?}: t0/t1 are the
 * part that goes out (Instagram takes 3 to 60 s in a carousel), or span the pieces in `parts` ([[start, end], ...])
 * that ./post.py pull joins into one video; pull cuts it from the original to the post's shape (at the ✂ framing,
 * else centred).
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
    const CAROUSEL_MAX = 60;           // seconds: Instagram's limit for a video inside a carousel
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
    const clipIdOf = ref => (isVideoRef(ref) ? ref.id.slice(PREFIX.length) : null);
    const posterUrl = cid => `${API}/poster/${encodeURIComponent(cid)}`;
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
    const hours = list => list.reduce((a, c) => a + (c.dur || 0), 0) / 3600;
    const countText = list => `${list.length} clip${list.length === 1 ? '' : 's'}` +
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
    /** The post-draft item for a clip, trimmed to the chosen pieces when given ([[start, end], ...] or {t0, t1}):
     *  t0/t1 span them, and `parts` lists them when there are several (./post.py pull joins them). */
    function refFor(clip, slug, trim) {
        const ref = { trip: slug || (clip.trips || [])[0] || 'video', id: PREFIX + clip.id };
        if (typeof clip.ar === 'number') ref.ar = clip.ar;
        if (clip.dur) ref.dur = Math.round(clip.dur * 100) / 100;
        const ps = normParts(Array.isArray(trim) ? trim
            : trim && typeof trim.t0 === 'number' && typeof trim.t1 === 'number' ? [[trim.t0, trim.t1]] : null);
        if (ps.length) {
            ref.t0 = ps[0][0];
            ref.t1 = ps[ps.length - 1][1];
            if (ps.length > 1) ref.parts = ps;
        }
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
        img.src = posterUrl(clip.id);
        img.addEventListener('error', () => { c.classList.add('no-poster'); img.remove(); }, { once: true });
        c.appendChild(img);
        const dev = DEV[clip.device] || DEV.other;
        const tag = el('span', 'footage-dev', dev.icon);
        tag.title = dev.label + (clip.model ? ` · ${clip.model}` : '');
        c.appendChild(tag);
        c.appendChild(el('span', 'footage-dur', fmtDur(clip.dur)));
        if (clip.play === 'live') {
            const n = el('span', 'footage-note', 'converts');
            n.title = 'This file does not play in a browser as it is: it is converted live while you watch';
            c.appendChild(n);
        }
        c.title = [clip.name, clip.sub, clip.time ? clip.time.replace('T', ' ') : null,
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
        // hover: run through the index's frames
        if (clip.thumbs > 1) {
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
    const shownOf = clips => clips.filter(kindOn);
    function setKindsOff(next) {
        kindsOff.clear();
        next.forEach(k => kindsOff.add(k));
        try { localStorage.setItem(KINDS_KEY, JSON.stringify([...kindsOff])); } catch (e) { /* private mode */ }
        kindListeners.forEach(fn => fn());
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
                flow.appendChild(el('p', 'reels-day-sub', 'No footage of the kinds switched on.'));
                return;
            }
            groupClips(shown).forEach(g => {
                flow.appendChild(head(g.label, g.sub, g.clips));
                flow.appendChild(grid(g.clips, slug));
            });
        };
        body.appendChild(toggles(clips));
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
        const s = el('summary');
        d.appendChild(s);
        let gridEl = null;
        const paint = () => {
            const shown = shownOf(clips);
            d.hidden = !shown.length;
            s.textContent = `🎬 ${countText(shown).replace('clip', 'video')}` +
                (shown.length < clips.length ? ` (of ${clips.length})` : '');
            if (gridEl) { gridEl.remove(); gridEl = null; }
            if (d.open && shown.length) { gridEl = grid(shown, slug); d.appendChild(gridEl); }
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
     * pieces already chosen; opts.onTrim(t0, t1, parts): called by "Save" (Posts page: the draft's item is changed in
     * place) instead of offering "+ Post"; parts is set only when there are several pieces.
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
        const trims = new Map();          // clip id → [[start, end], ...] chosen in this player (in order)
        if (opts.parts && opts.parts.length && list[idx]) trims.set(list[idx].id, normParts(opts.parts));
        let sel = 0;                      // the selected piece
        let i = idx;
        let original = false;
        let live = null;                  // seconds offset while playing the live conversion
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
        const hIn = el('div', 'fp-handle fp-in');
        const hOut = el('div', 'fp-handle fp-out');
        hIn.title = 'Start of the selected piece: drag it';
        hOut.title = 'End of the selected piece: drag it';
        const head = el('div', 'fp-head');
        const tip = el('div', 'fp-tip');
        bar.append(el('div', 'fp-rail'), bands, head, hIn, hOut, tip);
        const muteBtn = btn('fp-mute', '🔊', 'Sound on / off (M)');
        ctl.append(playBtn, timeText, bar, muteBtn);
        const liveNote = el('div', 'fp-live-note',
            'Converted live: this file does not play in a browser as it is, so each jump restarts the conversion there');
        col.append(vid, ctl, liveNote);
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
            ', . one frame · space plays · M sound · Esc closes');
        ov.append(top, stage, bottom, hint);

        const clip = () => list[i];
        const now = () => (live !== null ? live + vid.currentTime : vid.currentTime);
        const dur = () => clip().dur || (isFinite(vid.duration) ? vid.duration : 0);
        const pct = t => `${Math.max(0, Math.min(100, (t / (dur() || 1)) * 100))}%`;
        const pieces = () => trims.get(clip().id) || null;      // null: nothing chosen (the whole clip)
        const total = ps => ps.reduce((s, [a, b]) => s + b - a, 0);
        const r1 = t => Math.round(t * 10) / 10;
        // the piece at time t (the later one where two touch), else -1
        const pieceAt = (ps, t) => {
            for (let k = ps.length - 1; k >= 0; k--) if (ps[k][0] <= t && t < ps[k][1]) return k;
            return -1;
        };
        function setPieces(ps, select) {
            ps = normParts(ps);
            if (ps.length) trims.set(clip().id, ps); else trims.delete(clip().id);
            sel = Math.max(0, Math.min(select === undefined ? sel : select, ps.length - 1));
            paintPart();
        }

        function paintBar() {
            const ps = pieces();
            const d = dur();
            // nothing chosen: the band shows what goes out anyway (the start, at most CAROUSEL_MAX s)
            const show = ps || [[0, Math.min(d, CAROUSEL_MAX)]];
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
            timeText.textContent = `${fmtTime(now())} / ${fmtDur(d)}`;
            playBtn.textContent = vid.paused ? '▶' : '❚❚';
            muteBtn.textContent = vid.muted ? '🔇' : '🔊';
        }
        function paintPart() {
            const ps = pieces();
            const d = dur();
            if (ps) {
                const len = total(ps);
                const span = ps.map(([a, b]) => `${fmtTime(a)} – ${fmtTime(b)}`).join(' · ');
                part.textContent = ps.length === 1 ? `Post part: ${span} (${len.toFixed(1)} s)`
                    : `Post: ${ps.length} pieces joined, ${len.toFixed(1)} s · piece ${sel + 1}: ${fmtTime(ps[sel][0])} – ${fmtTime(ps[sel][1])}`;
                part.classList.toggle('bad', len < 3 || len > CAROUSEL_MAX);
                part.title = (len > CAROUSEL_MAX ? `Over ${CAROUSEL_MAX} s: Instagram takes at most ${CAROUSEL_MAX} s in a carousel`
                    : len < 3 ? 'Under 3 s: Instagram takes at least 3 s' : '') + (ps.length > 1 ? `\n${span}` : '');
            } else {
                part.textContent = d > CAROUSEL_MAX
                    ? `Whole clip (${fmtDur(d)}): the first ${CAROUSEL_MAX} s go out unless you choose a part`
                    : `Whole clip (${fmtDur(d)})`;
                part.classList.toggle('bad', d > 0 && d < 3);
                part.title = '';
            }
            clearBtn.disabled = !ps;
            delBtn.disabled = !ps;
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
            const dev = DEV[c.device] || DEV.other;
            title.textContent = `${dev.icon} ${c.name}`;
            meta.textContent = [fmtDur(c.dur), c.w && c.h ? `${c.w}×${c.h}` : null, c.fps ? `${Math.round(c.fps)} fps` : null,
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
        vid.addEventListener('timeupdate', () => {
            const ps = pieces();
            // preview what goes out: at a piece's end, on to the next piece (over the gap), and stop after the last
            if (ps && !vid.paused && !dragging) {
                const t = now();
                const k = ps.findIndex(([, b]) => t >= b && t < b + 0.6);
                if (k >= 0 && pieceAt(ps, t) < 0) {
                    if (k + 1 < ps.length) seekTo(ps[k + 1][0]);
                    else vid.pause();
                }
            }
            splitBtn.disabled = !ps || pieceAt(ps, now()) < 0;
            paintBar();
        });
        ['play', 'pause', 'volumechange', 'loadedmetadata', 'durationchange'].forEach(ev =>
            vid.addEventListener(ev, paintBar));
        const togglePlay = () => {
            const ps = pieces();
            // stopped at the last piece's end: play starts from the first piece again (scrubbed further on: from there)
            if (vid.paused && ps) {
                const e = ps[ps.length - 1][1];
                if (now() >= e - 0.05 && now() < e + 0.6) seekTo(ps[0][0]);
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
            return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (dur() || 0);
        };
        // how far the selected piece may stretch: from the previous piece's end to the next one's start
        const room = (ps, k) => [k > 0 ? ps[k - 1][1] : 0, k + 1 < ps.length ? ps[k + 1][0] : (dur() || Infinity)];
        function setEnd(which, at) {
            const ps = (pieces() || [[0, Math.min(dur(), CAROUSEL_MAX)]]).map(p => p.slice());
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
            dragging = null;
            if (what === 'head') {
                if (live !== null) setLive(timeAt(e));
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
        clearBtn.addEventListener('click', () => { trims.delete(clip().id); sel = 0; paintPart(); });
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
                    ps && ps.length > 1 ? ps : undefined);
                close();
                return;
            }
            Posts.add([refFor(clip(), opts.slug, ps)]);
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
        openPlayer([c], 0, { parts: partsOfRef(ref), onTrim, slug: ref.trip });
    }

    /** How a post item reads: "0:12–0:27 · 15 s" for a chosen part, "3 pieces · 25 s" for joined pieces, else the
     *  clip's length. */
    function partLabel(ref) {
        const ps = partsOfRef(ref);
        if (ps.length > 1) return `${ps.length} pieces · ${Math.round(ps.reduce((s, [a, b]) => s + b - a, 0))} s`;
        if (ps.length) return `${fmtDur(ps[0][0])}–${fmtDur(ps[0][1])} · ${Math.round(ps[0][1] - ps[0][0])} s`;
        if (ref.dur > CAROUSEL_MAX) return `first ${CAROUSEL_MAX} s of ${fmtDur(ref.dur)}`;
        return ref.dur ? fmtDur(ref.dur) : 'video';
    }
    const partOk = ref => {
        const ps = partsOfRef(ref);
        const len = ps.length ? ps.reduce((s, [a, b]) => s + b - a, 0) : Math.min(ref.dur || CAROUSEL_MAX, CAROUSEL_MAX);
        return len >= 3 && len <= CAROUSEL_MAX;
    };

    return {
        isLocal: LOCAL, onMac: ON_MAC, api: API, PREFIX, CAROUSEL_MAX,
        status, forTrip, forPage, tripSection, pageSection, dayStrip, assign, groupClips,
        grid, openPlayer, openRef, refFor, isVideoRef, clipIdOf, posterUrl, playUrl, fmtDur, partLabel, partOk,
        partsOfRef
    };
})();
