// The middle cut: the quick one's pace and clean map, plus running distances at
// the top and, while driving, the car and how far it has gone. Ground legs get
// half a second more so there is time to read them.
import { FastFilm } from './fast.js';
import { BIG, CORAL, fmt, GOLD, out3, ramp, smooth, TEXT, W } from './film.js';

export class MediumFilm extends FastFilm {
  get gains() { return false; }              // the running totals say it already
  legSecs(g) { return super.legSecs(g) + .5; }

  hud(ctx, t) {
    const s = this.seg(t), on = smooth(ramp(t, this.segs[1].t0, this.segs[1].t0 + .25));
    if (on > 0) this.distances(ctx, t, on);
    if (s.type === 'leg') this.drive(ctx, s, t);
    super.hud(ctx, t);
  }

  shadeBand(ctx, y0, y1, a) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, `rgba(3,7,18,${a})`); g.addColorStop(1, 'rgba(3,7,18,0)');
    ctx.fillStyle = g; ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
  }

  distances(ctx, t, alpha) {
    const { km, road } = this.totals(t);
    this.shadeBand(ctx, 0, 600, .78 * alpha);
    const show = this.ground ? [[km, 'KM FLOWN', 320, GOLD], [road, 'KM DRIVEN', 760, CORAL]] : [[km, 'KM FLOWN', W / 2, GOLD]];
    for (const [n, label, x, colour] of show) {
      this.text(ctx, fmt(n), x, 326, 104, { font: BIG, align: 'center', alpha, track: 1 });
      this.text(ctx, label, x, 376, 38, { align: 'center', alpha, track: 3, colour, shadow: .9 });
    }
  }

  drive(ctx, s, t) {
    const { g } = s, car = g.parts.find(p => p.mode === 'car');
    if (!car) return;
    const u = this.along(s, t), from = car.s0 > 0 ? this.when(s, car.s0) : s.t0 + .05;
    const k = ramp(t, from, from + .2), alpha = smooth(k) * (1 - smooth(ramp(t, s.t1 - .12, s.t1)));
    if (alpha <= 0) return;
    ctx.save(); ctx.globalAlpha = alpha; this.shadeBand(ctx, 1920, 1160, .8); ctx.restore();
    const y = 1424 + (1 - out3(k)) * 24, km = `${fmt(this.legKm(g) * ramp(u, car.s0, 1))} KM`;
    const model = g.vehicle && g.vehicle !== 'Road trip' ? g.vehicle.toUpperCase() : null;
    if (model) this.text(ctx, model, W / 2, y, 104, { font: BIG, align: 'center', alpha, track: 1 });
    this.text(ctx, km, W / 2, model ? y + 70 : y, 56, { font: TEXT, align: 'center', alpha, track: 3, colour: CORAL, shadow: .9 });
  }
}
