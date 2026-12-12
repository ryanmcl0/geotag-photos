"""Posts ▸ Reels ▸ Private (owner 2026-12-12 23:20: "a separate tab … specifically for private reels and the feedback
never has a post button at all … a separate queue so private and public will be completely separated").

- the local helper (tools/reels_local.py private_review): Keep (stars and a note optional), Shortlist… (note
  required, the "Fixed, to recheck" loop with history), Reject… (reason optional), Undo, Not private; only the two
  private files are written, never reel_feedback.json or reel_ratings.json;
- the page (run under node with a stub window): which reels are private (the reel list's "private", or the Private
  mark; "Not private" overrides the first), the public Review never lists one (To review, Reviewed, counts, Feedback
  to agent), the Private tab's To review / Reviewed and its own agent text, the paste box refuses one;
- posts-private.js has no way to post: no Post, no P key, nothing that writes the post queue or the public files.

    python3 -m unittest tests.test_reels_private_tab
"""
import datetime as dt
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
JS = REPO / "web" / "js"
sys.path.insert(0, str(REPO / "tools"))
import reels_local as R  # noqa: E402

SFC = "/Volumes/Crucial X9/Short Form Content"
PRIV = f"{SFC}/New 2026-12-11 (private, never posted)"
REELS = {"reels": [
    {"id": "crane", "path": f"{PRIV}/private_crane_china_long.mp4", "title": "Cranes", "trip": "new-priv",
     "delivered": "2026-12-11", "private": True},
    {"id": "kl", "path": f"{PRIV}/private_eskilite_kuala_lumpur.mp4", "title": "KL", "trip": "new-priv",
     "delivered": "2026-12-11", "private": True},
    {"id": "khh", "path": f"{PRIV}/private_eskilite_kaohsiung.mp4", "title": "Kaohsiung", "trip": "new-priv",
     "delivered": "2026-12-11", "private": True},
    {"id": "back", "path": f"{PRIV}/private_eskilite_30000km.mp4", "title": "China", "trip": "new-priv",
     "delivered": "2026-12-11", "private": True},
    {"id": "pub", "path": f"{SFC}/2024 Mongolia/1 Days/pub.mp4", "title": "Pub", "trip": "mn", "delivered": "2026-12-01",
     "private": False},
    {"id": "marked", "path": f"{SFC}/2024 Mongolia/1 Days/marked.mp4", "title": "Marked", "trip": "mn",
     "delivered": "2026-12-02"},
    {"id": "old", "path": f"{SFC}/2024 Mongolia/1 Days/old.mp4", "title": "Old", "trip": "mn", "delivered": "2026-11-01"},
]}


class Helper(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "reels.json").write_text(json.dumps(REELS))
        self.old = (R.ROOT, R.FEEDBACK, R.RATINGS, R.PRIVATE_REVIEWS, R.PRIVATE_FEEDBACK)
        R.ROOT, R.FEEDBACK, R.RATINGS = self.root, self.root / "reel_feedback.json", self.root / "reel_ratings.json"
        R.PRIVATE_REVIEWS, R.PRIVATE_FEEDBACK = self.root / "private_reviews.json", self.root / "private_feedback.json"

    def tearDown(self):
        R.ROOT, R.FEEDBACK, R.RATINGS, R.PRIVATE_REVIEWS, R.PRIVATE_FEEDBACK = self.old
        self.tmp.cleanup()

    def items(self):
        return {it["id"]: it for it in json.loads(R.PRIVATE_REVIEWS.read_text())["items"]}

    def notes(self):
        return json.loads(R.PRIVATE_FEEDBACK.read_text())["items"] if R.PRIVATE_FEEDBACK.exists() else []

    def test_empty_state(self):
        self.assertEqual(R.private_state(), {"reviews": {"items": [], "not_private": []}, "feedback": {"items": []}})

    def test_keep_with_stars_and_a_note(self):
        t = dt.datetime(2026, 12, 12, 23, 30)
        code, doc = R.private_review({"id": "crane", "verdict": "keep", "stars": 4, "note": " good climbs "}, t)
        self.assertEqual(code, 200)
        it = self.items()["crane"]
        self.assertEqual((it["verdict"], it["stars"], it["note"], it["path"], it["time"]),
                         ("keep", 4, "good climbs", REELS["reels"][0]["path"], "2026-12-12T23:30:00"))
        n = self.notes()
        self.assertEqual([(x["id"], x["kind"], x["status"], x["note"]) for x in n], [("crane", "keep", "open", "good climbs")])
        # the stars changed only: the note is not written again
        R.private_review({"id": "crane", "verdict": "keep", "stars": 5, "note": "good climbs"}, t)
        self.assertEqual(self.items()["crane"]["stars"], 5)
        self.assertEqual(len(self.notes()), 1)
        self.assertEqual(doc["reviews"]["items"][0]["id"], "crane")
        # never the public files, never the Posts document
        self.assertFalse(R.FEEDBACK.exists())
        self.assertFalse(R.RATINGS.exists())

    def test_shortlist_needs_a_note_and_follows_the_fix_loop(self):
        self.assertEqual(R.private_review({"id": "kl", "verdict": "shortlist"})[0], 400)
        R.private_review({"id": "kl", "verdict": "shortlist", "note": "too many cuts"}, dt.datetime(2026, 12, 12, 0, 30))
        n = self.notes()
        self.assertEqual((n[0]["kind"], n[0]["status"]), ("fix", "open"))
        # the agent fixes it (as the private Feedback to agent says), then he shortlists it again
        doc = json.loads(R.PRIVATE_FEEDBACK.read_text())
        doc["items"][0].update(status="handled", fixed="fewer cuts", fixed_time="2026-12-12T17:27:09")
        R.PRIVATE_FEEDBACK.write_text(json.dumps(doc))
        R.private_review({"id": "kl", "verdict": "shortlist", "note": "still too fast"}, dt.datetime(2026, 12, 12, 23, 0))
        n = self.notes()
        self.assertEqual(len(n), 1)
        self.assertEqual((n[0]["note"], n[0]["status"]), ("still too fast", "open"))
        self.assertEqual([h["fixed"] for h in n[0]["history"]], ["fewer cuts"])
        # Undo: the verdict goes and the fixed round comes back as it was
        R.private_review({"id": "kl", "undo": True})
        self.assertNotIn("kl", self.items())
        n = self.notes()
        self.assertEqual((n[0]["status"], n[0]["fixed"], n[0]["note"]), ("handled", "fewer cuts", "too many cuts"))

    def test_reject_takes_the_open_note_away_and_says_why(self):
        R.private_review({"id": "khh", "verdict": "shortlist", "note": "x"})
        R.private_review({"id": "khh", "verdict": "reject", "reason": ""})
        self.assertEqual(self.items()["khh"]["reason"], "No reason given")
        self.assertEqual(self.notes(), [])
        R.private_review({"id": "khh", "verdict": "reject", "reason": "boring"})
        self.assertEqual(self.items()["khh"]["reason"], "boring")

    def test_not_private_and_back(self):
        R.private_review({"id": "back", "not_private": True}, dt.datetime(2026, 12, 12, 23, 0))
        doc = json.loads(R.PRIVATE_REVIEWS.read_text())
        self.assertEqual(doc["not_private"], [{"id": "back", "path": REELS["reels"][3]["path"], "time": "2026-12-12T23:00:00"}])
        R.private_review({"id": "back", "not_private": True})
        self.assertEqual(len(json.loads(R.PRIVATE_REVIEWS.read_text())["not_private"]), 1)
        R.private_review({"id": "back", "not_private": False})
        self.assertEqual(json.loads(R.PRIVATE_REVIEWS.read_text())["not_private"], [])

    def test_refusals(self):
        self.assertEqual(R.private_review({"id": "nope", "verdict": "keep"})[0], 400)
        self.assertEqual(R.private_review({"id": "crane", "verdict": "post"})[0], 400)       # there is no Post here
        self.assertEqual(R.private_review({"id": "crane", "verdict": "queue"})[0], 400)
        self.assertEqual(R.private_review({"id": "crane", "verdict": "keep", "stars": 6})[0], 400)
        self.assertEqual(R.private_review({"id": "crane", "verdict": "keep", "stars": True})[0], 400)
        self.assertFalse(R.PRIVATE_REVIEWS.exists())

    def test_the_public_notes_keep_their_post_kind(self):
        """The generalised reel_feedback still treats a public Post + note as before."""
        R.reel_feedback({"id": "pub", "note": "great", "kind": "post"})
        R.reel_feedback({"id": "pub", "note": "keep?", "kind": "keep"})          # not a public kind: a fix note
        kinds = [it["kind"] for it in json.loads(R.FEEDBACK.read_text())["items"]]
        self.assertEqual(kinds, ["fix"])                                        # one open note per reel
        self.assertFalse(R.PRIVATE_FEEDBACK.exists())


RUNNER = r"""
const fs = require('fs');
const store = {};
global.window = global;
global.location = { hostname: 'localhost', hash: '', pathname: '/posts.html', search: '' };
global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
global.document = { addEventListener() {}, dispatchEvent() {}, getElementById() { return null; } };
global.CustomEvent = function (t, o) { this.type = t; this.detail = o && o.detail; };
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const calls = [];
global.fetch = async (url, opts) => {
    calls.push([String(url), (opts && opts.method) || 'GET']);
    const body = String(url).includes('/reels/private') ? input.private : String(url).includes('/api/posts') ? input.posts : null;
    return { ok: !!body, status: body ? 200 : 404, json: async () => body, text: async () => JSON.stringify(body) };
};
const [, , dir, ...files] = process.argv;
files.forEach(f => new Function(fs.readFileSync(dir + '/' + f, 'utf8'))());
(async () => {
    const out = {};
    window.ReelsSite = { state: () => ({ queue: [], posted: {}, captions: {} }), api: '' };
    await window.PostsQueue.ready();
    window.PostsReview.setDoc(input.reels);
    await window.PostsPrivate.setDoc(input.reels);
    const P = window.PostsPrivate, V = window.PostsReview;
    out.isPrivate = Object.fromEntries(input.reels.reels.map(r => [r.id, P.isPrivate(r)]));
    out.publicPending = V.pending(input.reels).map(r => r.id);
    out.publicReviewed = V.reviewed(input.reels).map(x => x.r.id);
    out.publicCount = V.count();
    out.publicAgent = V.agentText(V.reviewed(input.reels));
    out.privatePending = P.pending(input.reels).map(r => r.id);
    out.privateReviewed = P.reviewed(input.reels).map(x => [x.r.id, x.d.verdict, x.d.stars || null, !!x.d.implicit]);
    out.privateCount = P.count();
    out.privateAgent = P.agentText(P.reviewed(input.reels), undefined, '2026-12-12T23:45:00Z');
    out.pastePrivate = input.paste.map(p => P.isPrivatePath(p));
    const before = calls.length;
    await window.PostsQueue.addPaths(input.paste, 'queue', true);
    out.putsAfterPaste = calls.slice(before).filter(c => c[1] === 'PUT').length;
    console.log(JSON.stringify(out));
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class Page(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        posts = {"version": 3, "posts": [], "reel_queue": {
            "items": [{"id": "q", "path": f"{SFC}/2024 Mongolia/1 Days/old.mp4", "status": "valid"}],
            "private": [{"id": "m", "path": f"{SFC}/2024 Mongolia/1 Days/marked.mp4", "time": "2026-12-10T10:00:00Z",
                         "note": "my own"}]},
            "reel_rejects": {"items": []}}
        private = {
            "reviews": {"items": [
                {"id": "kl", "verdict": "shortlist", "note": "too many cuts", "time": "2026-12-12T00:29:52"},
                {"id": "khh", "verdict": "keep", "stars": 4, "time": "2026-12-12T18:44:26"}],
                "not_private": [{"id": "back", "path": REELS["reels"][3]["path"], "time": "2026-12-12T23:00:00"}]},
            "feedback": {"agent_seen": "2026-12-12T10:00:00Z", "items": [
                {"id": "kl", "kind": "fix", "note": "too many cuts", "status": "handled", "fixed": "9 shots instead of 24",
                 "fixed_time": "2026-12-12T17:27:09"}]}}
        paste = [REELS["reels"][0]["path"], "/elsewhere/private_crane_china_long.mp4", REELS["reels"][3]["path"]]
        p = subprocess.run(["node", "-e", RUNNER, "x", str(JS), "review-kit.js", "posts-queue.js", "posts-review.js",
                            "posts-private.js"], input=json.dumps({"reels": REELS, "posts": posts, "private": private,
                                                                   "paste": paste}),
                           capture_output=True, text=True, timeout=60)
        if p.returncode:
            raise AssertionError(p.stderr)
        cls.out = json.loads(p.stdout)

    def test_the_one_rule(self):
        self.assertEqual(self.out["isPrivate"], {"crane": True, "kl": True, "khh": True, "back": False, "pub": False,
                                                 "marked": True, "old": False})

    def test_the_public_review_never_lists_a_private_reel(self):
        self.assertEqual(self.out["publicPending"], ["back", "pub"])       # "back" was moved to the public Review
        self.assertEqual(self.out["publicReviewed"], ["old"])
        self.assertEqual(self.out["publicCount"], 2)
        agent = self.out["publicAgent"]
        self.assertNotIn("## Private", agent)
        for name in ("private_crane", "private_eskilite_kuala", "private_eskilite_kaohsiung", "marked.mp4"):
            self.assertNotIn(name, agent)

    def test_the_private_tab(self):
        # kl's shortlist was fixed after it: back to judge, first; the marked reel is kept (its note from Review)
        self.assertEqual(self.out["privatePending"], ["kl", "crane"])
        self.assertEqual(self.out["privateCount"], 2)
        self.assertEqual(self.out["privateReviewed"], [["khh", "keep", 4, False], ["marked", "keep", None, True]])
        a = self.out["privateAgent"]
        self.assertIn("ALL OF THESE ARE PRIVATE: never post them", a)
        self.assertIn('"agent_seen": "2026-12-12T23:45:00.000Z"', a)
        self.assertIn("private_feedback.json", a)
        self.assertIn("4/5 stars", a)
        self.assertIn("Note: my own", a)
        self.assertNotIn("reel_feedback.json", a)
        self.assertIn("[NEW]", a)

    def test_the_paste_box_refuses_a_private_reel(self):
        self.assertEqual(self.out["pastePrivate"], [True, True, False])
        # crane (by path and by file name) refused, "back" (moved to the public Review) is taken: one save
        self.assertEqual(self.out["putsAfterPaste"], 1)


class Migration(unittest.TestCase):
    """tools/private_reels_migrate.py: a private reel's public state moves to the private files; one he put in the
    post queue (or that is posted) stays public and gets "private": false in its folder's labels; no note is lost."""
    def test_the_move(self):
        import private_reels_migrate as M
        crane, kl, khh, back = (REELS["reels"][i]["path"] for i in range(4))
        handled = {"id": "kl", "path": kl, "note": "too many cuts", "kind": "fix", "status": "handled",
                   "time": "2026-12-12T00:29:52", "fixed": "9 shots", "fixed_time": "2026-12-12T17:27:09"}
        post_note = {"id": "back", "path": back, "note": "fine to post", "kind": "post", "status": "handled",
                     "time": "2026-12-12T18:45:57"}
        other = {"id": "pub", "note": "x", "kind": "fix", "status": "open"}
        q = {"items": [{"id": back, "path": back, "status": "valid"}, {"id": "o", "path": REELS["reels"][6]["path"]}],
             "shortlist": [{"id": kl, "path": kl, "added": "2026-12-12T00:29:52.000Z"}],
             "private": [{"id": khh, "path": "/other/copy/private_eskilite_kaohsiung.mp4", "time": "2026-12-12T18:44:00Z"},
                         {"id": "m", "path": REELS["reels"][5]["path"], "time": "2026-12-10T10:00:00Z", "note": "mine"}],
             "for_vlog": [kl]}
        rj = {"items": [{"id": crane, "path": crane, "reason": "robotic", "rejected": "2026-12-12T12:00:00Z"}]}
        ratings = {"items": {"khh": {"stars": 4}, "back": {"stars": 2}, "marked": {"stars": 3}, "pub": {"stars": 5}}}
        m = M.migrate(REELS, q, rj, {"items": [handled, post_note, other], "agent_seen": "t"}, ratings, {"posted": {}},
                      {}, {})
        v = {it["id"]: it for it in m["previews"]["items"]}
        self.assertEqual((v["crane"]["verdict"], v["crane"]["reason"]), ("reject", "robotic"))
        self.assertEqual((v["kl"]["verdict"], v["kl"]["note"], v["kl"]["time"]),
                         ("shortlist", "too many cuts", "2026-12-12T00:29:52.000Z"))
        self.assertEqual((v["khh"]["verdict"], v["khh"]["stars"]), ("keep", 4))
        self.assertEqual((v["marked"]["verdict"], v["marked"]["stars"], v["marked"]["note"]), ("keep", 3, "mine"))
        self.assertNotIn("back", v)                                   # in the post queue: stays public
        self.assertEqual(m["public_ids"], ["back"])
        self.assertEqual(m["labels"], {f"{SFC}/New 2026-12-11 (private, never posted)/reel_labels.json":
                                       ["private_eskilite_30000km"]})
        # the notes: kl's handled fix moved whole; back's stays public; nothing lost
        self.assertEqual(m["pfeedback"]["items"], [handled])
        self.assertEqual(m["feedback"]["items"], [post_note, other])
        self.assertEqual(m["feedback"]["agent_seen"], "t")
        self.assertEqual(sorted(m["ratings"]["items"]), ["back", "pub"])
        # the Posts document: kl off the shortlist and the vlog marks, crane off the reject list, khh's mark gone; the
        # marked (rule b) reel keeps its mark; the queue untouched
        self.assertNotIn("shortlist", m["q"])
        self.assertNotIn("for_vlog", m["q"])
        self.assertEqual([i["id"] for i in m["q"]["private"]], ["m"])
        self.assertEqual(m["q"]["items"], q["items"])
        self.assertEqual(m["rj"]["items"], [])
        self.assertEqual(q["shortlist"][0]["path"], kl)                # the input is never changed
        # run again on the result: nothing more moves
        m2 = M.migrate(REELS, m["q"], m["rj"], m["feedback"], m["ratings"], {"posted": {}}, m["previews"], m["pfeedback"])
        self.assertEqual(m2["previews"], m["previews"])
        self.assertEqual(m2["pfeedback"], m["pfeedback"])
        self.assertEqual(m2["moved_notes"], [])

    def test_a_posted_tick_keeps_it_public(self):
        import private_reels_migrate as M
        m = M.migrate(REELS, {"items": []}, {"items": []}, {}, {}, {"posted": {"crane": "2026-12-12"}}, {}, {})
        self.assertIn("crane", m["public_ids"])


class NoPostOnThePrivateTab(unittest.TestCase):
    def test_nothing_there_can_post(self):
        js = (JS / "posts-private.js").read_text()
        code = "\n".join(line for line in js.splitlines() if not line.lstrip().startswith(("*", "//", "/*")))
        for never in ("addPaths", "reel_queue", "/reels/rating", "/reels/feedback", "/api/posts", "setForVlog",
                      "setNoInstagram", "'Post", '"Post', "rvw-post'", "k === 'p'", "k === 'P'", "markPrivate"):
            self.assertNotIn(never, code, never)
        self.assertIn("'/reels/private'", code)

    def test_the_section_is_a_tab_of_the_reels_page(self):
        self.assertIn("['private', 'Private',", (JS / "posts-reels.js").read_text())
        html = (REPO / "web" / "posts.html").read_text()
        self.assertLess(html.index("js/posts-review.js"), html.index("js/posts-private.js"))
        self.assertLess(html.index("js/posts-private.js"), html.index("js/posts-reels.js"))


if __name__ == "__main__":
    unittest.main()
