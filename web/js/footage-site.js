/*
 * Videos on the site (localhost only): every clip of the footage index next to the photos it belongs to, per trip
 * in the galleries (one collapsed "Videos" section, plus a "videos" strip under each day) and per building on the
 * Urbex pages; played in the page, and added to post drafts like photos.
 *
 * Everything comes from the small local helper tools/footage_local.py (127.0.0.1:8792, started by serve.sh), which
 * reads the video project's footage index and streams the files off the drive. No helper (the live site, a phone on
 * the LAN, or the SSD not connected) = nothing renders, and a post's video items show "Local only".
 *
 * A video in a post draft is {trip: <gallery slug>, id: "video:<clip id>", ar, dur, t0?, t1?}: t0/t1 are the part
 * that goes out (Instagram takes 3 to 60 s in a carousel); ./post.py pull cuts it from the original to the post's
 * shape (at the ✂ framing, else centred).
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
    const DEVICES = [['drone', 'Drone', '🛸'], ['camera', 'Camera', '📷'], ['action', 'Action', '🎥'],
        ['360', '360', '🌐'], ['phone', 'Phone', '📱'], ['other', 'Other', '🎞']];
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
        const whole = Math.floor(s || 0);
        return fmtDur(whole) + '.' + String(Math.floor(((s || 0) - whole) * 10));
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

    /** The post-draft item for a clip (trimmed to {t0, t1} when given). */
    function refFor(clip, slug, trim) {
        const ref = { trip: slug || (clip.trips || [])[0] || 'video', id: PREFIX + clip.id };
        if (typeof clip.ar === 'number') ref.ar = clip.ar;
        if (clip.dur) ref.dur = Math.round(clip.dur * 100) / 100;
        if (trim && typeof trim.t0 === 'number' && typeof trim.t1 === 'number' && trim.t1 > trim.t0) {
            ref.t0 = Math.round(trim.t0 * 100) / 100;
            ref.t1 = Math.round(trim.t1 * 100) / 100;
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

    function chips(clips, onPick) {
        const counts = {};
        clips.forEach(c => { counts[c.device] = (counts[c.device] || 0) + 1; });
        const bar = el('div', 'reel-chips');
        const kinds = DEVICES.map(d => d[0]).filter(k => counts[k]);
        if (kinds.length < 2) return bar;
        let cur = 'all';
        [['all', `All (${clips.length})`], ...kinds.map(k => [k, `${DEV[k].icon} ${DEV[k].label} (${counts[k]})`])]
            .forEach(([k, label]) => {
                const b = el('button', 'reel-chip' + (k === cur ? ' active' : ''), label);
                b.type = 'button';
                b.addEventListener('click', () => {
                    cur = k;
                    bar.querySelectorAll('.reel-chip').forEach(x => x.classList.toggle('active', x === b));
                    onPick(k);
                });
                bar.appendChild(b);
            });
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
        const paint = kind => {
            flow.replaceChildren();
            const shown = kind === 'all' ? clips : clips.filter(c => c.device === kind);
            const groups = groupClips(shown);
            groups.forEach(g => {
                flow.appendChild(head(g.label, g.sub, g.clips));
                flow.appendChild(grid(g.clips, slug));
            });
        };
        body.appendChild(chips(clips, paint));
        body.appendChild(flow);
        paint('all');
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
            { note: 'matched by folder name · localhost only' });
        d.classList.add('reels-place');
        return d;
    }

    /** Under a gallery day's banner: "🎬 12 videos", opening to that day's clips. */
    function dayStrip(clips, slug) {
        const d = el('details', 'footage-strip');
        const s = el('summary', '', `🎬 ${countText(clips).replace('clip', 'video')}`);
        d.appendChild(s);
        let filled = false;
        d.addEventListener('toggle', () => {
            if (d.open && !filled) { filled = true; d.appendChild(grid(clips, slug)); }
        });
        return d;
    }

    // ── the player ──
    let player = null;
    /**
     * Full-screen player over the page. list: clips (or post video refs, resolved through the helper), idx: the one
     * to start on. opts.trim {t0, t1}: the part already chosen; opts.onTrim(t0, t1): called by "Save" (Posts page:
     * the draft's item is changed in place) instead of offering "+ Post".
     */
    function openPlayer(list, idx, opts) {
        opts = opts || {};
        if (player) player.close();
        const trims = new Map();          // clip id → {t0, t1} chosen in this player
        if (opts.trim && list[idx]) trims.set(list[idx].id, opts.trim);
        let i = idx;
        let original = false;
        let live = null;                  // seconds offset while playing the live conversion
        const ov = el('div', 'footage-player');
        const top = el('div', 'fp-top');
        const title = el('div', 'fp-title');
        const meta = el('div', 'fp-meta');
        const tbtns = el('div', 'fp-buttons');
        const origBtn = el('button', 'fp-btn', 'Original');
        origBtn.type = 'button';
        origBtn.title = 'Play the full-quality original instead of the small proxy';
        const finder = el('button', 'fp-btn', 'Show in Finder');
        finder.type = 'button';
        const x = el('button', 'fp-btn fp-close', '✕');
        x.type = 'button';
        tbtns.append(origBtn, finder, x);
        const info = el('div', 'fp-info');
        info.append(title, meta);
        top.append(info, tbtns);
        const stage = el('div', 'fp-stage');
        const prev = el('button', 'fp-nav fp-prev', '‹');
        const next = el('button', 'fp-nav fp-next', '›');
        prev.type = next.type = 'button';
        prev.title = 'Previous clip (←)';
        next.title = 'Next clip (→)';
        const vid = el('video');
        vid.controls = true;
        vid.autoplay = true;
        vid.playsInline = true;
        stage.append(prev, vid, next);
        const liveBar = el('div', 'fp-live');
        const liveRange = el('input');
        liveRange.type = 'range';
        liveRange.min = 0;
        liveRange.step = 0.5;
        const liveText = el('span', 'fp-live-text');
        liveBar.append(el('span', 'fp-live-note', 'Converted live (this file does not play in a browser as it is): drag to jump'),
            liveRange, liveText);
        const bottom = el('div', 'fp-bottom');
        const inBtn = el('button', 'fp-btn', '⟦ Start here');
        const outBtn = el('button', 'fp-btn', 'End here ⟧');
        const clearBtn = el('button', 'fp-btn fp-quiet', 'Whole clip');
        inBtn.type = outBtn.type = clearBtn.type = 'button';
        inBtn.title = 'The post\'s part starts at this moment (I)';
        outBtn.title = 'The post\'s part ends at this moment (O)';
        const part = el('span', 'fp-part');
        const addBtn = el('button', 'fp-btn fp-primary', opts.onTrim ? 'Save' : '+ Post');
        addBtn.type = 'button';
        bottom.append(inBtn, outBtn, clearBtn, part);
        if (opts.onTrim || postsOn()) bottom.append(addBtn);
        const hint = el('div', 'fp-hint', '← → clips · I / O start and end · space plays · Esc closes');
        ov.append(top, stage, liveBar, bottom, hint);

        const clip = () => list[i];
        const now = () => (live !== null ? live + vid.currentTime : vid.currentTime);
        const dur = () => clip().dur || vid.duration || 0;
        function paintPart() {
            const t = trims.get(clip().id);
            const d = dur();
            if (t) {
                const len = t.t1 - t.t0;
                part.textContent = `Post part: ${fmtTime(t.t0)} – ${fmtTime(t.t1)} (${len.toFixed(1)} s)`;
                part.classList.toggle('bad', len < 3 || len > CAROUSEL_MAX);
                part.title = len > CAROUSEL_MAX ? `Over ${CAROUSEL_MAX} s: Instagram takes at most ${CAROUSEL_MAX} s in a carousel`
                    : len < 3 ? 'Under 3 s: Instagram takes at least 3 s' : '';
            } else {
                part.textContent = d > CAROUSEL_MAX
                    ? `Whole clip (${fmtDur(d)}): the first ${CAROUSEL_MAX} s go out unless you choose a part`
                    : `Whole clip (${fmtDur(d)})`;
                part.classList.toggle('bad', d > 0 && d < 3);
                part.title = '';
            }
            clearBtn.disabled = !t;
        }
        function setLive(from) {
            live = from;
            vid.src = liveUrl(clip().id, from);
            liveBar.classList.add('on');
            liveRange.max = Math.max(1, dur());
            liveRange.value = from;
            liveText.textContent = fmtDur(from) + ' / ' + fmtDur(dur());
        }
        function load() {
            const c = clip();
            live = null;
            liveBar.classList.remove('on');
            const dev = DEV[c.device] || DEV.other;
            title.textContent = `${dev.icon} ${c.name}`;
            meta.textContent = [fmtDur(c.dur), c.w && c.h ? `${c.w}×${c.h}` : null, c.fps ? `${Math.round(c.fps)} fps` : null,
                c.time ? c.time.replace('T', ' ').slice(0, 16) : 'clock off', c.sub || null,
                c.private ? 'private' : null, `${i + 1} / ${list.length}`].filter(Boolean).join(' · ');
            origBtn.hidden = c.play !== 'proxy';
            origBtn.classList.toggle('on', original);
            prev.disabled = i === 0;
            next.disabled = i === list.length - 1;
            const t = trims.get(c.id);
            if (c.play === 'live') setLive(t ? t.t0 : 0);
            else vid.src = playUrl(c.id, original) + (t ? `#t=${t.t0}` : '');
            paintPart();
        }
        vid.addEventListener('error', () => {
            // the browser could not play it (codec, or a proxy that is not there): convert it live from here on
            if (live === null && vid.src) setLive(vid.currentTime || 0);
        });
        vid.addEventListener('timeupdate', () => {
            if (live !== null) {
                liveText.textContent = fmtDur(now()) + ' / ' + fmtDur(dur());
                if (document.activeElement !== liveRange) liveRange.value = now();
            }
            const t = trims.get(clip().id);
            // preview the chosen part: stop at its end
            if (t && !vid.paused && now() >= t.t1 && now() < t.t1 + 0.6) vid.pause();
        });
        liveRange.addEventListener('change', () => setLive(parseFloat(liveRange.value) || 0));
        const seekTo = s => {
            if (live !== null) setLive(s);
            else vid.currentTime = s;
        };
        function mark(which) {
            const c = clip();
            const at = Math.round(now() * 10) / 10;
            const d = dur();
            const t = Object.assign({ t0: 0, t1: Math.min(d || at + CAROUSEL_MAX, CAROUSEL_MAX) }, trims.get(c.id) || {});
            if (which === 'in') {
                t.t0 = at;
                if (t.t1 <= at || t.t1 - at > CAROUSEL_MAX) t.t1 = Math.min(d || at + 15, at + Math.min(15, CAROUSEL_MAX));
            } else {
                t.t1 = at;
                if (t.t0 >= at) t.t0 = Math.max(0, at - Math.min(15, at));
            }
            trims.set(c.id, t);
            paintPart();
        }
        inBtn.addEventListener('click', () => mark('in'));
        outBtn.addEventListener('click', () => mark('out'));
        clearBtn.addEventListener('click', () => { trims.delete(clip().id); paintPart(); });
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
            const t = trims.get(clip().id);
            if (opts.onTrim) {
                opts.onTrim(t ? t.t0 : undefined, t ? t.t1 : undefined);
                close();
                return;
            }
            Posts.add([refFor(clip(), opts.slug, t)]);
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
            if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target !== liveRange) return;
            const k = e.key;
            if (k === 'Escape') close();
            else if (k === 'ArrowLeft' && !opts.onTrim) go(-1);
            else if (k === 'ArrowRight' && !opts.onTrim) go(1);
            else if (k === 'i' || k === 'I') mark('in');
            else if (k === 'o' || k === 'O') mark('out');
            else if (k === ' ') { if (vid.paused) vid.play(); else vid.pause(); }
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

    /** Posts page: open a draft's video item (its clip fetched from the helper), editing its part in place. */
    async function openRef(ref, onTrim) {
        const cid = clipIdOf(ref);
        const c = cid && await get(`/clip/${encodeURIComponent(cid)}`);
        if (!c) {
            alert('This video plays only on this Mac\'s local site, with the footage helper running and the drive connected.');
            return;
        }
        const trim = typeof ref.t0 === 'number' && typeof ref.t1 === 'number' ? { t0: ref.t0, t1: ref.t1 } : null;
        openPlayer([c], 0, { trim, onTrim, slug: ref.trip });
    }

    /** How a post item reads: "0:12–0:27 · 15 s" for a chosen part, else the clip's length. */
    function partLabel(ref) {
        if (typeof ref.t0 === 'number' && typeof ref.t1 === 'number') {
            return `${fmtDur(ref.t0)}–${fmtDur(ref.t1)} · ${Math.round(ref.t1 - ref.t0)} s`;
        }
        if (ref.dur > CAROUSEL_MAX) return `first ${CAROUSEL_MAX} s of ${fmtDur(ref.dur)}`;
        return ref.dur ? fmtDur(ref.dur) : 'video';
    }
    const partOk = ref => {
        const len = typeof ref.t0 === 'number' && typeof ref.t1 === 'number' ? ref.t1 - ref.t0
            : Math.min(ref.dur || CAROUSEL_MAX, CAROUSEL_MAX);
        return len >= 3 && len <= CAROUSEL_MAX;
    };

    return {
        isLocal: LOCAL, onMac: ON_MAC, api: API, PREFIX, CAROUSEL_MAX,
        status, forTrip, forPage, tripSection, pageSection, dayStrip, assign, groupClips,
        grid, openPlayer, openRef, refFor, isVideoRef, clipIdOf, posterUrl, playUrl, fmtDur, partLabel, partOk
    };
})();
