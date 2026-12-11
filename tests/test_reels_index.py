"""Posts ▸ Reels ▸ Index (owner 2026-12-11): the footage index in numbers (posts-index.js, against the video project's
index_stats.py contract, version 1), run under node with a stub window (no browser): the headline tiles, the ratings
bars, the growth history, the section count, and a missing report. Also that the page loads the part and the tab bar
lists it. Skipped when node is missing.

    python3 -m unittest tests.test_reels_index
"""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"
JS = WEB / "js"

RUNNER = r"""
const fs = require('fs');
global.window = global;
global.location = { hostname: 'localhost', hash: '', pathname: '/posts.html', search: '' };
global.localStorage = { getItem: () => null, setItem() {} };
global.document = { addEventListener() {}, dispatchEvent() {}, getElementById() { return null; } };
global.CustomEvent = function (t, o) { this.type = t; this.detail = o && o.detail; };
let body = null;
global.fetch = async () => ({ ok: !!body, status: body ? 200 : 404, text: async () => body });
new Function(fs.readFileSync(process.argv[process.argv.length - 1], 'utf8'))();
const rep = JSON.parse(fs.readFileSync(0, 'utf8'));
(async () => {
    const I = window.PostsIndex;
    const out = {};
    out.valid = [I.valid(rep), I.valid({ version: 2, totals: {}, read: {}, made: 'x' }), I.valid(null), I.valid({ version: 1 })];
    out.headline = I.headline(rep).map(h => [h.key, h.big, h.label, h.sub]);
    out.ratings = I.ratingRows(rep);
    out.moments = I.series(rep, 'moments').map(p => [p.at, p.v]);
    out.top = I.series(rep, 'top_rated').map(p => p.v);
    const xy = I.plot(I.series(rep, 'moments'), 320, 130, { l: 8, r: 8, t: 22, b: 20 });
    out.plot = xy.map(q => [Math.round(q.x), Math.round(q.y)]);
    out.short = [I.short(950), I.short(1319), I.short(63182), I.short(1250000)];
    out.usd = [I.usd(113.58), I.usd(3.09), I.usd(null)];
    out.countNone = I.count();
    body = JSON.stringify(rep);
    await I.load(true);
    out.count = I.count();
    out.momentsCount = I.momentsCount();
    body = '<!DOCTYPE html><html>';                 // the dev server's fallback page for a missing file
    await I.load(true);
    out.countMissing = I.count();
    console.log(JSON.stringify(out));
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
"""

REPORT = {
    "version": 1, "made": "2026-12-11T01:13:37",
    "moment_definition": "A moment is one stretch of a clip …",
    "totals": {"clips": 12226, "hours": 243.8, "tb": 6.84, "years": {"first": 2020, "last": 2026, "count": 7},
               "trips": 55, "public": 6225, "private": 6001,
               "cameras": [{"kind": "phone", "label": "Phone", "what": "", "clips": 4001, "hours": 17.3, "gb": 214,
                            "read": 3545},
                           {"kind": "drone", "label": "Drone", "what": "DJI", "clips": 2214, "hours": 28.7, "gb": 979,
                            "read": 2144}]},
    "read": {"clips": 11288, "share": 92.3, "parts": 13771, "moments": 63182, "avg_moment_s": 12.1,
             "ratings": {"1": 10785, "2": 23927, "3": 18490, "4": 8661, "5": 1319}, "top_rated": 1319,
             "four_plus": 9980,
             "models": [{"model": "claude-opus-5-5", "name": "Opus", "clips": 6160, "parts": 6583, "usd": 85.0}]},
    "speech": {"files": 3079, "sentences": 22230},
    "cost": {"reading_usd": 104.45, "redone_usd": 0.27, "other": [{"what": "Private flags", "usd": 4.14, "when": "2026-11"}],
             "other_usd": 8.86, "total_usd": 113.58, "models": [{"name": "Opus", "usd": 85.0}],
             "out": {"batches": 21, "requests": 4801, "est_usd": 70.6}},
    "history": [
        {"at": "2026-12-11T01:13:37", "clips_read": 11288, "moments": 63182, "top_rated": 1319, "spent_usd": 113.58},
        {"at": "2026-11-20T06:17:00", "clips_read": 10175, "moments": 58279, "spent_usd": 94.26},
        {"at": "not a time", "clips_read": 1, "moments": 1},
    ],
}


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class IndexTab(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        p = subprocess.run(["node", "-e", RUNNER, "--", str(JS / "posts-index.js")], input=json.dumps(REPORT),
                           capture_output=True, text=True, timeout=60)
        if p.returncode:
            raise AssertionError(p.stderr)
        cls.out = json.loads(p.stdout)

    def test_only_a_version_1_report_is_read(self):
        self.assertEqual(self.out["valid"], [True, False, False, False])

    def test_the_six_headline_tiles(self):
        h = {k: (big, label, sub) for k, big, label, sub in self.out["headline"]}
        self.assertEqual([k for k, *_ in self.out["headline"]], ["clips", "hours", "tb", "moments", "top", "cost"])
        self.assertEqual(h["clips"], ("12,226", "video clips", "2020–2026 · 55 trips"))
        self.assertEqual(h["hours"][0], "244")
        self.assertEqual(h["tb"][0], "6.8")
        self.assertEqual(h["moments"], ("63,182", "moments logged", "from 11,288 clips read"))
        self.assertEqual(h["top"], ("1,319", "five-star moments", "9,980 rated 4 or 5"))
        self.assertEqual(h["cost"][:2], ("$114", "cost so far"))

    def test_ratings_five_on_top_with_their_share(self):
        r = self.out["ratings"]
        self.assertEqual([x["stars"] for x in r], [5, 4, 3, 2, 1])
        self.assertEqual(r[0]["n"], 1319)
        self.assertAlmostEqual(sum(x["pct"] for x in r), 100.0, places=6)
        self.assertEqual(r[3]["width"], 100)                 # the biggest (2 stars) fills its bar

    def test_history_oldest_first_and_bad_points_dropped(self):
        self.assertEqual(self.out["moments"], [["2026-11-20T06:17:00", 58279], ["2026-12-11T01:13:37", 63182]])
        self.assertEqual(self.out["top"], [1319])            # the November point has no 5-star count
        (x0, y0), (x1, y1) = self.out["plot"]
        self.assertEqual((x0, x1), (8, 312))
        self.assertLess(y1, y0)                              # more moments sit higher
        self.assertGreaterEqual(y1, 22)

    def test_numbers_in_short(self):
        self.assertEqual(self.out["short"], ["950", "1.3k", "63k", "1.3M"])
        self.assertEqual(self.out["usd"], ["$114", "$3.09", "$0.00"])

    def test_section_count_is_the_moments(self):
        self.assertIsNone(self.out["countNone"])
        self.assertEqual(self.out["count"], "63k")
        self.assertEqual(self.out["momentsCount"], 63182)
        self.assertIsNone(self.out["countMissing"])


class Wiring(unittest.TestCase):
    def test_the_page_loads_the_part_before_the_tab(self):
        html = (WEB / "posts.html").read_text()
        self.assertIn('<script src="js/posts-index.js"></script>', html)
        self.assertLess(html.index("js/posts-index.js"), html.index("js/posts-reels.js"))

    def test_the_tab_bar_lists_index_and_draws_it(self):
        js = (JS / "posts-reels.js").read_text()
        self.assertRegex(js, r"\['index', 'Index', ")
        self.assertIn("PostsIndex.panel()", js)
        self.assertTrue(re.search(r"\.ix-tiles\s*\{", (WEB / "css" / "reels.css").read_text()))


if __name__ == "__main__":
    unittest.main()
