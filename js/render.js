import { W, H, GROUND_Y, LANE_H, SKEW, LANES, START_X } from './config.js';
import { hash, clamp, fmtTime, ordinal } from './util.js';
import { drawText } from './font.js';
import { bikeSprite, riderSprite, SW, SH } from './sprites.js';
import { buildNeon, drawNeonBackdrop } from './neon.js';
import { GFX, layer, blit } from './gfx.js';

const camOf = (g) => (GFX.hd ? g.cam : Math.round(g.cam));

export const proj = (x, d, h, cam) => GFX.hd
  ? [x - cam + d * SKEW, GROUND_Y - d * LANE_H - h]
  : [Math.round(x - cam + d * SKEW), Math.round(GROUND_Y - d * LANE_H - h)];

const FAR_Y = GROUND_Y - LANES * LANE_H; // far edge of the track
const STANDS_Y = 34;
const STANDS_W = 512;
const FENCE_W = 576;
const HUD_Y = 188;

function poly(ctx, pts, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fill();
}

const SKIN = ['#f1c27d', '#c68642', '#8d5524', '#ffdbac', '#e0ac69'];
const SHIRTS = ['#e83a3a', '#2f6fd0', '#ffd21f', '#5fd13b', '#ffffff', '#ff7a1a', '#a46bff', '#e8338a', '#29b6ff'];
const ADS = ['GIGGA', 'TURBO', 'MUD!', 'JUMP', 'ZOOM', 'DIRT', 'RACE', 'GO GO', 'BIKE', 'WOW', 'MOTO', 'FAST'];
const AD_COLS = [['#e83a3a', '#fff'], ['#1f4fd8', '#ffd21f'], ['#ffd21f', '#1d1d1d'], ['#1d1d1d', '#5fd13b'], ['#f4f4f4', '#e83a3a'], ['#5fd13b', '#1d1d1d']];

export class Renderer {
  constructor(ctx) {
    this.ctx = ctx;
    this.pal = null;
    this.stands = [];
    this.fence = null;
  }

  setTrack(track) {
    this.track = track;
    this.pal = track.palette;
    this.neon = this.pal.theme === 'neon';
    if (this.neon) buildNeon(this);
    else { this.buildStands(); this.buildFence(); this.fenceW = FENCE_W; }
  }

  buildStands() {
    const p = this.pal;
    this.stands = [0, 1].map((frame) => {
      const cv = layer(STANDS_W, FAR_Y - STANDS_Y); // down to the far edge of the track
      const c = cv.getContext('2d');
      const hd = GFX.hd;
      const roofY = 10;
      // scoreboard tower poking above the roof
      c.fillStyle = '#1b1b1b'; c.fillRect(300, 0, 76, 12);
      c.fillStyle = '#3a3a3a'; c.fillRect(301, 1, 74, 10);
      drawText(c, 'GIGGA', 338, 2, '#ffd21f', 1, 'center');
      if (p.night) {
        // light towers
        for (const lx of [60, 188, 444]) {
          c.fillStyle = '#555c78'; c.fillRect(lx, 0, 2, roofY);
          c.fillStyle = '#fffbd0'; c.fillRect(lx - 4, 0, 10, 3);
        }
      }
      // roof
      c.fillStyle = p.roof; c.fillRect(0, roofY, STANDS_W, 6);
      c.fillStyle = p.roof2;
      for (let x = 0; x < STANDS_W; x += 16) c.fillRect(x, roofY, 8, 6);
      c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, roofY + 6, STANDS_W, 1);
      // tiers
      const tierTop = roofY + 7, tierBot = 60;
      c.fillStyle = p.stands; c.fillRect(0, tierTop, STANDS_W, tierBot - tierTop);
      for (let r = 0, y = tierTop + 1; y < tierBot - 3; r++, y += 4) {
        c.fillStyle = p.standsDark; c.fillRect(0, y + 3, STANDS_W, 1);
        for (let x = 1; x < STANDS_W - 2; x += 3) {
          const hv = hash(x * 31 + r * 977);
          if (hv > 0.82) continue;
          const skin = SKIN[Math.floor(hash(x * 7 + r * 13) * SKIN.length)];
          const shirt = SHIRTS[Math.floor(hash(x * 11 + r * 17) * SHIRTS.length)];
          const cheer = frame === 1 && hash(x * 5 + r * 3) < 0.35;
          const hy = y + (cheer ? -1 : 0);
          if (hd) {
            c.fillStyle = shirt;
            c.beginPath(); c.ellipse(x + 1, hy + 3.2, 1.35, 1.3, 0, Math.PI, 0); c.fill();
            c.fillStyle = skin;
            c.beginPath(); c.arc(x + 1, hy + 1, 0.95, 0, Math.PI * 2); c.fill();
            if (cheer) {
              c.strokeStyle = skin; c.lineWidth = 0.45; c.lineCap = 'round';
              c.beginPath(); c.moveTo(x, hy + 2.2); c.lineTo(x - 0.8, hy - 0.6); c.moveTo(x + 2, hy + 2.2); c.lineTo(x + 2.8, hy - 0.6); c.stroke();
            }
          } else {
            c.fillStyle = skin; c.fillRect(x, hy, 2, 2);
            c.fillStyle = shirt; c.fillRect(x, hy + 2, 2, 1);
            if (cheer) { c.fillStyle = skin; c.fillRect(x - 1, hy - 1, 1, 1); c.fillRect(x + 2, hy - 1, 1, 1); }
          }
        }
      }
      // pillars
      c.fillStyle = p.standsDark;
      for (let x = 0; x < STANDS_W; x += 128) c.fillRect(x, tierTop, 3, tierBot - tierTop);
      // front wall
      c.fillStyle = p.wall; c.fillRect(0, tierBot, STANDS_W, cv.lh - tierBot);
      c.fillStyle = 'rgba(255,255,255,0.35)'; c.fillRect(0, tierBot, STANDS_W, 1);
      return cv;
    });
  }

  buildFence() {
    const cv = layer(FENCE_W, 12);
    const c = cv.getContext('2d');
    for (let i = 0; i < FENCE_W / 48; i++) {
      const [bg, fg] = AD_COLS[i % AD_COLS.length];
      c.fillStyle = bg; c.fillRect(i * 48, 0, 47, 11);
      c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(i * 48, 10, 47, 1);
      drawText(c, ADS[i % ADS.length], i * 48 + 24, 2, fg, 1, 'center');
    }
    c.fillStyle = '#222'; c.fillRect(0, 11, FENCE_W, 1);
    this.fence = cv;
  }

  // ---------- world ----------
  drawWorld(g) {
    const ctx = this.ctx, p = this.pal, T = g.track, cam = camOf(g), t = g.clock;
    if (this.neon) drawNeonBackdrop(this, cam, t);
    else {
      this.drawSky(cam, t);
      // grandstand (parallax)
      const so = Math.floor(cam * 0.6) % STANDS_W;
      const st = this.stands[(g.excite > 0 && Math.floor(t * 8) % 2) || Math.floor(t * 1.5) % 4 === 0 ? 1 : 0];
      for (let x = -so; x < W; x += STANDS_W) blit(ctx, st, x, STANDS_Y);
    }

    // ad fence at the far side of the track
    const FW = this.fenceW;
    const fo = ((cam - LANES * SKEW) % FW + FW) % FW;
    for (let x = -fo; x < W; x += FW) blit(ctx, this.fence, x, FAR_Y - 14);
    ctx.fillStyle = p.grass; ctx.fillRect(0, FAR_Y - 2, W, 2);

    // lanes
    for (let l = 0; l < LANES; l++) {
      ctx.fillStyle = p.dirt[l % 2];
      ctx.fillRect(0, GROUND_Y - (l + 1) * LANE_H, W, LANE_H);
    }
    // dirt speckle (gives the sense of speed)
    const x0 = Math.floor((cam - 30) / 6) * 6;
    for (let wx = x0; wx < cam + W; wx += 6) {
      for (let l = 0; l < LANES; l++) {
        const hv = hash(wx * 13 + l * 7919);
        if (hv > 0.4) continue;
        const d = l + hash(wx * 3 + l * 101);
        const [sx, sy] = proj(wx, d, 0, cam);
        ctx.fillStyle = hv < 0.2 ? p.dirtLight : p.dirtDark;
        if (GFX.hd) ctx.fillRect(sx, sy, hv < 0.07 ? 1.4 : 0.8, 0.6);
        else ctx.fillRect(sx, sy, hv < 0.07 ? 2 : 1, 1);
      }
    }
    // lane dividers
    ctx.fillStyle = p.line;
    for (let l = 1; l < LANES; l++) {
      const y = GROUND_Y - l * LANE_H;
      const off = l * SKEW;
      for (let wx = Math.floor((cam - off) / 24) * 24; wx < cam + W; wx += 24) ctx.fillRect(wx - cam + off, y, 10, 1);
    }
    if (this.neon && p.night) {
      // wet asphalt: glowing lane lines + neon reflections
      ctx.globalAlpha = 0.3;
      for (let l = 1; l < LANES; l++) {
        const y = GROUND_Y - l * LANE_H;
        ctx.fillRect(0, y - 1, W, 1); ctx.fillRect(0, y + 1, W, 1);
      }
      ctx.globalAlpha = 0.12;
      for (let i = 0; i < 10; i++) {
        const rx = Math.floor((hash(i * 5) * 900 - cam * 0.55) % W + W) % W;
        ctx.fillStyle = i % 2 ? p.neonA : p.neonB;
        ctx.fillRect(rx, FAR_Y + 2, 3, GROUND_Y - FAR_Y - 4);
      }
      ctx.globalAlpha = 1;
    }
    // near kerb
    for (let wx = Math.floor(cam / 12) * 12; wx < cam + W; wx += 12) {
      ctx.fillStyle = p.kerb[(wx / 12) & 1];
      ctx.fillRect(wx - cam, GROUND_Y, 12, 6);
    }
    ctx.fillStyle = '#1a1a1a'; ctx.fillRect(0, GROUND_Y + 6, W, 2);

    // start / lap / finish lines
    for (let k = 0; k <= T.laps; k++) this.drawLine(START_X + k * T.lapLength, k, T.laps, cam);

    const a = cam - 40, b = cam + W + 40;
    for (const d of T.decalsInRange(a, b)) this.drawDecal(d, cam, t);
    for (const r of T.rampsInRange(a, b)) this.drawRamp(r, cam);
  }

  drawSkyHD(cam, t) {
    const ctx = this.ctx, p = this.pal;
    const sky = ctx.createLinearGradient(0, 0, 0, 62);
    sky.addColorStop(0, p.sky[0]); sky.addColorStop(0.55, p.sky[1]); sky.addColorStop(1, p.sky[2]);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, 62);
    if (p.night) {
      for (let i = 0; i < 80; i++) {
        const sx = ((hash(i * 7) * 900 - cam * 0.05) % W + W) % W;
        const sy = hash(i * 13) * 44;
        ctx.globalAlpha = 0.4 + 0.6 * Math.abs(Math.sin(t * 2 + i));
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(sx, sy, 0.35 + hash(i) * 0.4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      const mg = ctx.createRadialGradient(324, 12, 2, 324, 12, 16);
      mg.addColorStop(0, 'rgba(255,250,220,0.5)'); mg.addColorStop(1, 'rgba(255,250,220,0)');
      ctx.fillStyle = mg; ctx.fillRect(300, 0, 50, 30);
      ctx.fillStyle = '#f6f1d6'; ctx.beginPath(); ctx.arc(324, 12, 5.5, 0, Math.PI * 2); ctx.fill();
    } else {
      for (let i = 0; i < 6; i++) {
        const cx = ((hash(i * 17) * 800 - cam * 0.08 - t * 4) % 520 + 520) % 520 - 60;
        const cy = 8 + hash(i * 29) * 22;
        const s = 0.7 + hash(i * 41) * 0.6;
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        for (const [dx, dy, r] of [[0, 0, 6], [7, -3, 7], [15, -1, 6], [21, 1, 4.5], [-6, 1, 4]]) {
          ctx.beginPath(); ctx.arc(cx + dx * s, cy + dy * s, r * s, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = 'rgba(160,190,220,0.35)';
        ctx.fillRect(cx - 9 * s, cy + 2 * s, 34 * s, 3 * s);
      }
    }
    const noise = (v) => {
      const i = Math.floor(v), f = v - i;
      const sm = f * f * (3 - 2 * f);
      return hash(i * 97) * (1 - sm) + hash((i + 1) * 97) * sm;
    };
    for (const [col, amp, base, freq, off] of [[p.hills2, 22, 8, 1, 0], [p.hills, 12, 4, 1.7, 50]]) {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(0, 62);
      for (let x = 0; x <= W; x += 3) ctx.lineTo(x, 60 - (base + noise(((x + cam * 0.2) / 40) * freq + off) * amp));
      ctx.lineTo(W, 62); ctx.closePath(); ctx.fill();
    }
  }

  drawSky(cam, t) {
    if (GFX.hd) { this.drawSkyHD(cam, t); return; }
    const ctx = this.ctx, p = this.pal;
    const bands = [[0, 20, p.sky[0]], [20, 34, p.sky[1]], [34, 60, p.sky[2]]];
    for (const [y0, y1, c] of bands) { ctx.fillStyle = c; ctx.fillRect(0, y0, W, y1 - y0); }
    // dithered band edges
    for (let i = 0; i < 2; i++) {
      const [, yb] = bands[i];
      ctx.fillStyle = bands[i][2];
      for (let x = 0; x < W; x += 2) ctx.fillRect(x + (i & 1), yb, 1, 1);
      ctx.fillStyle = bands[i + 1][2];
      for (let x = 1; x < W; x += 2) ctx.fillRect(x - (i & 1), yb - 1, 1, 1);
    }
    if (p.night) {
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < 60; i++) {
        const sx = Math.floor((hash(i * 7) * 900 - cam * 0.05) % W + W) % W;
        const sy = Math.floor(hash(i * 13) * 40);
        if (hash(i + Math.floor(t * 2)) > 0.1) ctx.fillRect(sx, sy, 1, 1);
      }
      ctx.fillStyle = '#f4f0d0'; ctx.fillRect(320, 6, 8, 8); ctx.fillStyle = p.sky[0]; ctx.fillRect(323, 5, 6, 7);
    } else {
      // clouds
      ctx.fillStyle = p.cloud;
      for (let i = 0; i < 6; i++) {
        const cx = Math.floor(((hash(i * 17) * 800 - cam * 0.08 - t * 4) % 520 + 520) % 520) - 60;
        const cy = 6 + Math.floor(hash(i * 29) * 22);
        ctx.fillRect(cx, cy, 26, 4); ctx.fillRect(cx + 5, cy - 3, 12, 3); ctx.fillRect(cx + 14, cy - 5, 8, 3);
      }
    }
    // far hills (parallax)
    const noise = (v) => {
      const i = Math.floor(v), f = v - i;
      const s = f * f * (3 - 2 * f);
      return hash(i * 97) * (1 - s) + hash((i + 1) * 97) * s;
    };
    for (let x = 0; x < W; x += 2) {
      const wx = (x + cam * 0.2) / 40;
      const h = 8 + noise(wx) * 22;
      ctx.fillStyle = p.hills2; ctx.fillRect(x, 60 - h, 2, h);
      const h2 = 4 + noise(wx * 1.7 + 50) * 12;
      ctx.fillStyle = p.hills; ctx.fillRect(x, 60 - h2, 2, h2);
    }
  }

  drawLine(x, k, laps, cam) {
    const ctx = this.ctx;
    if (x < cam - 60 || x > cam + W + 60) return;
    for (let r = 0; r < LANES * 4; r++) {
      const d = (r + 0.5) / 4;
      const [sx, sy] = proj(x, d, 0, cam);
      for (let c = 0; c < 2; c++) {
        ctx.fillStyle = (r + c) % 2 ? '#ffffff' : '#141414';
        ctx.fillRect(sx - 4 + c * 4, sy - 2, 4, 4);
      }
    }
    // banner on the far side
    const label = k === 0 ? 'START' : k === laps ? 'FINISH' : 'LAP ' + (k + 1);
    const [bx, by] = proj(x, LANES, 0, cam);
    ctx.fillStyle = '#2a2a2a';
    ctx.fillRect(bx - 26, by - 40, 2, 40);
    ctx.fillRect(bx + 24, by - 40, 2, 40);
    ctx.fillStyle = this.neon ? (k === laps ? this.pal.neonA : '#12061f') : (k === laps ? '#e83a3a' : '#1f4fd8');
    ctx.fillRect(bx - 28, by - 46, 56, 11);
    drawText(ctx, label, bx, by - 44, '#ffffff', 1, 'center');
  }

  lanePoly(x0, x1, l0, l1, h, cam) {
    return [proj(x0, l0, h, cam), proj(x1, l0, h, cam), proj(x1, l1, h, cam), proj(x0, l1, h, cam)];
  }

  drawDecal(d, cam, t) {
    const ctx = this.ctx, p = this.pal;
    for (const l of d.lanes) {
      if (d.t === 'mud') {
        poly(ctx, this.lanePoly(d.x0, d.x1, l + 0.08, l + 0.92, 0, cam), p.mud);
        for (let wx = d.x0 + 4; wx < d.x1 - 6; wx += 7) {
          const hv = hash(wx * 7 + l * 31);
          const [sx, sy] = proj(wx + hv * 4, l + 0.2 + hv * 0.6, 0, cam);
          ctx.fillStyle = p.mudLight; ctx.fillRect(sx, sy, 3, 1);
          if (hv > 0.6) { ctx.fillStyle = '#2e1d0e'; ctx.fillRect(sx + 2, sy + 2, 2, 1); }
        }
      } else {
        const boost = d.t === 'boost';
        if (boost) poly(ctx, this.lanePoly(d.x0, d.x1, l + 0.1, l + 0.9, 0, cam), (Math.floor(t * 10) % 2) ? '#1f6f8b' : '#18566c');
        const col = boost ? '#38e8ff' : '#ffe14d';
        const n = boost ? 3 : 2;
        for (let c = 0; c < n; c++) {
          for (let j = 0; j < 8; j++) {
            const dd = l + (j + 0.5) / 8;
            const off = (3.5 - Math.abs(j - 3.5)) * 1.3;
            const [sx, sy] = proj(d.x0 + 2 + c * 7 + off, dd, 0, cam);
            ctx.fillStyle = col; ctx.fillRect(sx, sy, 3, 2);
          }
        }
      }
    }
  }

  drawRamp(r, cam) {
    const ctx = this.ctx, p = this.pal, pts = r.pts;
    const segs = [];
    for (let i = 1; i < pts.length; i++) {
      const [xa, ha] = pts[i - 1], [xb, hb] = pts[i];
      segs.push({ xa, ha, xb, hb, wall: xb - xa < 3 });
    }
    // walls first (left-facing ones get covered by the top surface)
    for (const s of segs) {
      if (!s.wall) continue;
      const top = Math.max(s.ha, s.hb);
      poly(ctx, [proj(s.xb, 0, 0, cam), proj(s.xb, 0, top, cam), proj(s.xb, LANES, top, cam), proj(s.xb, LANES, 0, cam)], p.rampWall);
    }
    for (const s of segs) {
      if (s.wall) continue;
      const col = s.hb > s.ha ? p.rampUp : s.hb < s.ha ? p.rampDown : p.rampFlat;
      poly(ctx, [proj(s.xa, 0, s.ha, cam), proj(s.xb, 0, s.hb, cam), proj(s.xb, LANES, s.hb, cam), proj(s.xa, LANES, s.ha, cam)], col);
      // lane lines continue across the ramp
      ctx.strokeStyle = p.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.5;
      ctx.beginPath();
      for (let l = 1; l < LANES; l++) {
        const a = proj(s.xa, l, s.ha, cam), b = proj(s.xb, l, s.hb, cam);
        ctx.moveTo(a[0], a[1] + 0.5); ctx.lineTo(b[0], b[1] + 0.5);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // near face
    const face = pts.map(([x, h]) => proj(x, 0, h, cam));
    face.push(proj(pts[pts.length - 1][0], 0, 0, cam), proj(pts[0][0], 0, 0, cam));
    poly(ctx, face, p.rampFace);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(face[0][0], face[0][1]);
    for (let i = 1; i < face.length; i++) ctx.lineTo(face[i][0], face[i][1]);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = p.rampFaceLine;
    for (let h = 4; h < r.top; h += 5) ctx.fillRect(face[0][0], GROUND_Y - h, r.x1 - r.x0 + 2, 1);
    ctx.restore();
    // crisp top edge on the near face (neon tube in neon style)
    const edges = this.neon ? [0, LANES] : [0];
    ctx.strokeStyle = this.neon ? p.rampEdge : 'rgba(255,255,255,0.25)';
    for (const d of edges) {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const [sx, sy] = proj(pts[i][0], d, pts[i][1], cam);
        if (i === 0) ctx.moveTo(sx, sy + 0.5); else ctx.lineTo(sx, sy + 0.5);
      }
      ctx.stroke();
    }
  }

  // ---------- riders ----------
  drawBikes(g) {
    const ctx = this.ctx, T = g.track, cam = camOf(g), t = g.clock;
    const list = [...g.bikes].sort((a, b) => b.depth - a.depth || a.x - b.x);
    for (const b of list) {
      const d = b.depth;
      if (b.state === 'crash') {
        const c = b.crash;
        this.shadow(c.x, d, T.height(c.x), cam);
        this.shadow(c.rx, d, T.height(c.rx), cam);
        this.sprite(bikeSprite(b.colors), c.x, d, c.z, c.spin, cam, 12, 14);
        if (Math.floor(b.timer * 8) % 2 || b.timer > 1) this.sprite(riderSprite(b.colors), c.rx, d, c.rz, c.rspin, cam, 12, 8);
        continue;
      }
      if (b.x < cam - 40 || b.x > cam + W + 40) continue;
      this.shadow(b.x, d, T.height(b.x), cam);
      const [sx, sy] = proj(b.x, d, b.z, cam);
      ctx.save();
      // pivot on the rear wheel while wheelieing, otherwise the middle of the bike
      const pivot = !b.air && b.wheelie > 0.02 ? -7 : 0;
      ctx.translate(sx + pivot, sy);
      ctx.rotate(-b.pitch);
      ctx.translate(-pivot, 0);
      // bounce on rough ground
      const bob = !b.air && b.v > 40 && Math.floor(t * 20 + b.x) % 2 ? -1 : 0;
      if (b.turboOn && b.v > 20) {
        ctx.fillStyle = Math.floor(t * 30) % 2 ? '#ffd21f' : '#ff7a1a';
        ctx.fillRect(-13, -10 + bob, 2, 1);
        ctx.fillRect(-15 - Math.floor(t * 30) % 3, -10 + bob, 2, 1);
      }
      ctx.drawImage(bikeSprite(b.colors), -12, -SH + bob, SW, SH);
      ctx.drawImage(riderSprite(b.colors), -12, -SH + bob - (b.air ? 1 : 0), SW, SH);
      ctx.restore();
      if (b.isPlayer && g.bikes.length > 1) {
        ctx.fillStyle = '#ffffff';
        const ty = sy - 26 + (Math.floor(t * 3) % 2);
        ctx.fillRect(sx - 2, ty, 5, 1); ctx.fillRect(sx - 1, ty + 1, 3, 1); ctx.fillRect(sx, ty + 2, 1, 1);
      }
    }
  }

  sprite(img, x, d, z, ang, cam, cx, cy) {
    const ctx = this.ctx;
    const [sx, sy] = proj(x, d, z, cam);
    ctx.save();
    ctx.translate(sx, sy - (SH - cy));
    ctx.rotate(-ang);
    ctx.drawImage(img, -cx, -cy, SW, SH);
    ctx.restore();
  }

  shadow(x, d, h, cam) {
    const ctx = this.ctx;
    const [sx, sy] = proj(x, d, h, cam);
    if (GFX.hd) {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(1, 0.22);
      const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, 11);
      gr.addColorStop(0, 'rgba(0,0,0,0.42)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return;
    }
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(sx - 9, sy - 1, 18, 2);
    ctx.fillRect(sx - 6, sy + 1, 12, 1);
  }

  drawParticles(g) {
    const ctx = this.ctx, cam = camOf(g);
    for (const p of g.particles) {
      const [sx, sy] = proj(p.x, p.d, p.z, cam);
      ctx.globalAlpha = clamp(p.life / p.max * 1.5, 0, 1);
      ctx.fillStyle = p.color;
      if (GFX.hd) { ctx.beginPath(); ctx.arc(sx, sy, p.size * 0.55, 0, Math.PI * 2); ctx.fill(); }
      else ctx.fillRect(sx, sy, p.size, p.size);
    }
    ctx.globalAlpha = 1;
    for (const f of g.texts) {
      const [sx, sy] = proj(f.x, f.d, f.z, cam);
      if (f.life < 0.3 && Math.floor(f.life * 20) % 2) continue;
      drawText(ctx, f.text, sx, sy, f.color, 1, 'center', '#000');
    }
  }

  // ---------- pickups / cops / overlays ----------
  drawCash(g) {
    const ctx = this.ctx, cam = camOf(g), t = g.clock;
    for (const c of g.track.cash) {
      if (c.taken || c.x < cam - 20 || c.x > cam + W + 20) continue;
      const bob = Math.sin(t * 4 + c.x) * 1.5;
      const [sx, sy] = proj(c.x, c.lane + 0.5, c.z + bob, cam);
      if (GFX.hd) {
        const sq = Math.abs(Math.sin(t * 4 + c.x * 0.1));
        ctx.save();
        ctx.translate(sx, sy - 4);
        const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, 8);
        glow.addColorStop(0, 'rgba(125,255,138,0.45)'); glow.addColorStop(1, 'rgba(125,255,138,0)');
        ctx.fillStyle = glow; ctx.fillRect(-8, -8, 16, 16);
        ctx.scale(0.25 + 0.75 * sq, 1);
        const cg = ctx.createLinearGradient(0, -4, 0, 4);
        cg.addColorStop(0, '#d8ffd2'); cg.addColorStop(0.5, '#4fe36a'); cg.addColorStop(1, '#1d8a35');
        ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(0, 0, 3.6, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#0b3d14'; ctx.lineWidth = 0.5; ctx.stroke();
        if (sq > 0.5) drawText(ctx, '$', 0, -3, '#0b3d14', 0.85, 'center');
        ctx.restore();
        continue;
      }
      const w = 1 + Math.round(Math.abs(Math.sin(t * 5 + c.x * 0.1)) * 6);
      ctx.fillStyle = '#0b3d14'; ctx.fillRect(sx - (w >> 1) - 1, sy - 8, w + 2, 9);
      ctx.fillStyle = '#7dff8a'; ctx.fillRect(sx - (w >> 1), sy - 7, w, 7);
      if (w > 4) drawText(ctx, '$', sx - 2, sy - 7, '#0b3d14');
    }
  }

  drawCop(g) {
    const c = g.cop;
    if (!c) return;
    const ctx = this.ctx, cam = camOf(g), t = g.clock;
    if (c.x < cam - 60 || c.x > cam + W + 60) return;
    const d = c.lane + 0.5;
    this.shadow(c.x - 6, d, g.track.height(c.x), cam);
    this.shadow(c.x + 8, d, g.track.height(c.x), cam);
    const [sx, sy] = proj(c.x, d, c.z, cam);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-c.pitch);
    const flash = Math.floor(t * 8) % 2;
    // headlight beam
    ctx.fillStyle = 'rgba(255,240,170,0.18)';
    ctx.beginPath(); ctx.moveTo(18, -7); ctx.lineTo(60, -14); ctx.lineTo(60, 2); ctx.closePath(); ctx.fill();
    // body (original cruiser design)
    ctx.fillStyle = '#0d0d14'; ctx.fillRect(-18, -10, 36, 7);
    ctx.fillStyle = '#f2f2f2'; ctx.fillRect(-7, -10, 15, 6);
    ctx.fillStyle = '#0d0d14'; ctx.fillRect(-10, -15, 17, 5);
    ctx.fillStyle = '#7fc8ff'; ctx.fillRect(-8, -14, 6, 3); ctx.fillRect(0, -14, 6, 3);
    ctx.fillStyle = '#ffe14d'; ctx.fillRect(16, -8, 2, 2);
    ctx.fillStyle = '#ff3b3b'; ctx.fillRect(-18, -9, 1, 2);
    ctx.fillStyle = '#3a3a3a'; ctx.fillRect(-7, -6, 15, 1);
    // wheels
    for (const wx of [-13, 8]) {
      ctx.fillStyle = '#111'; ctx.fillRect(wx, -5, 7, 5);
      ctx.fillStyle = '#9aa0a6'; ctx.fillRect(wx + 2, -4, 3, 3);
    }
    // light bar
    ctx.fillStyle = flash ? '#ff2a2a' : '#5a1010'; ctx.fillRect(-5, -17, 4, 2);
    ctx.fillStyle = flash ? '#1030a0' : '#2f7bff'; ctx.fillRect(-1, -17, 4, 2);
    ctx.fillStyle = flash ? 'rgba(255,40,40,0.35)' : 'rgba(47,123,255,0.35)';
    ctx.beginPath(); ctx.arc(flash ? -3 : 1, -16, 7, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  drawOverlays(g) {
    const ctx = this.ctx, t = g.clock;
    // police lights washing the edge of the screen
    if (g.cop && g.state === 'race') {
      const gap = g.player.x - g.cop.x;
      const a = clamp(1 - gap / 220, 0, 1) * 0.45;
      if (a > 0) {
        const red = Math.floor(t * 6) % 2;
        const grd = ctx.createLinearGradient(0, 0, 60, 0);
        grd.addColorStop(0, red ? `rgba(255,40,60,${a})` : `rgba(40,110,255,${a})`);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grd; ctx.fillRect(0, 0, 60, 188);
      }
    }
    if (g.flash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${Math.min(0.6, g.flash * 2)})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (g.banner && g.state !== 'finished') {
      const b = g.banner;
      const k = Math.min(1, (b.max - b.life) * 8);
      const y = 52 - Math.round((1 - k) * 10);
      const main = this.neon ? this.pal.neonA : '#ffd21f';
      const shade = this.neon ? this.pal.neonB : '#c45200';
      drawText(ctx, b.text, W / 2 + 2, y + 2, shade, b.scale || 3, 'center');
      drawText(ctx, b.text, W / 2, y, b.color || main, b.scale || 3, 'center', '#000');
      if (b.sub) drawText(ctx, b.sub, W / 2, y + 7 * (b.scale || 3) + 4, '#ffffff', 1, 'center', '#000');
    }
    if (g.radioToast > 0 && g.radioName) {
      const a = Math.min(1, g.radioToast);
      ctx.globalAlpha = a;
      ctx.fillStyle = 'rgba(10,4,24,0.75)';
      ctx.fillRect(4, 12, g.radioName.length * 6 + 26, 11);
      drawText(ctx, '>> ' + g.radioName, 7, 14, this.neon ? this.pal.neonB : '#ffffff');
      ctx.globalAlpha = 1;
    }
  }

  // ---------- HUD ----------
  drawHUD(g) {
    const ctx = this.ctx, b = g.player, T = g.track, p = this.pal;
    const neon = this.neon;
    const LBL = neon ? p.hudLabel : '#8fa0c0';
    const VAL = neon ? p.hudValue : '#ffffff';
    const ACC = neon ? p.neonC : '#ffd21f';
    ctx.fillStyle = neon ? p.hudBg : '#101018'; ctx.fillRect(0, HUD_Y, W, H - HUD_Y);
    ctx.fillStyle = neon ? p.hudLine : '#2c2c40'; ctx.fillRect(0, HUD_Y, W, 1);

    const lap = clamp(Math.floor((b.x - START_X) / T.lapLength) + 1, 1, T.laps);
    drawText(ctx, 'TIME', 6, 192, LBL);
    drawText(ctx, fmtTime(g.raceTime), 36, 192, VAL);
    drawText(ctx, `LAP ${lap}/${T.laps}`, 100, 192, VAL);
    if (g.mode === 'race') {
      drawText(ctx, 'POS', 160, 192, LBL);
      drawText(ctx, `${ordinal(g.position)}`, 182, 192, ACC);
    } else if (g.mode === 'time') {
      drawText(ctx, 'QUAL', 160, 192, LBL);
      drawText(ctx, fmtTime(T.def.qualify), 188, 192, g.raceTime > T.def.qualify ? '#ff6b6b' : '#7dff8a');
    } else if (g.mode === 'stunt') {
      drawText(ctx, 'SCORE', 160, 192, LBL);
      drawText(ctx, String(g.stunt.score), 194, 192, ACC);
    } else if (g.mode === 'pursuit') {
      drawText(ctx, 'HEAT', 160, 192, LBL);
      for (let i = 0; i < 5; i++) {
        const on = i < g.cop.level;
        const fl = on && Math.floor(g.clock * 6 + i) % 2;
        ctx.fillStyle = on ? (fl ? '#ff2a2a' : '#2f7bff') : '#2a2440';
        ctx.fillRect(188 + i * 8, 192, 6, 7);
      }
    }
    const kmh = Math.round(b.v * 0.6);
    drawText(ctx, String(kmh).padStart(3, ' '), 330, 192, VAL, 1, 'right');
    drawText(ctx, 'KM/H', 334, 192, LBL);

    // temperature gauge
    drawText(ctx, 'TEMP', 6, 204, LBL);
    const gx = 36, gy = 204, segs = 24, sw = 6;
    const lit = Math.ceil((b.heat / 100) * segs);
    const flash = b.heat > 80 && Math.floor(g.clock * 8) % 2;
    ctx.fillStyle = flash ? '#ff3b30' : (neon ? '#2a1450' : '#2c2c40');
    ctx.fillRect(gx - 2, gy - 2, segs * sw + 3, 11);
    ctx.fillStyle = '#05050a';
    ctx.fillRect(gx - 1, gy - 1, segs * sw + 1, 9);
    const cols = neon
      ? [['#2ff3ff', '#0c3340'], ['#ff4fd8', '#3a0f35'], ['#ff3b5c', '#3d1018']]
      : [['#3ee05a', '#123a1a'], ['#ffd21f', '#3d3410'], ['#ff3b30', '#3d1210']];
    for (let i = 0; i < segs; i++) {
      const f = i / segs;
      const band = f < 0.55 ? 0 : f < 0.8 ? 1 : 2;
      ctx.fillStyle = cols[band][i < lit ? 0 : 1];
      ctx.fillRect(gx + i * sw, gy, sw - 1, 7);
    }
    if (b.state === 'overheat' && Math.floor(g.clock * 6) % 2) {
      drawText(ctx, 'OVERHEAT!', gx + (segs * sw) / 2, gy, '#ffffff', 1, 'center', '#000');
    }
    if (g.mode === 'stunt') {
      const s = g.stunt;
      drawText(ctx, 'COMBO', 196, 204, LBL);
      drawText(ctx, s.mult > 1 ? 'X' + s.mult : '-', 230, 204, s.mult > 1 ? ACC : VAL);
      if (s.mult > 1) {
        ctx.fillStyle = ACC;
        ctx.fillRect(246, 207, Math.round(30 * clamp(s.comboTimer / 2.5, 0, 1)), 2);
      }
    } else if (g.mode === 'pursuit') {
      const gap = Math.max(0, Math.round((b.x - g.cop.x) / 5));
      drawText(ctx, 'COPS', 196, 204, LBL);
      drawText(ctx, gap + 'M', 224, 204, gap < 30 ? '#ff3b5c' : VAL);
      drawText(ctx, '$' + g.loot, 262, 204, '#7dff8a');
    } else {
      drawText(ctx, 'BEST', 196, 204, LBL);
      drawText(ctx, g.best ? fmtTime(g.best) : '-:--.--', 224, 204, VAL);
    }
    if (b.state === 'crash') {
      drawText(ctx, g.touch ? 'TAP GO!' : 'MASH GO!', 378, 204, Math.floor(g.clock * 6) % 2 ? ACC : '#ff7a1a', 1, 'right');
    } else if (b.turboOn) {
      drawText(ctx, 'TURBO', 378, 204, Math.floor(g.clock * 10) % 2 ? '#38e8ff' : '#ffffff', 1, 'right');
    }

    // race progress strip
    const px0 = 40, pw = W - 80;
    ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(px0 - 2, 2, pw + 4, 5);
    ctx.fillStyle = neon ? p.neonB : '#ffffff'; ctx.fillRect(px0, 4, pw, 1);
    for (let k = 1; k < T.laps; k++) { ctx.fillStyle = '#888'; ctx.fillRect(px0 + (pw * k) / T.laps, 2, 1, 5); }
    const dot = (x, col, big) => {
      const f = clamp((x - START_X) / (T.finishX - START_X), 0, 1);
      ctx.fillStyle = col;
      ctx.fillRect(px0 + Math.round(f * pw) - 1, big ? 2 : 3, 3, big ? 5 : 3);
    };
    for (const o of g.bikes) dot(o.x, o.isPlayer ? '#ffffff' : o.colors.frame, o.isPlayer);
    if (g.cop) dot(g.cop.x, Math.floor(g.clock * 6) % 2 ? '#ff2a2a' : '#2f7bff', true);
  }
}
