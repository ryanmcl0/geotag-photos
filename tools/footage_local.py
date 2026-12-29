#!/usr/bin/env python3
"""footage_local: the trips' video footage on the local photo site (localhost only, never deployed).

The video project keeps one index of every clip on the drive (video-editor tools/vlog/findex.py, a SQLite file on the
external SSD: which trip, which camera, how long, when, where, and a few JPEG frames of each). This helper reads that
index (read only) and serves it to the local site, so the galleries and the Urbex building pages can show each trip's
videos next to its photos, play them in the page, and add them to post drafts:

    GET  /footage/status                 {ok, clips, trips, db, share, error}; ok false (and why) when the index
                                         or its drive is not there
    GET  /footage/trip/<slug>            the clips of one site trip (its gallery), oldest first
    GET  /footage/page/<coll>/<facet>/<page>
                                         the clips of one place page: an Urbex building ("rooftopping/roofs/<b>",
                                         "china/roofs/<b>"), matched by folder name exactly like its photos
    GET  /footage/clip/<id>              one clip
    GET  /footage/poster/<id>[?a=S&b=S]  its poster frame (JPEG): the index's frames, else the old video browser's
                                         poster, else one frame cut from the file (cached in local_videos/).
                                         a and b: a frame from between those seconds (a clean part's poster)
    GET  /footage/thumb/<id>/<n>         its n-th index frame, for scrubbing on hover
    GET/HEAD /footage/play/<id>          the clip to watch, with Range: the old video browser's small proxy when
                                         there is one, else the original file
    GET/HEAD /footage/source/<id>        always the original file, with Range
    GET  /footage/live/<id>?t=<s>        the original as a live 720p H.264 stream from t seconds (for files a browser
                                         cannot play: GoPro .360, odd codecs); fragmented MP4, no seeking
    POST /footage/reveal/<id>            show the original in Finder (only from a page on this Mac)
    POST /footage/resolve                a reel draft (JSON) → a DaVinci Resolve timeline of its clips on the
                                         originals (tools/reel_resolve.py), shown in Finder (only from this Mac)

Listens on 127.0.0.1 only (8792 by default; serve.sh starts it). Everything it serves is read from the index, the
drive or local_videos/; it never writes to the footage drive (a reel's timeline file goes to the editor SSD).

A drone clip carries `clean`, the stretches of the flight worth using (start, end, move, score, the fastest speed it
still looks smooth at): timestamps from tools/clean_parts.py, which this helper runs again whenever the index changed.
No `clean` = the flight is not analysed yet; an empty list = nothing clean in it.

From other tools (./post.py pull): Library().clip(id) → the clip with its original's path ('path'), and
video_ref_id(ref) → the clip id of a post draft's video item ({trip, id: "video:<clip id>"}, or
"video:<clip id>~<start>" for one clean part of a flight, so two parts of it can sit in one post) or None.

Settings (all optional) in config/video_browse.json: "footage_db" (the index, default the SSD's copy), "share" (where
the drive is mounted, default /Volumes/RYAN), "media_dir" (the old video browser's proxies).
"""
import datetime as dt
import hashlib
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / 'config' / 'video_browse.json'
DEFAULT_DB = Path('/Volumes/Crucial X9/editor/footage_index/footage.sqlite')
DEFAULT_SHARE = Path('/Volumes/RYAN')
OLD_INDEX = ROOT / 'local_videos' / 'index.json'          # the old video browser's clips (for its proxies)
POSTER_CACHE = ROOT / 'local_videos' / 'footage_posters'
COLON = ''                 # how the NAS stores a ':' of a folder name typed on the Mac (findex.COLON)
DEFAULT_PORT = 8792
REFRESH_SECONDS = 30
DATE_SLACK = 3                   # days either side of a trip's dates a clip's own date may fall and still be believed
VIDEO_PREFIX = 'video:'          # a post draft's video item: {trip: <slug>, id: "video:<clip id>"}
PART_MARK = '~'                  # "video:<clip id>~<start, in tenths of a second>": one clean part of a drone flight
CLEAN_FILE = ROOT / 'local_videos' / 'clean_parts.json'      # written by tools/clean_parts.py
CLEAN_MIN = 3.0                  # s: a shorter clean part is no use in a post (Instagram takes 3 s at least)

DAY_RE = re.compile(r'^\s*Day\s+(\d+)\b', re.I)
DAY_ITINERARY = re.compile(r'^\s*day\s*\d', re.I)          # build_collections.DAY_ITINERARY
# Folders that only say which camera or kind of file, not where (footage_usage.GENERIC).
GENERIC = {'videos', 'video', 'drone', 'osmo', 'osmo pocket', 'phone', 'camera', 'gopro', 'insta360', '360', 'action',
           'dji', 'raw', 'raws', 'footage', 'clips', 'sony', 'mavic', 'pocket', 'dcim', '100media', 'private'}
ROSTERS = (('china', 'roofs', ROOT / 'config' / 'china_roofs.json'),
           ('rooftopping', 'roofs', ROOT / 'config' / 'world_roofs.json'),
           ('rooftopping', 'roofs', ROOT / 'config' / 'world_bridges.json'))   # the page's Bridges section
PLAYABLE = {'.mp4', '.mov', '.m4v'}                         # with an H.264 / HEVC stream, a browser plays it as is
PLAYABLE_CODECS = {'h264', 'hevc'}
# Footage the index does not cover (its scope starts in 2020) is listed straight from the trips' folders on the drive,
# probed once with ffprobe and cached here. It has no index frames: no hover scrub, and posters are cut on first view.
UNINDEXED_CACHE = ROOT / 'local_videos' / 'unindexed_footage.json'
UNINDEXED_BEFORE = 2020          # trips from earlier years are read from the drive
VIDEO_EXTS = {'.mp4', '.mov', '.m4v', '.mts', '.avi', '.insv', '.360'}
# Words in a clip's file name that say what kind of shot, not where ("lippo exit (2)", "times twr")
NAME_STOP = {'the', 'one', 'and', 'of', 'at', 'in', 'on', 'to', 'tower', 'twr', 'centre', 'center', 'building',
             'plaza', 'hotel', 'house', 'road', 'street', 'court', 'avenue', 'exit', 'entry', 'walk', 'send', 'roof',
             'crane', 'night', 'day', 'part', 'view', 'pipe', 'pipes', 'trim', 'top', 'lapse', 'vid', 'video', 'clip',
             'ascent', 'descent', 'fog', 'sun', 'sunset', 'sunrise', 'rope', 'dji', 'gopro'}
POSTER_SLOTS = threading.Semaphore(3)   # posters cut from the drive at once


def slugify(name):
    """build_collections.slugify: a trip's site id from its name."""
    return re.sub(r'[^a-z0-9]+', '-', (name or '').lower()).strip('-')


def video_ref_id(ref):
    """The clip id of a post draft's video item, else None."""
    i = (ref or {}).get('id') or ''
    return i[len(VIDEO_PREFIX):].split(PART_MARK)[0] if isinstance(i, str) and i.startswith(VIDEO_PREFIX) else None


def settings():
    try:
        return json.loads(CONFIG.read_text())
    except (OSError, ValueError):
        return {}


def _json(path, default):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default


def roof_tokens():
    """[(token, page key, trips or None)] from the Urbex rosters (build_collections.facet_roofs' matching)."""
    out = []
    for coll, facet, path in ROSTERS:
        data = _json(path, {})
        for b in data.get('buildings', []) + data.get('bridges', []):
            key = f"{coll}/{facet}/{slugify(b['name'])}"
            only = set(b['trips']) if b.get('trips') else None
            for t in b.get('match') or b.get('folders') or [b['name']]:
                out.append((t.lower(), key, only, coll))
    return out


def match_pages(folders, slugs, tokens):
    """The building pages a clip belongs to: per roster, the longest token found in any of its folders (a day
    itinerary folder only matches tokens that are day strings, so a town driven through can't claim a tower)."""
    best = {}
    for folder in folders:
        fl = (folder or '').strip().lower()
        if not fl:
            continue
        itinerary = bool(DAY_ITINERARY.match(fl))
        for t, key, only, coll in tokens:
            if itinerary and not DAY_ITINERARY.match(t):
                continue
            if only and not (only & set(slugs)):
                continue
            if t in fl and (coll not in best or len(t) > len(best[coll][0])):
                best[coll] = (t, key)
    return sorted(k for _, k in best.values())


def _name_words(text):
    return re.findall(r'[a-z0-9]+', (text or '').lower())


def _sig_words(words):
    """The words that can name a place: 3+ characters, not a number, not a NAME_STOP word; plural 's' dropped."""
    return [w[:-1] if len(w) > 3 and w.endswith('s') else w
            for w in words if len(w) >= 3 and not w.isdigit() and w not in NAME_STOP]


def _initials(title):
    return ''.join('1' if w == 'one' else w[0] for w in _name_words(title) if w != 'the')


def _word_fits(a, b):
    """How a file-name word fits a building word: 2 when one starts the other ("hen" / "hennessy"), 1 when, from
    four letters on, they differ by one typed letter ("vhau" / "chau"), else 0."""
    if a.startswith(b) or b.startswith(a):
        return 2
    return 1 if len(a) >= 4 and len(a) == len(b) and sum(x != y for x, y in zip(a, b)) == 1 else 0


def match_name(stem, candidates):
    """The building page an unindexed clip's FILE NAME points at, among `candidates` [(page key, title, tokens)]
    (the pages with photos from the clip's trip): every distinctive word of the name fits a word of the building's
    title or tokens, at least one of them properly rather than by a typo (_word_fits: "hen rd" → One Hennessy,
    "victoria tower exit" → Victoria Towers, "yat vhau" → Yat Chau, but not "victoria peak" or "last hotel"), or the name holds the building's initials, three letters or more ("coc" → China Online
    Centre, "1ie" → One Island East; two letters like "ct" are more often a short word). One clear winner, else
    None."""
    words = _name_words(re.sub(r'\(\d+\)', ' ', stem))
    sig = _sig_words(words)
    scores = []
    for key, title, toks in candidates:
        ew = {w for t in [title, *toks] for w in _sig_words(_name_words(t))}
        fits = [max((_word_fits(a, b) for b in ew), default=0) for a in sig]
        # every word fits, and at least one properly: a typo alone ("lake" / "lane") is not enough
        score = len(sig) if sig and all(fits) and 2 in fits else 0
        ini = _initials(title)
        if len(ini) >= 3 and ini in words:
            score = max(score, 2)
        if score:
            scores.append((score, key))
    if not scores:
        return None
    scores.sort(reverse=True)
    return scores[0][1] if len(scores) == 1 or scores[0][0] > scores[1][0] else None


def probe(path):
    """ffprobe facts for an unindexed clip, or None when the file can't be read."""
    try:
        r = subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams',
                            str(path)], capture_output=True, text=True, timeout=90)
        data = json.loads(r.stdout or '{}')
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None
    fmt = data.get('format') or {}
    v = next((s for s in data.get('streams') or [] if s.get('codec_type') == 'video'), None)
    if not v:
        return None
    tags = {k.lower(): str(val) for k, val in (fmt.get('tags') or {}).items()}
    tags.update({f's.{k.lower()}': str(val) for k, val in (v.get('tags') or {}).items()})
    rot = tags.get('s.rotate') or next((str(sd.get('rotation')) for sd in v.get('side_data_list') or []
                                        if sd.get('rotation') is not None), '0')
    try:
        num, den = (v.get('r_frame_rate') or '0/1').split('/')
        fps = round(float(num) / float(den), 3) if float(den) else None
    except ValueError:
        fps = None
    blob = ' '.join(tags.values()).lower()
    name = Path(path).name.upper()
    device = ('360' if Path(path).suffix.lower() in ('.insv', '.360') else
              'action' if 'gopro' in blob or name.startswith(('GOPR', 'GP0', 'GH0', 'GX0')) else
              'drone' if name.startswith('DJI_') else
              'phone' if 'apple' in blob or 'iphone' in blob else
              'camera' if 'sony' in blob else 'other')
    try:
        rotation = int(float(rot))
    except ValueError:
        rotation = 0
    return {'duration': float(fmt.get('duration') or 0), 'w': v.get('width') or 0, 'h': v.get('height') or 0,
            'rotation': rotation, 'codec': v.get('codec_name'), 'fps': fps,
            'created': tags.get('creation_time') or tags.get('s.creation_time'), 'device': device,
            'model': tags.get('com.apple.quicktime.model') or tags.get('firmware')}


def _when(created):
    if not created:
        return None
    try:
        t = dt.datetime.fromisoformat(created.replace('Z', '+00:00'))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


class Library:
    """The index, read once and again whenever its file changes."""

    def __init__(self, db=None, share=None):
        cfg = settings()
        self.db = Path(db or os.environ.get('FOOTAGE_DB') or cfg.get('footage_db') or DEFAULT_DB)
        self.share = Path(share or cfg.get('share') or DEFAULT_SHARE)
        self.media_dir = Path(cfg['media_dir']) if cfg.get('media_dir') else None
        self.lock = threading.Lock()
        self.local = threading.local()
        self.stamp = None
        self.checked = 0
        self.error = None
        self.clips, self.by_trip, self.by_page = {}, {}, {}
        self.idx = ({}, {}, {})                          # the index's own clips, by_trip, by_page
        self.unindexed = _json(UNINDEXED_CACHE, {}).get('files', {})   # path → {size, mtime, trips, probe}
        self.loose_state = {'files': len(self.unindexed), 'probed': 0, 'scanning': False}
        self.loose = self._unindexed_clips()
        self.clean_stamp, self.clean_state = None, {'flights': 0, 'parts': 0, 'running': False, 'note': None}
        self.load()

    # ── reading the index ──
    def conn(self):
        c = getattr(self.local, 'conn', None)
        if c is None or getattr(self.local, 'stamp', None) != self.stamp:
            try:
                c = sqlite3.connect(f'file:{self.db}?mode=ro', uri=True, check_same_thread=False)
                c.execute('select 1 from clips limit 1')
            except sqlite3.Error:
                c = sqlite3.connect(f'file:{self.db}?immutable=1', uri=True, check_same_thread=False)
            self.local.conn, self.local.stamp = c, self.stamp
        return c

    def _file_stamp(self):
        try:
            parts = [self.db.stat().st_mtime]
            wal = Path(str(self.db) + '-wal')
            if wal.exists():
                parts.append(wal.stat().st_mtime)
            return tuple(parts)
        except OSError:
            return None

    def fresh(self):
        """Reload when the index changed (looked at every REFRESH_SECONDS at most)."""
        if time.time() - self.checked < REFRESH_SECONDS:
            return
        self.checked = time.time()
        if self._file_stamp() != self.stamp:
            self.load()
        elif self._clean_stamp() != self.clean_stamp:
            with self.lock:
                self._attach_clean()

    # ── the clean parts of the drone flights ──
    @staticmethod
    def _clean_stamp():
        try:
            return CLEAN_FILE.stat().st_mtime
        except OSError:
            return None

    def _attach_clean(self):
        """Put the stored clean parts on the index's drone clips."""
        self.clean_stamp = self._clean_stamp()
        found = _json(CLEAN_FILE, {}).get('clips', {})
        flights = parts = 0
        for cid, c in self.idx[0].items():
            if c['device'] != 'drone':
                continue
            e = found.get(cid)
            c.pop('clean', None)
            if e is None:
                continue
            c['clean'] = [{'t0': a, 't1': b, 'move': move, 'score': score, 'top': top, **({'note': note} if note else {})}
                          for a, b, move, score, top, note in e['parts'] if b - a >= CLEAN_MIN]
            flights += 1
            parts += len(c['clean'])
        self.clean_state.update(flights=flights, parts=parts)

    def keep_clean(self, every=60):
        """Run by the server in the background: bring the clean parts up to date now, and again when the index changed."""
        done = object()
        while True:
            stamp = self._file_stamp()
            if stamp is not None and stamp != done and self.share.is_dir():
                self.clean_state['running'] = True
                try:
                    r = subprocess.run(['nice', '-n', '10', sys.executable, str(ROOT / 'tools' / 'clean_parts.py')],
                                       capture_output=True, text=True, timeout=3600)
                    lines = (r.stdout.strip() or r.stderr.strip()).splitlines()
                    self.clean_state['note'] = lines[-1][:300] if lines else None
                except (OSError, subprocess.SubprocessError) as e:
                    self.clean_state['note'] = str(e)[:300]
                self.clean_state['running'] = False
                self.checked = 0                     # the next request picks the new parts up
                done = stamp
            time.sleep(every)

    def load(self):
        with self.lock:
            self.checked = time.time()
            stamp = self._file_stamp()
            if stamp is None:
                self.error = f'the footage index is not there ({self.db}): is the SSD connected?'
                self.idx = ({}, {}, {})
                self._merge()
                self.stamp = None
                return
            self.stamp = stamp
            try:
                self._load()
                self.error = None
            except sqlite3.Error as e:
                self.error = f'could not read the footage index: {e}'

    def _trip_roots(self):
        roots = {}
        trips = _json(ROOT / 'config' / 'trips.json', {})
        for side in ('public', 'private'):
            for t in trips.get(side, []) if isinstance(trips, dict) else []:
                raws = t.get('raws')
                if isinstance(raws, str) and raws:
                    roots[t['name']] = Path(raws.replace(COLON, ':'))
        return roots

    @staticmethod
    def _trip_dates():
        """slug → (first, last) day the site's trip covers, widened by DATE_SLACK days."""
        out = {}
        for t in _json(ROOT / 'web' / 'trips' / 'index.json', {}).get('trips', []):
            d = t.get('dates') or {}
            try:
                a = dt.date.fromisoformat(d['start'][:10]) - dt.timedelta(days=DATE_SLACK)
                b = dt.date.fromisoformat(d['end'][:10]) + dt.timedelta(days=DATE_SLACK)
            except (KeyError, TypeError, ValueError):
                continue
            out[t['id']] = (a, b)
        return out

    def _old_proxies(self):
        """mac path → the old video browser's clip id, for those whose proxy / poster is on disk."""
        if not self.media_dir or not self.media_dir.is_dir():
            return {}, set()
        try:
            names = set(os.listdir(self.media_dir))
        except OSError:
            return {}, set()
        ids = {}
        for c in _json(OLD_INDEX, {}).get('clips', []):
            if c.get('path') and c.get('id'):
                ids[c['path']] = c['id']
        return ids, names

    def _load(self):
        c = self.conn()
        roots = self._trip_roots()
        spans = self._trip_dates()
        tokens = roof_tokens()
        old_ids, old_names = self._old_proxies()
        thumbs = {}
        # counted from the tables' indexes (every row carries its JPEG; asking for that reads the whole blob table)
        for cid, n in c.execute('select clip_id, count(*) from frames group by clip_id'):
            thumbs[cid] = ('frames', n)
        for cid, n in c.execute('select clip_id, count(*) from shots group by clip_id'):
            thumbs.setdefault(cid, ('shots', n))
        cols = ['id', 'rel', 'folders', 'name', 'device', 'duration', 'w', 'h', 'rotation', 'orientation', 'fps',
                'codec', 'size', 'created', 'lat', 'lon', 'trip', 'privacy', 'privacy_reason', 'model', 'province',
                'place']
        have = {r[1] for r in c.execute('pragma table_info(clips)')}
        sel = ', '.join(x if x in have else f'null as {x}' for x in cols)
        rows = [dict(zip(cols, r)) for r in c.execute(f'select {sel} from clips')]

        # the hours to add to a clip's UTC time for its local day: its own longitude, else its trip's usual one
        trip_tz = {}
        for r in rows:
            if r['lon'] is not None and r['trip']:
                trip_tz.setdefault(r['trip'], []).append(round(r['lon'] / 15))
        trip_tz = {k: sorted(v)[len(v) // 2] for k, v in trip_tz.items()}

        clips, by_trip, by_page = {}, {}, {}
        for r in rows:
            rel = (r['rel'] or '').replace(COLON, ':')
            path = self.share / rel
            names = [n for n in (r['trip'] or '').split(' / ') if n]
            slugs = [slugify(n) for n in names]
            root = next((roots[n] for n in names if n in roots), None)
            try:
                sub = list(path.relative_to(root).parts[:-1]) if root else None
            except ValueError:
                sub = None
            if sub is None:
                try:
                    sub = [f.replace(COLON, ':') for f in json.loads(r['folders'] or '[]')][-2:]
                except ValueError:
                    sub = []
            day = next((f for f in sub if DAY_RE.match(f)), None)
            place = next((f for f in sub if f.strip().lower() not in GENERIC and not DAY_RE.match(f)), None)
            when = _when(r['created'])
            tz = round(r['lon'] / 15) if r['lon'] is not None else trip_tz.get(r['trip'], 0)
            local = when + dt.timedelta(hours=tz) if when else None
            # a camera clock far off (a 2016 date on a 2024 trip) says nothing about the day: no date then
            clock_off = bool(local and slugs and all(
                s in spans and not spans[s][0] <= local.date() <= spans[s][1] for s in slugs))
            w, h = r['w'] or 0, r['h'] or 0
            if abs(int(r['rotation'] or 0)) % 180 == 90:
                w, h = h, w
            if r['orientation'] == 'portrait' and w > h or r['orientation'] == 'landscape' and h > w:
                w, h = h, w
            ext = path.suffix.lower()
            vb = old_ids.get(str(path))
            proxy = bool(vb and f'{vb}.mp4' in old_names)
            playable = ext in PLAYABLE and (r['codec'] or '').lower() in PLAYABLE_CODECS
            thumb = thumbs.get(r['id'])
            clip = {
                'id': r['id'], 'name': r['name'] or path.name, 'device': r['device'] or 'other',
                'dur': round(r['duration'] or 0, 2), 'w': w, 'h': h, 'ar': round(w / h, 4) if w and h else None,
                'fps': r['fps'], 'codec': r['codec'], 'size': r['size'], 'model': r['model'],
                'time': local.strftime('%Y-%m-%dT%H:%M:%S') if local and not clock_off else None,
                'date': local.strftime('%Y-%m-%d') if local and not clock_off else None,
                'clock_off': clock_off or None,
                'day': day, 'folder': day or place or '', 'sub': ' / '.join(sub),
                'trips': slugs, 'lat': r['lat'], 'lon': r['lon'],
                'province': r['province'], 'place': r['place'],
                'private': r['privacy'] != 'public', 'why': r['privacy_reason'],
                'play': 'proxy' if proxy else 'source' if playable else 'live',
                'thumbs': thumb[1] if thumb else 0,
                'pages': match_pages(sub, slugs, tokens) if sub else [],
                '_path': str(path), '_vb': vb, '_thumbs': thumb[0] if thumb else None,
                '_sort': local.isoformat() if local else '9999',
            }
            clips[r['id']] = clip
            for s in slugs:
                by_trip.setdefault(s, []).append(clip)
            for k in clip['pages']:
                by_page.setdefault(k, []).append(clip)
        self.idx = (clips, by_trip, by_page)
        self._attach_clean()
        self._merge()

    def _merge(self):
        """The index's clips plus the unindexed ones of trips the index has nothing for."""
        clips, by_trip, by_page = self.idx
        clips = dict(clips)
        by_trip = {k: list(v) for k, v in by_trip.items()}
        by_page = {k: list(v) for k, v in by_page.items()}
        for c in self.loose:
            if any(s in self.idx[1] for s in c['trips']):
                continue
            clips[c['id']] = c
            for s in c['trips']:
                by_trip.setdefault(s, []).append(c)
            for k in c['pages']:
                by_page.setdefault(k, []).append(c)
        for lst in list(by_trip.values()) + list(by_page.values()):
            lst.sort(key=lambda x: (x['_sort'], x['name']))
        self.clips, self.by_trip, self.by_page = clips, by_trip, by_page

    # ── footage the index does not cover, read from the drive ──
    @staticmethod
    def _trip_info():
        """trip name → (folder on the drive, hours east of UTC from its fallback location)."""
        out = {}
        trips = _json(ROOT / 'config' / 'trips.json', {})
        for side in ('public', 'private'):
            for t in trips.get(side, []) if isinstance(trips, dict) else []:
                raws = t.get('raws')
                if not (isinstance(raws, str) and raws):
                    continue
                fb = str((t.get('options') or {}).get('fallback_location') or '')
                try:
                    tz = round(float(fb.split(',')[1]) / 15)
                except (IndexError, ValueError):
                    tz = 0
                out[t['name']] = (Path(raws.replace(COLON, ':')), tz)
        return out

    @staticmethod
    def _page_candidates():
        """site trip slug → [(page key, title, roster tokens)] for every building page with photos from that trip."""
        toks = {}
        for t, key, _only, _coll in roof_tokens():
            toks.setdefault(key, []).append(t)
        out = {}
        for coll, fname in (('rooftopping', 'rooftopping.json'), ('china', 'china.all.json')):
            for tile in _json(ROOT / 'web' / 'collections' / fname, {}).get('tiles', []):
                if tile.get('id') != 'roofs':
                    continue
                subs = (tile.get('subtiles') or []) + [s for sec in tile.get('sections') or []
                                                         for s in sec.get('subtiles') or []]
                for s in subs:
                    key = f"{coll}/roofs/{s['id']}"
                    for slug in {p.get('trip') for p in s.get('photos') or []}:
                        out.setdefault(slug, []).append((key, s.get('title') or '', toks.get(key, [])))
        return out

    def _unindexed_clips(self):
        info = self._trip_info()
        spans = self._trip_dates()
        tokens = roof_tokens()
        cands = self._page_candidates()
        public = {t['id']: t.get('public', False)
                  for t in _json(ROOT / 'web' / 'trips' / 'index.json', {}).get('trips', [])}
        out = []
        for path_s, e in self.unindexed.items():
            pr = e.get('probe')
            if not pr:
                continue
            path = Path(path_s)
            names = self._owners(path, [n for n in e.get('trips') or [] if n in info], info)
            if not names:
                continue
            slugs = [slugify(n) for n in names]
            root, tz = info[names[0]]
            try:
                sub = list(path.relative_to(root).parts[:-1])
            except ValueError:
                sub = []
            day = next((f for f in sub if DAY_RE.match(f)), None)
            place = next((f for f in sub if f.strip().lower() not in GENERIC and not DAY_RE.match(f)), None)
            when = _when(pr.get('created'))
            local = when + dt.timedelta(hours=tz) if when else None
            clock_off = bool(local and all(
                s in spans and not spans[s][0] <= local.date() <= spans[s][1] for s in slugs))
            w, h = pr.get('w') or 0, pr.get('h') or 0
            if abs(int(pr.get('rotation') or 0)) % 180 == 90:
                w, h = h, w
            pages = match_pages(sub, slugs, tokens) if sub else []
            if not pages:
                hit = match_name(path.stem, [c for s in slugs for c in cands.get(s, [])])
                pages = [hit] if hit else []
            playable = path.suffix.lower() in PLAYABLE and (pr.get('codec') or '').lower() in PLAYABLE_CODECS
            out.append({
                'id': 'nas-' + hashlib.sha1(path_s.encode()).hexdigest()[:12], 'name': path.name,
                'device': pr.get('device') or 'other', 'dur': round(pr.get('duration') or 0, 2), 'w': w, 'h': h,
                'ar': round(w / h, 4) if w and h else None, 'fps': pr.get('fps'), 'codec': pr.get('codec'),
                'size': e.get('size'), 'model': pr.get('model'),
                'time': local.strftime('%Y-%m-%dT%H:%M:%S') if local and not clock_off else None,
                'date': local.strftime('%Y-%m-%d') if local and not clock_off else None,
                'clock_off': clock_off or None, 'day': day, 'folder': day or place or '', 'sub': ' / '.join(sub),
                'trips': slugs, 'lat': None, 'lon': None, 'province': None, 'place': None,
                'private': not any(public.get(s) for s in slugs), 'why': 'trip', 'unindexed': True,
                'play': 'source' if playable else 'live', 'thumbs': 0, 'pages': pages,
                '_path': path_s, '_vb': None, '_thumbs': None,
                '_sort': local.isoformat() if local and not clock_off else '9999',
            })
        return out

    @staticmethod
    def _owners(path, names, info):
        """The trips a file belongs to: those whose folder is the most specific one holding it (a trip filed under
        a whole year's folder doesn't also claim another trip's own folder inside it)."""
        def depth(n):
            try:
                path.relative_to(info[n][0])
                return len(info[n][0].parts)
            except ValueError:
                return -1
        best = max((depth(n) for n in names), default=-1)
        return [n for n in names if depth(n) == best and best >= 0]

    def _save_unindexed(self):
        UNINDEXED_CACHE.parent.mkdir(parents=True, exist_ok=True)
        tmp = UNINDEXED_CACHE.with_suffix('.tmp')
        tmp.write_text(json.dumps({'files': self.unindexed}))
        tmp.replace(UNINDEXED_CACHE)

    def _refresh_loose(self):
        loose = self._unindexed_clips()
        with self.lock:
            self.loose = loose
            self._merge()

    def scan_unindexed(self, echo=lambda *a: None):
        """List and probe the footage of the trips before UNINDEXED_BEFORE that the index has nothing for, newest
        trip first. Reads the drive only; the facts go to local_videos/. Run in a background thread by the server."""
        with self.lock:
            indexed = set(self.idx[1])
        found, scanned = {}, set()
        info = sorted(self._trip_info().items(), key=lambda kv: kv[0], reverse=True)
        self.loose_state['scanning'] = True
        for name, (root, _tz) in info:
            m = re.match(r'(\d{4})', name)
            if not m or int(m.group(1)) >= UNINDEXED_BEFORE or slugify(name) in indexed or not root.is_dir():
                continue
            scanned.add(name)
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [d for d in dirnames if not d.startswith('.')]
                for f in filenames:
                    if f.startswith('.') or Path(f).suffix.lower() not in VIDEO_EXTS:
                        continue
                    p = os.path.join(dirpath, f)
                    try:
                        st = os.stat(p)
                    except OSError:
                        continue
                    found.setdefault(p, [st.st_size, int(st.st_mtime), []])[2].append(name)
        self.loose_state['files'] = len(found)
        echo(f'unindexed footage: {len(found)} files in {len(scanned)} trips')
        done = 0
        for p, (size, mtime, names) in found.items():
            e = self.unindexed.get(p)
            if not (e and e.get('size') == size and e.get('mtime') == mtime and 'probe' in e):
                self.unindexed[p] = {'size': size, 'mtime': mtime, 'trips': names, 'probe': probe(p)}
                done += 1
                if done % 25 == 0:
                    self._save_unindexed()
                    self._refresh_loose()
                    echo(f'  probed {done}')
            else:
                e['trips'] = names
            self.loose_state['probed'] += 1
        for p in [p for p, e in self.unindexed.items()
                  if p not in found and set(e.get('trips') or []) <= scanned]:
            del self.unindexed[p]          # gone from a folder that was just read
        self._save_unindexed()
        self._refresh_loose()
        self.loose_state['scanning'] = False
        echo(f'unindexed footage: {len(self.loose)} clips ({done} newly probed)')

    # ── answers ──
    @staticmethod
    def public(clip):
        return {k: v for k, v in clip.items() if not k.startswith('_')}

    def clip(self, cid):
        """One clip with its original's path ('path'), or None."""
        self.fresh()
        c = self.clips.get(cid)
        if not c:
            return None
        out = self.public(c)
        out['path'] = c['_path']
        return out

    def status(self):
        self.fresh()
        return {'ok': not self.error and bool(self.clips), 'error': self.error, 'clips': len(self.clips),
                'trips': len(self.by_trip), 'pages': len(self.by_page), 'db': str(self.db),
                'share': self.share.is_dir(), 'clean': dict(self.clean_state), 'unindexed': dict(self.loose_state, clips=len(self.loose))}

    def trip(self, slug):
        self.fresh()
        return [self.public(c) for c in self.by_trip.get(slug, [])]

    def page(self, key):
        self.fresh()
        return [self.public(c) for c in self.by_page.get(key, [])]

    def thumb(self, cid, n=None):
        """JPEG bytes of the clip's n-th index frame (None: the poster frame), or None."""
        c = self.clips.get(cid)
        if not c or not c['_thumbs']:
            return None
        con = self.conn()
        if c['_thumbs'] == 'shots' and n is None:
            row = con.execute('select jpeg from shots where clip_id=? and jpeg is not null '
                              'order by coalesce(score, 0) desc, idx limit 1', (cid,)).fetchone()
            return row[0] if row else None
        if n is None:
            n = c['thumbs'] // 2
        table = 'frames' if c['_thumbs'] == 'frames' else 'shots'
        row = con.execute(f'select jpeg from {table} where clip_id=? and jpeg is not null order by idx '
                          'limit 1 offset ?', (cid, max(0, min(int(n), c['thumbs'] - 1)))).fetchone()
        return row[0] if row else None

    def poster_between(self, cid, a, b):
        """JPEG bytes of a frame between two seconds of a clip: the index's when it has one there, else one cut from
        the small proxy or the original (kept in local_videos/)."""
        c = self.clips.get(cid)
        if not c or b <= a:
            return None
        mid = (a + b) / 2
        if c['_thumbs'] == 'shots':
            r = self.conn().execute('select jpeg from shots where clip_id=? and jpeg is not null and (t0 + t1) / 2 '
                                    'between ? and ? order by abs((t0 + t1) / 2 - ?) limit 1',
                                    (cid, a, b, mid)).fetchone()
            if r:
                return r[0]
        return self._cut_frame(cid, mid, POSTER_CACHE / f'{cid}_{round(mid * 10)}.jpg')

    def _cut_frame(self, cid, at, cached):
        """One frame of a clip as a small JPEG, kept at `cached`."""
        if cached.is_file():
            return cached.read_bytes()
        src = self.play_path(cid)
        if not src or not shutil.which('ffmpeg'):
            return None
        POSTER_CACHE.mkdir(parents=True, exist_ok=True)
        tmp = cached.with_suffix(f'.{threading.get_ident()}.tmp.jpg')
        with POSTER_SLOTS:
            if cached.is_file():
                return cached.read_bytes()
            r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{at:.2f}', '-i', str(src), '-frames:v', '1',
                                '-vf', 'scale=480:-2', '-q:v', '4', str(tmp)], capture_output=True, timeout=60)
        if r.returncode or not tmp.is_file():
            return None
        tmp.replace(cached)
        return cached.read_bytes()

    def poster(self, cid):
        """JPEG bytes for the clip's poster: the index's frame, the old browser's poster, or one cut now."""
        b = self.thumb(cid)
        if b:
            return b
        c = self.clips.get(cid)
        if not c:
            return None
        if c['_vb'] and self.media_dir:
            p = self.media_dir / f"{c['_vb']}.jpg"
            if p.is_file():
                return p.read_bytes()
        # an unindexed clip has no chosen frame: a quarter in (the first second is often black or the ground)
        at = min(30.0, (c['dur'] or 0) / 4) if c.get('unindexed') else min(1.0, (c['dur'] or 0) / 2)
        return self._cut_frame(cid, at, POSTER_CACHE / f'{cid}.jpg')

    def play_path(self, cid, original=False):
        c = self.clips.get(cid)
        if not c:
            return None
        if not original and c['play'] == 'proxy' and self.media_dir:
            p = self.media_dir / f"{c['_vb']}.mp4"
            if p.is_file():
                return p
        p = Path(c['_path'])
        return p if p.is_file() else None


def parse_range(header, size):
    """('full', 0, size-1) | ('part', first, last) | ('bad', 0, 0), as reels_local.parse_range."""
    if not header or not header.startswith('bytes=') or ',' in header:
        return 'full', 0, size - 1
    a, _, b = header[6:].strip().partition('-')
    try:
        if a == '':
            n = int(b)
            if n <= 0:
                return 'bad', 0, 0
            first, last = max(size - n, 0), size - 1
        else:
            first = int(a)
            last = min(int(b), size - 1) if b else size - 1
    except ValueError:
        return 'full', 0, size - 1
    if first < 0 or first >= size or last < first:
        return 'bad', 0, 0
    return 'part', first, last


LIB = None


class Handler(BaseHTTPRequestHandler):
    server_version = 'footage_local/1'
    protocol_version = 'HTTP/1.1'

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin') or '*')
        self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Range')
        self.send_header('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
        self.send_header('Access-Control-Allow-Private-Network', 'true')

    def _send(self, code, body, ctype, cache='no-store'):
        self.send_response(code)
        self._cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Cache-Control', cache)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _json(self, code, data):
        self._send(code, json.dumps(data, ensure_ascii=False).encode(), 'application/json; charset=utf-8')

    def _local_host(self):
        return self.headers.get('Host', '').rsplit(':', 1)[0] in ('127.0.0.1', 'localhost')

    def _page_on_this_mac(self):
        origin = self.headers.get('Origin')
        if not origin:
            return True
        host = origin.split('://', 1)[-1].split('/', 1)[0].rsplit(':', 1)[0]
        return host in ('localhost', '127.0.0.1', '[::1]')

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self._local_host():
            return self._json(404, {'error': 'not found'})
        url = urlparse(self.path)
        parts = [unquote(p) for p in url.path.strip('/').split('/')]
        if parts[:1] != ['footage'] or len(parts) < 2:
            return self._json(404, {'error': 'not found'})
        what, rest = parts[1], parts[2:]
        try:
            if what == 'status':
                return self._json(200, LIB.status())
            if what == 'trip' and len(rest) == 1:
                return self._json(200, {'trip': rest[0], 'clips': LIB.trip(rest[0]), 'error': LIB.error})
            if what == 'page' and len(rest) == 3:
                key = '/'.join(rest)
                return self._json(200, {'page': key, 'clips': LIB.page(key), 'error': LIB.error})
            if what == 'clip' and len(rest) == 1:
                c = LIB.clip(rest[0])
                return self._json(200, c) if c else self._json(404, {'error': 'no such clip'})
            if what == 'poster' and len(rest) == 1:
                q = parse_qs(url.query)
                span = [q.get(k, [''])[0] for k in 'ab']
                b = (LIB.poster_between(rest[0], *map(float, span))
                     if all(re.fullmatch(r'\d+(\.\d+)?', x) for x in span) else LIB.poster(rest[0]))
                return (self._send(200, b, 'image/jpeg', 'max-age=86400') if b
                        else self._json(404, {'error': 'no poster'}))
            if what == 'thumb' and len(rest) == 2 and rest[1].isdigit():
                b = LIB.thumb(rest[0], int(rest[1]))
                return (self._send(200, b, 'image/jpeg', 'max-age=86400') if b
                        else self._json(404, {'error': 'no frame'}))
            if what in ('play', 'source') and len(rest) == 1:
                p = LIB.play_path(rest[0], original=what == 'source')
                return self._stream(p) if p else self._json(404, {'error': 'the file is not there (drive mounted?)'})
            if what == 'live' and len(rest) == 1:
                t = parse_qs(url.query).get('t', ['0'])[0]
                return self._live(rest[0], float(t) if re.fullmatch(r'\d+(\.\d+)?', t) else 0.0)
        except (BrokenPipeError, ConnectionResetError):
            return None
        return self._json(404, {'error': 'not found'})

    def do_POST(self):
        if not self._local_host() or not self._page_on_this_mac():
            return self._json(404, {'error': 'not found'})
        parts = [unquote(p) for p in urlparse(self.path).path.strip('/').split('/')]
        if parts == ['footage', 'resolve']:
            return self._resolve()
        if parts[:2] == ['footage', 'reveal'] and len(parts) == 3:
            c = LIB.clip(parts[2])
            if not c or not Path(c['path']).exists():
                return self._json(404, {'error': 'the file is not there (drive mounted?)'})
            subprocess.Popen(['open', '-R', c['path']])
            return self._json(200, {'ok': True})
        return self._json(404, {'error': 'not found'})

    def _resolve(self):
        """A reel draft (the post object, JSON body) → its Resolve timeline (tools/reel_resolve.py), shown in Finder."""
        try:
            n = int(self.headers.get('Content-Length') or 0)
            post = json.loads(self.rfile.read(n) if 0 < n <= 2_000_000 else b'null')
        except (ValueError, OSError):
            post = None
        if not isinstance(post, dict):
            return self._json(400, {'error': 'send the reel draft as JSON'})
        import reel_resolve

        def resolve_clip(ref):
            c = LIB.clip(video_ref_id(ref) or '')
            if not c:
                return None, 'no longer in the footage index'
            return (c['path'], None) if Path(c['path']).is_file() else (None, 'the original is not there (drive?)')
        try:
            out = reel_resolve.export(post, resolve_clip)
        except ValueError as e:
            return self._json(422, {'error': str(e)})
        subprocess.Popen(['open', '-R', out['path']])
        return self._json(200, out)

    def _stream(self, path):
        size = path.stat().st_size
        kind, first, last = parse_range(self.headers.get('Range'), size)
        if kind == 'bad':
            self.send_response(416)
            self._cors()
            self.send_header('Content-Range', f'bytes */{size}')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        ctype = 'video/mp4' if path.suffix.lower() in PLAYABLE else (mimetypes.guess_type(path.name)[0]
                                                                      or 'application/octet-stream')
        self.send_response(206 if kind == 'part' else 200)
        self._cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(last - first + 1))
        if kind == 'part':
            self.send_header('Content-Range', f'bytes {first}-{last}/{size}')
        self.end_headers()
        if self.command == 'HEAD':
            return
        with open(path, 'rb') as f:
            f.seek(first)
            left = last - first + 1
            while left > 0:
                chunk = f.read(min(1 << 20, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def _live(self, cid, t):
        c = LIB.clip(cid)
        if not c or not Path(c['path']).is_file():
            return self._json(404, {'error': 'the file is not there (drive mounted?)'})
        if not shutil.which('ffmpeg'):
            return self._json(500, {'error': 'ffmpeg not found (brew install ffmpeg)'})
        cmd = ['ffmpeg', '-v', 'error', '-ss', f'{t:.2f}', '-i', c['path'], '-map', '0:v:0', '-map', '0:a:0?',
               '-vf', 'scale=-2:720', '-c:v', 'h264_videotoolbox', '-b:v', '5M', '-c:a', 'aac', '-b:a', '128k',
               '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1']
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.send_response(200)
        self._cors()
        self.send_header('Content-Type', 'video/mp4')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True
        try:
            while True:
                chunk = proc.stdout.read(1 << 16)
                if not chunk:
                    break
                self.wfile.write(chunk)
        finally:
            proc.kill()
            proc.wait()

    def log_message(self, fmt, *args):
        if os.environ.get('FOOTAGE_LOG'):
            sys.stderr.write('footage_local: ' + (fmt % args) + '\n')


def main(argv):
    global LIB
    if argv[:1] == ['scan-unindexed']:
        lib = Library()
        lib.scan_unindexed(echo=print)
        return 0
    if argv[:1] == ['stats']:
        lib = Library()
        st = lib.status()
        print(json.dumps(st, indent=1))
        top = sorted(lib.by_trip.items(), key=lambda kv: -len(kv[1]))[:12]
        for slug, lst in top:
            print(f'  {len(lst):5d}  {slug}')
        print(f'  building pages: {len(lib.by_page)}; clips on one: '
              f'{sum(1 for c in lib.clips.values() if c["pages"])}')
        return 0
    port = int(argv[argv.index('--port') + 1]) if '--port' in argv else DEFAULT_PORT
    try:
        srv = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    except OSError as e:
        print(f'footage_local: port {port} busy ({e}); already running?')
        return 0
    srv.daemon_threads = True
    LIB = Library()
    threading.Thread(target=LIB.scan_unindexed, daemon=True).start()
    threading.Thread(target=LIB.keep_clean, daemon=True).start()
    st = LIB.status()
    print(f"footage_local: http://127.0.0.1:{port} ({st['clips']} clips" +
          (f"; {st['error']}" if st['error'] else '') + ')')
    srv.serve_forever()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
