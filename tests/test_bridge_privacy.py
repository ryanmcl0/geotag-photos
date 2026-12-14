"""photo_privacy: the world_bridges.json folder rule and the china_bridges switch.

    python3 -m unittest tests.test_bridge_privacy

Runs against a throwaway site tree (fake trips, rosters and overrides); nothing in
the real config/ or web/ is read or written.
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import photo_privacy as pp  # noqa: E402

TRIP = 't-public'          # a public trip
PFP = 't-partial'          # a private trip with a public_from_private allowlist


def _photo(pid, building='', section='', lat=10.0, lon=10.0):
    return {'id': pid, 'building': building, 'section': section, 'lat': lat, 'lon': lon}


class BridgePrivacy(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        web = root / 'web' / 'trips'
        self.cfg = root / 'config'
        self.cfg.mkdir(parents=True)
        photos = {
            TRIP: [
                _photo('A1', building='Alpha Bridge'),                          # filed under a world bridge
                _photo('DJI_A2', building='Alpha Bridge'),                      # drone in that folder
                _photo('A3', building='Day 2 [Somewhere] Alpha Bridge - Town'),  # day folder naming it
                _photo('B1', section='Region/Beta Bridge'),                     # China bridge folder
                _photo('B2', section='Region/Beta Bridge'),                     # ... whitelisted by hand
                _photo('G1', lat=30.0, lon=100.0),                              # inside a China roster fence
                _photo('X1', building='Some Tower'),                            # unrelated
            ],
            PFP: [_photo('P1', building='Gamma Bridge'), _photo('P2', building='Gamma Bridge')],
        }
        for slug, ps in photos.items():
            (web / slug).mkdir(parents=True)
            (web / slug / 'manifest.json').write_text(json.dumps({'photos': ps}))
        (web / 'index.json').write_text(json.dumps({'trips': [{'id': TRIP, 'public': True},
                                                              {'id': PFP, 'public': False}]}))
        (self.cfg / 'world_bridges.json').write_text(json.dumps({'bridges': [
            {'name': 'Alpha Bridge', 'country': 'Norway', 'folders': ['Alpha Bridge']},
            {'name': 'Beta Bridge', 'country': 'China', 'folders': ['Beta Bridge']},
            {'name': 'Gamma Bridge', 'country': 'Denmark', 'folders': ['Gamma Bridge']},
        ]}))
        (self.cfg / 'china_bridges.json').write_text(json.dumps({'bridges': [
            {'name': 'Delta Bridge', 'match': ['Delta'], 'lat': 30.0, 'lon': 100.0, 'radius_km': 2}]}))
        (self.cfg / 'public_from_private.json').write_text(json.dumps({'trips': {PFP: ['P1']}}))
        # a visit session labelled public: G1 is listed while the switch is on
        (self.cfg / 'bridge_visits.json').write_text(json.dumps({'sessions': [
            {'bridge': 'Delta Bridge', 'trip': TRIP, 'photos': ['G1'], 'private_auto': False}]}))
        self.overrides = {'force_public': {TRIP: ['B2']}, 'switches': {'china_bridges': False}}
        none = self.cfg / 'none.json'
        patches = {'ROOT': root, 'WEB_TRIPS': web, 'OVERRIDES_PATH': self.cfg / 'photo_privacy.json',
                   'WORLD_BRIDGES': self.cfg / 'world_bridges.json',
                   'BRIDGES_ROSTER': self.cfg / 'china_bridges.json',
                   'BRIDGE_VISITS': self.cfg / 'bridge_visits.json', 'BRIDGE_PICKS': none,
                   'PUBLIC_FROM_PRIVATE': self.cfg / 'public_from_private.json',
                   'PEOPLE_ROSTER': none, 'PEOPLE_PRIVATE': none, 'ROOF_ROSTERS': []}
        for name, value in patches.items():
            p = mock.patch.object(pp, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.tmp.cleanup)

    def switch(self, on):
        self.overrides['switches']['china_bridges'] = on
        (self.cfg / 'photo_privacy.json').write_text(json.dumps(self.overrides))

    def test_switch_off_hides_china_bridges_whitelist_included(self):
        self.switch(False)
        priv = pp.compute_private_map()
        self.assertLessEqual({'B1', 'B2', 'G1'}, priv[TRIP])   # folder, whitelist, public-labelled visit
        self.assertNotIn('X1', priv[TRIP])

    def test_switch_on_restores_the_whitelist(self):
        self.switch(True)
        priv = pp.compute_private_map()
        self.assertNotIn('B2', priv[TRIP])     # force_public wins again
        self.assertIn('B1', priv[TRIP])        # the folder rule still applies
        self.assertNotIn('G1', priv[TRIP])     # its public visit label counts again

    def test_world_bridge_folder_is_private_drones_included(self):
        self.switch(True)
        priv = pp.compute_private_map()
        self.assertLessEqual({'A1', 'DJI_A2'}, priv[TRIP])
        self.assertNotIn('A3', priv[TRIP])     # a day folder only names the bridge

    def test_allowlist_keeps_its_bridge_photo(self):
        self.switch(False)
        priv = pp.compute_private_map()
        self.assertNotIn('P1', priv[PFP])
        self.assertIn('P2', priv[PFP])

    def test_withheld_refs(self):
        self.switch(False)
        held = pp.withheld_refs()
        self.assertLessEqual({(TRIP, 'B2'), (TRIP, 'G1'), (TRIP, 'A1'), (PFP, 'P2')}, held)
        self.assertNotIn((PFP, 'P1'), held)
        self.assertNotIn((TRIP, 'X1'), held)
        self.switch(True)
        held = pp.withheld_refs()
        self.assertNotIn((TRIP, 'B2'), held)
        self.assertNotIn((TRIP, 'G1'), held)


    def test_cover_eligible_is_what_the_switch_alone_hides(self):
        self.switch(False)
        self.assertEqual(pp.cover_eligible_refs(), {(TRIP, 'B2'), (TRIP, 'G1')})
        self.switch(True)
        self.assertEqual(pp.cover_eligible_refs(), set())


if __name__ == '__main__':
    unittest.main()
