"""Posts ▸ Reels: TikTok + rednote only and the platform chips (owner 2026-12-11), run under node with a stub window
(no browser) and in python:

- "TikTok + rednote only…" (owner 11 Dec 01:35, talking-to-camera reels he is more confident posting only there): the
  reel_queue list no_instagram is kept like for_vlog (tidy: off with a reject, Private or a posted line; kept on the
  shortlist through the fix loop), decisionOf says noInstagram, the queue line's status says it never goes to
  Instagram, the counts have it, Feedback to agent lists them in their own section (not under Posted);
- tools/reels_local.py mark --no-instagram / --all-platforms (apply_marks);
- functions/api/posts.ts keeps the list and refuses a bad one;
- posts-platforms.js: platforms.json read carefully (a missing file or the dev server's HTML page = no chips), a reel
  found by its path, else its file name, or by its key; the chips' words.

    python3 -m unittest tests.test_reels_platforms
"""
import datetime as dt
import importlib.util
import json
import shutil
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
JS = HERE.parent / "web" / "js"
TS = HERE.parent / "functions" / "api" / "posts.ts"

_tab = importlib.util.spec_from_file_location("reels_tab_runner", HERE / "test_reels_tab.py")
TAB = importlib.util.module_from_spec(_tab)
_tab.loader.exec_module(TAB)
_rl = importlib.util.spec_from_file_location("reels_local_platforms", HERE.parent / "tools" / "reels_local.py")
R = importlib.util.module_from_spec(_rl)
_rl.loader.exec_module(R)

PLAT = r"""
const fs = require('fs');
global.window = global;
global.document = { addEventListener() {}, dispatchEvent() {}, createElement(t) { return { tag: t, children: [],
    appendChild(c) { this.children.push(c); return c; } }; } };
global.CustomEvent = function (t, o) { this.type = t; this.detail = o && o.detail; };
let body = null;
global.fetch = async () => ({ ok: body !== null, status: body !== null ? 200 : 404, text: async () => body });
new Function(fs.readFileSync(process.argv[process.argv.length - 1], 'utf8'))();
const rec = JSON.parse(fs.readFileSync(0, 'utf8'));
(async () => {
    const P = window.PostsPlatforms;
    const out = {};
    out.valid = [P.valid(rec), P.valid({ version: 2, reels: {} }), P.valid(null), P.valid({ version: 1, reels: [] })];
    await P.load(true);
    out.noFile = [P.made(), P.forPath('/ssd/a.mp4'), P.chipsEl(P.forPath('/ssd/a.mp4'))];
    body = '<!DOCTYPE html><html>';
    await P.load(true);
    out.html = [P.made(), P.forPath('/ssd/a.mp4')];
    body = JSON.stringify(rec);
    await P.load(true);
    out.made = P.made();
    const words = e => P.chipsOf(e).map(c => [c.text, c.cls, c.url]);
    out.a = words(P.forPath('/ssd/a.mp4'));
    out.byName = P.forPath('/elsewhere/a.mp4').key;
    out.byKey = words(P.forKey('talk'));
    out.planned = words(P.forPath('/ssd/u1.mp4'));
    out.none = P.forPath('/ssd/nothing.mp4');
    out.el = P.chipsEl(P.forPath('/ssd/a.mp4')).children.map(c => [c.tag, c.className, c.textContent, c.href || null]);
    console.log(JSON.stringify(out));
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
"""

SNAP = {"version": 1, "made": "2026-12-11T20:00:00+00:00", "reels": {
    "/ssd/a.mp4": {"key": "a", "ig": {"status": "posted", "at": "2026-11-16T17:00:00+00:00"},
                   "tiktok": {"status": "scheduled", "at": "2026-12-16T20:00:00+00:00", "url": "https://www.tiktok.com/x"},
                   "xhs": {"status": "posted", "at": "2026-12-10T12:00:00+00:00"}},
    "/ssd/u1.mp4": {"key": "u1", "ig": {"status": "planned", "at": "2026-12-20T12:00:00+00:00"},
                    "tiktok": {"status": "todo", "at": None}, "xhs": {"status": "failed", "at": None}},
    "/ssd/talk.mp4": {"key": "talk", "no_instagram": True, "ig": {"status": "none", "at": None},
                      "tiktok": {"status": "ready", "at": None}, "xhs": {"status": "skip", "at": None,
                                                                         "url": "javascript:alert(1)"}}}}

VALIDATE = r"""
const fs = require('fs');
const { stripTypeScriptTypes } = require('module');
const src = fs.readFileSync(process.argv[1], 'utf8');
const consts = [...src.matchAll(/^const (MAX_QUEUE_LINES|QUEUE_STATUSES|QUEUE_TEXT)\b[^;]*;/gms)].map(m => m[0]).join('\n');
const start = src.indexOf('function validQueue');
const end = src.indexOf('\n}\n', start) + 3;
const code = stripTypeScriptTypes(consts + '\n' + src.slice(start, end) + '\nmodule.exports = validQueue;');
const m = { exports: {} };
new Function('module', code)(m);
console.log(JSON.stringify(JSON.parse(fs.readFileSync(0, 'utf8')).map(c => m.exports(c))));
"""


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class NoInstagramPageTest(unittest.TestCase):

    def js(self, files, payload):
        p = subprocess.run(["node", "-e", TAB.RUNNER, "x", str(JS), *files], input=json.dumps(payload),
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def test_tidy_keeps_the_mark_like_for_vlog(self):
        q = {"items": [{"path": "/r/a.mp4", "status": "valid"},             # marked, queued: stays, not held
                       {"path": "/r/c.mp4", "status": "posted"},            # posted: the mark goes
                       {"path": "/r/e.mp4", "status": "valid"}],            # rejected: leaves, the mark too
             "shortlist": [{"path": "/r/d.mp4"}],                           # through the fix loop: kept
             "no_instagram": ["/r/a.mp4", "/r/c.mp4", "/r/d.mp4", "/r/e.mp4", "/r/p.mp4", "/r/a.mp4"],
             "private": [{"path": "/r/p.mp4"}]}
        rj = {"items": [{"path": "/r/e.mp4", "reason": "boring"}]}
        q2, _ = self.js(["posts-queue.js"], {"tidy": {"q": q, "rj": rj}})["tidy"]
        self.assertEqual(q2["no_instagram"], ["/r/a.mp4", "/r/d.mp4"])
        self.assertEqual([(i["path"], i.get("hold")) for i in q2["items"]], [("/r/a.mp4", None), ("/r/c.mp4", None)])
        empty, _ = self.js(["posts-queue.js"], {"tidy": {"q": {"items": [], "no_instagram": []}, "rj": {"items": []}}})["tidy"]
        self.assertEqual(empty, {"items": []})

    def test_decisions_counts_and_the_agents_section(self):
        sfc = "/Volumes/Crucial X9/Short Form Content/New 2026-12-11"
        reels = {"reels": [
            {"id": "talk", "path": f"{sfc}/talk_bro.mp4", "delivered": "2026-12-11"},
            {"id": "fix", "path": f"{sfc}/talk_fix.mp4", "delivered": "2026-12-11"},
            {"id": "plain", "path": f"{sfc}/plain.mp4", "delivered": "2026-12-11"}]}
        posts = {"version": 3, "posts": [], "reel_queue": {
            "items": [{"path": f"{sfc}/talk_bro.mp4", "status": "valid", "added": "2026-12-11T19:00:00Z"},
                      {"path": f"{sfc}/plain.mp4", "status": "valid", "added": "2026-12-11T18:00:00Z"}],
            "shortlist": [{"path": f"{sfc}/talk_fix.mp4", "added": "2026-12-11T19:30:00Z"}],
            "no_instagram": [f"{sfc}/talk_bro.mp4", "/another/copy/talk_fix.mp4"]},
            "reel_rejects": {"items": []}}
        out = self.js(["review-kit.js", "posts-queue.js", "posts-review.js"], {
            "posts": posts, "reels": reels, "paths": [r["path"] for r in reels["reels"]], "agent": True})
        d = out["decisions"]
        self.assertEqual([x["kind"] for x in d], ["queue", "shortlist", "queue"])
        self.assertTrue(d[0]["noInstagram"])
        self.assertTrue(d[1]["noInstagram"])                               # matched by its file name
        self.assertNotIn("noInstagram", d[2])
        self.assertEqual(out["counts"]["noInstagram"], 2)
        agent = out["agent"]
        sec = agent[agent.index("## TikTok + rednote only, not Instagram (1"):]           # the last section since 2026-12-12
        self.assertIn("talk_bro.mp4", sec)
        posted = agent[agent.index("## Posted"):agent.index("## TikTok + rednote only")]
        self.assertNotIn("talk_bro.mp4", posted)
        self.assertIn("plain.mp4", posted)
        short = agent[agent.index("## Shortlisted"):agent.index("## Rejected")]
        self.assertIn("[TikTok + rednote only once posted: never Instagram]", short)
        self.assertIn("TIKTOK + REDNOTE ONLY = approved, but never on Instagram", agent)

    def test_the_queue_line_says_it_never_goes_to_instagram(self):
        posts = {"version": 1, "posts": [], "reel_queue": {
            "items": [{"path": "/r/talk.mp4", "status": "valid"}, {"path": "/r/x.mp4", "status": "valid"}],
            "no_instagram": ["/r/talk.mp4"]}}
        runner = TAB.RUNNER.replace("out.counts = window.PostsQueue.counts();",
                                    "out.counts = window.PostsQueue.counts(); "
                                    "out.status = input.paths.map(p => window.PostsQueue.statusOf(p));")
        p = subprocess.run(["node", "-e", runner, "x", str(JS), "posts-queue.js"],
                           input=json.dumps({"posts": posts, "paths": ["/r/talk.mp4", "/r/x.mp4"]}),
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)["status"]
        self.assertEqual(st[0], ["Ready for TikTok + rednote only: never sent to Instagram", "ok"])
        self.assertEqual(st[1][0], "Ready: the bot will fit it in")


class NoInstagramMarkTest(unittest.TestCase):
    T = dt.datetime(2026, 12, 11, 20, 0, tzinfo=dt.timezone.utc)

    def test_mark_and_all_platforms(self):
        q = {"items": [{"path": "/r/posted.mp4", "status": "posted"}, {"path": "/r/talk.mp4", "status": "valid"}],
             "shortlist": [{"path": "/r/fix.mp4"}]}
        q2, rj2, said = R.apply_marks(q, {"items": []}, "no_instagram",
                                      ["/elsewhere/talk.mp4", "/r/fix.mp4", "/r/posted.mp4"], now=self.T)
        self.assertEqual(q2["no_instagram"], ["/r/talk.mp4", "/r/fix.mp4"])
        self.assertIn("never sent to Instagram", said[0][1])
        self.assertIn("on the shortlist", said[1][1])
        self.assertIn("already posted", said[2][1])
        self.assertNotIn("no_instagram", q)                                 # the input is never changed
        q3, _, said = R.apply_marks(q2, rj2, "all_platforms", ["/r/talk.mp4", "/r/other.mp4"], now=self.T)
        self.assertEqual(q3["no_instagram"], ["/r/fix.mp4"])
        self.assertIn("joins the Instagram schedule", said[0][1])
        self.assertIn("no mark there", said[1][1])
        q4, _, _ = R.apply_marks(q3, rj2, "private", ["/r/fix.mp4"], now=self.T)
        self.assertNotIn("no_instagram", q4)                                # private: the mark goes


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class SiteFunctionTest(unittest.TestCase):
    def test_the_list_is_kept_and_checked(self):
        cases = [{"items": [], "no_instagram": ["/r/a.mp4"]}, {"items": []},
                 {"items": [], "no_instagram": "/r/a.mp4"}, {"items": [], "no_instagram": [""]},
                 {"items": [], "no_instagram": [3]}]
        p = subprocess.run(["node", "-e", VALIDATE, str(TS)], input=json.dumps(cases), capture_output=True, text=True,
                           timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout), [True, True, False, False, False])
        self.assertIn("no_instagram?: string[]", TS.read_text())


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class PlatformChipsTest(unittest.TestCase):
    def test_platforms_json(self):
        p = subprocess.run(["node", "-e", PLAT, str(JS / "posts-platforms.js")], input=json.dumps(SNAP),
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        out = json.loads(p.stdout)
        self.assertEqual(out["valid"], [True, False, False, False])
        self.assertEqual(out["noFile"], [None, None, None])                 # no file: no chips
        self.assertEqual(out["html"], [None, None])                         # the dev server's HTML page: no chips
        self.assertEqual(out["made"], "2026-12-11T20:00:00+00:00")
        self.assertEqual(out["a"], [["IG posted", "on", None],
                                    ["TikTok 16 Dec 20:00 ✓ scheduled", "plan", "https://www.tiktok.com/x"],
                                    ["rednote posted", "on", None]])
        self.assertEqual(out["byName"], "a")
        self.assertEqual(out["planned"], [["IG 20 Dec 12:00", "plan", None], ["TikTok", "none", None],
                                          ["rednote failed", "bad", None]])
        self.assertEqual(out["byKey"], [["IG: not posted there", "none", None], ["TikTok file ready", "none", None],
                                        ["rednote skipped", "none", None]])     # never a javascript: link
        self.assertIsNone(out["none"])
        self.assertEqual(out["el"][1][:3], ["a", "plat-chip plat-plan", "TikTok 16 Dec 20:00 ✓ scheduled"])
        self.assertEqual(out["el"][0][:3], ["span", "plat-chip plat-on", "IG posted"])

    def test_the_page_loads_it(self):
        html = (HERE.parent / "web" / "posts.html").read_text()
        self.assertIn('<script src="js/posts-platforms.js"></script>', html)
        self.assertIn("PostsPlatforms.load()", (JS / "posts-reels.js").read_text())


if __name__ == "__main__":
    unittest.main()
