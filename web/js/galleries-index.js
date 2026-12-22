/**
 * Galleries index (galleries.html): one tile per trip, grouped by year, each
 * opening that trip's photo gallery (gallery.html?trip=<id>&year=YYYY). Trip
 * list comes from trips/index.json; cover images are loaded lazily from each
 * trip's manifest as its tile scrolls into view (mirrors the China hub).
 */
(function () {
    'use strict';

    const BASE = '';
    // ?library=phone -> local-only mirror dataset under web/phone/ (never deployed)
    const PHONE_LIB = new URLSearchParams(location.search).get('library') === 'phone';
    const DATA_BASE = BASE + (PHONE_LIB ? 'phone/' : '');

    // Per-trip cover overrides (config/tile_covers.json → gallery_covers.json),
    // keyed by trip id. Trips without an entry auto-pick from their manifest.
    let COVERS = {};

    // Unfiltered index, kept so the non-trip toggle can re-render from source.
    let ALL_TRIPS = [];

    // Phone library only: curated cross-trip sets (tools/build_phone_categories.py)
    // shown under their own "Categories" tab instead of a year.
    let CATEGORIES = [];

    function applyNonTrip(trips) {
        return window.NonTrip ? window.NonTrip.filterTrips(trips) : trips;
    }

    function unlocked() {
        return window.Unlock ? window.Unlock.unlocked() : false;
    }

    // Mirror sidebar.js / gallery-page.js: strip the internal "YYYY:MM " /
    // "YYYY " folder prefix that isn't meant as a display label.
    function formatTripName(name) {
        return (name || '').replace(/^\d{4}[:\d]*\s+/, '');
    }

    function tripYear(trip) {
        const m = (trip.name || '').match(/^(\d{4})/);
        return m ? parseInt(m[1], 10)
                 : (trip.year || new Date(trip.dates.start).getFullYear());
    }

    function el(tag, cls, html) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (html != null) n.innerHTML = html;
        return n;
    }

    // Pick a cover photo from a trip manifest: prefer a landscape frame near the
    // middle of the trip, falling back to the first photo.
    function pickCover(photos) {
        if (!photos || !photos.length) return null;
        const landscape = photos.filter(p => !p.ar || p.ar >= 1.3);
        const pool = landscape.length ? landscape : photos;
        return pool[Math.floor(pool.length / 2)] || photos[0];
    }

    // Fetch a trip's manifest once its tile is near the viewport, then set the
    // cover image. One observer drives every tile.
    function makeCoverLoader() {
        const io = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                const card = entry.target;
                io.unobserve(card);
                loadCover(card);
            });
        }, { rootMargin: '200px' });
        return io;
    }

    async function loadCover(card) {
        const img = card.querySelector('.tile-img');
        const path = card.dataset.path;
        const tripId = card.dataset.tripId;
        if (!img) return;

        // Pinned cover from config wins, no manifest fetch needed.
        // Category tiles name their cover explicitly ({trip, id} from another trip).
        if (card.dataset.coverTrip) {
            img.src = Gallery.photoUrl({ trip: card.dataset.coverTrip, id: card.dataset.coverId }, 'display');
            return;
        }
        // The thumbnail first, then the mid-size copy (js/photo-load.js). The local phone
        // library has neither, so it keeps loading its display files.
        const show = ref => {
            if (PHONE_LIB || ref.trip.startsWith('phone-')) { img.src = Gallery.photoUrl(ref, 'display'); return; }
            PhotoLoad.cover(img, ref, { onError: Gallery.lockedCover });
            PhotoLoad.handOff(card, img, ref, card.querySelector('.tile-title').textContent);
        };

        const pinned = COVERS[tripId];
        if (pinned && pinned.src) { img.src = `${BASE}${pinned.src}`; return; }
        if (pinned && pinned.id) {
            show({ trip: pinned.trip || tripId, id: pinned.id });
            return;
        }

        if (!path) return;
        try {
            const res = await fetch(`${DATA_BASE}${path}/manifest.json?t=${Date.now()}`);
            if (!res.ok) throw new Error(`manifest ${res.status}`);
            const manifest = await res.json();
            const cover = pickCover(manifest.photos);
            if (!cover) { Gallery.lockedCover(img); return; }
            show({ trip: tripId, id: cover.id });
        } catch (e) {
            Gallery.lockedCover(img);
        }
    }

    function buildTile(trip) {
        const year = tripYear(trip);

        // Placeholder ("Photos pending") trip: visited but not edited yet, no gallery to
        // link to. Render the shared pending tile (matches china.js) — non-clickable.
        if (trip.pending) {
            const card = el('div', 'tile tile--pending');
            card.dataset.tripId = trip.id;
            card.innerHTML = `
                <div class="tile-inner">
                    <div class="tile-title">${formatTripName(trip.name)}</div>
                    <div class="pending-tag">Photos pending</div>
                </div>
            `;
            return card;
        }

        const href = `${BASE}gallery.html?trip=${encodeURIComponent(trip.id)}&year=${year}${PHONE_LIB ? '&library=phone' : ''}`;
        // Always the FULL (public + private) count, so a tile reads the same locked or
        // unlocked — matches the China hub, where sub-tiles carry the full count too.
        // photo_count is the public-only count (fallback for trips with no full figure).
        const n = trip.photo_count_all || trip.photo_count;
        const count = n ? `${n} photo${n === 1 ? '' : 's'}` : '';

        const card = el('a', 'tile');
        card.href = href;
        card.dataset.tripId = trip.id;
        card.dataset.path = trip.path;
        card.innerHTML = `
            <img class="tile-img" loading="lazy" alt="">
            ${trip.public === false ? '<div class="lock-badge"><i class="ico ico-lock"></i>Private</div>' : ''}
            <div class="tile-overlay">
                <div class="tile-title">${formatTripName(trip.name)}</div>
                <div class="tile-sub">${count}</div>
                ${trip.wip ? '<div class="tile-wip">More photos coming…</div>' : ''}
            </div>
        `;
        return card;
    }

    function buildCategoryTile(cat) {
        const card = el('a', 'tile');
        card.href = `${BASE}gallery.html?trip=${encodeURIComponent(cat.id)}&library=phone`;
        card.dataset.tripId = cat.id;
        if (cat.cover) {
            card.dataset.coverTrip = cat.cover.trip;
            card.dataset.coverId = cat.cover.id;
        }
        const n = cat.photo_count;
        card.innerHTML = `
            <img class="tile-img" loading="lazy" alt="">
            <div class="tile-overlay">
                <div class="tile-title">${cat.name}</div>
                <div class="tile-sub">${n} photo${n === 1 ? '' : 's'}</div>
            </div>
        `;
        return card;
    }

    // One section per category group ("China"), hidden unless the Categories
    // tab is selected.
    function renderCategories(app, io) {
        const groups = new Map();
        CATEGORIES.forEach(c => {
            const g = c.group || 'Categories';
            if (!groups.has(g)) groups.set(g, []);
            groups.get(g).push(c);
        });
        groups.forEach((cats, name) => {
            const section = el('div', 'gallery-year');
            section.dataset.catSection = '1';
            section.appendChild(el('div', 'section-head',
                `<h2>${name}</h2><span class="count">${cats.length} ${cats.length === 1 ? 'category' : 'categories'}</span>`));
            const grid = el('div', 'tiles tiles--dense');
            cats.forEach(c => {
                const tile = buildCategoryTile(c);
                grid.appendChild(tile);
                io.observe(tile);
            });
            section.appendChild(grid);
            app.appendChild(section);
        });
    }

    function render(trips) {
        const app = document.getElementById('galleries-app');
        if (!app) return;
        app.innerHTML = '';

        // A gallery whose every photo is blocked (people privacy) has nothing to show
        // at any tier; leave it out rather than render an empty padlock tile.
        // Pending placeholders are deliberately photo-less and stay.
        const hasPhotos = t => t.pending || (t.photo_count_all ?? t.photo_count ?? 1) > 0;
        const visible = trips.filter(t => (unlocked() || t.public !== false) && hasPhotos(t));
        if (!visible.length) {
            app.appendChild(el('p', 'gallery-empty', 'No galleries yet.'));
            return;
        }

        // Newest first: by year, then by start date within a year.
        visible.sort((a, b) => {
            const dy = tripYear(b) - tripYear(a);
            if (dy) return dy;
            // Trips with no photos yet close their year instead of opening the page.
            if (!!a.pending !== !!b.pending) return a.pending ? 1 : -1;
            return (b.dates.start || '').localeCompare(a.dates.start || '');
        });

        // Group into year sections.
        const byYear = new Map();
        visible.forEach(t => {
            const y = tripYear(t);
            if (!byYear.has(y)) byYear.set(y, []);
            byYear.get(y).push(t);
        });
        const years = [...byYear.keys()].sort((a, b) => b - a);

        // Year filter bar — "All" plus one button per year. Selecting a year
        // shows only that year's section; "All" restores everything.
        const yearbar = el('div', 'yearbar');
        const buttons = [];
        function select(value) {
            buttons.forEach(b => b.classList.toggle('active', b.dataset.year === value));
            app.querySelectorAll('[data-year-section]').forEach(sec => {
                sec.style.display = (value === 'all' || sec.dataset.yearSection === value) ? '' : 'none';
            });
            app.querySelectorAll('[data-cat-section]').forEach(sec => {
                sec.style.display = value === 'categories' ? '' : 'none';
            });
            // Kept in the hash so Back from a category gallery lands on the tab.
            history.replaceState(null, '', location.pathname + location.search +
                (value === 'all' ? '' : `#${value}`));
        }
        const tabs = [['all', 'All'], ...years.map(y => [String(y), String(y)])];
        if (CATEGORIES.length) tabs.push(['categories', 'Categories']);
        tabs.forEach(([val, label]) => {
            const btn = el('button', '', label);
            btn.type = 'button';
            btn.dataset.year = val;
            btn.addEventListener('click', () => select(val));
            buttons.push(btn);
            yearbar.appendChild(btn);
        });

        // Phone library only: a filter for the non-trip month buckets, sitting in
        // the same bar as the years so it reads as one of the site's filters
        // rather than a mode switch. "Active" (underlined) means the extra photos
        // are being shown, matching how a selected year looks. Re-renders from
        // ALL_TRIPS rather than reloading, so it behaves like the year buttons.
        if (window.NonTrip && window.NonTrip.active && window._hasNonTrip) {
            const nt = el('button', 'yearbar__toggle', 'Non-trip');
            nt.type = 'button';
            nt.classList.toggle('active', window.NonTrip.shown());
            nt.title = window.NonTrip.shown()
                ? 'Hide the photos that belong to no trip'
                : 'Also show the photos that belong to no trip';
            nt.addEventListener('click', () => {
                window.NonTrip.setShown(!window.NonTrip.shown());
                render(applyNonTrip(ALL_TRIPS));
            });
            yearbar.appendChild(nt);
        }
        app.appendChild(yearbar);

        const io = makeCoverLoader();
        years.forEach(year => {
            const group = byYear.get(year);
            const section = el('div', 'gallery-year');
            section.dataset.yearSection = String(year);
            section.appendChild(el('div', 'section-head',
                `<h2>${year}</h2><span class="count">${group.length} ${group.length === 1 ? 'trip' : 'trips'}</span>`));
            const grid = el('div', 'tiles tiles--dense');
            group.forEach(trip => {
                const tile = buildTile(trip);
                grid.appendChild(tile);
                if (!trip.pending) io.observe(tile);  // pending tiles have no cover to load
            });
            section.appendChild(grid);
            app.appendChild(section);
        });

        if (CATEGORIES.length) renderCategories(app, io);

        const wanted = location.hash.slice(1);
        select(buttons.some(b => b.dataset.year === wanted) ? wanted : 'all');
    }

    // Sticky year headings sit just below the sticky topnav — keep their offset
    // in sync with the topnav's actual height (changes between desktop/mobile).
    function syncTopnavHeight() {
        const nav = document.querySelector('.topnav');
        if (nav) {
            document.documentElement.style.setProperty('--topnav-h', `${nav.offsetHeight}px`);
        }
    }

    async function init() {
        const app = document.getElementById('galleries-app');
        if (!app) return;
        syncTopnavHeight();
        window.addEventListener('resize', syncTopnavHeight);
        app.innerHTML = '<p class="gallery-loading">Loading galleries…</p>';

        // Pinned per-trip covers (optional — auto-pick if the file is absent).
        try {
            const cRes = await fetch(`${BASE}collections/gallery_covers.json?t=${Date.now()}`);
            if (cRes.ok) COVERS = await cRes.json();
        } catch (e) { /* no overrides → auto-pick everywhere */ }

        if (PHONE_LIB) {
            try {
                const kRes = await fetch(`${DATA_BASE}categories/index.json?t=${Date.now()}`);
                // content-type guard: a missing file comes back as the HTML index
                if (kRes.ok && (kRes.headers.get('content-type') || '').includes('json')) {
                    CATEGORIES = ((await kRes.json()).categories || []).filter(c => c.photo_count);
                }
            } catch (e) { /* no categories built: no tab */ }
        }

        try {
            const res = await fetch(`${DATA_BASE}trips/index.json?t=${Date.now()}`);
            const data = await res.json();
            ALL_TRIPS = data.trips || [];
            render(applyNonTrip(ALL_TRIPS));
        } catch (e) {
            app.innerHTML = '<p class="gallery-empty">Could not load galleries.</p>';
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
