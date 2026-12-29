---
name: travel-wrapped
description: Make a vertical, animated route film from a list of flights and ground legs, drawn on a satellite globe. Use for "travel wrapped", "flight map reel", an animated route map of a trip or a year, or changes to one of these films (pace, labels, colours, legs).
---

# Travel wrapped

Two films per spec, 1080x1920, 30 fps, silent, cut to a 120 bpm grid:

| `--film` | What it shows |
|---|---|
| `flights` | every flight, back to back |
| `all` | the same flights, with the ground legs in between |

Each comes in three cuts.

| `--cut` | Pace | On screen |
|---|---|---|
| `fast` | half a second a hop, one second a ground leg | the year at the start, flag and city names on the map, the distance of each hop as it lands, totals at the end |
| `medium` | as fast, with half a second more on each ground leg | running distances at the top instead, and the car and its distance on a drive |
| (none) | 1 to 2.5 s a flight, 2 to 7 s a leg | also a calendar, counters, route cards, vehicle and km |

Animation only: no photos in the result. In the fast and medium cuts a layover is just two flights in a
row, and nothing says how a leg was travelled: the vehicle shows it.

The spec is `config/travel_wrapped_<year>.json` and everything built from it goes in
`.cache/travel_wrapped/<year>/`; both stay local. Keep the code and this file generic.

## Steps

1. **Flights.** List them in order. Drop duplicates, and check that each one starts where the previous leg
   ended or has a ground leg to explain it.
2. **Ground legs.** For each gap, use the best source there is: a recorded GPX, a merged `route.geojson`, or
   waypoints. Confirm how each stretch was travelled; don't assume a car.
3. **Spec.** Copy an earlier one and edit it (schema below).
4. **Build:** `python3 tools/travel_wrapped/build_data.py <year>` (a few seconds once cached). Read its
   output: it warns when a stop is far from the track or a logged distance doesn't fit the airports. Compare
   each leg's length with the logged figure.
5. **Check moments** before rendering in full:
   `node tools/travel_wrapped/render.mjs <year> --film all --cut fast --at 3,10,20,30 --out <scratch dir>`
   Look at every leg at least once: route on the roads, names readable, nothing under the title.
6. **Render** each film: `node tools/travel_wrapped/render.mjs <year> --film flights --cut fast` (then `all`).
   Run it in the background. Then pull frames out of the finished file and look at them, including fast moves.
7. Hand over `preview.html`, which is written beside the videos. Say which legs were inferred rather than
   recorded.

`--serve` prints a URL to scrub through the film live. `--jobs N` sets how many Chromes render at once
(default 2; more uses a lot of memory).

## Spec

```jsonc
{
  "year": 2030,
  "base": "/path/the/gpx/paths/start/from",
  "out": "/folder/for/the/videos",            // default ~/Movies/Travel Wrapped
  "countries": ["fr", "jp"],                  // to count and show, in order
  "airports": { "AAA": { "lat": 0, "lon": 0, "city": "Name", "flag": "fr" } },
  "flights": [ { "date": "2030-01-05", "a": "AAA", "b": "BBB", "km": 1234 } ],   // no km: measured
  "ground": [ {
    "id": "short-name",
    "after": 1,                               // play it once this many flights have been flown
    "title": "On-screen title", "flags": ["fr"], "secs": 3,
    "vehicle": "Car model", "km": 800,        // left out: measured from the track
    "phone": "library-slug",                  // timed fixes that steer the filling of holes in the track
    "parts": [ { "mode": "car", "tol": 0.15, "share": 0.5, "sources": [] } ],
    "stops": [ { "name": "Town", "lat": 0, "lon": 0, "flag": "jp" } ],   // flag: default the leg's first
    "fast": { "secs": 1, "stops": ["Town"] }  // fast and medium cuts: its length, and the one or two stops worth naming
  } ]
}
```

- `mode`: `car`, `bus`, `train` or `ferry`. `share` is the part's slice of the leg's time (default: by km).
  `tol` is how far, in km, the drawn line may cut a corner: about 0.1 for a small area, 0.4 for a huge one.
- A layover has no `parts`; give it `"layover": "4 hour layover"` and `"at": [lat, lon]`.
- `sources` are joined in order:
  - `{"gpx": ["file or glob"], "tz": 1}`: UTC tracks, `tz` hours ahead for the local date. Optional
    `via: [[lat, lon, "local time"]]` for a hole the router fills the wrong way.
  - `{"geojson": "web/trips/<slug>/route.geojson", "from": "local time", "to": "local time"}`: a merged track
    without times; `phone` supplies the dates.
  - `{"route": [[lat, lon, "local time"], ...]}`: the road between waypoints.
  - `{"line": [[lat, lon], ...], "from": "...", "to": "..."}`: used as drawn, for a ferry.

## How it works

- `build_data.py`: spec to `data.json`. Fills holes along real roads with the public OSRM server, which gets
  bare coordinates only.
- `render.mjs`: serves the page, runs headless Chrome, pipes frames to ffmpeg. No packages to install. Tiles
  are Esri World Imagery through the same `.tilecache/` as the post map cards; the end card carries the credit.
- `web/globe.js`: the globe and camera. `web/models.js`: the vehicles. `web/film.js`: timeline, camera moves,
  lines, names and text. `web/fast.js`: the fast cut, the
  same film with its own timing, names and text. `web/medium.js`: the fast cut with
  running distances. `frame(t)` depends only on `t`, so parts can render separately and join.

## Rules learned

- Less text is better: no taglines, and no captions saying how a leg was travelled.
- A stop reached at the very end of a leg only flashes in the quicker cuts; name an earlier one.
- Keep text between y 230 and 1480; players cover the top and bottom.
- No country borders on the globe.
- Each film counts only what it shows: the flights cut counts countries flown to, not driven to.
- A patch of flat blue on the map means missing tiles, not odd imagery.
- No em dashes in on-screen text.
