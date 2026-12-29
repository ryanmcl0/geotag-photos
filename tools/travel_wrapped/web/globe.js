// A satellite globe drawn tile by tile in WebGL2. Everything is worked out in
// doubles relative to the camera, so it stays steady from full-Earth views down
// to a single valley. The Earth's radius is 1 throughout; z points north.

export const D = Math.PI / 180, KM = 1 / 6371;
export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const norm = a => scale(a, 1 / Math.hypot(...a));
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const vec = (lat, lon, r = 1) => {
  const c = Math.cos(lat * D) * r;
  return [c * Math.cos(lon * D), c * Math.sin(lon * D), Math.sin(lat * D) * r];
};
export const slerp = (a, b, s) => {
  const w = Math.acos(clamp(dot(a, b), -1, 1));
  if (w < 1e-7) return a;
  return add(scale(a, Math.sin((1 - s) * w) / Math.sin(w)), b, Math.sin(s * w) / Math.sin(w));
};

// ---------------------------------------------------------------- camera
const FOV = 40 * D, ZMIN = 2, ZMAX = 12;
/** target: unit vector looked at; dist: from it, in Earth radii; pitch 0 = straight down. */
export function camera({ target, dist, pitch = 0, heading = 0 }, W, H, cy = .47) {
  const up = norm(target), east = norm(cross([0, 0, 1], up)), north = cross(up, east);
  const ahead = add(scale(north, Math.cos(heading * D)), east, Math.sin(heading * D));
  const back = add(scale(up, Math.cos(pitch * D)), ahead, -Math.sin(pitch * D));
  const eye = add(up, back, dist), fwd = scale(back, -1);
  const right = norm(cross(fwd, add(scale(ahead, Math.cos(pitch * D)), up, Math.sin(pitch * D))));
  const cam = { eye, fwd, right, up: cross(right, fwd), W, H, f: H / 2 / Math.tan(FOV / 2), cx: W / 2, cy: H * cy, dist };
  cam.project = p => {
    const d = add(p, eye, -1), z = dot(d, fwd);
    return [cam.cx + cam.f * dot(d, right) / z, cam.cy - cam.f * dot(d, cam.up) / z, z];
  };
  // Is the point on our side of the Earth?
  const ee = dot(eye, eye) - 1;
  cam.sees = p => {
    const d = add(p, eye, -1), a = dot(d, d), b = dot(eye, d), q = b * b - a * ee;
    return q < 0 || b > 0 || (-b - Math.sqrt(q)) / a > .9985;
  };
  return cam;
}

// ---------------------------------------------------------------- GL helpers
export function program(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, '#version 300 es\nprecision highp float;\n' + src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const k = gl.getActiveUniform(p, i).name; u[k] = gl.getUniformLocation(p, k); }
  return { p, u };
}
export const VIEW = `
uniform vec3 uRight, uUp, uFwd; uniform vec4 uProj; uniform vec2 uShift;
vec4 view(vec3 d) { float z = dot(d, uFwd);
  return vec4(uShift.x * z + uProj.x * dot(d, uRight), uShift.y * z + uProj.y * dot(d, uUp), uProj.z * z + uProj.w, z); }`;
export function setView(gl, u, c, near = 0) {
  gl.uniform3fv(u.uRight, c.right); gl.uniform3fv(u.uUp, c.up); gl.uniform3fv(u.uFwd, c.fwd);
  gl.uniform4f(u.uProj, 2 * c.f / c.W, 2 * c.f / c.H, near ? 1 : 0, near ? -2 * near : 0);
  gl.uniform2f(u.uShift, 2 * c.cx / c.W - 1, 1 - 2 * c.cy / c.H);
}

// ---------------------------------------------------------------- the globe
const LO = 230, HI = 410;   // a tile splits once it is LO..HI pixels wide
const latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / D;

export class Globe {
  constructor(W, H) {
    this.canvas = new OffscreenCanvas(W, H);
    const gl = this.gl = this.canvas.getContext('webgl2', { alpha: false, antialias: true, preserveDrawingBuffer: true });
    this.tiles = new Map(); this.tick = 0;
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.sky = program(gl, `
      out vec2 q; void main() { q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4. - 1.; gl_Position = vec4(q, 0, 1); }`, `
      in vec2 q; out vec4 o; uniform vec3 uRight, uUp, uFwd, uEye; uniform vec2 uTan, uShift;
      float hash(vec3 p) { p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main() {
        vec3 r = normalize(uFwd + uRight * (q.x - uShift.x) * uTan.x + uUp * (q.y - uShift.y) * uTan.y);
        float t = -dot(uEye, r), d = sqrt(max(0., dot(uEye, uEye) - t * t)), h = max(0., d - 1.);
        vec3 c = mix(vec3(.010, .016, .034), vec3(.022, .036, .075), .5 + .5 * q.y);
        vec3 g = floor(r * 190.); float s = hash(g);
        float star = step(.9965, s) * smoothstep(.5, .08, length(fract(r * 190.) - .5)) * (.25 + .75 * fract(s * 91.));
        c += star * vec3(.8, .88, 1.) * smoothstep(.02, .2, h);
        float lit = .65 + .35 * dot(normalize(uEye + r * t), normalize(uRight * -.6 + uUp * .8));
        c += lit * (vec3(.20, .46, 1.) * .62 * exp(-h * 15.) + vec3(.10, .25, .7) * .30 * exp(-h * 4.));
        o = vec4(c, 1.); }`);
    this.prog = program(gl, VIEW + `
      layout(location=0) in vec3 aPos; layout(location=1) in vec2 aUv; uniform vec3 uOff, uCentre;
      out vec2 uv; out vec3 n, d;
      void main() { uv = aUv; n = aPos + uCentre; d = aPos + uOff; gl_Position = view(d); }`, `
      in vec2 uv; in vec3 n, d; out vec4 o; uniform sampler2D uTex; uniform float uPx, uFar; uniform vec3 uLight;
      void main() {
        vec3 c = texture(uTex, uv).rgb; float l = dot(c, vec3(.3, .59, .11));
        c = mix(vec3(l), c, 1.12); c = pow(c, vec3(1.10)) * 1.10;
        c *= mix(1., .78, smoothstep(.55, 1., l));   // keep deserts from glaring
        vec3 N = normalize(n), V = normalize(-d); float nv = max(0., dot(N, V));
        float day = smoothstep(-.35, .9, dot(N, uLight));
        c *= mix(1., .34 + .82 * day, uFar);
        c = mix(c, vec3(.20, .42, .85), uFar * .75 * pow(1. - nv, 3.2) * (.35 + .65 * day));
        // Fade each detail level in by how big it is at this very pixel, so levels meet without a seam.
        float px = uPx * length(n.xy) / length(d);
        o = vec4(c, uPx > 0. ? clamp((px - ${LO.toFixed(1)}) / ${(HI - LO).toFixed(1)}, 0., 1.) : 1.); }`);
    this.grids = {};
    gl.enable(gl.CULL_FACE);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Index buffer for an n by n grid. */
  grid(n) {
    if (this.grids[n]) return this.grids[n];
    const gl = this.gl, ix = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + n + 1;
      ix.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const buf = gl.createBuffer();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix), gl.STATIC_DRAW);
    return this.grids[n] = { buf, count: ix.length };
  }

  tile(z, x, y) {
    const key = `${z}/${y}/${x}`;
    let t = this.tiles.get(key);
    if (!t) {
      const S = 2 ** z, lat = latOf((y + .5) / S), centre = vec(lat, (x + .5) / S * 360 - 180);
      const near = z <= 4 ? 16 : 4, pts = [];
      for (let j = 0; j <= near; j++) for (let i = 0; i <= near; i++)
        pts.push(vec(latOf((y + j / near) / S), (x + i / near) / S * 360 - 180));
      t = { key, z, x, y, centre, pts };
      this.tiles.set(key, t);
    }
    return t;
  }

  /** Widest and narrowest this tile gets on screen, in pixels; null when it can't be seen. */
  pixels(t, c) {
    const k = c.f * 2 * Math.PI / 2 ** t.z;
    let hi = 0, lo = 1e9, seen = false, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, behind = false;
    for (const p of t.pts) {
      if (dot(p, c.eye) > .985) seen = true;
      const [x, y, z] = c.project(p);
      const px = k * Math.hypot(p[0], p[1]) / Math.hypot(...add(p, c.eye, -1));
      hi = Math.max(hi, px); lo = Math.min(lo, px);
      if (z <= 1e-6) { behind = true; continue; }
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const m = 60;
    if (!seen || (!behind && (x1 < -m || x0 > c.W + m || y1 < -m || y0 > c.H + m))) return null;
    return [hi * 1.08, lo * .92];
  }

  plan(c) {
    const out = [], visit = (z, x, y) => {
      const t = this.tile(z, x, y), px = this.pixels(t, c);
      if (!px) return;
      if (z === ZMAX || px[1] < HI) out.push(t);
      if (z < ZMAX && px[0] > LO) for (let k = 0; k < 4; k++) visit(z + 1, 2 * x + (k & 1), 2 * y + (k >> 1));
    };
    const n = 2 ** ZMIN;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) visit(ZMIN, x, y);
    return out.sort((a, b) => a.z - b.z);
  }

  upload(t, img) {
    const gl = this.gl;
    t.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.aniso) gl.texParameteri(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    const S = 2 ** t.z, n = t.n = t.z <= 4 ? 32 : t.z <= 7 ? 12 : 4, v = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const p = add(vec(latOf((t.y + j / n) / S), (t.x + i / n) / S * 360 - 180), t.centre, -1);
      v.push(...p, i / n, j / n);
    }
    // Mercator stops at 85 degrees: carry the edge row of pixels on to the pole.
    t.cap = null;
    if (t.z === ZMIN && (t.y === 0 || t.y === S - 1)) {
      const s = t.y === 0 ? 1 : -1, w = [], cn = 32;
      for (let j = 0; j <= cn; j++) for (let i = 0; i <= cn; i++) {
        const k = s > 0 ? 1 - j / cn : j / cn;
        w.push(...add(vec(s * (85.0511 + 4.9489 * k), (t.x + i / cn) / S * 360 - 180), t.centre, -1), i / cn, s > 0 ? .004 : .996);
      }
      t.cap = this.mesh(w, cn);
    }
    t.mesh = this.mesh(v, n);
  }

  mesh(v, n) {
    const gl = this.gl, g = this.grid(n), vao = gl.createVertexArray(), buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.buf);
    gl.bindVertexArray(null);
    return { vao, buf, count: g.count };
  }

  /** Fetch every tile these views need, a few at a time, and let go of old ones. */
  async load(cams) {
    const all = new Set(cams.flatMap(c => this.plan(c)));
    for (const t of all) t.used = ++this.tick;
    this.trim(700, all);
    const need = [...all].filter(t => !t.tex);
    const worker = async () => { for (let t; (t = need.pop());) await this.fetch(t); };
    await Promise.all(Array.from({ length: 24 }, worker));
  }
  async fetch(t) {
    for (let n = 0; ; n++) {
      try {
        const r = await fetch('/tile/' + t.key);
        if (!r.ok) throw new Error(`tile ${t.key}: ${r.status}`);
        return this.upload(t, await createImageBitmap(await r.blob()));
      } catch (e) { if (n === 3) throw e; await new Promise(ok => setTimeout(ok, 200 << n)); }
    }
  }

  draw(c) {
    const gl = this.gl;
    gl.viewport(0, 0, c.W, c.H);
    gl.bindVertexArray(null); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    const s = this.sky.u;
    gl.useProgram(this.sky.p);
    gl.uniform3fv(s.uRight, c.right); gl.uniform3fv(s.uUp, c.up); gl.uniform3fv(s.uFwd, c.fwd); gl.uniform3fv(s.uEye, c.eye);
    gl.uniform2f(s.uTan, c.W / 2 / c.f, c.H / 2 / c.f); gl.uniform2f(s.uShift, 2 * c.cx / c.W - 1, 1 - 2 * c.cy / c.H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND); gl.enable(gl.CULL_FACE);
    const u = this.prog.u;
    gl.useProgram(this.prog.p);
    setView(gl, u, c);
    gl.uniform1f(u.uFar, clamp((Math.log(c.dist) - Math.log(.12)) / (Math.log(1.6) - Math.log(.12))));
    gl.uniform3fv(u.uLight, norm(add(add(scale(c.fwd, -.62), c.right, -.45), c.up, .62)));
    for (const t of this.plan(c)) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.uniform3fv(u.uCentre, t.centre); gl.uniform3fv(u.uOff, add(t.centre, c.eye, -1));
      gl.uniform1f(u.uPx, t.z === ZMIN ? 0 : c.f * 2 * Math.PI / 2 ** (t.z - 1));
      for (const m of [t.mesh, t.cap]) if (m) {
        gl.bindVertexArray(m.vao);
        gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
      }
    }
  }

  trim(max, keep) {
    const live = [...this.tiles.values()].filter(t => t.tex);
    if (live.length <= max) return;
    live.sort((a, b) => a.used - b.used);
    for (const t of live.slice(0, live.length - max * .8)) {
      if (t.z === ZMIN || keep.has(t)) continue;
      this.gl.deleteTexture(t.tex);
      this.gl.deleteBuffer(t.mesh.buf); this.gl.deleteVertexArray(t.mesh.vao);
      t.tex = null;
    }
  }
}
