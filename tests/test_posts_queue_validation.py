"""functions/api/posts.ts validates reel_queue. The queue held 500 reels at most until 2026-12-12, when the owner's
queue reached it and every further save was refused ("Post queue: save failed (400)"). The validator isn't exported,
so its text is cut out of the file and run under node (stripping the TypeScript types); skipped when node is missing.

    python3 -m unittest tests.test_posts_queue_validation
"""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

TS = Path(__file__).resolve().parent.parent / "functions" / "api" / "posts.ts"

RUNNER = r"""
const fs = require('fs');
const { stripTypeScriptTypes } = require('module');
const src = fs.readFileSync(process.argv[1], 'utf8');
const consts = [...src.matchAll(/^const (MAX_QUEUE_LINES|QUEUE_STATUSES|QUEUE_TEXT)\b[^;]*;/gms)]
    .map(m => m[0]).join('\n');
const start = src.indexOf('function validQueue');
const end = src.indexOf('\n}\n', start) + 3;
const code = stripTypeScriptTypes(consts + '\n' + src.slice(start, end) + '\nmodule.exports = validQueue;');
const m = { exports: {} };
new Function('module', code)(m);
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
console.log(JSON.stringify(cases.map(c => m.exports(c))));
"""


def reels(n):
    return [{"path": f"/Volumes/X/Short Form Content/r{i}.mp4", "status": "scheduled"} for i in range(n)]


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class QueueValidation(unittest.TestCase):
    def run_cases(self, *cases):
        p = subprocess.run(["node", "-e", RUNNER, str(TS)], input=json.dumps(cases), capture_output=True, text=True,
                           timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def test_a_queue_past_500_reels_saves(self):
        self.assertEqual(self.run_cases({"items": reels(500)}, {"items": reels(501)}, {"items": reels(2000)}),
                         [True, True, True])

    def test_the_limit_still_holds(self):
        self.assertEqual(self.run_cases({"items": reels(2001)}), [False])

    def test_the_side_lists_share_the_limit(self):
        paths = [r["path"] for r in reels(501)]
        self.assertEqual(self.run_cases(
            {"items": [], "shortlist": reels(501)},
            {"items": [], "for_vlog": paths, "no_instagram": paths},
            {"items": [], "no_instagram": [r["path"] for r in reels(2001)]}), [True, True, False])

    def test_a_bad_line_is_still_refused(self):
        self.assertEqual(self.run_cases({"items": [{"path": "/x.mp4", "status": "nonsense"}]}), [False])


if __name__ == "__main__":
    unittest.main()
