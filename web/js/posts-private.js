/*
 * Posts ▸ Reels ▸ Private (localhost only, owner 2026-12-12 23:20: "a separate tab … specifically for private reels
 * and the feedback never has a post button at all. but still has the other feedback options but no option to post and
 * then goes also into a separate queue so private and public will be completely separated"). A section of the Reels
 * tab (#reels/private), not a page; its button's number is the private reels still to judge.
 *
 * Which reels are private, the one rule every part of the tab uses (isPrivate):
 *   a. the reel's record in reels.json has "private": true (the video project's reel_site.py: the folder's
 *      reel_labels.json "private", else the word "private" in the parentheses of the delivery folder's name), unless he
 *      pressed "Not private" here (private_reviews.json "not_private", through the local helper); or
 *   b. he marked it Private… on the public Review (the Posts document's reel_queue.private, posts-queue.js privateOf).
 * A private reel is never on the public Review ▸ To review or Reviewed, Profile, the post queue (the paste box refuses
 * one: "private reel: never posted"), the schedule, the public counts or the public "Feedback to agent"; a public reel
 * is never here. The video project's queue_sync.py and crosspost.py read the same rule (tools/reelbot/private_reels.py).
 *
 * Two parts, picked with the chips at the top (remembered in this browser), like the public pair:
 *   To review  the private reels with no private verdict yet, newest first (a fixed one first), a page of 12 at a time,
 *              the public card: player, title, facts, "Your note" / "Fixed" after a fix. Verdicts, with NO Post
 *              anywhere (no P key, no Post + note, no For the vlog, no platform choice):
 *                Keep (K)            good, his to keep, never posted
 *                ★1–★5 (keys 1–5)    Keep, and how good it is
 *                Keep + note… (F)    stars optional, the note required (taste for the next private reels)
 *                Shortlist… (S)      good, but fix this: the note is required; the same "Fixed, to recheck" loop as
 *                                    the public side (the agent re-renders it, marks the note handled with "fixed" /
 *                                    "fixed_time" in private_feedback.json, and it comes back here with both lines; a
 *                                    "carried" item on a reel not judged yet shows too)
 *                Reject… (R)         a hard no, the reason optional
 *                Not private…        small, with a plain confirmation line (never a browser dialog): the reel moves to
 *                                    the public Review (b: the mark taken off; a: "not_private" recorded, so the reel
 *                                    counts as public from then on, here and in queue_sync / crosspost)
 *              Keys while it shows and no text box has the cursor: J or ↓ next, ↑ back (K is Keep here), Space play.
 *   Reviewed   every private reel he has judged, grouped by verdict (Kept, Shortlisted, Rejected), last judged first,
 *              with a verdict filter; Play, the stars and Note… of a kept reel, Undo (back to To review), Not private….
 *              A reel he marked Private… on the public Review shows under Kept with the stars and note he gave there
 *              (with no verdict of its own here it is "kept"; Not private… sends it back).
 *              "Feedback to agent" copies the private reels only, with their own instructions (never post them, never
 *              in a queue or schedule, never public taste; set "agent_seen" in private_feedback.json to the copy time).
 *
 * A separate queue, local only: the verdicts, stars and notes go through the local helper (tools/reels_local.py, GET /
 * POST /reels/private) into web/phone/reels/private_reviews.json and private_feedback.json (git-ignored, never deployed,
 * never in the Posts document, which is mirrored to the live site). Nothing here writes reel_queue, reel_rejects,
 * reel_ratings.json or reel_feedback.json. When the helper is not running the tab says so and its buttons are off;
 * nothing is written anywhere else instead.
 */
window.PostsPrivate = (function () {
    'use strict';

    const PAGE = 12;
    const RV_PAGE = 30;
    const PART_KEY = 'reels_private_part';
    const TRIP_KEY = 'reels_private_trip';
    const KIND_KEY = 'reels_private_kind';
    const REASONS = ["song doesn't fit", 'too fast', 'too slow', 'repeated shot', 'bad clips', 'boring'];
    const SAID = { keep: 'Kept: yours, never posted', shortlist: 'Shortlisted', reject: 'Rejected' };
    const GROUPS = [['keep', 'Kept'], ['shortlist', 'Shortlisted: to fix'], ['reject', 'Rejected']];

    let reelsDoc = null;
    let reviews = {};                // id → its private verdict (private_reviews.json item)
    let notPrivate = [];             // [{id, path, time}]: moved to the public Review with "Not private"
    let notes = {};                  // id → its open note (private_feedback.json)
    let fixes = {};                  // id → its latest handled fix note
    let agentSeen = '';
    let helper = null;               // null: not asked yet; true: the helper answered; false: it is not running
    let loadP = null;
    let listening = false;
    // what shows
    let part = lsGet(PART_KEY, 'review');
    let trip = lsGet(TRIP_KEY, 'all');
    let rootEl = null, partsEl = null, bannerEl = null, bodyEl = null;
    let headEl = null, chipsEl = null, listEl = null, moreEl = null;
    let list = [], rows = [], drawn = 0, focusAt = -1;
    let rv = null;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = text;
        return e;
    }
    function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
    // to the local helper, wherever it answers (reels-site.js)
    const ask = (path, opts) => (window.ReelsSite && ReelsSite.ask ? ReelsSite.ask(path, opts)
        : fetch(((window.ReelsSite && ReelsSite.api) || '') + path, opts));
    const R = () => window.PostsReview;
    const tripName = r => (R() ? R().tripName(r) : (r.trip || 'Other'));
    const fileName = p => String(p || '').split('/').pop();
    const fixTime = it => String(it.fixed_time || it.time || '');
    const starText = n => ReviewKit.starText(n);

    // ── which reels ──
    function overridden(r) { return notPrivate.some(o => o && (o.id === r.id || (!!o.path && o.path === r.path))); }
    const byList = r => !!r && r.private === true && !overridden(r);
    const markOf = r => (!!r && window.PostsQueue && PostsQueue.privateOf ? PostsQueue.privateOf(r.path) : null);
    function isPrivate(r) { return !!r && (byList(r) || !!markOf(r)); }
    // the paste box's check: a path (or its file name) of a reel private by the reel list (the mark is the queue's own)
    function isPrivatePath(path) {
        const name = fileName(path);
        const r = ((reelsDoc && reelsDoc.reels) || []).find(x => x.path === path) ||
            ((reelsDoc && reelsDoc.reels) || []).find(x => name && fileName(x.path) === name);
        return byList(r);
    }

    // ── the helper's files ──
    function take(doc) {
        const rvd = (doc && doc.reviews) || {};
        reviews = {};
        (rvd.items || []).forEach(it => { if (it && it.id) reviews[it.id] = it; });
        notPrivate = (rvd.not_private || []).filter(o => o && (o.id || o.path));
        const fb = (doc && doc.feedback) || {};
        notes = {};
        fixes = {};
        agentSeen = String(fb.agent_seen || '');
        (fb.items || []).forEach(it => {
            if (!it || !it.id) return;
            if (it.status === 'open') notes[it.id] = it;
            else if (it.status === 'handled' && it.kind !== 'keep' &&
                (!fixes[it.id] || fixTime(it) >= fixTime(fixes[it.id]))) fixes[it.id] = it;
        });
    }
    function tell() {
        try { document.dispatchEvent(new CustomEvent('reels:changed', { detail: 'private' })); } catch (e) { /* no DOM */ }
    }
    function load(force) {
        if (!loadP || force) {
            loadP = ask('/reels/private', { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
                .then(doc => { take(doc); helper = true; }, () => { helper = false; })
                .then(tell);
        }
        return loadP;
    }
    // one verdict (or undo / not_private) → {ok, error}
    function send(body) {
        if (!helper) return Promise.resolve({ ok: false, error: 'the local helper is not running' });
        return ask('/reels/private', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        }).then(r => r.json().then(doc => (r.ok ? (take(doc), { ok: true }) : { ok: false, error: doc.error || String(r.status) })))
            .catch(() => ({ ok: false, error: 'the local helper did not answer: open the Photo Map app again, then press the button once more' }))
            .then(res => { tell(); return res; });
    }
    // Private… on the public Review with stars or a note: a "keep" here (the stars and note never go to the public files)
    function keep(r, stars, note) {
        return send(Object.assign({ id: r.id, verdict: 'keep' }, stars ? { stars } : {}, note ? { note } : {}));
    }
    // Not private: the mark off (b) and / or the reel list's private overridden (a)
    function makePublic(r) {
        const pv = markOf(r);
        const first = byList(r) ? send({ id: r.id, not_private: true }) : Promise.resolve({ ok: true });
        return first.then(res => (res.ok && pv ? PostsQueue.undoPrivate(pv.path).then(() => res) : res));
    }

    // ── what has been decided ──
    // a shortlisted reel the agent has fixed since: back to judge (unless shortlisted again after the fix)
    function returned(v, fx) {
        if (!v || v.verdict !== 'shortlist' || !fx) return false;
        const at = Date.parse(v.time || ''), fixed = Date.parse(fx.fixed_time || '');
        return !(at && fixed && at > fixed);
    }
    // {verdict: keep | shortlist | reject, stars?, note?, reason?, time, fix?, implicit?} or null (to judge)
    function decision(r) {
        const v = reviews[r.id];
        const fx = fixes[r.id];
        if (v && !notes[r.id] && returned(v, fx)) return null;
        if (v) return Object.assign({}, v, fx ? { fix: fx } : {});
        const pv = markOf(r);
        if (pv) return Object.assign({ verdict: 'keep', note: pv.note || '', time: pv.time || '', implicit: true }, fx ? { fix: fx } : {});
        return null;
    }
    const isFixed = r => !!fixes[r.id];
    function pending(doc) {
        const reels = ((doc && doc.reels) || []).filter(r => r.path && isPrivate(r) && !decision(r));
        const newest = R() ? R().newestFirst : ((a, b) => String(b.delivered || '').localeCompare(String(a.delivered || '')));
        const sorted = reels.sort((a, b) => (isFixed(b) - isFixed(a)) ||
            (isFixed(a) && fixTime(fixes[b.id]).localeCompare(fixTime(fixes[a.id]))) || newest(a, b));
        return R() ? R().pairUp(sorted) : sorted;
    }
    const groupAt = k => GROUPS.findIndex(g => g[0] === k);
    function reviewed(doc) {
        return ((doc && doc.reels) || []).filter(r => r.path && isPrivate(r)).map(r => ({ r, d: decision(r) }))
            .filter(x => x.d).sort((a, b) => groupAt(a.d.verdict) - groupAt(b.d.verdict) ||
                String(b.d.time || '').localeCompare(String(a.d.time || '')));
    }
    // ready: the helper asked (answered or not) and the post queue's private marks loaded
    function ready() { return helper !== null && !!reelsDoc && !!window.PostsQueue && PostsQueue.counts().loaded; }
    function count() { return ready() ? pending(reelsDoc).length : null; }
    function reviewedCount() { return ready() ? reviewed(reelsDoc).length : null; }

    function verdictText(d) {
        if (d.verdict === 'public') return 'Not private: moved to the public Review';
        const stars = d.stars ? ' ' + starText(d.stars) : '';
        if (d.verdict === 'reject') return `Rejected: ${d.reason || 'No reason given'}`;
        if (d.verdict === 'shortlist') return `Shortlisted, to fix: ${d.note || '(no note)'}`;
        return SAID.keep + stars + (d.note ? ` · note: ${d.note}` : '') + (d.implicit ? ' (marked Private on Review)' : '');
    }
    const verdictCls = d => (d.verdict === 'reject' ? 'bad' : d.verdict === 'shortlist' ? 'warn' : d.verdict === 'public' ? 'wait' : 'ok');
    function whyPrivate(r) {
        if (byList(r)) return `Private by its folder or its label (${tripName(r)})`;
        const pv = markOf(r);
        return pv ? 'Private: you marked it on the public Review' : '';
    }

    // ── the panel ──
    function panel(doc) {
        reelsDoc = doc;
        rootEl = el('section', 'pq rvw prv');
        partsEl = el('div', 'reel-chips rvw-trips prv-parts');
        bannerEl = el('div', 'prv-banner');
        bodyEl = el('div', 'prv-body');
        rootEl.append(partsEl, bannerEl, bodyEl);
        bodyEl.appendChild(el('p', 'reels-how', 'Loading…'));
        if (!listening) {
            listening = true;
            document.addEventListener('keydown', onKey);
            document.addEventListener('reels:changed', onChanged);
        }
        const q = window.PostsQueue && !PostsQueue.counts().loaded ? PostsQueue.ready() : Promise.resolve();
        Promise.all([q, load(true)]).then(draw);
        return rootEl;
    }

    function live() { return !!rootEl && rootEl.isConnected; }

    function onChanged() {
        if (!live() || helper === null) return;
        paintParts();
        paintBanner();
        if (part === 'review') refreshRows();
        else rvDraw(false);
    }

    function draw() {
        if (!live()) return;
        paintParts();
        paintBanner();
        if (part === 'reviewed') drawReviewed(); else drawReview();
    }

    function paintParts() {
        partsEl.replaceChildren();
        const n = count(), m = reviewedCount();
        [['review', 'To review', n], ['reviewed', 'Reviewed', m]].forEach(([k, label, c]) => {
            const b = el('button', 'reel-chip' + (k === part ? ' active' : ''), c === null ? label : `${label} (${c})`);
            b.type = 'button';
            b.addEventListener('click', () => {
                if (k === part) return;
                part = k;
                lsSet(PART_KEY, k);
                if (window.ReelsSite) ReelsSite.stopPlaying();
                draw();
            });
            partsEl.appendChild(b);
        });
    }

    function paintBanner() {
        bannerEl.replaceChildren();
        if (helper === false) {
            bannerEl.appendChild(el('p', 'pq-status bad prv-down', 'The local helper (tools/reels_local.py) is not running, ' +
                'so your private verdicts can\'t be saved: the buttons are off until it runs again (relaunch the desktop ' +
                'app, or run serve.sh). Nothing is written anywhere else.'));
        }
    }

    // ── To review ──
    function keyHelp() {
        const p = el('p', 'reels-how rvw-keys');
        [['J', 'next'], ['↑', 'back'], ['Space', 'play'], ['K', 'Keep'], ['1–5', 'Keep with stars'],
         ['F', 'Keep + note'], ['S', 'Shortlist…'], ['R', 'Reject…']].forEach(([k, w]) => {
            p.append(el('kbd', '', k), document.createTextNode(' ' + w + '  '));
        });
        return p;
    }

    function drawReview() {
        bodyEl.replaceChildren();
        headEl = el('div', 'pq-h', 'To review');
        bodyEl.appendChild(headEl);
        bodyEl.appendChild(el('p', 'reels-how', 'Your private reels you haven\'t judged yet, newest first. Nothing on this ' +
            'tab can post a reel or put it in a queue. Keep: good, yours to keep; the stars (1–5) keep it too and say how ' +
            'good it is. Keep + note…: with a note on what works. Shortlist…: good, but something needs fixing (the note ' +
            'is required); the agent fixes it and it comes back here. Reject…: a hard no, why is optional. ' +
            'Not private… moves a reel to the public Review.'));
        bodyEl.appendChild(keyHelp());
        chipsEl = el('div', 'reel-chips rvw-trips');
        listEl = el('div', 'rvw-list');
        moreEl = el('div', 'rvw-more');
        bodyEl.append(chipsEl, listEl, moreEl);
        drawList();
    }

    function shown() {
        const all = pending(reelsDoc);
        return trip === 'all' ? all : all.filter(r => tripName(r) === trip);
    }

    function paintHead() {
        if (!headEl || !headEl.isConnected) return;
        const all = pending(reelsDoc), here = shown();
        headEl.textContent = `To review (${here.length}${trip !== 'all' ? ` of ${all.length}` : ''})`;
        chipsEl.replaceChildren();
        const per = new Map();
        all.forEach(r => per.set(tripName(r), (per.get(tripName(r)) || 0) + 1));
        const trips = [...per.keys()].sort();
        if (trip !== 'all' && !per.has(trip)) trips.push(trip);
        if (trips.length < 2 && trip === 'all') return;          // one folder: no filter needed
        [['all', `All (${all.length})`], ...trips.map(t => [t, `${t} (${per.get(t) || 0})`])].forEach(([k, label]) => {
            const c = el('button', 'reel-chip' + (k === trip ? ' active' : ''), label);
            c.type = 'button';
            c.addEventListener('click', () => { if (k !== trip) { trip = k; lsSet(TRIP_KEY, k); drawList(); } });
            chipsEl.appendChild(c);
        });
    }

    function drawList() {
        rows.forEach(row => { if (row.video) row.video.pause(); });
        list = shown();
        rows = [];
        drawn = 0;
        focusAt = -1;
        listEl.replaceChildren();
        if (!list.length) {
            listEl.appendChild(el('p', 'reels-empty', trip === 'all' ? 'No private reels to review.' : 'Nothing to review from this folder.'));
        }
        addPage();
        if (rows.length) setFocus(0, false);
        paintHead();
    }

    function addPage() {
        let added = 0;
        while (drawn < list.length && added < PAGE) {
            const r = list[drawn++];
            if (!isPrivate(r) || decision(r)) continue;          // judged (or moved) since the list was drawn
            const row = makeRow(r);
            rows.push(row);
            listEl.appendChild(row.el);
            paint(row);
            added++;
        }
        paintMore();
    }

    function paintMore() {
        if (!moreEl) return;
        const left = list.slice(drawn).filter(r => isPrivate(r) && !decision(r)).length;
        moreEl.replaceChildren();
        if (!left) return;
        const b = el('button', 'reels-mini pq-all', `Show ${Math.min(PAGE, left)} more (${left} left)`);
        b.type = 'button';
        b.addEventListener('click', () => addPage());
        moreEl.appendChild(b);
    }

    // the stars, worded for Keep (the shared buttons say Post)
    function keepStars(onPick, before, current) {
        const g = ReviewKit.stars(onPick, before, current);
        g.title = 'Keep, and how good it is (keys 1–5)';
        g.querySelectorAll('.rvw-star').forEach(b => { b.title = `Keep: ${b.dataset.n} of 5 (key ${b.dataset.n})`; });
        return g;
    }

    function video(r, onMissing, mine) {
        const v = R() && R().kit ? R().kit.video(r, onMissing) : el('video', 'rvw-video');
        v.addEventListener('play', () => {
            rows.forEach(x => { if (x.video && x.video !== v && !x.video.paused) x.video.pause(); });
            if (mine) mine(v);
        });
        return v;
    }

    function makeRow(r) {
        const row = { r, el: el('div', 'rvw-row prv-row'), state: null, busy: null, missing: null };
        row.el.tabIndex = -1;
        row.el.addEventListener('click', () => { const i = rows.indexOf(row); if (i !== focusAt) setFocus(i, false); });
        const full = el('div', 'rvw-full rvw-big');
        const box = el('div', 'rvw-player' + (r.aspect && r.aspect !== '9:16' ? ' wide' : ''));
        row.video = video(r, () => {
            row.missing = 'The video file isn\'t there any more (moved or deleted since the reel list was made).';
            paint(row);
        });
        box.appendChild(row.video);
        full.appendChild(box);
        const body = el('div', 'rvw-body');
        body.appendChild(R() && R().kit ? R().kit.titleEl('rvw-title', r) : el('div', 'rvw-title', r.title || r.id));
        const meta = [tripName(r), r.day_name || (r.day ? `Day ${r.day}` : null), r.kind_label, r.aspect,
            r.dur && window.ReelsSite ? ReelsSite.fmtDur(r.dur) : null].filter(Boolean);
        body.appendChild(el('div', 'reel-meta', meta.join(' · ')));
        if (r.song) body.appendChild(el('div', 'reel-meta', '♪ ' + r.song));
        if (r.delivered) {
            body.appendChild(el('div', 'reel-meta', 'Made ' + new Date(r.delivered + 'T00:00:00')
                .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })));
        }
        body.appendChild(el('div', 'pq-status wait', whyPrivate(r)));
        if (fixes[r.id] && R() && R().kit) body.appendChild(R().kit.fixBox(fixes[r.id]));
        const p = el('div', 'pq-path', r.path);
        p.title = r.path;
        body.appendChild(p);
        const acts = el('div', 'rvw-acts');
        const btn = (label, key, cls, title, fn) => {
            const b = el('button', 'reels-mini rvw-act ' + cls);
            b.type = 'button';
            b.title = title;
            b.append(document.createTextNode(label + (key ? ' ' : '')));
            if (key) b.appendChild(el('kbd', '', key));
            b.addEventListener('click', e => { e.stopPropagation(); setFocus(rows.indexOf(row), false); fn(); });
            acts.appendChild(b);
            return b;
        };
        btn('Keep', 'K', 'rvw-post prv-keep', 'Good: yours to keep, never posted', () => judge(row, { verdict: 'keep' }));
        acts.appendChild(keepStars(n => judge(row, { verdict: 'keep', stars: n }), () => setFocus(rows.indexOf(row), false)));
        btn('Keep + note…', 'F', 'rvw-post prv-keep', 'Keep it, with stars if you like and a note on what works or what to ' +
            'do differently in the next private reels', () => openNote(row, 'keep'));
        btn('Shortlist…', 'S', 'rvw-short', 'Good, but something needs fixing: say what (required); the agent fixes it ' +
            'and it comes back here', () => openNote(row, 'shortlist'));
        row.rejectSlot = el('div', 'rvw-reject');
        acts.appendChild(row.rejectSlot);
        row.reject = ReviewKit.reasonBox(row.rejectSlot, {
            reasons: REASONS,
            before: () => setFocus(rows.indexOf(row), false),
            onReject: reason => judge(row, { verdict: 'reject', reason })
        });
        btn('Not private…', '', 'prv-np', 'Move it to the public Review, where it can be posted like any reel',
            () => openNotPrivate(row, row.npSlot));
        row.npSlot = el('div', 'rvw-fbbox');
        row.fbSlot = el('div', 'rvw-fbbox');
        acts.append(row.npSlot, row.fbSlot);
        body.appendChild(acts);
        row.note = el('div', 'pq-status wait rvw-busy');
        body.appendChild(row.note);
        full.appendChild(body);
        row.full = full;
        row.slim = el('div', 'rvw-slim');
        row.el.append(full, row.slim);
        return row;
    }

    // Keep + note… (stars optional, note required) or Shortlist… (note required): the shared note box
    function openNote(row, mode, kept) {
        if (row.state || row.busy || !helper) return;
        const open = row.fbSlot.querySelector('textarea');
        if (open && row.fbMode === mode) { open.focus(); return; }
        row.fbMode = mode;
        const keepIt = mode === 'keep';
        ReviewKit.noteBox(row.fbSlot, {
            post: keepIt,
            kept,
            saveLabel: keepIt ? 'Keep with this note' : 'Shortlist with this note',
            placeholder: keepIt
                ? 'Your feedback (required): what works, what to do differently next time. Enter saves, Shift+Enter a new line, Esc cancels'
                : undefined,
            onCancel: () => row.el.focus(),
            onSave: (note, stars) => judge(row, Object.assign({ verdict: mode, note }, keepIt && stars ? { stars } : {}))
        });
        if (keepIt) {
            row.fbSlot.querySelectorAll('.rvw-star').forEach(b => { b.title = `${b.dataset.n} of 5`; });
        }
    }

    // Not private…: a plain confirmation line under the verdicts (never a browser dialog)
    function openNotPrivate(row, slot, after) {
        if ((row.state && !after) || row.busy || !helper) return;
        if (slot.firstChild) { slot.replaceChildren(); return; }
        const box = el('div', 'pq-reason prv-confirm');
        box.appendChild(el('div', 'reels-how', 'Move this reel to the public Review? There it can be posted like any reel, ' +
            'and it leaves this tab.'));
        const line = el('div', 'pq-reason-row');
        const yes = el('button', 'reels-mini rvw-fbsave', 'Yes, not private');
        yes.type = 'button';
        const no = el('button', 'reels-mini', 'Cancel');
        no.type = 'button';
        no.addEventListener('click', e => { e.stopPropagation(); slot.replaceChildren(); });
        yes.addEventListener('click', e => {
            e.stopPropagation();
            slot.replaceChildren();
            if (after) { after(); return; }
            row.busy = 'Moving it to the public Review…';
            paint(row);
            makePublic(row.r).then(res => {
                row.busy = null;
                if (!res.ok) row.missing = 'Not moved: ' + res.error + '.';
                refreshRows();
            });
        });
        line.append(yes, no);
        box.appendChild(line);
        ReviewKit.only(slot, () => slot.replaceChildren());      // one feedback box at a time (owner 2026-12-18)
        slot.appendChild(box);
    }

    function judge(row, body) {
        if (row.state || row.busy || !helper) return;
        row.busy = body.verdict === 'reject' ? 'Rejecting…' : body.verdict === 'shortlist' ? 'Saving the note…' : 'Keeping it…';
        row.missing = null;
        paint(row);
        send(Object.assign({ id: row.r.id }, body)).then(res => {
            row.busy = null;
            if (!res.ok) row.missing = 'Not saved: ' + res.error + '.';
            refreshRows();
            if (!res.ok && body.note) openNote(row, body.verdict, { note: body.note, stars: body.stars });   // never lost
        });
    }

    function paint(row) {
        const d = row.state;
        row.el.classList.toggle('decided', !!d);
        row.full.hidden = !!d;
        row.slim.hidden = !d;
        row.note.textContent = row.busy || row.missing || '';
        row.el.querySelectorAll('.rvw-act, .pq-reject-btn').forEach(b => { b.disabled = !!row.busy || !helper; });
        if (!d) return;
        if (row.video && !row.video.paused) row.video.pause();
        row.slim.replaceChildren();
        if (row.r.cover) {
            const img = el('img', 'rvw-thumb');
            img.src = row.r.cover;
            img.alt = '';
            img.loading = 'lazy';
            img.addEventListener('error', () => img.remove());
            row.slim.appendChild(img);
        }
        const txt = el('div', 'rvw-slim-text');
        txt.appendChild(el('div', 'pq-title', row.r.title || row.r.id));
        txt.appendChild(el('div', 'pq-status ' + verdictCls(d), '✓ ' + verdictText(d) + (row.busy ? ' · ' + row.busy : '')));
        row.slim.appendChild(txt);
        if (d.verdict !== 'public' && !d.implicit) {
            const u = el('button', 'reels-mini', 'Undo');
            u.type = 'button';
            u.disabled = !!row.busy || !helper;
            u.title = 'Take the verdict back: back to judge';
            u.addEventListener('click', e => {
                e.stopPropagation();
                row.busy = 'Undoing…';
                paint(row);
                send({ id: row.r.id, undo: true }).then(res => {
                    row.busy = null;
                    if (!res.ok) row.missing = 'Not undone: ' + res.error + '.';
                    refreshRows();
                });
            });
            row.slim.appendChild(u);
        }
    }

    function setFocus(i, scroll) {
        if (i < 0 || i >= rows.length) return;
        if (focusAt >= 0 && rows[focusAt]) rows[focusAt].el.classList.remove('focus');
        focusAt = i;
        rows[i].el.classList.add('focus');
        if (scroll) rows[i].el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function step(dir, play) {
        let i = focusAt;
        for (;;) {
            i += dir;
            if (i >= rows.length && dir > 0 && drawn < list.length) addPage();
            if (i < 0 || i >= rows.length) return false;
            if (!rows[i].state) break;
        }
        setFocus(i, true);
        if (play && rows[i].video) rows[i].video.play().catch(() => {});
        return true;
    }

    function refreshRows() {
        if (!live() || part !== 'review' || !listEl) return;
        rows.forEach((row, i) => {
            const before = row.state;
            const d = isPrivate(row.r) ? decision(row.r) : { verdict: 'public' };
            row.state = d;
            paint(row);
            // the reel looked at was just judged: on to the next, playing (as on the public Review)
            if (!before && d && i === focusAt) step(1, true);
        });
        paintHead();
        paintMore();
    }

    function onKey(e) {
        if (!live() || part !== 'review' || e.metaKey || e.ctrlKey || e.altKey) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        const k = e.key;
        if (k === 'j' || k === 'J' || k === 'ArrowDown') { e.preventDefault(); if (focusAt < 0) setFocus(0, true); else step(1, false); return; }
        if (k === 'ArrowUp') { e.preventDefault(); step(-1, false); return; }
        const row = rows[focusAt];
        if (!row || row.state) return;
        if (k === ' ' && t && t.tagName !== 'BUTTON' && t.tagName !== 'VIDEO') {
            e.preventDefault();
            if (row.video.paused) row.video.play().catch(() => {}); else row.video.pause();
        } else if (k === 'k' || k === 'K') { e.preventDefault(); judge(row, { verdict: 'keep' }); }
        else if (k >= '1' && k <= '5') { e.preventDefault(); judge(row, { verdict: 'keep', stars: +k }); }
        else if (k === 'f' || k === 'F') { e.preventDefault(); openNote(row, 'keep'); }
        else if (k === 's' || k === 'S') { e.preventDefault(); openNote(row, 'shortlist'); }
        else if (k === 'r' || k === 'R') { e.preventDefault(); if (helper) row.reject.open(); }
    }

    // ── Reviewed ──
    function drawReviewed() {
        bodyEl.replaceChildren();
        rv = { sig: null, kind: lsGet(KIND_KEY, 'all'), items: [], drawn: 0 };
        if (!['all', ...GROUPS.map(g => g[0])].includes(rv.kind)) rv.kind = 'all';
        rv.head = el('div', 'pq-h', 'Reviewed');
        const fb = el('button', 'reels-export-btn rvd-agent', 'Feedback to agent');
        fb.type = 'button';
        fb.title = 'Copy your private reels\' verdicts (file paths, stars, notes, reasons) with their own instructions: ' +
            'never post them, never in a queue or schedule, never public taste';
        const said = el('span', 'pq-status ok rvd-agent-said');
        fb.addEventListener('click', () => {
            const items = reviewed(reelsDoc);
            const n = items.length;
            ReviewKit.copy(agentText(items), said, `Copied ${n} private reel${n === 1 ? '' : 's'} with instructions: paste it to your agent.`);
        });
        const bar = el('div', 'rvd-agentbar');
        bar.append(fb, said);
        rv.kinds = el('div', 'reel-chips rvw-trips');
        rv.list = el('div', 'rvw-list');
        rv.more = el('div', 'rvw-more');
        bodyEl.append(rv.head, el('p', 'reels-how', 'Every private reel you have judged, by verdict, last judged first. ' +
            'Change a kept reel\'s stars or note here; Undo sends a reel back to To review. None of these is ever posted.'),
            bar, rv.kinds, rv.list, rv.more);
        rvDraw(true);
    }

    function rvDraw(force) {
        if (!rv || !rv.list || !rv.list.isConnected) return;
        const all = reviewed(reelsDoc);
        const sig = JSON.stringify([all.map(x => [x.r.id, x.d.verdict, x.d.stars, x.d.note, x.d.reason, x.d.time,
            x.d.fix && x.d.fix.fixed_time]), helper]);
        if (!force && sig === rv.sig) return;
        rv.sig = sig;
        const rated = all.filter(x => x.d.stars);
        rv.head.textContent = `Reviewed (${all.length})` + (rated.length
            ? ` · ${rated.length} rated, average ${(rated.reduce((a, x) => a + x.d.stars, 0) / rated.length).toFixed(1)} ★` : '');
        rv.kinds.replaceChildren();
        [['all', 'All'], ...GROUPS].forEach(([k, label]) => {
            const n = k === 'all' ? all.length : all.filter(x => x.d.verdict === k).length;
            if (k !== 'all' && !n && k !== rv.kind) return;
            const c = el('button', 'reel-chip' + (k === rv.kind ? ' active' : ''), `${label} (${n})`);
            c.type = 'button';
            c.addEventListener('click', () => { if (k !== rv.kind) { rv.kind = k; lsSet(KIND_KEY, k); rvDraw(true); } });
            rv.kinds.appendChild(c);
        });
        rv.items = rv.kind === 'all' ? all : all.filter(x => x.d.verdict === rv.kind);
        rv.drawn = 0;
        rv.list.replaceChildren();
        if (!rv.items.length) rv.list.appendChild(el('p', 'reels-empty', all.length ? 'Nothing with this verdict.' : 'No private reel judged yet.'));
        rvMore();
    }

    function rvMore() {
        const next = rv.items.slice(rv.drawn, rv.drawn + RV_PAGE);
        next.forEach((x, n) => {
            const prev = rv.items[rv.drawn + n - 1];
            if (!prev || prev.d.verdict !== x.d.verdict) {
                const g = GROUPS.find(gg => gg[0] === x.d.verdict);
                const k = rv.items.filter(y => y.d.verdict === x.d.verdict).length;
                rv.list.appendChild(el('div', 'pq-h prv-group prv-group-' + x.d.verdict, `${g ? g[1] : x.d.verdict} (${k})`));
            }
            rv.list.appendChild(rvRow(x));
        });
        rv.drawn += next.length;
        rv.more.replaceChildren();
        const left = rv.items.length - rv.drawn;
        if (left > 0) {
            const b = el('button', 'reels-mini pq-all', `Show ${Math.min(RV_PAGE, left)} more (${left} left)`);
            b.type = 'button';
            b.addEventListener('click', rvMore);
            rv.more.appendChild(b);
        }
    }

    function fmtJudged(t) {
        const x = new Date(t || '');
        return isNaN(x) ? null : 'Judged ' + x.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }

    function rvRow(x) {
        const { r, d } = x;
        const row = el('div', 'rvw-row rv-row prv-row');
        const top = el('div', 'rv-top');
        if (r.cover) {
            const img = el('img', 'rv-thumb');
            img.src = r.cover;
            img.alt = '';
            img.loading = 'lazy';
            img.addEventListener('error', () => img.remove());
            top.appendChild(img);
        }
        const txt = el('div', 'rvw-slim-text');
        txt.appendChild(R() && R().kit ? R().kit.titleEl('pq-title', r) : el('div', 'pq-title', r.title || r.id));
        txt.appendChild(el('div', 'reel-meta', [tripName(r), r.kind_label, r.aspect,
            r.dur && window.ReelsSite ? ReelsSite.fmtDur(r.dur) : null, fmtJudged(d.time)].filter(Boolean).join(' · ')));
        const p = el('div', 'pq-path', r.path);
        p.title = r.path;
        txt.appendChild(p);
        txt.appendChild(el('div', 'pq-status ' + verdictCls(d), verdictText(d)));
        if (d.fix && R() && R().kit) txt.appendChild(R().kit.fixBox(d.fix));
        const busy = el('div', 'pq-status wait rvw-busy');
        txt.appendChild(busy);
        top.appendChild(txt);
        const acts = el('div', 'rv-acts');
        const off = !helper;
        const done = res => { busy.textContent = res.ok ? '' : 'Not saved: ' + res.error + '.'; if (res.ok) rvDraw(true); };
        let slot = null;
        if (d.verdict === 'keep') {
            const g = keepStars(n => { busy.textContent = 'Saving the stars…'; keep(r, n, d.note).then(done); }, null, d.stars);
            g.querySelectorAll('button').forEach(b => { b.disabled = off; });
            acts.appendChild(g);
            const nb = el('button', 'reels-mini', d.note ? 'Change note…' : 'Note…');
            nb.type = 'button';
            nb.disabled = off;
            slot = el('div', 'rvw-fbbox');
            nb.addEventListener('click', () => {
                if (slot.firstChild) { slot.replaceChildren(); return; }
                const ta = ReviewKit.noteBox(slot, {
                    saveLabel: 'Save the note',
                    placeholder: 'Your feedback on this private reel. Enter saves, Shift+Enter a new line, Esc cancels',
                    onSave: note => { busy.textContent = 'Saving…'; keep(r, d.stars, note).then(done); }
                });
                if (d.note) { ta.value = d.note; ta.dispatchEvent(new Event('input')); }
            });
            acts.appendChild(nb);
        }
        const play = el('button', 'reels-mini', 'Play');
        play.type = 'button';
        let player = null;
        play.addEventListener('click', () => {
            if (player) { player.remove(); player = null; play.textContent = 'Play'; return; }
            player = el('div', 'rvw-player rv-player' + (r.aspect && r.aspect !== '9:16' ? ' wide' : ''));
            const v = video(r, () => { busy.textContent = 'The video file isn\'t there any more.'; });
            player.appendChild(v);
            row.appendChild(player);
            play.textContent = 'Close';
            v.play().catch(() => {});
        });
        acts.appendChild(play);
        if (!d.implicit) {
            const u = el('button', 'reels-mini', 'Undo');
            u.type = 'button';
            u.disabled = off;
            u.title = 'Take the verdict back: the reel goes back to To review';
            u.addEventListener('click', () => { u.disabled = true; busy.textContent = 'Undoing…'; send({ id: r.id, undo: true }).then(done); });
            acts.appendChild(u);
        }
        const npSlot = el('div', 'rvw-fbbox');
        const np = el('button', 'reels-mini prv-np', 'Not private…');
        np.type = 'button';
        np.disabled = off;
        np.title = 'Move it to the public Review, where it can be posted like any reel';
        np.addEventListener('click', () => openNotPrivate({ r }, npSlot, () => {
            busy.textContent = 'Moving it to the public Review…';
            makePublic(r).then(done);
        }));
        acts.appendChild(np);
        top.appendChild(acts);
        row.appendChild(top);
        row.appendChild(npSlot);
        if (slot) row.appendChild(slot);
        return row;
    }

    // "Feedback to agent" for the private reels: built from the page's state at the click, with its own instructions.
    // What is new is counted from private_feedback.json's "agent_seen" (the copy time the agent writes back).
    function agentText(items, seen, now) {
        if (seen === undefined) seen = agentSeen;
        const copied = (now ? new Date(now) : new Date()).toISOString();
        const s = new Date(seen).getTime();
        const isNew = x => isNaN(s) || new Date(x.d.time || '').getTime() > s;
        const fmt = t => { const x = new Date(t || ''); return isNaN(x) ? '' : x.toISOString().slice(0, 10); };
        const line = (x, extra) => `- ${x.r.path}\n  ${extra}` + (fmt(x.d.time) ? ` (${fmt(x.d.time)})` : '') +
            (!isNaN(s) && isNew(x) ? ' [NEW]' : '');
        const short = items.filter(x => x.d.verdict === 'shortlist');
        const rej = items.filter(x => x.d.verdict === 'reject');
        const kept = items.filter(x => x.d.verdict === 'keep')
            .sort((a, b) => (b.d.stars || 0) - (a.d.stars || 0) || (b.d.note ? 1 : 0) - (a.d.note ? 1 : 0));
        const file = '~/Documents/Projects/geotag-photos/web/phone/reels/private_feedback.json';
        const out = [
            '# PRIVATE reel feedback (Posts ▸ Reels ▸ Private, copied ' + copied.slice(0, 16).replace('T', ' ') + ')',
            '',
            'You are the reel editor working in ~/Documents/Projects/video-editor (read its AGENTS.md and your memory ' +
            'first). Below is my feedback on my PRIVATE reels: reels that are mine to keep. Act on it:',
            '',
            '1. SHORTLISTED = good, but fix exactly what my note says and keep everything else as it is. Before changing a ' +
            'reel, look up my earlier notes on that same reel (the note\'s "history") and apply them too. Re-render it to ' +
            'the same path (move the old file to the archive, never delete it), check the new one on its frames yourself, ' +
            `then in ${file} give its note "status": "handled", "fixed": "<what you changed, one plain sentence>" and ` +
            '"fixed_time": "<ISO time>" (keep every other field, including "history") so it comes back to my Private ▸ ' +
            'To review marked with my note and your fix. A private reel I have not judged yet that you changed because ' +
            'of a note on another one: add an item {"id", "path", "title", "trip", "kind": "carried", "from": "<id of ' +
            'the reel the note was on>", "note": "<that note>", "status": "handled", "fixed", "fixed_time"} to the same file.',
            '2. REJECTED = a hard no. Never re-make or delete them. Read the reasons as my taste for private reels.',
            '3. KEPT = good (stars say how good, 5 = best): never change those reels. Look at the 4–5 star ones (their ' +
            'footage, pace, song, length) and make more private reels like them. A note on a kept reel is taste for the ' +
            'next private reels.',
            '4. ALL OF THESE ARE PRIVATE: never post them, never put them in any queue or schedule (the post queue, the ' +
            'Instagram bot, TikTok, rednote), never list them in public feedback, and never use them as taste for my ' +
            'public reels. Their files stay where they are.',
            '5. When you want me to look at something, give me its full file path on its own line. Tell me in plain ' +
            'words, reel by reel, what you did, and anything you could not do.',
            `6. When you have acted on this (or written down what has to wait), set "agent_seen": "${copied}" at the top ` +
            `level of ${file}, beside "items" (exactly this time, not the time you finish). My next copy then marks only ` +
            'what I judged after it as [NEW].',
            ''
        ];
        const section = (title, xs, text) => {
            out.push(`## ${title}`);
            if (!xs.length) out.push('(none)');
            xs.forEach(x => out.push(line(x, text(x))));
            out.push('');
        };
        section(`Shortlisted: fix these (${short.length})`, short, x => 'Fix: ' + (x.d.note || '(no note given: ask me)'));
        section(`Rejected (${rej.length})`, rej, x => 'Why: ' + (x.d.reason || 'No reason given'));
        section(`Kept: the good ones, make more like these (${kept.length}, best first)`, kept,
            x => (x.d.stars ? `${x.d.stars}/5 stars` : 'Kept, no stars') + (x.d.note ? '. Note: ' + x.d.note : ''));
        return out.join('\n').replace(/\n+$/, '') + '\n';
    }

    function setDoc(doc) { reelsDoc = doc; return load(); }

    return { panel, setDoc, load, isPrivate, isPrivatePath, decision, pending, reviewed, count, reviewedCount, ready,
        agentText, keep, makePublic, take, helperUp: () => helper };
})();
