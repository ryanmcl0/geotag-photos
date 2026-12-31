"""Drafts in a named set (group): the API's limits for them and the folder a pull uses.

    venv/bin/python -m unittest tests.test_draft_sets
"""
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_spec = importlib.util.spec_from_file_location('post', ROOT / 'post.py')
P = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(P)

RUNNER = r"""
const { stripTypeScriptTypes } = require('module');
const src = require('fs').readFileSync(process.argv[1], 'utf8');
const m = { exports: {} };
const code = stripTypeScriptTypes(src).replace(/^export /gm, '') + '\nmodule.exports = validPosts;';
new Function('module', code)(m);
const cases = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(cases.map(c => m.exports([c]))));
"""


def draft(n=0, **k):
    return {'id': 'a', 'name': 'A', 'photos': [{'trip': 't', 'id': str(i)} for i in range(n)], **k}


class Folder(unittest.TestCase):
    def test_a_set_has_its_own_folder_and_never_takes_over_another_drafts(self):
        a, b = draft(group='Set/One'), {**draft(), 'id': 'b'}
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(P.post_dir(Path(d), a, [a, b]).name, 'Set_One A')
            old = Path(d) / 'A'
            old.mkdir()
            (old / 'manifest.json').write_text('{}')
            self.assertEqual(P.post_dir(Path(d), a, [a, b], quiet=True).name, 'Set_One A')
            self.assertTrue(old.exists())
            self.assertEqual(P.post_dir(Path(d), b, [a, b]).name, 'IG A')


class Merge(unittest.TestCase):
    def test_adds_new_and_refreshes_text_but_keeps_photos(self):
        old = [{**draft(2, group='S', brief='old', due='x', caption='note'), 'num': 7}]
        posts, added, updated = P.merge_sets(old, [
            {'id': 'a', 'name': 'A2', 'group': 'S', 'brief': 'new', 'max': 3},
            {'id': 'b', 'name': 'B', 'group': 'S'}])
        self.assertEqual((added, updated), (1, 1))
        self.assertEqual([(p['id'], p['num']) for p in posts], [('b', 8), ('a', 7)])
        self.assertEqual(posts[1], {'id': 'a', 'num': 7, 'name': 'A2', 'group': 'S', 'brief': 'new', 'max': 3,
                                    'caption': 'note', 'photos': old[0]['photos']})
        self.assertEqual(old[0]['brief'], 'old')
        self.assertEqual(P.merge_sets(posts, [{'id': 'b', 'name': 'B', 'group': 'S'}])[1:], (0, 0))


@unittest.skipUnless(shutil.which('node'), "node isn't installed")
class Validation(unittest.TestCase):
    def test_limits(self):
        cases = [(draft(20), True), (draft(21), False), (draft(100, group='S', max=100), True),
                 (draft(100, group='S', max=3), True),   # max is the final pick, not a stop
                 (draft(101, group='S'), False), (draft(group='S', brief='x' * 3000, link='https://a.b', due='2027'), True),
                 (draft(group='S', brief='x' * 3001), False), (draft(group=3), False),
                 (draft(group='S', max=0), False), (draft(group='S', max=2.5), False)]
        p = subprocess.run(['node', '-e', RUNNER, str(ROOT / 'functions/api/posts.ts')],
                           input=json.dumps([c for c, _ in cases]), capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout), [ok for _, ok in cases])

    def test_the_page_lets_a_shortlist_run_past_the_final_pick(self):
        src = (ROOT / 'web/js/posts.js').read_text()
        api = (ROOT / 'functions/api/posts.ts').read_text()
        limit = int(re.search(r'const SET_MAX = (\d+);', src)[1])
        self.assertEqual(limit, int(re.search(r'const MAX_PHOTOS_PER_SET = (\d+);', api)[1]))
        lines = [re.search(rf'^    const {n} = .*;$', src, re.M)[0] for n in ('CAPS', 'SET_MAX', 'isSet', 'platformOf', 'capOf', 'goalOf')]
        out = subprocess.run(['node', '-e', '\n'.join(lines) + """
            console.log(JSON.stringify([{group: 'S', max: 3}, {group: 'S'}, {}].map(p => [capOf(p), goalOf(p)])))"""],
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(json.loads(out.stdout), [[limit, 3], [limit, limit], [20, 20]])


if __name__ == '__main__':
    unittest.main()
