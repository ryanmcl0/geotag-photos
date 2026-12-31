/**
 * The big photo at the top of a trip's gallery. It runs while the page is still being read, straight after its
 * markup: when the visitor came from a tile, the same photo (already loaded there) is in place before the first
 * paint, so the tile appears to grow into this header. Otherwise the trip's own cover is looked up.
 */
window.GalleryCover = (function () {
    'use strict';
    const head = document.getElementById('gallery-head');
    const img = document.getElementById('gallery-cover-img');
    const tripId = VIEW_CONFIG.tripId;
    if (!head || !img || !tripId) return { fallback() {} };
    const phoneLib = new URLSearchParams(location.search).get('library') === 'phone';
    let set = false;

    function sharpen(ref) {
        const full = new Image();
        full.onload = () => { img.src = full.src; };
        full.src = PhotoLoad.url(ref, 'display');
    }
    function show(ref) {
        if (set) return;
        set = true;
        head.classList.add('has-cover');
        const small = PhotoLoad.url(ref, 'thumbnails');
        img.classList.add('pl', 'pl--soft');
        img.onload = () => img.classList.add('pl--in');
        img.onerror = () => { if (img.src.includes('/display/')) none(); };
        img.src = small;
        const full = new Image();
        full.onload = () => { img.src = full.src; img.classList.add('pl--in'); img.classList.remove('pl--soft'); };
        full.onerror = none;
        full.src = PhotoLoad.url(ref, 'display');
    }
    function none() { head.classList.remove('has-cover'); }

    try {
        const h = JSON.parse(sessionStorage.getItem('coverHandOff') || 'null');
        sessionStorage.removeItem('coverHandOff');
        if (h && h.trip === tripId && h.src && Date.now() - h.at < 20000) {
            set = true;
            head.classList.add('has-cover');
            img.src = h.src;
            if (h.title) document.getElementById('gallery-toolbar').innerHTML =
                '<span class="gallery-title"></span>';
            if (h.title) document.querySelector('.gallery-title').textContent = h.title;
            sharpen(h.ref);
        }
    } catch (e) { /* storage off */ }

    if (!set && !phoneLib) {
        const all = /(^|;\s*)all_access_ui=[^;]+/.test(document.cookie) ? '.all' : '';
        fetch(`collections/gallery_covers${all}.json?t=${Date.now()}`).then(r => (r.ok ? r.json() : {})).then(covers => {
            const c = covers[tripId];
            if (c && c.id) show({ trip: c.trip || tripId, id: c.id });
        }).catch(() => {});
    }

    return {
        /** A trip with no chosen cover: a landscape photo from the middle of it, as its tile shows. */
        fallback(photos) {
            if (set || phoneLib) return;
            const land = photos.filter(p => !p.ar || p.ar >= 1.3);
            const pool = land.length ? land : photos;
            const pick = pool[Math.floor(pool.length / 2)];
            if (pick) show({ trip: pick.trip || tripId, id: pick.id });
        }
    };
})();
