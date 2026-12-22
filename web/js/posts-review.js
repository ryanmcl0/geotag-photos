/*
 * Posts ▸ Reels ▸ Review ▸ To review (localhost only, owner 2026-11-14: "one to control the approvals and the rejects
 * and the feedback"). The reels he has not judged yet, one under the other, to go through here instead of typing
 * verdicts into a chat session.
 *
 * Which reels: every reel in web/phone/reels/reels.json (the video project's reel_site.py) with no decision yet: not
 * in the post queue, not on the shortlist, not on the reject list (posts-queue.js decisionOf: by its file path, else
 * its file name) and not ticked Posted on the Profile list. Newest first (the day it was delivered), with a trip
 * filter (remembered in this browser).
 *
 * The three verdicts are the post queue's own, so there is one state ("reel_queue" / "reel_rejects" in the Posts
 * document, posts-queue.js): Post = into the post queue (as if its path were pasted there), Shortlist = onto the
 * shortlist, Reject… = the reject list's reason picker (quick reasons and his own words). A judged reel folds into one
 * line with what was decided and Undo (Remove from the queue / the shortlist, or the reject list's Undo), and the next
 * reel comes up. Keys, while this section shows and no text box has the cursor: J or ↓ the next reel, K or ↑ the one
 * before, Space play / pause, P Post, S Shortlist, R Reject… (Enter in the reason box rejects, Esc cancels).
 *
 * What the three mean (owner 2026-11-14: "reject button is hard reject with optional feedback. shortlist button is
 * like its good but needs smth fixed and then requires feedback. post is good to go as is"):
 *   Post       good to go as it is.
 *   Shortlist  good, but something needs fixing: S opens a text box and the note is REQUIRED (Enter saves, Shift+Enter
 *              a new line, Esc cancels). The reel goes onto the shortlist and the note is kept on this Mac by the
 *              local helper (POST /reels/feedback → web/phone/reels/reel_feedback.json) for the reel builders to act
 *              on; the folded line shows it. Undo takes the reel off the shortlist and withdraws the note.
 *   Reject…    a hard reject; the reason is optional ("No reason given" when nothing is written).
 *   Post + note  F (owner 2026-11-14: "if I type F it also counts as post and also lets me provide a star rating
 *              but also lets me provide new feedback even if it's counted as post"): a box with stars (optional) and
 *              a note (required). Saved = the note (kind "post": feedback for the next reels, the reel itself stays
 *              as it is), the stars, then into the post queue. Undo takes all three back.
 *   ★1–★5      (owner 2026-11-14: "as well as p for post i want to be able to give a 1-5 star rating. those count as
 *              'post'"): Post with how good it is. Keys 1–5. The stars are kept by the local helper (POST /reels/rating
 *              → web/phone/reels/reel_ratings.json) for the reel builders to learn from; Undo withdraws them too.
 *
 * Fixed, to recheck (owner 2026-11-16: "put everything that's been fixed back into the review queue and I'll recheck
 * it. And it should be marked with what the feedback was and what's been fixed"). The video project fixes a
 * shortlisted reel, re-renders it to the same path and sets its note in reel_feedback.json to "status": "handled" with
 * "fixed" (what changed, in a plain sentence) and "fixed_time". Such a reel is undecided again (its shortlist line is
 * ignored, like Business ▸ Review's handled shortlist) and comes back to judge, first in the list, with "Your note: …"
 * and "Fixed: …" on its card. A reel he has not judged that was changed because of a note on ANOTHER reel gets an item
 * "kind": "carried", "from": <that reel's id> ("Changed after your note on <its title>: …", "What changed: …"). The
 * chip "Fixed, to recheck (N)" shows only those. Post / stars / Post + note take the old shortlist line away first (a
 * reel on the shortlist can't be queued); Shortlist… again writes a new open note and the helper keeps the fixed round
 * in the item's "history"; Reject… as usual. Reviewed shows the same two lines on the reel.
 *
 * Reviewed also replaces the old Queue page (owner 2026-11-15): Post puts a reel in the post queue, the bot's schedule is
 * made from those, and this page shows it (the spread slider, the schedule table, each posted reel's planned time).
 * "Feedback to agent" copies the shortlisted and rejected reels (paths, notes, reasons) and the notes on posted reels,
 * with a prompt and instructions, for him to paste to an AI agent. No private reel is ever in it (Reels ▸ Private has
 * its own).
 *
 * Two more places a reel can go (owner 2026-12-03, posts-queue.js has the state):
 *   For the vlog…  "Post later, with the vlog": approved like Post (stars optional) but HELD, kept out of the daily
 *              schedule until he releases it once the long video is out. Any reel, not only vlog cuts. A shortlisted
 *              reel can carry the mark too ("Saved for a vlog" on its line): when it comes back fixed, its Post is held.
 *   Private…   his to keep: never posted, never in the bot's queue, not on the reject list (so it teaches no
 *              "rejected" taste). Stars and a note are optional (owner 2026-12-11: "private should still allow for
 *              feedback and stars rating"): the same box as Post + note…. Since 2026-12-12 (owner: "all private reels
 *              go to a separate tab … private and public will be completely separated") the reel moves to Reels ▸
 *              Private (posts-private.js): the mark is reel_queue.private as before, but the stars and the note go to
 *              that tab's local-only files (a "keep" verdict, through the local helper), never to reel_ratings.json,
 *              reel_feedback.json or the Posts document.
 * Reviewed has a chip "Saved for a vlog (N)" (every held reel that is not a vlog cut, and the marked reels still on the
 * shortlist; Release one, or Release all).
 *
 * Maybe  M (owner 2026-12-22: "a new button too called Maybe which goes into a separate pool (not to post) that ill
 * consider and save for later"): not decided. The reel leaves this list for Reels ▸ Maybe (reel_queue.maybe): never
 * posted, never offered by the bot, no taste for the reel builders either way. That section is this same list over the
 * Maybe pool (panel(doc, 'maybe')): a verdict there takes the reel out of it, "Back to Review" sends it back here.
 *
 * Private reels are not this list's business (2026-12-12): a reel private by the one rule (PostsPrivate.isPrivate: its
 * reels.json record says "private": true, or he marked it Private…) is never in To review, Reviewed, the counts or
 * "Feedback to agent" here; it is judged on Reels ▸ Private, with no Post.
 *
 * Where it is posted (owner 2026-12-11 01:35, about talking-to-camera reels he is more confident posting only on TikTok
 * and rednote: "All platforms", the default = Post, or "TikTok + rednote only, no Instagram"):
 *   TikTok + rednote only…  beside For the vlog…: the note box of Post + note…, stars AND note optional (owner
 *              2026-12-18: "if i click tiktok rednote only i can still provide written feedback"; a note is kept like
 *              Post + note's, kind "post": taste for the next reels, the reel itself stays as it is): approved like Post
 *              (into the post queue) with the mark reel_queue.no_instagram (posts-queue.js setNoInstagram), so the Mac
 *              never hands it to the Instagram bot and the TikTok / rednote sessions post it (video-editor
 *              tools/reelbot/crosspost.py lists it under NOT ON INSTAGRAM). The mark stays through the fix loop; Undo
 *              takes it off with the verdict.
 * On Reviewed its line says "Post: TikTok + rednote only (not Instagram)", the chip "TikTok + rednote only (N)" shows
 * them, and "All platforms" takes the mark off (it then joins the Instagram schedule as usual). Feedback to agent lists
 * them in their own section.
 *
 * Platform chips (owner 2026-12-11): each Reviewed row shows where the reel stands on Instagram, TikTok and rednote
 * (posts-platforms.js, from the local-only web/phone/reels/platforms.json; no file = no chips).
 *
 * Posts ▸ Reels ▸ Reviewed (reviewedPanel, owner 2026-11-14: "another tab for reviewed which tracks everything that
 * i've already reviewed and given feedback"): every reel judged, last judged first, with its verdict, stars, note or
 * reason; filter by verdict and trip; play it; change the stars of a posted one; Undo sends it back to Review.
 *
 * Hundreds of reels: a page of 12 at a time ("Show 12 more", or moving past the last one), each video
 * preload="none" with its cover as the poster, so nothing loads until it is played. Videos stream from the local
 * helper like the reel cards (reels-site.js mediaUrl), falling back to the dev server's copy.
 */
window.PostsReview = (function () {
    'use strict';

    const PAGE = 12;
    const TRIP_KEY = 'reels_review_trip';
    let reelsDoc = null;
    let mode = 'review';             // which list the panel shows: 'review' (To review) or 'maybe' (the Maybe pool)
    const keyOf = k => (mode === 'maybe' ? k + '_maybe' : k);      // each list remembers its own filters
    let trip = lsGet(TRIP_KEY, 'all');
    let list = [];                   // the reels still to judge when the list was drawn (for this filter), in order
    let rows = [];                   // the rows drawn: {r, el, full, slim, video, state, busy}
    let drawn = 0;                   // how many of list have been offered as rows
    let focusAt = -1;
    let rootEl = null;
    let listEl = null;
    let headEl = null;
    let downEl = null;               // the "can't be saved right now" line
    let chipsEl = null;
    let leftEl = null;      // the floating 'N left' badge (owner 2026-11-15: stays put while scrolling)
    // the vlog reels by day (owner 2026-11-15: "a way in the review tab … to see these vlog reels per day", posted in
    // the week after the long-form video): kind all | vlog, and the day picked ('all' or "<trip>|<day>")
    const KIND_KEY = 'reels_review_kind';
    const VDAY_KEY = 'reels_review_vday';
    let kindSel = lsGet(KIND_KEY, 'all');
    let vday = lsGet(VDAY_KEY, 'all');
    let typeEl = null;
    let daysEl = null;
    let moreEl = null;
    let listening = false;
    let notes = {};                  // reel id → its open feedback note (reel_feedback.json's item)
    let fixes = {};                  // reel id → its latest handled note, the video project's fix ("fixed" says what)
    let notesP = null;
    let agentSeen = '';              // reel_feedback.json's "agent_seen": feedback judged up to then has been acted on by the agent
    let ratings = {};                // reel id → {stars, time} (reel_ratings.json's item)
    let ratingsP = null;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = text;
        return e;
    }
    function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }

    // ── which reels ──
    // the trip as he named its delivery folder (…/Short Form Content/<trip>/…), else the manifest's trip key
    function tripName(r) {
        const m = /\/Short Form Content\/([^/]+)\//.exec(r.path || '');
        return m ? m[1] : (r.trip || 'Other');
    }
    const isVlog = r => r.kind === 'vlog_cut';
    // who edited the reel, where the reel list says so (the video project's reel_site.py, a folder's
    // reel_labels.json): 'ai' | 'machine' (owner 2026-11-20: "make it clear on my posts review page which ones
    // these are and ensure they are categorised"); a pair = the reels of one folder to compare with each other
    const MADE = { ai: 'AI-edited', machine: 'Machine-only' };
    const madeOf = r => (MADE[r.made] ? r.made : null);
    const pairKey = r => (r.pair ? `${tripName(r)}|${r.pair}` : null);
    // the title with the "AI-edited" / "Machine-only" badge in front of it
    function titleEl(cls, r) {
        const t = el('div', cls);
        const m = madeOf(r);
        if (m) t.appendChild(el('span', 'rvw-made rvw-made-' + m, r.made_label || MADE[m]));
        t.appendChild(document.createTextNode(r.title || r.id));
        return t;
    }
    // a pair's reels next to each other, at the place of the first of them; the AI-edited one first, then by title
    function pairUp(reels) {
        const groups = new Map();
        reels.forEach(r => { const k = pairKey(r); if (k) groups.set(k, (groups.get(k) || []).concat([r])); });
        const out = [];
        const done = new Set();
        reels.forEach(r => {
            const k = pairKey(r);
            if (!k) { out.push(r); return; }
            if (done.has(k)) return;
            done.add(k);
            out.push(...groups.get(k).slice().sort((a, b) => (madeOf(a) === 'ai' ? 0 : 1) - (madeOf(b) === 'ai' ? 0 : 1) ||
                String(a.title || a.id).localeCompare(String(b.title || b.id))));
        });
        return out;
    }
    const dayKey = r => `${tripName(r)}|${r.day || 0}`;
    function dayLabel(k, oneTrip) {
        const [t, d] = k.split('|');
        const day = +d ? `Day ${d}` : 'No day';
        return oneTrip ? day : `${t} · ${day}`;
    }
    // vlog reels in trip and day order (the day's story order), not newest first
    function byDay(a, b) {
        return tripName(a).localeCompare(tripName(b)) || (a.day || 0) - (b.day || 0) || String(a.path).localeCompare(String(b.path));
    }

    // ── feedback notes (the local helper keeps them) ──
    // to the local helper, wherever it answers (reels-site.js)
    const ask = (path, opts) => (window.ReelsSite && ReelsSite.ask ? ReelsSite.ask(path, opts)
        : fetch(((window.ReelsSite && ReelsSite.api) || '') + path, opts));
    // said under a verdict that could not be saved; the page finds the helper again by itself (reels-site.js)
    const NO_HELPER = 'The local helper did not answer: open the Photo Map app again, then press the button once more ' +
        '(no need to reload this page; a note you wrote is still in its box).';
    const fixTime = it => String(it.fixed_time || it.time || '');
    function takeNotes(doc) {
        notes = {};
        fixes = {};
        agentSeen = String((doc && doc.agent_seen) || '');
        ((doc && doc.items) || []).forEach(it => {
            if (!it || !it.id) return;
            if (it.status === 'open') notes[it.id] = it;
            // a fix the video project made (a note on a posted reel is taste for the next reels, nothing to recheck)
            else if (it.status === 'handled' && it.kind !== 'post' &&
                (!fixes[it.id] || fixTime(it) >= fixTime(fixes[it.id]))) fixes[it.id] = it;
        });
    }
    function loadNotes() {
        if (!notesP) {
            notesP = ask('/reels/feedback', { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null)).then(takeNotes).catch(() => {});
        }
        return notesP;
    }
    // the notes and stars again from the helper (the agent writes its fixes and "agent_seen" there while the page is
    // open); an answer that fails leaves what the page has
    function refreshJudged() {
        const get = (u, take) => ask(u, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null))
            .then(doc => { if (doc) take(doc); }).catch(() => {});
        return Promise.all([get('/reels/feedback', takeNotes), get('/reels/ratings', takeRatings)]);
    }
    // {id, note} saves the reel's note, {id, undo: true} withdraws it → true when the helper took it
    function sendNote(body) {
        return ask('/reels/feedback', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        }).then(r => (r.ok ? r.json() : null)).then(doc => { if (doc) takeNotes(doc); return !!doc; }).catch(() => false);
    }

    // ── stars (the local helper keeps them too) ──
    function takeRatings(doc) {
        ratings = {};
        const items = (doc && doc.items) || {};
        Object.keys(items).forEach(id => {
            const it = items[id];
            if (it && it.stars >= 1 && it.stars <= 5) ratings[id] = it;
        });
    }
    function loadRatings() {
        if (!ratingsP) {
            ratingsP = ask('/reels/ratings', { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null)).then(takeRatings).catch(() => {});
        }
        return ratingsP;
    }
    // {id, stars} rates the reel, {id, undo: true} withdraws it → true when the helper took it
    function sendRating(body) {
        return ask('/reels/rating', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        }).then(r => (r.ok ? r.json() : null)).then(doc => { if (doc) takeRatings(doc); return !!doc; }).catch(() => false);
    }
    const starText = n => ReviewKit.starText(n);

    // a shortlisted reel the video project has fixed since: back to judge, unless it went onto the shortlist again
    // after the fix (pasted on the Queue page)
    function returned(d0, fx) {
        if (!d0 || d0.kind !== 'shortlist' || !fx) return false;
        const added = Date.parse(d0.added || ''), fixed = Date.parse(fx.fixed_time || '');
        return !(added && fixed && added > fixed);
    }

    // what has been decided about a reel, or null; a reel with a fix on record carries it as d.fix (for Reviewed)
    function decision(r) {
        const d = decided(r);
        return d && fixes[r.id] ? Object.assign({}, d, { fix: fixes[r.id] }) : d;
    }
    function decided(r) {
        const d0 = window.PostsQueue ? PostsQueue.decisionOf(r.path) : null;
        if (!notes[r.id] && returned(d0, fixes[r.id])) return null;
        const d = d0 && (d0.kind === 'queue' || d0.kind === 'posted') && ratings[r.id]
            ? Object.assign({}, d0, { stars: ratings[r.id].stars, rated: ratings[r.id].time }) : d0;
        if (d) return ((d.kind === 'shortlist' || d.kind === 'queue' || d.kind === 'posted') && notes[r.id])
            ? Object.assign({}, d, { note: notes[r.id].note, noted: notes[r.id].time }) : d;
        if (notes[r.id] && notes[r.id].kind !== 'post') return { kind: 'shortlist', at: r.path, note: notes[r.id].note, noteOnly: true };
        const st = window.ReelsSite && ReelsSite.state();
        if (st && st.posted && st.posted[r.id]) return { kind: 'posted', profile: true, when: st.posted[r.id] };
        return null;
    }

    // a private reel (Reels ▸ Private, posts-private.js): never in this list, its counts or its agent text. Without that
    // module (the tests) the same rule from what is here: the reel list's "private", or the Private mark
    const isPriv = r => (window.PostsPrivate ? PostsPrivate.isPrivate(r)
        : !!r && (r.private === true || !!(window.PostsQueue && PostsQueue.privateOf && PostsQueue.privateOf(r.path))));

    // newest first: the day delivered, then trip, day and name so a batch stays together
    function newestFirst(a, b) {
        return String(b.delivered || '').localeCompare(String(a.delivered || '')) ||
            tripName(a).localeCompare(tripName(b)) || (a.day || 0) - (b.day || 0) || String(a.id).localeCompare(String(b.id));
    }

    // a reel back from a fix (or changed after a note on another reel) to recheck
    const isFixed = r => !!fixes[r.id];

    // the fixed ones first (latest fix first), then newest first
    function pending(doc, decide) {
        decide = decide || decision;
        return pairUp(((doc && doc.reels) || []).filter(r => r.path && !isPriv(r) && !decide(r)).sort((a, b) =>
            (isFixed(b) - isFixed(a)) || (isFixed(a) && fixTime(fixes[b.id]).localeCompare(fixTime(fixes[a.id]))) ||
            newestFirst(a, b)));
    }

    // the Maybe pool, last put there first
    function maybes(doc) {
        return ((doc && doc.reels) || []).filter(r => r.path && !isPriv(r)).map(r => ({ r, d: decision(r) }))
            .filter(x => x.d && x.d.kind === 'maybe')
            .sort((a, b) => String(b.d.added || '').localeCompare(String(a.d.added || '')) || newestFirst(a.r, b.r)).map(x => x.r);
    }
    // the reels of the list that shows, and a reel's state in it (null = still to judge here)
    const pool = () => (mode === 'maybe' ? maybes(reelsDoc) : pending(reelsDoc));
    function stateOf(r) {
        const d = decision(r);
        if (mode !== 'maybe') return d;
        return !d ? { kind: 'back', at: r.path } : d.kind === 'maybe' ? null : d;
    }

    // "Your note: …" / "Fixed: …" (or, carried from another reel's note, "Changed after your note on …" / "What
    // changed: …"), with any earlier rounds on the same reel → an element
    function fixBox(fx) {
        const box = el('div', 'rvw-fixed');
        const said = fx.fixed || 'Re-made (no description of the change was given)';
        if (fx.kind === 'carried') {
            const from = ((reelsDoc && reelsDoc.reels) || []).find(x => x.id === fx.from);
            box.appendChild(el('div', 'pq-status warn', `Changed after your note on ${(from && from.title) || fx.from || 'another reel'}: ${fx.note || ''}`));
            box.appendChild(el('div', 'pq-status ok', `What changed: ${said}`));
        } else {
            box.appendChild(el('div', 'pq-status warn', `Your note: ${fx.note || ''}`));
            box.appendChild(el('div', 'pq-status ok', `Fixed: ${said}`));
        }
        (fx.history || []).forEach(h => {
            if (h && h.note) box.appendChild(el('div', 'reel-meta', `Earlier: ${h.note}` + (h.fixed ? ` → ${h.fixed}` : '')));
        });
        return box;
    }

    // the section button's number: reels still to judge (all trips), or null before the reject list is loaded
    function count() {
        if (!reelsDoc || !window.PostsQueue || !PostsQueue.counts().loaded) return null;
        if (window.PostsPrivate && !PostsPrivate.ready()) return null;      // which reels are private: not known yet
        return pending(reelsDoc).length;
    }
    function maybeCount() {
        if (!reelsDoc || !window.PostsQueue || !PostsQueue.counts().loaded) return null;
        if (window.PostsPrivate && !PostsPrivate.ready()) return null;
        return maybes(reelsDoc).length;
    }

    // ── one reel ──
    const SAID = {
        queue: 'In the post queue', shortlist: 'On the shortlist', rejected: 'Rejected', posted: 'Posted',
        private: 'Private: moved to Reels ▸ Private, never posted',
        maybe: 'Maybe: kept on Reels ▸ Maybe, not posted', back: 'Back in Review'
    };
    const NOIG_LINE = 'Post: TikTok + rednote only (not Instagram)';
    // held because it is marked for a vlog (not a vlog cut, which is held by day)
    const savedForVlog = (r, d) => !!d && !!d.forVlog && (d.kind === 'shortlist' || (d.kind === 'queue' && d.held));

    // onMissing(): neither the helper nor the dev server has the file (moved or deleted since reels.json was made)
    function video(r, onMissing) {
        const v = el('video', 'rvw-video');
        v.preload = 'none';
        v.controls = true;
        v.playsInline = true;
        if (r.cover) v.poster = r.cover;
        const own = r.src;
        const helper = window.ReelsSite ? ReelsSite.mediaUrl(own) : own;
        v.src = helper;
        let tries = helper !== own ? 1 : 0;
        v.addEventListener('error', () => {
            if (tries-- > 0) {
                // the helper answered the state call but not this file: play the dev server's copy instead
                v.src = own;
                v.play().catch(() => {});
            } else if (onMissing) {
                onMissing();
            }
        });
        // one at a time
        v.addEventListener('play', () => {
            if (window.ReelsSite) ReelsSite.stopPlaying();
            rows.forEach(x => { if (x.video && x.video !== v && !x.video.paused) x.video.pause(); });
        });
        return v;
    }

    function makeRow(r) {
        const row = { r, el: el('div', 'rvw-row'), state: null, busy: null };
        row.el.tabIndex = -1;
        row.el.addEventListener('click', () => {
            const i = rows.indexOf(row);
            if (i !== focusAt) setFocus(i, false);
        });
        // the full view: the player and the verdicts beside it
        const full = el('div', 'rvw-full rvw-big');
        const wide = r.aspect && r.aspect !== '9:16';
        const box = el('div', 'rvw-player' + (wide ? ' wide' : ''));
        row.video = video(r, () => {
            row.missing = 'The video file isn\'t there any more (moved or deleted since the reel list was made).';
            paint(row);
        });
        box.appendChild(row.video);
        full.appendChild(box);
        const body = el('div', 'rvw-body');
        body.appendChild(titleEl('rvw-title', r));
        const meta = [tripName(r), r.day_name || (r.day ? `Day ${r.day}` : 'Whole trip'), r.kind_label, r.aspect,
            r.dur ? ReelsSite.fmtDur(r.dur) : null].filter(Boolean);
        if (r.pair) body.appendChild(el('div', 'reel-meta rvw-pair', `Compare pair: ${r.pair}`));
        body.appendChild(el('div', 'reel-meta', meta.join(' · ')));
        if (r.song) body.appendChild(el('div', 'reel-meta', '♪ ' + r.song));
        if (r.places && r.places.length && r.places_from !== 'day') {
            body.appendChild(el('div', 'reel-meta', r.places.slice(0, 4).join(', ') + (r.places.length > 4 ? '…' : '')));
        }
        if (r.delivered) {
            body.appendChild(el('div', 'reel-meta', 'Made ' + new Date(r.delivered + 'T00:00:00')
                .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })));
        }
        const st = window.ReelsSite && ReelsSite.state();
        if (st && st.queue && st.queue.includes(r.id)) body.appendChild(el('div', 'pq-status done', 'On your Profile list'));
        if (fixes[r.id]) body.appendChild(fixBox(fixes[r.id]));
        if (window.PostsQueue && PostsQueue.isForVlog && PostsQueue.isForVlog(r.path)) {
            body.appendChild(el('div', 'pq-status wait', 'Saved for a vlog: Post holds it out of the daily schedule until you release it on Reviewed'));
        }
        if (window.PostsQueue && PostsQueue.isNoInstagram && PostsQueue.isNoInstagram(r.path)) {
            body.appendChild(el('div', 'pq-status wait', 'Marked TikTok + rednote only: Post sends it there, never to Instagram ("All platforms" on Reviewed takes the mark off)'));
        }
        const p = el('div', 'pq-path', r.path);
        p.title = r.path;
        body.appendChild(p);
        const acts = el('div', 'rvw-acts');
        const btn = (label, key, cls, title, fn) => {
            const b = el('button', 'reels-mini rvw-act ' + cls);
            b.type = 'button';
            b.title = title;
            b.append(document.createTextNode(label + ' '), el('kbd', '', key));
            b.addEventListener('click', e => { e.stopPropagation(); setFocus(rows.indexOf(row), false); fn(); });
            acts.appendChild(b);
            return b;
        };
        btn('Post', 'P', 'rvw-post', 'Good to go as it is: into the post queue, the bot fits it into the schedule',
            () => verdict(row, 'queue'));
        acts.appendChild(starButtons(n => verdict(row, 'queue', n), () => setFocus(rows.indexOf(row), false)));
        btn('Post + note…', 'F', 'rvw-post', 'Good to go as it is (into the post queue), with stars if you like and ' +
            'a note on what to keep or change in the next reels', () => openFeedback(row, 'post'));
        btn('Shortlist…', 'S', 'rvw-short', 'Good, but something needs fixing: says what (required), then onto the ' +
            'shortlist; the reel builders act on the note', () => openFeedback(row));
        const vb = el('button', 'reels-mini rvw-act rvw-post', 'For the vlog…');
        vb.type = 'button';
        vb.title = 'Post later, with the vlog: approved (stars if you like) but held out of the daily schedule until ' +
            'you release it on Reviewed ▸ Saved for a vlog';
        vb.addEventListener('click', e => { e.stopPropagation(); setFocus(rows.indexOf(row), false); openVlog(row); });
        acts.appendChild(vb);
        const nb = el('button', 'reels-mini rvw-act rvw-post', 'TikTok + rednote only…');
        nb.type = 'button';
        nb.title = 'Post on TikTok and rednote only, never on Instagram: approved (stars if you like), never sent to the ' +
            'Instagram bot; the TikTok and rednote sessions post it. "All platforms" on Reviewed takes the mark off';
        nb.addEventListener('click', e => { e.stopPropagation(); setFocus(rows.indexOf(row), false); openNoIg(row); });
        acts.appendChild(nb);
        btn(mode === 'maybe' ? 'Back to Review' : 'Maybe', 'M', 'rvw-maybe', mode === 'maybe'
            ? 'Out of this pool, back into the list on Review'
            : 'Not sure yet: keep it for later on Reels ▸ Maybe. Never posted, not counted as rejected', () => maybe(row));
        const pb = el('button', 'reels-mini rvw-act', 'Private…');
        pb.type = 'button';
        pb.title = 'Yours to keep: never posted, never sent to the bot, not counted as rejected. Stars and a note if you ' +
            'like (your feedback still counts, on the Private tab). It moves to Reels ▸ Private';
        pb.addEventListener('click', e => { e.stopPropagation(); setFocus(rows.indexOf(row), false); openPrivate(row); });
        acts.appendChild(pb);
        row.rejectSlot = el('div', 'rvw-reject');
        acts.appendChild(row.rejectSlot);
        row.vlogSlot = el('div', 'rvw-fbbox');
        acts.appendChild(row.vlogSlot);
        row.fbSlot = el('div', 'rvw-fbbox');
        acts.appendChild(row.fbSlot);
        body.appendChild(acts);
        row.note = el('div', 'pq-status wait rvw-busy');
        body.appendChild(row.note);
        full.appendChild(body);
        row.full = full;
        // the folded view once judged: what was decided, and Undo
        const slim = el('div', 'rvw-slim');
        row.slim = slim;
        row.el.append(full, slim);
        drawReject(row);
        return row;
    }

    // "Reject…" from the reject list: the reason form opens under it
    function drawReject(row) {
        if (!window.PostsQueue) return;
        const ctl = PostsQueue.rejectControl(row.r.path, () => {
            drawReject(row);
            const input = row.rejectSlot.querySelector('.pq-reason-text');
            if (input) input.focus();
        });
        row.rejectSlot.replaceChildren(ctl);
        const b = ctl.querySelector('.pq-reject-btn');
        if (b && !b.querySelector('kbd')) b.append(document.createTextNode(' '), el('kbd', '', 'R'));
        // one feedback box at a time (owner 2026-12-18): the reason form opening closes the note / vlog box, and an
        // other box opening closes the reason form
        if (row.rejectSlot.querySelector('.pq-reason-text')) {
            ReviewKit.only(row.rejectSlot, () => {
                if (PostsQueue.closeReject) PostsQueue.closeReject(row.r.path);
                drawReject(row);
            });
        } else {
            row.rejectSlot._closeBox = null;
        }
    }

    // Shortlist…: the text box under the verdicts (what needs fixing: required). Enter saves, Shift+Enter a new
    // line, Esc cancels. Saved = the note to the helper, then the reel onto the shortlist.
    // Post + note… (mode 'post', key F): the same box with stars to pick (optional) above it; saved = the note (kind
    // "post"), the stars, then into the post queue.
    function openFeedback(row, mode, kept) {
        if (row.state || row.busy) return;
        const post = mode === 'post';
        const open = row.fbSlot.querySelector('textarea');
        if (open && row.fbMode === (post ? 'post' : 'shortlist')) { open.focus(); return; }
        row.fbMode = post ? 'post' : 'shortlist';
        ReviewKit.noteBox(row.fbSlot, {
            post,
            kept,
            onCancel: () => row.el.focus(),
            onSave: (note, stars) => {
                if (row.busy) return;
                row.busy = post ? 'Saving the note, adding to the post queue…' : 'Saving the note, adding to the shortlist…';
                paint(row);
                sendNote(post ? { id: row.r.id, note, kind: 'post' } : { id: row.r.id, note })
                    .then(ok => (ok && post && stars ? sendRating({ id: row.r.id, stars }) : ok))
                    .then(ok => {
                        if (!ok) {
                            row.busy = null;
                            row.missing = (post ? 'Not posted' : 'Not shortlisted') +
                                ': the note could not be saved. ' + NO_HELPER;
                            refresh();
                            openFeedback(row, mode, { note, stars });
                            return null;
                        }
                        // a fixed reel shortlisted again keeps its old shortlist line (the new note is what counts)
                        const d0 = PostsQueue.decisionOf(row.r.path);
                        if (!post && d0 && d0.kind === 'shortlist') { row.busy = null; refresh(); return null; }
                        return (post ? offShortlist(row.r) : Promise.resolve())
                            .then(() => PostsQueue.addPaths([row.r.path], post ? 'queue' : 'shortlist', false, { hold: holdOf(row.r) }))
                            .then(() => { row.busy = null; refresh(); });
                    });
            }
        });
    }

    // Maybe: into the pool for later; in that pool the same button sends the reel back to Review
    function maybe(row) {
        if (row.state || row.busy || !window.PostsQueue) return;
        const on = mode !== 'maybe';
        const d0 = PostsQueue.decisionOf(row.r.path);
        row.missing = null;
        row.busy = on ? 'Keeping it for later…' : 'Back to Review…';
        paint(row);
        PostsQueue.setMaybe([on ? row.r.path : (d0 && d0.at) || row.r.path], on).then(() => { row.busy = null; refresh(); });
    }

    // ★1–★5: Post with stars (the same as Post, and how good it is)
    const starButtons = (onPick, before, current) => ReviewKit.stars(onPick, before, current);

    function verdict(row, where, stars) {
        if (row.state || row.busy) return;
        row.busy = where === 'queue' ? 'Adding to the post queue…' : 'Adding to the shortlist…';
        paint(row);
        const rated = stars ? sendRating({ id: row.r.id, stars }) : Promise.resolve(true);
        rated.then(ok => {
            if (!ok) {
                row.busy = null;
                row.missing = 'Not posted: the stars could not be saved. ' + NO_HELPER;
                refresh();
                return null;
            }
            return (where === 'queue' ? offShortlist(row.r) : Promise.resolve())
                .then(() => PostsQueue.addPaths([row.r.path], where, false, { hold: holdOf(row.r) }))
                .then(() => { row.busy = null; refresh(); });
        });
    }

    // a Post is held for a vlog cut (released by day) and for a reel marked "Saved for a vlog"
    const holdOf = r => isVlog(r) || !!(window.PostsQueue && PostsQueue.isForVlog && PostsQueue.isForVlog(r.path));

    // For the vlog…: the stars (optional) and "Save for the vlog" under the verdicts; saved = the mark, the stars,
    // then into the post queue, held
    function openVlog(row) {
        if (row.state || row.busy) return;
        if (row.vlogSlot.firstChild) { row.vlogSlot.replaceChildren(); return; }
        const box = el('div', 'pq-reason');
        box.appendChild(el('div', 'reels-how', 'Post later, with the vlog: held out of the daily schedule until you ' +
            'release it (Reviewed ▸ Saved for a vlog). Pick stars, or save it without.'));
        const go = n => {
            row.vlogSlot.replaceChildren();
            vlogVerdict(row, n);
        };
        const line = el('div', 'pq-reason-row');
        line.appendChild(starButtons(n => go(n), null));
        const save = el('button', 'reels-mini rvw-fbsave', 'Save for the vlog');
        save.type = 'button';
        save.addEventListener('click', e => { e.stopPropagation(); go(0); });
        const no = el('button', 'reels-mini', 'Cancel');
        no.type = 'button';
        no.addEventListener('click', e => { e.stopPropagation(); row.vlogSlot.replaceChildren(); row.el.focus(); });
        line.append(save, no);
        box.appendChild(line);
        ReviewKit.only(row.vlogSlot, () => row.vlogSlot.replaceChildren());
        row.vlogSlot.appendChild(box);
    }

    function vlogVerdict(row, stars) {
        if (row.state || row.busy) return;
        row.busy = 'Saving it for the vlog…';
        paint(row);
        const rated = stars ? sendRating({ id: row.r.id, stars }) : Promise.resolve(true);
        rated.then(ok => {
            if (!ok) {
                row.busy = null;
                row.missing = 'Not saved: the stars could not be saved. ' + NO_HELPER;
                refresh();
                return null;
            }
            return offShortlist(row.r)
                .then(() => PostsQueue.setForVlog([row.r.path], true))
                .then(() => PostsQueue.addPaths([row.r.path], 'queue', false, { hold: true }))
                .then(() => { row.busy = null; refresh(); });
        });
    }

    // TikTok + rednote only…: the note box of Post + note…, with the stars and the note both optional (owner 2026-12-18:
    // "if i click tiktok rednote only i can still provide written feedback"); saved = the note (kind "post", taste for
    // the next reels), the stars, the mark, then into the post queue (held as well only when it is a vlog cut or saved
    // for a vlog)
    function openNoIg(row, kept) {
        if (row.state || row.busy) return;
        const open = row.fbSlot.querySelector('textarea');
        if (open && row.fbMode === 'noig') { open.focus(); return; }
        row.fbMode = 'noig';
        ReviewKit.noteBox(row.fbSlot, {
            post: true,
            optional: true,
            kept,
            saveLabel: 'Save: TikTok + rednote only',
            placeholder: 'Post on TikTok and rednote only, never Instagram. Your feedback (optional): what works, what to ' +
                'do differently. Enter saves, Shift+Enter a new line, Esc cancels',
            onCancel: () => row.el.focus(),
            onSave: (note, stars) => noIgVerdict(row, stars, note)
        });
    }

    function noIgVerdict(row, stars, note) {
        if (row.state || row.busy) return;
        row.busy = 'Approving it for TikTok + rednote only…';
        paint(row);
        const noted = note ? sendNote({ id: row.r.id, note, kind: 'post' }) : Promise.resolve(true);
        noted.then(ok => (ok && stars ? sendRating({ id: row.r.id, stars }) : ok)).then(ok => {
            if (!ok) {
                row.busy = null;
                row.missing = 'Not saved: ' + (note ? 'the note' : 'the stars') +
                    ' could not be saved. ' + NO_HELPER;
                refresh();
                openNoIg(row, { note, stars });
                return null;
            }
            return offShortlist(row.r)
                .then(() => PostsQueue.setNoInstagram([row.r.path], true))
                .then(() => PostsQueue.addPaths([row.r.path], 'queue', false, { hold: holdOf(row.r) }))
                .then(() => { row.busy = null; refresh(); });
        });
    }

    // Private…: the same box as Post + note…, with both the stars and the note optional (owner 2026-12-11: "private
    // should still allow for feedback and stars rating"); "Keep private" with nothing picked is the old plain Private
    function openPrivate(row, kept) {
        if (row.state || row.busy) return;
        const open = row.fbSlot.querySelector('textarea');
        if (open && row.fbMode === 'private') { open.focus(); return; }
        row.fbMode = 'private';
        ReviewKit.noteBox(row.fbSlot, {
            post: true,
            optional: true,
            kept,
            saveLabel: 'Keep private',
            placeholder: 'Your feedback (optional): what works, what to do differently. Enter saves, Shift+Enter a new line, Esc cancels',
            onCancel: () => row.el.focus(),
            onSave: (note, stars) => verdictPrivate(row, note, stars)
        });
    }

    // Private: kept for him, off every list (an open Shortlist note on it is withdrawn: nothing to fix); it moves to
    // Reels ▸ Private. His stars and note become a "keep" there (the local helper's private files, never the public
    // ratings, notes or the Posts document); the mark itself is reel_queue.private, with no note in it.
    function verdictPrivate(row, note, stars) {
        if (row.state || row.busy) return;
        row.busy = 'Keeping it private…';
        paint(row);
        const kept = (stars || note) && window.PostsPrivate ? PostsPrivate.keep(row.r, stars, note)
            : Promise.resolve({ ok: true });
        kept.then(res => {
            if (!res.ok) {
                row.busy = null;
                row.missing = 'Not saved: your stars and note could not be kept (' + res.error + ').';
                refresh();
                openPrivate(row, { note, stars });
                return null;
            }
            return (notes[row.r.id] ? sendNote({ id: row.r.id, undo: true }) : Promise.resolve(true))
                .then(() => PostsQueue.markPrivate([row.r.path], ''))
                .then(() => { row.busy = null; refresh(); });
        });
    }

    // a reel back from a fix still has its old shortlist line, and a reel on the shortlist can't be queued: Post takes
    // the line away first (Shortlist… again keeps it; Reject… takes it away itself)
    function offShortlist(r) {
        const d0 = window.PostsQueue ? PostsQueue.decisionOf(r.path) : null;
        return d0 && d0.kind === 'shortlist' ? PostsQueue.removeFromShortlist(d0.at) : Promise.resolve();
    }

    // a decision taken back (the reel goes back to To review): off the queue / shortlist / reject list, its stars or
    // note withdrawn → a promise
    function undoDecision(r, d) {
        const offList = () => (d.noteOnly ? Promise.resolve() : PostsQueue.removeFromShortlist(d.at));
        // the verdict taken back takes its vlog mark and its TikTok + rednote only mark with it
        const unmark = () => Promise.resolve(d.forVlog && PostsQueue.setForVlog ? PostsQueue.setForVlog([d.at], false) : null)
            .then(() => (d.noInstagram && PostsQueue.setNoInstagram ? PostsQueue.setNoInstagram([d.at], false) : null));
        return d.kind === 'queue' ? PostsQueue.removeFromQueue(d.at)
            .then(unmark)
            .then(() => (d.stars ? sendRating({ id: r.id, undo: true }) : null))
            .then(() => (d.note ? sendNote({ id: r.id, undo: true }) : null))
            : d.kind === 'shortlist' ? offList().then(unmark).then(() => (d.note ? sendNote({ id: r.id, undo: true }) : null))
                : d.kind === 'maybe' ? PostsQueue.setMaybe([d.at], false)
                : d.kind === 'rejected' ? PostsQueue.undoReject(d.at)
                    : d.kind === 'private' ? PostsQueue.undoPrivate(d.at) : Promise.resolve();
    }

    function undo(row) {
        const d = row.state;
        if (!d) return;
        row.busy = 'Undoing…';
        paint(row);
        // in the Maybe pool a verdict taken back leaves the reel in the pool, not in Review
        undoDecision(row.r, d).then(() => (mode === 'maybe' ? PostsQueue.setMaybe([row.r.path], true) : null))
            .then(() => { row.busy = null; refresh(); });
    }

    function paint(row) {
        const d = row.state;
        row.el.classList.toggle('decided', !!d);
        row.full.hidden = !!d;
        row.slim.hidden = !d;
        row.note.textContent = row.busy || row.missing || '';
        row.el.querySelectorAll('.rvw-act').forEach(b => { b.disabled = !!row.busy; });
        if (!d) return;
        if (row.video && !row.video.paused) row.video.pause();
        row.slim.replaceChildren();
        if (row.r.cover) {
            const img = el('img', 'rvw-thumb');
            img.src = row.r.cover;
            img.alt = '';
            img.loading = 'lazy';
            img.addEventListener('error', () => img.remove());   // no cover made for it
            row.slim.appendChild(img);
        }
        const txt = el('div', 'rvw-slim-text');
        txt.appendChild(el('div', 'pq-title', row.r.title || row.r.id));
        const what = d.kind === 'rejected' ? `Rejected: ${d.reason || ''}`
            : d.kind === 'private' ? SAID.private + (d.note ? ` · ${d.note}` : '')
            : d.kind === 'queue' && d.forVlog ? 'Saved for a vlog: held until you release it' + (d.note ? ` · note: ${d.note}` : '')
            : d.kind === 'queue' && d.noInstagram ? NOIG_LINE + (d.note ? ` · note: ${d.note}` : '')
            : d.kind === 'shortlist' && d.note ? `On the shortlist, to fix: ${d.note}` + (d.forVlog ? ' · saved for a vlog' : '')
            : d.kind === 'queue' && d.note ? `In the post queue · note: ${d.note}`
            : d.kind === 'posted' ? (d.profile ? `Posted ${d.when || ''} (ticked on the Profile list)` : 'Posted')
                : SAID[d.kind];
        const shown = d.stars ? `${what} ${starText(d.stars)}` : what;
        txt.appendChild(el('div', 'pq-status ' + (d.kind === 'rejected' ? 'bad' : d.kind === 'shortlist' ? 'warn'
            : d.kind === 'private' || d.kind === 'maybe' || d.kind === 'back' || d.forVlog ? 'wait' : 'ok'), '✓ ' + shown + (row.busy ? ' · ' + row.busy : '')));
        row.slim.appendChild(txt);
        if (d.kind !== 'posted') {
            const u = el('button', 'reels-mini', 'Undo');
            u.type = 'button';
            u.disabled = !!row.busy;
            u.title = mode === 'maybe' ? 'Take it back: the reel stays in Maybe'
                : d.kind === 'maybe' ? 'Decide now after all: back to judge'
                : d.kind === 'rejected' ? 'Not rejected after all: off the reject list, back to judge'
                : d.kind === 'private' ? 'Not private after all: back to judge'
                : d.kind === 'queue' ? 'Take it out of the post queue again (it is not posted), back to judge'
                    : 'Take it off the shortlist again (its note is withdrawn), back to judge';
            u.addEventListener('click', e => { e.stopPropagation(); undo(row); });
            row.slim.appendChild(u);
        }
    }

    // ── moving through ──
    function setFocus(i, scroll) {
        if (i < 0 || i >= rows.length) return;
        if (focusAt >= 0 && rows[focusAt]) rows[focusAt].el.classList.remove('focus');
        focusAt = i;
        const row = rows[i];
        row.el.classList.add('focus');
        if (scroll) row.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // the next (dir 1) or previous (-1) reel still to judge; past the last drawn, the next page comes in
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

    function addPage() {
        let added = 0;
        while (drawn < list.length && added < PAGE) {
            const r = list[drawn++];
            if (stateOf(r) || isPriv(r)) continue;          // judged (or made private) since the list was drawn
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
        const left = list.slice(drawn).filter(r => !stateOf(r) && !isPriv(r)).length;
        moreEl.replaceChildren();
        if (!left) return;
        const b = el('button', 'reels-mini pq-all', `Show ${Math.min(PAGE, left)} more (${left} left)`);
        b.type = 'button';
        b.addEventListener('click', () => addPage());
        moreEl.appendChild(b);
    }

    // after any change to the queue or the reject list (here or anywhere): each row's state, the counts
    function refresh() {
        if (!rootEl || !rootEl.isConnected) return;
        rows.forEach((row, i) => {
            const before = row.state;
            const d = stateOf(row.r);
            const changed = JSON.stringify(before) !== JSON.stringify(d);
            row.state = d;
            paint(row);                                 // a judged reel stops playing here
            if (row.rejectSlot && !d && changed) drawReject(row);
            // the reel being looked at was just judged: on to the next one, which starts playing (owner 2026-11-14:
            // "when I provide feedback … and it jumps to the next reel, it doesn't start playing automatically, but I want it to")
            if (!before && d && i === focusAt) step(1, true);
        });
        paintHead();
        paintMore();
    }

    // said at the top before he judges anything, not only after a save failed
    function paintDown() {
        if (!downEl) return;
        const down = !!(window.ReelsSite && ReelsSite.isLocal && ReelsSite.helperUp && ReelsSite.helperUp() === false);
        downEl.replaceChildren();
        if (!down) return;
        const p = el('p', 'pq-status bad prv-down', 'Notes and stars can\'t be saved right now: the local helper does not ' +
            'answer. Open the Photo Map app again, then ');
        const b = el('button', 'reels-mini', 'Check again');
        b.type = 'button';
        b.addEventListener('click', () => { b.disabled = true; ReelsSite.findHelper(true).then(paintDown); });
        p.appendChild(b);
        downEl.appendChild(p);
    }

    function paintHead() {
        if (!headEl) return;
        paintDown();
        const all = pool();
        const here = shown();
        const filtered = trip !== 'all' || kindSel !== 'all';
        headEl.textContent = `${mode === 'maybe' ? 'Maybe' : 'To review'} (${here.length}${filtered ? ` of ${all.length}` : ''})`;
        if (leftEl) {
            leftEl.textContent = `${here.length} left` + (filtered ? ` here · ${all.length} in all` : '');
            leftEl.classList.toggle('done', !here.length);
        }
        // the trip chips: every trip with reels to judge, and the one picked
        chipsEl.replaceChildren();
        const per = new Map();
        all.forEach(r => per.set(tripName(r), (per.get(tripName(r)) || 0) + 1));
        const trips = [...per.keys()].sort();
        if (trip !== 'all' && !per.has(trip)) trips.push(trip);
        [['all', `All trips (${all.length})`], ...trips.map(t => [t, `${t} (${per.get(t) || 0})`])].forEach(([k, label]) => {
            const c = el('button', 'reel-chip' + (k === trip ? ' active' : ''), label);
            c.type = 'button';
            c.addEventListener('click', () => {
                if (k === trip) return;
                trip = k;
                lsSet(keyOf(TRIP_KEY), k);
                drawList();
            });
            chipsEl.appendChild(c);
        });
        paintVlog();
    }

    // the type chips (all reels / vlog reels), the day chips, and "Post all" for the day picked
    function paintVlog() {
        if (!typeEl) return;
        const all = pool();
        const inTrip = trip === 'all' ? all : all.filter(r => tripName(r) === trip);
        const vl = inTrip.filter(isVlog);
        typeEl.replaceChildren();
        const fx = inTrip.filter(isFixed);
        const made = k => inTrip.filter(r => madeOf(r) === k).length;
        // a chip the list has nothing for is left out (Fixed, AI-edited, Machine-only), unless it is the one picked
        const has = { fixed: fx.length, ai: made('ai'), machine: made('machine') };
        [['all', `All reels (${inTrip.length})`], ['fixed', `Fixed, to recheck (${fx.length})`],
            ['ai', `${MADE.ai} (${has.ai})`], ['machine', `${MADE.machine} (${has.machine})`],
            ['vlog', `Vlog reels by day (${vl.length})`]].filter(([k]) => !(k in has) || has[k] || kindSel === k).forEach(([k, label]) => {
            const c = el('button', 'reel-chip' + (k === kindSel ? ' active' : ''), label);
            c.type = 'button';
            if (MADE[k]) {
                c.classList.add('rvw-madechip-' + k);
                c.title = k === 'ai' ? 'Reels an AI editor cut by eye (it chose the shots, the order and the song)'
                    : 'Reels the script put together by its rules, with no AI judgement';
            }
            if (k === 'fixed') {
                c.classList.add('rvw-fixchip');
                c.title = 'The reels the reel builders fixed after your Shortlist note (or changed after a note on another reel): check them again';
            }
            c.addEventListener('click', () => {
                if (k === kindSel) return;
                kindSel = k;
                lsSet(keyOf(KIND_KEY), k);
                drawList();
            });
            typeEl.appendChild(c);
        });
        daysEl.replaceChildren();
        if (kindSel !== 'vlog') return;
        const per = new Map();
        vl.slice().sort(byDay).forEach(r => per.set(dayKey(r), (per.get(dayKey(r)) || 0) + 1));
        const oneTrip = trip !== 'all';
        const keys = [...per.keys()];
        if (vday !== 'all' && !per.has(vday)) keys.push(vday);
        const chips = el('div', 'reel-chips rvw-trips');
        [['all', `All days (${vl.length})`], ...keys.map(k => [k, `${dayLabel(k, oneTrip)} (${per.get(k) || 0})`])].forEach(([k, label]) => {
            const c = el('button', 'reel-chip' + (k === vday ? ' active' : ''), label);
            c.type = 'button';
            c.addEventListener('click', () => {
                if (k === vday) return;
                vday = k;
                lsSet(keyOf(VDAY_KEY), k);
                drawList();
            });
            chips.appendChild(c);
        });
        daysEl.appendChild(chips);
        if (!vl.length) {
            daysEl.appendChild(el('p', 'reels-how', 'No vlog reels left to judge' + (oneTrip ? ' from this trip.' : '.')));
            return;
        }
        if (vday === 'all') {
            daysEl.appendChild(el('p', 'reels-how', 'Pick a day to watch its vlog reels in story order. Post approves a vlog reel but HOLDS it: nothing goes out until you release the day on Reviewed (Vlog reels by day).'));
            return;
        }
        const left = shown();
        if (!left.length) return;
        const bar = el('div', 'rvw-dayall');
        const b = el('button', 'reels-mini rvw-act', `Approve all ${left.length} from ${dayLabel(vday, oneTrip)}`);
        b.type = 'button';
        b.title = 'Every vlog reel still to judge from this day is approved as it is (no stars) and HELD: nothing posts ' +
            'until you release the day on Reviewed. Judge any you want to fix or drop first.';
        const said = el('span', 'pq-status ok');
        b.addEventListener('click', () => {
            if (!window.PostsQueue) return;
            b.disabled = true;
            said.textContent = 'Adding…';
            PostsQueue.addPaths(left.map(r => r.path), 'queue', false, { hold: true })
                .then(() => { said.textContent = `${left.length} approved and held: release them on Reviewed when the long video is out.`; refresh(); },
                      () => { said.textContent = 'Could not save: try again.'; b.disabled = false; });
        });
        bar.append(b, said);
        daysEl.appendChild(bar);
    }

    // the reels this filter shows: the trip, then (vlog reels) the day
    function shown() {
        const all = pool();
        let here = trip === 'all' ? all : all.filter(r => tripName(r) === trip);
        if (kindSel === 'fixed') here = here.filter(isFixed);
        if (MADE[kindSel]) here = here.filter(r => madeOf(r) === kindSel);
        if (kindSel === 'vlog') {
            here = here.filter(isVlog).sort(byDay);
            if (vday !== 'all') here = here.filter(r => dayKey(r) === vday);
        }
        return here;
    }

    function drawList() {
        rows.forEach(row => { if (row.video) { row.video.pause(); } });
        list = shown();
        rows = [];
        drawn = 0;
        focusAt = -1;
        listEl.replaceChildren();
        if (!list.length) {
            listEl.appendChild(el('p', 'reels-empty', mode === 'maybe' && trip === 'all' && kindSel === 'all'
                ? 'Nothing here yet: press Maybe (M) on a reel in Review to keep it for later.' : kindSel === 'fixed' ? 'No fixed reels left to recheck' +
                (trip === 'all' ? '.' : ' from this trip.') : MADE[kindSel] ? `No ${MADE[kindSel]} reels left to review` +
                (trip === 'all' ? '.' : ' from this trip.') : trip === 'all'
                ? 'Nothing to review: every reel has been posted, queued, shortlisted or rejected.'
                : 'Nothing to review from this trip.'));
        }
        addPage();
        if (rows.length) setFocus(0, false);
        paintHead();
    }

    // keys: only while this list shows and the cursor is not in a text box (the shared review keys)
    const onKey = ReviewKit.keys(() => rootEl && rootEl.isConnected, () => rows[focusAt], row => !!row.state, {
        next: () => { if (focusAt < 0) setFocus(0, true); else step(1, false); },
        back: () => step(-1, false),
        play: row => { if (row.video.paused) row.video.play().catch(() => {}); else row.video.pause(); },
        post: row => verdict(row, 'queue'),
        stars: (row, n) => verdict(row, 'queue', n),
        postNote: row => openFeedback(row, 'post'),
        shortlist: row => openFeedback(row),
        maybe: row => maybe(row),
        reject: row => {
            const b = row.rejectSlot.querySelector('.pq-reject-btn');
            const open = row.rejectSlot.querySelector('.pq-reason-text');
            if (open) open.focus();
            else if (b) b.click();
        }
    });

    // ── the panel ──
    function panel(doc, which) {
        reelsDoc = doc;
        mode = which === 'maybe' ? 'maybe' : 'review';
        trip = lsGet(keyOf(TRIP_KEY), 'all');
        kindSel = lsGet(keyOf(KIND_KEY), 'all');
        vday = lsGet(keyOf(VDAY_KEY), 'all');
        rootEl = el('section', 'pq rvw');
        headEl = el('div', 'pq-h', mode === 'maybe' ? 'Maybe' : 'To review');
        rootEl.appendChild(headEl);
        rootEl.appendChild(el('p', 'reels-how', mode === 'maybe'
            ? 'Reels you haven\'t decided on, kept for later. Nothing here is posted or counted as rejected. Judge one ' +
            'whenever you like and it leaves this list; Back to Review puts it with the reels still to judge.' :
            'The reels you haven\'t judged yet, newest first. Post: good to go as it is, into the post queue; ' +
            'the stars (1–5) post it too and say how good it is. ' +
            'Shortlist…: good, but something needs fixing; it asks what, and the reel builders act on your note. ' +
            'Maybe: not sure yet, kept for later on its own page. ' +
            'Reject…: a hard no; saying why is optional. A judged reel folds away (with Undo) and the next one comes up.'));
        downEl = el('div', 'rvw-down');
        rootEl.appendChild(downEl);
        const keys = ReviewKit.keyHelp(mode === 'maybe' ? 'Back to Review' : 'Maybe');
        rootEl.appendChild(keys);
        leftEl = el('div', 'rvw-left');
        leftEl.setAttribute('aria-live', 'polite');
        rootEl.appendChild(leftEl);
        chipsEl = el('div', 'reel-chips rvw-trips');
        rootEl.appendChild(chipsEl);
        typeEl = el('div', 'reel-chips rvw-trips rvw-types');
        rootEl.appendChild(typeEl);
        daysEl = el('div', 'rvw-days');
        rootEl.appendChild(daysEl);
        listEl = el('div', 'rvw-list');
        rootEl.appendChild(listEl);
        moreEl = el('div', 'rvw-more');
        rootEl.appendChild(moreEl);
        if (!listening) {
            listening = true;
            document.addEventListener('keydown', onKey);
            document.addEventListener('reels:changed', () => refresh());
            if (window.ReelsSite) ReelsSite.onChange(() => refresh());
            // the helper stopped or came back: the banner, and what it keeps
            if (window.ReelsSite && ReelsSite.onHelper) {
                ReelsSite.onHelper(ok => (ok ? refreshJudged().then(() => refresh()) : refresh()));
            }
        }
        const go = () => drawList();
        const ready = (window.PostsQueue && !PostsQueue.counts().loaded) ? PostsQueue.ready() : Promise.resolve();
        listEl.appendChild(el('p', 'reels-how', 'Loading…'));
        Promise.all([ready, loadNotes(), loadRatings()]).then(go);
        return rootEl;
    }

    // ── Posts ▸ Reels ▸ Reviewed: everything judged ──
    const RV_PAGE = 30;
    const RV_KIND_KEY = 'reels_reviewed_kind';
    const RV_TRIP_KEY = 'reels_reviewed_trip';
    const RV_KINDS = [['all', 'All'], ['queue', 'Post'], ['vlogsave', 'Saved for a vlog'], ['noig', 'TikTok + rednote only'],
        ['shortlist', 'Shortlist'], ['rejected', 'Rejected'], ['posted', 'Posted']];
    // a Reviewed chip's reels: by verdict, or "Saved for a vlog" (held for a vlog, not a vlog cut; or marked on the
    // shortlist, held once posted)
    const inKind = (x, k) => (k === 'all' ? true : k === 'vlogsave' ? !isVlog(x.r) && savedForVlog(x.r, x.d)
        : k === 'noig' ? !!x.d.noInstagram : x.d.kind === k);
    let rv = null;

    // when it was judged: the stars or note's time, else when it went onto the list, else the reject's time
    function judgedAt(d) {
        return String(d.rated || d.noted || d.added || (d.kind !== 'queue' ? d.when : '') || '');
    }

    function reviewed(doc) {
        return ((doc && doc.reels) || []).filter(r => r.path && !isPriv(r)).map(r => ({ r, d: decision(r) })).filter(x => x.d && x.d.kind !== 'maybe')     // Maybe is no verdict: its own section
            .sort((a, b) => judgedAt(b.d).localeCompare(judgedAt(a.d)) || newestFirst(a.r, b.r));
    }

    // the section button's number: reels judged, or null before the lists are loaded
    function reviewedCount() {
        if (!reelsDoc || !window.PostsQueue || !PostsQueue.counts().loaded) return null;
        if (window.PostsPrivate && !PostsPrivate.ready()) return null;
        return reviewed(reelsDoc).length;
    }

    function verdictLine(d) {
        if (d.kind === 'private') {
            return el('div', 'pq-status wait', SAID.private + (d.stars ? ` ${starText(d.stars)}` : '') + (d.note ? ` · note: ${d.note}` : ''));
        }
        const what = d.kind === 'rejected' ? `Rejected: ${d.reason || ''}`
            : d.kind === 'shortlist' ? (d.note ? `Shortlist, to fix: ${d.note}` : 'Shortlist (no note)') +
                (d.forVlog ? ' · saved for a vlog: held once you post it' : '') +
                (d.noInstagram ? ' · TikTok + rednote only once you post it' : '')
                : d.kind === 'posted' ? (d.profile ? `Posted ${d.when || ''}` : 'Posted')
                    : 'Post: in the post queue';
        // a queued reel: where it stands with the bot (ready, planned for a time, a problem the Mac found)
        const st = d.kind === 'queue' && window.PostsQueue && PostsQueue.statusOf ? PostsQueue.statusOf(d.at) : null;
        const base = d.kind === 'queue' && d.forVlog && d.held ? 'Saved for a vlog: held until you release it' +
                (d.noInstagram ? ' · then TikTok + rednote only (not Instagram)' : '')
            : d.kind === 'queue' && d.noInstagram && (!st || st[1] !== 'bad') ? NOIG_LINE
            : st ? `Post: ${st[0].charAt(0).toLowerCase()}${st[0].slice(1)}` : what;
        const full = (d.kind === 'queue' || d.kind === 'posted') && d.note ? `${base} · note: ${d.note}` : base;
        const cls = d.kind === 'rejected' ? 'bad' : d.kind === 'shortlist' ? 'warn' : st ? st[1] : 'ok';
        return el('div', 'pq-status ' + cls, full);
    }

    function fmtJudged(d) {
        const t = judgedAt(d);
        if (!t) return null;
        const x = new Date(t);
        return isNaN(x) ? null : 'Judged ' + x.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }

    function rvRow(x) {
        const { r, d } = x;
        const row = el('div', 'rvw-row rv-row');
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
        txt.appendChild(titleEl('pq-title', r));
        const meta = [tripName(r), r.day_name || (r.day ? `Day ${r.day}` : 'Whole trip'), r.kind_label, r.aspect,
            r.pair ? `Compare pair: ${r.pair}` : null, r.dur ? ReelsSite.fmtDur(r.dur) : null, fmtJudged(d)].filter(Boolean);
        txt.appendChild(el('div', 'reel-meta', meta.join(' · ')));
        const p = el('div', 'pq-path', r.path);
        p.title = r.path;
        txt.appendChild(p);
        txt.appendChild(verdictLine(d));
        const chips = window.PostsPlatforms ? PostsPlatforms.chipsEl(PostsPlatforms.forPath(r.path)) : null;
        if (chips) txt.appendChild(chips);
        if (d.fix) txt.appendChild(fixBox(d.fix));
        const busy = el('div', 'pq-status wait rvw-busy');
        txt.appendChild(busy);
        top.appendChild(txt);
        const acts = el('div', 'rv-acts');
        if (d.kind === 'queue' || d.kind === 'posted') {
            acts.appendChild(starButtons(n => {
                busy.textContent = 'Saving the stars…';
                sendRating({ id: r.id, stars: n }).then(ok => {
                    busy.textContent = ok ? '' : 'The stars could not be saved (the local helper did not answer).';
                    if (ok) rvDraw(true);
                });
            }, null, d.stars));
        }
        const mini = (label, title, fn) => {
            const b = el('button', 'reels-mini', label);
            b.type = 'button';
            b.title = title;
            b.addEventListener('click', () => { b.disabled = true; busy.textContent = 'Saving…'; fn().then(() => rvDraw(true)); });
            acts.appendChild(b);
            return b;
        };
        if (window.PostsQueue && PostsQueue.setForVlog) {
            if (d.kind === 'queue' && d.forVlog && d.held) {
                mini('Release: post it in the daily schedule now', 'It joins the posting schedule at the next Send to NAS',
                    () => PostsQueue.release([d.at]));
            } else if (d.kind === 'shortlist' && d.forVlog) {
                mini('Not for the vlog', 'Take the mark off: once fixed, its Post goes into the daily schedule as usual',
                    () => PostsQueue.setForVlog([d.at], false));
            } else if (d.kind === 'shortlist' || (d.kind === 'queue' && !d.held && !isVlog(r))) {
                mini('Save for the vlog', d.kind === 'queue'
                    ? 'Post later, with the vlog: held out of the daily schedule until you release it'
                    : 'Once fixed, its Post is held out of the daily schedule until you release it',
                    () => PostsQueue.setForVlog([d.at], true));
            }
            if (d.noInstagram && PostsQueue.setNoInstagram) {
                mini('All platforms', 'Take the TikTok + rednote only mark off: it joins the Instagram schedule as usual ' +
                    '(at the next Send to NAS)', () => PostsQueue.setNoInstagram([d.at], false));
            }
            if (d.kind !== 'posted' && d.kind !== 'private') {
                mini('Private', 'Yours to keep: never posted, never sent to the bot, not counted as rejected; it moves to ' +
                    'Reels ▸ Private',
                    () => (d.note && d.kind === 'shortlist' ? sendNote({ id: r.id, undo: true }) : Promise.resolve())
                        .then(() => PostsQueue.markPrivate([d.at], d.kind === 'rejected' ? d.reason : '')));
            }
        }
        const play = el('button', 'reels-mini', 'Play');
        play.type = 'button';
        let player = null;
        play.addEventListener('click', () => {
            if (player) { player.remove(); player = null; play.textContent = 'Play'; return; }
            const wide = r.aspect && r.aspect !== '9:16';
            player = el('div', 'rvw-player rv-player' + (wide ? ' wide' : ''));
            const v = video(r, () => { busy.textContent = 'The video file isn\'t there any more.'; });
            player.appendChild(v);
            row.appendChild(player);
            play.textContent = 'Close';
            v.play().catch(() => {});
        });
        acts.appendChild(play);
        if (d.kind !== 'posted') {
            const u = el('button', 'reels-mini', 'Undo');
            u.type = 'button';
            u.title = 'Take the verdict back: the reel goes back to Review';
            u.addEventListener('click', () => {
                u.disabled = true;
                busy.textContent = 'Undoing…';
                undoDecision(r, d).then(() => rvDraw(true));
            });
            acts.appendChild(u);
        }
        top.appendChild(acts);
        row.appendChild(top);
        return row;
    }

    function rvChips(box, items, current, label, pick) {
        box.replaceChildren();
        items.forEach(([k, text, n]) => {
            const c = el('button', 'reel-chip' + (k === current ? ' active' : ''), `${text} (${n})`);
            c.type = 'button';
            c.title = label;
            c.addEventListener('click', () => { if (k !== current) pick(k); });
            box.appendChild(c);
        });
    }

    // force: redraw even when nothing judged changed (a filter picked, stars changed here)
    function rvDraw(force) {
        if (!rv || !rv.root.isConnected) return;
        const all = reviewed(reelsDoc);
        const sig = JSON.stringify([all.map(x => [x.r.id, x.d.kind, x.d.stars, x.d.note, x.d.reason, x.d.status, x.d.when, x.d.held, x.d.forVlog,
            x.d.noInstagram, x.d.fix && [x.d.fix.fixed, x.d.fix.fixed_time]]),
            window.PostsQueue && PostsQueue.counts(), window.PostsPlatforms && PostsPlatforms.made()]);
        // the schedule box follows the document, except while its slider is in the hand
        if (window.PostsQueue && rv.sched && !rv.sched.contains(document.activeElement)) rv.sched.replaceChildren(PostsQueue.scheduleBox());
        if (!force && sig === rv.sig) return;
        rv.sig = sig;
        const byKind = all.filter(x => inKind(x, rv.kind));
        const inTrip = rv.trip === 'all' ? byKind : byKind.filter(x => tripName(x.r) === rv.trip);
        const vl = inTrip.filter(x => isVlog(x.r));
        let here = inTrip;
        if (rv.type === 'vlog') {
            here = vl.slice().sort((a, b) => byDay(a.r, b.r));
            if (rv.vday !== 'all') here = here.filter(x => dayKey(x.r) === rv.vday);
        }
        const stars = all.filter(x => x.d.stars);
        rv.head.textContent = `Reviewed (${all.length})` + (stars.length
            ? ` · ${stars.length} rated, average ${(stars.reduce((a, x) => a + x.d.stars, 0) / stars.length).toFixed(1)} ★` : '');
        rvChips(rv.kinds, RV_KINDS.map(([k, t]) => [k, t, all.filter(x => inKind(x, k)).length])
            .filter(([k, , n]) => k === 'all' || n || k === rv.kind), rv.kind, 'Verdict', k => {
            rv.kind = k; lsSet(RV_KIND_KEY, k); rvDraw(true);
        });
        const per = new Map();
        byKind.forEach(x => per.set(tripName(x.r), (per.get(tripName(x.r)) || 0) + 1));
        const trips = [...per.keys()].sort();
        if (rv.trip !== 'all' && !per.has(rv.trip)) trips.push(rv.trip);
        rvChips(rv.trips, [['all', 'All trips', byKind.length], ...trips.map(t => [t, t, per.get(t) || 0])], rv.trip, 'Trip', k => {
            rv.trip = k; lsSet(RV_TRIP_KEY, k); rvDraw(true);
        });
        rvChips(rv.types, [['all', 'All reels', inTrip.length], ['vlog', 'Vlog reels by day', vl.length]], rv.type, 'Type', k => {
            rv.type = k; lsSet('reels_reviewed_type', k); rvDraw(true);
        });
        if (rv.type === 'vlog') {
            const per = new Map();
            vl.slice().sort((a, b) => byDay(a.r, b.r)).forEach(x => per.set(dayKey(x.r), (per.get(dayKey(x.r)) || 0) + 1));
            const ks = [...per.keys()];
            if (rv.vday !== 'all' && !per.has(rv.vday)) ks.push(rv.vday);
            rvChips(rv.days, [['all', 'All days', vl.length], ...ks.map(k => [k, dayLabel(k, rv.trip !== 'all'), per.get(k) || 0])],
                rv.vday, 'Day', k => { rv.vday = k; lsSet('reels_reviewed_vday', k); rvDraw(true); });
            const held = here.filter(x => x.d.kind === 'queue' && x.d.held);
            if (held.length && window.PostsQueue && PostsQueue.release) {
                const b = el('button', 'reels-mini rvw-act rvw-release', rv.vday === 'all'
                    ? `Release all ${held.length} held for posting` : `Release ${held.length} held from ${dayLabel(rv.vday, rv.trip !== 'all')} for posting`);
                b.type = 'button';
                b.title = 'They join the posting schedule at the next check (as many a day as the schedule says)';
                b.addEventListener('click', () => { b.disabled = true; PostsQueue.release(held.map(x => x.d.at)).then(() => rvDraw(true)); });
                rv.days.appendChild(b);
            }
        } else rv.days.replaceChildren();
        if (rv.kind === 'vlogsave' && rv.type !== 'vlog') {
            rv.days.appendChild(el('p', 'reels-how', 'Reels you are saving for a vlog: approved, but held out of the ' +
                'daily schedule. Release one when its vlog is out, or all of them at once. A marked reel still on the ' +
                'shortlist is held as soon as you post it.'));
            const held = here.filter(x => x.d.kind === 'queue' && x.d.held);
            if (held.length > 1 && window.PostsQueue) {
                const b = el('button', 'reels-mini rvw-act rvw-release', `Release all ${held.length}: post them in the daily schedule now`);
                b.type = 'button';
                b.title = 'They join the posting schedule at the next Send to NAS (as many a day as the schedule says)';
                b.addEventListener('click', () => { b.disabled = true; PostsQueue.release(held.map(x => x.d.at)).then(() => rvDraw(true)); });
                rv.days.appendChild(b);
            }
        } else if (rv.kind === 'noig' && rv.type !== 'vlog') {
            rv.days.appendChild(el('p', 'reels-how', 'Reels you want on TikTok and rednote only: approved, never sent to ' +
                'Instagram; the TikTok and rednote sessions post them. "All platforms" on one takes the mark off.'));
        }
        rv.items = here;
        rv.drawn = 0;
        rv.list.replaceChildren();
        if (!here.length) {
            rv.list.appendChild(el('p', 'reels-empty', all.length ? 'Nothing judged with this filter.' : 'Nothing reviewed yet.'));
        }
        rvMore();
    }

    function rvMore() {
        const next = rv.items.slice(rv.drawn, rv.drawn + RV_PAGE);
        next.forEach(x => rv.list.appendChild(rvRow(x)));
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

    // "Feedback to agent": the text he pastes to his AI agent. Shortlisted reels (fix this), rejected reels (a hard no:
    // taste for the next reels) and posted reels with a note (posted as is: taste for the next reels), each with its
    // full path, plus what to do with them. It is built from the page's lists at the moment of the click, so it is
    // never older than the page. What is NEW is counted from "agent_seen" (the time the agent writes into
    // reel_feedback.json once it has acted on a paste), never from the last copy: a copy he did not paste loses nothing.
    const judgedMs = d => { const x = new Date(judgedAt(d)).getTime(); return isNaN(x) ? 0 : x; };
    function agentNew(items, seen) {
        const s = new Date(seen === undefined ? agentSeen : seen).getTime();
        return isNaN(s) ? items.slice() : items.filter(x => judgedMs(x.d) > s);
    }
    function agentText(items, seen) {
        if (seen === undefined) seen = agentSeen;
        const fmt = t => { const x = new Date(t); return isNaN(x) ? '' : x.toISOString().slice(0, 10); };
        const line = (x, extra) => `- ${x.r.path}\n  ${extra}` + (fmt(judgedAt(x.d)) ? ` (${fmt(judgedAt(x.d))})` : '');
        const split = !isNaN(new Date(seen).getTime());
        const fresh = new Set(agentNew(items, seen));
        const newest = Math.max(0, ...items.map(x => judgedMs(x.d)));
        const short = items.filter(x => x.d.kind === 'shortlist');
        const rej = items.filter(x => x.d.kind === 'rejected');
        const noig = items.filter(x => x.d.kind === 'queue' && x.d.noInstagram)
            .sort((a, b) => (b.d.stars || 0) - (a.d.stars || 0));
        // every Post (P, stars, F): the good ones, best first, so the agent knows what to make more of
        const posted = items.filter(x => (x.d.kind === 'queue' && !x.d.noInstagram) || x.d.kind === 'posted')
            .sort((a, b) => (b.d.stars || 0) - (a.d.stars || 0) || (b.d.note ? 1 : 0) - (a.d.note ? 1 : 0));
        const out = [
            '# Reel review feedback (Posts ▸ Reels ▸ Reviewed, copied ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ')',
            '',
            'You are the reel editor for my Instagram (@ryanmcl0), working in ~/Documents/Projects/video-editor (read its ' +
            'AGENTS.md and your memory first). Below is my feedback on reels I reviewed. Act on it:',
            '',
            '1. First run the queue sync: cd ~/Documents/Projects/video-editor-r4 && .venv/bin/python tools/reelbot/queue_sync.py',
            '2. SHORTLISTED = good, but fix exactly what my note says and keep everything else as it is. Before changing a ' +
            'reel, look up my earlier notes on that same reel and apply them too. Re-render it to the same path (move the ' +
            'old file to the archive, never delete it), check the new one on its frames yourself, then in ' +
            '~/Documents/Projects/geotag-photos/web/phone/reels/reel_feedback.json give its note "status": "handled", ' +
            '"fixed": "<what you changed, one plain sentence>" and "fixed_time": "<ISO time>" (keep every other field, ' +
            'including "history") so it comes back to my Review list marked with my note and your fix. A reel I have not ' +
            'judged yet that you changed because of a note on another reel: add an item {"id", "path", "title", "trip", ' +
            '"kind": "carried", "from": "<id of the reel the note was on>", "note": "<that note>", "status": "handled", ' +
            '"fixed", "fixed_time"}. A shortlisted reel with no note: ask me what to fix.',
            '3. REJECTED = a hard no. Never re-make, re-post or delete them. Read the reasons as my taste: when a reason ' +
            'repeats, turn it into a rule or a check for future reels.',
            '4. POSTED = good as it is (stars say how good, 5 = best): never change those reels. They are the record of ' +
            'what works: look at the 4–5 star ones (their footage, hook, text, song, pace, length) and write down what ' +
            'they share, then make more reels like them. A note on a posted reel is taste for the next reels.',
            '5. Private reels are not in this list: they have their own feedback (Posts ▸ Reels ▸ Private) and are never ' +
            'posted or used as taste for these reels. SAVED FOR A VLOG = approved, held until I release it when its vlog is out: never move ' +
            'it into the daily schedule yourself; a shortlisted one keeps the mark through your fix. TIKTOK + REDNOTE ' +
            'ONLY = approved, but never on Instagram: never hand it to the Instagram bot; the TikTok and rednote ' +
            'sessions post it (tools/reelbot/crosspost.py plan lists it under NOT ON INSTAGRAM). Its stars count as ' +
            'taste like any post.',
            '6. Never use private clips. When you want me to look at something, give me its full file path on its own line.',
            '7. Tell me in plain words, reel by reel, what you did, and anything you could not do.'
        ];
        if (newest) {
            out.push('8. When you have acted on this (or written down what has to wait), set "agent_seen": "' +
                new Date(newest).toISOString() + '" at the top level of that same reel_feedback.json, beside "items" ' +
                '(exactly this time, not the time you finish). My next copy then marks only what I judged after it as new.');
        }
        out.push('');
        if (split) {
            out.push(`${fresh.size} of these ${items.length} reels are NEW: judged after ${String(seen)}, the last feedback ` +
                'you acted on. They come first in each section. The rest you have had before: it is repeated so the ' +
                'record is whole (posted reels with stars only are counted, not listed). A shortlisted reel under ' +
                '"had before" is still open work if you have not fixed it.', '');
        }
        const section = (title, list, text, starsOnly) => {
            out.push(`## ${title}`);
            if (!list.length) out.push('(none)');
            else if (!split) list.forEach(x => out.push(line(x, text(x))));
            else {
                const a = list.filter(x => fresh.has(x)), b = list.filter(x => !fresh.has(x));
                out.push(`### New (${a.length})`);
                a.forEach(x => out.push(line(x, text(x))));
                if (!a.length) out.push('(none)');
                const listed = starsOnly ? b.filter(x => !starsOnly(x)) : b;
                out.push(`### You have had these before (${b.length})`);
                listed.forEach(x => out.push(line(x, text(x))));
                if (b.length > listed.length) {
                    out.push(`(and ${b.length - listed.length} more with stars only: every reel's stars are in ` +
                        '~/Documents/Projects/geotag-photos/web/phone/reels/reel_ratings.json)');
                }
                if (!b.length) out.push('(none)');
            }
            out.push('');
        };
        const vlogTag = x => (x.d.forVlog ? ' [saved for a vlog: held until I release it]' : '') +
            (x.d.noInstagram && x.d.kind === 'shortlist' ? ' [TikTok + rednote only once posted: never Instagram]' : '');
        section(`Shortlisted: fix these (${short.length})`, short, x => 'Fix: ' + (x.d.note || '(no note given: ask me)') + vlogTag(x));
        section(`Rejected (${rej.length})`, rej, x => 'Why: ' + (x.d.reason || 'No reason given'));
        section(`Posted: the good ones, get more of these (${posted.length}, best first)`, posted,
            x => (x.d.stars ? `${x.d.stars}/5 stars` : 'Posted, no stars') + (x.d.note ? '. Note: ' + x.d.note : '') + vlogTag(x),
            x => !x.d.note && !x.d.forVlog);
        section(`TikTok + rednote only, not Instagram (${noig.length}, best first)`, noig,
            x => 'TikTok + rednote only' + (x.d.stars ? `, ${x.d.stars}/5 stars` : '') + (x.d.note ? '. Note: ' + x.d.note : '') +
                vlogTag(x));
        return out.join('\n').replace(/\n+$/, '') + '\n';
    }

    function reviewedPanel(doc) {
        reelsDoc = doc;
        const root = el('section', 'pq rvw rvd');
        rv = { root, sig: null, kind: lsGet(RV_KIND_KEY, 'all'), trip: lsGet(RV_TRIP_KEY, 'all'), items: [], drawn: 0,
            type: lsGet('reels_reviewed_type', 'all'), vday: lsGet('reels_reviewed_vday', 'all') };
        if (!RV_KINDS.some(k => k[0] === rv.kind)) rv.kind = 'all';
        rv.head = el('div', 'pq-h', 'Reviewed');
        if (window.PostsPlatforms) PostsPlatforms.load(true);
        const fb = el('button', 'reels-export-btn rvd-agent', 'Feedback to agent');
        fb.type = 'button';
        fb.title = 'Copy the shortlisted, rejected and posted reels (file paths, stars, your notes and reasons; never a private one), with ' +
            'instructions, to paste to your AI agent. Always your feedback as it is now; what is new is counted from ' +
            'the last feedback the agent acted on, not from your last copy.';
        const fbSaid = el('span', 'pq-status ok rvd-agent-said');
        fb.addEventListener('click', () => {
            const items = reviewed(reelsDoc);
            const n = items.length, fresh = agentSeen ? agentNew(items).length : n;
            ReviewKit.copy(agentText(items), fbSaid, `Copied ${n} reel${n === 1 ? '' : 's'} with instructions` +
                (agentSeen ? ` (${fresh} new since your agent last acted on your feedback)` : '') + ': paste it to your agent.');
        });
        const bar = el('div', 'rvd-agentbar');
        bar.append(fb, fbSaid);
        root.appendChild(rv.head);
        root.appendChild(el('p', 'reels-how',
            'Every reel you have judged, last judged first: its verdict, stars, note or reason. Change the stars of a ' +
            'posted one here; Undo takes the verdict back and the reel goes back to Review.'));
        rv.kinds = el('div', 'reel-chips rvw-trips');
        rv.trips = el('div', 'reel-chips rvw-trips');
        rv.types = el('div', 'reel-chips rvw-trips');
        rv.days = el('div', 'reel-chips rvw-trips');
        rv.list = el('div', 'rvw-list');
        rv.more = el('div', 'rvw-more');
        const sum = el('summary', 'pq-h', 'Posting schedule');
        rv.schedWrap = el('details', 'rvd-sched');
        rv.schedWrap.open = !!lsGet('reels_reviewed_sched', true);
        rv.schedWrap.addEventListener('toggle', () => lsSet('reels_reviewed_sched', rv.schedWrap.open));
        rv.schedWrap.append(sum, rv.sched = el('div'));
        root.append(bar, rv.schedWrap, rv.kinds, rv.trips, rv.types, rv.days, rv.list, rv.more);
        rv.list.appendChild(el('p', 'reels-how', 'Loading…'));
        if (!rv.listening) {
            document.addEventListener('reels:changed', () => rvDraw(false));
            if (window.ReelsSite) ReelsSite.onChange(() => rvDraw(false));
            if (window.PostsQueue) PostsQueue.onRejects(() => rvDraw(false));
        }
        rv.listening = true;
        const ready = (window.PostsQueue && !PostsQueue.counts().loaded) ? PostsQueue.ready() : Promise.resolve();
        Promise.all([ready, loadNotes(), loadRatings()]).then(() => rvDraw(true));
        // the bot's schedule and the Mac's checks arrive on their own: a fresh read every 30 s while this shows
        clearInterval(rv.timer);
        rv.timer = setInterval(() => {
            if (!root.isConnected) { clearInterval(rv.timer); return; }
            if (window.PostsQueue && PostsQueue.refresh) PostsQueue.refresh();
            if (window.PostsPlatforms) PostsPlatforms.load(true);
            refreshJudged().then(() => rvDraw(false));
        }, 30000);
        return root;
    }

    function setDoc(doc) { reelsDoc = doc; loadNotes(); loadRatings(); }

    return { panel, reviewedPanel, agentText, agentNew, count, maybeCount, maybes, reviewedCount, setDoc, pending, reviewed, judgedAt, tripName, newestFirst,
        takeNotes, takeRatings, decision, pairUp, madeOf,
        // the card's parts, for Reels ▸ Private (posts-private.js): the same player, title and "Your note / Fixed" lines
        kit: { video, titleEl, fixBox } };
})();
