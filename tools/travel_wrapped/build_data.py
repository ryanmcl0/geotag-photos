#!/usr/bin/env python3
"""Turn a route spec into data.json for the animation.

The spec (config/travel_wrapped_<year>.json) lists the flights and,
for the version that also shows the ground travel, the legs between them. This
script resolves each leg into a timed line that follows the real roads:

  gpx      recorded tracks, merged in time order
  geojson  an already merged track without times (dates come from timed fixes)
  route    road shape between waypoints, for stretches without a track
  line     points used as they are (a ferry crossing)

Holes in a recorded track are filled with the road between the two sides, going
through any timed fixes (or `via` points in the spec) from in between. Road shapes
come from the public OSRM server and are cached.

    python3 tools/travel_wrapped/build_data.py <year>

Writes .cache/travel_wrapped/<year>/data.json.
"""
import bisect
import glob
import hashlib
import json
import math
import re
import sys
import urllib.request
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OSRM = 'https://router.project-osrm.org/route/v1/driving/{}?overview=full&geometries=geojson'
KM_PER_RAD = 6371.0


def hav(a, b):
    p1, p2 = math.radians(a[1]), math.radians(b[1])
    dl = math.radians(b[0] - a[0])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * KM_PER_RAD * math.asin(min(1, math.sqrt(h)))


def length(p):
    return sum(hav(p[i], p[i + 1]) for i in range(len(p) - 1))


def local(s):
    """Local wall time as a pseudo-epoch; the whole video runs on local dates."""
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc).timestamp()


def day(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime('%d %b')


class Builder:
    def __init__(self, spec, cache):
        self.spec, self.cache = spec, cache
        self.base = Path(spec.get('base', '/'))
        (cache / 'osrm').mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------- sources
    def road(self, wps):
        q = ';'.join(f'{round(p[0], 3)},{round(p[1], 3)}' for p in wps)
        f = self.cache / 'osrm' / (hashlib.md5(q.encode()).hexdigest() + '.json')
        if not f.exists():
            req = urllib.request.Request(OSRM.format(q), headers={'User-Agent': 'route-animation/1.0'})
            f.write_bytes(urllib.request.urlopen(req, timeout=60).read())
        return [tuple(c) for c in json.loads(f.read_text())['routes'][0]['geometry']['coordinates']]

    @staticmethod
    def spread(pts, t0, t1):
        """Put times on an untimed line, by distance."""
        cum = [0]
        for a, b in zip(pts, pts[1:]):
            cum.append(cum[-1] + hav(a, b))
        total = cum[-1] or 1
        return [(p[0], p[1], t0 + (t1 - t0) * c / total) for p, c in zip(pts, cum)]

    def src_route(self, s):
        out = []
        w = [(p[1], p[0], local(p[2])) for p in s['route']]
        for a, b in zip(w, w[1:]):
            out += self.spread(self.road([a, b]), a[2], b[2])
        return out

    def src_line(self, s):
        return self.spread([(p[1], p[0]) for p in s['line']], local(s['from']), local(s['to']))

    def src_gpx(self, s, fixes):
        pts = []
        for pattern in s['gpx']:
            files = sorted(glob.glob(str(self.base / pattern)))
            if not files:
                raise SystemExit(f'no GPX matches {pattern} (is the drive mounted?)')
            for f in files:
                text = Path(f).read_text(errors='ignore')
                for a, b, c in re.findall(r'<trkpt[^>]*?lat="([-\d.]+)"[^>]*?lon="([-\d.]+)"[^>]*>(.*?)</trkpt>',
                                          text, re.S):
                    m = re.search(r'<time>(.*?)</time>', c)
                    if m:
                        t = datetime.fromisoformat(m.group(1).replace('Z', '+00:00')).timestamp()
                        pts.append((float(b), float(a), t + s['tz'] * 3600))
        pts.sort(key=lambda p: p[2])
        fixes = sorted(fixes + [(v[1], v[0], local(v[2])) for v in s.get('via', [])], key=lambda x: x[2])
        return self.fill(self.despike(pts), s.get('gap', 2.5), fixes)

    def src_geojson(self, s, fixes):
        line = [tuple(c[:2]) for f in json.loads((ROOT / s['geojson']).read_text())['features']
                for c in f['geometry']['coordinates']]
        t0, t1 = local(s['from']), local(s['to'])
        anchors = [(0, t0)] + self.align(line, [f for f in fixes if t0 < f[2] < t1]) + [(len(line) - 1, t1)]
        out, k = [], 0
        for i, p in enumerate(line):
            while k < len(anchors) - 2 and anchors[k + 1][0] <= i:
                k += 1
            (i0, a), (i1, b) = anchors[k], anchors[k + 1]
            out.append((p[0], p[1], a + (b - a) * (0 if i1 == i0 else min(1, (i - i0) / (i1 - i0)))))
        print(f'   dated by {len(anchors) - 2} fixes')
        return self.fill(out, s.get('gap', 4), [])

    # ------------------------------------------------------------- helpers
    @staticmethod
    def align(line, fixes, near=1.5):
        """Match timed fixes to a line both in time order and along-route order:
        the longest increasing run, so out-and-back roads don't confuse it."""
        thin, last = [], None
        for f in fixes:
            if last is None or f[2] - last > 1800:
                thin.append(f)
                last = f[2]
        tails, nodes = [], []           # tails: smallest end index per run length
        for f in thin:
            c = [i for i, p in enumerate(line) if abs(p[1] - f[1]) < .02 and hav(p, f) < near]
            c = [i for n, i in enumerate(c) if n == 0 or i - c[n - 1] > 3]
            for i in reversed(c):
                k = bisect.bisect_left([n[0] for n in tails], i)
                node = (i, f[2], tails[k - 1] if k else None)
                if k == len(tails):
                    tails.append(node)
                else:
                    tails[k] = node
        n = tails[-1] if tails else None
        while n:
            nodes.append((n[0], n[1]))
            n = n[2]
        return nodes[::-1]

    @staticmethod
    def despike(p):
        o = []
        for i, x in enumerate(p):
            if o and i < len(p) - 1:
                a, b = o[-1], p[i + 1]
                if hav(a, x) > .5 and hav(x, b) > .5 and hav(a, b) < .35 * min(hav(a, x), hav(x, b)):
                    continue
            o.append(x)
        return o

    def fill(self, p, gap, fixes):
        o, n, added = [p[0]], 0, 0
        for a, b in zip(p, p[1:]):
            g = hav(a, b)
            if g > gap:
                via, last = [], a
                for f in fixes:
                    if a[2] < f[2] < b[2] and hav(last, f) > 4 and hav(f, b) > 4:
                        via.append(f)
                        last = f
                r = self.road([a, *via, b])
                direct = length([a, *via, b])
                if length(r) < 2.6 * direct + 3:      # otherwise the router took a silly way round
                    o += self.spread(r, a[2], b[2])
                    n, added = n + 1, added + length(r)
            o.append(b)
        if n:
            print(f'   {n} holes filled along the road, {added:.0f} km')
        return o

    @staticmethod
    def simplify(p, tol):
        if len(p) < 3 or not tol:
            return p
        c = math.cos(math.radians(p[len(p) // 2][1]))
        xy = [(q[0] * 111.32 * c, q[1] * 110.57) for q in p]
        keep, todo = {0, len(p) - 1}, [(0, len(p) - 1)]
        while todo:
            i, j = todo.pop()
            (ax, ay), (bx, by) = xy[i], xy[j]
            dx, dy = bx - ax, by - ay
            n, best, k = dx * dx + dy * dy, 0, -1
            for q in range(i + 1, j):
                t = 0 if n == 0 else max(0, min(1, ((xy[q][0] - ax) * dx + (xy[q][1] - ay) * dy) / n))
                d = math.hypot(xy[q][0] - ax - t * dx, xy[q][1] - ay - t * dy)
                if d > best:
                    best, k = d, q
            if best > tol:
                keep.add(k)
                todo += [(i, k), (k, j)]
        return [p[i] for i in sorted(keep)]

    def phone(self, slug):
        """Timed fixes from a local library (positions only)."""
        if not slug:
            return []
        f = ROOT / 'web' / 'phone' / 'trips' / slug / 'manifest.json'
        ph = [p for p in json.loads(f.read_text())['photos']
              if p.get('gps_source') == 'exif' and p.get('lat') is not None and p.get('timestamp')]
        return sorted(((p['lon'], p['lat'], local(p['timestamp'][:19])) for p in ph), key=lambda x: x[2])

    # ------------------------------------------------------------- build
    def leg(self, g):
        print(g['id'])
        fixes, parts, track = self.phone(g.get('phone')), [], []
        for part in g.get('parts', []):
            pts = []
            for s in part['sources']:
                if 'gpx' in s:
                    pts += self.src_gpx(s, fixes)
                elif 'geojson' in s:
                    pts += self.src_geojson(s, fixes)
                elif 'route' in s:
                    pts += self.src_route(s)
                else:
                    pts += self.src_line(s)
            track += pts
            slim = self.simplify(pts, part.get('tol', .15))
            print(f"   {part['mode']}: {length(pts):.0f} km, {len(slim)} points, {day(pts[0][2])} to {day(pts[-1][2])}")
            parts.append(dict(mode=part['mode'], km=round(length(pts)), share=part.get('share'),
                              pts=[[round(a, 5), round(b, 5), int(t)] for a, b, t in slim]))
        for s in g.get('stops', []):
            if track:
                off = min(hav((s['lon'], s['lat']), p) for p in track)
                if off > 12:
                    print(f"   !! stop {s['name']} is {off:.0f} km from the track")
        return {**{k: v for k, v in g.items() if k not in ('parts', 'phone')}, 'parts': parts}

    def build(self):
        ap, flights = self.spec['airports'], []
        for f in self.spec['flights']:
            a, b = ap[f['a']], ap[f['b']]
            gc = hav((a['lon'], a['lat']), (b['lon'], b['lat']))
            if f.get('km') and abs(gc - f['km']) > 80:
                print(f"!! {f['a']}-{f['b']}: logged {f['km']} km, airports are {gc:.0f} km apart")
            flights.append({**f, 'km': f.get('km') or round(gc)})
        used = {x for f in flights for x in (f['a'], f['b'])}
        with ProcessPoolExecutor(4) as pool:          # legs are independent; the big tracks take a while
            ground = list(pool.map(self.leg, self.spec.get('ground', [])))
        print(f"{len(flights)} flights, {sum(f['km'] for f in flights):,} km, {len(used)} airports")
        return {**{k: self.spec[k] for k in ('year', 'countries') if k in self.spec},
                'airports': ap, 'flights': flights, 'ground': ground}


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    year = sys.argv[1]
    spec = json.loads((ROOT / 'config' / f'travel_wrapped_{year}.json').read_text())
    cache = ROOT / '.cache' / 'travel_wrapped' / year
    data = Builder(spec, cache).build()
    (cache / 'data.json').write_text(json.dumps(data, ensure_ascii=False))
    print(f"wrote {(cache / 'data.json').relative_to(ROOT)}")


if __name__ == '__main__':
    main()
