/**
 * Collection hub (China, Rooftopping, …): loads web/collections/<id>.json and renders
 * the tile hub + facet views with hash routing (#bridges, #provinces/guizhou, …).
 * Set window.COLLECTION_ID on the page (defaults to 'china').
 * Single-facet collections skip the hub and render the facet directly under the masthead.
 */
(function () {
  const COLL = window.COLLECTION_ID || 'china';
  let DATA = null;
  const app = document.getElementById('app');
  const crumbs = document.getElementById('crumbs');

  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  const esc = s => (s == null ? '' : String(s).replace(/[&<>"]/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
  const tileById = id => DATA.tiles.find(t => t.id === id);

  /* Facet filters (year pickers) live in the hash as a query string —
   * "#roofs?years=2017,2018" — so clicking into a building and hitting Back
   * returns to the filtered view instead of the full list. Written with
   * replaceState, so ticking years doesn't pile up history entries; only real
   * navigation (a tile link) pushes one. */
  function parseHash() {
    const raw = location.hash.replace(/^#/, '');
    const qi = raw.indexOf('?');
    const query = {};
    if (qi >= 0) {
      raw.slice(qi + 1).split('&').filter(Boolean).forEach(kv => {
        const i = kv.indexOf('=');
        query[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] =
          i < 0 ? '' : decodeURIComponent(kv.slice(i + 1));
      });
    }
    return { path: qi >= 0 ? raw.slice(0, qi) : raw, query };
  }

  function setHashQuery(patch) {
    const { path, query } = parseHash();
    Object.keys(patch).forEach(k => {
      if (patch[k] == null || patch[k] === '') delete query[k];
      else query[k] = String(patch[k]);
    });
    const qs = Object.keys(query).map(k =>
      // commas read fine in a hash and keep the URL legible
      `${encodeURIComponent(k)}=${encodeURIComponent(query[k]).replace(/%2C/g, ',')}`).join('&');
    history.replaceState(null, '',
      (path || qs) ? `#${path}${qs ? '?' + qs : ''}` : location.pathname + location.search);
  }
  const allSubtiles = tile => (tile.subtiles || []).concat(
    (tile.sections || []).flatMap(sec => sec.subtiles || []));
  const subById = (tile, id) => allSubtiles(tile).find(s => s.id === id);

  // Tile covers: the mid-size copy, with the small thumbnail behind it so the tile is never an empty box
  // while it loads. No mid-size copy (or a plain site asset, {src}, e.g. a phone photo in previews/): the
  // full display file. js/photo-load.js does the same for the other pages.
  window.tileCoverFallback = img => {
    if (img.dataset.full) { img.src = img.dataset.full; delete img.dataset.full; } else Gallery.lockedCover(img);
  };
  function imgTag(cover) {
    if (!cover) return '';
    if (cover.src) return `<img class="tile-img" loading="lazy" alt="" onerror="Gallery.lockedCover(this)" src="${esc(cover.src)}">`;
    // only China's covers have a mid-size copy (tools/make_medium.py)
    const mid = COLL === 'china' ? `data-full="${Gallery.photoUrl(cover, 'display')}" ` : '';
    return `<img class="tile-img tile-img--thumbed" loading="lazy" alt="" onerror="tileCoverFallback(this)"
      style="background-image:url('${Gallery.photoUrl(cover, 'thumbnails')}')"
      ${mid}src="${Gallery.photoUrl(cover, mid ? 'medium' : 'display')}">`;
  }

  function setCrumbs(parts) {
    crumbs.innerHTML = parts.map((p, i) => {
      const sep = i ? '<span class="sep">›</span>' : '';
      return p.href ? `${sep}<a href="${p.href}">${esc(p.label)}</a>` : `${sep}<span>${esc(p.label)}</span>`;
    }).join(' ');
  }

  /* ---------------- hub ---------------- */
  function buildMasthead() {
    const st = DATA.stats || {};
    const stat = (num, label) =>
      `<div class="stat"><div class="stat-num">${num}</div><div class="stat-label">${esc(label)}</div></div>`;
    const parts = [];
    if (st.provinces) parts.push(stat(`${st.provinces.visited}<span class="stat-frac">/${st.provinces.total}</span>`, 'provinces'));
    if (st.km) parts.push(stat(`${st.km.toLocaleString()}<span class="stat-frac"> km</span>`, 'on the road'));
    if (st.bridges) parts.push(stat(String(st.bridges.visited), `bridges · ${st.bridges.ranked_done}/${st.bridges.ranked_total} highest`));
    if (st.structures) parts.push(stat(String(st.structures), 'structures'));
    if (st.buildings) parts.push(stat(String(st.buildings), 'buildings'));
    if (st.mountains) parts.push(stat(String(st.mountains), 'mountains'));
    if (st.highest) parts.push(stat(`${st.highest.ele_m.toLocaleString()}<span class="stat-frac"> m</span>`, `highest · ${st.highest.name}`));
    if (st.highest_pass) parts.push(stat(`${st.highest_pass.ele_m.toLocaleString()}<span class="stat-frac"> m</span>`, `highest pass · ${st.highest_pass.name}`));
    if (st.cities) parts.push(stat(String(st.cities), 'cities'));
    if (st.countries) parts.push(stat(String(st.countries), 'countries'));
    if (st.places) parts.push(stat(String(st.places), 'cities & regions'));
    // Blurb under the stats (config/classifications.json `description`): the first
    // paragraph reads as the standfirst, the rest as body copy.
    const paras = DATA.description || [];
    const desc = paras.length
      ? `<div class="masthead-desc">${paras.map((p, i) =>
          `<p class="${i === 0 ? 'masthead-lead' : ''}">${esc(p)}</p>`).join('')}</div>`
      : '';
    return el('header', 'china-masthead',
      `<h1>${esc(DATA.title)}</h1><div class="stat-strip">${parts.join('')}</div>${desc}`);
  }

  function renderHub() {
    setCrumbs([]);  // hub matches the portfolio Work page: nav → grid, no chrome
    const grid = el('div', 'tiles');
    DATA.tiles.forEach(tile => {
      const card = el('a', 'tile');
      const reveal = tile.id === 'provinces' ? buildProvinceRevealHTML(tile) : '';
      card.innerHTML = `
        ${imgTag(tile.cover)}
        ${tile.locked ? '<div class="lock-badge"><i class="ico ico-lock"></i>See All</div>' : ''}
        <div class="tile-overlay">
          <div class="tile-title">${esc(tile.title)}</div>
          ${tile.infographic ? `<div class="tile-sub">${esc(tile.infographic)}</div>` : ''}
        </div>
        ${reveal}`;
      if (tile.locked) {
        card.href = '#';
        card.addEventListener('click', e => {
          e.preventDefault();
          if (window.Unlock) window.Unlock.open({});
        });
      } else {
        card.href = `#${tile.id}`;
        // Touch devices can't hover the province reveal: first tap shows it,
        // a second tap (or a tap elsewhere, which closes it) navigates.
        if (reveal && window.matchMedia('(hover: none)').matches) {
          card.addEventListener('click', e => {
            if (!card.classList.contains('reveal-open')) {
              e.preventDefault();
              e.stopPropagation();
              card.classList.add('reveal-open');
            }
          });
          document.addEventListener('click', () => card.classList.remove('reveal-open'));
        }
      }
      grid.appendChild(card);
    });
    app.innerHTML = '';
    app.appendChild(buildMasthead());
    app.appendChild(grid);
    observeReveal(grid, '.tile');
  }

  function buildProvinceRevealHTML(tile) {
    // Every province that has been VISITED, which is not the same as every province
    // with photos on the site: a visited one can be locked (all its photos private)
    // or still pending (trip back, photos not edited yet). Only "Not yet visited"
    // is excluded, so the chips match the x/33 count above them.
    const chips = (tile.subtiles || [])
      .filter(s => s.pending !== 'Not yet visited')
      .map(s => `<span class="chip">${esc(s.title)}</span>`).join('');
    return `<div class="tile-reveal">${chips}</div>`;
  }

  // shared scroll-stagger reveal
  function observeReveal(container, selector) {
    const els = container.querySelectorAll(selector);
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: 0.12 });
    els.forEach((el_, i) => {
      el_.classList.add('rv');
      el_.style.transitionDelay = `${(i % 6) * 60}ms`;
      io.observe(el_);
    });
  }

  /* ---------------- facet (tilegroup) views ---------------- */
  function renderFacet(tile) {
    if (tile.kind === 'gallery') return renderGalleryView(tile);
    if (tile.kind === 'tiered_tilegroup') return renderTieredTiles(tile);
    if (tile.kind === 'stories') return renderStories(tile);
    if (tile.id === 'bridges') return renderBridgesRanked(tile);
    setCrumbs([{ label: DATA.title, href: '#' }, { label: tile.title }]);
    app.innerHTML = '';
    const head = el('div', 'section-head',
      `<h2>${esc(tile.title)}</h2>${tile.infographic ? `<span class="count">${esc(tile.infographic)}</span>` : ''}`);
    app.appendChild(head);

    // restored from the hash so Back from a province keeps the filter
    const q = parseHash().query.year;
    const initialYear = q && q !== 'all' && (tile.years || []).includes(Number(q)) ? Number(q) : 'all';
    if (tile.id === 'provinces' && (tile.years || []).length) {
      app.appendChild(buildYearBar(tile.years, year => {
        setHashQuery({ year: year === 'all' ? null : year });
        paintProvinceTiles(tile, year);
      }, initialYear));
    }
    const grid = el('div', 'tiles' + (tile.id === 'roads' ? '' : ' tiles--dense'));
    grid.id = 'facet-grid';
    app.appendChild(grid);
    if (tile.id === 'provinces') paintProvinceTiles(tile, initialYear);
    else {
      tile.subtiles.forEach(s => grid.appendChild(buildSubtile(tile, s)));
      observeReveal(grid, '.tile');
    }
  }

  /* Stories: this collection's slice of blogs.html, same tiles (title, year · km,
   * words · photos · read time), linking straight to the blog post. Gated blogs
   * lock behind See All like they do on the Blogs page. */
  function renderStories(tile) {
    setCrumbs([{ label: DATA.title, href: '#' }, { label: tile.title }]);
    app.innerHTML = '';
    app.appendChild(el('div', 'section-head',
      `<h2>${esc(tile.title)}</h2>${tile.infographic ? `<span class="count">${esc(tile.infographic)}</span>` : ''}`));
    const grid = el('div', 'tiles blog-tiles');
    const unlocked = window.Unlock && window.Unlock.unlocked();
    (tile.subtiles || []).forEach(s => {
      if (!s.done) {
        grid.appendChild(el('div', 'tile tile--pending', `
          <div class="tile-inner"><div class="tile-title">${esc(s.title)}</div>
            <div class="pending-tag">${esc(s.year)} · ${esc(s.pending || 'Coming soon')}</div></div>`));
        return;
      }
      const locked = !s.public && !unlocked;
      const card = el('a', 'tile blog-tile' + (locked ? ' tile--locked' : ''));
      card.href = `blogs/${encodeURIComponent(s.id)}.html`;
      const st = s.stats || {};
      const km = st.km ? ` · ${Number(st.km).toLocaleString()} km` : '';
      card.innerHTML = `${imgTag(s.cover)}${locked ? '<div class="lock-badge"><i class="ico ico-lock"></i>See All</div>' : ''}
        <div class="tile-overlay">
          <div class="tile-title">${esc(s.title)}</div>
          <div class="tile-sub">${esc(s.year)}${km}</div>
          <div class="tile-sub blog-tile-stats">${(st.words || 0).toLocaleString()} words · ${(st.photos || 0).toLocaleString()} photos · ${esc(st.read || '')} read</div>
        </div>`;
      if (locked) {
        card.addEventListener('click', e => {
          if (window.Unlock.unlocked()) return;
          e.preventDefault();
          window.Unlock.open({ href: card.getAttribute('href') });
        });
      }
      grid.appendChild(card);
    });
    app.appendChild(grid);
    observeReveal(grid, '.tile');
  }

  function paintProvinceTiles(tile, year) {
    const grid = document.getElementById('facet-grid');
    grid.classList.add('tiles--mosaic');
    grid.innerHTML = '';
    // the 3 biggest collections get 2x2 feature tiles — breaks the uniform grid
    const bigIds = new Set(tile.subtiles.filter(s => s.done)
      .slice().sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, 3).map(s => s.id));
    tile.subtiles.forEach(s => {
      if (s.locked) {
        // all-private provinces show as a locked tile; only on the unfiltered view
        if (year === 'all') grid.appendChild(buildSubtile(tile, s));
        return;
      }
      if (!s.done) {
        // Visited but nothing published yet (photos pending) still shows as a muted
        // tile on the unfiltered view; never-visited provinces stay hidden.
        if (s.pending && s.pending !== 'Not yet visited' && year === 'all') {
          grid.appendChild(buildSubtile(tile, s));
        }
        return;
      }
      if (year !== 'all' && !(s.photos || []).some(p => p.year === year)) return;
      const card = buildSubtile(tile, s, year);
      if (bigIds.has(s.id)) card.classList.add('tile--big');
      grid.appendChild(card);
    });
    observeReveal(grid, '.tile');
  }

  // Mirrors pick_cover() in build_collections.py: drone aerials first, then the
  // first landscape frame (portrait covers crop badly), else whatever is first.
  // Photo refs are already in time order and carry `ar`, so no probing needed.
  function pickCover(photos) {
    const dji = photos.filter(p => /^dji/i.test(p.id));
    const rest = photos.filter(p => !/^dji/i.test(p.id));
    const cands = dji.concat(rest);
    return cands.find(p => (p.ar || 1) > 1) || cands[0];
  }

  function buildSubtile(tile, s, year) {
    // Gated sub-tile (e.g. a province whose photos are all private): a locked tile
    // behind the See All password, like every other non-public tile.
    if (s.locked) {
      const card = el('a', 'tile tile--locked');
      card.href = '#';
      card.innerHTML = `${imgTag(s.cover)}
        <div class="lock-badge"><i class="ico ico-lock"></i>See All</div>
        <div class="tile-overlay">
          <div class="tile-title">${esc(s.title)}</div>
          ${s.count ? `<div class="tile-sub">${s.count} photos</div>` : ''}
        </div>`;
      card.addEventListener('click', e => {
        e.preventDefault();
        if (window.Unlock) window.Unlock.open({});
      });
      return card;
    }
    if (!s.done) {
      // Road legs carry car/dates + km even while pending, so the drive still reads
      // on the tile. Province tiles have neither and just show the title.
      const bits = [s.subtitle, s.infographic].filter(Boolean).map(esc).join(' · ');
      // A leg whose GPX is already merged onto the map opens its route, photos or
      // not — the drive is the thing worth seeing while the edits are still to come.
      const linked = s.has_route && s.trip;
      const t = el(linked ? 'a' : 'div', 'tile tile--pending' + (linked ? ' tile--pending-link' : ''));
      if (linked) t.href = `map.html?mode=trip&trip=${encodeURIComponent(s.trip)}`;
      // a pending sub-tile can carry a stand-in cover image
      if (s.cover) t.classList.add('tile--pending-cover');
      t.innerHTML = `${s.cover ? imgTag(s.cover) : ''}<div class="tile-inner"><div class="tile-title">${esc(s.title)}</div>
        ${bits ? `<div class="tile-sub">${bits}</div>` : ''}
        <div class="pending-tag">${esc(s.pending || 'Pending')}</div>
        ${linked ? '<div class="pending-route-link">View route</div>' : ''}</div>`;
      return t;
    }
    // Roads sub-tiles open the per-trip map; province tiles open the map filtered
    // to that province's photos (more digestible than a 600-photo grid); the rest
    // open an in-hub gallery.
    let href;
    if (s.view === 'map') {
      href = `map.html?mode=trip&trip=${encodeURIComponent(s.trip)}`;
    } else if (tile.id === 'provinces') {
      href = `map.html?collection=${encodeURIComponent(DATA.id)}&facet=${tile.id}` +
             `&sub=${encodeURIComponent(s.id)}&title=${encodeURIComponent(s.title)}`;
    } else {
      // A building visited in two years is ONE tile, so opening it from a filtered
      // view would otherwise show the other year's photos (Battersea under 2025
      // opened on the 2018 visit). Carry the filter into the gallery, which offers
      // its own All/year bar to see the rest.
      href = `#${tile.id}/${s.id}` + (year && year !== 'all' ? `?year=${year}` : '');
    }
    // Under a year filter the tile must show THAT year: the stored cover and count
    // are all-time, so 250 City Road under 2021 wore its 2017 cover and "23 photos".
    const shown = year && year !== 'all'
      ? (s.photos || []).filter(p => p.year === year) : null;
    const useYear = shown && shown.length && shown.length !== (s.photos || []).length;
    const cover = useYear ? pickCover(shown) : s.cover;
    const total = useYear ? shown.length : s.count;

    // A long subtitle is a description: set it in the body face, sentence case, so
    // it doesn't run to three spaced-out capital lines. The stat (MW, km) and the
    // photo count share one line. Any tile with text under its name gets the
    // deeper overlay, so it stays readable over a bright sky.
    const zh = s.name_zh ? `<div class="tile-zh">${esc(s.name_zh)}</div>` : '';
    const isDesc = s.subtitle_desc || (s.subtitle || '').length > 28;   // facets can force the body face
    const sub = s.subtitle
      ? `<div class="tile-sub${isDesc ? ' tile-sub--desc' : ''}">${esc(s.subtitle)}</div>` : '';
    const meta = [s.infographic && esc(s.infographic), total && `${total} photos`].filter(Boolean).join(' · ');
    const rich = Boolean(zh || s.subtitle || s.infographic);
    const inner = `
      ${imgTag(cover)}
      <div class="tile-overlay${rich ? ' tile-overlay--rich' : ''}">
        <div class="tile-title">${esc(s.title)}</div>
        ${zh}${sub}${meta ? `<div class="tile-sub">${meta}</div>` : ''}
      </div>`;

    const blogs = s.blogs || [];
    const isProvince = tile.id === 'provinces';

    // No on-tile buttons → the whole tile is one link (the common case).
    if (!isProvince && !blogs.length) {
      const card = el('a', 'tile');
      card.href = href;
      card.innerHTML = inner;
      return card;
    }
    // Province tiles (Map/Gallery toggle) and/or tiles with write-up(s): the tile is
    // a <div> (nested <a> is invalid) holding a full-bleed primary link — the default
    // action, which is the GALLERY for provinces — plus buttons layered on top.
    const card = el('div', 'tile tile--haslink');
    const main = el('a', 'tile-mainlink');
    const galHref = `#${tile.id}/${s.id}` + (year && year !== 'all' ? `?year=${year}` : '');
    main.href = isProvince ? galHref : href;
    main.innerHTML = inner;
    card.appendChild(main);
    const links = el('div', 'tile-bloglinks');

    // Province tiles get a Map/Gallery view toggle controlling how the photos open:
    // Gallery (the default, matching the full-tile link) opens the in-hub photo
    // grid; Map sends to the filtered map. Grouped as a segmented pair so it reads
    // as one control. On mobile .tile-bloglinks shifts to the top-right, clear of the
    // bottom-anchored title/meta.
    if (isProvince) {
      const toggle = el('div', 'tile-viewtoggle');
      const mapBtn = el('a', 'tile-viewbtn', 'Map');
      mapBtn.href = href;
      const galBtn = el('a', 'tile-viewbtn is-active', 'Gallery');
      galBtn.href = galHref;
      toggle.appendChild(mapBtn);
      toggle.appendChild(galBtn);
      links.appendChild(toggle);
    }

    const multi = blogs.length > 1;
    blogs.forEach(b => {
      const link = el('a', 'tile-bloglink' + (b.public ? '' : ' is-gated'));
      link.href = `blogs/${b.slug}.html`;
      // with multiple write-ups, name each; with one, the generic label reads cleaner
      const label = multi ? esc(b.title.replace(/^Deepest [^:]+:\s*/, '')) : 'Read the write-up';
      link.innerHTML = `${b.public ? '' : '<i class="ico ico-lock"></i>'}${label} →`;
      if (!b.public && !(window.Unlock && window.Unlock.unlocked())) {
        link.addEventListener('click', e => {
          e.preventDefault();
          if (window.Unlock) window.Unlock.open({ href: link.getAttribute('href') });
        });
      }
      links.appendChild(link);
    });
    card.appendChild(links);
    return card;
  }

  /* ---------------- bridges: ranked editorial scroll ---------------- */
  function renderBridgesRanked(tile) {
    setCrumbs([{ label: DATA.title, href: '#' }, { label: tile.title }]);
    app.innerHTML = '';
    app.appendChild(el('div', 'section-head',
      `<h2>${esc(tile.title)}</h2>${tile.infographic ? `<span class="count">${esc(tile.infographic)}</span>` : ''}`));

    const withCoords = tile.subtiles.filter(s => s.lat != null && s.lon != null);
    if (withCoords.length && window.L) app.appendChild(buildBridgeMap(tile, withCoords));

    const list = el('div', 'bridge-list');
    const ranked = tile.subtiles.filter(s => s.rank);
    // Unranked extras: visited ones, then not-yet-visited nice-to-haves
    const extras = tile.subtiles.filter(s => !s.rank && s.done);
    const wishlist = tile.subtiles.filter(s => !s.rank && !s.done);
    let flip = false;
    const addRow = s => {   // id = the "Still to do" summary's scroll target
      const row = buildBridgeRow(tile, s, flip);
      row.id = `bridge-row-${s.id}`;
      list.appendChild(row);
      if (s.done && bridgePhotoCount(tile, s)) flip = !flip;   // alternate photo side
    };
    ranked.forEach(addRow);
    if (extras.length) {
      list.appendChild(el('div', 'bridge-extras-head', 'Also visited'));
      extras.forEach(addRow);
    }
    // The owner page lists nice-to-haves once, as expandable rows in "Still to do".
    if (wishlist.length && tile.preview) {
      list.appendChild(el('div', 'bridge-extras-head', 'Nice to have'));
      wishlist.forEach(addRow);
    }
    app.appendChild(list);
    if (!tile.preview) app.appendChild(buildBridgeTodo(tile));   // summary sits below the list

    // scroll-reveal
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: 0.18 });
    list.querySelectorAll('.bridge-row').forEach(r => io.observe(r));
  }

  // Overview pin map: every roster bridge with coords, green = visited, red = not
  // yet. The container is rebuilt on every hash route (app.innerHTML = ''), so the
  // previous Leaflet instance must be torn down or its listeners leak.
  let bridgeMap = null;
  function buildBridgeMap(tile, subs) {
    if (bridgeMap) { try { bridgeMap.remove(); } catch (e) { /* already gone */ } bridgeMap = null; }
    const wrap = el('div', 'bridge-map-wrap');
    const mapEl = el('div', 'bridge-map');
    wrap.appendChild(mapEl);
    wrap.appendChild(el('div', 'bridge-map-legend',
      `<span><i class="pin-dot pin-dot--done"></i>Visited</span>
       <span><i class="pin-dot pin-dot--todo"></i>Not yet</span>`));

    const map = L.map(mapEl, { scrollWheelZoom: false, attributionControl: false });
    bridgeMap = map;
    // wheel/trackpad zoom only while the cursor is over the map — enabled globally
    // it hijacks the page scroll whenever the pointer crosses the map mid-scroll
    mapEl.addEventListener('mouseenter', () => map.scrollWheelZoom.enable());
    mapEl.addEventListener('mouseleave', () => map.scrollWheelZoom.disable());
    // Esri World Street Map: keyless (CARTO basemaps need an API key since Sep 2026)
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 18 }).addTo(map);

    const pin = colour => L.divIcon({
      html: `<svg viewBox="0 0 24 34" width="22" height="31" aria-hidden="true">
               <path fill="${colour}" stroke="#fff" stroke-width="1.2"
                     d="M12 1C6.5 1 2 5.4 2 10.9 2 18.3 12 33 12 33s10-14.7 10-22.1C22 5.4 17.5 1 12 1z"/>
               <circle cx="12" cy="10.9" r="3.4" fill="#fff" fill-opacity=".85"/>
             </svg>`,
      className: 'bridge-pin-icon', iconSize: L.point(22, 31),
      iconAnchor: L.point(11, 30), popupAnchor: L.point(0, -28)
    });
    const done = pin('#2e8b46'), todo = pin('#c8392e');

    const bounds = [];
    subs.forEach(s => {
      const meta = [s.height_m ? `${s.height_m} m` : null, s.province || null,
                    s.done ? null : (s.pending || 'Not visited')].filter(Boolean).join(' · ');
      const m = L.marker([s.lat, s.lon], { icon: s.done ? done : todo }).addTo(map);
      m.bindPopup(`<strong>${esc(s.title)}</strong><br>${esc(meta)}`);
      bounds.push([s.lat, s.lon]);
    });
    map.fitBounds(bounds, { padding: [28, 28] });
    // the container isn't sized until it's actually in the document
    requestAnimationFrame(() => { map.invalidateSize(); map.fitBounds(bounds, { padding: [28, 28] }); });
    return wrap;
  }

  // "Still to do": every ranked bridge not yet shot, then the not-done nice-to-haves,
  // in one table: build phase, current stage, target/opening date, when last checked.
  // Owner page only (the preview never calls it). A ranked row scrolls to its list
  // entry; a nice-to-have has no list entry, so its row expands in place instead.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtDate = iso => {
    const [y, m, d] = String(iso).split('-');
    return m ? `${d ? +d + ' ' : ''}${MONTHS[+m - 1]} ${y}` : y;
  };

  // Amber warning sign for bridges flagged on hold / possibly cancelled / unclear
  // (status_info.warning); the note itself rides along as the tooltip.
  const warnIcon = note => `<span class="bridge-warn" title="${esc(note)}" aria-label="Warning">` +
    '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" ' +
    'd="M12 2 1 21h22L12 2zm-1 7h2v6h-2V9zm0 8h2v2h-2v-2z"/></svg></span>';

  function bridgePhase(s) {
    const st = (s.status_info && s.status_info.state) || '';
    if (s.status === 'cancelled') return ['Cancelled', 'cancelled'];
    if (s.status === 'completed') return ['Open', 'open'];
    if (s.status === 'complete_not_open') return ['Built, not open', 'built'];
    if (s.status === 'on_hold' || /^(suspended|on hold)/i.test(st)) return ['On hold', 'hold'];
    if (/^not started/i.test(st)) return ['Not started', 'none'];
    return ['Under construction', 'uc'];
  }

  function buildBridgeTodo(tile) {
    const ranked = tile.subtiles.filter(s => s.rank);
    const left = ranked.filter(s => !s.done).sort((a, b) => a.rank - b.rank);
    const wish = tile.subtiles.filter(s => !s.rank && !s.done);
    const wrap = el('section', 'bridge-todo');
    const openNow = left.filter(s => bridgePhase(s)[1] === 'open').length;
    const flagged = left.filter(s => (s.status_info || {}).warning).length;
    wrap.appendChild(el('div', 'bridge-todo-head',
      `<h3>Still to do</h3><span class="count">${left.length} of ${ranked.length} left` +
      (openNow ? ` · ${openNow} open now` : '') +
      (flagged ? ` · <span class="bridge-warn-count">${warnIcon('On hold, possibly cancelled or unclear')}${flagged} flagged</span>` : '') +
      '</span>'));

    const table = el('div', 'bridge-todo-table');
    table.appendChild(el('div', 'bridge-todo-row bridge-todo-row--head',
      '<span>#</span><span>Bridge</span><span>Height</span><span>Province</span>' +
      '<span>Status</span><span>Stage</span><span>Target</span><span>Checked</span>'));
    const addRow = s => {
      const info = s.status_info || {};
      const [phase, cls] = bridgePhase(s);
      const target = info.opened ? `Opened ${fmtDate(info.opened)}`
        : (info.target || (s.uc_year ? String(s.uc_year) : '?'));
      // Every row stays one line: "visited" is an icon (tooltip), and a warning's
      // note folds into a dropdown under the row, opened from the ⚠ toggle.
      const visited = (s.photos || []).length
        ? '<span class="bridge-todo-visited" title="Visited during construction" aria-label="Visited during construction">' +
          '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M9 4 7.2 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.2L15 4H9zm3 4.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 2a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"/></svg></span>'
        : '';
      const row = el('div', 'bridge-todo-row');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.innerHTML = `
        <span class="bt-rank">${s.rank != null ? s.rank : '·'}</span>
        <span class="bt-name">${esc(s.title)}${s.name_zh ? ` <em>${esc(s.name_zh)}</em>` : ''}${visited}</span>
        <span class="bt-height">${s.height_m ? `${s.height_m} m` : ''}</span>
        <span class="bt-prov">${esc(s.province || '')}</span>
        <span class="bt-phase"><i class="bridge-phase bridge-phase--${cls}">${phase}</i></span>
        <span class="bt-stage">${info.warning
          ? `<button type="button" class="bridge-warn-toggle" aria-expanded="false" title="Show note">${warnIcon(info.warning)}</button>` : ''}${esc(info.state || '')}</span>
        <span class="bt-target">${esc(target)}</span>
        <span class="bt-asof">${info.as_of ? fmtDate(info.as_of) : ''}</span>`;
      const expandable = s.rank == null;
      let more = null;
      if (expandable) {
        row.classList.add('bridge-todo-row--expandable');
        row.setAttribute('aria-expanded', 'false');
        more = buildBridgeTodoMore(tile, s);
        more.hidden = true;
      }
      const goTo = () => {
        if (more) {
          more.hidden = !more.hidden;
          row.setAttribute('aria-expanded', String(!more.hidden));
          row.classList.toggle('bridge-todo-row--open', !more.hidden);
          return;
        }
        const dest = document.getElementById(`bridge-row-${s.id}`);
        if (!dest) return;
        dest.classList.add('in', 'bridge-row--flash');
        dest.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => dest.classList.remove('bridge-row--flash'), 1800);
      };
      row.addEventListener('click', goTo);
      row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goTo(); } });
      table.appendChild(row);
      if (more) {
        // the warning note lives in the expanded panel, so its toggle just opens that
        const tog = row.querySelector('.bridge-warn-toggle');
        if (tog) tog.addEventListener('click', e => { e.stopPropagation(); goTo(); });
        table.appendChild(more);
      } else if (info.warning) {
        const detail = el('div', 'bridge-todo-detail', `${warnIcon(info.warning)}${esc(info.warning)}`);
        detail.hidden = true;
        const tog = row.querySelector('.bridge-warn-toggle');
        tog.addEventListener('click', e => {
          e.stopPropagation();   // the row itself scrolls to the list entry
          detail.hidden = !detail.hidden;
          tog.setAttribute('aria-expanded', String(!detail.hidden));
          row.classList.toggle('bridge-todo-row--open', !detail.hidden);
        });
        table.appendChild(detail);
      }
    };
    left.forEach(addRow);
    if (wish.length) {
      table.appendChild(el('div', 'bridge-todo-sub', 'Nice to have'));
      wish.forEach(addRow);
    }
    wrap.appendChild(table);
    return wrap;
  }

  // Expanded panel for a nice-to-have row: what its old list entry carried beyond
  // the table columns (highlight, status write-up + sources, renders).
  function buildBridgeTodoMore(tile, s) {
    const info = s.status_info || {};
    const more = el('div', 'bridge-todo-more');
    const srcs = (info.sources || []).map(x =>
      `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` +
      (x.date ? ` <span class="bridge-status-date">${esc(x.date)}</span>` : '') + '</li>').join('');
    more.innerHTML = `<div class="bridge-status-body">
        ${s.highlight ? `<div class="bridge-highlight">★ ${esc(s.highlight)}</div>` : ''}
        ${info.warning ? `<p class="bridge-warn-note">${warnIcon(info.warning)}${esc(info.warning)}</p>` : ''}
        ${info.summary ? `<p>${esc(info.summary)}</p>` : ''}
        ${srcs ? `<ul class="bridge-status-sources">${srcs}</ul>` : ''}
      </div>`;
    if ((s.renders || []).length) {
      const rl = el('a', 'bridge-renders-link', `Renders + mockups (${s.renders.length}) →`);
      rl.href = `#${tile.id}/${s.id}/renders`;
      more.querySelector('.bridge-status-body').appendChild(rl);
    }
    return more;
  }

  // The public preview ships counts, not photo lists.
  const bridgePhotoCount = (tile, s) => tile.preview ? (s.count || 0) : (s.photos || []).length;

  // Preview rows show the real (full) count; the galleries open via the nav's
  // See All, not a per-row link.
  const bridgeCountLine = n => el('div', 'bridge-count', `${n} photos`);

  function buildBridgeRow(tile, s, flip) {
    const rank = s.rank != null ? s.rank : '·';
    const metaBits = [];
    if (s.height_m) metaBits.push(`${s.height_m} m`);
    if (s.province) metaBits.push(s.province);
    const hasPhotos = s.done && bridgePhotoCount(tile, s);

    if (tile.preview && hasPhotos) {
      const row = el('div', 'bridge-row bridge-row--preview' + (flip ? ' bridge-row--flip' : ''));
      row.innerHTML = `
        <div class="bridge-rank">${esc(String(rank))}</div>
        <div class="bridge-text">
          <div class="bridge-name">${esc(s.title)}</div>
          ${s.name_zh ? `<div class="bridge-zh">${esc(s.name_zh)}</div>` : ''}
          <div class="bridge-meta">${esc(metaBits.join(' · '))}</div>
        </div>
        <div class="bridge-media">${s.cover ? imgTag(s.cover)
          : '<div class="tile-cover-locked"><i class="ico ico-lock"></i>Locked</div>'}</div>`;
      row.querySelector('.bridge-text').appendChild(bridgeCountLine(s.count));
      const img = row.querySelector('img');
      if (img) img.classList.remove('tile-img');
      return row;
    }

    if (!hasPhotos) {
      // A pending bridge can still carry a picked gallery (visited while under
      // construction, e.g. Yalong Liangshan): same compact row, no photo tile,
      // but the whole row links into the gallery and shows the count.
      const n = bridgePhotoCount(tile, s);
      const linked = n && !tile.preview;
      const row = el(linked ? 'a' : 'div', 'bridge-row bridge-row--pending');
      if (linked) row.href = `#${tile.id}/${s.id}`;
      metaBits.push(s.pending || 'Pending');
      row.innerHTML = `
        <div class="bridge-rank">${esc(String(rank))}</div>
        <div class="bridge-text">
          <span class="bridge-name">${esc(s.title)}</span>
          ${s.name_zh ? `<span class="bridge-zh">${esc(s.name_zh)}</span>` : ''}
          <div class="bridge-meta">${esc(metaBits.join(' · '))}</div>
          ${s.highlight ? `<div class="bridge-highlight">★ ${esc(s.highlight)}</div>` : ''}
          ${linked ? `<div class="bridge-count">${n} photos →</div>` : ''}
        </div>`;
      const text = row.querySelector('.bridge-text');
      if (n && tile.preview) text.appendChild(bridgeCountLine(n));
      if ((s.renders || []).length) {
        // The row itself can be an <a> (linked gallery), so the renders link swallows
        // the click and routes by hand — same trick as the status toggle below.
        const rl = el('a', 'bridge-renders-link', `Renders + mockups (${s.renders.length}) →`);
        rl.href = `#${tile.id}/${s.id}/renders`;
        rl.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); location.hash = `${tile.id}/${s.id}/renders`; });
        text.appendChild(rl);
      }
      if (s.status_info) text.appendChild(buildBridgeStatus(s.status_info));
      return row;
    }

    const row = el('a', 'bridge-row' + (flip ? ' bridge-row--flip' : ''));
    row.href = `#${tile.id}/${s.id}`;
    row.innerHTML = `
      <div class="bridge-rank">${esc(String(rank))}</div>
      <div class="bridge-text">
        <div class="bridge-name">${esc(s.title)}</div>
        ${s.name_zh ? `<div class="bridge-zh">${esc(s.name_zh)}</div>` : ''}
        <div class="bridge-meta">${esc(metaBits.join(' · '))}</div>
        <div class="bridge-count">${s.photos.length} photos</div>
      </div>
      <div class="bridge-media">${imgTag(s.cover)}</div>`;
    // imgTag emits position:absolute .tile-img — bridge rows need normal flow
    const img = row.querySelector('img');
    if (img) img.classList.remove('tile-img');
    return row;
  }

  // Collapsible construction-status panel for pending rows. A pending row can be
  // an <a> (linked gallery), so the summary toggle is done by hand with the click
  // swallowed — otherwise opening the panel would navigate into the gallery.
  function buildBridgeStatus(info) {
    const det = el('details', 'bridge-status');
    const srcs = (info.sources || []).map(x =>
      `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` +
      (x.date ? ` <span class="bridge-status-date">${esc(x.date)}</span>` : '') + '</li>').join('');
    det.innerHTML = `
      <summary>${info.warning ? warnIcon(info.warning) : ''}Status${info.state ? ` · ${esc(info.state)}` : ''}</summary>
      <div class="bridge-status-body">
        ${info.warning ? `<p class="bridge-warn-note">${warnIcon(info.warning)}${esc(info.warning)}</p>` : ''}
        <p>${esc(info.summary || '')}</p>
        ${srcs ? `<ul class="bridge-status-sources">${srcs}</ul>` : ''}
        ${info.as_of ? `<div class="bridge-status-asof">Checked ${esc(info.as_of)}</div>` : ''}
      </div>`;
    det.addEventListener('click', e => {
      e.stopPropagation();
      if (e.target.closest('a')) return;                 // source links navigate normally
      e.preventDefault();
      if (e.target.closest('summary')) det.open = !det.open;
    });
    return det;
  }

  // Reference imagery for a not-yet-visited bridge: renders, mockups, maps and
  // construction shots pulled from HighestBridges or Chinese official/news sources.
  // These live outside the photo pipeline (no thumbnails/display variants), so this
  // is its own simple grid +
  // overlay rather than Gallery.renderGrid.
  function renderBridgeRenders(tile, s) {
    setCrumbs([{ label: DATA.title, href: '#' }, { label: tile.title, href: `#${tile.id}` },
               { label: s.title }]);
    app.innerHTML = '';
    const zh = s.name_zh ? ` <span class="count">${esc(s.name_zh)}</span>` : '';
    app.appendChild(el('div', 'section-head', `<h2>${esc(s.title)}</h2>${zh}
      <span class="count">Renders + reference</span>`));
    const grid = el('div', 'render-grid');
    s.renders.forEach((src, i) => {
      const cell = el('button', 'render-cell');
      cell.innerHTML = `<img src="${esc(src)}" loading="lazy" alt="">`;
      cell.addEventListener('click', () => openRenderOverlay(s, i));
      grid.appendChild(cell);
    });
    app.appendChild(grid);
  }

  function openRenderOverlay(s, start) {
    let i = start;
    const ov = el('div', 'render-overlay');
    ov.innerHTML = `<img src="${esc(s.renders[i])}" alt="">
      <div class="render-overlay-cap">${esc(s.title)} · <span>${i + 1}/${s.renders.length}</span></div>
      <button class="render-nav render-nav--prev" aria-label="Previous">‹</button>
      <button class="render-nav render-nav--next" aria-label="Next">›</button>
      <button class="render-close" aria-label="Close">×</button>`;
    const img = ov.querySelector('img'), cap = ov.querySelector('.render-overlay-cap span');
    const show = d => { i = (i + d + s.renders.length) % s.renders.length;
                        img.src = s.renders[i]; cap.textContent = `${i + 1}/${s.renders.length}`; };
    ov.querySelector('.render-nav--prev').addEventListener('click', e => { e.stopPropagation(); show(-1); });
    ov.querySelector('.render-nav--next').addEventListener('click', e => { e.stopPropagation(); show(1); });
    const close = () => { document.removeEventListener('keydown', onKey); ov.remove(); };
    ov.querySelector('.render-close').addEventListener('click', close);
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    const onKey = e => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') show(-1);
      else if (e.key === 'ArrowRight') show(1);
    };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
  }

  /* ---------------- gallery views ---------------- */
  function renderGalleryView(tile) {
    setCrumbs([{ label: DATA.title, href: '#' }, { label: tile.title }]);
    app.innerHTML = '';
    app.appendChild(el('div', 'section-head',
      `<h2>${esc(tile.title)}</h2>${tile.infographic ? `<span class="count">${esc(tile.infographic)}</span>` : ''}`));
    const grid = el('div');
    const photos = tile.photos || [];
    let phone = [];
    let kind = cameraKind();
    const applyFilters = () => Gallery.renderGrid(grid, Gallery.filterKind(photos, phone, kind));
    attachKindBar(grid, photos, `${COLL}/${tile.id}`, k => { kind = k; applyFilters(); },
      p => { phone = p; applyFilters(); });
    app.appendChild(grid);
    applyFilters();
  }

  // Camera/Drone chips above `grid`, swapped for Camera/Drone/Phone/Me once the
  // page's phone photos and the photos of me (localhost only) arrive. The kind
  // survives Back via ?kind=.
  function attachKindBar(grid, photos, key, onPick, onPhone) {
    const pick = k => { setHashQuery({ kind: k === 'all' ? null : k }); onPick(k); };
    const initial = parseHash().query.kind;
    let bar = Gallery.buildKindBar(photos, pick, null, initial);
    if (bar) app.appendChild(bar);
    Promise.all([Gallery.phoneFor(key), Gallery.markMe(photos)]).then(([phone, mine]) => {
      if ((!phone.length && !mine) || !grid.isConnected) return;
      const next = Gallery.buildKindBar(photos, pick, phone, initial);
      if (bar) bar.replaceWith(next); else grid.before(next);
      bar = next;
      onPhone(phone);
      onPick((initial || '').startsWith('phone') && phone.length ? 'phone' : cameraKind());
    });
  }
  // the hash's ?kind= when it needs no phone data (phone picks apply once it loads)
  function cameraKind() {
    const k = parseHash().query.kind;
    return k === 'camera' || k === 'drone' ? k : 'all';
  }

  // roofs: height-tier sections, one tile per building → its gallery
  function renderTieredTiles(tile) {
    app.innerHTML = '';
    let mastTop = null;
    if (DATA.tiles.length === 1) {
      // single-facet collection (e.g. Rooftopping): masthead instead of facet heading
      setCrumbs([]);
      const mast = buildMasthead();
      // the search sits on the title's line, out to the right
      const h1 = mast.querySelector('h1');
      mastTop = el('div', 'masthead-top');
      h1.replaceWith(mastTop);
      mastTop.appendChild(h1);
      app.appendChild(mast);
    } else {
      setCrumbs([{ label: DATA.title, href: '#' }, { label: tile.title }]);
      app.appendChild(el('div', 'section-head',
        `<h2>${esc(tile.title)}</h2>${tile.infographic ? `<span class="count">${esc(tile.infographic)}</span>` : ''}`));
    }
    // Same All/one-year bar as the Galleries index, restored from the hash so
    // Back from a building keeps the filter.
    const years = tile.years || [];
    const q = parseHash().query.year;
    const initial = q && q !== 'all' && years.includes(Number(q)) ? Number(q) : 'all';
    const asSet = y => (y === 'all' ? null : new Set([y]));
    const search = buildTierSearch(tile, parseHash().query.q || '');
    // one row: years on the left, search out to the right (wraps under on phones)
    const tools = el('div', 'tier-tools');
    if (years.length > 1) {
      tools.appendChild(buildYearBar(years, y => {
        setHashQuery({ year: y === 'all' ? null : y });
        paintTieredSections(tile, asSet(y));
        search.apply();
      }, initial));
    }
    (mastTop || tools).appendChild(search.bar);
    if (tools.children.length) app.appendChild(tools);
    const host = el('div');
    host.id = 'tier-host';
    app.appendChild(host);
    paintTieredSections(tile, asSet(initial));
    search.apply();
  }

  // selected: null = all years, otherwise Set of years to show
  function paintTieredSections(tile, selected) {
    const host = document.getElementById('tier-host');
    host.innerHTML = '';
    // `unit` names what a sub-tile is (building / site / road); roofs predate it.
    const tileUnit = tile.unit || 'building';
    (tile.sections || []).forEach(sec => {
      // a section can name its own unit (the Passes section of the Mountains page)
      const unit = sec.unit || tileUnit;
      const plural = sec.unit_plural || (sec.unit && sec.unit !== tile.unit ? null : tile.unit_plural) ||
        (unit.endsWith('s') ? unit + 'es' : unit + 's');
      const units = n => `${n} ${esc(n === 1 ? unit : plural)}`;
      const subs = sec.subtiles.filter(s =>
        !selected || (s.years || []).some(y => selected.has(y)));
      if (!subs.length) return;
      // An untitled section (highways' single flat list) renders without a header bar.
      let head = null;
      if (sec.title) {
        head = el('div', 'tier-head',
          `<h3>${esc(sec.title)}</h3><span class="count">${units(subs.length)}</span>`);
        host.appendChild(head);
      }
      const grid = el('div', 'tiles tiles--dense tiles--mosaic');
      // one year selected → tiles deep-link into that year of the building's gallery
      const only = selected && selected.size === 1 ? [...selected][0] : 'all';
      subs.forEach(s => {
        const t = buildSubtile(tile, s, only);
        t.dataset.search = searchText(s);
        grid.appendChild(t);
      });
      // the search box filters these in place: tile visibility, section count, empty state
      grid._tier = { head, units };
      host.appendChild(grid);
      observeReveal(grid, '.tile');
    });
    if (!host.children.length) {
      host.appendChild(el('p', 'gallery-empty', 'Nothing for the selected years.'));
    }
  }

  /* ---------------- tier search: fuzzy filter as you type ---------------- */
  // Lowercase, accents stripped (Évasion → evasion), punctuation to spaces.
  const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9一-鿿]+/g, ' ').trim();

  function searchText(s) {
    return fold([s.title, s.name_zh, ...(s.aka || []), s.city, s.range, s.country, s.province, s.height_label || s.subtitle,
      s.crane_m ? 'crane' : '', s.underground ? 'underground tunnel' : '', s.bridge ? 'bridge' : '',
      s.pass ? 'pass col' : '', s.reached === false ? 'not summited' : ''].join(' '));
  }

  // Optimal string alignment distance, capped: true when a and b are within `max` edits
  // (an adjacent swap counts as one, so "bishpsogate" still finds Bishopsgate).
  function within(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return false;
    let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          v = Math.min(v, prev2[j - 2] + 1);
        }
        cur.push(v);
        rowMin = Math.min(rowMin, v);
      }
      if (rowMin > max) return false;
      prev2 = prev; prev = cur;
    }
    return prev[b.length] <= max;
  }

  // One query word against a tile's folded text: a plain substring, a typo'd word
  // start (1 edit from 4 letters, 2 from 7), or its letters in order within a tight
  // span ("lmrk" → landmark). Loose enough to forgive typing, tight enough that
  // two or three letters don't match every tile.
  function wordMatches(q, text, words) {
    if (text.includes(q)) return true;
    if (q.length < 3) return false;
    const max = q.length >= 7 ? 2 : q.length >= 4 ? 1 : 0;
    if (max && words.some(w => within(q, w.slice(0, q.length), max))) return true;
    if (q.length >= 4) {
      for (let start = text.indexOf(q[0]); start >= 0; start = text.indexOf(q[0], start + 1)) {
        let i = start, k = 0;
        while (i < text.length && k < q.length && i - start <= q.length + 2) {
          if (text[i] === q[k]) k++;
          i++;
        }
        if (k === q.length) return true;
      }
    }
    return false;
  }

  function buildTierSearch(tile, initial) {
    const bar = el('div', 'tier-search');
    bar.innerHTML = `<input type="search" class="tier-search__input" autocomplete="off"
        spellcheck="false" placeholder="${esc(tile.search_placeholder || `Search ${(tile.unit || 'building')}s, cities, countries`)}"
        aria-label="Search">
      <span class="tier-search__count" aria-live="polite"></span>`;
    const input = bar.querySelector('input');
    const count = bar.querySelector('.tier-search__count');
    input.value = initial;

    function apply() {
      const host = document.getElementById('tier-host');
      if (!host) return;
      const qs = fold(input.value).split(' ').filter(Boolean);
      const tiles = [...host.querySelectorAll('.tiles .tile')];
      // Exact first: when some tiles contain every typed word, show only those, so
      // "busan" doesn't drag in "Business". Typo-tolerant matching is the fallback
      // for when nothing matches as typed.
      const exact = new Set(tiles.filter(t => qs.every(q => (t.dataset.search || '').includes(q))));
      const pass = exact.size ? (t => exact.has(t)) : (t => {
        const text = t.dataset.search || '';
        const words = text.split(' ');
        return qs.every(q => wordMatches(q, text, words));
      });
      let shown = 0, total = 0;
      host.querySelectorAll('.tiles').forEach(grid => {
        let n = 0;
        grid.querySelectorAll('.tile').forEach(t => {
          const ok = !qs.length || pass(t);
          t.hidden = !ok;
          if (ok) { n++; t.classList.add('in'); }   // reveal at once; no scroll-in fade while searching
        });
        total += grid.querySelectorAll('.tile').length;
        shown += n;
        grid.hidden = !n;
        const meta = grid._tier || {};
        if (meta.head) {
          meta.head.hidden = !n;
          meta.head.querySelector('.count').innerHTML = meta.units(n);
        }
      });
      let empty = host.querySelector('.tier-search__empty');
      if (qs.length && !shown) {
        if (!empty) host.appendChild(empty = el('p', 'gallery-empty tier-search__empty'));
        empty.textContent = `Nothing matches “${input.value.trim()}”.`;
      } else if (empty) {
        empty.remove();
      }
      count.textContent = qs.length ? `${shown} of ${total}` : '';
    }

    input.addEventListener('input', () => {
      setHashQuery({ q: input.value.trim() || null });   // Back from a building keeps the search
      apply();
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape' && input.value) { input.value = ''; input.dispatchEvent(new Event('input')); }
    });
    return { bar, apply };
  }

  function renderSubGallery(tile, s) {
    // Single-facet collections (e.g. Rooftopping) skip the facet crumb — there's no
    // intermediate nav step (home → Rooftopping → building), so don't show "On the Roofs".
    const crumbs = DATA.tiles.length === 1
      ? [{ label: DATA.title, href: '#' }, { label: s.title }]
      : [{ label: DATA.title, href: '#' }, { label: tile.title, href: `#${tile.id}` }, { label: s.title }];
    setCrumbs(crumbs);
    app.innerHTML = '';
    const sub = s.subtitle ? ` <span class="count">${esc(s.subtitle)}</span>` : '';
    const zh = s.name_zh ? ` <span class="count">${esc(s.name_zh)}</span>` : '';
    app.appendChild(el('div', 'section-head', `<h2>${esc(s.title)}</h2>${zh}${sub}
      <span class="count" id="gallery-count">${(s.photos || []).length} photos</span>`));
    // Places: a city links to its spots, a spot back to its city.
    const links = [
      ...(s.in_city && s.in_city.id ? [[`#cities/${s.in_city.id}`, `↖ ${s.in_city.title}`]] : []),
      ...(s.spots || []).map(x => [`#spots/${x.id}`, x.title])];
    if (links.length) {
      app.appendChild(el('div', 'ss-chips place-links', links.map(([href, label]) =>
        `<a class="ss-chip" href="${esc(href)}">${esc(label)}</a>`).join('')));
    }
    // lightbox caption: name · height · province/city (bridges + buildings carry these)
    const caption = [s.title, s.height_label || (s.height_m ? `${s.height_m} m` : null), s.province || s.range || s.city || null]
      .filter(Boolean).join(' · ');
    const photos = (s.photos || []).map(p => ({ ...p, title: caption }));

    // Any gallery spanning more than one year gets a year filter — a building
    // visited twice is one tile, so arriving from a filtered facet must open on
    // the year that was filtered (?year=), not on whichever visit sorts first.
    // Every gallery gets a camera/drone filter when both kinds are present. The
    // two compose.
    const grid = el('div');
    const years = [...new Set(photos.map(p => p.year).filter(Boolean))].sort((a, b) => b - a);
    const q = parseHash().query.year;
    let year = q && q !== 'all' && years.includes(Number(q)) ? Number(q) : 'all';
    let kind = cameraKind();
    let phone = [];
    const applyFilters = () => {
      const inYear = p => year === 'all' || p.year === year;
      const shown = Gallery.filterKind(photos, phone, kind).filter(inYear);
      const count = document.getElementById('gallery-count');
      // header tracks the filter, and says so when a posts-mode shape narrows it
      const shape = Gallery.orientationActive();
      if (count) count.textContent = shape
        ? `${shown.length} ${shape} of ${Gallery.filterKind(photos, phone, kind, true).filter(inYear).length} photos`
        : `${shown.length} photos`;
      Gallery.renderGrid(grid, shown);
    };
    if (years.length > 1) {
      app.appendChild(buildYearBar(years, y => {
        year = y;
        setHashQuery({ year: y === 'all' ? null : y });   // survives Back into the gallery
        applyFilters();
      }, year));
    }
    attachKindBar(grid, photos, `${COLL}/${tile.id}/${s.id}`, k => { kind = k; applyFilters(); },
      p => { phone = p.map(x => ({ ...x, title: caption })); applyFilters(); });
    app.appendChild(grid);
    applyFilters();
  }

  // All / one-year filter bar, same markup and .yearbar styling as the Galleries index
  function buildYearBar(years, onPick, initial) {
    const bar = el('div', 'yearbar');
    const opts = ['all', ...years];
    const active = opts.indexOf(initial) >= 0 ? initial : 'all';
    opts.forEach(y => {
      const b = el('button', y === active ? 'active' : '', y === 'all' ? 'All' : String(y));
      b.type = 'button';
      b.addEventListener('click', () => {
        bar.querySelectorAll('button').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        onPick(y);
      });
      bar.appendChild(b);
    });
    return bar;
  }

  /* ---------------- reels (localhost only, reels-site.js) ----------------
   * The video pipeline's reel drafts on the place pages, collapsed until opened.
   * China provinces and energy sites come matched by reel_site.py (the reel's
   * drone GPS near the page's photos; provinces also by the reel's own place
   * names); every other page (bridges, buildings, mountains, cities, spots) by
   * tools/phone_places.py from the same GPS, keyed "<collection>/<facet>/<page>". */
  let reelsToken = 0;
  async function placeReels(tile, s) {
    if (!window.ReelsSite) return;
    const token = ++reelsToken;
    const [doc, byGps] = await Promise.all([ReelsSite.load(), Gallery.reelPages()]);
    if (!doc || token !== reelsToken) return;
    const reelsFor = key => doc.reels.filter(r =>
      (COLL === 'china' && (r.pages || []).includes(key)) || (byGps[r.id] || []).includes(`${COLL}/${key}`));
    let section = null;
    if (!tile) {
      if (COLL !== 'china') return;
      // the hub: every China reel, by province
      const prov = tileById('provinces');
      const groups = (prov ? allSubtiles(prov) : [])
        .map(p => ({ title: p.title, reels: reelsFor(`provinces/${p.id}`) }))
        .filter(g => g.reels.length);
      const all = [...new Set(groups.flatMap(g => g.reels))];
      if (!all.length) return;
      section = ReelsSite.master('Reels', all.length, body => fillGroups(body, groups, all),
        { note: 'by province · drafts, localhost only' });
    } else if (!s) {
      // these China facets say so when nothing is edited yet; elsewhere no reels, no section
      const always = COLL === 'china' && ['provinces', 'bridges', 'energy'].includes(tile.id);
      const groups = allSubtiles(tile)
        .map(x => ({ title: x.title, href: `#${tile.id}/${x.id}`, reels: reelsFor(`${tile.id}/${x.id}`) }))
        .filter(g => g.reels.length);
      const all = [...new Set(groups.flatMap(g => g.reels))];
      if (!all.length && !always) return;
      section = ReelsSite.master('Reels', all.length, body => {
        if (!all.length) {
          body.appendChild(el('p', 'reels-day-sub', 'No reels edited here yet.'));
          return;
        }
        fillGroups(body, groups, all);
      }, { note: `edited from these ${tile.id === 'provinces' ? 'provinces' : 'places'} · localhost only` });
    } else {
      const list = reelsFor(`${tile.id}/${s.id}`);
      if (!list.length) return;
      section = ReelsSite.master('Reels', list.length, body => {
        if (list.length <= 12) {
          body.appendChild(ReelsSite.grid(ReelsSite.sortReels(list), { showDay: true }));
          return;
        }
        // many reels (a province): by trip day, then the whole-trip ones, like the gallery
        const days = [...new Set(list.filter(r => r.day).map(r => `${r.trip}|${r.day}`))]
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const groups = days.map(k => {
          const rs = list.filter(r => `${r.trip}|${r.day}` === k);
          return { title: rs[0].day_name || `Day ${rs[0].day}`, reels: rs };
        });
        const whole = list.filter(r => !r.day);
        if (whole.length) groups.push({ title: 'Whole trip', reels: whole });
        fillGroups(body, groups, list);
      }, { note: `edited from ${s.title} · localhost only` });
    }
    if (!section || token !== reelsToken) return;
    section.classList.add('reels-place');
    const head = app.querySelector('.section-head');
    if (head) head.after(section); else app.appendChild(section);
  }

  /* ---------------- videos (localhost only, footage-site.js) ----------------
   * A building page's clips from the footage index, matched by folder name like
   * its photos (tools/footage_local.py), collapsed until opened. */
  async function placeVideos(tile, s) {
    if (!window.FootageSite || !s) return;
    const token = reelsToken;
    const section = await FootageSite.pageSection(`${COLL}/${tile.id}/${s.id}`);
    if (!section || token !== reelsToken) return;
    const head = app.querySelector('.section-head');
    if (head) head.after(section); else app.appendChild(section);
  }

  function fillGroups(body, groups, all) {
    const flow = el('div');
    const paint = kind => {
      ReelsSite.stopPlaying();
      flow.replaceChildren();
      groups.forEach(g => {
        const list = ReelsSite.sortReels(g.reels.filter(r => kind === 'all' || r.kind === kind));
        if (!list.length) return;
        const h = ReelsSite.sectionHead(g.title, '', list.length);
        if (g.href) {
          const a = el('a', 'reels-day-sub', 'Photos →');
          a.href = g.href;
          h.insertBefore(a, h.lastChild);
        }
        flow.appendChild(h);
        flow.appendChild(ReelsSite.grid(list, { showDay: true }));
      });
    };
    body.appendChild(ReelsSite.kindChips(all, paint));
    body.appendChild(flow);
    paint('all');
  }

  /* ---------------- router ---------------- */
  function route() {
    reelsToken++;
    if (DATA) setTimeout(() => {
      const h = parseHash().path;
      const [f, sid] = (h || '').split('/');
      const t = f ? tileById(f) : null;
      if (f && (!t || t.locked)) return;
      placeReels(t, t && sid ? subById(t, sid) : null);
      if (t && sid) placeVideos(t, subById(t, sid));
    }, 0);
    if (!DATA) return;
    // every view starts with app.innerHTML = '' — drop the Leaflet instance with it
    if (bridgeMap) { try { bridgeMap.remove(); } catch (e) { /* already gone */ } bridgeMap = null; }
    const hash = parseHash().path;   // filters ride in the ?query part, not the route
    window.scrollTo(0, 0);
    if (!hash) return DATA.tiles.length === 1 ? renderFacet(DATA.tiles[0]) : renderHub();
    const [facetId, subId] = hash.split('/');
    const tile = tileById(facetId);
    if (!tile) return renderHub();
    if (tile.locked) {
      renderHub();
      if (window.Unlock && !window.Unlock.unlocked()) window.Unlock.open({});
      return;
    }
    // Public preview (Bridges for locked visitors): the list is open, the
    // galleries behind it are not. A deep link lands on the list + password prompt.
    if (tile.preview && subId) {
      history.replaceState(null, '', `#${tile.id}`);
      renderFacet(tile);
      if (window.Unlock && !window.Unlock.unlocked()) window.Unlock.open({});
      return;
    }
    const s = subById(tile, subId);
    if (window.SiteAnalytics) SiteAnalytics.track('collection_view', {
      collection: COLL, facet: tile.id, section: s ? s.id : ''
    });
    if (!subId) return renderFacet(tile);
    const extra = hash.split('/')[2];
    // reference imagery (renders/mockups) hangs off pending bridge rows
    if (s && extra === 'renders' && (s.renders || []).length) return renderBridgeRenders(tile, s);
    // not-done subtiles can still carry a linked gallery (bridge visited under construction)
    if (!s || !(s.done || (s.photos || []).length)) return renderFacet(tile);
    renderSubGallery(tile, s);
  }

  // Unlocked visitors get the full dataset; everyone else the public one.
  // (Collections without a separate full file fall through to the base name.)
  async function loadData() {
    if (window.Unlock && window.Unlock.unlocked()) {
      try {
        const r = await fetch(`collections/${COLL}.all.json?t=` + Date.now());
        if (r.ok) return await r.json();
      } catch (e) { /* fall through */ }
    }
    const r = await fetch(`collections/${COLL}.json?t=` + Date.now());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  }

  loadData()
    .then(data => {
      DATA = data;
      window.addEventListener('hashchange', route);
      route();
    })
    .catch(err => { app.innerHTML = `<p class="gallery-empty">Could not load data: ${esc(err.message)}</p>`; })
    .then(() => Gallery.openLinked());     // after a link to one of its photos
})();
