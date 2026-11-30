// Giggabike 3D: track 1 in full 3D with a third-person chase camera.
// The simulation (Track, Bike, CPU riders) is the same code the 2D game uses;
// this file only renders it with three.js and maps the controls to a view from behind.
import * as THREE from 'three';
import { Track, trackName } from './track.js';
import { Bike, aiInput, makeAI } from './bike.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { Radio, STATIONS } from './music.js';
import { PLAYER_COLORS, RIVAL_COLORS } from './sprites.js';
import { START_X, PHYS } from './config.js';
import { mulberry32, fmtTime, ordinal, clamp, hash } from './util.js';

const TRACK_INDEX = 0;
const LAPS = 2;
const LW = 18;               // lane width in world units (1 unit = 1 track px)
const HW = LW * 2;           // half the track width
const laneZ = (l) => (l - 1.5) * LW;

// ---------- settings (shared with the 2D game) ----------
const store = {
  get(k) { try { return localStorage.getItem('giggabike.' + k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('giggabike.' + k, v); } catch (e) { /* private mode */ } },
};
const settings = Object.assign(
  { style: 'neon', radio: 0 },
  (() => { try { return JSON.parse(store.get('settings')) || {}; } catch (e) { return {}; } })(),
);
const saveStyle = () => {
  let all = {};
  try { all = JSON.parse(store.get('settings')) || {}; } catch (e) { /* ignore */ }
  all.style = settings.style;
  store.set('settings', JSON.stringify(all));
};
const bestKey = (mode) => `best3d.${mode}.${TRACK_INDEX}`;
const getBest = (mode) => { const v = parseFloat(store.get(bestKey(mode))); return isFinite(v) ? v : null; };

// ---------- three.js setup ----------
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
const camera = new THREE.PerspectiveCamera(62, 16 / 9, 2, 7000);
let scene = null;
let world = null; // everything built for the current track/style

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));
resize();

const col = (c) => new THREE.Color(c);
const matCache = new Map();
function lambert(color, extra = {}) {
  const k = color + JSON.stringify(extra);
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshLambertMaterial({ color, ...extra }));
  return matCache.get(k);
}
function basic(color, extra = {}) {
  const k = 'b' + color + JSON.stringify(extra);
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshBasicMaterial({ color, ...extra }));
  return matCache.get(k);
}
function canvasTex(w, h, draw, repeat = false) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return t;
}
const box = (w, h, d, mat, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
};

// ---------- world ----------
function buildWorld(track) {
  matCache.clear();
  const pal = track.palette;
  const neon = pal.theme === 'neon';
  const s = new THREE.Scene();
  const W = { scene: s, pal, neon, follow: [] };
  const L0 = -600, L1 = track.finishX + 1600, LEN = L1 - L0, MID = (L0 + L1) / 2;

  // sky dome: vertical gradient, follows the camera
  const stops = neon
    ? pal.skyBands.map((b, i, a) => [1 - i / (a.length - 1), b[2]])
    : [[1, pal.sky[0]], [0.35, pal.sky[1]], [0, pal.sky[2]]];
  const horizon = col(stops[stops.length - 1][1]);
  const skyGeo = new THREE.SphereGeometry(5000, 32, 24);
  const cols = [];
  const pos = skyGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = clamp(pos.getY(i) / 5000 / 0.6, 0, 1);
    let c = col(stops[0][1]);
    for (let k = 0; k < stops.length - 1; k++) {
      const [ta, ca] = stops[k], [tb, cb] = stops[k + 1];
      if (t <= ta && t >= tb) { c = col(cb).lerp(col(ca), (t - tb) / Math.max(1e-6, ta - tb)); break; }
      if (t < tb && k === stops.length - 2) c = col(cb);
    }
    cols.push(c.r, c.g, c.b);
  }
  skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  sky.renderOrder = -10;
  s.add(sky);
  W.follow.push([sky, 0, 0, 0]);

  // sun straight ahead
  const sunTex = canvasTex(256, 256, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, neon ? pal.sunTop || '#ffe66d' : '#fffbe0');
    gr.addColorStop(1, neon ? pal.sunBot || '#ff3d8b' : '#ffe48a');
    c.fillStyle = gr;
    c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2); c.fill();
    if (neon && pal.sunset) {
      c.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 7; i++) { const y = h * 0.55 + i * i * 2.2 + i * 6; c.fillRect(0, y, w, 2 + i * 1.3); }
    }
  });
  const sun = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: sunTex, transparent: true, fog: false, depthWrite: false }));
  sun.rotation.y = -Math.PI / 2;
  sun.scale.setScalar(neon && pal.sunset ? 1500 : 500);
  sun.renderOrder = -9;
  s.add(sun);
  W.follow.push([sun, 4400, neon && pal.sunset ? 380 : 1500, -300]);

  s.fog = new THREE.Fog(horizon, 300, neon ? 2600 : 3000);

  // lights
  s.add(new THREE.HemisphereLight(neon ? '#ffd0f0' : '#ffffff', neon ? '#3a1050' : '#557744', neon ? 1.6 : 1.5));
  const dl = new THREE.DirectionalLight(neon ? '#ffd9c0' : '#ffffff', 1.6);
  dl.position.set(-1, 2.2, 0.6);
  s.add(dl);

  // ground either side of the track
  const groundCol = neon ? (pal.sunset ? '#4a1d4f' : '#0a0618') : pal.grass;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(LEN + 8000, 9000), lambert(groundCol));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(MID, -4, 0);
  s.add(ground);
  if (neon) {
    const grid = new THREE.GridHelper(5000, 50, pal.neonB, pal.neonB);
    grid.material.transparent = true;
    grid.material.opacity = 0.35;
    grid.position.y = -2;
    s.add(grid);
    W.grid = grid;
  }
  if (pal.ocean) {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(LEN + 8000, 4000), lambert(pal.ocean, { emissive: col(pal.ocean).multiplyScalar(0.4) }));
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(MID, -1, -2600);
    s.add(sea);
  }

  // the dirt track, with lane lines
  const dirtTex = canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = pal.dirt[0]; c.fillRect(0, 0, w, h);
    c.fillStyle = pal.dirt[1]; c.fillRect(0, 0, w / 2, h);
    const rng = mulberry32(5);
    for (let i = 0; i < 900; i++) {
      c.fillStyle = rng() < 0.5 ? pal.dirtLight : pal.dirtDark;
      c.globalAlpha = 0.25 + rng() * 0.3;
      c.fillRect(rng() * w, rng() * h, 1 + rng() * 3, 1 + rng() * 2);
    }
    c.globalAlpha = 0.85;
    c.fillStyle = pal.line;
    for (const yy of [h / 4, h / 2, (3 * h) / 4]) for (let x = 0; x < w; x += 64) c.fillRect(x, yy - 3, 36, 6);
    c.globalAlpha = 1;
  }, true);
  dirtTex.repeat.set(LEN / 128, 1);
  const trackMesh = new THREE.Mesh(new THREE.PlaneGeometry(LEN, HW * 2), lambert('#ffffff', { map: dirtTex }));
  trackMesh.rotation.x = -Math.PI / 2;
  trackMesh.position.set(MID, 0, 0);
  s.add(trackMesh);

  // kerbs and side rails
  const kerbTex = canvasTex(64, 8, (c, w, h) => {
    c.fillStyle = pal.kerb[0]; c.fillRect(0, 0, w / 2, h);
    c.fillStyle = pal.kerb[1]; c.fillRect(w / 2, 0, w / 2, h);
  }, true);
  kerbTex.repeat.set(LEN / 32, 1);
  const kerbMat = new THREE.MeshLambertMaterial({ map: kerbTex });
  for (const z of [-HW - 2.5, HW + 2.5]) s.add(box(LEN, 1.6, 5, kerbMat, MID, 0.8, z));
  const railMatA = neon ? basic(pal.neonA) : lambert(pal.fence || '#f4f4f4');
  const railMatB = neon ? basic(pal.neonB) : lambert(pal.fence || '#f4f4f4');
  s.add(box(LEN, 1, 1, railMatA, MID, 7, -HW - 12));
  s.add(box(LEN, 1, 1, railMatB, MID, 7, HW + 12));
  if (!neon) {
    s.add(box(LEN, 1, 1, railMatA, MID, 3.5, -HW - 12));
    s.add(box(LEN, 1, 1, railMatB, MID, 3.5, HW + 12));
  }
  // rail posts (instanced)
  const postGeo = new THREE.BoxGeometry(1.2, 8, 1.2);
  const nPost = Math.ceil(LEN / 40) * 2;
  const posts = new THREE.InstancedMesh(postGeo, lambert(neon ? '#1a0b2e' : '#d8d8d8'), nPost);
  const m4 = new THREE.Matrix4();
  let pi = 0;
  for (let x = L0; x < L1 && pi < nPost - 1; x += 40) {
    m4.makeTranslation(x, 4, -HW - 12); posts.setMatrixAt(pi++, m4);
    m4.makeTranslation(x, 4, HW + 12); posts.setMatrixAt(pi++, m4);
  }
  posts.count = pi;
  s.add(posts);

  buildRamps(W, track);
  buildDecals(W, track);
  buildLines(W, track);
  buildScenery(W, track, L0, L1);
  return W;
}

function buildRamps(W, track) {
  const pal = W.pal;
  const sideMat = lambert(pal.rampWall, { side: THREE.DoubleSide });
  const surfMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const edgeMat = W.neon ? basic(pal.rampEdge || pal.neonB) : lambert('#ffffff');
  const cUp = col(pal.rampUp), cFlat = col(pal.rampFlat), cDown = col(pal.rampDown), cFace = col(pal.rampFace);
  for (const r of track.ramps) {
    // side walls: the height profile as a flat polygon on each track edge
    const shape = new THREE.Shape();
    r.pts.forEach(([x, h], i) => (i ? shape.lineTo(x - r.x0, h) : shape.moveTo(x - r.x0, h)));
    const sg = new THREE.ShapeGeometry(shape);
    for (const z of [-HW, HW]) {
      const side = new THREE.Mesh(sg, sideMat);
      side.position.set(r.x0, 0, z);
      W.scene.add(side);
    }
    // riding surface: one quad per profile segment, shaded by slope so up/flat/down read clearly
    const pos = [], cols = [];
    for (let i = 1; i < r.pts.length; i++) {
      const [xa, ha] = r.pts[i - 1], [xb, hb] = r.pts[i];
      const c = xb - xa < 3 ? cFace : hb > ha + 0.5 ? cUp : hb < ha - 0.5 ? cDown : cFlat;
      const q = [[xa, ha, -HW], [xb, hb, -HW], [xb, hb, HW], [xa, ha, -HW], [xb, hb, HW], [xa, ha, HW]];
      for (const v of q) { pos.push(...v); cols.push(c.r, c.g, c.b); }
      // glowing strip along both edges of each segment
      const len = Math.hypot(xb - xa, hb - ha);
      for (const z of [-HW, HW]) {
        const e = box(len, 1.2, 1.2, edgeMat, (xa + xb) / 2, (ha + hb) / 2 + 0.4, z);
        e.rotation.z = Math.atan2(hb - ha, xb - xa);
        W.scene.add(e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    W.scene.add(new THREE.Mesh(geo, surfMat));
    // stripe across the lip so jumps read from a distance
    const top = r.pts.reduce((a, p) => (p[1] > a[1] ? p : a), r.pts[0]);
    if (top[1] > 10) W.scene.add(box(1.5, 0.6, HW * 2, W.neon ? basic(pal.rampEdge || pal.neonB) : lambert('#ffffff'), top[0], top[1] + 0.3, 0));
  }
}

function buildDecals(W, track) {
  const pal = W.pal;
  const chevrons = (bg, fg) => canvasTex(128, 64, (c, w, h) => {
    c.fillStyle = bg; c.fillRect(0, 0, w, h);
    c.fillStyle = fg;
    for (let i = 0; i < 3; i++) {
      const x = 14 + i * 38;
      c.beginPath(); c.moveTo(x, 8); c.lineTo(x + 22, h / 2); c.lineTo(x, h - 8); c.lineTo(x + 10, h / 2); c.closePath(); c.fill();
    }
  });
  const mudTex = canvasTex(128, 64, (c, w, h) => {
    c.fillStyle = pal.mud; c.fillRect(0, 0, w, h);
    const rng = mulberry32(9);
    for (let i = 0; i < 40; i++) {
      c.fillStyle = pal.mudLight; c.globalAlpha = 0.5;
      c.beginPath(); c.ellipse(rng() * w, rng() * h, 3 + rng() * 9, 2 + rng() * 4, 0, 0, Math.PI * 2); c.fill();
    }
  }, true);
  const mats = {
    arrow: new THREE.MeshBasicMaterial({ map: chevrons('#ffd21f', '#ff7a00'), polygonOffset: true, polygonOffsetFactor: -2 }),
    boost: new THREE.MeshBasicMaterial({ map: chevrons('#38e8ff', '#ffffff'), polygonOffset: true, polygonOffsetFactor: -2 }),
  };
  for (const d of track.decals) {
    for (const lane of d.lanes) {
      const w = d.x1 - d.x0;
      let mat = mats[d.t];
      if (d.t === 'mud') {
        const t = mudTex.clone(); t.needsUpdate = true; t.repeat.set(w / 60, 1);
        mat = new THREE.MeshLambertMaterial({ map: t, polygonOffset: true, polygonOffsetFactor: -2 });
      }
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, LW * 0.86), mat);
      m.rotation.x = -Math.PI / 2;
      const cx = (d.x0 + d.x1) / 2;
      m.position.set(cx, track.height(cx) + 0.25, laneZ(lane));
      W.scene.add(m);
    }
  }
}

function checkerTex() {
  return canvasTex(64, 64, (c, w, h) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      c.fillStyle = (x + y) % 2 ? '#111' : '#fff';
      c.fillRect(x * 8, y * 8, 8, 8);
    }
  }, true);
}

function textTex(lines, bg, fg, glow) {
  return canvasTex(512, 160, (c, w, h) => {
    c.fillStyle = bg; c.fillRect(0, 0, w, h);
    c.strokeStyle = glow; c.lineWidth = 6; c.strokeRect(6, 6, w - 12, h - 12);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = glow; c.shadowBlur = 18;
    c.fillStyle = fg;
    c.font = "64px 'Russo One', Impact, sans-serif";
    c.fillText(lines[0], w / 2, h * 0.42);
    if (lines[1]) { c.font = "28px 'Chakra Petch', sans-serif"; c.fillText(lines[1], w / 2, h * 0.78); }
  });
}

// start line, lap line and finish gantry
function buildLines(W, track) {
  const pal = W.pal;
  const chk = checkerTex();
  chk.repeat.set(1, 6);
  const lineMat = new THREE.MeshBasicMaterial({ map: chk, polygonOffset: true, polygonOffsetFactor: -2 });
  const gates = [[START_X, 'START'], [START_X + track.lapLength, 'FINAL LAP'], [track.finishX, 'FINISH']];
  for (const [x, label] of gates) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(8, HW * 2), lineMat);
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(x, track.height(x) + 0.25, 0);
    W.scene.add(strip);
    const postMat = W.neon ? basic(pal.neonB) : lambert('#e8e8e8');
    W.scene.add(box(3, 50, 3, postMat, x, 25, -HW - 8));
    W.scene.add(box(3, 50, 3, postMat, x, 25, HW + 8));
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2 + 20, 14),
      new THREE.MeshBasicMaterial({ map: textTex([label], W.neon ? '#12061f' : '#1f4fd8', '#ffffff', W.neon ? pal.neonA : '#ffd21f') }));
    sign.rotation.y = -Math.PI / 2;
    sign.position.set(x - 1.6, 50, 0);
    W.scene.add(sign);
    const back = sign.clone(); back.rotation.y = Math.PI / 2; back.position.x = x + 1.6;
    W.scene.add(back);
  }
}

function buildScenery(W, track, L0, L1) {
  const pal = W.pal, neon = W.neon;
  const rng = mulberry32(77);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();

  // palm trees down both sides
  const palms = [];
  for (let x = L0; x < L1; x += 70 + rng() * 90) {
    for (const side of [-1, 1]) {
      if (rng() < 0.35) continue;
      palms.push([x + rng() * 30, side * (HW + 40 + rng() * 140), 0.8 + rng() * 0.6, rng() * 6.28]);
    }
  }
  const trunkCol = neon ? pal.palm : '#8a5a2b';
  const leafCol = neon ? pal.palm : '#2f8a3a';
  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(1.6, 2.6, 60, 6), lambert(trunkCol), palms.length);
  const leafGeo = new THREE.BoxGeometry(34, 1.2, 7);
  leafGeo.translate(17, 0, 0);
  const leaves = new THREE.InstancedMesh(leafGeo, lambert(leafCol), palms.length * 7);
  palms.forEach(([x, z, s, rot], i) => {
    const lean = (hash(i * 13) - 0.5) * 0.25;
    q.setFromEuler(new THREE.Euler(lean, 0, lean));
    m4.compose(p.set(x, 30 * s, z), q, sc.set(s, s, s));
    trunk.setMatrixAt(i, m4);
    for (let k = 0; k < 7; k++) {
      q.setFromEuler(new THREE.Euler(0, rot + (k / 7) * Math.PI * 2, -0.45 - hash(i * 7 + k) * 0.3, 'YXZ'));
      m4.compose(p.set(x + lean * 60 * s, 60 * s, z + lean * 60 * s), q, sc.set(s, s, s));
      leaves.setMatrixAt(i * 7 + k, m4);
    }
  });
  W.scene.add(trunk, leaves);

  if (neon) {
    // city skyline on the right, sea on the left
    const blds = [];
    for (let x = L0 - 800; x < L1 + 1500; x += 50 + rng() * 60) {
      const h = 80 + rng() * rng() * 420;
      blds.push([x, 700 + rng() * 900, 40 + rng() * 50, h, 40 + rng() * 60]);
    }
    const winTex = canvasTex(64, 128, (c, w, h) => {
      c.fillStyle = pal.skylineNear; c.fillRect(0, 0, w, h);
      for (let y = 4; y < h; y += 8) for (let x = 4; x < w; x += 8) {
        if (rng() < 0.35) { c.fillStyle = pal.windows[Math.floor(rng() * pal.windows.length)]; c.fillRect(x, y, 4, 4); }
      }
    }, true);
    winTex.repeat.set(1, 2);
    const bMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ map: winTex }), blds.length);
    blds.forEach(([x, z, w, h, d], i) => { m4.compose(p.set(x, h / 2, z), q.identity(), sc.set(w, h, d)); bMesh.setMatrixAt(i, m4); });
    W.scene.add(bMesh);
    // vertical neon signs
    const signs = [pal.neonA, pal.neonB, pal.neonC].map((c) => new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), basic(c), 60));
    const cnt = [0, 0, 0];
    blds.forEach(([x, z, w, h], i) => {
      if (hash(i * 31) > 0.35) return;
      const k = i % 3;
      if (cnt[k] >= 60) return;
      m4.compose(p.set(x - w / 2 - 2, h * 0.55, z), q.identity(), sc.set(3, h * 0.5, 8));
      signs[k].setMatrixAt(cnt[k]++, m4);
    });
    signs.forEach((sm, k) => { sm.count = cnt[k]; W.scene.add(sm); });
  } else {
    // rolling hills
    const hills = [];
    for (let x = L0 - 1000; x < L1 + 2000; x += 160 + rng() * 200) {
      for (const side of [-1, 1]) hills.push([x, side * (900 + rng() * 1400), 200 + rng() * 300, 80 + rng() * 220]);
    }
    const hMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), lambert(pal.hills), hills.length);
    hills.forEach(([x, z, r, h], i) => { m4.compose(p.set(x, -4, z), q.identity(), sc.set(r, h, r)); hMesh.setMatrixAt(i, m4); });
    W.scene.add(hMesh);
  }

  // grandstand by the start, on the right
  const standMat = lambert(neon ? '#2a1446' : pal.stands);
  const standDark = lambert(neon ? '#12061f' : pal.standsDark);
  const crowd = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 4, 2.4), new THREE.MeshLambertMaterial(), 600);
  let ci = 0;
  const crowdCols = neon ? [pal.neonA, pal.neonB, pal.neonC, '#ffffff'] : ['#e04848', '#ffd21f', '#1f4fd8', '#ffffff', '#5fd13b'];
  for (const sx of [START_X - 260, track.finishX - 200]) {
    for (let row = 0; row < 7; row++) {
      const z = HW + 34 + row * 9, y = 3 + row * 6;
      W.scene.add(box(320, 6, 9, row % 2 ? standMat : standDark, sx + 160, y, z));
      for (let x = 0; x < 320 && ci < 600; x += 4 + hash(ci) * 5) {
        if (hash(ci * 3 + row) < 0.25) { ci++; continue; }
        m4.makeTranslation(sx + x, y + 5, z);
        crowd.setMatrixAt(ci, m4);
        crowd.setColorAt(ci, col(crowdCols[Math.floor(hash(ci * 5) * crowdCols.length)]));
        ci++;
      }
    }
    W.scene.add(box(330, 3, 80, lambert(neon ? pal.neonA : pal.roof), sx + 160, 62, HW + 60));
  }
  crowd.count = ci;
  W.scene.add(crowd);

  // billboards
  const boards = [['GIGGABIKE', 'GO GO GO'], [trackName(TRACK_INDEX, settings.style), '3D'], ['TURBO', 'WATCH THE TEMP'], ['FLIP IT', 'HOLD IN THE AIR']];
  let bi = 0;
  for (let x = START_X + 500; x < track.finishX; x += 700) {
    const [a, b2] = boards[bi++ % boards.length];
    const tex = textTex([a, b2], neon ? pal.board : '#ffffff', neon ? '#ffffff' : '#1f4fd8', neon ? (bi % 2 ? pal.neonA : pal.neonB) : '#e04848');
    const bb = new THREE.Mesh(new THREE.PlaneGeometry(110, 34), new THREE.MeshBasicMaterial({ map: tex }));
    const z = (bi % 2 ? -1 : 1) * (HW + 30);
    bb.position.set(x, 36, z);
    bb.rotation.y = -Math.PI / 2 + (bi % 2 ? 0.35 : -0.35);
    W.scene.add(bb);
    W.scene.add(box(2, 20, 2, lambert('#333'), x, 10, z));
  }
}

// ---------- bikes ----------
function makeBikeModel(c) {
  const bike = new THREE.Group();
  const tyre = lambert('#1b1b1b');
  const metal = lambert('#9aa0aa');
  const wheels = [];
  for (const x of [-10, 10]) {
    const w = new THREE.Group();
    w.add(new THREE.Mesh(new THREE.TorusGeometry(4.8, 1.7, 8, 18), tyre));
    w.add(box(1.2, 8, 1.2, metal));
    w.add(box(8, 1.2, 1.2, metal));
    w.position.set(x, 5.5, 0);
    bike.add(w);
    wheels.push(w);
  }
  const frame = lambert(c.frame), frameDark = lambert(c.frameDark);
  bike.add(box(11, 1.6, 2.4, frameDark, -5, 7.5, 0));          // swingarm
  bike.add(box(13, 5, 5, frame, 0.5, 11.5, 0));                // body
  bike.add(box(7, 3, 6, frameDark, 3, 14.5, 0));               // tank
  bike.add(box(10, 1.8, 4.6, lambert('#1d1d1d'), -5, 14.6, 0)); // seat
  bike.add(box(6, 1, 3.6, frame, -12, 12.5, 0));               // rear fender
  bike.add(box(6, 1, 3.6, frame, 11.5, 12, 0));                // front fender
  bike.add(box(4, 5, 0.5, lambert('#ffffff'), 8.5, 15, 0));     // number plate
  for (const z of [-2.4, 2.4]) {
    const fork = box(1.4, 12, 1.4, metal, 9, 11, z);
    fork.rotation.z = 0.32;
    bike.add(fork);
  }
  bike.add(box(1.2, 1.2, 11, lambert('#222'), 7, 18, 0));       // bars
  bike.add(box(3, 2, 2, lambert('#555'), -2, 7, 3));           // exhaust
  // rider: pivot at the hips so a crash tumbles nicely
  const rider = new THREE.Group();
  const inner = new THREE.Group();
  rider.add(inner);
  inner.position.y = -16;
  const jersey = lambert(c.jersey), pants = lambert(c.pants);
  for (const z of [-3, 3]) {
    inner.add(box(9, 3, 2.6, pants, -1.5, 15.5, z));
    const shin = box(2.6, 8, 2.6, pants, 2.5, 11, z);
    shin.rotation.z = -0.25;
    inner.add(shin);
    inner.add(box(4, 2, 3, lambert('#222'), 3.5, 7, z));
    const arm = box(9, 2.2, 2.2, jersey, 2.5, 20.5, z * 1.15);
    arm.rotation.z = -0.25;
    inner.add(arm);
  }
  const torso = box(5, 10, 6.4, jersey, -1, 21, 0);
  torso.rotation.z = -0.38;
  inner.add(torso);
  inner.add(box(5.2, 3, 6.6, lambert(c.jerseyDark), -2, 17, 0));
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(3.8, 14, 10), lambert(c.helmet));
  helmet.position.set(2, 28, 0);
  inner.add(helmet);
  inner.add(box(1.5, 2, 5, lambert(c.visor), 5.3, 28, 0));
  inner.add(box(7.8, 1.2, 1.4, lambert(c.helmetStripe), 2, 31.2, 0));
  inner.add(box(4, 0.8, 4, lambert(c.helmet), 6, 30.5, 0)); // peak
  // blob shadow
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 20), new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(16, 6, 1);
  return { bike, rider, wheels, shadow, riderOnBike: false, prevLane: null, laneV: 0 };
}

function attachRider(m) {
  m.bike.add(m.rider);
  m.rider.position.set(0, 16, 0);
  m.rider.rotation.set(0, 0, 0);
  m.riderOnBike = true;
}

function poseBike(m, b, dt) {
  const z = laneZ(b.lane);
  if (m.prevLane == null) m.prevLane = b.lane;
  const lv = (b.lane - m.prevLane) / Math.max(dt, 1e-4);
  m.prevLane = b.lane;
  m.laneV += (lv - m.laneV) * Math.min(1, dt * 10);
  for (const w of m.wheels) w.rotation.z -= (b.v * dt) / 6.5;
  let sx = b.x;
  if (b.state === 'crash') {
    const c = b.crash;
    if (m.riderOnBike) { W().scene.add(m.rider); m.riderOnBike = false; }
    m.bike.position.set(c.x, c.z, z);
    m.bike.rotation.set(0.5 * Math.sin(c.spin), 0, c.spin, 'YZX');
    m.rider.position.set(c.rx, c.rz + 4, z + 5);
    m.rider.rotation.set(0.3, 0, c.rspin + Math.PI / 2);
    sx = c.x;
  } else {
    if (!m.riderOnBike) attachRider(m);
    const dz = m.laneV * LW;
    const yaw = -Math.atan2(dz, Math.max(b.v, 30));
    const roll = clamp(dz * 0.012, -0.5, 0.5);
    m.bike.position.set(b.x, b.z, z);
    m.bike.rotation.set(roll, yaw, b.pitch, 'YZX');
  }
  const g0 = world.track.height(sx);
  const hAbove = Math.max(0, (b.state === 'crash' ? b.crash.z : b.z) - g0);
  m.shadow.position.set(sx, g0 + 0.35, z);
  const s = 1 / (1 + hAbove / 60);
  m.shadow.scale.set(16 * s, 6 * s, 1);
  m.shadow.material.opacity = 0.35 * s;
}
const W = () => world;

// ---------- particles ----------
const MAXP = 700;
const parts = [];
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(MAXP * 3), pCol = new Float32Array(MAXP * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const pMat = new THREE.PointsMaterial({ size: 3.2, vertexColors: true, sizeAttenuation: true });
const points = new THREE.Points(pGeo, pMat);
points.frustumCulled = false;
function spawn(x, y, z, vx, vy, vz, color, life = 0.5) {
  if (parts.length >= MAXP) return;
  const c = col(color);
  parts.push({ x, y, z, vx, vy, vz, life, r: c.r, g: c.g, b: c.b });
}
function updateParticles(dt) {
  for (const p of parts) {
    p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.vy -= 220 * dt;
    const gh = world.track.height(p.x);
    if (p.y < gh) { p.y = gh; p.vy = 0; p.vx *= 0.8; p.vz *= 0.8; }
  }
  for (let i = parts.length - 1; i >= 0; i--) if (parts[i].life <= 0) parts.splice(i, 1);
  for (let i = 0; i < MAXP; i++) {
    const p = parts[i];
    if (p) { pPos[i * 3] = p.x; pPos[i * 3 + 1] = p.y; pPos[i * 3 + 2] = p.z; pCol[i * 3] = p.r; pCol[i * 3 + 1] = p.g; pCol[i * 3 + 2] = p.b; }
    else pPos[i * 3 + 1] = -9999;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

// ---------- HUD ----------
const $ = (id) => document.getElementById(id);
const hud = $('hud'), panel = $('panel'), cdEl = $('countdown'), bannerEl = $('banner'), popEl = $('pop');
let bannerT = 0, popT = 0;
function banner(t, sub = '', life = 1.4) {
  bannerEl.querySelector('.t').textContent = t;
  bannerEl.querySelector('.s').textContent = sub || '';
  bannerT = life;
}
function pop(text, color = '#ffffff') { popEl.textContent = text; popEl.style.color = color; popT = 1.0; }
function setAccent(pal) {
  const r = document.documentElement.style;
  r.setProperty('--accent', pal.theme === 'neon' ? pal.neonA : '#ffd21f');
  r.setProperty('--accent2', pal.theme === 'neon' ? pal.neonB : '#7dff8a');
}

// ---------- game state ----------
const input = new Input(canvas, (x, y) => ({ x, y }));
const sfx = new Sfx();
const radio = new Radio(sfx);
input.onFirstGesture = () => {
  const fresh = !sfx.ctx;
  sfx.init();
  if (fresh && settings.radio >= 0) radio.setStation(settings.radio);
};

const g = {
  state: 'title', mode: 'race', bikes: [], models: [], player: null,
  raceTime: 0, countdown: 0, lastCount: 4, position: 1, paused: false,
  slow: 0, shake: 0, results: null, menuSel: 0, menu: [], fov: 62, clock: 0,
};
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camInit = false;

function setup(mode, demo) {
  const track = new Track(TRACK_INDEX, LAPS, settings.style);
  if (!world || world.styleKey !== settings.style) {
    world = buildWorld(track);
    world.styleKey = settings.style;
    world.scene.add(points);
    setAccent(world.pal);
  } else {
    for (const m of g.models) world.scene.remove(m.bike, m.rider, m.shadow);
  }
  world.track = track;
  scene = world.scene;
  parts.length = 0;
  g.mode = demo ? 'demo' : mode;
  g.raceTime = 0; g.results = null; g.slow = 0; g.shake = 0; g.position = 1;
  const rng = mulberry32(Date.now() & 0xffff);
  g.bikes = [];
  if (demo) {
    for (let i = 0; i < 4; i++) g.bikes.push(new Bike(track, i, START_X - 20 - (i % 2) * 30, RIVAL_COLORS[i], { ai: makeAI(rng), capScale: 0.9 + rng() * 0.1 }));
    g.player = g.bikes[0];
  } else {
    g.player = new Bike(track, 1, START_X - 20, PLAYER_COLORS, { isPlayer: true });
    g.bikes.push(g.player);
    if (mode === 'race') {
      [[0, -20], [2, -20], [3, -20], [1, -60], [2, -60]].forEach(([lane, dx], i) => {
        g.bikes.push(new Bike(track, lane, START_X + dx, RIVAL_COLORS[i], { ai: makeAI(rng), capScale: 0.86 + rng() * 0.08 }));
      });
    }
  }
  g.models = g.bikes.map((b) => {
    const m = makeBikeModel(b.colors);
    attachRider(m);
    world.scene.add(m.bike, m.shadow);
    return m;
  });
  camInit = false;
}

function startRace(mode) {
  setup(mode, false);
  g.state = 'countdown';
  g.countdown = 3.999;
  g.lastCount = 4;
  g.paused = false;
  panel.classList.add('hidden');
  hud.classList.remove('hidden');
  $('h-posbox').classList.toggle('hidden', mode !== 'race');
  input.clear();
}

function toTitle() {
  setup('race', true);
  g.state = 'title';
  g.menuSel = 0;
  hud.classList.add('hidden');
  cdEl.textContent = '';
  showTitle();
  input.clear();
}

// ---------- menus ----------
function renderMenu(items) {
  g.menu = items;
  const el = $('p-menu');
  el.innerHTML = '';
  items.forEach((it, i) => {
    const d = document.createElement('div');
    d.className = 'item' + (i === g.menuSel ? ' sel' : '');
    d.textContent = it.label;
    d.dataset.i = i;
    d.addEventListener('mousedown', (e) => { e.stopPropagation(); input.onFirstGesture(); g.menuSel = i; activate(it, 1); });
    el.appendChild(d);
  });
}

function titleItems() {
  return [
    { id: 'race', label: 'RACE' },
    { id: 'time', label: 'TIME TRIAL' },
    { id: 'style', label: `STYLE  < ${settings.style === 'neon' ? 'NEON' : 'CLASSIC'} >`, lr: true },
    { id: '2d', label: 'BACK TO 2D GAME' },
  ];
}

function showTitle() {
  panel.classList.remove('hidden');
  $('p-sub').textContent = trackName(TRACK_INDEX, settings.style);
  const bt = getBest('time'), br = getBest('race');
  $('p-body').innerHTML = `BEST RACE ${fmtTime(br)} &nbsp; BEST TRIAL ${fmtTime(bt)}<br>QUALIFY ${fmtTime(world.track.def.qualify)}`;
  $('p-hint').innerHTML = input.isTouch
    ? 'GO / TURBO &middot; D-PAD &#9664; &#9654; = LANE &middot; &#9650; &#9660; = LEAN'
    : 'Z = GO &nbsp; X = TURBO &nbsp; &#8592; &#8594; = CHANGE LANE<br>&#8595; = LEAN BACK / WHEELIE &nbsp; &#8593; = LEAN FORWARD<br>HOLD &#8593; OR &#8595; IN THE AIR TO FLIP';
  renderMenu(titleItems());
}

function showResults() {
  const r = g.results;
  panel.classList.remove('hidden');
  $('p-sub').textContent = r.mode === 'race' ? 'RACE RESULT' : 'TIME TRIAL';
  let html = `TIME ${fmtTime(r.time)}`;
  if (r.mode === 'race') html = `<span class="${r.position === 1 ? 'good' : ''}">${ordinal(r.position)} PLACE</span><br>` + html;
  else html += `<br><span class="${r.qualified ? 'good' : 'bad'}">${r.qualified ? 'QUALIFIED!' : 'MISSED QUALIFYING'} (${fmtTime(world.track.def.qualify)})</span>`;
  html += `<br>${r.isBest ? '<span class="good">NEW BEST!</span>' : `BEST ${fmtTime(r.prev)}`}`;
  $('p-body').innerHTML = html;
  $('p-hint').textContent = '';
  g.menuSel = 0;
  renderMenu([{ id: 'retry', label: 'RETRY' }, { id: 'menu', label: 'MENU' }]);
}

function activate(it, dir) {
  sfx.select();
  if (it.id === 'race' || it.id === 'time') startRace(it.id);
  else if (it.id === 'style') {
    settings.style = settings.style === 'neon' ? 'classic' : 'neon';
    saveStyle();
    const sel = g.menuSel; toTitle(); g.menuSel = sel; renderMenu(titleItems());
  } else if (it.id === '2d') location.href = 'index.html';
  else if (it.id === 'retry') startRace(g.results.mode);
  else if (it.id === 'menu') toTitle();
}

function menuLogic() {
  const items = g.menu;
  if (!items.length) return;
  const up = input.consume('up'), down = input.consume('down');
  const left = input.consume('left'), right = input.consume('right');
  const ok = input.consume('go') + input.consume('start') + input.consume('turbo');
  const before = g.menuSel;
  if (up) g.menuSel = (g.menuSel + items.length - 1) % items.length;
  if (down) g.menuSel = (g.menuSel + 1) % items.length;
  if (before !== g.menuSel) { sfx.select(); renderMenu(items); }
  if ((left || right) && items[g.menuSel].lr) { activate(items[g.menuSel], right ? 1 : -1); return; }
  for (const t of input.consumeTaps()) {
    const el = document.elementFromPoint(t.x, t.y);
    const item = el && el.closest && el.closest('#p-menu .item');
    if (item) { g.menuSel = +item.dataset.i; activate(items[g.menuSel], 1); return; }
  }
  if (ok) activate(items[g.menuSel], 1);
}

// ---------- simulation ----------
let goPresses = 0;
const FLIP_WORDS = ['', '', 'DOUBLE ', 'TRIPLE ', 'QUAD '];

// Seen from behind: left/right change lane, down leans back, up leans forward.
function playerInput() {
  const r = input.state();
  return { go: r.go, turbo: r.turbo, up: r.right, down: r.left, left: r.down, right: r.up, goPressed: 0 };
}

function handleEvents(b) {
  const pal = world.pal;
  const z = laneZ(b.lane);
  const me = b.isPlayer && g.mode !== 'demo';
  for (const e of b.events) {
    switch (e.type) {
      case 'crash':
        if (me || Math.abs(b.x - g.player.x) < 300) sfx.crash();
        for (let i = 0; i < 24; i++) spawn(b.x, b.z + 3, z, (Math.random() - 0.3) * 120, Math.random() * 120, (Math.random() - 0.5) * 60, Math.random() < 0.5 ? pal.dirtLight : pal.dirtDark, 0.8);
        if (me) { pop('CRASH!', '#ff6b6b'); g.shake = 0.4; }
        break;
      case 'land':
        if (e.impact > 120) {
          if (me) { sfx.land(); g.shake = Math.max(g.shake, 0.15); }
          for (let i = 0; i < 8; i++) spawn(b.x - 6, b.z, z + (Math.random() - 0.5) * 8, -20 - Math.random() * 60, 20 + Math.random() * 40, (Math.random() - 0.5) * 40, pal.dirtLight, 0.5);
        }
        break;
      case 'flip':
        if (me) {
          const word = FLIP_WORDS[Math.min(4, e.n)] + (e.dir === 'back' ? 'BACKFLIP' : 'FRONTFLIP');
          banner(word + '!', 'ENGINE COOLED + BOOST', 1.3);
          sfx.flip();
          g.slow = 0.45; g.shake = 0.2;
          for (let i = 0; i < 20; i++) spawn(b.x, b.z + 12, z, (Math.random() - 0.5) * 160, Math.random() * 140, (Math.random() - 0.5) * 100, i % 2 ? pal.neonA || '#ffd21f' : pal.neonB || '#ffffff', 0.7);
        }
        break;
      case 'perfect': if (me) { sfx.perfect(); pop('NICE!', '#7dff8a'); } break;
      case 'bobble': if (me) { sfx.land(); pop('OOF', '#ffd21f'); } break;
      case 'overheat': if (me) { sfx.overheat(); pop('OVERHEAT!', '#ff3b30'); } break;
      case 'cool': if (me) { sfx.cool(); pop('COOL', '#38e8ff'); } break;
      case 'boost':
        if (me) { sfx.boost(); pop('BOOST!', '#38e8ff'); }
        for (let i = 0; i < 12; i++) spawn(b.x - 8, b.z + 2, z + (Math.random() - 0.5) * 10, -60 - Math.random() * 80, Math.random() * 50, (Math.random() - 0.5) * 30, '#38e8ff', 0.4);
        break;
      case 'mud':
        if (Math.random() < 0.3) spawn(b.x - 8, b.z + 2, z + (Math.random() - 0.5) * 8, -30 - Math.random() * 50, 40 + Math.random() * 60, (Math.random() - 0.5) * 40, pal.mud, 0.6);
        break;
      default:
    }
  }
  b.events.length = 0;
}

function collide() {
  const bs = g.bikes;
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      if (a.state === 'crash' || b.state === 'crash') continue;
      if (Math.abs(a.lane - b.lane) > 0.7 || Math.abs(a.z - b.z) > 8) continue;
      const [back, front] = a.x < b.x ? [a, b] : [b, a];
      const dx = front.x - back.x;
      if (dx > 18) continue;
      if (dx > 9) {
        if (back.v > front.v + 5) { back.crashNow(); front.v += 8; }
      } else {
        let dir = Math.sign(a.lane - b.lane);
        if (!dir) dir = a.lane < 1.5 ? -1 : 1;
        a.lane = clamp(a.lane + dir * 0.06, 0, 3);
        b.lane = clamp(b.lane - dir * 0.06, 0, 3);
      }
    }
  }
}

function finishRun() {
  const t = g.raceTime;
  const prev = getBest(g.mode);
  const r = { mode: g.mode, time: t, position: g.position, prev, isBest: prev == null || t < prev, qualified: t <= world.track.def.qualify };
  if (r.isBest) store.set(bestKey(g.mode), t.toFixed(3));
  sfx.finish();
  banner('FINISH!', g.mode === 'race' ? `${ordinal(g.position)} PLACE` : fmtTime(t), 2.5);
  g.results = r;
  g.resultsTimer = 0;
  g.state = 'finished';
  input.clear();
}

function step(dt) {
  g.clock += dt;
  g.shake = Math.max(0, g.shake - dt);
  if (g.state === 'countdown') {
    g.countdown -= dt;
    const c = Math.ceil(g.countdown);
    if (c !== g.lastCount) {
      g.lastCount = c;
      sfx.countdown(c === 0);
      cdEl.textContent = c > 0 ? String(c) : 'GO!';
      if (c === 0) { g.state = 'race'; setTimeout(() => { if (cdEl.textContent === 'GO!') cdEl.textContent = ''; }, 700); }
    }
    const pi = input.state();
    sfx.engine(true, (pi.go || pi.turbo) ? 90 : 10, pi.turbo);
    return;
  }
  if (g.state === 'race') g.raceTime += dt;
  const T = world.track;
  for (const b of g.bikes) {
    let inp;
    if (b.ai) inp = aiInput(b, T, g.bikes, dt);
    else { inp = playerInput(); inp.goPressed = goPresses; goPresses = 0; }
    b.update(dt, inp);
    if (!b.finished && b.x >= T.finishX) {
      b.finished = true;
      b.finishTime = g.raceTime;
      if (b.isPlayer && g.state === 'race') finishRun();
    }
    if (b.state === 'ride' && !b.air && b.v > 50 && Math.random() < 0.4 && Math.abs(b.x - g.player.x) < 500) {
      const pal = world.pal;
      spawn(b.x - 11, b.z + 1, laneZ(b.lane) + (Math.random() - 0.5) * 4, -10 - Math.random() * 30, 10 + Math.random() * 25, (Math.random() - 0.5) * 20, Math.random() < 0.5 ? pal.dirtLight : pal.line, 0.45);
    }
    if (b.state === 'overheat' && Math.random() < 0.5) spawn(b.x - 2, b.z + 14, laneZ(b.lane), -10 + Math.random() * 20, 30 + Math.random() * 20, (Math.random() - 0.5) * 10, Math.random() < 0.5 ? '#9a9a9a' : '#d0d0d0', 0.9);
    handleEvents(b);
  }
  collide();
  if (g.mode === 'race') {
    const p = g.player;
    g.position = 1 + g.bikes.filter((o) => o !== p && (o.finished ? (!p.finished || o.finishTime < p.finishTime) : (!p.finished && o.x > p.x))).length;
  }
  if (g.state === 'title' && g.bikes.every((b) => b.finished && b.x > T.finishX + 400)) toTitle();
  const p = g.player;
  if (g.state === 'title') sfx.engine(false, 0, false);
  else sfx.engine(p.state !== 'crash', p.v, p.turboOn);
}

// ---------- camera ----------
function updateCamera(dt) {
  const p = g.player, T = world.track;
  const crash = p.state === 'crash';
  const px = crash ? p.crash.x : p.x;
  const pz = crash ? p.crash.z : p.z;
  const lz = laneZ(p.lane);
  const sp = clamp(p.v / PHYS.V_PAD, 0, 1.2);
  const back = 58 + sp * 14;
  const cx = px - back;
  const ground = Math.max(T.height(cx), T.height(cx + 25), T.height(cx - 25));
  const want = new THREE.Vector3(cx, Math.max(pz + 22, ground + 14), lz * 0.55);
  const look = new THREE.Vector3(px + 46, pz + 9, lz * 0.8);
  if (!camInit) { camPos.copy(want); camLook.copy(look); camInit = true; }
  const ky = 1 - Math.exp(-dt * 5), kz = 1 - Math.exp(-dt * 6);
  camPos.x = want.x; // locked along the track so speed reads through the world
  camPos.y += (want.y - camPos.y) * ky;
  camPos.y = Math.max(camPos.y, T.height(camPos.x) + 8);
  camPos.z += (want.z - camPos.z) * kz;
  camLook.x = look.x;
  camLook.y += (look.y - camLook.y) * ky;
  camLook.z += (look.z - camLook.z) * kz;
  camera.position.copy(camPos);
  if (g.shake > 0) camera.position.add(new THREE.Vector3((Math.random() - 0.5) * 6 * g.shake, (Math.random() - 0.5) * 6 * g.shake, (Math.random() - 0.5) * 6 * g.shake));
  camera.lookAt(camLook);
  const fov = 60 + sp * 14 + (p.turboOn ? 4 : 0);
  g.fov += (fov - g.fov) * Math.min(1, dt * 3);
  // keep at least ~80 degrees of horizontal view on narrow / portrait screens
  const hMin = (80 * Math.PI) / 180;
  const vNeeded = (2 * Math.atan(Math.tan(hMin / 2) / camera.aspect) * 180) / Math.PI;
  camera.fov = Math.min(100, Math.max(g.fov, vNeeded));
  camera.updateProjectionMatrix();
  for (const [obj, ox, oy, oz] of world.follow) obj.position.set(camPos.x + ox, oy, camPos.z * 0 + oz);
  if (world.grid) world.grid.position.x = Math.round(camPos.x / 100) * 100;
}

// ---------- HUD update ----------
function updateHud(dt) {
  if (bannerT > 0) bannerT -= dt;
  bannerEl.style.opacity = bannerT > 0 ? String(Math.min(1, bannerT * 4)) : '0';
  if (popT > 0) {
    popT -= dt;
    popEl.style.opacity = String(Math.min(1, popT * 3));
    popEl.style.transform = `translateY(${-(1 - popT) * 30}px)`;
  } else popEl.style.opacity = '0';
  if (g.state === 'title') return;
  const p = g.player, T = world.track;
  const lap = clamp(Math.floor((p.x - START_X) / T.lapLength) + 1, 1, LAPS);
  $('h-lap').textContent = `${lap}/${LAPS}`;
  $('h-time').textContent = fmtTime(g.raceTime);
  $('h-pos').textContent = ordinal(g.position);
  $('h-speed').textContent = String(Math.round(p.v * 0.55));
  const te = $('h-temp');
  te.style.width = `${p.heat}%`;
  te.classList.toggle('hot', p.heat > 80 || p.state === 'overheat');
  $('h-prog').style.width = `${clamp((p.x - START_X) / (T.finishX - START_X), 0, 1) * 100}%`;
}

// ---------- main loop ----------
function frameLogic(dt) {
  if (input.consume('mute')) sfx.toggleMute();
  if (g.state === 'title') { menuLogic(); input.consume('pause'); return; }
  if (g.state === 'finished') {
    g.resultsTimer += dt;
    if (g.resultsTimer > 1.6 && panel.classList.contains('hidden')) showResults();
    if (!panel.classList.contains('hidden')) menuLogic();
    else input.clear();
    return;
  }
  if (input.consume('pause')) {
    g.paused = !g.paused;
    input.clear();
    if (g.paused) banner('PAUSED', input.isTouch ? 'TAP TO RESUME' : 'PRESS P OR ENTER', 9999);
    else bannerT = 0;
  }
  if (g.paused) {
    if (input.consume('start') || input.consumeTaps().length) { g.paused = false; bannerT = 0; }
    input.consume('go');
    return;
  }
  goPresses += input.consume('go');
  input.consume('start');
  input.consumeTaps();
}

const STEP = 1 / 120;
let last = performance.now();
let acc = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  frameLogic(dt);
  if (!g.paused) {
    const scale = g.slow > 0 ? 0.35 : 1;
    g.slow = Math.max(0, g.slow - dt);
    acc += dt * scale;
    while (acc >= STEP) { step(STEP); acc -= STEP; }
  } else sfx.engine(false, 0, false);
  g.bikes.forEach((b, i) => poseBike(g.models[i], b, dt));
  updateParticles(dt);
  updateCamera(dt);
  // hide bikes right in front of the lens (e.g. the start grid behind you)
  g.bikes.forEach((b, i) => {
    const m = g.models[i];
    const near = b !== g.player && m.bike.position.x < camPos.x + 26 && m.bike.position.x > camPos.x - 10 && Math.abs(m.bike.position.z - camPos.z) < 16;
    m.bike.visible = m.rider.visible = !near;
  });
  updateHud(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && (g.state === 'race' || g.state === 'countdown')) { g.paused = true; banner('PAUSED', 'PRESS P OR ENTER', 9999); }
});

toTitle();
requestAnimationFrame(frame);

// exposed for debugging / automated tests
window.__giggabike3d = { g, startRace, settings, camera, get world() { return world; } };
