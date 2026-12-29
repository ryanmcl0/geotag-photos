"""Videos in post drafts: the posts API's checks on a video item, the pull's video renders (cut, reordered, re-cut,
removed, left alone by the photo sync), the render's part and shape rules, and the footage index's building match.

    venv/bin/python -m unittest tests/test_post_videos.py
"""
import contextlib
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tools'))
_spec = importlib.util.spec_from_file_location('post', ROOT / 'post.py')
P = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(P)
import footage_local  # noqa: E402
import post_video  # noqa: E402

TS = ROOT / 'functions' / 'api' / 'posts.ts'
RUNNER = r"""
const fs = require('fs');
const { stripTypeScriptTypes } = require('module');
const src = fs.readFileSync(process.argv[1], 'utf8');
const consts = [...src.matchAll(/^const (MAX_PHOTOS_PER_POST|MAP_STYLES|LOC_STYLES|validLocText|validSeconds|MAX_PARTS|validParts|validPart|validCrop|MAX_HISTORY_PER_POST|MAX_WAITLIST_PER_POST|STRIP_LEVELS)\b[^;]*;/gms)]
    .map(m => m[0]).join('\n');
const start = src.indexOf('function validPosts');
const end = src.indexOf('\n}\n', start) + 3;
const code = stripTypeScriptTypes(consts + '\n' + src.slice(start, end) + '\nmodule.exports = validPosts;');
const m = { exports: {} };
new Function('module', code)(m);
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
console.log(JSON.stringify(cases.map(c => m.exports(c))));
"""


def draft(*photos, **k):
    return [{'id': 'p1', 'name': 'Post 1', 'photos': list(photos), **k}]


@unittest.skipUnless(shutil.which('node'), "node isn't installed")
class ApiValidation(unittest.TestCase):
    def run_cases(self, *cases):
        p = subprocess.run(['node', '-e', RUNNER, str(TS)], input=json.dumps(cases), capture_output=True, text=True,
                           timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def test_video_items(self):
        v = {'trip': 't', 'id': 'video:abc', 'ar': 1.78, 'dur': 120.5}
        ok = self.run_cases(
            draft(v),
            draft({**v, 't0': 3.5, 't1': 18}),
            draft({'trip': 't', 'id': 'RM1'}, {**v, 't0': 0, 't1': 60, 'crop': [0, 0, 0.5, 1]}),
            draft({'trip': 't', 'id': 'RM1'}, waitlist=[{**v, 't0': 1, 't1': 4}]),
        )
        self.assertEqual(ok, [True, True, True, True])
        bad = self.run_cases(
            draft({**v, 't0': 5}),                  # one end only
            draft({**v, 't0': 9, 't1': 4}),         # end before start
            draft({**v, 't0': -1, 't1': 4}),
            draft({**v, 'dur': 'long'}),
            draft({**v, 't0': 1, 't1': float('1e9')}),
        )
        self.assertEqual(bad, [False] * 5)

    def test_video_speed(self):
        v = {'trip': 't', 'id': 'video:abc~62', 'ar': 1.78, 'dur': 120.5, 't0': 6.2, 't1': 30}
        self.assertEqual(self.run_cases(
            draft({**v, 'speed': 1.5}, {**v, 'id': 'video:abc~400', 't0': 40, 't1': 52}),   # two parts of one flight
            draft({**v, 'speed': 8}),
            draft({'trip': 't', 'id': 'video:abc', 'speed': 2}),                            # a whole clip
            draft({'trip': 't', 'id': 'RM1'}, waitlist=[{**v, 'speed': 2}]),
            draft({'trip': 't', 'id': 'RM1'}, history=[{**v, 'speed': 2}]),
        ), [True] * 5)
        self.assertEqual(self.run_cases(
            draft({**v, 'speed': 0.5}), draft({**v, 'speed': 9}), draft({**v, 'speed': '2'}),
            draft({**v, 'speed': None}), draft({'trip': 't', 'id': 'RM1'}, waitlist=[{**v, 'speed': 20}]),
        ), [False] * 5)

    def test_video_pieces(self):
        v = {'trip': 't', 'id': 'video:abc', 'ar': 1.78, 'dur': 120.5}
        ok = self.run_cases(
            draft({**v, 't0': 2, 't1': 30, 'parts': [[2, 5], [10, 12.5], [28, 30]]}),
            draft({**v, 't0': 2, 't1': 12, 'parts': [[2, 5], [5, 12]]}),          # touching pieces (a split)
            draft({'trip': 't', 'id': 'RM1'}, waitlist=[{**v, 't0': 1, 't1': 9, 'parts': [[1, 4], [6, 9]]}]),
        )
        self.assertEqual(ok, [True, True, True])
        bad = self.run_cases(
            draft({**v, 't0': 2, 't1': 12, 'parts': [[2, 5]]}),                    # one piece: t0/t1 only
            draft({**v, 't0': 2, 't1': 12, 'parts': [[2, 8], [6, 12]]}),           # overlap
            draft({**v, 't0': 2, 't1': 12, 'parts': [[6, 12], [2, 5]]}),           # out of order
            draft({**v, 't0': 1, 't1': 12, 'parts': [[2, 5], [6, 12]]}),           # t0 not the first start
            draft({**v, 't0': 2, 't1': 12, 'parts': [[2, 5], [7, 6]]}),            # empty piece
            draft({**v, 'parts': [[2, 5], [6, 12]]}),                              # no t0/t1
            draft({**v, 't0': 2, 't1': 12, 'parts': [[2, 5], ['6', 12]]}),
        )
        self.assertEqual(bad, [False] * 7)


def clip(cid, name='C0001.MP4'):
    return {'id': cid, 'name': name, 'device': 'camera', 'path': f'/nowhere/{name}'}


def fake_render(src, dst, shape, t0=None, t1=None, frame=None, info=None, intermediate=False, parts=None,
                speed=None):
    Path(dst).write_text(f'{src}|{shape}|{t0}|{t1}|{frame}' + (f'|{parts}' if parts else '')
                         + (f'|x{speed}' if speed else ''))
    return {'seconds': 4.0, 'size': (1080, 1350), 'cropped': True, 'hdr': False}


class FramedOpener(unittest.TestCase):
    """The pull cuts a post to the shape its first slide is framed at, as the page shows it."""

    def ratio(self, ref):
        return P.post_ratio({'name': 'x', 'photos': [ref]}, [(1, ref, None, None)])

    def test_wide_clip_framed_at_4_5(self):
        wide = {'trip': 't', 'id': 'video:abc', 'ar': 1.7778}
        self.assertAlmostEqual(self.ratio({**wide, 'crop': [0.275, 0, 0.725, 1]}), 0.8, places=3)
        self.assertAlmostEqual(self.ratio(wide), 1.7778)
        self.assertAlmostEqual(self.ratio({**wide, 'crop': [0.5, 0, 0.5, 1]}), 1.7778)     # broken frame


class PullVideos(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.d)
        self.render = mock.patch.object(post_video, 'render', side_effect=fake_render)
        self.mock = self.render.start()
        self.addCleanup(self.render.stop)

    def sync(self, items, shape=0.8):
        vplan = [(i, ref, c, P.video_dest(self.d, i, c)) for i, ref, c in items]
        with contextlib.redirect_stdout(io.StringIO()):
            return P.sync_post_videos(self.d, vplan, shape)

    def names(self):
        return sorted(f.name for f in self.d.iterdir() if not f.name.startswith('.'))

    def test_cut_then_up_to_date_then_reordered(self):
        a, b = clip('a', 'C0001.MP4'), clip('b', 'C0001.MP4')       # same file name, different clips
        ra, rb = {'id': 'video:a', 't0': 1, 't1': 5}, {'id': 'video:b'}
        self.assertEqual(self.sync([(1, ra, a), (3, rb, b)])[:4], (2, 0, 0, 0))
        self.assertEqual(self.names(), ['01_C0001.mp4', '03_C0001.mp4'])
        self.assertEqual(self.sync([(1, ra, a), (3, rb, b)])[:4], (0, 0, 0, 0))
        # swapped places: renamed, not re-cut, and each file still holds its own clip
        self.assertEqual(self.sync([(1, rb, b), (3, ra, a)])[:4], (0, 2, 0, 0))
        self.assertIn('|1|5|', (self.d / '03_C0001.mp4').read_text())
        self.assertEqual(self.mock.call_count, 2)

    def test_new_part_recut_and_removed_video_deleted(self):
        a, b = clip('a'), clip('b', 'DJI_1.MP4')
        self.sync([(1, {'id': 'video:a'}, a), (2, {'id': 'video:b'}, b)])
        r = self.sync([(1, {'id': 'video:a', 't0': 2, 't1': 9}, a)])
        self.assertEqual(r[:4], (1, 0, 1, 0))
        self.assertEqual(self.names(), ['01_C0001.mp4'])
        self.assertIn('|2|9|', (self.d / '01_C0001.mp4').read_text())
        # a new post shape re-cuts too
        self.assertEqual(self.sync([(1, {'id': 'video:a', 't0': 2, 't1': 9}, a)], shape=1.91)[:4], (1, 0, 0, 0))
        # all gone: state file goes with them
        self.sync([])
        self.assertEqual(self.names(), [])
        self.assertFalse((self.d / P.VIDEO_STATE).exists())

    def test_two_parts_of_one_flight(self):
        a = clip('a', 'DJI_1.MP4')
        one, two = {'id': 'video:a~62', 't0': 6.2, 't1': 12}, {'id': 'video:a~400', 't0': 40, 't1': 52, 'speed': 2}
        r = self.sync([(1, one, a), (2, two, a)])
        self.assertEqual(r[:4], (2, 0, 0, 0))
        self.assertEqual({k: v.name for k, v in r[4].items()}, {'a~62': '01_DJI_1.mp4', 'a~400': '02_DJI_1.mp4'})
        self.assertIn('|40|52|None|x2', (self.d / '02_DJI_1.mp4').read_text())
        # swapped: renamed, each still its own part
        self.assertEqual(self.sync([(1, two, a), (2, one, a)])[:4], (0, 2, 0, 0))
        self.assertIn('|40|52|', (self.d / '01_DJI_1.mp4').read_text())
        # another speed re-cuts only that one; one taken out leaves the other alone
        self.assertEqual(self.sync([(1, {**two, 'speed': 3}, a), (2, one, a)])[:4], (1, 0, 0, 0))
        self.assertEqual(self.sync([(1, one, a)])[:4], (0, 1, 1, 0))
        self.assertIn('|6.2|12|', (self.d / '01_DJI_1.mp4').read_text())
        self.assertEqual(self.names(), ['01_DJI_1.mp4'])

    def test_failed_render_keeps_going(self):
        self.mock.side_effect = [ValueError('boom'), fake_render('/x', self.d / '02_DJI_1.mp4', 0.8)]
        r = self.sync([(1, {'id': 'video:a'}, clip('a')), (2, {'id': 'video:b'}, clip('b', 'DJI_1.MP4'))])
        self.assertEqual(r[3], 1)
        self.assertEqual(set(r[4]), {'b'})

    def test_photo_sync_leaves_videos_alone(self):
        self.sync([(2, {'id': 'video:a'}, clip('a'))])
        src = self.d / 'src'
        src.mkdir()
        (src / 'RM1.jpg').write_bytes(b'x')
        (self.d / '05_RM9.jpg').write_bytes(b'old')             # a photo removed from the draft
        plan = [(1, {'trip': 't', 'id': 'RM1'}, src / 'RM1.jpg', self.d / '01_RM1.jpg')]
        with contextlib.redirect_stdout(io.StringIO()), \
                mock.patch.object(P, 'photo_shape', return_value=(None, None)), \
                mock.patch.object(P, 'fit_upload_cap', return_value=(False, None)):
            P.sync_post_dir(self.d, plan)
        self.assertIn('02_C0001.mp4', self.names())
        self.assertIn('removed_RM9.jpg', self.names())
        self.assertNotIn('removed_C0001.mp4', self.names())


    def test_blur_mark_recuts_and_no_face_is_flagged(self):
        a = clip('a')
        self.sync([(1, {'id': 'video:a'}, a)])
        with mock.patch.object(P, 'blur_faces_video', return_value=(0, 150)) as bf:
            r = self.sync([(1, {'id': 'video:a', 'blur': True}, a)])
        self.assertEqual(r[0], 1)
        bf.assert_called_once()
        self.assertTrue(self.mock.call_args.kwargs['intermediate'])       # cut near-lossless for the blur
        self.assertEqual(self.names(), ['01_C0001_NEEDS-BLUR.mp4'])         # no face found: ig refuses it
        self.assertEqual(r[4]['a'].name, '01_C0001_NEEDS-BLUR.mp4')
        # moved in the draft: the flag travels with it, no re-cut
        self.assertEqual(self.sync([(2, {'id': 'video:a', 'blur': True}, a)])[:4], (0, 1, 0, 0))
        self.assertEqual(self.names(), ['02_C0001_NEEDS-BLUR.mp4'])
        # checked by eye and the mark dropped by hand: kept as it is
        (self.d / '02_C0001_NEEDS-BLUR.mp4').rename(self.d / '02_C0001.mp4')
        r = self.sync([(2, {'id': 'video:a', 'blur': True}, a)])
        self.assertEqual(r[:4], (0, 0, 0, 0))
        self.assertEqual(r[4]['a'].name, '02_C0001.mp4')
        self.assertIn('02_C0001.mp4', P.video_files(self.d))

    def test_blurred_faces_found(self):
        with mock.patch.object(P, 'blur_faces_video', return_value=(120, 150)):
            r = self.sync([(1, {'id': 'video:a', 'blur': True}, clip('a'))])
        self.assertEqual(self.names(), ['01_C0001.mp4'])
        self.assertEqual(r[0], 1)


class FaceBoxes(unittest.TestCase):
    def test_linked_faces_move_between_looks(self):
        faces = {0: [(0, 0, 10, 10)], 3: [(6, 0, 10, 10)]}
        out = P.video_frame_boxes(4, faces, {}, 3, 6, hold=0)
        self.assertEqual(out[0], [(0, 0, 10, 10)])
        self.assertEqual(out[1], [(2, 0, 10, 10)])          # a third of the way
        self.assertEqual(out[3], [(6, 0, 10, 10)])

    def test_a_missed_look_is_covered_by_its_neighbours(self):
        faces = {0: [(0, 0, 10, 10)], 3: [], 6: [], 9: [(0, 0, 10, 10)]}
        out = P.video_frame_boxes(10, faces, {}, 3, 6, hold=2)
        self.assertTrue(all(out[i] for i in range(10)), out)

    def test_far_apart_boxes_are_two_faces(self):
        faces = {0: [(0, 0, 10, 10)], 3: [(200, 0, 10, 10)]}
        out = P.video_frame_boxes(4, faces, {}, 3, 6, hold=0)
        self.assertCountEqual(out[1], [(0, 0, 10, 10), (200, 0, 10, 10)])   # held, not dragged across

    def test_unsure_face_needs_a_second_look(self):
        found = [(0, 0, 10, 10, 0.9), (50, 0, 10, 10, 0.5), (90, 0, 10, 10, 0.5)]
        with mock.patch.object(P, '_face_boxes_scored', return_value=found), \
                mock.patch.object(P, '_confirm_face', side_effect=lambda img, box: 0.6 if box[0] == 50 else 0.0) as c:
            self.assertEqual(P.video_face_boxes(None), [(0, 0, 10, 10), (50, 0, 10, 10)])
        self.assertEqual(c.call_count, 2)                    # the sure one is not checked again

    def test_lone_unsure_head_is_dropped(self):
        heads = {0: [(0, 0, 10, 10, 0.95)], 6: [], 12: [], 18: [(500, 500, 10, 10, 0.99)]}
        self.assertEqual(P.backed_heads(heads, {}, 6, reach=100),
                         {0: [], 6: [], 12: [], 18: [(500, 500, 10, 10)]})

    def test_unsure_head_backed_by_a_nearby_look(self):
        heads = {0: [(0, 0, 10, 10, 0.95)], 6: [], 12: [(60, 0, 10, 10, 0.93)], 18: [], 24: [],
                 30: [(60, 0, 10, 10, 0.93)]}
        out = P.backed_heads(heads, {}, 6, reach=100)
        self.assertEqual((out[0], out[12]), ([(0, 0, 10, 10)], [(60, 0, 10, 10)]))
        self.assertEqual(out[30], [])                        # three looks from the last one: too far in time
        far = {0: [(0, 0, 10, 10, 0.95)], 6: [(300, 0, 10, 10, 0.95)]}
        self.assertEqual(P.backed_heads(far, {}, 6, reach=100), {0: [], 6: []})

    def test_unsure_head_backed_by_a_face(self):
        heads = {6: [(0, 0, 10, 10, 0.95), (400, 0, 10, 10, 0.95)]}
        self.assertEqual(P.backed_heads(heads, {6: [(2, 1, 8, 10)]}, 6, reach=100), {6: [(0, 0, 10, 10)]})
        self.assertEqual(P.backed_heads(heads, {9: [(402, 1, 8, 10)]}, 6, reach=100), {6: [(400, 0, 10, 10)]})


class Render(unittest.TestCase):
    def test_part(self):
        info = {'duration': 125.0}
        self.assertEqual(post_video.part(info), (0.0, 60))
        self.assertEqual(post_video.part({'duration': 12.0}), (0.0, 12.0))
        self.assertEqual(post_video.part(info, 100, 200), (100.0, 125.0))

    def test_filters_crop_scale_and_hdr(self):
        sdr = {'width': 3840, 'height': 2160, 'fps': 59.94, 'transfer': 'bt709'}
        vf, size, cropped = post_video.filters(sdr, 0.8)
        self.assertEqual(size, (1080, 1350))
        self.assertTrue(cropped)
        self.assertTrue(any(f.startswith('crop=1728:2160:') for f in vf), vf)
        self.assertNotIn('lut3d', ' '.join(vf))
        hdr = {'width': 2160, 'height': 3840, 'fps': 30, 'transfer': 'arib-std-b67'}
        with mock.patch.object(post_video, 'lut_path', return_value=Path('/tmp/x.cube')):
            vf, size, _ = post_video.filters(hdr, 0.8, [0, 0.1, 1, 0.9])
        self.assertIn("lut3d=file='/tmp/x.cube':interp=tetrahedral", vf)
        high = {'width': 1920, 'height': 1080, 'fps': 120, 'transfer': ''}
        self.assertIn('fps=60', post_video.filters(high, 1.91)[0])

    def test_signature_changes(self):
        base = post_video.signature({'t0': 1, 't1': 5}, 0.8)
        self.assertNotEqual(base, post_video.signature({'t0': 1, 't1': 6}, 0.8))
        self.assertNotEqual(base, post_video.signature({'t0': 1, 't1': 5, 'crop': [0, 0, .5, 1]}, 0.8))
        self.assertNotEqual(base, post_video.signature({'t0': 1, 't1': 5}, 1.0))
        self.assertEqual(base, post_video.signature({'t0': 1, 't1': 5, 'dur': 99}, 0.8))
        self.assertNotEqual(base, post_video.signature({'t0': 1, 't1': 5, 'blur': True}, 0.8))
        joined = post_video.signature({'t0': 1, 't1': 5, 'parts': [[1, 2], [4, 5]]}, 0.8)
        self.assertNotEqual(base, joined)
        self.assertNotEqual(joined, post_video.signature({'t0': 1, 't1': 5, 'parts': [[1, 3], [4, 5]]}, 0.8))
        self.assertEqual(base, '1-5||0.8000|v1')        # a single part signs as before: nothing re-renders
        self.assertEqual(base, post_video.signature({'t0': 1, 't1': 5, 'speed': 1}, 0.8))
        fast = post_video.signature({'t0': 1, 't1': 5, 'speed': 2}, 0.8)
        self.assertEqual(fast, '1-5||0.8000|v1|x2')
        self.assertNotEqual(fast, post_video.signature({'t0': 1, 't1': 5, 'speed': 2.5}, 0.8))

    def test_pieces(self):
        info = {'duration': 20.0}
        self.assertEqual(post_video.pieces(info, [[1, 3], [5, 30]]), [(1.0, 3.0), (5.0, 20.0)])
        self.assertEqual(post_video.pieces(info, [[1, 3], [25, 30]]), [(1.0, 3.0)])   # past the end: dropped
        self.assertEqual(post_video.pieces(info, None, 2, 4), [(2.0, 4.0)])
        self.assertEqual(post_video.pieces(info, [[1, 3]], 2, 4), [(2.0, 4.0)])        # one piece: t0/t1 rule

    def test_speed_picks_even_steps(self):
        at = lambda rate, fps, v: (lambda n, out: (n, round(float(out), 2)))(
            *post_video.sped_up({'rate': rate, 'fps': fps}, v))
        self.assertEqual(at('30000/1001', 29.97, 2), (1, 59.94))
        self.assertEqual(at('30/1', 30, 3), (3, 30.0))          # a standard rate before a higher odd one
        self.assertEqual(at('30/1', 30, 4), (2, 60.0))
        self.assertEqual(at('30/1', 30, 1.5), (1, 45.0))
        self.assertEqual(at('60/1', 60, 1.5), (3, 30.0))
        self.assertEqual(at('24/1', 24, 2.5), (1, 60.0))
        for rate, fps in (('24/1', 24), ('25/1', 25), ('30000/1001', 29.97), ('50/1', 50), ('60/1', 60), ('120/1', 120)):
            for v in [x / 10 for x in range(11, 81)]:
                n, out = post_video.sped_up({'rate': rate, 'fps': fps}, v)
                self.assertTrue(23 <= out <= 60, (rate, v, float(out)))
                self.assertAlmostEqual(float(out) * n, fps * v, delta=0.2)

    def test_speed_and_the_first_minute(self):
        info = {'duration': 200.0}
        self.assertEqual(post_video.pieces(info, None, None, None, 2), [(0.0, 120.0)])
        self.assertEqual([post_video.speed_of(v) for v in (None, 1, 2.5, 0.2, 40, 'x')], [1, 1, 2.5, 1, 8, 1])
        self.assertEqual(post_video.tempo(5), 'atempo=2,atempo=2,atempo=1.25')

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'ffmpeg not installed')
    def test_sped_up_render(self):
        with tempfile.TemporaryDirectory() as d:
            src, dst = Path(d) / 'src.mp4', Path(d) / 'out.mp4'
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=9',
                            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=9', '-shortest', '-preset', 'ultrafast',
                            '-pix_fmt', 'yuv420p', str(src)], check=True, timeout=120)
            for kw, want, fps in (({'t0': 1, 't1': 7, 'speed': 3}, 2.0, 30), ({'parts': [[0, 2], [4, 8]], 'speed': 2}, 3.0, 60)):
                out = post_video.render(src, dst, 1.91, **kw)
                self.assertAlmostEqual(out['seconds'], want, places=2)
                got = post_video.probe(dst)
                self.assertAlmostEqual(got['duration'], want, delta=0.1)
                self.assertAlmostEqual(got['fps'], fps, delta=0.1)
                self.assertTrue(got['audio'])

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'ffmpeg not installed')
    def test_joined_pieces_render(self):
        with tempfile.TemporaryDirectory() as d:
            for sound in (True, False):
                src = Path(d) / f'src{int(sound)}.mp4'
                cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=12']
                if sound:
                    cmd += ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-shortest']
                subprocess.run(cmd + ['-pix_fmt', 'yuv420p', str(src)], check=True, timeout=120)
                dst = Path(d) / f'out{int(sound)}.mp4'
                out = post_video.render(src, dst, 0.8, 1, 9.5, parts=[[1, 3], [5, 6.5], [8, 9.5]])
                self.assertEqual(out['pieces'], 3)
                self.assertAlmostEqual(out['seconds'], 5.0, places=2)
                got = post_video.probe(dst)
                self.assertAlmostEqual(got['duration'], 5.0, delta=0.15)
                self.assertEqual((got['width'], got['height']), (1080, 1350))
                self.assertEqual(got['audio'], sound)


PAGE = r"""
const fs = require('fs');
const store = {};
const el = () => ({ classList: { add() {}, toggle() {} }, dataset: {}, style: {}, append() {}, appendChild() {},
    addEventListener() {}, setAttribute() {}, querySelector: () => null });
global.window = global;
global.location = { hostname: 'localhost' };
global.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
global.document = { createElement: el, addEventListener() {}, createTextNode: t => t };
new Function(fs.readFileSync(process.argv[1], 'utf8'))();
const F = window.FootageSite;
const c = { id: 'abc', trips: ['t'], ar: 1.7778, dur: 120, device: 'drone', clean: [] };
const p = { ...c, part: { t0: 6.2, t1: 29.1 } };
const long = { ...c, part: { t0: 0, t1: 82 } };
const refs = [F.refFor(c, 't'), F.refFor(p, 't'), F.refFor(p, 't', [[8, 20]], 2), F.refFor(p, 't', [[7, 9], [12, 20]], 1),
    F.refFor(c, 't', null, 2.5), F.refFor(long, 't'), F.refFor(long, 't', undefined, 2), F.refFor(c, 't', null, 99)];
console.log(JSON.stringify({ refs, labels: refs.map(F.partLabel), ok: refs.map(F.partOk), ids: refs.map(F.clipIdOf),
    posters: [F.refPosterUrl(refs[0]), F.refPosterUrl(refs[1])] }));
"""


@unittest.skipUnless(shutil.which('node'), "node isn't installed")
class PageItems(unittest.TestCase):
    def test_refs_labels_and_limits(self):
        r = subprocess.run(['node', '-e', PAGE, str(ROOT / 'web' / 'js' / 'footage-site.js')], capture_output=True,
                           text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        d = json.loads(r.stdout)
        base = {'trip': 't', 'ar': 1.7778, 'dur': 120}
        self.assertEqual(d['refs'], [
            {**base, 'id': 'video:abc'},
            {**base, 'id': 'video:abc~62', 't0': 6.2, 't1': 29.1},                  # added as it was found
            {**base, 'id': 'video:abc~62', 't0': 8, 't1': 20, 'speed': 2},          # trimmed and sped up: the same item
            {**base, 'id': 'video:abc~62', 't0': 7, 't1': 20, 'parts': [[7, 9], [12, 20]]},
            {**base, 'id': 'video:abc', 'speed': 2.5},
            {**base, 'id': 'video:abc~0', 't0': 0, 't1': 82},
            {**base, 'id': 'video:abc~0', 't0': 0, 't1': 82, 'speed': 2},
            {**base, 'id': 'video:abc', 'speed': 8}])
        self.assertEqual(d['labels'], ['first 1:00 of 2:00', '0:06–0:29 · 23 s', '0:08–0:20 · 2× · 6 s', '2 pieces · 10 s',
                                       '2:00 · 2.5× · 48 s', '0:00–1:22 · 82 s', '0:00–1:22 · 2× · 41 s', '2:00 · 8× · 15 s'])
        self.assertEqual(d['ok'], [True, True, True, True, True, False, True, True])      # 82 s fits once sped up
        self.assertEqual(set(d['ids']), {'abc'})
        self.assertTrue(d['posters'][0].endswith('/poster/abc'))
        self.assertTrue(d['posters'][1].endswith('/poster/abc?a=6.20&b=29.10'))


class FootageIndex(unittest.TestCase):
    def test_name_match(self):
        cands = [('r/yat', 'Yat Chau International Plaza', []), ('r/coc', 'China Online Centre', []),
                 ('r/oie', 'One Island East', []), ('r/vic', 'Victoria Towers', []),
                 ('r/imp', 'Imperial Court Block C', []), ('r/cro', 'Cromwell Tower', []),
                 ('r/hen', 'One Hennessy', [])]
        m = lambda s: footage_local.match_name(s, cands)
        self.assertEqual(m('yat c'), 'r/yat')
        self.assertEqual(m('yat vhau'), 'r/yat')            # a typo next to a proper match
        self.assertEqual(m('coc exit (2)'), 'r/coc')        # initials
        self.assertEqual(m('1ie (3)'), 'r/oie')
        self.assertEqual(m('1 victoria tower exit'), 'r/vic')
        self.assertEqual(m('hen rd'), 'r/hen')
        self.assertEqual(m('imperial ct'), 'r/imp')         # not Cromwell Tower's two-letter initials
        self.assertIsNone(m('victoria peak'))
        self.assertIsNone(m('last hotel'))                  # "last"/"east": a typo alone is not enough
        self.assertIsNone(m('GOPR5723'))

    def test_owner_is_the_most_specific_folder(self):
        info = {'2018 London': (Path('/d/2018'), 0), '2018 Hong Kong': (Path('/d/2018/Hong Kong'), 8)}
        own = lambda p: footage_local.Library._owners(Path(p), list(info), info)
        self.assertEqual(own('/d/2018/Hong Kong/Videos/a.MP4'), ['2018 Hong Kong'])
        self.assertEqual(own('/d/2018/London/b.MP4'), ['2018 London'])
        self.assertEqual(own('/elsewhere/c.MP4'), [])

    def test_video_ref_id(self):
        self.assertEqual(footage_local.video_ref_id({'id': 'video:abc'}), 'abc')
        self.assertEqual(footage_local.video_ref_id({'id': 'video:abc~62'}), 'abc')     # a clean part of a flight
        self.assertEqual(P.video_key({'id': 'video:abc~62'}), 'abc~62')
        self.assertIsNone(footage_local.video_ref_id({'id': 'RM1'}))
        self.assertTrue(P.is_video_ref({'trip': 't', 'id': 'video:abc'}))
        self.assertFalse(P.is_video_ref({'trip': 'phone-x', 'file': 'a.mov'}))

    def test_clean_parts_on_the_clips(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / 'clean_parts.json'
            f.write_text(json.dumps({'finder': 'x', 'clips': {
                'a': {'file': '1:2', 'log': True, 'parts': [[6.2, 29.1, 'push-in', 0.8, 2.3, ''], [30, 32, 'roll', 0.9, 4, ''],
                                                             [40, 50, 'rise', 0.6, 4, 'straight up or down']]},
                'b': {'file': '1:2', 'log': False, 'parts': []}, 'cam': {'file': '1:2', 'log': False, 'parts': []}}}))
            lib = footage_local.Library.__new__(footage_local.Library)
            lib.clean_state = {}
            lib.idx = ({i: {'device': dev} for i, dev in (('a', 'drone'), ('b', 'drone'), ('c', 'drone'), ('cam', 'camera'))},
                       {}, {})
            with mock.patch.object(footage_local, 'CLEAN_FILE', f):
                lib._attach_clean()
            got = lib.idx[0]
            self.assertEqual(got['a']['clean'], [
                {'t0': 6.2, 't1': 29.1, 'move': 'push-in', 'score': 0.8, 'top': 2.3},          # the 2 s one is too short
                {'t0': 40, 't1': 50, 'move': 'rise', 'score': 0.6, 'top': 4, 'note': 'straight up or down'}])
            self.assertEqual(got['b']['clean'], [])         # looked at, nothing clean
            self.assertNotIn('clean', got['c'])             # not analysed yet
            self.assertNotIn('clean', got['cam'])
            self.assertEqual((lib.clean_state['flights'], lib.clean_state['parts']), (2, 2))

    def test_building_match(self):
        tokens = [('sample tower', 'china/roofs/sample-tower', None, 'china'),
                  ('sample', 'china/roofs/other', None, 'china'),
                  ('day 3 [region]', 'china/roofs/day', None, 'china'),
                  ('river', 'rooftopping/roofs/river-tower', {'only-trip'}, 'rooftopping')]
        self.assertEqual(footage_local.match_pages(['Some City', 'Sample Tower'], ['t'], tokens),
                         ['china/roofs/sample-tower'])
        # an itinerary folder only matches day tokens
        self.assertEqual(footage_local.match_pages(['Day 3 [Region] Sample Tower'], ['t'], tokens),
                         ['china/roofs/day'])
        # a roster entry limited to other trips
        self.assertEqual(footage_local.match_pages(['River'], ['t'], tokens), [])
        self.assertEqual(footage_local.match_pages(['River'], ['only-trip'], tokens), ['rooftopping/roofs/river-tower'])

    def test_parse_range(self):
        self.assertEqual(footage_local.parse_range('bytes=0-99', 1000), ('part', 0, 99))
        self.assertEqual(footage_local.parse_range('bytes=-10', 1000), ('part', 990, 999))
        self.assertEqual(footage_local.parse_range('bytes=2000-', 1000), ('bad', 0, 0))
        self.assertEqual(footage_local.parse_range(None, 1000), ('full', 0, 999))


if __name__ == '__main__':
    unittest.main()
