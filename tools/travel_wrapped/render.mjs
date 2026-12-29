#!/usr/bin/env node
// Renders the travel films. Serves the page, opens it in a headless Chrome of its
// own, and feeds the frames it sends back straight to ffmpeg (nothing is written
// to disk but the video).
//
//   node tools/travel_wrapped/render.mjs <year> --film flights   just the flights
//   node tools/travel_wrapped/render.mjs <year> --film all       flights and the ground between
//   ... --cut fast                the quick version: half a second a hop, names only
//   ... --cut medium              the same pace, with distances and the car
//   ... --at 3,10.5,20 --out dir   single moments as pictures, for checking
//
// Videos go to the spec's `out` folder (default ~/Movies/Travel Wrapped), with a
// preview.html beside them that plays whatever has been rendered.
//   ... --serve                    leave it open in a browser to scrub through
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '../..');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.jpg': 'image/jpeg' };

const args = process.argv.slice(2), year = args.find(a => /^\d{4}$/.test(a));
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
if (!year) { console.error('Usage: render.mjs <year> --film flights|all [--cut fast|medium] [--at 1,2,3] [--out path] [--jobs 2] [--serve]'); process.exit(1); }
const film = opt('film', 'all'), cut = opt('cut', ''), at = opt('at'), moments = at?.split(',') ?? [], jobs = Math.min(+opt('jobs', at ? 3 : 2), moments.length || 9);
const spec = JSON.parse(await readFile(join(ROOT, 'config', `travel_wrapped_${year}.json`), 'utf8'));
const folder = spec.out ?? join(homedir(), 'Movies/Travel Wrapped');
const out = resolve(opt('out', at ? join(ROOT, `.cache/travel_wrapped/${year}/stills`) : join(folder, `${year} ${film === 'flights' ? 'flights' : 'flights and road trips'}${cut && ` (${cut})`}.mp4`)));
await mkdir(at ? out : dirname(out), { recursive: true });

// ---------------------------------------------------------------- server
const body = req => new Promise((ok, no) => { const b = []; req.on('data', d => b.push(d)).on('end', () => ok(Buffer.concat(b))).on('error', no); });
async function tile(path) {               // same cache the post map cards use
  const [z, y, x] = path.split('/').map(Number), file = join(ROOT, '.tilecache/World_Imagery', String(z), `${x}_${y}.jpg`);
  if (existsSync(file)) return readFile(file);
  for (let n = 0; ; n++) {
    try {
      const r = await fetch(`${ESRI}${z}/${y}/${x}`);
      if (!r.ok) throw new Error(r.status);
      const b = Buffer.from(await r.arrayBuffer());
      await mkdir(dirname(file), { recursive: true });
      const part = `${file}.${process.pid}.${Math.random()}`;
      await writeFile(part, b); await rename(part, file);
      return b;
    } catch (e) { if (n === 4) throw e; await new Promise(k => setTimeout(k, 400 * 2 ** n)); }
  }
}
const parts = [], waiting = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname);
  try {
    if (req.method === 'POST') {
      const b = await body(req), k = +(url.searchParams.get('part') ?? 0);
      if (p === '/frame') { parts[k].n++; if (!parts[k].ff.stdin.write(b)) await new Promise(ok => parts[k].ff.stdin.once('drain', ok)); }
      if (p === '/still') await writeFile(join(out, `${film}${cut && '-' + cut}-${String((+url.searchParams.get('t')).toFixed(2)).padStart(6, '0')}.jpg`), b);
      if (p === '/done') waiting[k](JSON.parse(b));
      if (p === '/fail') { console.error('page error:', b.toString()); process.exitCode = 1; waiting.forEach(w => w(null)); }
      return res.end();
    }
    if (p.startsWith('/tile/')) { res.setHeader('content-type', 'image/jpeg'); return res.end(await tile(p.slice(6))); }
    const file = p === '/data.json' ? join(ROOT, `.cache/travel_wrapped/${year}/data.json`)
      : p.startsWith('/fonts/') ? join(ROOT, 'web', p) : p.startsWith('/flags/') ? join(ROOT, 'tools', p)
        : join(HERE, 'web', p === '/' ? 'index.html' : p);
    if (p.includes('..') || !existsSync(file)) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  } catch (e) { console.error(p, e.message); res.statusCode = 502; res.end(); }
});
await new Promise(ok => server.listen(+opt('port', 0), '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}/?film=${film}${cut && '&cut=' + cut}`;
if (args.includes('--serve')) { console.log(base); await new Promise(() => {}); }

// ---------------------------------------------------------------- render
const work = await mkdtemp(join(tmpdir(), 'travel-wrapped-')), started = Date.now(), chromes = [];
const open = (k, query) => {
  const c = spawn(CHROME, ['--headless=new', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--enable-logging=stderr', '--v=0', `--user-data-dir=${join(work, 'chrome' + k)}`, base + query], { stdio: ['ignore', 'ignore', 'pipe'] });
  c.stderr.on('data', d => { for (const l of String(d).split('\n')) if (/CONSOLE.*(rror|shader)/.test(l)) { console.error(l); if (/Uncaught/.test(l)) { process.exitCode = 1; waiting.forEach(w => w(null)); } } });
  chromes.push(c);
  return new Promise(ok => { waiting[k] = ok; c.on('exit', () => ok(null)); });
};
const run = (cmd, a) => new Promise((ok, no) => { const c = spawn(cmd, a, { stdio: ['pipe', 'inherit', 'inherit'] }); c.on('exit', x => x ? no(new Error(`${cmd} failed`)) : ok()); c.stdin.end(); });

async function preview(dir) {
  const rank = f => ['(medium)', '(fast)'].findIndex(c => f.includes(c)) + 3 * !/\((medium|fast)\)/.test(f);
  const films = (await readdir(dir)).filter(f => f.endsWith('.mp4') && !f.startsWith('.')).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  await writeFile(join(dir, 'preview.html'), `<!DOCTYPE html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${year} travel films</title>
<style>
  body { margin: 0; min-height: 100vh; background: #0b0d12; color: #eef; font: 15px system-ui; display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, max-content)); gap: 32px; justify-content: center; align-content: center; padding: 20px; box-sizing: border-box; }
  @media (min-width: 700px) { body { grid-template-columns: repeat(2, max-content); } }
  figure { margin: 0; } video { display: block; height: min(84vh, 160vw); aspect-ratio: 9/16; border-radius: 18px; background: #000; }
  figcaption { padding-top: 12px; text-align: center; } a { color: #ffc24a; }
</style>
${films.map(f => `<figure><video data-from="${rank(f) < 2 ? 0 : 1.5}" src="${encodeURIComponent(f)}" controls loop playsinline preload="metadata"></video><figcaption>${basename(f, '.mp4')} · <a href="${encodeURIComponent(f)}" download>open file</a></figcaption></figure>`).join('\n')}
<script>
  // only one plays at a time
  const all = [...document.querySelectorAll('video')];
  all.forEach(v => {
    const from = +v.dataset.from;   // the full films open on black, so wait on the title instead
    if (from) v.currentTime = from;
    v.onplay = () => { if (from && v.currentTime === from) v.currentTime = 0; all.forEach(o => o !== v && o.pause()); };
  });
</script>
</html>
`);
}

let info;
if (at) info = (await Promise.all(Array.from({ length: jobs }, (_, k) => open(k, `&job=${k}&at=${moments.filter((_, i) => i % jobs === k)}`))))[0];
else {
  const ends = [];
  for (let k = 0; k < jobs; k++) {
    const file = join(work, `part${k}.mp4`);
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', '30', '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-profile:v', 'high', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', file], { stdio: ['pipe', 'inherit', 'inherit'] });
    parts.push({ file, ff, n: 0, end: new Promise(ok => ff.on('exit', ok)) });
    ends.push(open(k, `&part=${k}/${jobs}`));
  }
  const tick = setInterval(() => console.log(`${((Date.now() - started) / 1000).toFixed(0)}s  ${parts.map(p => p.n).join(' + ')} frames`), 15000);
  info = (await Promise.all(ends))[0];
  clearInterval(tick);
  for (const p of parts) { p.ff.stdin.end(); await p.end; }
  if (info && !process.exitCode) {
    await writeFile(join(work, 'list.txt'), parts.map(p => `file '${p.file}'`).join('\n'));
    // a silent track, because some phones and apps are fussy about video without one
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(work, 'list.txt'), '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
      '-c:v', 'copy', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', join(work, 'film.mp4')]);
    await copyFile(join(work, 'film.mp4'), out);
    await preview(dirname(out));
  }
}
for (const c of chromes) c.kill();
await Promise.all(chromes.map(c => c.exitCode !== null || c.signalCode ? 0 : new Promise(ok => c.on('exit', ok))));
await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
server.close();
if (!info) { console.error('render failed'); process.exit(1); }
console.log(`${out}\nfilm is ${info.length.toFixed(1)} s, took ${((Date.now() - started) / 1000).toFixed(0)} s`);
process.exit(process.exitCode ?? 0);
