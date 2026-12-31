"""Cover access check, run by deploy.py."""
import json
import os
import sys

sys.path.insert(0, os.getcwd())
import photo_privacy as pp

a = json.load(open(sys.argv[1] if len(sys.argv) > 1 else 'functions/photos/private_index.json'))
covers = json.load(open(sys.argv[2] if len(sys.argv) > 2 else 'web/collections/gallery_covers.json'))
overrides = pp.load_overrides()
listed = overrides.get('force_public') or {}
hub = pp.cover_serve_map(sections=pp.HUB_COVER_SECTIONS)
eligible = pp.cover_eligible_refs(overrides)
private_trips = set(a['private_trips'])
bad = []
for trip, ids in a['force_public'].items():
    private = set(a['private_photos'].get(trip, ()))
    for i in ids:
        if trip not in private_trips and i in private and i not in listed.get(trip, ()) \
                and i not in hub.get(trip, ()) and (trip, i) not in eligible:
            bad.append(f'{trip}/{i} is private but served')
for trip, c in covers.items():
    owner, i = c.get('trip') or trip, c.get('id')
    if trip in private_trips:
        bad.append(f'{trip} is a private trip with a public cover')
    elif i and i in a['private_photos'].get(owner, ()) and i not in a['force_public'].get(owner, ()):
        bad.append(f'{owner}/{i} is a public cover the proxy refuses')
print('\n'.join(bad))
sys.exit(1 if bad else 0)
