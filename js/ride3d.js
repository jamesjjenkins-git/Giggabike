// Giggabike 2084: track 1 in full 3D with a third-person chase camera.
// The simulation (Track, Bike, CPU riders) is the same code the 2D game uses;
// this file only renders it with three.js and maps the controls to a view from behind.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Track, trackName } from './track.js';
import { Bike, aiInput, makeAI } from './bike.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { Radio } from './music.js';
import { PLAYER_COLORS, RIVAL_COLORS } from './sprites.js';
import { START_X, PHYS } from './config.js';
import { mulberry32, fmtTime, ordinal, clamp, hash } from './util.js';

const TRACK_INDEX = 0;
const LAPS = 2;
const LW = 18;               // lane width in world units (1 unit = 1 track px)
const HW = LW * 2;           // half the track width
const laneZ = (l) => (l - 1.5) * LW;

// The 2084 look: a megacity at night. Same fields as the 2D palettes, plus a few extras.
const PAL_2084 = {
  theme: '2084', night: true,
  skyStops: [[1, '#010006'], [0.55, '#060218'], [0.25, '#170838'], [0.09, '#3d0c5c'], [0.02, '#b0186e'], [0, '#ff2b8a']],
  dirt: ['#0b0e1e', '#0d1124'], dirtLight: '#2a3a6a', dirtDark: '#05060e', line: '#00f0ff',
  rampUp: '#22306a', rampFlat: '#18224e', rampDown: '#0e1434', rampWall: '#0b1028', rampFace: '#3a1450', rampEdge: '#00f0ff',
  mud: '#14052a', mudLight: '#8a3cff', kerb: ['#ff2bd6', '#0a0a18'],
  neonA: '#ff2bd6', neonB: '#00f0ff', neonC: '#ffe600',
  grass: '#04030a', palm: '#05040c', board: '#05040c', fence: '#00f0ff',
  windows: ['#00f0ff', '#ff2bd6', '#ffe600', '#8a5cff', '#ffffff'], skylineNear: '#05040d',
  stands: '#0f0c24', standsDark: '#07061a', roof: '#ff2bd6',
};
const STYLES = ['2084', 'neon', 'classic'];
const STYLE_NAMES = { 2084: '2084', neon: 'NEON', classic: 'CLASSIC' };
const BLOOM = { 2084: [0.62, 0.38, 0.82], neon: [0.55, 0.5, 0.6], classic: [0.18, 0.4, 0.9] }; // strength, radius, threshold

// ---------- settings ----------
const store = {
  get(k) { try { return localStorage.getItem('giggabike.' + k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('giggabike.' + k, v); } catch (e) { /* private mode */ } },
};
const shared = (() => { try { return JSON.parse(store.get('settings')) || {}; } catch (e) { return {}; } })();
const settings = {
  style: STYLES.includes(store.get('style3d')) ? store.get('style3d') : '2084', // kept apart from the 2D style
  radio: shared.radio ?? 0,
};
const bestKey = (mode) => `best3d.${mode}.${TRACK_INDEX}`;
const getBest = (mode) => { const v = parseFloat(store.get(bestKey(mode))); return isFinite(v) ? v : null; };
const is2084 = () => settings.style === '2084';
const displayName = () => (is2084() ? 'NEO COAST' : trackName(TRACK_INDEX, settings.style));

// ---------- three.js setup ----------
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1));
const camera = new THREE.PerspectiveCamera(62, 16 / 9, 2, 9000);
let scene = null;
let world = null; // everything built for the current track/style

// post-processing: bloom for anything bright, then chromatic aberration, vignette and scanlines
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(new THREE.Scene(), camera);
const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 1, 0.5, 0.5);
const lensPass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, amount: { value: 0.004 }, vignette: { value: 1.0 }, scan: { value: 0.0 }, time: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float amount, vignette, scan, time; varying vec2 vUv;
    void main() {
      vec2 c = vUv - 0.5; float d = dot(c, c);
      vec2 off = c * amount * (0.4 + d * 4.0);
      vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
      col *= 1.0 - vignette * smoothstep(0.12, 0.62, d);
      col *= 1.0 - scan * (0.5 + 0.5 * sin(vUv.y * 900.0 + time * 4.0));
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(lensPass);
composer.addPass(new OutputPass());

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  composer.setPixelRatio(renderer.getPixelRatio());
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));
resize();

const col = (c) => new THREE.Color(c);
const matCache = new Map();
function lambert(color, extra = {}) {
  const k = 'l' + color + JSON.stringify(extra);
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshLambertMaterial({ color, ...extra }));
  return matCache.get(k);
}
function basic(color, extra = {}) {
  const k = 'b' + color + JSON.stringify(extra);
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshBasicMaterial({ color, ...extra }));
  return matCache.get(k);
}
function metal(color, extra = {}) {
  const k = 'm' + color + JSON.stringify(extra);
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshStandardMaterial({ color, metalness: 0.7, roughness: 0.28, ...extra }));
  return matCache.get(k);
}
// a bright, glowing colour (picked up by the bloom pass)
const glow = (color, k = 1) => basic(color, { toneMapped: false, ...(k !== 1 ? { color: col(color).multiplyScalar(k) } : {}) });
const additive = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });

function canvasTex(w, h, draw, repeat = false) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return t;
}
const box = (w, h, d, mat, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
};

// ---------- world ----------
function skyDome(stops, radius) {
  const geo = new THREE.SphereGeometry(radius, 40, 24);
  const cols = [];
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = clamp(pos.getY(i) / radius / 0.6, 0, 1);
    let c = col(stops[stops.length - 1][1]);
    for (let k = 0; k < stops.length - 1; k++) {
      const [ta, ca] = stops[k], [tb, cb] = stops[k + 1];
      if (t <= ta && t >= tb) { c = col(cb).lerp(col(ca), (t - tb) / Math.max(1e-6, ta - tb)); break; }
    }
    cols.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  m.renderOrder = -10;
  return m;
}

function buildWorld(track) {
  matCache.clear();
  const style = settings.style;
  const pal = style === '2084' ? PAL_2084 : track.palette;
  const theme = style === '2084' ? '2084' : pal.theme === 'neon' ? 'neon' : 'classic';
  const s = new THREE.Scene();
  const W = { scene: s, pal, theme, neon: theme !== 'classic', is2084: theme === '2084', follow: [], anim: [] };
  const L0 = -600, L1 = track.finishX + 1600, LEN = L1 - L0, MID = (L0 + L1) / 2;
  W.L0 = L0; W.L1 = L1;

  // sky dome that follows the camera
  const stops = W.is2084 ? pal.skyStops : W.neon
    ? pal.skyBands.map((b, i, a) => [1 - i / (a.length - 1), b[2]])
    : [[1, pal.sky[0]], [0.35, pal.sky[1]], [0, pal.sky[2]]];
  const horizon = col(stops[stops.length - 1][1]);
  const sky = skyDome(stops, 6000);
  s.add(sky);
  W.follow.push([sky, 0, 0, 0]);

  if (W.is2084) build2084Sky(W);
  else {
    // sun straight ahead
    const sunTex = canvasTex(256, 256, (c, w, h) => {
      const gr = c.createLinearGradient(0, 0, 0, h);
      gr.addColorStop(0, W.neon ? pal.sunTop || '#ffe66d' : '#fffbe0');
      gr.addColorStop(1, W.neon ? pal.sunBot || '#ff3d8b' : '#ffe48a');
      c.fillStyle = gr;
      c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2); c.fill();
      if (W.neon && pal.sunset) {
        c.globalCompositeOperation = 'destination-out';
        for (let i = 0; i < 7; i++) { const y = h * 0.55 + i * i * 2.2 + i * 6; c.fillRect(0, y, w, 2 + i * 1.3); }
      }
    });
    const sun = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: sunTex, transparent: true, fog: false, depthWrite: false }));
    sun.rotation.y = -Math.PI / 2;
    sun.scale.setScalar(W.neon && pal.sunset ? 1500 : 500);
    sun.renderOrder = -9;
    s.add(sun);
    W.follow.push([sun, 4400, W.neon && pal.sunset ? 380 : 1500, -300]);
  }

  s.fog = W.is2084 ? new THREE.Fog('#12052c', 260, 3200) : new THREE.Fog(horizon, 300, W.neon ? 2600 : 3000);

  // lights
  if (W.is2084) {
    s.add(new THREE.HemisphereLight('#7a8cff', '#200030', 1.1));
    const dl = new THREE.DirectionalLight('#c8d4ff', 1.4);
    dl.position.set(-1, 2.2, 0.6);
    s.add(dl);
    const rim = new THREE.DirectionalLight('#ff2bd6', 1.2);
    rim.position.set(1, 0.6, -1);
    s.add(rim);
  } else {
    s.add(new THREE.HemisphereLight(W.neon ? '#ffd0f0' : '#ffffff', W.neon ? '#3a1050' : '#557744', W.neon ? 1.6 : 1.5));
    const dl = new THREE.DirectionalLight(W.neon ? '#ffd9c0' : '#ffffff', 1.6);
    dl.position.set(-1, 2.2, 0.6);
    s.add(dl);
  }

  // ground either side of the track
  const groundCol = W.is2084 ? pal.grass : W.neon ? (pal.sunset ? '#4a1d4f' : '#0a0618') : pal.grass;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(LEN + 9000, 10000), lambert(groundCol));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(MID, -4, 0);
  s.add(ground);
  if (W.neon) {
    const gc = W.is2084 ? '#3a1a8a' : pal.neonB;
    const grid = new THREE.GridHelper(6000, W.is2084 ? 120 : 60, gc, gc);
    grid.material.transparent = true;
    grid.material.opacity = W.is2084 ? 0.55 : 0.35;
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

  buildTrackSurface(W, track, LEN, MID);
  buildRamps(W, track);
  buildDecals(W, track);
  buildLines(W, track);
  if (W.is2084) build2084City(W, track, L0, L1);
  else buildScenery(W, track, L0, L1);
  buildStands(W, track);
  buildBoards(W, track);

  if (W.is2084) {
    // reflections: an environment map rendered from a little neon scene
    const env = new THREE.Scene();
    env.add(skyDome(pal.skyStops, 100));
    const panels = [[pal.neonA, 0, 20, 60], [pal.neonB, Math.PI, 14, 60], [pal.neonC, Math.PI / 2, 8, 40], ['#8a5cff', -Math.PI / 2, 26, 50]];
    for (const [c, a, y, w] of panels) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, 10), new THREE.MeshBasicMaterial({ color: col(c).multiplyScalar(3), side: THREE.DoubleSide }));
      p.position.set(Math.cos(a) * 70, y, Math.sin(a) * 70);
      p.lookAt(0, y, 0);
      env.add(p);
    }
    const pm = new THREE.PMREMGenerator(renderer);
    s.environment = pm.fromScene(env, 0.02).texture;
    pm.dispose();
  }
  return W;
}

function buildTrackSurface(W, track, LEN, MID) {
  const pal = W.pal, s = W.scene;
  if (W.is2084) {
    // dark glossy deck; the lane lines and a faint hex grid glow on their own
    const base = canvasTex(256, 256, (c, w, h) => {
      c.fillStyle = pal.dirt[0]; c.fillRect(0, 0, w, h);
      const rng = mulberry32(5);
      for (let i = 0; i < 500; i++) { c.fillStyle = rng() < 0.5 ? '#141a36' : '#070912'; c.globalAlpha = 0.5; c.fillRect(rng() * w, rng() * h, 2 + rng() * 6, 1 + rng() * 2); }
      c.globalAlpha = 1;
    }, true);
    const glowMap = canvasTex(256, 256, (c, w, h) => {
      c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
      c.strokeStyle = '#1a2a66'; c.lineWidth = 1.5;
      const r = 16;
      for (let y = 0; y < h + r; y += r * 1.5) {
        for (let x = 0; x < w + r; x += r * Math.sqrt(3)) {
          const ox = (Math.round(y / (r * 1.5)) % 2) * (r * Math.sqrt(3)) / 2;
          c.beginPath();
          for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + (k * Math.PI) / 3; c.lineTo(x + ox + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9); }
          c.closePath(); c.stroke();
        }
      }
      c.fillStyle = pal.line;
      for (const yy of [h / 4, h / 2, (3 * h) / 4]) for (let x = 0; x < w; x += 64) c.fillRect(x, yy - 2.5, 40, 5);
    }, true);
    for (const t of [base, glowMap]) t.repeat.set(LEN / 128, 1);
    const mat = new THREE.MeshStandardMaterial({
      map: base, emissiveMap: glowMap, emissive: col('#ffffff'), emissiveIntensity: 0.85,
      metalness: 0.65, roughness: 0.32, envMapIntensity: 0.9,
    });
    const deck = new THREE.Mesh(new THREE.PlaneGeometry(LEN, HW * 2), mat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(MID, 0, 0);
    s.add(deck);
    // light strips along the edges and glass barriers with glowing caps
    for (const side of [-1, 1]) {
      s.add(box(LEN, 0.5, 1.6, glow(side < 0 ? pal.neonA : pal.neonB, 1.6), MID, 0.3, side * (HW + 0.8)));
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(LEN, 9), additive(side < 0 ? pal.neonA : pal.neonB, 0.07));
      glass.position.set(MID, 4.5, side * (HW + 9));
      s.add(glass);
      s.add(box(LEN, 0.6, 0.6, glow(side < 0 ? pal.neonA : pal.neonB, 2), MID, 9, side * (HW + 9)));
      s.add(box(LEN, 0.4, 0.4, glow(side < 0 ? pal.neonA : pal.neonB, 1.2), MID, 1, side * (HW + 9)));
    }
    // holographic arches over the track
    const arcGeo = new THREE.TorusGeometry(HW + 36, 0.9, 8, 64, Math.PI);
    const n = Math.floor((track.finishX - START_X) / 420);
    for (let i = 1; i < n; i++) {
      const x = START_X + i * 420;
      const a = new THREE.Mesh(arcGeo, glow(i % 2 ? pal.neonA : pal.neonB, 2.2));
      a.rotation.y = Math.PI / 2;
      a.position.set(x, track.height(x), 0);
      s.add(a);
      const halo = new THREE.Mesh(new THREE.TorusGeometry(HW + 36, 3.2, 8, 64, Math.PI), additive(i % 2 ? pal.neonA : pal.neonB, 0.12));
      halo.rotation.y = Math.PI / 2;
      halo.position.copy(a.position);
      s.add(halo);
    }
    return;
  }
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

  const kerbTex = canvasTex(64, 8, (c, w, h) => {
    c.fillStyle = pal.kerb[0]; c.fillRect(0, 0, w / 2, h);
    c.fillStyle = pal.kerb[1]; c.fillRect(w / 2, 0, w / 2, h);
  }, true);
  kerbTex.repeat.set(LEN / 32, 1);
  const kerbMat = new THREE.MeshLambertMaterial({ map: kerbTex });
  for (const z of [-HW - 2.5, HW + 2.5]) s.add(box(LEN, 1.6, 5, kerbMat, MID, 0.8, z));
  const railMatA = W.neon ? basic(pal.neonA) : lambert(pal.fence || '#f4f4f4');
  const railMatB = W.neon ? basic(pal.neonB) : lambert(pal.fence || '#f4f4f4');
  s.add(box(LEN, 1, 1, railMatA, MID, 7, -HW - 12));
  s.add(box(LEN, 1, 1, railMatB, MID, 7, HW + 12));
  if (!W.neon) {
    s.add(box(LEN, 1, 1, railMatA, MID, 3.5, -HW - 12));
    s.add(box(LEN, 1, 1, railMatB, MID, 3.5, HW + 12));
  }
  const nPost = Math.ceil(LEN / 40) * 2;
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(1.2, 8, 1.2), lambert(W.neon ? '#1a0b2e' : '#d8d8d8'), nPost);
  const m4 = new THREE.Matrix4();
  let pi = 0;
  for (let x = W.L0; x < W.L1 && pi < nPost - 1; x += 40) {
    m4.makeTranslation(x, 4, -HW - 12); posts.setMatrixAt(pi++, m4);
    m4.makeTranslation(x, 4, HW + 12); posts.setMatrixAt(pi++, m4);
  }
  posts.count = pi;
  s.add(posts);
}

function buildRamps(W, track) {
  const pal = W.pal;
  const sideMat = W.is2084 ? metal(pal.rampWall, { side: THREE.DoubleSide }) : lambert(pal.rampWall, { side: THREE.DoubleSide });
  const surfMat = W.is2084
    ? new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, metalness: 0.55, roughness: 0.3 })
    : new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const edgeMat = W.is2084 ? glow(pal.rampEdge, 2) : W.neon ? basic(pal.rampEdge || pal.neonB) : lambert('#ffffff');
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
      // 2084: chevron light strips across the up-slopes
      if (W.is2084 && hb > ha + 0.5 && xb - xa > 6) {
        for (let k = 1; k < 4; k++) {
          const t = k / 4;
          const s2 = box(1.2, 0.3, HW * 2, glow(pal.neonA, 1.4), xa + (xb - xa) * t, ha + (hb - ha) * t + 0.3, 0);
          s2.rotation.z = Math.atan2(hb - ha, xb - xa);
          W.scene.add(s2);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    W.scene.add(new THREE.Mesh(geo, surfMat));
    // stripe across the lip so jumps read from a distance
    const top = r.pts.reduce((a, p) => (p[1] > a[1] ? p : a), r.pts[0]);
    if (top[1] > 10) W.scene.add(box(1.5, 0.6, HW * 2, W.is2084 ? glow(pal.neonC, 1.8) : W.neon ? basic(pal.rampEdge || pal.neonB) : lambert('#ffffff'), top[0], top[1] + 0.3, 0));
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
      c.fillStyle = pal.mudLight; c.globalAlpha = W.is2084 ? 0.35 : 0.5;
      c.beginPath(); c.ellipse(rng() * w, rng() * h, 3 + rng() * 9, 2 + rng() * 4, 0, 0, Math.PI * 2); c.fill();
    }
  }, true);
  const deco = { polygonOffset: true, polygonOffsetFactor: -2 };
  const bright = W.is2084 ? { toneMapped: false } : {};
  const mats = {
    arrow: new THREE.MeshBasicMaterial({ map: chevrons('#ffd21f', '#ff7a00'), ...deco, ...bright }),
    boost: new THREE.MeshBasicMaterial({ map: chevrons('#38e8ff', '#ffffff'), ...deco, ...bright }),
  };
  if (W.is2084) { mats.arrow.color = col('#ffffff').multiplyScalar(1.5); mats.boost.color = col('#ffffff').multiplyScalar(1.6); }
  for (const d of track.decals) {
    for (const lane of d.lanes) {
      const w = d.x1 - d.x0;
      let mat = mats[d.t];
      if (d.t === 'mud') {
        const t = mudTex.clone(); t.needsUpdate = true; t.repeat.set(w / 60, 1);
        mat = W.is2084
          ? new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: col('#ffffff'), emissiveIntensity: 0.6, roughness: 0.05, metalness: 0.3, ...deco })
          : new THREE.MeshLambertMaterial({ map: t, ...deco });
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
  return canvasTex(64, 64, (c) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      c.fillStyle = (x + y) % 2 ? '#111' : '#fff';
      c.fillRect(x * 8, y * 8, 8, 8);
    }
  }, true);
}

function textTex(lines, bg, fg, glowCol, transparent = false) {
  return canvasTex(512, 160, (c, w, h) => {
    if (!transparent) { c.fillStyle = bg; c.fillRect(0, 0, w, h); }
    c.strokeStyle = glowCol; c.lineWidth = 6; c.strokeRect(6, 6, w - 12, h - 12);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = glowCol; c.shadowBlur = 18;
    c.fillStyle = fg;
    c.font = "64px 'Orbitron', 'Russo One', Impact, sans-serif";
    c.fillText(lines[0], w / 2, h * 0.42);
    if (lines[1]) { c.font = "28px 'Chakra Petch', sans-serif"; c.fillText(lines[1], w / 2, h * 0.78); }
    if (transparent) {
      c.globalAlpha = 0.25; c.fillStyle = glowCol;
      for (let y = 0; y < h; y += 4) c.fillRect(0, y, w, 1);
    }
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
    const postMat = W.is2084 ? glow(pal.neonB, 1.6) : W.neon ? basic(pal.neonB) : lambert('#e8e8e8');
    W.scene.add(box(3, 50, 3, postMat, x, 25, -HW - 8));
    W.scene.add(box(3, 50, 3, postMat, x, 25, HW + 8));
    const signMat = new THREE.MeshBasicMaterial({ map: textTex([label], W.neon ? '#12061f' : '#1f4fd8', '#ffffff', W.neon ? pal.neonA : '#ffd21f'), toneMapped: !W.is2084 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2 + 20, 14), signMat);
    sign.rotation.y = -Math.PI / 2;
    sign.position.set(x - 1.6, 50, 0);
    W.scene.add(sign);
    const back = sign.clone(); back.rotation.y = Math.PI / 2; back.position.x = x + 1.6;
    W.scene.add(back);
  }
}

// palm trees / hills (neon and classic)
function buildScenery(W, track, L0, L1) {
  const pal = W.pal, neon = W.neon;
  const rng = mulberry32(77);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const palms = [];
  for (let x = L0; x < L1; x += 70 + rng() * 90) {
    for (const side of [-1, 1]) {
      if (rng() < 0.35) continue;
      palms.push([x + rng() * 30, side * (HW + 40 + rng() * 140), 0.8 + rng() * 0.6, rng() * 6.28]);
    }
  }
  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(1.6, 2.6, 60, 6), lambert(neon ? pal.palm : '#8a5a2b'), palms.length);
  const leafGeo = new THREE.BoxGeometry(34, 1.2, 7);
  leafGeo.translate(17, 0, 0);
  const leaves = new THREE.InstancedMesh(leafGeo, lambert(neon ? pal.palm : '#2f8a3a'), palms.length * 7);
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
    const blds = [];
    for (let x = L0 - 800; x < L1 + 1500; x += 50 + rng() * 60) blds.push([x, 700 + rng() * 900, 40 + rng() * 50, 80 + rng() * rng() * 420, 40 + rng() * 60]);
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
    const hills = [];
    for (let x = L0 - 1000; x < L1 + 2000; x += 160 + rng() * 200) {
      for (const side of [-1, 1]) hills.push([x, side * (900 + rng() * 1400), 200 + rng() * 300, 80 + rng() * 220]);
    }
    const hMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), lambert(pal.hills), hills.length);
    hills.forEach(([x, z, r, h], i) => { m4.compose(p.set(x, -4, z), q.identity(), sc.set(r, h, r)); hMesh.setMatrixAt(i, m4); });
    W.scene.add(hMesh);
  }
}

// ---------- 2084: sky and megacity ----------
function build2084Sky(W) {
  const pal = W.pal, s = W.scene;
  // stars
  const rng = mulberry32(2084);
  const sp = [];
  for (let i = 0; i < 1800; i++) {
    const u = rng() * Math.PI * 2, v = 0.06 + rng() * 0.94;
    const r = 5400;
    sp.push(Math.cos(u) * Math.sqrt(1 - v * v) * r, v * r, Math.sin(u) * Math.sqrt(1 - v * v) * r);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: '#cfd8ff', size: 1.6, sizeAttenuation: false, fog: false, depthWrite: false }));
  stars.renderOrder = -9;
  s.add(stars);
  W.follow.push([stars, 0, 0, 0]);

  // a huge ringed planet hanging over the city
  const planetTex = canvasTex(512, 256, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#ffb3f2'); gr.addColorStop(0.35, '#b04cff'); gr.addColorStop(0.7, '#4a1a9a'); gr.addColorStop(1, '#14063a');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
    const r2 = mulberry32(3);
    for (let i = 0; i < 40; i++) { c.globalAlpha = 0.15; c.fillStyle = r2() < 0.5 ? '#ffffff' : '#2a0a5a'; c.fillRect(0, r2() * h, w, 2 + r2() * 8); }
  });
  const planet = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(520, 48, 32), new THREE.MeshBasicMaterial({ map: planetTex, fog: false }));
  // light it from one side by darkening the far half with a shadow sphere
  const shade = new THREE.Mesh(new THREE.SphereGeometry(523, 48, 32), new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.6, fog: false, side: THREE.FrontSide }));
  shade.scale.set(1, 1, 1);
  shade.position.set(-90, -40, 60);
  const ringTex = canvasTex(512, 16, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, w, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.2, 'rgba(0,240,255,0.55)'); gr.addColorStop(0.45, 'rgba(255,43,214,0.35)');
    gr.addColorStop(0.6, 'rgba(255,230,0,0.25)'); gr.addColorStop(0.8, 'rgba(0,240,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
  });
  const ringGeo = new THREE.RingGeometry(640, 1150, 96, 1);
  // map the ring texture radially
  const rp = ringGeo.attributes.position, uv = ringGeo.attributes.uv;
  for (let i = 0; i < rp.count; i++) { const d = Math.hypot(rp.getX(i), rp.getY(i)); uv.setXY(i, (d - 640) / 510, 0.5); }
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: ringTex, transparent: true, side: THREE.DoubleSide, fog: false, depthWrite: false, blending: THREE.AdditiveBlending }));
  ring.rotation.set(Math.PI / 2 - 0.35, 0.25, 0);
  planet.add(body, ring);
  planet.renderOrder = -8;
  body.renderOrder = -8; ring.renderOrder = -7;
  s.add(planet);
  W.follow.push([planet, 4600, 1500, -1900]);
  W.anim.push((t) => { body.rotation.y = t * 0.01; });

  // horizon glow band
  const bandTex = canvasTex(4, 128, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, 'rgba(255,43,138,0)'); gr.addColorStop(0.75, 'rgba(255,43,138,0.55)'); gr.addColorStop(1, 'rgba(255,200,120,0.9)');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
  });
  const band = new THREE.Mesh(new THREE.CylinderGeometry(5200, 5200, 700, 48, 1, true), new THREE.MeshBasicMaterial({ map: bandTex, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false, blending: THREE.AdditiveBlending }));
  band.renderOrder = -9;
  s.add(band);
  W.follow.push([band, 0, 340, 0]);
}

function build2084City(W, track, L0, L1) {
  const pal = W.pal, s = W.scene;
  const rng = mulberry32(84);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();

  // light pylons along both sides (instead of palms)
  const pyl = [];
  for (let x = L0; x < L1; x += 90) for (const side of [-1, 1]) pyl.push([x + (side > 0 ? 45 : 0), side * (HW + 22)]);
  const pole = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 70, 2), metal('#20243a'), pyl.length);
  const lampA = new THREE.InstancedMesh(new THREE.BoxGeometry(2.6, 14, 2.6), glow(pal.neonA, 2), pyl.length);
  const lampB = new THREE.InstancedMesh(new THREE.BoxGeometry(2.6, 14, 2.6), glow(pal.neonB, 2), pyl.length);
  let na = 0, nb = 0;
  pyl.forEach(([x, z], i) => {
    m4.makeTranslation(x, 35, z); pole.setMatrixAt(i, m4);
    m4.makeTranslation(x, 72, z);
    if (z < 0) lampA.setMatrixAt(na++, m4); else lampB.setMatrixAt(nb++, m4);
  });
  lampA.count = na; lampB.count = nb;
  s.add(pole, lampA, lampB);

  // skyscrapers: near ring of mid-rises and a far ring of towers, both sides
  const winTex = canvasTex(128, 256, (c, w, h) => {
    c.fillStyle = '#05040d'; c.fillRect(0, 0, w, h);
    for (let y = 3; y < h; y += 6) for (let x = 3; x < w; x += 6) {
      if (rng() < 0.28) { c.fillStyle = pal.windows[Math.floor(rng() * pal.windows.length)]; c.globalAlpha = 0.5 + rng() * 0.5; c.fillRect(x, y, 3, 3); }
    }
    c.globalAlpha = 1;
    // a few glowing horizontal bands
    for (let i = 0; i < 4; i++) { c.fillStyle = rng() < 0.5 ? pal.neonA : pal.neonB; c.fillRect(0, Math.floor(rng() * h), w, 2); }
  }, true);
  const bMat = new THREE.MeshStandardMaterial({ color: '#0a0b1a', metalness: 0.8, roughness: 0.35, emissiveMap: winTex, emissive: col('#ffffff'), emissiveIntensity: 1.0 });
  const blds = [];
  for (let x = L0 - 1200; x < L1 + 1800; x += 40 + rng() * 50) {
    for (const side of [-1, 1]) {
      const far = rng() < 0.5;
      const dist = far ? 700 + rng() * 1300 : 170 + rng() * 380;
      const h = far ? 250 + rng() * rng() * 1300 : 60 + rng() * rng() * 420;
      const w = far ? 60 + rng() * 90 : 35 + rng() * 45;
      blds.push([x, side * dist, w, h, w * (0.7 + rng() * 0.6)]);
    }
  }
  const bMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bMat, blds.length);
  blds.forEach(([x, z, w, h, d], i) => { m4.compose(p.set(x, h / 2 - 4, z), q.identity(), sc.set(w, h, d)); bMesh.setMatrixAt(i, m4); });
  s.add(bMesh);

  // neon edge strips, rooftop beacons and spires
  const edges = [pal.neonA, pal.neonB, '#8a5cff'].map((c) => new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), glow(c, 1.8), 400));
  const ec = [0, 0, 0];
  const beacons = new THREE.InstancedMesh(new THREE.SphereGeometry(3, 8, 6), glow('#ff2040', 3), blds.length);
  const spires = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.4, 1.6, 1, 6), metal('#30344a'), blds.length);
  let nbc = 0, nsp = 0;
  blds.forEach(([x, z, w, h, d], i) => {
    const r1 = hash(i * 17 + 3);
    if (r1 < 0.45) {
      const k = i % 3;
      if (ec[k] < 400) {
        const zz = z + (z > 0 ? -d / 2 - 0.6 : d / 2 + 0.6);
        m4.compose(p.set(x - w / 2, h / 2, zz), q.identity(), sc.set(1.4, h, 1.4));
        edges[k].setMatrixAt(ec[k]++, m4);
      }
    }
    if (h > 300) {
      const sh = 30 + hash(i) * 90;
      m4.compose(p.set(x, h - 4 + sh / 2, z), q.identity(), sc.set(1, sh, 1));
      spires.setMatrixAt(nsp++, m4);
      m4.compose(p.set(x, h - 4 + sh, z), q.identity(), sc.set(1, 1, 1));
      beacons.setMatrixAt(nbc++, m4);
    }
  });
  edges.forEach((e, k) => { e.count = ec[k]; s.add(e); });
  beacons.count = nbc; spires.count = nsp;
  s.add(beacons, spires);
  W.anim.push((t) => { beacons.material.color.setScalar(1).multiplyScalar(0.6 + 2.6 * (0.5 + 0.5 * Math.sin(t * 3))).multiply(col('#ff2040')); });

  // floating holograms above the track sides
  const holos = [['GIGGABIKE', '2084'], ['NEO COAST', 'GRAND PRIX'], ['TURBO', 'WATCH THE TEMP'], ['FLIP IT', 'HOLD IN THE AIR'], ['SYNTH CORP', 'TOMORROW TODAY']];
  let hi = 0;
  for (let x = START_X + 350; x < track.finishX + 400; x += 520) {
    const [a, b] = holos[hi % holos.length];
    const c = hi % 2 ? pal.neonA : pal.neonB;
    const mat = new THREE.MeshBasicMaterial({ map: textTex([a, b], '#000', '#ffffff', c, true), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const hp = new THREE.Mesh(new THREE.PlaneGeometry(120, 38), mat);
    const side = hi % 2 ? -1 : 1;
    const baseY = 70 + (hi % 3) * 18;
    hp.position.set(x, baseY, side * (HW + 70));
    hp.rotation.y = -Math.PI / 2 + side * -0.45;
    s.add(hp);
    const beam = new THREE.Mesh(new THREE.ConeGeometry(30, baseY, 16, 1, true), additive(c, 0.05));
    beam.position.set(x, baseY / 2, side * (HW + 70));
    s.add(beam);
    const ph = hi * 1.7;
    W.anim.push((t) => {
      hp.position.y = baseY + Math.sin(t * 1.2 + ph) * 3;
      mat.opacity = 0.75 + 0.25 * Math.sin(t * 17 + ph) * Math.sin(t * 5.3 + ph);
    });
    hi++;
  }

  // flying traffic in lanes above the city
  const N = 140;
  const cars = [];
  for (let i = 0; i < N; i++) {
    const dir = rng() < 0.5 ? 1 : -1;
    const side = rng() < 0.5 ? -1 : 1;
    cars.push({ x: rng() * 5000, y: 90 + Math.floor(rng() * 6) * 45, z: side * (220 + rng() * 900), v: dir * (160 + rng() * 260), dir });
  }
  const carBody = new THREE.InstancedMesh(new THREE.BoxGeometry(16, 4, 7), metal('#1a1d30'), N);
  const tail = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 7.4), glow('#ff2040', 2.5), N);
  const head = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1.6, 6), glow('#e8f6ff', 2.5), N);
  const under = new THREE.InstancedMesh(new THREE.BoxGeometry(12, 0.5, 5), glow(pal.neonB, 1.5), N);
  for (const m of [carBody, tail, head, under]) { m.frustumCulled = false; s.add(m); }
  W.anim.push((t, dt, camX) => {
    cars.forEach((c, i) => {
      c.x += c.v * dt;
      const span = 5000;
      let rx = ((c.x - camX + span / 2) % span + span) % span - span / 2 + camX;
      const bob = Math.sin(t * 2 + i) * 1.5;
      m4.makeTranslation(rx, c.y + bob, c.z); carBody.setMatrixAt(i, m4);
      m4.makeTranslation(rx - c.dir * 8.2, c.y + bob, c.z); tail.setMatrixAt(i, m4);
      m4.makeTranslation(rx + c.dir * 8.2, c.y + bob, c.z); head.setMatrixAt(i, m4);
      m4.makeTranslation(rx, c.y + bob - 2.3, c.z); under.setMatrixAt(i, m4);
    });
    for (const m of [carBody, tail, head, under]) m.instanceMatrix.needsUpdate = true;
  });
}

// grandstands by the start and finish, on the right
function buildStands(W, track) {
  const pal = W.pal;
  const standMat = W.is2084 ? metal(pal.stands) : lambert(W.neon ? '#2a1446' : pal.stands);
  const standDark = W.is2084 ? metal(pal.standsDark) : lambert(W.neon ? '#12061f' : pal.standsDark);
  const crowd = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 4, 2.4), W.is2084 ? new THREE.MeshBasicMaterial({ toneMapped: false }) : new THREE.MeshLambertMaterial(), 600);
  let ci = 0;
  const m4 = new THREE.Matrix4();
  const crowdCols = W.neon ? [pal.neonA, pal.neonB, pal.neonC, '#ffffff'] : ['#e04848', '#ffd21f', '#1f4fd8', '#ffffff', '#5fd13b'];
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
    W.scene.add(box(330, 3, 80, W.is2084 ? glow(pal.neonA, 1.3) : lambert(W.neon ? pal.neonA : pal.roof), sx + 160, 62, HW + 60));
  }
  crowd.count = ci;
  W.scene.add(crowd);
}

function buildBoards(W, track) {
  if (W.is2084) return; // 2084 has floating holograms instead
  const pal = W.pal, neon = W.neon;
  const boards = [['GIGGABIKE', 'GO GO GO'], [displayName(), '3D'], ['TURBO', 'WATCH THE TEMP'], ['FLIP IT', 'HOLD IN THE AIR']];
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
function makeBikeModel(c, W) {
  const fx = W.is2084;
  const bike = new THREE.Group();
  const tyre = fx ? metal('#0c0c12', { roughness: 0.6 }) : lambert('#1b1b1b');
  const steel = fx ? metal('#9aa0b8') : lambert('#9aa0aa');
  const wheels = [];
  for (const x of [-10, 10]) {
    const w = new THREE.Group();
    w.add(new THREE.Mesh(new THREE.TorusGeometry(4.8, 1.7, 10, 24), tyre));
    if (fx) {
      // light-cycle rims
      w.add(new THREE.Mesh(new THREE.TorusGeometry(4.8, 0.45, 6, 32), glow(c.frame, 2.4)));
      w.add(new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.35, 6, 24), glow(c.frame, 1.6)));
      for (let k = 0; k < 3; k++) { const sp = box(0.5, 8.6, 0.5, glow(c.frame, 1.3)); sp.rotation.z = (k * Math.PI) / 3; w.add(sp); }
    } else {
      w.add(box(1.2, 8, 1.2, steel));
      w.add(box(8, 1.2, 1.2, steel));
    }
    w.position.set(x, 5.5, 0);
    bike.add(w);
    wheels.push(w);
  }
  const frame = fx ? metal(c.frame, { metalness: 0.5, roughness: 0.22 }) : lambert(c.frame);
  const frameDark = fx ? metal(c.frameDark, { metalness: 0.6, roughness: 0.3 }) : lambert(c.frameDark);
  bike.add(box(11, 1.6, 2.4, frameDark, -5, 7.5, 0));               // swingarm
  bike.add(box(13, 5, 5, frame, 0.5, 11.5, 0));                     // body
  bike.add(box(7, 3, 6, frameDark, 3, 14.5, 0));                    // tank
  bike.add(box(10, 1.8, 4.6, fx ? metal('#111', { roughness: 0.6 }) : lambert('#1d1d1d'), -5, 14.6, 0)); // seat
  bike.add(box(6, 1, 3.6, frame, -12, 12.5, 0));                    // rear fender
  bike.add(box(6, 1, 3.6, frame, 11.5, 12, 0));                     // front fender
  bike.add(box(4, 5, 0.5, fx ? glow('#ffffff', 1.2) : lambert('#ffffff'), 8.5, 15, 0)); // number plate
  for (const z of [-2.4, 2.4]) {
    const fork = box(1.4, 12, 1.4, steel, 9, 11, z);
    fork.rotation.z = 0.32;
    bike.add(fork);
  }
  bike.add(box(1.2, 1.2, 11, fx ? metal('#222') : lambert('#222'), 7, 18, 0)); // bars
  bike.add(box(3, 2, 2, fx ? metal('#555') : lambert('#555'), -2, 7, 3));     // exhaust
  if (fx) {
    bike.add(box(14, 0.6, 5.4, glow(c.frame, 2), 0.5, 8.9, 0));      // underglow strip
    bike.add(box(0.6, 1.4, 4, glow('#ff2040', 3), -15, 12.6, 0));    // tail light
    bike.add(box(0.6, 1.6, 3, glow('#e8f6ff', 3), 11.2, 16.5, 0));   // headlight
    bike.add(box(3, 0.8, 0.8, glow(c.frame, 2.5), -3.5, 7, 3.2));    // exhaust glow
  }
  // rider: pivot at the hips so a crash tumbles nicely
  const rider = new THREE.Group();
  const inner = new THREE.Group();
  rider.add(inner);
  inner.position.y = -16;
  const jersey = fx ? metal(c.jersey, { metalness: 0.3, roughness: 0.45 }) : lambert(c.jersey);
  const pants = fx ? metal(c.pants, { metalness: 0.3, roughness: 0.5 }) : lambert(c.pants);
  for (const z of [-3, 3]) {
    inner.add(box(9, 3, 2.6, pants, -1.5, 15.5, z));
    const shin = box(2.6, 8, 2.6, pants, 2.5, 11, z);
    shin.rotation.z = -0.25;
    inner.add(shin);
    inner.add(box(4, 2, 3, fx ? metal('#222') : lambert('#222'), 3.5, 7, z));
    const arm = box(9, 2.2, 2.2, jersey, 2.5, 20.5, z * 1.15);
    arm.rotation.z = -0.25;
    inner.add(arm);
    if (fx) {
      const stripe = box(9.2, 0.5, 0.5, glow(c.frame, 2), 2.5, 21.4, z * 1.32);
      stripe.rotation.z = -0.25;
      inner.add(stripe);
    }
  }
  const torso = box(5, 10, 6.4, jersey, -1, 21, 0);
  torso.rotation.z = -0.38;
  inner.add(torso);
  inner.add(box(5.2, 3, 6.6, fx ? metal(c.jerseyDark) : lambert(c.jerseyDark), -2, 17, 0));
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(3.8, 18, 12), fx ? metal(c.helmet, { metalness: 0.6, roughness: 0.15 }) : lambert(c.helmet));
  helmet.position.set(2, 28, 0);
  inner.add(helmet);
  inner.add(box(1.5, 2, 5, fx ? glow('#00f0ff', 1.8) : lambert(c.visor), 5.3, 28, 0));
  inner.add(box(7.8, 1.2, 1.4, fx ? glow(c.frame, 1.6) : lambert(c.helmetStripe), 2, 31.2, 0));
  inner.add(box(4, 0.8, 4, fx ? metal(c.helmet) : lambert(c.helmet), 6, 30.5, 0)); // peak
  // shadow (a soft glow ring in 2084)
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24), fx
    ? new THREE.MeshBasicMaterial({ color: col(c.frame).multiplyScalar(0.8), transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, toneMapped: false })
    : new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(16, 6, 1);
  const m = { bike, rider, wheels, shadow, riderOnBike: false, prevLane: null, laneV: 0, color: c.frame, trail: null };
  if (fx) m.trail = makeTrail(c.frame);
  return m;
}

// Light trail: a ribbon through the last few positions of the rear wheel, fading out.
const TRAIL_N = 22; // about 40 units long: ends well in front of the chase camera
function makeTrail(color) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(TRAIL_N * 2 * 3), cols = new Float32Array(TRAIL_N * 2 * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const idx = [];
  for (let i = 0; i < TRAIL_N - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  geo.setIndex(idx);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
  mesh.frustumCulled = false;
  return { mesh, pts: [], color: col(color) };
}
function updateTrail(tr, x, y, z, on) {
  if (!on) { tr.pts.length = 0; tr.mesh.visible = false; return; }
  tr.mesh.visible = true;
  const last = tr.pts[0];
  if (!last || Math.abs(x - last[0]) > 2 || Math.abs(y - last[1]) > 1.5) tr.pts.unshift([x, y, z]);
  else { last[1] = y; last[2] = z; }
  if (tr.pts.length > TRAIL_N) tr.pts.length = TRAIL_N;
  const pos = tr.mesh.geometry.attributes.position, cols = tr.mesh.geometry.attributes.color;
  const n = tr.pts.length;
  for (let i = 0; i < TRAIL_N; i++) {
    const p = tr.pts[Math.min(i, n - 1)] || [x, y, z];
    const f = i < n ? Math.pow(1 - i / TRAIL_N, 1.4) * 1.2 : 0;
    pos.setXYZ(i * 2, p[0], p[1] - 1.6, p[2]);
    pos.setXYZ(i * 2 + 1, p[0], p[1] + 1.6, p[2]);
    cols.setXYZ(i * 2, tr.color.r * f, tr.color.g * f, tr.color.b * f);
    cols.setXYZ(i * 2 + 1, tr.color.r * f, tr.color.g * f, tr.color.b * f);
  }
  pos.needsUpdate = true;
  cols.needsUpdate = true;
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
    if (m.riderOnBike) { world.scene.add(m.rider); m.riderOnBike = false; }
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
  if (m.trail) {
    const rx = b.x - Math.cos(b.pitch) * 12, ry = b.z + 5.5 - Math.sin(b.pitch) * 12;
    updateTrail(m.trail, rx, ry, z, b.state !== 'crash' && b.v > 20);
  }
  const g0 = world.track.height(sx);
  const hAbove = Math.max(0, (b.state === 'crash' ? b.crash.z : b.z) - g0);
  m.shadow.position.set(sx, g0 + 0.35, z);
  const s = 1 / (1 + hAbove / 60);
  m.shadow.scale.set(16 * s, 6 * s, 1);
  m.shadow.material.opacity = (world.is2084 ? 0.14 : 0.35) * s;
}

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

// speed streaks around the camera (2084)
const STREAKS = 110;
const streakGeo = new THREE.BufferGeometry();
const sPos = new Float32Array(STREAKS * 6);
streakGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
const streakMat = new THREE.LineBasicMaterial({ color: '#9ff8ff', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const streaks = new THREE.LineSegments(streakGeo, streakMat);
streaks.frustumCulled = false;
const streakData = Array.from({ length: STREAKS }, () => ({ dx: Math.random() * 500, a: Math.random() * Math.PI * 2, r: 22 + Math.random() * 60 }));
function updateStreaks(dt, sp) {
  const v = g.player.v;
  streakMat.opacity = clamp((sp - 0.55) * 1.6, 0, 0.7);
  const len = 8 + v * 0.18;
  streakData.forEach((s, i) => {
    s.dx -= v * 2.2 * dt;
    if (s.dx < -30) { s.dx = 300 + Math.random() * 250; s.a = Math.random() * Math.PI * 2; s.r = 22 + Math.random() * 60; }
    const y = camPos.y + Math.sin(s.a) * s.r, z = camPos.z + Math.cos(s.a) * s.r * 1.3;
    const x = camPos.x + s.dx;
    sPos.set([x, Math.max(y, 1), z, x + len, Math.max(y, 1), z], i * 6);
  });
  streakGeo.attributes.position.needsUpdate = true;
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
function setTheme(W) {
  const r = document.documentElement;
  r.style.setProperty('--accent', W.neon ? W.pal.neonA : '#ffd21f');
  r.style.setProperty('--accent2', W.neon ? W.pal.neonB : '#7dff8a');
  r.classList.toggle('t2084', W.is2084);
  document.title = W.is2084 ? 'Giggabike 2084' : 'Giggabike 3D';
  $('p-year').textContent = W.is2084 ? '2084' : '3D';
  const [str, rad, thr] = BLOOM[settings.style];
  bloomPass.strength = str; bloomPass.radius = rad; bloomPass.threshold = thr;
  renderer.toneMapping = W.is2084 ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.15;
  lensPass.uniforms.scan.value = W.is2084 ? 0.035 : 0;
  lensPass.uniforms.vignette.value = W.is2084 ? 0.9 : 0.5;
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
  slow: 0, shake: 0, kick: 0, results: null, menuSel: 0, menu: [], fov: 62, clock: 0, time: 0,
};
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camInit = false;
let playerLight = null;

function setup(mode, demo) {
  const track = new Track(TRACK_INDEX, LAPS, settings.style === 'classic' ? 'classic' : 'neon');
  if (!world || world.styleKey !== settings.style) {
    world = buildWorld(track);
    world.styleKey = settings.style;
    world.scene.add(points);
    if (world.is2084) world.scene.add(streaks);
    pMat.blending = world.is2084 ? THREE.AdditiveBlending : THREE.NormalBlending;
    pMat.size = world.is2084 ? 1.8 : 3.2;
    pMat.needsUpdate = true;
    playerLight = null;
    if (world.is2084) {
      playerLight = new THREE.PointLight('#00f0ff', 220, 70, 1.6);
      world.scene.add(playerLight);
    }
    setTheme(world);
  } else {
    for (const m of g.models) {
      world.scene.remove(m.bike, m.rider, m.shadow);
      if (m.trail) world.scene.remove(m.trail.mesh);
    }
  }
  world.track = track;
  scene = world.scene;
  renderPass.scene = scene;
  parts.length = 0;
  g.mode = demo ? 'demo' : mode;
  g.raceTime = 0; g.results = null; g.slow = 0; g.shake = 0; g.kick = 0; g.position = 1;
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
    const m = makeBikeModel(b.colors, world);
    attachRider(m);
    world.scene.add(m.bike, m.shadow);
    if (m.trail) world.scene.add(m.trail.mesh);
    return m;
  });
  if (playerLight) playerLight.color.set(g.player.colors.frame);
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
    { id: 'style', label: `STYLE  < ${STYLE_NAMES[settings.style]} >`, lr: true },
    { id: '2d', label: 'BACK TO 2D GAME' },
  ];
}

function showTitle() {
  panel.classList.remove('hidden');
  $('p-sub').textContent = displayName();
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
    const i = STYLES.indexOf(settings.style);
    settings.style = STYLES[(i + dir + STYLES.length) % STYLES.length];
    store.set('style3d', settings.style);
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
  const fx = world.is2084;
  for (const e of b.events) {
    switch (e.type) {
      case 'crash':
        if (me || Math.abs(b.x - g.player.x) < 300) sfx.crash();
        for (let i = 0; i < (fx ? 40 : 24); i++) {
          const c = fx ? (i % 3 ? b.colors.frame : '#ffffff') : Math.random() < 0.5 ? pal.dirtLight : pal.dirtDark;
          spawn(b.x, b.z + 3, z, (Math.random() - 0.3) * 140, Math.random() * 140, (Math.random() - 0.5) * 80, c, 0.8);
        }
        if (me) { pop('CRASH!', '#ff6b6b'); g.shake = 0.4; g.kick = 1; }
        break;
      case 'land':
        if (e.impact > 120) {
          if (me) { sfx.land(); g.shake = Math.max(g.shake, 0.15); }
          for (let i = 0; i < 8; i++) spawn(b.x - 6, b.z, z + (Math.random() - 0.5) * 8, -20 - Math.random() * 60, 20 + Math.random() * 40, (Math.random() - 0.5) * 40, fx ? pal.neonB : pal.dirtLight, 0.5);
        }
        break;
      case 'flip':
        if (me) {
          const word = FLIP_WORDS[Math.min(4, e.n)] + (e.dir === 'back' ? 'BACKFLIP' : 'FRONTFLIP');
          banner(word + '!', 'ENGINE COOLED + BOOST', 1.3);
          sfx.flip();
          g.slow = 0.45; g.shake = 0.2; g.kick = 1;
          for (let i = 0; i < 26; i++) spawn(b.x, b.z + 12, z, (Math.random() - 0.5) * 160, Math.random() * 140, (Math.random() - 0.5) * 100, i % 2 ? pal.neonA || '#ffd21f' : pal.neonB || '#ffffff', 0.7);
        }
        break;
      case 'perfect': if (me) { sfx.perfect(); pop('NICE!', '#7dff8a'); } break;
      case 'bobble': if (me) { sfx.land(); pop('OOF', '#ffd21f'); } break;
      case 'overheat': if (me) { sfx.overheat(); pop('OVERHEAT!', '#ff3b30'); } break;
      case 'cool': if (me) { sfx.cool(); pop('COOL', '#38e8ff'); } break;
      case 'boost':
        if (me) { sfx.boost(); pop('BOOST!', '#38e8ff'); g.kick = Math.max(g.kick, 0.7); }
        for (let i = 0; i < 12; i++) spawn(b.x - 8, b.z + 2, z + (Math.random() - 0.5) * 10, -60 - Math.random() * 80, Math.random() * 50, (Math.random() - 0.5) * 30, '#38e8ff', 0.4);
        break;
      case 'mud':
        if (Math.random() < 0.3) spawn(b.x - 8, b.z + 2, z + (Math.random() - 0.5) * 8, -30 - Math.random() * 50, 40 + Math.random() * 60, (Math.random() - 0.5) * 40, fx ? pal.mudLight : pal.mud, 0.6);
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
  const fx = world.is2084;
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
    if (b.state === 'ride' && !b.air && b.v > 50 && Math.random() < (fx ? 0.25 : 0.4) && Math.abs(b.x - g.player.x) < 500) {
      const pal = world.pal;
      const c = fx ? (Math.random() < 0.5 ? b.colors.frame : world.pal.neonB) : Math.random() < 0.5 ? pal.dirtLight : pal.line;
      spawn(b.x - 11, b.z + 1, laneZ(b.lane) + (Math.random() - 0.5) * 4, -10 - Math.random() * 30, 10 + Math.random() * 25, (Math.random() - 0.5) * 20, c, 0.45);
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
  // a little banking into lane changes
  camera.rotateZ(-clamp((g.models[0] ? g.models[g.bikes.indexOf(p)].laneV : 0) * 0.02, -0.06, 0.06));
  const fov = 60 + sp * 14 + (p.turboOn ? 4 : 0) + g.kick * 6;
  g.fov += (fov - g.fov) * Math.min(1, dt * 3);
  // keep at least ~80 degrees of horizontal view on narrow / portrait screens
  const hMin = (80 * Math.PI) / 180;
  const vNeeded = (2 * Math.atan(Math.tan(hMin / 2) / camera.aspect) * 180) / Math.PI;
  camera.fov = Math.min(100, Math.max(g.fov, vNeeded));
  camera.updateProjectionMatrix();
  for (const [obj, ox, oy, oz] of world.follow) obj.position.set(camPos.x + ox, oy, oz);
  if (world.grid) world.grid.position.x = Math.round(camPos.x / 100) * 100;
  // lens: more colour fringing at speed and on big moments
  g.kick = Math.max(0, g.kick - dt * 1.5);
  lensPass.uniforms.amount.value = world.is2084 ? 0.003 + sp * 0.01 + g.kick * 0.03 : 0.001 + g.kick * 0.01;
  return sp;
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

// If frames run slow for a couple of seconds, render at a lower resolution (down to 0.75x).
const perf = { t: 0, n: 0 };
function adaptQuality(rawDt) {
  if (document.hidden || rawDt > 0.25) return;
  perf.t += rawDt; perf.n++;
  if (perf.t < 2) return;
  const fps = perf.n / perf.t;
  perf.t = 0; perf.n = 0;
  const pr = renderer.getPixelRatio();
  if (fps < 40 && pr > 0.75) { renderer.setPixelRatio(Math.max(0.75, pr - 0.25)); resize(); }
}

const STEP = 1 / 120;
let last = performance.now();
let acc = 0;
function frame(now) {
  adaptQuality((now - last) / 1000);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  g.time += dt;
  frameLogic(dt);
  if (!g.paused) {
    const scale = g.slow > 0 ? 0.35 : 1;
    g.slow = Math.max(0, g.slow - dt);
    acc += dt * scale;
    while (acc >= STEP) { step(STEP); acc -= STEP; }
  } else sfx.engine(false, 0, false);
  g.bikes.forEach((b, i) => poseBike(g.models[i], b, dt));
  updateParticles(dt);
  const sp = updateCamera(dt);
  // hide bikes right in front of the lens (e.g. the start grid behind you)
  g.bikes.forEach((b, i) => {
    const m = g.models[i];
    const near = b !== g.player && m.bike.position.x < camPos.x + 26 && m.bike.position.x > camPos.x - 10 && Math.abs(m.bike.position.z - camPos.z) < 16;
    m.bike.visible = m.rider.visible = !near;
  });
  if (world.is2084) updateStreaks(dt, g.state === 'title' ? 0 : sp);
  if (playerLight) {
    const p = g.player;
    playerLight.position.set(p.state === 'crash' ? p.crash.x : p.x, (p.state === 'crash' ? p.crash.z : p.z) + 6, laneZ(p.lane));
  }
  for (const f of world.anim) f(g.time, g.paused ? 0 : dt, camPos.x);
  lensPass.uniforms.time.value = g.time;
  updateHud(dt);
  composer.render(dt);
  requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && (g.state === 'race' || g.state === 'countdown')) { g.paused = true; banner('PAUSED', 'PRESS P OR ENTER', 9999); }
});

toTitle();
requestAnimationFrame(frame);
// the HUD and hologram fonts load from the web; rebuild once they arrive so canvas text uses them
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => { if (g.state === 'title') { world = null; toTitle(); } });
}

// exposed for debugging / automated tests
window.__giggabike3d = { g, startRace, settings, camera, get world() { return world; } };
