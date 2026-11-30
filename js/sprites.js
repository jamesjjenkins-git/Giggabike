// Procedurally drawn pixel-art dirt bike + rider (original artwork).
// Sprites are 24x20; origin (ground contact) is bottom-centre (12, 20).
import { GFX, pxScale, roundRect } from './gfx.js';
export const SW = 24, SH = 20;

const WHEEL = [
  '..kkkk..',
  '.kttttk.',
  'kttggttk',
  'ktgrrgtk',
  'ktgrrgtk',
  'kttggttk',
  '.kttttk.',
  '..kkkk..',
];

const BASE = { k: '#141414', t: '#2c2c2c', g: '#8f979e', r: '#d6dbe0' };

function px(c, x, y, col) { c.fillStyle = col; c.fillRect(x, y, 1, 1); }
function rect(c, x, y, w, h, col) { c.fillStyle = col; c.fillRect(x, y, w, h); }
function line(c, x0, y0, x1, y1, col) {
  c.fillStyle = col;
  let dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    c.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
function map(c, rows, ox, oy, pal) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const col = pal[row[x]];
      if (col) px(c, ox + x, oy + y, col);
    }
  });
}

function canvas() {
  const S = pxScale();
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(SW * S); cv.height = Math.ceil(SH * S);
  cv.getContext('2d').scale(S, S);
  return cv;
}

// ---------- HD vector versions ----------
const TAU = Math.PI * 2;
function circ(c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, TAU); }
function seg(c, pts, w, col, cap = 'round') {
  c.strokeStyle = col; c.lineWidth = w; c.lineCap = cap; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  c.stroke();
}
function shape(c, pts, fill) {
  c.fillStyle = fill; c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  c.closePath(); c.fill();
}
function shade(c, x0, y0, x1, y1, a, b) {
  const g = c.createLinearGradient(x0, y0, x1, y1); g.addColorStop(0, a); g.addColorStop(1, b); return g;
}

function wheelHD(c, x, y) {
  c.fillStyle = '#121212'; circ(c, x, y, 4.45); c.fill();
  c.fillStyle = '#2a2a2a';
  for (let i = 0; i < 14; i++) { const a = (i / 14) * TAU; circ(c, x + Math.cos(a) * 4.25, y + Math.sin(a) * 4.25, 0.45); c.fill(); }
  c.fillStyle = '#232323'; circ(c, x, y, 3.3); c.fill();
  c.strokeStyle = '#d7dde2'; c.lineWidth = 0.55; circ(c, x, y, 2.95); c.stroke();
  c.strokeStyle = 'rgba(210,215,222,0.75)'; c.lineWidth = 0.18;
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU;
    c.beginPath(); c.moveTo(x + Math.cos(a) * 0.7, y + Math.sin(a) * 0.7); c.lineTo(x + Math.cos(a + 0.35) * 2.8, y + Math.sin(a + 0.35) * 2.8); c.stroke();
  }
  c.fillStyle = shade(c, x - 1, y - 1, x + 1, y + 1, '#e4e8ec', '#7d858c'); circ(c, x, y, 0.95); c.fill();
}

function drawBikeHD(c, col) {
  const f = col.frame, fd = col.frameDark;
  wheelHD(c, 5, 15.5);
  wheelHD(c, 19, 15.5);
  // swingarm + shock
  seg(c, [[5, 15.5], [10.6, 13.1]], 1.35, '#6f777e');
  seg(c, [[5.2, 15.1], [10.4, 12.8]], 0.4, '#b9c0c6');
  seg(c, [[8.3, 10.4], [9.9, 13.1]], 1, '#ffb000');
  seg(c, [[8.3, 10.4], [9.9, 13.1]], 0.35, '#7a5200', 'butt');
  // engine block with fins
  roundRect(c, 8.1, 10.9, 5.6, 4.3, 0.9); c.fillStyle = shade(c, 8, 11, 8, 15, '#6b737b', '#2a2e33'); c.fill();
  c.strokeStyle = 'rgba(255,255,255,0.25)'; c.lineWidth = 0.3;
  for (let i = 0; i < 4; i++) { c.beginPath(); c.moveTo(8.8, 11.7 + i * 0.85); c.lineTo(13, 11.7 + i * 0.85); c.stroke(); }
  // exhaust: header sweeping back into a silencer
  c.strokeStyle = shade(c, 3, 9, 12, 14, '#f4f6f8', '#8c949b'); c.lineWidth = 0.9; c.lineCap = 'round';
  c.beginPath(); c.moveTo(11.5, 13.8); c.quadraticCurveTo(7.5, 14.2, 5.8, 10.6); c.stroke();
  roundRect(c, 0.8, 9.2, 5.6, 1.7, 0.8); c.fillStyle = shade(c, 0, 9.2, 0, 10.9, '#f0f2f4', '#9aa1a8'); c.fill();
  c.fillStyle = '#2a2a2a'; circ(c, 0.9, 10.05, 0.45); c.fill();
  // main frame
  seg(c, [[6.4, 10.4], [11, 9.6], [15.8, 8.6]], 1.05, fd);
  // rear fender + side panel
  shape(c, [[0, 8.4], [4.6, 8.7], [7.6, 9.4], [8.6, 10.9], [5.4, 10.8], [2.6, 9.6]], shade(c, 0, 8, 0, 11, f, fd));
  // seat
  c.fillStyle = '#1b1b1d'; c.beginPath();
  c.moveTo(3.2, 8.7); c.quadraticCurveTo(7, 7.7, 11.6, 8); c.lineTo(11.2, 8.9); c.quadraticCurveTo(7, 8.7, 3.4, 9.3); c.closePath(); c.fill();
  // tank / shroud
  shape(c, [[10.4, 8.2], [14.6, 7.3], [16.6, 8.2], [16.2, 10.2], [13.2, 11.4], [10.6, 10.6]], shade(c, 10, 7, 12, 11.5, f, fd));
  c.fillStyle = 'rgba(255,255,255,0.45)'; c.beginPath(); c.moveTo(11, 8.4); c.lineTo(14.6, 7.6); c.lineTo(14.9, 8.1); c.lineTo(11.3, 8.9); c.closePath(); c.fill();
  // side number plate
  roundRect(c, 5.8, 9.4, 2.4, 1.3, 0.3); c.fillStyle = '#ffffff'; c.fill();
  // fork (chrome stanchions)
  seg(c, [[19, 15.5], [16.4, 7.2]], 1.15, '#2b2f33');
  seg(c, [[18.9, 15.2], [17.6, 11]], 0.7, '#e6eaee');
  // front fender
  c.fillStyle = shade(c, 16, 9.5, 16, 11.5, f, fd); c.beginPath();
  c.moveTo(16.4, 10.2); c.quadraticCurveTo(19.8, 9.2, 23.4, 9.8); c.lineTo(22.8, 10.5); c.quadraticCurveTo(19.6, 10.2, 17, 11.2); c.closePath(); c.fill();
  // front number plate + bars
  roundRect(c, 15.2, 6.9, 2.3, 2.8, 0.5); c.fillStyle = '#ffffff'; c.fill();
  c.fillStyle = fd; c.fillRect(15.5, 7.7, 1.7, 0.35);
  seg(c, [[14.6, 6.1], [17.8, 5.6]], 0.6, '#1a1a1a');
}

function drawRiderHD(c, col) {
  const j = col.jersey, jd = col.jerseyDark, p = col.pants, h = col.helmet;
  // boot on the peg
  roundRect(c, 9.9, 12.3, 3.2, 2.7, 0.6); c.fillStyle = '#1f1f22'; c.fill();
  c.fillStyle = '#5c5f66'; c.fillRect(10.3, 13, 2.4, 0.35); c.fillRect(10.3, 13.9, 2.4, 0.35);
  // leg
  seg(c, [[7.6, 8.4], [13.1, 8.9]], 2.4, p);
  seg(c, [[13.1, 8.9], [11.6, 12.6]], 2, p);
  c.fillStyle = 'rgba(255,255,255,0.3)'; circ(c, 13, 8.6, 0.7); c.fill();
  // torso (leaning into the bars)
  shape(c, [[6.4, 8.9], [9.6, 9], [12.9, 4.4], [10.3, 3.4]], shade(c, 7, 4, 12, 9, j, jd));
  seg(c, [[8.3, 8.2], [11.3, 4.4]], 0.6, col.helmetStripe);
  // arm + glove
  seg(c, [[11.4, 4.6], [13.9, 6.3], [15.6, 6]], 1.5, j);
  c.fillStyle = '#1f1f22'; circ(c, 15.7, 6, 0.8); c.fill();
  // helmet with peak, goggles and chin bar
  c.fillStyle = shade(c, 10, 0, 14, 4.5, h, jd);
  c.beginPath(); c.ellipse(12.4, 2.3, 2.5, 2.25, 0, 0, TAU); c.fill();
  shape(c, [[10.8, 0.6], [15.4, 0.3], [15, 1.1], [11.2, 1.5]], col.helmetStripe);
  roundRect(c, 13.1, 1.5, 2.2, 1.35, 0.5); c.fillStyle = col.visor; c.fill();
  c.fillStyle = 'rgba(255,255,255,0.8)'; c.fillRect(13.5, 1.75, 0.6, 0.35);
  seg(c, [[13.6, 3.7], [15.2, 3.3]], 0.9, h);
  c.fillStyle = 'rgba(255,255,255,0.35)'; c.beginPath(); c.ellipse(11.6, 1.4, 0.9, 0.5, -0.4, 0, TAU); c.fill();
}

function drawBike(c, col) {
  const f = col.frame, fd = col.frameDark;
  // wheels
  map(c, WHEEL, 1, 12, BASE);
  map(c, WHEEL, 15, 12, BASE);
  // swingarm (rear hub -> engine)
  line(c, 5, 15, 10, 13, BASE.g);
  line(c, 5, 16, 10, 14, BASE.k);
  // engine block
  rect(c, 8, 11, 5, 4, '#4a4f55');
  line(c, 9, 12, 12, 12, '#7d858c');
  line(c, 9, 14, 12, 14, '#2a2d31');
  // exhaust pipe sweeping back
  line(c, 8, 13, 4, 10, '#c9ced3');
  rect(c, 2, 9, 3, 2, '#9aa1a8');
  // main frame + tank
  line(c, 6, 10, 15, 9, f);
  line(c, 7, 11, 14, 10, fd);
  rect(c, 11, 8, 4, 2, f);
  // seat + rear fender
  rect(c, 4, 9, 7, 1, '#1d1d1d');
  line(c, 0, 9, 5, 10, f);
  line(c, 0, 10, 4, 11, fd);
  // fork
  line(c, 18, 15, 15, 7, BASE.g);
  line(c, 19, 15, 16, 7, BASE.k);
  // front fender
  line(c, 17, 11, 22, 11, f);
  line(c, 18, 10, 21, 10, f);
  // handlebar + number plate
  rect(c, 14, 6, 4, 1, BASE.k);
  rect(c, 15, 8, 2, 2, '#ffffff');
}

function drawRider(c, col) {
  const j = col.jersey, jd = col.jerseyDark, p = col.pants, h = col.helmet;
  // boot on the peg
  rect(c, 10, 13, 3, 2, '#262626');
  // thigh + shin
  rect(c, 7, 8, 6, 2, p);
  line(c, 12, 9, 11, 13, p);
  line(c, 13, 9, 12, 13, p);
  // torso leaning forward
  line(c, 7, 8, 10, 4, jd);
  line(c, 8, 8, 11, 4, j);
  line(c, 9, 8, 12, 4, j);
  line(c, 10, 7, 12, 5, j);
  // arm to the bars
  line(c, 12, 5, 15, 6, j);
  line(c, 11, 5, 14, 7, jd);
  px(c, 15, 6, '#262626');
  // helmet
  rect(c, 11, 0, 4, 4, h);
  rect(c, 10, 1, 1, 2, h);
  px(c, 15, 3, h);
  rect(c, 13, 1, 2, 2, col.visor);
  px(c, 11, 0, col.helmetStripe);
  px(c, 12, 0, col.helmetStripe);
}

const cache = new Map();
const keyOf = (col, kind) => kind + (GFX.hd ? 'hd' + pxScale() : 'px') + JSON.stringify(col);

export function bikeSprite(col) {
  const k = keyOf(col, 'b');
  if (!cache.has(k)) { const cv = canvas(); (GFX.hd ? drawBikeHD : drawBike)(cv.getContext('2d'), col); cache.set(k, cv); }
  return cache.get(k);
}

export function riderSprite(col) {
  const k = keyOf(col, 'r');
  if (!cache.has(k)) { const cv = canvas(); (GFX.hd ? drawRiderHD : drawRider)(cv.getContext('2d'), col); cache.set(k, cv); }
  return cache.get(k);
}

export const PLAYER_COLORS = {
  frame: '#ffd21f', frameDark: '#c99a00', jersey: '#ffd21f', jerseyDark: '#d1a300',
  pants: '#1f4fd8', helmet: '#ffffff', helmetStripe: '#1f4fd8', visor: '#2b2b2b',
};

export const RIVAL_COLORS = [
  { frame: '#e8338a', frameDark: '#a61f60', jersey: '#e8338a', jerseyDark: '#a61f60', pants: '#2b2b2b', helmet: '#e8338a', helmetStripe: '#ffffff', visor: '#9fe8ff' },
  { frame: '#5fd13b', frameDark: '#3a9420', jersey: '#5fd13b', jerseyDark: '#3a9420', pants: '#f4f4f4', helmet: '#2b2b2b', helmetStripe: '#5fd13b', visor: '#ffe14d' },
  { frame: '#ff7a1a', frameDark: '#c45200', jersey: '#ff7a1a', jerseyDark: '#c45200', pants: '#3b2b6b', helmet: '#ff7a1a', helmetStripe: '#2b2b2b', visor: '#2b2b2b' },
  { frame: '#29b6ff', frameDark: '#0a7bc0', jersey: '#29b6ff', jerseyDark: '#0a7bc0', pants: '#ffffff', helmet: '#ffffff', helmetStripe: '#29b6ff', visor: '#2b2b2b' },
  { frame: '#a46bff', frameDark: '#6b3bc8', jersey: '#a46bff', jerseyDark: '#6b3bc8', pants: '#ffd21f', helmet: '#a46bff', helmetStripe: '#ffd21f', visor: '#9fe8ff' },
];
