#!/usr/bin/env python3
"""Build the Videos page from config/videos.json.

The page has two parts, kept in two files so the private one can't leak:

  - `series` (PUBLIC): one section per vlog series, written into web/videos.html,
    which anyone can open. New episodes are added to their series in the config.
  - `videos` (PRIVATE): everything else, written to
    web/collections/videos.all.json. functions/_middleware.ts 404s that file
    without the See All cookie (every /collections/ file off its public list is
    gated), and js/videos.js adds it under the series once unlocked. Nothing about
    these videos is in the public page.

The private videos are grouped by YEAR. The year is never hand-entered: it is
derived from data already in the project.

  - A video tied to a `building` takes the most recent of that building's visit
    years, read from web/collections/rooftopping.json (built by build_collections.py).
  - A montage / non-building clip tied to a `trip` takes the year prefix of the
    trip id (e.g. "2019-nyc" -> 2019).

Each video is embedded in a tile (click-to-play), matching the rest of the site.

Usage:  python3 build_videos.py
"""

import html
import json
import sys
from collections import defaultdict
from pathlib import Path

import i18n_zh

ROOT = Path(__file__).resolve().parent
VIDEOS_JSON = ROOT / "config" / "videos.json"
ROOFTOPPING_JSON = ROOT / "web" / "collections" / "rooftopping.json"
OUT = ROOT / "web" / "videos.html"
PRIVATE_OUT = ROOT / "web" / "collections" / "videos.all.json"


def load_building_years() -> dict:
    """title(lowercased) -> sorted list of visit years, from the rooftopping collection."""
    data = json.loads(ROOFTOPPING_JSON.read_text())
    out = {}
    for tile in data.get("tiles", []):
        for section in tile.get("sections", []):
            for st in section.get("subtiles", []):
                title = st.get("title")
                years = st.get("years") or []
                if title and years:
                    out[title.strip().lower()] = sorted(int(y) for y in years)
    return out


def resolve_year(v: dict, building_years: dict) -> int:
    """Derive a video's year from project data. Exactly one of building/trip is used."""
    if v.get("building"):
        key = v["building"].strip().lower()
        years = building_years.get(key)
        if not years:
            raise SystemExit(
                f"ERROR: video {v['title']!r} references building {v['building']!r}, "
                f"which is not in {ROOFTOPPING_JSON.relative_to(ROOT)}."
            )
        return years[-1]  # most recent visit year
    if v.get("trip"):
        prefix = str(v["trip"])[:4]
        if not prefix.isdigit():
            raise SystemExit(f"ERROR: trip id {v['trip']!r} for {v['title']!r} has no year prefix.")
        return int(prefix)
    raise SystemExit(f"ERROR: video {v['title']!r} has neither `building` nor `trip`.")


NAV = '''    <nav class="topnav">
        <div class="nav-links">
            <a href="index.html">Home</a>
            <a href="map.html">Map</a>
            <a href="galleries.html">Galleries</a>
            <a href="china.html">China</a>
            <a href="blogs.html">Blogs</a>
            <a href="rooftopping.html" data-gated data-unlocked-label="Urbex">Architecture</a>
            <div class="nav-more">
                <button class="nav-more-toggle active" type="button">More</button>
                <div class="nav-more-menu">
                    <a href="videos.html" class="active">Videos</a>
                    <a href="plans/" data-gated>Plans</a>
                    <a href="/expeditions/" data-unlocked-only>Expedition Tours</a>
                    <a href="work-with-me.html">Work With Me</a>
                </div>
            </div>
            <a href="about.html">About</a>
        </div>
        <a class="nav-name" href="index.html">Ryan McLoughlin</a>
        <span class="nav-spacer"></span>
        <div class="nav-links"><a id="seeall-link" href="#">See All</a></div>
    </nav>'''


def tile_html(v: dict, series: str) -> str:
    """One public tile. js/videos.js builds the private ones to the same shape."""
    title = html.escape(v["title"])
    loc = html.escape(v.get("location", ""))
    vid = html.escape(v["youtube"], quote=True)
    label = html.escape(f"{series}: {v['title']}", quote=True)
    return f'''            <div class="tile video-tile" data-embed="youtube" data-vid="{vid}" role="button" tabindex="0" aria-label="Play {label}">
                <img class="tile-img" loading="lazy" src="https://i.ytimg.com/vi/{vid}/maxresdefault.jpg" alt="">
                <span class="video-play" aria-hidden="true"></span>
                <span class="tile-overlay">
                    <span class="tile-title">{title}</span>
                    <span class="tile-sub">{loc}</span>
                </span>
            </div>'''


def series_html(s: dict) -> str:
    vids = s["videos"]
    tiles = "\n".join(tile_html(v, s["title"]) for v in vids)
    count = f"{len(vids)} video{'s' if len(vids) != 1 else ''}"
    text = f'''
            <p class="video-series-text">{html.escape(s["text"])}</p>''' if s.get("text") else ""
    return f'''        <section class="video-series">
            <div class="section-head"><h2>{html.escape(s["title"])}</h2><span class="count">{count}</span></div>{text}
            <div class="tiles">
{tiles}
            </div>
        </section>'''


def build() -> None:
    doc = json.loads(VIDEOS_JSON.read_text())
    building_years = load_building_years()

    by_year: dict[int, list] = defaultdict(list)
    for v in doc.get("videos", []):
        by_year[resolve_year(v, building_years)].append(
            {k: v[k] for k in ("title", "location", "youtube", "drive") if v.get(k)})
    private = {
        "text": "A small amount of the terabytes of footage I've been able to edit over the years.",
        "years": [{"year": y, "videos": by_year[y]} for y in sorted(by_year, reverse=True)],
    }

    series = doc.get("series", [])
    body = "\n".join(series_html(s) for s in series)
    # Chinese for the text baked into this public page: the series only. The private
    # videos get theirs in the gated sidecar videos.all.zh.json.
    strings = [x for s in series for d in (s, *s["videos"]) for x in d.values() if isinstance(x, str)]
    i18n = i18n_zh.head_tag() + i18n_zh.page_script(strings)

    page = f'''<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
{i18n}    <title>Videos · Ryan's Travels</title>
    <link rel="icon" type="image/svg+xml" href="/icons/favicon.svg">
    <link rel="stylesheet" href="css/site.css"/>
    <script defer src="/js/analytics.js"></script>
    <script defer src="/js/photo-guard.js"></script>
</head>
<body>
{NAV}

    <main class="wrap">
        <div class="china-masthead">
            <h1>Videos</h1>
        </div>
{body}
        <div id="private-videos"></div>
    </main>

    <footer class="site-copyright">&copy; <span class="copyright-year">2026</span> Ryan McLoughlin. All photos and content are copyrighted. Please <a href="mailto:ryanmcloughlin20@gmail.com">contact me</a> before using any content.</footer>

    <script src="js/unlock.js"></script>
    <script src="js/posts.js"></script>
    <script src="js/phone-mode.js"></script>
    <script src="js/videos.js"></script>
</body>
</html>
'''
    OUT.write_text(page)
    PRIVATE_OUT.write_text(json.dumps(private, ensure_ascii=False, separators=(",", ":")))
    i18n_zh.write_sidecar(PRIVATE_OUT)
    print(f"✓ {OUT.relative_to(ROOT)}: {len(series)} public series, "
          f"{sum(len(s['videos']) for s in series)} videos")
    years = ", ".join(str(y) for y in sorted(by_year, reverse=True))
    print(f"✓ {PRIVATE_OUT.relative_to(ROOT)}: {sum(map(len, by_year.values()))} private videos across years {years}")


if __name__ == "__main__":
    try:
        build()
    except FileNotFoundError as e:
        sys.exit(f"ERROR: missing input file: {e}")
