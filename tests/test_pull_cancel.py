"""Stopping a pull (Cancel on the Posts page, or Ctrl-C): it finishes the step it is on, keeps what is done, puts
back what it had moved aside for a reorder, and the next pull does the rest.

    venv/bin/python -m unittest tests.test_pull_cancel
"""
import contextlib
import importlib.util
import io
import json
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tools'))
_spec = importlib.util.spec_from_file_location('post', ROOT / 'post.py')
P = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(P)
import post_video  # noqa: E402

from PIL import Image  # noqa: E402


def quiet(fn, *a, **k):
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*a, **k)


class Base(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.d)
        P._STOP['asked'] = False
        self.addCleanup(P._STOP.__setitem__, 'asked', False)

    def names(self, d=None):
        return sorted(f.name for f in (d or self.d).iterdir())


def clip(cid, name):
    return {'id': cid, 'name': name, 'device': 'camera', 'path': f'/nowhere/{name}'}


class StopVideos(Base):
    def setUp(self):
        super().setUp()
        self.rendered = []

        def render(src, dst, shape, t0=None, t1=None, frame=None, info=None, intermediate=False, parts=None, speed=None):
            Path(dst).write_text(f'{src}|{t0}|{t1}')
            self.rendered.append(Path(dst).name)
            P._STOP['asked'] = self.stop_after == len(self.rendered)
            return {'seconds': 4.0, 'size': (1080, 1350), 'cropped': True, 'hdr': False}
        self.stop_after = None
        patch = mock.patch.object(post_video, 'render', side_effect=render)
        patch.start()
        self.addCleanup(patch.stop)

    def sync(self, items):
        vplan = [(i, ref, c, P.video_dest(self.d, i, c)) for i, ref, c in items]
        return quiet(P.sync_post_videos, self.d, vplan, 0.8)

    def test_stop_between_clips_keeps_the_first(self):
        a, b = clip('a', 'A.MP4'), clip('b', 'B.MP4')
        self.stop_after = 1
        r = self.sync([(1, {'id': 'video:a'}, a), (2, {'id': 'video:b'}, b)])
        self.assertEqual(r[0], 1)
        self.assertEqual(self.names(), ['.pull_videos.json', '01_A.mp4'])
        self.assertEqual(set(json.loads((self.d / '.pull_videos.json').read_text())), {'a'})
        # the next pull does the rest
        P._STOP['asked'] = False
        self.stop_after = None
        self.sync([(1, {'id': 'video:a'}, a), (2, {'id': 'video:b'}, b)])
        self.assertEqual(self.names(), ['.pull_videos.json', '01_A.mp4', '02_B.mp4'])

    def test_stop_puts_parked_cuts_back(self):
        a, b = clip('a', 'A.MP4'), clip('b', 'B.MP4')
        self.sync([(1, {'id': 'video:a'}, a), (2, {'id': 'video:b'}, b)])
        P._STOP['asked'] = True                      # asked before the swap gets placed
        self.sync([(1, {'id': 'video:b'}, b), (2, {'id': 'video:a'}, a)])
        self.assertEqual(self.names(), ['.pull_videos.json', '01_A.mp4', '02_B.mp4'])
        state = json.loads((self.d / '.pull_videos.json').read_text())
        self.assertEqual((state['a']['file'], state['b']['file']), ('01_A.mp4', '02_B.mp4'))

    def test_a_stopped_cut_is_not_kept(self):
        def render(src, dst, *a, **k):
            P._STOP['asked'] = True
            raise ValueError('ffmpeg stopped')
        with mock.patch.object(post_video, 'render', side_effect=render):
            r = self.sync([(1, {'id': 'video:a'}, clip('a', 'A.MP4'))])
        self.assertEqual(r[3], 0)                    # a stop, not a failure
        self.assertEqual(self.names(), [])


class StopPhotos(Base):
    def setUp(self):
        super().setUp()
        self.src = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.src)
        self.files = []
        for n, colour in enumerate(['red', 'green', 'blue']):
            f = self.src / f'RM{n}.jpg'
            Image.new('RGB', (64, 48), colour).save(f, quality=90)
            self.files.append(f)

    def plan(self, order):
        return [(i, {'trip': 't', 'id': f.stem}, f, self.d / f'{i:02d}_{f.name}')
                for i, f in enumerate((self.files[k] for k in order), 1)]

    def test_stop_mid_copy_leaves_no_partial_and_the_next_pull_finishes(self):
        copy2 = shutil.copy2
        calls = []

        def copy_then_stop(a, b, *k, **kw):
            calls.append(b)
            out = copy2(a, b, *k, **kw)
            P._STOP['asked'] = True
            return out
        with mock.patch.object(P.shutil, 'copy2', side_effect=copy_then_stop):
            quiet(P.sync_post_dir, self.d, self.plan([0, 1, 2]))
        self.assertEqual(self.names(), ['.pull_state.json', '01_RM0.jpg'])
        P._STOP['asked'] = False
        quiet(P.sync_post_dir, self.d, self.plan([0, 1, 2]))
        self.assertEqual(self.names(), ['.pull_state.json', '01_RM0.jpg', '02_RM1.jpg', '03_RM2.jpg'])
        self.assertEqual(Image.open(self.d / '03_RM2.jpg').getpixel((5, 5))[2] > 200, True)

    def test_stop_puts_parked_copies_back_instead_of_removing_them(self):
        quiet(P.sync_post_dir, self.d, self.plan([0, 1, 2]))
        P._STOP['asked'] = True
        quiet(P.sync_post_dir, self.d, self.plan([2, 0]))     # reordered and one dropped, then stopped
        self.assertEqual(self.names(), ['.pull_state.json', '01_RM0.jpg', '02_RM1.jpg', '03_RM2.jpg'])
        P._STOP['asked'] = False
        quiet(P.sync_post_dir, self.d, self.plan([2, 0]))
        self.assertEqual(self.names(), ['.pull_state.json', '01_RM2.jpg', '02_RM0.jpg', 'removed_RM1.jpg'])


class CancelJob(unittest.TestCase):
    def test_cancel_stops_a_running_job(self):
        sleeper = subprocess.Popen([sys.executable, '-c',
                                    'import signal, sys, time\n'
                                    'signal.signal(signal.SIGINT, lambda *a: sys.exit(130))\n'
                                    'time.sleep(30)'])
        self.addCleanup(sleeper.kill)
        time.sleep(0.3)
        job = {'id': 'j1', 'post': 1, 'real': False, 'proc': sleeper, 'out': [], 'code': None}
        with mock.patch.dict(P.PULL_JOBS, {'j1': job}, clear=True):
            code, body = P.cancel_pull_job('j1')
            self.assertEqual(code, 200)
            self.assertTrue(body['cancelled'])
            self.assertEqual(sleeper.wait(timeout=10), 130)
            self.assertEqual(P.cancel_pull_job('nope')[0], 404)

    def test_stop_running_stops_the_render(self):
        sleeper = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        self.addCleanup(sleeper.kill)
        with mock.patch.dict(post_video.RUNNING, {'proc': sleeper}):
            post_video.stop_running()
        self.assertNotEqual(sleeper.wait(timeout=10), 0)


if __name__ == '__main__':
    unittest.main()
