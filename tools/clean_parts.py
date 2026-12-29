#!/usr/bin/env python3
"""clean_parts: the clean stretches of every drone flight in the footage index, as timestamps (nothing is cut or copied).

The galleries' Videos sections show drone footage as these stretches instead of whole flights (tools/footage_local.py
serves them, web/js/footage-site.js shows them). What counts as clean is decided by the video project's finder
(video-editor tools/vlog/cleanflight.py: the picture's motion plus the drone's own flight log); this tool only runs it
over the index and writes the result to local_videos/clean_parts.json:

    {"finder": <stamp of the finder>, "clips": {<clip id>: {"file": "<size>:<mtime>", "log": true,
        "parts": [[start, end, move, score 0..1, fastest speed it still looks smooth at, note], ...]}}}

    clean_parts.py                 the clips that are new or changed, or all of them when the finder itself changed.
                                   Only uses picture analyses that are already stored (the index scan makes them), so
                                   it takes seconds. The footage helper runs this by itself.
    clean_parts.py --measure       also measures the clips without a stored analysis: reads each off the drive
    clean_parts.py --show <text>   the stretches of the clips whose name or id holds that text

It runs in the video project's own Python (its venv has what the finder needs). Settings in config/video_browse.json,
optional: "finder_dir" (default ~/Documents/Projects/video-editor-main/tools/vlog). The drive, the index and the video
project's stored analyses are only read; the few analyses made here go to local_videos/clean_parts_analysis/.
"""
import argparse
import fcntl
import hashlib
import json
import os
import sqlite3
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'local_videos' / 'clean_parts.json'
OWN_ANALYSES = ROOT / 'local_videos' / 'clean_parts_analysis'
FINDER_DIR = Path.home() / 'Documents' / 'Projects' / 'video-editor-main' / 'tools' / 'vlog'


def finder_dir():
    try:
        cfg = json.loads((ROOT / 'config' / 'video_browse.json').read_text())
    except (OSError, ValueError):
        cfg = {}
    return Path(os.path.expanduser(cfg.get('finder_dir') or FINDER_DIR))


def finder_python(d):
    """The Python of the project the finder lives in, or None."""
    for up in (d, *d.parents):
        p = up / '.venv' / 'bin' / 'python'
        if p.is_file():
            return p
    return None


def finder_stamp(d):
    h = hashlib.sha1()
    for name in ('cleanflight.py', 'cleanflight_model.json'):
        h.update((d / name).read_bytes())
    return h.hexdigest()[:12]


def load(path=OUT):
    try:
        d = json.loads(Path(path).read_text())
        return d if isinstance(d.get('clips'), dict) else {'clips': {}}
    except (OSError, ValueError, AttributeError):
        return {'clips': {}}


def save(data, path=OUT):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, separators=(',', ':')))
    tmp.replace(path)


def row(s):
    """One stretch of the finder as it is stored."""
    note = 'camera turns, drone stands' if s.get('stands') else 'straight up or down' if s.get('up_down') else ''
    return [s['t0'], s['t1'], s.get('move') or '', s.get('clean'), s.get('top_speed'), note]


class Finder:
    """The video project's finder, with its stores opened for reading only."""

    def __init__(self, d):
        sys.dont_write_bytecode = True
        sys.path.insert(0, str(d))
        import cleanflight
        import drone
        import oneshot
        import reelshots
        self.cf, self.drone, self.reelshots = cleanflight, drone, reelshots
        self.stored = Path(oneshot.CORPUS) / 'analysis'
        self.names = set(os.listdir(self.stored)) if self.stored.is_dir() else set()
        self.zip, self.zipped = None, {}
        if Path(oneshot.CORPUS_INDEX_ZIP).is_file():
            self.zip = zipfile.ZipFile(oneshot.CORPUS_INDEX_ZIP)
            self.zipped = {Path(n).name: n for n in self.zip.namelist()}
        cache = Path(reelshots.CACHE)
        db = sqlite3.connect(f'file:{cache}?mode=ro', uri=True, timeout=30) if cache.is_file() else None

        def cached(name, make):                    # reelshots._cached without the writing
            r = db.execute('select json from cache where name=?', (name,)).fetchone() if db else None
            try:
                return json.loads(r[0]) if r else make()
            except ValueError:
                return make()
        reelshots._cached = cached
        self.logged = {n[4:].rsplit('_', 1)[0] for n, in db.execute("select name from cache where name like 'log_%'")} if db else set()

    def quick(self, path, stored):
        """Both of its witnesses are stored: nothing to read off the drive."""
        return (stored in self.names or stored in self.zipped) and Path(path).stem in self.logged

    def analysis(self, path, stored, measure):
        """The picture analysis of a flight, or None when there is none and it may not be measured."""
        if stored and stored in self.names:
            return json.loads((self.stored / stored).read_text())
        if stored and stored in self.zipped:
            return json.loads(self.zip.read(self.zipped[stored]))
        own = next(OWN_ANALYSES.glob(f'{Path(path).stem}_{self.drone.analysis_keys(path)[0]}.json'), None)
        if own:
            return json.loads(own.read_text())
        if not measure:
            return None
        an = self.drone.analyze_clip(path, cache_dir=OWN_ANALYSES)
        return an

    def parts(self, path, stored, measure=False):
        """→ (stretches as stored, whether the file has a flight log), or None when it is not analysed yet."""
        an = self.analysis(path, stored, measure)
        if an is None:
            return None
        try:
            rows = self.reelshots.flight(path).get('rows') or []
        except (KeyError, TypeError, ValueError):  # a log in a format it can't read: the picture alone decides
            rows = []
        return [row(s) for s in self.cf.stretches(an, rows)], bool(rows)


def drone_clips():
    """[(id, path, analysis file, "size:mtime", name)] of the index's drone clips, and whether the drive is there."""
    sys.path.append(str(ROOT / 'tools'))
    import footage_local as F
    cfg = F.settings()
    db = os.environ.get('FOOTAGE_DB') or cfg.get('footage_db') or F.DEFAULT_DB
    share = Path(cfg.get('share') or F.DEFAULT_SHARE)
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True, timeout=30)
    try:
        con.execute('select 1 from clips limit 1')
    except sqlite3.Error:
        con = sqlite3.connect(f'file:{db}?immutable=1', uri=True)
    return [(i, share / (rel or '').replace(F.COLON, ':'), af, f'{size}:{mtime}', name) for i, rel, af, size, mtime, name
            in con.execute("select id, rel, analysis_file, size, mtime, name from clips where device='drone' "
                           'order by created')], share.is_dir()


def run(measure=False, echo=print):
    d = finder_dir()
    if not (d / 'cleanflight.py').is_file():
        echo(f'clean_parts: the finder is not there ({d})')
        return 1
    clips, drive = drone_clips()
    data, stamp = load(), finder_stamp(d)
    old = data['clips'] if data.get('finder') == stamp else {}
    out = {i: old[i] for i, _, _, f, _ in clips if (old.get(i) or {}).get('file') == f}
    todo = [c for c in clips if c[0] not in out]
    if not todo:
        if out.keys() != data['clips'].keys():
            save({'finder': stamp, 'clips': out})
        echo(f'clean_parts: up to date ({len(out)} flights)')
        return 0
    if not drive:                                  # without the files there are no flight logs: half an answer
        echo('clean_parts: the footage drive is not mounted, nothing done')
        return 1
    finder = Finder(d)
    todo.sort(key=lambda c: not finder.quick(c[1], c[2]))      # the few that must be read off the drive come last
    waiting, failed, t = [], [], time.time()
    for n, (cid, path, stored, f, name) in enumerate(todo, 1):
        try:
            got = finder.parts(str(path), stored, measure)
        except Exception as e:                     # noqa: BLE001  one unreadable flight must not stop the rest
            failed.append(f'{name}: {e}')
            continue
        if got is None:
            waiting.append(name)
            continue
        out[cid] = {'file': f, 'log': got[1], 'parts': got[0]}
        if time.time() - t > 20:
            t = time.time()
            save({'finder': stamp, 'clips': {**old, **out}})
            echo(f'  {n} of {len(todo)}')
    save({'finder': stamp, 'clips': out})
    new = [out[c[0]] for c in todo if c[0] in out]
    echo(f'clean_parts: {len(new)} flights done, {sum(len(c["parts"]) for c in new)} clean parts; '
         f'{len(out)} of {len(clips)} flights known'
         + (f'; {len(waiting)} have no stored analysis yet (--measure reads them off the drive)' if waiting else ''))
    for x in failed[:20]:
        echo(f'  could not be judged: {x}')
    return 0


def show(text):
    data = load()['clips']
    for cid, path, _, _, name in drone_clips()[0]:
        if text.lower() not in name.lower() and text != cid:
            continue
        c = data.get(cid)
        print(f'{name} ({cid}) {path.parent}')
        if c is None:
            print('   not analysed')
        for a, b, move, score, top, note in (c or {}).get('parts', []):
            print(f'   {a:7.1f}–{b:6.1f}  {move:<16} {score}  up to {top}×  {note}')


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--measure', action='store_true')
    p.add_argument('--show', metavar='TEXT')
    a = p.parse_args(argv)
    if a.show:
        return show(a.show)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT.with_suffix('.lock'), 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print('clean_parts: already running')
            return 0
        return run(a.measure)


if __name__ == '__main__':
    py = finder_python(finder_dir())
    if py and not os.environ.get('CLEAN_PARTS_PYTHON') and Path(sys.executable) != py:
        os.environ['CLEAN_PARTS_PYTHON'] = '1'
        os.execv(str(py), [str(py), '-B', str(Path(__file__).resolve()), *sys.argv[1:]])
    sys.exit(main())
