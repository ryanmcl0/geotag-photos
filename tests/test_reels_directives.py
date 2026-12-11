"""Posts ▸ Reels ▸ Directives and Private with feedback (owner 2026-12-11: "They should also be noted in the posts page
too"; "private should still allow for feedback and stars rating"), run under node with a stub window (no browser):
the record's shape, the search, the count, a missing file; the tab is listed and drawn; the note box takes an empty
note only when told so. Skipped when node is missing.

    python3 -m unittest tests.test_reels_directives
"""
import json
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
const rec = JSON.parse(fs.readFileSync(0, 'utf8'));
(async () => {
    const D = window.PostsDirectives;
    const out = {};
    out.valid = [D.valid(rec), D.valid({ version: 2, days: [] }), D.valid(null), D.valid({ version: 1 })];
    out.total = D.total(rec);
    out.all = D.matching(rec.days[0], '').length;
    out.one = D.matching(rec.days[0], 'phone COMPILATIONS').map(p => p.time);
    out.none = D.matching(rec.days[0], 'phone zebra').length;
    out.countNone = D.count();
    body = '<html>not json</html>';
    await D.load(true);
    out.countHtml = D.count();
    body = JSON.stringify(rec);
    await D.load(true);
    out.count = D.count();
    console.log(JSON.stringify(out));
})();
"""

RECORD = {"version": 1, "made": "2026-12-11T16:00:00Z", "days": [
    {"day": "2026-12-11", "prompts": [
        {"time": "09:31", "text": "generate a couple new batches of reels for my review"},
        {"time": "13:20", "text": "Focus on some older trips too, also compilations of phone footage"},
        {"time": "14:55", "text": "you can start updating all the tiktok covers now"}]},
    {"day": "2026-12-10", "prompts": [{"time": "21:02", "text": "places may return in a new form"}]}]}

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
class DirectivesTab(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        r = subprocess.run(["node", "-e", RUNNER, str(JS / "posts-directives.js")], input=json.dumps(RECORD),
                           capture_output=True, text=True, timeout=60)
        if r.returncode:
            raise AssertionError(r.stderr)
        cls.out = json.loads(r.stdout)

    def test_only_a_version_1_record_with_days_is_read(self):
        self.assertEqual(self.out["valid"], [True, False, False, False])

    def test_every_prompt_is_counted(self):
        self.assertEqual(self.out["total"], 4)
        self.assertEqual(self.out["all"], 3)

    def test_search_needs_every_word_and_ignores_case(self):
        self.assertEqual(self.out["one"], ["13:20"])
        self.assertEqual(self.out["none"], 0)

    def test_section_count_is_the_prompts_and_none_without_a_file(self):
        self.assertIsNone(self.out["countNone"])
        self.assertIsNone(self.out["countHtml"])        # the dev server's HTML fallback for a missing file
        self.assertEqual(self.out["count"], 4)

    def test_the_page_loads_the_part_before_the_tab(self):
        html = (WEB / "posts.html").read_text()
        self.assertLess(html.index("js/posts-directives.js"), html.index("js/posts-reels.js"))

    def test_the_tab_bar_lists_directives_and_draws_it(self):
        js = (JS / "posts-reels.js").read_text()
        self.assertIn("['directives', 'Directives'", js)
        self.assertIn("PostsDirectives.panel()", js)
        self.assertIn("PostsDirectives.load()", js)

    def test_the_record_stays_on_the_mac(self):
        ignore = (WEB.parent / ".gitignore").read_text()
        self.assertIn("web/phone/", ignore)             # directives.json sits under web/phone/reels/: never deployed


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
        self.assertIn("PostsQueue.markPrivate([row.r.path], note || '')", js)
        self.assertIn("d.kind === 'queue' || d.kind === 'posted' || d.kind === 'private'", js)


if __name__ == "__main__":
    unittest.main()
