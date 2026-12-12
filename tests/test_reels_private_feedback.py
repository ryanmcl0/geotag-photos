"""Posts ▸ Reels: Private with feedback (owner 2026-12-11: "private should still allow for feedback and stars rating"),
run under node with a stub window (no browser): the note box takes an empty note only when told so. Also: the
Directives tab is gone (owner, the same night: "I didn't need it to be recorded like for me on the website"), so no
record of his prompts is read or shown by the page. Skipped when node is missing.

    python3 -m unittest tests.test_reels_private_feedback
"""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"
JS = WEB / "js"

BOX = r"""
const fs = require('fs');
global.window = global;
const made = [];
function node(tag) {
    const n = { tag, children: [], listeners: {}, classList: { toggle() {} }, dataset: {}, value: '', disabled: false,
        append(...c) { n.children.push(...c); }, appendChild(c) { n.children.push(c); return c; },
        replaceChildren(...c) { n.children = c; }, addEventListener(t, f) { n.listeners[t] = f; },
        querySelectorAll() { return []; }, focus() {} };
    made.push(n);
    return n;
}
global.document = { createElement: node, createTextNode: t => ({ text: t }) };
new Function(fs.readFileSync(process.argv[process.argv.length - 1], 'utf8'))();
const K = window.ReviewKit;
const out = {};
function run(opts) {
    made.length = 0;
    const saved = [];
    const slot = node('div');
    const ta = K.noteBox(slot, Object.assign({ onSave: (n, s) => saved.push([n, s]) }, opts));
    const save = made.find(n => n.tag === 'button' && n.listeners.click && n !== slot);
    const first = save.disabled;
    save.listeners.click({ stopPropagation() {} });
    return { label: save.textContent, disabledAtStart: first, saved };
}
out.required = run({ post: true });
out.optional = run({ post: true, optional: true, saveLabel: 'Keep private' });
console.log(JSON.stringify(out));
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class PrivateKeepsFeedback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        r = subprocess.run(["node", "-e", BOX, str(JS / "review-kit.js")], capture_output=True, text=True, timeout=60)
        if r.returncode:
            raise AssertionError(r.stderr)
        cls.out = json.loads(r.stdout)

    def test_a_note_is_still_required_for_post_plus_note(self):
        self.assertTrue(self.out["required"]["disabledAtStart"])
        self.assertEqual(self.out["required"]["saved"], [])

    def test_private_saves_with_no_note_and_no_stars(self):
        self.assertEqual(self.out["optional"]["label"], "Keep private")
        self.assertFalse(self.out["optional"]["disabledAtStart"])
        self.assertEqual(self.out["optional"]["saved"], [["", 0]])

    def test_review_offers_private_with_stars_and_a_note(self):
        js = (JS / "posts-review.js").read_text()
        self.assertIn("openPrivate(row)", js)
        # since 2026-12-12 the stars and note are a "keep" on Reels ▸ Private (local only), the mark carries no note
        self.assertIn("PostsPrivate.keep(row.r, stars, note)", js)
        self.assertIn("PostsQueue.markPrivate([row.r.path], '')", js)



class NoDirectivesTab(unittest.TestCase):
    def test_the_page_has_no_prompt_record(self):
        self.assertFalse((JS / "posts-directives.js").exists())
        for f in ("posts.html", "js/posts-reels.js", "css/reels.css"):
            text = (WEB / f).read_text()
            self.assertNotIn("irectives", text, f)
            self.assertNotIn("dir-prompt", text, f)


if __name__ == "__main__":
    unittest.main()
