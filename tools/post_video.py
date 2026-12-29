#!/usr/bin/env python3
"""post_video: one clip from the footage index → the MP4 that goes into a post's carousel (./post.py pull).

    render(src, dst, shape, t0=None, t1=None, frame=None, parts=None, speed=None)

Cuts the part chosen on the Posts page (t0..t1 seconds; none chosen = the start, at most MAX_SECONDS), or joins
several pieces of the clip into one video (parts [[start, end], ...], in order), plays it `speed` times faster when
one was chosen (every n-th frame, evenly spaced; the sound keeps its pitch), crops it to
the post's shape (width / height) at the ✂ framing (fractions of the upright picture, location_pin.crop_box: the same
rule as the photos) or centred, scales it to 1080 wide, and encodes what Instagram takes in a carousel: H.264 High,
yuv420p, 23 to 60 fps, AAC stereo 48 kHz when the clip has sound, faststart. An iPhone HDR clip (HLG) is converted to
SDR BT.709 first with a 3D LUT: the same conversion as the video project's tools/vlog/hdr.py (fitted to Apple's own
HLG to SDR on iPhone frames, 2026-10-05), copied here because the two repos don't import each other. Only reads src;
writes dst through a temporary file next to it.

    python3 tools/post_video.py <src> <dst> [--shape 0.8] [--t0 S --t1 S | --parts A-B,C-D] [--speed 2]
                                                  [--frame x0,y0,x1,y1]
"""
import json
import math
import shutil
import signal
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))

MAX_SECONDS = 60                 # Instagram: a video inside a carousel is 3 to 60 s
MIN_SECONDS = 3
WIDTH = 1080
FPS_RANGE = (23, 60)
SPEED_MAX = 8                    # as functions/api/posts.ts and web/js/footage-site.js
LUT_DIR = ROOT / 'local_videos' / 'luts'
VERSION = 1                      # in the pull's signature: a change here re-renders every pulled video
BLUR_MARK = 'blur2'              # in the signature of a face-blurred video: a change here blurs those again
CRF = 19
# The H.264 Instagram takes in a carousel, capped at 9 Mb/s: a full 60 s part stays near 70 MB, well under the
# 100 MB limit. Shared with ./post.py's face blur, which re-encodes the cut after pixelating it.
def x264(intermediate=False):
    """intermediate: a near-lossless, uncapped cut for a step that encodes once more (the face blur)."""
    rate = (['-preset', 'veryfast', '-crf', '8'] if intermediate else
            ['-preset', 'medium', '-crf', str(CRF), '-maxrate', '9M', '-bufsize', '18M'])
    return ['-c:v', 'libx264'] + rate + ['-profile:v', 'high', '-pix_fmt', 'yuv420p',
                                         '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']

RUNNING = {'proc': None}        # the ffmpeg of the render under way, for stop_running()


def stop_running():
    """Stop the render under way (a pull being cancelled): its ffmpeg ends, render() raises, no file is left."""
    p = RUNNING.get('proc')
    if p is not None and p.poll() is None:
        p.send_signal(signal.SIGINT)


# ── HLG → SDR (video-editor tools/vlog/hdr.py, 2026-10-05) ──
HDR_TRANSFERS = {'arib-std-b67': 'hlg'}
LUT_SIZE = 33
REF_WHITE, EXPOSURE, KNEE, GAMMA, SAT = 0.203, 0.25, 0.50, 2.6, 1.1
_A, _B, _C = 0.17883277, 0.28466892, 0.55991073


def _hlg_to_sdr(rgb):
    import numpy as np
    bt2020_to_709 = np.array([[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]])
    e = np.clip(rgb, 0.0, 1.0)
    scene = np.where(e <= 0.5, e * e / 3.0, (np.exp((e - _C) / _A) + _B) / 12.0)
    ys = scene @ np.array([0.2627, 0.6780, 0.0593])
    display = scene * np.power(np.maximum(ys, 1e-6), 0.2)[..., None]
    lin709 = np.clip((display * (EXPOSURE / REF_WHITE)) @ bt2020_to_709.T, 0.0, None)
    y = lin709 @ np.array([0.2126, 0.7152, 0.0722])
    lin709 = np.clip(y[..., None] + (lin709 - y[..., None]) * SAT, 0.0, None)
    peak = lin709.max(axis=-1, keepdims=True)
    over = np.maximum(peak - KNEE, 0.0)
    head = 1.0 - KNEE
    shoulder = np.where(peak <= KNEE, peak, KNEE + head * (1.0 - np.exp(-over / head)))
    scale = np.where(peak > KNEE, shoulder / np.maximum(peak, 1e-6), 1.0)
    return np.power(np.clip(lin709 * scale, 0.0, 1.0), 1 / GAMMA)


def lut_path():
    import numpy as np
    tag = f'e{EXPOSURE:g}_k{KNEE:g}_g{GAMMA:g}_s{SAT:g}_n{LUT_SIZE}'
    p = LUT_DIR / f'hlg_to_sdr709_{tag}.cube'
    if not p.exists():
        LUT_DIR.mkdir(parents=True, exist_ok=True)
        g = np.linspace(0.0, 1.0, LUT_SIZE)
        b, gg, r = np.meshgrid(g, g, g, indexing='ij')
        out = _hlg_to_sdr(np.stack([r, gg, b], axis=-1).reshape(-1, 3))
        lines = ['TITLE "HLG BT.2020 to SDR BT.709"', f'LUT_3D_SIZE {LUT_SIZE}']
        lines += [f'{x:.6f} {y:.6f} {z:.6f}' for x, y, z in out]
        tmp = p.with_suffix('.tmp')
        tmp.write_text('\n'.join(lines) + '\n')
        tmp.replace(p)
    return p


# ── reading the clip ──
def probe(src):
    """{duration, width, height (upright), fps, transfer, audio}; raises ValueError when ffprobe can't read it."""
    if not shutil.which('ffprobe'):
        raise ValueError('ffprobe not found (brew install ffmpeg)')
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries',
                        'format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,color_transfer'
                        ':stream_tags=rotate:stream_side_data=rotation', '-of', 'json', str(src)],
                       capture_output=True, text=True, timeout=120)
    if r.returncode:
        raise ValueError(r.stderr.strip()[:200] or 'ffprobe failed')
    d = json.loads(r.stdout)
    streams = d.get('streams') or []
    v = next((s for s in streams if s.get('codec_type') == 'video'), None)
    if not v:
        raise ValueError('no video stream')
    rot = 0
    for sd in v.get('side_data_list') or []:
        if 'rotation' in sd:
            rot = int(float(sd['rotation']))
    if not rot and (v.get('tags') or {}).get('rotate'):
        rot = int(float(v['tags']['rotate']))
    w, h = int(v['width']), int(v['height'])
    if abs(rot) % 180 == 90:
        w, h = h, w

    def rate(s):
        try:
            a, _, b = (s or '0/1').partition('/')
            return float(a) / float(b or 1)
        except (ValueError, ZeroDivisionError):
            return 0.0
    fps = rate(v.get('avg_frame_rate')) or rate(v.get('r_frame_rate'))
    return {'duration': float((d.get('format') or {}).get('duration') or 0), 'width': w, 'height': h, 'fps': fps,
            'rate': v.get('avg_frame_rate') or v.get('r_frame_rate') or '30',
            'transfer': v.get('color_transfer') or '', 'audio': any(s.get('codec_type') == 'audio' for s in streams)}


def speed_of(v):
    """A post item's speed as a number: 1 (as filmed) to SPEED_MAX."""
    try:
        return max(1.0, min(float(SPEED_MAX), float(v or 1)))
    except (TypeError, ValueError):
        return 1.0


def part(info, t0=None, t1=None, speed=1):
    """The clip's seconds that go out: the chosen part (clamped to the clip), else the start, as much of it as plays
    in MAX_SECONDS."""
    dur = info['duration'] or 0
    if t0 is None or t1 is None:
        most = MAX_SECONDS * speed
        return 0.0, min(dur, most) if dur else most
    t0 = max(0.0, min(float(t0), dur or float(t0)))
    t1 = max(t0, min(float(t1), dur or float(t1)))
    return t0, t1


def pieces(info, parts=None, t0=None, t1=None, speed=1):
    """The pieces that go out, [(start, end), ...]: `parts` clamped to the clip (empty ones dropped), else the
    one part (part())."""
    if parts and len(parts) >= 2:
        dur = info['duration'] or 0
        out = []
        for a, b in parts:
            a = max(0.0, min(float(a), dur or float(a)))
            b = max(a, min(float(b), dur or float(b)))
            if b - a > 0.05:
                out.append((a, b))
        if out:
            return out
    return [part(info, t0, t1, speed)]


def sped_up(info, speed):
    """How a sped-up video gets its frames → (every n-th source frame, output fps as a Fraction). The frames it keeps
    are always the same distance apart, so a smooth move stays smooth (dropping frames to a fixed rate would step
    1, 2, 1, 2 frames). 30 or 60 fps when an even step gives it, else the highest rate Instagram takes."""
    try:
        num, _, den = str(info.get('rate') or '').partition('/')
        src = Fraction(int(num), int(den or 1))
    except (ValueError, ZeroDivisionError):
        src = Fraction(0)
    if not src or abs(float(src) - (info.get('fps') or 0)) > 0.5:
        src = Fraction(info.get('fps') or 30).limit_denominator(1001)
    fast = src * Fraction(speed).limit_denominator(100)
    steps = [n for n in range(1, max(1, math.ceil(fast / FPS_RANGE[0])) + 1) if FPS_RANGE[0] <= fast / n <= FPS_RANGE[1]]
    if not steps:                                   # a very slow source: every frame, whatever that gives
        return 1, min(fast, Fraction(FPS_RANGE[1]))
    n = next((n for want in (60, 30) for n in steps if abs(float(fast / n) - want) < 0.1), steps[0])
    return n, fast / n


def out_size(shape):
    """Output pixels at the post's shape, 1080 wide (even numbers)."""
    h = round(WIDTH / shape / 2) * 2
    return WIDTH, h


def filters(info, shape, frame=None, speed=1):
    """The -vf chain: the speed, HDR → SDR when needed, the crop to the post's shape, the scale, the frame rate."""
    import location_pin
    vf = []
    if speed > 1:
        step, out = sped_up(info, speed)
        src = out * step / Fraction(speed).limit_denominator(100)
        vf += [f'fps={src.numerator}/{src.denominator}',         # a phone's uneven frames become even ones first
               f"select='not(mod(n,{step}))'", 'settb=1/90000', f'setpts=N*{90000 * out.denominator}/{out.numerator}']
    if HDR_TRANSFERS.get(info['transfer']):
        vf += ['scale=in_color_matrix=bt2020:in_range=tv:out_range=pc', 'format=gbrp16le',
               f"lut3d=file='{lut_path()}':interp=tetrahedral",
               'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=pc']
    W, H = info['width'], info['height']
    box = location_pin.crop_box(W, H, shape, frame) if shape else None
    if box:
        x0, y0, x1, y1 = box
        cw, ch = (x1 - x0) // 2 * 2, (y1 - y0) // 2 * 2
        vf.append(f'crop={cw}:{ch}:{x0}:{y0}')
    else:
        cw, ch = W, H
    ow, oh = out_size(shape) if shape else (WIDTH, round(WIDTH * ch / cw / 2) * 2)
    vf.append(f'scale={ow}:{oh}:flags=lanczos:out_color_matrix=bt709:out_range=tv')
    fps = info.get('fps') or 30
    if speed > 1:
        pass                                        # its frame rate was chosen with the speed
    elif fps > FPS_RANGE[1]:
        vf.append(f'fps={FPS_RANGE[1]}')
    elif fps < FPS_RANGE[0]:
        vf.append('fps=30')
    vf += ['setsar=1', 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709', 'format=yuv420p']
    return vf, (ow, oh), bool(box)


def tempo(speed):
    """The -af chain that plays sound `speed` times faster at its own pitch (atempo is clean up to 2 at a time)."""
    out = []
    while speed > 2:
        out.append('atempo=2')
        speed /= 2
    return ','.join(out + [f'atempo={speed:.6g}'])


def render(src, dst, shape, t0=None, t1=None, frame=None, info=None, intermediate=False, parts=None, speed=None):
    """Write the post's MP4 of src to dst → {seconds, size: (w, h), cropped, hdr}. Raises ValueError on failure.
    intermediate: a near-lossless cut, for the face blur to pixelate and encode as the final file.
    parts: several pieces joined in order (each read by seeking, then one concat), instead of t0..t1.
    speed: how many times faster it plays (none or 1: as filmed)."""
    if not shutil.which('ffmpeg'):
        raise ValueError('ffmpeg not found (brew install ffmpeg)')
    info = info or probe(src)
    speed = speed_of(speed)
    cuts = pieces(info, parts, t0, t1, speed)
    total = sum(b - a for a, b in cuts) / speed
    if total <= 0:
        raise ValueError('the chosen part is empty')
    vf, size, cropped = filters(info, shape, frame, speed)
    dst = Path(dst)
    tmp = dst.with_name('.rendering_' + dst.name)
    audio = ['-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2']
    if len(cuts) == 1:
        (a, b), = cuts
        cmd = ['ffmpeg', '-v', 'error', '-y', '-ss', f'{a:.3f}']
        # as filmed: -t limits what is written; sped up: what is read
        cmd += (['-t', f'{b - a:.3f}', '-i', str(src)] if speed > 1 else ['-i', str(src), '-t', f'{b - a:.3f}'])
        cmd += ['-map', '0:v:0', '-vf', ','.join(vf)] + x264(intermediate)
        if info['audio']:
            cmd += ['-map', '0:a:0'] + (['-af', tempo(speed)] if speed > 1 else []) + audio
    else:
        cmd = ['ffmpeg', '-v', 'error', '-y']
        for a, b in cuts:
            cmd += ['-ss', f'{a:.3f}', '-t', f'{b - a:.3f}', '-i', str(src)]
        graph, joined = [], ''
        for n in range(len(cuts)):
            graph.append(f'[{n}:v:0]setpts=PTS-STARTPTS[v{n}]')
            joined += f'[v{n}]'
            if info['audio']:
                graph.append(f'[{n}:a:0]asetpts=PTS-STARTPTS[a{n}]')
                joined += f'[a{n}]'
        graph.append(f"{joined}concat=n={len(cuts)}:v=1:a={1 if info['audio'] else 0}[cv]"
                     + (('[cs]' if speed > 1 else '[ca]') if info['audio'] else ''))
        if info['audio'] and speed > 1:
            graph.append(f'[cs]{tempo(speed)}[ca]')
        graph.append(f"[cv]{','.join(vf)}[vout]")
        cmd += ['-filter_complex', ';'.join(graph), '-map', '[vout]'] + x264(intermediate)
        if info['audio']:
            cmd += ['-map', '[ca]'] + audio
    if speed > 1:
        out = sped_up(info, speed)[1]
        cmd += ['-r', f'{out.numerator}/{out.denominator}']
    cmd += ['-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', str(tmp)]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    RUNNING['proc'] = proc
    try:
        _, err = proc.communicate(timeout=1800)
    except subprocess.TimeoutExpired:
        proc.kill()
        _, err = proc.communicate()
    finally:
        RUNNING['proc'] = None
    if proc.returncode or not tmp.exists():
        tmp.unlink(missing_ok=True)
        raise ValueError(((err or '').strip().splitlines() or ['ffmpeg failed'])[-1][:300])
    tmp.replace(dst)
    return {'seconds': round(total, 2), 'size': size, 'cropped': cropped, 'pieces': len(cuts), 'speed': speed,
            'hdr': bool(HDR_TRANSFERS.get(info['transfer']))}


def signature(ref, shape):
    """What a pulled video was made from: a change (part, speed, framing, post shape, this module) re-renders it."""
    crop = ref.get('crop')
    parts = ref.get('parts')
    joined = '/' + ','.join(f'{a}-{b}' for a, b in parts) if parts else ''
    return '|'.join([f"{ref.get('t0', '')}-{ref.get('t1', '')}{joined}",
                     ','.join(f'{v:.4f}' for v in crop) if isinstance(crop, list) else '',
                     f'{shape:.4f}' if shape else '', f'v{VERSION}'] + ([BLUR_MARK] if ref.get('blur') else [])
                    + ([f'x{speed_of(ref["speed"]):g}'] if speed_of(ref.get('speed')) > 1 else []))


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('src')
    ap.add_argument('dst')
    ap.add_argument('--shape', type=float, default=0.8)
    ap.add_argument('--t0', type=float)
    ap.add_argument('--t1', type=float)
    ap.add_argument('--parts', help='pieces joined in order: A-B,C-D (seconds)')
    ap.add_argument('--speed', type=float)
    ap.add_argument('--frame')
    a = ap.parse_args(argv)
    frame = [float(x) for x in a.frame.split(',')] if a.frame else None
    parts = [[float(v) for v in x.split('-')] for x in a.parts.split(',')] if a.parts else None
    print(render(a.src, a.dst, a.shape, a.t0, a.t1, frame, parts=parts, speed=a.speed))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
