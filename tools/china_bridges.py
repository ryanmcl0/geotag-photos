#!/usr/bin/env python3
"""Show or hide the China bridges photo group on the public site.

  python3 tools/china_bridges.py status
  python3 tools/china_bridges.py off [--deploy]
  python3 tools/china_bridges.py on  [--deploy]

off: every photo of a China bridge is left off the public site (galleries, map,
     collections, covers, image proxy) and shows only behind See All.
on:  the usual per-photo rules apply again (force_public, folder rules, ...).

Sets `switches.china_bridges` in config/photo_privacy.json, rebuilds the collections
(which re-syncs photo privacy and the search index) and the blogs, re-syncs privacy
so the tile covers kept are served, and with --deploy ships the
result (deploy.py --skip-images, with .env.deploy loaded). Without --deploy the live
site is unchanged until the next deploy.
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import photo_privacy  # noqa: E402

CONFIG = photo_privacy.OVERRIDES_PATH
NAME = 'china_bridges'
# the project venv has the build's dependencies (click, ...)
PY = str(ROOT / 'venv' / 'bin' / 'python') if (ROOT / 'venv' / 'bin' / 'python').exists() else sys.executable


def counts():
    """(photos in the group, of which public right now), the group as it stands when
    the switch is off, so the numbers mean the same thing in both states."""
    overrides = photo_privacy.load_overrides()
    probe = dict(overrides, switches={**(overrides.get('switches') or {}), NAME: False})
    group, _ = photo_privacy.bridge_photo_maps(probe)
    trip_public = photo_privacy.load_trip_meta()
    pfp = photo_privacy.load_public_from_private()
    public = 0
    for slug, ids in group.items():
        if not (trip_public.get(slug) or slug in pfp):
            continue
        man = json.loads((photo_privacy.WEB_TRIPS / slug / 'manifest.json').read_text())
        public += len(ids & {p['id'] for p in man.get('photos', [])})
    return sum(len(v) for v in group.values()), public


def set_switch(on: bool):
    raw = CONFIG.read_text()
    data = json.loads(raw)
    sw = data.setdefault('switches', {})
    if sw.get(NAME) is on:
        return False
    sw[NAME] = on
    indent = 2 if raw.startswith('{\n  "') else 1
    CONFIG.write_text(json.dumps(data, indent=indent, ensure_ascii=False) + ('\n' if raw.endswith('\n') else ''))
    return True


def main(argv):
    if not argv or argv[0] not in ('status', 'on', 'off'):
        sys.exit(__doc__)
    cmd, deploy = argv[0], '--deploy' in argv[1:]
    if cmd == 'status':
        on = photo_privacy.switch_on(photo_privacy.load_overrides(), NAME)
        total, public = counts()
        print(f"China bridges: {'ON (usual rules)' if on else 'OFF (hidden from the public site)'}")
        print(f"  {total} photos in the group, {public} public in the current build")
        return
    changed = set_switch(cmd == 'on')
    print(f"China bridges switch {'set' if changed else 'already'} {cmd.upper()}")
    subprocess.run([PY, 'build_collections.py'], cwd=ROOT, check=True)
    subprocess.run([PY, 'build_blogs.py'], cwd=ROOT, check=True)   # public blog pages + covers
    # the builders record the covers they kept; re-sync so the image proxy serves them
    subprocess.run([PY, 'photo_privacy.py'], cwd=ROOT, check=True)
    total, public = counts()
    print(f"  {total} photos in the group, {public} public in this build")
    if deploy:
        subprocess.run(['bash', '-c', 'set -a; source .env.deploy; set +a; '
                        f'exec "{PY}" deploy.py --skip-images'], cwd=ROOT, check=True)
    else:
        print("  Not deployed. Ship it with: python3 tools/china_bridges.py "
              f"{cmd} --deploy  (or deploy.py --skip-images)")


if __name__ == '__main__':
    main(sys.argv[1:])
