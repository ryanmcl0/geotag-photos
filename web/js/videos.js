/**
 * Videos page: click a tile to embed the player in place (lazy — no iframe loads
 * until the visitor asks for it, so 18 tiles stay light). YouTube via a privacy
 * embed, Google Drive via its /preview player.
 *
 * The public series are in the page itself. The private videos come from
 * /collections/videos.all.json, which the server only gives to unlocked (See All)
 * visitors, and are added under the series.
 */
(function () {
    function frameFor(kind, id) {
        const f = document.createElement('iframe');
        f.className = 'video-frame';
        f.setAttribute('allowfullscreen', '');
        if (kind === 'drive') {
            f.src = 'https://drive.google.com/file/d/' + id + '/preview';
            f.allow = 'autoplay; fullscreen';
        } else {
            f.src = 'https://www.youtube-nocookie.com/embed/' + id +
                '?autoplay=1&rel=0&modestbranding=1';
            f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        }
        f.title = 'Video player';
        return f;
    }

    function play(tile) {
        if (tile.dataset.playing) return;
        tile.dataset.playing = '1';
        const frame = frameFor(tile.dataset.embed, tile.dataset.vid);
        tile.innerHTML = '';
        tile.appendChild(frame);
        tile.classList.add('is-playing');
        tile.removeAttribute('role');
        tile.removeAttribute('tabindex');
    }

    function bind(root) {
        root.querySelectorAll('.video-tile').forEach(tile => {
            if (!tile.dataset.vid) return;
            tile.addEventListener('click', () => play(tile));
            tile.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(tile); }
            });
        });
    }

    function el(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    }

    function tileFor(v) {
        const id = v.youtube || v.drive;
        if (!id) {   // no video linked yet
            const t = el('div', 'tile tile--pending video-tile--pending');
            const inner = el('div', 'tile-inner');
            inner.append(el('div', 'tile-title', v.title), el('div', 'tile-sub', v.location || ''),
                el('div', 'pending-tag', 'Video coming soon'));
            t.append(inner);
            return t;
        }
        const t = el('div', 'tile video-tile' + (v.youtube ? '' : ' video-tile--drive'));
        t.dataset.embed = v.youtube ? 'youtube' : 'drive';
        t.dataset.vid = id;
        t.tabIndex = 0;
        t.setAttribute('role', 'button');
        t.setAttribute('aria-label', 'Play ' + v.title);
        if (v.youtube) {
            const img = el('img', 'tile-img');
            img.loading = 'lazy';
            img.alt = '';
            img.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(id) + '/hqdefault.jpg';
            t.append(img);
        }
        const play = el('span', 'video-play');
        play.setAttribute('aria-hidden', 'true');
        const over = el('span', 'tile-overlay');
        over.append(el('span', 'tile-title', v.title), el('span', 'tile-sub', v.location || ''));
        t.append(play, over);
        return t;
    }

    async function addPrivate() {
        const root = document.getElementById('private-videos');
        if (!root || !window.Unlock || !window.Unlock.unlocked()) return;
        const r = await fetch('/collections/videos.all.json');
        if (!r.ok) return;
        const doc = await r.json();
        const intro = el('p', 'powered-by', doc.text);
        intro.style.textAlign = 'left';
        root.append(intro);
        doc.years.forEach(y => {
            const sec = el('section', 'video-year');
            const head = el('div', 'section-head');
            const n = y.videos.length;
            head.append(el('h2', '', String(y.year)), el('span', 'count', n + (n === 1 ? ' video' : ' videos')));
            const tiles = el('div', 'tiles tiles--dense');
            tiles.append(...y.videos.map(tileFor));
            sec.append(head, tiles);
            root.append(sec);
        });
        bind(root);
    }

    bind(document);
    addPrivate().catch(() => { /* the public series stand on their own */ });
})();
