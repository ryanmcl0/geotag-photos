#!/usr/bin/env python3
"""Mid-size copies of the photos used as tile covers: hosted-photos/<trip>/medium/<id>.webp.

Cover tiles are 300-750 px wide on the page. The 400 px thumbnail is soft at that size on a sharp screen and
the 2160 px display file is several times too heavy, so pages show the thumbnail at once and swap in this one
(js/photo-load.js). Without one they use the display file, as before.

  python3 tools/make_medium.py                 the covers of Home, Galleries, China and the blogs
                                               (deploy.py runs this; copies no longer used are removed)
  python3 tools/make_medium.py --all           every photo of the public trips, for sharper grids: over 1 GB
                                               more to host, and SHARP_GRIDS in js/photo-load.js to switch on
  python3 tools/make_medium.py --trip SLUG     every photo of one trip
Existing files are kept unless the display file is newer (--force redoes them).
"""
import argparse, json, os, re, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from urllib.parse import unquote

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TRIPS = ROOT / 'web' / 'trips'
HOSTED = ROOT / 'hosted-photos'
LONG_EDGE = 1280
QUALITY = 80


def one(job):
    src, dst, force = job
    try:
        if not force and dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
            return 0
        with Image.open(src) as im:
            im = im.convert('RGB')
            im.thumbnail((LONG_EDGE, LONG_EDGE), Image.LANCZOS)
            tmp = dst.with_suffix('.tmp')
            im.save(tmp, 'WEBP', quality=QUALITY, method=4)
        os.replace(tmp, dst)
        return dst.stat().st_size
    except FileNotFoundError:
        return 0
    except Exception as e:                       # one bad file must not stop the run
        print(f'  ! {src.name}: {e}', file=sys.stderr)
        return 0


def cover_photos():
    """{trip: {photo id}} for every tile cover on Home, Galleries, China (public tiles) and the blog list."""
    out, col = {}, ROOT / 'web' / 'collections'
    add = lambda trip, pid: out.setdefault(trip, set()).add(pid)
    read = lambda name: json.loads((col / name).read_text()) if (col / name).exists() else {}
    for covers in (read('gallery_covers.all.json') or read('gallery_covers.json'), read('site_stats.json').get('covers') or {}):
        for trip, c in covers.items():
            if c.get('id'):
                add(c.get('trip') or trip, c['id'])

    def walk(o):
        if isinstance(o, dict):
            c = o.get('cover')
            if isinstance(c, dict) and c.get('trip') and c.get('id'):
                add(c['trip'], c['id'])
            o = list(o.values())
        for v in o if isinstance(o, list) else ():
            walk(v)
    walk(read('china.json'))
    # a trip without a pinned cover: the pages pick one from its manifest (pickCover in galleries-index.js)
    pinned, every = read('gallery_covers.json'), read('gallery_covers.all.json')
    private = {t['id'] for t in json.loads((TRIPS / 'index.json').read_text())['trips'] if t.get('public') is False}
    for m in TRIPS.glob('*/manifest.json'):
        photos = json.loads(m.read_text()).get('photos') or []
        trip = m.parent.name
        if photos and trip not in pinned and not (trip in private and trip in every):
            pool = [p for p in photos if not p.get('ar') or p['ar'] >= 1.3] or photos
            add(m.parent.name, pool[len(pool) // 2]['id'])
    blogs = ROOT / 'web' / 'blogs.html'
    if blogs.exists():
        for trip, pid in re.findall(r'data-cover="([^/"]+)/display/([^"]+)\.webp"', blogs.read_text()):
            add(trip, unquote(pid))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--trip', action='append')
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--workers', type=int, default=4)
    a = ap.parse_args()

    covers_only = not (a.all or a.trip)
    wanted = {}
    if covers_only:
        wanted = cover_photos()
    else:
        idx = json.loads((TRIPS / 'index.json').read_text())['trips']
        for t in idx:
            if t.get('pending') or (a.trip and t['id'] not in a.trip):
                continue
            if not a.trip and t.get('public') is False:
                continue
            m = json.loads((TRIPS / t['id'] / 'manifest.json').read_text())
            wanted[t['id']] = {p['id'] for p in m.get('photos', [])}

    jobs = []
    for trip, ids in wanted.items():
        if not (HOSTED / trip / 'display').is_dir():
            continue
        out = HOSTED / trip / 'medium'
        out.mkdir(exist_ok=True)
        link = TRIPS / trip / 'medium'              # the local site reads through links, as for display/
        if link.parent.is_dir() and not link.exists():
            link.symlink_to(Path('../../../hosted-photos') / trip / 'medium')
        jobs += [(HOSTED / trip / 'display' / f'{i}.webp', out / f'{i}.webp', a.force) for i in sorted(ids)]
    if covers_only:
        old = [f for f in HOSTED.glob('*/medium/*.webp') if f.stem not in wanted.get(f.parent.parent.name, ())]
        for f in old:
            f.unlink()
        if old:
            print(f'removed {len(old)} copies no longer used as covers')
    print(f'{len(jobs)} photos in {len(wanted)} trips')
    done = made = size = 0
    with ProcessPoolExecutor(a.workers) as pool:
        for n in pool.map(one, jobs, chunksize=8):
            done += 1
            made += bool(n)
            size += n
            if done % 500 == 0:
                print(f'  {done}/{len(jobs)}', flush=True)
    print(f'made {made}, {size / 1e6:.0f} MB')


if __name__ == '__main__':
    main()
