// Neon-coast backdrop: synthwave sky, striped sun, ocean, skylines with neon
// signs, palm silhouettes and glowing billboards. All original art, drawn in code.
import { W } from './config.js';
import { hash } from './util.js';
import { drawText } from './font.js';
import { GFX, layer, blit, pxScale, roundRect } from './gfx.js';

const SIGNS = ['MOTEL', 'SURF', 'TACOS', 'HOTEL', 'BAR', 'DINER', 'ARCADE', 'PALMS', '24/7', 'DISCO', 'CLUB', 'SODA'];
const BOARDS = ['GIGGA', 'NEON FM', 'SURF', 'MOTEL', 'TURBO', 'PALMS', 'ARCADE', 'TACOS', 'DISCO', 'CHROME', 'NITRO', '24/7'];

const cv = (w, h) => layer(w, h);

function skyline(w, h, o) {
  const c = cv(w, h), x2 = c.getContext('2d');
  let x = 0, i = 0;
  while (x < w) {
    const bw = o.minW + Math.floor(hash(o.seed + i * 7) * (o.maxW - o.minW));
    const bh = o.minH + Math.floor(hash(o.seed + i * 13) * (o.maxH - o.minH));
    const top = h - bh;
    x2.fillStyle = o.body;
    x2.fillRect(x, top, bw, bh);
    // stepped roof / antenna
    if (hash(o.seed + i * 3) < 0.4) x2.fillRect(x + 2, top - 3, bw - 4, 3);
    if (hash(o.seed + i * 5) < 0.3) {
      x2.fillRect(x + (bw >> 1), top - 9, 1, 9);
      x2.fillStyle = '#ff3b5c'; x2.fillRect(x + (bw >> 1), top - 10, 1, 1);
    }
    // windows
    for (let wy = top + 3; wy < h - 2; wy += 3) {
      for (let wx = x + 2; wx < x + bw - 2; wx += 3) {
        const hv = hash(wx * 31 + wy * 17 + o.seed);
        if (hv < o.lit) {
          x2.fillStyle = o.windows[Math.floor(hash(wx + wy * 3) * o.windows.length)];
          x2.fillRect(wx, wy, 1, 1);
        }
      }
    }
    // vertical neon sign down the side of a tall building
    if (o.signs && bh > 34 && hash(o.seed + i * 11) < 0.45) {
      const word = SIGNS[Math.floor(hash(o.seed + i * 19) * SIGNS.length)].replace(/[^A-Z]/g, '').slice(0, Math.floor((bh - 6) / 8));
      const col = o.neon[Math.floor(hash(i * 23 + o.seed) * o.neon.length)];
      const sx = x + bw - 8;
      x2.fillStyle = '#05010c';
      x2.fillRect(sx - 1, top + 3, 9, word.length * 8 + 2);
      x2.strokeStyle = col; x2.lineWidth = 1;
      x2.strokeRect(sx - 0.5, top + 3.5, 8, word.length * 8 + 1);
      if (GFX.hd) { x2.shadowColor = col; x2.shadowBlur = 3 * pxScale(); }
      for (let k = 0; k < word.length; k++) drawText(x2, word[k], sx + (GFX.hd ? 4 : 1), top + 5 + k * 8, col, 1, GFX.hd ? 'center' : 'left');
      x2.shadowBlur = 0;
    }
    x += bw + (o.gap ? Math.floor(hash(o.seed + i * 29) * o.gap) : 0);
    i++;
  }
  return c;
}

function palmsHD(w, h, color, seed, rim) {
  const c = cv(w, h), x2 = c.getContext('2d');
  let x = 20, i = 0;
  x2.lineCap = 'round'; x2.lineJoin = 'round';
  while (x < w - 20) {
    const ht = 30 + hash(seed + i * 7) * 26;
    const lean = (hash(seed + i * 13) - 0.5) * 16;
    const cx = x + lean, cy = h - ht;
    // trunk: tapered curve with ring marks
    for (let s = 0; s < 1; s += 0.02) {
      const s2 = s + 0.025;
      const px = (q) => x + lean * q * q, py = (q) => h - q * ht;
      x2.strokeStyle = color; x2.lineWidth = 2.6 - s * 1.3;
      x2.beginPath(); x2.moveTo(px(s), py(s)); x2.lineTo(px(s2), py(s2)); x2.stroke();
      if (rim && Math.floor(s * 50) % 3 === 0) {
        x2.strokeStyle = rim; x2.lineWidth = 0.4;
        x2.beginPath(); x2.moveTo(px(s) + 0.6, py(s)); x2.lineTo(px(s2) + 0.6, py(s2)); x2.stroke();
      }
    }
    // fronds: drooping leaves made of a spine and leaflets
    x2.strokeStyle = color; x2.fillStyle = color;
    const angles = [-172, -145, -118, -88, -62, -35, -8, 196, 158];
    for (const a of angles) {
      const ang = (a * Math.PI) / 180;
      const L = 13 + hash(seed + a + i) * 7;
      const pt = (q) => [cx + Math.cos(ang) * q * L, cy + Math.sin(ang) * q * L * 0.55 + q * q * 10];
      x2.lineWidth = 1.1;
      x2.beginPath(); x2.moveTo(cx, cy);
      for (let q = 0.1; q <= 1.001; q += 0.1) x2.lineTo(...pt(q));
      x2.stroke();
      x2.lineWidth = 0.45;
      for (let q = 0.15; q < 0.95; q += 0.09) {
        const [qx, qy] = pt(q);
        const len = 3.2 * (1 - q * 0.6);
        x2.beginPath(); x2.moveTo(qx, qy); x2.lineTo(qx + Math.cos(ang + 1.2) * len * 0.5, qy + len); x2.stroke();
        x2.beginPath(); x2.moveTo(qx, qy); x2.lineTo(qx + Math.cos(ang - 1.2) * len * 0.5, qy + len * 0.8); x2.stroke();
      }
    }
    x2.beginPath(); x2.arc(cx, cy + 0.5, 1.6, 0, Math.PI * 2); x2.fill();
    x += 60 + Math.floor(hash(seed + i * 31) * 90);
    i++;
  }
  return c;
}

function palms(w, h, color, seed, rim) {
  if (GFX.hd) return palmsHD(w, h, color, seed, rim);
  const c = cv(w, h), x2 = c.getContext('2d');
  let x = 20;
  let i = 0;
  while (x < w - 20) {
    const ht = 30 + Math.floor(hash(seed + i * 7) * 26);
    const lean = (hash(seed + i * 13) - 0.5) * 16;
    let cx = 0, cy = 0;
    for (let s = 0; s <= ht; s++) {
      const f = s / ht;
      const px = Math.round(x + lean * f * f);
      const py = h - s;
      x2.fillStyle = color;
      x2.fillRect(px, py, 2, 1);
      if (rim && s % 3 === 0) { x2.fillStyle = rim; x2.fillRect(px + 1, py, 1, 1); }
      cx = px; cy = py;
    }
    // fronds
    x2.fillStyle = color;
    const angles = [-170, -140, -110, -70, -40, -10, 200, 160];
    for (const a of angles) {
      const ang = (a * Math.PI) / 180;
      const L = 12 + hash(seed + a + i) * 6;
      for (let s = 0; s < L; s++) {
        const fx = Math.round(cx + 1 + Math.cos(ang) * s);
        const fy = Math.round(cy + Math.sin(ang) * s * 0.55 + (s / L) * (s / L) * 9);
        x2.fillRect(fx, fy, 1, 1);
        if (s % 2 === 0 && s > 2) x2.fillRect(fx, fy + 1, 1, 2);
      }
    }
    x2.fillRect(cx - 1, cy - 1, 4, 3);
    x += 60 + Math.floor(hash(seed + i * 31) * 90);
    i++;
  }
  return c;
}

function boards(p) {
  const w = 600, c = cv(w, 12), x2 = c.getContext('2d');
  const cols = [p.neonA, p.neonB, p.neonC];
  for (let i = 0; i < 12; i++) {
    const bx = i * 50;
    const col = cols[i % 3];
    const word = BOARDS[i % BOARDS.length];
    if (GFX.hd) {
      roundRect(x2, bx + 0.5, 0.5, 48, 10.5, 1.5);
      x2.fillStyle = p.board; x2.fill();
      x2.shadowColor = col; x2.shadowBlur = 4 * pxScale();
      x2.strokeStyle = col; x2.lineWidth = 0.8; x2.stroke();
      drawText(x2, word, bx + 25, 2, col, 1, 'center');
      x2.shadowBlur = 0;
      continue;
    }
    x2.fillStyle = p.board; x2.fillRect(bx, 0, 49, 11);
    x2.strokeStyle = col; x2.lineWidth = 1; x2.strokeRect(bx + 0.5, 0.5, 48, 10);
    drawText(x2, word, bx + 25, 2, col, 1, 'center');
  }
  return c;
}

export function buildNeon(r) {
  const p = r.pal;
  r.neonFar = skyline(720, 60, { seed: 3, minW: 8, maxW: 22, minH: 8, maxH: p.sunset ? 26 : 50, body: p.skylineFar, windows: p.windows, lit: p.sunset ? 0.12 : 0.3, signs: false, neon: [], gap: p.sunset ? 30 : 4 });
  r.neonNear = p.sunset ? null : skyline(640, 74, { seed: 9, minW: 14, maxW: 34, minH: 24, maxH: 70, body: p.skylineNear, windows: p.windows, lit: 0.35, signs: true, neon: [p.neonA, p.neonB, p.neonC], gap: 10 });
  r.palms = palms(560, 60, p.palm, p.sunset ? 2 : 5, p.sunset ? null : '#3a1550');
  r.fence = boards(p);
  r.sun = null;
  if (GFX.hd && p.sunset) {
    // smooth striped sun, stripes cut out so the sky shows through
    const R = 30, sun = cv(2 * R, 2 * R);
    const c = sun.getContext('2d');
    const gr = c.createLinearGradient(0, 0, 0, 2 * R);
    gr.addColorStop(0, p.sunTop); gr.addColorStop(0.55, '#ff9a5a'); gr.addColorStop(1, p.sunBot);
    c.fillStyle = gr; c.beginPath(); c.arc(R, R, R, 0, Math.PI * 2); c.fill();
    c.globalCompositeOperation = 'destination-out';
    for (let k = 0, y = R + 2; y < 2 * R; k++, y += 4.2) c.fillRect(0, y, 2 * R, 0.8 + k * 0.45);
    r.sun = sun;
  }
  r.fenceW = 600;
}

function tile(ctx, img, offset, y) {
  const w = img.lw;
  const o = ((offset % w) + w) % w;
  for (let x = -o; x < W; x += w) blit(ctx, img, x, y);
}

export function drawNeonBackdrop(r, cam, t) {
  const ctx = r.ctx, p = r.pal;
  if (GFX.hd) {
    // smooth gradient through the band colours
    const end = p.skyBands[p.skyBands.length - 1][1];
    const gr = ctx.createLinearGradient(0, 0, 0, end);
    p.skyBands.forEach(([y0, y1, c]) => gr.addColorStop(((y0 + y1) / 2) / end, c));
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, end);
  } else {
    // banded sky with dithered seams
    for (const [y0, y1, c] of p.skyBands) { ctx.fillStyle = c; ctx.fillRect(0, y0, W, y1 - y0); }
    for (let i = 1; i < p.skyBands.length; i++) {
      const y = p.skyBands[i][0];
      ctx.fillStyle = p.skyBands[i - 1][2];
      for (let x = (i & 1); x < W; x += 2) ctx.fillRect(x, y, 1, 1);
    }
  }
  if (p.sunset && GFX.hd) {
    const sx = 250 - (cam * 0.01) % 40, sy = 60;
    const halo = ctx.createRadialGradient(sx, sy, 10, sx, sy, 70);
    halo.addColorStop(0, 'rgba(255,170,110,0.55)'); halo.addColorStop(1, 'rgba(255,90,140,0)');
    ctx.fillStyle = halo; ctx.fillRect(sx - 70, 0, 140, 74);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, 72); ctx.clip();
    ctx.drawImage(r.sun, sx - 30, sy - 30, 60, 60);
    ctx.restore();
    const sea = ctx.createLinearGradient(0, 72, 0, 102);
    sea.addColorStop(0, '#5a2a7a'); sea.addColorStop(0.3, p.ocean); sea.addColorStop(1, '#140832');
    ctx.fillStyle = sea; ctx.fillRect(0, 72, W, 32);
    // sun reflection
    for (let i = 0; i < 12; i++) {
      const y = 73.5 + i * 2.2;
      const hw = 24 - i * 1.6 + Math.sin(t * 3 + i) * 2;
      ctx.globalAlpha = 0.85 - i * 0.05;
      ctx.fillStyle = i % 2 ? p.sunBot : '#ffb070';
      ctx.fillRect(sx - hw, y, hw * 2, 0.9);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.oceanGlint;
    for (let i = 0; i < 40; i++) {
      const gx = ((hash(i * 7) * 700 - cam * 0.25 + t * 6) % W + W) % W;
      const gy = 74 + hash(i * 11) * 26;
      ctx.globalAlpha = 0.3 + 0.6 * Math.abs(Math.sin(t * 2 + i));
      ctx.fillRect(gx, gy, 1.5 + hash(i) * 5, 0.5);
    }
    ctx.globalAlpha = 1;
    tile(ctx, r.neonFar, cam * 0.12, 72 - r.neonFar.lh);
  } else if (p.sunset) {
    // striped synth sun sinking into the sea
    const sx = Math.round(250 - cam * 0.01 % 40), sy = 60, R = 30;
    for (let dy = -R; dy <= 12; dy++) {
      if (dy > 0 && (dy % 4) < 1 + dy / 6) continue;
      const hw = Math.floor(Math.sqrt(R * R - dy * dy));
      const f = (dy + R) / (R + 12);
      ctx.fillStyle = f < 0.45 ? p.sunTop : f < 0.7 ? '#ff9a5a' : p.sunBot;
      ctx.fillRect(sx - hw, sy + dy, hw * 2, 1);
    }
    // sea
    ctx.fillStyle = p.ocean; ctx.fillRect(0, 72, W, 32);
    for (let i = 0; i < 9; i++) {
      const y = 74 + i * 3;
      const hw = 26 - i * 2 + Math.round(Math.sin(t * 3 + i) * 2);
      ctx.fillStyle = i % 2 ? p.sunBot : '#ff9a5a';
      ctx.fillRect(sx - hw, y, hw * 2, 1);
    }
    ctx.fillStyle = p.oceanGlint;
    for (let i = 0; i < 26; i++) {
      const gx = Math.floor((hash(i * 7) * 700 - cam * 0.25 + t * 6) % W + W) % W;
      const gy = 74 + Math.floor(hash(i * 11) * 26);
      if (hash(i + Math.floor(t * 3)) > 0.3) ctx.fillRect(gx, gy, 2 + Math.floor(hash(i) * 5), 1);
    }
    tile(ctx, r.neonFar, cam * 0.12, 72 - r.neonFar.lh);
  } else {
    // stars, a big moon and sweeping searchlights behind the city
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 70; i++) {
      const sx = Math.floor((hash(i * 7) * 900 - cam * 0.03) % W + W) % W;
      const sy = Math.floor(hash(i * 13) * 50);
      if (hash(i + Math.floor(t * 2)) > 0.12) ctx.fillRect(sx, sy, 1, 1);
    }
    ctx.fillStyle = '#ffd6f2';
    ctx.beginPath(); ctx.arc(60, 22, 11, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,79,216,0.18)';
    ctx.beginPath(); ctx.arc(60, 22, 15, 0, Math.PI * 2); ctx.fill();
    for (let k = 0; k < 2; k++) {
      const bx = 130 + k * 170, a = Math.sin(t * 0.7 + k * 2) * 0.5;
      ctx.fillStyle = k ? 'rgba(47,243,255,0.10)' : 'rgba(255,79,216,0.10)';
      ctx.beginPath();
      ctx.moveTo(bx, 80);
      ctx.lineTo(bx + Math.sin(a) * 160 - 14, 80 - Math.cos(a) * 160);
      ctx.lineTo(bx + Math.sin(a) * 160 + 14, 80 - Math.cos(a) * 160);
      ctx.closePath(); ctx.fill();
    }
    tile(ctx, r.neonFar, cam * 0.12, 82 - r.neonFar.lh);
    tile(ctx, r.neonNear, cam * 0.3, 102 - r.neonNear.lh);
  }
  tile(ctx, r.palms, cam * 0.55, 102 - r.palms.lh);
  // boardwalk rail
  ctx.fillStyle = '#0a0418'; ctx.fillRect(0, 98, W, 4);
  ctx.fillStyle = p.neonA; ctx.fillRect(0, 98, W, 1);
}
