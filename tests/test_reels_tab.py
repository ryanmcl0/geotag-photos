"""Posts ▸ Reels in sections (owner 2026-11-14): the parts of the tab that decide something, run under node with a
stub window (no browser): the Footage section's figures, sort and filters (posts-footage.js, against the
footage_usage.py contract), To review's choice of reels (posts-review.js) and what the post queue says has been decided
about a reel (posts-queue.js decisionOf). Skipped when node is missing.

    python3 -m unittest tests.test_reels_tab
"""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

JS = Path(__file__).resolve().parent.parent / "web" / "js"

# loads the given files into a stub window and runs the case named in argv against the JSON on stdin
RUNNER = r"""
const fs = require('fs');
const store = {};
global.window = global;
global.location = { hostname: 'localhost', hash: '', pathname: '/posts.html', search: '' };
global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
global.document = { addEventListener() {}, dispatchEvent() {}, getElementById() { return null; } };
global.CustomEvent = function (t, o) { this.type = t; this.detail = o && o.detail; };
let docBody = null;
global.fetch = async (url) => ({ ok: !!docBody, status: docBody ? 200 : 404,
    json: async () => JSON.parse(docBody), text: async () => docBody });
const [, , dir, ...files] = process.argv;
files.forEach(f => new Function(fs.readFileSync(dir + '/' + f, 'utf8'))());
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
(async () => {
    const out = {};
    if (input.footage) {
        const F = window.PostsFootage;
        const rep = input.footage;
        const names = r => r.map(t => t.name);
        out.summary = F.summary(rep);
        out.defaultOrder = names(F.tripRows(rep, 'drone', null, false).listed);
        out.privateTrips = names(F.tripRows(rep, 'drone', null, false).priv);
        out.noReelsOnly = names(F.tripRows(rep, 'drone', null, true).listed);
        out.byReelsDesc = names(F.tripRows(rep, 'drone', { col: 'reels', dir: 'desc' }, false).listed);
        out.byLeftDesc = names(F.tripRows(rep, 'drone', { col: 'left', dir: 'desc' }, false).listed);
        out.allOrder = names(F.tripRows(rep, 'all', null, false).listed);
        const t = rep.trips[0];
        out.side = { drone: F.sideFigs(t, 'drone'), all: F.sideFigs(t, 'all') };
        out.pcts = [F.fmtPct(null), F.fmtPct(0), F.fmtPct(0.4), F.fmtPct(33.6)];
        out.countNone = F.count();
        docBody = JSON.stringify(rep);
        await F.load(true);
        out.count = F.count();
        docBody = '<!DOCTYPE html><html>';           // the dev server's fallback page for a missing file
        await F.load(true);
        out.countMissing = F.count();
    }
    if (input.progress) {
        const P = window.PostsProgress;
        out.pCountNone = P.count();
        docBody = JSON.stringify(input.progress);
        await P.load(true);
        out.pCount = P.count();
        out.pValid = [P.valid(input.progress), P.valid({ made: 'x' }), P.valid(null)];
        out.pAge = P.ageSeconds('2026-11-14T18:20:00', Date.parse('2026-11-14T18:27:30'));
        out.pAgo = [P.agoText(40), P.agoText(450), P.agoText(7300), P.agoText(null)];
        docBody = '<!DOCTYPE html><html>';           // the dev server's fallback page for a missing file
        await P.load(true);
        out.pCountMissing = P.count();
    }
    if (input.tidy) {
        out.tidy = window.PostsQueue.tidy(input.tidy.q, input.tidy.rj);
    }
    if (input.maybe) {                              // the Maybe button's changes, against a stored document
        let stored = input.maybe.doc;
        const F = global.fetch;
        global.fetch = async (url, o) => {
            if (url !== '/api/posts') return F(url, o);
            if (o && o.method === 'PUT') stored = Object.assign({}, stored, JSON.parse(o.body), { version: stored.version + 1 });
            return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(stored)), text: async () => '' };
        };
        const Q = window.PostsQueue, R = window.PostsReview, reels = input.maybe.reels;
        window.ReelsSite = { state: () => ({ queue: [], posted: {}, captions: {} }) };
        await Q.ready();
        R.setDoc(reels);
        await new Promise(r => setTimeout(r, 0));
        const look = () => ({ pending: R.pending(reels).map(r => r.id), maybe: R.maybes(reels).map(r => r.id), n: [R.count(), R.maybeCount()],
            reviewed: R.reviewed(reels).map(x => x.r.id), queue: stored.reel_queue.items.map(i => i.path),
            short: (stored.reel_queue.shortlist || []).map(i => i.path), stored: (stored.reel_queue.maybe || []).map(i => i.path) });
        const path = id => reels.reels.find(r => r.id === id).path;
        out.m = [look()];
        await Q.setMaybe([path('a')], true); await Q.setMaybe([path('b')], true); out.m.push(look());
        await Q.setMaybe([path('a')], false); out.m.push(look());                 // back to Review
        await Q.addPaths([path('b')], 'queue', false); out.m.push(look());        // decided after all: posted from the pool
        await Q.setMaybe([path('s')], true); out.m.push(look());                  // off the shortlist, into the pool
        await Q.reject([path('s')], 'too slow'); out.m.push(look());
    }
    if (input.posts) {
        docBody = JSON.stringify(input.posts);
        await window.PostsQueue.ready();
        out.decisions = input.paths.map(p => window.PostsQueue.decisionOf(p));
        out.counts = window.PostsQueue.counts();
        if (input.reels) {
            window.ReelsSite = { state: () => ({ queue: [], posted: input.posted || {}, captions: {} }) };
            window.PostsReview.setDoc(input.reels);
            out.pending = window.PostsReview.pending(input.reels).map(r => r.id);
            out.made = window.PostsReview.pending(input.reels).map(r => window.PostsReview.madeOf(r));
            out.reviewCount = window.PostsReview.count();
            out.tripNames = input.reels.reels.map(r => window.PostsReview.tripName(r));
            if (input.agent) {
                await new Promise(r => setTimeout(r, 0));
                out.agent = window.PostsReview.agentText(window.PostsReview.reviewed(input.reels));
                out.forVlog = input.paths.map(p => window.PostsQueue.isForVlog(p));
            }
            if (input.feedback) {
                await new Promise(r => setTimeout(r, 0));     // setDoc's own fetch of the notes settles first
                const R = window.PostsReview;
                const look = () => ({
                    pending: R.pending(input.reels).map(r => r.id),
                    kinds: Object.fromEntries(input.reels.reels.map(r => { const d = R.decision(r); return [r.id, d && d.kind]; })),
                    fixOf: Object.fromEntries(input.reels.reels.map(r => { const d = R.decision(r); return [r.id, d && d.fix ? d.fix.fixed : null]; })),
                    agent: R.agentText(R.reviewed(input.reels)),
                    count: R.count() });
                R.takeNotes(input.feedback);
                out.fb = look();
                R.takeNotes(input.feedback2);
                out.fb2 = look();
            }
        }
    }
    console.log(JSON.stringify(out));
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
"""


def dev(clips, used, hours=0.0):
    return {"clips": clips, "used": used, "hours": hours, "hours_used": 0.0}


def trip(name, drone, other, reels, status="public", **k):
    """drone, other: (clips, used)."""
    by = {"drone": dev(*drone, hours=1.0), "camera": dev(*other, hours=2.0)}
    t = {"key": name, "name": name, "folder": name, "year": 2024, "status": status,
         "clips": drone[0] + other[0], "used": drone[1] + other[1], "pct": 0.0, "hours": 3.0, "hours_used": 0.0,
         "by_device": by, "private_clips": 0, "reels": reels, "reels_unresolved": 0, "reels_by_group": {},
         "drafts": 0, "drafts_only_clips": 0, "posted": None, "parts_kind": "day", "parts": []}
    t.update(k)
    return t


REPORT = {
    "version": 1, "made": "2026-11-14T10:30:00", "devices": ["drone", "camera", "action", "360", "phone"],
    "totals": {"clips": 1000, "used": 120, "pct": 12.0, "hours": 9.0, "hours_used": 1.0,
               "by_device": {"drone": dev(400, 100), "camera": dev(600, 20)},
               "reels": 30, "reels_unresolved": 1, "drafts": 4, "private_clips": 90, "trips": 6,
               "trips_without_reels": 2},
    "trips": [
        trip("Well used", (100, 60), (200, 10), 20),
        trip("Barely used", (200, 4), (100, 0), 3),
        trip("No reels", (80, 0), (50, 0), 0),
        trip("No drone", (0, 0), (250, 10), 7),
        trip("Nothing public", (0, 0), (0, 0), 0),
        trip("Secret", (0, 0), (0, 0), 0, status="private", private_clips=90),
    ],
    "unmatched_clips": [], "unresolved_reels": ["/x/a.mp4"],
}


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class ReelsTab(unittest.TestCase):
    def run_js(self, files, payload):
        p = subprocess.run(["node", "-e", RUNNER, "x", str(JS), *files], input=json.dumps(payload),
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    # ── Footage ──
    def test_footage_summary(self):
        s = self.run_js(["posts-footage.js"], {"footage": REPORT})["summary"]
        self.assertEqual(s["reels"], 30)
        self.assertEqual((s["drone"]["used"], s["drone"]["clips"]), (100, 400))
        self.assertEqual(s["dronePct"], 25)
        self.assertEqual((s["all"]["used"], s["all"]["clips"]), (120, 1000))
        # trips with footage and no reels: not the private one, not the one with no public clips
        self.assertEqual(s["noReels"], 1)
        self.assertEqual(s["unresolved"], 1)

    def test_footage_default_order_puts_the_gaps_first(self):
        out = self.run_js(["posts-footage.js"], {"footage": REPORT})
        # least used share of drone clips first; trips with no drone clips last (bigger first)
        self.assertEqual(out["defaultOrder"], ["No reels", "Barely used", "Well used", "No drone", "Nothing public"])
        self.assertEqual(out["privateTrips"], ["Secret"])
        self.assertEqual(out["noReelsOnly"], ["No reels"])

    def test_footage_sorts_and_camera_filter(self):
        out = self.run_js(["posts-footage.js"], {"footage": REPORT})
        self.assertEqual(out["byReelsDesc"][:3], ["Well used", "No drone", "Barely used"])
        self.assertEqual(out["byLeftDesc"][:2], ["Barely used", "No reels"])
        # all cameras: No drone has 10/250 = 4 %, below Barely used (4/300); Nothing public (no clips) last
        self.assertEqual(out["allOrder"][0], "No reels")
        self.assertEqual(out["allOrder"][-1], "Nothing public")
        # the column beside the bars: every other camera, or the drone when the bars show all cameras
        self.assertEqual((out["side"]["drone"]["clips"], out["side"]["drone"]["used"]), (200, 10))
        self.assertEqual((out["side"]["all"]["clips"], out["side"]["all"]["used"]), (100, 60))
        self.assertEqual(out["pcts"], ["—", "0%", "<1%", "34%"])

    def test_footage_report_missing_or_present(self):
        out = self.run_js(["posts-footage.js"], {"footage": REPORT})
        self.assertIsNone(out["countNone"])
        self.assertEqual(out["count"], "25%")
        self.assertIsNone(out["countMissing"])          # an HTML fallback page is no report

    # ── Review: what has been decided, and what is left to judge ──
    def test_in_progress_count_and_age(self):
        """Posts ▸ Reels ▸ In progress (posts-progress.js): the button's number is what runs this minute; a missing
        report gives no number; the report's age is said in plain words (a stale one gets a warning on the page)."""
        rep = {"version": 2, "made": "2026-11-14T18:20:00", "disk_ok": True,
               "now": [{"who": "machine", "text": "Redoing old reels: 28 of 50 done"},
                       {"who": "machine", "text": "Generator: 1 reel(s) planned and waiting"}]}
        out = self.run_js(["posts-progress.js"], {"progress": rep})
        self.assertIsNone(out["pCountNone"])
        self.assertEqual(out["pCount"], 2)
        self.assertEqual(out["pValid"], [True, False, False])
        self.assertEqual(out["pAge"], 450)
        self.assertEqual(out["pAgo"], ["just now", "8 min ago", "2 h ago", ""])
        self.assertIsNone(out["pCountMissing"])

    def test_decisions_and_to_review(self):
        sfc = "/Volumes/Crucial X9/Short Form Content"
        reels = {"reels": [
            {"id": "a", "path": f"{sfc}/Trip A/1 Days/a.mp4", "delivered": "2026-11-01", "trip": "ta"},
            {"id": "b", "path": f"{sfc}/Trip A/1 Days/b.mp4", "delivered": "2026-11-08", "trip": "ta"},
            {"id": "c", "path": f"{sfc}/Trip B/2 Shoots/c.mp4", "delivered": "2026-11-08", "trip": "tb"},
            {"id": "d", "path": f"{sfc}/Trip B/2 Shoots/d.mp4", "delivered": "2026-11-03", "trip": "tb"},
            {"id": "e", "path": f"{sfc}/Trip B/2 Shoots/e.mp4", "delivered": "2026-11-09", "trip": "tb"},
            {"id": "f", "path": f"{sfc}/Trip B/2 Shoots/f.mp4", "delivered": "2026-11-09", "trip": "tb"},
            {"id": "g", "path": "/elsewhere/g.mp4", "delivered": "2026-10-01", "trip": "tc"},
            {"id": "h", "path": f"{sfc}/Trip A/1 Days/h.mp4", "delivered": "2026-11-10", "trip": "ta"},
        ]}
        posts = {"version": 3, "posts": [], "reel_queue": {
            "items": [{"id": "1", "path": f"{sfc}/Trip A/1 Days/a.mp4", "status": "scheduled"},
                      {"id": "2", "path": "/Users/me/day/reels/c.mp4", "status": "posted"}],   # another copy of c
            "shortlist": [{"id": "3", "path": f"{sfc}/Trip B/2 Shoots/d.mp4"}]},
            "reel_rejects": {"items": [{"id": "4", "path": f"{sfc}/Trip B/2 Shoots/e.mp4", "reason": "too slow"}]}}
        out = self.run_js(["review-kit.js", "posts-queue.js", "posts-review.js"], {
            "posts": posts, "reels": reels, "posted": {"h": "2026-11-12"},
            "paths": [r["path"] for r in reels["reels"]]})
        kinds = [d and d["kind"] for d in out["decisions"]]
        self.assertEqual(kinds, ["queue", None, "posted", "shortlist", "rejected", None, None, None])
        self.assertEqual(out["decisions"][2]["at"], "/Users/me/day/reels/c.mp4")   # Undo acts on the stored line
        self.assertEqual(out["decisions"][4]["reason"], "too slow")
        # not queued, shortlisted, rejected or posted (h is ticked Posted on the Profile list); newest first
        self.assertEqual(out["pending"], ["f", "b", "g"])
        self.assertEqual(out["reviewCount"], 3)
        self.assertEqual(out["tripNames"][:3], ["Trip A", "Trip A", "Trip B"])
        self.assertEqual(out["tripNames"][6], "tc")
        self.assertEqual(out["counts"], {"loaded": True, "queue": 1, "shortlist": 1, "rejected": 1, "private": 0, "forVlog": 0,
                                         "noInstagram": 0, "maybe": 0})

    def test_pairs_stand_together_ai_first(self):
        """Reels the reel list marks as a pair (the same folder and pair name) are listed next to each other, at the
        place of the first of them, the AI-edited one first; the others keep their order (newest first)."""
        sfc = "/Volumes/Crucial X9/Short Form Content"
        new = f"{sfc}/New (AI vs machine)"
        reels = {"reels": [
            {"id": "mach_canyon", "path": f"{new}/mach_canyon.mp4", "delivered": "2026-11-20", "made": "machine", "pair": "Canyon"},
            {"id": "ai_plan", "path": f"{new}/ai_plan.mp4", "delivered": "2026-11-20", "made": "ai", "pair": "Plan"},
            {"id": "ai_solo", "path": f"{new}/ai_solo.mp4", "delivered": "2026-11-20", "made": "ai"},
            {"id": "ai_canyon", "path": f"{new}/ai_canyon.mp4", "delivered": "2026-11-20", "made": "ai", "pair": "Canyon"},
            {"id": "mach_plan", "path": f"{new}/mach_plan.mp4", "delivered": "2026-11-20", "made": "machine", "pair": "Plan"},
            {"id": "old", "path": f"{sfc}/Trip A/1 Days/old.mp4", "delivered": "2026-11-01", "pair": "Canyon"},
            {"id": "newer", "path": f"{sfc}/Trip A/1 Days/newer.mp4", "delivered": "2026-11-21", "made": "robot"},
        ]}
        out = self.run_js(["review-kit.js", "posts-queue.js", "posts-review.js"], {
            "posts": {"version": 3, "posts": []}, "reels": reels, "paths": [r["path"] for r in reels["reels"]]})
        # by id: ai_canyon, ai_plan, ai_solo, mach_canyon, mach_plan; each pair gathers where its first reel stands
        self.assertEqual(out["pending"], ["newer", "ai_canyon", "mach_canyon", "ai_plan", "mach_plan", "ai_solo", "old"])
        self.assertEqual(out["made"], [None, "ai", "machine", "ai", "machine", "ai", None])

    def test_fixed_reels_come_back_to_review(self):
        """A shortlisted reel whose note the video project marked handled is undecided again (back to judge, first in
        the list, with its fix on record); a carried change on a reel not judged yet is listed too; neither is open work
        in "Feedback to agent". A new open note on a returned reel makes it a shortlisted one again; a reel put on the
        shortlist again after the fix stays there; a handled Post + note never brings a reel back."""
        sfc = "/Volumes/Crucial X9/Short Form Content"
        reels = {"reels": [
            {"id": "a", "path": f"{sfc}/Trip A/1 Days/a.mp4", "title": "A", "delivered": "2026-11-01", "trip": "ta"},
            {"id": "b", "path": f"{sfc}/Trip A/1 Days/b.mp4", "title": "B", "delivered": "2026-11-08", "trip": "ta"},
            {"id": "c", "path": f"{sfc}/Trip A/1 Days/c.mp4", "title": "C", "delivered": "2026-11-02", "trip": "ta"},
            {"id": "d", "path": f"{sfc}/Trip A/1 Days/d.mp4", "title": "D", "delivered": "2026-11-03", "trip": "ta"},
            {"id": "e", "path": f"{sfc}/Trip A/1 Days/e.mp4", "title": "E", "delivered": "2026-11-04", "trip": "ta"},
            {"id": "f", "path": f"{sfc}/Trip A/1 Days/f.mp4", "title": "F", "delivered": "2026-11-05", "trip": "ta"},
        ]}
        posts = {"version": 3, "posts": [], "reel_queue": {
            "items": [{"id": "1", "path": f"{sfc}/Trip A/1 Days/e.mp4", "status": "pending"}],
            "shortlist": [{"id": "2", "path": f"{sfc}/Trip A/1 Days/a.mp4", "added": "2026-11-14T22:30:00.000Z"},
                          {"id": "3", "path": f"{sfc}/Trip A/1 Days/d.mp4", "added": "2026-11-16T23:00:00.000Z"},
                          {"id": "4", "path": f"{sfc}/Trip A/1 Days/f.mp4", "added": "2026-11-14T22:30:00.000Z"}]},
            "reel_rejects": {"items": []}}
        fixed_a = {"id": "a", "note": "last shot too slow", "kind": "fix", "status": "handled", "time": "2026-11-14T22:30:00",
                   "fixed": "Last shot at real speed.", "fixed_time": "2026-11-16T20:00:00"}
        feedback = {"items": [
            fixed_a,
            {"id": "c", "kind": "carried", "from": "a", "note": "last shot too slow", "status": "handled",
             "fixed": "Ending shortened.", "fixed_time": "2026-11-16T20:05:00"},
            # d went onto the shortlist again (pasted) after its fix: it stays on the shortlist
            {"id": "d", "note": "x", "kind": "fix", "status": "handled", "fixed": "y", "fixed_time": "2026-11-16T20:00:00"},
            {"id": "e", "note": "great", "kind": "post", "status": "handled"},
            {"id": "f", "note": "swap the song", "kind": "fix", "status": "open", "time": "2026-11-14T22:30:00"}]}
        # the second round also carries the agent's mark: feedback judged up to then has been acted on
        feedback2 = {"agent_seen": "2026-11-15T12:00:00.000Z",
                     "items": [dict(fixed_a, note="still slow", status="open", time="2026-11-16T22:00:00",
                                    history=[{k: v for k, v in fixed_a.items() if k != "id"}])] + feedback["items"][1:]}
        out = self.run_js(["review-kit.js", "posts-queue.js", "posts-review.js"], {
            "posts": posts, "reels": reels, "paths": [r["path"] for r in reels["reels"]],
            "feedback": feedback, "feedback2": feedback2})
        fb = out["fb"]
        # the fixed ones first (latest fix first: c, then a), then the rest newest first
        self.assertEqual(fb["pending"], ["c", "a", "b"])
        self.assertEqual(fb["count"], 3)
        self.assertEqual(fb["kinds"], {"a": None, "b": None, "c": None, "d": "shortlist", "e": "queue", "f": "shortlist"})
        self.assertEqual(fb["fixOf"]["d"], "y")                        # Reviewed shows the fix on d
        self.assertIsNone(fb["fixOf"]["e"])                            # a handled Post + note is no fix
        agent = fb["agent"]
        self.assertIn("## Shortlisted: fix these (2)", agent)          # d and f; a returned reel is not open work
        self.assertNotIn("/a.mp4", agent)
        self.assertIn('"fixed": "<what you changed', agent)
        fb2 = out["fb2"]
        self.assertEqual(fb2["pending"], ["c", "b"])
        self.assertEqual(fb2["kinds"]["a"], "shortlist")
        self.assertIn("Fix: still slow", fb2["agent"])
        # no mark from the agent yet: one whole list, and the copy tells the agent which time to write back
        self.assertNotIn("### New", agent)
        self.assertIn('set "agent_seen": "2026-11-1', agent)
        # with the mark: what he judged after it comes first as new (a's new note, d shortlisted again); f's older
        # note is still open work; the posted reel with no note of its own is counted, not listed
        agent2 = fb2["agent"]
        self.assertIn("2 of these 4 reels are NEW", agent2)
        short2 = agent2[agent2.index("## Shortlisted"):agent2.index("## Rejected")]
        self.assertIn("### New (2)", short2)
        self.assertLess(short2.index("/a.mp4"), short2.index("### You have had these before (1)"))
        self.assertLess(short2.index("### You have had these before (1)"), short2.index("/f.mp4"))
        posted2 = agent2[agent2.index("## Posted"):]
        self.assertIn("(and 1 more with stars only", posted2)
        self.assertNotIn("/e.mp4", posted2)


    # ── Saved for a vlog and Private (owner 2026-12-03) ──
    def test_maybe_is_a_pool_of_its_own_never_posted(self):
        """Owner 2026-12-22: "a new button too called Maybe which goes into a separate pool (not to post) that ill consider
        and save for later". A reel there is neither to review nor reviewed nor queued; any verdict takes it out."""
        reels = {"reels": [{"id": i, "path": f"/SFC/{i}.mp4", "delivered": "2026-12-22"} for i in ("a", "b", "c", "s")]}
        doc = {"version": 1, "posts": [], "reel_queue": {"items": [], "span_days": 14,
                                                          "shortlist": [{"id": "/SFC/s.mp4", "path": "/SFC/s.mp4"}]}}
        m = self.run_js(["posts-queue.js", "review-kit.js", "posts-review.js"], {"maybe": {"doc": doc, "reels": reels}})["m"]
        self.assertEqual((m[0]["pending"], m[0]["maybe"], m[0]["n"]), (["a", "b", "c"], [], [3, 0]))
        self.assertEqual((m[1]["pending"], sorted(m[1]["maybe"]), m[1]["n"]), (["c"], ["a", "b"], [1, 2]))
        self.assertEqual((m[1]["queue"], m[1]["reviewed"]), ([], ["s"]))
        self.assertEqual((m[2]["pending"], m[2]["maybe"]), (["a", "c"], ["b"]))
        self.assertEqual((m[3]["queue"], m[3]["maybe"], m[3]["stored"]), (["/SFC/b.mp4"], [], []))
        self.assertEqual((m[4]["short"], m[4]["maybe"], m[4]["reviewed"]), ([], ["s"], ["b"]))
        self.assertEqual((m[5]["maybe"], sorted(m[5]["reviewed"])), ([], ["b", "s"]))

    def test_tidy_keeps_private_vlog_and_reject_rules(self):
        """Every save: a private reel is nowhere else (a posted line stays posted, and a posted reel can't be private);
        a rejected reel is not queued; a vlog mark only on a reel still to post, and a marked queued reel is held."""
        q = {"items": [{"path": "/r/a.mp4", "status": "valid"},               # marked: held
                       {"path": "/r/b.mp4", "status": "pending"},             # private: leaves the queue
                       {"path": "/r/c.mp4", "status": "posted"},              # posted: stays, can't be private or marked
                       {"path": "/r/e.mp4", "status": "valid"}],              # rejected: leaves
             "shortlist": [{"path": "/r/d.mp4"}, {"path": "/r/b.mp4"}],
             "for_vlog": ["/r/a.mp4", "/r/d.mp4", "/r/b.mp4", "/r/c.mp4", "/r/a.mp4"],
             "private": [{"path": "/r/b.mp4"}, {"path": "/r/c.mp4"}, {"path": "/r/f.mp4"}, {"path": "/r/b.mp4"}]}
        rj = {"items": [{"path": "/r/e.mp4", "reason": "boring"}, {"path": "/r/f.mp4", "reason": "too slow"}]}
        q2, rj2 = self.run_js(["posts-queue.js"], {"tidy": {"q": q, "rj": rj}})["tidy"]
        self.assertEqual([(i["path"], i.get("hold")) for i in q2["items"]],
                         [("/r/a.mp4", True), ("/r/c.mp4", None)])
        self.assertEqual([i["path"] for i in q2["shortlist"]], ["/r/d.mp4"])
        self.assertEqual(q2["for_vlog"], ["/r/a.mp4", "/r/d.mp4"])
        self.assertEqual([i["path"] for i in q2["private"]], ["/r/b.mp4", "/r/f.mp4"])
        self.assertEqual([i["path"] for i in rj2["items"]], ["/r/e.mp4"])        # f: private, not rejected
        empty, _ = self.run_js(["posts-queue.js"], {"tidy": {"q": {"items": [], "for_vlog": [], "private": []},
                                                             "rj": {"items": []}}})["tidy"]
        self.assertEqual(empty, {"items": []})

    def test_saved_for_a_vlog_and_private_decisions(self):
        """A private reel is decided (not to review), its own kind, not rejected; a marked reel on the shortlist or held in
        the queue says forVlog; the agent's copy has the vlog tag and, since 2026-12-12 (Reels ▸ Private has its own),
        no private reel and no Private section."""
        sfc = "/Volumes/Crucial X9/Short Form Content"
        new = f"{sfc}/New 2026-12-02"
        reels = {"reels": [
            {"id": "chk", "path": f"{new}/dec02_light_checkpoint.mp4", "delivered": "2026-12-02"},
            {"id": "dirt", "path": f"{new}/dec02_way_dirt.mp4", "delivered": "2026-12-02"},
            {"id": "walk", "path": f"{sfc}/New 2026-11-27/top27_evening_stroll.mp4", "delivered": "2026-11-27"},
            {"id": "plain", "path": f"{new}/plain.mp4", "delivered": "2026-12-02"},
            {"id": "todo", "path": f"{new}/todo.mp4", "delivered": "2026-12-02"},
        ]}
        posts = {"version": 5, "posts": [], "reel_queue": {
            "items": [{"path": f"{new}/dec02_way_dirt.mp4", "status": "valid", "hold": True, "added": "2026-12-03T10:00:00Z"},
                      {"path": f"{new}/plain.mp4", "status": "valid", "added": "2026-12-03T09:00:00Z"}],
            "shortlist": [{"path": f"{new}/dec02_light_checkpoint.mp4", "added": "2026-12-03T11:00:00Z"}],
            "for_vlog": [f"{new}/dec02_light_checkpoint.mp4", f"{new}/dec02_way_dirt.mp4"],
            "private": [{"id": "x", "path": f"{sfc}/New 2026-11-27/top27_evening_stroll.mp4", "time": "2026-12-04T10:00:00Z",
                         "note": "private footage, keep the concept"}]},
            "reel_rejects": {"items": []}}
        out = self.run_js(["review-kit.js", "posts-queue.js", "posts-review.js"], {
            "posts": posts, "reels": reels, "paths": [r["path"] for r in reels["reels"]], "agent": True})
        d = out["decisions"]
        self.assertEqual([x and x["kind"] for x in d], ["shortlist", "queue", "private", "queue", None])
        self.assertTrue(d[0]["forVlog"])
        self.assertTrue(d[1]["forVlog"] and d[1]["held"])
        self.assertNotIn("forVlog", d[3])
        self.assertEqual(d[2]["note"], "private footage, keep the concept")
        self.assertEqual(out["forVlog"], [True, True, False, False, False])
        self.assertEqual(out["pending"], ["todo"])
        self.assertEqual(out["counts"], {"loaded": True, "queue": 2, "shortlist": 1, "rejected": 0, "private": 1,
                                         "forVlog": 2, "noInstagram": 0, "maybe": 0})
        agent = out["agent"]
        self.assertNotIn("## Private", agent)
        self.assertNotIn("top27_evening_stroll", agent)
        self.assertNotIn("private footage", agent)
        self.assertIn("[saved for a vlog: held until I release it]", agent)
        self.assertIn("Private reels are not in this list", agent)


if __name__ == "__main__":
    unittest.main()
