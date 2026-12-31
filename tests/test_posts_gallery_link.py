"""The link from a post's photo to its place in the gallery (galleryUrl in web/js/posts.js).

    venv/bin/python -m unittest tests.test_posts_gallery_link
"""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

JS = (Path(__file__).resolve().parents[1] / 'web/js/posts.js').read_text()


@unittest.skipUnless(shutil.which('node'), "node isn't installed")
class GalleryLink(unittest.TestCase):
    def urls(self, local):
        fn = re.search(r'^    function galleryUrl\(.*?^    }$', JS, re.S | re.M)[0]
        helpers = [re.search(rf'^    const {n} = .*;$', JS, re.M)[0] for n in ('isDeviceRef', 'isVideoRef')]
        refs = [{'trip': 't', 'id': 'A 1'}, {'trip': 'phone-t', 'id': 'I'}, {'trip': 't', 'id': 'video:x'},
                {'trip': 'device', 'id': 'd'}, {'trip': 'phone-t', 'file': 'v.mov'}, None]
        out = subprocess.run(['node', '-e', '\n'.join([
            f'const window = {{Gallery: {{isLocal: {json.dumps(local)}}}}}, Gallery = window.Gallery;', *helpers, fn,
            f"console.log(JSON.stringify({json.dumps(refs)}.map(r => galleryUrl(r, 'p/1'))))"])],
            capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_links(self):
        photo = '/gallery.html?trip=t&photo=A+1&post=p%2F1'
        self.assertEqual(self.urls(True), [photo, '/gallery.html?trip=phone-t&photo=I&library=phone&post=p%2F1',
                                           '/gallery.html?trip=t&photo=video%3Ax&post=p%2F1', None, None, None])
        # phone photos and videos have their galleries on the local site only
        self.assertEqual(self.urls(False), [photo, None, None, None, None, None])


if __name__ == '__main__':
    unittest.main()
