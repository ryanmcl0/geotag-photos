"""site_launcher.sh: a launch opens the latest version (update_code, changed_since, busy)."""
import os
import re
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

SRC = (Path(__file__).resolve().parent.parent / 'site_launcher.sh').read_text()
FUNCS = re.search(r'^update_code\(\).*?(?=^# A stuck server)', SRC, re.M | re.S).group(0)


@unittest.skipUnless(os.uname().sysname == 'Darwin', 'macOS only (stat, date and ps differ elsewhere)')
class Latest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def sh(self, code, repo=None):
        pre = (f'REPO={repo or self.d}; LOG=/dev/null; PORT=1; say() {{ echo "say $1"; }}; '
               'alert() { echo "alert $1"; }\n')
        return subprocess.run(['/bin/bash', '-c', pre + FUNCS + '\n' + code], capture_output=True, text=True)

    def git(self, where, *a):
        return subprocess.run(['git', '-C', str(where), '-c', 'user.name=t', '-c', 'user.email=t@example.com', *a],
                              check=True, capture_output=True, text=True).stdout.strip()

    def repos(self):
        up, here = self.d / 'up', self.d / 'here'
        up.mkdir()
        self.git(up, 'init', '-q', '-b', 'main')
        for n in 'ab':
            (up / n).write_text('1')
        self.git(up, 'add', '.')
        self.git(up, 'commit', '-qm', '1')
        self.git(self.d, 'clone', '-q', str(up), str(here))
        (up / 'a').write_text('2')
        self.git(up, 'commit', '-qam', '2')
        return up, here

    def test_brings_in_merged_work_and_keeps_other_edits(self):
        up, here = self.repos()
        (here / 'b').write_text('mine')
        self.assertIn('say updated', self.sh('update_code', here).stdout)
        self.assertEqual(((here / 'a').read_text(), (here / 'b').read_text()), ('2', 'mine'))
        self.assertEqual(self.sh('update_code', here).stdout, '')

    def test_never_overwrites_an_edit(self):
        _, here = self.repos()
        (here / 'a').write_text('mine')
        self.assertIn('alert Could not', self.sh('update_code', here).stdout)
        self.assertEqual((here / 'a').read_text(), 'mine')

    def test_leaves_another_branch_alone(self):
        _, here = self.repos()
        self.git(here, 'checkout', '-qb', 'topic')
        self.assertIn('alert Showing the branch topic', self.sh('update_code', here).stdout)
        self.assertEqual((here / 'a').read_text(), '1')

    def test_no_network(self):
        _, here = self.repos()
        self.git(here, 'remote', 'set-url', 'origin', str(self.d / 'gone'))
        self.assertIn('could not reach', self.sh('update_code', here).stdout)

    def test_changed_since(self):
        p = subprocess.Popen(['sleep', '60'])
        self.addCleanup(lambda: (p.kill(), p.wait()))
        f = self.d / 'code.py'
        f.write_text('')
        for shift, want in ((-60, 1), (60, 0)):
            os.utime(f, (time.time() + shift,) * 2)
            self.assertEqual(self.sh(f'changed_since {p.pid} {f} {self.d}/missing').returncode, want)

    def test_busy_only_while_a_job_runs(self):
        (self.d / 'post.py').write_text('import time; time.sleep(60)')
        for args, want in ((['pull', '3'], 0), (['mirror'], 1)):
            p = subprocess.Popen(['python3', str(self.d / 'post.py'), *args])
            time.sleep(0.5)
            code = self.sh(f'helper_pids() {{ echo {os.getpid()}; }}; busy').returncode
            p.kill()
            p.wait()
            self.assertEqual(code, want)

    def test_stops_only_real_launchers(self):
        pat = re.search(r"pgrep -f '(\^[^']*site_launcher[^']*)'", SRC).group(1)
        script = self.d / 'site_launcher.sh'
        script.write_text('sleep 60; true')
        for cmd, want in ((['/bin/bash', str(script)], True),
                          (['/bin/bash', '-c', f'sleep 60; echo {script}'], False),
                          (['/bin/zsh', '-c', f'sleep 60; echo {script}'], False)):
            p = subprocess.Popen(cmd, start_new_session=True)
            time.sleep(0.5)
            found = subprocess.run(['pgrep', '-f', pat], capture_output=True, text=True).stdout.split()
            os.killpg(p.pid, 9)
            p.wait()
            self.assertEqual(str(p.pid) in found, want, cmd)


if __name__ == '__main__':
    unittest.main()
