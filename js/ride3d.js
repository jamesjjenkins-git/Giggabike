// Giggabike: a long, flowing 3D course on a raised neon highway through a megacity.
// The bike physics is the shared Bike code (driven along a straight "distance" line); the course
// module lays that line along a smooth 3D curve, and this file renders it, adds drift-style lane
// handling, slipstreaming, pack-racing CPU riders and the cameras.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Course } from './course3d.js';
import * as Sim from './race3d.js';
import * as Link from './net/link.js';
import { createParty } from './net/party.js';
import { createLockstep } from './net/lockstep.js';
import { DT, LW, laneZ, SPEED, SPIN } from './race3d.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { Radio } from './music.js';
import { PLAYER_COLORS, RIVAL_COLORS } from './sprites.js';
import { START_X, PHYS } from './config.js';
import { mulberry32, fmtTime, ordinal, clamp, hash } from './util.js';

const HW = LW * 2;           // half the track width
const COURSE_NAME = 'NEO COAST';
const IN_APP = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

const PAL = {
  skyStops: [[1, '#010006'], [0.55, '#060218'], [0.25, '#170838'], [0.09, '#3d0c5c'], [0.02, '#b0186e'], [0, '#ff2b8a']],
  dirt: '#0b0e1e', line: '#00f0ff',
  neonA: '#ff2bd6', neonB: '#00f0ff', neonC: '#ffe600',
  windows: ['#00f0ff', '#ff2bd6', '#ffe600', '#8a5cff', '#ffffff'],
};

// Camera views: 45 degrees (behind and to the side) or chase (from behind).
const VIEWS = ['45', 'chase'];
const CONTROLS = ['boost', 'drift', 'burnout'];
const SHOW_CONTROLS = false; // the CONTROLS menu option (HEAT / DRIFT / BURNOUT) is hidden for now
const CONTROL_NAMES = { boost: 'HEAT', drift: 'DRIFT', burnout: 'BURNOUT' };
const VIEW_NAMES = { 45: '45°', chase: 'CHASE' };

// Handling, pace and contact rules live with the race itself in race3d.js.

// ---------- settings ----------
const store = {
  get(k) { try { return localStorage.getItem('giggabike.' + k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('giggabike.' + k, v); } catch (e) { /* private mode */ } },
};
const shared = (() => { try { return JSON.parse(store.get('settings')) || {}; } catch (e) { return {}; } })();
const settings = {
  radio: shared.radio ?? 0,
  view: VIEWS.includes(store.get('view3d')) ? store.get('view3d') : '45',
  // HEAT (hold to boost, heats up), DRIFT (nitro + drift, Farmyard Rally style) or BURNOUT (a boost meter you earn)
  // DRIFT only for now: HEAT and BURNOUT are hidden (set SHOW_CONTROLS to bring the menu option back)
  control: SHOW_CONTROLS && CONTROLS.includes(store.get('control3d')) ? store.get('control3d') : 'drift',
};
const bestKey = (mode) => `best3d.${mode}.course`;
const getBest = (mode) => { const v = parseFloat(store.get(bestKey(mode))); return isFinite(v) ? v : null; };

// ---------- three.js setup ----------
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
const camera = new THREE.PerspectiveCamera(62, 16 / 9, 2, 9000);
let scene = null;
let world = null;
let course = null;

// post-processing: bloom for anything bright, then chromatic aberration, vignette and scanlines
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(new THREE.Scene(), camera);
const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.62, 0.38, 0.82);
const lensPass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, amount: { value: 0.004 }, vignette: { value: 0.9 }, scan: { value: 0.035 }, time: { value: 0 } },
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
const glow = (color, k = 1) => basic(color, { toneMapped: false, side: THREE.DoubleSide, ...(k !== 1 ? { color: col(color).multiplyScalar(k) } : {}) });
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

// ---------- placing things on the course ----------
const F = {};
const vT = new THREE.Vector3(), vU = new THREE.Vector3(), vR = new THREE.Vector3(), vTmp = new THREE.Vector3();
const mBasis = new THREE.Matrix4();
function worldPos(x, lat, h, out = new THREE.Vector3()) {
  course.frame(x, F);
  return out.set(F.px + F.rx * lat + F.ux * h, F.py + F.ry * lat + F.uy * h, F.pz + F.rz * lat + F.uz * h);
}
// rotation that maps local +X to the course direction, +Y to (banked) up, +Z to the rider's right
function frameQuat(x, out = new THREE.Quaternion()) {
  course.frame(x, F);
  mBasis.makeBasis(vT.set(F.tx, F.ty, F.tz), vU.set(F.ux, F.uy, F.uz), vR.set(F.rx, F.ry, F.rz));
  return out.setFromRotationMatrix(mBasis);
}
// place an object at a course position; `local` is an extra rotation in the course frame
const qTmp = new THREE.Quaternion();
function place(obj, x, lat, h, local = null) {
  worldPos(x, lat, h, obj.position);
  frameQuat(x, obj.quaternion);
  if (local) obj.quaternion.multiply(qTmp.setFromEuler(local));
  return obj;
}
const sTmp = new THREE.Vector3(1, 1, 1), qLoc = new THREE.Quaternion();
function frameMatrix(x, lat, h, out = new THREE.Matrix4()) {
  worldPos(x, lat, h, vTmp);
  frameQuat(x, qLoc);
  return out.compose(vTmp, qLoc, sTmp.set(1, 1, 1));
}

// Sweep a cross-section along the course: section = [[lateral, heightOffset], ...].
// Split into chunks so off-screen parts get culled.
function sweep(W, x0, x1, step, section, mat, { follow = true, uLen = 128 } = {}) {
  const CH = 1600;
  for (let c0 = x0; c0 < x1; c0 += CH) {
    const c1 = Math.min(x1, c0 + CH);
    const rings = Math.max(2, Math.ceil((c1 - c0) / step) + 1);
    const n = section.length;
    const pos = new Float32Array(rings * n * 3), uv = new Float32Array(rings * n * 2);
    for (let i = 0; i < rings; i++) {
      const x = Math.min(c1, c0 + i * step);
      const hb = follow ? course.height(x) : 0;
      for (let j = 0; j < n; j++) {
        worldPos(x, section[j][0], hb + section[j][1], vTmp);
        const k = i * n + j;
        pos[k * 3] = vTmp.x; pos[k * 3 + 1] = vTmp.y; pos[k * 3 + 2] = vTmp.z;
        uv[k * 2] = (x - x0) / uLen; uv[k * 2 + 1] = j / (n - 1);
      }
    }
    const idx = [];
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < n - 1; j++) {
        const a = i * n + j, b = a + 1, c = a + n, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    W.scene.add(new THREE.Mesh(geo, mat));
  }
}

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

function textTex(lines, glowCol, transparent = true) {
  return canvasTex(512, 160, (c, w, h) => {
    if (!transparent) { c.fillStyle = '#12061f'; c.fillRect(0, 0, w, h); }
    c.strokeStyle = glowCol; c.lineWidth = 6; c.strokeRect(6, 6, w - 12, h - 12);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = glowCol; c.shadowBlur = 18;
    c.fillStyle = '#ffffff';
    c.font = "64px 'Orbitron', 'Russo One', Impact, sans-serif";
    c.fillText(lines[0], w / 2, h * 0.42);
    if (lines[1]) { c.font = "28px 'Chakra Petch', sans-serif"; c.fillText(lines[1], w / 2, h * 0.78); }
    if (transparent) {
      c.globalAlpha = 0.25; c.fillStyle = glowCol;
      for (let y = 0; y < h; y += 4) c.fillRect(0, y, w, 1);
    }
  });
}

function buildWorld() {
  matCache.clear();
  const s = new THREE.Scene();
  const W = { scene: s, follow: [], anim: [], arches: [], nearSide: [] };
  const L0 = course.s0 + 400, L1 = course.s1 - 400;

  const sky = skyDome(PAL.skyStops, 6000);
  s.add(sky);
  W.follow.push([sky, 0, 0, 0]);
  buildSky(W);
  s.fog = new THREE.Fog('#12052c', 300, 3400);

  s.add(new THREE.HemisphereLight('#7a8cff', '#200030', 1.1));
  const dl = new THREE.DirectionalLight('#c8d4ff', 1.4);
  dl.position.set(-1, 2.2, 0.6);
  s.add(dl);
  const rim = new THREE.DirectionalLight('#ff2bd6', 1.2);
  rim.position.set(1, 0.6, -1);
  s.add(rim);

  // city floor far below the highway, with a neon grid that follows the camera
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(20000, 20000), metal('#04030a', { metalness: 0.2, roughness: 0.9 }));
  ground.rotation.x = -Math.PI / 2;
  s.add(ground);
  W.follow.push([ground, 0, -4, 0]);
  const grid = new THREE.GridHelper(7000, 140, '#3a1a8a', '#3a1a8a');
  grid.material.transparent = true;
  grid.material.opacity = 0.55;
  s.add(grid);
  W.grid = grid;

  buildDeck(W, L0, L1);
  buildDecals(W);
  buildGates(W);
  buildCity(W, L0, L1);

  // reflections: an environment map rendered from a little neon scene
  const env = new THREE.Scene();
  env.add(skyDome(PAL.skyStops, 100));
  const panels = [[PAL.neonA, 0, 20, 60], [PAL.neonB, Math.PI, 14, 60], [PAL.neonC, Math.PI / 2, 8, 40], ['#8a5cff', -Math.PI / 2, 26, 50]];
  for (const [c, a, y, w] of panels) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, 10), new THREE.MeshBasicMaterial({ color: col(c).multiplyScalar(3), side: THREE.DoubleSide }));
    p.position.set(Math.cos(a) * 70, y, Math.sin(a) * 70);
    p.lookAt(0, y, 0);
    env.add(p);
  }
  const pm = new THREE.PMREMGenerator(renderer);
  s.environment = pm.fromScene(env, 0.02).texture;
  pm.dispose();
  return W;
}

function buildSky(W) {
  const s = W.scene;
  const rng = mulberry32(2084);
  const sp = [];
  for (let i = 0; i < 1800; i++) {
    const u = rng() * Math.PI * 2, v = 0.06 + rng() * 0.94, r = 5400;
    sp.push(Math.cos(u) * Math.sqrt(1 - v * v) * r, v * r, Math.sin(u) * Math.sqrt(1 - v * v) * r);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: '#cfd8ff', size: 1.6, sizeAttenuation: false, fog: false, depthWrite: false }));
  stars.renderOrder = -9;
  s.add(stars);
  W.follow.push([stars, 0, 0, 0]);

  const planetTex = canvasTex(512, 256, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#ffb3f2'); gr.addColorStop(0.35, '#b04cff'); gr.addColorStop(0.7, '#4a1a9a'); gr.addColorStop(1, '#14063a');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
    const r2 = mulberry32(3);
    for (let i = 0; i < 40; i++) { c.globalAlpha = 0.15; c.fillStyle = r2() < 0.5 ? '#ffffff' : '#2a0a5a'; c.fillRect(0, r2() * h, w, 2 + r2() * 8); }
  });
  const planet = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(520, 48, 32), new THREE.MeshBasicMaterial({ map: planetTex, fog: false }));
  const ringTex = canvasTex(512, 16, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, w, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.2, 'rgba(0,240,255,0.55)'); gr.addColorStop(0.45, 'rgba(255,43,214,0.35)');
    gr.addColorStop(0.6, 'rgba(255,230,0,0.25)'); gr.addColorStop(0.8, 'rgba(0,240,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
  });
  const ringGeo = new THREE.RingGeometry(640, 1150, 96, 1);
  const rp = ringGeo.attributes.position, uv = ringGeo.attributes.uv;
  for (let i = 0; i < rp.count; i++) { const d = Math.hypot(rp.getX(i), rp.getY(i)); uv.setXY(i, (d - 640) / 510, 0.5); }
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: ringTex, transparent: true, side: THREE.DoubleSide, fog: false, depthWrite: false, blending: THREE.AdditiveBlending }));
  ring.rotation.set(Math.PI / 2 - 0.35, 0.25, 0);
  planet.add(body, ring);
  body.renderOrder = -8; ring.renderOrder = -7;
  s.add(planet);
  W.follow.push([planet, 4200, 1500, -2400]);
  W.anim.push((t) => { body.rotation.y = t * 0.01; });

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

// the highway: deck, shoulders, slab, light strips, glass barriers, pillars, arches
function buildDeck(W, L0, L1) {
  const base = canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = PAL.dirt; c.fillRect(0, 0, w, h);
    const rng = mulberry32(5);
    for (let i = 0; i < 500; i++) { c.fillStyle = rng() < 0.5 ? '#141a36' : '#070912'; c.globalAlpha = 0.5; c.fillRect(rng() * w, rng() * h, 2 + rng() * 6, 1 + rng() * 2); }
    c.globalAlpha = 1;
  }, true);
  // u runs along the course, v across it: lane lines at the quarter marks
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
    c.fillStyle = PAL.line;
    for (const yy of [h / 4, h / 2, (3 * h) / 4]) for (let x = 0; x < w; x += 64) c.fillRect(x, yy - 2.5, 40, 5);
  }, true);
  const deckMat = new THREE.MeshStandardMaterial({
    map: base, emissiveMap: glowMap, emissive: col('#ffffff'), emissiveIntensity: 0.85,
    metalness: 0.65, roughness: 0.32, envMapIntensity: 0.9, side: THREE.DoubleSide,
  });
  const deckSec = [];
  for (let j = 0; j <= 8; j++) deckSec.push([-HW + (j * HW * 2) / 8, 0]);
  sweep(W, L0, L1, 4, deckSec, deckMat, { uLen: 128 });
  const slab = metal('#141629', { side: THREE.DoubleSide });
  sweep(W, L0, L1, 8, [[HW, 0], [HW + 11, 0]], slab);
  sweep(W, L0, L1, 8, [[-HW - 11, 0], [-HW, 0]], slab);
  sweep(W, L0, L1, 8, [[HW + 11, 0], [HW + 11, -8], [-HW - 11, -8], [-HW - 11, 0]], metal('#0a0b18', { side: THREE.DoubleSide }));
  for (const side of [-1, 1]) {
    const c = side < 0 ? PAL.neonA : PAL.neonB;
    sweep(W, L0, L1, 8, [[side * (HW + 0.3), 0.3], [side * (HW + 1.9), 0.3]], glow(c, 1.6));
    sweep(W, L0, L1, 8, [[side * (HW + 11.1), -2.2], [side * (HW + 11.1), -1.2]], glow(c, 1.4));
    sweep(W, L0, L1, 8, [[side * (HW + 9), 0.6], [side * (HW + 9), 9]], additive(c, 0.08));
    sweep(W, L0, L1, 8, [[side * (HW + 9), 9], [side * (HW + 9), 9.8]], glow(c, 2));
  }

  // pillars down to the city floor
  const pil = [];
  for (let x = L0; x < L1; x += 90) pil.push(x);
  const pillars = new THREE.InstancedMesh(new THREE.BoxGeometry(8, 1, 14), metal('#1a1c30'), pil.length);
  const pilGlow = new THREE.InstancedMesh(new THREE.BoxGeometry(8.4, 1, 1), glow(PAL.neonB, 1.2), pil.length);
  const q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), m4 = new THREE.Matrix4(), yAxis = new THREE.Vector3(0, 1, 0);
  pil.forEach((x, i) => {
    course.frame(x, F);
    const top = F.py + course.height(x) - 8;
    q.setFromAxisAngle(yAxis, -Math.atan2(F.tz, F.tx));
    m4.compose(p.set(F.px, (top - 4) / 2, F.pz), q, sc.set(1, top + 4, 1));
    pillars.setMatrixAt(i, m4);
    m4.compose(p.set(F.px, top * 0.5, F.pz), q, sc.set(1, 3, 15));
    pilGlow.setMatrixAt(i, m4);
  });
  W.scene.add(pillars, pilGlow);

  // light pylons on both edges (the right-hand ones hide in the side-on views)
  for (const side of [-1, 1]) {
    const xs = [];
    for (let x = L0 + (side > 0 ? 55 : 0); x < L1; x += 110) xs.push(x);
    const pole = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 44, 1.6), metal('#20243a'), xs.length);
    const lamp = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 10, 2.4), glow(side < 0 ? PAL.neonA : PAL.neonB, 2), xs.length);
    xs.forEach((x, i) => {
      const h = course.height(x);
      pole.setMatrixAt(i, frameMatrix(x, side * (HW + 14), h + 22));
      lamp.setMatrixAt(i, frameMatrix(x, side * (HW + 14), h + 47));
    });
    W.scene.add(pole, lamp);
    if (side > 0) W.nearSide.push(pole, lamp);
  }

  // holographic arches every so often
  const arcGeo = new THREE.TorusGeometry(HW + 36, 0.9, 8, 64, Math.PI);
  const haloGeo = new THREE.TorusGeometry(HW + 36, 3.2, 8, 64, Math.PI);
  const ry = new THREE.Euler(0, Math.PI / 2, 0);
  let i = 0;
  for (let x = START_X + 400; x < course.finishX; x += 640) {
    const c = i++ % 2 ? PAL.neonA : PAL.neonB;
    const a = place(new THREE.Mesh(arcGeo, glow(c, 2.2)), x, 0, course.height(x), ry);
    const halo = place(new THREE.Mesh(haloGeo, additive(c, 0.12)), x, 0, course.height(x), ry);
    a.userData.x = halo.userData.x = x;
    W.scene.add(a, halo);
    W.arches.push(a, halo);
  }

  // light strips up the face of every launch ramp, and a bright lip line
  for (const f of course.features) {
    if (f.t === 'kicker') {
      for (let k = 1; k < 4; k++) { const x = f.x0 + (f.a * k) / 4; sweep(W, x, x + 1.6, 1.6, [[-HW, 0.35], [HW, 0.35]], glow(PAL.neonA, 1.4)); }
      const lip = f.x0 + f.a;
      sweep(W, lip - 1.6, lip, 1.6, [[-HW, 0.4], [HW, 0.4]], glow(PAL.neonC, 1.8));
      if (f.big) {
        // big airtime jump: a gold ring over the lip and a hologram over the run-up
        for (let k = 1; k < 8; k++) { const x = f.x0 + (f.a * k) / 8; sweep(W, x, x + 1.2, 1.2, [[-HW, 0.35], [HW, 0.35]], glow(PAL.neonC, 1.2)); }
        const ring = place(new THREE.Mesh(new THREE.TorusGeometry(HW + 30, 1.4, 10, 72, Math.PI), glow(PAL.neonC, 2.6)), lip, 0, course.height(lip), ry);
        const ringHalo = place(new THREE.Mesh(new THREE.TorusGeometry(HW + 30, 4.5, 8, 72, Math.PI), additive(PAL.neonC, 0.14)), lip, 0, course.height(lip), ry);
        ring.userData.x = ringHalo.userData.x = lip;
        W.scene.add(ring, ringHalo);
        W.arches.push(ring, ringHalo);
        const x = f.x0 - 120;
        const mat = new THREE.MeshBasicMaterial({ map: textTex(['BIG AIR', 'FULL SEND'], PAL.neonC, true), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
        const sign = place(new THREE.Mesh(new THREE.PlaneGeometry(HW * 2 + 10, 24), mat), x, 0, course.height(x) + 62, new THREE.Euler(0, -Math.PI / 2, 0));
        W.scene.add(sign);
        W.anim.push((t) => { mat.opacity = 0.8 + 0.2 * Math.sin(t * 6); });
      }
    } else if (f.t === 'table') {
      for (const x of [f.x0 + f.a, f.x0 + f.a + f.p]) sweep(W, x - 1.6, x, 1.6, [[-HW, 0.4], [HW, 0.4]], glow(PAL.neonC, 1.6));
    }
  }
}

function buildDecals(W) {
  const chevrons = (bg, fg) => canvasTex(128, 64, (c, w, h) => {
    c.fillStyle = bg; c.fillRect(0, 0, w, h);
    c.fillStyle = fg;
    for (let i = 0; i < 3; i++) {
      const x = 14 + i * 38;
      c.beginPath(); c.moveTo(x, 8); c.lineTo(x + 22, h / 2); c.lineTo(x, h - 8); c.lineTo(x + 10, h / 2); c.closePath(); c.fill();
    }
  });
  const deco = { polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide, toneMapped: false };
  const mats = {
    arrow: new THREE.MeshBasicMaterial({ map: chevrons('#ffd21f', '#ff7a00'), color: col('#ffffff').multiplyScalar(1.5), ...deco }),
    boost: new THREE.MeshBasicMaterial({ map: chevrons('#38e8ff', '#ffffff'), color: col('#ffffff').multiplyScalar(1.6), ...deco }),
  };
  for (const d of course.decals) {
    for (const lane of d.lanes) {
      const z = laneZ(lane);
      sweep(W, d.x0, d.x1, 3, [[z - LW * 0.43, 0.3], [z + LW * 0.43, 0.3]], mats[d.t], { uLen: d.x1 - d.x0 });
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

// start, sector and finish gantries
function buildGates(W) {
  const lineMat = new THREE.MeshBasicMaterial({ map: checkerTex(), polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide });
  const gates = [[START_X, 'START'], [START_X + course.length / 3, 'SECTOR 2'], [START_X + (2 * course.length) / 3, 'SECTOR 3'], [course.finishX, 'FINISH']];
  for (const [x, label] of gates) {
    const h = course.height(x);
    sweep(W, x - 4, x + 4, 8, [[-HW, 0.3], [HW, 0.3]], lineMat, { uLen: 8 });
    for (const side of [-1, 1]) W.scene.add(place(box(3, 50, 3, glow(PAL.neonB, 1.6)), x, side * (HW + 8), h + 25));
    const signMat = new THREE.MeshBasicMaterial({ map: textTex([label], PAL.neonA, false), toneMapped: false, side: THREE.DoubleSide });
    W.scene.add(place(new THREE.Mesh(new THREE.PlaneGeometry(HW * 2 + 20, 14), signMat), x, 0, h + 50, new THREE.Euler(0, -Math.PI / 2, 0)));
  }
}

// Megacity: buildings placed in world space, kept clear of the highway
function buildCity(W, L0, L1) {
  const s = W.scene;
  const rng = mulberry32(84);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  // spatial hash of the course centre line, for "is this spot clear of the road?"
  const cell = 220, grid = new Map();
  for (let x = course.s0; x < course.s1; x += 20) {
    course.frame(x, F);
    const k = `${Math.floor(F.px / cell)},${Math.floor(F.pz / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(F.px, F.pz);
  }
  const clearOfRoad = (x, z, r) => {
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = grid.get(`${cx + i},${cz + j}`);
      if (!l) continue;
      for (let n = 0; n < l.length; n += 2) if ((l[n] - x) ** 2 + (l[n + 1] - z) ** 2 < r * r) return false;
    }
    return true;
  };

  const winTex = canvasTex(128, 256, (c, w, h) => {
    c.fillStyle = '#05040d'; c.fillRect(0, 0, w, h);
    for (let y = 3; y < h; y += 6) for (let x = 3; x < w; x += 6) {
      if (rng() < 0.28) { c.fillStyle = PAL.windows[Math.floor(rng() * PAL.windows.length)]; c.globalAlpha = 0.5 + rng() * 0.5; c.fillRect(x, y, 3, 3); }
    }
    c.globalAlpha = 1;
    for (let i = 0; i < 4; i++) { c.fillStyle = rng() < 0.5 ? PAL.neonA : PAL.neonB; c.fillRect(0, Math.floor(rng() * h), w, 2); }
  }, true);
  const bMat = new THREE.MeshStandardMaterial({ color: '#0a0b1a', metalness: 0.8, roughness: 0.35, emissiveMap: winTex, emissive: col('#ffffff'), emissiveIntensity: 1.0 });

  // near buildings on the right are kept separate so the side-on cameras can hide them
  const blds = { near: [], rest: [] };
  for (let x = L0; x < L1; x += 34 + rng() * 40) {
    course.frame(x, F);
    const hl = Math.hypot(F.tx, F.tz) || 1;
    const rx = -F.tz / hl, rz = F.tx / hl;
    for (const side of [-1, 1]) {
      const far = rng() < 0.5;
      const d = far ? 650 + rng() * 1500 : 110 + rng() * 380;
      const w = far ? 60 + rng() * 90 : 30 + rng() * 45;
      const bx = F.px + side * rx * d, bz = F.pz + side * rz * d;
      if (!clearOfRoad(bx, bz, HW + 30 + w * 0.75)) continue;
      const h = far ? 250 + rng() * rng() * 1300 : 50 + rng() * rng() * 380;
      const yaw = -Math.atan2(F.tz, F.tx) + (rng() - 0.5) * 0.3;
      (side > 0 && !far ? blds.near : blds.rest).push([bx, bz, w, h, w * (0.7 + rng() * 0.6), yaw]);
    }
  }
  const edges = [PAL.neonA, PAL.neonB, '#8a5cff'].map((c) => new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), glow(c, 1.8), 700));
  const ec = [0, 0, 0];
  const beacons = new THREE.InstancedMesh(new THREE.SphereGeometry(3, 8, 6), glow('#ff2040', 3), blds.near.length + blds.rest.length);
  let nbc = 0;
  const off = new THREE.Vector3();
  for (const [key, list] of Object.entries(blds)) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bMat, Math.max(1, list.length));
    mesh.count = list.length;
    list.forEach(([x, z, w, h, d, yaw], i) => {
      q.setFromAxisAngle(up, yaw);
      m4.compose(p.set(x, h / 2 - 4, z), q, sc.set(w, h, d));
      mesh.setMatrixAt(i, m4);
      if (hash(i * 17 + (key === 'near' ? 3 : 9)) < 0.45) {
        const k = i % 3;
        if (ec[k] < 700) {
          off.set(-w / 2, 0, d / 2 + 0.6).applyQuaternion(q);
          m4.compose(p.set(x + off.x, h / 2, z + off.z), q, sc.set(1.4, h, 1.4));
          edges[k].setMatrixAt(ec[k]++, m4);
        }
      }
      if (h > 300) { m4.compose(p.set(x, h + 10, z), q, sc.set(1, 1, 1)); beacons.setMatrixAt(nbc++, m4); }
    });
    s.add(mesh);
    if (key === 'near') W.nearSide.push(mesh);
  }
  edges.forEach((e, k) => { e.count = ec[k]; s.add(e); });
  beacons.count = nbc;
  s.add(beacons);
  const red = col('#ff2040');
  W.anim.push((t) => { beacons.material.color.copy(red).multiplyScalar(0.6 + 2.6 * (0.5 + 0.5 * Math.sin(t * 3))); });

  // floating holograms beside the highway
  const holos = [['GIGGABIKE', 'NEO COAST'], ['NEO COAST', 'GRAND PRIX'], ['SLIPSTREAM', 'THEN BOOST PAST'], ['SIDE SWIPE', 'TAKE THEM OUT'], ['SYNTH CORP', 'TOMORROW TODAY']];
  let hi = 0;
  for (let x = START_X + 500; x < course.finishX + 400; x += 900) {
    const [a, b] = holos[hi % holos.length];
    const c = hi % 2 ? PAL.neonA : PAL.neonB;
    const mat = new THREE.MeshBasicMaterial({ map: textTex([a, b], c, true), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const side = hi % 2 ? -1 : 1;
    const hp = place(new THREE.Mesh(new THREE.PlaneGeometry(120, 38), mat), x, side * (HW + 70), course.height(x) + 50 + (hi % 3) * 14, new THREE.Euler(0, -Math.PI / 2 + side * -0.45, 0));
    s.add(hp);
    if (side > 0) W.nearSide.push(hp);
    const y0 = hp.position.y, ph = hi * 1.7;
    W.anim.push((t) => {
      hp.position.y = y0 + Math.sin(t * 1.2 + ph) * 3;
      mat.opacity = 0.75 + 0.25 * Math.sin(t * 17 + ph) * Math.sin(t * 5.3 + ph);
    });
    hi++;
  }

  // flying traffic high above, drifting past wherever the camera is
  const N = 140;
  const cars = [];
  for (let i = 0; i < N; i++) {
    const dir = rng() < 0.5 ? 1 : -1;
    cars.push({ x: rng() * 5000, y: 240 + Math.floor(rng() * 6) * 45, z: (rng() < 0.5 ? -1 : 1) * (300 + rng() * 1400), v: dir * (160 + rng() * 260), dir });
  }
  const carBody = new THREE.InstancedMesh(new THREE.BoxGeometry(16, 4, 7), metal('#1a1d30'), N);
  const tail = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 7.4), glow('#ff2040', 2.5), N);
  const head = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1.6, 6), glow('#e8f6ff', 2.5), N);
  const under = new THREE.InstancedMesh(new THREE.BoxGeometry(12, 0.5, 5), glow(PAL.neonB, 1.5), N);
  for (const m of [carBody, tail, head, under]) { m.frustumCulled = false; s.add(m); }
  W.anim.push((t, dt) => {
    cars.forEach((c, i) => {
      c.x += c.v * dt;
      const span = 5000;
      const rx = ((c.x - camPos.x + span / 2) % span + span) % span - span / 2 + camPos.x;
      const y = c.y + Math.sin(t * 2 + i) * 1.5, z = camPos.z + c.z;
      m4.makeTranslation(rx, y, z); carBody.setMatrixAt(i, m4);
      m4.makeTranslation(rx - c.dir * 8.2, y, z); tail.setMatrixAt(i, m4);
      m4.makeTranslation(rx + c.dir * 8.2, y, z); head.setMatrixAt(i, m4);
      m4.makeTranslation(rx, y - 2.3, z); under.setMatrixAt(i, m4);
    });
    for (const m of [carBody, tail, head, under]) m.instanceMatrix.needsUpdate = true;
  });
}

// ---------- bikes: a café racer ----------
// Built from smooth shapes (tubes, ellipsoids, capsules, tori). Local axes: +X forward, +Y up, +Z right.
// Axles sit at x = -10 / +10, 5.5 up (tyre outer radius 5.5).
const V3 = (x, y, z = 0) => new THREE.Vector3(x, y, z);
const Y_UP = V3(0, 1, 0);
function tube(a, b, r, mat, r2 = r, seg = 12) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r, dir.length(), seg), mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(Y_UP, dir.normalize());
  return m;
}
function limb(a, b, r, mat) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.01, dir.length() - r * 0.6), 6, 12), mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(Y_UP, dir.normalize());
  return m;
}
const SPHERE = new THREE.SphereGeometry(1, 28, 18);
function blob(rx, ry, rz, mat, x, y, z = 0, rotZ = 0) {
  const m = new THREE.Mesh(SPHERE, mat);
  m.scale.set(rx, ry, rz);
  m.position.set(x, y, z);
  m.rotation.z = rotZ;
  return m;
}
function arc(radius, t, mat, x, y, from, len, z = 0) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(radius, t, 8, 24, len), mat);
  m.position.set(x, y, z);
  m.rotation.z = from;
  return m;
}

function makeBikeModel(c) {
  const bike = new THREE.Group();
  const chrome = metal('#d8dde8', { metalness: 1, roughness: 0.12 });
  const black = metal('#15161c', { metalness: 0.4, roughness: 0.5 });
  const leather = metal('#1b1414', { metalness: 0.1, roughness: 0.7 });
  const paint = metal(c.frame, { metalness: 0.55, roughness: 0.18 });
  const paintDark = metal(c.frameDark, { metalness: 0.5, roughness: 0.3 });
  const neon = glow(c.frame, 2.2);

  // wire wheels with glowing rims
  const wheels = [];
  const spokeGeo = new THREE.CylinderGeometry(0.12, 0.12, 7.2, 4);
  for (const x of [-10, 10]) {
    const w = new THREE.Group();
    w.add(new THREE.Mesh(new THREE.TorusGeometry(4.0, 1.5, 14, 36), black));
    w.add(new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.28, 8, 36), neon));
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 2.6, 16), chrome);
    hub.rotation.x = Math.PI / 2;
    w.add(hub);
    for (let k = 0; k < 12; k++) {
      const sp = new THREE.Mesh(spokeGeo, chrome);
      sp.rotation.z = (k * Math.PI) / 12;
      sp.position.z = k % 2 ? 0.5 : -0.5;
      w.add(sp);
    }
    w.position.set(x, 5.5, 0);
    bike.add(w);
    wheels.push(w);
  }

  // frame: backbone, down tubes, seat rails, swingarm, shocks
  const head = V3(7.4, 15.6);
  bike.add(tube(head, V3(-4.5, 14.2), 0.6, paintDark));
  for (const z of [-1.3, 1.3]) bike.add(tube(V3(head.x, head.y - 0.5, z * 0.6), V3(1.5, 6.3, z), 0.55, paintDark));
  for (const z of [-2.2, 2.2]) {
    bike.add(tube(V3(-4.5, 14.2, z * 0.6), V3(-12, 14, z), 0.45, paintDark));
    bike.add(tube(V3(-10, 5.5, z * 1.1), V3(-1, 7.6, z), 0.55, paintDark));
    bike.add(tube(V3(-8.6, 6.8, z * 1.15), V3(-6.2, 14, z), 0.5, chrome));
    bike.add(blob(0.75, 1.6, 0.75, neon, -7.4, 10.4, z * 1.15, -0.35)); // shock springs glow
  }

  // engine: crankcase and twin finned cylinders
  bike.add(blob(4.6, 3, 3.2, chrome, 0.2, 8.2));
  for (const z of [-1.5, 1.5]) {
    bike.add(tube(V3(0.6, 9.6, z), V3(3.2, 13.2, z), 1.45, black));
    for (let k = 0; k < 4; k++) {
      const t = 0.2 + k * 0.2;
      const fin = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 0.25, 16), chrome);
      fin.position.set(0.6 + 2.6 * t, 9.6 + 3.6 * t, z);
      fin.rotation.z = -Math.atan2(2.6, 3.6);
      bike.add(fin);
    }
  }
  const underMat = new THREE.MeshBasicMaterial({ color: col(c.frame).multiplyScalar(2), toneMapped: false, side: THREE.DoubleSide });
  bike.add(tube(V3(-3, 6.6, 0), V3(4, 6.6, 0), 0.35, underMat, 0.35, 8)); // underglow

  // long low tank with a glowing pinstripe, slim seat, humped tail
  bike.add(blob(6.6, 2.7, 3.2, paint, 2.6, 16.8, 0, -0.06));
  bike.add(blob(6.68, 0.32, 3.26, neon, 2.6, 16.8, 0, -0.06));
  bike.add(blob(1.4, 0.9, 1.1, chrome, 3.4, 19.3)); // filler cap
  bike.add(blob(4.2, 1.0, 2.3, leather, -4.6, 15.4));
  bike.add(blob(3.3, 2.3, 2.6, paint, -9.4, 16.0, 0, 0.12));
  bike.add(blob(3.34, 0.28, 2.64, neon, -9.4, 16.2, 0, 0.12));
  bike.add(blob(0.5, 0.9, 1.6, glow('#ff2040', 3), -12.6, 15.9)); // tail light

  // fenders
  bike.add(arc(6.3, 0.35, paintDark, -10, 5.5, Math.PI * 0.35, Math.PI * 0.55));
  bike.add(arc(6.3, 0.35, paintDark, 10, 5.5, Math.PI * 0.18, Math.PI * 0.42));

  // forks, clip-ons, round headlight and a small fly screen
  for (const z of [-2.2, 2.2]) {
    bike.add(tube(V3(10, 5.5, z), V3(8.6, 11.5, z), 0.55, chrome));
    bike.add(tube(V3(8.6, 11.5, z), V3(7.2, 16.4, z), 0.8, black));
    bike.add(tube(V3(7.6, 15.4, z), V3(5.6, 14.6, z * 2.35), 0.32, black));
    bike.add(limb(V3(5.9, 14.7, z * 2.2), V3(5.4, 14.5, z * 2.6), 0.5, black));
  }
  const lamp = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 1.6, 2.2, 24), chrome);
  lamp.rotation.z = -Math.PI / 2;
  lamp.position.set(10.4, 14.4, 0);
  bike.add(lamp);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(1.9, 24), glow('#e8f6ff', 3));
  lens.rotation.y = Math.PI / 2;
  lens.position.set(11.55, 14.4, 0);
  bike.add(lens);
  const screen = blob(0.25, 2.4, 2.6, additive(c.frame, 0.25), 10.4, 17.2, 0, 0.35);
  bike.add(screen);

  // exhaust: header down and round, along the side, up into a megaphone with a glowing tip
  bike.add(tube(V3(2.2, 10.2, 2.4), V3(1.2, 5.4, 3.1), 0.55, chrome));
  bike.add(tube(V3(1.2, 5.4, 3.1), V3(-6, 6.4, 3.4), 0.55, chrome));
  bike.add(tube(V3(-6, 6.4, 3.4), V3(-13.5, 9.2, 3.5), 0.6, chrome, 1.3));
  const tip = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.25, 8, 20), glow(c.frame, 2.6));
  tip.position.set(-13.5, 9.2, 3.5);
  tip.rotation.y = Math.PI / 2;
  tip.rotation.x = -0.36;
  bike.add(tip);
  for (const z of [-3.2, 3.2]) bike.add(tube(V3(-3.8, 9.4, z), V3(-3.8, 9.4, z * 1.35), 0.3, chrome)); // rearset pegs

  // rider in leathers, tucked low over the tank (pivot at the hips so a crash tumbles nicely)
  const rider = new THREE.Group();
  const inner = new THREE.Group();
  rider.add(inner);
  inner.position.y = -16;
  const suit = metal(c.jersey, { metalness: 0.35, roughness: 0.35 });
  const suitDark = metal(c.jerseyDark, { metalness: 0.35, roughness: 0.4 });
  const legs = metal(c.pants, { metalness: 0.3, roughness: 0.45 });
  const hip = V3(-4.2, 17.4), shoulder = V3(3.2, 22.4);
  inner.add(limb(hip, shoulder, 2.7, suit));
  inner.add(blob(3.0, 2.6, 3.4, suitDark, -3.6, 17.6)); // seat of the leathers
  inner.add(blob(1.6, 2.2, 0.6, glow(c.frame, 1.6), -0.6, 20.2, 0, -0.95)); // back stripe
  for (const s of [-1, 1]) {
    const elbow = V3(5.8, 18.8, s * 3.9), grip = V3(5.6, 14.9, s * 5.0);
    inner.add(limb(V3(shoulder.x, shoulder.y - 0.6, s * 2.8), elbow, 1.15, suit));
    inner.add(limb(elbow, grip, 1.0, suit));
    inner.add(blob(0.9, 0.8, 0.9, black, grip.x, grip.y, grip.z));
    const knee = V3(2.4, 15.6, s * 3.7), foot = V3(-3.4, 9.6, s * 3.7);
    inner.add(limb(V3(hip.x, hip.y - 0.6, s * 2.1), knee, 1.6, legs));
    inner.add(limb(knee, foot, 1.35, legs));
    inner.add(blob(2.0, 0.9, 1.0, black, foot.x + 0.8, foot.y - 0.4, foot.z));
    inner.add(blob(0.5, 0.5, 0.5, glow(c.frame, 2), knee.x + 0.6, knee.y, knee.z * 1.12)); // knee slider glow
  }
  const helmet = new THREE.Mesh(SPHERE, metal(c.helmet, { metalness: 0.7, roughness: 0.12 }));
  helmet.scale.set(3.5, 3.2, 3.2);
  helmet.position.set(5.6, 24.8, 0);
  inner.add(helmet);
  inner.add(blob(1.3, 1.25, 2.6, glow('#00f0ff', 1.8), 8.1, 24.6)); // visor
  inner.add(blob(3.56, 0.4, 0.7, glow(c.helmetStripe === '#ffffff' ? c.frame : c.helmetStripe, 1.6), 5.6, 26.0, 0)); // helmet stripe

  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24), new THREE.MeshBasicMaterial({ color: col(c.frame).multiplyScalar(0.8), transparent: true, opacity: 0.14, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, toneMapped: false, side: THREE.DoubleSide }));
  return { bike, rider, wheels, shadow, helmet, underMat, underBase: col(c.frame), riderOnBike: false, trail: makeTrail(c.frame) };
}

// Your helmet shows your engine heat, so you can watch it without looking down at the bar:
// cyan under 50%, yellow to 80%, red above, blinking red while overheated.
const WHITE = col('#ffffff'), MAGENTA = col('#ff2bd6');
const HEAT_COLS = { cool: col('#00f0ff'), warm: col('#ffe600'), hot: col('#ff2040') };
function heatHelmet(m) {
  const mat = new THREE.MeshStandardMaterial({ color: '#101018', metalness: 0.6, roughness: 0.2, emissive: HEAT_COLS.cool.clone(), emissiveIntensity: 1.6 });
  m.helmet.material = mat;
  m.heatMat = mat;
}
function updateHeatHelmet(m, b, t) {
  if (!m.heatMat) return;
  if (g.view && g.view.control === 'burnout') {
    // bars of boost: dim with none, cyan / yellow / magenta for 1 / 2 / 3, flickering white while burning
    const c = b.burnT > 0 ? WHITE : b.meter >= 3 ? MAGENTA : b.meter >= 2 ? HEAT_COLS.warm : HEAT_COLS.cool;
    m.heatMat.emissive.copy(c);
    m.heatMat.emissiveIntensity = b.burnT > 0 ? (Math.sin(t * 30) > 0 ? 2.6 : 1.4) : b.meter >= 1 ? 1.6 : 0.35;
    return;
  }
  const over = b.state === 'overheat';
  const c = over || b.heat > 80 ? HEAT_COLS.hot : b.heat > 50 ? HEAT_COLS.warm : HEAT_COLS.cool;
  const on = !over || Math.sin(t * 25) > 0;
  m.heatMat.emissive.copy(c);
  m.heatMat.emissiveIntensity = on ? (over ? 2.4 : 1.6) : 0.2;
}

// Light trail: a ribbon through the last few positions of the rear wheel, fading out.
const TRAIL_N = 22;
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
function updateTrail(tr, p, upv, on) {
  if (!on) { tr.pts.length = 0; tr.mesh.visible = false; return; }
  tr.mesh.visible = true;
  const last = tr.pts[0];
  if (!last || last.p.distanceToSquared(p) > 4) tr.pts.unshift({ p: p.clone(), u: upv.clone() });
  else { last.p.copy(p); last.u.copy(upv); }
  if (tr.pts.length > TRAIL_N) tr.pts.length = TRAIL_N;
  const pos = tr.mesh.geometry.attributes.position, cols = tr.mesh.geometry.attributes.color;
  const n = tr.pts.length;
  for (let i = 0; i < TRAIL_N; i++) {
    const e = tr.pts[Math.min(i, n - 1)];
    const f = i < n ? Math.pow(1 - i / TRAIL_N, 1.4) * 1.2 : 0;
    pos.setXYZ(i * 2, e.p.x - e.u.x * 1.6, e.p.y - e.u.y * 1.6, e.p.z - e.u.z * 1.6);
    pos.setXYZ(i * 2 + 1, e.p.x + e.u.x * 1.6, e.p.y + e.u.y * 1.6, e.p.z + e.u.z * 1.6);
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

const eLoc = new THREE.Euler(), rearWorld = new THREE.Vector3(), upW = new THREE.Vector3();
const shadowRot = new THREE.Euler(-Math.PI / 2, 0, 0);
function poseBike(m, b, dt) {
  const z = laneZ(b.lane);
  for (const w of m.wheels) w.rotation.z -= (b.v * dt) / 5.5;
  let sx = b.x;
  if (b.state === 'crash') {
    const c = b.crash;
    if (m.riderOnBike) { world.scene.add(m.rider); m.riderOnBike = false; }
    place(m.bike, c.x, z, c.z, eLoc.set(0.5 * Math.sin(c.spin), 0, c.spin, 'YZX'));
    place(m.rider, c.rx, z + 5, c.rz + 4, eLoc.set(0.3, 0, c.rspin + Math.PI / 2, 'XYZ'));
    sx = c.x;
  } else {
    if (!m.riderOnBike) attachRider(m);
    // drift look: the bike points where it's sliding and leans into it
    const dz = (b.latV || 0) * LW;
    let yaw = -Math.atan2(dz, Math.max(b.v, 30)) * 1.6;
    m.driftYaw = (m.driftYaw || 0) + ((b.drifting ? -b.driftSide * 0.55 : 0) - (m.driftYaw || 0)) * Math.min(1, dt * 7);
    yaw += m.driftYaw;
    if (b.spin) yaw += (1 - b.spin.t / SPIN.time) * Math.PI * 2 * b.spin.dir;
    const roll = clamp(dz * 0.02, -0.6, 0.6);
    // wheelies pivot on the rear tyre, so the back wheel stays on the road instead of sinking into it
    const rel = b.air ? 0 : clamp(b.pitch - Math.atan(course.slopeBack(b.x)), 0, 1.4);
    // rotate about the rear axle (local -10, 5.5): keep the axle where it was on the flat
    const ox = -10 + 10 * Math.cos(rel) + 5.5 * Math.sin(rel), oy = 5.5 + 10 * Math.sin(rel) - 5.5 * Math.cos(rel);
    place(m.bike, b.x + ox, z, b.z + oy, eLoc.set(roll, yaw, b.pitch, 'YZX'));
  }
  m.bike.updateMatrixWorld();
  course.frame(sx, F);
  upW.set(F.ux, F.uy, F.uz);
  rearWorld.set(-12, 5.5, 0).applyMatrix4(m.bike.matrixWorld);
  updateTrail(m.trail, rearWorld, upW, b.state !== 'crash' && b.v > 20);
  const g0 = course.height(sx);
  const hAbove = Math.max(0, (b.state === 'crash' ? b.crash.z : b.z) - g0);
  place(m.shadow, sx, z, g0 + 0.35, shadowRot);
  const s = 1 / (1 + hAbove / 60);
  m.shadow.scale.set(16 * s, 6 * s, 1);
  m.shadow.material.opacity = 0.14 * s;
}

// ---------- particles ----------
const MAXP = 700;
const parts = [];
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(MAXP * 3), pCol = new Float32Array(MAXP * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const pMat = new THREE.PointsMaterial({ size: 1.8, vertexColors: true, sizeAttenuation: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const points = new THREE.Points(pGeo, pMat);
points.frustumCulled = false;
// x = course distance, y = height above the road line, z = lateral; velocity in the same course axes
function spawn(x, y, z, vx, vy, vz, color, life = 0.5) {
  if (parts.length >= MAXP) return;
  const c = col(color);
  const p = worldPos(x, z, y, new THREE.Vector3());
  parts.push({
    x: p.x, y: p.y, z: p.z,
    vx: F.tx * vx + F.ux * vy + F.rx * vz, vy: F.ty * vx + F.uy * vy + F.ry * vz, vz: F.tz * vx + F.uz * vy + F.rz * vz,
    life, r: c.r, g: c.g, b: c.b,
  });
}
function updateParticles(dt) {
  for (const p of parts) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.vy -= 220 * dt; }
  for (let i = parts.length - 1; i >= 0; i--) if (parts[i].life <= 0) parts.splice(i, 1);
  for (let i = 0; i < MAXP; i++) {
    const p = parts[i];
    if (p) { pPos[i * 3] = p.x; pPos[i * 3 + 1] = p.y; pPos[i * 3 + 2] = p.z; pCol[i * 3] = p.r; pCol[i * 3 + 1] = p.g; pCol[i * 3 + 2] = p.b; }
    else pPos[i * 3 + 1] = -9999;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

// speed streaks around the camera, in camera space
const STREAKS = 110;
const streakGeo = new THREE.BufferGeometry();
const sPos = new Float32Array(STREAKS * 6);
streakGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
const streakMat = new THREE.LineBasicMaterial({ color: '#9ff8ff', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const streaks = new THREE.LineSegments(streakGeo, streakMat);
streaks.frustumCulled = false;
const streakData = Array.from({ length: STREAKS }, () => ({ d: Math.random() * 500, a: Math.random() * Math.PI * 2, r: 22 + Math.random() * 60 }));
const sA = new THREE.Vector3(), sB = new THREE.Vector3();
function updateStreaks(dt, sp) {
  const v = g.player.v;
  streakMat.opacity = clamp((sp - 0.55) * 1.6, 0, 0.7);
  const len = 8 + v * 0.18;
  camera.updateMatrixWorld();
  streakData.forEach((s, i) => {
    s.d -= v * 2.2 * dt;
    if (s.d < 10) { s.d = 300 + Math.random() * 250; s.a = Math.random() * Math.PI * 2; s.r = 22 + Math.random() * 60; }
    const x = Math.cos(s.a) * s.r * 1.3, y = Math.sin(s.a) * s.r;
    sA.set(x, y, -s.d).applyMatrix4(camera.matrixWorld);
    sB.set(x, y, -s.d - len).applyMatrix4(camera.matrixWorld);
    sPos.set([sA.x, sA.y, sA.z, sB.x, sB.y, sB.z], i * 6);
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
function setTheme() {
  const r = document.documentElement;
  r.style.setProperty('--accent', PAL.neonA);
  r.style.setProperty('--accent2', PAL.neonB);
  r.classList.add('t2084');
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

// The race being run (g.race) and the race being drawn (g.view): the same object in single
// player; in multiplayer the view is the confirmed race run on to our newest input (prediction).
const g = {
  state: 'title', mode: 'race', race: null, view: null, me: 0, models: [], paused: false,
  slow: 0, shake: 0, kick: 0, results: null, menuSel: 0, menu: [], fov: 62, time: 0, camX: 0,
  lastCount: 99, seed: null, mp: null, drafting: false,
  get bikes() { return this.view ? this.view.bikes : []; },
  get player() { return this.view ? this.view.bikes[this.me] : null; },
  // your race clock: stops at your finish (or when the race ends before you get home)
  get raceTime() {
    if (!this.view) return 0;
    const p = this.player;
    if (p && p.finished) return p.finishTime;
    if (this.results) return this.results.time;
    return Math.max(0, this.view.t);
  },
  get position() { return this.view ? Sim.standings(this.view).indexOf(this.me) + 1 : 1; },
};
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
const cam = { init: false, view: null, lat: 0, h: 0, lookLat: 0, lookH: 0, up: new THREE.Vector3(0, 1, 0) };
let playerLight = null;

// Paint by grid slot (the same on every phone): slot 0 yellow, then the rival colours.
const slotColors = (slot, demo) => (demo ? RIVAL_COLORS[slot % RIVAL_COLORS.length] : slot === 0 ? PLAYER_COLORS : RIVAL_COLORS[(slot - 1) % RIVAL_COLORS.length]);

function setup(mode, { demo = false, seed = null, humans = 1, me = 0, control = settings.control } = {}) {
  if (!course) course = new Course();
  if (!world) {
    world = buildWorld();
    world.scene.add(points, streaks);
    playerLight = new THREE.PointLight('#00f0ff', 70, 60, 1.6);
    world.scene.add(playerLight);
    setTheme();
  } else {
    for (const m of g.models) world.scene.remove(m.bike, m.rider, m.shadow, m.trail.mesh);
  }
  scene = world.scene;
  renderPass.scene = scene;
  parts.length = 0;
  g.mode = demo ? 'demo' : mode;
  g.results = null; g.slow = 0; g.shake = 0; g.kick = 0; g.lastCount = 99; g.me = me; g.drafting = false;
  const s = seed != null ? seed : g.seed != null ? g.seed : (Date.now() & 0xffff) + 1;
  g.race = Sim.createRace(course, { seed: s, humans, mode, demo, control });
  applyControls(control);
  g.view = g.race;
  for (const b of g.race.bikes) b.colors = slotColors(b.slot, demo);
  g.models = g.race.bikes.map((b) => {
    const m = makeBikeModel(b.colors);
    if (b.slot === me && !demo) heatHelmet(m);
    attachRider(m);
    world.scene.add(m.bike, m.shadow, m.trail.mesh);
    return m;
  });
  playerLight.color.set(g.player.colors.frame);
  cam.init = false;
}

function startRace(mode, opts = {}) {
  setup(mode, opts);
  g.state = 'countdown';
  g.paused = false;
  panel.classList.add('hidden');
  hud.classList.remove('hidden');
  $('h-posbox').classList.toggle('hidden', mode !== 'race');
  applyView();
  input.clear();
}

function toTitle() {
  if (g.mp) leaveMulti();
  setup('race', { demo: true });
  g.state = 'title';
  g.paused = false;
  g.menuSel = 0;
  hud.classList.add('hidden');
  cdEl.textContent = '';
  applyView();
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
    ...(MP_AVAILABLE ? [{ id: 'mp', label: 'RACE A FRIEND' }] : []),
    ...(SHOW_CONTROLS ? [{ id: 'ctrl', label: `CONTROLS  < ${CONTROL_NAMES[settings.control]} >`, lr: true }] : []),
    { id: 'view', label: `CAMERA  < ${VIEW_NAMES[settings.view]} >`, lr: true },
    ...(IN_APP ? [] : [{ id: '2d', label: 'BACK TO 2D GAME' }]), // the phone app is the 3D game only
  ];
}

function showTitle() {
  panel.classList.remove('hidden');
  $('p-sub').textContent = COURSE_NAME;
  const bt = getBest('time'), br = getBest('race');
  $('p-body').innerHTML = `BEST RACE ${fmtTime(br)} &nbsp; BEST TRIAL ${fmtTime(bt)}<br>QUALIFY ${fmtTime(course.def.qualify)}`;
  const drift = settings.control === 'drift';
  $('p-hint').innerHTML = settings.control === 'burnout'
    ? (input.isTouch ? 'AUTO THROTTLE &middot; BRAKE &middot; BOOST FIRES A BAR &middot; LEFT / RIGHT = STEER' : 'AUTO THROTTLE &nbsp; Z = BRAKE &nbsp; X = BOOST (FIRES A BAR, HOLD TO CHAIN) &nbsp; &#8592; &#8594; = STEER')
      + '<br>EARN BOOST: TAKEDOWNS (+1 BAR), SHOVES, BIG AIR, SLIPSTREAM, YELLOW PADS &middot; SPUN OUT = &minus;&frac12; BAR'
    : drift
    ? (input.isTouch ? 'AUTO THROTTLE &middot; BRAKE &middot; HOLD DRIFT &middot; TAP NITRO &middot; LEFT / RIGHT = STEER'
      : 'AUTO THROTTLE &nbsp; Z = BRAKE &nbsp; X / SHIFT = DRIFT (HOLD) &nbsp; SPACE = NITRO &nbsp; &#8592; &#8594; = STEER')
      + '<br>DRIFT THROUGH BENDS TO KEEP YOUR SPEED, LET GO FOR A KICK &middot; YELLOW PADS = +1 NITRO'
    : input.isTouch
      ? 'AUTO THROTTLE &middot; BRAKE / BOOST &middot; LEFT / RIGHT = STEER'
        + '<br>TUCK IN BEHIND A RIDER TO SLIPSTREAM, THEN BOOST PAST'
      : 'AUTO THROTTLE &nbsp; Z = BRAKE &nbsp; X = BOOST &nbsp; &#8592; &#8594; = STEER<br>SIDE SWIPE RIVALS A LANE &middot; CUT ACROSS THEIR FRONT WHEEL TO SPIN THEM OUT'
        + '<br>TUCK IN BEHIND A RIDER TO SLIPSTREAM, THEN BOOST PAST &nbsp; C = CAMERA';
  renderMenu(titleItems());
}

function showResults() {
  const r = g.results;
  panel.classList.remove('hidden');
  if (r.mp && g.mp) {
    $('p-sub').textContent = 'RACE RESULT';
    const order = Sim.standings(g.race);
    $('p-body').innerHTML = order.map((s, i) => {
      const b = g.race.bikes[s];
      const name = b.human ? esc(g.mp.names[s] || 'RIDER') : 'CPU';
      const me = s === g.me ? ' class="good"' : '';
      return `<span${me}>${i + 1}. <span style="color:${b.colors.frame}">&#9679;</span> ${name}${b.finished ? ` ${fmtTime(b.finishTime)}` : ''}</span>`;
    }).join('<br>');
    $('p-hint').textContent = party && party.isHost ? '' : 'THE HOST STARTS THE NEXT RACE';
    g.menuSel = 0;
    renderMenu(party && party.isHost ? [{ id: 'mp-again', label: 'RACE AGAIN' }, { id: 'mp-lobby', label: 'LOBBY' }] : [{ id: 'mp-lobby', label: 'LOBBY' }, { id: 'mp-leave', label: 'LEAVE' }]);
    return;
  }
  $('p-sub').textContent = r.mode === 'race' ? 'RACE RESULT' : 'TIME TRIAL';
  let html = `TIME ${fmtTime(r.time)}`;
  if (r.mode === 'race') html = `<span class="${r.position === 1 ? 'good' : ''}">${ordinal(r.position)} PLACE</span><br>` + html;
  else html += `<br><span class="${r.qualified ? 'good' : 'bad'}">${r.qualified ? 'QUALIFIED!' : 'MISSED QUALIFYING'} (${fmtTime(course.def.qualify)})</span>`;
  html += `<br>${r.isBest ? '<span class="good">NEW BEST!</span>' : `BEST ${fmtTime(r.prev)}`}`;
  $('p-body').innerHTML = html;
  $('p-hint').textContent = '';
  g.menuSel = 0;
  renderMenu([{ id: 'retry', label: 'RETRY' }, { id: 'menu', label: 'MENU' }]);
}

// Pause menu: resume, restart the race, or quit back to the title menu.
function pauseGame() {
  g.paused = true;
  g.menuSel = 0;
  panel.classList.remove('hidden');
  $('p-sub').textContent = 'PAUSED';
  $('p-body').innerHTML = '';
  $('p-hint').textContent = '';
  if (g.mp) {
    $('p-body').innerHTML = '<small>THE RACE CARRIES ON WHILE THIS IS OPEN</small>';
    renderMenu([{ id: 'resume', label: 'RESUME' }, { id: 'mp-leave', label: party && party.isHost ? 'END RACE FOR EVERYONE' : 'LEAVE RACE' }]);
    return;
  }
  renderMenu([{ id: 'resume', label: 'RESUME' }, { id: 'restart', label: 'RESTART' }, { id: 'menu', label: 'QUIT TO MENU' }]);
}
function resume() {
  g.paused = false;
  panel.classList.add('hidden');
  input.clear();
}

function activate(it, dir) {
  sfx.select();
  if (it.id === 'race' || it.id === 'time') startRace(it.id);
  else if (it.id === 'view') { cycleView(dir); showTitle(); }
  else if (it.id === 'ctrl') { settings.control = CONTROLS[(CONTROLS.indexOf(settings.control) + dir + CONTROLS.length) % CONTROLS.length]; store.set('control3d', settings.control); applyControls(settings.control); showTitle(); }
  else if (it.id === '2d') location.href = 'index.html';
  else if (it.id === 'retry') startRace(g.results.mode);
  else if (it.id === 'menu') toTitle();
  else if (it.id === 'resume') resume();
  else if (it.id === 'restart') startRace(g.mode);
  else if (it.id === 'mp') openLobby();
  else if (it.id === 'mp-host') { newParty('host'); showLobby(); }
  else if (it.id === 'mp-join') { newParty('guest'); showLobby(); }
  else if (it.id === 'mp-joinhost') { party.join(it.host); showLobby(); }
  else if (it.id === 'mp-start') party.startRace({ seed: (Math.random() * 0x7fffffff) | 0, mode: 'race', control: settings.control });
  else if (it.id === 'mp-leave') { leaveMulti(); if (g.state === 'lobby') { g.menuSel = 0; showLobby(); } else toTitle(); }
  else if (it.id === 'mp-again') { party.endRace(); party.startRace({ seed: (Math.random() * 0x7fffffff) | 0, mode: 'race', control: settings.control }); }
  else if (it.id === 'mp-lobby') { if (party && party.isHost) party.endRace(); g.mp = null; setup('race', { demo: true }); hud.classList.add('hidden'); openLobby(); }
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

function applyView() {
  const chase = settings.view === 'chase';
  if (world) for (const o of world.nearSide) o.visible = chase;
}
function cycleView(dir = 1) {
  const i = VIEWS.indexOf(settings.view);
  settings.view = VIEWS[(i + dir + VIEWS.length) % VIEWS.length];
  store.set('view3d', settings.view);
  applyView();
}
window.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyC' || g.state === 'title') return;
  cycleView(1);
  pop(`CAMERA: ${VIEW_NAMES[settings.view]}`, '#ffffff');
});

// ---------- running the race ----------
// ---------- multiplayer (ported from Farmyard Rally: js/net/link.js, party.js, lockstep.js) ----------
// One phone hosts, up to three join. Every phone runs the same race from the host's seed and only
// inputs travel (lockstep). Empty grid places go to CPU riders; a player who leaves is taken over.
const MP_AVAILABLE = !!Link.available();
let party = null;
let simId = null;

function playerName() {
  let n = store.get('mpname');
  if (!n) {
    n = 'RIDER ' + Math.floor(10 + Math.random() * 90);
    store.set('mpname', n);
  }
  return n;
}

// Phones on different builds would see different races: the party refuses to mix them.
function simFingerprint() {
  if (simId) return simId;
  const r = Sim.createRace(course, { seed: 1, humans: 2 });
  for (let i = 0; i < 600; i++) {
    const a = Sim.decodeInput(Sim.encodeInput({ steer: Math.sin(i / 23), turbo: i % 200 < 40 }));
    const b = Sim.decodeInput(Sim.encodeInput({ steer: Math.cos(i / 31), brake: i % 500 > 480 }));
    Sim.step(r, { 0: a, 1: b });
  }
  simId = Sim.hashState(r).toString(36);
  return simId;
}

function newParty(role) {
  const transport = Link.createTransport();
  if (!transport) return;
  party = createParty({
    transport,
    role,
    name: playerName(),
    color: '#ffffff',
    build: simFingerprint(),
    onChange: () => { if (g.state === 'lobby') showLobby(); },
    onStart: startMultiRace,
    onRace: (msg) => g.mp && g.mp.ls.receive(msg),
    onLeft: (slot, name) => {
      if (!g.mp) return;
      g.mp.ls.drop(slot);
      pop(`${name} LEFT`, '#ffd21f');
    },
    onEnded: (why) => {
      if (why !== 'host-left') return;
      leaveMulti();
      toTitle();
      banner('HOST LEFT', 'THE RACE IS OVER', 3);
    },
  });
  party.start();
}

function leaveMulti() {
  if (party) party.leave();
  party = null;
  g.mp = null;
}

function openLobby() {
  g.state = 'lobby';
  g.menuSel = 0;
  showLobby();
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const nameList = (players) => players.map((p) => `<span style="color:${slotColors(p.slot, false).frame}">&#9679;</span> ${esc(p.name)}`).join('<br>');

function showLobby() {
  panel.classList.remove('hidden');
  $('p-sub').textContent = 'RACE A FRIEND';
  $('p-hint').innerHTML = 'UP TO 4 PHONES NEARBY &middot; NO WI-FI NEEDED<br>EMPTY GRID PLACES GO TO CPU RIDERS';
  const sel = g.menuSel;
  if (!party) {
    $('p-body').innerHTML = `YOU ARE <b>${esc(playerName())}</b>`;
    renderMenu([{ id: 'mp-host', label: 'HOST A RACE' }, { id: 'mp-join', label: 'JOIN A RACE' }, { id: 'menu', label: 'BACK' }]);
    return;
  }
  const st = party.state();
  const trouble = st.error ? '<br><span class="bad">CAN\'T REACH PHONES NEARBY. CHECK SETTINGS &rsaquo; GIGGABIKE &rsaquo; LOCAL NETWORK</span>' : '';
  if (st.isHost) {
    const ready = st.players.length >= 2 && st.measured;
    $('p-body').innerHTML = `${nameList(st.players)}<br><small>${st.players.length < 2 ? 'WAITING FOR RIDERS TO JOIN...' : ready ? `READY &middot; ${st.rtt} MS` : 'CHECKING THE LINK...'}</small>${trouble}`;
    renderMenu([...(ready ? [{ id: 'mp-start', label: 'START RACE' }] : []), { id: 'mp-leave', label: 'STOP HOSTING' }]);
  } else if (st.mySlot != null) {
    $('p-body').innerHTML = `${nameList(st.players)}<br><small>WAITING FOR THE HOST TO START</small>${trouble}`;
    renderMenu([{ id: 'mp-leave', label: 'LEAVE' }]);
  } else {
    const why = st.rejected === 'version' ? 'THAT PHONE HAS A DIFFERENT VERSION' : st.rejected === 'full' ? 'THAT RACE IS FULL' : st.rejected === 'racing' ? 'THAT RACE HAS STARTED' : st.rejected ? 'COULDN\'T JOIN' : '';
    $('p-body').innerHTML = (st.joinedTo ? 'JOINING...' : st.hosts.length ? 'PICK A RACE TO JOIN' : 'LOOKING FOR RACES NEARBY...') + (why ? `<br><span class="bad">${why}</span>` : '') + trouble;
    renderMenu([...st.hosts.map((h) => ({ id: 'mp-joinhost', host: h.id, label: `JOIN ${h.name.toUpperCase()}` })), { id: 'mp-leave', label: 'BACK' }]);
  }
  g.menuSel = Math.min(sel, g.menu.length - 1);
  renderMenu(g.menu);
}

// Every phone builds the same race from the host's start message.
function startMultiRace(race) {
  if (race.me == null) return;
  startRace('race', { seed: race.seed, humans: race.players.length, me: race.me, control: CONTROLS.includes(race.control) ? race.control : 'boost' });
  const ls = createLockstep({
    sim: g.race,
    me: race.me,
    slots: race.slots,
    delay: race.delay,
    isHost: party.isHost,
    raceId: race.seed,
    send: (msg, reliable) => party && party.send(msg, reliable),
    onDesync: (slot) => party && party.send(ls.resyncMessage(slot), true),
  });
  g.mp = { race, ls, names: race.players.map((p) => p.name) };
}

// Every drawn frame in a multiplayer race: step the confirmed race as far as everyone's inputs
// allow, then draw it run on to our newest input (so our own bike answers at once).
function mpTick(dt) {
  const { ls } = g.mp;
  ls.tick(dt, () => localInput());
  afterStep(g.race);
  g.view = ls.predict();
  if (ls.stalled > 0.4) {
    const names = ls.waitingFor().map((s) => g.mp.names[s]).filter(Boolean);
    banner('WAITING', `FOR ${(names.join(' & ') || 'THE OTHERS').toUpperCase()}`, 0.3);
  }
  // the others had their time to finish: race over
  if (g.race.done && (g.state === 'race' || g.state === 'countdown')) finishRun();
}


let goPresses = 0;

// The bike accelerates by itself. GO brakes, TURBO boosts, left/right steer.
// There is no lean in 3D: in the air the bike lines itself up for the landing.
// Mash GO after a crash to get back on sooner.
function localInput() {
  const r = input.state();
  const steer = (r.right ? 1 : 0) - (r.left ? 1 : 0);
  const mash = goPresses > 0;
  goPresses = 0;
  if (g.race && g.race.control === 'drift') {
    // DRIFT controls: Z brakes, X / Shift (the BOOST button, now DRIFT) drifts, Space or NITRO fires a nitro
    const nitro = nitroPresses > 0 || input.consume('nitro') > 0 || !!r.nitro;
    nitroPresses = 0;
    const brake = (input.keys.has('KeyZ') || input.keys.has('KeyJ') || input.touchBtns.has('go') || !!r.brakeKey);
    return { steer, brake, turbo: false, mash, drift: !!r.turbo || !!r.drift, nitro };
  }
  return { steer, brake: r.go, turbo: r.turbo, mash };
}
let nitroPresses = 0;
window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.repeat) nitroPresses++; });

// The control buttons and HUD follow the race's control style.
function applyControls(control) {
  const drift = control === 'drift';
  const t = document.querySelector('.b-turbo');
  if (t) t.textContent = drift ? 'DRIFT' : 'BOOST';
  const n = document.querySelector('.b-nitro');
  if (n) n.classList.toggle('hidden', !drift);
  const lbl = document.querySelector('.temp .lbl');
  if (lbl) lbl.textContent = drift ? 'NITRO' : control === 'burnout' ? 'BOOST' : 'TEMP';
}

// One frame of a single-player race (or the title demo).
function stepRace() {
  const inputs = g.mode === 'demo' ? {} : { [g.me]: Sim.decodeInput(Sim.encodeInput(localInput())) };
  Sim.step(g.race, inputs);
  afterStep(g.race);
}

// After the confirmed race steps: countdown, effects, finishing.
function afterStep(race) {
  if (g.mode !== 'demo' && g.state === 'countdown') {
    const c = race.t < 0 ? Math.ceil(-race.t) : 0;
    if (c !== g.lastCount) {
      g.lastCount = c;
      if (c <= 3) sfx.countdown(c === 0);
      cdEl.textContent = c > 3 ? '' : c > 0 ? String(c) : 'GO!';
      if (c === 0) { g.state = 'race'; setTimeout(() => { if (cdEl.textContent === 'GO!') cdEl.textContent = ''; }, 700); }
    }
  }
  processEvents(race);
  if (g.mode === 'demo' && race.done && g.state === 'title') toTitle();
}

// Sounds, sparks and words for what happened in the race.
function processEvents(race) {
  const evs = race.events.splice(0);
  for (const e of evs) {
    const b = race.bikes[e.slot];
    if (!b) continue;
    const z = laneZ(b.lane);
    const me = e.slot === g.me && g.mode !== 'demo';
    const near = Math.abs(b.x - g.player.x) < 300;
    switch (e.type) {
      case 'crash':
        if (me || near) sfx.crash();
        for (let i = 0; i < 40; i++) spawn(b.x, b.z + 3, z, (Math.random() - 0.3) * 140, Math.random() * 140, (Math.random() - 0.5) * 80, i % 3 ? b.colors.frame : '#ffffff', 0.8);
        if (me) { pop('CRASH!', '#ff6b6b'); g.shake = 0.4; g.kick = 1; }
        break;
      case 'land':
        if (e.impact > 120) {
          if (me) { sfx.land(); g.shake = Math.max(g.shake, 0.12); }
          for (let i = 0; i < 8; i++) spawn(b.x - 6, b.z, z + (Math.random() - 0.5) * 8, -20 - Math.random() * 60, 20 + Math.random() * 40, (Math.random() - 0.5) * 40, PAL.neonB, 0.5);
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
      case 'scrape':
        if (me) { g.shake = Math.max(g.shake, 0.08); if (Math.random() < 0.3) sfx.land(); }
        for (let i = 0; i < 3; i++) spawn(b.x, b.z + 4, laneZ(b.lat) + e.side * 9, -b.v * 0.4, 20 + Math.random() * 40, (Math.random() - 0.5) * 30, '#ffe600', 0.3);
        break;
      case 'bump':
        if (me) { sfx.land(); g.shake = Math.max(g.shake, 0.15); pop('BUMP', '#ffd21f'); }
        break;
      case 'shove': {
        const by = race.bikes[e.by];
        const x = (b.x + by.x) / 2, zz = (laneZ(b.lat) + laneZ(by.lat)) / 2;
        for (let i = 0; i < 10; i++) spawn(x, b.z + 8, zz, (Math.random() - 0.5) * 60, 20 + Math.random() * 60, (Math.random() - 0.5) * 60, i % 2 ? '#ffe600' : '#ffffff', 0.35);
        if (g.mode === 'demo') break;
        if (e.by === g.me) { pop('SHOVE!', '#7dff8a'); sfx.land(); g.shake = Math.max(g.shake, 0.12); }
        else if (me) { pop('SHOVED!', '#ffd21f'); sfx.land(); g.shake = Math.max(g.shake, 0.2); }
        break;
      }
      case 'spin':
        for (let i = 0; i < 18; i++) spawn(b.x, b.z + 4, laneZ(b.lat), (Math.random() - 0.5) * 90, 20 + Math.random() * 60, (Math.random() - 0.5) * 90, i % 2 ? b.colors.frame : '#ffe600', 0.5);
        if (g.mode === 'demo') break;
        if (me) { pop('SPIN OUT!', '#ff6b6b'); sfx.crash(); g.shake = Math.max(g.shake, 0.3); g.kick = Math.max(g.kick, 0.6); }
        else if (e.by === g.me) { pop(g.race.control === 'burnout' ? 'TAKEDOWN! +1 BAR' : 'TAKEDOWN!', '#7dff8a'); sfx.perfect(); }
        break;
      case 'nitro':
        if (me) { sfx.boost(); pop('NITRO!', '#ff4fd8'); g.kick = Math.max(g.kick, 0.8); }
        for (let i = 0; i < 16; i++) spawn(b.x - 10, b.z + 6, z + (Math.random() - 0.5) * 6, -90 - Math.random() * 90, Math.random() * 30, (Math.random() - 0.5) * 20, i % 2 ? '#ff4fd8' : '#ffffff', 0.4);
        break;
      case 'burn':
        if (me) { sfx.boost(); pop('BOOST!', '#ffffff'); g.kick = Math.max(g.kick, 0.8); }
        for (let i = 0; i < 16; i++) spawn(b.x - 10, b.z + 6, z + (Math.random() - 0.5) * 6, -90 - Math.random() * 90, Math.random() * 30, (Math.random() - 0.5) * 20, i % 2 ? b.colors.frame : '#ffffff', 0.4);
        break;
      case 'meterGain':
        if (me && e.why === 'pad') { sfx.coin(); pop('+BOOST', '#ffe600'); }
        else if (me && e.why === 'air') pop('BIG AIR +BOOST', '#7ff6ff');
        break;
      case 'meterBar':
        if (me) sfx.coin();
        break;
      case 'nitroPickup':
        if (me) { sfx.coin(); pop(e.why === 'drift' ? 'DRIFT +NITRO' : e.why === 'draft' ? 'SLIPSTREAM +NITRO' : e.why === 'catchup' ? 'CATCH-UP +NITRO' : '+NITRO', '#ff4fd8'); }
        break;
      case 'drift':
        if (me) sfx.noise(0.25, 0.08, 1800);
        break;
      case 'driftKick':
        if (me) { pop(e.power > 100 ? 'BIG DRIFT KICK!' : 'DRIFT KICK', '#7ff6ff'); sfx.perfect(); g.kick = Math.max(g.kick, 0.5); }
        break;
      case 'finish':
        if (me && (g.state === 'race' || g.state === 'countdown')) finishRun();
        break;
      default:
    }
  }
}

// Every drawn frame: dust, slipstream wind, overheat smoke, engine sound (visual only).
function frameEffects() {
  const P = g.player;
  if (!P) return;
  for (const b of g.bikes) {
    if (b.state === 'ride' && !b.air && b.v > 50 && Math.random() < 0.4 && Math.abs(b.x - P.x) < 500) {
      spawn(b.x - 11, b.z + 1, laneZ(b.lane) + (Math.random() - 0.5) * 4, -10 - Math.random() * 30, 10 + Math.random() * 25, (Math.random() - 0.5) * 20, Math.random() < 0.5 ? b.colors.frame : PAL.neonB, 0.45);
    }
    if (b.state === 'overheat' && Math.random() < 0.6) spawn(b.x - 2, b.z + 14, laneZ(b.lane), -10 + Math.random() * 20, 30 + Math.random() * 20, (Math.random() - 0.5) * 10, Math.random() < 0.5 ? '#9a9a9a' : '#d0d0d0', 0.9);
  }
  if (g.mode === 'demo') { sfx.engine(false, 0, false); return; }
  if (P.drafting && Math.random() < 0.6) spawn(P.x + 20, P.z + 6 + Math.random() * 14, laneZ(P.lane) + (Math.random() - 0.5) * 12, -P.v * 1.4, 0, 0, '#9ff8ff', 0.25);
  if (P.drafting && !g.drafting) pop('SLIPSTREAM', '#7ff6ff');
  g.drafting = P.drafting;
  if (g.state === 'countdown') { const pi = input.state(); sfx.engine(true, pi.turbo ? 90 : 40, pi.turbo); }
  else sfx.engine(P.state !== 'crash', P.v, P.turboOn);
}

function finishRun() {
  const t = g.player.finished ? g.player.finishTime : g.race.t;
  const mp = !!g.mp;
  const prev = mp ? null : getBest(g.mode);
  const r = { mode: g.mode, mp, time: t, position: g.position, prev, isBest: !mp && (prev == null || t < prev), qualified: t <= course.def.qualify };
  if (r.isBest) store.set(bestKey(g.mode), t.toFixed(3));
  sfx.finish();
  banner('FINISH!', g.mode === 'race' ? `${ordinal(r.position)} PLACE` : fmtTime(t), 2.5);
  g.results = r;
  g.resultsTimer = 0;
  g.state = 'finished';
  input.clear();
}

// ---------- camera ----------
// The camera sits at a course position (distance, lateral, height) so it follows bends and banking.
const vWant = new THREE.Vector3(), vLook = new THREE.Vector3();
// Each view frames your bike well ahead of the camera, so riders coming up behind you are in shot early.
function camSpec(view, pz, lz, sp) {
  if (view === 'chase') return { dx: -105 - sp * 14, lat: lz * 0.5, h: pz + 88, ldx: 70, llat: lz * 0.8, lh: pz };
  return { dx: -112 - sp * 12, lat: 98 + lz * 0.4, h: pz * 0.8 + 80, ldx: 58, llat: lz * 0.5, lh: pz * 0.8 + 2 }; // 45
}
function updateCamera(dt) {
  const p = g.player;
  const crash = p.state === 'crash';
  const px = crash ? p.crash.x : p.x;
  const pz = crash ? p.crash.z : p.z;
  const lz = laneZ(p.lane);
  const sp = clamp(p.v / (PHYS.V_PAD * SPEED), 0, 1.2);
  const view = settings.view;
  const c = camSpec(view, pz, lz, sp);
  if (!cam.init || cam.view !== view) Object.assign(cam, { lat: c.lat, h: c.h, lookLat: c.llat, lookH: c.lh, init: true, view });
  const kh = 1 - Math.exp(-dt * 5), kl = 1 - Math.exp(-dt * 6);
  cam.h += (c.h - cam.h) * kh;
  cam.lat += (c.lat - cam.lat) * kl;
  cam.lookH += (c.lh - cam.lookH) * kh;
  cam.lookLat += (c.llat - cam.lookLat) * kl;
  const cx = px + c.dx;
  if (view === 'chase') cam.h = Math.max(cam.h, course.height(cx) + 45);
  worldPos(cx, cam.lat, cam.h, vWant);
  worldPos(px + c.ldx, cam.lookLat, cam.lookH, vLook);
  camPos.copy(vWant);
  camLook.copy(vLook);
  camera.position.copy(camPos);
  if (g.shake > 0) camera.position.add(vTmp.set((Math.random() - 0.5) * 6 * g.shake, (Math.random() - 0.5) * 6 * g.shake, (Math.random() - 0.5) * 6 * g.shake));
  // bank with the road
  course.frame(px, F);
  cam.up.lerp(vU.set(F.ux, F.uy, F.uz), Math.min(1, dt * 4)).normalize();
  camera.up.copy(cam.up);
  camera.lookAt(camLook);
  if (view === 'chase') camera.rotateZ(-clamp((p.latV || 0) * 0.03, -0.08, 0.08));
  const base = view === 'chase' ? 60 : view === '45' ? 56 : 50;
  const fov = base + sp * 14 + (p.turboOn ? 4 : 0) + g.kick * 6;
  g.fov += (fov - g.fov) * Math.min(1, dt * 3);
  const hMin = ((view === 'chase' ? 80 : 70) * Math.PI) / 180;
  const vNeeded = (2 * Math.atan(Math.tan(hMin / 2) / camera.aspect) * 180) / Math.PI;
  camera.fov = Math.min(100, Math.max(g.fov, vNeeded));
  camera.updateProjectionMatrix();
  for (const [obj, ox, oy, oz] of world.follow) obj.position.set(camPos.x + ox, oy, camPos.z + oz);
  world.grid.position.set(Math.round(camPos.x / 50) * 50, -2, Math.round(camPos.z / 50) * 50);
  g.kick = Math.max(0, g.kick - dt * 1.5);
  lensPass.uniforms.amount.value = 0.003 + sp * 0.01 + g.kick * 0.03;
  g.camX = cx;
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
  const p = g.player;
  const sector = clamp(Math.floor(((p.x - START_X) / course.length) * course.sectors) + 1, 1, course.sectors);
  $('h-lap').textContent = `${sector}/${course.sectors}`;
  $('h-time').textContent = fmtTime(g.raceTime);
  $('h-pos').textContent = ordinal(g.position);
  $('h-speed').textContent = String(Math.round(p.v * 0.55));
  const te = $('h-temp');
  if (g.view.control === 'drift') {
    // nitro charges: one block each (out of 5), bright while a nitro is firing
    // the part-built next charge (from drifting) shows as a partly filled block
    const fill = Math.min(5, p.nitros + (p.nitros < 5 ? p.driftCharge || 0 : 0));
    te.style.width = `${(fill / 5) * 100}%`;
    te.style.background = p.nitroT > 0 ? '#ffffff' : 'repeating-linear-gradient(90deg, #ff4fd8 0 calc(20% - 3px), transparent calc(20% - 3px) 20%)';
    te.style.backgroundSize = fill ? `${100 / (fill / 5)}% 100%` : '';
  } else if (g.view.control === 'burnout') {
    // the boost meter: three bars, white while a bar is burning
    te.style.width = `${(p.meter / 3) * 100}%`;
    const c = p.burnT > 0 ? '#ffffff' : p.meter >= 3 ? '#ff2bd6' : p.meter >= 2 ? '#ffe600' : '#00f0ff';
    te.style.background = `repeating-linear-gradient(90deg, ${c} 0 calc(${100 / Math.max(p.meter, 0.01)}% - 3px), transparent calc(${100 / Math.max(p.meter, 0.01)}% - 3px) ${100 / Math.max(p.meter, 0.01)}%)`;
    te.style.backgroundSize = '';
  } else {
    te.style.width = `${p.heat}%`;
    te.style.background = p.state === 'overheat' || p.heat > 80 ? '#ff2040' : p.heat > 50 ? '#ffe600' : '#00f0ff';
  }
  te.classList.toggle('hot', p.state === 'overheat');
  $('h-draft').classList.toggle('on', !!p.drafting);
  // keep the pause button a clear gap below the POS box, whatever size the box ends up
  const pb = $('h-posbox').getBoundingClientRect();
  const pauseTop = Math.round(pb.bottom + 12) + 'px';
  const pauseEl = document.querySelector('.b-pause');
  if (pb.height && pauseEl && pauseEl.style.top !== pauseTop) pauseEl.style.top = pauseTop;
  $('h-prog').style.width = `${clamp((p.x - START_X) / course.length, 0, 1) * 100}%`;
}

// ---------- main loop ----------
function frameLogic(dt) {
  if (input.consume('mute')) sfx.toggleMute();
  if (g.state === 'title' || g.state === 'lobby') { menuLogic(); input.consume('pause'); return; }
  if (g.state === 'finished') {
    g.resultsTimer += dt;
    if (g.resultsTimer > 1.6 && panel.classList.contains('hidden')) showResults();
    if (!panel.classList.contains('hidden')) menuLogic();
    else input.clear();
    return;
  }
  if (input.consume('pause')) {
    if (g.paused) resume(); else pauseGame();
    input.clear();
  }
  if (g.paused) {
    menuLogic();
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

let last = performance.now();
let acc = 0;
function frame(now) {
  adaptQuality((now - last) / 1000);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  g.time += dt;
  frameLogic(dt);
  g.shake = Math.max(0, g.shake - dt);
  if (g.mp) mpTick(dt); // multiplayer: the race never pauses
  else if (!g.paused) {
    const scale = g.slow > 0 ? 0.35 : 1;
    g.slow = Math.max(0, g.slow - dt);
    acc += dt * scale;
    let n = 0;
    while (acc >= DT && n++ < 8) { stepRace(); acc -= DT; }
    if (n >= 8) acc = 0;
  }
  if (g.paused && !g.mp) sfx.engine(false, 0, false);
  else frameEffects();
  g.bikes.forEach((b, i) => poseBike(g.models[i], b, dt));
  if (g.models[g.me]) updateHeatHelmet(g.models[g.me], g.player, g.time);
  if (g.view && g.view.control === 'burnout') {
    g.bikes.forEach((b, i) => {
      const m = g.models[i];
      const k = b.burnT > 0 ? 4 + Math.sin(g.time * 30) : 0.5 + b.meter * 0.9 + (b.meter >= 3 ? 0.6 * Math.sin(g.time * 8) : 0);
      m.underMat.color.copy(m.underBase).multiplyScalar(k);
    });
  }
  updateParticles(dt);
  const sp = g.debugCam ? 0 : updateCamera(dt); // debugCam: a test is holding the camera
  // hide bikes right in front of the lens (e.g. the start grid behind you)
  g.bikes.forEach((b, i) => {
    const m = g.models[i];
    const near = settings.view === 'chase' && b !== g.player && b.x < g.camX + 26 && b.x > g.camX - 10 && Math.abs(laneZ(b.lane) - cam.lat) < 16;
    m.bike.visible = m.rider.visible = !near;
  });
  updateStreaks(dt, g.state === 'title' ? 0 : sp);
  for (const a of world.arches) a.visible = Math.abs(a.userData.x - g.camX) > (settings.view === 'chase' ? 10 : 30);
  const p = g.player;
  worldPos(p.state === 'crash' ? p.crash.x : p.x, laneZ(p.lane), (p.state === 'crash' ? p.crash.z : p.z) + 2, playerLight.position); // low, so it lights the road more than the bike
  for (const f of world.anim) f(g.time, g.paused ? 0 : dt);
  lensPass.uniforms.time.value = g.time;
  updateHud(dt);
  composer.render(dt);
  requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && !g.mp && (g.state === 'race' || g.state === 'countdown') && !g.paused) pauseGame();
});

toTitle();
requestAnimationFrame(frame);
// hologram text uses web fonts: rebuild once they arrive so the canvas text picks them up
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => { if (g.state === 'title') { world = null; toTitle(); } });
}

// exposed for debugging / automated tests
window.__giggabike3d = {
  g, startRace, settings, camera, get world() { return world; }, get course() { return course; },
  render() { composer.render(1 / 60); },
  hud: () => updateHud(0),
  // multiplayer test hooks: drive a race tick by hand, and reach the net modules from the console
  mpTick: (dt) => mpTick(dt), activate: (it) => activate(it, 1), get party() { return party; }, Sim, Link, createParty, createLockstep,
  // run the game for `seconds` without the frame loop (for tests when the page is in the background)
  sim(seconds, keys = {}) {
    const real = input.state.bind(input);
    input.state = () => ({ ...real(), ...keys });
    for (let i = 0; i < Math.round(seconds / DT); i++) stepRace();
    input.state = real;
    g.bikes.forEach((b, i) => poseBike(g.models[i], b, 1 / 60));
    updateHeatHelmet(g.models[g.me], g.player, g.time);
    updateCamera(1);
    composer.render(1 / 60);
    },
};
