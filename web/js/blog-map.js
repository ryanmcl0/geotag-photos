/*
 * Blog map that follows the story.
 *
 * Each blog declares its trip slug(s) in config/blogs.json (window.BLOG.trips). On a wide screen the map stays
 * beside the text: the route draws itself up to the point the reader has reached, the camera moves to each day as
 * it starts, and a card names the day. On narrower screens it stays at the top of the post and draws once.
 *
 * route.geojson has no times and its pieces are not in order, so the timing comes from the photos: each piece is
 * dated by the photos taken along it (BlogRoute.build), and the reader's place in the story by the photos in the
 * text around them. Everything used here is already public on the trip's own map (route.geojson, manifest.json).
 *
 * Scroll-zoom is enabled only while the cursor is over the map, so trackpad zoom works on hover but never hijacks
 * page scrolling once the pointer leaves.
 */
(function (root) {
    'use strict';
    const HOUR = 3600e3, DAY = 24 * HOUR;
    const RAD = Math.PI / 180;
    const km = (a, b) => {
        const x = (b[1] - a[1]) * RAD * Math.cos((a[0] + b[0]) / 2 * RAD), y = (b[0] - a[0]) * RAD;
        return Math.sqrt(x * x + y * y) * 6371;
    };
    const median = v => { const s = v.slice().sort((a, b) => a - b); return s[s.length >> 1]; };

    // Longest run of items whose times never go backwards: drops the odd photo with a wrong clock.
    function inOrder(items) {
        const best = items.map(() => 1), prev = items.map(() => -1);
        let end = 0;
        for (let i = 0; i < items.length; i++) {
            for (let j = 0; j < i; j++) if (items[j].t <= items[i].t && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j; }
            if (best[i] > best[end]) end = i;
        }
        const out = [];
        for (let i = items.length ? end : -1; i >= 0; i = prev[i]) out.unshift(items[i]);
        return out;
    }

    /** geo: a route.geojson; photos: [{t, ll}]. → [{pts: [[lat, lon]…], t: [ms…]}], each dated along its length. */
    function build(geos, photos) {
        const pieces = [];
        geos.forEach(geo => (geo.features || [geo]).forEach(f => {
            const g = f.geometry || f;
            const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
            lines.forEach(c => {
                const pts = [];
                c.forEach((p, i) => {
                    const ll = [p[1], p[0]];
                    if (!pts.length || i === c.length - 1 || km(pts[pts.length - 1], ll) > 0.25) pts.push(ll);
                });
                if (pts.length > 1) pieces.push({ pts, hits: [] });
            });
        }));
        // each photo belongs to the road it was taken on: every piece that runs along it, as a whole-trip track and
        // a single day's track often cover the same road
        photos.forEach(ph => {
            const near = [];
            pieces.forEach(pc => {
                let at = -1, bd = 4;       // km
                for (let i = 0; i < pc.pts.length; i++) {
                    const q = pc.pts[i];
                    if (Math.abs(q[0] - ph.ll[0]) > 0.05) continue;
                    const d = km(q, ph.ll);
                    if (d < bd) { bd = d; at = i; }
                }
                if (at >= 0) near.push({ pc, i: at, d: bd });
            });
            const best = Math.min(...near.map(n => n.d));
            near.filter(n => n.d <= best + 0.6).forEach(n => n.pc.hits.push({ i: n.i, t: ph.t }));
        });
        pieces.forEach(pc => {
            if (!pc.hits.length) return;
            const along = [0];
            for (let i = 1; i < pc.pts.length; i++) along.push(along[i - 1] + km(pc.pts[i - 1], pc.pts[i]));
            // a road driven twice collects both drives: keep the busiest stretch of days its length could take
            const span = DAY * Math.max(1.5, along[along.length - 1] / 200);
            const mid = pc.hits.map(h => h.t).sort((a, b) => a - b);
            let top = mid[0], most = 0;
            mid.forEach(t => { const n = mid.filter(u => u >= t && u < t + span).length; if (n > most) { most = n; top = t; } });
            const near = pc.hits.filter(h => h.t >= top && h.t < top + span).sort((a, b) => a.i - b.i);
            const marks = inOrder(near);
            const PACE = HOUR / 60;        // beyond the first and last photo: about 60 km/h
            pc.t = pc.pts.map((_, i) => {
                const b = marks.findIndex(m => m.i >= i);
                if (b === 0) return marks[0].t - (along[marks[0].i] - along[i]) * PACE;
                if (b < 0) { const l = marks[marks.length - 1]; return l.t + (along[i] - along[l.i]) * PACE; }
                const a = marks[b - 1], z = marks[b], len = along[z.i] - along[a.i];
                return a.t + (z.t - a.t) * (len ? (along[i] - along[a.i]) / len : 1);
            });
        });
        // pieces nobody photographed: dated from whichever dated road they join
        const dated = pieces.filter(p => p.t);
        const whenNear = ll => {
            let bd = Infinity, t = null;
            dated.forEach(p => p.pts.forEach((q, i) => { const d = km(q, ll); if (d < bd) { bd = d; t = p.t[i]; } }));
            return t;
        };
        pieces.filter(p => !p.t).forEach(p => {
            if (!dated.length) return;
            const a = whenNear(p.pts[0]), z = whenNear(p.pts[p.pts.length - 1]);
            const lo = Math.min(a, z), hi = Math.max(a, z, lo + 1);
            p.t = p.pts.map((_, i) => lo + (Math.min(hi, lo + DAY) - lo) * i / (p.pts.length - 1));
            p.guessed = true;
        });
        return pieces.filter(p => p.t).map(p => ({ pts: p.pts, t: p.t, guessed: !!p.guessed }));
    }

    /** The parts of the dated route inside [t0, t1]; all of it if that leaves next to nothing. */
    function within(route, t0, t1) {
        const out = [];
        route.forEach(p => {
            let run = null;
            p.pts.forEach((ll, i) => {
                if (p.t[i] >= t0 && p.t[i] <= t1) {
                    if (!run) out.push(run = { pts: [], t: [] });
                    run.pts.push(ll); run.t.push(p.t[i]);
                } else run = null;
            });
        });
        const n = out.reduce((s, p) => s + p.pts.length, 0);
        return n > 20 ? out.filter(p => p.pts.length > 1) : route;
    }

    /**
     * Where the car is at time t, given roughly where the story is (ll, from the photos either side of the reader):
     * the road being driven then that passes nearest to it, or ll itself when none does. The photos decide, so a
     * road driven twice, or a piece dated by guesswork, can't throw the marker across the country.
     */
    function carAt(route, t, ll) {
        let best = null, bd = 40;          // km
        route.forEach(p => {
            const n = p.t.length - 1;
            if (p.t[0] > t + HOUR || p.t[n] < t - HOUR) return;
            let lo = 0, hi = n;
            while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p.t[m] <= t) lo = m; else hi = m - 1; }
            const d = km(p.pts[lo], ll);
            if (d < bd) { bd = d; best = p.pts[lo]; }
        });
        return best || ll;
    }

    root.BlogRoute = { build, within, inOrder, carAt, median, km };
    if (typeof document === 'undefined') return;

    // ───────────────────────────────────────────────────────────────── page
    const BLOG = window.BLOG || {};
    const trips = Array.isArray(BLOG.trips) ? BLOG.trips : [];
    const fig = document.getElementById('blog-trip-map-wrap');
    const el = document.getElementById('blog-trip-map');
    const wrap = document.querySelector('.blog-wrap');
    const article = document.getElementById('blog');
    if (!el || !fig || !trips.length || typeof L === 'undefined') { if (fig) fig.remove(); return; }

    const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const wide = matchMedia('(min-width: 1100px)');
    const HIDE_KEY = 'blogMapHidden';
    let hidden = false;
    try { hidden = localStorage.getItem(HIDE_KEY) === '1'; } catch (e) { /* storage off */ }

    const json = url => fetch(`${url}?t=${Date.now()}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const unlocked = () => !!(window.Unlock && Unlock.unlocked());

    // blog.js may still be fetching the complete post: its photo grids come first.
    Promise.resolve(window.BLOG_READY).then(() => Promise.all(trips.map(async slug => ({
        slug,
        geo: await json(`/trips/${slug}/route.geojson`),
        man: (unlocked() && await json(`/trips/${slug}/manifest.all.json`)) || await json(`/trips/${slug}/manifest.json`)
    })))).then(start);

    function start(data) {
        const geos = data.map(d => d.geo).filter(Boolean);
        if (!geos.length) { fig.remove(); return; }

        const where = new Map(), shots = [];
        data.forEach(d => ((d.man && d.man.photos) || []).forEach(p => {
            const t = Date.parse(p.timestamp);
            if (!isFinite(t) || !isFinite(p.lat) || !isFinite(p.lon)) return;
            const s = { t, ll: [p.lat, p.lon] };
            where.set(d.slug + '/' + p.id, s);
            shots.push(s);
        }));

        // The story in order: every photo block that can be placed, and every day heading.
        const stops = [], days = [];
        const sections = (window.I18N && I18N.lang === 'zh' && BLOG.sections_zh) || BLOG.sections || [];
        const grids = [...article.querySelectorAll('.blog-grid')];
        let g = 0;
        sections.filter(s => s.type === 'photos').forEach(sec => {
            const node = grids[g++];
            const found = sec.photos.map(p => where.get(p.trip + '/' + p.id)).filter(Boolean);
            if (!node || !found.length) return;
            stops.push({ node, t: median(found.map(s => s.t)), ll: [median(found.map(s => s.ll[0])), median(found.map(s => s.ll[1]))] });
        });
        const good = inOrder(stops);
        article.querySelectorAll('.day-strip').forEach(node => days.push({
            node,
            name: (node.querySelector('.day-eyebrow') || {}).textContent || '',
            title: ((node.querySelector('.day-title') || {}).textContent || '').trim(),
            km: (node.querySelector('.day-km') || {}).textContent || '',
            stops: []
        }));
        good.forEach(s => {
            const d = days.filter(x => x.node.compareDocumentPosition(s.node) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
            if (d) d.stops.push(s);
        });

        let route = build(geos, shots);
        const follow = good.length > 2 && route.length > 0;
        if (follow) route = within(route, good[0].t - DAY / 2, good[good.length - 1].t + DAY / 2);
        const lines = route.length ? route.map(p => p.pts)
            : geos.flatMap(x => (x.features || []).map(f => f.geometry.coordinates.map(c => [c[1], c[0]])));

        // ── map ──
        const coarse = matchMedia('(pointer: coarse)').matches;   // one-finger drag must scroll the article
        const map = L.map(el, { scrollWheelZoom: false, zoomControl: false, dragging: !coarse, zoomSnap: 0.25, preferCanvas: true });
        L.control.zoom({ position: 'topright' }).addTo(map);
        // Esri imagery + place names: keyless, the same pair as the main map
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            { attribution: 'Tiles © Esri', maxZoom: 17, className: 'story-tiles' }).addTo(map);
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
            { maxZoom: 17, pane: 'overlayPane', opacity: 0.85 }).addTo(map);
        el.addEventListener('mouseenter', () => map.scrollWheelZoom.enable());
        el.addEventListener('mouseleave', () => map.scrollWheelZoom.disable());

        const all = L.latLngBounds(lines.flat());
        map.fitBounds(all, { padding: [26, 26], maxZoom: 12, animate: false });
        L.polyline(lines, { color: '#fff', weight: 2, opacity: 0.65, interactive: false }).addTo(map);
        const glow = L.polyline([], { color: '#e11d48', weight: 9, opacity: 0.25, interactive: false }).addTo(map);
        const done = L.polyline([], { color: '#ff3b63', weight: 3.5, opacity: 1, interactive: false }).addTo(map);
        const dot = L.marker(lines[0][0], { interactive: false, keyboard: false, opacity: 0,
            icon: L.divIcon({ className: 'story-dot', html: '<i></i>', iconSize: [18, 18] }) }).addTo(map);

        if (!follow) { done.setLatLngs(lines); glow.setLatLngs(lines); return; }

        // Every road point in time order, for "where is the car now".
        const flat = [];
        route.forEach(p => p.pts.forEach((ll, i) => flat.push({ t: p.t[i], ll })));
        flat.sort((a, b) => a.t - b.t);
        const T0 = Math.min(flat[0].t, good[0].t), T1 = Math.max(flat[flat.length - 1].t, good[good.length - 1].t);

        function draw(T) {
            const part = [];
            route.forEach(p => {
                if (p.t[0] > T) return;
                let n = p.pts.length;
                if (p.t[n - 1] > T) { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p.t[m] <= T) lo = m; else hi = m - 1; } n = lo + 1; }
                if (n > 1) part.push(n === p.pts.length ? p.pts : p.pts.slice(0, n));
            });
            done.setLatLngs(part);
            glow.setLatLngs(part);
        }

        // ── narrow screens: the map sits at the top and draws the whole trip once ──
        let drewOnce = false;
        function playOnce() {
            if (drewOnce) return;
            drewOnce = true;
            dot.setOpacity(0);
            if (REDUCED) { draw(Infinity); return; }
            const t0 = performance.now(), ms = 4500, n = flat.length - 1;
            (function step(now) {
                if (storyOn()) return;
                const k = Math.max(0, Math.min(1, (now - t0) / ms));   // a frame can be stamped just before t0
                draw(k < 1 ? flat[Math.round(n * k)].t : Infinity);
                if (k < 1) requestAnimationFrame(step);
            })(t0);
        }

        // ── wide screens ──
        const storyOn = () => wide.matches && !hidden;
        const card = document.createElement('div');
        card.className = 'story-card';
        card.innerHTML = '<div class="story-day"></div><div class="story-title"></div><div class="story-bar"><i></i></div>';
        fig.appendChild(card);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'story-toggle';
        btn.addEventListener('click', () => {
            hidden = !hidden;
            try { localStorage.setItem(HIDE_KEY, hidden ? '1' : '0'); } catch (e) { /* storage off */ }
            const keep = readingPoint();
            layout();
            if (keep) scrollTo({ top: scrollY + keep.node.getBoundingClientRect().top - keep.top, behavior: 'instant' });
        });
        wrap.appendChild(btn);
        // what the reader is looking at, so hiding or showing the map never loses their place
        function readingPoint() {
            const node = [...article.children].find(n => n.getBoundingClientRect().bottom > 120);
            return node ? { node, top: node.getBoundingClientRect().top } : null;
        }

        let day = null, shownT = null, want = null, dotLL = null, raf = 0;
        // The reader's place in the story: a time, and roughly where on the map.
        function placeAt() {
            const y = innerHeight * 0.55;              // the reader's eye line
            let a = null, b = null;
            for (const s of good) {
                const r = s.node.getBoundingClientRect(), mid = r.top + Math.min(r.height / 2, innerHeight * 0.4);
                if (mid <= y) a = { s, mid }; else { b = { s, mid }; break; }
            }
            const last = good[good.length - 1];
            if (!a) return { t: good[0].t, ll: good[0].ll };
            if (!b) return { t: a.s === last && y - a.mid > innerHeight * 0.4 ? T1 : a.s.t, ll: a.s.ll };
            const k = (y - a.mid) / Math.max(1, b.mid - a.mid), mix = (u, v) => u + (v - u) * k;
            return { t: mix(a.s.t, b.s.t), ll: [mix(a.s.ll[0], b.s.ll[0]), mix(a.s.ll[1], b.s.ll[1])] };
        }
        function onScroll() {
            if (!storyOn()) return;
            want = placeAt();
            const cut = innerHeight * 0.55;
            const now = days.filter(d => d.node.getBoundingClientRect().top <= cut).pop() || null;
            if (now !== day || shownT === null) { day = now; camera(); }
            if (!raf) raf = requestAnimationFrame(tick);
        }
        function tick() {
            raf = 0;
            if (!storyOn()) return;
            // glide towards the reader's place; long jumps (day chips) catch up quickly
            const first = shownT === null, gap = first ? 0 : want.t - shownT;
            shownT = first || REDUCED || Math.abs(gap) < 60e3 ? want.t : shownT + gap * 0.14;
            draw(shownT);
            const to = carAt(route, want.t, want.ll);
            dotLL = first || !dotLL || REDUCED || km(dotLL, to) < 0.2 ? to
                : [dotLL[0] + (to[0] - dotLL[0]) * 0.14, dotLL[1] + (to[1] - dotLL[1]) * 0.14];
            dot.setLatLng(dotLL);
            dot.setOpacity(1);
            card.querySelector('.story-bar i').style.transform = `scaleX(${Math.max(0, Math.min(1, (shownT - T0) / (T1 - T0)))})`;
            if (shownT !== want.t || dotLL !== to) raf = requestAnimationFrame(tick);
        }
        // The camera: the whole trip before the first day, then each day's stretch of road.
        function camera() {
            card.querySelector('.story-day').textContent = day ? [day.name, day.km].filter(Boolean).join(' · ') : 'The route';
            card.querySelector('.story-title').textContent = day ? day.title : '';
            let b = all;
            if (day && day.stops.length) {
                const lo = day.stops[0].t - 2 * HOUR, hi = day.stops[day.stops.length - 1].t + 2 * HOUR;
                const pts = day.stops.map(s => s.ll).concat(flat.filter(p => p.t >= lo && p.t <= hi).map(p => p.ll));
                b = L.latLngBounds(pts);
            } else if (day) return;                    // a day with nothing to place: stay where we are
            const opts = { paddingTopLeft: [34, 44], paddingBottomRight: [34, 150], maxZoom: 10.5 };
            if (REDUCED || shownT === null) map.fitBounds(b, { ...opts, animate: false });
            else map.flyToBounds(b, { ...opts, duration: 1.6 });
        }

        function layout() {
            const on = storyOn();
            document.body.classList.toggle('has-story', on);
            document.body.classList.toggle('story-hidden', wide.matches && hidden);
            btn.textContent = hidden ? 'Show map' : 'Hide map';
            map.invalidateSize({ animate: false });
            if (on) { shownT = null; onScroll(); }
            else { day = null; dot.setOpacity(0); map.fitBounds(all, { padding: [26, 26], maxZoom: 12, animate: false }); if (drewOnce) draw(Infinity); else watch.observe(el); }
        }
        const watch = new IntersectionObserver(es => { if (es[0].isIntersecting && !storyOn()) { watch.disconnect(); playOnce(); } }, { threshold: 0.4 });
        addEventListener('scroll', onScroll, { passive: true });
        addEventListener('resize', () => { map.invalidateSize({ animate: false }); onScroll(); });
        wide.addEventListener('change', layout);
        // photos above the reader finding their size moves the page without a scroll
        if (window.ResizeObserver) new ResizeObserver(() => onScroll()).observe(article);
        layout();
    }
})(typeof window === 'undefined' ? globalThis : window);
