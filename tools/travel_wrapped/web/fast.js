// The quick cut: half a second a hop, nothing on screen but the map, the thing
// moving across it, the name of where it lands and the distance it just covered.
// Same globe, routes and drawing as the full film; only the timing, camera feel
// and text differ.
import { BIG, BOOK, clamp, CORAL, Film, fmt, GOLD, H, mix, out3, ramp, smooth, TEXT, W } from './film.js';
import { add, camera, norm, scale } from './globe.js';

const HOP = .5, SIZE = 56, FLAG = 42;

export class FastFilm extends Film {
  get feel() {
    return { smoothing: .12, grow: .06, flight: [170, 910, 470, 1240], leg: [190, 890, 560, 1120], closest: .1, drive: [.06, .2] };
  }

  /** Show the distance of each hop as it ends? */
  get gains() { return true; }
  legSecs(g) { return g.fast?.secs ?? 2 * HOP; }
  timeline() {
    const legs = this.legs.filter(g => g.parts.length);   // a layover is just two flights in a row
    let t = 0;
    this.segs = [];
    const push = (type, secs, more) => { this.segs.push({ type, t0: t, t1: t + secs, ...more }); t += secs; };
    push('intro', 2 * HOP);
    this.flights.forEach((f, i) => {
      for (const g of legs.filter(g => i && g.after === i)) push('leg', this.legSecs(g), { g });
      push('flight', f.w > .9 ? 2 * HOP : HOP, { f, i });
    });
    push('outro', 5 * HOP);
    this.length = t;
    this.frames = Math.round(t * 30);
  }
  along(s, t) {
    const n = s.t1 - s.t0, x = s.type === 'flight' ? ramp(t, s.t0, s.t1 - .05) : ramp(t, s.t0 + .12, s.t1 - .1);
    return mix(x, smooth(x), s.type === 'flight' ? .7 : clamp(.6 / n, 0, 1));
  }

  // ------------------------------------------------------------- names
  /** Work out when each name shows: from just before arriving until well on the way out. */
  placeLabels() {
    this.tags = []; this.drives = [];
    let open = [];
    const show = (p, text, flag, t0) => { const e = { p, text, flag, t0, t1: this.length, side: 'above' }; this.tags.push(e); open.push(e); return e; };
    for (const s of this.segs) {
      const n = s.t1 - s.t0;
      if (s.type === 'flight') {
        const { f } = s;
        let here = open.find(e => e.text === f.A.city);
        here ??= show(f.a, f.A.city, f.A.flag, s.t0 - .06);
        for (const e of open) e.t1 = e === here ? s.t0 + n * .5 : s.t0 - .14;   // gone before the next name arrives
        if (here.p !== f.a) { here.to = f.a; here.swap = s.t0; }   // same city, another airport
        open = [];
        Object.assign(show(f.b, f.B.city, f.B.flag, s.t1 - n * .5), { land: s.t1 - .05, km: f.km });
      } else if (s.type === 'leg') {
        const { g } = s, keep = g.fast?.stops ?? [];
        for (const q of g.stops) if (keep.includes(q.name) && !open.some(e => e.text === q.name)) show(q.p, q.name, q.flag ?? g.flags[0], this.when(s, q.at));
        this.sides(s, open);
        if (g.parts.some(p => p.mode === 'car')) this.drives.push({ p: g.parts.at(-1).pts.at(-1), km: this.legKm(g), t0: s.t1 - .48, t1: s.t1 + .16 });
      } else for (const e of open) e.t1 = s.t0 + .4;
    }
  }
  /** Names that share the screen on a ground leg keep off each other and off the route. */
  sides(s, tags) {
    const c = camera(s.settled, W, H), road = s.g.all.filter((_, i) => i % Math.ceil(s.g.all.length / 400) === 0).map(c.project), taken = [];
    for (const e of tags) {
      const [x, y] = c.project(e.p), w = this.tagWidth(e);
      let best = null;
      for (const [side, bx, by] of [['above', x - w / 2, y - 84], ['below', x - w / 2, y + 28], ['right', x + 26, y - 28], ['left', x - 26 - w, y - 28]]) {
        const hit = b => bx < b[2] + 10 && bx + w > b[0] - 10 && by < b[3] + 8 && by + 56 > b[1] - 8;
        const cost = taken.filter(hit).length * 1000 + (bx < 50 || bx + w > W - 50 ? 2000 : 0) + road.filter(([a, b]) => hit([a, b, a, b])).length * 5;
        if (!best || cost < best.cost) best = { side, cost, box: [bx, by, bx + w, by + 56] };
      }
      e.side = best.side; taken.push(best.box);
    }
  }
  tagWidth(e) { return this.width(this.ctx, e.text, SIZE, TEXT) + FLAG * 1.4 + 16; }

  names(ctx, t, cam) {
    const shown = [];
    for (const e of this.tags) {
      const a = smooth(ramp(t, e.t0, e.t0 + .08)) * (1 - smooth(ramp(t, e.t1 - .08, e.t1 + .04)));
      if (a <= 0) continue;
      const k = e.to ? smooth(ramp(t, e.swap - .1, e.swap + .1)) : 0, p = k ? norm(add(scale(e.p, 1 - k), e.to, k)) : e.p;
      if (!cam.sees(p)) continue;
      const [x, y] = cam.project(p), w = this.tagWidth(e), pop = mix(.8, 1, out3(ramp(t, e.t0, e.t0 + .14)));
      if (x < -60 || x > W + 60 || y < -60 || y > H + 60) continue;
      ctx.save(); ctx.globalAlpha = a;
      const ring = e.land ? ramp(t, e.land, e.land + .35) : 0;
      if (ring > 0 && ring < 1) { ctx.strokeStyle = `rgba(255,255,255,${1 - ring})`; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(x, y, mix(10, 58, out3(ring)), 0, 7); ctx.stroke(); }
      ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.beginPath(); ctx.arc(x, y, 14, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fill();
      let bx = e.side === 'right' ? x + 28 : e.side === 'left' ? x - 28 - w : x - w / 2;
      const by = y + (e.side === 'above' ? -56 : e.side === 'below' ? 56 : 0);
      bx = clamp(bx, 40, W - 40 - w);
      const under = e.side === 'above' ? [x, y + 66] : [bx + w / 2, by + 62];   // clear of the name and the dot
      shown.push({ x, y, under });
      if (e.km) this.gain(ctx, under, e.km, GOLD, smooth(ramp(t, e.t0 + .04, e.t0 + .14)) * (1 - smooth(ramp(t, Math.min(e.t1 - .08, e.land + .42), Math.min(e.t1 + .04, e.land + .54)))));
      ctx.translate(bx + w / 2, by); ctx.scale(pop, pop); ctx.translate(-w / 2, 0);
      this.flag(ctx, e.flag, 0, -FLAG / 2, FLAG);
      ctx.font = `${SIZE}px ${TEXT}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(4,8,18,.75)'; ctx.lineWidth = 11; ctx.strokeText(e.text, FLAG * 1.4 + 16, 2);
      ctx.fillStyle = '#fff'; ctx.fillText(e.text, FLAG * 1.4 + 16, 2);
      ctx.restore();
    }
    for (const d of this.drives) {
      const a = smooth(ramp(t, d.t0, d.t0 + .1)) * (1 - smooth(ramp(t, d.t1 - .12, d.t1)));
      if (a <= 0 || !cam.sees(d.p)) continue;
      const [x, y] = cam.project(d.p), near = shown.find(q => Math.hypot(q.x - x, q.y - y) < 60);
      this.gain(ctx, near?.under ?? [x, y + 66], d.km, CORAL, a);
    }
  }

  /** "+1,234 KM", centred on a point. */
  gain(ctx, [x, y], km, colour, alpha) {
    if (!this.gains || alpha <= 0) return;
    const str = `+${fmt(km)} KM`, w = this.width(ctx, str, 46, TEXT, 1) / 2 + 40;
    ctx.save(); ctx.globalAlpha = alpha; ctx.font = `46px ${TEXT}`; ctx.letterSpacing = '1px';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    x = clamp(x, w, W - w);
    ctx.strokeStyle = 'rgba(4,8,18,.75)'; ctx.lineWidth = 10; ctx.strokeText(str, x, y);
    ctx.fillStyle = colour; ctx.fillText(str, x, y); ctx.restore();
  }

  // ------------------------------------------------------------- the only other text
  hud(ctx, t) {
    const s = this.seg(t);
    if (s.type === 'intro') this.text(ctx, String(this.data.year), W / 2, 470, 330, { font: BIG, align: 'center', track: 6, alpha: 1 - smooth(ramp(t, s.t1 - .35, s.t1 - .05)) });
    if (s.type !== 'outro') return;
    const at = d => out3(ramp(t, s.t0 + d, s.t0 + d + .35));
    const three = this.gains, tally = [[this.flights.length, 'FLIGHTS', three ? 190 : 320, .5, GOLD], [this.countries.length, 'COUNTRIES', three ? 890 : 760, .65, '#fff']];
    if (three) tally.push([this.flown, 'KM FLOWN', W / 2, .58, '#fff']);
    for (const [n, label, x, d, colour] of tally) {
      this.text(ctx, fmt(n), x, 1452, three ? 140 : 170, { font: BIG, align: 'center', alpha: at(d), colour });
      this.text(ctx, label, x, 1506, 38, { align: 'center', alpha: at(d), track: 4 });
    }
    this.text(ctx, 'Imagery: Esri, Maxar, Earthstar Geographics', W / 2, 1866, 20, { font: BOOK, align: 'center', alpha: at(.8) * .55, shadow: 0 });
  }
}
