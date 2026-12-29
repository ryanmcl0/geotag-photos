// The little vehicles. Each is a handful of flat-shaded shapes, about one unit
// long: x forward, y left, z up. Drawn on their own small canvas, twice the size
// needed, and pasted onto the frame.
import { add, cross, dot, norm, program, scale, setView, VIEW } from './globe.js';

const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

class Shape {
  constructor() { this.v = []; }
  tri(a, b, c, col) {
    const n = norm(cross(add(b, a, -1), add(c, a, -1)));
    for (const p of [a, b, c]) this.v.push(...p, ...n, ...col);
  }
  poly(p, col) { for (let i = 1; i < p.length - 1; i++) this.tri(p[0], p[i], p[i + 1], col); return this; }
  /** Join a ring of points to the next one. */
  loft(rings, col, caps = true) {
    for (let k = 0; k < rings.length - 1; k++) {
      const a = rings[k], b = rings[k + 1], n = a.length;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; this.tri(a[i], a[j], b[j], col); this.tri(a[i], b[j], b[i], col); }
    }
    if (caps) { this.poly([...rings[0]].reverse(), col); this.poly(rings.at(-1), col); }
    return this;
  }
  /** Side outline [x, z], given a half width at each point, extruded across y. */
  slab(outline, half, col) {
    const w = i => Array.isArray(half) ? half[i] : half;
    const L = outline.map(([x, z], i) => [x, w(i), z]), R = outline.map(([x, z], i) => [x, -w(i), z]);
    return this.loft([L, R], col);
  }
  box(x0, x1, y0, y1, z0, z1, col) {
    return this.loft([[[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]], [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]], col);
  }
  wheel(x, y, r, w, col) {
    const ring = k => Array.from({ length: 14 }, (_, i) => [x + r * Math.cos(i * Math.PI / 7), k, r + r * Math.sin(i * Math.PI / 7)]);
    return this.loft([ring(y + w), ring(y - w)], col);
  }
}

const WHITE = rgb('#f6f7fa'), GLASS = rgb('#1b2433'), TYRE = rgb('#15171c');

function plane(accent) {
  const s = new Shape(), acc = rgb(accent), N = 16;
  const tube = (x, r, z = 0) => Array.from({ length: N }, (_, i) => [x, r * Math.cos(i * 2 * Math.PI / N), z + r * Math.sin(i * 2 * Math.PI / N)]);
  s.loft([tube(-.5, .008, .035), tube(-.4, .026, .022), tube(-.26, .047, .006), tube(-.1, .054), tube(.3, .054), tube(.4, .046, -.004), tube(.46, .030, -.010), tube(.495, .009, -.014)], WHITE);
  s.loft([tube(.405, .0465, .001).slice(2, 7), tube(.445, .037, -.002).slice(2, 7)], GLASS, false);
  for (const m of [1, -1]) {
    const flat = (p, h, col) => {
      const q = p.map(([x, y, z]) => [x, y * m, z]), t = q.map(([x, y, z]) => [x, y, z + h]);
      s.loft(m > 0 ? [q, t] : [t, q], col);
    };
    flat([[.15, .03, -.02], [-.10, .49, .035], [-.165, .49, .035], [-.10, .03, -.02]], .014, WHITE);
    flat([[-.105, .47, .037], [-.13, .50, .10], [-.165, .50, .10], [-.165, .47, .037]], .008, acc);
    flat([[-.36, .01, .03], [-.455, .18, .045], [-.495, .18, .045], [-.465, .01, .03]], .010, WHITE);
    const eng = (x, r) => Array.from({ length: 12 }, (_, i) => [x, m * .17 + r * Math.cos(i * Math.PI / 6), -.045 + r * Math.sin(i * Math.PI / 6)]);
    s.loft([eng(-.02, .020), eng(.05, .031), eng(.115, .030)], acc);
  }
  s.slab([[-.32, .045], [-.455, .215], [-.505, .215], [-.47, .035]], .008, acc);
  return s;
}

function car(accent) {
  const s = new Shape(), c = rgb(accent), w = .235;
  s.slab([[-.5, .10], [.49, .10], [.5, .20], [.46, .27], [.20, .305], [-.49, .315], [-.5, .28]], w, c);
  s.slab([[-.47, .31], [.20, .30], [.03, .46], [-.40, .47]], [w * .96, w * .96, w * .80, w * .80], GLASS);
  s.slab([[-.42, .462], [.045, .452], [.025, .485], [-.39, .495]], w * .82, WHITE);
  for (const m of [1, -1]) {
    for (const x of [-.31, .31]) s.wheel(x, m * (w - .02), .105, .035, TYRE);
    s.box(.478, .506, m > 0 ? .12 : -.20, m > 0 ? .20 : -.12, .20, .25, rgb('#fff3c4'));
    s.box(-.508, -.49, m > 0 ? .13 : -.21, m > 0 ? .21 : -.13, .22, .28, rgb('#ff2b2b'));
  }
  return s;
}

function bus(accent) {
  const s = new Shape(), c = rgb(accent), w = .135;
  s.slab([[-.5, .06], [.49, .06], [.5, .16], [.47, .36], [-.5, .36]], w, c);
  s.box(-.485, .43, -w - .003, w + .003, .20, .305, GLASS);
  s.slab([[.485, .17], [.506, .17], [.482, .325], [.46, .325]], w * .9, GLASS);
  s.box(-.48, .44, -w * .92, w * .92, .36, .375, WHITE);
  for (const m of [1, -1]) for (const x of [-.32, .32]) s.wheel(x, m * (w - .012), .062, .02, TYRE);
  return s;
}

function train(accent) {
  const s = new Shape(), c = rgb(accent), w = .068;
  const body = [[.02, .03], [.40, .03], [.50, .055], [.47, .09], [.34, .165], [.02, .165]];
  s.slab(body, [w, w, w * .45, w * .5, w * .9, w], WHITE);
  s.slab([[.36, .152], [.43, .112], [.415, .105], [.33, .15]], w * .8, GLASS);
  s.box(-.5, -.01, -w, w, .03, .165, WHITE);
  for (const [a, b] of [[-.49, -.02], [.03, .33]]) { s.box(a, b, -w - .002, w + .002, .10, .135, GLASS); s.box(a, b + .02, -w - .003, w + .003, .05, .072, c); }
  return s;
}

function ferry(accent) {
  const s = new Shape(), c = rgb(accent);
  const deck = (k, z) => [[-.5, .15 * k, z], [-.5, -.15 * k, z], [.18, -.15 * k, z], [.38, -.09 * k, z], [.5 * (k + .06), 0, z], [.38, .09 * k, z], [.18, .15 * k, z]].reverse();
  s.loft([deck(.82, 0).reverse(), deck(1, .11).reverse()], c);
  s.box(-.44, .22, -.12, .12, .11, .19, WHITE); s.box(-.435, .225, -.123, .123, .135, .165, GLASS);
  s.box(-.34, .12, -.10, .10, .19, .25, WHITE); s.box(-.335, .125, -.103, .103, .205, .232, GLASS);
  s.box(-.22, -.12, -.035, .035, .25, .33, c);
  return s;
}

export class Models {
  /** size: the on-screen square, in pixels, the vehicle is drawn in. */
  constructor(colours, size = 420) {
    this.size = size;
    this.canvas = new OffscreenCanvas(size * 2, size * 2);
    const gl = this.gl = this.canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true, premultipliedAlpha: true });
    this.prog = program(gl, VIEW + `
      layout(location=0) in vec3 aPos; layout(location=1) in vec3 aN; layout(location=2) in vec3 aCol;
      uniform vec3 uX, uY, uZ, uOff; uniform float uScale; out vec3 n, c;
      void main() { n = uX * aN.x + uY * aN.y + uZ * aN.z; c = aCol;
        gl_Position = view(uOff + (uX * aPos.x + uY * aPos.y + uZ * aPos.z) * uScale); }`, `
      in vec3 n, c; out vec4 o; uniform vec3 uLight, uZ;
      void main() { vec3 N = normalize(n); float k = max(0., dot(N, uLight)), sky = .5 + .5 * dot(N, uZ);
        o = vec4(c * (.34 + .30 * sky + .62 * k), 1.); }`);
    const make = { plane, car, bus, train, ferry };
    this.kinds = {};
    for (const k in make) {
      const v = make[k](colours[k]).v, vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
      for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, i * 12); }
      this.kinds[k] = { vao, count: v.length / 9 };
    }
    gl.enable(gl.DEPTH_TEST);
  }

  /** Paint a vehicle at p, pointing along dir, `px` pixels long. */
  draw(ctx, cam, kind, p, dir, px) {
    const [sx, sy, z] = cam.project(p), gl = this.gl, S = this.size, m = this.kinds[kind];
    if (z <= 0 || sx < -S || sx > cam.W + S || sy < -S || sy > cam.H + S) return;
    let up = norm(p); const X = norm(dir);
    up = norm(add(up, X, -dot(up, X)));
    const Y = cross(up, X);
    const size = px * z / cam.f, c = { ...cam, W: S, H: S, cx: S / 2 + cam.cx - sx, cy: S / 2 + cam.cy - sy };
    gl.viewport(0, 0, S * 2, S * 2);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.prog.p);
    const u = this.prog.u;
    setView(gl, u, c, z * .5);
    gl.uniform3fv(u.uX, X); gl.uniform3fv(u.uY, Y); gl.uniform3fv(u.uZ, up);
    gl.uniform3fv(u.uOff, add(p, cam.eye, -1)); gl.uniform1f(u.uScale, size);
    gl.uniform3fv(u.uLight, norm(add(add(scale(cam.fwd, -.55), cam.right, -.5), up, .75)));
    gl.bindVertexArray(m.vao);
    gl.drawArrays(gl.TRIANGLES, 0, m.count);
    ctx.drawImage(this.canvas, sx - S / 2, sy - S / 2, S, S);
  }
}
