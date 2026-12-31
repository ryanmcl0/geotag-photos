/**
 * Home page opening: a full-screen run of photos that slowly zoom and cross-fade, each captioned with its place
 * and linked to its gallery, over the headline and the travel stats (which count up once).
 * The first photo is started by an inline script in index.html so it never waits for this file.
 */
(function () {
    'use strict';
    const hero = document.getElementById('hero');
    if (!hero) return;

    // pos: which part of the photo to keep when the screen crops it (phones crop hard).
    const SLIDES = [
        { trip: '2024-south-xinjiang', id: 'RM107101-Enhanced-NR', year: 2024, place: 'Taklamakan Desert, Xinjiang', pos: '56% 60%' },
        { trip: '2024-japan', id: 'RM107729', year: 2024, place: 'Mount Fuji, Japan', pos: '66% 50%' },
        { trip: '2024-kyrgyzstan', id: 'RM107539', year: 2024, place: 'Bokonbayevo, Kyrgyzstan', pos: '66% 50%' },
        { trip: '2026-07-china-qinghai-gansu-tibet', id: 'RM100080', year: 2026, place: 'Qaidam Basin, Qinghai', pos: '66% 55%' },
        { trip: '2026-07-china-qinghai-gansu-tibet', id: 'RM101903', year: 2026, place: 'Tanggula, Tibet', pos: '45% 60%' },
        { trip: '2026-07-china-qinghai-gansu-tibet', id: 'RM100335', year: 2026, place: 'Qaidam Basin, Qinghai', pos: '68% 60%' },
        { trip: '2026-07-china-qinghai-gansu-tibet', id: 'RM109890', year: 2026, place: 'Lenghu, Qinghai', pos: '28% 70%' },
        { trip: '2026-06-italy-dolomites', id: 'DJI_20260620181549_0041_D', year: 2026, place: 'Antelao, Dolomites', pos: '52% 45%' },
        { trip: '2024-mongolia', id: 'RM105369-Enhanced-NR', year: 2024, place: 'Tsagaan Suvarga, Mongolia', pos: '68% 70%' },
        { trip: '2022-11-northern-africa-morocco-mauritania-western-sahara', id: 'DSC02716-2', year: 2022, place: 'Iron Ore Train, Mauritania', pos: '43% 100%' }
    ];
    const HOLD = 7000;                 // how long each photo stays
    const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const stage = hero.querySelector('.hh-stage');
    const link = document.getElementById('hh-link');
    const place = document.getElementById('hh-place');
    const bars = document.getElementById('hh-bars');
    hero.style.setProperty('--hh-hold', HOLD + 'ms');

    const els = SLIDES.map((s, i) => {
        let el = i === 0 ? stage.querySelector('.hh-slide') : null;
        if (!el) {
            el = document.createElement('div');
            el.className = 'hh-slide';
            el.innerHTML = '<img alt="">';
            stage.appendChild(el);
        }
        el.firstElementChild.style.objectPosition = s.pos;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hh-bar';
        b.setAttribute('aria-label', `Photo ${i + 1} of ${SLIDES.length}: ${s.place}`);
        b.innerHTML = '<i></i>';
        b.addEventListener('click', () => go(i));
        bars.appendChild(b);
        return { el, img: el.firstElementChild, bar: b, ready: null };
    });

    function load(i) {
        const e = els[i];
        if (!e.ready) {
            e.ready = new Promise((resolve, reject) => {
                const done = () => (e.img.decode ? e.img.decode().catch(() => {}) : Promise.resolve()).then(resolve);
                if (i === 0 && e.img.complete && e.img.naturalWidth) { done(); return; }
                e.img.addEventListener('load', done, { once: true });
                e.img.addEventListener('error', () => { e.failed = true; reject(); }, { once: true });
                if (i !== 0) e.img.src = PhotoLoad.url(SLIDES[i], 'display');
            });
            e.ready.catch(() => {});
        }
        return e.ready;
    }

    let cur = -1, timer = 0, asked = 0;
    async function go(i) {
        const mine = ++asked;
        clearTimeout(timer);
        try { await load(i); } catch (err) {
            if (mine === asked && els.some(e => !e.failed)) go((i + 1) % els.length);
            return;
        }
        if (mine !== asked) return;    // another photo was asked for meanwhile
        const s = SLIDES[i];
        els.forEach((e, n) => {
            // the outgoing photo keeps zooming while it fades, so nothing jumps
            e.el.classList.toggle('is-leaving', n === cur && n !== i);
            e.el.classList.toggle('is-on', n === i);
            e.bar.classList.toggle('is-on', n === i);
            e.bar.classList.toggle('is-done', n < i);
        });
        cur = i;
        link.classList.remove('is-in');
        setTimeout(() => {
            place.textContent = `${s.place} · ${s.year}`;
            link.href = `gallery.html?trip=${encodeURIComponent(s.trip)}&year=${s.year}`;
            link.classList.add('is-in');
        }, 350);
        const next = (i + 1) % els.length;
        load(next).catch(() => {});
        if (!REDUCED) timer = setTimeout(() => go(next), HOLD);
    }
    document.addEventListener('visibilitychange', () => {
        clearTimeout(timer);
        if (!document.hidden && cur >= 0 && !REDUCED) timer = setTimeout(() => go((cur + 1) % els.length), HOLD / 2);
    });
    go(0);

    // The gallery it opens starts from the same photo (js/gallery-cover.js).
    link.addEventListener('click', () => {
        const s = SLIDES[Math.max(cur, 0)];
        try {
            sessionStorage.setItem('coverHandOff', JSON.stringify({
                trip: s.trip, src: els[Math.max(cur, 0)].img.src, ref: { trip: s.trip, id: s.id }, title: '', at: Date.now()
            }));
        } catch (err) { /* storage off */ }
        document.querySelectorAll('.vt-cover').forEach(n => n.classList.remove('vt-cover'));
        els[Math.max(cur, 0)].el.classList.add('vt-cover');
    });

    // The bar is clear over the photo and solid once the page scrolls past it.
    const nav = document.querySelector('.topnav');
    const onScroll = () => nav.classList.toggle('topnav--solid', scrollY > innerHeight * 0.6);
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    document.getElementById('hh-down').addEventListener('click', () =>
        document.querySelector('.wrap--home').scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth' }));

    // ── stats ──
    window.HomeHero = {
        countUp(root) {
            root.querySelectorAll('[data-n]').forEach((el, i) => {
                const n = +el.dataset.n;
                if (REDUCED || !n) { el.textContent = n.toLocaleString(); return; }
                const t0 = performance.now() + i * 70, ms = 1500;
                (function step(now) {
                    const k = Math.min(1, Math.max(0, (now - t0) / ms));
                    el.textContent = Math.round(n * (1 - Math.pow(1 - k, 4))).toLocaleString();
                    if (k < 1) requestAnimationFrame(step);
                })(performance.now());
            });
        }
    };
    document.dispatchEvent(new Event('homehero'));
})();
