import { W, H, START_X, PHYS } from './config.js';
import { Track, TRACKS, trackName } from './track.js';
import { Bike, aiInput, makeAI } from './bike.js';
import { Renderer } from './render.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { Radio, STATIONS } from './music.js';
import { drawText } from './font.js';
import { PLAYER_COLORS, RIVAL_COLORS } from './sprites.js';
import { mulberry32, fmtTime, ordinal, clamp } from './util.js';
import { GFX, layer } from './gfx.js';

const canvas = document.getElementById('game');
const screenEl = document.getElementById('screen');
const ctx = canvas.getContext('2d');
canvas.width = W;
canvas.height = H;

let renderer = null;
let g = null;
// HD: draw at the screen's real resolution (capped for speed); PIXEL: 384x216 scaled up.
function resize() {
  const s = Math.min(window.innerWidth / W, window.innerHeight / H);
  const w = Math.floor(W * s) + 'px', h = Math.floor(H * s) + 'px';
  canvas.style.width = w; canvas.style.height = h;
  screenEl.style.width = w; screenEl.style.height = h;
  const S = GFX.hd ? clamp(Math.round(s * (window.devicePixelRatio || 1) * 4) / 4, 1, 1500 / W) : 1;
  if (canvas.width !== Math.round(W * S)) {
    GFX.S = S;
    canvas.width = Math.round(W * S);
    canvas.height = Math.round(H * S);
    if (renderer && g && g.track) renderer.setTrack(g.track); // rebuild layers at the new resolution
  }
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

function toLogical(cx, cy) {
  const r = canvas.getBoundingClientRect();
  const x = ((cx - r.left) / r.width) * W;
  const y = ((cy - r.top) / r.height) * H;
  return x >= 0 && y >= 0 && x < W && y < H ? { x, y } : null;
}

const store = {
  get(k) { try { return localStorage.getItem('giggabike.' + k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('giggabike.' + k, v); } catch (e) { /* private mode */ } },
};

// ---------- settings ----------
const MODES = [
  { id: 'race', name: 'RACE', desc: 'BEAT 5 RIVALS TO THE LINE' },
  { id: 'time', name: 'TIME TRIAL', desc: 'BEAT THE QUALIFYING TIME' },
  { id: 'stunt', name: 'STUNT RUN', desc: 'FLIPS + AIR + CASH = POINTS. CHAIN COMBOS!' },
  { id: 'pursuit', name: 'HOT PURSUIT', desc: 'THE COPS ARE ON YOUR TAIL. DONT GET CAUGHT' },
];
const settings = Object.assign(
  { mode: 0, track: 0, style: 'neon', radio: 0, crt: true, gfx: 'hd' },
  (() => { try { return JSON.parse(store.get('settings')) || {}; } catch (e) { return {}; } })(),
);
const saveSettings = () => store.set('settings', JSON.stringify(settings));
const applyCrt = () => document.documentElement.classList.toggle('crt', !!settings.crt);
applyCrt();
function applyGfx() {
  GFX.hd = settings.gfx !== 'pixel';
  document.documentElement.classList.toggle('pixel', !GFX.hd);
  canvas.width = 1; // force a rebuild at the right resolution
  resize();
}

const input = new Input(canvas, toLogical);
const sfx = new Sfx();
const radio = new Radio(sfx);
input.onFirstGesture = () => {
  const fresh = !sfx.ctx;
  sfx.init();
  if (fresh && settings.radio >= 0) radio.setStation(settings.radio);
};
renderer = new Renderer(ctx);
applyGfx();

const bestKey = (mode, i, style) => `best.${mode}.${i}`;
const getBest = (mode, i) => { const v = parseFloat(store.get(bestKey(mode, i))); return isFinite(v) ? v : null; };

g = {
  state: 'title', // title | countdown | race | finished
  mode: 'race',
  trackIndex: 0,
  track: null,
  bikes: [],
  player: null,
  cop: null,
  stunt: null,
  loot: 0,
  cam: 0,
  clock: 0,
  raceTime: 0,
  countdown: 0,
  particles: [],
  texts: [],
  excite: 0,
  position: 1,
  paused: false,
  best: null,
  results: null,
  menuSel: 0,
  menuItems: [],
  touch: false,
  banner: null,
  flash: 0,
  slow: 0,
  shake: 0,
  radioToast: 0,
  radioName: '',
};

// ---------- setup ----------
function setupRace(modeId, trackIndex, demo = false) {
  g.mode = modeId;
  g.trackIndex = trackIndex;
  const laps = modeId === 'stunt' ? 1 : 2;
  g.track = new Track(trackIndex, laps, settings.style);
  renderer.setTrack(g.track);
  g.particles = [];
  g.texts = [];
  g.raceTime = 0;
  g.results = null;
  g.banner = null;
  g.cop = null;
  g.loot = 0;
  g.stunt = { score: 0, mult: 1, comboTimer: 0, bestMult: 1, flips: 0 };
  g.best = getBest(modeId, trackIndex);
  const rng = mulberry32(Date.now() & 0xffff);
  g.bikes = [];
  if (demo) {
    for (let i = 0; i < 4; i++) {
      g.bikes.push(new Bike(g.track, i, START_X - 20 - (i % 2) * 30, RIVAL_COLORS[i], { ai: makeAI(rng), capScale: 0.9 + rng() * 0.1 }));
    }
    g.player = g.bikes[0];
    g.mode = 'demo';
    g.cam = g.player.x - 120;
    return;
  }
  g.player = new Bike(g.track, 1, START_X - 20, PLAYER_COLORS, { isPlayer: true });
  g.bikes.push(g.player);
  if (modeId === 'race') {
    const grid = [[0, -20], [2, -20], [3, -20], [1, -60], [2, -60]];
    grid.forEach(([lane, dx], i) => {
      const skill = 0.86 + TRACKS[trackIndex].difficulty * 0.03 + rng() * 0.08;
      g.bikes.push(new Bike(g.track, lane, START_X + dx, RIVAL_COLORS[i], { ai: makeAI(rng), capScale: skill }));
    });
  }
  if (modeId === 'pursuit') {
    g.cop = { x: START_X - 200, lane: 1, v: 0, z: 0, pitch: 0, level: 1, delay: 2 };
  }
  g.cam = g.player.x - 120;
}

function startRace(modeId, trackIndex) {
  setupRace(modeId, trackIndex);
  g.state = 'countdown';
  g.countdown = 3.999;
  g.lastCount = 4;
  g.paused = false;
  g.slow = 0;
  if (settings.radio >= 0) { g.radioName = STATIONS[settings.radio].name; g.radioToast = 3.5; }
  input.clear();
}

function toTitle() {
  setupRace('race', settings.track, true);
  g.state = 'title';
  input.clear();
}

// ---------- effects ----------
function spawn(x, d, z, vx, vz, color, life = 0.5, size = 1) {
  if (g.particles.length > 400) return;
  g.particles.push({ x, d, z, vx, vz, color, life, max: life, size });
}
function floatText(b, text, color = '#ffffff') {
  g.texts.push({ text, x: b.x, d: b.depth, z: b.z + 26 + g.texts.length * 2, life: 1.1, color });
}
function banner(text, sub = null, opts = {}) {
  g.banner = { text, sub, life: opts.life || 1.4, max: opts.life || 1.4, scale: opts.scale || 3, color: opts.color };
}

// stunt scoring
function award(b, base, label) {
  if (g.mode !== 'stunt' || !b.isPlayer) return;
  const s = g.stunt;
  const pts = base * s.mult;
  s.score += pts;
  floatText(b, `${label} +${pts}`, s.mult > 1 ? '#ffe14d' : '#ffffff');
  s.mult = Math.min(8, s.mult + 1);
  s.bestMult = Math.max(s.bestMult, s.mult);
  s.comboTimer = 2.5;
}
function loseCombo(b) {
  if (g.mode !== 'stunt' || !b.isPlayer) return;
  if (g.stunt.mult > 2) floatText(b, 'COMBO LOST', '#ff6b6b');
  g.stunt.mult = 1;
  g.stunt.comboTimer = 0;
}

const FLIP_WORDS = ['', '', 'DOUBLE ', 'TRIPLE ', 'QUAD '];

function handleEvents(b) {
  const near = b.x > g.cam - 40 && b.x < g.cam + W + 40;
  const pal = g.track.palette;
  for (const e of b.events) {
    switch (e.type) {
      case 'crash':
        if (near) {
          if (b.isPlayer || g.state === 'race') sfx.crash();
          for (let i = 0; i < 18; i++) spawn(b.x, b.depth, b.z + 2, (Math.random() - 0.3) * 120, Math.random() * 120, Math.random() < 0.5 ? pal.dirtLight : pal.dirtDark, 0.7, 2);
        }
        if (b.isPlayer) { floatText(b, 'CRASH!', '#ff6b6b'); g.excite = 1.5; g.shake = 0.35; loseCombo(b); }
        break;
      case 'land':
        if (near && e.impact > 120) {
          if (b.isPlayer) { sfx.land(); g.shake = Math.max(g.shake, 0.12); }
          for (let i = 0; i < 6; i++) spawn(b.x - 6, b.depth, b.z, -20 - Math.random() * 60, 20 + Math.random() * 40, pal.dirtLight, 0.4, 1);
        }
        break;
      case 'air':
        award(b, Math.round(e.t * 30) * 10, 'AIR');
        break;
      case 'flip':
        if (b.isPlayer) {
          const word = FLIP_WORDS[Math.min(4, e.n)] + (e.dir === 'back' ? 'BACKFLIP' : 'FRONTFLIP');
          banner(word + '!', 'ENGINE COOLED + BOOST', { life: 1.3, scale: word.length > 12 ? 2 : 3 });
          sfx.flip();
          g.slow = 0.45; g.flash = 0.18; g.excite = 2; g.shake = 0.2;
          g.stunt.flips += e.n;
          award(b, (e.dir === 'back' ? 1000 : 1200) * e.n, word);
          for (let i = 0; i < 16; i++) spawn(b.x, b.depth, b.z + 10, (Math.random() - 0.5) * 160, Math.random() * 140, i % 2 ? pal.neonA || '#ffd21f' : pal.neonB || '#ffffff', 0.6, 2);
        }
        break;
      case 'perfect':
        if (b.isPlayer) { sfx.perfect(); floatText(b, 'NICE!', '#7dff8a'); g.excite = 1.2; }
        award(b, 250, 'CLEAN');
        break;
      case 'bobble':
        if (b.isPlayer) { sfx.land(); floatText(b, 'OOF', '#ffd21f'); loseCombo(b); }
        break;
      case 'wheelie':
        award(b, 50, 'WHEELIE');
        break;
      case 'overheat':
        if (b.isPlayer) { sfx.overheat(); floatText(b, 'OVERHEAT!', '#ff3b30'); }
        break;
      case 'cool':
        if (b.isPlayer) { sfx.cool(); floatText(b, 'COOL', '#38e8ff'); }
        break;
      case 'boost':
        if (b.isPlayer) { sfx.boost(); floatText(b, 'BOOST!', '#38e8ff'); }
        if (near) for (let i = 0; i < 10; i++) spawn(b.x - 8, b.depth, 2, -60 - Math.random() * 80, Math.random() * 50, '#38e8ff', 0.4, 1);
        break;
      case 'mud':
        if (near && Math.random() < 0.3) spawn(b.x - 8, b.depth, 2, -30 - Math.random() * 50, 40 + Math.random() * 60, pal.mud, 0.5, 2);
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

function pickupCash() {
  if (g.mode !== 'stunt' && g.mode !== 'pursuit') return;
  const p = g.player;
  if (p.state === 'crash') return;
  for (const c of g.track.cash) {
    if (c.x > p.x + 14) break;
    if (c.taken || c.x < p.x - 14) continue;
    if (Math.abs(c.lane - p.lane) < 0.6 && Math.abs(c.z - (p.z + 8)) < 14) {
      c.taken = true;
      sfx.coin();
      if (g.mode === 'pursuit') { g.loot += 100; floatText(p, '+$100', '#7dff8a'); }
      else award(p, 100, '$');
      for (let i = 0; i < 6; i++) spawn(c.x, c.lane + 0.5, c.z, (Math.random() - 0.5) * 80, Math.random() * 80, '#7dff8a', 0.4, 1);
    }
  }
}

const COP_SPEED = [0, 140, 162, 182, 200, 216];

function updateCop(dt) {
  const c = g.cop, p = g.player, T = g.track;
  const level = Math.min(5, 1 + Math.floor(g.raceTime / 10));
  if (level > c.level) { c.level = level; banner(`HEAT LEVEL ${level}`, level === 5 ? 'MAXIMUM HEAT!' : 'MORE COPS INCOMING', { scale: 2, life: 1.2 }); }
  const gap = p.x - c.x;
  if (c.delay > 0) { c.delay -= dt; return; } // you get a head start
  let tv = gap > 320 ? 260 : COP_SPEED[level];
  if (p.finished) tv = 40;
  c.v += clamp(tv - c.v, -150 * dt, 120 * dt);
  c.x += c.v * dt;
  if (!p.air) c.lane += clamp(p.lane - c.lane, -1.4 * dt, 1.4 * dt);
  if (Math.abs(p.lane - c.lane) > 0.6 && c.x > p.x - 10) c.x = p.x - 10; // waits to merge behind you
  c.z = T.height(c.x);
  c.pitch = Math.atan(clamp(T.slopeBack(c.x), -1, 1));
  const caught = (gap < 16 && Math.abs(p.lane - c.lane) < 0.6 && p.z - c.z < 10) || (p.state === 'crash' && gap < 34);
  if (caught && !p.finished && g.state === 'race') {
    sfx.busted();
    banner('CAUGHT!', null, { color: '#ff3b5c', life: 3 });
    g.slow = 0.8;
    g.shake = 0.4;
    finishRun(false);
  }
}

// ---------- simulation ----------
let goPresses = 0;

function step(dt) {
  g.clock += dt;
  g.excite = Math.max(0, g.excite - dt);
  g.flash = Math.max(0, g.flash - dt);
  g.shake = Math.max(0, g.shake - dt);
  g.radioToast = Math.max(0, g.radioToast - dt);
  if (g.banner) { g.banner.life -= dt; if (g.banner.life <= 0) g.banner = null; }

  if (g.state === 'countdown') {
    g.countdown -= dt;
    const c = Math.ceil(g.countdown);
    if (c !== g.lastCount) {
      g.lastCount = c;
      sfx.countdown(c === 0);
      if (c === 0) g.state = 'race';
    }
    const pi = input.state();
    sfx.engine(true, (pi.go || pi.turbo) ? 90 : 10, pi.turbo);
    sfx.siren(g.cop ? 0.3 : 0);
    updateCamera(dt);
    return;
  }

  if (g.state === 'race') g.raceTime += dt;
  for (const b of g.bikes) {
    let inp;
    if (b.ai) inp = aiInput(b, g.track, g.bikes, dt);
    else {
      inp = input.state();
      inp.goPressed = goPresses;
      goPresses = 0;
    }
    b.update(dt, inp);
    if (!b.finished && b.x >= g.track.finishX) {
      b.finished = true;
      b.finishTime = g.raceTime;
      if (b.isPlayer && g.state === 'race') finishRun(true);
    }
    if (b.state === 'ride' && !b.air && b.v > 50 && Math.random() < 0.35 && b.x > g.cam - 20 && b.x < g.cam + W + 20) {
      const pal = g.track.palette;
      spawn(b.x - 8, b.depth, b.z + 1, -10 - Math.random() * 30, 10 + Math.random() * 25, Math.random() < 0.5 ? pal.dirtLight : pal.line, 0.35, 1);
    }
    if (b.state === 'overheat' && Math.random() < 0.5) {
      spawn(b.x - 2, b.depth, b.z + 12, -10 + Math.random() * 20, 30 + Math.random() * 20, Math.random() < 0.5 ? '#9a9a9a' : '#d0d0d0', 0.8, 2);
    }
    handleEvents(b);
  }
  collide();
  pickupCash();
  if (g.cop && (g.state === 'race' || g.state === 'finished')) updateCop(dt);

  if (g.mode === 'stunt') {
    const s = g.stunt;
    if (s.mult > 1 && !g.player.air) {
      s.comboTimer -= dt;
      if (s.comboTimer <= 0) { s.mult = 1; s.comboTimer = 0; }
    }
  }
  if (g.mode === 'race') {
    const p = g.player;
    g.position = 1 + g.bikes.filter((o) => o !== p && (o.finished ? (!p.finished || o.finishTime < p.finishTime) : (!p.finished && o.x > p.x))).length;
  }
  if (g.state === 'title' && g.bikes.every((b) => b.finished && b.x > g.track.finishX + 400)) toTitle();

  const p = g.player;
  if (g.state === 'title') { sfx.engine(false, 0, false); sfx.siren(0); }
  else {
    sfx.engine(p.state !== 'crash', p.v, p.turboOn);
    sfx.siren(g.cop && g.state === 'race' ? clamp(1 - (p.x - g.cop.x) / 500, 0.15, 1) : 0);
  }

  for (const pt of g.particles) {
    pt.life -= dt; pt.x += pt.vx * dt; pt.z += pt.vz * dt; pt.vz -= 220 * dt;
    if (pt.z < 0) { pt.z = 0; pt.vz = 0; pt.vx *= 0.8; }
  }
  g.particles = g.particles.filter((q) => q.life > 0);
  for (const t of g.texts) { t.life -= dt; t.z += 18 * dt; }
  g.texts = g.texts.filter((t) => t.life > 0);
  updateCamera(dt);
}

function updateCamera(dt) {
  const target = g.player.x - 120;
  g.cam += (target - g.cam) * Math.min(1, dt * 12);
  g.cam = Math.max(0, g.cam);
}

function finishRun(crossedLine) {
  const t = g.raceTime;
  const mode = g.mode;
  const r = { time: t, mode, timer: 0, position: g.position, escaped: crossedLine, busted: !crossedLine };
  if (mode === 'stunt') {
    r.score = g.stunt.score; r.flips = g.stunt.flips; r.bestMult = g.stunt.bestMult;
    const prev = getBest(mode, g.trackIndex);
    r.prev = prev; r.isBest = prev == null || r.score > prev;
    if (r.isBest) store.set(bestKey(mode, g.trackIndex), String(r.score));
  } else if (mode === 'pursuit') {
    r.loot = g.loot;
    if (crossedLine) {
      const prev = getBest(mode, g.trackIndex);
      r.prev = prev; r.isBest = prev == null || t < prev;
      if (r.isBest) store.set(bestKey(mode, g.trackIndex), t.toFixed(3));
      banner('ESCAPED!', `LOOT $${g.loot}`, { color: '#7dff8a', life: 3 });
    }
  } else {
    const prev = getBest(mode, g.trackIndex);
    r.prev = prev; r.isBest = prev == null || t < prev;
    if (r.isBest) store.set(bestKey(mode, g.trackIndex), t.toFixed(3));
    r.qualified = t <= g.track.def.qualify;
  }
  if (crossedLine) sfx.finish();
  g.results = r;
  g.state = 'finished';
  g.menuSel = 0;
  input.clear();
  g.excite = 2;
}

// ---------- menus ----------
function titleItems() {
  const m = MODES[settings.mode];
  return [
    { id: 'mode', label: `MODE  < ${m.name} >`, y: 79, lr: true },
    { id: 'track', label: `TRACK  < ${trackName(settings.track, settings.style)} >`, y: 89, lr: true },
    { id: 'style', label: `STYLE  < ${settings.style === 'neon' ? 'NEON' : 'CLASSIC'} >`, y: 99, lr: true },
    { id: 'gfx', label: `GRAPHICS  < ${settings.gfx === 'pixel' ? 'PIXEL' : 'HD'} >`, y: 109, lr: true },
    { id: 'radio', label: `RADIO  < ${settings.radio >= 0 ? STATIONS[settings.radio].name : 'OFF'} >`, y: 119, lr: true },
    { id: 'crt', label: `CRT FX  < ${settings.crt ? 'ON' : 'OFF'} >`, y: 129, lr: true },
    { id: 'start', label: 'START', y: 140, big: true },
    { id: '3d', label: `3D RIDE: ${trackName(0, settings.style)}`, y: 151 },
  ];
}

function changeSetting(id, dir) {
  sfx.select();
  if (id === 'mode') settings.mode = (settings.mode + dir + MODES.length) % MODES.length;
  if (id === 'track') settings.track = (settings.track + dir + TRACKS.length) % TRACKS.length;
  if (id === 'style') settings.style = settings.style === 'neon' ? 'classic' : 'neon';
  if (id === 'radio') {
    const n = STATIONS.length + 1; // + OFF
    settings.radio = ((settings.radio + 1 + dir + n) % n) - 1;
    sfx.init();
    radio.setStation(settings.radio);
  }
  if (id === 'crt') { settings.crt = !settings.crt; applyCrt(); }
  if (id === 'gfx') { settings.gfx = settings.gfx === 'pixel' ? 'hd' : 'pixel'; applyGfx(); }
  saveSettings();
  if (id === 'track' || id === 'style' || id === 'gfx') { const sel = g.menuSel; toTitle(); g.menuSel = sel; }
}

function menuInput(items, onSelect, onLeftRight) {
  g.menuItems = items;
  const up = input.consume('up'), down = input.consume('down');
  const left = input.consume('left'), right = input.consume('right');
  const ok = input.consume('go') + input.consume('start') + input.consume('turbo');
  if (g.menuSel >= items.length) g.menuSel = 0;
  if (up) { g.menuSel = (g.menuSel + items.length - 1) % items.length; sfx.select(); }
  if (down) { g.menuSel = (g.menuSel + 1) % items.length; sfx.select(); }
  if ((left || right) && onLeftRight && items[g.menuSel].lr) onLeftRight(items[g.menuSel], right ? 1 : -1);
  for (const tap of input.consumeTaps()) {
    items.forEach((it, i) => {
      if (tap.y >= it.y - 2 && tap.y <= it.y + 9 && Math.abs(tap.x - W / 2) < 120) {
        g.menuSel = i;
        if (it.lr && onLeftRight) onLeftRight(it, tap.x > W / 2 ? 1 : -1);
        else onSelect(it);
      }
    });
  }
  if (ok) {
    const it = items[g.menuSel];
    if (it.lr && onLeftRight) onLeftRight(it, 1); else onSelect(it);
  }
}

function frameLogic(dt) {
  g.touch = input.isTouch;
  if (input.consume('mute')) sfx.toggleMute();

  if (g.state === 'title') {
    menuInput(titleItems(), (it) => {
      if (it.id === 'start') { sfx.select(); startRace(MODES[settings.mode].id, settings.track); }
      if (it.id === '3d') { sfx.select(); location.href = 'ride3d.html'; }
    }, (it, dir) => changeSetting(it.id, dir));
    input.consume('pause');
    return;
  }

  if (g.state === 'finished') {
    g.results.timer += dt;
    if (g.results.timer < 1.2) { input.clear(); return; }
    const items = [{ id: 'retry', label: 'RETRY', y: 150 }];
    if (g.trackIndex < TRACKS.length - 1) items.push({ id: 'next', label: 'NEXT TRACK', y: 162 });
    items.push({ id: 'menu', label: 'MENU', y: 150 + items.length * 12 });
    menuInput(items, (it) => {
      sfx.select();
      if (it.id === 'retry') startRace(g.mode, g.trackIndex);
      else if (it.id === 'next') { settings.track = g.trackIndex + 1; saveSettings(); startRace(g.mode, g.trackIndex + 1); }
      else toTitle();
    });
    return;
  }

  if (input.consume('pause')) { g.paused = !g.paused; input.clear(); }
  if (g.paused) {
    if (input.consume('start') || input.consumeTaps().length) g.paused = false;
    input.consume('go');
    return;
  }
  goPresses += input.consume('go');
  input.consume('start');
  input.consumeTaps();
}

// ---------- drawing ----------
const fx = document.createElement('canvas');
fx.width = W * 2; fx.height = H * 2;
const fxc = fx.getContext('2d');
const canFilter = 'filter' in ctx;

// glow: bright parts, blurred at half-ish resolution, added back on top
function bloom() {
  if (!settings.crt || !canFilter) return;
  fxc.filter = 'brightness(0.75) contrast(2.4) saturate(1.5) blur(5px)';
  fxc.clearRect(0, 0, fx.width, fx.height);
  fxc.drawImage(canvas, 0, 0, fx.width, fx.height);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = renderer.neon ? 0.55 : 0.3;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(fx, 0, 0, canvas.width, canvas.height);
  ctx.restore();
}

let logoCache = null;
function logo() {
  const key = settings.style + GFX.hd + GFX.S;
  if (logoCache && logoCache.key === key) return logoCache.cv;
  const cv = layer(280, 40);
  const c = cv.getContext('2d');
  drawText(c, 'GIGGABIKE', 140, 2, '#ffffff', 5, 'center');
  c.globalCompositeOperation = 'source-atop';
  const grd = c.createLinearGradient(0, 2, 0, 37);
  if (settings.style === 'neon') {
    grd.addColorStop(0, '#fff6b0'); grd.addColorStop(0.45, '#ff9a5a'); grd.addColorStop(0.55, '#ff4fd8'); grd.addColorStop(1, '#9b3dff');
  } else {
    grd.addColorStop(0, '#ffe680'); grd.addColorStop(1, '#ffb000');
  }
  c.fillStyle = grd; c.fillRect(0, 0, 280, 40);
  // chrome glint line
  c.fillStyle = 'rgba(255,255,255,0.55)'; c.fillRect(0, 17, 280, 2);
  logoCache = { key, cv };
  return cv;
}

function draw() {
  ctx.setTransform(GFX.hd ? GFX.S : 1, 0, 0, GFX.hd ? GFX.S : 1, 0, 0);
  ctx.imageSmoothingEnabled = GFX.hd;
  ctx.save();
  if (g.shake > 0) ctx.translate(Math.round((Math.random() - 0.5) * 6 * g.shake / 0.35), Math.round((Math.random() - 0.5) * 6 * g.shake / 0.35));
  renderer.drawWorld(g);
  if (g.mode === 'stunt' || g.mode === 'pursuit') renderer.drawCash(g);
  renderer.drawCop(g);
  renderer.drawBikes(g);
  renderer.drawParticles(g);
  ctx.restore();
  bloom();

  if (g.state === 'title') { drawTitle(); return; }
  renderer.drawHUD(g);
  renderer.drawOverlays(g);

  if (g.state === 'countdown') {
    const c = Math.ceil(g.countdown);
    drawText(ctx, c > 0 ? String(c) : 'GO!', W / 2, 70, c > 0 ? '#ffffff' : '#7dff8a', 4, 'center', '#000');
    if (c >= 3) {
      if (g.mode === 'pursuit') drawText(ctx, 'COPS BEHIND YOU! GET TO THE FINISH', W / 2, 106, '#ff7ad9', 1, 'center', '#000');
      drawControlsHint(120);
    }
  } else if (g.state === 'race' && g.raceTime < 0.8) {
    drawText(ctx, 'GO!', W / 2, 70, '#7dff8a', 4, 'center', '#000');
  }
  if (g.state === 'finished') drawResults();
  if (g.paused) {
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(0, 0, W, H);
    drawText(ctx, 'PAUSED', W / 2, 80, '#ffffff', 3, 'center', '#000');
    drawText(ctx, g.touch ? 'TAP TO RESUME' : 'P TO RESUME', W / 2, 112, '#ffd21f', 1, 'center');
  }
}

function drawControlsHint(y) {
  const lines = [
    g.touch ? 'GO = RIDE   TURBO = FASTER (WATCH THE TEMP!)' : 'Z = GO   X = TURBO (WATCH THE TEMP!)',
    'UP/DOWN = LANE   LEFT/RIGHT = LEAN',
    'HOLD LEFT/RIGHT IN THE AIR TO FLIP',
  ];
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(40, y - 3, W - 80, lines.length * 10 + 4);
  lines.forEach((l, i) => drawText(ctx, l, W / 2, y + i * 10, '#ffffff', 1, 'center'));
}

function drawTitle() {
  const neon = settings.style === 'neon';
  ctx.fillStyle = neon ? 'rgba(12,2,30,0.5)' : 'rgba(0,0,20,0.45)';
  ctx.fillRect(0, 0, W, H);
  const bob = Math.round(Math.sin(g.clock * 3) * 2);
  const lg = logo();
  if (neon) {
    // offset neon shadow behind the chrome logo
    ctx.globalAlpha = 0.9;
    drawText(ctx, 'GIGGABIKE', W / 2 + 3, 18 + bob + 3, '#2ff3ff', 5, 'center');
    ctx.globalAlpha = 1;
  } else {
    drawText(ctx, 'GIGGABIKE', W / 2 + 2, 18 + bob + 2, '#c45200', 5, 'center');
  }
  ctx.drawImage(lg, Math.round(W / 2 - 140), 16 + bob, 280, 40);
  drawText(ctx, neon ? 'NEON COAST EDITION' : 'MOTOCROSS MAYHEM', W / 2, 62, neon ? '#2ff3ff' : '#ffffff', 1, 'center', '#000');

  const items = titleItems();
  g.menuItems = items;
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(W / 2 - 120, 76, 240, 84);
  items.forEach((it, i) => {
    const sel = i === g.menuSel;
    const col = sel ? (neon ? '#ff4fd8' : '#ffd21f') : '#ffffff';
    if (it.big) {
      const pulse = sel && Math.floor(g.clock * 4) % 2;
      drawText(ctx, it.label, W / 2, it.y, pulse ? '#ffffff' : (neon ? '#2ff3ff' : '#7dff8a'), 1, 'center', '#000');
    } else drawText(ctx, it.label, W / 2, it.y, col, 1, 'center', '#000');
    if (sel) drawText(ctx, '>', W / 2 - 116, it.y, col);
  });
  const m = MODES[settings.mode];
  drawText(ctx, m.desc, W / 2, 164, neon ? '#ffe14d' : '#8fa0c0', 1, 'center', '#000');
  const best = getBest(m.id, settings.track);
  const bestStr = best == null ? 'NO RECORD YET' : m.id === 'stunt' ? `BEST SCORE ${best}` : `BEST ${fmtTime(best)}`;
  drawText(ctx, bestStr + (m.id === 'time' ? `   QUALIFY ${fmtTime(TRACKS[settings.track].qualify)}` : ''), W / 2, 175, '#c0c8e0', 1, 'center', '#000');
  drawText(ctx, g.touch ? 'TAP < > TO CHANGE, TAP START' : 'ARROWS TO CHANGE, ENTER TO START', W / 2, 192, '#ffffff', 1, 'center', '#000');
  drawText(ctx, 'HOLD LEFT/RIGHT IN THE AIR TO FLIP', W / 2, 203, neon ? '#ff7ad9' : '#8fa0c0', 1, 'center', '#000');
}

function drawResults() {
  const r = g.results;
  const neon = renderer.neon;
  ctx.fillStyle = 'rgba(10,2,26,0.75)';
  ctx.fillRect(60, 30, W - 120, 156);
  ctx.fillStyle = neon ? '#ff4fd8' : '#ffd21f'; ctx.fillRect(60, 30, W - 120, 1);
  ctx.fillStyle = neon ? '#2ff3ff' : '#ffd21f'; ctx.fillRect(60, 185, W - 120, 1);
  let title = 'FINISH!', tcol = neon ? '#ff4fd8' : '#ffd21f';
  if (r.mode === 'pursuit') { title = r.escaped ? 'ESCAPED!' : 'CAUGHT!'; tcol = r.escaped ? '#7dff8a' : '#ff3b5c'; }
  drawText(ctx, title, W / 2, 38, tcol, 3, 'center', '#000');
  let y = 68;
  const line = (txt, col = '#ffffff') => { drawText(ctx, txt, W / 2, y, col, 1, 'center'); y += 11; };
  if (r.mode === 'race') {
    drawText(ctx, `${ordinal(r.position)} PLACE`, W / 2, y, r.position === 1 ? '#7dff8a' : '#ffffff', 2, 'center', '#000');
    y += 22;
  }
  if (r.mode === 'stunt') {
    drawText(ctx, `${r.score}`, W / 2, y, '#ffe14d', 2, 'center', '#000'); y += 20;
    line(`FLIPS ${r.flips}   BEST COMBO X${r.bestMult}`);
    line(r.isBest ? 'NEW HIGH SCORE!' : `HIGH SCORE ${r.prev}`, r.isBest ? '#7dff8a' : '#8fa0c0');
    line(`TIME ${fmtTime(r.time)}`, '#8fa0c0');
  } else if (r.mode === 'pursuit') {
    line(`LOOT  $${r.loot}`, '#7dff8a');
    if (r.escaped) {
      line(`TIME  ${fmtTime(r.time)}`);
      line(r.isBest ? 'NEW BEST ESCAPE!' : `BEST  ${fmtTime(r.prev)}`, r.isBest ? '#7dff8a' : '#8fa0c0');
    } else {
      const left = Math.max(0, Math.round((g.track.finishX - g.player.x) / 5));
      line(`${left}M FROM THE FINISH`, '#ff6b6b');
      line('TIP: COOL OFF ON ARROWS, FLIP FOR BOOST', '#8fa0c0');
    }
  } else {
    line(`TIME  ${fmtTime(r.time)}`);
    line(r.isBest ? 'NEW BEST TIME!' : `BEST  ${fmtTime(r.prev)}`, r.isBest ? '#7dff8a' : '#8fa0c0');
    if (r.mode === 'time') line(`QUALIFY ${fmtTime(g.track.def.qualify)}  ${r.qualified ? 'QUALIFIED!' : 'NOT QUALIFIED'}`, r.qualified ? '#7dff8a' : '#ff6b6b');
  }
  if (r.timer < 1.2) return;
  g.menuItems.forEach((it, i) => {
    const sel = i === g.menuSel;
    drawText(ctx, it.label, W / 2, it.y, sel ? tcol : '#ffffff', 1, 'center', '#000');
    if (sel && Math.floor(g.clock * 4) % 2) drawText(ctx, '>', W / 2 - 50, it.y, tcol);
  });
}

// ---------- main loop ----------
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
  } else {
    sfx.engine(false, 0, false);
    sfx.siren(0);
  }
  draw();
  requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && (g.state === 'race' || g.state === 'countdown')) g.paused = true;
});

toTitle();
requestAnimationFrame(frame);
// the HD typefaces load from the web; redraw text layers once they arrive
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { logoCache = null; if (g.track) renderer.setTrack(g.track); });

// exposed for debugging / automated tests
window.__giggabike = { g, startRace, settings, PHYS };
