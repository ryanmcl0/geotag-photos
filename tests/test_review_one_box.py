"""Review pages: one feedback box at a time (owner 2026-12-18: "it should only show one feedback area at a time depending
on which button is clicked"). review-kit.js only(slot, close): the box opening in a slot closes every other open box under
the same verdicts (.rvw-acts) and never itself; noteBox / reasonBox do it themselves. Run under node with a small DOM stub
(no browser):

    python3 -m unittest tests.test_review_one_box
"""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

KIT = Path(__file__).resolve().parent.parent / "web" / "js" / "review-kit.js"

JS = r"""
global.window = global;
class El {
  constructor(tag, cls) { this.tagName = tag; this.className = cls || ''; this.children = []; this.parent = null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach(c => typeof c === 'object' && this.appendChild(c)); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  matches(sel) { return sel.split(',').some(s => this.className.split(' ').includes(s.trim().replace(/^\./, ''))); }
  closest(sel) { for (let e = this; e; e = e.parent) if (e.matches(sel)) return e; return null; }
  querySelectorAll(sel) { const out = []; const walk = e => e.children.forEach(c => { if (c.matches(sel)) out.push(c); walk(c); }); walk(this); return out; }
}
global.document = { createElement: t => new El(t) };
require(process.argv[1]);
const K = window.ReviewKit;
const acts = new El('div', 'rvw-acts');
const rej = acts.appendChild(new El('div', 'rvw-reject'));
const fb = acts.appendChild(new El('div', 'rvw-fbbox'));
const vlog = acts.appendChild(new El('div', 'rvw-fbbox'));
const other = new El('div', 'rvw-acts');
const otherFb = other.appendChild(new El('div', 'rvw-fbbox'));
const shut = [];
const open = (slot, name) => { slot.appendChild(new El('div', 'box')); K.only(slot, () => { shut.push(name); slot.replaceChildren(); }); };
const res = {};
open(fb, 'fb'); open(otherFb, 'otherFb');
res.first = shut.slice();                     // nothing open on that reel yet: nothing shut
open(rej, 'reject');
res.afterReject = shut.slice();               // the note box shut, the other reel's box not
open(rej, 'reject');
res.sameSlotAgain = shut.slice();             // opening the same slot again shuts nothing
open(vlog, 'vlog');
res.afterVlog = shut.slice();
res.boxes = [rej, fb, vlog].map(s => s.children.length);
res.otherKept = otherFb.children.length;
const loose = new El('div', 'rvw-fbbox');     // a slot outside any verdict row (Reviewed's confirmation lines)
K.only(loose, () => {});
res.loose = 'ok';
console.log(JSON.stringify(res));
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class OneFeedbackBox(unittest.TestCase):
    def test_only_one_box_open_per_reel(self):
        out = subprocess.run(["node", "-e", JS, str(KIT)], capture_output=True, text=True, check=True).stdout
        r = json.loads(out)
        self.assertEqual(r["first"], [])
        self.assertEqual(r["afterReject"], ["fb"])
        self.assertEqual(r["sameSlotAgain"], ["fb"])
        self.assertEqual(r["afterVlog"], ["fb", "reject"])
        self.assertEqual(r["boxes"], [0, 0, 1])
        self.assertEqual(r["otherKept"], 1)
        self.assertEqual(r["loose"], "ok")

    def test_tiktok_rednote_only_takes_a_note(self):
        js = (KIT.parent / "posts-review.js").read_text()
        noig = js[js.index("function openNoIg"):js.index("function noIgVerdict")]
        self.assertIn("ReviewKit.noteBox(row.fbSlot", noig)          # the note box, in the shared slot
        self.assertIn("optional: true", noig)                         # stars and note both optional
        verdict = js[js.index("function noIgVerdict"):js.index("// Private…")]
        self.assertIn("kind: 'post'", verdict)                        # a note is taste for the next reels


if __name__ == "__main__":
    unittest.main()
