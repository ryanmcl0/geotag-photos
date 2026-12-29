"""Reel drafts → a DaVinci Resolve timeline (tools/reel_resolve.py): the clips' parts in order on the originals, the
camera timecode, the fill framing, what is left out, and that the posts API keeps a reel draft.

    venv/bin/python -m unittest tests/test_reel_resolve.py
"""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
sys.path.insert(0, str(ROOT / 'tests'))
import reel_resolve as R  # noqa: E402


def sec(v):
    v = v.rstrip('s')
    return Fraction(v) if '/' in v else Fraction(int(v))


def clip(path, seconds, size='320x180', rate=25, timecode=None):
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'testsrc=size={size}:rate={rate}:d={seconds}',
           '-f', 'lavfi', '-i', f'sine=d={seconds}', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
           '-c:a', 'aac']
    if timecode:
        cmd += ['-timecode', timecode]
    subprocess.run(cmd + [str(path)], check=True, timeout=120)
    return path


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'needs ffmpeg')
class Timeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.a = clip(cls.tmp / 'A.mp4', 8, rate=25, timecode='01:00:10:00')
        cls.b = clip(cls.tmp / 'B c.mp4', 6, size='180x320', rate=30)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def export(self, post, missing=()):
        def resolve_clip(ref):
            name = ref['id'][6:]
            if name in missing:
                return None, 'the original is not there'
            return str(self.tmp / name), None
        with mock.patch.object(R, 'POINTER', self.tmp / 'latest.txt'), \
                mock.patch.object(R, 'install_menu_script', lambda: True):
            out = R.export(post, resolve_clip, self.tmp / 'out')
        return out, ET.parse(out['path']).getroot()

    def test_parts_in_order_on_the_originals(self):
        post = {'id': 'pabc123', 'name': 'Duku / day 3!', 'kind': 'reel', 'photos': [
            {'trip': 't', 'id': 'video:A.mp4', 'dur': 8, 't0': 2, 't1': 4},
            {'trip': 'phone-x', 'id': 'IMG_1'},                                   # a photo: never on the timeline
            {'trip': 't', 'id': 'video:B c.mp4', 'dur': 6, 't0': 0.5, 't1': 5, 'parts': [[0.5, 1.5], [3, 5]]},
            {'trip': 't', 'id': 'video:A.mp4', 'dur': 8},                         # no part chosen: the whole clip
        ]}
        out, root = self.export(post)
        self.assertEqual((out['clips'], out['shape'], out['name']), (4, '9:16', 'Duku day 3'))
        self.assertEqual(root.find('.//format[@id="r0"]').get('width'), '1080')
        clips = root.findall('.//spine/asset-clip')
        assets = {a.get('id'): a for a in root.iter('asset')}
        names = [Path(assets[c.get('ref')].find('media-rep').get('src')).name for c in clips]
        self.assertEqual(names, ['A.mp4', 'B%20c.mp4', 'B%20c.mp4', 'A.mp4'])
        durs = [float(sec(c.get('duration'))) for c in clips]
        for got, want in zip(durs, [2, 1, 2, 8]):
            self.assertAlmostEqual(got, want, delta=0.04)
        # back to back on the timeline
        t = Fraction(0)
        for c in clips:
            self.assertEqual(sec(c.get('offset')), t)
            t += sec(c.get('duration'))
        # A's timecode (01:00:10:00 at 25 fps) is where its media starts: the part at 2 s is 3612 s in
        tc0 = Fraction(3610)
        a_asset = assets[clips[0].get('ref')]
        self.assertEqual(sec(a_asset.get('start')), tc0)
        self.assertAlmostEqual(float(sec(clips[0].get('start')) - tc0), 2, delta=0.04)
        self.assertEqual(sec(assets[clips[1].get('ref')].get('start')), 0)          # no timecode
        self.assertTrue(all(c.find('adjust-conform').get('type') == 'fill' for c in clips))
        self.assertEqual((self.tmp / 'latest.txt').read_text().splitlines()[1:], ['Duku day 3', '1080', '1920'])

    def test_speed_is_named_not_applied(self):
        out, root = self.export({'id': 'ps', 'name': 'Fast', 'kind': 'reel', 'photos': [
            {'trip': 't', 'id': 'video:A.mp4', 'dur': 8, 't0': 2, 't1': 6, 'speed': 2},
            {'trip': 't', 'id': 'video:B c.mp4', 'dur': 6, 't0': 1, 't1': 3}]})
        clips = root.findall('.//spine/asset-clip')
        self.assertEqual([c.get('name') for c in clips], ['A (2x)', 'B c'])
        self.assertAlmostEqual(float(sec(clips[0].get('duration'))), 4, delta=0.04)     # as filmed, to speed up there

    def test_landscape_and_framing(self):
        post = {'id': 'pq', 'name': 'Wide', 'kind': 'reel', 'shape': '16:9', 'photos': [
            {'trip': 't', 'id': 'video:B c.mp4', 'dur': 6, 't0': 1, 't1': 3, 'crop': [0, 0, 1, 0.5]}]}
        out, root = self.export(post)
        self.assertEqual(out['shape'], '16:9')
        self.assertEqual(root.find('.//format[@id="r0"]').get('height'), '1080')
        x, y = map(float, root.find('.//spine/asset-clip/adjust-transform').get('position').split())
        self.assertEqual(x, 0)
        self.assertLess(y, 0)             # the top half framed: the picture moves down (FCPXML + is up)

    def test_missing_clips_are_left_out_and_named(self):
        post = {'id': 'pm', 'name': 'R', 'kind': 'reel', 'photos': [
            {'trip': 't', 'id': 'video:A.mp4', 'dur': 8, 't0': 1, 't1': 2},
            {'trip': 't', 'id': 'video:gone.mp4', 'dur': 8}]}
        out, _ = self.export(post, missing={'gone.mp4'})
        self.assertEqual(out['clips'], 1)
        self.assertEqual(len(out['missing']), 1)
        with self.assertRaises(ValueError):
            self.export({'id': 'pe', 'name': 'E', 'kind': 'reel', 'photos': []})
        with self.assertRaises(ValueError):
            self.export({'id': 'pe', 'name': 'E', 'kind': 'reel',
                         'photos': [{'trip': 't', 'id': 'video:gone.mp4', 'dur': 8}]}, missing={'gone.mp4'})


class Timecode(unittest.TestCase):
    def test_drop_frame_and_plain(self):
        self.assertEqual(R.tc_seconds('00:00:01:00', 25), 1)
        self.assertEqual(R.tc_seconds('', 25), 0)
        self.assertEqual(R.tc_seconds('garbage', 25), 0)
        self.assertAlmostEqual(float(R.tc_seconds('00:01:00;02', 29.97)), 60.06, places=2)


@unittest.skipUnless(shutil.which('node'), "node isn't installed")
class ApiKeepsReels(unittest.TestCase):
    def test_reel_draft_is_valid(self):
        from test_post_videos import RUNNER, TS
        reel = [{'id': 'p1', 'name': 'Reel 1', 'kind': 'reel', 'shape': '9:16', 'noHighlight': True,
                 'photos': [{'trip': 't', 'id': 'video:abc', 'dur': 30, 't0': 1, 't1': 4}]}]
        p = subprocess.run(['node', '-e', RUNNER, str(TS)], input=json.dumps([reel]), capture_output=True,
                           text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout), [True])


if __name__ == '__main__':
    unittest.main()
