/*
 * Posts ▸ Reels ▸ Index (localhost only, owner 2026-12-11: "create a new tab in the reels section on posts page that
 * has and records these index statistics. like index tab").
 *
 * The footage index in plain numbers: how much footage there is, what the AI has read of it, what it cost and how it
 * grew. Made to read well on a screen (he films it): big numbers, short labels. It only reads
 * web/phone/reels/index_stats.json (local-only, like usage.json; written by the video project's
 * tools/vlog/index_stats.py, run by hand, which appends one point to its history each run). No report yet → one line
 * saying so. The report's shape (version 1):
 *   made, moment_definition
 *   totals: clips, hours, tb, years {first, last, count}, trips, public, private,
 *           cameras [{kind, label, what, clips, hours, gb, read}]
 *   read:   clips, share, parts, moments, avg_moment_s, ratings {"1".."5"}, top_rated, four_plus,
 *           models [{model, name, clips, parts, usd}]
 *   speech: files, sentences
 *   cost:   reading_usd, redone_usd, other [{what, usd, when}], other_usd, total_usd, models [{name, usd}],
 *           out {batches, requests, est_usd}
 *   history [{at, clips_read, moments, top_rated?, spent_usd}]
 *
 * On the page: six headline tiles (clips, hours, TB, moments, 5-star moments, cost so far), the cameras table, the
 * ratings as bars, what a moment is, the models and their cost, the speech line, two small growth charts (moments,
 * clips read: two charts, as the two counts differ tenfold) and when the report was made.
 */
window.PostsIndex = (function () {
    'use strict';

    const SRC = '/phone/reels/index_stats.json';
    let report;                       // undefined: not read yet; null: no report
    let loadP = null;
    let panelEl = null;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = text;
        return e;
    }
    const SVG = 'http://www.w3.org/2000/svg';
    function svg(tag, attrs) {
        const e = document.createElementNS(SVG, tag);
        Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, String(v)));
        return e;
    }

    // ── the report ──
    function valid(d) {
        return !!d && typeof d === 'object' && d.version === 1 && !!d.totals && !!d.read && typeof d.made === 'string';
    }

    function load(force) {
        if (!loadP || force) {
            // a missing file comes back as the site's HTML page (the dev server's fallback), so parse it carefully
            loadP = fetch(SRC, { cache: 'no-store' })
                .then(r => (r.ok ? r.text() : null))
                .then(t => { try { const d = t ? JSON.parse(t) : null; return valid(d) ? d : null; } catch (e) { return null; } })
                .catch(() => null)
                .then(d => {
                    report = d;
                    try { document.dispatchEvent(new CustomEvent('reels:changed', { detail: 'index' })); } catch (e) { /* no DOM */ }
                    return d;
                });
        }
        return loadP;
    }

    // ── formatting ──
    const num = v => (typeof v === 'number' && isFinite(v) ? v : 0);
    const int = n => Math.round(num(n)).toLocaleString('en-GB');
    function usd(n) {
        n = num(n);
        return '$' + (n >= 100 ? Math.round(n).toLocaleString('en-GB') : n.toFixed(2));
    }
    // 63,182 → "63k" for the section button; small numbers stay whole
    function short(n) {
        n = num(n);
        if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
        if (n >= 1e4) return Math.round(n / 1e3) + 'k';
        if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
        return String(Math.round(n));
    }
    function fmtWhen(iso, withYear) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d)) return String(iso);
        const o = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false };
        if (withYear) o.year = 'numeric';
        return d.toLocaleString('en-GB', o);
    }
    function fmtDay(iso) {
        const d = new Date(iso);
        return isNaN(d) ? String(iso) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    }

    // ── the figures the page shows ──
    function headline(rep) {
        const t = (rep && rep.totals) || {};
        const r = (rep && rep.read) || {};
        const c = (rep && rep.cost) || {};
        const y = t.years || {};
        const years = y.first && y.last ? (y.first === y.last ? String(y.first) : `${y.first}–${y.last}`) : null;
        return [
            { key: 'clips', big: int(t.clips), label: 'video clips', sub: [years, t.trips ? `${int(t.trips)} trips` : null].filter(Boolean).join(' · ') },
            { key: 'hours', big: int(t.hours), label: 'hours of footage', sub: null },
            { key: 'tb', big: num(t.tb).toFixed(1), label: 'terabytes', sub: null },
            { key: 'moments', big: int(r.moments), label: 'moments logged', sub: r.clips ? `from ${int(r.clips)} clips read` : null },
            { key: 'top', big: int(r.top_rated), label: 'five-star moments', sub: r.four_plus ? `${int(r.four_plus)} rated 4 or 5` : null },
            { key: 'cost', big: usd(c.total_usd), label: 'cost so far', sub: r.clips && c.reading_usd ? `${(100 * num(c.reading_usd) / num(r.clips)).toFixed(1)}¢ a clip` : null }
        ];
    }

    // ratings 1–5, the 5 on top, each with its share of all rated moments
    function ratingRows(rep) {
        const rt = ((rep && rep.read) || {}).ratings || {};
        const total = [1, 2, 3, 4, 5].reduce((s, k) => s + num(rt[k]), 0);
        const most = Math.max(1, ...[1, 2, 3, 4, 5].map(k => num(rt[k])));
        return [5, 4, 3, 2, 1].map(k => ({ stars: k, n: num(rt[k]), pct: total ? (100 * num(rt[k])) / total : 0, width: (100 * num(rt[k])) / most }));
    }

    // the history, oldest first, only points with a time and the figure asked for
    function series(rep, key) {
        return ((rep && rep.history) || [])
            .filter(p => p && typeof p[key] === 'number' && !isNaN(new Date(p.at)))
            .map(p => ({ t: new Date(p.at).getTime(), at: p.at, v: p[key] }))
            .sort((a, b) => a.t - b.t);
    }

    // where each point sits in a w × h box: time across, the value up. The scale starts near the lowest point, not at
    // zero, so a month's growth shows as a rise (the first and last values are written on the chart)
    function plot(points, w, h, pad) {
        if (!points.length) return [];
        const t0 = points[0].t;
        const t1 = points[points.length - 1].t;
        const vs = points.map(p => p.v);
        let lo = Math.min(...vs);
        let hi = Math.max(...vs);
        if (hi === lo) { lo = Math.max(0, lo * 0.9); hi = hi * 1.1 || 1; }
        const range = hi - lo;
        const dLo = Math.max(0, lo - range * 0.35);
        const dHi = hi + range * 0.08;
        const span = t1 - t0;
        return points.map(p => ({
            x: pad.l + (span ? ((p.t - t0) / span) * (w - pad.l - pad.r) : (w - pad.l - pad.r) / 2),
            y: pad.t + (1 - (p.v - dLo) / (dHi - dLo)) * (h - pad.t - pad.b),
            p
        }));
    }

    // ── drawing ──
    function tiles(rep) {
        const strip = el('div', 'ix-tiles');
        headline(rep).forEach(h => {
            const t = el('div', 'ix-tile ix-' + h.key);
            t.appendChild(el('div', 'ix-big', h.big));
            t.appendChild(el('div', 'ix-label', h.label));
            if (h.sub) t.appendChild(el('div', 'ix-sub', h.sub));
            strip.appendChild(t);
        });
        return strip;
    }

    function block(title, note) {
        const b = el('div', 'ix-block');
        b.appendChild(el('div', 'ix-h', title));
        if (note) b.appendChild(el('p', 'ix-note', note));
        return b;
    }

    function cameraTable(rep) {
        const t = rep.totals || {};
        const b = block('Cameras');
        const tbl = el('table', 'fu-table ix-table');
        const head = el('tr');
        [['Camera', ''], ['Clips', 'fu-num'], ['Hours', 'fu-num'], ['Size', 'fu-num'], ['Read by AI', 'fu-num']]
            .forEach(([h, c]) => head.appendChild(el('th', c, h)));
        const thead = el('thead');
        thead.appendChild(head);
        tbl.appendChild(thead);
        const body = el('tbody');
        const cams = (t.cameras || []).filter(c => num(c.clips));
        cams.forEach(c => {
            const tr = el('tr');
            const name = el('td', 'ix-cam');
            name.appendChild(el('span', 'ix-cam-name', c.label || c.kind));
            if (c.what) name.appendChild(el('span', 'fu-year', c.what));
            tr.appendChild(name);
            tr.appendChild(el('td', 'fu-num', int(c.clips)));
            tr.appendChild(el('td', 'fu-num', num(c.hours) < 10 ? num(c.hours).toFixed(1) : int(c.hours)));
            tr.appendChild(el('td', 'fu-num', num(c.gb) >= 1000 ? (num(c.gb) / 1000).toFixed(1) + ' TB' : int(c.gb) + ' GB'));
            tr.appendChild(el('td', 'fu-num', c.clips ? `${Math.round((100 * num(c.read)) / num(c.clips))}%` : '—'));
            body.appendChild(tr);
        });
        const all = el('tr', 'ix-total');
        all.appendChild(el('td', 'ix-cam-name', 'All'));
        all.appendChild(el('td', 'fu-num', int(t.clips)));
        all.appendChild(el('td', 'fu-num', int(t.hours)));
        all.appendChild(el('td', 'fu-num', num(t.tb).toFixed(1) + ' TB'));
        all.appendChild(el('td', 'fu-num', `${Math.round(num((rep.read || {}).share))}%`));
        body.appendChild(all);
        tbl.appendChild(body);
        const scroll = el('div', 'fu-scroll');
        scroll.appendChild(tbl);
        b.appendChild(scroll);
        if (num(t.public) || num(t.private)) {
            b.appendChild(el('p', 'ix-note', `${int(t.public)} public, ${int(t.private)} private (private clips never go into public reels).`));
        }
        return b;
    }

    function ratingsBlock(rep) {
        const b = block('Ratings', 'Would this moment make a reel better? 5 = it stops a scroll.');
        const list = el('div', 'ix-ratings');
        ratingRows(rep).forEach(r => {
            const row = el('div', 'ix-rating' + (r.stars === 5 ? ' top' : ''));
            row.appendChild(el('span', 'ix-stars', `${r.stars}`));
            row.lastChild.setAttribute('aria-label', `${r.stars} out of 5`);
            const bar = el('span', 'ix-bar');
            const fill = el('span', 'ix-fill');
            fill.style.width = `${Math.max(r.n ? 0.6 : 0, r.width)}%`;
            bar.appendChild(fill);
            row.appendChild(bar);
            row.appendChild(el('span', 'ix-count', int(r.n)));
            row.appendChild(el('span', 'ix-pct', r.pct ? (r.pct < 1 ? '<1%' : `${Math.round(r.pct)}%`) : '—'));
            row.title = `${int(r.n)} moments rated ${r.stars}`;
            list.appendChild(row);
        });
        b.appendChild(list);
        return b;
    }

    function momentBlock(rep) {
        const r = rep.read || {};
        const b = block('What a moment is');
        b.appendChild(el('p', 'ix-def', rep.moment_definition || ''));
        if (r.avg_moment_s) b.appendChild(el('p', 'ix-note', `A moment lasts about ${Math.round(num(r.avg_moment_s))} seconds on average.`));
        return b;
    }

    function modelsBlock(rep) {
        const r = rep.read || {};
        const c = rep.cost || {};
        const b = block('Models and cost', 'Clips sent in batches, at half price.');
        const tbl = el('table', 'fu-table ix-table');
        const head = el('tr');
        [['', ''], ['Clips read', 'fu-num'], ['Cost', 'fu-num']].forEach(([h, cl]) => head.appendChild(el('th', cl, h)));
        const thead = el('thead');
        thead.appendChild(head);
        tbl.appendChild(thead);
        const body = el('tbody');
        const row = (name, clips, cost, cls) => {
            const tr = el('tr', cls || '');
            tr.appendChild(el('td', 'ix-cam-name', name));
            tr.appendChild(el('td', 'fu-num', clips === null ? '' : int(clips)));
            tr.appendChild(el('td', 'fu-num', usd(cost)));
            body.appendChild(tr);
        };
        (r.models || []).forEach(m => row(m.name || m.model, m.clips, m.usd));
        if (num(c.redone_usd)) row('Read again', null, c.redone_usd, 'ix-minor');
        (c.other || []).forEach(o => row(o.what, null, o.usd, 'ix-minor'));
        row('Total', null, c.total_usd, 'ix-total');
        tbl.appendChild(body);
        b.appendChild(tbl);
        const out = c.out || {};
        if (num(out.batches)) {
            b.appendChild(el('p', 'ix-note ix-out',
                `Running now: ${int(out.requests)} more clip parts in ${int(out.batches)} batch${out.batches === 1 ? '' : 'es'}, about ${usd(out.est_usd)}.`));
        }
        return b;
    }

    function speechBlock(rep) {
        const s = rep.speech || {};
        const b = block('Speech', 'Transcribed on the Mac, free.');
        const strip = el('div', 'ix-pair');
        [[int(s.sentences), 'spoken sentences'], [int(s.files), 'sound files']].forEach(([big, label]) => {
            const t = el('div', 'ix-mini');
            t.append(el('div', 'ix-midnum', big), el('div', 'ix-label', label));
            strip.appendChild(t);
        });
        b.appendChild(strip);
        return b;
    }

    // one small line chart: a single series (the title names it), the last value labelled, a hover read-out per point
    function chart(rep, key, title) {
        const box = el('div', 'ix-chart');
        box.appendChild(el('div', 'ix-chart-h', title));
        const pts = series(rep, key);
        if (pts.length < 2) {
            box.appendChild(el('p', 'ix-note', pts.length ? 'One point so far: the line starts at the next run.' : 'No history yet.'));
            return box;
        }
        const W = 480, H = 150, pad = { l: 8, r: 8, t: 22, b: 20 };
        const xy = plot(pts, W, H, pad);
        const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ix-svg', role: 'img',
            'aria-label': `${title}: ${int(pts[0].v)} on ${fmtDay(pts[0].at)}, ${int(pts[pts.length - 1].v)} on ${fmtDay(pts[pts.length - 1].at)}` });
        s.appendChild(svg('line', { x1: pad.l, x2: W - pad.r, y1: H - pad.b, y2: H - pad.b, class: 'ix-axis' }));
        const area = `M${xy[0].x},${H - pad.b} ` + xy.map(q => `L${q.x},${q.y}`).join(' ') + ` L${xy[xy.length - 1].x},${H - pad.b} Z`;
        s.appendChild(svg('path', { d: area, class: 'ix-area' }));
        s.appendChild(svg('path', { d: 'M' + xy.map(q => `${q.x},${q.y}`).join(' L'), class: 'ix-line' }));
        const readout = svg('text', { x: W - pad.r, y: 13, 'text-anchor': 'end', class: 'ix-readout' });
        const lastText = `${int(pts[pts.length - 1].v)}`;
        readout.textContent = lastText;
        xy.forEach((q, i) => {
            const dot = svg('circle', { cx: q.x, cy: q.y, r: i === xy.length - 1 ? 4.5 : 3.5, class: 'ix-dot' + (i === xy.length - 1 ? ' last' : '') });
            const tip = svg('title');
            tip.textContent = `${int(q.p.v)} · ${fmtWhen(q.p.at, true)}`;
            dot.appendChild(tip);
            const hit = svg('circle', { cx: q.x, cy: q.y, r: 12, class: 'ix-hit' });
            hit.appendChild(tip.cloneNode(true));
            hit.addEventListener('mouseenter', () => { readout.textContent = `${int(q.p.v)} · ${fmtDay(q.p.at)}`; dot.classList.add('on'); });
            hit.addEventListener('mouseleave', () => { readout.textContent = lastText; dot.classList.remove('on'); });
            s.appendChild(dot);
            s.appendChild(hit);
        });
        const v0 = svg('text', { x: xy[0].x, y: xy[0].y - 9, class: 'ix-first' });
        v0.textContent = int(pts[0].v);
        s.appendChild(v0);
        s.appendChild(readout);
        const first = svg('text', { x: pad.l, y: H - 5, class: 'ix-tick' });
        first.textContent = fmtDay(pts[0].at);
        const last = svg('text', { x: W - pad.r, y: H - 5, 'text-anchor': 'end', class: 'ix-tick' });
        last.textContent = fmtDay(pts[pts.length - 1].at);
        s.append(first, last);
        box.appendChild(s);
        const gain = pts[pts.length - 1].v - pts[0].v;
        if (gain > 0) box.appendChild(el('p', 'ix-note', `+${int(gain)} since ${fmtDay(pts[0].at)}`));
        return box;
    }

    function growthBlock(rep) {
        const b = block('Growth', 'One point each time the numbers are taken.');
        b.classList.add('ix-wide');
        const row = el('div', 'ix-charts');
        row.appendChild(chart(rep, 'moments', 'Moments logged'));
        row.appendChild(chart(rep, 'clips_read', 'Clips read'));
        b.appendChild(row);
        return b;
    }

    function draw() {
        const sec = el('section', 'pq fu ix');
        const h = el('div', 'fu-headline');
        h.appendChild(el('div', 'pq-h', 'The footage index'));
        const re = el('button', 'reels-mini', 'Reload');
        re.type = 'button';
        re.title = 'Read the numbers again (after running index_stats.py)';
        re.addEventListener('click', () => load(true).then(redraw));
        h.appendChild(re);
        sec.appendChild(h);
        if (report === undefined) {
            sec.appendChild(el('p', 'reels-how', 'Loading the index numbers…'));
            return sec;
        }
        if (!report) {
            sec.appendChild(el('p', 'reels-empty', 'No index numbers yet. Run the video project\'s index_stats.py.'));
            return sec;
        }
        sec.appendChild(el('p', 'reels-how', 'Every clip, read by AI frame by frame and logged as moments, so reels can be found in the footage.'));
        sec.appendChild(tiles(report));
        const grid = el('div', 'ix-grid');
        grid.appendChild(cameraTable(report));
        grid.appendChild(ratingsBlock(report));
        const stack = el('div', 'ix-stack');
        stack.appendChild(momentBlock(report));
        stack.appendChild(speechBlock(report));
        grid.appendChild(stack);
        grid.appendChild(modelsBlock(report));
        grid.appendChild(growthBlock(report));
        sec.appendChild(grid);
        sec.appendChild(el('p', 'ix-updated', `Updated ${fmtWhen(report.made, true)}`));
        return sec;
    }

    function redraw() {
        if (!panelEl || !panelEl.isConnected) return;
        const y = window.scrollY;
        panelEl.replaceChildren(draw());
        window.scrollTo(0, y);
    }

    function panel() {
        panelEl = el('div', 'fu-wrap');
        panelEl.appendChild(draw());
        load(report === undefined ? false : true).then(redraw);
        return panelEl;
    }

    // the section button's number: the moments logged, or null without a report
    function count() {
        if (!report) return null;
        return short((report.read || {}).moments);
    }
    function momentsCount() { return report ? num((report.read || {}).moments) : null; }

    return { panel, load, count, momentsCount, valid, headline, ratingRows, series, plot, short, usd };
})();
