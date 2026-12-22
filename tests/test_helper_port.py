"""The reels helper when another program has its port (21 Dec 2026: a preview server of another site sat on 8791, every
launch took its 404 for the helper, and the Review page could not save a note). Covered: the helper knows its own answer
from another server's, moves to a spare port, never runs twice; the launcher's check does the same; the page finds the
helper wherever it is, and again after it was away. The page's code runs under node.

    python3 -m unittest tests.test_helper_port
"""
import contextlib
import http.server
import importlib.util
import io
import json
import re
import shutil
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("reels_local_port", REPO / "tools" / "reels_local.py")
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)


class Stranger(http.server.BaseHTTPRequestHandler):
    """Another program's web server: `python -m http.server` answers 404 to the helper's paths."""
    def do_GET(self):
        self.send_error(404)

    def log_message(self, *a):
        pass


def serve(handler, port=0):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        old = R.STATE
        R.STATE = Path(self.tmp.name) / "state.json"
        self.addCleanup(setattr, R, "STATE", old)
        self.quiet = R.Handler.log_message
        R.Handler.log_message = lambda *a: None
        self.addCleanup(setattr, R.Handler, "log_message", self.quiet)

    def up(self, handler, port=0):
        srv = serve(handler, port)
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return srv.server_address[1]

    def free(self):
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Stranger)
        srv.server_close()
        return srv.server_address[1]


class Ports(Base):
    def test_only_the_helpers_own_answer_counts(self):
        self.assertFalse(R.helper_on(self.up(Stranger)))
        self.assertTrue(R.helper_on(self.up(R.Handler)))
        self.assertFalse(R.helper_on(self.free()))

    def test_a_taken_port_means_the_next_one(self):
        taken, spare = self.up(Stranger), self.free()
        said = io.StringIO()
        with contextlib.redirect_stdout(said):
            srv = R.listen((taken, spare))
        self.addCleanup(srv.server_close)
        self.assertEqual(srv.server_address[1], spare)
        self.assertIn(f"port {taken} is taken by", said.getvalue())

    def test_never_two_helpers(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertIsNone(R.listen((self.up(R.Handler), self.free())))

    def test_the_same_ports_everywhere(self):
        want = [R.PORT, *R.SPARE_PORTS]
        page = re.search(r"\[(8791[^\]]*)\]", (REPO / "web/js/reels-site.js").read_text()).group(1)
        self.assertEqual([int(p) for p in page.split(",")], want)
        launcher = re.search(r"for p in (8791[^;]*);", (REPO / "site_launcher.sh").read_text()).group(1)
        self.assertEqual([int(p) for p in launcher.split()], want)

    @unittest.skipUnless(shutil.which("curl"), "curl is not installed")
    def test_the_launchers_check(self):
        fn = re.search(r"^answers_with\(\).*$", (REPO / "site_launcher.sh").read_text(), re.M).group(0)
        def ok(port):
            return subprocess.run(["bash", "-c", fn + f"\nanswers_with http://127.0.0.1:{port}/reels/state '\"queue\"'"]).returncode == 0
        self.assertFalse(ok(self.up(Stranger)))
        self.assertTrue(ok(self.up(R.Handler)))
        self.assertFalse(ok(self.free()))


JS = r"""
const [file, strangerPort, helperPort] = [process.argv[1], +process.argv[2], +process.argv[3]];
global.window = global;
const store = {};
global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } };
Object.defineProperty(global, 'location', { value: { hostname: process.argv[4] || 'localhost' } });
global.document = { addEventListener() {}, createElement: () => ({}) };
const src = require('fs').readFileSync(file, 'utf8').replace('[8791, 48791, 48792, 48793]', `[${strangerPort}, ${helperPort}]`);
let down = false;
const real = fetch;
const calls = [];
global.fetch = (u, o) => { calls.push(String(u)); return down ? Promise.reject(new TypeError('down')) : real(u, o); };
(0, eval)(src);
(async () => {
  const S = window.ReelsSite, out = { before: S.helperUp() };
  const seen = [];
  S.onHelper(v => seen.push(v));
  out.read = await S.ask('/reels/feedback', { cache: 'no-store' }).then(r => r.status, () => 'failed');
  out.api = S.api; out.up = S.helperUp();
  down = true;
  out.away = await S.ask('/reels/feedback').then(() => 'answered', () => 'failed');
  out.upAway = S.helperUp();
  down = false;
  out.back = await S.ask('/reels/feedback').then(r => r.status, () => 'failed');
  out.seen = seen;
  out.calls = calls.length;
  console.log(JSON.stringify(out));
})();
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class Page(Base):
    def page(self, *hosts):
        stranger, helper = self.up(Stranger), self.up(R.Handler)
        run = subprocess.run(["node", "-e", JS, str(REPO / "web/js/reels-site.js"), str(stranger), str(helper), *hosts],
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(run.returncode, 0, run.stderr)
        return helper, json.loads(run.stdout)

    def test_the_page_finds_the_helper_past_a_stranger_and_after_it_was_away(self):
        helper, r = self.page()
        self.assertIsNone(r["before"])
        self.assertEqual((r["read"], r["api"], r["up"]), (200, f"http://127.0.0.1:{helper}", True))
        self.assertEqual((r["away"], r["upAway"]), ("failed", False))
        self.assertEqual(r["back"], 200)                        # no reload of the page
        self.assertEqual(r["seen"], [True, False, True])

    def test_the_live_site_never_asks_this_computer(self):
        _, r = self.page("example.com")
        self.assertEqual((r["read"], r["up"], r["calls"]), ("failed", False, 0))


if __name__ == "__main__":
    unittest.main()
