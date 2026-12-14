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
    GET  /footage/poster/<id>            its poster frame (JPEG): the index's frames, else the old video browser's
                                         poster, else one frame cut from the file (cached in local_videos/)
    GET  /footage/thumb/<id>/<n>         its n-th index frame, for scrubbing on hover
    GET/HEAD /footage/play/<id>          the clip to watch, with Range: the old video browser's small proxy when
                                         there is one, else the original file
    GET/HEAD /footage/source/<id>        always the original file, with Range
    GET  /footage/live/<id>?t=<s>        the original as a live 720p H.264 stream from t seconds (for files a browser
                                         cannot play: GoPro .360, odd codecs); fragmented MP4, no seeking
    POST /footage/reveal/<id>            show the original in Finder (only from a page on this Mac)

Listens on 127.0.0.1 only (8792 by default; serve.sh starts it). Everything it serves is read from the index, the
drive or local_videos/; it never writes to the drive.

From other tools (./post.py pull): Library().clip(id) → the clip with its original's path ('path'), and
video_ref_id(ref) → the clip id of a post draft's video item ({trip, id: "video:<clip id>"}) or None.

Settings (all optional) in config/video_browse.json: "footage_db" (the index, default the SSD's copy), "share" (where
the drive is mounted, default /Volumes/RYAN), "media_dir" (the old video browser's proxies).
"""
import datetime as dt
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


def slugify(name):
    """build_collections.slugify: a trip's site id from its name."""
    return re.sub(r'[^a-z0-9]+', '-', (name or '').lower()).strip('-')


def video_ref_id(ref):
    """The clip id of a post draft's video item, else None."""
    i = (ref or {}).get('id') or ''
    return i[len(VIDEO_PREFIX):] if isinstance(i, str) and i.startswith(VIDEO_PREFIX) else None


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

    def load(self):
        with self.lock:
            self.checked = time.time()
            stamp = self._file_stamp()
            if stamp is None:
                self.error = f'the footage index is not there ({self.db}): is the SSD connected?'
                self.clips, self.by_trip, self.by_page = {}, {}, {}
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
        for lst in list(by_trip.values()) + list(by_page.values()):
            lst.sort(key=lambda x: (x['_sort'], x['name']))
        self.clips, self.by_trip, self.by_page = clips, by_trip, by_page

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
                'share': self.share.is_dir()}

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
        cached = POSTER_CACHE / f'{cid}.jpg'
        if cached.is_file():
            return cached.read_bytes()
        if not shutil.which('ffmpeg') or not Path(c['_path']).is_file():
            return None
        POSTER_CACHE.mkdir(parents=True, exist_ok=True)
        tmp = cached.with_suffix('.tmp.jpg')
        at = min(1.0, (c['dur'] or 0) / 2)
        r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{at:.2f}', '-i', c['_path'], '-frames:v', '1',
                            '-vf', 'scale=480:-2', '-q:v', '4', str(tmp)], capture_output=True, timeout=60)
        if r.returncode or not tmp.is_file():
            return None
        tmp.replace(cached)
        return cached.read_bytes()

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
                b = LIB.poster(rest[0])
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
        if parts[:2] == ['footage', 'reveal'] and len(parts) == 3:
            c = LIB.clip(parts[2])
            if not c or not Path(c['path']).exists():
                return self._json(404, {'error': 'the file is not there (drive mounted?)'})
            subprocess.Popen(['open', '-R', c['path']])
            return self._json(200, {'ok': True})
        return self._json(404, {'error': 'not found'})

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
    st = LIB.status()
    print(f"footage_local: http://127.0.0.1:{port} ({st['clips']} clips" +
          (f"; {st['error']}" if st['error'] else '') + ')')
    srv.serve_forever()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
