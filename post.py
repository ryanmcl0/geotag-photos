#!/usr/bin/env python3
"""
Everything for working with post drafts. Always takes a subcommand:

  ./post.py serve     local site + phone photos, kept in sync with the remote
  ./post.py pull      pull the drafts from the remote and copy their files
                      into "IG <name>" or "XHS <name>" by platform, moved
                      into the Posted/ subfolder once marked posted (every
                      pull moves all folders to match, even a one-post pull)
                      (plus a location card beside every photo marked with
                      the map button, NN_<photo>_map.jpg — see tools/map_card.py)
                      A trip with a photo marked 🛣 gets one route card
                      (the trip's whole GPS route at the post's shape),
                      NN_route_<trip>.jpg, or a message when it has no GPX.
                      Photos marked with the 📍 button get the place name
                      baked into a corner (tools/location_pin.py); each one
                      is listed, and a wrong name is fixed with
                      --location <photo number> "Name" (or "Name / Region",
                      "auto" to go back, "off" to drop the label).
                      On a draft with "Preserve aspect ratio" ticked, each
                      portrait photo taller than the post (2:3 on 4:5) and not
                      framed with ✂ is kept whole: it sits against one edge of
                      a canvas at the post's shape, the spare strip black with
                      the flag and the place on it, changing sides from slide
                      to slide (tools/side_strip.py). The words come from the
                      draft's card ("Side strip text").
                      A photo over 32 MB (Xiaohongshu's upload limit) is
                      shrunk to fit as it is copied: a lossless repack if
                      that is enough, else the best re-encode that fits.
                      The original in Edits is never touched.
                      Re-edits found in a post folder are listed (post file,
                      where it goes in Edits, an open command) and, once you
                      confirm, written back over their original in Edits
                      unblurred, optionally updating the live site too
                      (see reedits.py)
  ./post.py backfill  the same for re-edits not written back yet (earlier
                      pulls, or answered "not now")
  ./post.py ig N      post Xiaohongshu draft N (its #number, name or id) to
                      Instagram as @ryanmcl0 (the Instagram tab is the
                      urbex account, posted by hand): a fresh pull of that one post, then the
                      items in the draft's order, the caption exactly as it
                      goes out and any problems (which block it), then
                      stops: a dry run by default. With --post it asks
                      "Post this to @ryanmcl0? [y/N]" (--post --yes skips
                      the question). Once Instagram
                      confirms, the draft is marked posted (+ its permalink),
                      the same mark as the Posts page's Posted tick, and
                      synced to the live site. A single video with the
                      card's Trial reel set goes out as a trial reel
                      (non-followers first); more than 5 hashtags is a note.
                      Setup and limits: RUNBOOK §9, tools/instagram_post.py
  ./post.py mirror    sync a dev server started elsewhere (./serve.sh runs this)
  ./post.py sync      copy the remote state down to the local dev server
  ./post.py push      copy the local dev state up to the remote
  ./post.py status    show both sides' versions and post counts
  ./post.py sets      add or refresh the grouped drafts listed in
                      config/draft_sets.json (their photos are kept)

Why sync exists: post drafts live in R2 behind /api/posts, but `wrangler pages
dev` serves its OWN local simulated R2 - a separate store. Editing posts
locally therefore never reaches the live site, and deploy.py does not carry
post state either (it only syncs web/, functions/ and the manifests). So the
two sides are copied explicitly, here.

`serve` and `mirror` (which ./serve.sh and the desktop app start) handle that
automatically, both ways: an edit made here goes up within seconds, an edit
made on the phone comes down within half a minute, and edits to different
posts on both sides combine (merge3, against the last agreed state kept in
local_browse/posts_sync_base.json). Only the same post changed on both sides
is a conflict: the live version wins and this laptop's copy is saved under
local_browse/posts_backups/. The localhost Posts page has a Sync button (and
syncs when it regains focus or closes); every desktop-app launch syncs too.
`status` shows whether the two sides match.

Local-only feature note: the phone-photo companion reads web/phone/, which is
never deployed, so phone selections can only be made through `serve`.

Environment (or parsed from .env.deploy): CF_POSTS_PASSWORD (required),
CF_SITE_PASSWORD (if the site gate is on), CF_PAGES_PROJECT (for the URL),
CF_ALL_PASSWORD (passed to the dev server so "See All" works locally).
"""

import argparse
import contextlib
import hashlib
import hmac
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import reedits

ROOT = Path(__file__).parent
WEB_TRIPS = ROOT / 'web' / 'trips'
SOURCE_EXTS = ('.jpg', '.jpeg', '.png', '.tif', '.tiff', '.heic', '.webp')
LOCAL_BASE = 'http://localhost:8788'
DEV_PORT = 8788
CURATE_PORT = 8799
# The mirror's control port (127.0.0.1 only): the localhost Posts page's Sync
# button and the desktop launcher ask it to sync now and read its status.
SYNC_PORT = 8790
# Last state both sides agreed on, per set: what a two-way merge diffs against.
# Kept on disk so a restart (or a mirror that died) still merges instead of
# letting one side overwrite the other.
SYNC_BASE = ROOT / 'local_browse' / 'posts_sync_base.json'
# Copies of anything a sync replaced: a laptop version that lost a same-post
# conflict, or the local document before a first-ever sync.
SYNC_BACKUPS = ROOT / 'local_browse' / 'posts_backups'


def load_env():
    """os.environ, falling back to .env.deploy (a shell file: export KEY="value")."""
    import os
    env = dict(os.environ)
    env_file = ROOT / '.env.deploy'
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            line = re.sub(r'^export\s+', '', line)
            if '=' not in line:
                continue
            key, _, val = line.partition('=')
            val = val.strip().strip('"').strip("'")
            env.setdefault(key.strip(), val)
    return env


def token_for(env, tier, password):
    """A tier's cookie value, matching the server's tokenFor(): hex HMAC-SHA256
    keyed by CF_COOKIE_SECRET over "<tier>\\n<password>"."""
    key = env.get('CF_COOKIE_SECRET')
    if not key:
        sys.exit('CF_COOKIE_SECRET not set (env or .env.deploy)')
    return hmac.new(key.encode(), f'{tier}\n{password}'.encode(), hashlib.sha256).hexdigest()


def cookie_header(env):
    cookies = [f"posts_auth={token_for(env, 'posts', env['CF_POSTS_PASSWORD'])}"]
    if env.get('CF_SITE_PASSWORD'):
        cookies.insert(0, f"site_auth={token_for(env, 'site', env['CF_SITE_PASSWORD'])}")
    if env.get('CF_ALL_PASSWORD'):
        cookies.append(f"all_access={token_for(env, 'all', env['CF_ALL_PASSWORD'])}")
    return '; '.join(cookies)


def api_call(url, env, method='GET', body=None, timeout=30):
    """One /api/posts request. Returns the parsed JSON, or raises."""
    req = urllib.request.Request(
        url, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        # Cloudflare's bot rules 403 the default Python-urllib user agent
        headers={'Cookie': cookie_header(env), 'User-Agent': 'post-cli/1.0',
                 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def fetch_posts(url, env):
    """api_call with friendly errors, for the pull path."""
    try:
        return api_call(url, env)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            sys.exit("❌ /api/posts returned 404 — wrong CF_POSTS_PASSWORD, "
                     "or the feature is not deployed/enabled.")
        sys.exit(f"❌ Fetch failed: HTTP {e.code}")
    except urllib.error.URLError as e:
        sys.exit(f"❌ Fetch failed: {e.reason}")


# ---------------------------------------------------------------- sync

SETS = ('main', 'auto')      # the two independent documents


def posts_url(base, which='main'):
    return f"{base}/api/posts" + ('?set=auto' if which == 'auto' else '')


def remote_base(env):
    if env.get('CF_SITE_URL'):
        return env['CF_SITE_URL'].rstrip('/')
    project = env.get('CF_PAGES_PROJECT')
    if not project:
        sys.exit('❌ CF_SITE_URL / CF_PAGES_PROJECT not set (needed to reach the live site).')
    return f'https://{project}.pages.dev'


def read_doc(base, env, which='main'):
    return api_call(posts_url(base, which), env)


# The Reels tab's own fields of the Posts document, beside the drafts: the post queue, the reels he rejected
# (each with his reason, for the video project's feedback loop) and his music pool for reels (the songs new reels are
# cut to). Each travels with the drafts; absent = kept.
REEL_FIELDS = ('reel_queue', 'reel_rejects', 'reel_music_pool')


def write_doc(base, env, which, posts, base_version, settings=None, reel_queue=None, reel_rejects=None,
              reel_music_pool=None):
    body = {'baseVersion': base_version, 'posts': posts}
    if settings is not None:
        body['settings'] = settings
    if reel_queue is not None:      # absent = the stored queue is kept (functions/api/posts.ts)
        body['reel_queue'] = reel_queue
    if reel_rejects is not None:    # the same for the reject list
        body['reel_rejects'] = reel_rejects
    if reel_music_pool is not None:     # and the music pool
        body['reel_music_pool'] = reel_music_pool
    return api_call(posts_url(base, which), env, method='PUT', body=body)


def merge_queue(base, local, remote):
    """The Reels tab's post queue (reel_queue: the reels he pasted for the video project's bot,
    video-editor docs/POST_QUEUE.md), both ways like the drafts: its lines by id through merge3 (a line
    added or removed on one side, or re-checked by tools/reelbot/queue_sync.py on the other, combine; the
    shortlist's lines the same way),
    every other field (span_days, span_set, schedule, ...) taken from the side that changed it, the
    live site's when both did. None when neither side has a queue."""
    # items: the queue proper; shortlist: reels he approved but isn't posting yet (the bot never reads it); private:
    # reels he keeps for himself; maybe: not decided yet (by id, like the others). for_vlog (a list of paths) goes whole, like span_days.
    return _merge_lists_doc(base, local, remote, ('items', 'shortlist', 'private', 'maybe'))


def merge_rejects(base, local, remote):
    """The Reels tab's reject list (reel_rejects: the reels he rejected, each with his reason; video-editor
    docs/POST_QUEUE.md "Reject list"), merged exactly like the queue: its lines by id through merge3 (a reject added
    here and the Mac's "noted" on another line there combine; an undo stays undone), other fields from the side that
    changed them. A side with no list never empties the other. None when neither side has one."""
    return _merge_lists_doc(base, local, remote, ('items',))


def merge_music_pool(base, local, remote):
    """The Reels tab's music pool (reel_music_pool: songs he added, songs he took out; video-editor docs/POST_QUEUE.md
    "Music pool"), merged like the queue: its lists (songs in the pool, songs taken out, and the Rejected music box's lines)
    line by line by id (a song added here and the Mac's "in" on
    another line there combine), other fields from the side that changed them. None when neither side has one."""
    return _merge_lists_doc(base, local, remote, ('items', 'removed', 'rejects'))


MERGE_FIELD = {'reel_queue': merge_queue, 'reel_rejects': merge_rejects, 'reel_music_pool': merge_music_pool}


def _merge_lists_doc(base, local, remote, lists):
    if local is None and remote is None:
        return None
    # A side with no such field at all has not deleted it: a live site still on an older
    # functions/api/posts.ts drops the field, and that must never empty the laptop's.
    b = base or {}
    l = local if local is not None else b
    r = remote if remote is not None else b
    out = {}
    for k in sorted((set(l) | set(r)) - set(lists)):
        lv, rv, bv = l.get(k), r.get(k), b.get(k)
        out[k] = lv if (same_posts(rv, bv) and not same_posts(lv, bv)) else rv
        if out[k] is None:
            del out[k]
    for k in lists:
        if k == 'items' or any(k in d for d in (b, l, r)):
            out[k], _conflicts = merge3(b.get(k) or [], l.get(k) or [], r.get(k) or [])
    return out


def same_posts(a, b):
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def merge3(base, local, remote):
    """Two-way sync of post lists against the last copy both sides agreed on.

    Per post (by id): a post only one side changed takes that side's version,
    adds and deletes included. A post both sides changed differently keeps the
    live site's version and is returned in `conflicts` with the laptop's
    version, which the caller saves; a post deleted on one side but edited on
    the other is kept. Order: the live site's, unless only this laptop
    reordered; posts the chosen order lacks go after their predecessor in the
    other side's order (so a new draft at the top stays at the top).

    Returns (merged posts, [(local post, remote post), ...]).
    """
    B = {p.get('id'): p for p in base}
    L = {p.get('id'): p for p in local}
    R = {p.get('id'): p for p in remote}
    merged, conflicts = {}, []
    for i in list(R) + [i for i in L if i not in R] + [i for i in B if i not in R and i not in L]:
        b, l, r = B.get(i), L.get(i), R.get(i)
        if same_posts(l, r):
            pick = r
        elif same_posts(l, b):
            pick = r                       # only the live site changed it
        elif same_posts(r, b):
            pick = l                       # only this laptop changed it
        elif l is None or r is None:
            pick = l if r is None else r   # deleted on one side, edited on the other
        else:
            pick = r
            conflicts.append((l, r))
        if pick is not None:
            merged[i] = pick

    def reordered(order):
        kept = [i for i in order if i in B]
        return kept != [i for i in B if i in set(kept)]
    lo, ro = [p.get('id') for p in local], [p.get('id') for p in remote]
    first, other = (lo, ro) if reordered(lo) and not reordered(ro) else (ro, lo)
    out = [i for i in first if i in merged]
    for n, i in enumerate(other):
        if i in merged and i not in out:
            prev = next((other[j] for j in range(n - 1, -1, -1) if other[j] in out), None)
            out.insert(out.index(prev) + 1 if prev is not None else 0, i)
    out += [i for i in merged if i not in out]
    return [merged[i] for i in out], conflicts


def merge_down(remote_posts, local_posts):
    """Remote wins, except for drafts that exist only on this laptop.

    A copy-down used to replace the local document outright, which is harmless
    while the mirror runs (local edits have already travelled up). Started any
    other way the two sides drift, and a laptop-only draft — the phone-photo ones
    can only be made here — would be erased by the next sync. Those are appended
    instead, renumbered when their #N is already taken on the live site, and the
    mirror then pushes them up, so the two sides converge without losing work.

    Returns (merged posts, the local-only ones that were kept).
    """
    remote_ids = {p.get('id') for p in remote_posts}
    extra = [p for p in local_posts if p.get('id') not in remote_ids]
    merged = list(remote_posts)
    if not extra:
        return merged, []
    used = {p.get('num') for p in remote_posts if isinstance(p.get('num'), int)}
    nxt = max(used) if used else 0
    kept = []
    for post in extra:
        post = dict(post)
        if post.get('num') in used:
            nxt += 1
            post['num'] = nxt
        used.add(post.get('num'))
        merged.append(post)
        kept.append(post)
    return merged, kept


def copy_state(src_base, dst_base, env, label, quiet=False, keep_extra=False):
    """Copy both documents src -> dst. Returns the number of sets changed.

    keep_extra carries drafts the destination has and the source does not (see
    merge_down); used when copying DOWN, so a sync can never delete local work.
    """
    changed = 0
    for which in SETS:
        src = read_doc(src_base, env, which)
        dst = read_doc(dst_base, env, which)
        posts, kept = (merge_down(src.get('posts', []), dst.get('posts', []))
                       if keep_extra else (src.get('posts', []), []))
        # the Reels tab's post queue and reject list travel with the drafts (a source without one keeps the
        # destination's)
        reel = {f: src.get(f) if src.get(f) is not None else dst.get(f) for f in REEL_FIELDS}
        if same_posts(posts, dst.get('posts', [])) and all(same_posts(reel[f], dst.get(f)) for f in REEL_FIELDS):
            continue
        write_doc(dst_base, env, which, posts, dst.get('version', 0), **reel)
        changed += 1
        if not quiet:
            extra = (f" (+{len(kept)} kept from here: "
                     f"{', '.join(p.get('name', '?') for p in kept[:3])})" if kept else '')
            print(f"   ↳ {which}: {len(src.get('posts', []))} posts {label}{extra}")
    return changed


_manifest_cache = {}


def trip_manifest_photos(trip):
    """id → photo record for a trip, from manifest.json overlaid with
    manifest.all.json (private photos only exist in the latter). Also returns
    the trip's source photos_path."""
    if trip in _manifest_cache:
        return _manifest_cache[trip]
    photos, photos_path = {}, None
    for name in ('manifest.json', 'manifest.all.json'):
        p = WEB_TRIPS / trip / name
        if not p.exists():
            continue
        m = json.loads(p.read_text())
        photos_path = (m.get('source') or {}).get('photos_path') or photos_path
        for ph in m.get('photos', []):
            photos.setdefault(ph['id'], ph)
    _manifest_cache[trip] = (photos, photos_path)
    return photos, photos_path


def cached_capture_dates(plan):
    """dst -> 'YYYY-MM-DD' from each trip's exif_cache.json, keyed by the
    edited source path. Covers exports saved without metadata, whose copies
    have no DateTimeOriginal for the smart collection's date rule."""
    caches, out = {}, {}
    for _, ref, src, dst in plan:
        trip = ref['trip']
        if trip not in caches:
            p = WEB_TRIPS / trip / 'exif_cache.json'
            try:
                caches[trip] = json.loads(p.read_text()) if p.exists() else {}
            except ValueError:
                caches[trip] = {}
        dto = (caches[trip].get(str(src)) or {}).get('DateTimeOriginal') or ''
        if re.match(r'\d{4}:\d{2}:\d{2}', dto):
            out[dst] = dto[:10].replace(':', '-')
    return out


def normalize_stem(stem):
    # Same suffix handling as build_collections.build_id_index
    return re.split(r'-Enhanced|-NR|-SAI|-2$', stem)[0]


_scan_cache = {}   # photos_path → every source file under it (one walk per run)


def resolve_source(trip, photo_id, hint=None):
    """{trip, id} → absolute Path of the edited source file, or (None, why).
    hint is where the previous pull found it (the post folder's manifest.json):
    trips sorted into section subfolders (2024 China/Shanghai/...) aren't at
    photos_path/source_filename, and re-scanning the share for them on every
    pull is the slow part, so a still-valid hint short-circuits that."""
    photos, photos_path = trip_manifest_photos(trip)
    ph = photos.get(photo_id)
    if ph is None:
        return None, f'id not in {trip} manifests'
    if not photos_path:
        return None, f'{trip} manifest has no source.photos_path'
    base = Path(photos_path)
    if not base.exists():
        # Distinguish "drive not mounted" from "folder renamed"
        mount = Path(*base.parts[:3]) if str(base).startswith('/Volumes/') else base
        if not mount.exists():
            sys.exit(f"❌ {mount} is not available. Is the RYAN drive mounted?")
        return None, f'source dir missing: {base}'
    fname = ph.get('source_filename', f'{photo_id}.jpg')
    norm = normalize_stem(photo_id)
    quick = [base / fname]
    if hint:
        quick.append(Path(hint))
    if ph.get('section'):
        quick.append(base / ph['section'] / fname)
    for cand in quick:
        if normalize_stem(cand.stem) == norm and cand.exists():
            return cand, None
    # Fall back to a recursive stem search (re-edits can change the suffix)
    if base not in _scan_cache:
        print(f"   🔍 {photo_id}: not at its manifest filename, scanning {base} "
              "once (slow over the network)...")
        _scan_cache[base] = [f for f in base.rglob('*') if f.suffix.lower() in SOURCE_EXTS]
    candidates = [f for f in _scan_cache[base] if normalize_stem(f.stem) == norm]
    if candidates:
        # Prefer the longest stem (most-processed edit), then newest
        best = sorted(candidates, key=lambda f: (len(f.stem), f.stat().st_mtime))[-1]
        return best, None
    return None, f'no file matching {photo_id} under {base}'


MODELS_DIR = ROOT / 'tools' / 'models'


def _face_boxes_scored(img):
    """Face bboxes [(x, y, w, h, score)] via insightface if available (best
    recall, laptop venv) else OpenCV YuNet (tiny ONNX in tools/models — enough
    for the NAS docker container with just opencv-python-headless + numpy)."""
    try:
        from insightface.app import FaceAnalysis
        if not hasattr(_face_boxes_scored, '_app'):
            app = FaceAnalysis(name='buffalo_l', providers=['CPUExecutionProvider'],
                               allowed_modules=['detection'])
            app.prepare(ctx_id=-1, det_size=(1024, 1024), det_thresh=0.4)
            _face_boxes_scored._app = app
        faces = _face_boxes_scored._app.get(img)
        return [tuple(int(v) for v in (f.bbox[0], f.bbox[1],
                f.bbox[2] - f.bbox[0], f.bbox[3] - f.bbox[1])) + (float(f.det_score),)
                for f in faces]
    except ImportError:
        pass
    import cv2
    model = MODELS_DIR / 'face_detection_yunet_2023mar.onnx'
    h, w = img.shape[:2]
    scale = min(1.0, 1600 / max(w, h))
    small = cv2.resize(img, (int(w * scale), int(h * scale))) if scale < 1 else img
    det = cv2.FaceDetectorYN.create(str(model), '', (small.shape[1], small.shape[0]),
                                    score_threshold=0.5)
    _, faces = det.detect(small)
    out = []
    for f in (faces if faces is not None else []):
        x, y, fw, fh = [int(v / scale) for v in f[:4]]
        out.append((x, y, fw, fh, float(f[14]) if len(f) > 14 else 1.0))
    return out


def _face_boxes(img):
    """Back-compat: bboxes only."""
    return [b[:4] for b in _face_boxes_scored(img)]


CONFIRM_MIN_SCORE = 0.45   # _confirm_face: real faces re-detect at 0.55 or more, texture at 0.0


def _confirm_face(img, box):
    """Second opinion on a low-confidence candidate: re-detect on a 4x
    upscaled crop around it. Genuine tiny faces re-detect; the texture noise
    the tiled sweep loves (night foliage, building windows) does not. Returns
    the best score found in the crop (0.0 = nothing)."""
    import cv2
    H, W = img.shape[:2]
    x, y, w, h = box
    m = int(2.0 * max(w, h))
    crop = img[max(0, y - m):min(H, y + h + m), max(0, x - m):min(W, x + w + m)]
    if crop.size == 0:
        return 0.0
    up = cv2.resize(crop, None, fx=4, fy=4, interpolation=cv2.INTER_CUBIC)
    return max((s for *_, s in _face_boxes_scored(up)), default=0.0)


def _face_boxes_tiled(img, tile=1536, overlap=256):
    """Native-resolution tiled sweep for tiny faces (distant figures in wide
    shots)."""
    H, W = img.shape[:2]
    boxes = []
    step = tile - overlap
    for y0 in range(0, max(1, H - overlap), step):
        for x0 in range(0, max(1, W - overlap), step):
            roi = img[y0:min(H, y0 + tile), x0:min(W, x0 + tile)]
            if roi.shape[0] < 64 or roi.shape[1] < 64:
                continue
            for (x, y, w, h) in _face_boxes(roi):
                boxes.append((x + x0, y + y0, w, h))
    # de-dup overlapping tile hits
    out = []
    for b in boxes:
        if not any(abs(b[0] - o[0]) < 20 and abs(b[1] - o[1]) < 20 for o in out):
            out.append(b)
    return out


ROTATED_MIN_SCORE = 0.7   # rotated passes only: a real upside-down face scored
                          # 0.89, sideways city lights 0.59


def _rotated_face_boxes(img):
    """Faces that are sideways or upside down in the frame (a selfie
    shot looking down at someone under the camera), which the detector only
    finds the right way up: detect on the frame turned 90/180/270 degrees and
    map the boxes back. Held to ROTATED_MIN_SCORE, since three extra passes
    give the city three extra chances to look like a face."""
    import cv2
    H, W = img.shape[:2]
    out = []
    for rot in (cv2.ROTATE_180, cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE):
        for x, y, w, h, score in _face_boxes_scored(cv2.rotate(img, rot)):
            if score < ROTATED_MIN_SCORE:
                continue
            if rot == cv2.ROTATE_180:
                out.append((W - x - w, H - y - h, w, h))
            elif rot == cv2.ROTATE_90_CLOCKWISE:
                out.append((y, H - x - w, h, w))
            else:
                out.append((W - y - h, x, h, w))
    return out


PERSON_MIN_SCORE = 0.9   # real people scored >= 0.94; a tower, a CCTV camera
                         # and a block of flats 0.82-0.85
HEAD_KP_MIN = 2.0        # keypoint logit; tiny background figures sit below 0


def _person_head_boxes(img, device='cpu', scored=False):
    """Heads of people whose face the face detector cannot see: turned away,
    backlit, hooded or masked (a backlit 3/4 rear view scored 0.23 against
    the 0.4 cut, while texture noise scored higher). A keypoint model finds
    nose/eyes/ears from any side, so the head box comes from those. Needs
    torchvision (laptop venv; the weights download to the torch cache on
    first use), else it adds nothing. scored: each box carries the person
    score as a fifth value."""
    try:
        import torch
        from torchvision.models.detection import (keypointrcnn_resnet50_fpn,
                                                  KeypointRCNN_ResNet50_FPN_Weights)
    except ImportError:
        return []
    import cv2
    import numpy as np
    models = _person_head_boxes.__dict__.setdefault('_models', {})
    if device not in models:
        models[device] = keypointrcnn_resnet50_fpn(
            weights=KeypointRCNN_ResNet50_FPN_Weights.DEFAULT).eval().to(device)
    H, W = img.shape[:2]
    scale = min(1.0, 1333 / max(H, W))
    small = cv2.resize(img, (int(W * scale), int(H * scale)),
                       interpolation=cv2.INTER_AREA) if scale < 1 else img
    t = torch.from_numpy(cv2.cvtColor(small, cv2.COLOR_BGR2RGB)).permute(2, 0, 1).float() / 255
    with torch.no_grad():
        det = {k: v.cpu() for k, v in models[device]([t.to(device)])[0].items()}
    out = []
    for box, score, kps, kscores in zip(det['boxes'], det['scores'],
                                        det['keypoints'], det['keypoints_scores']):
        if score < PERSON_MIN_SCORE:
            continue
        head = kps[:5, :2].numpy() / scale   # nose, eyes, ears
        seen = head[kscores[:5].numpy() > HEAD_KP_MIN]
        # Both shoulders too: a rooftop that passed as a person had none.
        if len(seen) < 2 or not (kscores[5:7] > HEAD_KP_MIN).all():
            continue
        spread = max(np.ptp(seen[:, 0]), np.ptp(seen[:, 1]))
        if spread > 0.4 * float(box[2] - box[0]) / scale:
            continue   # a "person" stitched from two people in a group shot
        # A face-sized box like the detector's (blur_faces_file pads it out
        # to the whole face), centred on nose/eyes when seen, so the pixels
        # land on the face and not the back of the head.
        face = head[:3][kscores[:3].numpy() > HEAD_KP_MIN]
        cx, cy = np.mean(face if len(face) else seen, axis=0)
        shoulders = kps[5:7, :2].numpy() / scale
        side = int(max(spread, 0.45 * float(np.linalg.norm(shoulders[0] - shoulders[1]))))
        out.append((int(cx - side / 2), int(cy - side / 2), side, side) + ((float(score),) if scored else ()))
    return out


def _all_face_boxes(img):
    """Whole-frame pass PLUS the tiled sweep, merged. The whole-frame pass has
    the last word on big faces; tiled-only additions (tiny distant figures the
    downscaled pass misses) must survive _confirm_face, which kills the
    sweep's texture false-positives while keeping real faces (verified: a real
    34px face confirms at 0.7, night-foliage hits at 0.0). Rotated passes add
    the faces that are not the right way up, and the person pass the heads
    whose face is not visible at all."""
    boxes = _face_boxes(img)
    for cand in _person_head_boxes(img):
        cx, cy = cand[0] + cand[2] // 2, cand[1] + cand[3] // 2
        if not any(b[0] - b[2] // 2 <= cx <= b[0] + 3 * b[2] // 2 and
                   b[1] - b[3] // 2 <= cy <= b[1] + 3 * b[3] // 2 for b in boxes):
            boxes.append(cand)
    for cand in _rotated_face_boxes(img):
        if not any(abs(cand[0] - b[0]) < max(30, b[2]) and abs(cand[1] - b[1]) < max(30, b[3])
                   for b in boxes):
            boxes.append(cand)
    for cand in _face_boxes_tiled(img):
        if any(abs(cand[0] - b[0]) < max(30, b[2]) and abs(cand[1] - b[1]) < max(30, b[3])
               for b in boxes):
            continue   # already covered by the whole-frame pass
        if _confirm_face(img, cand) >= CONFIRM_MIN_SCORE:
            boxes.append(cand)
    return boxes


def _read_image(src):
    """src decoded for OpenCV, or None. OpenCV has no HEIC decoder (phone
    originals), so those go through sips to a temporary JPEG first."""
    import cv2
    import numpy as np
    data = np.fromfile(str(src), dtype=np.uint8)   # path-safe on SMB
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is not None or Path(src).suffix.lower() not in ('.heic', '.heif'):
        return img
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / 'frame.jpg'
        subprocess.run(['sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', 'best',
                        str(src), '--out', str(out)], capture_output=True)
        return cv2.imread(str(out), cv2.IMREAD_COLOR) if out.exists() else None


def blur_faces_file(src, dst):
    """Write a copy of src to dst with every detected face pixelated. Returns
    the face count (0 = wrote a plain copy, -1 = could not decode; the caller
    flags the file name with NEEDS_BLUR either way)."""
    import cv2
    img = _read_image(src)
    if img is None:
        if Path(src) != Path(dst):   # in-place re-blur: leave the file alone
            shutil.copy2(src, dst)
        return -1
    boxes = _all_face_boxes(img)
    pixelate_faces(img, boxes)
    ok, buf = cv2.imencode(src.suffix if src.suffix.lower() in ('.jpg', '.jpeg', '.png') else '.jpg',
                           img, [cv2.IMWRITE_JPEG_QUALITY, 96])
    if not ok:
        if Path(src) != Path(dst):
            shutil.copy2(src, dst)
        return -1
    buf.tofile(str(dst))
    return len(boxes)


def pixelate_faces(img, boxes):
    """Pixelate each face box of img (BGR, changed in place) inside a feathered oval."""
    import cv2
    import numpy as np
    H, W = img.shape[:2]
    for (x, y, w, h) in boxes:
        # Generous pad so the ellipse inscribed below swallows chin, forehead
        # and the top of the neck (identifying tattoos live there); the
        # pixelation itself is confined to a feathered face-shaped oval
        # instead of stamping the whole padded rectangle.
        pad = int(0.3 * max(w, h))
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(W, x + w + pad), min(H, y + h + pad)
        roi = img[y0:y1, x0:x1]
        if roi.size == 0:
            continue
        rh, rw = roi.shape[:2]
        blocks = 9
        small = cv2.resize(roi, (blocks, max(1, round(blocks * rh / rw))),
                           interpolation=cv2.INTER_LINEAR)
        pix = cv2.resize(small, (rw, rh), interpolation=cv2.INTER_NEAREST)
        mask = np.zeros((rh, rw), np.float32)
        cv2.ellipse(mask, (rw // 2, rh // 2), (max(1, rw // 2), max(1, rh // 2)),
                    0, 0, 360, 1.0, -1)
        k = max(3, (min(rh, rw) // 8) | 1)   # odd Gaussian kernel = soft edge
        mask = cv2.GaussianBlur(mask, (k, k), 0)[..., None]
        img[y0:y1, x0:x1] = (pix * mask + roi * (1.0 - mask)).astype(img.dtype)
    return img


# ---------------------------------------------------------------- face blur on a video

# A video marked 🙂 gets every face pixelated in every frame. Running the photo detectors on every frame would take
# ~1.4 s a frame, so faces are looked for VIDEO_FACE_PER_SECOND times a second (the photos' detector at the same
# size: at a smaller size it missed the face in half the frames of a market clip) and heads seen from behind or the
# side VIDEO_HEAD_PER_SECOND times (the photos' keypoint pass, on the Mac's GPU when there is one). Each look's
# boxes are held over the frames around it (VIDEO_HOLD looks either way), so a face missed in one look, or moving
# between two, stays covered: the blur errs towards too much. Between two looks that both see a face, its box
# moves smoothly from one position to the other (matched by distance), so a moving face is followed rather than
# smeared; a face only one look saw is held where it was. About 8 s of work per second of video, done once per
# pull (the cut is remembered). Not run on videos: the photos' rotated and tiled passes (upside-down faces, tiny
# distant figures). Measuring the camera's pan to move held boxes (phase correlation) was tried and dropped: on a
# snowy slope with a skier crossing the frame it put them in the wrong place.
#
# A city seen from above gives both detectors things to mistake for a face (the plant deck on top of a building, a park, the
# camera in someone's hand), each for one look, and the hold then turns that into half a second of pixels on a
# building. So a box either detector is not sure of has to be backed up:
# - a face box under VIDEO_SURE_FACE must be found again in a blown-up crop of the frame (_confirm_face, the
#   photos' check). Measured: a real face 8 px wide scored 0.43-0.72 and was found again at 0.55-0.76 in every
#   look; the buildings scored 0.41-0.56, the same range, and were found again at 0.0.
# - a head box under VIDEO_SURE_PERSON must have another head or face box near it (VIDEO_BACKUP_REACH of the
#   frame's longer side, as a face crossed a tenth of it between two looks in a fast pan) within VIDEO_HOLD
#   looks. Measured: real people scored 0.986 or more as a person in every look, buildings 0.92-0.97 in one.
VIDEO_FACE_PER_SECOND = 10
VIDEO_HEAD_PER_SECOND = 5
VIDEO_HOLD = 2
VIDEO_SURE_FACE = 0.75
VIDEO_SURE_PERSON = 0.98
VIDEO_BACKUP_REACH = 0.15


def _torch_device():
    try:
        import torch
        return 'mps' if torch.backends.mps.is_available() else 'cpu'
    except ImportError:
        return 'cpu'


def _same_face(a, b):
    """Two boxes of one face in nearby looks: centres closer than the larger box's size."""
    ca = (a[0] + a[2] / 2, a[1] + a[3] / 2)
    cb = (b[0] + b[2] / 2, b[1] + b[3] / 2)
    return abs(ca[0] - cb[0]) + abs(ca[1] - cb[1]) < max(a[2], a[3], b[2], b[3])


def video_face_boxes(frame):
    """The face boxes [(x, y, w, h)] of one video frame: those the detector is sure of, and of the rest the ones
    it finds again in a blown-up crop."""
    return [tuple(box) for *box, score in _face_boxes_scored(frame)
            if score >= VIDEO_SURE_FACE or _confirm_face(frame, box) >= CONFIRM_MIN_SCORE]


def backed_heads(heads, faces, head_step, reach, hold=VIDEO_HOLD):
    """heads {look's frame number: [(x, y, w, h, person score)]} → the same without the score and without the
    boxes nothing backs up: one scoring under VIDEO_SURE_PERSON stays only when another head box, or a face box
    (faces: {frame number: [(x, y, w, h)]}), has its centre within `reach` pixels of it in a look at most `hold`
    head looks away."""
    def centre(b):
        return b[0] + b[2] / 2, b[1] + b[3] / 2

    def backed(n, box):
        cx, cy = centre(box)
        for m in range(n - hold * head_step, n + hold * head_step + 1):
            # another head in the same look is another person, not this one seen twice
            for o in (heads.get(m, []) if m != n else []) + list(faces.get(m, [])):
                ox, oy = centre(o)
                if ((ox - cx) ** 2 + (oy - cy) ** 2) ** 0.5 <= reach:
                    return True
        return False

    return {n: [tuple(b[:4]) for b in boxes if b[4] >= VIDEO_SURE_PERSON or backed(n, b)]
            for n, boxes in heads.items()}


def video_frame_boxes(n_frames, faces, heads, face_step, head_step, hold=VIDEO_HOLD):
    """frame → the boxes to pixelate there. faces/heads: {frame number of a look: [(x, y, w, h)]}.

    Between the looks before (A) and after (B) a frame, a face both saw is placed in between (moved linearly);
    one only A or only B saw is held where that look saw it. Looks further out, up to `hold` looks either way,
    add the faces A and B both missed (a face the detector lost for a moment stays covered)."""
    out = [[] for _ in range(n_frames)]
    for looks, step in ((faces, face_step), (heads, head_step)):
        for i in range(n_frames):
            a = i - i % step
            b = a if a == i else a + step
            A, B = looks.get(a, []), looks.get(b, [])
            boxes = []
            if a == b:
                boxes.extend(A)
            else:
                t = (i - a) / step
                for box in A:
                    m = next((o for o in B if _same_face(box, o)), None)
                    boxes.append(box if m is None else tuple(round(p + (q - p) * t) for p, q in zip(box, m)))
                boxes.extend(o for o in B if not any(_same_face(o, box) for box in A))
            near = A + B
            for k in range(1, hold + 1):
                for j in (a - k * step, b + k * step):
                    boxes.extend(o for o in looks.get(j, []) if not any(_same_face(o, x) for x in near))
            out[i].extend(boxes)
    return out


# ---------------------------------------------------------------- stopping a pull

# The Posts page's Cancel (the sync server sends SIGINT to the pull, see cancel_pull_job) or Ctrl-C: the pull
# finishes the step it is on (one copy, one blur, one label), stops a video cut or face blur under way (that
# file is not kept), puts back anything it had moved aside for a reorder, saves what it has done, and stops.
# Pull again to finish. A second Ctrl-C in a terminal stops at once.
_STOP = {'asked': False}


class PullStopped(Exception):
    """A long step (a video's face blur) gave up because a stop was asked."""


def stop_asked():
    return _STOP['asked']


def _ask_stop(signum, frame):
    if _STOP['asked'] and signum == signal.SIGINT and sys.stdin is not None and sys.stdin.isatty():
        raise KeyboardInterrupt
    if not _STOP['asked']:
        print('\n⏹  Stopping after the current step (what is done is kept)...', flush=True)
    _STOP['asked'] = True
    sys.path.insert(0, str(ROOT / 'tools'))
    import post_video
    post_video.stop_running()


def listen_for_stop():
    """From here on a SIGINT / SIGTERM asks the pull to stop (see _ask_stop)."""
    signal.signal(signal.SIGINT, _ask_stop)
    signal.signal(signal.SIGTERM, _ask_stop)


def blur_faces_video(path, progress=None):
    """Pixelate every face in the video at path, in place. → (frames with a face, frames): (0, n) = none found
    (the caller flags it), (-1, 0) = could not read it. progress(text) gets a line now and then."""
    import numpy as np
    sys.path.insert(0, str(ROOT / 'tools'))
    import post_video
    path = Path(path)
    info = post_video.probe(path)
    W, H, fps = info['width'], info['height'], info['fps'] or 30
    size = W * H * 3
    face_step = max(1, round(fps / VIDEO_FACE_PER_SECOND))
    head_step = max(face_step, round(fps / VIDEO_HEAD_PER_SECOND) // face_step * face_step)
    device = _torch_device()
    decode = ['ffmpeg', '-v', 'error', '-i', str(path), '-map', '0:v:0',
              '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=bgr24', '-f', 'rawvideo', 'pipe:1']
    total = max(1, round((info['duration'] or 0) * fps))

    # 1. look for faces
    faces, heads, n, shown = {}, {}, 0, -1
    dec = subprocess.Popen(decode, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        while True:
            if stop_asked():
                raise PullStopped()
            buf = dec.stdout.read(size)
            if len(buf) < size:
                break
            frame = np.frombuffer(buf, np.uint8).reshape(H, W, 3)
            if n % face_step == 0:
                faces[n] = video_face_boxes(frame)
            if n % head_step == 0:
                heads[n] = _person_head_boxes(frame, device, scored=True)
            n += 1
            pct = min(99, n * 100 // total) // 20 * 20
            if progress and pct != shown and pct:
                shown = pct
                progress(f'finding faces {pct}%')
    finally:
        dec.stdout.close()
        dec.wait()
    if not n:
        return -1, 0
    heads = backed_heads(heads, faces, head_step, VIDEO_BACKUP_REACH * max(W, H))
    per_frame = video_frame_boxes(n, faces, heads, face_step, head_step)
    hits = sum(1 for b in per_frame if b)
    if not hits:
        return 0, n

    # 2. pixelate them and encode the result over the file
    tmp = path.with_name('.blurring_' + path.name)
    encode = (['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}',
               '-r', info['rate'], '-i', 'pipe:0', '-i', str(path), '-map', '0:v:0', '-map', '1:a:0?',
               '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p'] + post_video.x264()
              + ['-c:a', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', str(tmp)])
    dec = subprocess.Popen(decode, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    enc = subprocess.Popen(encode, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    stopped = False
    try:
        for i in range(n):
            if stop_asked():
                stopped = True
                enc.kill()
                break
            buf = dec.stdout.read(size)
            if len(buf) < size:
                break
            img = np.frombuffer(buf, np.uint8).reshape(H, W, 3).copy()
            if per_frame[i]:
                pixelate_faces(img, per_frame[i])
            enc.stdin.write(img.tobytes())
    finally:
        dec.stdout.close()
        dec.wait()
        try:
            enc.stdin.close()
        except BrokenPipeError:
            pass
        err = enc.stderr.read().decode(errors='replace')
        enc.wait()
    if stopped:
        tmp.unlink(missing_ok=True)
        raise PullStopped()
    if enc.returncode or not tmp.exists():
        tmp.unlink(missing_ok=True)
        raise ValueError((err.strip().splitlines() or ['ffmpeg failed'])[-1][:300])
    tmp.replace(path)
    return hits, n


def sanitize(name):
    return re.sub(r'[\\/:*?"<>|]', '_', name).strip() or 'untitled'



POSTED_SUBDIR = 'Posted'   # posted drafts' folders live in <root>/Posted/


def post_dir(root, post, all_posts, move=True, quiet=False):
    """<root>/IG <name> or <root>/XHS <name>, or <root>/Posted/<that> once the
    draft is marked posted on the site. The platform prefix keeps an
    Instagram draft and its Xiaohongshu copy (same name) out of each other's
    folder. An existing folder under another of the draft's names is renamed
    to fit, so its re-edits and pull state carry over: the same draft
    before/after being marked posted (including the older flat
    "Posted <plat> <name>" folders), or one pulled before prefixes (plain
    <name>), which goes to the IG draft of that name, or the XHS one when
    there is no IG draft; any other draft starts fresh."""
    name = sanitize(post['name'])
    plat = f"{sanitize(post['group']) if post.get('group') else 'XHS' if post.get('platform') == 'xhs' else 'IG'} {name}"
    new = (root / POSTED_SUBDIR / plat) if post.get('posted') else (root / plat)
    if new.exists():
        return new
    olds = [root / plat, root / POSTED_SUBDIR / plat, root / f'Posted {plat}']
    same = [q for q in all_posts if sanitize(q['name']) == name and not q.get('group')]
    heir = next((q for q in same if q.get('platform') != 'xhs'), same[0] if same else None)
    if heir is post:
        olds.append(root / name)
    for old in olds:
        if old == new or not (old / 'manifest.json').exists():
            continue
        if quiet:
            break
        if move:
            new.parent.mkdir(exist_ok=True)
            old.rename(new)
            if old.name == name:
                (new / f'{name}.lrsmcol').unlink(missing_ok=True)   # rewritten under the new name
            print(f'   ↷ {old.relative_to(root)}/ moved to {new.relative_to(root)}/')
        else:
            print(f'   ↷ {old.relative_to(root)}/ will be moved to {new.relative_to(root)}/')
        break
    return new


@contextlib.contextmanager
def _read(path):
    """open(path, 'rb') for the RYAN share, whose SMB mount sometimes fails
    the CLOSE with EBADF after a perfectly good read. A read-only handle has
    nothing to flush, so that error is safe to drop; open/read errors are not."""
    f = open(path, 'rb')
    try:
        yield f
    finally:
        try:
            f.close()
        except OSError:
            pass


def _copy(src, dst):
    """shutil.copyfile through _read, checked by size (dst gets a fresh mtime)."""
    with _read(src) as fi, open(dst, 'wb') as fo:
        shutil.copyfileobj(fi, fo, 1 << 20)
    if Path(dst).stat().st_size != Path(src).stat().st_size:
        raise OSError(f'incomplete copy of {src}')


def _file_md5(path):
    h = hashlib.md5()
    with _read(path) as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


# Xiaohongshu refuses any photo over 32 MB (Instagram takes the same files
# fine), so every photo a pull writes is brought under this, whatever the account.
UPLOAD_CAP = 32_000_000
FIT_MIN_QUALITY = 85   # lowest JPEG quality kept at full size; below it, scale down instead


def _too_big(path):
    """A JPEG over UPLOAD_CAP, i.e. one fit_upload_cap would shrink."""
    try:
        return Path(path).stat().st_size > UPLOAD_CAP and _magic(path) == 'jpg'
    except OSError:
        return False


def _repack(data):
    """data losslessly repacked by jpegtran (optimized Huffman tables,
    progressive, every marker kept), or None if that failed."""
    try:
        r = subprocess.run(['jpegtran', '-copy', 'all', '-optimize', '-progressive'],
                           input=data, capture_output=True, timeout=300)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout if r.returncode == 0 and r.stdout[:2] == b'\xff\xd8' else None


def _reencode_to_fit(data):
    """(jpeg bytes, how) for the best re-encode of data under UPLOAD_CAP: the
    highest quality that fits at full size, else scaled down just enough to
    fit at high quality. EXIF, XMP, ICC profile and chroma sampling are kept.
    (None, None) if nothing fits."""
    from PIL import Image, JpegImagePlugin
    Image.MAX_IMAGE_PIXELS = None   # panoramas
    img = Image.open(io.BytesIO(data))
    img.load()
    sampling = JpegImagePlugin.get_sampling(img)
    keep = {k: img.info[k] for k in ('exif', 'icc_profile', 'xmp') if img.info.get(k)}

    def enc(im, q):
        buf = io.BytesIO()
        # baseline here, then jpegtran's lossless optimize: Pillow's own
        # optimize/progressive fails ("Suspension not allowed") on busy frames
        im.save(buf, 'JPEG', quality=q, subsampling=sampling if sampling >= 0 else 0, **keep)
        return _repack(buf.getvalue()) or buf.getvalue()

    def best(im):
        lo, hi, hit = FIT_MIN_QUALITY, 100, None
        while lo <= hi:
            q = (lo + hi) // 2
            out = enc(im, q)
            if len(out) <= UPLOAD_CAP:
                hit, lo = (q, out), q + 1
            else:
                hi = q - 1
        return hit

    hit = best(img)
    if hit:
        return hit[1], f're-encoded at quality {hit[0]}, full size'
    im, w, h = img, *img.size
    for _ in range(4):
        scale = (UPLOAD_CAP / len(enc(im, 95))) ** 0.5 * 0.97
        w, h = max(1, round(w * scale)), max(1, round(h * scale))
        im = img.resize((w, h), Image.LANCZOS)
        hit = best(im)
        if hit:
            return hit[1], f'scaled to {w}x{h}, quality {hit[0]}'
    return None, None


def fit_upload_cap(path):
    """Shrink a photo over UPLOAD_CAP in place, losing as little as possible:
    first a lossless repack (_repack), and only if that is not enough a re-encode
    (_reencode_to_fit). The file keeps its dates. Returns (shrunk, note):
    note is a line for the log, None when the file was already small enough."""
    path = Path(path)
    size = path.stat().st_size
    if size <= UPLOAD_CAP or path.suffix.lower() not in SOURCE_EXTS:
        return False, None
    head = f'{size / 1e6:.1f} MB, over the {UPLOAD_CAP // 10**6} MB upload limit'
    if _magic(path) != 'jpg':
        return False, f'{head}, not a JPEG so left as is: export it as a JPEG'
    with _read(path) as f:
        data = f.read()
    out = how = None
    packed = _repack(data)
    if packed and len(packed) <= UPLOAD_CAP:
        out, how = packed, 'repacked losslessly'
    if out is None:
        try:
            out, how = _reencode_to_fit(data)
        except Exception as e:
            return False, f'{head}, could not shrink it ({e}), left as is'
    if out is None:
        return False, f'{head}, could not shrink it, left as is'
    st = path.stat()
    tmp = path.with_name(f'.{path.name}.fit_tmp')
    tmp.write_bytes(out)
    os.utime(tmp, (st.st_atime, st.st_mtime))
    os.replace(tmp, path)
    return True, f'{head}: {how}, now {len(out) / 1e6:.1f} MB'


# Lightroom rename suffixes (AI denoise, edits, virtual copies). Same shape as
# tools/sync_post_edits.py: stripping them yields the "core id" both names share.
_LR_SUFFIX_RE = re.compile(
    r'(-(Enhanced-NR|Enhanced-SR|Enhanced|Edit|NR|SR|HDR|Pano)|-\d+)+$', re.I)


def _core_id(filename):
    stem = os.path.splitext(os.path.basename(str(filename)))[0]
    stem = re.sub(r'^\d{2,3}_', '', stem)          # NN_ post prefix, if any
    return _LR_SUFFIX_RE.sub('', stem).lower()


def _capture_id(path):
    """EXIF capture identity (DateTimeOriginal, SubSec, body serial) — what
    truly pins a shot when Lightroom renamed the file. None if unreadable."""
    try:
        out = subprocess.run(
            ['exiftool', '-j', '-DateTimeOriginal', '-SubSecTimeOriginal', '-SerialNumber',
             str(path)], capture_output=True, text=True, timeout=60)
        d = json.loads(out.stdout or '[]')[0]
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return None
    if not d.get('DateTimeOriginal'):
        return None
    return (d['DateTimeOriginal'], str(d.get('SubSecTimeOriginal', '')),
            str(d.get('SerialNumber', '')))


def _adopt_renamed_exports(dest_dir, plan, planned_names):
    """Loose image files in the post folder that are a planned photo under a
    different name — a re-edit exported as e.g. X-Enhanced-NR.jpg or X-2.jpg.
    Matched by core id (LR suffixes stripped), confirmed by EXIF capture
    identity against the drive source. Returns {source_name: loose_path}."""
    loose = [f for f in dest_dir.iterdir()
             if f.is_file() and f.suffix.lower() in SOURCE_EXTS
             and f.name not in planned_names and not f.name.startswith('.')
             and not re.match(r'^removed_', f.name) and not is_card(f.name)]
    if not loose:
        return {}
    by_core = {}
    for _, _, src, _ in plan:
        by_core.setdefault(_core_id(src.name), []).append(src)
    adopted = {}
    for f in loose:
        cands = by_core.get(_core_id(f.name), [])
        if len(cands) != 1:
            if len(cands) > 1:
                print(f'   ⚠️  {f.name}: matches several photos in this post, leaving it alone')
            continue
        src = cands[0]
        a, b = _capture_id(f), _capture_id(src)
        if a is None or b is None or a[0] != b[0] or (a[1] and b[1] and a[1] != b[1]) \
                or (a[2] and b[2] and a[2] != b[2]):
            print(f'   ⚠️  {f.name}: name matches {src.name} but the EXIF capture '
                  'identity does not, leaving it alone')
            continue
        adopted[src.name] = f
    return adopted


def _exif_brief(path):
    try:
        out = subprocess.run(['exiftool', '-j', '-DateTimeOriginal', '-GPSLatitude', str(path)],
                             capture_output=True, text=True, timeout=60)
        return json.loads(out.stdout or '[]')[0]
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return {}


def _carry_metadata(old, new):
    """An export saved without metadata would cost the photo its capture time
    or GPS on the next reprocess (placement depends on both). Copy over
    whichever of the two the re-edit lacks and the old edit had."""
    o, n = _exif_brief(old), _exif_brief(new)
    tags = []
    if o.get('DateTimeOriginal') and not n.get('DateTimeOriginal'):
        tags += ['-EXIF:DateTimeOriginal', '-EXIF:SubSecTimeOriginal',
                 '-EXIF:OffsetTimeOriginal', '-EXIF:CreateDate',
                 '-EXIF:Make', '-EXIF:Model', '-EXIF:SerialNumber']
    if o.get('GPSLatitude') and not n.get('GPSLatitude'):
        tags.append('-GPS:all')
    if tags:
        subprocess.run(['exiftool', '-q', '-overwrite_original', '-tagsFromFile', str(old),
                        *tags, str(new)], capture_output=True, timeout=120)


def _magic(path):
    try:
        with _read(path) as f:
            head = f.read(4)
    except OSError:
        return None
    return 'jpg' if head[:2] == b'\xff\xd8' else head


EDITS_ROOT = Path('/Volumes/RYAN/Edits')
STAGED = '.reedits_staged'   # clean exports of blur-flagged re-edits, awaiting write-back


def _reedit_ok(ref, src, edited):
    """Whether a re-edit exported into a post folder may go back over its
    original in Edits. Warns about the refusals worth knowing about."""
    if ref['trip'].startswith('phone-') or ref['trip'] == 'device':
        return False   # phone originals are backups, device uploads have no Edits file
    if _magic(edited) != _magic(src):
        print(f'   ⚠️  {edited.name}: not the same file type as {src.name}, '
              'Edits left alone')
        return False
    if src.stat().st_size == edited.stat().st_size and _file_md5(src) == _file_md5(edited):
        return False
    a, b = _capture_id(edited), _capture_id(src)
    if a and b and a[0] != b[0]:
        # Sony reuses RM numbers: a same-named export of a different shot
        print(f'   ⚠️  {edited.name}: taken {a[0]}, but {src.name} in Edits was taken '
              f'{b[0]}, Edits left alone')
        return False
    return True


def note_reedit(found, ref, src, edited, dest_dir, post_file, blur):
    """Queue a re-edit for write-back (confirm_reedits asks first). Called
    BEFORE any face blur or shrink: a blur-flagged one, or one over
    UPLOAD_CAP, keeps a clean copy in <post>/.reedits_staged/, since the post
    copy is about to be pixelated or recompressed and Edits must get the
    clean photo."""
    if not _reedit_ok(ref, src, edited):
        return
    new = post_file
    if blur or _too_big(edited):
        new = dest_dir / STAGED / f'reedit_{src.name}'
        new.parent.mkdir(exist_ok=True)
        shutil.copyfile(edited, new)
    found.append({'ref': ref, 'src': src, 'new': new, 'post_file': post_file,
                  'dest_dir': dest_dir})


def write_back(rec):
    """Copy a confirmed re-edit over its original in Edits. The replaced
    original is kept once in <post>/.previous_edits/ (the first one only:
    that is the true original if a photo is re-edited several times)."""
    src, new = rec['src'], rec['new']
    keep = rec['dest_dir'] / '.previous_edits' / src.name
    if not keep.exists():
        keep.parent.mkdir(exist_ok=True)
        part = keep.with_name(f'.{keep.name}.part')   # never a half backup under the real name
        _copy(src, part)
        st = src.stat()
        os.utime(part, (st.st_atime, st.st_mtime))   # the original's date, like copy2
        os.replace(part, keep)
    tmp = src.with_name(f'.{src.name}.reedit_tmp')
    _copy(new, tmp)   # a fresh mtime marks it changed for the pipeline
    _carry_metadata(src, tmp)
    os.replace(tmp, src)
    reedits.add_pending(rec['ref']['trip'], src)
    if new.parent.name == STAGED:
        new.unlink()
        try:
            new.parent.rmdir()
        except OSError:
            pass
    print(f'   ✎ {src.name}: written back to {src.parent}')


# A blur-flagged photo the detector found no face in (hooded, turned away,
# too small) is left unblurred under NN_<stem>_NEEDS-BLUR.<ext>, to blur by
# hand. Once that file's content changes (the hand-blurred version saved over
# it), the next pull takes it as done and drops the flag from the name.
NEEDS_BLUR = '_NEEDS-BLUR'


def flagged(path):
    return path.with_name(path.stem + NEEDS_BLUR + path.suffix)


def unflagged_name(name):
    stem, dot, ext = name.rpartition('.')
    return stem[:-len(NEEDS_BLUR)] + dot + ext if stem.endswith(NEEDS_BLUR) else name


def on_disk(dst):
    """dst, or its NEEDS_BLUR name when that is how it sits in the folder."""
    return dst if dst.exists() or not flagged(dst).exists() else flagged(dst)


def blur_note(n):
    return (f'{n} face(s) pixelated' if n > 0 else
            f'no face found, left unblurred as *{NEEDS_BLUR}, blur it by hand' if n == 0 else
            f'could not decode, left unblurred as *{NEEDS_BLUR}, blur it by hand')


# ---------------------------------------------------------------- videos in the carousel

# A draft's carousel can hold videos from the footage index (the galleries' Videos sections on the local site):
# {trip, id: "video:<clip id>", dur, t0?, t1?, parts?, speed?, crop?}; one clean part of a drone flight has id
# "video:<clip id>~<start>", so a post can hold two parts of one flight. Pull cuts the chosen part (or joins the
# chosen pieces, `parts`; at the chosen speed) from the original at the post's
# shape (tools/post_video.py) into NN_<clip>.mp4 beside the photos. Those files are renders, never copies of an
# edit: they are remembered in .pull_videos.json (the item's id without "video:" → file, what it was made from), redone when the part,
# framing or post shape changes, renamed on a reorder, deleted when the video leaves the draft, and never offered
# back to Edits or put in the Lightroom collection.
VIDEO_STATE = '.pull_videos.json'


def is_video_ref(ref):
    return str((ref or {}).get('id') or '').startswith('video:')


def video_key(ref):
    """What tells a draft's video items apart: the clip id, with the part's mark for a clean part of a flight."""
    return str(ref['id'])[len('video:'):]


_footage = []


def footage_clip(ref):
    """A draft's video item → (clip, None), the clip carrying its original's 'path', or (None, why)."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import footage_local
    if not _footage:
        _footage.append(footage_local.Library())
    lib = _footage[0]
    if lib.error:
        return None, lib.error
    clip = lib.clip(footage_local.video_ref_id(ref))
    if not clip:
        return None, 'no longer in the footage index'
    if not Path(clip['path']).is_file():
        return None, f"the original is not there: {clip['path']} (drive mounted?)"
    return clip, None


def video_dest(dest_dir, i, clip):
    return dest_dir / f"{i:02d}_{Path(clip['name']).stem}.mp4"


def video_files(dest_dir):
    """The names of the videos pull rendered into dest_dir."""
    try:
        state = json.loads((Path(dest_dir) / VIDEO_STATE).read_text())
    except (OSError, ValueError):
        return set()
    names = {v['file'] for v in state.values() if isinstance(v, dict) and v.get('file')}
    return names | {unflagged_name(n) for n in names}


def video_part_text(ref):
    fast = float(ref.get('speed') or 1)
    at = f' at {fast:g}x' if fast > 1 else ''
    if ref.get('parts'):
        ps = ref['parts']
        return (f"{len(ps)} pieces joined{at}, {sum(b - a for a, b in ps) / max(fast, 1):.1f} s ("
                + ', '.join(f'{a:.1f}–{b:.1f}' for a, b in ps) + ')')
    if ref.get('t0') is not None and ref.get('t1') is not None:
        return f"{ref['t0']:.1f}–{ref['t1']:.1f} s{at}"
    return f'the first 60 s at most{at} (no part chosen)'


def sync_post_videos(dest_dir, vplan, shape):
    """Bring the post folder's videos in line with the draft (see VIDEO_STATE) → (rendered, renamed, removed,
    failed, made): `made` maps each video item (video_key) whose file is in place to that file.

    A video marked 🙂 (ref['blur']) is cut near-lossless, then every face in it is pixelated (blur_faces_video)
    and it is encoded once more. When no face is found in any frame, or the blur fails, the file is named
    *_NEEDS-BLUR, like a photo: ./post.py ig refuses it until the name is changed by hand (after checking it)."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import post_video
    path = dest_dir / VIDEO_STATE
    try:
        state = json.loads(path.read_text())
    except (OSError, ValueError):
        state = {}
    rendered = renamed = removed = failed = 0
    wanted = {video_key(ref) for _, ref, _, _ in vplan}

    def current(prev):
        """The file a state entry points at, as it sits now: its _NEEDS-BLUR mark may have been dropped by hand."""
        if not prev.get('file'):
            return None
        f = dest_dir / prev['file']
        if f.is_file():
            return f
        alt = dest_dir / unflagged_name(prev['file'])
        return alt if alt.is_file() else None

    def placed(f, dst):
        """dst, carrying f's _NEEDS-BLUR mark if it has one."""
        return flagged(dst) if Path(f).stem.endswith(NEEDS_BLUR) else dst

    # gone from the draft: the cut goes too (the original on the drive is untouched)
    for cid in [c for c in state if c not in wanted]:
        f = current(state[cid])
        if f:
            f.unlink()
            removed += 1
            print(f"   🗑  {f.name}: no longer in this post, removed (the original is untouched)")
        del state[cid]
    # unchanged but moved: park first, then place, so swapped numbers can't collide
    parked = {}
    for i, ref, clip, dst in vplan:
        key = video_key(ref)
        prev = state.get(key) or {}
        old = current(prev)
        if old and prev.get('sig') == post_video.signature(ref, shape) and old.name != placed(old, dst).name:
            tmp = dest_dir / f".vreorder_{key}{NEEDS_BLUR if old.stem.endswith(NEEDS_BLUR) else ''}.mp4"
            old.rename(tmp)
            parked[key] = (tmp, old.name)
    made = {}
    for i, ref, clip, dst in vplan:
        if stop_asked():
            break
        cid = video_key(ref)
        sig = post_video.signature(ref, shape)
        prev = state.get(cid) or {}
        if cid in parked:
            tmp, _ = parked.pop(cid)
            final = placed(tmp, dst)
            tmp.rename(final)
            state[cid] = {'file': final.name, 'sig': sig}
            renamed += 1
            made[cid] = final
            continue
        old = current(prev)
        if prev.get('sig') == sig and old:
            state[cid] = {'file': old.name, 'sig': sig}
            made[cid] = old
            continue
        blur = bool(ref.get('blur'))
        print(f"   🎬 {dst.name}: cutting {video_part_text(ref)} of {clip['name']} ({clip['device']})"
              + (', then blurring faces' if blur else '') + '...')
        try:
            out = post_video.render(clip['path'], dst, shape, ref.get('t0'), ref.get('t1'), ref.get('crop'),
                                    intermediate=blur, parts=ref.get('parts'),
                                    speed=ref.get('speed'))
        except (ValueError, OSError, subprocess.SubprocessError) as e:
            if stop_asked():
                print(f"   ⏹  {dst.name}: cut stopped, not kept")
                break
            print(f"   ⚠️  {dst.name}: not made ({e})")
            failed += 1
            continue
        final = dst
        if blur:
            est = max(1, round(out['seconds'] * 8 / 60))
            print(f"   🙂 {dst.name}: looking for faces in every frame (about {est} min)...")
            try:
                hits, frames = blur_faces_video(dst, progress=lambda t: print(f'      {t}', flush=True))
            except PullStopped:
                dst.unlink(missing_ok=True)
                print(f"   ⏹  {dst.name}: face blur stopped, not kept")
                break
            except (ValueError, OSError, subprocess.SubprocessError) as e:
                hits, frames = -1, 0
                print(f"   ⚠️  {dst.name}: the face blur failed ({e})")
            if hits > 0:
                print(f"   🙂🚫 {dst.name}: faces pixelated in {hits} of {frames} frames")
            else:
                final = flagged(dst)
                dst.rename(final)
                print(f"   ⚠️  {final.name}: " + ('no face found in any frame' if hits == 0 else 'not blurred')
                      + f": check it by eye; if no one needs hiding, drop {NEEDS_BLUR} from the name")
        if old and old.name != final.name and old.is_file():
            old.unlink()
        state[cid] = {'file': final.name, 'sig': sig}
        made[cid] = final
        rendered += 1
        print(f"      {out['seconds']} s at {out['size'][0]}x{out['size'][1]}"
              + (', framed' if ref.get('crop') else ', centred' if out['cropped'] else '')
              + (', HDR converted to SDR' if out['hdr'] else ''))
    # A stopped pull puts each cut it moved aside back under its old name (the state still points at it).
    # Without a stop this cannot happen (every parked clip is placed), but never lose one.
    for tmp, old_name in parked.values():
        back = dest_dir / old_name
        tmp.rename(back if not back.exists() else dest_dir / tmp.name.lstrip('.'))
    if state:
        path.write_text(json.dumps(state, indent=1) + '\n')
    elif path.exists():
        path.unlink()
    return rendered, renamed, removed, failed, made


def sync_post_dir(dest_dir, plan, reblur=False, found=None, locs=None, shape=None, strips=None, full=False):
    """Bring dest_dir in line with the plan. Reorders done on the site are
    applied by renaming the existing local NN_ files (in-place edits kept);
    only genuinely new photos are copied from the drive. Returns (copied,
    renamed, adopted). reblur=True regenerates every blur-flagged copy from its source
    (use after the blur algorithm changes).

    Every copy we write is fingerprinted (md5 in .pull_state.json). A local
    NN_ file whose content no longer matches was replaced by hand - typically
    a Lightroom re-export after re-editing the original. Those local edits are
    kept, but if the photo is blur-flagged the fresh export has an unblurred
    face, so it is re-blurred IN PLACE (the re-edit survives; only the face
    pixelation is reapplied).

    Both kinds of re-edit (an adopted renamed export, or an NN_ file replaced
    in place) are also queued in `found` for writing back over the original
    in Edits, see note_reedit. full=True: copies stay byte for byte, whatever their size.

    Blur-flagged copies with no detectable face end up named *NEEDS_BLUR (see
    flagged); they are moved to their plain name while this runs and back at
    the end.

    locs ({source name: "style|name|region"}, from location_sigs) are the
    location labels to bake in, after any blur. Like the blur, a label that
    changed (or was turned on or off) regenerates that copy from its source,
    and a re-edit exported over a labelled copy is labelled again in place.

    shape (width / height, from post_ratio) crops every copy to the post's one
    shape before its label goes on: at the framing chosen on the Posts page
    (ref['crop']), else centred; a portrait photo with no framing is left whole
    (photo_shape). A changed shape or framing regenerates the copy the same
    way, and a re-edit exported over a copy is cropped again.

    strips ({source name: "strip|big line|small line|side|country|vN"}, from strip_sigs: the draft has
    "Preserve aspect ratio" ticked) are the unframed portrait photos that are kept whole on a canvas at the
    post's shape, with the side strip (tools/side_strip.py). A strip takes the place of that photo's 📍 label
    and is remembered like one, so a changed text or side remakes the copy from its source and a re-edit
    exported over it gets its strip again."""
    found = [] if found is None else found
    planned = {dst.name for _, _, _, dst in plan} | video_files(dest_dir)

    # Local NN_<file>s that are no longer at their planned name, keyed by base
    # filename. Two-phase (park under a temp name, then place) so swapped
    # order numbers can't collide mid-rename.
    parked, parked_n, parked_from = {}, 0, {}
    for f in sorted(dest_dir.iterdir()):
        m = re.match(r'^\d{2,3}_(.+)$', unflagged_name(f.name))
        if not m or not f.is_file() or unflagged_name(f.name) in planned or is_card(f.name):
            continue
        tmp = dest_dir / f'.reorder_{parked_n}_{m.group(1)}'
        parked_n += 1
        f.rename(tmp)
        parked.setdefault(m.group(1), []).append(tmp)
        parked_from[tmp] = f.name

    # Face-blur state: which copies were written blurred, keyed by source
    # filename (stable across reorders). A blur toggle on the site regenerates
    # the copy — the one case where an existing local file is replaced.
    state_path = dest_dir / '.pull_state.json'
    try:
        state = json.loads(state_path.read_text())
    except (OSError, ValueError):
        state = {}
    blurred = state.setdefault('blurred', {})
    hashes = state.setdefault('hashes', {})   # md5 of each copy as we wrote it, by source name
    needs = state.setdefault('needs_blur', {})   # source name -> True: no face found, flagged
    shrunk = state.setdefault('compressed', {})   # md5 of copies shrunk to UPLOAD_CAP, by source name
    located = state.setdefault('located', {})   # source name -> the label baked into its copy
    shaped = state.setdefault('shaped', {})     # source name -> the post shape its copy was cropped to
    locs = {**(locs or {}), **(strips or {})}   # a strip is that copy's label: same remake rules
    post_shape = shape
    # source name -> (shape, chosen frame); (None, None) = an unframed portrait photo, posted whole
    own_shape = {src.name: photo_shape(ref, src, post_shape) for _, ref, src, _ in plan}

    def label(ref, src, dst):
        """Crop dst to the post's shape (portrait photos stay whole) and bake the wanted location label into
        it (after any blur); remember what went in."""
        sig = locs.get(src.name)
        shape, frame = own_shape.get(src.name, (None, None))
        want_shape = shape_sig(shape, frame)
        how = 'your framing' if frame else "the post's shape"
        if is_strip(sig):
            # kept whole on the post's shape, the strip beside it (an unframed portrait: nothing is cut)
            _, head, sub, side, cc = sig.split('|')[:5]
            if stamp_strip(dst, post_shape, side, head, sub, cc):
                print(f'   ▮ {dst.name}: whole, strip on the {side}'
                      + (f': {head}' + (f' / {sub}' if sub else '') if head or sub else ' (no text)'))
            shaped.pop(src.name, None)
            located[src.name] = sig
            return
        if want_shape:
            if sig:
                style, head, sub = sig.split('|')[:3]
                # cropped first (in the same step, so the face boxes line up) and the label lands inside
                cut = shape_change(dst, shape, frame)
                corner = stamp_location(dst, ref, style, head, sub, shape, frame)
            else:
                cut = crop_to_shape(dst, shape, frame)
            if cut:
                print(f'   ✂️  {dst.name}: cropped {cut[0]} → {cut[1]} ({how})')
            shaped[src.name] = want_shape
        else:
            shaped.pop(src.name, None)
            if sig:
                style, head, sub = sig.split('|')[:3]
                corner = stamp_location(dst, ref, style, head, sub)
        if sig:
            print(f'   📍 {dst.name}: {head}' + (f' / {sub}' if sub else '') + f' ({style}, {corner})')
            located[src.name] = sig
        else:
            located.pop(src.name, None)
    state.pop('manual_faces', None)   # retired hand-marking tool

    def reedit(ref, src, edited, post_file, altered):
        """Queue a re-edit for Edits (note_reedit), unless it is a copy that already carries its side strip
        (edited by hand after a pull): that is not the photo any more and must never go over the original."""
        if is_strip(locs.get(src.name)):
            sys.path.insert(0, str(ROOT / 'tools'))
            import side_strip
            if not side_strip.wanted(*image_size(edited), post_shape):
                print(f'   · {edited.name}: changed by hand with its strip on, kept here, not offered for Edits')
                return
        note_reedit(found, ref, src, edited, dest_dir, post_file, altered)

    def fit(src, dst):
        """Bring a finished copy under UPLOAD_CAP and fingerprint it."""
        done, note = (False, None) if full else fit_upload_cap(dst)
        if note:
            print(f'   🗜  {dst.name}: {note}')
        hashes[src.name] = _file_md5(dst)
        if done:
            shrunk[src.name] = hashes[src.name]
        elif hashes[src.name] != shrunk.get(src.name):
            shrunk.pop(src.name, None)

    # Flagged files go to their plain name for the run (reflagged at the end).
    # One whose content changed since we flagged it was blurred by hand: done.
    for _, _, src, dst in plan:
        fl = flagged(dst)
        if not fl.exists() or dst.exists():
            continue
        if needs.get(src.name) and hashes.get(src.name) not in (None, _file_md5(fl)):
            needs.pop(src.name)
            hashes[src.name] = _file_md5(fl)
            print(f'   ✓ {dst.name}: blurred by hand, flag dropped from the name')
        fl.rename(dst)

    # Re-edits exported under a Lightroom-renamed filename (X-Enhanced-NR, X-2, ...)
    adopted = _adopt_renamed_exports(dest_dir, plan, planned)

    copied = renamed = adopted_n = 0
    stopped = False
    for i, ref, src, dst in plan:
        if stop_asked():
            stopped = True
            break
        shape, frame = own_shape.get(src.name, (None, None))
        want_shape = shape_sig(shape, frame)
        want_blur = bool(ref.get('blur'))
        have_blur = bool(blurred.get(src.name, False))
        if src.name in adopted:
            new = adopted.pop(src.name)
            reedit(ref, src, new, dst, want_blur or bool(locs.get(src.name)) or bool(want_shape))
            dst.unlink(missing_ok=True)
            new.rename(dst)
            print(f'   ⇢ {dst.name}: adopted re-edited export {new.name}')
            needs.pop(src.name, None)
            if want_blur:
                n = blur_faces_file(dst, dst)
                print(f'   🙂🚫 {dst.name}: {blur_note(n)}')
                if n <= 0:
                    needs[src.name] = True
            blurred[src.name] = want_blur
            label(ref, src, dst)
            fit(src, dst)
            adopted_n += 1
            continue
        if reblur and want_blur and dst.exists():
            dst.unlink(missing_ok=True)   # regenerate from source (missing_ok: SMB dir cache can be stale)
            have_blur = False
        want_loc, have_loc = locs.get(src.name), located.get(src.name)
        have_shape = shaped.get(src.name)
        # Only the post's shape changed (e.g. a folder pulled before pulls cropped): the copy is reworked
        # without losing what is in it, see below. A reordered one is brought into place first.
        shape_only = have_blur == want_blur and have_loc == want_loc and have_shape != want_shape
        if shape_only and not dst.exists() and parked.get(src.name):
            parked[src.name].pop(0).rename(dst)
            renamed += 1
            print(f'   ↷ {dst.name}: reordered')
        # A re-edit exported over the copy since the last pull goes through the re-edit path even then.
        fresh = (shape_only and dst.exists() and hashes.get(src.name) is not None
                 and _file_md5(dst) != hashes[src.name])
        if dst.exists() and have_blur == want_blur and have_loc == want_loc and (have_shape == want_shape or fresh):
            rec = hashes.get(src.name)
            cur = _file_md5(dst)
            if rec is None or cur == rec:
                # right place, right content (no fingerprint: pulled before
                # fingerprinting existed, adopt what's there). An over-limit
                # copy from before UPLOAD_CAP is shrunk now; a kept re-edit
                # first leaves its clean file in .reedits_staged/ for backfill.
                hashes[src.name] = cur
                if not full and _too_big(dst):
                    if not want_blur and dst.stat().st_size != src.stat().st_size:
                        keep = dest_dir / STAGED / f'reedit_{src.name}'
                        keep.parent.mkdir(exist_ok=True)
                        shutil.copy2(dst, keep)   # its own date: backfill checks it is newer
                    fit(src, dst)
                continue
            if want_blur and needs.get(src.name):
                # a flagged copy blurred by hand (flag already dropped from the
                # name): post-only, never a re-edit for Edits
                needs.pop(src.name)
                hashes[src.name] = cur
                print(f'   ✓ {dst.name}: blurred by hand')
                continue
            # A re-edit exported over the copy: queued for Edits clean (staged before it is changed here),
            # then cropped and labelled again.
            reedit(ref, src, dst, dst, want_blur or bool(want_loc) or bool(want_shape))
            if not want_blur:
                if want_loc or want_shape:
                    label(ref, src, dst)
                fit(src, dst)   # local re-edit kept (shrunk if over the limit), just remember it
                continue
            # blur-flagged copy was replaced (re-edit re-exported over it):
            # re-blur the NEW content in place so the re-edit survives.
            print(f'   ⟳ {dst.name}: replaced locally since last pull, re-blurring in place...')
            n = blur_faces_file(dst, dst)
            print(f'   🙂🚫 {dst.name}: {blur_note(n)}')
            if n <= 0:
                needs[src.name] = True
            else:
                needs.pop(src.name, None)
            if want_loc or want_shape:
                label(ref, src, dst)
            fit(src, dst)
            copied += 1
            continue
        if shape_only and dst.exists() and not want_loc and not want_blur and have_shape is None and want_shape:
            # never cropped and nothing baked in: crop it where it is, so a re-edit in it survives
            cut = crop_to_shape(dst, shape, frame)
            if cut:
                print(f'   ✂️  {dst.name}: cropped {cut[0]} → {cut[1]} ' +
                      ('(your framing)' if frame else "(the post's shape)"))
            shaped[src.name] = want_shape
            fit(src, dst)
            continue
        if parked.get(src.name):
            tmp = parked[src.name].pop(0)
            if have_blur == want_blur and have_loc == want_loc and have_shape == want_shape:
                tmp.rename(dst)
                renamed += 1
                print(f'   ↷ {dst.name}: reordered')
                continue
            tmp.unlink()   # blur or label changed: regenerate below
        dst.unlink(missing_ok=True)
        needs.pop(src.name, None)
        # A clean re-edit still waiting to be written back to Edits is newer than the original: build from it.
        base = src
        staged = dest_dir / STAGED / f'reedit_{src.name}'
        try:
            if staged.exists() and staged.stat().st_mtime > src.stat().st_mtime:
                base = staged
        except OSError:
            pass
        try:
            mb = f' ({base.stat().st_size / 1e6:.1f} MB)'
        except OSError:
            mb = ''
        if want_blur:
            print(f'   ⇣ {dst.name}: copying + blurring faces{mb} (the first blur '
                  'loads the face model, give it ~30s)...')
            n = blur_faces_file(base, dst)
            print(f'   🙂🚫 {dst.name}: {blur_note(n)}')
            if n <= 0:
                needs[src.name] = True
        else:
            print(f'   ⇣ {dst.name}: copying{mb}' + (' from the re-edit waiting for Edits' if base != src else '') + '...')
            part = dst.with_name(f'.{dst.name}.part')
            shutil.copy2(base, part)
            os.replace(part, dst)       # never half-written under its own name
        blurred[src.name] = want_blur
        label(ref, src, dst)
        fit(src, dst)
        copied += 1
    for _, ref, src, dst in plan:
        if not ref.get('blur'):
            needs.pop(src.name, None)
        elif needs.get(src.name) and dst.exists():
            dst.rename(flagged(dst))
    state_path.write_text(json.dumps(state, indent=1))

    # Whatever is still parked was removed from the post on the site; a stopped pull just puts it back.
    for tmps in parked.values():
        for tmp in tmps:
            orig = tmp.name.split('_', 2)[2]
            if stopped:
                back = dest_dir / parked_from[tmp]
                tmp.rename(back if not back.exists() else dest_dir / tmp.name.lstrip('.'))
                continue
            tmp.rename(dest_dir / f'removed_{orig}')
            print(f'   ⚠️  {orig} is no longer in this post, kept as removed_{orig}')
    return copied, renamed, adopted_n


# ---------------------------------------------------------------- cards in the post folder

# Map and route cards sit in the post folder beside the photos they belong to (they used to live in maps/).
# Anything that sorts the post's own NN_ photos (reorders, re-export adoption) must leave them alone.
CARD_RE = re.compile(r'^\d{2,3}_(.+_map|route_.+)\.jpg$')


def is_card(name):
    return bool(CARD_RE.match(name))


def lift_old_cards(dest_dir):
    """Cards rendered into <post>/maps/ by earlier pulls move up into the post folder (the folder goes once
    empty), so the next render finds them where it now looks."""
    old = dest_dir / 'maps'
    if not old.is_dir():
        return
    for f in sorted(old.iterdir()):
        if f.is_file() and is_card(f.name) and not (dest_dir / f.name).exists():
            f.rename(dest_dir / f.name)
    try:
        old.rmdir()
    except OSError:
        pass   # something else in it: leave it


# ---------------------------------------------------------------- trip route cards

def route_jobs(plan):
    """[(photo number, trip, [refs])] for the trips with photos marked 🛣, in post order: one route card per
    trip, numbered after its first marked photo so it sorts beside it."""
    jobs = {}
    for i, ref, _, _ in plan:
        if ref.get('route'):
            jobs.setdefault(ref['trip'], (i, []))[1].append(ref)
    return [(i, trip, refs) for trip, (i, refs) in jobs.items()]


def sync_route_cards(dest_dir, plan, size):
    """The trip route card for every trip with a photo marked 🛣 (tools/map_card.render_trip_route): the
    trip's whole GPS route at the post's shape, a dot on each marked photo, one card per trip however many
    photos asked for it, in the post folder as NN_route_<trip>.jpg. Re-rendered only when the marked photos, the
    shape or the route itself changed. A trip with no GPX is skipped and said so. → (rendered, skipped)."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import map_card

    maps_dir = dest_dir
    lift_old_cards(dest_dir)
    ours = re.compile(r'^\d{2,3}_route_.+\.jpg$')
    state_path = dest_dir / '.pull_state.json'
    try:
        state = json.loads(state_path.read_text())
    except (OSError, ValueError):
        state = {}
    cards = state.setdefault('routes', {})
    rendered = skipped = 0
    keep = set()
    jobs = route_jobs(plan)
    for i, trip, refs in jobs:
        target = maps_dir / f'{i:02d}_route_{trip}.jpg'
        route_file = ROOT / 'web' / 'trips' / trip / 'route.geojson'
        if not map_card.route_segments(trip):     # no file, or one with no line in it
            print(f"   🛣  {trip}: no GPX route on record for this trip, so no route card "
                  f"({len(refs)} photo{'s' if len(refs) != 1 else ''} marked)")
            skipped += 1
            continue
        keep.add(target.name)
        sig = {'file': target.name, 'size': list(size), 'marks': sorted(r['id'] for r in refs),
               'route': route_file.stat().st_mtime, 'v': map_card.CARD_VERSION}
        if cards.get(trip) == sig and target.exists():
            continue
        was = cards.get(trip) or {}
        old = maps_dir / was['file'] if was.get('file') else None
        if old and old.exists() and {**was, 'file': None} == {**sig, 'file': None}:
            old.replace(target)            # only its number changed (the post was reordered)
            cards[trip] = sig
            continue
        photos, _ = trip_manifest_photos(trip)
        marks = [(ph['lat'], ph['lon']) for ph in (photos.get(r['id']) for r in refs)
                 if ph and ph.get('lat') is not None]
        print(f"   🛣  {target.name}: rendering the {trip} route...")
        card, why = map_card.render_trip_route(trip, size, marks)
        if card is None:
            print(f"   ⚠️  no route card for {trip}: {why}")
            skipped += 1
            continue
        maps_dir.mkdir(parents=True, exist_ok=True)
        card.save(target, quality=93)
        cards[trip] = sig
        rendered += 1
    for trip in [t for t in cards if t not in {t for _, t, _ in jobs}]:
        del cards[trip]
    if dest_dir.exists():
        state_path.write_text(json.dumps(state, indent=1))
    # cards for trips that lost all their marks (or whose first marked photo moved)
    if maps_dir.exists():
        for f in sorted(maps_dir.iterdir()):
            if f.is_file() and ours.match(f.name) and f.name not in keep:
                f.unlink()
    return rendered, skipped


# ---------------------------------------------------------------- location pins

def stamp_location(path, ref, style, head, sub, ratio=None, frame=None):
    """Bake the place name into the copy at path (tools/location_pin.py), after cropping it to `ratio` when
    given → the corner it went in."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import location_pin
    return location_pin.stamp(path, path, head, sub, style, ref['trip'], ref['id'], ratio, frame)


def image_size(path):
    """(width, height) as displayed (EXIF orientation applied). Reads only the header."""
    from PIL import Image
    if Path(path).suffix.lower() in ('.heic', '.heif'):
        from pillow_heif import register_heif_opener
        register_heif_opener()
    with Image.open(path) as im:
        return im.size[::-1] if im.getexif().get(0x0112) in (5, 6, 7, 8) else im.size


def is_portrait(path):
    w, h = image_size(path)
    return h > w


def photo_shape(ref, src, shape):
    """(shape, frame) this photo's copy is cut to. A framing chosen on the Posts page (✂, ref['crop']) is
    cut exactly; a portrait photo without one is posted whole (None, None), never cropped automatically;
    anything else is centre-cropped to the post's shape."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import location_pin
    if not shape:
        return None, None
    frame = location_pin.valid_frame(ref.get('crop'))
    if frame:
        return shape, frame
    return (None, None) if is_portrait(src) else (shape, None)


def shape_sig(shape, frame):
    """What the copy was cut to, as remembered in .pull_state.json ('shaped'): a changed frame redoes it."""
    if not shape:
        return None
    return f'{shape:.4f}' + ('@' + ','.join(f'{v:.4f}' for v in frame) if frame else '')


def shape_change(path, ratio, frame=None):
    """(old shape, new shape) labels when the image at path needs cropping to `ratio`, else None. Reads only
    the header."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import location_pin
    if not ratio:
        return None
    w, h = image_size(path)
    return (ratio_label(w / h), ratio_label(ratio)) if location_pin.crop_box(w, h, ratio, frame) else None


def crop_to_shape(path, ratio, frame=None):
    """Crop the copy at path to `ratio` (width / height) in place, centred or at the chosen `frame`, keeping
    its EXIF and colour profile → (old shape, new shape) as labels, or None when nothing was cut."""
    from PIL import Image, ImageOps
    sys.path.insert(0, str(ROOT / 'tools'))
    import location_pin
    heic = Path(path).suffix.lower() in ('.heic', '.heif')
    if heic:
        from pillow_heif import register_heif_opener
        register_heif_opener()
    with Image.open(path) as im:
        exif, icc = im.info.get('exif'), im.info.get('icc_profile')
        img = ImageOps.exif_transpose(im)
        img.load()
    box = location_pin.crop_box(*img.size, ratio, frame)
    if not box:
        return None
    before = ratio_label(img.size[0] / img.size[1])
    out = img.crop(box).convert('RGB')
    kw = {'quality': 95}
    if not heic:
        kw['subsampling'] = 0
    if exif:
        try:   # the pixels are upright now: drop the orientation tag so nothing rotates them again
            ex = Image.Exif()
            ex.load(exif)
            ex[0x0112] = 1
            kw['exif'] = ex.tobytes()
        except Exception:
            pass
    if icc:
        kw['icc_profile'] = icc
    out.save(path, 'HEIF' if heic else 'JPEG', **kw)
    return before, ratio_label(ratio)


def is_strip(sig):
    return bool(sig) and sig.startswith('strip|')


def stamp_strip(path, ratio, side, head, sub, cc):
    """Put the copy at path whole on a canvas of shape `ratio` with the side strip (tools/side_strip.py).
    → False when it is not narrower than the shape (nothing is written)."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import side_strip
    return side_strip.stamp(path, path, ratio, side, head, sub, cc or None)


def strip_sigs(post, plan, shape):
    """{source name: "strip|big line|small line|side|country code|vN"} for every carousel photo that is posted
    whole with the side strip: the draft has "Preserve aspect ratio" ticked (post['whole']), the photo is
    portrait with no ✂ framing, and it is narrow enough against the post's shape to leave room for the text
    (side_strip.wanted). The strip changes sides from one such photo to the next, starting on the right.
    The text is the automatic place name at the draft's level (post['stripLevel']: region, the default / place / country),
    or what is typed for the photo on the Posts page (ref['stripText']: "Big line", "Big line / small line",
    "Big line /" = no small line, "off" = a plain strip). → (sigs, notes to print)."""
    if not post.get('whole') or not shape:
        return {}, []
    sys.path.insert(0, str(ROOT / 'tools'))
    import side_strip
    level = post.get('stripLevel') if post.get('stripLevel') in side_strip.LEVELS else 'region'
    clean = lambda t: ' '.join((t or '').replace('|', '/').split())
    sigs, notes, n = {}, [], 0
    for i, ref, src, _ in plan:
        own, _frame = photo_shape(ref, src, shape)
        if own:
            continue                    # framed with ✂ (or not portrait): cut to the post's shape as usual
        w, h = image_size(src)
        if not side_strip.wanted(w, h, shape):
            if side_strip.strip_share(w, h, shape) > 0.01:
                notes.append(f'▮ {i:02d}: only a little narrower than the post ({ratio_label(w / h)} on '
                             f'{ratio_label(shape)}), no room for a strip: left as it is')
            continue
        name, region, cc = side_strip.auto_text(ref['trip'], ref['id'])
        pair = side_strip.split_text(ref.get('stripText'), *side_strip.level_text(name, region, level))
        head, sub = pair if pair else ('', '')
        side = side_strip.SIDES[n % 2]
        n += 1
        sigs[src.name] = '|'.join(['strip', clean(head), clean(sub), side, (cc or '') if pair else '',
                                   f'v{side_strip.LOOK}'])
    return sigs, notes


def location_sigs(dest_dir, plan, overrides=()):
    """{source name: "style|name|region"} for every photo to label: marked 📍 on the site (ref.loc, style
    A or C), or named with --location at pull. This pull's --location overrides are remembered in the
    post folder's .pull_state.json (by source name, so they survive reorders): "Name" replaces the name
    and keeps the worked-out region line, "Name / Region" sets both, "auto" forgets the override, "off"
    keeps that photo unlabelled. A name typed on the Posts page (ref.locText, same forms) wins over a
    remembered --location, and one given in this pull wins over both. → (sigs, notes to print)."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import location_pin
    state_path = dest_dir / '.pull_state.json'
    try:
        state = json.loads(state_path.read_text())
    except (OSError, ValueError):
        state = {}
    texts = state.setdefault('loc_text', {})
    by_num = {i: src for i, _, src, _ in plan}
    notes = []
    given_now = set()
    for num, text in overrides:
        num = int(num) if str(num).isdigit() else None
        src = by_num.get(num)
        if src is None:
            notes.append(f'⚠️  --location: no photo with that number in this post (its NN_ prefix)')
            continue
        given_now.add(src.name)
        if text.strip().lower() == 'auto':
            texts.pop(src.name, None)
        else:
            texts[src.name] = text.strip()
    if overrides and dest_dir.exists():
        state_path.write_text(json.dumps(state, indent=1))
    sigs = {}
    for i, ref, src, _ in plan:
        # --location given in this pull, then the name typed on the Posts page, then a remembered --location
        text = texts.get(src.name) if src.name in given_now else ((ref.get('loc') and ref.get('locText')) or texts.get(src.name))
        if text and text.lower() == 'off':
            continue
        style = ref.get('loc')
        if not style and not text:
            continue
        style = style if style in location_pin.STYLES else 'A'
        head, sub = location_pin.label_for(ref['trip'], ref['id'])
        if text:
            given, slash, region = text.partition('/')
            head, sub = given.strip(), (region.strip() if slash else (sub or ''))   # "Name /": no line
        if not head:
            notes.append(f'⚠️  📍 {i:02d}: no position on record, so no name: '
                         f'give one with --location {i} "Name"')
            continue
        # the label look's version last, so a change to it relabels copies pulled before
        sigs[src.name] = f'{style}|{head}|{sub or ""}|v{location_pin.LOOK}'
    return sigs, notes


_label_cache = {}


def place_labels(keys):
    """{"trip/id": [name, region]} for the localhost Posts page: the place name pull would bake into each
    photo when nothing is typed for it ([null, null] when it has no position on record)."""
    sys.path.insert(0, str(ROOT / 'tools'))
    try:
        import location_pin
    except ImportError as e:
        # Say why instead of dropping the request (the page then reads it as "the sync isn't running").
        print(f'⚠️  place names unavailable: {e} (run the sync with venv/bin/python)')
        return {'_error': f'place names need {e.name}: this Python ({sys.executable}) lacks it'}
    out = {}
    for key in keys:
        trip, _, pid = key.partition('/')
        if not re.fullmatch(r'[\w .,&()+\'-]+', trip) or not re.fullmatch(r'[\w .,&()+\'-]+', pid) \
                or '..' in key or not (ROOT / 'web' / 'trips' / trip).is_dir():
            continue
        if key not in _label_cache:
            try:
                _label_cache[key] = list(location_pin.label_for(trip, pid))
            except Exception:
                _label_cache[key] = [None, None]
        out[key] = _label_cache[key]
    return out


# ---------------------------------------------------------------- map cards

MAP_LONG_EDGE = 1350
# Shapes each platform allows, as width/height: Instagram caps portrait at 4:5,
# Xiaohongshu at 3:4.
PLATFORM_SHAPE = {'ig': (0.8, 1.91), 'xhs': (0.75, 4 / 3)}


def post_ratio(post, plan):
    """The one shape (width / height) of every slide in this post.

    A carousel shows every slide at the shape of the first, so the post follows
    its first photo (at its ✂ framing: a landscape clip framed at 4:5 opens a 4:5 post), clamped to what Instagram allows (4:5 to 1.91:1; the same
    folder goes to Xiaohongshu): a 9:16 frame becomes 4:5. Pull crops carousel
    photos to it (at their ✂ framing, see photo_shape) and renders the map cards
    at it, so the post folder is exactly what goes out."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import location_pin
    ar = 1.5
    for _, ref, _, _ in plan:
        cand = ref.get('ar')
        if not cand:
            photos, _ = trip_manifest_photos(ref['trip'])
            cand = (photos.get(ref['id']) or {}).get('ar')
        if cand:
            ar = float(cand)
            frame = location_pin.valid_frame(ref.get('crop'))
            if frame:
                ar *= (frame[2] - frame[0]) / (frame[3] - frame[1])
            break
    lo, hi = PLATFORM_SHAPE['ig']
    return min(hi, max(lo, ar))


def ratio_label(r):
    for name, v in (('1:1', 1), ('4:5', 4 / 5), ('3:4', 3 / 4), ('4:3', 4 / 3), ('3:2', 1.5), ('16:9', 16 / 9),
                    ('1.91:1', 1.91), ('2:3', 2 / 3), ('9:16', 9 / 16)):
        if abs(r - v) < 0.01:
            return name
    return f'{r:.2f}:1'


def post_card_size(post, plan):
    """The size every map card in this post is rendered at: the post's shape (post_ratio)."""
    r = post_ratio(post, plan)
    if r >= 1:
        return MAP_LONG_EDGE, round(MAP_LONG_EDGE / r)
    return round(MAP_LONG_EDGE * r), MAP_LONG_EDGE


def sync_map_dir(dest_dir, plan, size):
    """Render a location card for every photo carrying a map mark.

    Cards go in the post folder beside their photo (NN_<photo>_map.jpg), so the pair
    is obvious in Lightroom. Which card was rendered is remembered next to the
    blur state, so an unchanged one is neither re-rendered nor re-downloaded and
    a reorder on the site is just a rename. Returns (rendered, renamed, failed).
    """
    sys.path.insert(0, str(ROOT / 'tools'))
    import map_card

    maps_dir = dest_dir
    lift_old_cards(dest_dir)
    jobs = [(i, ref, src, ref.get('map')) for i, ref, src, _ in plan if ref.get('map')]
    ours = re.compile(r'^\d{2,3}_.+_map\.jpg$')
    if not jobs:
        if maps_dir.exists():
            for f in sorted(maps_dir.iterdir()):
                if f.is_file() and ours.match(f.name):
                    f.unlink()
        return 0, 0, 0

    maps_dir.mkdir(parents=True, exist_ok=True)
    state_path = dest_dir / '.pull_state.json'
    try:
        state = json.loads(state_path.read_text())
    except (OSError, ValueError):
        state = {}
    cards = state.setdefault('maps', {})

    rendered = renamed = failed = 0
    keep = set()
    for i, ref, src, style in jobs:
        target = maps_dir / f'{i:02d}_{src.stem}_map.jpg'
        keep.add(target.name)
        if style not in map_card.STYLES:
            print(f"   ⚠️  {src.name}: unknown map style {style!r}")
            failed += 1
            continue
        was = cards.get(src.name) or {}
        old = maps_dir / was['file'] if was.get('file') else None
        if was.get('style') == style and was.get('size') == list(size) and old and old.exists() \
                and was.get('v') == map_card.CARD_VERSION:
            if old != target:
                old.replace(target)
                cards[src.name] = {**was, 'file': target.name}
                renamed += 1
            continue
        print(f"   🗺  {target.name}: rendering {style} card...")
        card, why = map_card.card_for_photo(style, ref['trip'], ref['id'], size)
        if card is None:
            print(f"   ⚠️  no {style} card for {src.name}: {why}")
            failed += 1
            continue
        if old and old.exists() and old != target:
            old.unlink()
        card.save(target, quality=93)
        cards[src.name] = {'file': target.name, 'style': style, 'size': list(size), 'v': map_card.CARD_VERSION}
        rendered += 1
    for name in [n for n in cards if n not in {s.name for _, _, s, _ in jobs}]:
        del cards[name]
    state_path.write_text(json.dumps(state, indent=1))

    # Cards for photos that lost their mark, or left the post entirely.
    for f in sorted(maps_dir.iterdir()):
        if f.is_file() and ours.match(f.name) and f.name not in keep:
            f.unlink()
    return rendered, renamed, failed


PHONE_MANIFESTS = Path('/Volumes/RYAN/phone_browse/manifests')
_phone_cache = {}


def phone_sources(slug):
    """(name -> original src Path, Phone dir root) for one phone trip slug."""
    if slug in _phone_cache:
        return _phone_cache[slug]
    mpath = PHONE_MANIFESTS / f'{slug}.jsonl'
    names, phone_root = {}, None
    if mpath.exists():
        for line in mpath.read_text().splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            names[row['name']] = Path(row['src'])
            if phone_root is None:
                d = Path(row['src']).parent
                while d.name.lower() != 'phone' and d != d.parent:
                    d = d.parent
                phone_root = d
    _phone_cache[slug] = (names, phone_root)
    return _phone_cache[slug]


def pseudo_source(trip, pid):
    """Original for a curated pseudo trip (web/phone/trips/<trip>/) photo.

    Those trips are materialised from the personal backup share by
    curate_photos_of_person.py, so they are in no phone_browse manifest; their
    own manifest.json records a local copy of the original ('original') and
    the backup path it came from ('src').
    """
    mpath = ROOT / 'web' / 'phone' / 'trips' / trip / 'manifest.json'
    if not mpath.exists():
        return None
    for row in json.loads(mpath.read_text()).get('photos', []):
        if row.get('id') != pid:
            continue
        for key in ('original', 'src'):
            if row.get(key):
                p = Path(row[key])
                p = p if p.is_absolute() else mpath.parent / p
                if p.exists():
                    return p
    return None


def resolve_phone(ref):
    """Original NAS file for a {trip, id} phone photo or {trip, file} video."""
    slug = ref['trip'].removeprefix('phone-')
    names, phone_root = phone_sources(slug)
    if ref.get('id'):
        src = names.get(ref['id']) or pseudo_source(ref['trip'], ref['id'])
        return (src, None) if src and src.exists() else (None, 'not in phone manifest')
    if phone_root is None:
        return None, 'phone trip manifest missing'
    src = phone_root / ref['file']
    return (src, None) if src.exists() else (None, f'missing: {src}')


# ---- photos added to a draft from a device (functions/api/uploads) ----
# {trip: 'device', id}: the original lives in R2 under _uploads/<id>/original,
# reached through /api/uploads. Uploads never change, so one download is kept.
DEVICE_CACHE = ROOT / '.cache' / 'device_uploads'
DEVICE_PARTS = ('thumbnails', 'display', 'original')
_device_bases = []      # where pull looks, first hit wins (set by cmd_pull)


def upload_request(base, env, uid, part, method='GET', data=None, headers=None, timeout=120):
    """One /api/uploads call → (bytes, response headers). Raises HTTPError."""
    req = urllib.request.Request(
        f'{base}/api/uploads/{uid}/{part}', method=method, data=data,
        headers={'Cookie': cookie_header(env), 'User-Agent': 'post-cli/1.0', **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers


def resolve_device(ref):
    """Local copy of a device-added photo's original, downloading it once."""
    uid = ref.get('id') or ''
    if not re.fullmatch(r'd[0-9a-z]{8,40}', uid):
        return None, 'bad device upload id'
    folder = DEVICE_CACHE / uid
    have = [f for f in folder.iterdir() if not f.name.startswith('.')] if folder.is_dir() else []
    if have:
        return have[0], None
    env = load_env()
    bases = _device_bases or [remote_base(env), LOCAL_BASE]
    last = 'not found on the live site or localhost'
    for base in dict.fromkeys(bases):
        try:
            data, hdrs = upload_request(base, env, uid, 'original')
        except urllib.error.HTTPError as e:
            last = f'HTTP {e.code} from {base}'
            continue
        except (urllib.error.URLError, OSError) as e:
            last = f'{base} not reachable ({e})'
            continue
        name = Path(hdrs.get('X-Filename') or '').name or f'{uid}.jpg'
        folder.mkdir(parents=True, exist_ok=True)
        tmp = folder / f'.{name}.part'
        tmp.write_bytes(data)
        os.replace(tmp, folder / name)
        return folder / name, None
    return None, last


def resolve_wait(ref, hint=None):
    """Waitlist refs are carousel or phone photos; pick the right resolver."""
    if ref['trip'] == 'device':
        return resolve_device(ref)
    if ref['trip'].startswith('phone-'):
        return resolve_phone(ref)
    return resolve_source(ref['trip'], ref['id'], hint)


def previous_sources(dest_dir):
    """(trip, id) → source path recorded by the last pull into dest_dir."""
    try:
        m = json.loads((dest_dir / 'manifest.json').read_text())
    except (OSError, ValueError):
        return {}
    return {(r['trip'], r['id']): r['source']
            for r in (m.get('photos') or []) + (m.get('waitlist') or [])
            if r.get('source') and r.get('id')}


def phone_dest(phone_dir, i, ref, src):
    """Where a phone pick lands in <post>/Phone/. A blur-flagged photo becomes
    a face-pixelated JPEG under its own name, so toggling the mark swaps one
    file for the other and the folder alone shows which is which."""
    if ref.get('blur') and ref.get('id'):
        return phone_dir / f'{i:02d}_{src.stem}_blurred.jpg'
    return phone_dir / f'{i:02d}_{src.name}'


def sync_phone_dir(phone_dir, plan):
    """Mirror the plan into <post>/Phone/: copy new, drop unselected copies,
    write a blurred JPEG for each blur-flagged photo."""
    phone_dir.mkdir(parents=True, exist_ok=True)
    wanted = {n for _, _, _, dst in plan for n in (dst.name, flagged(dst).name)}
    removed = 0
    for f in sorted(phone_dir.iterdir()):
        if f.is_file() and re.match(r'\d+_', f.name) and f.name not in wanted:
            f.unlink()
            removed += 1
    state_path = phone_dir / '.pull_state.json'
    try:
        state = json.loads(state_path.read_text())
    except (OSError, ValueError):
        state = {}
    state.pop('manual_faces', None)   # retired hand-marking tool

    def fit(src, dst):
        """Bring a copy under UPLOAD_CAP; a shrunk one is remembered by its
        source's size, which its own size no longer matches."""
        done, note = fit_upload_cap(dst)
        if note:
            print(f'   🗜  Phone/{dst.name}: {note}')
        if done:
            state.setdefault('compressed', {})[dst.name] = src.stat().st_size

    copied = 0
    for _, ref, src, dst in plan:
        blur = dst.name.endswith('_blurred.jpg')
        if blur:
            state.setdefault('blurred', {})[dst.name.split('_', 1)[1]] = True
            if dst.exists() or flagged(dst).exists():
                if _too_big(dst):
                    fit(src, dst)   # blurred before UPLOAD_CAP existed
                continue   # a flagged one is kept for blurring by hand
        elif dst.exists() and state.get('compressed', {}).get(dst.name) == src.stat().st_size:
            continue
        elif dst.exists() and dst.stat().st_size == src.stat().st_size:
            if _too_big(dst):
                fit(src, dst)   # copied before UPLOAD_CAP existed
            continue
        try:
            mb = f' ({src.stat().st_size / 1e6:.1f} MB)'
        except OSError:
            mb = ''
        if blur:
            print(f'   ⇣ Phone/{dst.name}: copying + blurring faces{mb}...')
            n = blur_faces_file(src, dst)
            fit(src, dst)
            if n <= 0:
                dst.rename(flagged(dst))
                print(f'      ⚠️  {blur_note(n)}')
        else:
            print(f'   ⇣ Phone/{dst.name}: copying{mb}...')
            shutil.copy2(src, dst)
            fit(src, dst)
        copied += 1
    if state:
        state_path.write_text(json.dumps(state, indent=1))
    return copied, removed


def pull_stopped(found, posts_root):
    """End a pull that was asked to stop (Cancel on the Posts page, or Ctrl-C): say what is left to do."""
    if found:
        print_reedits(found, posts_root, 'found, nothing written to Edits yet')
        print('   ./post.py backfill offers them again.')
    print('⏹  Stopped. Everything finished so far is kept; pull again to do the rest.', flush=True)
    sys.exit(130)


def cmd_pull(args):
    listen_for_stop()
    # The dest (and the source files) live on the network drive: fail fast
    # with a clear message if it isn't mounted.
    dest_root = Path(args.dest)
    if str(dest_root).startswith('/Volumes/'):
        mount = Path(*dest_root.parts[:3])
        if not mount.exists():
            sys.exit(f"⚠️  {mount} is not mounted. Connect the RYAN drive first — "
                     "the post folders and their source files both live on it.")

    env = load_env()
    posts_password = env.get('CF_POSTS_PASSWORD')
    if not posts_password:
        sys.exit('❌ CF_POSTS_PASSWORD not set (environment or .env.deploy).')
    url = args.url
    if not url and args.local:
        url = posts_url(LOCAL_BASE)
    if not url:
        url = posts_url(remote_base(env))

    # `pull` means "whatever the live site says": if the dev server is running
    # with edits that never made it up, pulling the remote would quietly use
    # stale drafts. Say so rather than copying the wrong photos.
    if not args.local and server_up(LOCAL_BASE, env):
        try:
            if any(not same_posts(read_doc(LOCAL_BASE, env, w).get('posts', []),
                                  read_doc(remote_base(env), env, w).get('posts', []))
                   for w in SETS):
                print('⚠️  The local dev server has drafts that differ from the live '
                      'site. Run  ./post.py push  first, or pull with --local.\n')
        except (urllib.error.URLError, urllib.error.HTTPError):
            pass

    if getattr(args, 'location', None) and args.num is None and not args.post:
        sys.exit('❌ --location needs the post: ./post.py pull <#> --location <photo> "Name"')

    print(f'⇣ Fetching drafts from {url} ...')
    # Device-added photos come from the side being pulled first, then the other.
    _device_bases[:] = [url.split('/api/posts')[0], remote_base(env), LOCAL_BASE]
    doc = fetch_posts(url, env)
    posts = doc.get('posts', [])
    if args.num is not None:
        posts = [p for p in posts if p.get('num') == args.num]
        if not posts:
            avail = ', '.join(f"#{p['num']}" if p.get('num') else f'"{p["name"]}" (no number)'
                              for p in doc.get('posts', []))
            sys.exit(f'❌ No post numbered #{args.num}. Available: {avail or "none"}\n'
                     '   (Numbers are assigned when the /posts page is opened.)')
    if args.post:
        posts = [p for p in posts if p['name'] == args.post]
        if not posts:
            sys.exit(f'❌ No post named "{args.post}". '
                     f'Available: {", ".join(p["name"] for p in doc.get("posts", []))or "none"}')
    if getattr(args, 'id', None):            # ./post.py ig: exactly one draft, by its id
        posts = [p for p in posts if p.get('id') == args.id]
        if not posts:
            sys.exit(f'❌ The draft {args.id} is no longer on {url}.')
    if not posts:
        print('No post drafts yet.')
        return

    print(f"📥 {len(posts)} post draft(s) (state v{doc.get('version')})\n")
    # Every draft's folder follows its name, platform and posted mark, even on
    # a pull of one post: renames only, the photos sync below as usual.
    for post in doc.get('posts', []):
        post_dir(Path(args.dest), post, doc.get('posts', []),
                 move=not (args.list or args.dry_run))
    unresolved = 0
    found = []   # re-edits to confirm for write-back to Edits
    for post in posts:
        if stop_asked():
            pull_stopped(found, Path(args.dest))
        dest_dir = post_dir(Path(args.dest), post, doc.get('posts', []), move=False, quiet=True)
        name = dest_dir.name
        tag = f"#{post['num']} " if post.get('num') else ''
        acct = f" @{post['account']}" if post.get('account') else ''
        n_wait = len(post.get('waitlist') or [])
        wait_txt = f", {n_wait} waitlisted" if n_wait else ''
        if n_wait and args.skip_waitlist:
            wait_txt += ' (skipped)'
        print(f"── {tag}{post['name']}{acct} ({len(post['photos'])} photos{wait_txt}) → {dest_dir}")
        prev = previous_sources(dest_dir)
        plan, vplan = [], []
        for i, ref in enumerate(post['photos'], 1):
            if is_video_ref(ref):
                clip, why = footage_clip(ref)
                if clip is None:
                    print(f"   ⚠️  {i:02d} video {ref['id'][6:]}: {why}")
                    unresolved += 1
                    continue
                vplan.append((i, ref, clip, video_dest(dest_dir, i, clip)))
                continue
            # A phone photo moved into the carousel resolves to its phone original.
            src, why = resolve_wait(ref, prev.get((ref['trip'], ref['id'])))
            if src is None:
                print(f"   ⚠️  {i:02d} {ref['trip']}/{ref['id']}: {why}")
                unresolved += 1
                continue
            plan.append((i, ref, src, dest_dir / f'{i:02d}_{src.name}'))

        caption = (post.get('caption') or '').strip()
        song = (post.get('song') or '').strip()
        account = (post.get('account') or '').strip()
        cap_what = ' + '.join(w for w, v in (('account', account), ('song', song),
                                             ('caption', caption)) if v)

        # the carousel in order, videos included: its first item sets the post's shape
        carousel = sorted(plan + vplan, key=lambda t: t[0])
        # a set's draft (group) is copied as it is: no crop, label, strip or upload cap
        full = bool(post.get('group'))
        shape = post_ratio(post, carousel) if carousel and not full else None
        if args.list or args.dry_run:
            size = post_card_size(post, carousel)
            if shape:
                print(f"   ✂️  photos cut to {ratio_label(shape)} (the post's shape, from its first photo): at "
                      "your ✂ framing, else centred; unframed portrait photos are kept whole")
            if cap_what:
                print(f"   📝 {cap_what}  →  {dest_dir / 'caption.txt'}")
            sigs, notes = ({}, []) if full else location_sigs(dest_dir, plan)
            strips, strip_notes = ({}, []) if full else strip_sigs(post, plan, shape)
            for n in notes + strip_notes:
                print(f"   {n}")
            if strips:
                print(f"   ▮ Preserve aspect ratio: {len(strips)} portrait photo(s) posted whole, with the side strip")
            for i, ref, src, dst in plan:
                big = '  (over 32 MB, shrunk to fit)' if not full and _too_big(src) else ''
                own, frame = photo_shape(ref, src, shape)
                cut = shape_change(src, own, frame)
                print(f"   {i:02d} {src}  →  {dst}{big}" + (f"  (cropped {cut[0]} → {cut[1]}" +
                      (", your framing)" if frame else ")") if cut else '') +
                      ("  (whole, with the side strip)" if src.name in strips else
                       "  (portrait, kept whole: frame it with ✂ on the Posts page)" if not own and shape else ''))
                if src.name in strips:
                    _, head, sub, side = strips[src.name].split('|')[:4]
                    print(f"      ▮ strip on the {side}: " + (head + (f" / {sub}" if sub else '') if head or sub
                                                              else 'no text'))
                elif src.name in sigs:
                    style, head, sub = sigs[src.name].split('|')[:3]
                    print(f"      📍 {head}" + (f" / {sub}" if sub else '') + f"  ({style})")
                if ref.get('map'):
                    print(f"      🗺  {ref['map']} card {size[0]}x{size[1]}  →  "
                          f"{dest_dir / f'{i:02d}_{src.stem}_map.jpg'}")
            for i, ref, clip, dst in vplan:
                print(f"   {i:02d} 🎬 {clip['path']} ({video_part_text(ref)})  →  {dst}  (cut to "
                      + (f"{ratio_label(shape)}, " if shape else '') + ('your framing)' if ref.get('crop') else 'centred)'))
            sys.path.insert(0, str(ROOT / 'tools'))
            import map_card
            for i, trip, refs in route_jobs(plan):
                has = bool(map_card.route_segments(trip))
                print(f"   🛣  {trip} route card ({len(refs)} marked)  →  "
                      + (f"{dest_dir / f'{i:02d}_route_{trip}.jpg'}" if has
                         else 'skipped: no GPX route on record for this trip'))
            for i, ref in enumerate([] if args.skip_waitlist else post.get('waitlist') or [], 1):
                if is_video_ref(ref):
                    print(f"   Waitlist {i:02d} a video (not pulled from the waitlist)")
                    continue
                src, why = resolve_wait(ref, prev.get((ref['trip'], ref.get('id'))))
                print(f"   Waitlist {i:02d} {src or why}  →  {dest_dir / 'Waitlist'}")
            for i, ref in enumerate(post.get('phone') or [], 1):
                src, why = resolve_phone(ref)
                print(f"   Phone {i:02d} {src or why}  →  "
                      f"{phone_dest(dest_dir / 'Phone', i, ref, src) if src else dest_dir / 'Phone'}")
            print()
            continue

        dest_dir.mkdir(parents=True, exist_ok=True)
        try:
            old_manifest = json.loads((dest_dir / 'manifest.json').read_text())
        except (OSError, ValueError):
            old_manifest = {}
        sigs, notes = ({}, []) if full else location_sigs(dest_dir, plan, getattr(args, 'location', None) or [])
        strips, strip_notes = ({}, []) if full else strip_sigs(post, plan, shape)
        sigs = {k: v for k, v in sigs.items() if k not in strips}   # the strip carries the place instead
        for n in notes + strip_notes:
            print(f"   {n}")
        # videos first: their files are then left alone by the photo sync (video_files)
        made = {}
        if vplan or (dest_dir / VIDEO_STATE).exists():
            vr, vn, vx, vf, made = sync_post_videos(dest_dir, vplan, shape)
            if vplan or vx:
                vparts = [f'{vr} cut'] + ([f'{vn} reordered'] if vn else []) + ([f'{vx} removed'] if vx else []) \
                    + ([f'{vf} failed'] if vf else []) + [f'{len(made) - vr - vn} already up to date']
                print(f"   ✓ videos: {', '.join(vparts)}")
            unresolved += vf
        if stop_asked():
            pull_stopped(found, Path(args.dest))
        copied, renamed, adopted = sync_post_dir(dest_dir, plan,
                                                 reblur=getattr(args, 'reblur', False),
                                                 found=found, locs=sigs, shape=shape, strips=strips, full=full)
        if stop_asked():
            pull_stopped(found, Path(args.dest))
        if sigs:
            # every label on this post, with the fix for a wrong one
            num = post.get('num')
            print(f"   📍 {len(sigs)} labelled:")
            for i, ref, src, dst in plan:
                if src.name in sigs:
                    style, head, sub = sigs[src.name].split('|')[:3]
                    print(f"      {i:02d} {head}" + (f" / {sub}" if sub else ''))
            print(f"      wrong? ./post.py pull {num if num else '<#>'} --location <photo number> \"Name\"")
        if strips:
            # every strip on this post; the text is changed on the Posts page
            print(f"   ▮ {len(strips)} whole with the side strip (Preserve aspect ratio):")
            for i, ref, src, dst in plan:
                if src.name in strips:
                    _, head, sub, side = strips[src.name].split('|')[:4]
                    print(f"      {i:02d} {side:<5} " + (head + (f" / {sub}" if sub else '') if head or sub
                                                         else 'no text'))
            print("      other words? Type them under \"Side strip text\" on the draft's card, then pull again")
        rows = [{'order': i, 'trip': ref['trip'], 'id': ref['id'],
                 'source': str(src), 'copied_to': str(on_disk(dst))}
                for i, ref, src, dst in plan]
        rows += [{'order': i, 'trip': ref['trip'], 'id': ref['id'], 'video': True,
                  'source': clip['path'], 'copied_to': str(made[video_key(ref)]),
                  **({'t0': ref['t0'], 't1': ref['t1']} if ref.get('t0') is not None else {}),
                  **({'parts': ref['parts']} if ref.get('parts') else {}),
                  **({'speed': ref['speed']} if ref.get('speed') else {})}
                 for i, ref, clip, dst in vplan if video_key(ref) in made]
        manifest = {
            'name': post['name'],
            'version': doc.get('version'),
            'photos': sorted(rows, key=lambda r: r['order']),
        }
        (dest_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
        parts = [f'{copied} copied']
        if adopted:
            parts.append(f'{adopted} local re-exports adopted')
        if renamed:
            parts.append(f'{renamed} reordered')
        parts.append(f'{len(plan) - copied - adopted - renamed} already up to date')
        print(f"   ✓ {', '.join(parts)}")

        # Account, caption and song noted on the site -> one caption.txt in
        # the post folder. Rewritten only when the content actually changed.
        if cap_what:
            lines = []
            if account:
                lines.append(f'Account: @{account}')
            if song:
                lines.append(f'Song: {song}')
            if caption:
                if lines:
                    lines.append('')
                lines.append(caption)
            txt = '\n'.join(lines) + '\n'
            cap_path = dest_dir / 'caption.txt'
            if not cap_path.exists() or cap_path.read_text() != txt:
                cap_path.write_text(txt)
                print(f"   ✓ caption.txt ({cap_what})")

        # Location cards for the photos marked with the map button -> beside them in the post folder
        marked = [ref for _, ref, _, _ in plan if ref.get('map')]
        try:
            size = post_card_size(post, carousel)
            mrendered, mrenamed, mfailed = sync_map_dir(dest_dir, plan, size)
            if marked:
                mparts = [f'{mrendered} rendered']
                if mrenamed:
                    mparts.append(f'{mrenamed} reordered')
                if mfailed:
                    mparts.append(f'{mfailed} failed')
                mparts.append(f'{len(marked) - mrendered - mrenamed - mfailed} already up to date')
                print(f"   ✓ map cards ({size[0]}x{size[1]}): {', '.join(mparts)}")
                manifest['maps'] = [
                    {'order': i, 'style': ref['map'],
                     'file': str(dest_dir / f'{i:02d}_{src.stem}_map.jpg')}
                    for i, ref, src, _ in plan if ref.get('map')]
                (dest_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
        except Exception as e:
            if marked:
                print(f"   ⚠️  map cards not rendered: {e}")

        # Trip route cards: one per trip with a photo marked 🛣 -> NN_route_<trip>.jpg in the post folder
        try:
            size = post_card_size(post, carousel)
            rrendered, rskipped = sync_route_cards(dest_dir, plan, size)
            if rrendered:
                print(f"   ✓ route cards ({size[0]}x{size[1]}): {rrendered} rendered")
        except Exception as e:
            if route_jobs(plan):
                print(f"   ⚠️  route cards not rendered: {e}")

        # Demoted photos -> <post>/Waitlist/. Still attached to the post but
        # out of the carousel, so they are pulled (blur marks honoured, same
        # re-edit/adoption rules) into their own subfolder rather than dropped.
        # Without wl, Waitlist/ stays exactly as the last pull left it, keeping
        # its manifest rows so sync_post_edits and the next pull still see it.
        if stop_asked():
            pull_stopped(found, Path(args.dest))
        wait_refs = post.get('waitlist') or []
        if args.skip_waitlist:
            if old_manifest.get('waitlist'):
                manifest['waitlist'] = old_manifest['waitlist']
                (dest_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
            wait_refs = []
        if wait_refs:
            wait_dir = dest_dir / 'Waitlist'
            wait_plan = []
            for i, ref in enumerate(wait_refs, 1):
                if is_video_ref(ref):
                    print(f"   · Waitlist {i:02d}: a video, pulled once it is back in the carousel")
                    continue
                src, why = resolve_wait(ref, prev.get((ref['trip'], ref.get('id'))))
                if src is None:
                    print(f"   ⚠️  Waitlist {i:02d} {ref['trip']}/{ref['id']}: {why}")
                    unresolved += 1
                    continue
                wait_plan.append((i, ref, src, wait_dir / f'{i:02d}_{src.name}'))
            if wait_plan:
                wait_dir.mkdir(parents=True, exist_ok=True)
                wcopied, wrenamed, wadopted = sync_post_dir(
                    wait_dir, wait_plan, reblur=getattr(args, 'reblur', False),
                    found=found, full=full)
                manifest['waitlist'] = [
                    {'order': i, 'trip': ref['trip'], 'id': ref['id'],
                     'source': str(src), 'copied_to': str(on_disk(dst))}
                    for i, ref, src, dst in wait_plan]
                (dest_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
                wparts = [f'{wcopied} copied']
                if wadopted:
                    wparts.append(f'{wadopted} local re-exports adopted')
                if wrenamed:
                    wparts.append(f'{wrenamed} reordered')
                wparts.append(f'{len(wait_plan) - wcopied - wadopted - wrenamed} already up to date')
                print(f"   ✓ Waitlist/ ({len(wait_plan)} photos): {', '.join(wparts)}")

        # Behind-the-scenes phone selections -> <post>/Phone/ (originals,
        # photos and videos alike, resolved via the phone_browse manifests).
        if stop_asked():
            pull_stopped(found, Path(args.dest))
        phone_refs = post.get('phone') or []
        if phone_refs:
            phone_plan = []
            for i, ref in enumerate(phone_refs, 1):
                src, why = resolve_phone(ref)
                label = ref.get('id') or ref.get('file')
                if src is None:
                    print(f"   ⚠️  Phone {i:02d} {ref['trip']}/{label}: {why}")
                    unresolved += 1
                    continue
                phone_plan.append((i, ref, src, phone_dest(dest_dir / 'Phone', i, ref, src)))
            pcopied, premoved = sync_phone_dir(dest_dir / 'Phone', phone_plan)
            manifest['phone'] = [
                {'order': i, 'trip': ref['trip'],
                 'id': ref.get('id'), 'file': ref.get('file'),
                 'source': str(src), 'copied_to': str(on_disk(dst))}
                for i, ref, src, dst in phone_plan]
            (dest_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
            pparts = [f'{pcopied} copied']
            if premoved:
                pparts.append(f'{premoved} removed')
            pparts.append(f'{len(phone_plan) - pcopied} already up to date')
            print(f"   ✓ Phone/ ({len(phone_plan)} items): {', '.join(pparts)}")

        # Lightroom smart collection matching these photos (filename + capture
        # date), so the post is one import away in the LR Collections panel.
        try:
            if not plan:
                raise RuntimeError('no photos in this post (videos are not in Lightroom)')
            sys.path.insert(0, str(ROOT / 'tools'))
            from lr_smart_collection import write_lrsmcol
            lr_out = dest_dir / f'{name}.lrsmcol'
            notes = []
            n_rules, undated = write_lrsmcol([dst for _, _, _, dst in plan], name,
                                             lr_out, cached_capture_dates(plan), notes)
            print(f"   ✓ Lightroom smart collection → {lr_out}")
            for f, why in notes:
                print(f"     ⚠️  {f.name}: {why}")
            for f in undated:
                print(f"     ⚠️  {f.name}: no capture date anywhere, matched by filename "
                      "only (may pull in other photos with the same number)")
            print()
        except Exception as e:
            print(f"   ⚠️  Lightroom smart collection not written: {e}\n")

    if not (args.list or args.dry_run):
        confirm_reedits(found, Path(args.dest))
    if unresolved:
        sys.exit(f'⚠️  {unresolved} photo(s) could not be resolved (see above).')


def _sample_differs(a, b, chunk=1 << 18):
    """Cheap content check for two files on the network drive: size, then the
    first and last 256 KB. A re-export never matches the copy byte for byte."""
    if a.stat().st_size != b.stat().st_size:
        return True
    with _read(a) as fa, _read(b) as fb:
        if fa.read(chunk) != fb.read(chunk):
            return True
        fa.seek(-min(chunk, a.stat().st_size), 2)
        fb.seek(-min(chunk, b.stat().st_size), 2)
        return fa.read() != fb.read()


def _visual_diff(a, b):
    """Mean per-pixel difference at 1/8 scale (inf if the frames differ in
    shape). A face blur moves this well under 1; a re-grade or crop does not."""
    import cv2
    import numpy as np
    ia, ib = (cv2.imdecode(np.fromfile(str(p), dtype=np.uint8), cv2.IMREAD_REDUCED_COLOR_8)
              for p in (a, b))
    if ia is None or ib is None or ia.shape != ib.shape:
        return float('inf')
    return float(np.mean(np.abs(ia.astype(np.int16) - ib.astype(np.int16))))


BLURRED_REEDIT_DIFF = 4.0


def cmd_backfill(args):
    """Catch-up for re-edits a pull did not write back: pulls made before
    write-back existed, or ones answered "not now".

    Every photo in every pulled post folder (its manifest.json says where it
    came from) is compared with its source in Edits. A post copy that differs
    and is newer than the source is a re-edit, offered for write-back with the
    same prompt as a pull. Blur-flagged copies have pixelated faces, so only
    a clean copy a pull set aside (.reedits_staged/) can go back; the others
    that look re-edited are listed for a clean export from Lightroom into the
    post folder, which the next pull adopts and offers unblurred."""
    root = Path(args.dest)
    if not root.exists():
        sys.exit(f'⚠️  {root} is not available. Is the RYAN drive mounted?')
    cands, blurred_reedits, stamped, found = {}, [], 0, []
    for man in sorted([*root.glob('*/manifest.json'), *root.glob(f'{POSTED_SUBDIR}/*/manifest.json')]):
        folder = man.parent
        try:
            m = json.loads(man.read_text())
        except ValueError:
            continue
        print(f'── {folder.name}')
        for d, rows in ((folder, m.get('photos')), (folder / 'Waitlist', m.get('waitlist'))):
            state_path = d / '.pull_state.json'
            try:
                state = json.loads(state_path.read_text())
            except (OSError, ValueError):
                state = {}
            hashes = state.setdefault('hashes', {})
            dirty = False
            for r in rows or []:
                if r['trip'].startswith('phone-') or r['trip'] == 'device' or not r.get('source') or r.get('video'):
                    continue
                src = Path(r['source'])
                # by name inside THIS folder: a copied post folder keeps the
                # original's absolute copied_to paths
                dst = d / Path(r['copied_to']).name
                if not (src.exists() and dst.exists()):
                    continue
                if state.get('blurred', {}).get(src.name):
                    if src.name not in hashes and not args.dry_run:
                        # pulled before fingerprints: without one, a re-export
                        # over this file would go unnoticed by the next pull
                        hashes[src.name] = _file_md5(dst)
                        dirty = stamped = stamped + 1
                    staged = d / STAGED / f'reedit_{src.name}'
                    if staged.exists():
                        if _reedit_ok(r, src, staged):
                            found.append({'ref': r, 'src': src, 'new': staged,
                                          'post_file': dst, 'dest_dir': d})
                        continue
                    diff = _visual_diff(src, dst)
                    if diff > BLURRED_REEDIT_DIFF:
                        blurred_reedits.append((dst, diff))
                    continue
                staged = d / STAGED / f'reedit_{src.name}'
                if staged.exists():
                    # a re-edit set aside clean before its post copy was shrunk
                    if _sample_differs(src, staged):
                        cands.setdefault(src, []).append((staged.stat().st_mtime, staged, r, d))
                    continue
                fit_md5 = state.get('compressed', {}).get(src.name)
                if fit_md5 and fit_md5 == _file_md5(dst):
                    continue   # shrunk to UPLOAD_CAP by a pull: not a re-edit
                if is_strip(state.get('located', {}).get(src.name)):
                    continue   # the photo on its canvas with the side strip: never goes back over the original
                if _sample_differs(src, dst):
                    cands.setdefault(src, []).append((dst.stat().st_mtime, dst, r, d))
            if dirty:
                state_path.write_text(json.dumps(state, indent=1))

    print()
    for src, versions in sorted(cands.items()):
        versions.sort(key=lambda c: c[0])
        mtime, dst, ref, d = versions[-1]
        if mtime <= src.stat().st_mtime:
            print(f'   · {src.name}: the Edits copy is newer than {dst.parent.name}/{dst.name}, '
                  'left alone')
            continue
        if len(versions) > 1 and len({_file_md5(c[1]) for c in versions}) > 1:
            print(f'   {src.name}: {len(versions)} different versions in post folders, '
                  f'offering the newest ({dst.parent.name}/{dst.name})')
        if _reedit_ok(ref, src, dst):
            found.append({'ref': ref, 'src': src, 'new': dst, 'post_file': dst, 'dest_dir': d})

    found.sort(key=lambda r: str(r['post_file']))
    if blurred_reedits:
        print(f'\n🙂🚫 {len(blurred_reedits)} blur-flagged photo(s) look re-edited, but the '
              'post copy has pixelated faces, so it cannot go back to Edits.\n'
              '   Export each from Lightroom into its post folder (any name Lightroom gives\n'
              '   it), then run ./post.py pull: it adopts the export and offers the clean\n'
              '   version for Edits while re-blurring the post copy.')
        for dst, diff in blurred_reedits:
            print(f'     {dst}  (diff {"crop" if diff == float("inf") else f"{diff:.1f}"})')
    if stamped:
        print(f'\n   (fingerprinted {stamped} older blurred copies so pulls notice re-exports)')
    if args.dry_run:
        if found:
            print_reedits(found, root, 'would be offered for write-back')
        else:
            print('\nNo re-edits to write back.')
        return
    if not found:
        print('\nNo re-edits to write back.')
    confirm_reedits(found, root)


def _rel(path, root, label=''):
    """path shown under root's name when it lives there, else in full."""
    try:
        return label + str(Path(path).relative_to(root))
    except ValueError:
        return str(path)


def print_reedits(found, posts_root, what):
    print(f'\n🔁 {len(found)} re-edit(s) {what}:')
    for k, r in enumerate(found, 1):
        print(f"  {k:>2}  {_rel(r['post_file'], posts_root)}  →  "
              f"{_rel(r['src'].parent, EDITS_ROOT, 'Edits/')}/")


def preview_pairs(found):
    """Open re-edits in Preview, each followed by the Edits version it would
    replace. A blur-flagged one shows as its clean reedit_ copy, which is
    what Edits gets. Opens the existing files only, nothing is copied."""
    files = [str(f) for r in found for f in (r['new'], r['src'])]
    subprocess.run(['open', '-a', 'Preview', *files])


def confirm_reedits(found, posts_root):
    """List the re-edits found, then ask before anything goes into Edits.
    y = write back and update the live site, e = write back only (the site
    follows with the next full deploy), n = leave everything as it is
    (./post.py backfill offers them again). All of them open in Preview
    first, each next to the Edits version it replaces; a number reopens one."""
    if not found:
        offer_site_update()
        return
    print_reedits(found, posts_root, 'found, nothing written to Edits yet')
    if not sys.stdin.isatty():
        print('   No terminal to confirm in, so nothing was written. '
              'Run ./post.py backfill to review them.')
        return
    preview_pairs(found)
    print('   Preview has each re-edit followed by the Edits version it replaces '
          '(type a number to reopen one pair).')
    while True:
        try:
            ans = input('   Write them back to Edits?  y = and update the live site now, '
                        'e = Edits only, n = not now [y/e/N] ').strip().lower()
        except EOFError:
            ans = 'n'
        if ans.isdigit() and 1 <= int(ans) <= len(found):
            preview_pairs([found[int(ans) - 1]])
            continue
        if ans in ('y', 'yes', 'e'):
            break
        if ans in ('', 'n', 'no'):
            print('   Nothing written. ./post.py backfill offers them again when you are ready.')
            return
        print(f'   Type y, e, n or a number from 1 to {len(found)}.')
    failed = 0
    for r in found:
        try:
            write_back(r)
        except OSError as e:
            failed += 1
            print(f"   ⚠️  {r['src'].name}: not written ({e}); "
                  './post.py backfill offers it again')
    if failed == len(found):
        return
    if ans == 'e':
        print('   The live site picks them up with the next full deploy (python3 deploy.py).')
        return
    run_deploy()


def run_deploy():
    """deploy.py reprocesses the trips with pending re-edits first (reedits.py).
    Only the trips with pending re-edits get their images synced to R2, and
    the config backup and Expedition Tours rebuild are skipped: a re-edit
    changes neither. The privacy, security and manifest steps always run."""
    py = ROOT / 'venv' / 'bin' / 'python'
    cmd = [str(py if py.exists() else sys.executable), 'deploy.py']
    slugs = list(reedits.load_pending())
    if slugs:
        cmd += [a for slug in slugs for a in ('--trip', slug)]
        cmd += ['--skip-config-backup', '--skip-expeditions']
    rc = subprocess.run(cmd, cwd=str(ROOT), env=load_env()).returncode
    if rc:
        print(f'⚠️  deploy.py exited with {rc}; the re-edits stay pending.')


def offer_site_update():
    """Re-edits written to Edits earlier ("Edits only") but not live yet."""
    pending = reedits.load_pending()
    if not pending:
        return
    n = sum(len(e.get('sources', [])) for e in pending.values())
    names = ', '.join(e.get('name') or slug for slug, e in pending.items())
    print(f'🔁 {n} re-edit(s) already in Edits are not live yet ({names}).')
    try:
        answer = input('   Update the live site now? [y/N] ') if sys.stdin.isatty() else ''
    except EOFError:
        answer = ''
    if answer.strip().lower() in ('y', 'yes'):
        run_deploy()
    else:
        print('   Left for later: the next full deploy (python3 deploy.py) reprocesses '
              'and uploads them.')


# ---------------------------------------------------------------- serve

def server_up(base, env):
    try:
        api_call(posts_url(base), env, timeout=3)
        return True
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, ValueError):
        # ValueError: an answer that isn't JSON (a login or error page). The mirror
        # used to crash on that at startup and the whole session ran unsynced.
        return False


def wait_for_server(base, env, seconds=90):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if server_up(base, env):
            return True
        time.sleep(1)
    return False


def local_ip():
    for iface in ('en0', 'en1'):
        try:
            out = subprocess.run(['ipconfig', 'getifaddr', iface],
                                 capture_output=True, text=True).stdout.strip()
            if out:
                return out
        except OSError:
            pass
    return None


def start_dev_server(env, port):
    """Start the dev server through ./serve.sh — the one place that knows how.

    It also seeds the local R2 with the People document, which a bare `wrangler
    pages dev` does not, so starting the server two different ways no longer
    gives you two different sites. POSTS_MIRROR=0 because `serve` runs its own
    mirror around this call.
    """
    child = dict(os.environ, POSTS_MIRROR='0', PORT=str(port))
    # Own process group: Ctrl-C reaches this script first, so the final sync
    # runs while the dev server (and its API) is still alive.
    return subprocess.Popen([str(ROOT / 'serve.sh')], cwd=str(ROOT), env=child,
                            start_new_session=True,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def start_curate_server(port):
    py = ROOT / 'venv' / 'bin' / 'python'
    script = ROOT / 'tools' / 'curate_server.py'
    if not py.exists() or not script.exists():
        return None
    return subprocess.Popen([str(py), str(script), str(port)], cwd=str(ROOT),
                            start_new_session=True,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class RemoteMirror:
    """Keeps the local dev server and the live site in step, both ways.

    Every few seconds it compares the two sides with the last state they
    agreed on (SYNC_BASE, kept on disk) and merges (merge3): an edit made on
    the phone comes down, an edit made here goes up, edits to different posts
    on both sides combine. Only the same post changed on both sides is a
    conflict: the live version is kept and the laptop's is saved to
    SYNC_BACKUPS, so nothing is lost. The live site is read at most every
    REMOTE_EVERY seconds unless something changed here (each read is a
    Functions request on the free plan).

    Before the first sync on this laptop there is no agreed state: the local
    document is backed up and merge_down applies (live wins, laptop-only
    drafts kept).

    How often it looks: every few seconds while somebody works here (the page
    asked for something, or a change went either way), once a minute otherwise.
    Wrangler keeps a little memory for every request it ever answered: three
    requests every 5 s, day and night, had it at 2.9 GB after three and a half
    days (1 Jan 2027).
    """

    REMOTE_EVERY = 30
    ACTIVE_FOR = 300        # s after the last sign of use in which it looks every few seconds
    IDLE_EVERY = 60         # s between looks when nobody works here

    def __init__(self, env, remote, local=None):
        self.env = env
        self.remote = remote
        self.local = local or LOCAL_BASE
        self.lock = threading.Lock()
        try:
            self.base = json.loads(SYNC_BASE.read_text())
        except (OSError, ValueError):
            self.base = {}
        self.last_remote = 0.0
        self.last_used = time.monotonic()
        self.woken = threading.Event()
        self.status = {'state': 'starting', 'message': 'Starting', 'last_sync': None,
                       'conflicts': 0, 'versions': {}}

    def used(self):
        """Somebody works here: look often from now on."""
        self.last_used = time.monotonic()
        self.woken.set()

    def every(self, interval):
        """Seconds from one look to the next."""
        if time.monotonic() - self.last_used < self.ACTIVE_FOR:
            return interval
        return max(interval, self.IDLE_EVERY if self.status.get('state') == 'in_sync' else self.REMOTE_EVERY)

    def pause(self, interval):
        """Wait for the next look. Ends early when somebody starts to work here meanwhile."""
        start = time.monotonic()
        while (left := start + self.every(interval) - time.monotonic()) > 0:
            self.woken.clear()
            self.woken.wait(left)

    def _save_base(self):
        SYNC_BASE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SYNC_BASE.with_name(SYNC_BASE.name + f'.{os.getpid()}.tmp')
        tmp.write_text(json.dumps(self.base, ensure_ascii=False))
        os.replace(tmp, SYNC_BASE)

    def _backup(self, label, data):
        SYNC_BACKUPS.mkdir(parents=True, exist_ok=True)
        f = SYNC_BACKUPS / f"{time.strftime('%Y%m%d-%H%M%S')}_{label}.json"
        f.write_text(json.dumps(data, ensure_ascii=False, indent=1))
        return f

    def _sync_set(self, which):
        """One set, both ways. Returns 'same', 'down', 'up', 'both' or 'merged'."""
        L = read_doc(self.local, self.env, which)
        R = read_doc(self.remote, self.env, which)
        lp, rp = L.get('posts', []), R.get('posts', [])
        ls, rs = L.get('settings') or {}, R.get('settings') or {}
        lr = {f: L.get(f) for f in REEL_FIELDS}       # the Reels tab's queue and reject list
        rr = {f: R.get(f) for f in REEL_FIELDS}
        self.status['versions'][which] = {'local': L.get('version', 0), 'live': R.get('version', 0)}

        def agreed_doc(posts, settings, reel):
            return {'posts': posts, 'settings': settings, **{f: v for f, v in reel.items() if v is not None}}
        if same_posts(lp, rp) and same_posts(ls, rs) and same_posts(lr, rr):
            agreed = agreed_doc(rp, rs, rr)
            if self.base.get(which) != agreed:
                self.base[which] = agreed
                self._save_base()
            return 'same'
        base = self.base.get(which)
        conflicts = []
        if base is None:
            self._backup(f'{which}_local_before_first_sync', L)
            posts, _kept = merge_down(rp, lp)
            settings = rs or ls
        else:
            posts, conflicts = merge3(base.get('posts', []), lp, rp)
            bs = base.get('settings') or {}
            settings = rs if (same_posts(ls, rs) or same_posts(ls, bs)) else ls if same_posts(rs, bs) else rs
        reel = {f: MERGE_FIELD[f]((base or {}).get(f), lr[f], rr[f]) if base is not None else (rr[f] or lr[f])
                for f in REEL_FIELDS}
        if conflicts:
            f = self._backup(f'{which}_conflicts', [{'laptop': l, 'live': r} for l, r in conflicts])
            self.status['conflicts'] += len(conflicts)
            names = ', '.join(r.get('name', '?') for _l, r in conflicts[:3])
            print(f"\n⚠️  {which}: {len(conflicts)} post(s) changed on both sides ({names}). "
                  f"Kept the live site's; this laptop's copy is in {f}")
        down = not (same_posts(posts, lp) and same_posts(settings, ls) and same_posts(reel, lr))
        # A live site still on an older functions/api/posts.ts drops reel_queue / reel_rejects: once one has been
        # sent, don't send it again every tick for that alone.
        reel_up = any(not same_posts(reel[f], rr[f]) and not (
            rr[f] is None and base is not None and same_posts(reel[f], base.get(f))) for f in REEL_FIELDS)
        up = not (same_posts(posts, rp) and same_posts(settings, rs)) or reel_up
        if not down and not up:
            self.base[which] = agreed_doc(posts, settings, reel)
            self._save_base()
            return 'same'
        # Local first: if the page saved meanwhile (409) nothing has been written
        # anywhere, and the next tick merges again from fresh copies. Only when
        # both writes landed does the agreed state move on.
        if down:
            write_doc(self.local, self.env, which, posts, L.get('version', 0), settings, **reel)
        if up:
            write_doc(self.remote, self.env, which, posts, R.get('version', 0), settings, **reel)
        self.base[which] = agreed_doc(posts, settings, reel)
        self._save_base()
        what = 'both' if down and up else 'down' if down else 'up'
        arrow = {'down': '⇣ from', 'up': '⇡ to', 'both': '⇅ with'}[what]
        print(f"   {arrow} the live site: {which} ({len(posts)} posts)")
        return what

    def _sync_uploads(self):
        """Device-added photos (/api/uploads) live in whichever R2 the page that added them talked to: the
        dev server's simulated one or the live bucket. Copy each one the drafts use to the side missing it,
        so it shows on both pages and pulls from either. Checked once per upload per run."""
        done = self.__dict__.setdefault('uploads_ok', set())
        ids = set()
        for w in SETS:
            for post in (self.base.get(w) or {}).get('posts', []):
                for key in ('photos', 'waitlist', 'history'):
                    ids.update(r.get('id') for r in post.get(key) or [] if r.get('trip') == 'device' and r.get('id'))
        for uid in sorted(ids - done):
            sides = {}
            for name, base in (('local', self.local), ('live', self.remote)):
                try:
                    upload_request(base, self.env, uid, 'original', method='HEAD', timeout=30)
                    sides[name] = True
                except urllib.error.HTTPError as e:
                    if e.code != 404:
                        raise
                    sides[name] = False
            if all(sides.values()):
                done.add(uid)
                continue
            if not any(sides.values()):
                continue                         # still uploading, or gone: try again next tick
            src, dst = (self.local, self.remote) if sides['local'] else (self.remote, self.local)
            for part in DEVICE_PARTS:            # original last: its presence means complete
                data, hdrs = upload_request(src, self.env, uid, part)
                extra = {'Content-Type': hdrs.get('Content-Type') or 'application/octet-stream'}
                if hdrs.get('X-Filename'):
                    extra['X-Filename'] = hdrs['X-Filename']
                upload_request(dst, self.env, uid, part, method='PUT', data=data, headers=extra, timeout=300)
            done.add(uid)
            print(f"   {'⇡ to' if src == self.local else '⇣ from'} the live site: device photo {uid}")

    def sync(self, force_remote=False):
        """Sync both sets now (thread-safe). Returns the status dict."""
        with self.lock:
            def changed_here(w):
                d = read_doc(self.local, self.env, w)
                b = self.base.get(w) or {}
                return not (same_posts(d.get('posts', []), b.get('posts')) and
                            all(same_posts(d.get(f), b.get(f)) for f in REEL_FIELDS))
            try:
                # due anyway: _sync_set reads both sides itself, so nothing is asked twice
                if not (force_remote or time.time() - self.last_remote >= self.REMOTE_EVERY or
                        any(changed_here(w) for w in SETS)):
                    return self.status
                results = {w: self._sync_set(w) for w in SETS}
                if any(r != 'same' for r in results.values()):
                    self.used()
                self._sync_uploads()
                self.last_remote = time.time()
                self.status.update(state='in_sync', last_sync=time.strftime('%Y-%m-%dT%H:%M:%S'),
                                   message='In sync with the live site', results=results)
            except urllib.error.HTTPError as e:
                self.status.update(state='retry', message=f'Live site busy (HTTP {e.code}); retrying')
            except (urllib.error.URLError, OSError, ValueError) as e:
                self.status.update(state='offline', message=f'Live site not reachable ({e}); retrying')
            return self.status

    def seed_local(self):
        """Startup: one full sync (kept for the callers that seed first)."""
        print('⇅ Syncing posts with the live site...')
        st = self.sync(force_remote=True)
        print(f"   ↳ {st['message']}")

    def serve_control(self, port=SYNC_PORT):
        """127.0.0.1:<port>: GET /status, POST /sync, GET /labels?r=trip/id (place_labels), for the localhost Posts page
        and the launcher. Returns the server, or None if the port is taken (another
        mirror already runs: the caller should not start a second one)."""
        mirror = self
        allowed = {f'http://localhost:{DEV_PORT}', f'http://127.0.0.1:{DEV_PORT}'}

        class Handler(BaseHTTPRequestHandler):
            def _send(self, code, body):
                data = json.dumps(body).encode()
                self.send_response(code)
                origin = self.headers.get('Origin', '')
                if origin in allowed:
                    self.send_header('Access-Control-Allow-Origin', origin)
                    self.send_header('Vary', 'Origin')
                self.send_header('Content-Type', 'application/json')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_OPTIONS(self):
                self.send_response(204)
                origin = self.headers.get('Origin', '')
                if origin in allowed:
                    self.send_header('Access-Control-Allow-Origin', origin)
                    self.send_header('Access-Control-Allow-Methods', 'GET, POST')
                    self.send_header('Access-Control-Allow-Headers', 'Content-Type')   # /ig/start's JSON body
                    self.send_header('Vary', 'Origin')
                self.end_headers()

            def do_GET(self):
                mirror.used()
                if self.path.startswith('/status'):
                    self._send(200, mirror.status)
                elif self.path.startswith('/labels'):
                    q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                    self._send(200, place_labels(q.get('r', [])[:60]))
                elif self.path.startswith('/ig/job'):
                    q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                    wanted = (q.get('id') or [''])[0]
                    # no id: the latest run (the page reattaches to it after a reload)
                    job = IG_JOBS.get(wanted) if wanted else next(reversed(IG_JOBS.values()), None)
                    self._send(200 if job else 404, ig_job_status(job) if job else {'error': 'no such job'})
                elif self.path.startswith('/pull/job'):
                    q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                    job = PULL_JOBS.get((q.get('id') or [''])[0])
                    self._send(200 if job else 404, ig_job_status(job) if job else {'error': 'no such job'})
                else:
                    self._send(404, {'error': 'not found'})

            def do_POST(self):
                mirror.used()
                if self.path.startswith('/sync'):
                    self._send(200, mirror.sync(force_remote=True))
                elif self.path.startswith('/ig/start'):
                    # Posting is the one thing here another web page must never trigger: only the localhost
                    # Posts page (its Origin) with a JSON body, which a cross-site form cannot send.
                    if (self.headers.get('Origin', '') not in allowed
                            or not self.headers.get('Content-Type', '').startswith('application/json')):
                        self._send(403, {'error': 'forbidden'})
                        return
                    try:
                        n = int(self.headers.get('Content-Length') or 0)
                        body = json.loads(self.rfile.read(n) or b'{}')
                    except ValueError:
                        self._send(400, {'error': 'bad request'})
                        return
                    code, out = start_ig_job(str(body.get('post', '')), bool(body.get('real')))
                    self._send(code, out)
                elif self.path.startswith('/pull/start'):
                    # Same guard as /ig/start: it writes to the drive, so only the localhost Posts page.
                    if (self.headers.get('Origin', '') not in allowed
                            or not self.headers.get('Content-Type', '').startswith('application/json')):
                        self._send(403, {'error': 'forbidden'})
                        return
                    try:
                        n = int(self.headers.get('Content-Length') or 0)
                        body = json.loads(self.rfile.read(n) or b'{}')
                    except ValueError:
                        self._send(400, {'error': 'bad request'})
                        return
                    code, out = start_pull_job(body.get('num'),
                                               before=lambda: mirror.sync(force_remote=True))
                    self._send(code, out)
                elif self.path.startswith('/pull/cancel'):
                    # Same guard as /pull/start.
                    if (self.headers.get('Origin', '') not in allowed
                            or not self.headers.get('Content-Type', '').startswith('application/json')):
                        self._send(403, {'error': 'forbidden'})
                        return
                    try:
                        n = int(self.headers.get('Content-Length') or 0)
                        body = json.loads(self.rfile.read(n) or b'{}')
                    except ValueError:
                        self._send(400, {'error': 'bad request'})
                        return
                    code, out = cancel_pull_job(str(body.get('job', '')))
                    self._send(code, out)
                else:
                    self._send(404, {'error': 'not found'})

            def log_message(self, *a):      # quiet: the dev server log is busy enough
                pass

        try:
            srv = ThreadingHTTPServer(('127.0.0.1', port), Handler)
        except OSError:
            return None
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        return srv


def cmd_serve(args):
    env = require_env()
    remote = remote_base(env)
    if not server_up(remote, env):
        print('⚠️  The live site did not answer; serving without the initial sync.')
        remote = None

    already = server_up(LOCAL_BASE, env)
    dev = curate = None
    if already:
        print(f'▶ Reusing the dev server already on {LOCAL_BASE}')
    else:
        print(f'▶ Starting the dev server on port {args.port}...')
        dev = start_dev_server(env, args.port)
        if not wait_for_server(LOCAL_BASE, env):
            dev.terminate()
            sys.exit('❌ The dev server did not come up. Run ./serve.sh to see why.')

    mirror = RemoteMirror(env, remote, f'http://localhost:{args.port}') if remote else None
    if mirror:
        mirror.seed_local()
        if not mirror.serve_control():
            print(f'⚠️  Another sync is already running (port {SYNC_PORT}); not syncing from here.')
            mirror = None

    if not args.no_curate:
        curate = start_curate_server(args.curate_port)
        if curate:
            print(f'▶ Curation server on port {args.curate_port} '
                  '(the prompt box appears once it finishes loading)')

    # Ctrl-C is not the only way this ends: closing the terminal (SIGHUP) or a
    # plain `kill` (SIGTERM) would otherwise skip the final sync AND leave the
    # child servers running, since they sit in their own sessions. Route both
    # through the same shutdown path.
    def _stop(signum, _frame):
        raise KeyboardInterrupt
    for sig in (signal.SIGTERM, signal.SIGHUP):
        try:
            signal.signal(sig, _stop)
        except (ValueError, OSError, AttributeError):
            pass

    ip = local_ip()
    print(f'\n🌐 {LOCAL_BASE}/posts' + (f'   📱 http://{ip}:{args.port}/posts' if ip else ''))
    print('   Phone photos work here (web/phone/ is local-only and never deployed).')
    print('   Edits sync to the live site automatically; Ctrl-C to stop.\n')

    try:
        while True:
            if mirror:
                mirror.pause(args.interval)
                mirror.sync()
            else:
                time.sleep(args.interval)
            if dev and dev.poll() is not None:
                print('⚠️  The dev server exited.')
                break
    except KeyboardInterrupt:
        print('\n⇡ Final sync to the live site...')
    except Exception as e:                              # noqa: BLE001
        print(f'\n⚠️  Stopping after an unexpected error: {e}')
    finally:
        if mirror:
            try:
                print(f"   ↳ {mirror.sync(force_remote=True)['message']}")
            except Exception as e:                      # noqa: BLE001
                print(f'   ⚠️  Final sync failed: {e}\n'
                      '      Your edits are safe locally; run ./post.py push to retry.')
        for proc, name in ((curate, 'curation server'), (dev, 'dev server')):
            if proc and proc.poll() is None:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                print(f'   ↳ stopped the {name}')
        print('Done.')


GONE_AFTER = 60         # s without the dev server after which the mirror ends


def cmd_mirror(args):
    """Keep a dev server this script did not start in sync with the live site.

    ./serve.sh and the desktop app run this in the background. It syncs both
    ways (RemoteMirror), answers the Posts page's Sync button on 127.0.0.1:
    SYNC_PORT, keeps retrying while the live site is unreachable (it used to
    crash on a bad answer at startup and leave the session unsynced), and stops
    when the dev server goes away. Only one runs: a second exits at once.
    """
    env = require_env()
    remote = remote_base(env)
    local = f'http://localhost:{args.port}'
    if not wait_for_server(local, env, args.wait):
        print('⚠️  posts: no local dev server answered; not syncing drafts.')
        return
    mirror = RemoteMirror(env, remote, local)
    if not mirror.serve_control():
        print(f'posts: a sync is already running (port {SYNC_PORT}); leaving it to that one.')
        return

    def _stop(signum, _frame):
        raise KeyboardInterrupt
    for sig in (signal.SIGTERM, signal.SIGHUP):
        try:
            signal.signal(sig, _stop)
        except (ValueError, OSError, AttributeError):
            pass
    print(f"⇅ posts: syncing with {remote} (Sync button / status on 127.0.0.1:{SYNC_PORT})")
    st = mirror.sync(force_remote=True)
    print(f"   ↳ {st['message']}")
    # Stop when the dev server goes away: a mirror left running against a dead
    # server would read an empty document. A minute, because serve.sh may be
    # starting the site again (its memory).
    gone = None
    try:
        while True:
            if gone is None:
                mirror.pause(args.interval)
            else:
                time.sleep(args.interval)
            before = mirror.status.get('state')
            st = mirror.sync()
            if st.get('state') != 'in_sync' and not server_up(local, env):
                gone = gone or time.monotonic()
                if time.monotonic() - gone >= GONE_AFTER:
                    break
                continue
            gone = None
            if st.get('state') != before and st.get('state') != 'in_sync':
                print(f"   ⚠️  {st['message']}")
    except KeyboardInterrupt:
        pass
    finally:
        try:
            if server_up(local, env):
                mirror.sync(force_remote=True)
        except Exception:                               # noqa: BLE001
            pass

def cmd_sync(args):
    env = require_env()
    remote = remote_base(env)
    if not server_up(LOCAL_BASE, env):
        sys.exit(f'❌ No dev server on {LOCAL_BASE}. Start one with ./post.py serve.')
    print('⇣ Live site → local dev server')
    if copy_state(remote, LOCAL_BASE, env, 'copied down', keep_extra=True) == 0:
        print('   ↳ already identical')


def cmd_push(args):
    env = require_env()
    remote = remote_base(env)
    if not server_up(LOCAL_BASE, env):
        sys.exit(f'❌ No dev server on {LOCAL_BASE}. Start one with ./post.py serve.')
    for which in SETS:
        local = read_doc(LOCAL_BASE, env, which)
        rem = read_doc(remote, env, which)
        if same_posts(local.get('posts', []), rem.get('posts', [])):
            continue
        if not args.force:
            print(f"   {which}: local {len(local.get('posts', []))} posts → "
                  f"live {len(rem.get('posts', []))} posts")
        write_doc(remote, env, which, local.get('posts', []), rem.get('version', 0))
        print(f"   ⇡ pushed {which} to the live site")
    print('Done.')


def cmd_status(args):
    env = require_env()
    remote = remote_base(env)
    rows = []
    for label, base in (('live site', remote), ('local dev', LOCAL_BASE)):
        if not server_up(base, env):
            rows.append((label, base, None, None))
            continue
        for which in SETS:
            d = read_doc(base, env, which)
            rows.append((label, which, d.get('version'), len(d.get('posts', []))))
    for label, which, ver, n in rows:
        if ver is None:
            print(f'{label:<10} {which}  not reachable')
        else:
            print(f'{label:<10} {which:<5} v{ver:<4} {n} posts')
    if server_up(LOCAL_BASE, env) and server_up(remote, env):
        diff = [w for w in SETS
                if not same_posts(read_doc(LOCAL_BASE, env, w).get('posts', []),
                                  read_doc(remote, env, w).get('posts', []))]
        print('\n' + ('in sync' if not diff else
                      f"out of sync: {', '.join(diff)} — ./post.py push or ./post.py sync"))


# ---------------------------------------------------------------- ig

# One line per Instagram post made by `ig` (ids, name, permalink; no secrets).
IG_LOG = ROOT / 'local_browse' / 'instagram_posts.jsonl'
POSTS_DEST = '/Volumes/RYAN/Edits/Posts'


# The localhost Posts page's "Post to IG" button: the sync server (serve_control) runs `./post.py ig` as a
# child process, exactly as typed in a terminal, and the page polls its output. One run at a time.
IG_JOBS = {}
_IG_LOCK = threading.Lock()


def start_ig_job(post_id, real):
    """Start `./post.py ig <post_id>` (a dry run) or `... --post --yes` (real: the page asked first).
    Returns (http code, body)."""
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', post_id):
        return 400, {'error': 'bad post id'}
    with _IG_LOCK:
        if any(j['proc'] is None or j['proc'].poll() is None
               for j in list(IG_JOBS.values()) + list(PULL_JOBS.values())):
            return 409, {'error': 'another Instagram run or a pull is still going'}
        cmd = [sys.executable, str(ROOT / 'post.py'), 'ig', post_id] + (['--post', '--yes'] if real else [])
        proc = subprocess.Popen(cmd, cwd=str(ROOT), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, env={**os.environ, 'PYTHONUNBUFFERED': '1'})
        job_id = f'{int(time.time() * 1000):x}'
        job = {'id': job_id, 'post': post_id, 'real': real, 'proc': proc, 'out': [], 'code': None}
        IG_JOBS.clear()                     # only the latest run is ever asked about
        IG_JOBS[job_id] = job

    def read():
        for chunk in iter(lambda: proc.stdout.read1(4096), b''):
            job['out'].append(chunk.decode('utf-8', 'replace'))
        job['code'] = proc.wait()
        job['ended'] = time.time()
    threading.Thread(target=read, daemon=True).start()
    return 200, {'job': job_id}


# The localhost Posts page's "Pull" button (Instagram-tab cards): `./post.py pull <#>`, exactly as typed in a
# terminal, after one sync with the live site so the page's latest edits are what it pulls. One at a time,
# and never alongside an Instagram run (that pulls too).
PULL_JOBS = {}


def start_pull_job(num, before=None):
    """Start `./post.py pull <num>`; before() (the mirror's sync) runs first in the job's thread.
    Returns (http code, body)."""
    if not isinstance(num, int) or isinstance(num, bool) or not 0 < num < 100000:
        return 400, {'error': 'bad post number'}
    with _IG_LOCK:
        if any(j['proc'] is None or j['proc'].poll() is None
               for j in list(IG_JOBS.values()) + list(PULL_JOBS.values())):
            return 409, {'error': 'a pull or an Instagram run is still going'}
        job_id = f'{int(time.time() * 1000):x}'
        job = {'id': job_id, 'post': num, 'real': False, 'proc': None, 'out': [], 'code': None}
        PULL_JOBS.clear()
        PULL_JOBS[job_id] = job

    def run():
        if before:
            job['out'].append('⇅ Syncing the localhost Posts page with the live site first...\n')
            try:
                job['out'].append(f"   ↳ {(before() or {}).get('message', '')}\n")
            except Exception as e:                          # noqa: BLE001 — pull says if the two differ
                job['out'].append(f'   ↳ sync failed ({e})\n')
        if job.get('cancelled'):
            job['out'].append('⏹  Cancelled before the pull started: nothing was changed.\n')
            job['code'], job['ended'] = 130, time.time()
            return
        cmd = [sys.executable, str(ROOT / 'post.py'), 'pull', str(num)]
        job['out'].append(f"$ ./post.py pull {num}\n")
        proc = subprocess.Popen(cmd, cwd=str(ROOT), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, env={**os.environ, 'PYTHONUNBUFFERED': '1'})
        job['proc'] = proc
        if job.get('cancelled'):                   # asked in the moment it was starting
            proc.send_signal(signal.SIGINT)
        for chunk in iter(lambda: proc.stdout.read1(4096), b''):
            job['out'].append(chunk.decode('utf-8', 'replace'))
        job['code'] = proc.wait()
        job['ended'] = time.time()
    threading.Thread(target=run, daemon=True).start()
    return 200, {'job': job_id}


def cancel_pull_job(job_id):
    """Ask a pull to stop after the step it is on (SIGINT: post.py's _ask_stop). → (http code, body)"""
    job = PULL_JOBS.get(job_id)
    if not job:
        return 404, {'error': 'no such job'}
    if job['code'] is None and not job.get('cancelled'):
        job['cancelled'] = True
        job['out'].append('\n⏹  Cancel asked: stopping after the current step...\n')
        proc = job['proc']
        if proc is not None and proc.poll() is None:
            proc.send_signal(signal.SIGINT)
    return 200, ig_job_status(job)


def ig_job_status(job):
    done = job['code'] is not None
    return {'id': job['id'], 'post': job['post'], 'real': job['real'], 'output': ''.join(job['out']),
            'done': done, 'code': job['code'], 'cancelled': bool(job.get('cancelled')),
            'age_s': round(time.time() - job['ended']) if job.get('ended') else None}


IG_STAGED = ROOT / 'local_browse' / 'ig_staged'
KEPT_MAX_AGE = 30 * 60        # seconds a clean dry run's staging stays reusable by --post


def save_kept(staging, plan, folder, seen):
    """A clean dry run's plan, next to the files it staged, for --post to reuse (load_kept)."""
    (staging / 'plan.json').write_text(json.dumps(
        {'time': time.time(), 'folder': str(folder), 'seen': seen, 'plan': plan}, default=str))


def load_kept(staging, post):
    """(plan, folder, seen, age seconds) from a clean dry run of this exact draft, or None (and why) when it
    is missing, older than KEPT_MAX_AGE, the draft changed since, or a staged file is gone or different."""
    try:
        kept = json.loads((staging / 'plan.json').read_text())
    except (OSError, ValueError):
        return None
    age = int(time.time() - kept.get('time', 0))
    why = None
    if age > KEPT_MAX_AGE:
        why = f'the dry run is {age // 60} min old'
    elif kept.get('seen') != json.dumps(post, sort_keys=True):
        why = 'the draft changed since the dry run'
    plan = kept.get('plan') or {}
    for it in plan.get('items', []):
        for k in ('path', 'staged'):
            if it.get(k):
                it[k] = Path(it[k])
        st = it.get('staged')
        if not why and (not st or not st.exists() or st.stat().st_size != it.get('staged_bytes')):
            why = f"{it.get('label')} changed or is gone since the dry run"
    if why:
        print(f'↻ Not reusing the dry run ({why}): pulling and checking again.')
        return None
    return plan, Path(kept['folder']), kept['seen'], age


def _ask_mirror():
    """POST /sync to the running mirror (./serve.sh or ./post.py serve started it) → its status, or None
    when none runs."""
    try:
        req = urllib.request.Request(f'http://127.0.0.1:{SYNC_PORT}/sync', data=b'', method='POST')
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read())
    except (OSError, ValueError):
        return None


def sync_with_live(env):
    """One two-way sync of the local dev server with the live site, the way an edit made on the localhost
    Posts page travels: the running mirror does it when there is one, else one RemoteMirror pass from here
    (merge3 against SYNC_BASE, conflicts kept in SYNC_BACKUPS). Returns the status dict."""
    st = _ask_mirror()
    if st is not None:
        return st
    return RemoteMirror(env, remote_base(env), LOCAL_BASE).sync(force_remote=True)


def pick_ig_post(posts, which):
    """The Xiaohongshu draft `which` names (its #number, its id, or its name, any case): the Xiaohongshu tab's
    drafts go to @ryanmcl0 as well as Xiaohongshu; the Instagram tab is the urbex account, posted by hand."""
    w = str(which).strip().lstrip('#')
    xhs = [p for p in posts if p.get('platform') == 'xhs']
    urbex = [p for p in posts if p.get('platform') != 'xhs']

    def named(group):
        if w.isdigit():
            return [p for p in group if p.get('num') == int(w)]
        return ([p for p in group if p.get('id') == w]
                or [p for p in group if p.get('name', '').strip().lower() == w.lower()])
    hits = named(xhs)
    if len(hits) == 1:
        return hits[0]
    if hits:
        sys.exit(f'❌ {len(hits)} Xiaohongshu drafts are called "{which}"; use the number: '
                 + ', '.join(f"#{p.get('num')}" for p in hits))
    if named(urbex):
        sys.exit(f'❌ "{which}" is on the Instagram tab: that is the urbex account, posted by hand. '
                 'Only Xiaohongshu-tab drafts go to @ryanmcl0.')
    open_ = [f"#{p.get('num')} {p['name']}" for p in xhs if not p.get('posted')]
    sys.exit(f'❌ No Xiaohongshu draft "{which}". Not yet posted: {", ".join(open_) or "none"}')


def mark_posted(base, env, post_id, permalink):
    """The Posts page's own Posted tick, plus the permalink, on one draft at `base`. Written the way the page
    writes: against the version just read, re-applied to a fresh copy if another edit landed first (409).
    True once saved, False if the draft is gone."""
    for _ in range(5):
        d = read_doc(base, env)
        posts = d.get('posts', [])
        p = next((x for x in posts if x.get('id') == post_id), None)
        if p is None:
            return False
        p['posted'] = True
        p['permalink'] = permalink
        try:
            write_doc(base, env, 'main', posts, d.get('version', 0))
            return True
        except urllib.error.HTTPError as e:
            if e.code != 409:
                raise
    raise OSError('the draft kept changing while saving the Posted mark')


def _find(doc, post_id):
    return next((p for p in doc.get('posts', []) if p.get('id') == post_id), None)


def print_ig_plan(IG, post, folder, plan, setup):
    shape = {'IMAGE': 'one photo', 'REELS': 'a Reel',
             'CAROUSEL': f"a carousel of {len(plan['items'])}"}[plan['type']]
    tag = f"#{post['num']} " if post.get('num') else ''
    print(f"\n📸 {tag}{post['name']} → @{plan['account']} ({shape})")
    print(f'   {folder}')
    trial = {'auto': 'shared to followers automatically if it performs well',
             'manual': 'you share it to followers yourself in the app'}.get(plan.get('trial'))
    if trial:
        print(f'   Trial reel: shown to non-followers first; {trial}')
    for it in plan['items']:
        size = f"{it['bytes'] / 1e6:.1f} MB" if it.get('bytes') else '-'
        if it['kind'] == 'image' and it.get('staged_bytes'):
            size += f" → {it['staged_bytes'] / 1e6:.1f} MB JPEG"
        dims = (f"  {it['width']}×{it['height']} ({IG.ratio_name(it['width'], it['height'])})"
                if it.get('width') and it.get('height') else '')
        dur = f"  {it['duration']:.1f} s" if it.get('duration') else ''
        what = '' if it['what'] == 'photo' else f"  [{it['what']}]"
        print(f"   {it['n']:>2}  {it['label']}  {size}{dims}{dur}{what}")
        for p in it.get('problems', []):
            print(f'        ⛔ {p}')
    print('\n   Caption, exactly as it goes out:')
    print('   ' + '─' * 50)
    print(plan['caption'] or '(no caption)')
    print('   ' + '─' * 50)
    for n in plan['notes'] + ['no location tag (the API needs a Facebook Page permission for that)']:
        print(f'   ℹ️  {n}')
    if setup.missing:
        print(f"   {'⛔' if setup.enabled else 'ℹ️ '} not set up: {', '.join(setup.missing)}")
    for p in plan['problems']:
        print(f'   ⛔ {p}')


def cmd_ig(args):
    """Post one Xiaohongshu-tab draft to Instagram (@ryanmcl0). See the module docstring and RUNBOOK §9.

    Where the draft is read from: with the local dev server up, the localhost Posts page's copy, after one sync
    with the live site (so the page's latest edits and the phone's are both in); without it, the live site.
    The Posted mark goes back the same way: onto the local copy and up through the sync, or straight onto the
    live copy when no dev server runs."""
    sys.path.insert(0, str(ROOT / 'tools'))
    import instagram_post as IG
    env = require_env()
    remote = remote_base(env)
    local_up = server_up(LOCAL_BASE, env)
    if local_up:
        print('⇅ Syncing the localhost Posts page with the live site first...')
        print(f"   ↳ {sync_with_live(env).get('message', '')}")
    base = LOCAL_BASE if local_up else remote
    url = posts_url(base)
    post = pick_ig_post(fetch_posts(url, env).get('posts', []), args.post)
    if post.get('posted'):
        sys.exit(f"❌ \"{post['name']}\" is already marked posted"
                 + (f" ({post['permalink']})" if post.get('permalink') else '') + '.')

    # A clean dry run keeps what it staged (IG_STAGED/<draft id>): --post then reuses it when the draft is
    # unchanged and it is recent, instead of pulling and staging everything again.
    staging = IG_STAGED / post['id']
    kept = None if (args.fresh or not args.real) else load_kept(staging, post)
    keep = False
    if kept:
        plan, folder, seen, age = kept
        print(f"↺ Using the dry run from {age // 60} min ago (the draft is unchanged): no new pull or checks.")
    else:
        # 1. A fresh pull of this one post: his latest order and re-edits.
        try:
            cmd_pull(argparse.Namespace(
                dest=args.dest, url=url, local=True, num=None, post=None, id=post['id'], list=False,
                dry_run=False, reblur=False, waitlist=False, skip_waitlist=True))
        except SystemExit as e:
            if 'could not be resolved' not in str(e.code):
                raise
            print(e.code)                       # the folder check below names what is missing
        doc = fetch_posts(url, env)
        post = _find(doc, post['id'])
        if post is None:
            sys.exit('❌ The draft was deleted during the pull.')
        folder = post_dir(Path(args.dest), post, doc.get('posts', []), move=False, quiet=True)
        try:
            manifest = json.loads((folder / 'manifest.json').read_text())
        except (OSError, ValueError):
            sys.exit(f'❌ No pulled folder at {folder}.')
        seen = json.dumps(post, sort_keys=True)

    # 2. What goes out, checked before anything is uploaded.
    try:
        if not kept:
            shutil.rmtree(staging, ignore_errors=True)
            plan = IG.prepare(post, manifest, folder, staging,
                              progress=lambda n, total: print(f'\r⚙️  Preparing {n}/{total} for Instagram...',
                                                              end='', flush=True))
            print('\r\033[K', end='')                  # the plan below replaces the progress line
        setup = IG.Setup()
        problems = IG.blocking(plan) + ([f"not set up: {', '.join(setup.missing)}"]
                                        if setup.enabled and setup.missing else [])
        print_ig_plan(IG, post, folder, plan, setup)
        if args.dry or not args.real:
            print(f"\n{'⛔ ' + str(len(problems)) + ' problem(s). ' if problems else ''}Dry run: nothing posted.")
            ref = post.get('num') or args.post
            ref = ref if isinstance(ref, int) or ' ' not in str(ref) else f'"{ref}"'
            print(('Once they are fixed, post' if problems else 'To post it for real') +
                  f': ./post.py ig {ref} --post')
            if not problems:
                save_kept(staging, plan, folder, seen)
                keep = True
            return
        if problems:
            sys.exit(f'\n⛔ Not posted: {len(problems)} problem(s) above. Fix them, then run ./post.py ig {post.get("num") or args.post} --post again.')

        # 3. The question.
        if not args.yes:
            try:
                ans = input(f"\nPost this to @{plan['account']}? [y/N] ") if sys.stdin.isatty() else ''
            except EOFError:
                ans = ''
            if ans.strip().lower() not in ('y', 'yes'):
                print('Not posted.')
                return
        if not setup.enabled:
            print('Posting is off (publish_enabled): nothing was posted. '
                  f'Turn it on in {setup.folder / "config.json"}.')
            return
        fresh = _find(fetch_posts(url, env), post['id'])
        if fresh is None or json.dumps(fresh, sort_keys=True) != seen:
            sys.exit(f'⛔ Not posted: the draft changed since the pull. Run ./post.py ig {post.get("num") or args.post} --post again.')

        # 4. Publish.
        print('⇡ Posting to Instagram...')
        try:
            res = IG.publish_items(plan['items'], plan['caption'], setup.publisher(), setup.r2(), setup.prefix,
                                   trial=plan['trial'],
                                   progress=lambda text: print(f'\r\033[K   {text}...', end='', flush=True))
        except IG.LimitReached as e:
            sys.exit(f'⛔ Not posted: {e}.')
        except Exception as e:                                  # noqa: BLE001 — nothing went out
            sys.exit(f'⛔ Not posted: {IG.clean(e)}\n   Nothing was marked posted.')
        finally:
            print('\r\033[K', end='', flush=True)      # the outcome below replaces the progress line
        for w in res['warnings']:
            print(f'   ⚠️  {w}')
        IG.log_post({'time': time.strftime('%Y-%m-%dT%H:%M:%S'), 'post_id': post['id'], 'num': post.get('num'),
                     'name': post['name'], 'account': plan['account'], 'type': plan['type'], 'trial': plan['trial'],
                     'items': [it['label'] for it in plan['items']], 'media_id': res['media_id'],
                     'permalink': res['permalink']}, IG_LOG)
        if not res['permalink']:
            sys.exit(f"⚠️  Posted (Instagram media id {res['media_id']}), but Instagram did not return its link, "
                     'so the draft is NOT marked posted: tick Posted on the Posts page by hand.')
        print(f"✅ Posted: {res['permalink']}  ({res['left']} posts left in Instagram's 24 h limit)")
    finally:
        if not keep:
            shutil.rmtree(staging, ignore_errors=True)

    # 5. The Posted mark (+ permalink), where the Posts pages read it.
    try:
        if not mark_posted(base, env, post['id'], res['permalink']):
            print('⚠️  The draft is gone from the Posts page, so nothing was marked.')
            return
        if base == LOCAL_BASE:
            st = sync_with_live(env)
            live = _find(read_doc(remote, env), post['id']) or {}
            print('✓ Marked posted on the localhost Posts page'
                  + (' and the live site.' if live.get('posted') else
                     f"; the live site gets it with the next sync ({st.get('message', '')})."))
        else:
            print('✓ Marked posted on the live site; the localhost Posts page picks it up when it next syncs.')
        print('   The next ./post.py pull moves the folder into Posted/.')
    except Exception as e:                                      # noqa: BLE001 — the post itself is out
        print(f'⚠️  Posted, but the Posted mark was not saved ({e}): tick Posted on the Posts page.')


def require_env():
    env = load_env()
    if not env.get('CF_POSTS_PASSWORD'):
        sys.exit('❌ CF_POSTS_PASSWORD not set (environment or .env.deploy).')
    return env


DRAFT_SETS_FILE = Path(__file__).resolve().parent / 'config' / 'draft_sets.json'
SET_FIELDS = ('name', 'group', 'brief', 'link', 'due', 'max')


def merge_sets(posts, wanted):
    """The drafts with every one in `wanted` added (on top, in that order) or its SET_FIELDS brought up to
    date. Photos, notes and ticks already on a card stay. Returns (posts, added, updated)."""
    out = [dict(p) for p in posts]
    have = {p['id']: p for p in out}
    num = max([p.get('num') or 0 for p in out], default=0)
    new, updated = [], 0
    for w in wanted:
        fields = {k: w[k] for k in SET_FIELDS if w.get(k) is not None}
        cur = have.get(w['id'])
        if cur is None:
            num += 1
            new.append({'id': w['id'], 'num': num, 'created': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                        'photos': [], 'noHighlight': True, **fields})
        elif {k: cur[k] for k in SET_FIELDS if k in cur} != fields:
            for k in SET_FIELDS:
                cur.pop(k, None)
            cur.update(fields)
            updated += 1
    return new + out, len(new), updated


def cmd_sets(args):
    env = load_env()
    try:
        wanted = json.loads(DRAFT_SETS_FILE.read_text())['drafts']
    except FileNotFoundError:
        sys.exit(f'❌ {DRAFT_SETS_FILE} not found')
    base = remote_base(env) if args.live else f'http://localhost:{args.port}'
    doc = read_doc(base, env)
    posts, added, updated = merge_sets(doc.get('posts', []), wanted)
    if added or updated:
        write_doc(base, env, 'main', posts, doc.get('version', 0))
    print(f'✓ {base}: {added} added, {updated} updated, {len(wanted) - added - updated} unchanged')


def main():
    # `serve` is long-running: keep progress visible instead of buffering it
    # until exit (matters when the output is piped or run under a wrapper).
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except AttributeError:
        pass
    ap = argparse.ArgumentParser(
        description='Post drafts: serve locally, pull to the drive, keep both sides in sync.')
    sub = ap.add_subparsers(dest='cmd', required=True)

    s = sub.add_parser('serve', help='local site + phone photos, synced with the live site')
    s.add_argument('--port', type=int, default=DEV_PORT)
    s.add_argument('--curate-port', type=int, default=CURATE_PORT)
    s.add_argument('--no-curate', action='store_true', help='skip the curation server')
    s.add_argument('--interval', type=int, default=10,
                   help='seconds between sync checks (default 10)')
    s.set_defaults(func=cmd_serve)

    p = sub.add_parser('pull', help='pull drafts from the live site and copy their files')
    p.add_argument('num', nargs='?', type=int,
                   help='Only the post with this number (the #N on its card)')
    p.add_argument('--dest', default='/Volumes/RYAN/Edits/Posts',
                   help='Destination root (default: /Volumes/RYAN/Edits/Posts)')
    p.add_argument('--post', help='Only this post name')
    p.add_argument('--url', help='Posts API URL')
    p.add_argument('--local', action='store_true',
                   help='Pull from the local dev server instead of the live site')
    p.add_argument('--dry-run', action='store_true', help='Print the copy plan only')
    p.add_argument('--reblur', action='store_true',
                   help='Regenerate every blur-flagged copy from its source (after blur changes)')
    p.add_argument('--list', action='store_true', help='List drafts and resolved paths only')
    p.add_argument('photo', nargs='?', type=int,
                   help='A photo of that post (its NN_ number), for --location')
    p.add_argument('--location', nargs='+', action='append', metavar='[PHOTO] NAME',
                   help='Correct the place name baked onto a photo: pull 32 08 --location "Name" '
                        '(or --location 08 "Name"). "Name / Region" sets both lines, "auto" goes '
                        'back to the worked-out name, "off" drops the label. Remembered; repeat '
                        'for more photos.')
    p.add_argument('--waitlist', action='store_true',
                   help='Also pull the Waitlist photos (also: a bare "wl" word); '
                        'skipped by default')
    p.set_defaults(func=cmd_pull)

    f = sub.add_parser('backfill', help='write re-edits from earlier pulls back to Edits')
    f.add_argument('--dest', default='/Volumes/RYAN/Edits/Posts',
                   help='Folder the posts were pulled into')
    f.add_argument('--dry-run', action='store_true', help='Report only, change nothing')
    f.set_defaults(func=cmd_backfill)

    m = sub.add_parser('mirror', help='sync an already-running dev server with the live site')
    m.add_argument('--interval', type=int, default=5,
                   help='seconds between push checks while somebody works here (default 5; once a minute otherwise)')
    m.add_argument('--port', type=int, default=DEV_PORT,
                   help=f'port the dev server is on (default {DEV_PORT})')
    m.add_argument('--wait', type=int, default=120,
                   help='seconds to wait for the dev server to come up (default 120)')
    m.set_defaults(func=cmd_mirror)

    y = sub.add_parser('sync', help='copy the live state down to the local dev server')
    y.set_defaults(func=cmd_sync)

    u = sub.add_parser('push', help='copy the local dev state up to the live site')
    u.add_argument('--force', action='store_true', help='overwrite the live state')
    u.set_defaults(func=cmd_push)

    t = sub.add_parser('status', help='show both sides')
    t.set_defaults(func=cmd_status)

    d = sub.add_parser('sets', help='add or refresh the grouped drafts in config/draft_sets.json')
    d.add_argument('--port', type=int, default=DEV_PORT, help=f'port the dev server is on (default {DEV_PORT})')
    d.add_argument('--live', action='store_true', help='the live site instead of the dev server')
    d.set_defaults(func=cmd_sets)

    g = sub.add_parser('ig', help='post one Xiaohongshu draft to Instagram (@ryanmcl0)')
    g.add_argument('post', help='the draft: its number (the #N on its card), name or id')
    g.add_argument('--post', dest='real', action='store_true',
                   help='post for real (without it: a dry run that pulls, shows what would go out and stops)')
    g.add_argument('--yes', action='store_true', help='with --post: post without asking')
    g.add_argument('--fresh', action='store_true',
                   help="with --post: pull and check again even when a recent dry run's staging can be reused")
    g.add_argument('--dry', action='store_true', help=argparse.SUPPRESS)   # the default now; kept for old habits
    g.add_argument('--dest', default=POSTS_DEST, help=f'Post folders root (default: {POSTS_DEST})')
    g.set_defaults(func=cmd_ig)

    argv = sys.argv[1:]
    # `post.py pull 24 wl`: a bare word is quicker to type than the flag.
    # `skipwl` is the old opt-out, now the default, so it is just dropped.
    if argv[:1] == ['pull']:
        argv = ['--waitlist' if a == 'wl' else a for a in argv if a != 'skipwl']
    args = ap.parse_args(argv)
    if argv[:1] == ['pull']:
        args.skip_waitlist = not args.waitlist
        # --location NAME (the photo given after the post number) or --location PHOTO NAME
        pairs = []
        for vals in args.location or []:
            if len(vals) == 2 and vals[0].isdigit():
                pairs.append((int(vals[0]), vals[1]))
            elif len(vals) == 1 and args.photo is not None:
                pairs.append((args.photo, vals[0]))
            else:
                ap.error('--location: say which photo: pull 32 08 --location "Name" '
                         '(or --location 08 "Name"); quote a name with spaces')
        args.location = pairs
        if args.photo is not None and not pairs:
            ap.error(f'photo {args.photo:02d} given but nothing to do with it: add --location "Name"')
    args.func(args)


def use_venv():
    """Re-run under the project venv when this Python lacks its packages (numpy, OpenCV: place names,
    face blur, map cards). ./post.py's shebang is the system python3, which a Homebrew upgrade can leave
    without them."""
    venv_py = ROOT / 'venv' / 'bin' / 'python'
    if os.environ.get('POST_PY_REEXEC') or not venv_py.exists():
        return
    try:
        import numpy  # noqa: F401
    except ImportError:
        os.environ['POST_PY_REEXEC'] = '1'      # never loop
        os.execv(str(venv_py), [str(venv_py), str(Path(__file__).resolve()), *sys.argv[1:]])


if __name__ == '__main__':
    use_venv()
    main()
