"""time_overrides: whole-day and to-the-second stamped ranges, first match wins.

Run: venv/bin/python -m unittest tests.test_time_overrides
"""
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from process_trip import apply_time_override, load_time_overrides  # noqa: E402

T = datetime.fromisoformat


class TimeOverrides(unittest.TestCase):
    def test_whole_days_are_inclusive(self):
        o = load_time_overrides([{'filename_prefix': 'DJI_', 'stamped_from': '2025-01-03',
                                  'stamped_to': '2025-01-04', 'shift_seconds': 60}])
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-03T00:00:00'), o), T('2025-01-03T00:01:00'))
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-04T23:59:59'), o), T('2025-01-05T00:00:59'))
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-05T00:00:00'), o), T('2025-01-05T00:00:00'))
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-02T23:59:59'), o), T('2025-01-02T23:59:59'))
        self.assertEqual(apply_time_override('RM1', T('2025-01-03T12:00:00'), o), T('2025-01-03T12:00:00'))

    def test_two_clocks_in_one_day_first_match_wins(self):
        o = load_time_overrides([
            {'filename_prefix': 'DJI_', 'stamped_from': '2025-01-12T17:00:00',
             'stamped_to': '2025-01-12T17:40:00', 'shift_seconds': 10},
            {'filename_prefix': 'DJI_', 'stamped_from': '2025-01-01', 'stamped_to': '2025-12-31',
             'shift_seconds': 20}])
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-12T17:26:43'), o), T('2025-01-12T17:26:53'))
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-12T17:40:00'), o), T('2025-01-12T17:40:10'))
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-12T17:49:18'), o), T('2025-01-12T17:49:38'))
        self.assertEqual(apply_time_override('DJI_1', T('2025-01-12T04:26:22'), o), T('2025-01-12T04:26:42'))

    def test_open_ends_bad_entries_and_aware_times(self):
        o = load_time_overrides([{'shift_seconds': 'x'}, {'shift_seconds': 1, 'stamped_from': 'nope'},
                                 {'stamped_from': '2026-01-01', 'shift_seconds': 5}])
        self.assertEqual(len(o), 1)
        t = datetime(2026, 1, 2, tzinfo=timezone.utc)
        self.assertEqual(apply_time_override('ANY', t, o).second, 5)
        self.assertIsNone(apply_time_override('ANY', None, o))


if __name__ == '__main__':
    unittest.main()
