#!/usr/bin/env python3
"""reel_resolve: a reel draft's shortlisted footage → a DaVinci Resolve timeline to edit by hand.

A reel draft on the Posts page (Instagram tab, "+ New reel") collects clips from the galleries' Videos sections like
a post collects photos: {trip, id: "video:<clip id>", dur, t0?, t1?, parts?, speed?, crop?}. Its "Open in Resolve" button
asks the footage helper (tools/footage_local.py, POST /footage/resolve) to write that list as an FCPXML 1.9
timeline on the ORIGINAL files, in the draft's order:

    every clip                 its chosen part (t0..t1), each of its pieces (parts) as its own clip, or the whole
                               clip when no part was chosen; its own sound on the audio track. A clip with a chosen
                               speed comes in as filmed, with the speed in its name ("DJI_0215 (2x)"): set it in Resolve
    the frame                  9:16 (1080x1920) or 16:9 (1920x1080), 29.97 fps; every clip fills the frame
                               (centred, or at its ✂ framing), so a landscape clip is not letterboxed in a reel
    camera timecode            each file is addressed in its own timecode (Osmo / Sony start at e.g. 01:39:14;
                               a clip at 0 s of such a file is "not found" in Resolve)

Two ways into Resolve, both from the same file:
    Workspace › Scripts › "Reel — open latest shortlist" (tools/resolve_reel_open.lua, installed by this tool):
        imports the newest one into the open project (or a project "Reels from the site" when the open one runs at
        another frame rate), named after the draft
    File › Import › Timeline… and pick the .fcpxml (the button shows it in Finder)

The files go to the SSD (/Volumes/Crucial X9/editor/site_reels/), else local_videos/resolve_reels/; the newest is
named in ~/.vlog/site_reel_latest.txt for the menu script. Nothing is copied or re-encoded: Resolve reads the
originals on the drive (if the drive is not mounted, Resolve shows them offline until it is).

    reel_resolve.py <draft.json> [--out <dir>]     the same from a terminal (draft = one post object)
"""
import json
import re
import shutil
import subprocess
import sys
import urllib.parse
from fractions import Fraction
from pathlib import Path
from xml.sax.saxutils import quoteattr

ROOT = Path(__file__).resolve().parent.parent
SSD_OUT = Path('/Volumes/Crucial X9/editor/site_reels')
LOCAL_OUT = ROOT / 'local_videos' / 'resolve_reels'
POINTER = Path.home() / '.vlog' / 'site_reel_latest.txt'
LUA_SRC = ROOT / 'tools' / 'resolve_reel_open.lua'
LUA_NAME = 'Reel — open latest shortlist.lua'
SCRIPTS_DIR = Path.home() / 'Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Edit'
NUM, DEN = 1001, 30000          # 29.97 fps frame
SHAPES = {'9:16': (1080, 1920), '16:9': (1920, 1080)}
MAX_CLIPS = 300


def frames(sec):
    return round(Fraction(sec) * DEN / NUM)


def rt(sec):
    """Seconds → FCPXML time on the timeline's frame grid."""
    f = frames(sec)
    return f'{f * NUM}/{DEN}s' if f else '0s'


def at(z, sec):
    """A file's exact start timecode z (Fraction) + sec on the frame grid, as FCPXML time."""
    v = Fraction(z) + Fraction(frames(sec) * NUM, DEN)
    return f'{v.numerator}/{v.denominator}s' if v else '0s'


def tc_seconds(tc, fps):
    """A file's start timecode as exact seconds ("01:39:14;16"; ";" = drop-frame), as video-editor export_resolve."""
    parts = [int(x) for x in tc.replace(';', ':').split(':')] if tc and re.fullmatch(r'[\d:;]+', tc) else []
    if len(parts) != 4 or not fps:
        return Fraction(0)
    h, m, s, f = parts
    base = round(fps)
    n = ((h * 60 + m) * 60 + s) * base + f
    if ';' in tc:
        drop = 2 * round(fps / 30)
        mins = h * 60 + m
        n -= drop * (mins - mins // 10)
    return Fraction(n * 1001, base * 1000) if abs(fps * 1001 / 1000 - base) < 0.01 else Fraction(n, base)


def probe(path):
    """ffprobe facts: w, h (as stored), rotation, fps, duration, has_audio, timecode."""
    r = subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams',
                        str(path)], capture_output=True, text=True, timeout=60)
    if r.returncode:
        raise ValueError(f'ffprobe could not read {path}')
    d = json.loads(r.stdout)
    fmt = d.get('format', {})
    v = next((s for s in d.get('streams', []) if s.get('codec_type') == 'video'), None) or {}
    a = next((s for s in d.get('streams', []) if s.get('codec_type') == 'audio'), None)
    rot = 0
    for sd in v.get('side_data_list') or []:
        if 'rotation' in sd:
            rot = int(sd['rotation'])
    if not rot and (v.get('tags') or {}).get('rotate'):
        rot = int(v['tags']['rotate'])
    num, den = (v.get('r_frame_rate') or '30/1').split('/')
    fps = float(num) / float(den) if float(den) else 30.0
    tc = (fmt.get('tags') or {}).get('timecode') or next(
        (s['tags']['timecode'] for s in d.get('streams', []) if (s.get('tags') or {}).get('timecode')), '')
    return {'w': v.get('width') or 0, 'h': v.get('height') or 0, 'rotation': rot, 'fps': fps, 'rate': (num, den),
            'duration': float(fmt.get('duration') or v.get('duration') or 0), 'has_audio': a is not None,
            'timecode': tc}


def pieces(ref, dur):
    """The [start, end] seconds of a draft item to put on the timeline: its parts, its part, or all of it."""
    if ref.get('parts'):
        out = [(float(a), float(b)) for a, b in ref['parts']]
    elif ref.get('t0') is not None and ref.get('t1') is not None:
        out = [(float(ref['t0']), float(ref['t1']))]
    else:
        out = [(0.0, float(dur))]
    out = [(max(0.0, a), min(float(dur), b) if dur else b) for a, b in out]
    return [(a, b) for a, b in out if b - a >= NUM / DEN]


def transform(info, W, H, crop):
    """Fill the frame (Resolve honours the fill conform); with a ✂ framing, move the picture so that box's centre
    sits in the middle. FCPXML position is in % of the frame height, + = up / right."""
    if not crop:
        return '<adjust-conform type="fill"/>'
    iw, ih = (info['h'], info['w']) if abs(info['rotation']) in (90, 270) else (info['w'], info['h'])
    if not iw or not ih:
        return '<adjust-conform type="fill"/>'
    fill = max(W / iw, H / ih)
    cx, cy = (crop[0] + crop[2]) / 2, (crop[1] + crop[3]) / 2
    excess_x, excess_y = iw * fill - W, ih * fill - H
    dx = max(-excess_x / 2, min(excess_x / 2, (0.5 - cx) * iw * fill))      # px the picture moves right
    dy = max(-excess_y / 2, min(excess_y / 2, (cy - 0.5) * ih * fill))      # px it moves up
    return (f'<adjust-conform type="fill"/>'
            f'<adjust-transform position="{dx / H * 100:.3f} {dy / H * 100:.3f}" scale="1 1"/>')


def safe_name(name):
    s = re.sub(r'[^\w\- ]+', '', name or '', flags=re.UNICODE).strip()
    return re.sub(r'\s+', ' ', s)[:60] or 'Reel'


def build(name, shape, items, out_path):
    """items: [{path, ref}] in order → writes out_path; returns {clips, seconds, skipped}."""
    W, H = SHAPES.get(shape, SHAPES['9:16'])
    infos, ids, res, fmts, spine, skipped = {}, {}, [], {}, [], []
    res.append(f'<format id="r0" frameDuration="{NUM}/{DEN}s" width="{W}" height="{H}"/>')
    t = 0
    for it in items:
        p = it['path']
        if p not in infos:
            try:
                infos[p] = probe(p)
            except (ValueError, OSError, subprocess.SubprocessError, json.JSONDecodeError):
                skipped.append(Path(p).name)
                continue
            i = infos[p]
            ids[p] = f'a{len(ids) + 1}'
            fid = None
            if i['w']:
                key = (i['w'], i['h'], round(i['fps'], 3))
                if key not in fmts:
                    fmts[key] = f'f{len(fmts) + 1}'
                    num, den = i['rate']
                    res.append(f'<format id="{fmts[key]}" frameDuration="{den}/{num}s" width="{i["w"]}" '
                               f'height="{i["h"]}"/>')
                fid = fmts[key]
            i['tc0'] = tc_seconds(i['timecode'], i['fps'])
            res.append(f'<asset id="{ids[p]}" name={quoteattr(Path(p).name)} start="{at(i["tc0"], 0)}" '
                       f'duration="{rt(i["duration"])}" hasVideo="{1 if i["w"] else 0}" '
                       f'hasAudio="{1 if i["has_audio"] else 0}" '
                       + (f'format="{fid}" ' if fid else '') +
                       'audioSources="1" audioChannels="2">'
                       f'<media-rep kind="original-media" src="file://{urllib.parse.quote(str(p))}"/></asset>')
        i = infos[p]
        fast = float(it['ref'].get('speed') or 1)
        label = Path(p).stem + (f' ({fast:g}x)' if fast > 1 else '')
        for a, b in pieces(it['ref'], i['duration']):
            d = frames(b) - frames(a)
            if d <= 0:
                continue
            off = f'{t * NUM}/{DEN}s' if t else '0s'
            spine.append(f'<asset-clip ref="{ids[p]}" offset="{off}" '
                         f'name={quoteattr(label)} start="{at(i["tc0"], a)}" duration="{d * NUM}/{DEN}s" '
                         f'format="r0" tcFormat="NDF">{transform(i, W, H, it["ref"].get("crop"))}</asset-clip>')
            t += d
    if not spine:
        raise ValueError('none of the clips could be read' + (f' ({", ".join(skipped)})' if skipped else ''))
    total = f'{t * NUM}/{DEN}s'
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="1.9">'
           f'<resources>{"".join(res)}</resources><library><event name={quoteattr(name)}>'
           f'<project name={quoteattr(name)}><sequence format="r0" duration="{total}" tcStart="0s" '
           f'tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine>{"".join(spine)}</spine></sequence>'
           '</project></event></library></fcpxml>\n')
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix('.tmp')
    tmp.write_text(xml, encoding='utf-8')
    tmp.replace(out_path)
    return {'clips': len(spine), 'seconds': round(t * NUM / DEN, 1), 'skipped': skipped}


def install_menu_script():
    """Put the Workspace › Scripts entry in place (refreshed when this repo's copy is newer)."""
    if not LUA_SRC.is_file() or not SCRIPTS_DIR.parent.is_dir():
        return False
    dst = SCRIPTS_DIR / LUA_NAME
    if not dst.is_file() or dst.read_bytes() != LUA_SRC.read_bytes():
        SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(LUA_SRC, dst)
    return True


def out_dir():
    return SSD_OUT if SSD_OUT.parent.is_dir() else LOCAL_OUT


def export(post, resolve_clip, out=None):
    """A reel draft → its .fcpxml. resolve_clip(ref) → (path, None) | (None, why).
    Returns {ok, path, name, clips, seconds, skipped, missing, menu}."""
    refs = [r for r in (post.get('photos') or []) if str((r or {}).get('id') or '').startswith('video:')][:MAX_CLIPS]
    if not refs:
        raise ValueError('this reel has no clips yet: add some from a gallery\'s Videos section')
    items, missing = [], []
    for r in refs:
        path, why = resolve_clip(r)
        if path:
            items.append({'path': path, 'ref': r})
        else:
            missing.append(f"{r['id'][6:]}: {why}")
    if not items:
        raise ValueError('none of the clips are on the drive: ' + '; '.join(missing[:3]))
    name = safe_name(post.get('name'))
    shape = post.get('shape') if post.get('shape') in SHAPES else '9:16'
    path = Path(out or out_dir()) / f"{name} {post.get('id', '')[-6:]}.fcpxml".replace('  ', ' ')
    info = build(name, shape, items, path)
    try:
        POINTER.parent.mkdir(parents=True, exist_ok=True)
        W, H = SHAPES[shape]
        POINTER.write_text(f'{path}\n{name}\n{W}\n{H}\n', encoding='utf-8')
    except OSError:
        pass
    menu = install_menu_script()
    return {'ok': True, 'path': str(path), 'name': name, 'shape': shape, 'missing': missing, 'menu': menu, **info}


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    post = json.loads(Path(argv[0]).read_text())
    out = argv[argv.index('--out') + 1] if '--out' in argv else None
    sys.path.insert(0, str(ROOT / 'tools'))
    import footage_local
    lib = footage_local.Library()

    def resolve_clip(ref):
        c = lib.clip(footage_local.video_ref_id(ref))
        if not c:
            return None, 'no longer in the footage index'
        return (c['path'], None) if Path(c['path']).is_file() else (None, 'the original is not there')
    r = export(post, resolve_clip, out)
    print(json.dumps(r, indent=1, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
