/**
 * Trip gallery page (gallery.html): renders one trip's photos as a justified
 * grid + lightbox, reusing the shared Gallery component. Photos come straight
 * from the trip manifest; aspect ratios ('ar') are baked into the manifest, with
 * a client-side measuring fallback if any are missing.
 */
(function () {
    'use strict';

    function checkAllAccess() {
        return document.cookie.split(';').some(c => {
            const t = c.trim();
            return t.startsWith('all_access_ui=') && t.length > 'all_access_ui='.length;
        });
    }

    // Mirror sidebar.js: strip the internal "YYYY:MM " / "YYYY " folder prefix.
    function formatTripName(name) {
        return (name || '').replace(/^\d{4}[:\d]*\s+/, '');
    }

    function formatDateRange(start, end) {
        const opts = { year: 'numeric', month: 'short', day: 'numeric' };
        try {
            const s = new Date(start).toLocaleDateString('en-US', opts);
            if (!end || end === start) return s;
            const e = new Date(end).toLocaleDateString('en-US', opts);
            return `${s} – ${e}`;
        } catch (e) {
            return '';
        }
    }

    function tripYear(trip) {
        if (VIEW_CONFIG.year) return VIEW_CONFIG.year;
        const m = (trip.name || '').match(/^(\d{4})/);
        return m ? parseInt(m[1], 10) : (trip.year || new Date(trip.dates.start).getFullYear());
    }

    function formatDateBanner(dateStr) {
        // Photos without a timestamp group under an explicit label rather than
        // rendering a blank banner.
        if (!dateStr) return 'Undated';
        try {
            return new Date(dateStr + 'T00:00:00Z').toLocaleDateString('en-US', {
                weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
            });
        } catch (e) {
            return dateStr;
        }
    }

    // Photos are already sorted chronologically; split into contiguous per-day
    // groups and render each as its own justified grid with a date banner above
    // it. Single-day trips fall back to one flat grid (a lone banner is noise).
    function renderByDate(container, photos, opts) {
        container.innerHTML = '';
        if (!photos.length) {
            const empty = document.createElement('p');
            empty.className = 'gallery-empty';
            empty.textContent = (opts && opts.emptyText) || 'No photos yet.';
            container.appendChild(empty);
            return;
        }

        // Category photos group by the trip they came from rather than by day.
        let groups = [];
        for (const p of photos) {
            const key = p.group || p.date;
            const last = groups[groups.length - 1];
            if (last && last.key === key) last.photos.push(p);
            else groups.push({ key, label: p.group || formatDateBanner(p.date), photos: [p] });
        }

        // Trips whose raw footage sits in "Day N [Regions] A - B" folders group
        // by those days instead: "Day 3 · Jinchang → Jiayuguan", with the date.
        const dayGroups = dayGrouping(photos, opts);
        if (dayGroups) groups = dayGroups;

        if (groups.length < 2) {
            Gallery.renderGrid(container, photos, opts);
            return;
        }

        // One shared nav so the lightbox's arrows run through every section in
        // page order, not just the clicked day's photos.
        const nav = Gallery.createNav();
        // The trip's videos (localhost only, footage-site.js): each day's under its banner.
        const videos = opts && opts.videos && opts.videos.clips.length && window.FootageSite
            ? FootageSite.assign(opts.videos.clips, groups) : null;
        groups.forEach(g => {
            const banner = document.createElement('div');
            banner.className = 'gallery-date-banner';
            banner.innerHTML =
                `<span class="gallery-date-label"></span>` +
                (g.date ? `<span class="gallery-date-when"></span>` : '') +
                `<span class="gallery-date-count">${g.photos.length} photo${g.photos.length === 1 ? '' : 's'}</span>`;
            banner.firstChild.textContent = g.label;
            if (g.date) banner.querySelector('.gallery-date-when').textContent = g.date;
            if (g.dayN) banner.id = `day-${g.dayN}`;
            // banner + its photos in one section: the banner sticks under the
            // filter bar while its photos scroll, and the next day's takes over
            const section = document.createElement('section');
            section.className = 'gallery-day';
            section.appendChild(banner);
            makeJumpable(banner);
            container.appendChild(section);
            const dayVideos = videos && videos.get(g);
            if (dayVideos && dayVideos.length) section.appendChild(FootageSite.dayStrip(dayVideos, opts.videos.slug));
            const sub = document.createElement('div');
            section.appendChild(sub);
            Gallery.renderGrid(sub, g.photos, Object.assign({}, opts, { nav }));
        });
    }

    function dayGrouping(photos, opts) {
        if (!window.TripDays || photos.some(p => p.group)) return null;
        const { days, rest } = TripDays.group(photos, p => p.folder);
        if (days.length < 2 && !(days.length && rest.length)) return null;
        const dates = (opts && opts.dayDates) || {};
        const out = days.map(g => ({
            key: 'day' + g.n,
            dayN: g.n,
            label: g.info.label,
            date: [formatDateBanner(dates[g.n] || g.date), g.info.regions.join(', ')].filter(Boolean).join(' · '),
            first: g.photos[0].timestamp || '',
            photos: g.photos
        }));
        // Photos outside any day folder keep their date banners, in time order.
        rest.forEach(p => {
            const key = 'date' + p.date;
            let g = out.find(x => x.key === key);
            if (!g) out.push(g = { key, label: formatDateBanner(p.date), first: p.timestamp || '', photos: [] });
            g.photos.push(p);
        });
        if (rest.length) out.sort((a, b) => a.first.localeCompare(b.first));
        return out;
    }

    // Hand-picked highlight photos (web/collections/gallery_highlights.json,
    // curated with tools/gallery_highlights_picker.py) shown above the
    // chronological flow. Only ids present in the loaded manifest render, so a
    // locked visitor never sees a private highlight.
    async function loadHighlights(tripId, photos) {
        try {
            const base = VIEW_CONFIG.basePath || '';
            const res = await fetch(`${base}collections/gallery_highlights.json?t=${Date.now()}`);
            if (!res.ok) return [];
            const ids = (await res.json())[tripId] || [];
            const byId = new Map(photos.map(p => [p.id, p]));
            return ids.map(id => byId.get(id)).filter(Boolean);
        } catch (e) {
            return [];
        }
    }

    // ── Day jump menu ──────────────────────────────────────────────────────
    // Every section heading (Highlights, each day) is also a button: it opens a
    // list of all the sections on the page (as currently filtered) and choosing
    // one scrolls there, its heading landing pinned under the filter bar.
    let dayMenu = null;

    function makeJumpable(banner) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gallery-day-btn';
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.title = 'Jump to another day';
        while (banner.firstChild) btn.appendChild(banner.firstChild);
        const chev = document.createElement('span');
        chev.className = 'gallery-day-chev';
        chev.setAttribute('aria-hidden', 'true');
        chev.textContent = '▾';
        btn.appendChild(chev);
        banner.appendChild(btn);
        btn.addEventListener('click', e => {
            e.stopPropagation();
            if (dayMenu && dayMenu.owner === btn) closeDayMenu(true);
            else openDayMenu(btn, banner);
        });
        btn.addEventListener('keydown', e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); openDayMenu(btn, banner); }
        });
    }

    function closeDayMenu(refocus) {
        if (!dayMenu) return;
        const { el, owner, cleanup } = dayMenu;
        dayMenu = null;
        cleanup();
        el.remove();
        owner.setAttribute('aria-expanded', 'false');
        if (refocus) owner.focus();
    }

    function jumpTo(section) {
        const view = document.getElementById('gallery-view');
        if (!view) return;
        // land with the section's heading in its pinned spot: under the filter
        // bar for days (the bar is pinned by then), at the very top for the
        // Highlights, which come before the bar
        const under = section.classList.contains('gallery-highlights-section') ? 0
            : (parseFloat(getComputedStyle(view).getPropertyValue('--kindbar-h')) || 0);
        view.scrollTop = Math.max(0, section.offsetTop - under);
    }

    function openDayMenu(btn, banner) {
        closeDayMenu(false);
        const view = document.getElementById('gallery-view');
        const sections = [...document.querySelectorAll('#gallery-grid section.gallery-day')];
        if (!sections.length) return;
        const current = banner.closest('section.gallery-day');
        const menu = document.createElement('div');
        menu.className = 'gallery-day-menu';
        menu.setAttribute('role', 'menu');
        const items = sections.map(sec => {
            const b = sec.querySelector('.gallery-date-banner');
            const txt = sel => { const n = b && b.querySelector(sel); return n ? n.textContent : ''; };
            const it = document.createElement('button');
            it.type = 'button';
            it.className = 'gallery-day-item' + (sec === current ? ' current' : '');
            it.setAttribute('role', 'menuitem');
            if (sec === current) it.setAttribute('aria-current', 'true');
            const l = document.createElement('span');
            l.className = 'gallery-day-item-label';
            l.textContent = txt('.gallery-date-label');
            const sub = document.createElement('span');
            sub.className = 'gallery-day-item-sub';
            sub.textContent = [txt('.gallery-date-when'), txt('.gallery-date-count')].filter(Boolean).join(' · ');
            it.append(l, sub);
            it.addEventListener('click', e => {
                e.stopPropagation();
                closeDayMenu(false);
                jumpTo(sec);
                const nb = sec.querySelector('.gallery-day-btn');
                if (nb) nb.focus({ preventScroll: true });
            });
            menu.appendChild(it);
            return it;
        });
        document.body.appendChild(menu);
        const r = banner.getBoundingClientRect();
        const width = Math.min(440, r.width, window.innerWidth - 16);
        menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
        menu.style.top = `${r.bottom + 4}px`;
        menu.style.width = `${width}px`;
        menu.style.maxHeight = `${Math.max(160, window.innerHeight - r.bottom - 16)}px`;
        const cur = items[sections.indexOf(current)] || items[0];
        cur.scrollIntoView({ block: 'nearest' });
        cur.focus({ preventScroll: true });

        const onKey = e => {
            const i = items.indexOf(document.activeElement);
            if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeDayMenu(true); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)].focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, i - 1)].focus(); }
            else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
            else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
            else if (e.key === 'Tab') closeDayMenu(false);
        };
        const onDown = e => { if (!menu.contains(e.target) && !btn.contains(e.target)) closeDayMenu(false); };
        const onScroll = () => closeDayMenu(false);
        const onResize = () => closeDayMenu(false);
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('pointerdown', onDown, true);
        if (view) view.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onResize);
        btn.setAttribute('aria-expanded', 'true');
        dayMenu = {
            el: menu, owner: btn, cleanup: () => {
                document.removeEventListener('keydown', onKey, true);
                document.removeEventListener('pointerdown', onDown, true);
                if (view) view.removeEventListener('scroll', onScroll);
                window.removeEventListener('resize', onResize);
            }
        };
    }

    function renderHighlights(container, photos) {
        const banner = document.createElement('div');
        banner.className = 'gallery-date-banner gallery-highlights-banner';
        banner.innerHTML =
            `<span class="gallery-date-label">✦ Highlights</span>` +
            `<span class="gallery-date-count">${photos.length} photo${photos.length === 1 ? '' : 's'}</span>`;
        // own section so the line pins under the filter bar while the
        // highlights scroll, then gives way to the days
        const section = document.createElement('section');
        section.className = 'gallery-day gallery-highlights-section';
        section.appendChild(banner);
        makeJumpable(banner);
        container.appendChild(section);
        const sub = document.createElement('div');
        sub.className = 'gallery-highlights-grid';
        section.appendChild(sub);
        Gallery.renderGrid(sub, photos);
        return section;
    }

    // ── Landing on one photo ───────────────────────────────────────────────
    // gallery.html?trip=<slug>&photo=<id> opens at that photo, outlined, with the
    // ones taken around it on either side (posts.js links here from a post's photo).
    // With &view=full (what a link to the photo itself turns into, see gallery.html) it opens full screen.
    const asked = new URLSearchParams(location.search);
    const wantedId = asked.get('photo');
    const fullScreen = !!wantedId && !!VIEW_CONFIG.tripId && asked.get('view') === 'full' && !wantedId.startsWith('video:');

    // Whether the photo loads is also the answer to whether this visitor may see it.
    const linked = { trip: VIEW_CONFIG.tripId, id: wantedId };
    const probe = new Image();
    const maySee = !fullScreen ? Promise.resolve(false) : new Promise(resolve => {
        probe.onload = () => resolve(true);
        probe.onerror = () => resolve(false);
        probe.src = Gallery.photoUrl(linked, 'display');
    });

    /** Full screen on the linked photo: in its gallery, so the arrows go on through the trip, or by itself
     *  when it isn't in there (a public photo of a private trip). */
    async function openLinked() {
        const sel = `#gallery-grid .photo-cell[data-trip="${CSS.escape(linked.trip)}"][data-id="${CSS.escape(linked.id)}"]`;
        const cell = [...document.querySelectorAll(sel)].pop();     // the day it is in, rather than Highlights
        if (cell) cell.openPhoto({ instant: true });
        else if (await maySee) {
            const ar = +(probe.naturalWidth / probe.naturalHeight).toFixed(3);
            Gallery.openLightbox([{ ...linked, ar }], 0, { instant: true });
        }
        Gallery.uncover();
    }

    function landOn(grid, flow, trip, id) {
        const view = document.getElementById('gallery-view');
        const sel = `.photo-cell[data-trip="${CSS.escape(trip)}"][data-id="${CSS.escape(id)}"]`;
        // a video sits in its day's closed strip, or only in the trip's Videos section: open that one
        const section = id.startsWith('video:') && window.FootageSite
            ? [...flow.querySelectorAll('.footage-strip'), ...grid.querySelectorAll('.footage-master')]
                .find(d => d.clipIds && d.clipIds.has(FootageSite.clipIdOf({ id })))
            : null;
        if (!view || !(section || flow.querySelector(sel))) return false;
        if (section) section.open = true;
        // a rule, not a class: every relayout rebuilds the cells
        const ring = document.createElement('style');
        ring.textContent = `.gallery-view ${sel}{outline:3px solid #fbbf24;outline-offset:2px}`;
        if (!fullScreen) document.head.appendChild(ring);
        const place = () => {
            const cell = (section || flow).querySelector(sel) || section;
            if (!cell) return;
            const c = cell.getBoundingClientRect(), v = view.getBoundingClientRect();
            view.scrollTop += c.top - v.top - (v.height - c.height) / 2;
        };
        place();
        // Sections that load late (videos, reels) and relayouts move it: keep it
        // centred until the visitor takes over.
        if (window.ResizeObserver) {
            const hold = new ResizeObserver(place);
            const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
            const release = () => {
                hold.disconnect();
                events.forEach(t => window.removeEventListener(t, release, true));
            };
            hold.observe(grid);
            events.forEach(t => window.addEventListener(t, release, { capture: true, passive: true }));
            setTimeout(release, 6000);
        }
        return true;
    }

    function setInfo(name, dates, count) {
        const nameEl = document.getElementById('trip-name');
        const dateEl = document.getElementById('trip-dates');
        const countEl = document.getElementById('photo-count');
        if (nameEl) nameEl.textContent = name;
        if (dateEl) dateEl.textContent = dates || '';
        if (countEl) countEl.textContent = count || '';
    }

    // Built posts per trip (web/collections/trip_blogs.json, from build_blogs.py).
    // Gated posts are only offered to unlocked visitors.
    async function loadTripBlogs(tripId) {
        try {
            const res = await fetch(`${VIEW_CONFIG.basePath || ''}collections/trip_blogs.json?t=${Date.now()}`);
            if (!res.ok) return [];
            const blogs = (await res.json())[tripId] || [];
            return blogs.filter(b => b.public || checkAllAccess());
        } catch (e) {
            return [];
        }
    }

    // Trip summary (web/collections/gallery_descriptions.json) between the title
    // and the links; blank lines in the text split paragraphs. Trips without one
    // show nothing.
    async function renderDescription(el, tripId) {
        let text = '';
        try {
            const res = await fetch(`${VIEW_CONFIG.basePath || ''}collections/gallery_descriptions.json?t=${Date.now()}`);
            if (res.ok) text = (await res.json())[tripId] || '';
        } catch (e) { /* no summary */ }
        el.replaceChildren(...text.split(/\n\s*\n/).filter(s => s.trim()).map(s => {
            const p = document.createElement('p');
            p.textContent = s.trim();
            return p;
        }));
        el.hidden = !el.childElementCount;
    }

    // Watermark-style trip dates, e.g. "13 Jul – 3 Aug 2026". Trips longer than
    // two months (city year-buckets) read as months only: "Dec 2016 – Jan 2018".
    function formatWatermarkDates(start, end) {
        const s = new Date(start + 'T00:00:00Z');
        const e = new Date((end || start) + 'T00:00:00Z');
        if (isNaN(s) || isNaN(e)) return '';
        // Fixed names: en-GB's short September is "Sept", which breaks the rhythm.
        const mon = d => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug',
            'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
        const day = d => d.getUTCDate();
        const yr = d => d.getUTCFullYear();
        if ((e - s) / 86400000 > 62) {
            return yr(s) === yr(e) ? `${mon(s)} – ${mon(e)} ${yr(e)}`
                : `${mon(s)} ${yr(s)} – ${mon(e)} ${yr(e)}`;
        }
        if (+s === +e) return `${day(s)} ${mon(s)} ${yr(s)}`;
        if (yr(s) !== yr(e)) return `${day(s)} ${mon(s)} ${yr(s)} – ${day(e)} ${mon(e)} ${yr(e)}`;
        if (s.getUTCMonth() !== e.getUTCMonth()) return `${day(s)} ${mon(s)} – ${day(e)} ${mon(e)} ${yr(e)}`;
        return `${day(s)}–${day(e)} ${mon(s)} ${yr(s)}`;
    }

    // Regions visited (web/collections/gallery_regions.json, curated in
    // config/gallery_regions.json). Fully private trips' regions live in the
    // gated .all file, fetched only for unlocked visitors.
    async function loadRegions(tripId) {
        const base = VIEW_CONFIG.basePath || '';
        const files = ['gallery_regions.json'].concat(checkAllAccess() ? ['gallery_regions.all.json'] : []);
        for (const f of files) {
            try {
                const res = await fetch(`${base}collections/${f}?t=${Date.now()}`);
                if (!res.ok) continue;
                const text = (await res.json())[tripId];
                if (text) return text;
            } catch (e) { /* try the next file */ }
        }
        return '';
    }

    async function renderWatermark(el, trip) {
        const dates = trip.dates ? formatWatermarkDates(trip.dates.start, trip.dates.end) : '';
        const regions = await loadRegions(trip.id);
        el.replaceChildren(...[dates, regions].filter(Boolean).map(t => {
            const line = document.createElement('span');
            line.textContent = t;
            return line;
        }));
        el.hidden = !el.childElementCount;
    }

    const POP_OUT_ICON =
        '<svg class="gallery-link-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">' +
        '<path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3.2a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V4.8a.8.8 0 0 1 .8-.8h3.2" ' +
        'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    function linkButton(href, label, title) {
        const a = document.createElement('a');
        a.className = 'gallery-link';
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener';
        if (title) a.title = title;
        a.innerHTML = `<span></span>${POP_OUT_ICON}`;
        a.firstChild.textContent = label;
        return a;
    }

    // Header: trip title, a faint dates/regions watermark, its summary, then
    // context links each opening in a new tab: its map, plus its blog post(s)
    // where one has been written. A trip with two posts labels each by the part
    // of its title after the colon ("Northwest Regions").
    async function renderToolbar(trip) {
        const bar = document.getElementById('gallery-toolbar');
        if (!bar) return;
        const title = document.createElement('span');
        title.className = 'gallery-title';
        title.textContent = formatTripName(trip.name);
        const mark = document.createElement('div');
        mark.className = 'gallery-watermark';
        mark.hidden = true;
        const desc = document.getElementById('gallery-description');
        const links = document.createElement('div');
        links.className = 'gallery-links';
        bar.replaceChildren(title, mark, links);
        renderWatermark(mark, trip);

        if (!trip.pending && !trip.category) {
            const phoneLib = new URLSearchParams(location.search).get('library') === 'phone';
            const mapHref = `${VIEW_CONFIG.basePath}map.html?mode=trip&trip=${encodeURIComponent(trip.id)}` +
                `&year=${tripYear(trip)}${phoneLib ? '&library=phone' : ''}`;
            links.appendChild(linkButton(mapHref, 'See the map'));
        }

        renderDescription(desc, trip.id);

        const blogs = await loadTripBlogs(trip.id);
        blogs.forEach(b => {
            const label = blogs.length > 1
                ? `Read: ${b.title.split(':').pop().trim()}`
                : 'Read the blog';
            links.appendChild(linkButton(`${VIEW_CONFIG.basePath}blogs/${b.slug}.html`, label, b.title));
        });
    }

    // Fill in any missing aspect ratios by measuring the thumbnails, so the
    // justified layout stays correct even if the manifest predates 'ar'.
    function ensureAspectRatios(photos) {
        const missing = photos.filter(p => !p.ar);
        if (!missing.length) return Promise.resolve();
        return Promise.all(missing.map(p => new Promise(resolve => {
            const img = new Image();
            img.onload = () => {
                if (img.naturalHeight) p.ar = +(img.naturalWidth / img.naturalHeight).toFixed(3);
                resolve();
            };
            img.onerror = () => resolve();
            img.src = Gallery.photoUrl(p, 'thumbnails');
        })));
    }

    async function loadManifest(trip) {
        const base = (VIEW_CONFIG.basePath || '') +
            (new URLSearchParams(location.search).get('library') === 'phone' ? 'phone/' : '');
        const res = await fetch(`${base}${trip.path}/manifest.json?t=${Date.now()}`);
        if (!res.ok) throw new Error(`manifest ${res.status}`);
        let manifest = await res.json();
        // Unlocked sessions get the unfiltered set for trips with private photos.
        if (manifest.filtered && checkAllAccess()) {
            try {
                const full = await fetch(`${base}${trip.path}/manifest.all.json?t=${Date.now()}`);
                if (full.ok) manifest = await full.json();
            } catch (e) { /* keep the filtered manifest */ }
        }
        return manifest;
    }

    async function init() {
        const grid = document.getElementById('gallery-grid');
        if (!grid) return;

        if (!VIEW_CONFIG.tripId) {
            setInfo('No trip selected');
            grid.innerHTML = '<p class="gallery-empty">No trip selected.</p>';
            return;
        }

        let trip;
        try {
            const base = (VIEW_CONFIG.basePath || '') +
                (new URLSearchParams(location.search).get('library') === 'phone' ? 'phone/' : '');
            const idxRes = await fetch(`${base}trips/index.json?t=${Date.now()}`);
            const index = await idxRes.json();
            trip = (index.trips || []).find(t => t.id === VIEW_CONFIG.tripId);
            // Phone library categories (tools/build_phone_categories.py) open here
            // too; their photos point back into the phone trips they came from.
            if (!trip && base.endsWith('phone/')) {
                const catRes = await fetch(`${base}categories/index.json?t=${Date.now()}`);
                if (catRes.ok) {
                    trip = ((await catRes.json()).categories || []).find(t => t.id === VIEW_CONFIG.tripId);
                }
            }
        } catch (e) {
            setInfo('Error loading trip');
            grid.innerHTML = '<p class="gallery-empty">Could not load trips.</p>';
            return;
        }

        if (!trip) {
            setInfo('Trip not found');
            grid.innerHTML = '<p class="gallery-empty">That trip could not be found.</p>';
            return;
        }

        document.title = `${formatTripName(trip.name)} — Gallery`;
        renderToolbar(trip);

        // Private trips are only viewable with all-access.
        if (trip.public === false && !checkAllAccess()) {
            setInfo(formatTripName(trip.name), formatDateRange(trip.dates.start, trip.dates.end));
            grid.innerHTML = '<p class="gallery-empty">This trip is private. Unlock all trips on the map to view it.</p>';
            return;
        }

        grid.innerHTML = '<p class="gallery-loading">Loading photos…</p>';

        // The trip's video clips from the local footage helper (localhost only; [] anywhere else), asked for now
        // so they arrive while the photos load.
        const clipsP = window.FootageSite && !trip.category && !trip.id.startsWith('phone-')
            ? FootageSite.forTrip(trip.id) : Promise.resolve([]);

        let manifest;
        try {
            manifest = await loadManifest(trip);
        } catch (e) {
            setInfo(formatTripName(trip.name), formatDateRange(trip.dates.start, trip.dates.end));
            grid.innerHTML = '<p class="gallery-empty">Could not load this trip’s photos.</p>';
            return;
        }

        const photos = (manifest.photos || [])
            .slice()
            .sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''))
            .map(p => ({
                trip: p.trip || trip.id,
                id: p.id,
                ar: p.ar,
                title: p.note || (window.TripDays ? TripDays.pretty(p.building) : p.building) || '',
                date: (p.timestamp || '').slice(0, 10),
                timestamp: p.timestamp || '',
                folder: p.building || '',
                group: trip.category ? (p.trip_name || ' ') : undefined
            }));

        setInfo(
            formatTripName(trip.name),
            formatDateRange(trip.dates.start, trip.dates.end),
            `${photos.length} photo${photos.length === 1 ? '' : 's'}`
        );

        const highlights = await loadHighlights(trip.id, photos);
        // The reel feeder's per-day dates (localhost only; taken from the footage).
        const dayDates = {};
        if (window.TripDays) {
            const local = (await TripDays.loadLocal())[trip.id];
            ((local && local.days) || []).forEach(d => { if (d.date) dayDates[d.n] = d.date; });
        }

        await ensureAspectRatios(photos);
        if (window.GalleryCover) GalleryCover.fallback(photos);
        grid.innerHTML = '';
        // The trip's reel drafts (localhost only): one collapsed section above the photos.
        if (window.ReelsSite && !trip.category) {
            const slot = document.createElement('div');
            grid.appendChild(slot);
            ReelsSite.tripSection(trip.id).then(sec => { if (sec) slot.replaceWith(sec); else slot.remove(); });
        }
        // The trip's videos (localhost only): one collapsed section above the photos, and a strip under each day.
        const clips = await clipsP;
        const videos = clips.length ? { clips, slug: trip.id } : null;
        if (videos) {
            const slot = document.createElement('div');
            grid.appendChild(slot);
            FootageSite.tripSection(trip.id, clips).then(sec => { if (sec) slot.replaceWith(sec); else slot.remove(); });
        }
        // The phone photos taken on this trip (localhost only), behind a Phone chip.
        const phone = trip.id.startsWith('phone-') ? [] : (await Gallery.phoneFor(`trip/${trip.id}`))
            .map(p => ({ ...p, title: (window.TripDays ? TripDays.pretty(p.folder) : p.folder) || '' }));
        await Gallery.markMe(photos);       // the camera photos of me, for the Me toggle (localhost)
        // The filter bar comes first, above the highlights: below them it sat
        // thousands of pixels down a long trip. Highlights are part of "All" and
        // step aside for any narrower pick (a kind, or a posts-mode shape).
        const wanted = wantedId && photos.find(p => p.id === wantedId);
        if (wanted) Gallery.showShapeOf(wanted);
        let hlSection = null;
        const kindBar = Gallery.buildKindBar(photos, k => {
            if (hlSection) hlSection.hidden = k !== 'all' || Gallery.orientationActive();
            renderByDate(flow, Gallery.filterKind(photos, phone, k),
                { emptyText: 'No photos of this kind in this trip.', dayDates, videos });
            // Picked from the pinned bar further down: start the new set at its top.
            const view = document.getElementById('gallery-view');
            const top = (hlSection && !hlSection.hidden ? hlSection : flow).offsetTop - kindBar.offsetHeight;
            if (view && view.scrollTop > top) view.scrollTop = top;
        }, phone);
        if (kindBar) {
            grid.appendChild(kindBar);
            // the pinned day headings sit directly under the pinned filter bar
            const view = document.getElementById('gallery-view');
            const setH = () => view && view.style.setProperty('--kindbar-h', kindBar.offsetHeight + 'px');
            setH();
            if (window.ResizeObserver) new ResizeObserver(setH).observe(kindBar);
        }
        if (highlights.length) {
            hlSection = renderHighlights(grid, highlights);
            hlSection.hidden = Gallery.orientationActive();
        }
        const flow = document.createElement('div');
        grid.appendChild(flow);
        renderByDate(flow, Gallery.filterKind(photos, phone, 'all'), { emptyText: 'No photos in this trip yet.', dayDates, videos });
        if (wantedId && !landOn(grid, flow, wanted ? wanted.trip : trip.id, wantedId) && !(await maySee)) {
            const note = document.createElement('p');
            note.className = 'gallery-empty';
            note.textContent = fullScreen ? 'This photo isn’t available. It may be private, or no longer on the site.'
                : wantedId.startsWith('video:') ? 'The video you came from isn’t showing in this gallery.'
                : checkAllAccess() ? 'The photo you came from isn’t in this gallery any more.'
                : 'The photo you came from is private. Unlock with See All to go to it.';
            grid.prepend(note);
        }
    }

    const start = async () => {
        if (fullScreen && await Gallery.goToPage()) return;     // the link was taken from another page
        init().finally(() => { if (fullScreen) return openLinked(); });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
