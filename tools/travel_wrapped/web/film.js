// The film: what happens when, where the camera is, and what gets drawn on top
// of the globe. frame(t) depends on nothing but t, so any moment can be rendered
// on its own and pieces rendered apart join up exactly.
import { add, camera, clamp, cross, D, dot, Globe, norm, scale, slerp, vec } from './globe.js';
import { Models } from './models.js';
export { clamp };

export const W = 1080, H = 1920, FPS = 30;
export const GOLD = '#ffc24a', CORAL = '#ffa38c';
const ROAD = '#ff5533', SKY = '#58c8ff', MINT = '#6df0b0';
const MODE = {
  car: { colour: ROAD, label: 'ROAD TRIP' }, bus: { colour: SKY, label: 'BY BUS' },
  train: { colour: MINT, label: 'BY TRAIN' }, ferry: { colour: SKY, label: 'BY FERRY' },
};
const BEAT = .5;                             // everything lands on a 120 bpm beat
export const BIG = 'Bebas', TEXT = 'Futura', BOOK = 'FuturaBook';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export const mix = (a, b, k) => a + (b - a) * k;
export const ramp = (t, a, b) => clamp((t - a) / (b - a));
export const smooth = x => x * x * (3 - 2 * x);
export const out3 = x => 1 - (1 - x) ** 3;
const ease = x => mix(x, .5 - .5 * Math.cos(Math.PI * x), .85);
export const fmt = n => Math.round(n).toLocaleString('en-GB');
const rgba = (hex, a) => `rgba(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(',')},${a})`;
const midnight = s => Date.parse(s + 'T00:00:00Z') / 1000;

export class Film {
  constructor(data, { ground = true } = {}) {
    this.data = data; this.ground = ground;
    this.globe = new Globe(W, H);
    this.models = new Models({ plane: GOLD, car: ROAD, bus: SKY, train: MINT, ferry: SKY });
    this.canvas = new OffscreenCanvas(W, H);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.layer = new OffscreenCanvas(W, H);
    this.lctx = this.layer.getContext('2d', { alpha: false });
    this.flags = {};
    this.prepare(); this.timeline(); this.moves(); this.placeLabels();
  }

  /** Camera smoothing (s), how quickly vehicles appear (s), and the screen boxes routes must fit in. */
  get feel() {
    return { smoothing: .24, grow: .14, flight: [140, 940, 520, 1160], leg: [140, 940, 530, 1150], closest: .022, drive: [.1, .35] };
  }

  // ------------------------------------------------------------- geometry
  prepare() {
    const { airports, flights, ground } = this.data;
    const N = 140;
    this.flights = flights.map(f => {
      const A = airports[f.a], B = airports[f.b], a = vec(A.lat, A.lon), b = vec(B.lat, B.lon);
      const w = Math.acos(clamp(dot(a, b), -1, 1)), side = norm(cross(b, a)), lift = .2 * w / (1 + .35 * w);
      const at = s => {                      // lifted off the ground, bowed to the right so out and back don't overlap
        const arch = 4 * s * (1 - s), p = norm(add(slerp(a, b, s), side, .055 * w * arch));
        return scale(p, 1.0004 + lift * arch);
      };
      return { ...f, A, B, a, b, w, at, pts: Array.from({ length: N + 1 }, (_, i) => at(i / N)), t: midnight(f.date) };
    });
    this.legs = !this.ground ? [] : ground.map(g => {
      const parts = g.parts.map(p => {
        const pts = p.pts.map(([lon, lat]) => vec(lat, lon, 1.00002)), cum = [0];
        for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(...add(pts[i], pts[i - 1], -1)));
        return { ...p, pts, cum, times: p.pts.map(q => q[2]) };
      });
      const total = parts.reduce((s, p) => s + (p.share ?? p.km), 0);
      let c = 0;
      for (const p of parts) { p.s0 = c; c += (p.share ?? p.km) / total; p.s1 = c; }
      const all = parts.length ? parts.flatMap(p => p.pts) : [vec(...g.at)];
      return { ...g, parts, all, stops: g.stops.map(s => ({ ...s, p: vec(s.lat, s.lon, 1.00002) })) };
    });
    for (const g of this.legs) for (const s of g.stops) s.at = this.reached(g, s.p);
    const drives = this.legs.filter(g => g.parts.some(p => p.mode === 'car'));
    this.driven = drives.reduce((s, g) => s + this.legKm(g), 0);
    this.roadTrips = drives.length;
    const flownTo = new Set(this.flights.flatMap(f => [f.A.flag, f.B.flag]));
    this.countries = this.data.countries.filter(c => this.ground || flownTo.has(c));
    this.airports = new Set(this.flights.flatMap(f => [f.a_code, f.b_code])).size;
    this.flown = flights.reduce((s, f) => s + f.km, 0);
  }

  /** Leg progress (0..1) at which a stop is first reached. */
  reached(g, p) {
    if (!g.parts.length) return 0;
    let best = 1e9, first = 0;
    const each = fn => { for (const q of g.parts) q.pts.forEach((v, i) => fn(Math.hypot(...add(v, p, -1)), mix(q.s0, q.s1, q.cum[i] / (q.cum.at(-1) || 1)))); };
    each(d => { best = Math.min(best, d); });
    let done = false;
    each((d, s) => { if (!done && d < best + .0012) { first = s; done = true; } });
    return first;
  }

  // ------------------------------------------------------------- timeline
  timeline() {
    this.segs = [];
    let t = 0;
    const push = (type, secs, more) => { this.segs.push({ type, t0: t, t1: t + secs, ...more }); t += secs; };
    push('intro', this.ground ? 2.5 : 2.5);
    this.flights.forEach((f, i) => {
      if (i) for (const g of this.legs.filter(g => g.after === i)) push('leg', Math.max(BEAT * 2, Math.round(g.secs / BEAT) * BEAT), { g });
      push('flight', f.w > .9 ? 5 * BEAT : 2 * BEAT, { f, i });
    });
    push('outro', 5);
    this.length = t;
    this.frames = Math.round(t * FPS);
  }
  /** How far along its line something has got, leaving time to arrive and settle. */
  along(s, t) {
    if (s.type === 'flight') return ease(ramp(t, s.t0 + .04, s.t1 - .08));
    const n = s.t1 - s.t0;
    return mix(ramp(t, s.t0 + .35, s.t1 - .3), smooth(ramp(t, s.t0 + .3, s.t1 - .3)), clamp(1.6 / n, 0, 1));
  }

  // ------------------------------------------------------------- camera
  /** Closest view from which every point sits inside a box on screen. */
  fit(points, target, pitch, [x0, x1, y0, y1], lo) {
    let a = Math.log(lo), b = Math.log(6);
    const ok = d => {
      const c = camera({ target, dist: d, pitch }, W, H);
      return points.every(p => { const [x, y, z] = c.project(p); return z > 0 && x > x0 && x < x1 && y > y0 && y < y1; });
    };
    if (ok(lo)) return lo;
    for (let i = 0; i < 26; i++) { const m = (a + b) / 2; if (ok(Math.exp(m))) b = m; else a = m; }
    return Math.exp(b);
  }
  moves() {
    const { feel } = this, wide = (lat, lon) => ({ target: vec(lat, lon), dist: 4.5, pitch: 0 });
    for (const s of this.segs) {
      if (s.type === 'flight') {
        const { f } = s, far = f.w > .9, mid = norm(f.at(.5)), pitch = far ? 12 : 30;
        const sample = [0, .25, .5, .75, 1].map(f.at);
        const d = this.fit(sample, mid, pitch, feel.flight, .3) * (far ? .86 : 1.06);
        s.cam = t => ({ target: norm(add(scale(mid, far ? .5 : .68), norm(f.at(this.along(s, t))), far ? .5 : .32)), dist: d, pitch });
      } else if (s.type === 'leg') {
        const { g } = s, flat = g.all.filter((_, i) => i % Math.ceil(g.all.length / 150) === 0);
        let mid = norm(flat.reduce((a, b) => add(a, b), [0, 0, 0]));
        const pitch = g.parts.length ? 36 : 30;
        // centre the route's own box on screen, not its average point
        for (let k = 0; k < 6; k++) {
          const d = this.fit(flat, mid, pitch, [-4000, 5000, -4000, 6000], .02), c = camera({ target: mid, dist: d, pitch }, W, H);
          const q = flat.map(c.project), xs = q.map(v => v[0]), ys = q.map(v => v[1]);
          const dx = (Math.min(...xs) + Math.max(...xs)) / 2 - c.cx, dy = (Math.min(...ys) + Math.max(...ys)) / 2 - c.cy;
          mid = norm(add(add(mid, c.right, dx * d / c.f), norm(cross(mid, c.right)), -dy * d / c.f / Math.cos(pitch * D)));
        }
        const d = g.parts.length ? this.fit(flat, mid, pitch, feel.leg, feel.closest) : .16;
        s.settled = { target: mid, dist: d, pitch };
        s.cam = t => {
          const u = this.along(s, t), v = this.vehicle(g, u);
          return { target: v ? norm(add(scale(mid, .90), norm(v.p), .10)) : mid, dist: d * mix(1.08, 1, u), pitch, heading: mix(-4, 4, u) };
        };
      } else if (s.type === 'intro') {
        s.cam = t => ({ ...wide(mix(24, 34, ramp(t, 0, s.t1)), mix(88, 26, smooth(ramp(t, 0, s.t1)))) });
      } else {
        s.cam = t => ({ ...wide(mix(40, 24, smooth(ramp(t, s.t0, s.t1))), mix(38, 88, ramp(t, s.t0, s.t1))) });
      }
    }
    // Cut between those, then smooth the whole path: moves ease in and out on their own.
    const rate = 60, n = Math.ceil(this.length * rate) + 1, raw = [];
    for (let i = 0; i < n; i++) {
      const t = Math.min(i / rate, this.length - 1e-6), c = this.seg(t).cam(t);
      raw.push([...c.target, Math.log(c.dist), c.pitch, c.heading ?? 0]);
    }
    const sd = feel.smoothing * rate, R = Math.ceil(sd * 3), k = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-.5 * ((i - R) / sd) ** 2));
    const sum = k.reduce((a, b) => a + b);
    this.path = raw.map((_, i) => raw[0].map((_, j) => {
      let v = 0;
      for (let q = -R; q <= R; q++) v += raw[clamp(i + q, 0, n - 1)][j] * k[q + R];
      return v / sum;
    }));
    this.rate = rate;
  }
  seg(t) { return this.segs.find(s => t < s.t1) ?? this.segs.at(-1); }
  view(t) {
    const x = clamp(t * this.rate, 0, this.path.length - 1.001), i = Math.floor(x), k = x - i;
    const v = this.path[i].map((a, j) => mix(a, this.path[i + 1][j], k));
    return camera({ target: norm(v.slice(0, 3)), dist: Math.exp(v[3]), pitch: v[4], heading: v[5] }, W, H);
  }

  // ------------------------------------------------------------- things on the map
  /** Vehicle position and direction at leg progress u. */
  vehicle(g, u) {
    const p = g.parts.find(q => u <= q.s1 + 1e-9) ?? g.parts.at(-1);
    if (!p) return null;
    const L = p.cum.at(-1), at = s => {
      const d = clamp(s) * L;
      let i = p.cum.findIndex(c => c >= d); i = Math.max(1, i);
      const k = clamp((d - p.cum[i - 1]) / (p.cum[i] - p.cum[i - 1] || 1));
      return [add(scale(p.pts[i - 1], 1 - k), p.pts[i], k), mix(p.times[i - 1], p.times[i], k), i, k];
    };
    const s = (u - p.s0) / (p.s1 - p.s0), [pos, time, i, k] = at(s), look = .012;
    return { part: p, p: pos, time, i, k, dir: add(at(s + look)[0], at(s - look)[0], -1) };
  }

  line(ctx, cam, pts, from, to, tip) {
    let last = null, open = false;
    ctx.beginPath();
    const n = Math.floor(to);
    const put = (p, force) => {
      if (!cam.sees(p)) { open = false; last = null; return; }
      const [x, y, z] = cam.project(p);
      if (z <= 0) { open = false; return; }
      if (open && !force && Math.hypot(x - last[0], y - last[1]) < 1.6) return;
      if (open) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      open = true; last = [x, y];
    };
    for (let i = from; i <= n && i < pts.length; i++) put(pts[i], i === n);
    if (tip) put(tip, true);
  }
  stroke(ctx, colour, width, alpha, glow = false) {
    ctx.globalCompositeOperation = glow ? 'lighter' : 'source-over';
    ctx.strokeStyle = rgba(colour, alpha); ctx.lineWidth = width; ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }

  drawMap(ctx, t, cam) {
    const cur = this.seg(t), far = smooth(ramp(Math.log(cam.dist), Math.log(.5), Math.log(3)));
    ctx.lineCap = ctx.lineJoin = 'round';
    const finale = cur.type === 'outro' ? smooth(ramp(t, cur.t0, cur.t0 + 1.5)) : 0;
    // finished ground routes
    for (const s of this.segs) {
      if (s.type !== 'leg' || s.t1 > t) continue;
      const age = t - s.t1, a = Math.max(mix(.9, .55, ramp(age, 0, 1.2)), finale * .95);
      for (const p of s.g.parts) {
        this.line(ctx, cam, p.pts, 0, p.pts.length - 1);
        this.stroke(ctx, MODE[p.mode].colour, mix(9, 7, far), a * .22, true);
        this.stroke(ctx, MODE[p.mode].colour, mix(4.5, 2.6, far), a);
      }
    }
    // finished flights
    for (const s of this.segs) {
      if (s.type !== 'flight' || s.t1 > t) continue;
      const age = t - s.t1, near = cur.type === 'leg' ? .35 : 1;
      const a = Math.max(mix(.95, .42, ramp(age, 0, 1.5)) * near, finale * .8);
      this.line(ctx, cam, s.f.pts, 0, s.f.pts.length - 1);
      this.stroke(ctx, GOLD, 8, a * .20, true);
      this.stroke(ctx, GOLD, 2.4, a);
    }
    this.dots(ctx, t, cam);
    if (cur.type === 'flight') this.flightLine(ctx, cam, cur, t);
    if (cur.type === 'leg') this.legLine(ctx, cam, cur, t);
  }

  flightLine(ctx, cam, s, t) {
    const { f } = s, u = this.along(s, t), N = f.pts.length - 1, p = f.at(u), k = u * N;
    const shadow = f.pts.map(q => scale(norm(q), 1.0002));
    this.line(ctx, cam, shadow, 0, k, scale(norm(p), 1.0002)); this.stroke(ctx, '#000000', 6, .28);
    this.line(ctx, cam, f.pts, 0, k, p);
    this.stroke(ctx, GOLD, 20, .13, true); this.stroke(ctx, GOLD, 10, .28, true); this.stroke(ctx, GOLD, 4.5, 1);
    this.line(ctx, cam, f.pts, Math.max(0, Math.floor(k - N * .22)), k, p);
    this.stroke(ctx, '#fff3d0', 3.2, .95); this.stroke(ctx, GOLD, 16, .22, true);
  }
  drawPlane(ctx, cam, s, t) {
    const { f } = s, u = this.along(s, t), p = f.at(u);
    if (!cam.sees(p)) return;
    const e = .004, dir = add(f.at(Math.min(1, u + e)), f.at(Math.max(0, u - e)), -1);
    const g = this.feel.grow, grow = smooth(ramp(t, s.t0, s.t0 + g)) * smooth(ramp(s.t1 + .02, t, t + g));
    this.shade(ctx, cam, scale(norm(p), 1.0002), 58 * grow, .30);
    this.models.draw(ctx, cam, 'plane', p, dir, 168 * grow);
  }

  legLine(ctx, cam, s, t) {
    const { g } = s, u = this.along(s, t), v = this.vehicle(g, u);
    if (!v) return;
    for (const p of g.parts) {
      if (p.s0 > u && p !== v.part) continue;
      const now = p === v.part, c = MODE[p.mode].colour, end = now ? v.i - 1 : p.pts.length - 1;
      this.line(ctx, cam, p.pts, 0, end, now ? v.p : null);
      this.stroke(ctx, '#000000', 13, .35); this.stroke(ctx, c, 22, .14, true); this.stroke(ctx, c, 7.5, 1);
      this.stroke(ctx, '#ffffff', 2, .55);
    }
  }
  drawVehicle(ctx, cam, s, t) {
    const v = this.vehicle(s.g, this.along(s, t));
    if (!v) return;
    const [a, b] = this.feel.drive, grow = smooth(ramp(t, s.t0 + a, s.t0 + b)) * smooth(ramp(s.t1 - .04, t, t + .2));
    this.shade(ctx, cam, v.p, 84 * grow, .6);
    this.models.draw(ctx, cam, v.part.mode, v.p, v.dir, (v.part.mode === 'car' ? 122 : 175) * grow);
  }

  shade(ctx, cam, p, r, a) {
    if (r < 2 || !cam.sees(p)) return;
    const [x, y] = cam.project(p), tilt = clamp(Math.abs(dot(norm(add(p, cam.eye, -1)), norm(p))), .3, 1);
    ctx.save(); ctx.translate(x, y); ctx.scale(1, tilt);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, `rgba(0,0,0,${a})`); g.addColorStop(.55, `rgba(0,0,0,${a * .55})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill(); ctx.restore();
  }

  /** Small marks on every airport used so far. */
  dots(ctx, t, cam) {
    const seen = new Set();
    for (const s of this.segs) {
      if (s.type !== 'flight' || s.t0 > t) continue;
      for (const [k, p, when] of [[s.f.a + 'x' + s.f.date, s.f.a, s.t0], [s.f.b + 'x' + s.f.date, s.f.b, s.t1 - .1]]) {
        const key = p.map(v => v.toFixed(3)).join();
        if (when > t || seen.has(key) || !cam.sees(p)) continue;
        seen.add(key);
        const [x, y] = cam.project(p);
        ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.beginPath(); ctx.arc(x, y, 7, 0, 7); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fill();
      }
    }
  }

  // ------------------------------------------------------------- place names
  /** Pick each stop's side once, from the settled view, so names never jump. */
  placeLabels() {
    const m = this.ctx;
    m.font = `38px ${TEXT}`;
    for (const s of this.segs) {
      if (s.type !== 'leg') continue;
      const c = camera(s.settled, W, H), taken = [], dots = s.g.stops.map(q => c.project(q.p));
      const road = s.g.all.filter((_, i) => i % Math.ceil(s.g.all.length / 400) === 0).map(c.project);
      s.g.stops.forEach((q, i) => {
        const [x, y] = dots[i], w = m.measureText(q.name).width + 6;
        let best = null;
        for (const [side, bx, by] of [['right', x + 20, y - 24], ['left', x - 20 - w, y - 24], ['above', x - w / 2, y - 66], ['below', x - w / 2, y + 18]]) {
          const box = [bx, by, bx + w, by + 46], hit = b => box[0] < b[2] + 8 && box[2] > b[0] - 8 && box[1] < b[3] + 4 && box[3] > b[1] - 4;
          let cost = taken.filter(hit).length * 1000 + dots.filter(([a, b], j) => j !== i && hit([a - 9, b - 9, a + 9, b + 9])).length * 400;
          if (box[0] < 75 || box[2] > W - 75) cost += 2000;
          cost += road.filter(([a, b]) => a > box[0] && a < box[2] && b > box[1] && b < box[3]).length * 6;
          if (!best || cost < best.cost) best = { side, box, cost };
        }
        q.side = best.side; taken.push(best.box);
      });
    }
  }
  name(ctx, cam, p, text, side, a, pop = 1, size = 38) {
    if (a <= 0 || !cam.sees(p)) return;
    const [x, y] = cam.project(p);
    ctx.save(); ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.beginPath(); ctx.arc(x, y, 12 * pop, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 8 * pop, 0, 7); ctx.fill();
    ctx.font = `${size}px ${TEXT}`; ctx.textBaseline = 'middle';
    ctx.textAlign = side === 'left' ? 'right' : side === 'right' ? 'left' : 'center';
    let tx = x + (side === 'right' ? 22 : side === 'left' ? -22 : 0), ty = y + (side === 'above' ? -42 : side === 'below' ? 44 : 0);
    if (ctx.textAlign === 'center') { const w = ctx.measureText(text).width / 2 + 28; tx = clamp(tx, w, W - w); }
    ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(4,8,18,.72)'; ctx.lineWidth = 9; ctx.strokeText(text, tx, ty);
    ctx.fillStyle = '#fff'; ctx.fillText(text, tx, ty);
    ctx.restore();
  }
  names(ctx, t, cam) {
    const s = this.seg(t);
    if (s.type === 'flight') {
      const { f } = s, u = this.along(s, t);
      if (!f.sides) {
        const mid = this.view((s.t0 + s.t1) / 2), pick = (p, q, text) => { // outward, unless that runs off the frame
          ctx.font = `38px ${TEXT}`;
          const w = ctx.measureText(text).width + 40, x = mid.project(p)[0]; let k = mid.project(p)[0] <= mid.project(q)[0] ? 'left' : 'right';
          if (k === 'left' ? x - w < 40 : x + w > W - 40) k = 'below';
          return k === 'below' && mid.project(p)[1] > 1060 ? 'above' : k;   // clear of the title
        };
        f.sides = [pick(f.a, f.b, f.A.city), pick(f.b, f.a, f.B.city)];
      }
      this.name(ctx, cam, f.a, f.A.city, f.sides[0], smooth(ramp(t, s.t0, s.t0 + .12)) * (1 - smooth(ramp(t, s.t1 - .1, s.t1))));
      const k = ramp(u, .55, .8);
      this.name(ctx, cam, f.b, f.B.city, f.sides[1], smooth(k) * (1 - smooth(ramp(t, s.t1 - .06, s.t1))), mix(1.8, 1, out3(k)));
    } else if (s.type === 'leg') {
      const u = this.along(s, t), gone = 1 - smooth(ramp(t, s.t1 - .22, s.t1));
      for (const q of s.g.stops) {
        const born = s.t0 + .25;
        if (u < q.at - 1e-6 || t < born) continue;
        q.since ??= this.when(s, q.at);
        const age = ramp(t, Math.max(q.since, born), Math.max(q.since, born) + .22);
        this.name(ctx, cam, q.p, q.name, q.side, smooth(age) * gone, mix(1.9, 1, out3(age)));
      }
    }
  }
  /** The moment a leg reaches progress u. */
  when(s, u) {
    let a = s.t0, b = s.t1;
    for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (this.along(s, m) < u) a = m; else b = m; }
    return b;
  }

  // ------------------------------------------------------------- text on screen
  text(ctx, str, x, y, size, { font = TEXT, colour = '#fff', align = 'left', alpha = 1, track = 0, shadow = .55 } = {}) {
    if (alpha <= 0) return 0;
    ctx.save();
    ctx.globalAlpha *= alpha; ctx.font = `${size}px ${font}`; ctx.letterSpacing = `${track}px`;
    ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = `rgba(2,6,16,${shadow})`; ctx.shadowBlur = size * .28; ctx.shadowOffsetY = 2;
    ctx.fillStyle = colour; ctx.fillText(str, x, y);
    const w = ctx.measureText(str).width;
    ctx.restore();
    return w;
  }
  width(ctx, str, size, font = TEXT, track = 0) {
    ctx.save(); ctx.font = `${size}px ${font}`; ctx.letterSpacing = `${track}px`;
    const w = ctx.measureText(str).width; ctx.restore(); return w;
  }
  flag(ctx, code, x, y, h, alpha = 1) {
    const im = this.flags[code], w = h * 1.4;
    ctx.save(); ctx.globalAlpha *= alpha;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, h * .14); ctx.clip();
    if (im) ctx.drawImage(im, x, y, w, h);
    ctx.restore();
    ctx.save(); ctx.globalAlpha *= alpha * .35; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, h * .14); ctx.stroke(); ctx.restore();
    return w;
  }
  arrow(ctx, x, y, w, colour) {
    ctx.save(); ctx.shadowColor = 'rgba(2,6,16,.6)'; ctx.shadowBlur = 16; ctx.strokeStyle = colour; ctx.lineWidth = 7; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.moveTo(x + w - 16, y - 15); ctx.lineTo(x + w, y); ctx.lineTo(x + w - 16, y + 15); ctx.stroke(); ctx.restore();
  }

  /** The date showing at time t. */
  date(t) {
    const s = this.seg(t);
    if (s.type === 'flight') return s.f.t;
    if (s.type === 'leg') { const v = this.vehicle(s.g, this.along(s, t)); return v ? v.time : this.flights[s.g.after].t; }
    return s.type === 'intro' ? this.flights[0].t : this.flights.at(-1).t;
  }

  hud(ctx, t) {
    const s = this.seg(t), { ground } = this;
    const veil = (y0, y1, a) => { const g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, `rgba(3,7,18,${a})`); g.addColorStop(1, 'rgba(3,7,18,0)'); ctx.fillStyle = g; ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0)); };
    veil(0, 680, .88); 
    const g = ctx.createLinearGradient(0, 1120, 0, H);
    for (const [k, a] of [[0, 0], [.18, .42], [.42, .66], [1, .86]]) g.addColorStop(k, `rgba(3,7,18,${a})`);
    ctx.fillStyle = g; ctx.fillRect(0, 1120, W, H - 1120);
    if (s.type === 'intro') return this.title(ctx, t, s);
    const on = s.type === 'outro' ? 1 - smooth(ramp(t, s.t0, s.t0 + .35)) : smooth(ramp(t, this.segs[1].t0 - .05, this.segs[1].t0 + .3));
    ctx.save(); ctx.globalAlpha = on;
    if (on > 0) { this.calendar(ctx, t); this.counters(ctx, t); }
    ctx.restore();
    if (s.type === 'outro') return this.summary(ctx, t, s);
    const a = smooth(ramp(t, s.t0, s.t0 + .12)), slide = (1 - out3(ramp(t, s.t0, s.t0 + .22))) * 26;
    ctx.save(); ctx.globalAlpha = a; ctx.translate(slide, 0);
    if (s.type === 'flight') this.flightCard(ctx, s.f); else this.legCard(ctx, s, t);
    ctx.restore();
  }

  title(ctx, t, s) {
    const a = 1 - smooth(ramp(t, s.t1 - .55, s.t1 - .15)), n = this.data.flights.length;
    this.text(ctx, String(this.data.year), W / 2, 446, 290, { font: BIG, align: 'center', alpha: a, track: 6 });
    const line = this.ground ? 'EVERY FLIGHT AND THE ROADS BETWEEN' : 'EVERY FLIGHT I TOOK';
    this.text(ctx, line, W / 2, 512, 42, { align: 'center', alpha: a, track: 5, colour: GOLD });
    this.text(ctx, `${n} FLIGHTS  ·  ${this.ground ? `${this.roadTrips} ROAD TRIPS  ·  ` : ''}${this.countries.length} COUNTRIES`, W / 2, 1440, 40, { align: 'center', alpha: a, track: 3 });
  }

  calendar(ctx, t) {
    // Ease the marker between dates rather than letting it jump.
    let d = 0, n = 0;
    for (let i = -8; i <= 8; i++) { const w = Math.exp(-.5 * (i / 4) ** 2); d += w * this.date(clamp(t + i * .03, 0, this.length - .01)); n += w; }
    d /= n;
    const y0 = Date.UTC(this.data.year, 0, 1) / 1000, y1 = Date.UTC(this.data.year + 1, 0, 1) / 1000;
    const x0 = 90, x1 = W - 90, y = 292, x = mix(x0, x1, (d - y0) / (y1 - y0)), now = new Date(this.date(t) * 1000);
    MONTHS.forEach((m, i) => {
      const cx = mix(x0, x1, (i + .5) / 12), here = i === now.getUTCMonth();
      this.text(ctx, m[0], cx, y - 18, here ? 38 : 30, { align: 'center', colour: here ? GOLD : '#fff', alpha: here ? 1 : i < now.getUTCMonth() ? .8 : .42 });
    });
    ctx.lineCap = 'round'; ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    ctx.strokeStyle = GOLD; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x, y); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fill();
    this.text(ctx, `${now.getUTCDate()} ${MONTHS[now.getUTCMonth()]}`, x0 - 4, 410, 108, { font: BIG, track: 2 });
  }

  /** Flights and distances so far. */
  totals(t) {
    let km = 0, n = 0, road = 0, car = false;
    for (const s of this.segs) {
      if (s.t0 > t) break;
      const u = t >= s.t1 ? 1 : this.along(s, t);
      if (s.type === 'flight') { km += s.f.km * u; n++; }
      if (s.type === 'leg' && s.g.parts.some(p => p.mode === 'car')) {
        const p = s.g.parts.find(q => q.mode === 'car');
        road += this.legKm(s.g) * ramp(u, p.s0, 1); car = true;
      }
    }
    return { km, n, road, car };
  }
  counters(ctx, t) {
    const { km, n, road, car } = this.totals(t), x = W - 86;
    this.text(ctx, `FLIGHT ${n} OF ${this.flights.length}`, x, 354, 32, { align: 'right', track: 2, colour: GOLD });
    this.text(ctx, `${fmt(km)} KM`, x, 410, 58, { font: BIG, align: 'right', track: 1 });
    if (this.ground) this.text(ctx, `${fmt(road)} KM DRIVEN`, x, 456, 32, { align: 'right', track: 2, colour: CORAL, alpha: car ? 1 : .0 });
  }
  legKm(g) { return g.km ?? g.parts.filter(p => p.mode === 'car').reduce((s, p) => s + p.km, 0); }

  flightCard(ctx, f) {
    const x = 90, max = 850;
    let y = 1352;
    this.text(ctx, `${f.a_code}  TO  ${f.b_code}   ·   ${fmt(f.km)} KM`, x, y + 74, 36, { track: 2, colour: GOLD });
    let size = 92; const total = z => this.width(ctx, f.A.city.toUpperCase(), z, BIG) + this.width(ctx, f.B.city.toUpperCase(), z, BIG) + 130;
    while (total(size) > max) size -= 2;
    const w = this.text(ctx, f.A.city.toUpperCase(), x, y, size, { font: BIG });
    this.arrow(ctx, x + w + 30, y - size * .36, 62, GOLD);
    this.text(ctx, f.B.city.toUpperCase(), x + w + 122, y, size, { font: BIG });
    let fx = x; for (const c of f.A.flag === f.B.flag ? [f.A.flag] : [f.A.flag, f.B.flag]) fx += this.flag(ctx, c, fx, y - size - 56, 44) + 14;
  }

  legCard(ctx, s, t) {
    const { g } = s, x = 90, y = 1352, u = this.along(s, t), v = this.vehicle(g, u), mode = v ? MODE[v.part.mode] : null;
    let size = 92; while (this.width(ctx, g.title.toUpperCase(), size, BIG) > 850) size -= 2;
    this.text(ctx, g.title.toUpperCase(), x, y, size, { font: BIG });
    const driving = v?.part.mode === 'car', first = g.parts.find(p => p.mode === 'car');
    const sub = !v ? g.layover.toUpperCase()
      : driving ? [g.vehicle && g.vehicle !== 'Road trip' ? g.vehicle.toUpperCase() : 'ROAD TRIP', `${fmt(this.legKm(g) * ramp(u, first.s0, 1))} KM`].join('   ·   ')
        : mode.label;
    this.text(ctx, sub, x, y + 74, 36, { track: 2, colour: mode ? mode.colour === ROAD ? CORAL : mode.colour : GOLD });
    let fx = x; for (const c of g.flags) fx += this.flag(ctx, c, fx, y - size - 56, 44) + 14;
  }

  summary(ctx, t, s) {
    const at = (d, n = .4) => out3(ramp(t, s.t0 + d, s.t0 + d + n)), d = this.data;
    this.text(ctx, String(d.year), W / 2, 330, 210, { font: BIG, align: 'center', alpha: at(.4), track: 4 });
    const stats = this.ground
      ? [[this.flights.length, 'FLIGHTS'], [this.flown, 'KM FLOWN'], [this.driven, 'KM DRIVEN']]
      : [[this.flights.length, 'FLIGHTS'], [this.flown, 'KM FLOWN'], [this.airports, 'AIRPORTS']];
    stats.forEach(([n, label], i) => {
      const x = [200, 540, 880][i], k = at(.7 + i * .15, .9);
      this.text(ctx, fmt(n * k), x, 1352, 104, { font: BIG, align: 'center', alpha: ramp(k, 0, .3), colour: i === 2 && this.ground ? CORAL : i ? '#fff' : GOLD });
      this.text(ctx, label, x, 1398, 30, { align: 'center', alpha: ramp(k, 0, .3), track: 3 });
    });
    const laps = (this.flown / 40075).toFixed(1);
    const line = this.ground ? `${this.countries.length} COUNTRIES  ·  ${this.roadTrips} ROAD TRIPS  ·  ${laps}× AROUND THE EARTH` : `${this.countries.length} COUNTRIES  ·  ${laps}× AROUND THE EARTH`;
    let size = 34; while (this.width(ctx, line, size, TEXT, 3) > 900) size--;
    this.text(ctx, line, W / 2, 392, size, { align: 'center', alpha: at(.6), track: 3, colour: GOLD });
    const h = 36, gap = 12, per = this.countries.length, w = per * h * 1.4 + (per - 1) * gap;
    this.countries.forEach((c, i) => this.flag(ctx, c, (W - w) / 2 + i * (h * 1.4 + gap), 1436, h, at(1.3 + i * .05, .25)));
    this.text(ctx, 'Imagery: Esri, Maxar, Earthstar Geographics', W / 2, 1866, 20, { font: BOOK, align: 'center', alpha: at(1.5) * .55, shadow: 0 });
  }

  // ------------------------------------------------------------- a frame
  async frame(t, blur = 4) {
    const { ctx, lctx } = this, cams = [];
    // The faster the picture moves, the more moments it takes to blur cleanly.
    if (blur > 1) {
      const [a, b] = [t, t + .5 / FPS].map(u => this.view(Math.min(u, this.length - 1e-4)));
      const at = norm(add(a.eye, a.fwd, a.dist)), e = add(at, a.right, .18 * a.dist), n = add(at, a.up, .3 * a.dist);
      const move = Math.max(...[at, norm(e), norm(n)].map(p => { const x = a.project(p), y = b.project(p); return Math.hypot(x[0] - y[0], x[1] - y[1]); }));
      blur = Math.round(clamp(move / 3, 3, 20));
    }
    for (let i = 0; i < blur; i++) cams.push([clamp(t + (blur > 1 ? (i / blur - .5) * .5 / FPS : 0), 0, this.length - 1e-4)]);
    for (const c of cams) c.push(this.view(c[0]));
    await this.globe.load(cams.map(c => c[1]));
    cams.forEach(([u, cam], i) => {          // average a few moments across the open shutter
      this.globe.draw(cam);
      lctx.globalAlpha = 1; lctx.drawImage(this.globe.canvas, 0, 0);
      this.drawMap(lctx, u, cam);
      ctx.globalAlpha = 1 / (i + 1); ctx.drawImage(this.layer, 0, 0); ctx.globalAlpha = 1;
    });
    const s = this.seg(t), cam = this.view(t);
    if (s.type === 'flight') this.drawPlane(ctx, cam, s, t);
    if (s.type === 'leg') this.drawVehicle(ctx, cam, s, t);
    this.names(ctx, t, cam);
    this.hud(ctx, t);
    return this.canvas;
  }
}

export async function load(opts, Kind = Film) {
  const data = await (await fetch('/data.json')).json();
  for (const [name, file] of [[BIG, 'BebasKai'], [TEXT, 'FuturaPT-Bold'], [BOOK, 'FuturaPT-Book']])
    document.fonts.add(await new FontFace(name, `url(/fonts/${file}.ttf)`).load());
  const flags = {}, codes = new Set([...Object.values(data.airports).map(a => a.flag), ...data.countries, ...data.ground.flatMap(g => g.flags)]);
  await Promise.all([...codes].map(async c => {
    const r = await fetch(`/flags/${c}.png`);
    if (r.ok) { flags[c] = await createImageBitmap(await r.blob()); return; }
    // no picture for this one: use the system's own
    const o = new OffscreenCanvas(112, 80), x = o.getContext('2d');
    x.font = '132px "Apple Color Emoji"'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(String.fromCodePoint(...[...c].map(k => 0x1f1e6 + k.charCodeAt(0) - 97)), 56, 45);
    flags[c] = o;
  }));
  for (const f of data.flights) { f.a_code = f.a; f.b_code = f.b; }
  const film = new Kind(data, opts);
  film.flags = flags;
  return film;
}
