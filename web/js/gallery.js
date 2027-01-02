/**
 * Shared thumbnail-grid + PhotoSwipe lightbox, reused by the China hub (and later Blogs).
 * Photo references are {trip, id} (+ optional year/title); images resolve to the same
 * webp the map uses — locally via the trips/<slug> symlinks, on deploy via the R2 proxy.
 */
window.Gallery = (function () {
  // Local preview serves images through web/trips/<slug>/{thumbnails,display} symlinks
  // (which deploy never ships); in production the same keys live behind the /photos
  // R2 proxy. Pick by hostname; window.CHINA_PHOTO_BASE still overrides.
  // Match LAN IPs / *.local too, so the wrangler dev server reached from a phone
  // (e.g. http://192.168.x.x:8788) still uses the /trips symlinks — otherwise every
  // cover 404s through the (locally unbound) R2 proxy and shows a 🔒 placeholder.
  // Production runs on *.pages.dev / a custom domain, none of which match these.
  const HOST = location.hostname;
  const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(HOST) ||
    HOST.endsWith('.local') ||
    /^10\./.test(HOST) || /^192\.168\./.test(HOST) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(HOST);
  const PHOTO_BASE = (window.CHINA_PHOTO_BASE || (LOCAL ? '/trips' : '/photos'));

  // Drone vs camera, from the filename convention (DJI_* = drone).
  function photoKind(ref) {
    return /^dji/i.test(ref.id || '') ? 'drone' : 'camera';
  }

  // Posts mode (posts.js: the posts_ui cookie rides along with the owner-only
  // posts_auth one) adds a Portrait / Landscape pair to every filter bar, for
  // getting a feel for a post's shape. The pick holds across pages this session.
  const postsMode = () => document.cookie.split(';').some(c => /^\s*posts_ui=./.test(c));
  const ORIENT_KEY = 'postsOrientation';
  let orientation = null;   // null | 'portrait' | 'landscape'
  try { orientation = sessionStorage.getItem(ORIENT_KEY) || null; } catch (e) { /* storage off */ }
  const isPortrait = p => (p.ar || 1.5) < 1;
  const isLandscape = p => (p.ar || 1.5) > 1;
  const byOrientation = list => !orientation || !postsMode() ? list
    : list.filter(orientation === 'portrait' ? isPortrait : isLandscape);

  // "Me" (localhost: the face index's photos of me, camera and phone alike) narrows
  // whichever kind is picked. Held across the pages of one visit like the shape pick.
  let meOnly = false;

  /**
   * Camera/Drone filter chips for any photo list where both kinds appear, plus,
   * when `phone` is given (localhost: phoneFor()), a Phone chip; then a Me toggle
   * when any photo here is flagged `me` (markMe() for camera ones). "All" stays
   * the camera + drone set; phone photos only show when picked. In posts mode a
   * Portrait / Landscape pair sits at the right end of the row. Returns null when
   * there is nothing to pick. onPick gets 'all' | 'camera' | 'drone' | 'phone'
   * (and fires again, same kind, when Me or the shape changes); filterKind()
   * applies every pick.
   */
  function buildKindBar(photos, onPick, phone, initial) {
    const counts = { camera: 0, drone: 0 };
    photos.forEach(p => counts[photoKind(p)]++);
    phone = phone || [];
    const anyMe = photos.some(p => p.me) || phone.some(p => p.me);
    if (initial === 'phone-me') { initial = 'phone'; meOnly = true; }   // the old link form
    if (!anyMe) meOnly = false;              // nothing to narrow to on this page
    const mixed = counts.camera && counts.drone;
    const posts = postsMode();
    if (!mixed && !phone.length && !posts && !anyMe) return null;
    const bar = document.createElement('div');
    bar.className = 'kindbar';
    bar.style.cssText = 'display:flex;gap:8px;margin:10px 0;flex-wrap:wrap';
    const defs = [['all', `All (${photos.length})`]];
    if (mixed) defs.push(['camera', `Camera (${counts.camera})`], ['drone', `Drone (${counts.drone})`]);
    if (phone.length) defs.push(['phone', `Phone (${phone.length})`]);
    const style = (on, sub) => 'border-radius:999px;padding:8px 15px 7px;cursor:pointer;font-size:14px;line-height:1;' +
      'font-family:var(--head,inherit);letter-spacing:.1em;text-transform:uppercase;transition:background .2s,color .2s;' +
      (sub && !on ? 'border-style:dashed;' : '') + (on
        ? 'background:#fff;color:#111;border:1px solid #fff'
        : 'background:none;color:#ddd;border:1px solid #444');
    let current = defs.some(d => d[0] === initial) ? initial : 'all';
    const orients = [];
    let meBtn = null;
    const refire = () => { paint(); onPick(current); };
    const paint = () => {
      bar.querySelectorAll('button[data-kind]').forEach(x => { x.style.cssText = style(x.dataset.kind === current); });
      // Me counts within the picked kind; the shape pair within the kind and Me
      const kindList = filterKind(photos, phone, current, true, true);
      if (meBtn) {
        const n = kindList.filter(p => p.me).length;
        meBtn.textContent = `Me (${n})`;
        meBtn.insertAdjacentHTML('afterbegin', '<i class="ico ico-person"></i>');
        meBtn.style.cssText = style(meOnly, true);
        meBtn.hidden = !n && !meOnly;
      }
      const base = filterKind(photos, phone, current, true);
      orients.forEach(([b, val, label, test]) => {
        b.textContent = `${label} (${base.filter(test).length})`;
        b.style.cssText = style(orientation === val) + (val === 'portrait' ? ';margin-left:auto' : '');
      });
    };
    defs.forEach(([val, label]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if (val !== 'all') b.insertAdjacentHTML('afterbegin', `<i class="ico ico-${val}"></i>`);
      b.dataset.kind = val;
      b.addEventListener('click', () => { current = val; refire(); });
      bar.appendChild(b);
    });
    if (anyMe) {
      meBtn = document.createElement('button');
      meBtn.type = 'button';
      meBtn.dataset.me = '1';
      meBtn.title = 'Only the photos I am in (click again for all)';
      meBtn.addEventListener('click', () => { meOnly = !meOnly; refire(); });
      bar.appendChild(meBtn);
    }
    if (posts) {
      [['portrait', '▯ Portrait', isPortrait], ['landscape', '▭ Landscape', isLandscape]].forEach(([val, label, test]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.orient = val;
        b.title = 'Posts mode: show only this shape (click again for both)';
        b.addEventListener('click', () => {
          orientation = orientation === val ? null : val;
          try {
            if (orientation) sessionStorage.setItem(ORIENT_KEY, orientation);
            else sessionStorage.removeItem(ORIENT_KEY);
          } catch (e) { /* storage off: the pick lasts this page */ }
          refire();
        });
        orients.push([b, val, label, test]);
        bar.appendChild(b);
      });
    }
    paint();
    return bar;
  }

  // {reel id: [page keys]} for the reels placed by their GPS (same file, same
  // localhost-only rule); {} elsewhere.
  function reelPages() {
    return loadPlaces().then(d => (d && d.reels) || {});
  }

  // anyShape / anyone: ignore the posts-mode shape pick / the Me toggle (the chips' own counts)
  function filterKind(photos, phone, kind, anyShape, anyone) {
    let list;
    if (kind === 'phone' || kind === 'phone-me') list = phone || [];
    else list = kind === 'all' ? photos : photos.filter(p => photoKind(p) === kind);
    if (meOnly && !anyone) list = list.filter(p => p.me);
    return anyShape ? list : byOrientation(list);
  }

  // Flags the camera / drone photos of me in `photos` (sets p.me) from the face
  // index's list in places.json; → how many. Localhost only, like phoneFor().
  function markMe(photos) {
    return loadPlaces().then(d => {
      const mine = (d && d.me_camera) || {};
      let n = 0;
      photos.forEach(p => {
        if ((mine[p.trip] || []).includes(p.id)) { p.me = true; n++; }
      });
      return n;
    });
  }

  // 'portrait' | 'landscape' while posts mode narrows grids to one shape, else null
  const orientationActive = () => (orientation && postsMode() ? orientation : null);

  /** Drops the session's shape pick when it would hide `photo` (a page about to land on it). */
  function showShapeOf(photo) {
    if (!orientationActive() || byOrientation([photo]).length) return;
    orientation = null;
    try { sessionStorage.removeItem(ORIENT_KEY); } catch (e) { /* storage off */ }
  }

  /**
   * Phone photos for a page, from web/phone/places.json (tools/phone_places.py).
   * Localhost only: the file is never deployed, and elsewhere it isn't fetched.
   * key: "trip/<slug>" or "<collection>/<facet>/<subtile>". → [] when none.
   */
  let placesP = null;
  function loadPlaces() {
    if (!placesP) {
      placesP = LOCAL
        ? fetch('/phone/places.json', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : null))
            .then(d => (d && d.schema === 'phone-places.v1' ? d : null))
            .catch(() => null)
        : Promise.resolve(null);
    }
    return placesP;
  }
  function phoneFor(key) {
    return loadPlaces().then(d => ((d && d.pages[key]) || []).map(i => {
      const p = d.photos[i];
      return { trip: p.t, id: p.i, ar: p.ar, year: Number(p.ts.slice(0, 4)),
               timestamp: p.ts, date: p.ts.slice(0, 10), folder: p.f || '', me: !!p.me, phone: true };
    }));
  }

  function photoUrl(ref, kind /* 'thumbnails' | 'display' */) {
    // "phone-" trips live in the local-only phone library (web/phone/, never
    // deployed); route them there on any host so mixed posts render locally.
    // "device": a photo added to a post draft from a device (functions/api/uploads).
    if (ref.trip === 'device') return `/api/uploads/${encodeURIComponent(ref.id)}/${kind}`;
    // "video:<clip id>": a video in a post draft; its poster frame comes from the local footage helper
    // (footage-site.js), so it only shows on this Mac's local site.
    if (typeof ref.id === 'string' && ref.id.startsWith('video:')) {
      return window.FootageSite ? FootageSite.refPosterUrl(ref) : '';
    }
    const base = ref.trip.startsWith('phone-') ? '/phone/trips' : PHOTO_BASE;
    return `${base}/${ref.trip}/${kind}/${encodeURIComponent(ref.id)}.webp`;
  }

  // Cover image failed to load (gated photo) → padlock placeholder instead of
  // a broken-image icon.
  function lockedCover(img) {
    const d = document.createElement('div');
    d.className = 'tile-cover-locked';
    d.innerHTML = '<i class="ico ico-lock"></i>Locked';
    img.replaceWith(d);
  }

  /**
   * Shared lightbox navigation across several renderGrid calls (the trip
   * gallery's per-day sections): each grid registers its displayed order, and
   * a click opens the lightbox over the concatenation of all sections instead
   * of just the clicked one — so arrow keys cross the date banners.
   */
  function createNav() {
    const sections = [];
    return {
      register() {
        const s = { order: [] };
        sections.push(s);
        return s;
      },
      locate(photo) {
        const list = [];
        sections.forEach(s => list.push(...s.order));
        return { list, index: list.indexOf(photo) };
      }
    };
  }

  function renderGrid(container, photos, opts) {
    opts = opts || {};
    const section = opts.nav ? opts.nav.register() : null;
    container.innerHTML = '';
    if (!photos || !photos.length) {
      const empty = document.createElement('p');
      empty.className = 'gallery-empty';
      empty.textContent = opts.emptyText || 'No photos yet.';
      container.appendChild(empty);
      return;
    }

    // Explicit justified-rows engine (Flickr/Google-Photos style).
    // Rows are computed in JS, so row height is EXACT for every cell in a row —
    // images render at their native aspect with zero cropping — and we control
    // the rhythm: consecutive rows open with opposite orientations (offset rows),
    // and orientations are woven through each row at their global ratio with no
    // 3-in-a-row runs. Lightbox follows the displayed order.
    const GAP = 8;
    const grid = document.createElement('div');
    grid.className = 'photo-grid';
    container.appendChild(grid);

    const arOf = p => p.ar || 1.5;
    const isL = p => arOf(p) >= 1;

    function layout() {
      const width = grid.clientWidth || container.clientWidth || 1200;
      const TARGET_H = width < 700 ? 190 : 300;
      grid.innerHTML = '';

      const rows = [];
      const order = [];

      if (opts.sequential) {
        // Keep the given order (blogs: narrative sequence matters) — plain greedy
        // justified rows, no orientation weaving.
        let row = [], sumAr = 0;
        for (const p of photos) {
          row.push(p);
          sumAr += arOf(p);
          if (sumAr * TARGET_H + GAP * (row.length - 1) >= width) {
            rows.push({ row, sumAr });
            row = []; sumAr = 0;
          }
        }
        if (row.length) rows.push({ row, sumAr });
        order.push(...photos);
      } else {

      const land = photos.filter(p => isL(p));
      const port = photos.filter(p => !isL(p));
      const totalL = land.length || 1, totalP = port.length || 1;
      let prevStart = 'P';                       // → first row opens landscape

      while (land.length || port.length) {
        const row = [];
        let sumAr = 0;
        let next = prevStart === 'L' ? 'P' : 'L';   // offset from the row above
        while (land.length || port.length) {
          if (next === 'L' && !land.length) next = 'P';
          if (next === 'P' && !port.length) next = 'L';
          const p = (next === 'L' ? land : port).shift();
          row.push(p);
          sumAr += arOf(p);
          if (sumAr * TARGET_H + GAP * (row.length - 1) >= width) break;
          // keep both orientations flowing at their global ratio…
          next = (port.length / totalP) > (land.length / totalL) ? 'P' : 'L';
          // …but never three of the same type consecutively within a row
          const n = row.length;
          if (n >= 2 && isL(row[n - 1]) === isL(row[n - 2]) &&
              isL(row[n - 1]) === (next === 'L')) {
            if (next === 'L' && port.length) next = 'P';
            else if (next === 'P' && land.length) next = 'L';
          }
        }
        prevStart = isL(row[0]) ? 'L' : 'P';
        rows.push({ row, sumAr });
        order.push(...row);
      }

      }

      if (section) section.order = order;
      rows.forEach(({ row, sumAr }, ri) => {
        let h = (width - GAP * (row.length - 1)) / sumAr;
        if (ri === rows.length - 1 && h > TARGET_H * 1.18) h = TARGET_H; // sparse last row
        const rowEl = document.createElement('div');
        rowEl.className = 'photo-row';
        row.forEach(p => {
          const cell = document.createElement('button');
          cell.className = 'photo-cell';
          cell.type = 'button';
          if (p.trip && p.id) { cell.dataset.trip = p.trip; cell.dataset.id = p.id; }
          cell.style.width = `${(arOf(p) * h).toFixed(2)}px`;
          cell.style.height = `${h.toFixed(2)}px`;
          const img = document.createElement('img');
          img.loading = 'lazy';
          img.decoding = 'async';
          img.alt = '';
          img.src = photoUrl(p, 'thumbnails');
          // a sharper copy for big cells and sharp screens (js/photo-load.js); the local phone library,
          // device uploads and video posters have only the one size
          if (window.PhotoLoad && p.trip && !/^(phone-|device$|blog-)/.test(p.trip) && !String(p.id).startsWith('video:')) {
            PhotoLoad.cell(img, p, Math.max(arOf(p), 1) * h);
          }
          cell.appendChild(img);
          cell.openPhoto = how => {
            const { list, index } = section ? opts.nav.locate(p) : { list: order, index: order.indexOf(p) };
            openLightbox(list, index, Object.assign({ from: img }, how));
          };
          cell.addEventListener('click', () => cell.openPhoto());
          rowEl.appendChild(cell);
        });
        grid.appendChild(rowEl);
      });
      // Owner-only Posts feature (no-op stub when locked); called after every
      // (re)layout because a relayout rebuilds all cells.
      if (window.Posts) Posts.onGridRender(grid, order);
    }

    layout();
    if (window.ResizeObserver) {
      let raf = 0, lastW = grid.clientWidth;
      new ResizeObserver(() => {
        const w = grid.clientWidth;
        if (Math.abs(w - lastW) < 2) return;
        lastW = w;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(layout);
      }).observe(grid);
    }
  }

  // Trackpad / mouse-wheel zoom for desktop (same fix as the map's lightbox):
  // a macOS trackpad pinch arrives as a wheel event with ctrlKey=true; PhotoSwipe
  // v4 has no desktop wheel-zoom, so without this the browser zooms the whole
  // page and PhotoSwipe treats the scroll as a close gesture. Intercept at
  // document level (capture, before PhotoSwipe) and zoom the slide instead.
  function addWheelZoom(gallery, pswpEl) {
    const MAX_ZOOM = 3;
    let targetZoom = null;   // accumulated target (live zoom isn't readable mid-gesture)

    function minZoom() {
      return (gallery.currItem && gallery.currItem.initialZoomLevel) || 0.1;
    }

    function onWheel(e) {
      if (!pswpEl.classList.contains('pswp--open')) return;
      // Overlays (e.g. the posts picker) stack above the lightbox in <body>;
      // wheel events on them must scroll the overlay, not zoom the photo.
      if (e.target instanceof Element && !pswpEl.contains(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (targetZoom === null) targetZoom = gallery.getZoomLevel();
      const factor = e.ctrlKey ? 0.01 : 0.0025;   // pinch deltas are small, wheel large
      targetZoom = Math.min(MAX_ZOOM,
        Math.max(minZoom(), targetZoom * Math.exp(-e.deltaY * factor)));
      gallery.zoomTo(targetZoom, { x: e.clientX, y: e.clientY }, 0);
    }

    document.addEventListener('wheel', onWheel, { passive: false, capture: true });
    gallery.listen('afterChange', () => { targetZoom = null; });
    gallery.listen('destroy', () => {
      document.removeEventListener('wheel', onWheel, { capture: true });
    });
  }

  // Localhost only: a "Finder" button in the viewer's top bar reveals the photo's
  // edited file (the Lightroom export the site was built from) in Finder, via the
  // local helper on 127.0.0.1:8791 (tools/reels_local.py, started by serve.sh).
  // The viewer element is shared by every open, so the button is added once and
  // reads the current item at click time.
  const askHelper = (path, opts) => (window.ReelsSite && ReelsSite.ask ? ReelsSite.ask(path, opts)
    : fetch('http://127.0.0.1:8791' + path, opts));
  function addFinderButton(gallery, pswpEl) {
    const bar = pswpEl.querySelector('.pswp__top-bar');
    if (!bar) return;
    let btn = bar.querySelector('.finder-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pswp__button finder-btn';
      btn.title = 'Show the edited file in Finder';
      btn.textContent = 'Finder';
      bar.insertBefore(btn, bar.querySelector('.pswp__button--close') || null);
    }
    btn.onclick = async e => {
      e.stopPropagation();
      const ref = gallery.currItem && gallery.currItem.ref;
      if (!ref || !ref.trip || !ref.id) return;
      const say = (t, ms) => { btn.textContent = t; setTimeout(() => { btn.textContent = 'Finder'; }, ms); };
      try {
        const r = await askHelper(`/reveal?trip=${encodeURIComponent(ref.trip)}&id=${encodeURIComponent(ref.id)}`,
          { cache: 'no-store' });
        say(r.ok ? 'Shown' : 'Not found', 1500);
      } catch (err) {
        say('Helper off', 2500);     // reels_local.py is not running (serve.sh starts it)
      }
    };
  }

  // ── A link to one photo ──────────────────────────────────────────────────
  // https://ryanmcl.com/photo/<trip>/<photo name> opens that photo full screen in its trip's gallery
  // (functions/photo, gallery.html, gallery-page.js). The trip is part of it because the same photo name
  // turns up in several trips.
  //
  // Taken from any other page it ends in ?from=<that page> (china/roads/x is /china#roads/x) and opens there,
  // for a visitor who can open that page; for anyone else it opens in the gallery. A page takes part by calling
  // Gallery.openLinked() once its photos are drawn. A page that needs See All goes by its code from
  // collections/link_pages.json (build_link_pages.py).
  const PAGE = /^[\w-]+(\/[\w.-]+)*$/, CODE = /^(?=.*\d)[a-z\d]{4}$/;
  const BLOG_TRIP = /^blog-(.+?)(-private)?$/;     // the "trip" of pictures that only belong to a blog
  const FOLDERS = ['blogs'];     // /blogs/<slug> is a page; of any other page, what follows its name is its #place
  function pageOf(url) {
    const path = url.pathname.replace(/^\/|\.html$/g, '');
    const place = path.includes('/') ? '' : url.hash.slice(1).split('?')[0];
    const page = place ? `${path}/${place}` : path;
    return PAGE.test(page) ? page : '';
  }
  function addressOf(page) {
    const [first, ...rest] = page.split('/');
    return FOLDERS.includes(first) ? [`/${page}`, ''] : [`/${first}`, rest.length ? `#${rest.join('/')}` : ''];
  }
  const unlocked = () => /(?:^|;\s*)all_access_ui=[^;]/.test(document.cookie);     // as js/unlock.js, which not every page has
  let pageList = null;
  const pages = () => pageList = pageList || fetch('/collections/link_pages.json', { cache: 'no-cache' })
    .then(r => r.ok ? r.json() : null).catch(() => null).then(d => d || { open: [], codes: {} });

  /** The address of a photo's own page, or null when it has none: phone photos and videos (this Mac only),
   *  photos added to a post from a device. A picture that only belongs to a blog opens in that blog. */
  function photoPath(ref) {
    if (!ref || !ref.trip || !ref.id || /^(phone-|device$)/.test(ref.trip) || /^video:/.test(ref.id)) return null;
    // brackets too: chat apps end a link at one
    const part = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return `/photo/${part(ref.trip)}/${part(ref.id)}`;
  }

  /** The link to a photo from `page` ('' = none). `list` is link_pages.json for a visitor with See All, undefined
   *  until it is here, and null for anyone else: every page they are on is open to all. */
  function linkPath(ref, page, list) {
    if (!photoPath(ref)) return null;
    const nameOf = p => list === null || (list && list.open.includes(p)) ? p : (list && list.codes[p]) || '';
    const own = BLOG_TRIP.exec(ref.trip), blog = own ? `blogs/${own[1]}` : '';
    const trip = own && own[2] ? nameOf(blog) : ref.trip;
    const path = trip && photoPath({ trip, id: ref.id });
    const from = page && page !== blog ? nameOf(page) : '';
    return path ? path + (from ? `?from=${from}` : '') : null;
  }

  // The photo this page was opened for, by such a link.
  const linked = (() => {
    const q = new URLSearchParams(location.search);
    const id = q.get('view') === 'full' && q.get('photo');
    return id ? { trip: q.get('trip') || '', id } : null;
  })();
  let reopens = false;     // this page takes part
  /** The cover js/i18n.js put up for the linked photo goes. */
  function uncover() {
    const root = document.documentElement;
    root.classList.add('photo-link-done');
    setTimeout(() => root.classList.remove('photo-link', 'photo-link-done'), 300);
  }

  /** For a page to call once its photos are drawn: opens the linked photo, if there is one. */
  function openLinked() {
    reopens = true;
    if (!linked) return;
    const cell = [...document.querySelectorAll('.photo-cell')].find(c => c.dataset.id === linked.id &&
      (linked.trip ? c.dataset.trip === linked.trip : BLOG_TRIP.test(c.dataset.trip || '')));
    if (cell) {
      cell.scrollIntoView({ block: 'center' });
      cell.openPhoto({ instant: true });
      uncover();
      return;
    }
    // Not here (any more): its own link, which is the gallery's, or that of the blog it belongs to.
    const own = BLOG_TRIP.exec(linked.trip);
    const here = !linked.trip || (own && pageOf(location) === `blogs/${own[1]}`);
    location.replace(here ? location.pathname + location.hash : photoPath(linked));
  }

  /** For the gallery page: on to the page the link was taken from. False when it opens here after all. */
  async function goToPage() {
    const q = new URLSearchParams(location.search), trip = q.get('trip') || '';
    const own = BLOG_TRIP.exec(trip);
    for (const from of [q.get('from'), own ? `blogs/${own[1]}` : CODE.test(trip) ? trip : '']) {
      let page = from || '';
      if (CODE.test(page)) {
        const { codes } = unlocked() ? await pages() : { codes: {} };
        page = Object.keys(codes).find(p => codes[p] === from) || '';
      }
      if (!PAGE.test(page)) continue;
      const [path, place] = addressOf(page);
      // the site answers an address it doesn't know with the home page, which shows no photos
      const open = await fetch(path, { redirect: 'manual' })
        .then(async r => r.ok && /js\/gallery\.js/.test(await r.text())).catch(() => false);
      if (!open) continue;
      q.delete('from');
      if (CODE.test(trip)) q.delete('trip');
      location.replace(`${path}?${q}${place}`);
      return true;
    }
    return false;
  }

  /**
   * While a photo is open the address bar shows its own link, to copy from there; closing the viewer puts the
   * page's address back. Not on the Posts page, which keeps the open post in its address. For the owner (this
   * Mac, or posts mode) the photo's name also stands under the counter, to find the file by.
   */
  function followPhoto(gallery, pswpEl) {
    const bar = pswpEl.querySelector('.pswp__top-bar');
    if (bar && !bar.querySelector('.photo-name')) {     // the viewer element is shared by every open
      bar.insertAdjacentHTML('beforeend', '<div class="photo-name" translate="no"></div>');
    }
    const name = bar && bar.querySelector('.photo-name');
    const current = () => gallery.currItem && gallery.currItem.ref;
    const showName = () => {
      const ref = current();
      if (name) name.textContent = (LOCAL || postsMode()) && ref && ref.id && !/^video:/.test(ref.id) ? ref.id : '';
    };
    gallery.listen('afterChange', showName);
    showName();
    if (document.getElementById('posts-app')) return;

    const home = new URL(location.href);
    if (home.searchParams.get('view') === 'full') {
      ['photo', 'view', 'from', ...(reopens ? ['trip'] : [])].forEach(k => home.searchParams.delete(k));
    }
    const page = reopens ? pageOf(home) : '';
    // what the page loads by a relative address still comes from where the page is, not from /photo/<trip>/
    const base = document.createElement('base');
    base.href = home.href;
    document.head.prepend(base);
    // straight from the prototype: the visitor counter watches history.replaceState and would count every swipe
    const address = url => { try { History.prototype.replaceState.call(history, history.state, '', url); } catch (e) { /* too many at once */ } };
    let timer = 0, closed = false, list = unlocked() ? undefined : null;
    const show = () => {
      clearTimeout(timer);
      timer = setTimeout(() => address(linkPath(current(), page, list) || home.href), 150);
    };
    if (page && !list && list !== null) pages().then(l => { list = l; if (!closed) show(); });
    const stop = () => { clearTimeout(timer); window.removeEventListener('popstate', back); base.remove(); closed = true; };
    // Back while a photo is open: the browser has already gone to the page's previous place, so close the photo
    // and let the page follow (from /photo/... it isn't told that its # changed).
    const back = () => {
      stop();
      gallery.close();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    window.addEventListener('popstate', back);
    gallery.listen('afterChange', show);
    gallery.listen('close', () => { if (!closed) { address(home.href); stop(); } });
    show();
  }
  // Forward again to a photo that Back closed: load its page.
  window.addEventListener('popstate', () => { if (location.pathname.startsWith('/photo/')) location.reload(); });

  // a sped-up video of a post plays at its speed (the slides are made from HTML text, so it is set when one starts)
  document.addEventListener('play', e => {
    const v = e.target;
    if (v && v.dataset && v.dataset.speed && v.closest('.pswp-video-slide')) v.playbackRate = Number(v.dataset.speed);
  }, true);

  function openLightbox(photos, index, opts) {
    const pswpEl = document.querySelector('.pswp');
    if (!pswpEl || typeof PhotoSwipe === 'undefined') return;
    const items = photos.map(p => {
      // A post draft's video (footage-site.js): a slide with the player, from the chosen part when there is one.
      if (window.FootageSite && FootageSite.isVideoRef(p)) {
        const cid = FootageSite.clipIdOf(p);
        const frag = typeof p.t0 === 'number' && typeof p.t1 === 'number' ? `#t=${p.t0},${p.t1}` : '';
        const wrap = document.createElement('div');
        wrap.className = 'pswp-video-slide';
        const v = document.createElement('video');
        v.controls = true;
        v.playsInline = true;
        v.preload = 'none';
        v.poster = FootageSite.refPosterUrl(p);
        if (FootageSite.normSpeed(p.speed) > 1) v.dataset.speed = String(FootageSite.normSpeed(p.speed));
        v.src = FootageSite.playUrl(cid) + frag;
        wrap.appendChild(v);
        return { html: wrap.outerHTML, title: p.title || '', ref: p };
      }
      // aspect ratio from build-time data sizes the slide exactly; display webps
      // are 2160px on the longest edge
      const ar = p.ar || 1.5;
      const w = ar >= 1 ? 2160 : Math.round(2160 * ar);
      const h = ar >= 1 ? Math.round(2160 / ar) : 2160;
      return {
        src: photoUrl(p, 'display'),
        msrc: photoUrl(p, 'thumbnails'),
        w, h, _needsSize: !p.ar,
        title: p.title || '',
        ref: p
      };
    });
    // The photo grows out of its thumbnail and shrinks back into it. The same photo can be on the page twice
    // (Highlights and its day), so: the one that was clicked, else one that is on screen, else a plain fade.
    const from = opts && opts.from;
    const cellsOf = i => {
      const p = items[i] && items[i].ref;
      if (!p || !p.id) return [];
      return [...document.querySelectorAll(`.photo-cell[data-id="${CSS.escape(p.id)}"]`)]
        .filter(c => c.dataset.trip === p.trip).map(c => c.querySelector('img')).filter(Boolean);
    };
    const onScreen = el => { const r = el.getBoundingClientRect(); return r.width && r.bottom > 80 && r.top < innerHeight - 20; };
    const thumbOf = i => (i === index && from && from.isConnected && onScreen(from) ? from : cellsOf(i).find(onScreen));
    if (from && items[index] && items[index].msrc) items[index].msrc = from.currentSrc || from.src;
    const gallery = new PhotoSwipe(pswpEl, PhotoSwipeUI_Default, items, {
      index, history: false, loop: true, shareEl: false,
      showAnimationDuration: opts && opts.instant ? 0 : 360, hideAnimationDuration: 320,
      getThumbBoundsFn: i => {
        const el = thumbOf(i);
        if (!el) return undefined;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top + window.pageYOffset, w: r.width };
      },
      fullscreenEl: false, tapToClose: false, bgOpacity: 0.96, showHideOpacity: !from,
      // a video slide's own controls take clicks and drags instead of the viewer
      isClickableElement: el => el.tagName === 'A' || el.tagName === 'VIDEO'
    });
    gallery.listen('gettingData', (idx, item) => {
      if (!item._needsSize) return;
      const img = new Image();
      img.onload = () => {
        item.w = img.naturalWidth; item.h = img.naturalHeight;
        item._needsSize = false;
        gallery.invalidateCurrItems(); gallery.updateSize(true);
      };
      img.src = item.src;
    });
    // video slides: only the one on screen plays
    const pauseVideos = () => pswpEl.querySelectorAll('.pswp-video-slide video').forEach(v => v.pause());
    gallery.listen('beforeChange', pauseVideos);
    gallery.listen('close', pauseVideos);
    // Closed on another photo than it opened with: bring that one's thumbnail into view to land on.
    if (from) gallery.listen('close', () => {
      const i = gallery.getCurrentIndex();
      const cells = cellsOf(i);
      if (cells.length && !cells.some(onScreen)) cells[cells.length - 1].scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    // A clicked video slide would keep the keyboard: the browser's player then takes ← → to seek and the page
    // never sees them. So the focus goes straight back to the viewer (← → Esc move through the post's photos
    // and videos as usual), and space plays / pauses the video on screen.
    const keepFocus = e => {
      if (e.target instanceof HTMLVideoElement) {
        setTimeout(() => { e.target.blur(); pswpEl.focus({ preventScroll: true }); }, 0);
      }
    };
    const spacePlays = e => {
      if (e.key !== ' ' || e.ctrlKey || e.altKey || e.metaKey || !pswpEl.classList.contains('pswp--open')) return;
      if (e.target instanceof Element && !pswpEl.contains(e.target) && e.target !== document.body) return;
      const v = gallery.currItem && gallery.currItem.container && gallery.currItem.container.querySelector('video');
      if (!v) return;
      e.preventDefault();
      if (v.paused) v.play().catch(() => {}); else v.pause();
    };
    pswpEl.addEventListener('focusin', keepFocus);
    document.addEventListener('keydown', spacePlays, true);
    gallery.listen('destroy', () => {
      pswpEl.removeEventListener('focusin', keepFocus);
      document.removeEventListener('keydown', spacePlays, true);
    });
    addWheelZoom(gallery, pswpEl);
    if (LOCAL) addFinderButton(gallery, pswpEl);
    gallery.init();
    followPhoto(gallery, pswpEl);
    if (window.SiteAnalytics) SiteAnalytics.attachLightbox(gallery, 'gallery');
    if (window.Posts) Posts.attachLightbox(gallery, pswpEl, opts);
  }

  // In-page player for phone videos (uncompressed NAS originals; the <video>
  // element range-streams them just like a tab would). Esc / ✕ / backdrop
  // click closes; Esc is captured so an overlay underneath doesn't also close.
  function openVideo(url, label) {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:3000;background:rgba(0,0,0,.92);' +
      'display:flex;align-items:center;justify-content:center';
    const vid = document.createElement('video');
    vid.src = url;
    vid.controls = true;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.style.cssText = 'max-width:96vw;max-height:92vh;outline:none';
    const onKey = e => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      close();
    };
    const close = () => {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();   // actually release the stream
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
    };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.style.cssText = 'position:absolute;top:14px;right:16px;background:rgba(0,0,0,.6);' +
      'color:#fff;border:1px solid #555;border-radius:6px;padding:4px 10px;' +
      'cursor:pointer;font-size:15px';
    x.addEventListener('click', close);
    ov.append(vid, x);
    if (label) {
      const cap = document.createElement('div');
      cap.textContent = label;
      cap.style.cssText = 'position:absolute;bottom:12px;left:16px;color:#ccc;' +
        'font:12px -apple-system,sans-serif;opacity:.8';
      ov.appendChild(cap);
    }
    document.body.appendChild(ov);
  }

  return { photoUrl, followPhoto, openLinked, goToPage, uncover, renderGrid, openLightbox, openVideo, lockedCover, photoKind, buildKindBar, filterKind,
           orientationActive, showShapeOf, phoneFor, markMe, reelPages, createNav, isLocal: LOCAL };
})();
