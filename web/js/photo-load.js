/**
 * Photos that appear at once: the small thumbnail shows straight away (softened when it is stretched over a big
 * tile), and the mid-size copy fades in over it when it has loaded (tools/make_medium.py makes those). A photo
 * with no mid-size copy falls back to the full display file.
 */
window.PhotoLoad = (function () {
    'use strict';
    // Same host rule as js/gallery.js: local pages read the /trips symlinks, the live site the /photos proxy.
    const H = location.hostname;
    const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(H) || H.endsWith('.local') ||
        /^10\./.test(H) || /^192\.168\./.test(H) || /^172\.(1[6-9]|2\d|3[01])\./.test(H);
    const BASE = LOCAL ? '/trips' : '/photos';

    const url = (ref, kind) => `${BASE}/${ref.trip}/${kind}/${encodeURIComponent(ref.id)}.webp`;

    function fetchImage(src) {
        return new Promise((resolve, reject) => {
            const im = new Image();
            im.decoding = 'async';
            im.onload = () => (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(() => resolve(src));
            im.onerror = reject;
            im.src = src;
        });
    }
    const missing = new Set();      // mid-size files known not to exist this visit
    function sharpest(ref) {
        const mid = url(ref, 'medium');
        const full = () => fetchImage(url(ref, 'display'));
        if (missing.has(mid)) return full();
        return fetchImage(mid).catch(() => { missing.add(mid); return full(); });
    }

    /** Fill a cover image. opts.onError runs when nothing could be loaded (a gated photo). */
    function cover(img, ref, opts) {
        opts = opts || {};
        img.classList.add('pl', 'pl--soft');
        let sharp = false;
        img.onload = () => img.classList.add('pl--in');
        img.onerror = () => { /* no thumbnail: the sharp copy decides */ };
        img.src = url(ref, 'thumbnails');
        return sharpest(ref).then(src => {
            sharp = true;
            img.src = src;
            img.classList.add('pl--in');
            img.classList.remove('pl--soft');
        }).catch(() => { if (!sharp && opts.onError) opts.onError(img); });
    }

    // Grid cells: the thumbnail is already close to the right size, so it is only swapped where it would look
    // soft (a big cell or a sharp screen), and only for photos that are actually on screen.
    const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
        entries.forEach(e => {
            const img = e.target;
            if (!e.isIntersecting) { clearTimeout(img._plT); return; }
            clearTimeout(img._plT);
            img._plT = setTimeout(() => {      // skip photos that fly past during a fast scroll
                io.unobserve(img);
                const ref = img._plRef;
                if (noMid.has(ref.trip)) return;
                fetchImage(url(ref, 'medium')).then(src => { img.src = src; }).catch(() => noMid.add(ref.trip));
            }, 120);
        });
    }, { rootMargin: '150px' }) : null;

    // Off: only covers have a mid-size copy, so grids keep their thumbnails. Switching it on needs
    // tools/make_medium.py --all (over 1 GB more to host).
    const SHARP_GRIDS = false;
    const noMid = new Set();
    function cell(img, ref, cssLongEdge) {
        img.classList.add('pl');
        const show = () => img.classList.add('pl--in');
        if (img.complete && img.naturalWidth) show();
        else { img.addEventListener('load', show, { once: true }); img.addEventListener('error', show, { once: true }); }
        if (!SHARP_GRIDS || !io || cssLongEdge * Math.min(window.devicePixelRatio || 1, 2) < 480) return;
        img._plRef = { trip: ref.trip, id: ref.id };
        io.observe(img);
    }

    /** Remember a tile's cover so the gallery it opens can paint the same photo at once (js/gallery-cover.js). */
    function handOff(tile, img, ref, title) {
        tile.addEventListener('click', e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
            try {
                sessionStorage.setItem('coverHandOff', JSON.stringify({
                    trip: tile.dataset.tripId, src: img.currentSrc || img.src, ref, title, at: Date.now()
                }));
            } catch (err) { /* storage off: the gallery finds its own cover */ }
            document.querySelectorAll('.vt-cover').forEach(n => n.classList.remove('vt-cover'));
            img.classList.add('vt-cover');
        });
    }

    return { url, cover, cell, handOff, sharpest, LOCAL };
})();
