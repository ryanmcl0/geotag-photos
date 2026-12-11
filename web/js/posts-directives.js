/*
 * Posts ▸ Reels ▸ Directives (localhost only, owner 2026-12-11: "Can u ensure my prompts are recorded in some way to be
 * recorded as influence for my general goal and project directive" … "They should also be noted in the posts page too").
 *
 * Everything he typed to the reel-making sessions, in his own words, newest day first: the record the agents plan
 * from. Read from web/phone/reels/directives.json (local-only, like usage.json and index_stats.json; written by the
 * video project's owner_prompts/extract.py, which also keeps one markdown file per day on the SSD):
 *
 *   { version: 1, made: ISO, days: [ { day: "2026-12-11", prompts: [ { time: "09:31", text: "…" } ] } ] }
 *
 * On the page: a search box (words in any order, all must be in the prompt), the number of prompts and days, then one
 * block per day with its prompts (time in UTC as recorded). Long prompts are cut at 600 characters with "more".
 * Nothing here is sent anywhere; the file never leaves the Mac (web/phone/ is not deployed).
 */
window.PostsDirectives = (function () {
    'use strict';

    const SRC = '/phone/reels/directives.json';
    const CUT = 600;
    let doc;                          // undefined: not read yet; null: no file
    let loadP = null;
    let panelEl = null;
    let query = '';

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = text;
        return e;
    }

    function valid(d) {
        return !!d && typeof d === 'object' && d.version === 1 && Array.isArray(d.days);
    }

    function load(force) {
        if (!loadP || force) {
            // a missing file comes back as the site's HTML page (the dev server's fallback), so parse it carefully
            loadP = fetch(SRC, { cache: 'no-store' })
                .then(r => (r.ok ? r.text() : null))
                .then(t => { try { const d = t ? JSON.parse(t) : null; return valid(d) ? d : null; } catch (e) { return null; } })
                .catch(() => null)
                .then(d => {
                    doc = d;
                    try { document.dispatchEvent(new CustomEvent('reels:changed', { detail: 'directives' })); } catch (e) { /* no DOM */ }
                    return d;
                });
        }
        return loadP;
    }

    // the prompts of a day that hold every word of the search (case-insensitive); all of them without a search
    function matching(day, q) {
        const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
        const list = Array.isArray(day.prompts) ? day.prompts : [];
        if (!words.length) return list;
        return list.filter(p => { const t = String(p.text || '').toLowerCase(); return words.every(w => t.includes(w)); });
    }

    function total(d) {
        return (d && d.days || []).reduce((a, x) => a + (Array.isArray(x.prompts) ? x.prompts.length : 0), 0);
    }

    function dayTitle(day) {
        const t = new Date(day + 'T12:00:00Z');
        return isNaN(t) ? day : t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    }

    function promptEl(p) {
        const box = el('div', 'dir-prompt');
        box.appendChild(el('span', 'dir-time', p.time || ''));
        const text = String(p.text || '');
        const body = el('div', 'dir-text');
        if (text.length > CUT) {
            const short = el('span', '', text.slice(0, CUT) + '… ');
            const more = el('button', 'reels-mini', 'more');
            more.type = 'button';
            more.addEventListener('click', () => { body.replaceChildren(document.createTextNode(text)); });
            body.append(short, more);
        } else {
            body.textContent = text;
        }
        box.appendChild(body);
        return box;
    }

    function draw() {
        if (!panelEl) return;
        const list = panelEl.querySelector('.dir-list');
        const head = panelEl.querySelector('.dir-count');
        list.replaceChildren();
        if (!doc) {
            head.textContent = '';
            list.appendChild(el('p', 'reels-empty', doc === undefined ? 'Reading…'
                : 'No record yet. Run the video project\'s owner_prompts/extract.py.'));
            return;
        }
        const days = doc.days.slice().sort((a, b) => String(b.day).localeCompare(String(a.day)));
        let shown = 0;
        days.forEach(day => {
            const ps = matching(day, query);
            if (!ps.length) return;
            shown += ps.length;
            const sec = el('section', 'dir-day');
            sec.appendChild(el('h4', 'pq-h', `${dayTitle(day.day)} · ${ps.length}`));
            ps.slice().sort((a, b) => String(b.time).localeCompare(String(a.time))).forEach(p => sec.appendChild(promptEl(p)));
            list.appendChild(sec);
        });
        const all = total(doc);
        head.textContent = query.trim()
            ? `${shown.toLocaleString('en-GB')} of ${all.toLocaleString('en-GB')} prompts match`
            : `${all.toLocaleString('en-GB')} prompts over ${doc.days.length} days` +
              (doc.made ? ` · read ${new Date(doc.made).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '');
        if (!shown) list.appendChild(el('p', 'reels-empty', 'Nothing matches.'));
    }

    function panel() {
        panelEl = el('div', 'dir-panel');
        panelEl.appendChild(el('p', 'reels-how', 'Everything you asked the reel sessions for, in your own words, newest ' +
            'first (times in UTC). The agents read this record before they plan; it stays on this Mac.'));
        const bar = el('div', 'dir-bar');
        const find = el('input', 'dir-find');
        find.type = 'search';
        find.placeholder = 'Search your prompts (all words must match)';
        find.value = query;
        find.addEventListener('input', () => { query = find.value; draw(); });
        const again = el('button', 'reels-mini', 'Read again');
        again.type = 'button';
        again.title = 'Read the record again (after running extract.py)';
        again.addEventListener('click', () => { load(true).then(draw); });
        bar.append(find, again, el('span', 'reel-meta dir-count'));
        panelEl.appendChild(bar);
        panelEl.appendChild(el('div', 'dir-list'));
        draw();
        load().then(draw);
        return panelEl;
    }

    // the section button's number: the prompts on record, or null without the file
    function count() { return doc ? total(doc) : null; }

    return { panel, load, count, valid, matching, total };
})();
