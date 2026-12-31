/**
 * Owner-only Instagram post drafts ("Posts").
 *
 * Included on every photo page but completely inert unless the posts_auth
 * cookie is present (set by /auth-posts, a separate owner-only password):
 * no DOM, no network, no CSS. The server re-checks the cookie on every
 * /api/posts call, so a forged cookie only ever produces 404s.
 *
 * Surfaces when unlocked:
 *  - Sitewide "Posts mode" pill (bottom-left) linking to /posts, with an ✕
 *    that exits posts mode by clearing the cookie.
 *  - "+ Post" button in every PhotoSwipe top bar (hooked via attachLightbox).
 *  - Select mode on photo grids (hooked via onGridRender from gallery.js).
 *  - The /posts manager page (initPostsPage, called by posts.html).
 *
 * All state lives server-side in one versioned JSON doc; every mutation is a
 * re-appliable function so a 409 (edited on another device) can merge cleanly.
 */
window.Posts = (function () {
    function unlocked() {
        return document.cookie.split(';').some(c => {
            const t = c.trim();
            return t.startsWith('posts_ui=') && t.length > 'posts_ui='.length;
        });
    }

    // ---------- Locked: no-op stubs + the /posts password prompt ----------

    function renderPasswordForm(root) {
        root.innerHTML = `
            <div class="posts-login">
                <h1>Posts</h1>
                <input type="password" id="posts-pw" placeholder="Password" autocomplete="current-password">
                <p class="posts-login-error" id="posts-pw-error"></p>
                <button type="button" id="posts-pw-submit">Enter</button>
            </div>`;
        const input = root.querySelector('#posts-pw');
        const error = root.querySelector('#posts-pw-error');
        async function submit() {
            const fd = new FormData();
            fd.append('password', input.value);
            try {
                const r = await fetch('/auth-posts', { method: 'POST', body: fd });
                if (r.ok) location.reload();
                else error.textContent = 'Incorrect password';
            } catch (err) {
                error.textContent = 'Error: ' + err.message;
            }
        }
        input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
        root.querySelector('#posts-pw-submit').addEventListener('click', submit);
        input.focus();
    }

    if (!unlocked()) {
        return {
            enabled: false,
            attachLightbox() {},
            onGridRender() {},
            initPostsPage() {
                const root = document.getElementById('posts-app');
                if (root) renderPasswordForm(root);
            }
        };
    }

    // ---------- Unlocked ----------

    const cssLink = document.createElement('link');
    cssLink.rel = 'stylesheet';
    cssLink.href = '/css/posts.css';
    document.head.appendChild(cssLink);

    // Sitewide "Posts mode" pill: shows on every page while the posts_auth
    // cookie is present, links to the /posts manager, and its ✕ exits posts
    // mode. posts_auth is HttpOnly, so the server clears it (and posts_ui).
    function exitPostsMode() {
        if (!confirm('Exit posts mode? You will need the posts password to get back in.')) return;
        fetch('/auth-lock', { method: 'POST', body: new URLSearchParams({ tier: 'posts' }) })
            .finally(() => location.reload());
    }

    // A thumbnail that failed to load. Phone-library photos (trip "phone-...")
    // aren't gated: web/phone/trips/* links into the RYAN drive, so locally a
    // miss means the drive isn't mounted, and away from the local site the
    // library simply isn't deployed. Say that instead of the padlock, which
    // reads as "private". Everything else keeps the padlock.
    function thumbFailed(img, ref) {
        if (isVideoRef(ref)) {
            // a video's poster comes from the local footage helper (tools/footage_local.py)
            const onMac = !!(window.FootageSite && FootageSite.onMac);
            const d = document.createElement('div');
            d.className = 'tile-cover-locked posts-phone-missing';
            d.innerHTML = '<span class="pad">🎬</span>' + (onMac ? 'Helper off' : 'Local only');
            d.title = onMac
                ? 'Video. Its poster comes from the footage helper (serve.sh starts it) and the footage index on the SSD.'
                : 'Video. Only viewable on the local site on the Mac.';
            img.replaceWith(d);
            return;
        }
        if (!(ref && ref.trip && ref.trip.startsWith('phone-'))) {
            if (window.Gallery) Gallery.lockedCover(img);
            return;
        }
        const local = !!(window.Gallery && Gallery.isLocal);
        const d = document.createElement('div');
        d.className = 'tile-cover-locked posts-phone-missing';
        d.innerHTML = '<span class="pad">📱</span>' + (local ? 'Drive not mounted' : 'Local only');
        d.title = local
            ? 'Phone photo. Its thumbnail is on the RYAN drive, which is not mounted.'
            : 'Phone photo. Only viewable on the local site.';
        img.replaceWith(d);
    }

    // Caption boxes grow with their text instead of scrolling inside a fixed
    // height. Re-fit on input, and whenever a box's width changes (a narrower box
    // wraps to more lines); the observer ignores the height changes fitting causes.
    function fitCaption(el) {
        el.style.height = 'auto';
        el.style.height = (el.scrollHeight + el.offsetHeight - el.clientHeight) + 'px';
    }
    const captionWidths = new WeakMap();
    const captionResize = new ResizeObserver(entries => {
        for (const { target } of entries) {
            const w = target.clientWidth;
            if (captionWidths.get(target) === w) continue;
            captionWidths.set(target, w);
            fitCaption(target);
        }
    });

    // ---------- Hashtag suggestions (Xiaohongshu cards, filled in automatically) ----------
    // A Xiaohongshu draft's caption gets its tags once, by itself, as soon as it
    // has a caption and photos (autoFillTags); post.tags_suggested then keeps
    // tags taken out by hand from coming back. The card's "# Hashtags" button
    // appends them on demand (appendTags). #sonyalpha is always one of them.
    // Instagram capped posts at 5 hashtags in Dec 2025 (tools/instagram_post.py
    // HASHTAG_SOFT), so it only ever fills a caption up to 5. Place tags
    // come from the site's own place data for the draft's photos: each photo's
    // country section and city/region tile in collections/places.json, and for
    // China its province tile in collections/china.json (the See All variants
    // when unlocked; both are supersets). Theme tags are config/hashtags.json,
    // published as collections/hashtags.json by build_collections.py and every
    // deploy; DEFAULT_HASHTAGS stands in until it is.
    const HASHTAG_SOFT = 5;
    const DEFAULT_HASHTAGS = {
        tags: ['#roadtrip', '#travelphotography', '#landscapephotography', '#dronephotography',
               '#documentaryphotography', '#overlanding'],
        by_country: { china: ['#chinatravel'], kyrgyzstan: ['#visitkyrgyzstan'], mongolia: ['#mongolia'] },
        sony: ['#sonyalpha'],
    };
    const TAG_RE = /(?<![\p{L}\p{N}_#])#[\p{L}\p{N}_]+/gu;
    // "Issyk-Kul" → #issykkul, "Ömnögovĭ" → #omnogovi: lowercase letters and digits only.
    const hashTag = name => '#' + String(name).replace(/^#/, '').normalize('NFD')
        .replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

    /** The tags to append to `caption` (pure). places: one {country, region}
     *  per photo, either may be missing; cfg: {tags, by_country}; drone: true /
     *  false when the photo files tell, null when unknown (drone tags then stay
     *  in their place); sony: add cfg.sony (the callers always do). Order:
     *  cfg.sony, the most common country, its most common region (at most 2
     *  place tags), that country's extras, the theme list; never one
     *  already in the caption, never past 5 hashtags in all. */
    function suggestHashtags(caption, places, cfg, drone, sony) {
        const have = new Set((caption.match(TAG_RE) || []).map(t => t.toLowerCase()));
        const most = vals => {
            const n = new Map();
            vals.filter(Boolean).forEach(v => n.set(v, (n.get(v) || 0) + 1));
            return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        };
        const country = most(places.map(p => p.country));
        const region = country && most(places.filter(p => p.country === country).map(p => p.region));
        const out = [];
        const add = t => {
            const tag = hashTag(t);
            if (tag.length > 1 && !have.has(tag) && !out.includes(tag)) out.push(tag);
        };
        if (sony) (cfg.sony || DEFAULT_HASHTAGS.sony).forEach(add);   // first, so the cut to 5 keeps it
        if (country) add(country);
        if (region && hashTag(region) !== hashTag(country)) add(region);
        if (country) ((cfg.by_country || {})[hashTag(country).slice(1)] || []).forEach(add);
        (cfg.tags || []).forEach(t => { if (!(drone === false && /drone/i.test(t))) add(t); });
        return out.slice(0, Math.max(0, HASHTAG_SOFT - have.size));
    }

    const allAccess = () => document.cookie.split(';').some(c => {
        const t = c.trim();
        return t.startsWith('all_access_ui=') && t.length > 'all_access_ui='.length;
    });
    async function collectionJson(name) {
        for (const f of allAccess() ? [name + '.all', name] : [name]) {
            try {
                const r = await fetch(`collections/${f}.json`);
                if (r.ok) return await r.json();
            } catch (e) { /* try the next */ }
        }
        return null;
    }
    const subtilesOf = tile => (tile.subtiles || [])
        .concat(...(tile.sections || []).map(s => s.subtiles || []));
    let placesP = null, chinaP = null, hashtagsP = null;

    /** {country, region} for each of the draft's photos (empty when the place
     *  data does not have it). */
    async function draftPlaces(post) {
        placesP = placesP || collectionJson('places');
        const at = new Map();
        const cities = ((await placesP) || {}).tiles?.find(t => t.id === 'cities');
        (cities?.sections || []).forEach(sec => (sec.subtiles || []).forEach(st => (st.photos || [])
            .forEach(ph => at.set(`${ph.trip}/${ph.id}`, { country: sec.title, cc: sec.id, region: st.title }))));
        const out = post.photos.map(r => ({ ...at.get(`${r.trip}/${r.id}`) }));
        if (out.some(p => p.cc === 'cn')) {          // China: the province, not the prefecture
            chinaP = chinaP || collectionJson('china');
            const prov = ((await chinaP) || {}).tiles?.find(t => t.id === 'provinces');
            const of = new Map();
            if (prov) subtilesOf(prov).forEach(st => (st.photos || [])
                .forEach(ph => of.set(`${ph.trip}/${ph.id}`, st.title)));
            post.photos.forEach((r, i) => {
                if (out[i].cc === 'cn') out[i].region = of.get(`${r.trip}/${r.id}`) || null;
            });
        }
        return out;
    }
    function hashtagConfig() {
        hashtagsP = hashtagsP || fetch('collections/hashtags.json', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : DEFAULT_HASHTAGS)).catch(() => DEFAULT_HASHTAGS);
        return hashtagsP;
    }

    /** Append the suggested hashtags to `caption` (the textarea) and save it.
     *  #sonyalpha (cfg.sony) is always one of them. Returns how many were added. */
    async function appendTags(post, caption, M) {
        const [places, cfg] = await Promise.all([draftPlaces(post), hashtagConfig()]);
        const photos = post.photos || [];
        // Drone files keep DJI's name (DJI_<date>_<n>_D...)
        const drone = photos.length ? photos.some(r => /^DJI_/i.test(r.id)) : null;
        const cur = caption.value.trim();
        const add = suggestHashtags(cur, places, cfg, drone, true);
        let next = cur;
        if (add.length) {
            const last = cur.split('\n').pop();
            next = !cur ? add.join(' ')
                : cur + (last.replace(TAG_RE, '').trim() ? '\n\n' : ' ') + add.join(' ');
            caption.value = next;
            fitCaption(caption);
        }
        M(posts => {
            const p = posts.find(x => x.id === post.id);
            if (!p) return;
            if (add.length && (p.caption || '').trim() === cur) p.caption = next;
            p.tags_suggested = true;
        });
        return add.length;
    }

    /** Once per unposted Xiaohongshu draft: append the suggested hashtags to its
     *  caption as soon as it has a caption and photos, and remember that it was
     *  done (post.tags_suggested), so tags removed by hand stay removed. The
     *  "# Hashtags" button on the card does the same on demand, any time. */
    async function autoFillTags(post, caption, M) {
        const media = (post.photos || []).length + (post.phone || []).length;
        if (post.posted || post.tags_suggested || !caption.value.trim() || !media) return;
        post.tags_suggested = true;               // no second run while this one saves
        try {
            await appendTags(post, caption, M);
        } catch (e) {
            delete post.tags_suggested;           // try again next time
        }
    }

    // ---------- Minimised run windows ("Pull", "Post to IG") ----------
    // "Minimize" hides a run's window without stopping the run or losing its output: a chip in the bottom-right
    // corner keeps showing its progress (the output's latest line while it runs, the status line after), and
    // clicking it brings the window back. The chip's ✕ (and the window's Close once the run is over) close it
    // for good.
    function dockable(overlay, status, out, label, onClose) {
        let dock = document.getElementById('posts-dock');
        if (!dock) {
            dock = document.createElement('div');
            dock.id = 'posts-dock';
            document.body.appendChild(dock);
        }
        const chip = document.createElement('div');
        chip.className = 'posts-dock-chip';
        chip.hidden = true;
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'posts-dock-open';
        open.title = 'Show the window again';
        const dot = document.createElement('span');
        dot.className = 'posts-dock-dot';
        const name = document.createElement('span');
        name.className = 'posts-dock-label';
        name.textContent = label;
        const line = document.createElement('span');
        line.className = 'posts-dock-status';
        open.append(dot, name, line);
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'posts-dock-x';
        x.textContent = '✕';
        x.title = 'Close';
        chip.append(open, x);
        dock.appendChild(chip);
        let going = false;
        const mirror = () => {
            const last = going ? out.textContent.trim().split('\n').pop().trim() : '';
            line.textContent = last || status.textContent;
            chip.title = status.textContent;
        };
        mirror();
        const watch = { childList: true, characterData: true, subtree: true };
        new MutationObserver(mirror).observe(status, watch);
        new MutationObserver(mirror).observe(out, watch);
        const api = {
            minimized: false,
            minimize() {
                api.minimized = true;
                overlay.classList.add('posts-ig-min');
                chip.hidden = false;
            },
            restore() {
                api.minimized = false;
                overlay.classList.remove('posts-ig-min');
                chip.hidden = true;
                chip.classList.remove('posts-dock-attn');
            },
            // The dot pulses while the run goes; a run that ends while minimised lights the chip up.
            running(on) {
                going = on;
                chip.classList.toggle('posts-dock-running', on);
                if (!on && api.minimized) chip.classList.add('posts-dock-attn');
                mirror();
            },
            remove() { chip.remove(); },
        };
        open.addEventListener('click', api.restore);
        x.addEventListener('click', onClose);
        return api;
    }

    // ---------- "Post to IG" (localhost Xiaohongshu cards) ----------
    // Runs ./post.py ig through the sync server (post.py start_ig_job): a dry run
    // first, its output shown here, and the real post only after "Post".
    let igOpen = false, igReloadWanted = false, igReattachTried = false;
    let igCurrent = null;     // the Post to IG window, shown or minimised: {post, isRunning, restore, close}
    let pullOpen = null;      // the Pull window, shown or minimised: {done, restore, close}
    const IG_SEEN_KEY = 'posts_ig_seen';
    // After a reload of the browser tab that started it (sessionStorage is per tab, so other tabs never show
    // it): reopen the window for a run still going, or a dry run that finished in the last 15 minutes and was
    // not closed yet, so its "Post to Instagram" is still one click away.
    async function igReattach() {
        if (igReattachTried || !SYNC_URL || !doc) return;
        igReattachTried = true;
        try {
            const r = await fetch(SYNC_URL + '/ig/job', { cache: 'no-store' });
            if (!r.ok) return;
            const st = await r.json();
            let seen = null;
            try { seen = localStorage.getItem(IG_SEEN_KEY); } catch (e) { /* private mode */ }
            const fresh = !st.done || (st.age_s != null && st.age_s < 900);
            let mine = null;
            try { mine = sessionStorage.getItem(IG_SEEN_KEY + '_mine'); } catch (e) { /* private mode */ }
            if (st.id !== mine) return;
            const post = doc.posts.find(p => p.id === st.post);
            if (post && fresh && st.id !== seen && !igOpen) igDialog(post, st);
        } catch (e) { /* no sync server */ }
    }

    function igDialog(post, attach) {
        if (igCurrent) {
            // A run still going (the sync server takes one at a time), or this post's own window with its dry
            // run done and "Post to Instagram" waiting, comes back instead of a second window.
            if (igCurrent.isRunning() || igCurrent.post.id === post.id) { igCurrent.restore(); return; }
            if (igCurrent.close()) return;      // the page is reloading
        }
        const overlay = document.createElement('div');
        overlay.className = 'posts-picker-overlay posts-ig-overlay';
        const box = document.createElement('div');
        box.className = 'posts-ig';
        const h = document.createElement('h3');
        h.textContent = `Post ${post.num ? '#' + post.num + ' ' : ''}${post.name || ''} to @ryanmcl0`;
        const status = document.createElement('div');
        status.className = 'posts-ig-status';
        const out = document.createElement('pre');
        out.className = 'posts-ig-out';
        const btns = document.createElement('div');
        btns.className = 'posts-ig-btns';
        const minBtn = document.createElement('button');
        minBtn.type = 'button';
        minBtn.className = 'posts-ig-cancel';
        minBtn.textContent = 'Minimize';
        minBtn.title = 'Tuck this window into the corner; it keeps running, click the chip to bring it back';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'posts-ig-cancel';
        cancel.textContent = 'Close';
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'posts-ig-go';
        go.textContent = 'Post to Instagram';
        go.disabled = true;
        btns.append(minBtn, cancel, go);
        box.append(h, status, out, btns);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        let running = false, closed = false, posted = false, jobId = null;
        igOpen = true;
        // → true when closing it set off the page reload it was holding back
        const close = () => {
            if (running && !confirm('It is still running and carries on without this window. Close it?')) return false;
            closed = true;
            igOpen = false;
            igCurrent = null;
            overlay.remove();
            dock.remove();
            if (jobId) try { localStorage.setItem(IG_SEEN_KEY, jobId); } catch (e) { /* private mode */ }
            if (igReloadWanted && !pullOpen) { location.reload(); return true; }
            if (posted) syncNow(false);          // brings the Posted mark onto this page
            return false;
        };
        const dock = dockable(overlay, status, out, `IG ${post.num ? '#' + post.num : post.name || ''}`, close);
        // Close only once nothing is running; until then the window minimises.
        const setRunning = on => { running = on; cancel.hidden = on; dock.running(on); };
        igCurrent = { post, isRunning: () => running, restore: dock.restore, close };
        minBtn.addEventListener('click', dock.minimize);
        cancel.addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) dock.minimize(); });

        // Terminal output → text: a "\r" progress line keeps only its last state; colour/erase codes go.
        const clean = s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n')
            .map(l => l.split('\r').filter(Boolean).pop() || '').join('\n');

        async function run(real) {
            setRunning(true);
            go.disabled = true;
            status.textContent = real ? 'Posting…' : 'Dry run: pulling the draft and checking it…';
            out.textContent = '';
            let job;
            try {
                const r = await fetch(SYNC_URL + '/ig/start', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ post: post.id, real }),
                });
                const j = await r.json();
                if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
                job = j.job;
            } catch (e) {
                setRunning(false);
                status.textContent = 'Could not start: ' + e.message +
                    ' (the sync server runs with ./serve.sh or the desktop app)';
                return;
            }
            follow(job, real);
        }
        async function follow(job, real) {
            setRunning(true);
            jobId = job;
            try { sessionStorage.setItem(IG_SEEN_KEY + '_mine', job); } catch (e) { /* private mode */ }
            let st;
            for (;;) {
                await new Promise(res => setTimeout(res, 800));
                try {
                    st = await (await fetch(`${SYNC_URL}/ig/job?id=${job}`, { cache: 'no-store' })).json();
                } catch (e) { continue; }
                if (closed) { if (st.done) break; continue; }
                const atEnd = out.scrollTop + out.clientHeight >= out.scrollHeight - 20;
                out.textContent = clean(st.output);
                if (atEnd) out.scrollTop = out.scrollHeight;
                if (st.done) break;
            }
            setRunning(false);
            const text = clean(st.output);
            if (real) {
                posted = st.code === 0 && /✅ Posted/.test(text);
                status.textContent = posted ? 'Posted ✓' : 'Not posted: see below.';
                if (posted && closed) syncNow(false);
                return;
            }
            const problems = st.code !== 0 || /⛔/.test(text);
            status.textContent = problems ? 'Dry run found problems: nothing can go out yet.'
                : 'Dry run done. This is exactly what goes out.';
            go.disabled = problems;
        }
        go.addEventListener('click', () => run(true));
        if (attach) {
            status.textContent = attach.real ? 'Posting…' : 'Dry run: pulling the draft and checking it…';
            out.textContent = clean(attach.output || '');
            follow(attach.id, attach.real);
        } else {
            run(false);
        }
    }

    // ---------- "Pull" (localhost Instagram-tab cards) ----------
    // Runs ./post.py pull <#> through the sync server (post.py start_pull_job) and shows its output.
    // "Cancel pull" asks it to stop after the step it is on (post.py cancel_pull_job): what is done is kept
    // and a later pull does the rest, e.g. after marking more faces to blur.
    function pullDialog(post) {
        if (pullOpen) {
            // A pull still going comes back (the sync server runs one at a time); a finished one makes way.
            if (!pullOpen.done) { pullOpen.restore(); return; }
            if (pullOpen.close()) return;       // the page is reloading
        }
        const overlay = document.createElement('div');
        overlay.className = 'posts-picker-overlay posts-ig-overlay';
        const box = document.createElement('div');
        box.className = 'posts-ig';
        const h = document.createElement('h3');
        h.textContent = `./post.py pull ${post.num}: ${post.name || ''}`;
        const status = document.createElement('div');
        status.className = 'posts-ig-status';
        status.textContent = 'Starting…';
        const out = document.createElement('pre');
        out.className = 'posts-ig-out';
        const btns = document.createElement('div');
        btns.className = 'posts-ig-btns';
        const minBtn = document.createElement('button');
        minBtn.type = 'button';
        minBtn.className = 'posts-ig-cancel';
        minBtn.textContent = 'Minimize';
        minBtn.title = 'Tuck this window into the corner; the pull keeps going, click the chip to bring it back';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'posts-ig-cancel';
        closeBtn.textContent = 'Close';
        closeBtn.hidden = true;                   // shown once the pull is over; until then it minimises
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'posts-ig-cancel';
        stopBtn.textContent = 'Cancel pull';
        stopBtn.title = 'Stop after the current photo or video; what is done is kept, pull again later';
        stopBtn.hidden = true;
        btns.append(stopBtn, minBtn, closeBtn);
        box.append(h, status, out, btns);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        let closed = false;
        // → true when closing it set off the page reload a sync was holding back
        const close = () => {
            closed = true;
            overlay.remove();
            dock.remove();
            if (pullOpen === me) pullOpen = null;
            if (igReloadWanted && !igOpen) { location.reload(); return true; }
            return false;
        };
        const dock = dockable(overlay, status, out, `Pull #${post.num}`, close);
        const me = { done: false, restore: dock.restore, close };
        pullOpen = me;
        const finish = () => { me.done = true; closeBtn.hidden = false; dock.running(false); };
        dock.running(true);
        minBtn.addEventListener('click', dock.minimize);
        closeBtn.addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) dock.minimize(); });
        const clean = s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n')
            .map(l => l.split('\r').filter(Boolean).pop() || '').join('\n');
        (async () => {
            let job;
            try {
                const r = await fetch(SYNC_URL + '/pull/start', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ num: post.num }),
                });
                const j = await r.json();
                if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
                job = j.job;
            } catch (e) {
                status.textContent = 'Could not start: ' + e.message +
                    ' (the sync server runs with ./serve.sh or the desktop app)';
                finish();
                return;
            }
            status.textContent = 'Pulling… (it carries on if you minimize this)';
            stopBtn.hidden = false;
            stopBtn.addEventListener('click', async () => {
                stopBtn.disabled = true;
                stopBtn.textContent = 'Stopping…';
                status.textContent = 'Stopping after the current step…';
                try {
                    const r = await fetch(SYNC_URL + '/pull/cancel', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ job }),
                    });
                    if (!r.ok) throw new Error('HTTP ' + r.status);
                } catch (e) {
                    stopBtn.disabled = false;
                    stopBtn.textContent = 'Cancel pull';
                    status.textContent = 'Could not cancel: ' + e.message;
                }
            });
            let st;
            for (;;) {
                await new Promise(res => setTimeout(res, 800));
                if (closed) return;
                try {
                    st = await (await fetch(`${SYNC_URL}/pull/job?id=${job}`, { cache: 'no-store' })).json();
                } catch (e) { continue; }
                const atEnd = out.scrollTop + out.clientHeight >= out.scrollHeight - 20;
                out.textContent = clean(st.output || '');
                if (atEnd) out.scrollTop = out.scrollHeight;
                if (st.done) break;
            }
            stopBtn.hidden = true;
            finish();
            status.textContent = st.cancelled
                ? 'Stopped: what was done is kept. Pull again to do the rest.'
                : st.code === 0 ? 'Pulled ✓' : `Pull failed (exit ${st.code}): see below.`;
        })();
    }

    // Current-post chip inside the pill: shows which post "+ Post" / "Add"
    // target, with name and count; clicking it opens the post switcher.
    // Empty (hidden by CSS) until the posts doc has loaded.
    let pillTarget = null;

    (function addModePill() {
        const pill = document.createElement('div');
        pill.id = 'posts-pill';
        const link = document.createElement('a');
        link.href = '/posts';
        link.textContent = 'Posts mode';
        link.title = 'Open the posts manager';
        pillTarget = document.createElement('button');
        pillTarget.type = 'button';
        pillTarget.className = 'posts-pill-target';
        pillTarget.addEventListener('click', () => openPicker([], null, { selectOnly: true }));
        const exit = document.createElement('button');
        exit.type = 'button';
        exit.title = 'Exit posts mode';
        exit.textContent = '✕';
        exit.addEventListener('click', exitPostsMode);
        pill.append(link, pillTarget, exit);
        document.body.appendChild(pill);
        // In a gallery reached from a post's photo (goToGallery): the way back to that post.
        const from = new URLSearchParams(location.search).get('post');
        if (from) Promise.resolve().then(() => ready).then(() => {   // ready is defined further down
            const post = doc && doc.posts.find(p => p.id === from);
            if (!post) return;
            link.href = '/posts' + postHash(from);
            link.textContent = `← Back to ${post.num ? '#' + post.num : 'post'}`;
            link.title = `Back to "${post.name}"`;
        });
    })();

    // "Posts" and "People" entries in the nav "More" dropdown while posts mode is
    // on. The script loads at the end of body, so the nav is already in the DOM.
    // People rides the same posts_auth tier (it is owner-only for the same reason),
    // so it belongs to the same unlock rather than the See All gate.
    document.querySelectorAll('.nav-more-menu').forEach(menu => {
        [['/posts', 'Posts'], ['/people', 'People']].forEach(([href, label]) => {
            if (menu.querySelector(`a[href="${href}"]`)) return;
            const a = document.createElement('a');
            a.href = href;
            a.textContent = label;
            menu.appendChild(a);
        });
    });

    let doc = null;           // manual drafts { version, posts }; null on failure
    let autoDoc = null;       // auto-curated suggestions doc (/posts page only)
    let saveChain = Promise.resolve();

    const ready = fetch('/api/posts', { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : null))
        .then(d => { doc = d; return !!d; })
        .catch(() => false);

    // The auto set (machine-generated by tools/auto_curate_posts.py) is a
    // second independent doc; only the /posts manager needs it, so it loads
    // lazily there.
    let autoReadyP = null;
    function autoReady() {
        if (!autoReadyP) {
            autoReadyP = fetch('/api/posts?set=auto', { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null))
                .then(d => { autoDoc = d; return !!d; })
                .catch(() => false);
        }
        return autoReadyP;
    }

    // Every mutation is a function of (posts) that can be re-applied to a fresh
    // server copy after a 409, so concurrent edits from another device merge
    // instead of clobbering. Mutations are serialized through saveChain.
    function mutateSet(set, fn) {
        const get = () => (set === 'auto' ? autoDoc : doc);
        const run = async () => {
            if (!get()) throw new Error('posts unavailable');
            fn(get().posts, get());
            const url = '/api/posts' + (set === 'auto' ? '?set=auto' : '');
            // Doc-level settings ride along on every save (the API keeps the
            // stored ones when the field is absent, so this only matters for
            // mutations that change them).
            const put = () => fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ baseVersion: get().version, posts: get().posts,
                                       settings: get().settings || {} })
            });
            let r = await put();
            if (r.status === 409) {
                const fresh = await r.json();
                if (set === 'auto') autoDoc = fresh; else doc = fresh;
                fn(get().posts, get());
                r = await put();
            }
            if (!r.ok) throw new Error('save failed (' + r.status + ')');
            get().version = (await r.json()).version;
        };
        saveChain = saveChain
            .then(run)
            .then(() => { stampPostBadges(); return true; },
                  err => { toast('Save failed: ' + err.message); return false; });
        return saveChain;
    }
    function mutate(fn) { return mutateSet('main', fn); }

    // Location cards, rendered on pull by tools/map_card.py. null = no card.
    const MAP_STYLES = [null, 'route', 'pin', 'china'];
    const MAP_LABELS = {
        route: 'the drive through the frame',
        pin: 'photo pinned to the spot',
        china: 'photo pinned, plus a China locator',
    };
    const MAP_SHORT = { route: 'route', pin: 'pin', china: 'China' };
    // Location pin: ./post.py pull bakes the place name into a corner of the photo
    // (tools/location_pin.py). A = stacked (the default), C = editorial; each press
    // moves to the next, then off. A wrong name is fixed at pull: --location N "Name".
    const LOC_STYLES = [null, 'A', 'C'];
    const LOC_LABELS = { A: 'place name, stacked', C: 'place name, editorial' };

    // The IG accounts a post can be marked for (the card chip cycles these).
    const IG_ACCOUNTS = ['ryanmcl0', 'urbex'];

    // Per-platform carousel caps. On Xiaohongshu the phone items are part of
    // the carousel so they count toward the cap; on Instagram the phone
    // bucket is behind-the-scenes material and exempt.
    // Xiaohongshu takes 20; past 18 the count just turns amber (one account is
    // happier at 18), no prompt and no block.
    const CAPS = { ig: 20, xhs: 20 };
    const XHS_WARN = 18;
    // A draft with a `group` belongs to a named set of its own, shown as its own tab (the name comes from the data):
    // {group, brief, link, due, max}. It takes any orientation, may share photos with other drafts and is pulled
    // uncropped at full size. max is how many photos the final pick may have, not a stop: the draft holds a longer
    // shortlist (up to SET_MAX, the same as MAX_PHOTOS_PER_SET in functions/api/posts.ts) that is cut down later.
    const SET_MAX = 100;
    const isSet = post => !!(post && post.group);
    const platformOf = post => (isSet(post) ? 'set' : post.platform === 'xhs' ? 'xhs' : 'ig');
    const tabOf = post => (isSet(post) ? 'set:' + post.group : platformOf(post));
    // A reel draft (Instagram tab, "+ New reel"): a shortlist of footage to edit by hand in DaVinci Resolve, never
    // pulled or posted from here. {kind: 'reel', shape: '9:16' | '16:9'}; it takes video items only (the galleries'
    // Videos sections) and "Open in Resolve" turns them into a timeline (tools/reel_resolve.py via footage_local).
    const isReel = post => !!post && post.kind === 'reel';
    const platLabel = post => (isSet(post) ? post.group : isReel(post) ? 'Reel' : platformOf(post) === 'xhs' ? 'XHS' : 'IG');
    const capOf = post => (isSet(post) ? SET_MAX : CAPS[platformOf(post)]);
    /** The number shown after the count: the final pick for a named set, else the cap. */
    const goalOf = post => (isSet(post) && post.max) || capOf(post);
    // The waitlist is a holding bay OUTSIDE the carousel — demoted photos stay
    // attached to the post but are not part of it, so they never count toward
    // the cap on either platform (unlike phone items, which do on XHS).
    const countOf = post => post.photos.length
        + (platformOf(post) === 'xhs' ? (post.phone || []).length : 0);
    const waitOf = post => post.waitlist || [];
    const WAITLIST_MAX = 40;

    /** Fit a cross-platform copy onto Xiaohongshu: carousel photos first, phone
     *  items fill what remains of the 20, and everything over the cap goes on
     *  the copy's waitlist (after any it inherited) rather than being dropped,
     *  so the trimmed photos stay visible on the card. Phone videos have no
     *  thumbnail and cannot be waitlisted, so they are the only thing lost.
     *  Returns the phone items that fit plus the counts for the toast. */
    function fitToXhs(dup, phone) {
        dup.platform = 'xhs';
        const over = dup.photos.slice(CAPS.xhs);
        dup.photos = dup.photos.slice(0, CAPS.xhs);
        const room = Math.max(0, CAPS.xhs - dup.photos.length);
        const wait = waitOf(dup).slice();
        const have = new Set(wait.map(keyOf));
        let waitlisted = 0, dropped = 0;
        for (const ref of over.concat(phone.slice(room))) {
            if (!ref.id || have.has(keyOf(ref)) || wait.length >= WAITLIST_MAX) { dropped++; continue; }
            wait.push(ref);
            have.add(keyOf(ref));
            waitlisted++;
        }
        if (wait.length) dup.waitlist = wait;
        return { phone: phone.slice(0, room), waitlisted, dropped };
    }
    const fitNote = fit => {
        if (!fit) return '';
        const parts = [];
        if (fit.waitlisted) parts.push(`${fit.waitlisted} over the ${CAPS.xhs} cap moved to its waitlist`);
        if (fit.dropped) parts.push(`${fit.dropped} video${fit.dropped === 1 ? '' : 's'} dropped (videos cannot be waitlisted)`);
        return parts.length ? ` (${parts.join('; ')})` : '';
    };

    // Orientation lock: a carousel must not mix portrait and landscape; the
    // first photo with a known aspect ratio sets the post's orientation.
    const orientOf = ar => (typeof ar === 'number' ? (ar >= 1 ? 'landscape' : 'portrait') : null);
    /** The shape (width / height) a photo or video goes out in: its ✂ framing's when it has one, else its own.
     *  Same rule as post_ratio in post.py: a landscape clip framed at 4:5 opens a 4:5 post. */
    function framedAr(ref) {
        if (!ref || typeof ref.ar !== 'number') return undefined;
        const c = ref.crop;
        return Array.isArray(c) && c.length === 4 && c[2] > c[0] && c[3] > c[1]
            ? ref.ar * (c[2] - c[0]) / (c[3] - c[1]) : ref.ar;
    }
    function postOrientation(post) {
        if (isSet(post)) return null;   // any mix
        for (const ph of post.photos) {
            const o = orientOf(framedAr(ph));
            if (o) return o;
        }
        if (platformOf(post) === 'xhs') {
            for (const ph of (post.phone || [])) {
                const o = orientOf(ph.ar);
                if (o) return o;
            }
        }
        return null;
    }

    // How a post is named in warnings/toasts: account (or platform) included,
    // so "already in ..." tells you WHICH account's post has the photo.
    const postLabel = p => `"${p.name}"`
        + (p.account ? ` (@${p.account})` : platformOf(p) === 'xhs' ? ' (XHS)' : '');

    const keyOf = ref => `${ref.trip}::${ref.id || ref.file}`;
    const plural = n => `${n} photo${n === 1 ? '' : 's'}`;
    const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    // Human-facing post number (#N on the card, ./post.py pull N): next above
    // the highest ever used, so deleting a post never re-issues its number.
    const nextNum = posts => posts.reduce((m, p) => Math.max(m, p.num || 0), 0) + 1;

    function defaultName(posts, word) {
        word = word || 'Post';
        let n = word === 'Post' ? posts.length + 1 : posts.filter(isReel).length + 1;
        while (posts.some(p => p.name === `${word} ${n}`)) n++;
        return `${word} ${n}`;
    }

    /** A new empty draft for 'ig' (default), 'xhs' or 'reel'. */
    function newDraft(posts, id, plat) {
        const reel = plat === 'reel';
        const post = { id, num: nextNum(posts), name: defaultName(posts, reel ? 'Reel' : 'Post'),
                       created: new Date().toISOString(), photos: [] };
        if (plat === 'xhs') post.platform = 'xhs';
        if (plat && plat.startsWith('set:')) { post.group = plat.slice(4); post.noHighlight = true; }
        if (reel) { post.kind = 'reel'; post.shape = '9:16'; post.noHighlight = true; }
        return post;
    }

    // Strip to the fields the API accepts (grid/lightbox refs can carry extras).
    function cleanRef(ref) {
        const out = { trip: ref.trip, id: ref.id };
        if (typeof ref.ar === 'number') out.ar = ref.ar;
        if (isVideoRef(ref)) {
            // a video keeps its length and the part chosen for the post (footage-site.js)
            if (typeof ref.dur === 'number') out.dur = ref.dur;
            if (typeof ref.t0 === 'number' && typeof ref.t1 === 'number' && ref.t1 > ref.t0) {
                out.t0 = ref.t0;
                out.t1 = ref.t1;
                // several pieces joined into one video: t0/t1 span them
                if (Array.isArray(ref.parts) && ref.parts.length > 1) out.parts = ref.parts.map(p => [p[0], p[1]]);
            }
            if (typeof ref.speed === 'number' && ref.speed > 1) out.speed = ref.speed;
        }
        return out;
    }

    /** A photo of an auto-curated suggestion as it goes into a hand-made draft ("Copy → IG / XHS"): cleanRef plus
     *  the framing the suggestion carries (crop, [x0, y0, x1, y1] as fractions of the photo). Without it a suggestion
     *  framed at the post's shape lost its framing on the copy: a portrait was posted whole and a wide photo was cut
     *  around its centre, whoever stood at the side. */
    function suggestionRef(ref) {
        const out = cleanRef(ref);
        const c = ref.crop;
        if (Array.isArray(c) && c.length === 4 && c.every(v => typeof v === 'number' && v >= 0 && v <= 1)
            && c[0] < c[2] && c[1] < c[3]) out.crop = c.slice();
        return out;
    }

    // Phone items are {trip, id} photos or {trip, file} videos from the
    // local-only phone library.
    function cleanPhoneRef(ref) {
        const out = { trip: ref.trip };
        if (ref.id) out.id = ref.id; else out.file = ref.file;
        if (typeof ref.ar === 'number') out.ar = ref.ar;
        return out;
    }

    // ---------- Add from device ----------
    // Photos picked from this computer or phone (exports never processed onto
    // the site). Each goes up to functions/api/uploads as the original plus a
    // display and a thumbnail WebP made here, and joins the carousel as
    // {trip: 'device', id}; ./post.py pull downloads the original into the
    // post folder like any other photo.
    const isDeviceRef = ref => !!(ref && ref.trip === 'device');
    // A video from the footage index ({trip, id: "video:<clip id>", dur, t0?, t1?, parts?, speed?}, footage-site.js): it joins the
    // carousel like a photo; ./post.py pull cuts the chosen part from the original at the post's shape.
    const isVideoRef = ref => !!(ref && typeof ref.id === 'string' && ref.id.startsWith('video:'));
    const DEVICE_TYPES = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
        heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif',
    };
    const DEVICE_ACCEPT = Object.keys(DEVICE_TYPES).map(e => '.' + e).join(',') + ',image/*';
    const DEVICE_MAX_MB = 95;

    function webpOf(bmp, longest, quality) {
        const scale = Math.min(1, longest / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * scale));
        c.height = Math.max(1, Math.round(bmp.height * scale));
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, 0, 0, c.width, c.height);
        return new Promise((ok, fail) => c.toBlob(
            b => (b && b.type === 'image/webp' ? ok(b) : fail(new Error('this browser cannot make WebP'))),
            'image/webp', quality));
    }

    async function putPart(id, part, body, type, name) {
        const headers = { 'Content-Type': type };
        if (name) headers['X-Filename'] = name;
        const r = await fetch(`/api/uploads/${id}/${part}`, { method: 'PUT', headers, body });
        if (!r.ok) throw new Error(r.status === 413 ? 'too large' : `upload failed (${r.status})`);
    }

    /** One file → {trip: 'device', id, ar}, or throws with a short reason. */
    async function uploadDeviceFile(file) {
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const type = DEVICE_TYPES[ext] || (Object.values(DEVICE_TYPES).includes(file.type) ? file.type : null);
        if (!type) throw new Error('not a photo');
        if (file.size > DEVICE_MAX_MB * 1024 * 1024) throw new Error(`over ${DEVICE_MAX_MB} MB`);
        let bmp;
        try {
            bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (e) {
            throw new Error(type === 'image/heic' || type === 'image/heif'
                ? 'this browser cannot read HEIC (use Safari, or export a JPEG)' : 'could not read the image');
        }
        const ar = Math.round(bmp.width / bmp.height * 10000) / 10000;
        const [display, thumb] = [await webpOf(bmp, 2160, 0.85), await webpOf(bmp, 400, 0.8)];
        if (bmp.close) bmp.close();
        const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        // Header values must be plain ASCII; the server tidies the rest.
        const name = file.name.replace(/[^\x20-\x7e]/g, '_');
        await putPart(id, 'thumbnails', thumb, 'image/webp');
        await putPart(id, 'display', display, 'image/webp');
        await putPart(id, 'original', file, type, name);
        return { trip: 'device', id, ar };
    }

    /** "＋ From device": pick files, upload them, add them to this draft. */
    function addFromDevice(root, postId, btn) {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.accept = DEVICE_ACCEPT;
        input.addEventListener('change', async () => {
            const post = doc && doc.posts.find(p => p.id === postId);
            let files = [...(input.files || [])];
            if (!post || !files.length) return;
            const room = capOf(post) - countOf(post);
            if (room <= 0) { toast(`${postLabel(post)} is full (${countOf(post)}/${capOf(post)})`); return; }
            const skipped = Math.max(0, files.length - room);
            files = files.slice(0, room);
            btn.disabled = true;
            const refs = [], failed = [];
            try {
                for (const [i, f] of files.entries()) {
                    btn.textContent = `Uploading ${i + 1}/${files.length}...`;
                    try {
                        refs.push(await uploadDeviceFile(f));
                    } catch (e) {
                        failed.push(`${f.name}: ${e.message}`);
                    }
                }
            } finally {
                btn.disabled = false;
                btn.textContent = DEVICE_LABEL;
            }
            if (failed.length) {
                console.warn('[posts] not added from device:\n' + failed.join('\n'));
                alert(`${failed.length} not added:\n\n${failed.join('\n')}`);
            }
            if (refs.length) addToPost(postId, refs, () => renderManager(root));
            if (skipped) setTimeout(() => toast(`${skipped} left out: the post only had room for ${room}`), 2400);
        });
        input.click();
    }
    const DEVICE_LABEL = '＋ From device';
    function deviceButton(root, post) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'posts-device-btn';
        btn.textContent = DEVICE_LABEL;
        btn.title = 'Add photos from this computer or phone (exports not on the site yet)';
        btn.addEventListener('click', () => addFromDevice(root, post.id, btn));
        return btn;
    }

    function addRefsToPost(post, refs) {
        const cap = capOf(post);
        const xhs = platformOf(post) === 'xhs';
        // A waitlisted photo already belongs to this post, so re-adding it is a
        // duplicate, not a new photo (promote it from the waitlist instead).
        const have = new Set(post.photos.map(keyOf).concat(waitOf(post).map(keyOf)));
        // A phone photo may also have been moved into the carousel.
        const havePhone = new Set((post.phone || []).concat(post.photos).map(keyOf));
        let added = 0, dupes = 0, hitCap = false, phoneAdded = 0;
        refs.forEach(ref => {
            // Phone-library items live in their own bucket: on IG they are
            // behind-the-scenes companions exempt from the cap, on XHS they
            // join the carousel and count toward it.
            if (ref.trip && ref.trip.startsWith('phone-')) {
                if (havePhone.has(keyOf(ref))) { dupes++; return; }
                if (xhs && countOf(post) >= cap) { hitCap = true; return; }
                if (!post.phone) post.phone = [];
                post.phone.push(cleanPhoneRef(ref));
                havePhone.add(keyOf(ref));
                unhistory(post, keyOf(ref));   // it's back in: drop it from History
                added++; phoneAdded++;
                return;
            }
            if (have.has(keyOf(ref))) { dupes++; return; }
            if (countOf(post) >= cap) { hitCap = true; return; }
            post.photos.push(cleanRef(ref));
            have.add(keyOf(ref));
            unhistory(post, keyOf(ref));   // it's back in: drop it from History
            added++;
        });
        return { added, dupes, hitCap, phoneAdded, count: countOf(post), cap, goal: goalOf(post) };
    }

    // The "current post": the last post photos were added to (or picked in the
    // sheet). "+ Post" and "Add to post" go straight here without re-asking.
    const TARGET_KEY = 'posts_target_id';
    function targetPost() {
        if (!doc) return null;
        let id = null;
        try { id = localStorage.getItem(TARGET_KEY); } catch (e) { /* private mode */ }
        return (id && doc.posts.find(p => p.id === id)) || null;
    }
    function setTarget(id) {
        try { localStorage.setItem(TARGET_KEY, id); } catch (e) { /* private mode */ }
    }

    // ---------- Small UI primitives ----------

    let toastTimer;
    /** action = {label, fn}: renders a button in the toast (e.g. Undo) and
     *  keeps it up longer so there is time to press it. */
    function toast(msg, action) {
        let el = document.getElementById('posts-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'posts-toast';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.classList.toggle('has-action', !!action);
        if (action) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'posts-toast-action';
            btn.textContent = action.label;
            btn.addEventListener('click', () => {
                el.classList.remove('visible');
                clearTimeout(toastTimer);
                action.fn();
            });
            el.appendChild(btn);
        }
        el.classList.add('visible');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('visible'), action ? 6000 : 2200);
    }

    /* ---------- removal history ----------
     *
     * Every photo taken out of a draft is remembered on the post itself
     * (post.history, newest first, synced with the doc), so the card's
     * History dropdown can offer it back later. Undo in the removal toast is
     * the fast path; adding the photo back through ANY add flow also clears
     * its history entry. The full ref is kept (ar/blur/map survive), so a
     * restored photo comes back with its marks intact.
     */
    const HISTORY_MAX = 100;
    function rememberRemoval(post, ref, isPhone) {
        if (!post.history) post.history = [];
        const k = keyOf(ref);
        const i = post.history.findIndex(h => keyOf(h) === k);
        if (i !== -1) post.history.splice(i, 1);
        const entry = { ...ref, removed: new Date().toISOString() };
        if (isPhone) entry.phone = true;
        post.history.unshift(entry);
        if (post.history.length > HISTORY_MAX) post.history.length = HISTORY_MAX;
    }
    function unhistory(post, key) {
        if (!post.history) return;
        const i = post.history.findIndex(h => keyOf(h) === key);
        if (i !== -1) post.history.splice(i, 1);
        if (!post.history.length) delete post.history;
    }

    /** Refs that already live in ANOTHER post (drafts, not auto suggestions):
     *  [{ref, post}] pairs, so the add flow can warn before double-posting. */
    function conflictsFor(refs, targetId) {
        const out = [];
        const into = doc && doc.posts.find(p => p.id === targetId);
        if (!doc || isReel(into) || isSet(into)) return out;
        refs.forEach(ref => {
            const k = keyOf(ref);
            doc.posts.forEach(p => {
                if (p.id === targetId || isReel(p) || isSet(p)) return;
                if (p.photos.some(ph => keyOf(ph) === k) ||
                    (p.phone || []).some(ph => keyOf(ph) === k)) {
                    out.push({ ref, post: p });
                } else if (waitOf(p).some(ph => keyOf(ph) === k)) {
                    out.push({ ref, post: p, waitlist: true });
                }
            });
        });
        return out;
    }

    /** Orientation gate: the first photo of a post locks its orientation;
     *  mixed-orientation adds get an add-anyway/cancel confirm. Phone refs
     *  only participate on XHS, where they join the carousel. */
    function orientationOk(postId, refs, platform) {
        const existing = doc && doc.posts.find(p => p.id === postId);
        if (isReel(existing) || isSet(existing) || (!existing && platform === 'reel')) return true;
        const plat = existing ? platformOf(existing) : (platform === 'xhs' ? 'xhs' : 'ig');
        let base = existing ? postOrientation(existing) : null;
        let mismatched = 0, other = null;
        refs.forEach(ref => {
            if (ref.trip && ref.trip.startsWith('phone-') && plat !== 'xhs') return;
            const o = orientOf(framedAr(ref));
            if (!o) return;
            if (!base) { base = o; return; }
            if (o !== base) { mismatched++; other = o; }
        });
        if (!mismatched) return true;
        const msg = refs.length === 1
            ? `This post is ${base} (set by its first photo) but this photo is ${other}. Add anyway?`
            : `This post is ${base} (set by its first photo) but ${mismatched} selected photo${mismatched > 1 ? 's are' : ' is'} ${other}. Add anyway?`;
        return confirm(msg);
    }

    /** Add refs to a post (creating it if postId is new), remember it as the
     *  current post, and toast the outcome. Duplicates are skipped and named.
     *  Photos already used by a different post get an add-anyway/cancel
     *  confirm naming that post, so nothing is double-posted by accident. */
    function addToPost(postId, refs, onDone, platform) {
        const into = doc && doc.posts.find(p => p.id === postId);
        if (isReel(into) || (!into && platform === 'reel')) {
            const vids = refs.filter(isVideoRef);
            if (!vids.length) {
                toast('A reel takes footage only: add clips from a gallery\'s Videos section');
                return;
            }
            if (vids.length < refs.length) toast(`${refs.length - vids.length} photo(s) left out: a reel takes footage only`);
            refs = vids;
        }
        if (!orientationOk(postId, refs, platform)) return;
        const conflicts = conflictsFor(refs, postId);
        if (conflicts.length) {
            const names = [...new Set(conflicts.map(c =>
                postLabel(c.post) + (c.waitlist ? ' (waitlist)' : '')))];
            const nDup = new Set(conflicts.map(c => keyOf(c.ref))).size;
            // Name the TARGET too: "already in X" alone reads as if X is where
            // the photo is about to go.
            const target = doc && doc.posts.find(p => p.id === postId);
            const addTo = target ? `Add to ${postLabel(target)} anyway?` : 'Add anyway?';
            const msg = refs.length === 1
                ? `This photo is already in ${names[0]}. ${addTo}`
                : `${nDup} of these photos are already in other posts (${names.join(', ')}). ${addTo}`;
            if (!confirm(msg)) return;
        }
        const result = {};
        mutate(posts => {
            let post = posts.find(p => p.id === postId);
            if (!post) {
                post = newDraft(posts, postId, platform);
                posts.unshift(post);   // new drafts go to the top of the list
            }
            result.name = post.name;
            result.label = post.name + (post.account ? ` (@${post.account})` : '');
            Object.assign(result, addRefsToPost(post, refs));
        }).then(okSave => {
            if (!okSave) return;
            setTarget(postId);
            updateSelectUi();
            restampSelections();
            const capTxt = `${result.count}/${result.hitCap ? result.cap : result.goal || result.cap}`;
            if (result.phoneAdded && result.added === result.phoneAdded && result.count !== undefined && result.cap === 20) {
                toast(`Added ${result.phoneAdded > 1 ? result.phoneAdded + ' ' : ''}to ${result.label} (Phone section, no cap)`);
            } else if (result.hitCap && result.added) {
                toast(`Added ${result.added}, ${result.label} is now full (${capTxt})`);
            } else if (result.hitCap) {
                toast(`${result.label} is full (${capTxt})`);
                return;   // nothing was added, keep the selection
            } else if (!result.added) {
                toast(refs.length === 1
                    ? `Already in ${result.label} (${capTxt})`
                    : `All ${refs.length} already in ${result.label} (${capTxt})`);
                return;   // nothing was added, keep the selection
            } else if (result.dupes) {
                toast(`Added ${result.added} to ${result.label} (${capTxt}), ${result.dupes} already in it`);
            } else {
                toast(`Added to ${result.label} (${capTxt})`);
            }
            if (onDone) onDone();
        });
    }

    /** Bottom sheet listing posts. Default: adds refs to the chosen post.
     *  With opts.selectOnly it just switches the current post (no adding). */
    function openPicker(refs, onDone, opts) {
        const selectOnly = !!(opts && opts.selectOnly);
        ready.then(ok => {
            if (!ok) { toast('Posts unavailable, try re-entering the password at /posts'); return; }
            const overlay = document.createElement('div');
            overlay.className = 'posts-picker-overlay';
            const sheet = document.createElement('div');
            sheet.className = 'posts-picker';
            const title = document.createElement('h3');
            title.textContent = selectOnly ? 'Set current post'
                : refs.length === 1 ? 'Add photo to' : `Add ${refs.length} photos to`;
            sheet.appendChild(title);

            const close = () => overlay.remove();
            const choose = (postId, platform) => {
                close();
                if (!selectOnly) { addToPost(postId, refs, onDone, platform); return; }
                const existing = doc.posts.find(p => p.id === postId);
                if (existing) {
                    setTarget(postId);
                    updateSelectUi();
                    restampSelections();
                    toast(`Current post: ${existing.name}`);
                    if (onDone) onDone();
                    return;
                }
                const result = {};
                mutate(posts => {
                    if (!posts.find(p => p.id === postId)) {
                        const post = newDraft(posts, postId, platform);
                        posts.unshift(post);   // new drafts go to the top of the list
                        result.name = post.name;
                    }
                }).then(okSave => {
                    if (!okSave) return;
                    setTarget(postId);
                    updateSelectUi();
                    restampSelections();
                    toast(`Current post: ${result.name}`);
                    if (onDone) onDone();
                });
            };

            const current = targetPost();
            const ordered = doc.posts.map((p, i) => [p, i])
                .sort((a, b) => (!!a[0].posted - !!b[0].posted) || (a[1] - b[1]))
                .map(([p]) => p);
            ordered.forEach(p => {
                const row = document.createElement('button');
                row.type = 'button';
                row.className = 'posts-picker-row';
                if (countOf(p) >= capOf(p)) row.classList.add('posts-picker-full');
                if (p.posted) row.classList.add('posts-picker-posted');
                if (current && current.id === p.id) row.classList.add('posts-picker-current');
                row.innerHTML = `<span class="posts-picker-name"></span><span class="posts-picker-count"></span>`;
                row.querySelector('.posts-picker-name').textContent = (p.num ? `#${p.num} ` : '') + p.name;
                row.querySelector('.posts-picker-count').textContent = (current && current.id === p.id ? 'current · ' : '')
                    + (p.posted ? 'posted · ' : '')
                    + (p.account ? `@${p.account} · ` : '')
                    + `${platLabel(p)} ${countOf(p)}/${goalOf(p)}`;
                row.addEventListener('click', () => choose(p.id));
                sheet.appendChild(row);
            });

            [['ig', '+ New Instagram post'], ['xhs', '+ New Xiaohongshu post'], ['reel', '+ New reel (footage)']]
                .forEach(([plat, label]) => {
                const create = document.createElement('button');
                create.type = 'button';
                create.className = 'posts-picker-row posts-picker-new';
                create.textContent = label;
                create.addEventListener('click', () => choose(newId(), plat));
                sheet.appendChild(create);
            });

            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'posts-picker-cancel';
            cancel.textContent = 'Cancel';
            cancel.addEventListener('click', close);
            sheet.appendChild(cancel);

            overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
            overlay.appendChild(sheet);
            document.body.appendChild(overlay);
        });
    }

    // ---------- From a post's photo to its place in the gallery ----------

    const postHash = id => '#post=' + encodeURIComponent(id);
    /** The gallery page opened at this photo, or null when it has none (added from a device, or a phone
     *  photo or video away from the local site, the only place their galleries are). */
    function galleryUrl(ref, postId) {
        if (!ref || !ref.id || !ref.trip || isDeviceRef(ref)) return null;
        const phone = ref.trip.startsWith('phone-');
        if ((phone || isVideoRef(ref)) && !(window.Gallery && Gallery.isLocal)) return null;
        const q = new URLSearchParams({ trip: ref.trip, photo: ref.id });
        if (phone) q.set('library', 'phone');
        if (postId) q.set('post', postId);
        return '/gallery.html?' + q;
    }
    /** Go there with this post as the current one, so "+ Post" and "Select" add straight to it. A cmd/ctrl
     *  click opens a new tab. */
    function goToGallery(ref, postId, e) {
        const known = doc && doc.posts.some(p => p.id === postId);   // not an auto-curated suggestion
        const url = galleryUrl(ref, known ? postId : null);
        if (!url) return;
        if (known) setTarget(postId);
        if (e && (e.metaKey || e.ctrlKey)) { window.open(url, '_blank'); updatePill(); return; }
        saveChain.then(() => {
            // the browser's own Back lands on this post again
            if (known) try { history.replaceState(null, '', location.pathname + location.search + postHash(postId)); } catch (err) { /* file: */ }
            location.href = url;
        });
    }
    /** The 🔍 button for a photo on a card, or null. */
    function galleryButton(ref, postId) {
        if (!galleryUrl(ref)) return null;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'posts-goto';
        b.textContent = '🔍';
        b.title = 'See it in its gallery, among the photos taken around it (what you add there goes to this post)';
        b.addEventListener('click', e => { e.stopPropagation(); goToGallery(ref, postId, e); });
        return b;
    }

    // ---------- Lightbox button ----------

    let currentGallery = null;
    let lightboxPostId = null;   // per-lightbox override of the current post (phone companion)

    function attachLightbox(gallery, pswpEl, opts) {
        currentGallery = gallery;
        // A lightbox opened from a post's phone-companion overlay adds to THAT
        // post by default, not the global current post.
        lightboxPostId = (opts && opts.defaultPostId) || null;
        gallery.listen('destroy', () => {
            if (currentGallery === gallery) { currentGallery = null; lightboxPostId = null; }
        });
        // The viewer element is reused by every open, so its buttons are added
        // once; the badge and the photo-action bar belong to this gallery and
        // are attached on every open.
        const bar = pswpEl && pswpEl.querySelector('.pswp__top-bar');
        if (bar && !bar.querySelector('.posts-add-btn')) addViewerButtons(bar);
        const goto = bar && bar.querySelector('.posts-goto-btn');
        if (goto) {
            const paintGoto = () => { goto.hidden = !galleryUrl(gallery.currItem && gallery.currItem.ref); };
            gallery.listen('afterChange', paintGoto);
            paintGoto();
        }
        attachBadge(gallery, pswpEl);
        attachManageBar(gallery, pswpEl, opts);
        fitToVisibleScreen(gallery, pswpEl);
    }

    /** On a phone the page itself can be zoomed in (a pinch, or iOS on its own when a small text box is
     *  tapped), and a full-page layer is then wider and taller than the screen. Keep the viewer on exactly
     *  the part that shows, so none of its buttons end up off the edge. */
    function fitToVisibleScreen(gallery, pswpEl) {
        const vv = window.visualViewport;
        if (!vv || !pswpEl) return;
        const sides = ['left', 'top', 'width', 'height'];
        const place = box => sides.forEach((k, i) => { pswpEl.style[k] = box ? box[i] + 'px' : ''; });
        let size = '';
        const fit = () => {
            const box = vv.scale > 1.005 ? [vv.offsetLeft, vv.offsetTop, vv.width, vv.height] : null;
            place(box);
            const now = box ? box[2] + 'x' + box[3] : '';
            if (now !== size && gallery.scrollWrap) gallery.updateSize(true);   // it has opened already
            size = now;
        };
        const events = ['resize', 'scroll'];
        events.forEach(t => vv.addEventListener(t, fit));
        // where the viewer starts, for its own pinch and double-tap zoom
        gallery.listen('updateScrollOffset', o => {
            if (!size) return;
            o.x += vv.offsetLeft; o.y += vv.offsetTop;
        });
        gallery.listen('destroy', () => { events.forEach(t => vv.removeEventListener(t, fit)); place(null); });
        fit();
    }

    /** "+ Post" and its post picker, in the viewer's top bar. */
    function addViewerButtons(bar) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pswp__button posts-add-btn';
        btn.title = 'Add to post';
        btn.textContent = '+ Post';
        btn.addEventListener('click', e => {
            e.stopPropagation();
            const item = currentGallery && currentGallery.currItem;
            if (!item || !item.ref) { toast('This photo cannot be added'); return; }
            ready.then(ok => {
                if (!ok) { toast('Posts unavailable, try re-entering the password at /posts'); return; }
                const override = lightboxPostId && doc.posts.find(p => p.id === lightboxPostId);
                const t = override || targetPost();
                if (t) addToPost(t.id, [item.ref]);   // straight into the current post
                else openPicker([item.ref]);          // no current post yet: ask once
            });
        });
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'pswp__button posts-pick-btn';
        pick.title = 'Choose which post "+ Post" adds to';
        pick.textContent = '▾';
        pick.addEventListener('click', e => {
            e.stopPropagation();
            // An explicit pick beats the phone-companion default from then on.
            openPicker([], () => { lightboxPostId = null; }, { selectOnly: true });
        });
        const closeBtn = bar.querySelector('.pswp__button--close');
        if (document.getElementById('posts-app')) {   // the Posts page only
            const goto = document.createElement('button');
            goto.type = 'button';
            goto.className = 'pswp__button posts-goto-btn';
            goto.title = 'See it in its gallery, among the photos taken around it';
            goto.textContent = 'In gallery';
            goto.addEventListener('click', e => {
                e.stopPropagation();
                const item = currentGallery && currentGallery.currItem;
                if (item && item.ref) goToGallery(item.ref, lightboxPostId, e);
            });
            bar.insertBefore(goto, closeBtn || null);
        }
        bar.insertBefore(btn, closeBtn || null);
        bar.insertBefore(pick, closeBtn || null);
    }

    function attachBadge(gallery, pswpEl) {
        if (!pswpEl) return;
        // Same "already in a post" pill as the grids. The map has no thumbnails
        // of its own, so the viewer is the only place its photos can carry one.
        let pill = pswpEl.querySelector('.posts-badge--lightbox');
        if (!pill) {
            pill = document.createElement('span');
            pill.className = 'posts-badge posts-badge--lightbox';
            pswpEl.appendChild(pill);
        }
        const refresh = () => {
            const item = gallery.currItem;
            const info = item && item.ref
                ? badgeFor(postsByPhoto().get(keyOf(item.ref)))
                : null;
            pill.style.display = info ? '' : 'none';
            if (info) {
                pill.dataset.state = info.state;
                pill.textContent = info.text;
                pill.title = info.title;
                // Clear the caption when there is one, sit low when there isn't.
                const cap = pswpEl.querySelector('.pswp__caption__center');
                pill.classList.toggle('is-low', !(cap && cap.textContent.trim()));
            }
        };
        gallery.listen('afterChange', refresh);
        gallery.listen('close', () => { pill.style.display = 'none'; });
        ready.then(ok => { if (ok) refresh(); });
    }

    /** Opened from a post's carousel thumbnail: the same photo actions as the
     *  thumbnail (blur faces, map card, waitlist, remove) in a bar under the top
     *  controls, acting on whichever photo is showing. */
    function attachManageBar(gallery, pswpEl, opts) {
        const old = pswpEl && pswpEl.querySelector('.posts-manage-bar');
        if (old) old.remove();
        if (!pswpEl || !opts || !opts.manage || !opts.defaultPostId) return;
        const { root, set } = opts.manage;
        const postId = opts.defaultPostId;
        const bar = document.createElement('div');
        bar.className = 'posts-manage-bar';
        // PhotoSwipe treats a touch anywhere in the viewer as a swipe or a tap on
        // the photo and cancels it, so these buttons would never get their click
        // on a phone. Keep their touches to themselves.
        ['pointerdown', 'touchstart', 'mousedown'].forEach(t =>
            bar.addEventListener(t, e => e.stopPropagation(), { passive: true }));
        const current = () => gallery.currItem && gallery.currItem.ref;
        const button = (title, act) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.title = title;
            b.addEventListener('click', e => {
                e.stopPropagation();
                const ref = current();
                if (!ref || b.disabled) return;
                Promise.resolve(act(root, postId, ref, set)).then(paint);
            });
            bar.appendChild(b);
            return b;
        };
        const blur = button('Blur faces when pulled', toggleBlur);
        const map = button('Map card: press for the next style', cycleMap);
        const loc = button('Location pin: the place name baked into a corner on pull (press for the next style)', cycleLoc);
        const route = button('Trip route: one map card of the whole trip\'s route on pull (needs a GPX)', toggleRoute);
        const frame = button('Frame it: choose which part of the photo fills the post\'s shape on pull', (r, id, ref) => {
            gallery.close();
            frameFromViewer(r, id, ref, set);
        });
        const wait = set === 'main' ? button('Move to the waitlist (keeps it on this post, out of the carousel or Phone section)', demoteToWaitlist) : null;
        // Phone photos only: switch between the Phone section and the carousel.
        const swap = set === 'main' ? button('Move between the Phone section and the post carousel',
            (r, id, ref) => {
                const where = photoState(id, ref, set).where;
                if (where === 'phone') return moveSection(r, id, ref, 'phone', 'photos');
                if (where === 'carousel') return moveSection(r, id, ref, 'photos', 'phone');
            }) : null;
        const rm = button('Remove from this post', removeFromPost);
        const status = document.createElement('span');
        status.className = 'posts-manage-status';
        bar.appendChild(status);

        function paint() {
            const ref = current();
            const st = ref ? photoState(postId, ref, set) : { where: 'gone' };
            const inCarousel = st.where === 'carousel';
            // A Phone pick gets blur, waitlist and remove; map cards are for
            // the carousel only.
            const inPhone = st.where === 'phone';
            const ph = st.ph || {};
            blur.textContent = ph.blur ? '🙂 Blur on' : '🙂 Blur faces';
            blur.classList.toggle('is-on', !!ph.blur);
            map.textContent = ph.map ? `🗺 ${MAP_SHORT[ph.map]}` : '🗺 Map card';
            map.classList.toggle('is-on', !!ph.map);
            loc.textContent = ph.loc ? `📍 ${ph.loc}` : '📍 Location';
            loc.classList.toggle('is-on', !!ph.loc);
            route.textContent = ph.route ? '🛣 Route on' : '🛣 Route';
            route.classList.toggle('is-on', !!ph.route);
            frame.textContent = ph.crop ? '✂ Framed' : '✂ Frame';
            frame.classList.toggle('is-on', !!ph.crop);
            if (wait) wait.textContent = '⇩ Waitlist';
            rm.textContent = '✕ Remove';
            // Off the carousel, the actions don't apply: show where it went instead.
            const phoneRef = noPlace(ref);
            map.hidden = !inCarousel || phoneRef;
            loc.hidden = !inCarousel || phoneRef;
            route.hidden = !inCarousel || phoneRef;
            frame.hidden = !inCarousel || !(ph.crop || needsFrame(st.post, ph));
            if (swap) {
                swap.textContent = inPhone ? '⇧ Into post' : '📱 Back to Phone';
                swap.hidden = !isPhoneRef(ref) || !(inCarousel || inPhone) || !(ref && ref.id);
            }
            [blur, wait, rm].forEach(b => { if (b) b.hidden = !(inCarousel || inPhone); });
            status.textContent = st.where === 'waitlist' ? '⇩ On the waitlist'
                : st.where === 'gone' ? 'Removed from this post' : '';
            status.hidden = inCarousel || inPhone;
        }
        gallery.listen('afterChange', paint);
        document.addEventListener('posts:rendered', paint);
        gallery.listen('destroy', () => { bar.remove(); document.removeEventListener('posts:rendered', paint); });
        pswpEl.appendChild(bar);
        ready.then(ok => { if (ok) paint(); });
    }

    // ---------- Grid select mode ----------

    let selectMode = false;
    const selected = new Map();   // key -> ref
    const refByKey = new Map();   // key -> ref, for every grid photo seen on this page
    let fab = null, actionBar = null, actionCount = null, actionTarget = null, actionAdd = null;

    function ensureSelectUi() {
        if (fab) return;
        fab = document.createElement('button');
        fab.type = 'button';
        fab.id = 'posts-fab';
        fab.textContent = 'Select';
        fab.title = 'Select photos for a post';
        fab.addEventListener('click', () => setSelectMode(!selectMode));
        document.body.appendChild(fab);

        actionBar = document.createElement('div');
        actionBar.id = 'posts-actionbar';
        actionCount = document.createElement('span');
        actionCount.className = 'posts-action-count';
        actionTarget = document.createElement('button');
        actionTarget.type = 'button';
        actionTarget.className = 'posts-action-target';
        actionTarget.title = 'Change which post photos are added to';
        actionTarget.addEventListener('click', () => openPicker([], null, { selectOnly: true }));
        actionAdd = document.createElement('button');
        actionAdd.type = 'button';
        actionAdd.className = 'posts-action-add';
        actionAdd.textContent = 'Add';
        actionAdd.addEventListener('click', () => {
            if (!selected.size) { toast('Nothing selected'); return; }
            const refs = [...selected.values()];
            const t = targetPost();
            if (t) addToPost(t.id, refs, () => setSelectMode(false));  // straight into the current post
            else openPicker(refs, () => setSelectMode(false));         // no current post yet: ask once
        });
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'posts-action-cancel';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', () => setSelectMode(false));
        actionBar.append(actionCount, actionTarget, actionAdd, cancel);
        document.body.appendChild(actionBar);
    }

    function setSelectMode(on) {
        selectMode = on;
        if (!on) selected.clear();
        document.body.classList.toggle('posts-selecting', on);
        updateSelectUi();
        restampSelections();
    }

    function updatePill() {
        if (!pillTarget || !doc) return;
        const t = targetPost();
        pillTarget.textContent = t
            ? `${t.name}${t.account ? ' @' + t.account : ''} · ${countOf(t)}/${goalOf(t)}`
            : 'Choose post';
        pillTarget.title = t
            ? `Adding to "${t.name}" (${t.account ? '@' + t.account + ', ' : ''}${platLabel(t)}, ${plural(countOf(t))}). Click to change post`
            : 'Choose which post photos are added to';
    }

    function updateSelectUi() {
        updatePill();
        if (!fab) return;
        fab.classList.toggle('active', selectMode);
        fab.textContent = selectMode ? 'Selecting...' : 'Select';
        actionBar.classList.toggle('visible', selectMode);
        const t = targetPost();
        const cap = t ? capOf(t) : CAPS.ig;
        actionCount.textContent = selected.size > cap
            ? `${selected.size} selected (max ${cap} per post)`
            : `${selected.size} selected`;
        actionTarget.textContent = t
            ? `${t.account ? '@' + t.account : platLabel(t)} · ${t.name} · ${countOf(t)}/${goalOf(t)}`
            : 'Choose post';
        actionAdd.textContent = t ? 'Add' : 'Add to post';
    }

    /* ---------- "already in a post" badges ----------
     *
     * While browsing in posts mode, any photo already committed to a post gets a
     * pill saying so, on every surface: grids (galleries, blogs, China, People)
     * and the full-screen viewer, which is the only place map photos are seen.
     * The point is recognising at a glance that a shot is already spoken for,
     * instead of finding out at the moment of adding it.
     */

    /** key -> [{name, posted, waitlist}], rebuilt from doc on demand (a few
     *  hundred refs). Waitlisted photos are included so browsing shows they
     *  are spoken for, marked so the badge can say which shelf they sit on. */
    function postsByPhoto() {
        const map = new Map();
        const add = (ref, entry) => {
            const key = keyOf(ref);
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(entry);
        };
        for (const post of (doc && doc.posts) || []) {
            const label = post.name || (post.num ? `#${post.num}` : 'Untitled');
            for (const ref of post.photos || []) {
                add(ref, { name: label, posted: !!post.posted && !isSet(post) });
            }
            for (const ref of waitOf(post)) {
                add(ref, { name: label, posted: false, waitlist: true });
            }
        }
        return map;
    }

    /** "Posted · Norway bridge" / "Planned · Asia v1 +1" /
     *  "Planned · Asia v1 (waitlist)", plus a full title listing every post the
     *  photo sits in.
     *
     *  Precedence for the one-line label: posted (already out) beats being in a
     *  post's carousel, which beats merely sitting on a waitlist. A waitlisted
     *  photo is named with "(waitlist)" after the post, so browsing shows the
     *  shot is spoken for while making clear it is not in the carousel yet. */
    function badgeFor(entries) {
        if (!entries || !entries.length) return null;
        const posted = entries.filter(e => e.posted);
        const main = entries.filter(e => !e.posted && !e.waitlist);
        const shown = posted.length ? posted : (main.length ? main : entries);
        const waitOnly = !posted.length && !main.length;
        const rest = entries.length - shown.length;
        const extra = shown.length - 1 + rest;
        const named = e => e.name + (e.waitlist ? ' (waitlist)' : '');
        return {
            state: posted.length ? 'posted' : waitOnly ? 'waitlist' : 'planned',
            text: (posted.length ? 'Posted' : 'Planned') + ' · ' + named(shown[0])
                  + (extra > 0 ? ` +${extra}` : ''),
            title: entries.map(e => (e.posted ? 'Posted' : 'Planned') + ' · ' + named(e)).join('\n'),
        };
    }

    function stampPostBadges(root) {
        if (!doc) return;
        const map = postsByPhoto();
        (root || document).querySelectorAll('.photo-cell[data-trip]').forEach(cell => {
            const info = badgeFor(map.get(`${cell.dataset.trip}::${cell.dataset.id}`));
            let pill = cell.querySelector(':scope > .posts-badge');
            if (!info) {
                if (pill) pill.remove();
                cell.classList.remove('posts-has-badge');
                return;
            }
            if (!pill) {
                pill = document.createElement('span');
                pill.className = 'posts-badge';
                cell.appendChild(pill);
            }
            // Cells are only position:relative while selecting; the badge shows
            // whenever posts mode is unlocked, so it needs its own anchor.
            cell.classList.add('posts-has-badge');
            pill.dataset.state = info.state;
            pill.textContent = info.text;
            pill.title = info.title;
        });
    }

    function restampSelections() {
        const t = selectMode ? targetPost() : null;
        const inTarget = t ? new Set(t.photos.map(keyOf).concat(waitOf(t).map(keyOf))) : null;
        document.querySelectorAll('.photo-cell[data-trip]').forEach(cell => {
            const key = `${cell.dataset.trip}::${cell.dataset.id}`;
            cell.classList.toggle('posts-selected', selectMode && selected.has(key));
            cell.classList.toggle('posts-in-target', !!inTarget && inTarget.has(key));
        });
    }

    // Capture phase: runs before the cell's own click handler, so in select
    // mode a tap toggles selection instead of opening the lightbox.
    document.addEventListener('click', e => {
        if (!selectMode) return;
        const cell = e.target.closest && e.target.closest('.photo-cell');
        if (!cell || !cell.dataset.trip) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const key = `${cell.dataset.trip}::${cell.dataset.id}`;
        if (selected.has(key)) {
            selected.delete(key);
        } else {
            const t = targetPost();
            if (t && t.photos.some(ph => keyOf(ph) === key)) {
                toast(`Already in ${t.name}${t.account ? ` (@${t.account})` : ''}`);
                return;
            }
            if (t && waitOf(t).some(ph => keyOf(ph) === key)) {
                toast(`Already on the waitlist of ${t.name}${t.account ? ` (@${t.account})` : ''}`);
                return;
            }
            const ref = refByKey.get(key) || { trip: cell.dataset.trip, id: cell.dataset.id };
            selected.set(key, ref);
        }
        cell.classList.toggle('posts-selected', selected.has(key));
        updateSelectUi();
    }, true);

    /** Called by gallery.js after every grid (re)layout. */
    function onGridRender(grid, order) {
        (order || []).forEach(ref => {
            if (ref && ref.trip && ref.id) refByKey.set(keyOf(ref), ref);
        });
        ready.then(ok => { if (ok) { ensureSelectUi(); stampPostBadges(grid); } });
        restampSelections();   // relayout rebuilds cells, so re-apply check marks
    }

    // ---------- /posts manager page ----------

    function initPostsPage() {
        const root = document.getElementById('posts-app');
        if (!root) return;
        const reelsP = window.PostsReels ? PostsReels.load() : Promise.resolve(null);
        const businessP = window.PostsBusiness ? PostsBusiness.load() : Promise.resolve(null);
        Promise.all([ready, autoReady(), reelsP, businessP]).then(([ok, , reels, business]) => {
            reelsDoc = reels;
            businessDoc = business;
            if (!ok) {
                // Cookie present but the API rejects it (stale after a password
                // change): fall back to the prompt instead of a dead page.
                renderPasswordForm(root);
                return;
            }
            // a Reels section link followed while the page is open (or the address edited)
            window.addEventListener('hashchange', () => {
                if (!reelsHash() || !reelsDoc) return;
                activeTab = 'reels';
                renderManager(root);
            });
            // Back from a photo's gallery (goToGallery): this post's tab, scrolled to its card.
            const backTo = decodeURIComponent((/^#post=(.+)$/.exec(location.hash) || [])[1] || '');
            const post = backTo && doc.posts.find(p => p.id === backTo);
            if (backTo) try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* file: */ }
            if (post) {
                activeTab = tabOf(post);
                try { sessionStorage.setItem('posts_tab', activeTab); } catch (e) { /* private mode */ }
                setTimeout(() => {
                    const card = [...root.querySelectorAll('.posts-card')].find(c => c.dataset.post === post.id);
                    if (card) card.scrollIntoView({ block: 'start' });
                }, 60);   // once the captions have their height
            }
            // A page the browser kept for Back still shows the post as it was before the gallery added to it.
            window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
            // One-time backfill: give pre-numbering drafts their #N (in stored
            // order). Renders even if the save fails — numbers are then local.
            if (doc.posts.some(p => !p.num)) {
                mutate(posts => posts.forEach(p => { if (!p.num) p.num = nextNum(posts); }))
                    .then(() => renderManager(root));
                return;
            }
            renderManager(root);
        });
    }

    // Localhost only: the sync with the live site (./post.py mirror, which the
    // desktop app and ./serve.sh start). A Sync button shows its state; the page
    // also asks for a sync when it comes back into view and when it closes, and
    // reloads when the sync brought newer posts down from the live site.
    const SYNC_URL = ['localhost', '127.0.0.1'].includes(location.hostname)
        ? 'http://127.0.0.1:8790' : null;
    let syncEl = null;
    function syncControl() {
        if (!syncEl) {
            syncEl = document.createElement('button');
            syncEl.type = 'button';
            syncEl.className = 'posts-sync-btn';
            syncEl.addEventListener('click', () => syncNow(true));
            showSync(null);
            fetch(SYNC_URL + '/status', { cache: 'no-store' })
                .then(r => r.json()).then(showSync)
                .catch(() => showSync({ state: 'off' }));
        }
        return syncEl;
    }
    function showSync(st) {
        if (!syncEl) return;
        const state = st ? st.state : 'starting';
        const label = { in_sync: '⟳ Synced', retry: '⟳ Sync (retrying)', offline: '⟳ Sync (offline)',
                        off: '⟳ Sync off', busy: '⟳ Syncing…' }[state] || '⟳ Sync';
        syncEl.textContent = label;
        syncEl.dataset.state = state;
        syncEl.title = state === 'off'
            ? 'The sync is not running: reopen the site from the desktop app, or run ./serve.sh'
            : (st && st.message ? st.message : '') +
              (st && st.last_sync ? ' · last ' + st.last_sync.replace('T', ' ') : '');
    }
    async function syncNow(manual) {
        if (!SYNC_URL) return;
        if (manual) showSync({ state: 'busy' });
        try {
            await saveChain;                 // never race a save that is still going out
            const r = await fetch(SYNC_URL + '/sync', { method: 'POST' });
            const st = await r.json();
            showSync(st);
            const v = st.versions && st.versions.main && st.versions.main.local;
            const res = st.results || {};
            if (doc && (res.main === 'down' || res.main === 'both' || res.auto === 'down' || res.auto === 'both' ||
                        (v && v !== doc.version))) {
                // newer posts came down: show them (after the Post to IG / Pull windows close, even minimised
                // ones, which a reload would kill)
                if (igOpen || pullOpen) igReloadWanted = true; else location.reload();
            } else if (manual) {
                toast(st.state === 'in_sync' ? 'In sync with the live site' : st.message);
            }
        } catch (e) {
            showSync({ state: 'off' });
            if (manual) toast('Sync is not running: reopen the site from the desktop app');
        }
    }
    if (SYNC_URL) {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') syncNow(false);
        });
        // Closing the tab: one last sync (a beacon survives the page going away).
        window.addEventListener('pagehide', () => {
            try { navigator.sendBeacon(SYNC_URL + '/sync'); } catch (e) { /* best effort */ }
        });
    }

    // Posts whose Phone <details> is open: renderManager rebuilds every card
    // on each edit, so without this a ⇩/✕ inside the section would collapse it.
    const phoneOpen = new Set();

    // Which manager tab is showing: 'ig' / 'xhs' (hand-made drafts by
    // platform), 'auto' (suggestions from tools/auto_curate_posts.py) or
    // 'reels' (the video pipeline's reels picked for posting, with a phone
    // profile preview and the 4K export; localhost only: posts-reels.js) or
    // 'business' (ready-made posts for a second account and their schedule;
    // localhost only: posts-business.js).
    let activeTab = 'ig';
    let reelsDoc = null;
    let businessDoc = null;
    try {
        // Per browser tab first (a duplicated tab on Reels must not move this one), then the last one used anywhere.
        activeTab = sessionStorage.getItem('posts_tab') || localStorage.getItem('posts_tab') || 'ig';
        if (activeTab === 'main') activeTab = 'ig';   // pre-platform value
    } catch (e) { /* private mode */ }
    // A link to a Reels section (posts.html#reels/footage, posts-reels.js) opens that tab.
    const reelsHash = () => /^#reels(\/|$)/.test(location.hash || '');
    if (reelsHash()) activeTab = 'reels';

    function renderManager(root) {
        updatePill();
        igReattach();
        // An open viewer's photo-action bar repaints from the same state (an Undo
        // from a toast lands here too).
        document.dispatchEvent(new Event('posts:rendered'));
        root.innerHTML = '';
        const head = document.createElement('div');
        head.className = 'posts-head';
        const h1 = document.createElement('h1');
        h1.textContent = 'Posts';
        head.appendChild(h1);
        if (SYNC_URL) head.appendChild(syncControl());
        if (activeTab === 'reels' && !reelsDoc) activeTab = 'ig';   // the live site has no reels manifest
        if (activeTab === 'business' && !businessDoc) activeTab = 'ig';
        const sets = [...new Set(doc.posts.filter(isSet).map(p => p.group))];
        if (activeTab.startsWith('set:') && !sets.includes(activeTab.slice(4))) activeTab = 'ig';
        if (activeTab === 'ig' || activeTab === 'xhs' || activeTab.startsWith('set:')) {
            // A reel (a footage shortlist for Resolve) lives on the Instagram tab, next to its posts.
            const kinds = activeTab.startsWith('set:') ? [[activeTab, '+ New']]
                : activeTab === 'xhs' ? [['xhs', '+ New XHS post']]
                : [['ig', '+ New IG post'], ['reel', '+ New reel']];
            kinds.forEach(([plat, label]) => {
                const newBtn = document.createElement('button');
                newBtn.type = 'button';
                newBtn.className = 'posts-new-btn';
                newBtn.textContent = label;
                if (plat === 'reel') {
                    newBtn.title = 'An empty reel: add footage from any gallery\'s Videos section (it becomes the current ' +
                        'draft), then "Open in Resolve" makes a DaVinci Resolve timeline of it';
                }
                newBtn.addEventListener('click', () => {
                    // A freshly created post becomes the current one, so "+ Post"
                    // anywhere on the site adds straight to it.
                    const id = newId();
                    mutate(posts => {
                        if (posts.find(p => p.id === id)) return;
                        posts.unshift(newDraft(posts, id, plat));   // new drafts go to the top of the list
                    }).then(okSave => {
                        if (okSave) setTarget(id);
                        renderManager(root);
                    });
                });
                head.appendChild(newBtn);
            });
        }
        root.appendChild(head);
        renderPostedBuildings(root);

        const tabs = document.createElement('div');
        tabs.className = 'posts-tabs';
        const igCount = doc.posts.filter(p => platformOf(p) === 'ig').length;
        const xhsCount = doc.posts.filter(p => platformOf(p) === 'xhs').length;
        const autoCount = autoDoc ? autoDoc.posts.length : 0;
        [['ig', `Instagram (${igCount})`],
         ['xhs', `Xiaohongshu (${xhsCount})`],
         ...sets.map(g => ['set:' + g, `${g} (${doc.posts.filter(p => p.group === g).length})`]),
         ['auto', `Auto curated (${autoCount})`],
         ...(reelsDoc ? [['reels', `Reels (${PostsReels.count()})`]] : []),
         ...(businessDoc ? [['business', `Business (${PostsBusiness.count()})`]] : [])
        ].forEach(([id, label]) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'posts-tab' + (activeTab === id ? ' active' : '');
            b.textContent = label;
            b.addEventListener('click', () => {
                activeTab = id;
                try { sessionStorage.setItem('posts_tab', id); localStorage.setItem('posts_tab', id); } catch (e) { /* private mode */ }
                // the Reels tab keeps its section in the address; another tab drops it
                if (id !== 'reels' && reelsHash()) {
                    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* file: */ }
                }
                renderManager(root);
            });
            tabs.appendChild(b);
        });
        root.appendChild(tabs);

        if (activeTab === 'auto') {
            renderAutoList(root);
            return;
        }
        if (activeTab === 'reels') {
            PostsReels.render(root, reelsDoc, () => renderManager(root));
            return;
        }
        if (activeTab === 'business') {
            PostsBusiness.render(root, null, () => renderManager(root));
            return;
        }

        // Highlights feature controls. The master switch is the whole feature:
        // while off, the site has no Highlights page at all (middleware 404s it
        // and strips its nav links; the API 404s). Only once it is on do the
        // per-platform switch (absent = on) and the per-post "No Highlights"
        // ticks apply, so they only render then.
        if (!activeTab.startsWith('set:')) {
            const st = doc.settings || {};
            const controls = document.createElement('div');
            controls.className = 'posts-hl-controls';
            const check = (label, checked, title, onChange) => {
                const row = document.createElement('label');
                row.className = 'posts-hl-platform';
                if (title) row.title = title;
                const sw = document.createElement('input');
                sw.type = 'checkbox';
                sw.checked = checked;
                sw.addEventListener('change', () => onChange(sw.checked));
                row.append(sw, document.createTextNode(' ' + label));
                return row;
            };
            const setSetting = (key, val) => mutate((posts, d) => {
                const s = d.settings || (d.settings = {});
                if (val === undefined) delete s[key]; else s[key] = val;
                if (!Object.keys(s).length) delete d.settings;
            }).then(() => renderManager(root));
            controls.appendChild(check('Public Bridges preview (China)',
                st.bridgesPreview === true,
                'On: visitors without the See All password can open the China Bridges ' +
                'page, one public thumbnail per bridge and no galleries (needs public_preview ' +
                'on the bridges facet in config/classifications.json and a deploy). Off: the ' +
                'tile is locked. Flips may take up to 5 minutes to reach every visitor.',
                on => setSetting('bridgesPreview', on ? true : undefined)));
            controls.appendChild(check('Enable Highlights page',
                st.highlightsEnabled === true,
                'Public page of coverflow galleries built from these posts. ' +
                'Off: the page does not exist anywhere on the site. ' +
                'Flips may take up to 5 minutes to reach every visitor.',
                on => setSetting('highlightsEnabled', on ? true : undefined)));
            controls.appendChild(check('Enable Plans page',
                st.plansEnabled === true,
                'Your trip plans at /plans, opened with the See All password. No page links to it. ' +
                'Off: /plans returns 404; nothing is deleted. ' +
                'Flips may take up to 5 minutes to reach every visitor.',
                on => setSetting('plansEnabled', on ? true : undefined)));
            if (st.highlightsEnabled === true) {
                const key = activeTab === 'xhs' ? 'highlightsXhs' : 'highlightsIg';
                controls.appendChild(check(
                    `Show ${activeTab === 'xhs' ? 'Xiaohongshu' : 'Instagram'} posts on it`,
                    st[key] !== false, '',
                    on => setSetting(key, on ? undefined : false)));
            }
            root.appendChild(controls);
        }

        // Unposted first (what still needs work), posted ones collapsed below;
        // the stored order is untouched, this is display order only.
        const list = doc.posts.filter(p => tabOf(p) === activeTab)
            .map((p, i) => [p, i])
            .sort((a, b) => (!!a[0].posted - !!b[0].posted) || (a[1] - b[1]))
            .map(([p]) => p);
        if (!list.length) {
            const empty = document.createElement('p');
            empty.className = 'posts-empty';
            empty.textContent = activeTab === 'xhs'
                ? 'No Xiaohongshu drafts yet. Create one here, or pick "+ New Xiaohongshu post" when adding photos from the site.'
                : 'No post drafts yet. Browse anywhere on the site and use "+ Post" in the photo viewer, or "Select" on any photo grid.';
            root.appendChild(empty);
            return;
        }

        list.forEach(post => root.appendChild(renderCard(root, post, 'main')));
    }

    /* ---------- Posted Buildings banner ----------
     *
     * Which buildings have already gone out, so a building doesn't get
     * posted twice. The building a photo belongs to is only known to the Urbex
     * collection (build_collections.facet_roofs does the roster matching), so
     * this reads collections/rooftopping.json and inverts it into
     * "<trip>|<id>" → building name. That file is behind the all-access gate;
     * if it isn't unlocked the banner just stays hidden rather than erroring.
     */
    let roofMapP = null;
    function roofMap() {
        if (!roofMapP) {
            roofMapP = fetch('collections/rooftopping.json', { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null))
                .then(doc => {
                    const map = new Map();
                    if (!doc) return map;
                    for (const tile of doc.tiles || []) {
                        for (const sec of tile.sections || []) {
                            for (const sub of sec.subtiles || []) {
                                for (const ph of sub.photos || []) {
                                    map.set(`${ph.trip}|${ph.id}`, sub.title);
                                }
                            }
                        }
                    }
                    return map;
                })
                .catch(() => new Map());
        }
        return roofMapP;
    }

    function renderPostedBuildings(root) {
        roofMap().then(map => {
            if (!map.size) return;   // locked, or no roofs data
            // building → the posted drafts it appears in (any platform: this is
            // "have I shared this building", not a per-account view).
            const byBuilding = new Map();
            for (const p of doc.posts) {
                if (!p.posted || isSet(p)) continue;
                for (const ref of p.photos || []) {
                    const b = map.get(`${ref.trip}|${ref.id}`);
                    if (!b) continue;
                    if (!byBuilding.has(b)) byBuilding.set(b, new Set());
                    byBuilding.get(b).add(p.name || `#${p.num}`);
                }
            }
            const existing = document.getElementById('posts-buildings');
            if (existing) existing.remove();
            if (!byBuilding.size) return;

            const names = [...byBuilding.keys()].sort((a, b) => a.localeCompare(b));
            const box = document.createElement('details');
            box.id = 'posts-buildings';
            box.className = 'posts-buildings';
            const sum = document.createElement('summary');
            sum.textContent = `Posted Buildings (${names.length})`;
            box.appendChild(sum);
            const ul = document.createElement('ul');
            for (const n of names) {
                const li = document.createElement('li');
                const posts = [...byBuilding.get(n)];
                li.innerHTML = `<span class="pb-name">${n}</span>`
                    + `<span class="pb-posts">${posts.join(', ')}</span>`;
                ul.appendChild(li);
            }
            box.appendChild(ul);
            // Under the title, above the tabs.
            const head = root.querySelector('.posts-head');
            if (head && head.nextSibling) root.insertBefore(box, head.nextSibling);
            else root.appendChild(box);
        });
    }

    const THEME_LABELS = {
        custom: 'Custom curated', story: 'Behind the scenes', province: 'By province',
        place: 'Places', industrial: 'Industry', nature: 'Nature', wildlife: 'Wildlife',
        'ig-records': 'Records & heights', 'ig-vault': 'Unposted vault',
        'ig-scale': 'China at scale', 'ig-recent': 'Fresh trips', 'ig-mood': 'Moods & conditions',
        'photo-video': 'Photo and video carousels'
    };

    // Local-only curation server (tools/curate_server.py): free-text queries
    // become curated posts. Probed once; the box only appears when it runs.
    let curateBaseP = null;
    function curateBase() {
        if (!curateBaseP) {
            const base = `http://${location.hostname}:8799`;
            let signal;
            try { signal = AbortSignal.timeout(1500); } catch (e) { signal = undefined; }
            curateBaseP = fetch(base + '/health', { signal })
                .then(r => (r.ok ? base : null))
                .catch(() => null);
        }
        return curateBaseP;
    }

    function renderCurateBar(root, container) {
        curateBase().then(base => {
            if (!base) return;
            const bar = document.createElement('div');
            bar.className = 'posts-curate-bar';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'posts-curate-input';
            input.placeholder = 'Curate by prompt, e.g. "truck stops in china" or "central asia landscapes"';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'posts-copy-btn';
            btn.textContent = 'Curate';
            async function run() {
                const q = input.value.trim();
                if (!q) return;
                btn.disabled = true;
                btn.textContent = 'Curating...';
                try {
                    const r = await fetch(base + '/curate?q=' + encodeURIComponent(q));
                    const data = await r.json();
                    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
                    if (!data.posts.length) {
                        toast(`No good matches for "${q}"`);
                        return;
                    }
                    await mutateSet('auto', posts => {
                        const ids = new Set(data.posts.map(p => p.id));
                        for (let i = posts.length - 1; i >= 0; i--) {
                            if (ids.has(posts[i].id)) posts.splice(i, 1);
                        }
                        posts.unshift(...data.posts);
                    });
                    toast(`Curated ${data.posts.length} post${data.posts.length > 1 ? 's' : ''} for "${q}"`);
                    renderManager(root);
                } catch (e) {
                    toast('Curate failed: ' + e.message);
                } finally {
                    btn.disabled = false;
                    btn.textContent = 'Curate';
                }
            }
            input.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
            btn.addEventListener('click', run);
            bar.append(input, btn);
            container.appendChild(bar);
        });
    }

    function renderAutoList(root) {
        const curateSlot = document.createElement('div');
        root.appendChild(curateSlot);
        renderCurateBar(root, curateSlot);
        if (!autoDoc) {
            const p = document.createElement('p');
            p.className = 'posts-empty';
            p.textContent = 'Auto-curated posts are unavailable (API error).';
            root.appendChild(p);
            return;
        }
        if (!autoDoc.posts.length) {
            const p = document.createElement('p');
            p.className = 'posts-empty';
            p.textContent = 'No auto-curated suggestions yet. Run tools/auto_curate_posts.py --push to generate them.';
            root.appendChild(p);
            return;
        }
        // One collapsible section per theme, in order of first appearance.
        // Sections start collapsed; the ones opened are remembered so the
        // re-render after every edit doesn't fold them back up.
        const byTheme = new Map();
        autoDoc.posts.forEach(post => {
            const theme = post.theme || 'other';
            if (!byTheme.has(theme)) byTheme.set(theme, []);
            byTheme.get(theme).push(post);
        });
        const open = openThemes();
        byTheme.forEach((posts, theme) => {
            const sec = document.createElement('details');
            sec.className = 'posts-theme';
            sec.open = open.has(theme);
            const head = document.createElement('summary');
            head.className = 'posts-theme-head';
            const label = document.createElement('span');
            label.textContent = THEME_LABELS[theme] || theme;
            const count = document.createElement('span');
            count.className = 'posts-theme-count';
            count.textContent = posts.length;
            head.append(label, count);
            sec.appendChild(head);
            sec.addEventListener('toggle', () => {
                const cur = openThemes();
                if (sec.open) cur.add(theme); else cur.delete(theme);
                try { localStorage.setItem(OPEN_THEMES_KEY, JSON.stringify([...cur])); } catch (e) { /* private mode */ }
            });
            posts.forEach(post => sec.appendChild(renderCard(root, post, 'auto')));
            root.appendChild(sec);
        });
    }

    const OPEN_THEMES_KEY = 'posts_open_themes';
    function openThemes() {
        try { return new Set(JSON.parse(localStorage.getItem(OPEN_THEMES_KEY)) || []); } catch (e) { return new Set(); }
    }

    // ---------- fuzzy song matching ----------
    // "Already used this song?" check: case, punctuation and word order are
    // ignored (artist/title can be swapped), small typos tolerated (edit
    // distance scales with token length), and while typing the last token
    // matches as a prefix so suggestions appear early.

    const normSong = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, ' ').trim();

    function editDist(a, b) {
        if (a === b) return 0;
        let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            for (let j = 1; j <= b.length; j++) {
                cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
                    prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
            prev = cur;
        }
        return prev[b.length];
    }

    /** 0..1: how much of `typed` is found in `existing`, token-wise. */
    function songSimilarity(typed, existing, allowPrefix) {
        const a = normSong(typed).split(' ').filter(Boolean);
        const b = normSong(existing).split(' ').filter(Boolean);
        if (!a.length || !b.length) return 0;
        const taken = new Set();
        let hit = 0;
        a.forEach((t, i) => {
            const last = allowPrefix && i === a.length - 1;
            const maxD = t.length >= 6 ? 2 : t.length >= 4 ? 1 : 0;
            for (let j = 0; j < b.length; j++) {
                if (taken.has(j)) continue;
                const c = b[j];
                if (c === t || (last && t.length >= 2 && c.startsWith(t)) ||
                    (maxD && Math.abs(c.length - t.length) <= maxD && editDist(t, c) <= maxD)) {
                    taken.add(j);
                    hit++;
                    break;
                }
            }
        });
        return hit / a.length;
    }

    // Per-session expand/collapse overrides: posted drafts default collapsed,
    // unposted ones default expanded; these hold the ids the user has flipped.
    const expandedPosted = new Set();
    const collapsedUnposted = new Set();
    const cardOpen = post => (post.posted ? expandedPosted.has(post.id) : !collapsedUnposted.has(post.id));

    /** Move a draft one slot up/down among the cards around it. Display order
     *  within a same-platform, same posted-state group IS stored order, so the
     *  move swaps with the neighbouring card the user actually sees. */
    function movePost(root, post, dir) {
        mutate(posts => {
            const group = posts.filter(p => tabOf(p) === tabOf(post) && !!p.posted === !!post.posted);
            const gi = group.findIndex(p => p.id === post.id);
            const neighbor = gi === -1 ? null : group[gi + dir];
            if (!neighbor) return;
            const from = posts.findIndex(p => p.id === post.id);
            const [moved] = posts.splice(from, 1);
            const to = posts.findIndex(p => p.id === neighbor.id) + (dir > 0 ? 1 : 0);
            posts.splice(to, 0, moved);
        }).then(() => renderManager(root));
    }

    /** Drop a dragged card onto another: the moved draft takes the target's
     *  place (before it when dragging up, after it when dragging down). Only
     *  within the same platform + posted-state group, where display order is
     *  stored order — a cross-group drop would not visibly change anything. */
    function movePostTo(root, fromId, target) {
        mutate(posts => {
            const moved = posts.find(p => p.id === fromId);
            const tp = posts.find(p => p.id === target.id);
            if (!moved || !tp || moved === tp) return;
            if (tabOf(moved) !== tabOf(tp) || !!moved.posted !== !!tp.posted) return;
            const from = posts.indexOf(moved);
            const wasBefore = from < posts.indexOf(tp);
            posts.splice(from, 1);
            posts.splice(posts.indexOf(tp) + (wasBefore ? 1 : 0), 0, moved);
        }).then(() => renderManager(root));
    }

    /** A reel card's own controls: the timeline's shape and "Open in Resolve" (localhost on this Mac: the footage
     *  helper writes the timeline, tools/reel_resolve.py, and shows it in Finder). */
    function reelButtons(root, post, bar) {
        const shape = document.createElement('button');
        shape.type = 'button';
        shape.className = 'posts-copy-btn';
        shape.textContent = post.shape === '16:9' ? '▭ 16:9' : '▯ 9:16';
        shape.title = 'The Resolve timeline\'s shape: click to switch between 9:16 and 16:9';
        shape.addEventListener('click', () => {
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (p) p.shape = p.shape === '16:9' ? '9:16' : '16:9';
            }).then(() => renderManager(root));
        });
        bar.appendChild(shape);
        const fs = window.FootageSite;
        if (!fs || !fs.onMac) return;
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'posts-copy-btn posts-resolve-btn';
        go.textContent = '🎬 Open in Resolve';
        go.title = 'Make a DaVinci Resolve timeline of these clips (their chosen parts, in this order, on the original ' +
            'files) and show it in Finder. In Resolve: Workspace › Scripts › "Reel — open latest shortlist", ' +
            'or File › Import › Timeline… with that file';
        go.disabled = !post.photos.some(isVideoRef);
        go.addEventListener('click', async () => {
            go.disabled = true;
            go.textContent = '🎬 Making the timeline…';
            try {
                const r = await fetch(`${fs.api}/resolve`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(doc.posts.find(p => p.id === post.id) || post)
                });
                const j = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
                const miss = (j.missing || []).length + (j.skipped || []).length;
                toast(`Timeline ready: ${j.clips} clip${j.clips === 1 ? '' : 's'}, ${j.seconds} s (${j.shape}). ` +
                      'In Resolve: Workspace › Scripts › Reel — open latest shortlist' +
                      (miss ? ` · ${miss} clip${miss === 1 ? '' : 's'} not on the drive, left out` : ''));
            } catch (e) {
                toast('Open in Resolve failed: ' + (e.message === 'Failed to fetch'
                    ? 'the footage helper is not running (./serve.sh starts it)' : e.message));
            } finally {
                go.disabled = false;
                go.textContent = '🎬 Open in Resolve';
            }
        });
        bar.appendChild(go);
    }

    /** "5 Jan · 14 days left" for a draft with a due time; amber in the last two weeks, grey once past. */
    function dueChip(post) {
        const chip = document.createElement('span');
        const due = new Date(post.due);
        const days = Math.ceil((due - Date.now()) / 86400000);
        const date = due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        chip.className = 'posts-due' + (days < 0 ? ' past' : days <= 14 ? ' soon' : '');
        chip.textContent = days < 0 ? `Closed ${date}` : `${date} · ${days} day${days === 1 ? '' : 's'} left`;
        chip.title = due.toLocaleString('en-GB', { timeZoneName: 'short' });
        return chip;
    }

    /** What a set's draft is for: its text (line breaks kept) and its link. */
    function briefRows(post) {
        const rows = [];
        if (post.brief) {
            const p = document.createElement('p');
            p.className = 'posts-brief';
            p.textContent = post.brief;
            rows.push(p);
        }
        if (/^https:\/\//.test(post.link || '')) {
            const a = document.createElement('a');
            a.className = 'posts-brief-link';
            a.href = post.link;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = 'Open page ↗';
            rows.push(a);
        }
        return rows;
    }

    function renderCard(root, post, set) {
        set = set || 'main';
        const M = fn => mutateSet(set, fn);
        const card = document.createElement('section');
        card.className = 'posts-card';
        card.dataset.post = post.id;

        const bar = document.createElement('div');
        bar.className = 'posts-card-bar';
        if (set === 'main' && post.num) {
            const num = document.createElement('span');
            num.className = 'posts-num';
            num.textContent = `#${post.num}`;
            num.title = `./post.py pull ${post.num}`;
            bar.appendChild(num);
        }
        const name = document.createElement('input');
        name.className = 'posts-name';
        name.value = post.name;
        name.addEventListener('change', () => {
            const v = name.value.trim() || post.name;
            name.value = v;
            M(posts => {
                const p = posts.find(x => x.id === post.id);
                if (p) p.name = v;
            }).then(() => updatePill());
        });
        const count = document.createElement('span');
        count.className = 'posts-count';
        const phonePhotos = (post.phone || []).filter(r => r.id).length;
        const phoneVideos = (post.phone || []).length - phonePhotos;
        const clips = post.photos.filter(isVideoRef).length;
        count.textContent = (set === 'auto'
            ? `${post.photos.length - clips} photos` + (clips ? ` · ${clips} video${clips === 1 ? '' : 's'}` : '')
            : isReel(post) ? `Reel · ${countOf(post)}/${capOf(post)} clips`
            : isSet(post) && countOf(post) > goalOf(post)
                ? `${platLabel(post)} · ${countOf(post)} shortlisted, cut to ${goalOf(post)}`
            : `${platLabel(post)} · ${countOf(post)}/${goalOf(post)} photos`)
            + (phonePhotos ? ` · ${phonePhotos} phone` : '')
            + (phoneVideos ? ` · ${phoneVideos} video${phoneVideos === 1 ? '' : 's'}` : '')
            + (set === 'main' && waitOf(post).length ? ` · ${waitOf(post).length} waitlisted` : '');
        if ((platformOf(post) === 'xhs' && countOf(post) >= XHS_WARN)
            || (isSet(post) && countOf(post) > goalOf(post))) count.classList.add('posts-count-warn');
        else if (countOf(post) >= capOf(post)) count.classList.add('posts-count-full');
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'posts-delete';
        del.textContent = set === 'auto' ? 'Dismiss' : 'Delete';
        del.addEventListener('click', () => {
            const verb = set === 'auto' ? 'Dismiss' : 'Delete';
            if (!confirm(`${verb} "${post.name}"? The photos themselves are not affected.`)) return;
            M(posts => {
                const i = posts.findIndex(x => x.id === post.id);
                if (i !== -1) posts.splice(i, 1);
            }).then(() => renderManager(root));
        });
        bar.append(name, count);
        if (post.due) bar.append(dueChip(post));
        if (set === 'auto') {
            // Promote a suggestion into the hand-made drafts (which is what
            // ./post.py pull pulls); the suggestion itself stays until
            // dismissed. XHS copies obey the combined 20 cap: carousel photos
            // first, phone items fill any remaining slots, the rest go on the
            // copy's waitlist (see fitToXhs).
            [['ig', 'Copy → IG'], ['xhs', 'Copy → XHS']].forEach(([plat, label]) => {
                const copy = document.createElement('button');
                copy.type = 'button';
                copy.className = 'posts-copy-btn';
                copy.textContent = label;
                copy.addEventListener('click', () => {
                    const dup = {
                        id: newId(), name: post.name, created: new Date().toISOString(),
                        photos: post.photos.map(suggestionRef)
                    };
                    if (post.caption) dup.caption = post.caption;
                    if (post.song) dup.song = post.song;
                    let phone = (post.phone || []).map(cleanPhoneRef);
                    const fit = plat === 'xhs' ? fitToXhs(dup, phone) : null;
                    if (fit) phone = fit.phone;
                    if (phone.length) dup.phone = phone;
                    mutate(posts => {
                        if (!posts.some(p => p.name === dup.name && platformOf(p) === plat)) {
                            dup.num = nextNum(posts);
                            posts.push(dup);
                        }
                    }).then(okSave => {
                        if (okSave) {
                            toast(`Copied "${post.name}" to ${plat === 'xhs' ? 'Xiaohongshu' : 'Instagram'}`
                                + fitNote(fit));
                        }
                        renderManager(root);
                    });
                });
                bar.appendChild(copy);
            });
        }
        if (set === 'main') {
            // Drag the card by its handle to reorder. The card only becomes
            // draggable while the handle is pressed, so text in the name and
            // caption fields stays selectable; a distinct data type keeps
            // card drops apart from the thumbs' own drag-to-reorder.
            const handle = document.createElement('span');
            handle.className = 'posts-drag-handle';
            handle.textContent = '⠿';
            handle.title = 'Drag to reorder';
            handle.addEventListener('mousedown', () => { card.draggable = true; });
            bar.insertBefore(handle, bar.firstChild);
            card.addEventListener('dragstart', e => {
                if (!card.draggable || e.target !== card) return;   // a thumb drag bubbling up
                e.dataTransfer.setData('text/posts-card', post.id);
                e.dataTransfer.effectAllowed = 'move';
            });
            card.addEventListener('dragend', () => { card.draggable = false; });
            // Also takes a photo dragged from another draft's carousel: dropped
            // anywhere on the card (collapsed too) it joins the end.
            const accepts = e => e.dataTransfer.types.includes('text/posts-card')
                || draggedFromOtherDraft(post);
            card.addEventListener('dragover', e => {
                if (!accepts(e)) return;
                e.preventDefault();
                card.classList.add('drag-over');
            });
            card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
            card.addEventListener('drop', e => {
                if (!accepts(e)) return;
                e.preventDefault();
                card.classList.remove('drag-over');
                if (draggedFromOtherDraft(post)) {
                    const dragged = draggedPhoto;
                    draggedPhoto = null;
                    movePhotoToPost(root, dragged.postId, dragged.ref, post.id, undefined, dragged.section);
                    return;
                }
                movePostTo(root, e.dataTransfer.getData('text/posts-card'), post);
            });

            // published tick: posted drafts collapse to just their bar
            const postedLbl = document.createElement('label');
            postedLbl.className = 'posts-posted-toggle';
            const tick = document.createElement('input');
            tick.type = 'checkbox';
            tick.checked = !!post.posted;
            tick.addEventListener('change', () => {
                const on = tick.checked;
                // reset to the new default state (posted closed, unposted open)
                expandedPosted.delete(post.id);
                collapsedUnposted.delete(post.id);
                M(posts => {
                    const p = posts.find(x => x.id === post.id);
                    if (!p) return;
                    if (on) p.posted = true; else delete p.posted;
                }).then(() => renderManager(root));
            });
            // Which IG account this post is for: a chip cycling through
            // unset → @ryanmcl0 → @urbex → unset. IG drafts only.
            if (isReel(post)) reelButtons(root, post, bar);
            if (platformOf(post) === 'ig' && !isReel(post)) {
                const idx = IG_ACCOUNTS.indexOf(post.account);
                const acct = document.createElement('button');
                acct.type = 'button';
                acct.className = 'posts-account' + (idx !== -1 ? ` posts-account-${idx}` : '');
                acct.textContent = post.account ? '@' + post.account : '@ account?';
                acct.title = 'Which IG account this post is for — click to change';
                acct.addEventListener('click', () => {
                    M(posts => {
                        const p = posts.find(x => x.id === post.id);
                        if (!p) return;
                        const next = IG_ACCOUNTS[IG_ACCOUNTS.indexOf(p.account) + 1];
                        if (next) p.account = next;
                        else delete p.account;   // past the last handle: back to unset
                    }).then(() => renderManager(root));
                });
                bar.appendChild(acct);
            }
            // Localhost only (it runs ./post.py pull <#> on this Mac, the same as from a terminal).
            if (SYNC_URL && post.num && (isSet(post) || (platformOf(post) === 'ig' && !isReel(post)))) {
                const pullBtn = document.createElement('button');
                pullBtn.type = 'button';
                pullBtn.className = 'posts-copy-btn';
                pullBtn.textContent = '⇣ Pull';
                pullBtn.title = `Run ./post.py pull ${post.num}: copy this draft's photos into its Posts folder on the drive`
                    + (isSet(post) ? ' (full size, uncropped)' : '');
                pullBtn.addEventListener('click', () => pullDialog(post));
                bar.appendChild(pullBtn);
            }

            // Duplicate this draft onto the other platform, keeping order,
            // blur/map marks, caption and song. XHS copies obey the combined
            // 20 cap: carousel photos first, phone items fill what remains and
            // the rest go on the copy's waitlist (see fitToXhs).
            const otherPlat = platformOf(post) === 'xhs' ? 'ig' : 'xhs';
            const dupBtn = document.createElement('button');
            dupBtn.type = 'button';
            dupBtn.className = 'posts-copy-btn';
            dupBtn.textContent = otherPlat === 'xhs' ? 'Copy → XHS' : 'Copy → IG';
            dupBtn.title = otherPlat === 'xhs'
                ? 'Duplicate this draft as a Xiaohongshu post'
                : 'Duplicate this draft as an Instagram post';
            dupBtn.addEventListener('click', () => {
                const dup = {
                    id: newId(), name: post.name, created: new Date().toISOString(),
                    photos: post.photos.map(ph => ({ ...ph }))
                };
                if (post.caption) dup.caption = post.caption;
                if (post.song) dup.song = post.song;
                if (post.whole) dup.whole = true;
                if (post.stripLevel) dup.stripLevel = post.stripLevel;
                if (waitOf(post).length) dup.waitlist = waitOf(post).map(ph => ({ ...ph }));
                let phone = (post.phone || []).map(ph => ({ ...ph }));
                const fit = otherPlat === 'xhs' ? fitToXhs(dup, phone) : null;
                if (fit) phone = fit.phone;
                if (phone.length) dup.phone = phone;
                mutate(posts => {
                    if (!posts.some(p => p.id === dup.id)) {
                        dup.num = nextNum(posts);
                        posts.unshift(dup);
                    }
                }).then(okSave => {
                    if (okSave) {
                        toast(`Copied "${post.name}" to ${otherPlat === 'xhs' ? 'Xiaohongshu' : 'Instagram'}`
                            + fitNote(fit));
                    }
                    renderManager(root);
                });
            });
            if (!isReel(post) && !isSet(post)) bar.appendChild(dupBtn);
            postedLbl.append(tick, document.createTextNode(isReel(post) || isSet(post) ? ' Done' : ' Posted'));
            bar.appendChild(postedLbl);
            // Highlights opt-out: ticked drafts never feed the public
            // Highlights page (/api/highlights reads the flag server-side).
            // Only shown while the feature's master switch is on.
            if ((doc.settings || {}).highlightsEnabled === true && !isSet(post)) {
                const hlLbl = document.createElement('label');
                hlLbl.className = 'posts-posted-toggle posts-nohl-toggle';
                hlLbl.title = 'Exclude this post from the Highlights page';
                const hlTick = document.createElement('input');
                hlTick.type = 'checkbox';
                hlTick.checked = !!post.noHighlight;
                hlTick.addEventListener('change', () => {
                    const on = hlTick.checked;
                    M(posts => {
                        const p = posts.find(x => x.id === post.id);
                        if (!p) return;
                        if (on) p.noHighlight = true; else delete p.noHighlight;
                    }).then(() => renderManager(root));
                });
                hlLbl.append(hlTick, document.createTextNode(' No Highlights'));
                bar.appendChild(hlLbl);
            }
            // Reorder arrows: move the card among its visible neighbours.
            const group = doc.posts.filter(p => tabOf(p) === tabOf(post) && !!p.posted === !!post.posted);
            const gi = group.findIndex(p => p.id === post.id);
            [['▲', -1, 'Move up'], ['▼', 1, 'Move down']].forEach(([sym, dir, label]) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'posts-expand posts-move';
                b.textContent = sym;
                b.title = label;
                b.disabled = gi === -1 || (dir === -1 ? gi === 0 : gi === group.length - 1);
                b.addEventListener('click', () => movePost(root, post, dir));
                bar.appendChild(b);
            });
            const expand = document.createElement('button');
            expand.type = 'button';
            expand.className = 'posts-expand';
            const isOpen = cardOpen(post);
            expand.textContent = isOpen ? '▾' : '▸';
            expand.title = isOpen ? 'Collapse' : 'Show photos';
            expand.addEventListener('click', () => {
                if (post.posted) {
                    if (isOpen) expandedPosted.delete(post.id); else expandedPosted.add(post.id);
                } else {
                    if (isOpen) collapsedUnposted.add(post.id); else collapsedUnposted.delete(post.id);
                }
                renderManager(root);
            });
            bar.appendChild(expand);
        }
        if (set === 'main') bar.appendChild(deviceButton(root, post));
        bar.appendChild(del);
        // Local-only phone-library companion: shows phone photos taken around
        // the same time as this post's camera picks. No-op when the phone
        // library (or the script) is absent.
        if (window.PhoneCompanion) PhoneCompanion.decorateCard(bar, post);
        card.appendChild(bar);
        if (set === 'auto' && post.song) {
            const song = document.createElement('p');
            song.className = 'posts-note posts-auto-song';
            song.textContent = `♪ ${post.song}`;
            song.title = 'Suggested song (goes along with Copy → IG / XHS)';
            card.appendChild(song);
        }
        if (set === 'auto' && post.caption) {
            const cap = document.createElement('p');
            cap.className = 'posts-note posts-auto-caption';
            cap.textContent = post.caption;
            card.appendChild(cap);
        }
        // a note that only repeats the caption (the blog drafts) is not shown twice
        if (set === 'auto' && post.note && !(post.caption && post.note.startsWith(post.caption.slice(0, 12)))) {
            const note = document.createElement('p');
            note.className = 'posts-note';
            note.textContent = post.note;
            card.appendChild(note);
        }

        // Collapsed drafts show just their bar (posted ones start collapsed).
        if (set === 'main' && !cardOpen(post)) {
            card.classList.add('posts-card-collapsed');
            if (post.posted) card.classList.add('posts-card-posted');
            return card;
        }

        if (isSet(post)) card.append(...briefRows(post));

        const strip = document.createElement('div');
        strip.className = 'posts-strip';
        post.photos.forEach((ref, idx) => strip.appendChild(renderThumb(root, post, ref, idx, set)));
        if (!post.photos.length) {
            const hint = document.createElement('p');
            hint.className = 'posts-empty';
            hint.textContent = isReel(post)
                ? 'Empty reel. Add clips from any gallery\'s Videos section (this reel is the current draft, so "+ Post" ' +
                  'on a clip adds it here), then Open in Resolve.'
                : 'Empty. Add photos from anywhere on the site, or drag one here from another post.';
            strip.appendChild(hint);
        }
        card.appendChild(strip);
        if (set === 'main' && !isReel(post)) {
            const whole = sideStripRow(root, post);
            if (whole) card.appendChild(whole);
            const names = placeNamesRow(root, post);
            if (names) card.appendChild(names);
        }

        // Caption + song for the post; ./post.py pull writes both into the
        // post folder as caption.txt. Saved on blur, empty clears the field.
        // The song input fuzzy-matches against every other draft's song and
        // warns when it looks already used; a cross-platform twin (a post
        // with the same name, i.e. a Copy → IG/XHS of this one) is expected
        // to share the song and is not flagged.
        if (set === 'main') {
            const meta = document.createElement('div');
            meta.className = 'posts-meta';

            const songWrap = document.createElement('div');
            songWrap.className = 'posts-song-wrap';
            const song = document.createElement('input');
            song.type = 'text';
            song.className = 'posts-song';
            song.placeholder = 'Song';
            song.value = post.song || '';
            const drop = document.createElement('div');
            drop.className = 'posts-song-suggest';
            const warn = document.createElement('p');
            warn.className = 'posts-song-warn';

            const matchesFor = (v, allowPrefix) => (v.trim().length < 3 ? [] :
                doc.posts
                    .filter(p => p.id !== post.id && p.song &&
                        p.name.trim().toLowerCase() !== post.name.trim().toLowerCase())
                    .map(p => ({ song: p.song, name: p.name,
                                 score: songSimilarity(v, p.song, allowPrefix) }))
                    .filter(m => m.score >= 0.6)
                    .sort((x, y) => y.score - x.score)
                    .slice(0, 3));

            function refreshWarn() {
                const top = matchesFor(song.value, false)[0];
                warn.textContent = !top ? ''
                    : normSong(top.song) === normSong(song.value)
                        ? `⚠ Already used in "${top.name}"`
                        : `⚠ Looks already used in "${top.name}": ${top.song}`;
                warn.style.display = top ? 'block' : 'none';
            }
            function refreshDrop() {
                drop.innerHTML = '';
                const matches = matchesFor(song.value, true);
                matches.forEach(m => {
                    const row = document.createElement('button');
                    row.type = 'button';
                    row.className = 'posts-song-suggest-row';
                    const s = document.createElement('span');
                    s.className = 'posts-song-suggest-song';
                    s.textContent = m.song;
                    const n = document.createElement('span');
                    n.className = 'posts-song-suggest-used';
                    n.textContent = `already used in ${m.name}`;
                    row.append(s, n);
                    // mousedown (not click) so it wins over the input's blur
                    row.addEventListener('mousedown', e => {
                        e.preventDefault();
                        song.value = m.song;
                        drop.style.display = 'none';
                        song.dispatchEvent(new Event('change'));
                    });
                    drop.appendChild(row);
                });
                drop.style.display = matches.length ? 'block' : 'none';
            }
            song.addEventListener('input', () => { refreshDrop(); warn.style.display = 'none'; });
            song.addEventListener('focus', refreshDrop);
            song.addEventListener('blur', () => { drop.style.display = 'none'; refreshWarn(); });
            song.addEventListener('change', () => {
                const v = song.value.trim();
                song.value = v;
                M(posts => {
                    const p = posts.find(x => x.id === post.id);
                    if (!p) return;
                    if (v) p.song = v; else delete p.song;
                });
                refreshWarn();
            });
            songWrap.append(song, drop);
            if (!isSet(post)) meta.append(songWrap, warn);
            refreshWarn();   // flag a duplicate song as soon as the card renders

            const caption = document.createElement('textarea');
            caption.className = 'posts-caption';
            caption.placeholder = isSet(post) ? 'Notes' : 'Caption';
            caption.value = post.caption || '';
            caption.addEventListener('input', () => fitCaption(caption));
            caption.addEventListener('change', () => {
                const v = caption.value.trim();
                caption.value = v;
                M(posts => {
                    const p = posts.find(x => x.id === post.id);
                    if (!p) return;
                    if (v) p.caption = v; else delete p.caption;
                });
            });
            meta.appendChild(caption);
            captionResize.observe(caption);   // first fit once it is laid out

            // Xiaohongshu drafts also go to Instagram @ryanmcl0 (./post.py ig):
            // hashtag suggestions for it, and its trial-reel setting.
            if (platformOf(post) === 'xhs') {
                const row = document.createElement('div');
                row.className = 'posts-meta-row';
                autoFillTags(post, caption, M);
                caption.addEventListener('change', () => autoFillTags(post, caption, M));
                if (!post.posted) {
                    const tagBtn = document.createElement('button');
                    tagBtn.type = 'button';
                    tagBtn.className = 'posts-delete posts-tags-btn';
                    tagBtn.textContent = '# Hashtags';
                    tagBtn.title = 'Append suggested hashtags to the caption (#sonyalpha always, then the ' +
                        "photos' country and region, then theme tags; up to 5 in all, none already there)";
                    tagBtn.addEventListener('click', async () => {
                        tagBtn.disabled = true;
                        try {
                            const n = await appendTags(post, caption, M);
                            tagBtn.textContent = n ? `+${n} hashtag${n === 1 ? '' : 's'}` : 'Already 5 tags';
                        } catch (e) {
                            tagBtn.textContent = 'Hashtags failed';
                        }
                        setTimeout(() => { tagBtn.textContent = '# Hashtags'; tagBtn.disabled = false; }, 1800);
                    });
                    row.append(tagBtn);
                }
                // Localhost only (it runs ./post.py ig on this Mac): dry run, then post on a yes.
                if (SYNC_URL && !post.posted) {
                    const igBtn = document.createElement('button');
                    igBtn.type = 'button';
                    igBtn.className = 'posts-delete posts-tags-btn posts-ig-btn';
                    igBtn.textContent = 'Post to IG';
                    igBtn.title = 'Dry run of ./post.py ig for this draft, then post it to @ryanmcl0 once you confirm';
                    igBtn.addEventListener('click', () => igDialog(post));
                    row.append(igBtn);
                }

                const trialWrap = document.createElement('label');
                trialWrap.className = 'posts-trial';
                trialWrap.title = 'Instagram trial reel: shown to non-followers first. Only for a draft that ' +
                    'goes out as one video (./post.py ig refuses it on a carousel or a photo).';
                const trial = document.createElement('select');
                [['', 'off'], ['auto', 'share if it performs well'], ['manual', "I'll share it"]]
                    .forEach(([v, label]) => trial.add(new Option(label, v)));
                trial.value = post.trial || '';
                trial.addEventListener('change', () => {
                    const v = trial.value;
                    M(posts => {
                        const p = posts.find(x => x.id === post.id);
                        if (!p) return;
                        if (v) p.trial = v; else delete p.trial;
                    });
                });
                trialWrap.append('Trial reel: ', trial);
                // Only a draft that goes out as one video can be a trial reel: no carousel photos and a single
                // Phone video (tools/instagram_post.py post_items). Kept while set, so it can be switched off.
                const oneVideo = !(post.photos || []).length && (post.phone || []).length === 1 && !!post.phone[0].file;
                if (oneVideo || post.trial) row.append(trialWrap);
                meta.appendChild(row);
            }
            card.appendChild(meta);
        }

        // Collapsible behind-the-scenes bucket from the local phone library
        // (uncapped, pulled into a Phone/ subfolder by ./post.py pull).
        if (post.phone && post.phone.length) {
            const det = document.createElement('details');
            det.style.cssText = 'margin-top:8px';
            det.open = phoneOpen.has(post.id);
            det.addEventListener('toggle', () => {
                if (det.open) phoneOpen.add(post.id);
                else phoneOpen.delete(post.id);
            });
            const sum = document.createElement('summary');
            sum.textContent = `Phone (${post.phone.length})`;
            sum.style.cssText = 'cursor:pointer;opacity:.75;font-size:13px';
            const pstrip = document.createElement('div');
            pstrip.className = 'posts-strip';
            // web/phone/ never deploys, so away from the local site every
            // thumbnail here would 404 into a broken-image icon: keep the
            // count in the summary but swap the strip for a note.
            const phoneLocal = !!(window.Gallery && Gallery.isLocal);
            const photoRefs = post.phone.filter(r => r.id);
            (phoneLocal ? post.phone : []).forEach((ref, idx) => {
                const cell = document.createElement('div');
                cell.className = 'posts-phone-cell';
                cell.style.cssText = 'position:relative;flex:0 0 auto';
                wireSectionDrag(root, post, ref, idx, 'phone', cell, set);
                if (ref.id) {
                    const img = document.createElement('img');
                    img.src = window.Gallery ? Gallery.photoUrl(ref, 'thumbnails') : '';
                    img.loading = 'lazy';
                    img.style.cssText = 'height:96px;border-radius:5px;display:block;cursor:pointer';
                    img.addEventListener('error', () => thumbFailed(img, ref));
                    img.addEventListener('click', () => {
                        if (window.Gallery) Gallery.openLightbox(photoRefs, photoRefs.indexOf(ref),
                            { defaultPostId: post.id, manage: { root, set: set || 'main' } });
                    });
                    cell.appendChild(img);
                } else {
                    const vid = document.createElement('a');
                    vid.href = `/phone/trips/${ref.trip}/videos/` +
                        ref.file.split('/').map(encodeURIComponent).join('/');
                    vid.target = '_blank';
                    // in-page player; plain href still works for cmd/middle-click new-tab
                    vid.addEventListener('click', ev => {
                        if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                        ev.preventDefault();
                        if (window.Gallery) Gallery.openVideo(vid.href, ref.file.split('/').pop());
                    });
                    vid.style.cssText = 'height:96px;width:128px;border-radius:5px;background:#26262c;' +
                        'color:#ddd;display:flex;flex-direction:column;align-items:center;' +
                        'justify-content:center;gap:3px;text-decoration:none';
                    const play = document.createElement('span');
                    play.textContent = '▶';
                    play.style.cssText = 'font-size:22px';
                    const lbl = document.createElement('span');
                    lbl.textContent = ref.file.split('/').pop().slice(0, 16);
                    lbl.style.cssText = 'font-size:9px;opacity:.7';
                    vid.append(play, lbl);
                    cell.appendChild(vid);
                }
                const rm = document.createElement('button');
                rm.type = 'button';
                rm.textContent = '✕';
                rm.title = 'Remove from Phone section';
                rm.style.cssText = 'position:absolute;top:3px;right:3px;background:rgba(0,0,0,.65);' +
                    'color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;padding:1px 5px';
                rm.addEventListener('click', () => removeFromPost(root, post.id, ref, set));
                cell.appendChild(rm);
                const goto = galleryButton(ref, post.id);
                if (goto) {
                    goto.style.cssText = 'position:absolute;bottom:3px;right:3px;background:rgba(0,0,0,.65);' +
                        'color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;padding:1px 4px';
                    cell.appendChild(goto);
                }
                if (ref.id) {
                    const blurBtn = document.createElement('button');
                    blurBtn.type = 'button';
                    blurBtn.textContent = '🙂';
                    blurBtn.title = ref.blur ? 'Face blur on: pull copies a censored JPEG'
                                             : 'Blur faces when pulled';
                    blurBtn.style.cssText = 'position:absolute;bottom:3px;left:3px;border:none;' +
                        'border-radius:4px;cursor:pointer;font-size:11px;padding:1px 4px;' +
                        `background:${ref.blur ? '#1d4ed8' : 'rgba(0,0,0,.65)'}`;
                    blurBtn.addEventListener('click', () => toggleBlur(root, post.id, ref, set));
                    cell.appendChild(blurBtn);
                }
                // Same soft "take it out" as the carousel's ⇩: park the phone
                // photo on the waitlist instead of dropping it (photos only —
                // the waitlist renders thumbnails, which videos don't have).
                // Promote a phone photo into the main carousel, where it is
                // pulled and posted like the camera photos (end of the order).
                if (set === 'main' && ref.id) {
                    const up = document.createElement('button');
                    up.type = 'button';
                    up.textContent = '⇧';
                    up.title = 'Move into the post (the carousel that gets posted)';
                    up.style.cssText = 'position:absolute;top:3px;right:57px;background:rgba(0,0,0,.65);' +
                        'color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;padding:1px 5px';
                    up.addEventListener('click', () => moveSection(root, post.id, ref, 'phone', 'photos'));
                    cell.appendChild(up);
                }
                if (set === 'main' && ref.id) {
                    const demote = document.createElement('button');
                    demote.type = 'button';
                    demote.textContent = '⇩';
                    demote.title = 'Demote to the waitlist (keeps it on this post, out of the Phone section)';
                    demote.style.cssText = 'position:absolute;top:3px;right:30px;background:rgba(0,0,0,.65);' +
                        'color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;padding:1px 5px';
                    demote.addEventListener('click', () => demoteToWaitlist(root, post.id, ref, set));
                    cell.appendChild(demote);
                }
                pstrip.appendChild(cell);
            });
            if (!phoneLocal) {
                const note = document.createElement('p');
                note.textContent = '📱 Phone photos are stored on the local machine only. ' +
                    'Open the local site to view and manage them.';
                note.style.cssText = 'opacity:.65;font-size:12.5px;margin:6px 0 2px';
                pstrip.appendChild(note);
            }
            det.append(sum, pstrip);
            card.appendChild(det);
        }

        // Waitlist: demoted photos, still attached to the post but out of the
        // carousel (and out of the cap). Promote to put one back.
        if (set === 'main' && waitOf(post).length) {
            const det = document.createElement('details');
            det.className = 'posts-waitlist';
            det.open = true;
            const sum = document.createElement('summary');
            sum.textContent = `Waitlist (${waitOf(post).length})`;
            sum.title = 'Demoted photos: kept on this post but not in the carousel, and not counted against the cap';
            const wstrip = document.createElement('div');
            wstrip.className = 'posts-strip posts-waitlist-strip';
            waitOf(post).forEach((ref, idx) => wstrip.appendChild(renderWaitCell(root, post, ref, idx)));
            det.append(sum, wstrip);
            card.appendChild(det);
        }

        // Previously-removed photos, offered back (see rememberRemoval).
        if (set === 'main' && post.history && post.history.length) {
            const det = document.createElement('details');
            det.className = 'posts-history';
            const sum = document.createElement('summary');
            sum.textContent = `History (${post.history.length})`;
            sum.title = 'Photos previously removed from this post: add them back or forget them';
            const hstrip = document.createElement('div');
            hstrip.className = 'posts-strip posts-history-strip';
            post.history.forEach(entry => hstrip.appendChild(renderHistoryCell(root, post, entry)));
            det.append(sum, hstrip);
            card.appendChild(det);
        }
        return card;
    }

    /** One waitlist entry: thumb + promote ("⇧", back into the carousel at the
     *  end) and remove ("✕", confirm + History like the main strip). Keeps the
     *  blur/map marks visible so a demoted photo does not silently lose them. */
    function renderWaitCell(root, post, ref, idx) {
        const cell = document.createElement('div');
        cell.className = 'posts-wait-cell';
        wireSectionDrag(root, post, ref, idx, 'waitlist', cell, 'main');
        const isPhone = !!(ref.trip && ref.trip.startsWith('phone-'));
        if (isPhone && !(window.Gallery && Gallery.isLocal)) {
            // Phone thumbnails only exist on the local site; a 📱 tile beats
            // the generic 🔒 the error fallback would show.
            const ph = document.createElement('div');
            ph.textContent = '📱';
            ph.title = 'Waitlisted phone photo. Only viewable on the local site.';
            ph.style.cssText = 'width:100%;height:100%;border-radius:5px;background:#26262c;' +
                'border:1px dashed #55555f;display:flex;align-items:center;' +
                'justify-content:center;font-size:26px';
            cell.appendChild(ph);
        } else {
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = '';
            img.title = 'On the waitlist';
            img.src = window.Gallery ? Gallery.photoUrl(ref, 'thumbnails') : '';
            img.addEventListener('error', () => thumbFailed(img, ref));
            img.addEventListener('click', () => {
                if (window.Gallery) Gallery.openLightbox(waitOf(post), waitOf(post).indexOf(ref),
                    { defaultPostId: post.id });
            });
            cell.appendChild(img);
        }

        if (ref.blur || ref.map || ref.loc || ref.route) {
            const mark = document.createElement('span');
            mark.className = 'posts-wait-marks';
            mark.textContent = (ref.blur ? '🙂🚫' : '') + (ref.map ? ' 🗺' : '') + (ref.loc ? ' 📍' : '') +
                (ref.route ? ' 🛣' : '');
            mark.title = [ref.blur ? 'Faces blurred on pull' : null,
                          ref.map ? `Map card: ${MAP_LABELS[ref.map]}` : null,
                          ref.loc ? `Place name: ${LOC_LABELS[ref.loc]}` : null,
                          ref.route ? 'Trip route card' : null]
                         .filter(Boolean).join('\n');
            cell.appendChild(mark);
        }

        const actions = document.createElement('div');
        actions.className = 'posts-wait-actions';
        const up = document.createElement('button');
        up.type = 'button';
        up.textContent = '⇧';
        up.title = isPhone ? 'Promote back into the Phone section' : 'Promote back into the post';
        up.addEventListener('click', () => {
            const result = {};
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                const wi = waitOf(p).findIndex(ph => keyOf(ph) === keyOf(ref));
                if (wi === -1) return;
                // Phone refs return to the Phone bucket, which only counts
                // against the cap on XHS; carousel refs need a free slot.
                if (isPhone ? (platformOf(p) === 'xhs' && countOf(p) >= capOf(p))
                            : countOf(p) >= capOf(p)) { result.full = true; return; }
                const back = p.waitlist.splice(wi, 1)[0];
                if (!p.waitlist.length) delete p.waitlist;
                if (isPhone) {
                    if (!p.phone) p.phone = [];
                    p.phone.push(back);
                } else {
                    p.photos.push(back);
                }
                result.ok = true;
            }).then(okSave => {
                renderManager(root);
                if (result.full) toast(`"${post.name}" is full (${countOf(post)}/${capOf(post)})`);
                else if (okSave && result.ok) {
                    toast(isPhone ? `Promoted into "${post.name}" (Phone)` : `Promoted into "${post.name}"`);
                }
            });
        });
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.textContent = '✕';
        rm.title = 'Remove from the waitlist';
        rm.addEventListener('click', () => {
            if (!confirm(`Remove this photo from the waitlist of "${post.name}"? `
                + `It stays in the card's History.`)) return;
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                const wi = waitOf(p).findIndex(ph => keyOf(ph) === keyOf(ref));
                if (wi === -1) return;
                const gone = p.waitlist.splice(wi, 1)[0];
                if (!p.waitlist.length) delete p.waitlist;
                rememberRemoval(p, { ...gone, waitlist: true }, isPhone);
            }).then(okSave => {
                renderManager(root);
                if (!okSave) return;
                toast(`Removed from the waitlist of "${post.name}"`, { label: 'Undo', fn: () => {
                    mutate(posts => {
                        const p = posts.find(x => x.id === post.id);
                        if (!p || waitOf(p).some(ph => keyOf(ph) === keyOf(ref))) return;
                        if (waitOf(p).length >= WAITLIST_MAX) return;
                        if (!p.waitlist) p.waitlist = [];
                        p.waitlist.push({ ...ref });
                        unhistory(p, keyOf(ref));
                    }).then(() => renderManager(root));
                } });
            });
        });
        const goto = galleryButton(ref, post.id);
        actions.append(up, ...(goto ? [goto] : []), rm);
        cell.appendChild(actions);
        return cell;
    }

    /** One History entry: greyed thumb + "add back" / "forget". Restoring
     *  keeps the ref's marks (ar/blur/map) and returns phone items to the
     *  Phone bucket; caps are respected with a toast instead of a save. */
    function renderHistoryCell(root, post, entry) {
        const isPhone = !!entry.phone || (entry.trip && entry.trip.startsWith('phone-'));
        const wasWait = !!entry.waitlist;
        const cell = document.createElement('div');
        cell.className = 'posts-history-cell';
        const when = (entry.removed ? `Removed ${new Date(entry.removed).toLocaleDateString()}` : 'Removed')
            + (wasWait ? ' (from the waitlist)' : '');
        if (entry.file) {   // phone video: no thumbnail to show
            const vid = document.createElement('span');
            vid.className = 'posts-history-video';
            vid.textContent = '▶ ' + entry.file.split('/').pop().slice(0, 14);
            vid.title = when;
            cell.appendChild(vid);
        } else {
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = '';
            img.title = when;
            img.src = window.Gallery ? Gallery.photoUrl(entry, 'thumbnails') : '';
            img.addEventListener('error', () => thumbFailed(img, entry));
            cell.appendChild(img);
        }
        const actions = document.createElement('div');
        actions.className = 'posts-history-actions';
        const back = document.createElement('button');
        back.type = 'button';
        back.textContent = '+';
        back.title = isPhone ? 'Add back to the Phone section'
            : wasWait ? 'Add back to the waitlist' : 'Add back to the post';
        back.addEventListener('click', () => {
            const result = {};
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                const { removed, phone, waitlist, ...ref } = entry;
                const k = keyOf(ref);
                if (isPhone) {
                    if (!(p.phone || []).some(r => keyOf(r) === k)) {
                        if (platformOf(p) === 'xhs' && countOf(p) >= capOf(p)) { result.full = true; return; }
                        if (!p.phone) p.phone = [];
                        p.phone.push(ref);
                    }
                } else if (wasWait) {
                    // it left from the waitlist, so it goes back there
                    if (!waitOf(p).some(r => keyOf(r) === k)) {
                        if (waitOf(p).length >= WAITLIST_MAX) { result.waitFull = true; return; }
                        if (!p.waitlist) p.waitlist = [];
                        p.waitlist.push(ref);
                    }
                } else if (!p.photos.some(r => keyOf(r) === k)) {
                    if (countOf(p) >= capOf(p)) { result.full = true; return; }
                    p.photos.push(ref);
                }
                unhistory(p, k);
                result.ok = true;
            }).then(okSave => {
                renderManager(root);
                if (result.full) toast(`"${post.name}" is full (${countOf(post)}/${capOf(post)})`);
                else if (result.waitFull) toast(`Waitlist is full (${WAITLIST_MAX})`);
                else if (okSave && result.ok) {
                    toast(wasWait ? `Added back to the waitlist of "${post.name}"`
                                  : `Added back to "${post.name}"`);
                }
            });
        });
        const forget = document.createElement('button');
        forget.type = 'button';
        forget.textContent = '✕';
        forget.title = 'Forget (drop from History)';
        forget.addEventListener('click', () => {
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (p) unhistory(p, keyOf(entry));
            }).then(() => renderManager(root));
        });
        const goto = galleryButton(entry, post.id);
        actions.append(back, ...(goto ? [goto] : []), forget);
        cell.appendChild(actions);
        return cell;
    }

    // ---------- Photo actions ----------
    // Shared by a carousel thumbnail's buttons and the full-screen viewer opened
    // from it. Each finds the freshest copy of the post (by id) and the photo (by
    // key), saves, re-renders the manager behind, and resolves when done.

    const docOf = set => (set === 'auto' ? autoDoc : doc);

    /** Where a photo stands in a post right now: in the carousel (with its
     *  blur/map marks), in the Phone section, on the waitlist, or no longer on
     *  the post. */
    function photoState(postId, ref, set) {
        const d = docOf(set);
        const p = d && d.posts.find(x => x.id === postId);
        if (!p) return { where: 'gone' };
        const ph = p.photos.find(x => keyOf(x) === keyOf(ref));
        if (ph) return { where: 'carousel', ph, post: p };
        const phone = (p.phone || []).find(x => keyOf(x) === keyOf(ref));
        if (phone) return { where: 'phone', ph: phone, post: p };
        if (waitOf(p).some(x => keyOf(x) === keyOf(ref))) return { where: 'waitlist', post: p };
        return { where: 'gone', post: p };
    }

    function editPhoto(root, postId, ref, set, fn) {
        return mutateSet(set || 'main', posts => {
            const p = posts.find(x => x.id === postId);
            const ph = p && (p.photos.find(x => keyOf(x) === keyOf(ref))
                || (p.phone || []).find(x => keyOf(x) === keyOf(ref)));
            if (ph) fn(ph);
        }).then(() => renderManager(root));
    }

    // Face-blur mark: ./post.py pull copies a face-pixelated version instead
    // (carousel and Phone photos alike).
    const toggleBlur = (root, postId, ref, set) =>
        editPhoto(root, postId, ref, set, ph => { if (ph.blur) delete ph.blur; else ph.blur = true; });

    // Map-card mark: ./post.py pull renders a location card at the post's shape.
    // Each press moves to the next style, then off.
    const cycleMap = (root, postId, ref, set) =>
        editPhoto(root, postId, ref, set, ph => {
            const next = MAP_STYLES[(MAP_STYLES.indexOf(ph.map || null) + 1) % MAP_STYLES.length];
            if (next) ph.map = next; else delete ph.map;
        });

    // Trip route mark: ./post.py pull renders ONE card per trip with a marked photo,
    // the trip's whole GPS route at the post's shape (or says the trip has no GPX).
    const toggleRoute = (root, postId, ref, set) =>
        editPhoto(root, postId, ref, set, ph => { if (ph.route) delete ph.route; else ph.route = true; });

    // ---------- ✂ Framing ----------
    // A carousel shows every slide at the first photo's shape (as framed, clamped to the
    // 4:5 .. 1.91:1 Instagram takes), the same rule as post_ratio in post.py.
    // ✂ lets the owner choose which part of a photo fills that shape; it is
    // saved on the photo as crop: [x0, y0, x1, y1] (fractions of the photo) and
    // ./post.py pull cuts exactly that. Unframed: landscape photos are centred,
    // portrait photos are pulled whole.
    function postShapeOf(post) {
        const first = ((post && post.photos) || []).find(ph => typeof ph.ar === 'number');
        return Math.min(1.91, Math.max(0.8, first ? framedAr(first) : 1.5));
    }
    const needsFrame = (post, ref) => !!ref && !!ref.id && typeof ref.ar === 'number' &&
        Math.abs(ref.ar - postShapeOf(post)) / postShapeOf(post) > 0.01;
    // ---------- ▮ Preserve aspect ratio (the side strip) ----------
    // Ticked on a draft (post.whole), every portrait photo taller than the post's shape and not framed with ✂
    // is posted whole: ./post.py pull puts it against one edge of a canvas at the post's shape and fills the
    // spare strip black, with the flag and the place on it (tools/side_strip.py). The strip changes sides from
    // one such slide to the next. Same rule as side_strip.wanted: a strip under a tenth of the width (a 3:4
    // phone photo on 4:5) has no room for the text, so that photo is left as it is.
    const STRIP_MIN = 0.10;
    const stripFits = (post, ref) => !!ref && !!ref.id && typeof ref.ar === 'number' && !ref.crop &&
        1 - ref.ar / postShapeOf(post) >= STRIP_MIN;
    const stripApplies = (post, ref) => !!(post && post.whole) && stripFits(post, ref);
    // The automatic text at the draft's level, from the place name and the line under it ([name, region]).
    // Same as side_strip.level_text: region (the default, no stripLevel saved) = "Guizhou" / "China",
    // place = "Guiyang" / "Guizhou, China", country = "China".
    const STRIP_LEVELS = [['region', 'province: Guizhou / China'], ['place', 'city: Guiyang / Guizhou, China'],
        ['country', 'country only: China']];
    function stripAuto(name, region, level) {
        name = (name || '').trim();
        region = (region || '').trim();
        const parts = region.split(',').map(x => x.trim()).filter(Boolean);
        if (level === 'country') return [parts.length ? parts[parts.length - 1] : name, ''];
        if (level === 'region' && parts.length >= 2) return [parts[0], parts.slice(1).join(', ')];
        return [name, region];
    }

    const shapeName = r => ({ '0.80': '4:5', '1.00': '1:1', '0.75': '3:4', '1.50': '3:2', '1.33': '4:3',
        '1.78': '16:9', '1.91': '1.91:1' })[r.toFixed(2)] || `${r.toFixed(2)}:1`;

    function openCropper(root, post, ref, set) {
        if (!post || !ref || !ref.id || !window.Gallery) return;
        const shape = postShapeOf(post);
        const ov = document.createElement('div');
        ov.className = 'posts-crop';
        ov.innerHTML = '<div class="posts-crop-head"></div>' +
            '<div class="posts-crop-stage"><img alt="" draggable="false">' +
            '<div class="posts-crop-frame"><i class="t1"></i><i class="t2"></i><i class="t3"></i><i class="t4"></i>' +
            '<b data-c="nw"></b><b data-c="ne"></b><b data-c="sw"></b><b data-c="se"></b></div></div>' +
            '<div class="posts-crop-bar"></div>';
        const head = ov.querySelector('.posts-crop-head');
        const stage = ov.querySelector('.posts-crop-stage');
        const img = ov.querySelector('img');
        const frameEl = ov.querySelector('.posts-crop-frame');
        const bar = ov.querySelector('.posts-crop-bar');
        head.textContent = `Frame this photo for the post (${shapeName(shape)}): drag to move, corners to resize. ` +
            'Pull cuts exactly this.';
        const btn = (text, cls, fn) => {
            const b = document.createElement('button');
            b.type = 'button'; b.textContent = text;
            if (cls) b.className = cls;
            b.addEventListener('click', fn);
            bar.appendChild(b);
            return b;
        };
        // f: the frame as fractions of the photo; its pixel shape is always `shape`.
        let W = 1, H = 1, f = null;
        const maxFrame = () => {
            const w = Math.min(W, H * shape), h = w / shape;
            return { w: w / W, h: h / H };
        };
        const clampPos = () => {
            f.x = Math.min(Math.max(0, f.x), 1 - f.w);
            f.y = Math.min(Math.max(0, f.y), 1 - f.h);
        };
        const centred = () => {
            const m = maxFrame();
            f = { x: (1 - m.w) / 2, y: (1 - m.h) / 2, w: m.w, h: m.h };
        };
        const fromSaved = c => {
            // Same rule as crop_box in tools/location_pin.py: keep the saved
            // frame's centre and area, at the post's current shape.
            const area = (c[2] - c[0]) * W * (c[3] - c[1]) * H;
            let w = Math.sqrt(area * shape), h = w / shape;
            if (w > W) { w = W; h = W / shape; }
            if (h > H) { h = H; w = H * shape; }
            f = { w: w / W, h: h / H, x: (c[0] + c[2]) / 2 - w / W / 2, y: (c[1] + c[3]) / 2 - h / H / 2 };
            clampPos();
        };
        const paint = () => {
            frameEl.style.left = `${f.x * 100}%`; frameEl.style.top = `${f.y * 100}%`;
            frameEl.style.width = `${f.w * 100}%`; frameEl.style.height = `${f.h * 100}%`;
        };
        // The stage is the photo's own shape, as big as the window allows, so the
        // frame's percentages are percentages of the photo.
        const fit = () => {
            const k = Math.min((window.innerWidth - 32) / W, (window.innerHeight - 150) / H);
            stage.style.width = `${Math.floor(W * k)}px`;
            stage.style.height = `${Math.floor(H * k)}px`;
        };
        const close = () => {
            ov.remove();
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', fit);
        };
        const save = () => {
            const r = v => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
            const crop = [r(f.x), r(f.y), r(f.x + f.w), r(f.y + f.h)];
            close();
            editPhoto(root, post.id, ref, set, ph => { ph.crop = crop; });
        };
        btn('Centre', '', () => { centred(); paint(); });
        btn('Cancel', '', close);
        if (ref.crop) btn(ref.ar < 1 ? 'Clear (post it whole)' : 'Clear (centre it)', '',
            () => { close(); editPhoto(root, post.id, ref, set, ph => { delete ph.crop; }); });
        btn('Save framing', 'is-on', save);

        // Drag the frame to move it; drag a corner to resize it about the
        // opposite corner, keeping the post's shape.
        let drag = null;
        frameEl.addEventListener('pointerdown', e => {
            e.preventDefault(); e.stopPropagation();
            frameEl.setPointerCapture(e.pointerId);
            const rect = img.getBoundingClientRect();
            drag = { c: e.target.dataset.c || null, x0: e.clientX, y0: e.clientY, f0: { ...f },
                     rw: rect.width, rh: rect.height, left: rect.left, top: rect.top };
        });
        frameEl.addEventListener('pointermove', e => {
            if (!drag) return;
            const { c, f0 } = drag;
            if (!c) {
                f.x = f0.x + (e.clientX - drag.x0) / drag.rw;
                f.y = f0.y + (e.clientY - drag.y0) / drag.rh;
                clampPos();
            } else {
                // the fixed corner, in fractions
                const ax = c.includes('w') ? f0.x + f0.w : f0.x;
                const ay = c.includes('n') ? f0.y + f0.h : f0.y;
                const px = (e.clientX - drag.left) / drag.rw, py = (e.clientY - drag.top) / drag.rh;
                // width the pointer asks for: both axes count, so a sideways or an
                // up/down drag alone resizes it too
                let w = (Math.abs(px - ax) + Math.abs(py - ay) * H * shape / W) / 2;
                const room = Math.min(c.includes('w') ? ax : 1 - ax,
                                      (c.includes('n') ? ay : 1 - ay) * H * shape / W);
                const m = maxFrame();
                w = Math.max(m.w * 0.2, Math.min(w, room, m.w));
                const h = w * W / shape / H;
                f = { w, h, x: c.includes('w') ? ax - w : ax, y: c.includes('n') ? ay - h : ay };
                clampPos();
            }
            paint();
        });
        const end = () => { drag = null; };
        frameEl.addEventListener('pointerup', end);
        frameEl.addEventListener('pointercancel', end);
        // Keys win over the page (and an open lightbox) while the framer is up.
        function onKey(e) {
            e.stopPropagation();
            if (e.key === 'Escape') { e.preventDefault(); close(); }
            else if (e.key === 'Enter') { e.preventDefault(); save(); }
            else if (e.key.startsWith('Arrow')) {
                e.preventDefault();
                const step = e.shiftKey ? 0.05 : 0.01;
                if (e.key === 'ArrowLeft') f.x -= step;
                if (e.key === 'ArrowRight') f.x += step;
                if (e.key === 'ArrowUp') f.y -= step;
                if (e.key === 'ArrowDown') f.y += step;
                clampPos(); paint();
            }
        }
        document.addEventListener('keydown', onKey, true);
        ov.addEventListener('click', e => { if (e.target === ov) close(); });

        img.addEventListener('load', () => {
            W = img.naturalWidth || 1; H = img.naturalHeight || 1;
            fit();
            window.addEventListener('resize', fit);
            const c = Array.isArray(ref.crop) && ref.crop.length === 4 ? ref.crop : null;
            if (c) fromSaved(c); else centred();
            paint();
            frameEl.style.display = '';
        });
        frameEl.style.display = 'none';
        img.src = Gallery.photoUrl(ref, 'display');
        document.body.appendChild(ov);
    }

    // From the lightbox: close it, then frame the photo that was showing.
    const frameFromViewer = (root, postId, ref, set) => {
        const st = photoState(postId, ref, set);
        if (st.where !== 'carousel') return;
        openCropper(root, st.post, st.ph, set);
    };

    // The place names pull will bake in, one field per 📍 photo, under the strip.
    // Empty field = the automatic name (worked out by the local sync, ./post.py
    // mirror, from the same rosters and place lists pull uses); anything typed is
    // saved on the photo as locText ("Name" or "Name / Region", "off" = none).
    const autoNames = {};          // "trip/id" -> [name, region] | 'pending' | 'missing'
    let autoNamesError = '';       // why the sync could not work names out (it says, e.g. a missing package)
    const autoKey = ref => `${ref.trip}/${ref.id}`;
    const autoText = v => Array.isArray(v) && v[0] ? v[0] + (v[1] ? ' / ' + v[1] : '') : '';
    function fetchAutoNames(refs, onDone) {
        const want = refs.map(autoKey).filter(k => !(k in autoNames));
        if (!want.length || !SYNC_URL) return;
        want.forEach(k => { autoNames[k] = 'pending'; });
        fetch(SYNC_URL + '/labels?' + want.map(k => 'r=' + encodeURIComponent(k)).join('&'), { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : {}))
            .catch(() => ({}))
            .then(got => {
                autoNamesError = got._error || '';
                want.forEach(k => { autoNames[k] = got[k] || 'missing'; });
                onDone();
            });
    }
    const placesOpen = new Set();  // post ids whose place-name list is expanded
    function placeNamesRow(root, post) {
        // A photo posted whole with the side strip carries its place there instead (sideStripRow).
        const pinned = post.photos.map((ref, idx) => [ref, idx])
            .filter(([ref]) => ref.loc && !isPhoneRef(ref) && !stripApplies(post, ref));
        if (!pinned.length) return null;
        // Collapsed by default; open state survives the card re-rendering on edits.
        const box = document.createElement('details');
        box.className = 'posts-places';
        box.open = placesOpen.has(post.id);
        box.addEventListener('toggle', () => {
            if (box.open) placesOpen.add(post.id); else placesOpen.delete(post.id);
        });
        const head = document.createElement('summary');
        head.className = 'posts-places-head';
        head.textContent = `📍 Place names on pull (${pinned.length})`;
        head.title = 'The name and the line under it, as they go on the photo. Edit either one; ' +
            'type "off" as the name for no label. Saved when you leave the field.';
        box.appendChild(head);
        // locText is "Name" (automatic line under it) or "Name / Line" ("Name /" = no line).
        const typedOf = ref => {
            const t = ref.locText || '';
            const i = t.indexOf('/');
            return i === -1 ? [t.trim(), null] : [t.slice(0, i).trim(), t.slice(i + 1).trim()];
        };
        const fields = [];
        pinned.forEach(([ref, idx]) => {
            const row = document.createElement('div');
            row.className = 'posts-places-row';
            const num = document.createElement('span');
            num.className = 'posts-places-num';
            num.textContent = idx + 1;
            const stack = document.createElement('div');
            stack.className = 'posts-places-stack';
            const mk = (cls, label) => {
                const i = document.createElement('input');
                i.type = 'text';
                i.className = 'posts-song ' + cls;
                i.maxLength = 60;
                i.setAttribute('aria-label', `Photo ${idx + 1}: ${label}`);
                i.addEventListener('input', () => { i.dataset.edited = '1'; });
                return i;
            };
            const nameIn = mk('posts-places-name', 'place name');
            const lineIn = mk('posts-places-line', 'line under the name');
            const save = () => {
                const a = autoNames[autoKey(ref)];
                const [an, ar] = Array.isArray(a) ? [a[0] || '', a[1] || ''] : ['', ''];
                const n = nameIn.value.trim() || an, r = lineIn.value.trim();
                let v;
                if (n.toLowerCase() === 'off') v = 'off';
                else if (!n) v = '';
                else if (n === an && r === ar) v = '';                 // as automatic: keep it automatic
                else if (r === ar || (!r && !Array.isArray(a))) v = n;  // only the name changed
                else v = r ? `${n} / ${r}` : `${n} /`;
                editPhoto(root, post.id, ref, 'main', ph => { if (v) ph.locText = v; else delete ph.locText; });
            };
            nameIn.addEventListener('change', save);
            lineIn.addEventListener('change', save);
            stack.append(nameIn, lineIn);
            const state = document.createElement('span');
            state.className = 'posts-places-state';
            row.append(num, stack, state);
            box.appendChild(row);
            fields.push([ref, nameIn, lineIn, state]);
        });
        const fill = () => fields.forEach(([ref, nameIn, lineIn, state]) => {
            const a = autoNames[autoKey(ref)];
            const auto = Array.isArray(a) ? [a[0] || '', a[1] || ''] : null;
            const [tn, tr] = typedOf(ref);
            nameIn.placeholder = !SYNC_URL ? 'automatic name (shown on the local site)'
                : !auto && a !== 'missing' ? 'working out the automatic name…'
                : !auto ? (autoNamesError ? 'automatic name unavailable: ' + autoNamesError
                                          : 'automatic name: restart the local site (the sync) to see it')
                : auto[0] ? auto[0] : 'no position on record: type a name';
            lineIn.placeholder = 'line under the name';
            // Filled in as it will print, ready to edit; a field being typed in is left alone.
            const put = (el, v) => { if (!el.dataset.edited && document.activeElement !== el) el.value = v; };
            put(nameIn, tn || (auto ? auto[0] : ''));
            put(lineIn, tr !== null ? tr : (auto ? auto[1] : ''));
            state.textContent = ref.locText ? (tn.toLowerCase() === 'off' ? 'no label' : 'edited') : 'automatic';
        });
        fill();
        fetchAutoNames(pinned.map(([ref]) => ref), fill);
        return box;
    }

    // The tick box and, once ticked, the words on each strip: a big line and a small one per photo, filled in
    // with the automatic text and editable (saved on the photo as stripText: "Big line", "Big line / small
    // line", "Big line /" = no small line, "off" = a plain strip).
    const stripsOpen = new Set();  // post ids whose strip-text list is expanded
    function sideStripRow(root, post) {
        const fits = post.photos.map((ref, idx) => [ref, idx]).filter(([ref]) => stripFits(post, ref));
        if (!post.whole && (postOrientation(post) !== 'portrait' || !fits.length)) return null;
        const wrap = document.createElement('div');
        wrap.className = 'posts-whole';
        const head = document.createElement('div');
        head.className = 'posts-whole-head';
        const tick = document.createElement('label');
        tick.className = 'posts-whole-tick';
        tick.title = 'Portrait photos taller than the post (2:3 camera photos on 4:5) are posted whole instead of ' +
            'cropped: each sits against one edge, with a black strip beside it carrying the flag and the place. ' +
            'The strip changes sides from slide to slide. A photo framed with ✂ is cut as usual. Applied on pull.';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = !!post.whole;
        box.addEventListener('change', () => {
            const on = box.checked;
            if (on) stripsOpen.add(post.id);
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                if (on) p.whole = true; else delete p.whole;
            }).then(() => renderManager(root));
        });
        tick.append(box, ' Preserve aspect ratio');
        head.appendChild(tick);
        wrap.appendChild(head);
        if (!post.whole) return wrap;

        const level = post.stripLevel || 'region';
        const pick = document.createElement('label');
        pick.className = 'posts-trial';
        pick.title = 'What the strips say when you have not typed anything for a photo';
        const sel = document.createElement('select');
        STRIP_LEVELS.forEach(([v, label]) => sel.add(new Option(label, v)));
        sel.value = level;
        sel.addEventListener('change', () => {
            const v = sel.value;
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                if (v !== 'region') p.stripLevel = v; else delete p.stripLevel;
            }).then(() => renderManager(root));
        });
        pick.append('Strip says the ', sel);
        head.appendChild(pick);
        if (!fits.length) {
            const none = document.createElement('span');
            none.className = 'posts-places-state';
            none.style.width = 'auto';
            none.textContent = 'no photo here is taller than the post, so nothing changes';
            head.appendChild(none);
            return wrap;
        }

        const list = document.createElement('details');
        list.className = 'posts-places';
        list.open = stripsOpen.has(post.id);
        list.addEventListener('toggle', () => {
            if (list.open) stripsOpen.add(post.id); else stripsOpen.delete(post.id);
        });
        const sum = document.createElement('summary');
        sum.className = 'posts-places-head';
        sum.textContent = `▮ Side strip text (${fits.length})`;
        sum.title = 'The big line and the small line on each strip, as they will print. Edit either one; ' +
            'type "off" as the big line for a plain strip. Saved when you leave the field.';
        list.appendChild(sum);
        const typedOf = ref => {
            const t = ref.stripText || '';
            const i = t.indexOf('/');
            return i === -1 ? [t.trim(), null] : [t.slice(0, i).trim(), t.slice(i + 1).trim()];
        };
        const autoOf = ref => {
            const a = autoNames[autoKey(ref)];
            return Array.isArray(a) ? stripAuto(a[0], a[1], level) : null;
        };
        const fields = [];
        fits.forEach(([ref, idx], n) => {
            const row = document.createElement('div');
            row.className = 'posts-places-row';
            const num = document.createElement('span');
            num.className = 'posts-places-num';
            num.textContent = idx + 1;
            num.title = `Strip on the ${n % 2 ? 'left' : 'right'}`;
            const stack = document.createElement('div');
            stack.className = 'posts-places-stack';
            const mk = (cls, label) => {
                const i = document.createElement('input');
                i.type = 'text';
                i.className = 'posts-song ' + cls;
                i.maxLength = 60;
                i.setAttribute('aria-label', `Photo ${idx + 1}: ${label}`);
                i.addEventListener('input', () => { i.dataset.edited = '1'; });
                return i;
            };
            const bigIn = mk('posts-places-name', 'big line on the strip');
            const smallIn = mk('posts-places-line', 'small line on the strip');
            const save = () => {
                const auto = autoOf(ref);
                const [ah, as] = auto || ['', ''];
                const n1 = bigIn.value.trim() || ah, r = smallIn.value.trim();
                let v;
                if (n1.toLowerCase() === 'off') v = 'off';
                else if (!n1) v = '';
                else if (n1 === ah && r === as) v = '';               // as automatic: keep it automatic
                else if (r === as || (!r && !auto)) v = n1;           // only the big line changed
                else v = r ? `${n1} / ${r}` : `${n1} /`;
                editPhoto(root, post.id, ref, 'main', ph => { if (v) ph.stripText = v; else delete ph.stripText; });
            };
            bigIn.addEventListener('change', save);
            smallIn.addEventListener('change', save);
            stack.append(bigIn, smallIn);
            const state = document.createElement('span');
            state.className = 'posts-places-state';
            row.append(num, stack, state);
            list.appendChild(row);
            fields.push([ref, bigIn, smallIn, state]);
        });
        const fill = () => fields.forEach(([ref, bigIn, smallIn, state]) => {
            const a = autoNames[autoKey(ref)];
            const auto = autoOf(ref);
            const [tn, tr] = typedOf(ref);
            const off = tn.toLowerCase() === 'off';
            bigIn.placeholder = !SYNC_URL ? 'automatic place (shown on the local site)'
                : !auto && a !== 'missing' ? 'working out the automatic place…'
                : !auto ? (autoNamesError ? 'automatic place unavailable: ' + autoNamesError
                                          : 'automatic place: restart the local site (the sync) to see it')
                : auto[0] ? auto[0] : 'no position on record: type the words';
            smallIn.placeholder = 'small line';
            const put = (el, v) => { if (!el.dataset.edited && document.activeElement !== el) el.value = v; };
            put(bigIn, tn || (auto ? auto[0] : ''));
            put(smallIn, off ? '' : tr !== null ? tr : (auto ? auto[1] : ''));
            state.textContent = ref.stripText ? (off ? 'no text' : 'edited') : 'automatic';
        });
        fill();
        fetchAutoNames(fits.map(([ref]) => ref).filter(ref => !noPlace(ref)), fill);
        wrap.appendChild(list);
        return wrap;
    }

    const cycleLoc = (root, postId, ref, set) =>
        editPhoto(root, postId, ref, set, ph => {
            const next = LOC_STYLES[(LOC_STYLES.indexOf(ph.loc || null) + 1) % LOC_STYLES.length];
            if (next) ph.loc = next; else delete ph.loc;
        });

    /** The list a photo sits in on post p: its carousel or its Phone section. */
    function sectionOf(p, ref) {
        if (p.photos.some(ph => keyOf(ph) === keyOf(ref))) return 'photos';
        if ((p.phone || []).some(ph => keyOf(ph) === keyOf(ref))) return 'phone';
        return null;
    }

    /** Where ref sits on p counting the waitlist too ('photos' / 'phone' /
     *  'waitlist'), or null when it is not on the post at all. */
    const anySectionOf = (p, ref) => sectionOf(p, ref)
        || (waitOf(p).some(ph => keyOf(ph) === keyOf(ref)) ? 'waitlist' : null);
    const listOf = (p, section) => section === 'phone' ? (p.phone || [])
        : section === 'waitlist' ? waitOf(p) : p.photos;

    /** Whether a photo can go (back) into section of p. The carousel has a
     *  cap; the Phone section only counts against it on Xiaohongshu; the
     *  waitlist has its own limit. */
    function roomIn(p, section) {
        if (section === 'waitlist') return waitOf(p).length < WAITLIST_MAX;
        if (section === 'phone' && platformOf(p) !== 'xhs') return true;
        return countOf(p) < capOf(p);
    }

    /** Take ref out of p's section, returning [it, its index] (or [null, -1]).
     *  An emptied Phone section or waitlist is dropped, like the strip always did. */
    function takeOut(p, section, ref) {
        const list = listOf(p, section);
        const i = list.findIndex(ph => keyOf(ph) === keyOf(ref));
        if (i === -1) return [null, -1];
        const it = list.splice(i, 1)[0];
        if (section === 'phone' && !p.phone.length) delete p.phone;
        if (section === 'waitlist' && !p.waitlist.length) delete p.waitlist;
        return [it, i];
    }

    function putBack(p, section, it, at) {
        if (section === 'phone' && !p.phone) p.phone = [];
        if (section === 'waitlist' && !p.waitlist) p.waitlist = [];
        const list = listOf(p, section);
        list.splice(Math.min(Math.max(at, 0), list.length), 0, it);
    }

    /** Park the photo on the post's waitlist: still attached (marks kept), out of
     *  the carousel or Phone section, freeing a slot against the cap. Undo puts
     *  it back where it was. */
    function demoteToWaitlist(root, postId, ref, set) {
        const M = fn => mutateSet(set || 'main', fn);
        const result = {};
        let at = -1, name = '', section = null;
        return M(posts => {
            const p = posts.find(x => x.id === postId);
            if (!p) return;
            section = sectionOf(p, ref);
            if (!section) return;
            if (waitOf(p).length >= WAITLIST_MAX) { result.full = true; return; }
            name = p.name;
            const [moved, i] = takeOut(p, section, ref);
            at = i;
            if (!p.waitlist) p.waitlist = [];
            p.waitlist.push(moved);
            result.ok = true;
        }).then(okSave => {
            renderManager(root);
            if (result.full) { toast(`Waitlist is full (${WAITLIST_MAX})`); return; }
            if (!okSave || !result.ok) return;
            toast(`Waitlisted in "${name}"${section === 'phone' ? ' (from Phone)' : ''}`,
                { label: 'Undo', fn: () => {
                M(posts => {
                    const p = posts.find(x => x.id === postId);
                    if (!p) return;
                    const wi = waitOf(p).findIndex(ph => keyOf(ph) === keyOf(ref));
                    if (wi === -1) return;
                    if (!roomIn(p, section)) return;   // filled up meanwhile
                    const back = p.waitlist.splice(wi, 1)[0];
                    if (!p.waitlist.length) delete p.waitlist;
                    putBack(p, section, back, at);
                }).then(() => renderManager(root));
            } });
        });
    }

    const isPhoneRef = ref => !!(ref && ref.trip && ref.trip.startsWith('phone-'));
    const noPlace = ref => isPhoneRef(ref) || isDeviceRef(ref) || isVideoRef(ref);

    /** Move a phone photo between the Phone section and the carousel of the
     *  same draft, marks kept. Into the carousel it goes on the end and counts
     *  toward the cap (on XHS it already counted, so the total is unchanged);
     *  the orientation lock applies as for any carousel add. Undo reverses it. */
    function moveSection(root, postId, ref, from, to) {
        const p0 = doc && doc.posts.find(x => x.id === postId);
        if (!p0) return;
        const xhs = platformOf(p0) === 'xhs';
        if (to === 'photos') {
            if (!xhs && countOf(p0) >= capOf(p0)) { toast(fullMsg(p0, 'photos')); return; }
            const base = postOrientation(p0), o = orientOf(framedAr(ref));
            if (base && o && base !== o && !confirm(
                `This post is ${base} (set by its first photo) but this photo is ${o}. Move it in anyway?`)) return;
        }
        const result = {};
        let at = -1;
        return mutate(posts => {
            const p = posts.find(x => x.id === postId);
            if (!p || sectionOf(p, ref) !== from) return;
            if (to === 'photos' && !xhs && countOf(p) >= capOf(p)) { result.full = true; return; }
            const [it, i] = takeOut(p, from, ref);
            if (!it) return;
            at = i;
            if (to === 'photos') {
                const clean = cleanRef(it);
                if (it.blur) clean.blur = true;
                p.photos.push(clean);
            } else {
                const clean = cleanPhoneRef(it);
                if (it.blur) clean.blur = true;
                putBack(p, 'phone', clean, (p.phone || []).length);
            }
            result.ok = true;
            result.name = p.name;
            result.tally = tallyOf(p, 'photos');
        }).then(okSave => {
            renderManager(root);
            if (result.full) { toast(fullMsg(p0, 'photos')); return; }
            if (!okSave || !result.ok) return;
            toast(to === 'photos' ? `Moved into "${result.name}"${result.tally}`
                                  : `Moved to the Phone section of "${result.name}"`,
                { label: 'Undo', fn: () => {
                mutate(posts => {
                    const p = posts.find(x => x.id === postId);
                    if (!p || sectionOf(p, ref) !== to) return;
                    if (from === 'photos' && !xhs && countOf(p) >= capOf(p)) return;
                    const [it] = takeOut(p, to, ref);
                    if (it) putBack(p, from, it, at);
                }).then(() => renderManager(root));
            } });
        });
    }

    /** Take the photo (or Phone video) off the post, after a confirm. Main
     *  drafts keep it in the card's History; auto suggestions are regenerated
     *  wholesale, so no History. */
    function removeFromPost(root, postId, ref, set) {
        const M = fn => mutateSet(set || 'main', fn);
        const st = photoState(postId, ref, set);
        const name = st.post ? st.post.name : '';
        const fromPhone = st.where === 'phone';
        const what = ref.id ? 'photo' : 'video';
        const where = fromPhone ? `the Phone section of "${name}"` : `"${name}"`;
        if (!confirm(set === 'auto'
            ? `Remove this ${what} from ${where}?`
            : `Remove this ${what} from ${where}? It stays in the card's History.`)) return Promise.resolve();
        let at = -1, section = null;
        return M(posts => {
            const p = posts.find(x => x.id === postId);
            if (!p) return;
            section = sectionOf(p, ref);
            if (!section) return;
            const [gone, i] = takeOut(p, section, ref);
            at = i;
            if (set !== 'auto') rememberRemoval(p, gone, section === 'phone');
        }).then(okSave => {
            renderManager(root);
            if (!okSave || at === -1) return;
            toast(`Removed from "${name}"${section === 'phone' ? ' (Phone)' : ''}`, { label: 'Undo', fn: () => {
                M(posts => {
                    const p = posts.find(x => x.id === postId);
                    if (!p || sectionOf(p, ref)) return;
                    if (!roomIn(p, section)) return;   // filled up meanwhile
                    putBack(p, section, { ...ref }, at);
                    unhistory(p, keyOf(ref));
                }).then(() => renderManager(root));
            } });
        });
    }

    // The carousel photo being dragged on the manager ({postId, ref, set}).
    // dataTransfer contents can't be read until the drop, so this is how
    // dragover tells a photo from another draft apart from an in-post reorder.
    let draggedPhoto = null;
    const draggedFromOtherDraft = post => !!draggedPhoto && draggedPhoto.set === 'main'
        && draggedPhoto.postId !== post.id;

    /** Move a photo out of one draft into another, marks and all, keeping its
     *  section: carousel to carousel (at index `at`, the end when omitted),
     *  Phone to Phone, waitlist to waitlist, creating the section on the
     *  target when it has none yet. Refused with a toast when the target is
     *  full or already has the photo; Undo puts it back where it was. */
    function movePhotoToPost(root, fromId, ref, toId, at, section) {
        section = section || 'photos';
        const to = doc.posts.find(p => p.id === toId);
        if (!to) return;
        const k = keyOf(ref);
        const where = anySectionOf(to, ref);
        if (where) {
            toast(where === 'waitlist' ? `Already on the waitlist of ${postLabel(to)}`
                : where === 'phone' ? `Already in the Phone section of ${postLabel(to)}`
                : `Already in ${postLabel(to)}`);
            return;
        }
        if (!roomIn(to, section)) { toast(fullMsg(to, section)); return; }
        if (section !== 'waitlist' && !orientationOk(toId, [ref])) return;
        const result = {};
        mutate(posts => {
            const src = posts.find(p => p.id === fromId);
            const dst = posts.find(p => p.id === toId);
            if (!src || !dst) return;
            if (anySectionOf(dst, ref)) return;
            if (!roomIn(dst, section)) { result.full = true; return; }
            const [it, i] = takeOut(src, section, ref);
            if (!it) return;
            putBack(dst, section, it, at === undefined ? listOf(dst, section).length : at);
            unhistory(dst, k);
            Object.assign(result, { ok: true, from: i, src: src.name,
                                    label: postLabel(dst), tally: tallyOf(dst, section) });
        }).then(okSave => {
            renderManager(root);
            if (result.full) { toast(fullMsg(to, section)); return; }
            if (!okSave || !result.ok) return;
            const dest = section === 'phone' ? `the Phone section of ${result.label}`
                : section === 'waitlist' ? `the waitlist of ${result.label}` : result.label;
            toast(`Moved from "${result.src}" to ${dest}${result.tally}`,
                { label: 'Undo', fn: () => {
                mutate(posts => {
                    const src = posts.find(p => p.id === fromId);
                    const dst = posts.find(p => p.id === toId);
                    if (!src || !dst || anySectionOf(src, ref)) return;
                    if (!roomIn(src, section)) return;   // filled up meanwhile
                    const [it] = takeOut(dst, section, ref);
                    if (it) putBack(src, section, it, result.from);
                }).then(() => renderManager(root));
            } });
        });
    }
    // " (n/cap)" where the section counts against the cap, the waitlist's own
    // size for the waitlist, nothing for an uncapped Phone section.
    const tallyOf = (p, section) => section === 'waitlist'
        ? ` (waitlist ${waitOf(p).length}/${WAITLIST_MAX})`
        : (section === 'phone' && platformOf(p) !== 'xhs') ? '' : ` (${countOf(p)}/${capOf(p)})`;
    const fullMsg = (p, section) => section === 'waitlist'
        ? `The waitlist of ${postLabel(p)} is full (${WAITLIST_MAX})`
        : `${postLabel(p)} is full (${countOf(p)}/${capOf(p)})`;

    /** Desktop drag for a Phone or waitlist cell: reorder within its own
     *  section of the same draft, or move it to another draft's matching
     *  section (at this spot when dropped on a cell of that section; dropping
     *  on the card itself appends). Carousel thumbs have their own version. */
    function wireSectionDrag(root, post, ref, idx, section, cell, set) {
        if (set && set !== 'main') return;
        cell.draggable = true;
        const accepts = () => !!draggedPhoto && (draggedPhoto.postId === post.id
            ? draggedPhoto.section === section : draggedFromOtherDraft(post));
        cell.addEventListener('dragstart', e => {
            e.dataTransfer.setData('text/plain', keyOf(ref));
            e.dataTransfer.effectAllowed = 'move';
            draggedPhoto = { postId: post.id, ref, set: 'main', section };
        });
        cell.addEventListener('dragend', () => { draggedPhoto = null; });
        cell.addEventListener('dragover', e => {
            if (!accepts()) return;
            e.preventDefault();
            e.stopPropagation();
            cell.classList.add('drag-over');
        });
        cell.addEventListener('dragleave', () => cell.classList.remove('drag-over'));
        cell.addEventListener('drop', e => {
            if (!accepts()) return;
            e.preventDefault();
            e.stopPropagation();
            cell.classList.remove('drag-over');
            const dragged = draggedPhoto;
            draggedPhoto = null;
            if (dragged.postId !== post.id) {
                movePhotoToPost(root, dragged.postId, dragged.ref, post.id,
                    dragged.section === section ? idx : undefined, dragged.section);
                return;
            }
            const fromKey = keyOf(dragged.ref);
            if (fromKey === keyOf(ref)) return;
            mutate(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                const list = listOf(p, section);
                const from = list.findIndex(ph => keyOf(ph) === fromKey);
                const to = list.findIndex(ph => keyOf(ph) === keyOf(ref));
                if (from === -1 || to === -1) return;
                list.splice(to, 0, list.splice(from, 1)[0]);
            }).then(() => renderManager(root));
        });
    }

    function renderThumb(root, post, ref, idx, set) {
        const M = fn => mutateSet(set || 'main', fn);
        const cell = document.createElement('div');
        cell.className = 'posts-thumb';
        cell.draggable = true;

        const orderBadge = document.createElement('span');
        orderBadge.className = 'posts-order';
        orderBadge.textContent = idx + 1;

        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = '';
        img.src = window.Gallery ? Gallery.photoUrl(ref, 'thumbnails') : '';
        // A framed suggestion shows every slide as it goes out: the post's shape, the chosen part of the photo.
        if (set === 'auto' && post.photos.some(ph => framedAr(ph) !== ph.ar)) {
            cell.style.aspectRatio = String(postShapeOf(post));
            cell.style.height = 'auto';
            if (framedAr(ref) !== ref.ar) {
                const [x0, y0, x1, y1] = ref.crop.map(v => v * 100);
                img.style.objectViewBox = `inset(${y0}% ${100 - x1}% ${100 - y1}% ${x0}%)`;
            }
        }
        img.addEventListener('error', () => thumbFailed(img, ref));
        img.addEventListener('click', () => {
            if (isVideoRef(ref) && window.FootageSite) {
                // the player, to watch it and choose the part that goes out
                FootageSite.openRef(ref, (t0, t1, parts, speed) => editPhoto(root, post.id, ref, set, ph => {
                    if (typeof t0 === 'number' && typeof t1 === 'number') { ph.t0 = t0; ph.t1 = t1; }
                    else { delete ph.t0; delete ph.t1; }
                    if (parts && parts.length > 1) ph.parts = parts; else delete ph.parts;
                    if (speed > 1) ph.speed = speed; else delete ph.speed;
                }));
                return;
            }
            // Auto-suggestion sets are pseudo-posts whose id matches no draft;
            // the override lookup falls back to the current post for those.
            // manage: the viewer carries this post's photo actions (blur, map,
            // waitlist, remove) so they work full screen too.
            if (window.Gallery) Gallery.openLightbox(post.photos, idx,
                { defaultPostId: post.id, manage: { root, set: set || 'main' } });
        });

        const move = pos => M(posts => {
            const p = posts.find(x => x.id === post.id);
            if (!p) return;
            const from = p.photos.findIndex(ph => keyOf(ph) === keyOf(ref));
            if (from === -1) return;
            const to = Math.max(0, Math.min(p.photos.length - 1, pos));
            p.photos.splice(to, 0, p.photos.splice(from, 1)[0]);
        }).then(() => renderManager(root));

        const controls = document.createElement('div');
        controls.className = 'posts-thumb-controls';
        const left = document.createElement('button');
        left.type = 'button'; left.textContent = '◀'; left.title = 'Move earlier';
        left.disabled = idx === 0;
        left.addEventListener('click', () => move(idx - 1));
        const right = document.createElement('button');
        right.type = 'button'; right.textContent = '▶'; right.title = 'Move later';
        right.disabled = idx === post.photos.length - 1;
        right.addEventListener('click', () => move(idx + 1));

        const blurBtn = document.createElement('button');
        blurBtn.type = 'button';
        blurBtn.textContent = '🙂';
        blurBtn.title = ref.blur ? 'Face blur ON — pull copies a censored version'
                                 : isVideoRef(ref) ? 'Blur faces when pulled (every frame of the video)'
                                 : 'Blur faces when pulled';
        if (ref.blur) blurBtn.style.cssText = 'background:#1d4ed8;border-radius:4px';
        blurBtn.addEventListener('click', () => toggleBlur(root, post.id, ref, set));

        const mapBtn = document.createElement('button');
        mapBtn.type = 'button';
        mapBtn.textContent = '🗺';
        mapBtn.title = ref.map ? `Map card: ${MAP_LABELS[ref.map]} — click for the next style`
                               : `Add a map card (${MAP_LABELS[MAP_STYLES[1]]})`;
        if (ref.map) mapBtn.style.cssText = 'background:#1d4ed8;border-radius:4px';
        mapBtn.addEventListener('click', () => cycleMap(root, post.id, ref, set));

        const locBtn = document.createElement('button');
        locBtn.type = 'button';
        locBtn.textContent = '📍';
        locBtn.title = ref.loc ? `Location pin: ${LOC_LABELS[ref.loc]} — click for the next style`
                               : `Add the place name on pull (${LOC_LABELS.A})`;
        if (ref.loc) locBtn.style.cssText = 'background:#1d4ed8;border-radius:4px';
        locBtn.addEventListener('click', () => cycleLoc(root, post.id, ref, set));

        const routeBtn = document.createElement('button');
        routeBtn.type = 'button';
        routeBtn.textContent = '🛣';
        routeBtn.title = ref.route ? 'Trip route card ON: one map of the whole trip route on pull'
                                   : 'Add a map of the whole trip route (one per trip, needs a GPX)';
        if (ref.route) routeBtn.style.cssText = 'background:#1d4ed8;border-radius:4px';
        routeBtn.addEventListener('click', () => toggleRoute(root, post.id, ref, set));

        // ✂ only where there is a choice: the photo's shape differs from the post's.
        const frameBtn = (ref.crop || needsFrame(post, ref)) ? document.createElement('button') : null;
        if (frameBtn) {
            frameBtn.type = 'button';
            frameBtn.textContent = '✂';
            frameBtn.title = ref.crop ? `Framed for the post (${shapeName(postShapeOf(post))}): click to change`
                : `Frame it: choose which part fills the post's ${shapeName(postShapeOf(post))} on pull`;
            if (ref.crop) frameBtn.style.cssText = 'background:#1d4ed8;border-radius:4px';
            frameBtn.addEventListener('click', () => openCropper(root, post, ref, set));
        }

        const demote = document.createElement('button');
        demote.type = 'button';
        demote.textContent = '⇩';
        demote.title = 'Demote to the waitlist (keeps it on this post, out of the carousel)';
        demote.addEventListener('click', () => demoteToWaitlist(root, post.id, ref, set));

        const rm = document.createElement('button');
        rm.type = 'button'; rm.textContent = '✕'; rm.title = 'Remove from post';
        rm.addEventListener('click', () => removeFromPost(root, post.id, ref, set));
        controls.append(left, rm, right);

        // Desktop drag to reorder, or onto another draft's photo to move it
        // there at that spot (dropping anywhere else on that card appends it;
        // a Phone or waitlist photo lands in that section of the card).
        // Phones use the arrow buttons. Card drags pass through to the card.
        const accepts = () => !!draggedPhoto && (draggedPhoto.postId === post.id
            ? draggedPhoto.section === 'photos' : (draggedFromOtherDraft(post) && set === 'main'));
        cell.addEventListener('dragstart', e => {
            e.dataTransfer.setData('text/plain', keyOf(ref));
            e.dataTransfer.effectAllowed = 'move';
            draggedPhoto = { postId: post.id, ref, set: set || 'main', section: 'photos' };
        });
        cell.addEventListener('dragend', () => { draggedPhoto = null; });
        cell.addEventListener('dragover', e => {
            if (!accepts()) return;
            e.preventDefault();
            e.stopPropagation();
            cell.classList.add('drag-over');
        });
        cell.addEventListener('dragleave', () => cell.classList.remove('drag-over'));
        cell.addEventListener('drop', e => {
            if (!accepts()) return;
            e.preventDefault();
            e.stopPropagation();
            cell.classList.remove('drag-over');
            const dragged = draggedPhoto;
            draggedPhoto = null;
            if (dragged.postId !== post.id) {
                movePhotoToPost(root, dragged.postId, dragged.ref, post.id,
                    dragged.section === 'photos' ? idx : undefined, dragged.section);
                return;
            }
            const fromKey = keyOf(dragged.ref);
            if (fromKey === keyOf(ref)) return;
            M(posts => {
                const p = posts.find(x => x.id === post.id);
                if (!p) return;
                const from = p.photos.findIndex(ph => keyOf(ph) === fromKey);
                const to = p.photos.findIndex(ph => keyOf(ph) === keyOf(ref));
                if (from === -1 || to === -1) return;
                p.photos.splice(to, 0, p.photos.splice(from, 1)[0]);
            }).then(() => renderManager(root));
        });

        const goto = galleryButton(ref, post.id);
        if (goto) controls.insertBefore(goto, rm);
        controls.insertBefore(blurBtn, rm);
        if (frameBtn) controls.insertBefore(frameBtn, rm);
        // A phone photo moved into the carousel, or one added from a device, has
        // no trip GPS or route on record, so the map, place-name and route marks
        // are left off it.
        const phoneRef = isPhoneRef(ref);
        if (!noPlace(ref)) {
            controls.insertBefore(mapBtn, rm);
            controls.insertBefore(locBtn, rm);
            controls.insertBefore(routeBtn, rm);
        }
        if (phoneRef && set === 'main') {
            const down = document.createElement('button');
            down.type = 'button';
            down.textContent = '📱';
            down.title = 'Move back to the Phone section (out of the carousel)';
            down.addEventListener('click', () => moveSection(root, post.id, ref, 'photos', 'phone'));
            controls.insertBefore(down, rm);
        }
        // Demote sits next to remove: the softer of the two "take it out" actions.
        if (set === 'main') controls.insertBefore(demote, rm);
        controls.classList.toggle('five-a-row', controls.childElementCount > 8);
        // Pull marks stack down the top-right corner (the order number owns the
        // top-left, the blur mark the bottom-left), so none can sit on another.
        const pullMarks = [
            ref.map && ['🗺 ' + MAP_SHORT[ref.map], `Map card on pull: ${MAP_LABELS[ref.map]}`],
            ref.loc && !stripApplies(post, ref) && ['📍 ' + ref.loc, `Place name on pull: ${LOC_LABELS[ref.loc]}`],
            stripApplies(post, ref) && ['▮ strip', 'Posted whole on pull, with the black side strip '
                + '(Preserve aspect ratio). Frame it with ✂ to cut it to the post instead'],
            ref.route && ['🛣', 'Trip route card on pull'],
            ref.crop && ['✂', 'Cut at your framing on pull'],
            !ref.crop && needsFrame(post, ref) && ref.ar < 1 && !stripApplies(post, ref) && ['⬚ whole', 'Portrait, not framed: pulled whole. '
                + `./post.py ig centre-crops it to fit Instagram; frame it with ✂ to choose the part yourself`],
        ].filter(Boolean);
        if (pullMarks.length) {
            const stack = document.createElement('div');
            stack.style.cssText = 'position:absolute;top:4px;right:4px;display:flex;flex-direction:column;' +
                'align-items:flex-end;gap:3px;pointer-events:none';
            pullMarks.forEach(([text, title]) => {
                const mark = document.createElement('span');
                mark.textContent = text;
                mark.title = title;
                mark.style.cssText = 'font-size:11px;background:rgba(0,0,0,.65);border-radius:4px;padding:1px 4px';
                stack.appendChild(mark);
            });
            cell.appendChild(stack);
        }
        if (isVideoRef(ref)) {
            const mark = document.createElement('span');
            const ok = !window.FootageSite || FootageSite.partOk(ref);
            mark.className = 'posts-video-mark' + (ok ? '' : ' bad');
            mark.textContent = '🎬 ' + (window.FootageSite ? FootageSite.partLabel(ref) : 'video') + (ref.blur ? ' · 🙂🚫' : '');
            mark.title = (ok ? 'Video: click it to watch, choose the part that goes out and set its speed'
                : 'Instagram takes 3 to 60 s of video in a carousel: click it to trim it or speed it up')
                + (ref.blur ? '\nFaces will be pixelated in every frame on pull' : '');
            cell.appendChild(mark);
        }
        if (ref.blur && !isVideoRef(ref)) {
            const mark = document.createElement('span');
            mark.textContent = '🙂🚫';
            mark.title = 'Faces will be blurred on pull';
            mark.style.cssText = 'position:absolute;bottom:4px;left:4px;font-size:12px;' +
                'background:rgba(0,0,0,.65);border-radius:4px;padding:1px 4px';
            cell.appendChild(mark);
        }
        cell.append(orderBadge, img, controls);
        return cell;
    }

    // Blogs render their grids synchronously from inline JSON before this
    // script loads, so their onGridRender call never happens — pick up any
    // already-rendered grid once the state is in.
    ready.then(ok => {
        if (!ok) return;
        updatePill();
        // Blogs render their grids before this script loads, so stamp whatever is
        // already on the page as well as anything rendered later.
        stampPostBadges();
        if (document.querySelector('.photo-cell[data-trip]')) ensureSelectUi();
    });

    /** Add refs straight into the current post, or ask which post when there is none yet (the viewer's "+ Post"). */
    function add(refs) {
        ready.then(ok => {
            if (!ok) { toast('Posts unavailable, try re-entering the password at /posts'); return; }
            const t = targetPost();
            if (t) addToPost(t.id, refs);
            else openPicker(refs);
        });
    }

    return { enabled: true, attachLightbox, onGridRender, initPostsPage, addToPost, add };
})();
