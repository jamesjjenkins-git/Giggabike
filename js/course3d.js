// A long, flowing course for the 3D mode.
// Physics still sees a straight line (x = distance along the course, height(x) = bumps and jumps),
// so it plugs straight into the shared Bike code. The renderer then lays that line along a smooth
// 3D curve that turns, climbs and banks; the curve is purely visual apart from its curvature,
// which pushes riders to the outside of bends.
import { START_X } from './config.js';
import { mulberry32, clamp } from './util.js';

const DS = 2; // curve sample spacing
// One big airtime jump about every 10 arches (arches are 640 apart).
export const BIG_JUMP = { every: 6400, H: 82, a: 235, b: 1200 };

export class Course {
  constructor({ seed = 2084, length = 38000 } = {}) {
    this.length = length;
    this.laps = 1;
    this.lapLength = length;
    this.finishX = START_X + length;
    this.sectors = 3;
    this.def = { qualify: Math.round(length / 246) };
    const rng = mulberry32(seed);
    this.features = this.makeFeatures(rng);
    this.decals = this.makeDecals(rng);
    this.ramps = [];
    this.makeCurve(rng);
  }

  // ---------- height profile: smooth shapes only, no walls or gaps ----------
  makeFeatures(rng) {
    const out = [];
    let x = START_X + 600;
    let nextBig = START_X + BIG_JUMP.every * 0.55;
    while (x < this.finishX - 700) {
      const r = rng();
      let f;
      if (x >= nextBig && x + BIG_JUMP.a + BIG_JUMP.b < this.finishX - 400) {
        // big airtime jump: a long run up to a steep lip, and a long downslope to land on
        f = { t: 'kicker', big: true, x0: x, x1: x + BIG_JUMP.a + BIG_JUMP.b, H: BIG_JUMP.H, a: BIG_JUMP.a, b: BIG_JUMP.b };
        nextBig += BIG_JUMP.every;
      } else if (r < 0.2) {
        const L = 140 + rng() * 140;
        f = { t: 'bump', x0: x, x1: x + L, H: 8 + rng() * 10 };
      } else if (r < 0.32) {
        const n = 4 + Math.floor(rng() * 4), L = 74;
        f = { t: 'whoops', x0: x, x1: x + n * L, H: 4 + rng() * 3, L };
      } else if (r < 0.56) {
        // smooth launch: eases up to a lip, then a long downslope to land on
        const H = 26 + rng() * 26, a = 170 + rng() * 70, b = 320 + rng() * 180;
        f = { t: 'kicker', x0: x, x1: x + a + b, H, a, b };
      } else if (r < 0.72) {
        const L = 420 + rng() * 260;
        f = { t: 'bump', x0: x, x1: x + L, H: 30 + rng() * 30 };
      } else if (r < 0.84) {
        const L = 340 + rng() * 240;
        f = { t: 'bump', x0: x, x1: x + L, H: -(16 + rng() * 18) }; // dip
      } else {
        const H = 22 + rng() * 18, a = 150, p = 140 + rng() * 160, b = 200;
        f = { t: 'table', x0: x, x1: x + a + p + b, H, a, p, b };
      }
      out.push(f);
      x = f.x1 + 180 + rng() * 380;
    }
    return out;
  }

  makeDecals(rng) {
    const out = [];
    for (let x = START_X + 800; x < this.finishX - 400; x += 520 + rng() * 420) {
      const lane = Math.floor(rng() * 4);
      out.push({ t: rng() < 0.72 ? 'boost' : 'arrow', x0: x, x1: x + 30, lanes: [lane] });
      if (rng() < 0.35) {
        const x2 = x + 140 + rng() * 80;
        out.push({ t: 'boost', x0: x2, x1: x2 + 30, lanes: [(lane + 2) % 4] });
      }
    }
    return out.sort((a, b) => a.x0 - b.x0);
  }

  featAt(x) {
    const f = this.features;
    let lo = 0, hi = f.length - 1, ans = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (f[m].x0 <= x) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return ans >= 0 && x < f[ans].x1 ? f[ans] : null;
  }

  height(x) {
    const f = this.featAt(x);
    if (!f) return 0;
    const u = x - f.x0;
    const TAU = Math.PI * 2;
    switch (f.t) {
      case 'bump': return (f.H * (1 - Math.cos((TAU * u) / (f.x1 - f.x0)))) / 2;
      case 'whoops': return (f.H * (1 - Math.cos((TAU * (u % f.L)) / f.L))) / 2;
      case 'kicker':
        if (u < f.a) return f.H * (1 - Math.cos(((Math.PI / 2) * u) / f.a));
        return f.H * (1 - Math.sin(((Math.PI / 2) * (u - f.a)) / f.b));
      case 'table':
        if (u < f.a) return (f.H * (1 - Math.cos((Math.PI * u) / f.a))) / 2;
        if (u < f.a + f.p) return f.H;
        return (f.H * (1 + Math.cos((Math.PI * (u - f.a - f.p)) / f.b))) / 2;
      default: return 0;
    }
  }

  slopeBack(x) { return (this.height(x) - this.height(x - 2)) / 2; }
  slopeFwd(x) { return (this.height(x + 2) - this.height(x)) / 2; }

  decalAt(x, lane) {
    for (const d of this.decals) {
      if (d.x0 > x) break;
      if (x < d.x1 && d.lanes.includes(lane)) return d;
    }
    return null;
  }

  safeX(x) { return x; } // nothing to ride into: get back on where you fell

  // ---------- the visual curve ----------
  makeCurve(rng) {
    this.s0 = -2500;
    this.s1 = this.finishX + 5000;
    const n = Math.ceil((this.s1 - this.s0) / DS) + 2;
    // curvature plan: straights and smooth bends, keeping the overall heading within +-1 rad
    const segs = [{ s0: this.s0, s1: START_X + 450, k: 0 }];
    let s = START_X + 450, est = 0;
    while (s < this.s1) {
      const straight = 180 + rng() * 520;
      segs.push({ s0: s, s1: s + straight, k: 0 });
      s += straight;
      let len = 420 + rng() * 900;
      const R = 320 + rng() * 650;
      let dir = rng() < 0.5 ? -1 : 1;
      if (Math.abs(est) > 0.4) dir = -Math.sign(est);
      const k = dir / R;
      let dth = 0.637 * k * len;
      if (Math.abs(est + dth) > 1.0) { len *= Math.max(0.2, (1.0 - Math.abs(est)) / Math.abs(dth)); dth = 0.637 * k * len; }
      segs.push({ s0: s, s1: s + len, k });
      est += dth;
      s += len;
    }
    const p1 = rng() * 6.28, p2 = rng() * 6.28;
    this.X = new Float32Array(n); this.Z = new Float32Array(n); this.E = new Float32Array(n);
    this.TH = new Float32Array(n); this.K = new Float32Array(n); this.B = new Float32Array(n);
    let x = 0, z = 0, th = 0, si = 0;
    for (let i = 0; i < n; i++) {
      const ss = this.s0 + i * DS;
      while (si < segs.length - 1 && segs[si].s1 <= ss) si++;
      const sg = segs[si];
      const u = clamp((ss - sg.s0) / (sg.s1 - sg.s0), 0, 1);
      const k = sg.k * Math.sin(Math.PI * u);
      this.K[i] = k;
      this.TH[i] = th;
      this.X[i] = x;
      this.Z[i] = z;
      // a raised highway that rises and falls through the city
      const ramp = clamp((ss - START_X) / 900, 0, 1);
      this.E[i] = 70 + ramp * (34 * Math.sin((Math.PI * 2 * ss) / 3700 + p1) + 16 * Math.sin((Math.PI * 2 * ss) / 1500 + p2));
      this.B[i] = clamp(k * 150, -0.3, 0.3);
      th += k * DS;
      x += Math.cos(th) * DS;
      z += Math.sin(th) * DS;
    }
  }

  // Frame at distance s: position on the centre line, tangent, banked up and right vectors.
  frame(s, o) {
    const fi = clamp((s - this.s0) / DS, 0, this.X.length - 2);
    const i = Math.floor(fi), f = fi - i;
    const L = (a) => a[i] + (a[i + 1] - a[i]) * f;
    const th = L(this.TH), b = L(this.B);
    o.px = L(this.X); o.py = L(this.E); o.pz = L(this.Z);
    o.k = L(this.K);
    const de = (this.E[i + 1] - this.E[i]) / DS;
    const c = Math.cos(th), sn = Math.sin(th);
    let tl = Math.hypot(c, de, sn);
    const tx = c / tl, ty = de / tl, tz = sn / tl;
    const rx = -sn, rz = c; // horizontal right
    // up = right x tangent
    let ux = 0 * tz - rz * ty, uy = rz * tx - rx * tz, uz = rx * ty - 0 * tx;
    tl = Math.hypot(ux, uy, uz); ux /= tl; uy /= tl; uz /= tl;
    // bank about the tangent: inside of the bend dips
    const cb = Math.cos(b), sb = Math.sin(b);
    o.tx = tx; o.ty = ty; o.tz = tz;
    o.rx = rx * cb - ux * sb; o.ry = 0 * cb - uy * sb; o.rz = rz * cb - uz * sb;
    o.ux = ux * cb + rx * sb; o.uy = uy * cb + 0 * sb; o.uz = uz * cb + rz * sb;
    return o;
  }

  curvature(s) {
    const fi = clamp((s - this.s0) / DS, 0, this.K.length - 1);
    return this.K[Math.floor(fi)];
  }
}
