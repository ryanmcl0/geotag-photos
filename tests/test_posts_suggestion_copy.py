"""Posts > Auto curated: "Copy -> IG / XHS" keeps the framing a suggestion carries.

A suggestion's photos can carry a crop ([x0, y0, x1, y1], fractions of the photo: the part that goes out at the
post's shape). The copy into a hand-made draft used cleanRef, which drops it, so a framed suggestion came out with
its portraits whole and its wide photos cut around the centre. suggestionRef keeps a valid crop and nothing else
extra; the functions are read out of web/js/posts.js and run under node.

    python3 -m unittest tests.test_posts_suggestion_copy
"""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

JS = (Path(__file__).resolve().parent.parent / "web" / "js" / "posts.js").read_text()


def piece(pattern):
    m = re.search(pattern, JS, re.S)
    assert m, pattern
    return m.group(0)


SRC = "\n".join([
    piece(r"const isVideoRef = [^\n]+"),
    piece(r"function cleanRef\(ref\) \{.*?\n    \}"),
    piece(r"function suggestionRef\(ref\) \{.*?\n    \}"),
])


def run(refs):
    code = SRC + "\nconsole.log(JSON.stringify(" + json.dumps(refs) + ".map(suggestionRef)));"
    return json.loads(subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True).stdout)


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class SuggestionCopy(unittest.TestCase):
    def test_a_valid_crop_survives_the_copy(self):
        out = run([{"trip": "t", "id": "a", "ar": 1.5, "crop": [0.4, 0, 0.9333, 1]}])
        self.assertEqual(out, [{"trip": "t", "id": "a", "ar": 1.5, "crop": [0.4, 0, 0.9333, 1]}])

    def test_other_marks_are_still_dropped(self):
        out = run([{"trip": "t", "id": "a", "ar": 0.75, "blur": True, "loc": "A", "stripText": "x", "map": "pin"}])
        self.assertEqual(out, [{"trip": "t", "id": "a", "ar": 0.75}])

    def test_a_broken_crop_is_left_out(self):
        for bad in ([0.5, 0, 0.4, 1], [0, 0, 1], [0, 0, 1, 1.2], "0,0,1,1", [0, 0, "1", 1], None):
            out = run([{"trip": "t", "id": "a", "crop": bad}])
            self.assertEqual(out, [{"trip": "t", "id": "a"}], bad)

    def test_a_video_keeps_its_part_and_its_crop(self):
        out = run([{"trip": "t", "id": "video:abc", "ar": 1.7778, "dur": 20, "t0": 2, "t1": 9, "crop": [0.1, 0, 0.9, 1]}])
        self.assertEqual(out, [{"trip": "t", "id": "video:abc", "ar": 1.7778, "dur": 20, "t0": 2, "t1": 9,
                                "crop": [0.1, 0, 0.9, 1]}])

    def test_the_copy_button_uses_it(self):
        self.assertIn("photos: post.photos.map(suggestionRef)", JS)

    def test_the_song_goes_along(self):
        self.assertIn("if (post.song) dup.song = post.song;\n                    let phone", JS)


def shape(photos):
    """[the shape the page gives a post, its orientation] for these photos."""
    src = "const isSet = () => false, platformOf = () => 'ig';\n" + "\n".join([
        piece(r"const orientOf = [^\n]+"),
        piece(r"function framedAr\(ref\) \{.*?\n    \}"),
        piece(r"function postOrientation\(post\) \{.*?\n    \}"),
        piece(r"(?:const postShapeOf = post => \{|function postShapeOf\(post\) \{).*?\n    \};?"),
    ])
    code = src + "\nconst p = {photos: " + json.dumps(photos) + "}; console.log(JSON.stringify([postShapeOf(p), postOrientation(p)]));"
    return json.loads(subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True).stdout)


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class FramedShape(unittest.TestCase):
    """A post takes the shape its first slide goes out in, on the page and in the pull."""
    WIDE = {"trip": "t", "id": "video:abc", "ar": 1.7778, "dur": 20}

    def test_a_wide_clip_framed_upright_opens_an_upright_post(self):
        got, way = shape([{**self.WIDE, "crop": [0.275, 0, 0.725, 1]}, {"trip": "t", "id": "b", "ar": 0.75}])
        self.assertAlmostEqual(got, 0.8, places=3)
        self.assertEqual(way, "portrait")

    def test_without_a_frame_nothing_changes(self):
        self.assertEqual(shape([self.WIDE]), [1.7778, "landscape"])
        self.assertEqual(shape([{"trip": "t", "id": "a", "ar": 0.5625}]), [0.8, "portrait"])
        self.assertEqual(shape([{"trip": "t", "id": "a"}])[0], 1.5)

    def test_a_broken_frame_is_ignored(self):
        self.assertEqual(shape([{**self.WIDE, "crop": [0.5, 0, 0.5, 1]}]), [1.7778, "landscape"])


if __name__ == "__main__":
    unittest.main()
