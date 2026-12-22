"""Private sections in deploy.py: what gets copied to the mirror, removed and published.

    python3 -m unittest tests.test_private_sections
"""
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import deploy  # noqa: E402

LOCK = "const SECTIONS_DIR = '/private-sections';\n"


def git(where, *args):
    return subprocess.run(['git', '-C', str(where), *args], capture_output=True, text=True, check=True).stdout


class PrivateSections(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        # A folder somewhere else, linked in as the section "one".
        self.source = self.tmp / 'elsewhere'
        (self.source / 'data').mkdir(parents=True)
        (self.source / 'index.html').write_text('page')
        (self.source / 'data' / 'a.json').write_text('{}')
        self.sections = self.tmp / 'private-sections'
        self.sections.mkdir()
        (self.sections / 'one').symlink_to(self.source)
        # A mirror with a remote, as deploy.py has.
        self.remote, self.mirror = self.tmp / 'remote.git', self.tmp / 'mirror'
        subprocess.run(['git', 'init', '-q', '--bare', '-b', 'main', str(self.remote)], check=True)
        subprocess.run(['git', 'init', '-q', '-b', 'main', str(self.mirror)], check=True)
        for key, value in (('user.name', 'test'), ('user.email', 'test@example.com'), ('commit.gpgsign', 'false')):
            git(self.mirror, 'config', key, value)
        git(self.mirror, 'remote', 'add', 'origin', str(self.remote))
        self.gate = self.mirror / 'functions' / '_middleware.ts'
        self.gate.parent.mkdir()
        self.gate.write_text(LOCK)
        (self.mirror / 'index.html').write_text('map')
        git(self.mirror, 'add', '-A')
        git(self.mirror, 'commit', '-q', '-m', 'start')
        git(self.mirror, 'push', '-q', 'origin', 'main')
        patcher = mock.patch.object(deploy, 'SECTIONS', self.sections)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.syncer = deploy.GitSyncer(SimpleNamespace(git_repo=str(self.mirror)))
        self.copy = self.mirror / 'private-sections' / 'one'

    def quiet(self, call, **kwargs):
        with contextlib.redirect_stdout(io.StringIO()):
            return call(**kwargs)

    def test_copies_files_not_the_link(self):
        self.assertTrue(self.quiet(self.syncer.sync_sections))
        self.assertFalse(self.copy.is_symlink())
        self.assertEqual((self.copy / 'data' / 'a.json').read_text(), '{}')

    def test_files_that_are_gone_go_from_the_mirror(self):
        self.quiet(self.syncer.sync_sections)
        (self.source / 'data' / 'a.json').unlink()
        self.quiet(self.syncer.sync_sections)
        self.assertFalse((self.copy / 'data' / 'a.json').exists())

    def test_an_unreachable_folder_keeps_the_live_copy(self):
        self.quiet(self.syncer.sync_sections)
        self.source.rename(self.tmp / 'unplugged')
        self.assertTrue(self.quiet(self.syncer.sync_sections))
        self.assertTrue((self.copy / 'index.html').exists())

    def test_a_removed_section_is_removed(self):
        self.quiet(self.syncer.sync_sections)
        (self.sections / 'one').unlink()
        self.quiet(self.syncer.sync_sections)
        self.assertFalse(self.copy.exists())
        self.assertTrue((self.source / 'index.html').exists())

    def test_dry_run_writes_nothing(self):
        self.quiet(self.syncer.publish_sections, dry_run=True)
        self.assertFalse(self.copy.exists())

    def test_refuses_to_publish_before_the_lock_is_live(self):
        self.gate.write_text('// an older version\n')
        self.assertFalse(self.quiet(self.syncer.publish_sections))
        self.assertFalse(self.copy.exists())

    def test_publishes_only_the_sections(self):
        (self.mirror / 'index.html').write_text('half finished')
        self.assertTrue(self.quiet(self.syncer.publish_sections))
        changed = git(self.remote, 'show', '--name-only', '--format=', 'main').split()
        self.assertEqual(sorted(changed), ['private-sections/one/data/a.json', 'private-sections/one/index.html'])
        self.assertIn('index.html', git(self.mirror, 'status', '--short'))
        before = git(self.remote, 'rev-parse', 'main')
        self.assertTrue(self.quiet(self.syncer.publish_sections))
        self.assertEqual(before, git(self.remote, 'rev-parse', 'main'))

    def test_a_password_in_a_section_file_is_found(self):
        env = {'CF_SECTION_ONE_PASSWORD': 'correct-horse-battery', 'CF_SECTION_TWO_PASSWORD': '', 'OTHER': 'x'}
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(sorted(deploy.section_secrets()), ['CF_SECTION_ONE_PASSWORD', 'CF_SECTION_TWO_PASSWORD'])
            (self.source / 'data' / 'a.json').write_text('{"x": "correct-horse-battery"}')
            hits = deploy.leaked_secrets(deploy.section_secrets())
        self.assertTrue(any('a.json' in str(hit) for hit in hits), hits)


if __name__ == '__main__':
    unittest.main()
