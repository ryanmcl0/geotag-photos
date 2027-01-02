"""The link to one photo: made and followed by web/js/gallery.js, landing on web/gallery.html, with the pages
it can lead back to listed by build_link_pages.py.

    venv/bin/python -m unittest tests.test_photo_link
"""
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
import build_link_pages  # noqa: E402

GALLERY = (ROOT / 'web/js/gallery.js').read_text()
# the link functions, without the viewer
LINKS = GALLERY[GALLERY.index('  const PAGE = '):GALLERY.index('  // The photo this page was opened for')]
LIST = {'open': ['china/roads/a-road', 'blogs/open-post'],
        'codes': {'china/bridges/a-bridge': 'x7k2', 'rooftopping/roofs/a-roof': 'b3dd', 'blogs/closed-post': '4zzz'}}
REF = {'trip': '2024-mongolia', 'id': 'RM1'}
PLAIN = '/photo/2024-mongolia/RM1'


def node(code):
    out = subprocess.run(['node', '-e', code], capture_output=True, text=True, timeout=60)
    if out.returncode:
        raise AssertionError(out.stderr)
    return json.loads(out.stdout)


def links(expression):
    return node(f'const window = {{}};\n{LINKS}\nconsole.log(JSON.stringify({expression}))')


def link(ref, page, pages='null'):
    return links(f'linkPath({json.dumps(ref)}, {json.dumps(page)}, {pages if isinstance(pages, str) else json.dumps(pages)})')


@unittest.skipUnless(shutil.which('node'), "node isn't installed")
class PhotoLink(unittest.TestCase):
    def landing(self, path):
        """What the gallery's first script turns a link's address into."""
        script = re.search(r'<script>(.*?)</script>', (ROOT / 'web/gallery.html').read_text(), re.S)[1]
        return node('''let to = null;
            const url = new URL(%s, 'https://ryanmcl.com');
            const location = { pathname: url.pathname, search: url.search };
            const history = { replaceState: (a, b, u) => { to = u; } };
            const document = { querySelector: () => null };
            %s
            console.log(JSON.stringify(to && Object.fromEntries(new URL(to, url).searchParams)))''' % (json.dumps(path), script))

    def test_photos_with_no_page_have_no_link(self):
        for ref in ({'trip': 'phone-t', 'id': 'I'}, {'trip': 'device', 'id': 'd'}, {'trip': 't', 'id': 'video:x'},
                    {'trip': 't'}, None):
            self.assertIsNone(link(ref, 'china/roads/a-road'))

    def test_every_kind_of_name_survives_the_round_trip(self):
        for name in ('RM101903', 'IMG_0624 (2)', '_MG_8589', 'DJI_0008~2', '100% #1?', "Ryan's"):
            path = link({'trip': '2024-mongolia', 'id': name}, '')
            self.assertRegex(path, r"^/photo/2024-mongolia/[\w.~%-]+$")     # nothing a chat app would cut a link at
            self.assertEqual(self.landing(path), {'trip': '2024-mongolia', 'photo': name, 'view': 'full'})

    def test_the_page_travels_with_the_link(self):
        path = link(REF, 'china/roads/a-road')
        self.assertEqual(path, PLAIN + '?from=china/roads/a-road')
        self.assertEqual(self.landing(path),
                         {'trip': '2024-mongolia', 'photo': 'RM1', 'view': 'full', 'from': 'china/roads/a-road'})

    def test_ordinary_gallery_address_is_left_alone(self):
        self.assertIsNone(self.landing('/gallery?trip=t&photo=p'))

    def test_page_and_address_are_each_others_reverse(self):
        for address, page in (('/china#roads/a-road', 'china/roads/a-road'), ('/china', 'china'),
                              ('/mountains.html#peaks/etna', 'mountains/peaks/etna'),
                              ('/blogs/open-post', 'blogs/open-post')):
            self.assertEqual(links(f"pageOf(new URL({json.dumps(address)}, 'https://ryanmcl.com'))"), page)
            self.assertEqual(''.join(links(f'addressOf({json.dumps(page)})')), address.replace('.html', ''))

    def test_filters_and_places_within_a_post_are_left_out(self):
        for address, page in (('/china?lang=zh#roads/a-road?year=2024&kind=drone', 'china/roads/a-road'),
                              ('/blogs/open-post#day-3', 'blogs/open-post'), ('/china#<b>/x', '')):
            self.assertEqual(links(f"pageOf(new URL({json.dumps(address)}, 'https://ryanmcl.com'))"), page)

    def test_with_see_all_only_open_pages_are_named(self):
        self.assertEqual(link(REF, 'china/roads/a-road', LIST), PLAIN + '?from=china/roads/a-road')
        self.assertEqual(link(REF, 'china/bridges/a-bridge', LIST), PLAIN + '?from=x7k2')
        self.assertEqual(link(REF, 'rooftopping/roofs/a-roof', LIST), PLAIN + '?from=b3dd')
        self.assertEqual(link(REF, 'blogs/closed-post', LIST), PLAIN + '?from=4zzz')
        # not listed yet, and the list not here yet: nothing is named
        self.assertEqual(link(REF, 'china/bridges/a-new-bridge', LIST), PLAIN)
        self.assertEqual(link(REF, 'china/bridges/a-bridge', 'undefined'), PLAIN)

    def test_a_blogs_own_picture(self):
        own = {'trip': 'blog-open-post', 'id': 's1'}
        self.assertEqual(link(own, 'blogs/open-post'), '/photo/blog-open-post/s1')
        self.assertEqual(link(own, 'china/roads/a-road'), '/photo/blog-open-post/s1?from=china/roads/a-road')
        closed = {'trip': 'blog-closed-post-private', 'id': 's1'}
        self.assertEqual(link(closed, 'blogs/closed-post', LIST), '/photo/4zzz/s1')
        self.assertIsNone(link(closed, 'blogs/closed-post', 'undefined'))


class LinkPages(unittest.TestCase):
    MIDDLEWARE = "const PUBLIC_COLLECTIONS = ['/collections/china.json',\n    '/collections/search.json'];"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for folder in ('web/collections', 'web/blogs', 'functions', 'config'):
            (self.root / folder).mkdir(parents=True)
        (self.root / 'functions/_middleware.ts').write_text(self.MIDDLEWARE)
        (self.root / 'web/china.html').write_text('<script src="js/china.js">')
        (self.root / 'web/roofs.html').write_text('<script>window.COLLECTION_ID = "roofs";</script><script src="js/china.js">')
        (self.root / 'web/other.html').write_text('nothing')
        subs = lambda *ids: {'subtiles': [{'id': i} for i in ids]}
        self.write('collections/china.json', {'tiles': [{'id': 'roads', **subs('a')}, {'id': 'bridges', 'locked': True}]})
        self.write('collections/china.all.json', {'tiles': [{'id': 'roads', **subs('a', 'b')},
                                                            {'id': 'bridges', 'sections': [subs('c')]}]})
        self.write('collections/roofs.json', {'tiles': [{'id': 'tall', **subs('d')}]})
        self.write('blogs/one.json', {'public': True})
        self.write('blogs/two.json', {'public': False})
        self.write('blogs/one.all.json', {})

    def write(self, name, doc):
        (self.root / 'web' / name).write_text(json.dumps(doc))

    def build(self):
        build_link_pages.build(lambda *_: None, self.root)
        return json.loads((self.root / 'web/collections/link_pages.json').read_text())

    def test_open_only_when_everyone_can_open_it(self):
        out = self.build()
        self.assertEqual(out['open'], ['blogs/one', 'china', 'china/roads', 'china/roads/a'])
        self.assertEqual(sorted(out['codes']), ['blogs/two', 'china/bridges', 'china/bridges/c', 'china/roads/b',
                                                'roofs', 'roofs/tall', 'roofs/tall/d'])
        for code in out['codes'].values():
            self.assertRegex(code, r'^(?=.*\d)(?=.*[a-z])[a-z\d]{4}$')

    def test_codes_stay_and_are_never_used_again(self):
        first = self.build()['codes']
        self.assertEqual(self.build()['codes'], first)
        self.write('collections/roofs.json', {'tiles': [{'id': 'tall', 'subtiles': [{'id': 'new'}]}]})
        second = self.build()['codes']
        self.assertEqual({p: c for p, c in second.items() if p in first}, {p: c for p, c in first.items() if p in second})
        self.assertNotIn(second['roofs/tall/new'], first.values())
        self.assertIn('roofs/tall/d', json.loads((self.root / 'config/link_codes.json').read_text()))

    def test_without_a_public_list_everything_goes_by_code(self):
        (self.root / 'functions/_middleware.ts').write_text('')
        self.assertEqual(self.build()['open'], ['blogs/one'])


if __name__ == '__main__':
    unittest.main()
