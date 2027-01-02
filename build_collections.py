#!/usr/bin/env python3
"""
Build the "collections" pages (tiles → galleries) from already-processed trips.

Parallels process_all.py: process_all.py places photos on the map; build_collections.py
groups those same (already-compressed, already-hosted) photos into themed galleries —
starting with the China hub. It NEVER touches images; it emits a JSON of photo
references ({trip, id}) that the front-end resolves to the existing R2 / local webp.

The DEFAULT run is derived facets only (roads, bridges geofence, provinces, roofs) —
fast, deterministic, no AI. The CLIP "By Category" pass runs ONLY with --category,
and is cached by file hash: already-classified photos are never re-classified, so
re-running to refresh bridges/provinces never re-pays the CLIP cost. Without
--category, the previous category tile is carried forward unchanged.

Usage:
  ./build_collections.py                 # derived facets only (default; no AI)
  ./build_collections.py --category      # + CLIP "By Category" (cached, local, free)
  ./build_collections.py --force         # ignore the CLIP cache (with --category)
  ./build_collections.py --collection china

Output: web/collections/<id>.json
Config: config/classifications.json  +  the per-facet roster files it points at.
"""

import copy
import hashlib
import json
import re
import sys
import unicodedata
from datetime import datetime
from pathlib import Path

import click

import photo_privacy

ROOT = Path(__file__).parent.resolve()
WEB_TRIPS = ROOT / 'web' / 'trips'
OUT_DIR = ROOT / 'web' / 'collections'
CLASSIFY_CONFIG = ROOT / 'config' / 'classifications.json'
CLIP_CACHE = ROOT / 'config' / '.classify_cache.json'
BRIDGE_VISITS = ROOT / 'config' / 'bridge_visits.json'
BRIDGE_PICKS = ROOT / 'config' / 'bridge_photo_picks.json'
# {trip: {photo id: province}} — hand corrections from tools/province_review_picker.py
# for photos the boundary lookup files under the wrong province.
PROVINCE_OVERRIDES = ROOT / 'config' / 'province_overrides.json'

# A `building` value that opens "Day 12 …" is the day's itinerary, not a building.
DAY_ITINERARY = re.compile(r'^\s*day\s*\d', re.I)

# One user-maintained file controls every tile cover on the site (hub facets,
# heroes, per-province/bridge/roof/road-leg subtiles, landing-page tiles).
# Values are local edit filepaths (or bare stems), resolved by filename.
try:
    TILE_COVERS = json.loads((ROOT / 'config' / 'tile_covers.json').read_text())
except (OSError, json.JSONDecodeError):
    TILE_COVERS = {}


def cover_spec(section: str, key: str, fallback=None):
    v = (TILE_COVERS.get(section) or {}).get(key)
    return v if v else fallback


_EDITS_MAP = None


def trips_for_spec(spec):
    """Filepath → candidate trip slugs via each trip's source edits path (longest
    match wins; a split trip and its -private half share one path) — disambiguates
    stems that exist in multiple trips (e.g. RM104106)."""
    global _EDITS_MAP
    if _EDITS_MAP is None:
        _EDITS_MAP = {}
        for mf in sorted(WEB_TRIPS.glob('*/manifest.json')):
            man = photo_privacy.load_full_manifest(mf.parent)
            src = ((man or {}).get('source') or {}).get('photos_path')
            if src:
                _EDITS_MAP.setdefault(src.rstrip('/'), []).append(mf.parent.name)
    best = None
    for path, slugs in _EDITS_MAP.items():
        if (spec == path or spec.startswith(path + '/')) and (best is None or len(path) > len(best[0])):
            best = (path, slugs)
    return sorted(best[1], key=len) if best else []   # main trip before its -private half

# DataV admin-1 Chinese names → the English names used in the rosters.
PROVINCE_ZH_EN = {
    '北京市': 'Beijing', '天津市': 'Tianjin', '河北省': 'Hebei', '山西省': 'Shanxi',
    '内蒙古自治区': 'Inner Mongolia', '辽宁省': 'Liaoning', '吉林省': 'Jilin',
    '黑龙江省': 'Heilongjiang', '上海市': 'Shanghai', '江苏省': 'Jiangsu', '浙江省': 'Zhejiang',
    '安徽省': 'Anhui', '福建省': 'Fujian', '江西省': 'Jiangxi', '山东省': 'Shandong',
    '河南省': 'Henan', '湖北省': 'Hubei', '湖南省': 'Hunan', '广东省': 'Guangdong',
    '广西壮族自治区': 'Guangxi', '海南省': 'Hainan', '重庆市': 'Chongqing', '四川省': 'Sichuan',
    '贵州省': 'Guizhou', '云南省': 'Yunnan', '西藏自治区': 'Tibet', '陕西省': 'Shaanxi',
    '甘肃省': 'Gansu', '青海省': 'Qinghai', '宁夏回族自治区': 'Ningxia',
    '新疆维吾尔自治区': 'Xinjiang', '台湾省': 'Taiwan',
    '香港特别行政区': 'Hong Kong', '澳门特别行政区': 'Macau',
}


def slugify(name: str) -> str:
    s = re.sub(r'[^a-z0-9]+', '-', name.lower())
    return s.strip('-')


# ---------------------------------------------------------------- geo (point-in-polygon)

def _ring_contains(ring, x, y) -> bool:
    """Ray-casting: is (x=lon, y=lat) inside this ring?"""
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside


def _bbox(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


class ProvinceIndex:
    """Point → province (English name) via the DataV admin-1 boundaries."""

    def __init__(self, geojson_path: Path):
        data = json.loads(geojson_path.read_text())
        self.provinces = []  # (name_en, [polygon...]) where polygon = (ext, [holes], bbox)
        for feat in data.get('features', []):
            name_zh = (feat.get('properties') or {}).get('name')
            name_en = PROVINCE_ZH_EN.get(name_zh)
            geom = feat.get('geometry') or {}
            if not name_en or not geom:
                continue
            polys = []
            gtype = geom.get('type')
            coords = geom.get('coordinates') or []
            raw_polys = coords if gtype == 'MultiPolygon' else [coords] if gtype == 'Polygon' else []
            for poly in raw_polys:
                if not poly:
                    continue
                ext = poly[0]
                holes = poly[1:]
                polys.append((ext, holes, _bbox(ext)))
            if polys:
                self.provinces.append((name_en, polys))

    def lookup(self, lat: float, lon: float):
        for name_en, polys in self.provinces:
            for ext, holes, (minx, miny, maxx, maxy) in polys:
                if lon < minx or lon > maxx or lat < miny or lat > maxy:
                    continue
                if _ring_contains(ext, lon, lat) and not any(_ring_contains(h, lon, lat) for h in holes):
                    return name_en
        return None


# ---------------------------------------------------------------- data loading

def load_trip_meta() -> dict:
    """slug → {name, year, public} from web/trips/index.json."""
    idx = json.loads((WEB_TRIPS / 'index.json').read_text())
    meta = {}
    for t in idx.get('trips', []):
        year = t.get('year')
        if not year and t.get('dates', {}).get('start'):
            year = int(t['dates']['start'][:4])
        meta[t['id']] = {'name': t.get('name'), 'year': year, 'public': t.get('public', False)}
    return meta


def load_member_photos(prov_index, exclude: set, echo) -> list:
    """Membership: with a province index, every geotagged photo inside a (non-excluded)
    province; with prov_index=None ('membership: all'), every geotagged photo, period."""
    trip_meta = load_trip_meta()
    try:
        overrides = json.loads(PROVINCE_OVERRIDES.read_text())
    except (OSError, json.JSONDecodeError):
        overrides = {}
    records = []
    scanned = 0
    for manifest_file in sorted(WEB_TRIPS.glob('*/manifest.json')):
        slug = manifest_file.parent.name
        # Full manifest: after a privacy split, manifest.json is the filtered
        # public view; the complete photo set lives in manifest.all.json.
        manifest = photo_privacy.load_full_manifest(manifest_file.parent)
        if not manifest:
            continue
        meta = trip_meta.get(slug, {})
        trip_overrides = overrides.get(slug) or {}
        for ph in manifest.get('photos', []):
            lat, lon = ph.get('lat'), ph.get('lon')
            if lat is None or lon is None:
                continue
            scanned += 1
            if prov_index is not None:
                province = trip_overrides.get(ph['id']) or prov_index.lookup(lat, lon)
                if not province or province in exclude:
                    continue
            else:
                province = None
            # Year from the PHOTO's timestamp, not the trip — trips straddle new year
            # (CNY trips) and edits folders can contain other-year strays, so trip-year
            # mislabels the province year filter.
            # A dead camera clock stamps a whole shoot with a bogus year — a GoPro
            # reporting 2015 across the 2017/2018 London roofs, a Sony reporting 2014
            # in Seoul in 2022 — which then files those buildings under phantom 2014
            # and 2015 sections. A trip only ever straddles ONE new year, so a photo
            # more than a year off its trip is a broken clock, not a stray: fall back
            # to the trip's year. (178 of 13,813 photos, all clock errors.)
            year = None
            if ph.get('timestamp'):
                try:
                    year = int(ph['timestamp'][:4])
                except ValueError:
                    pass
            trip_year = meta.get('year')
            if year and trip_year and abs(year - trip_year) > 1:
                year = trip_year
            if not year:
                year = trip_year
            records.append({
                'trip': slug, 'id': ph['id'], 'lat': lat, 'lon': lon,
                'building': (ph.get('building') or '').strip(),
                'section': (ph.get('section') or '').strip(),
                'province': province, 'year': year,
                'ts': ph.get('timestamp') or '',
                'public': meta.get('public', False),
            })
    echo(f"  Scanned {scanned} geotagged photos → {len(records)} inside China "
         f"({len({r['province'] for r in records})} provinces, "
         f"{len({r['trip'] for r in records})} trips)")
    return records


# ---------------------------------------------------------------- helpers

# display-webp dimensions, cached across runs (header-only reads, but ~9k photos)
DIMS_CACHE = ROOT / 'config' / '.dims_cache.json'
try:
    _DIMS = json.loads(DIMS_CACHE.read_text())
except (OSError, json.JSONDecodeError):
    _DIMS = {}


def photo_dims(rec):
    key = f"{rec['trip']}/{rec['id']}"
    v = _DIMS.get(key)
    if v is None:
        try:
            from PIL import Image
            with Image.open(WEB_TRIPS / rec['trip'] / 'display' / f"{rec['id']}.webp") as im:
                v = [im.width, im.height]
        except Exception:
            v = [3, 2]
        _DIMS[key] = v
    return v


def save_dims_cache():
    DIMS_CACHE.write_text(json.dumps(_DIMS))


def _photo_ref(rec, with_year=False):
    w, h = photo_dims(rec)
    # 'ar' lets the front-end lay out justified rows (and size lightbox slides)
    # without probing images client-side.
    ref = {'trip': rec['trip'], 'id': rec['id'], 'ar': round(w / h, 3)}
    if with_year and rec.get('year'):
        ref['year'] = rec['year']
    return ref


def build_id_index(records):
    """id (exact + suffix-normalised, plus trip-qualified) → ref, for resolving
    cover filepaths. Trip-qualified keys disambiguate cross-trip stem collisions."""
    idx = {}
    for r in records:
        norm = re.split(r'-Enhanced|-NR|-SAI|-2$', r['id'])[0]
        idx.setdefault(r['id'], r)
        idx.setdefault(norm, r)
        idx[f"{r['trip']}/{r['id']}"] = r
        idx.setdefault(f"{r['trip']}/{norm}", r)
    return idx


def resolve_cover(spec, id_index, fallback_records):
    """A raw edit filepath → {trip,id}; 'auto'/None → first of fallback_records.
    The filepath's trip (via its edits dir) is tried first, then the bare stem."""
    if spec and spec != 'auto':
        # "trip-slug/photo-id" pins the exact photo: camera counters roll over, so a
        # bare id can exist in several trips.
        if re.fullmatch(r'[a-z0-9-]+/[^/]+', spec) and spec in id_index:
            return _photo_ref(id_index[spec])
        stem = Path(spec).stem
        norm = re.split(r'-Enhanced|-NR|-SAI', stem)[0]
        keys = []
        for slug in (trips_for_spec(spec) if '/' in spec else []):
            keys += [f'{slug}/{stem}', f'{slug}/{norm}']
        keys += [stem, norm]
        for k in keys:
            rec = id_index.get(k)
            if rec:
                return _photo_ref(rec)
    if fallback_records:
        return _photo_ref(fallback_records[0])
    return None


def fmt_int(n):
    return f"{int(n):,}" if float(n).is_integer() else f"{n:,}"


def by_time(records):
    return sorted(records, key=lambda r: r.get('ts') or '9999')


def _is_landscape(rec):
    """Tiles are landscape — portrait covers crop badly."""
    w, h = photo_dims(rec)
    return w > h


def pick_cover(records):
    """Cover = first LANDSCAPE photo, drone aerials (DJI_*) preferred; else first."""
    if not records:
        return None
    ordered = by_time(records)
    cands = ([r for r in ordered if r['id'].upper().startswith('DJI')] +
             [r for r in ordered if not r['id'].upper().startswith('DJI')])
    for r in cands:
        if _is_landscape(r):
            return _photo_ref(r)
    return _photo_ref(cands[0])


def dist_km(lat1, lon1, lat2, lon2):
    """Equirectangular approximation — fine at gallery-geofence scales."""
    import math
    p = math.pi / 180
    x = (lat2 - lat1) * p
    y = (lon2 - lon1) * p * math.cos((lat1 + lat2) / 2 * p)
    return 6371 * math.hypot(x, y)


# ---------------------------------------------------------------- facet builders

def _blogs_for_trip(trip_slug):
    """Live blogs whose 'trips' include this trip slug → [{slug,title,public}], so a
    road-trip tile can link its write-up(s). Skips pending and draft blogs (no page built)."""
    path = ROOT / 'config' / 'blogs.json'
    if not path.exists():
        return []
    try:
        blogs = json.loads(path.read_text()).get('blogs', [])
    except (OSError, json.JSONDecodeError):
        return []
    return [{'slug': b['slug'], 'title': b['title'], 'public': bool(b.get('public'))}
            for b in blogs
            if b.get('status') not in ('pending', 'draft')
            and trip_slug in (b.get('trips') or [])]


def facet_stories(facet, records, echo):
    """The collection's slice of the Blogs page: every blog (live or pending, in
    config/blogs.json order) whose trips are mostly inside the collection — a trip
    counts when at least half its geotagged photos are member records, so Mongolia
    or India write-ups that clip a border stay off the China page. Live blogs carry
    the tile metadata build_blogs.py writes to web/blogs/<slug>.json; gated ones
    keep public=false and are locked client-side exactly like on blogs.html."""
    path = ROOT / 'config' / 'blogs.json'
    if not path.exists():
        return None, []
    blogs = json.loads(path.read_text()).get('blogs', [])
    inside = {}
    for r in records:
        inside[r['trip']] = inside.get(r['trip'], 0) + 1

    def in_collection(slug):
        if not inside.get(slug):
            return False
        man = photo_privacy.load_full_manifest(WEB_TRIPS / slug) or {}
        geo = sum(1 for p in man.get('photos', []) if p.get('lat') is not None and p.get('lon') is not None)
        return geo and inside[slug] / geo >= 0.5

    subtiles = []
    for b in blogs:
        if b.get('status') == 'draft':
            continue  # never listed, not even as "Coming soon"
        if not any(in_collection(t) for t in (b.get('trips') or [])):
            continue
        sub = {'id': b['slug'], 'title': b['title'], 'year': b.get('year'),
               'public': bool(b.get('public'))}
        meta_path = ROOT / 'web' / 'blogs' / f"{b['slug']}.json"
        if b.get('status') == 'pending' or not meta_path.exists():
            sub['pending'] = 'Coming soon'
        else:
            meta = json.loads(meta_path.read_text())
            sub.update(done=True, title=meta.get('title', b['title']),
                       year=meta.get('year', b.get('year')),
                       stats=meta.get('stats', {}), cover=meta.get('cover'))
        subtiles.append(sub)
    live = [s for s in subtiles if s.get('done')]
    if not subtiles:
        return None, []
    echo(f"  stories: {len(live)} live + {len(subtiles) - len(live)} pending blog(s)")
    info = f"{len(live)} {'story' if len(live) == 1 else 'stories'}"
    # Auto cover: the first public blog's own cover (already a {trip,id,ar} ref).
    first = next((s for s in live if s['public'] and s.get('cover')), None)
    return {'kind': 'stories', 'infographic': info, 'subtiles': subtiles,
            'auto_cover': first['cover'] if first else None}, []


def facet_roads(facet, records, echo):
    roster = json.loads((ROOT / facet['roster']).read_text())
    by_trip = {}
    for r in records:
        by_trip.setdefault(r['trip'], []).append(r)
    subtiles, total_km = [], 0.0
    for leg in roster.get('trips', []):
        total_km += leg.get('km', 0) or 0
        slug = slugify(leg['trip'])
        photos = by_trip.get(slug, [])
        # One tile per LEG (legs sharing a trip — e.g. Guizhou Huajiang inside the
        # North Xinjiang trip — get their own tile, opening the same trip map).
        sub = {
            'id': slugify(leg['label']), 'title': leg['label'], 'done': True,
            'subtitle': f"{leg.get('car','')} · {leg.get('dates','')} {leg.get('year','')}".strip(' ·'),
            'infographic': f"{fmt_int(leg['km'])} km",
            'count': len(photos),
            'view': facet.get('subtile_view', 'map'), 'trip': slug,
            'cover': pick_cover(photos),
            'photos': [_photo_ref(p) for p in by_time(photos)],
        }
        blogs = _blogs_for_trip(slug)
        if blogs:
            sub['blogs'] = blogs
        subtiles.append(sub)
    info = facet['infographic']['format'].format(value=int(total_km))
    echo(f"  roads: {len(subtiles)} legs, {fmt_int(total_km)} km")
    return {'kind': 'tilegroup', 'infographic': info, 'subtiles': subtiles}, [r for r in records]


def _bridge_folder_map(roster):
    """normalised folder name → bridge name, from each roster entry's match tokens.

    Safe here where token-matching `building` was not: `section` is a folder the photo
    was deliberately filed into ("Guizhou/Jinqi Bridge"), not a day-itinerary string
    that happens to name several places at once."""
    out = {}
    for b in roster.get('bridges', []):
        for t in list(b.get('match') or []) + [b['name']]:
            key = re.sub(r'[^a-z0-9]+', ' ', (t or '').lower()).strip()
            if key:
                out.setdefault(key, b['name'])
    return out


def _bridge_for_folder(section, folder_map):
    """Bridge named by the leaf of `section`, else None."""
    leaf = re.sub(r'[^a-z0-9]+', ' ', (section or '').split('/')[-1].lower()).strip()
    if not leaf:
        return None
    if leaf in folder_map:
        return folder_map[leaf]
    for key, name in folder_map.items():           # "Guniuhe Bridge" ← token "Guniuhe"
        if re.search(r'(?<!\w)' + re.escape(key) + r'(?!\w)', leaf):
            return name
    return None


def facet_bridges(facet, records, echo):
    """A photo belongs to a bridge either by its edits FOLDER or by geofence.

    Geofence (the default): within radius_km of the bridge's roster lat/lon.
    (Token-matching the day-itinerary `building` strings swept in whole days of
    unrelated photos — parking garages and all.) config/bridge_visits.json sessions
    add same-visit photos whose GPS drifted outside the fence (canyon multipath
    scatters mid-visit shots kilometres out).

    Folder, for trips listed in the roster's `section_source_trips`: once a trip's
    edits are filed per bridge, the filing IS the answer and it beats a radius in both
    directions — it keeps approach shots filed under a bridge (Tianmen's ran to 26 km
    out along the access road) and stops a bridge claiming a photo that merely passed
    within its radius. Those trips are removed from the geofence pass entirely, so the
    two rules can't double-count.

    Manual picks (config/bridge_photo_picks.json, written by tools/bridge_photo_picker.py)
    are a third source: bridges flagged `manual_photos` in the roster use ONLY their
    picks (no geofence — the folder and session rules don't apply to them anyway), and a
    NOT-done bridge with picks (visited while under construction) gets its picked photos
    attached to its pending subtile so the front-end can link the name into the gallery
    without giving it a photo tile."""
    roster = json.loads((ROOT / facet['roster']).read_text())
    session_ids = {}   # bridge name → [(trip, id), ...] in session order
    if BRIDGE_VISITS.exists():
        try:
            for s in json.loads(BRIDGE_VISITS.read_text()).get('sessions', []):
                session_ids.setdefault(s['bridge'], []).extend((s['trip'], pid) for pid in s['photos'])
        except (OSError, json.JSONDecodeError):
            pass
    picks_ids = {}     # bridge name → [(trip, id), ...] in picked order
    if BRIDGE_PICKS.exists():
        try:
            for name, refs in (json.loads(BRIDGE_PICKS.read_text()).get('picks') or {}).items():
                picks_ids[name] = [(p['trip'], p['id']) for p in refs]
        except (OSError, json.JSONDecodeError):
            pass
    rec_by_key = {(r['trip'], r['id']): r for r in records}

    folder_trips = set(roster.get('section_source_trips') or [])
    folder_map = _bridge_folder_map(roster) if folder_trips else {}
    folder_bridge = {}      # (trip, id) → bridge name, for folder-source trips
    folder_records = set()  # every key from a folder-source trip (excluded from geofence)
    for r in records:
        if r['trip'] not in folder_trips:
            continue
        folder_records.add((r['trip'], r['id']))
        name = _bridge_for_folder(r.get('section'), folder_map)
        if name:
            folder_bridge[(r['trip'], r['id'])] = name
    if folder_trips:
        echo(f"    folder-assigned trips: {', '.join(sorted(folder_trips))} — "
             f"{len(folder_bridge)}/{len(folder_records)} photos filed under a roster bridge")
    geo_records = [r for r in records if (r['trip'], r['id']) not in folder_records]

    subtiles, done_with_photos = [], 0
    cover_pool = []
    for b in roster.get('bridges', []):
        sub = {'id': slugify(b['name']), 'title': b['name'], 'done': b.get('done', False),
               'rank': b.get('rank'), 'height_m': b.get('height_m'),
               'province': b.get('province'), 'status': b.get('status')}
        if b.get('name_zh'):
            sub['name_zh'] = b['name_zh']
        # Coords feed the facet's overview pin map (gated with the rest of .all)
        if b.get('lat') is not None and b.get('lon') is not None:
            sub['lat'], sub['lon'] = b['lat'], b['lon']
        if b.get('status_info'):
            sub['status_info'] = b['status_info']
        if b.get('highlight'):
            sub['highlight'] = b['highlight']
        if b.get('uc_year'):
            sub['uc_year'] = b['uc_year']   # "Still to do" target fallback
        if b.get('private_only'):
            sub['private_only'] = True   # owner page only; _bridge_preview drops it
        # Reference imagery (renders/mockups saved from HighestBridges) for bridges
        # not yet visited — dropped into web/collections/bridge_renders/<slug>/ and
        # picked up by filename order. Lives under /collections/ so the middleware
        # gates it with the rest of the unlocked data.
        rdir = ROOT / 'web' / 'collections' / 'bridge_renders' / sub['id']
        if rdir.is_dir():
            sub['renders'] = [f"collections/bridge_renders/{sub['id']}/{p.name}"
                              for p in sorted(rdir.iterdir())
                              if p.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp', '.gif')]
        picked = [rec_by_key[k] for k in picks_ids.get(b['name'], []) if k in rec_by_key]
        missing = [k for k in picks_ids.get(b['name'], []) if k not in rec_by_key]
        if missing:
            echo(f"    ⚠ {b['name']}: {len(missing)} picked photo(s) not on the map "
                 f"(no GPS / not processed) — skipped: {', '.join(pid for _, pid in missing[:5])}")
        if b.get('done'):
            lat, lon = b.get('lat'), b.get('lon')
            radius = b.get('radius_km', 3.0)
            manual = b.get('manual_photos', False)
            if (lat is None or lon is None) and not (manual and picked):
                sub['photos'] = []
                sub['pending'] = 'No photos yet'
                echo(f"    ⚠ {b['name']}: done but no coords in roster — set lat/lon to populate")
            else:
                pool = list(picked)
                if not manual:
                    near = [(dist_km(lat, lon, r['lat'], r['lon']), r) for r in geo_records]
                    pool += [r for d, r in near if d <= radius]
                    pool += [rec_by_key[k] for k, n in folder_bridge.items()
                             if n == b['name'] and k in rec_by_key]
                seen = set()
                photos = by_time([p for p in pool
                                  if (k := (p['trip'], p['id'])) not in seen and not seen.add(k)])
                have = {(p['trip'], p['id']) for p in photos}
                # Session extras rescue GPS drift during a visit — the very thing a
                # per-bridge folder settles, so they must not reach folder-source trips
                # (their sessions predate the folders and can disagree with them).
                extra = [] if manual else \
                    [rec_by_key[k] for k in session_ids.get(b['name'], [])
                     if k in rec_by_key and k not in have and k not in folder_records]
                if extra:
                    photos = by_time(photos + extra)
                sub['photos'] = [_photo_ref(p) for p in photos]
                if photos:
                    # cover: roster `cover_id` override (a photo id) wins; otherwise the
                    # nearest LANDSCAPE drone shot to the bridge, else nearest landscape
                    pinned = next((r for r in photos if r['id'] == b.get('cover_id')), None)
                    if pinned:
                        sub['cover'] = _photo_ref(pinned)
                    else:
                        ranked = sorted(photos, key=lambda r: dist_km(lat, lon, r['lat'], r['lon'])) \
                            if lat is not None and lon is not None else list(photos)
                        cands = ([r for r in ranked if r['id'].upper().startswith('DJI')] +
                                 [r for r in ranked if not r['id'].upper().startswith('DJI')])
                        sub['cover'] = _photo_ref(next((r for r in cands if _is_landscape(r)), cands[0]))
                    cover_pool.extend(photos)
                    done_with_photos += 1
                else:
                    sub['pending'] = 'No photos yet'
        else:
            # "UC <year>" only while work is actually under way, not for a bridge
            # whose status says it hasn't started or is suspended
            idle = re.match(r'(not started|suspended|on hold)',
                            (b.get('status_info') or {}).get('state', ''), re.I)
            sub['pending'] = 'Pending' + (f" · UC {b['uc_year']}" if b.get('uc_year') and not idle else '')
            if picked:
                # Visited while under construction: the pending row stays (no tile),
                # but the picked gallery hangs off it so the name can link in.
                sub['photos'] = [_photo_ref(p) for p in by_time(picked)]
                cover_pool.extend(picked)
        subtiles.append(sub)
    total = len(roster.get('bridges', []))
    # Infographic counts bridges VISITED (roster done) — matches the masthead stat;
    # how many have photos populated yet is an implementation detail.
    visited = sum(1 for b in roster.get('bridges', []) if b.get('done'))
    info = facet['infographic']['format'].format(
        done=visited, total=total,
        ranked_done=sum(1 for b in roster.get('bridges', []) if b.get('done') and b.get('rank')),
        ranked_total=sum(1 for b in roster.get('bridges', []) if b.get('rank')))
    echo(f"  bridges: {visited}/{total} visited, {done_with_photos} with geofenced photos")
    for s in subtiles:
        if s.get('photos'):
            echo(f"    {s['title']}: {len(s['photos'])}" + ('' if s['done'] else ' (pending row, linked gallery)'))
    return {'kind': 'tilegroup', 'infographic': info, 'subtiles': subtiles}, cover_pool


def facet_provinces(facet, records, echo):
    roster = json.loads((ROOT / facet['roster']).read_text())
    visited = roster.get('visited', [])
    remaining = roster.get('remaining', [])
    total = roster.get('total', len(visited) + len(remaining))
    by_prov = {}
    for r in records:
        by_prov.setdefault(r['province'], []).append(r)
    subtiles, cover_pool = [], []
    for prov in visited:
        photos = by_prov.get(prov, [])
        cover_pool.extend(photos)
        subtiles.append({
            'id': slugify(prov), 'title': prov, 'done': True,
            'count': len(photos),
            'cover': pick_cover(photos),
            'photos': [_photo_ref(p, with_year=True) for p in by_time(photos)],
        })
    for prov in remaining:
        subtiles.append({'id': slugify(prov), 'title': prov, 'done': False, 'pending': 'Not yet visited'})
    # Data hygiene: provinces with photos that aren't in the visited roster.
    stray = sorted(set(by_prov) - set(visited))
    if stray:
        echo(f"  ⚠ provinces with photos but not in roster 'visited': {', '.join(stray)}")
    info = facet['infographic']['format'].format(visited=len(visited), total=total)
    # year filter options come from VISITED provinces' photos only (strays in
    # non-visited provinces — e.g. HK — shouldn't add phantom years to the bar)
    years = sorted({p['year'] for prov in visited for p in by_prov.get(prov, []) if p.get('year')},
                   reverse=True)
    echo(f"  provinces: {len(visited)}/{total} visited, years {years}")
    return {'kind': 'tilegroup', 'infographic': info, 'filters': facet.get('filters', []),
            'years': years, 'subtiles': subtiles}, cover_pool


def facet_roofs(facet, records, echo):
    """One tile per roster building, grouped into height tiers. Matching is
    ROSTER-ONLY (no generic keyword fallback — that swept in random locations):
    each photo's `building` field is matched against every roster entry's `match`
    tokens, and the LONGEST matching token wins (so 'Greenland Center' can't steal
    'Wuhan Greenland Center' photos). Buildings without processed photos still
    count toward the headline stat but don't get a tile.

    On driving trips `building` holds the DAY'S ITINERARY, not a building name
    ("Day 20 [Yunnan] Shangri-la - Nixi - Deqin County - Lijiang"), so a bare
    place token matches a town the trip merely drove through: Shangri-La in Yunnan
    claimed 74 photos for the Shangri-La Hotel in Dubai. Those strings are skipped
    unless the roster opted in by using the day string ITSELF as a match token
    (Grand View Zunyi Hotel does, to claim that day's photos). Roads read day
    strings legitimately — the day names the road driven — so this is roofs-only.

    Roster extras: `trips` (slugs) limits an entry's tokens to those trips, for two
    places that share a folder name ("Novotel" in London and in Bangkok).
    `category: "underground"` puts tunnels and stations in their own section with
    no height. `crane_m` marks a crane shoot: the tile shows the finished building
    height with the crane in brackets, and it ranks by the crane."""
    roster_path = facet.get('roster')
    roster = json.loads((ROOT / roster_path).read_text()) if roster_path else {}
    entries = roster.get('buildings', [])
    tiers = roster.get('tiers', [600, 500, 400, 300, 200])

    tokens = []   # (token_lower, entry_index, trips or None)
    for i, b in enumerate(entries):
        only = set(b['trips']) if b.get('trips') else None
        for t in b.get('match', [b['name']]):
            tokens.append((t.lower(), i, only))

    photos_by_building = {}
    for r in records:
        bl = r['building'].lower()
        if not bl:
            continue
        itinerary = bool(DAY_ITINERARY.match(bl))
        best = None
        for t, i, only in tokens:
            if itinerary and not DAY_ITINERARY.match(t):
                continue           # place passed through on a drive, not a visit
            if only and r['trip'] not in only:
                continue
            if t in bl and (best is None or len(t) > len(best[0])):
                best = (t, i)
        if best:
            photos_by_building.setdefault(best[1], []).append(r)

    def underground(b):
        return b.get('category') == 'underground'

    def rank_height(b):
        return b.get('crane_m') or b.get('height_m')

    def height_label(b):
        if not b.get('height_m'):
            return None
        h = f"{b['height_m']} m"
        return f"{h} ({b['crane_m']} m crane)" if b.get('crane_m') else h

    def tier_of(h):
        if h is None:
            return None
        for t in tiers:
            if h >= t:
                return t
        return 0

    def tier_title(t):
        if t is None:
            return 'Height TBC'
        if t == tiers[0]:
            return f'{t} m +'
        if t == 0:
            return f'Under {tiers[-1]} m'
        return f'{t}–{tiers[tiers.index(t) - 1]} m'

    by_tier = {}
    for i, b in enumerate(entries):
        key = 'underground' if underground(b) else tier_of(rank_height(b))
        by_tier.setdefault(key, []).append(i)

    sections, all_photos, with_photos = [], [], 0
    bridges = _world_bridges_section(facet, records, echo)
    order = ([t for t in tiers if t in by_tier] + ([0] if 0 in by_tier else [])
             + (['bridges'] if bridges else [])
             + (['underground'] if 'underground' in by_tier else [])
             + ([None] if None in by_tier else []))
    for t in order:
        if t == 'bridges':
            sections.append(bridges)
            for s in bridges['subtiles']:
                all_photos.extend(s.pop('_records'))
            continue
        subtiles = []
        idxs = sorted(by_tier[t], key=lambda i: (-(rank_height(entries[i]) or 0), entries[i]['name']))
        for i in idxs:
            b = entries[i]
            photos = by_time(photos_by_building.get(i, []))
            if not photos:
                continue   # counted in the stat, but no tile until its edits are processed
            all_photos.extend(photos)
            with_photos += 1
            bits = [height_label(b), b.get('city')]
            subtiles.append({
                'id': slugify(b['name']), 'title': b['name'], 'done': True,
                'height_m': b.get('height_m'), 'crane_m': b.get('crane_m'),
                'height_label': height_label(b), 'city': b.get('city'),
                'country': b.get('country'), 'underground': underground(b) or None,
                'subtitle': ' · '.join(x for x in bits if x),
                'count': len(photos),
                'cover': pick_cover(photos),
                'years': sorted({p['year'] for p in photos if p.get('year')}, reverse=True),
                # per-photo year: a building visited twice is one tile, and its
                # gallery needs to open on the year the facet was filtered to
                'photos': [_photo_ref(p, with_year=True) for p in photos],
            })
        if subtiles:
            sections.append({'id': f'tier-{t if t is not None else "tbc"}',
                             'title': 'Underground' if t == 'underground' else tier_title(t),
                             'subtiles': subtiles})

    if bridges:
        # a bridge slug must not shadow a building's (#roofs/<id> finds the first)
        roof_ids = {s['id'] for sec in sections if sec is not bridges for s in sec['subtiles']}
        for s in bridges['subtiles']:
            if s['id'] in roof_ids:
                s['id'] = f"bridge-{s['id']}"
    buildings = [b for b in entries if not underground(b)]
    info = facet['infographic']['format'].format(value=len(buildings))
    years = sorted({y for sec in sections for s in sec['subtiles'] for y in s['years']}, reverse=True)
    echo(f"  roofs: {len(buildings)} buildings + {len(entries) - len(buildings)} underground in roster, {with_photos} with photos "
         f"({len(all_photos)} photos, {len(sections)} height tiers)")
    return {'kind': 'tiered_tilegroup', 'infographic': info, 'years': years,
            'sections': sections}, all_photos


def _mid_visit_cover(photos):
    """Default bridge cover (a tile_covers.json pin overrides it): a landscape from the
    middle of the visit, drone shots first. The first frames of a folder tend to be the
    approach (car parks, roads), not the bridge."""
    land = [p for p in photos if _is_landscape(p)]
    pool = [p for p in land if p['id'].upper().startswith('DJI')] or land or photos
    return _photo_ref(pool[len(pool) // 2]) if pool else None


def _world_bridges_section(facet, records, echo):
    """A Bridges section for the roofs page, from the facet's `bridges_roster`.

    A bridge's photos are the ones filed under it: the photo's folder is exactly one of
    the entry's `folders`. Exact, not the substring match the roofs use, because a
    day-itinerary folder ("Day 3 [Region] Some Bridge - Town") names a bridge
    while holding the whole day; photos that only sit in such a folder are listed by id
    in `photos`. Returns None when the facet has no roster. Each subtile carries its
    records under `_records` for the caller to pop."""
    if not facet.get('bridges_roster'):
        return None
    entries, by_folder, by_id = photo_privacy.load_world_bridges(facet['bridges_roster'])
    if not entries:
        return None
    photos_of = {}
    for r in records:
        i = photo_privacy.world_bridge_of(r['trip'], r, by_folder, by_id)
        if i is not None:
            photos_of.setdefault(i, []).append(r)
    subtiles = []
    for i, b in enumerate(entries):
        photos = by_time(photos_of.get(i, []))
        if not photos:
            echo(f"    ⚠ bridge {b['name']}: no photos found under {b.get('folders') or 'its listed ids'}")
            continue
        h = b.get('height_m')
        label = f"{h} m" + (f" {b['height_note']}" if b.get('height_note') else '') if h else None
        sub = {
            'id': slugify(b['name']), 'title': b['name'], 'done': True, 'bridge': True,
            'height_m': h, 'height_label': label, 'city': b.get('city'), 'country': b.get('country'),
            'subtitle': ' · '.join(x for x in (label, b.get('city'), b.get('country')) if x),
            'count': len(photos), 'cover': _mid_visit_cover(photos),
            'years': sorted({p['year'] for p in photos if p.get('year')}, reverse=True),
            'photos': [_photo_ref(p, with_year=True) for p in photos],
            '_records': photos,
        }
        if b.get('aka'):
            sub['aka'] = b['aka']
        subtiles.append(sub)
    subtiles.sort(key=lambda s: (-(s['height_m'] or 0), s['title']))
    echo(f"  bridges: {len(subtiles)}/{len(entries)} with photos "
         f"({sum(s['count'] for s in subtiles)} photos)")
    return {'id': 'bridges', 'title': 'Bridges', 'unit': 'bridge', 'subtiles': subtiles} if subtiles else None


# ---------------------------------------------------------------- places (sites / roads)

def _match_tokens(entries, key='match'):
    """[(token_lower, entry_index)] for longest-wins matching on the `building` field."""
    toks = []
    for i, e in enumerate(entries):
        for t in e.get(key) or []:
            toks.append((t.lower(), i))
    return toks


def _token_owner(building, tokens):
    """Index of the entry whose LONGEST token matches this building string."""
    bl = (building or '').lower()
    if not bl:
        return None
    best = None
    for t, i in tokens:
        if t in bl and (best is None or len(t) > len(best[0])):
            best = (t, i)
    return best[1] if best else None


def _subtile_for(entry, photos, extra=None):
    """Common sub-tile shape: cover, count, year list, photo refs.
    `cover_id` in the roster pins the cover to that photo id (as in bridges)."""
    photos = by_time(photos)
    pinned = next((p for p in photos if p['id'] == entry.get('cover_id')), None)
    sub = {'id': slugify(entry.get('id') or entry['name']), 'title': entry['name'], 'done': True,
           'count': len(photos),
           'cover': _photo_ref(pinned) if pinned else pick_cover(photos),
           'years': sorted({p['year'] for p in photos if p.get('year')}, reverse=True),
           'photos': [_photo_ref(p, with_year=True) for p in photos]}
    if entry.get('name_zh'):
        sub['name_zh'] = entry['name_zh']
    # The province follows the description, unless the description already names
    # it ("a 13 km run of panels out in Xinjiang · Xinjiang").
    desc, province = entry.get('subtitle'), entry.get('province')
    if desc and province and re.search(rf'\b{re.escape(province)}\b', desc, re.I):
        province = None
    bits = [x for x in (desc, province) if x]
    if bits:
        sub['subtitle'] = ' · '.join(bits)
    if entry.get('mw'):
        sub['infographic'] = f"{entry['mw']:,} MW"
    if extra:
        sub.update(extra)
    return sub


def facet_energy(facet, records, echo):
    """One tile per energy / industrial site, grouped into category sections.

    A photo joins a site when it is inside the site's geofence (real-world lat/lon
    + radius_km), when its `building` field matches one of the site's `match`
    tokens (trips placed per-edits-folder rather than by GPS have no usable
    per-photo position), or when its id is listed in `photos` — the escape hatch
    for frames whose GPX placement drifted off the site (see Longyangxia)."""
    roster = json.loads((ROOT / facet['roster']).read_text())
    sites = roster.get('sites', [])
    cats = roster.get('categories', [])
    tokens = _match_tokens(sites)

    rec_by_key = {(r['trip'], r['id']): r for r in records}
    by_site = {i: [] for i in range(len(sites))}
    for r in records:
        owner = _token_owner(r['building'], tokens)
        if owner is not None:
            by_site[owner].append(r)
    for i, s in enumerate(sites):
        have = {(p['trip'], p['id']) for p in by_site[i]}
        if s.get('lat') is not None and s.get('lon') is not None:
            radius = s.get('radius_km', 2.0)
            for r in records:
                if (r['trip'], r['id']) in have:
                    continue
                if dist_km(s['lat'], s['lon'], r['lat'], r['lon']) <= radius:
                    by_site[i].append(r)
                    have.add((r['trip'], r['id']))
        for ref in s.get('photos') or []:
            key = (ref['trip'], ref['id']) if isinstance(ref, dict) else None
            if key and key not in have and key in rec_by_key:
                by_site[i].append(rec_by_key[key])
                have.add(key)

    order = [c['id'] for c in cats]
    titles = {c['id']: c['title'] for c in cats}
    sections, all_photos, with_photos = [], [], 0
    for cid in order:
        subs = []
        idxs = [i for i, s in enumerate(sites) if s.get('category') == cid]
        idxs.sort(key=lambda i: -len(by_site[i]))
        for i in idxs:
            photos = by_site[i]
            if not photos:
                echo(f"    ⚠ {sites[i]['name']}: no photos matched — check lat/lon/radius_km")
                continue
            all_photos.extend(photos)
            with_photos += 1
            subs.append(_subtile_for(sites[i], photos,
                                     {'note': sites[i].get('note')} if sites[i].get('note') else None))
        if subs:
            sections.append({'id': cid, 'title': titles.get(cid, cid), 'subtiles': subs})
    info = facet['infographic']['format'].format(
        value=with_photos, total=len(sites), categories=len(sections))
    years = sorted({y for sec in sections for s in sec['subtiles'] for y in s['years']}, reverse=True)
    echo(f"  energy: {with_photos}/{len(sites)} sites with photos "
         f"({len(all_photos)} photos, {len(sections)} categories)")
    for sec in sections:
        for s in sec['subtiles']:
            echo(f"    [{sec['id']}] {s['title']}: {s['count']}")
    return {'kind': 'tiered_tilegroup', 'infographic': info, 'years': years,
            'sections': sections, 'unit': 'site'}, all_photos


def facet_mountains(facet, records, echo):
    """One tile per mountain, grouped into elevation bands (roster `tiers`), passes
    in their own section after the summits. Roster: config/mountains.json.

    A photo joins a mountain when its `building` (raw folder name) matches one of
    the entry's `match` tokens, OR it sits inside the entry's geofence (lat/lon +
    radius_km). Through-hikes photograph a dozen peaks from one valley, so a fence
    can be narrowed with `dates` (YYYY-MM-DD list: only photos from those days) and
    `trips` (slugs). `photos` lists {trip,id} directly (drifted geotags); `exclude`
    drops ids. Entries with no processed photos still count in the headline stat.

    Entry extras: `ele_m` (summit height, ranks and bands the tile), `range`,
    `country`, `category: "pass"` (own section, no band), `reached: false` for a
    mountain hiked on / photographed up close but not summited (tile says so),
    `name_zh`, `note`, `trips`."""
    roster = json.loads((ROOT / facet['roster']).read_text())
    entries = roster.get('mountains', [])
    tiers = roster.get('tiers', [4000, 3000, 2000, 1000])
    tokens = []
    for i, m in enumerate(entries):
        for t in m.get('match') or []:
            tokens.append((t.lower(), i))

    rec_by_key = {(r['trip'], r['id']): r for r in records}
    by_mtn = {i: [] for i in range(len(entries))}
    for r in records:
        bl = r['building'].lower()
        if not bl:
            continue
        # A day-itinerary folder names towns driven through, not visits, so it only
        # matches an entry that uses the day folder itself as its token (as roofs do).
        itinerary = bool(DAY_ITINERARY.match(bl))
        best = None
        for t, i in tokens:
            if itinerary and not DAY_ITINERARY.match(t):
                continue
            if t in bl and (best is None or len(t) > len(best[0])):
                best = (t, i)
        if best is not None:
            only = entries[best[1]].get('trips')
            if not only or r['trip'] in only:
                by_mtn[best[1]].append(r)
    for i, m in enumerate(entries):
        have = {(p['trip'], p['id']) for p in by_mtn[i]}
        only = set(m.get('trips') or [])
        days = set(m.get('dates') or [])
        if m.get('lat') is not None and m.get('lon') is not None and m.get('radius_km'):
            for r in records:
                if (r['trip'], r['id']) in have:
                    continue
                if only and r['trip'] not in only:
                    continue
                if days and r['ts'][:10] not in days:
                    continue
                if dist_km(m['lat'], m['lon'], r['lat'], r['lon']) <= m['radius_km']:
                    by_mtn[i].append(r)
                    have.add((r['trip'], r['id']))
        for ref in m.get('photos') or []:
            key = (ref.get('trip'), ref.get('id')) if isinstance(ref, dict) else None
            if key and key not in have and key in rec_by_key:
                by_mtn[i].append(rec_by_key[key])
                have.add(key)
        drop = set(m.get('exclude') or [])
        if drop:
            by_mtn[i] = [p for p in by_mtn[i] if p['id'] not in drop]

    def is_pass(m):
        return m.get('category') == 'pass'

    def tier_of(h):
        if h is None:
            return None
        for t in tiers:
            if h >= t:
                return t
        return 0

    def tier_title(t):
        if t is None:
            return 'Height TBC'
        if t == tiers[0]:
            return f'{t:,} m +'
        if t == 0:
            return f'Under {tiers[-1]:,} m'
        return f'{t:,}–{tiers[tiers.index(t) - 1]:,} m'

    by_tier = {}
    for i, m in enumerate(entries):
        key = 'pass' if is_pass(m) else tier_of(m.get('ele_m'))
        by_tier.setdefault(key, []).append(i)

    order = ([t for t in tiers if t in by_tier] + ([0] if 0 in by_tier else [])
             + ([None] if None in by_tier else []) + (['pass'] if 'pass' in by_tier else []))
    sections, all_photos, with_photos = [], [], 0
    for t in order:
        subs = []
        for i in sorted(by_tier[t], key=lambda i: (-(entries[i].get('ele_m') or 0), entries[i]['name'])):
            m = entries[i]
            photos = by_mtn[i]
            if photos:
                with_photos += 1
                all_photos.extend(photos)
            elif m.get('pending'):
                # edits not processed yet: _mark_pending turns this into a muted
                # "Photos pending" tile
                echo(f"    · {m['name']}: no photos yet (pending tile)")
            else:
                continue   # a pass or summit with no frames: counted, no tile
            height = f"{m['ele_m']:,} m" if m.get('ele_m') else None
            extra = {'height_m': m.get('ele_m'), 'height_label': height,
                     'range': m.get('range'), 'country': m.get('country'),
                     'city': m.get('range'),    # caption / search fall through to the range
                     'pass': True if is_pass(m) else None,
                     'reached': m.get('reached', True), 'reached_m': m.get('reached_m')}
            if m.get('note'):
                extra['note'] = m['note']
            sub = _subtile_for({**m, 'subtitle': None, 'province': None}, photos, extra)
            if not photos and m.get('pending_label'):
                sub['pending_label'] = m['pending_label']
            if not photos and m.get('phone_cover'):
                # a stand-in image until the edits are processed, copied downsized
                # into web/previews/mountains/ (like the bridge thumbs)
                cover = _mountain_phone_cover(sub['id'], m['phone_cover'], echo)
                if cover:
                    sub['cover'] = cover
            bits = [height, m.get('range'), m.get('country')]
            if m.get('reached') is False:
                # the height reached (`reached_m`), else just the fact
                bits.append(f"reached {m['reached_m']:,} m" if m.get('reached_m') else 'not summited')
            sub['subtitle'] = ' · '.join(x for x in bits if x)
            sub['subtitle_desc'] = True   # one body-face line on every tile, short or long
            subs.append(sub)
        if subs:
            sections.append({'id': 'passes' if t == 'pass' else f'band-{t if t is not None else "tbc"}',
                             'title': 'Passes' if t == 'pass' else tier_title(t), 'subtiles': subs,
                             **({'unit': 'pass'} if t == 'pass' else {})})

    summits = [m for m in entries if not is_pass(m)]
    info = facet['infographic']['format'].format(value=len(summits), total=len(entries))
    years = sorted({y for sec in sections for s in sec['subtiles'] for y in s['years']}, reverse=True)
    echo(f"  mountains: {len(summits)} mountains + {len(entries) - len(summits)} passes in roster, "
         f"{with_photos} with photos ({len(all_photos)} photos, {len(sections)} sections)")
    return {'kind': 'tiered_tilegroup', 'infographic': info, 'years': years,
            'sections': sections, 'unit': 'mountain',
            'search_placeholder': 'Search mountains, ranges, countries'}, all_photos


MOUNTAIN_THUMBS = ROOT / 'web' / 'previews' / 'mountains'   # gitignored, deployed, public


def _mountain_phone_cover(sub_id, src_path, echo):
    """A phone photo (any local image file) as a pending mountain's tile cover →
    {src, ar}. Copied once, downsized, into web/previews/mountains/; an earlier
    pick for the same tile is replaced."""
    from PIL import Image, ImageOps
    src = Path(src_path)
    dest = MOUNTAIN_THUMBS / f"{sub_id}--{src.stem}.webp"
    if not dest.exists():
        if not src.exists():
            echo(f"  ⚠ {sub_id}: phone cover {src} not found (drive mounted?)")
            return None
        MOUNTAIN_THUMBS.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im)
            im.thumbnail((1600, 1600))
            im.save(dest, 'WEBP', quality=85)
    for stale in MOUNTAIN_THUMBS.glob(f'{sub_id}--*.webp'):
        if stale != dest:
            stale.unlink()
    with Image.open(dest) as im:
        w, h = im.size
    return {'src': f'previews/mountains/{dest.name}', 'ar': round(w / h, 3)}


def facet_highways(facet, records, echo):
    """One tile per numbered/named road, grouped into class sections.

    Photo → road comes from config/road_assignments.json, built offline by
    tools/road_scan.py (OpenStreetMap: the nearest way carrying a G/S/X route
    number). `match` tokens on the `building` field cover trips whose photos are
    positioned per-folder, where there is no position to snap to a road."""
    roster = json.loads((ROOT / facet['roster']).read_text())
    roads = roster.get('roads', [])
    secs = roster.get('sections', [])
    tokens = _match_tokens(roads)

    assign_path = ROOT / roster.get('assignments', 'config/road_assignments.json')
    assign = {}
    if assign_path.exists():
        assign = json.loads(assign_path.read_text()).get('photos', {})
    else:
        echo(f"    ⚠ {assign_path} missing — roads fall back to name matching only. "
             f"Run tools/road_scan.py")

    ref_owner = {}
    for i, rd in enumerate(roads):
        for ref in (rd.get('refs') or [rd['name']]):
            ref_owner[ref.upper()] = i

    # `exclude` = per-road ids vetoed in visual review (hotel rooms, markets, city
    # walks that the GPS snap or a day-label token swept in)
    excluded = {i: set(rd.get('exclude') or []) for i, rd in enumerate(roads)}
    by_road = {i: [] for i in range(len(roads))}
    seen = {i: set() for i in range(len(roads))}
    for r in records:
        key = f"{r['trip']}/{r['id']}"
        owner = _token_owner(r['building'], tokens)
        if owner is None:
            # nearest numbered road first, then any other route it also sits on
            for ref in assign.get(key, []):
                if ref.upper() in ref_owner:
                    owner = ref_owner[ref.upper()]
                    break
        if owner is not None and r['id'] in excluded[owner]:
            continue
        if owner is not None and (r['trip'], r['id']) not in seen[owner]:
            by_road[owner].append(r)
            seen[owner].add((r['trip'], r['id']))

    min_photos = roster.get('min_photos', 1)
    order = [s['id'] for s in secs]
    titles = {s['id']: s['title'] for s in secs}
    sections, all_photos, with_photos = [], [], 0
    for sid in order:
        subs = []
        idxs = [i for i, rd in enumerate(roads) if rd.get('section') == sid]
        idxs.sort(key=lambda i: -len(by_road[i]))
        for i in idxs:
            photos = by_road[i]
            if len(photos) < min_photos:
                echo(f"    ⚠ {roads[i]['name']}: {len(photos)} photo(s), below min_photos")
                continue
            all_photos.extend(photos)
            with_photos += 1
            subs.append(_subtile_for(roads[i], photos))
        if subs:
            sections.append({'id': sid, 'title': titles.get(sid, sid), 'subtiles': subs})
    info = facet['infographic']['format'].format(value=with_photos, total=len(roads))
    years = sorted({y for sec in sections for s in sec['subtiles'] for y in s['years']}, reverse=True)
    echo(f"  highways: {with_photos}/{len(roads)} roads with photos ({len(all_photos)} photos)")
    for sec in sections:
        for s in sec['subtiles']:
            echo(f"    [{sec['id']}] {s['title']}: {s['count']}")
    return {'kind': 'tiered_tilegroup', 'infographic': info, 'years': years,
            'sections': sections, 'unit': 'road'}, all_photos


# ---------------------------------------------------------------- CLIP "By Category"

def facet_category(facet, records, force, echo):
    try:
        import torch
        from PIL import Image
        from transformers import CLIPModel, CLIPProcessor
    except ImportError:
        echo("  ⚠ category: torch/transformers not installed — skipping (run: pip install torch transformers)")
        return None, []

    cats = facet['categories']
    cache = {}
    if CLIP_CACHE.exists() and not force:
        try:
            cache = json.loads(CLIP_CACHE.read_text())
        except json.JSONDecodeError:
            cache = {}

    echo("  category: loading CLIP (openai/clip-vit-base-patch32)…")
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model = CLIPModel.from_pretrained('openai/clip-vit-base-patch32').to(device)
    proc = CLIPProcessor.from_pretrained('openai/clip-vit-base-patch32')

    # transformers ≥5 returns a BaseModelOutputWithPooling whose pooler_output is the
    # already-projected joint-space embedding; older versions return the tensor directly.
    def emb(out):
        return out if torch.is_tensor(out) else out.pooler_output

    # Mean text embedding per category.
    cat_emb = {}
    for c in cats:
        inp = proc(text=c['clip_prompts'], return_tensors='pt', padding=True, truncation=True).to(device)
        with torch.no_grad():
            tf = emb(model.get_text_features(**inp))
            tf = tf / tf.norm(dim=-1, keepdim=True)
            cat_emb[c['id']] = tf.mean(dim=0)

    buckets = {c['id']: [] for c in cats}
    n_new = 0
    for i, r in enumerate(records):
        disp = WEB_TRIPS / r['trip'] / 'display' / f"{r['id']}.webp"
        if not disp.exists():
            continue
        key = str(disp)
        try:
            h = hashlib.md5(disp.read_bytes()).hexdigest()
        except OSError:
            continue
        cached = cache.get(key)
        if cached and cached.get('hash') == h and not force:
            cat_id = cached['category']
        else:
            try:
                img = Image.open(disp).convert('RGB')
            except Exception:
                continue
            inp = proc(images=img, return_tensors='pt').to(device)
            with torch.no_grad():
                imf = emb(model.get_image_features(**inp))
                imf = imf / imf.norm(dim=-1, keepdim=True)
            cat_id = max(cat_emb, key=lambda cid: (imf @ cat_emb[cid].unsqueeze(1)).item())
            cache[key] = {'hash': h, 'category': cat_id, 'backend': 'clip'}
            n_new += 1
            if n_new % 200 == 0:
                echo(f"    …classified {n_new} new images")
        buckets[cat_id].append(r)

    CLIP_CACHE.write_text(json.dumps(cache, indent=2))
    subtiles, cover_pool = [], []
    for c in cats:
        photos = buckets[c['id']]
        cover_pool.extend(photos)
        subtiles.append({
            'id': c['id'], 'title': c['title'], 'done': True,
            'cover': pick_cover(photos),
            'photos': [_photo_ref(p) for p in by_time(photos)],
        })
    echo(f"  category: {n_new} newly classified | " +
         ', '.join(f"{c['title'].split(':')[-1].strip()}={len(buckets[c['id']])}" for c in cats))
    return {'kind': 'tilegroup', 'subtiles': subtiles}, cover_pool


# ---------------------------------------------------------------- orchestration

# ---------------------------------------------------------------- places (cities + spots)

PRIVACY_ZONES = ROOT / 'config' / 'privacy_zones.json'
_PLACES = None     # place_names.PlaceIndex, loaded on first use
_PLACE_IDS = {}    # (facet id, group key) → page id: fixed by the full pass, reused by the public one


_PROVINCE_FIX = None   # (trip, id) → province adcode, from config/province_overrides.json


def _place_of(r):
    """City and spot for a record; a hand-set province override (Duge Bridge's
    pin sits just over the Yunnan bank of a border river) files it there."""
    global _PLACES, _PROVINCE_FIX
    if _PLACES is None:
        from place_names import PlaceIndex
        _PLACES = PlaceIndex()
        geo = json.loads((ROOT / 'config' / 'geo' / 'china_provinces.geojson').read_text())
        code = {PROVINCE_ZH_EN.get(f['properties'].get('name')): f['properties'].get('adcode')
                for f in geo.get('features', [])}
        _PROVINCE_FIX = {(trip, pid): code.get(prov)
                         for trip, ids in (_load_json(PROVINCE_OVERRIDES) or {}).items()
                         for pid, prov in ids.items()}
    return _PLACES.lookup(r['lat'], r['lon'], _PROVINCE_FIX.get((r['trip'], r['id'])))


def _in_privacy_zone(r, zones):
    return any(dist_km(r['lat'], r['lon'], z['lat'], z['lon']) < z['radius_km'] for z in zones)


def _place_groups(records, level):
    """{(cc, name, city): {'photos', 'keys', 'zh', 'city_*'}} for level 'city' or 'spot'.
    Groups by name, not key: a town and the area around it can carry the same name
    ("Nashik"), and that is one place to a visitor. Spots inside a privacy zone are
    left out of both variants: a neighbourhood name there is too precise."""
    zones = (_load_json(PRIVACY_ZONES) or []) if level == 'spot' else []
    groups = {}
    for r in records:
        pl = _place_of(r)
        if not pl or not pl[level]:
            continue
        if level == 'spot' and (pl['spot'] == pl['city'] or (zones and _in_privacy_zone(r, zones))):
            continue   # the town a city is named after is the city page itself
        gk = (pl['cc'], pl[level]) + ((pl['city'],) if level == 'spot' else ())
        g = groups.setdefault(gk, {'photos': [], 'keys': set(), 'zh': None,
                                   'city': pl['city'], 'city_key': pl['city_key']})
        g['photos'].append(r)
        g['keys'].add(pl[f'{level}_key'])
        g['zh'] = g['zh'] or pl[f'{level}_zh']
    return groups


def _place_slug(name):
    """Page id for a place name, accents folded first ("Yümên" → yumen, where
    slugify alone gives "y-m-n"). Places only: other pages keep their ids."""
    import unicodedata
    return slugify(unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode()) or 'place'


def _place_ids(facet_id, groups, slug_of):
    """Page ids, unique within the facet and stable between the two variants."""
    taken = {v for (f, _), v in _PLACE_IDS.items() if f == facet_id}
    for gk in sorted(groups, key=lambda k: -len(groups[k]['photos'])):
        if (facet_id, gk) in _PLACE_IDS:
            continue
        base = slug_of(gk)
        pid = base
        for extra in (gk[0].lower(), *(slugify(x) for x in gk[2:]), 'x2', 'x3'):
            if pid not in taken:
                break
            pid = f'{base}-{extra}'
        _PLACE_IDS[(facet_id, gk)] = pid
        taken.add(pid)
    return {gk: _PLACE_IDS[(facet_id, gk)] for gk in groups}


def _country_sections(subs_by_cc, unit):
    from place_names import COUNTRY_NAMES
    order = sorted(subs_by_cc, key=lambda cc: -sum(s['count'] for s in subs_by_cc[cc]))
    return [{'id': cc.lower(), 'title': COUNTRY_NAMES.get(cc, cc), 'unit': unit,
             'subtiles': sorted(subs_by_cc[cc], key=lambda s: -s['count'])} for cc in order]


def facet_cities(facet, records, echo):
    """One page per city (or, out in the country, per area) with at least
    `min_photos` photos, in country sections. See place_names.py for what a city
    is. Each city lists its spot pages (facet_spots) to link to."""
    min_n = facet.get('min_photos', 5)
    groups = _place_groups(records, 'city')
    spot_groups = _place_groups(records, 'spot')
    groups = {k: g for k, g in groups.items() if len(g['photos']) >= min_n}
    ids = _place_ids(facet['id'], groups, lambda gk: _place_slug(gk[1]))
    spot_ids = _place_ids('spots', {k: g for k, g in spot_groups.items()
                                    if len(g['photos']) >= facet.get('spot_min_photos', min_n)},
                          lambda gk: _place_slug(gk[1]))
    aliases = _PLACES.aliases if _PLACES else {}
    by_cc, all_photos = {}, []
    for gk, g in groups.items():
        cc, name = gk
        spots = sorted(((spot_ids[sk], sk[1], len(sg['photos'])) for sk, sg in spot_groups.items()
                        if sk in spot_ids and sk[0] == cc and sk[2] == name), key=lambda x: -x[2])
        sub = _subtile_for({'id': ids[gk], 'name': name, 'name_zh': g['zh']}, g['photos'],
                           {'keys': sorted(g['keys']), 'cc': cc,
                            'aka': sorted({a for k in g['keys'] for a in aliases.get(k, [])}) or None,
                            'spots': [{'id': i, 'title': t} for i, t, _ in spots] or None})
        sub['subtitle'] = f"{len(spots)} spot{'s' if len(spots) != 1 else ''}" if spots else None
        by_cc.setdefault(cc, []).append({k: v for k, v in sub.items() if v is not None})
        all_photos.extend(g['photos'])
    sections = _country_sections(by_cc, 'city')
    years = sorted({y for sec in sections for s in sec['subtiles'] for y in s['years']}, reverse=True)
    n = sum(len(sec['subtiles']) for sec in sections)
    echo(f"  cities: {n} cities in {len(sections)} countries ({len(all_photos)} photos)")
    return {'kind': 'tiered_tilegroup', 'infographic': facet['infographic']['format'].format(value=n),
            'years': years, 'sections': sections, 'unit': 'city', 'unit_plural': 'cities',
            'search_placeholder': 'Search cities, countries'}, all_photos


def facet_spots(facet, records, echo):
    """One page per spot (the nearest town or neighbourhood, see place_names.py)
    with at least `min_photos` photos, in country sections, each naming its city."""
    min_n = facet.get('min_photos', 5)
    groups = {k: g for k, g in _place_groups(records, 'spot').items() if len(g['photos']) >= min_n}
    ids = _place_ids(facet['id'], groups, lambda gk: _place_slug(gk[1]))
    city_ids = {gk: pid for (f, gk), pid in _PLACE_IDS.items() if f == 'cities'}
    by_cc, all_photos = {}, []
    for gk, g in groups.items():
        cc, name, city = gk
        city_id = city_ids.get((cc, city))
        sub = _subtile_for({'id': ids[gk], 'name': name, 'name_zh': g['zh']}, g['photos'],
                           {'keys': sorted(g['keys']), 'cc': cc, 'subtitle': city,
                            'in_city': {'id': city_id, 'title': city} if city_id else None})
        by_cc.setdefault(cc, []).append({k: v for k, v in sub.items() if v is not None})
        all_photos.extend(g['photos'])
    sections = _country_sections(by_cc, 'spot')
    years = sorted({y for sec in sections for s in sec['subtiles'] for y in s['years']}, reverse=True)
    n = sum(len(sec['subtiles']) for sec in sections)
    echo(f"  spots: {n} spots in {len(sections)} countries ({len(all_photos)} photos)")
    return {'kind': 'tiered_tilegroup', 'infographic': facet['infographic']['format'].format(value=n),
            'years': years, 'sections': sections, 'unit': 'spot',
            'search_placeholder': 'Search spots, cities, countries'}, all_photos


FACET_BUILDERS = {
    'road_trips': facet_roads, 'bridges': facet_bridges,
    'province': facet_provinces, 'rooftopping': facet_roofs,
    'energy': facet_energy, 'highways': facet_highways,
    'stories': facet_stories, 'mountains': facet_mountains,
    'cities': facet_cities, 'spots': facet_spots,
}


def build_stats(coll):
    """Headline numbers for the collection masthead — all from the roster files."""
    def roster_for(rule):
        f = next((f for f in coll['facets'] if f.get('rule') == rule), None)
        return json.loads((ROOT / f['roster']).read_text()) if f and f.get('roster') else {}

    stats = {}
    pr = roster_for('province')
    if pr:
        stats['provinces'] = {'visited': len(pr.get('visited', [])), 'total': pr.get('total', 0)}
    rt = roster_for('road_trips')
    if rt:
        stats['km'] = round(sum(l.get('km', 0) or 0 for l in rt.get('trips', [])))
    br = roster_for('bridges').get('bridges', [])
    if br:
        stats['bridges'] = {'visited': sum(1 for b in br if b.get('done')),
                            'ranked_done': sum(1 for b in br if b.get('done') and b.get('rank')),
                            'ranked_total': sum(1 for b in br if b.get('rank'))}
    rf = roster_for('rooftopping')
    if rf:
        roofs_facet = next(f for f in coll['facets'] if f.get('rule') == 'rooftopping')
        if roofs_facet.get('bridges_roster'):
            # one total for every roster entry: buildings, towers, underground, bridges
            every = rf.get('buildings', []) + \
                photo_privacy.load_world_bridges(roofs_facet['bridges_roster'])[0]
            stats['structures'] = len(every)
        else:
            every = [b for b in rf.get('buildings', []) if b.get('category') != 'underground']
            stats['buildings'] = len(every)
        # cities/countries breakdowns only for pure-rooftopping collections (the China
        # masthead has its own places stat from the regions roster)
        if not any(f.get('rule') == 'province' for f in coll['facets']):
            cities = {b.get('city') for b in every if b.get('city')}
            countries = {b.get('country') for b in every if b.get('country')}
            if cities:
                stats['cities'] = len(cities)
            if countries:
                stats['countries'] = len(countries)
    mt = roster_for('mountains').get('mountains', [])
    if mt:
        summits = [m for m in mt if m.get('category') != 'pass']
        stats['mountains'] = len(summits)
        with_ele = [m for m in summits if m.get('ele_m') and m.get('reached', True)]
        if with_ele:
            top = max(with_ele, key=lambda m: m['ele_m'])
            stats['highest'] = {'name': top['name'], 'ele_m': top['ele_m']}
        # highest pass actually crossed (entries marked reached:false don't count)
        def crossed(m):
            return m.get('category') == 'pass' and m.get('ele_m') and m.get('reached', True)
        passes = [m for m in mt if crossed(m)]
        if passes:
            top = max(passes, key=lambda m: m['ele_m'])
            stats['highest_pass'] = {'name': top['name'], 'ele_m': top['ele_m']}
        countries = {m.get('country') for m in summits if m.get('country')}
        if countries and 'countries' not in stats:
            stats['countries'] = len(countries)
    regions_path = coll.get('regions')
    if regions_path and (ROOT / regions_path).exists():
        rg = json.loads((ROOT / regions_path).read_text())
        stats['places'] = sum(len(set(v)) for v in rg.get('provinces', {}).values())
    return stats


@click.command()
@click.option('--collection', default=None, help='Build only this collection id (default: all in config)')
@click.option('--category', 'do_category', is_flag=True, help='Also run the CLIP "By Category" pass (slow, free)')
@click.option('--force', is_flag=True, help='Ignore the CLIP cache')
def main(collection, do_category, force):
    cfg = json.loads(CLASSIFY_CONFIG.read_text())
    colls = [c for c in cfg['collections'] if collection in (None, c['id'])]
    if not colls:
        click.echo(f"No collection '{collection}' in {CLASSIFY_CONFIG}", err=True)
        sys.exit(1)
    # Per-photo privacy first: splits public-trip manifests (rooftop / bridge-fence
    # photos) and refreshes the image-proxy index; the map feeds the public variants.
    click.echo("Syncing photo privacy…")
    private_map = photo_privacy.sync(echo=click.echo)
    for coll in colls:
        build_collection(coll, do_category, force, private_map)
    emit_site_stats(click.echo)
    emit_gallery_covers(click.echo)
    emit_gallery_highlights(click.echo)
    emit_gallery_descriptions(click.echo)
    emit_gallery_regions(click.echo)
    emit_hashtags(click.echo)
    stamp_road_km(click.echo)
    stamp_trip_bounds(click.echo)
    save_dims_cache()
    # Site search reads the collections written above, so it goes last.
    from build_search import build as build_search
    build_search(click.echo)
    from build_link_pages import build as build_link_pages
    build_link_pages(click.echo)


def _all_subtiles(tile):
    return (tile.get('subtiles') or []) + [s for sec in (tile.get('sections') or [])
                                           for s in (sec.get('subtiles') or [])]


def _locked_subtile(s, full_s, cover=None):
    """A gated sub-tile on the public page: a locked placeholder behind the See All
    password. It may carry a cover (set in config/tile_covers.json) — that photo is
    served as a cover only (photo_privacy.cover_serve_map keeps it off the map).
    Carries the FULL photo count so the tile still reads 'N photos · locked'."""
    out = {'id': s['id'], 'title': s['title'], 'locked': True}
    if full_s and full_s.get('count') is not None:
        out['count'] = full_s['count']
    if cover:
        out['cover'] = cover
    return out


# Facets where a sub-tile can legitimately exist before any photo does: a visited
# province or a driven road leg whose trip is still a pending placeholder. Their
# rosters are the source of truth (the km / visited count already reflect them), so
# the tile stays on the page, muted, instead of rendering empty or vanishing.
_PENDING_RULES = {'province', 'road_trips', 'mountains'}
PENDING_LABEL = 'Photos pending'


def _mark_pending(tile, rule):
    """Turn 'visited/driven but no photos anywhere' sub-tiles into pending tiles.
    Applied to the FULL build; the public build gets the same treatment inside
    _mark_not_public, which can tell "no photos yet" from "photos, all private"."""
    if rule not in _PENDING_RULES:
        return
    for s in _all_subtiles(tile):
        if s.get('done') and not s.get('photos'):
            s['done'] = False
            # a facet can supply its own label via pending_label
            s['pending'] = s.pop('pending_label', None) or PENDING_LABEL
            # A road leg back from the trip already has its merged route on the map
            # even with no photos processed — let the tile open it.
            if s.get('trip') and (WEB_TRIPS / s['trip'] / 'route.geojson').exists():
                s['has_route'] = True


def _mark_not_public(pub_tile, full_tile, id_index):
    """Reconcile a derived facet's public variant against the full build:
    - stamp every sub-tile with the FULL (public+private) photo count, so counts
      shown on tiles reflect the real total regardless of privacy;
    - sub-tiles that have photos in full but none in public contain ONLY private
      photos → render as a locked (password-gated) tile. The locked tile's cover
      comes from config/tile_covers.json (resolved against the FULL index, since the
      photo is private) so covers stay maintainable in one place."""
    full_by_id = {s['id']: s for s in _all_subtiles(full_tile)}
    covers = TILE_COVERS.get(pub_tile.get('id')) or {}
    def walk(subtiles):
        for i, s in enumerate(subtiles):
            f = full_by_id.get(s['id'])
            if f and f.get('count') is not None:
                s['count'] = f['count']
            if s.get('done') and not s.get('photos'):
                if f and f.get('photos'):
                    spec = covers.get(s.get('title'))
                    cover = resolve_cover(spec, id_index, []) if spec else None
                    subtiles[i] = _locked_subtile(s, f, cover)
                elif f and not f.get('done') and f.get('pending'):
                    # Nothing private to hide either: the trip's photos simply
                    # aren't processed yet. Same muted pending tile as the full build.
                    s['done'] = False
                    s['pending'] = f['pending']
                    if f.get('has_route'):
                        s['has_route'] = True
    walk(pub_tile.get('subtiles') or [])
    for sec in pub_tile.get('sections') or []:
        walk(sec.get('subtiles') or [])
    # Facets that skip entries without photos (mountains): restore sub-tiles that
    # exist only in the full build as locked tiles, in the full build's order.
    pub_secs = {sec['id']: sec for sec in pub_tile.get('sections') or []}
    for fsec in full_tile.get('sections') or []:
        psec = pub_secs.get(fsec['id'])
        have = {s['id'] for s in (psec['subtiles'] if psec else [])}
        missing = [s for s in fsec.get('subtiles') or [] if s['id'] not in have and s.get('photos')]
        if not missing:
            continue
        if psec is None:
            psec = {k: v for k, v in fsec.items() if k != 'subtiles'}
            psec['subtiles'] = []
            pub_tile.setdefault('sections', []).append(psec)
            pub_secs[fsec['id']] = psec
        by_id = {s['id']: s for s in psec['subtiles']}
        rebuilt = []
        for f in fsec['subtiles']:
            if f['id'] in by_id:
                rebuilt.append(by_id[f['id']])
            elif f.get('photos'):
                spec = covers.get(f.get('title'))
                rebuilt.append(_locked_subtile(f, f, resolve_cover(spec, id_index, []) if spec else None))
        psec['subtiles'] = rebuilt
    if pub_tile.get('sections'):
        order = {sec['id']: i for i, sec in enumerate(full_tile.get('sections') or [])}
        pub_tile['sections'].sort(key=lambda sec: order.get(sec['id'], 99))


def _public_covers_only(tile, pub_ref_set):
    """Public variant: keep each sub-tile cover inside the public photo set,
    falling back to the tile's first landscape (or no cover on a locked tile)."""
    for s in _all_subtiles(tile):
        c = s.get('cover')
        if not c or (c['trip'], c['id']) in pub_ref_set:
            continue
        if s.get('locked') or not s.get('photos'):
            s.pop('cover', None)
        else:
            s['cover'] = next((p for p in s['photos'] if p.get('ar', 1) > 1), s['photos'][0])


_WITHHELD = None


def withheld():
    """photo_privacy.withheld_refs(), read once per run (after the privacy sync)."""
    global _WITHHELD
    if _WITHHELD is None:
        _WITHHELD = photo_privacy.withheld_refs()
    return _WITHHELD


_ELIGIBLE = None


def cover_eligible():
    """photo_privacy.cover_eligible_refs(), read once per run."""
    global _ELIGIBLE
    if _ELIGIBLE is None:
        _ELIGIBLE = photo_privacy.cover_eligible_refs()
    return _ELIGIBLE


def _transplant_covers(tile, cover_tile):
    """Copy tile and sub-tile covers from a build of the same facet over the cover
    pool (cover_eligible) onto the real public build, matching sub-tiles by id."""
    if cover_tile.get('cover'):
        tile['cover'] = cover_tile['cover']
    by_id = {s['id']: s for s in _all_subtiles(cover_tile)}
    for s in _all_subtiles(tile):
        c = (by_id.get(s['id']) or {}).get('cover')
        if c:
            s['cover'] = c


def _cover_refs(node, out=None):
    """Every (trip, id) a public file uses as a cover / hero_cover."""
    out = set() if out is None else out
    if isinstance(node, list):
        for v in node:
            _cover_refs(v, out)
    elif isinstance(node, dict):
        for key in ('cover', 'hero_cover'):
            c = node.get(key)
            if isinstance(c, dict) and c.get('id'):
                out.add((c.get('trip'), c['id']))
        for k, v in node.items():
            if k != 'photos':
                _cover_refs(v, out)
    return out


def withheld_cover():
    """Withheld photos that may not be a cover either: not served by the image proxy
    as a cover (its force_public list in functions/photos/private_index.json) and
    not cover-eligible (those get served once recorded in .switch_covers.json)."""
    try:
        idx = json.loads(photo_privacy.PRIVATE_INDEX.read_text())
    except (OSError, json.JSONDecodeError):
        return withheld()
    served = {(s, i) for s, ids in (idx.get('force_public') or {}).items() for i in ids}
    private = {(s, i) for s, ids in (idx.get('private_photos') or {}).items() for i in ids}
    return (withheld() | private) - served - cover_eligible()


def _drop_withheld_covers(node, held):
    """Last pass over a public file: a cover (or hero_cover) on a photo in `held`
    (withheld_cover()) falls back to the tile's first public landscape, else goes,
    so a public tile never points at an image the proxy refuses."""
    if isinstance(node, list):
        for v in node:
            _drop_withheld_covers(v, held)
        return
    if not isinstance(node, dict):
        return
    for key in ('cover', 'hero_cover'):
        c = node.get(key)
        if isinstance(c, dict) and (c.get('trip'), c.get('id')) in held:
            pool = [p for p in (node.get('photos') or []) if isinstance(p, dict)
                    and (p.get('trip'), p.get('id')) not in held]
            if pool and not node.get('locked'):
                node[key] = next((p for p in pool if p.get('ar', 1) > 1), pool[0])
            else:
                node.pop(key)
    for k, v in node.items():
        if k != 'photos':
            _drop_withheld_covers(v, held)


def _filter_tile_refs(tile, pub_ref_set):
    """Public copy of a carried (AI) tile: drop refs to private photos."""
    t = copy.deepcopy(tile)
    for i, s in enumerate(t.get('subtiles') or []):
        before = len(s.get('photos') or [])
        s['photos'] = [p for p in (s.get('photos') or []) if (p['trip'], p['id']) in pub_ref_set]
        if before and not s['photos']:
            t['subtiles'][i] = _locked_subtile(s, s)
        elif s.get('cover') and (s['cover']['trip'], s['cover']['id']) not in pub_ref_set:
            s['cover'] = next((p for p in s['photos'] if p.get('ar', 1) > 1), s['photos'][0]) if s['photos'] else None
    return t


def apply_subtile_covers(tile, id_index):
    """User-pinned per-subtile covers from config/tile_covers.json, keyed by the
    facet id section (provinces/bridges/roofs/roads) and the subtile title."""
    mapping = TILE_COVERS.get(tile['id']) or {}
    if not mapping:
        return
    for s in _all_subtiles(tile):
        spec = mapping.get(s.get('title'))
        if spec:
            ref = resolve_cover(spec, id_index, [])
            if ref:
                s['cover'] = ref


def _locked_stub(facet, full_tile, pub_records, spec):
    """Hub tile for a gated facet on the public page: cover + stat, no photo lists.
    `locked_title` on the facet gives the tile a different name for locked visitors."""
    stub = {'id': full_tile['id'], 'title': facet.get('locked_title') or full_tile['title'],
            'kind': 'locked', 'locked': True}
    if full_tile.get('infographic'):
        stub['infographic'] = full_tile['infographic']
    if spec and spec != 'auto':
        # Hand-picked cover — kept as-is (whitelist it via photo_privacy force_public
        # if it's a protected photo, or the image proxy will block it for visitors).
        stub['cover'] = full_tile.get('cover')
    else:
        # Auto cover must be loadable by the public: pick from the facet's public pool.
        quiet = lambda *a, **k: None
        try:
            _, pool = FACET_BUILDERS[facet['rule']](facet, pub_records, quiet)
        except Exception:
            pool = []
        stub['cover'] = pick_cover(pool) or full_tile.get('cover')
    return stub


BRIDGE_PUBLIC_COVERS = ROOT / 'config' / 'bridge_public_covers.json'
PHONE_TRIPS = ROOT / 'web' / 'phone' / 'trips'
BRIDGE_THUMBS = ROOT / 'web' / 'previews' / 'bridges'   # gitignored, deployed, public


def _phone_bridge_thumb(sub_id, pick, echo):
    """A phone photo picked as a bridge's public thumbnail. The phone library is
    local-only (never deployed), so the picked display webp is copied, downsized,
    into web/previews/bridges/ (public path) → {src, ar}. Copied once per pick."""
    from PIL import Image
    src = PHONE_TRIPS / pick['phone_trip'] / 'display' / f"{pick['id']}.webp"
    dest = BRIDGE_THUMBS / f"{sub_id}--{pick['id']}.webp"
    if not dest.exists():
        if not src.exists():
            echo(f"  ⚠ bridge preview: phone photo {pick['phone_trip']}/{pick['id']} not found")
            return None
        BRIDGE_THUMBS.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as im:
            im.thumbnail((1600, 1600))
            im.save(dest, 'WEBP', quality=85)
    for stale in BRIDGE_THUMBS.glob(f'{sub_id}--*.webp'):   # an earlier, replaced pick
        if stale != dest:
            stale.unlink()
    with Image.open(dest) as im:
        w, h = im.size
    return {'src': f'previews/bridges/{dest.name}', 'ar': round(w / h, 3)}


def _bridge_preview(full_tile, pub_ref_set, echo):
    """Bridges tile for locked visitors (facet `public_preview`): the same ranked
    list + pin map as the full page, but no galleries. Each bridge keeps only ONE
    public thumbnail — the pick in config/bridge_public_covers.json (a public photo,
    or a phone photo for bridges with none), else its own cover if public, else the
    first public landscape — and its photo count. Photo lists never ship, and a
    private pinned cover is never used.
    Renders live under /collections/ (gated), so their links are dropped too.
    Roster bridges flagged `private_only` are left out of the preview entirely."""
    picks = (_load_json(BRIDGE_PUBLIC_COVERS) or {}).get('covers', {})
    t = copy.deepcopy(full_tile)
    t['preview'] = True
    t['subtiles'] = [s for s in t.get('subtiles') or [] if not s.get('private_only')]
    for sec in t.get('sections') or []:
        sec['subtiles'] = [s for s in sec.get('subtiles') or [] if not s.get('private_only')]
    no_thumb = []
    for s in _all_subtiles(t):
        photos = s.pop('photos', None) or []
        s.pop('renders', None)
        if not photos:
            continue
        s['count'] = len(photos)
        pub = [p for p in photos if (p['trip'], p['id']) in pub_ref_set]
        pick = picks.get(s['title']) or {}
        cover = None
        if pick.get('phone_trip'):
            cover = _phone_bridge_thumb(s['id'], pick, echo)
        elif pick:
            cover = next((p for p in pub if p['id'] == pick.get('id') and p['trip'] == pick.get('trip')), None)
            if cover is None:
                echo(f"  ⚠ bridge preview: {s['title']} pick {pick.get('trip')}/{pick.get('id')} "
                     f"is not a public photo of this bridge — ignored")
        if cover is None and s.get('cover') and (s['cover'].get('trip'), s['cover'].get('id')) in pub_ref_set:
            cover = s['cover']
        if cover is None and pub:
            cover = next((p for p in pub if p.get('ar', 1) > 1), pub[0])
        if cover:
            s['cover'] = {k: cover[k] for k in ('trip', 'id', 'src', 'ar') if k in cover}
        else:
            s.pop('cover', None)
            no_thumb.append(s['title'])
    if no_thumb:
        echo(f"  bridges preview: no public thumbnail for {', '.join(no_thumb)}")
    return t


def _load_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, json.JSONDecodeError):
        return None


def build_collection(coll, do_category, force, private_map):
    click.echo(f"Building collection: {coll['title']}")
    prov_index = ProvinceIndex(ROOT / coll['province_geojson']) if coll.get('province_geojson') else None
    records = load_member_photos(prov_index, set(coll.get('exclude_provinces', [])), click.echo)
    for r in records:
        r['private'] = (not r['public']) or (r['id'] in private_map.get(r['trip'], frozenset()))
    id_index = build_id_index(records)

    # Gated collections (e.g. Rooftopping) ship one full file behind the See All
    # gate; public collections ship <id>.json (filtered) + <id>.all.json (gated).
    gated = coll.get('access') == 'gated'
    full_path = OUT_DIR / (f"{coll['id']}.json" if gated else f"{coll['id']}.all.json")

    # Previous output — used to carry the (expensive) AI category tile through
    # derived-only runs, so a plain `build_collections.py` never drops it.
    prev_tiles = {}
    for prev_path in (full_path, OUT_DIR / f"{coll['id']}.json"):
        if prev_path.exists():
            try:
                prev_tiles = {t['id']: t for t in json.loads(prev_path.read_text()).get('tiles', [])
                              if not t.get('locked')}
                break
            except (OSError, json.JSONDecodeError):
                pass

    tiles = []
    for facet in coll['facets']:
        if facet.get('enabled') is False:
            click.echo(f"  {facet['id']}: disabled in config — skipped")
            continue
        rule = facet.get('rule')
        if facet['type'] == 'ai':
            if not do_category:
                if facet['id'] in prev_tiles:
                    click.echo(f"  category: kept previous result (pass --category to re-run CLIP)")
                    kept = prev_tiles[facet['id']]
                    for s in kept.get('subtiles', []):  # normalize older outputs
                        if s.get('photos'):
                            s['done'] = True
                    tiles.append(kept)
                else:
                    click.echo(f"  category: skipped (pass --category to run CLIP)")
                continue
            cat_records = [r for r in records if r['public']] if facet.get('public_only') else records
            if facet.get('public_only'):
                click.echo(f"  category: public-only ({len(cat_records)}/{len(records)} photos)")
            result, pool = facet_category(facet, cat_records, force, click.echo)
        else:
            result, pool = FACET_BUILDERS[rule](facet, records, click.echo)
        if result is None:
            continue
        result['id'] = facet['id']
        result['title'] = facet['title']
        result['cover'] = (resolve_cover(cover_spec(coll['id'], facet['id'], facet.get('cover')),
                                         id_index, pool)
                           or result.get('auto_cover'))
        result.pop('auto_cover', None)
        apply_subtile_covers(result, id_index)
        _mark_pending(result, rule)
        tiles.append(result)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    base = {
        'id': coll['id'], 'title': coll['title'], 'subtitle': coll.get('subtitle', ''),
        # Hub blurb under the stat strip: a list of paragraphs, the first read as
        # the standfirst (see buildMasthead in web/js/china.js).
        'description': coll.get('description', []),
        'stats': build_stats(coll),
        'generated': datetime.now().isoformat(timespec='seconds'),
    }
    hero_spec = cover_spec(coll['id'], 'hero', coll.get('hero_cover'))
    full_path.write_text(json.dumps(
        {**base, 'hero_cover': resolve_cover(hero_spec, id_index, records),
         'tiles': tiles}, indent=2, ensure_ascii=False))
    click.echo(f"\n✓ Wrote {full_path.relative_to(ROOT)} ({len(tiles)} tiles)")
    if gated:
        return

    # ---- public variant: no private photos, gated facets reduced to locked tiles
    pub_records = [r for r in records if not r['private']]
    # While a switch withholds photos that are otherwise public, tile covers still
    # come from the usual (switch-on) pool: photo_privacy.cover_eligible_refs().
    extra = cover_eligible()
    cover_records = [r for r in records if not r['private'] or (r['trip'], r['id']) in extra] if extra else None
    cover_ref_set = {(r['trip'], r['id']) for r in cover_records} if extra else None
    pub_ref_set = {(r['trip'], r['id']) for r in pub_records}
    pub_index = build_id_index(pub_records)
    full_by_id = {t['id']: t for t in tiles}
    quiet = lambda *a, **k: None
    pub_tiles = []
    previews = {}   # tile index → its public-preview variant (see china.preview.json below)
    for facet in coll['facets']:
        if facet.get('enabled') is False:
            continue
        full_tile = full_by_id.get(facet['id'])
        if full_tile is None:
            continue
        spec = cover_spec(coll['id'], facet['id'], facet.get('cover'))
        if facet.get('locked') and facet.get('public_preview') and facet.get('rule') == 'bridges':
            # Open to everyone as a gallery-less preview — but only while the owner
            # flag is on, so both variants ship: the original locked stub stays in
            # <id>.json and the preview goes to <id>.preview.json, which the
            # middleware serves in its place when settings.bridgesPreview allows.
            stub = _locked_stub(facet, full_tile, cover_records or pub_records, spec)
            preview = _bridge_preview(full_tile, pub_ref_set, click.echo)
            preview['cover'] = stub.get('cover')   # same hub cover either way
            previews[len(pub_tiles)] = preview
            pub_tiles.append(stub)
            continue
        if facet.get('locked'):
            pub_tiles.append(_locked_stub(facet, full_tile, cover_records or pub_records, spec))
            continue
        if facet['type'] == 'ai':
            pub_tiles.append(_filter_tile_refs(full_tile, pub_ref_set))
            continue
        if facet.get('rule') == 'stories':
            # Same tiles as blogs.html for everyone: gated blogs stay listed and
            # lock client-side, rather than vanishing with their private trips.
            pub_tiles.append(copy.deepcopy(full_tile))
            continue
        def derive(recs, ref_set):
            result, pool = FACET_BUILDERS[facet['rule']](facet, recs, quiet)
            result['id'] = facet['id']
            result['title'] = facet['title']
            # Hand-pinned covers (config/tile_covers.json) resolve against the FULL index,
            # so a private pick still resolves to the intended photo — it's served cover-only
            # via photo_privacy.cover_serve_map and never enters the public manifests/map.
            # The public `pool`/records remain the fallback for auto ('auto'/None) covers.
            result['cover'] = resolve_cover(spec, id_index, pool)
            apply_subtile_covers(result, id_index)
            # `public_only`: the public file shows public photos and nothing else (the
            # Places pages): no locked tiles naming places only private trips reached,
            # no counts that include private photos.
            if not facet.get('public_only'):
                _mark_not_public(result, full_tile, id_index)
            if facet['id'] not in photo_privacy.PRIVATE_COVER_SECTIONS:
                _public_covers_only(result, ref_set)
            return result
        result = derive(pub_records, pub_ref_set)
        if cover_records is not None:
            # covers as the usual rules pick them; membership stays as above
            _transplant_covers(result, derive(cover_records, cover_ref_set))
        pub_tiles.append(result)

    pub_path = OUT_DIR / f"{coll['id']}.json"
    pub_doc = {**base, 'hero_cover': resolve_cover(hero_spec, id_index, cover_records or pub_records), 'tiles': pub_tiles}
    _drop_withheld_covers(pub_doc, withheld_cover())
    used = _cover_refs(pub_doc)
    pub_path.write_text(json.dumps(pub_doc, indent=2, ensure_ascii=False))
    locked_n = sum(1 for t in pub_tiles if t.get('locked'))
    click.echo(f"✓ Wrote {pub_path.relative_to(ROOT)} (public: {len(pub_records)}/{len(records)} photos, "
               f"{locked_n} locked tiles)")
    preview_path = OUT_DIR / f"{coll['id']}.preview.json"
    if previews:
        pv_tiles = [previews.get(i, t) for i, t in enumerate(pub_tiles)]
        pv_doc = {**base, 'hero_cover': resolve_cover(hero_spec, id_index, cover_records or pub_records), 'tiles': pv_tiles}
        _drop_withheld_covers(pv_doc, withheld_cover())
        used |= _cover_refs(pv_doc)
        preview_path.write_text(json.dumps(pv_doc, indent=2, ensure_ascii=False))
        click.echo(f"✓ Wrote {preview_path.relative_to(ROOT)} (public preview: "
                   f"{', '.join(pv_tiles[i]['id'] for i in previews)})")
    elif preview_path.exists():
        preview_path.unlink()
    photo_privacy.save_switch_covers(f"collection:{coll['id']}", used & extra)


_COVER_IDX = None


def _cover_id_index():
    """{id / normalised-stem / trip-qualified → {trip,id}} across every processed
    trip's FULL manifest — resolves tile-cover filepaths from tile_covers.json.
    Built once and cached."""
    global _COVER_IDX
    if _COVER_IDX is None:
        idx = {}
        for mf in sorted(WEB_TRIPS.glob('*/manifest.json')):
            man = photo_privacy.load_full_manifest(mf.parent)
            for ph in (man or {}).get('photos', []):
                rec = {'trip': mf.parent.name, 'id': ph['id']}
                norm = re.split(r'-Enhanced|-NR|-SAI|-2$', ph['id'])[0]
                idx.setdefault(ph['id'], rec)
                idx.setdefault(norm, rec)
                idx[f"{rec['trip']}/{ph['id']}"] = rec
                idx.setdefault(f"{rec['trip']}/{norm}", rec)
        _COVER_IDX = idx
    return _COVER_IDX


def resolve_tile_cover(spec, dest_prefix, key, echo):
    """Resolve one tile_covers.json value:
      - a local edit filepath / bare stem → {trip, id} (matched by filename);
      - an existing web-relative asset (e.g. previews/foo.jpg) → {src: spec};
      - any other local image file → copied into web/previews/ → {src: ...}.
    Returns None (and warns) if the spec is empty or unresolvable."""
    if not spec:
        return None
    idx = _cover_id_index()
    stem = Path(spec).stem
    norm = re.split(r'-Enhanced|-NR|-SAI', stem)[0]
    rec = None
    for slug in (trips_for_spec(spec) if '/' in spec else []):
        rec = idx.get(f'{slug}/{stem}') or idx.get(f'{slug}/{norm}')
        if rec:
            break
    rec = rec or idx.get(stem) or idx.get(norm)
    if rec:
        return rec
    if (ROOT / 'web' / spec).exists():               # already a web-relative asset
        return {'src': spec}
    p = Path(spec)
    if p.exists() and p.suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp'):
        import shutil
        dest_dir = ROOT / 'web' / 'previews'
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / f'{dest_prefix}-{key}{p.suffix.lower()}'
        shutil.copy2(p, dest)
        return {'src': f'previews/{dest.name}'}
    echo(f"  ⚠ {dest_prefix} cover '{key}': could not resolve {spec!r}")
    return None


def emit_gallery_covers(echo):
    """Per-trip cover overrides for the Galleries index (galleries.html), from
    config/tile_covers.json 'galleries' (keyed by trip id, e.g. '2024-japan').
    Trips with no entry auto-pick a cover client-side, so this file only carries
    the pinned ones → web/collections/gallery_covers.json. Every pin is in
    gallery_covers.all.json, which the pages use once unlocked."""
    section = TILE_COVERS.get('galleries') or {}
    covers, every = {}, {}
    private_trips = set(json.loads(photo_privacy.PRIVATE_INDEX.read_text()).get('private_trips') or [])
    held = withheld_cover()
    for key, spec in section.items():
        if key.startswith('_') or not spec:
            continue
        rec = resolve_tile_cover(spec, 'gallery', key, echo)
        if not rec:
            continue
        every[key] = rec
        if key in private_trips or rec.get('trip') in private_trips:
            continue
        if (rec.get('trip'), rec.get('id')) in held:
            echo(f"  gallery cover for {key} is withheld, so the page picks one from the public photos")
            continue
        covers[key] = rec
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / 'gallery_covers.json').write_text(json.dumps(covers, indent=2))
    (OUT_DIR / 'gallery_covers.all.json').write_text(json.dumps(every, indent=2))
    echo(f"✓ Wrote web/collections/gallery_covers.json ({len(covers)} pinned cover"
         f"{'' if len(covers) == 1 else 's'})")


def emit_gallery_descriptions(echo):
    """Per-trip summaries (config/gallery_descriptions.json) →
    web/collections/gallery_descriptions.json, shown at the top of the gallery
    page. Fail-closed: only trips the index marks public are published, since the
    file is readable by locked visitors."""
    cfg_path = ROOT / 'config' / 'gallery_descriptions.json'
    if not cfg_path.exists():
        return
    texts = json.loads(cfg_path.read_text()).get('descriptions') or {}
    index = json.loads((WEB_TRIPS / 'index.json').read_text())
    public = {t['id'] for t in index.get('trips', []) if t.get('public') is True}
    out = {}
    for slug, text in texts.items():
        if slug not in public:
            echo(f"  ⚠ descriptions: trip '{slug}' not a public trip — skipped")
        elif (text or '').strip():
            out[slug] = text.strip()
    (OUT_DIR / 'gallery_descriptions.json').write_text(json.dumps(out, indent=2, ensure_ascii=False))
    echo(f"✓ Wrote web/collections/gallery_descriptions.json ({len(out)} trip(s))")


def emit_hashtags(echo):
    """Theme hashtags the Posts page fills into Xiaohongshu captions (config/hashtags.json)
    → web/collections/hashtags.json. Nothing private in it (a tag list), so it is
    published as is, normalised to lowercase #letters/digits."""
    cfg_path = ROOT / 'config' / 'hashtags.json'
    if not cfg_path.exists():
        return
    cfg = json.loads(cfg_path.read_text())

    def tag(t):
        t = ''.join(c for c in unicodedata.normalize('NFD', str(t)) if not unicodedata.combining(c))
        t = ''.join(c for c in t.lower() if c.isalnum())
        return f'#{t}' if t else None

    def tags(ts):
        return list(dict.fromkeys(x for x in map(tag, ts or []) if x))
    out = {'tags': tags(cfg.get('tags')), 'sony': tags(cfg.get('sony', ['#sonyalpha'])),
           'by_country': {(tag(k) or '#')[1:]: tags(v) for k, v in (cfg.get('by_country') or {}).items() if tag(k)}}
    (OUT_DIR / 'hashtags.json').write_text(json.dumps(out, indent=2, ensure_ascii=False))
    echo(f"✓ Wrote web/collections/hashtags.json ({len(out['tags'])} tag(s), "
         f"{len(out['by_country'])} countr{'y' if len(out['by_country']) == 1 else 'ies'})")


def emit_gallery_regions(echo):
    """Regions visited per trip (config/gallery_regions.json), shown under the title
    on the gallery page. Public and publish-from-private trips →
    web/collections/gallery_regions.json (readable when locked); fully private
    trips → gallery_regions.all.json, which the middleware gates behind See All."""
    cfg_path = ROOT / 'config' / 'gallery_regions.json'
    if not cfg_path.exists():
        return
    regions = json.loads(cfg_path.read_text()).get('regions') or {}
    index = json.loads((WEB_TRIPS / 'index.json').read_text())
    pfp_path = ROOT / 'config' / 'public_from_private.json'
    pfp = set(json.loads(pfp_path.read_text()).get('trips') or {}) if pfp_path.exists() else set()
    known = {t['id']: t.get('public') is True or t['id'] in pfp for t in index.get('trips', [])}
    public, private = {}, {}
    for slug, text in regions.items():
        if slug not in known:
            echo(f"  ⚠ regions: trip '{slug}' not in the index — skipped")
        elif (text or '').strip():
            (public if known[slug] else private)[slug] = text.strip()
    for name, data in (('gallery_regions.json', public), ('gallery_regions.all.json', private)):
        (OUT_DIR / name).write_text(json.dumps(data, indent=2, ensure_ascii=False))
    echo(f"✓ Wrote web/collections/gallery_regions.json ({len(public)} public, "
         f"{len(private)} private trip(s))")


def emit_gallery_highlights(echo):
    """Hand-picked per-trip highlight photos (tools/gallery_highlights_picker.py →
    config/gallery_highlights.json) → web/collections/gallery_highlights.json.
    Ids are validated against each trip's full manifest; trips without picks get
    no entry, and their gallery renders no Highlights section. The picker also
    emits this file directly on Apply — this keeps it in sync on full builds."""
    cfg_path = ROOT / 'config' / 'gallery_highlights.json'
    if not cfg_path.exists():
        return
    picks = json.loads(cfg_path.read_text()).get('highlights') or {}
    out = {}
    for slug, ids in picks.items():
        man = photo_privacy.load_full_manifest(WEB_TRIPS / slug)
        if not man:
            echo(f"  ⚠ highlights: trip '{slug}' not processed — skipped")
            continue
        known = {p['id'] for p in man.get('photos', [])}
        for bad in [i for i in ids if i not in known]:
            echo(f"  ⚠ highlights: {slug}/{bad} not in manifest — skipped")
        valid = [i for i in ids if i in known]
        if valid:
            out[slug] = valid
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / 'gallery_highlights.json').write_text(json.dumps(out, indent=2))
    echo(f"✓ Wrote web/collections/gallery_highlights.json "
         f"({len(out)} galler{'y' if len(out) == 1 else 'ies'})")


def stamp_road_km(echo):
    """Stamp `road_km` on trips/index.json entries for trips that were road trips: the
    sum of the km recorded for every roster leg (world + China road-trip rosters) whose
    `trip` names that trip. Only roster figures are used, never the GPS line length,
    which drift and recording gaps make unreliable. The map shows it on the route.
    Legs with a `part` (a labelled piece of the trip's route, see options.route_parts
    in trips.json) are also kept per part in `road_km_parts`."""
    km, parts = {}, {}
    for f in ('world_road_trips.json', 'china_road_trips.json'):
        p = ROOT / 'config' / f
        if not p.exists():
            continue
        for leg in json.loads(p.read_text()).get('trips', []):
            if leg.get('trip') and leg.get('km'):
                km[leg['trip']] = km.get(leg['trip'], 0) + float(leg['km'])
                if leg.get('part'):
                    tp = parts.setdefault(leg['trip'], {})
                    tp[leg['part']] = tp.get(leg['part'], 0) + float(leg['km'])
    idx_path = WEB_TRIPS / 'index.json'
    idx = json.loads(idx_path.read_text())
    stamped = 0
    for t in idx.get('trips', []):
        name = next((n for n in km if slugify(n) == t['id'] or n == t.get('name')), None)
        if name:
            t['road_km'] = round(km[name])
            stamped += 1
        else:
            t.pop('road_km', None)
        if name and parts.get(name):
            t['road_km_parts'] = {k: round(v) for k, v in parts[name].items()}
        else:
            t.pop('road_km_parts', None)
    idx_path.write_text(json.dumps(idx, indent=2))
    echo(f"✓ Road-trip km on {stamped} trips in trips/index.json")


def stamp_trip_bounds(echo):
    """Stamp `bounds` [[south, west], [north, east]] on PUBLIC trips in trips/index.json,
    from the photos in the public manifest (or a placeholder's pins), so the map can
    frame everything the moment the index arrives instead of after every trip loads.
    Routes are left out on purpose: the deployed routes are trimmed around private
    places, and a box drawn from the untrimmed local route could extend into one."""
    idx_path = WEB_TRIPS / 'index.json'
    idx = json.loads(idx_path.read_text())
    stamped = 0
    for t in idx.get('trips', []):
        t.pop('bounds', None)
        if t.get('public') is False:
            continue
        pts = []
        mf = WEB_TRIPS / t['id'] / 'manifest.json'
        if mf.exists():
            pts = [(p['lat'], p['lon']) for p in json.loads(mf.read_text()).get('photos', [])
                   if p.get('lat') is not None and p.get('lon') is not None]
        elif t.get('pending'):
            locs = t.get('locations') or ([{'location': t['location']}] if t.get('location') else [])
            pts = [tuple(l['location']) for l in locs if l.get('location')]
        if pts:
            lats, lons = [p[0] for p in pts], [p[1] for p in pts]
            t['bounds'] = [[round(min(lats), 4), round(min(lons), 4)],
                           [round(max(lats), 4), round(max(lons), 4)]]
            stamped += 1
    idx_path.write_text(json.dumps(idx, indent=2))
    echo(f"✓ Map bounds on {stamped} public trips in trips/index.json")


def emit_site_stats(echo):
    """All-time travel stats for the landing page → web/collections/site_stats.json.
    Flights from config/travel_stats.json (user-maintained); driven km summed from the
    world + China road-trip rosters; countries from the processed trips index."""
    stats = {}
    ts_path = ROOT / 'config' / 'travel_stats.json'
    ts = {}
    if ts_path.exists():
        ts = json.loads(ts_path.read_text())
        stats['flights'] = ts.get('flights', {})
        stats['flown_km'] = ts.get('flown_km')
        stats['flown_time'] = ts.get('flown_time')
    # Every photo on the site, hidden ones included: a split trip's manifest.json
    # is only its public view, so count the full manifest.all.json where present.
    stats['photos'] = sum(
        len(json.loads((mf.parent / 'manifest.all.json').read_text()
                       if (mf.parent / 'manifest.all.json').exists() else mf.read_text())
            .get('photos', []))
        for mf in sorted(WEB_TRIPS.glob('*/manifest.json'))
    )
    wr_path = ROOT / 'config' / 'world_roofs.json'
    if wr_path.exists():
        # every Urbex roster entry (buildings, towers, underground, bridges)
        stats['structures'] = (len(json.loads(wr_path.read_text()).get('buildings', []))
                               + len(photo_privacy.load_world_bridges()[0]))
    driven, legs = 0.0, 0
    for f in ('world_road_trips.json', 'china_road_trips.json'):
        p = ROOT / 'config' / f
        if p.exists():
            trips = json.loads(p.read_text()).get('trips', [])
            driven += sum(t.get('km', 0) or 0 for t in trips)
            legs += len(trips)
    stats['driven_km'] = round(driven)
    stats['road_trips'] = legs
    # countries / trips: the user-maintained figures are authoritative (the trips
    # index only covers processed trips and undercounts)
    idx_path = WEB_TRIPS / 'index.json'
    idx = json.loads(idx_path.read_text()) if idx_path.exists() else {}
    if ts.get('countries_visited'):
        stats['countries'] = ts['countries_visited']
    elif idx:
        stats['countries'] = len({c for t in idx.get('trips', []) for c in (t.get('countries') or [])})
    if ts.get('trips_visited'):
        stats['trips'] = ts['trips_visited']
    elif idx:
        stats['trips'] = len(idx.get('trips', []))

    # landing-page tile covers from config/tile_covers.json 'home': a photo
    # filepath resolves to {trip, id}; any other image file (e.g. a map
    # screenshot) is copied into web/previews/ and referenced by path.
    covers = {}
    for key, spec in (TILE_COVERS.get('home') or {}).items():
        rec = resolve_tile_cover(spec, 'home', key, echo)
        if rec:
            covers[key] = rec
    if covers:
        stats['covers'] = covers
    (OUT_DIR / 'site_stats.json').write_text(json.dumps(stats, indent=2))
    echo(f"✓ Wrote web/collections/site_stats.json "
         f"(photos={stats.get('photos')}, trips={stats.get('trips')}, "
         f"flights={stats.get('flights', {}).get('total')}, driven={stats['driven_km']:,} km, "
         f"countries={stats.get('countries')})")


if __name__ == '__main__':
    main()
