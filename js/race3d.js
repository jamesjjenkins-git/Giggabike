// Giggabike 2084: the race itself, as a pure simulation.
//
// No drawing, no DOM, no globals, no Math.random: given the same seed and the same inputs, every
// phone steps exactly the same race (multiplayer runs it in lockstep, see net/lockstep.js).
// Sounds, sparks and pop-up words come out as `race.events` for the renderer to draw.
//
// One frame is DT (1/60 s), stepped as SUB physics sub-steps on the same input.
import { Bike } from './bike.js';
import { START_X, PHYS } from './config.js';
import { clamp } from './util.js';

export const DT = 1 / 60;
const SUB = 2;
export const LW = 18; // lane width in world units
export const laneZ = (l) => (l - 1.5) * LW;
export const COUNTDOWN = 4; // seconds before GO (the race clock starts at -COUNTDOWN)
export const GRACE = 25; // multiplayer: seconds the others get to finish after the first human

// Handling and pace
export const SPEED = 1.5;          // 50% faster than the 2D game's top speeds (normal, boost and boost pads)
const BRAKE = 345;                  // speed lost per second while braking
// CPU top speed vs your base speed (you must boost and take riders out to win); `drift`: x CPU pace in DRIFT mode
const PACK = { base: 1.02, spread: 0.04, drift: 0.97, burnout: 0.93 };
export const SPIN = { time: 1.0, keep: 0.5 };      // spin-out: how long, and how much speed you keep
const SHOVE = { force: 3.2, stagger: 0.4 };        // side shove: sideways speed given (lanes/s), time the shoved rider can't steer
const CRASH_TIME = 1.2;                             // full crashes get you back on quicker than in 2D
// Heat while boosting: the bike's own 28%/s plus `boost` (negative = slower): 20%/s, about 5 s from cold.
// Off boost it cools at its own 14%/s plus `cool`, faster than your speed drops back. Overheat: a short stall.
const HEAT = { cool: 26, boost: -8, stall: 0.9 };
// CPU boosting: seconds per pass, per burst on a clear road, cooldown between, heat below which they'll burst, chance per think
const AI_BOOST = { pass: 1.0, burst: 1.0, cd: 2.6, coolBelow: 25, chance: 0.35 };
// DRIFT controls (copied from Farmyard Rally's nitro + drift): nitro charges you tap for a burst
// (no engine heat), and a drift button that carries your speed through bends and kicks you out of them.
//  NITRO: `start` charges, `max` you can hold, a `time` s burst at `top`x top speed and `accel`x pick-up.
//  DRIFTC: `minSpeed` to start one; while drifting the bend doesn't push you out or scrub speed, lane
//  changes are `turnBoost`x quicker and top speed is `topMul`x. Let go after `kickMinTime` s for a kick
//  of `kickPerSec` per second drifted (up to `kickMax`, scaled by SPEED) over `kickTime` s, and
//  `exitAccel`x pick-up for `exitTime` s. Without drifting, a bend lowers your top speed by
//  curvature x speed x `bend` (at most `bendMax`).
const NITRO = { start: 2, max: 5, time: 1.6, top: 1.07, accel: 2 };
// Catch-up (humans, DRIFT mode): while you're not in the lead, nitro trickles back steadily, +1 per `perNitro` s.
const TRICKLE = { perNitro: 5 };
const DRIFTC = { minSpeed: 75, turnBoost: 1.3, topMul: 0.94, kickMinTime: 0.35, kickPerSec: 120, kickMax: 150, kickTime: 0.9, exitAccel: 2, exitTime: 1.2, bend: 0.2, bendMax: 0.25,
  perNitro: 2.5, chargeCurv: 0.0006, chargeSteer: 0.15 }; // drifting while turning builds nitro: +1 charge per `perNitro` s
// BURNOUT controls (like Burnout's boost bar): no engine heat; a meter of `segments` bars you earn by racing
// hard, starting with `start`. Boost fires one bar as a `burn` s burst at the boost top speed with `accel`x
// pick-up (hold to chain into the next bar). Earned: `takedown` (you spun someone out), `shove`, `air` and
// `perfect` (clean big-air landings), `meterPad` (yellow pads), `boostPad` (cyan pads, on top of their kick),
// `draft` per second slipstreaming. `spunOut` is lost when you're spun out. A takedown mid-burst adds
// `chain` s to it. Riders further back earn up to `catchUp` more (the leader earns the base rate).
// CPU riders earn at `cpuEarn` of a human's rate.
const BURN = { segments: 3, start: 1, burn: 2.8, accel: 2, takedown: 1, shove: 0.35, air: 0.3, perfect: 0.15, meterPad: 0.6, boostPad: 0.3, draft: 0.12, spunOut: 0.5, chain: 1.0, catchUp: 0.5, cpuEarn: 0.4 };
// slipstream: gap behind a rider, top-speed bonus, cooling %/s; in DRIFT mode instead: top speed up to `pull`x the
// rider in front's speed, `accel`x pick-up (a real pull toward them), and +1 nitro per `perNitro` s
const DRAFT = { min: 14, max: 170, cap: 1.16, cool: 14, pull: 1.12, accel: 2.5, perNitro: 3 };
const STEER = { maxV: 2.8, grip: 3.2, airGrip: 1.1, drift: 0.12 }; // lanes/s, response, response in the air, cornering push

// Starting grid: lane and distance behind the line, in grid order (humans first).
const GRID = [[1, -20], [2, -20], [0, -20], [3, -20], [1, -60], [2, -60]];

// ---------- seeded random numbers with saveable state (mulberry32) ----------
export const makeRng = (seed) => ({ state: seed | 0 });
function rnd(r) {
  r.state = (r.state + 0x6d2b79f5) | 0;
  let t = r.state;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const newAI = (r) => ({ think: 0, target: null, boostT: 0, boostCD: 2 + rnd(r) * 3, wander: 2 + rnd(r) * 4, aggro: 0.35 + rnd(r) * 0.45, driftSkill: 0.4 + rnd(r) * 0.35, inBend: false, driftThis: false });

// mode: 'race' (6 riders) or 'time' (just the humans). demo: the title screen's all-CPU race.
// control: 'boost' (hold to boost, builds heat), 'drift' (nitro charges + drift button) or
// 'burnout' (a boost meter you earn by racing hard: takedowns, shoves, big air, slipstreaming).
export function createRace(course, { seed = 1, humans = 1, mode = 'race', demo = false, control = 'boost' } = {}) {
  const rng = makeRng(seed);
  const n = demo ? 4 : mode === 'race' ? GRID.length : humans;
  const bikes = [];
  for (let i = 0; i < n; i++) {
    const human = !demo && i < humans;
    const [lane, dx] = demo ? [i, -20 - (i % 2) * 30] : GRID[i];
    const cap = human ? SPEED : demo ? SPEED * (0.97 + rnd(rng) * 0.05) : SPEED * PACK.base * (1 + rnd(rng) * PACK.spread) * (control === 'drift' ? PACK.drift : control === 'burnout' ? PACK.burnout : 1);
    const b = new Bike(course, lane, START_X + dx, null, { capScale: cap });
    Object.assign(b, { slot: i, human, ai: newAI(rng), lat: lane, latV: 0, baseCap: cap, spin: null, stagger: 0, shoveCD: 0, braking: false, drafting: false,
      nitros: NITRO.start, nitroT: 0, drifting: false, driftSide: 1, driftT: 0, kickT: 0, kickRate: 0, exitT: 0, nitroPad: -1, driftCharge: 0,
      meter: BURN.start, burnT: 0, burnPad: -1, earnMul: 1 });
    bikes.push(b);
  }
  return { course, bikes, t: demo ? 0 : -COUNTDOWN, frame: 0, rng, done: false, events: [], humans: demo ? 0 : humans, mode, demo, control };
}

// inputs: { [slot]: decoded input } for the humans this frame. A human slot with no input is
// driven by the CPU (that's how a player who drops out is taken over).
export function step(race, inputs = {}) {
  for (let i = 0; i < SUB; i++) subStep(race, inputs, DT / SUB, i);
  race.frame++;
  const humans = race.bikes.filter((b) => b.human);
  if (!race.done) {
    if (race.demo) race.done = race.bikes.every((b) => b.finished && b.x > race.course.finishX + 400);
    else {
      // done when every human is home; in multiplayer, not more than GRACE after the first one
      const first = Math.min(...humans.filter((b) => b.finished).map((b) => b.finishTime));
      race.done = humans.length > 0 && (humans.every((b) => b.finished) || (humans.length > 1 && race.t - first > GRACE));
    }
  }
}

function humanInput(i, frameSub) {
  const brake = !!i.brake;
  // the mash bit (get back on after a crash) counts once per frame, not once per sub-step
  return { go: !brake, turbo: !!i.turbo && !brake, brake, goPressed: i.mash && frameSub === 0 ? 1 : 0, steer: clamp(i.steer || 0, -1, 1), left: false, right: false,
    drift: !!i.drift, nitro: !!i.nitro && frameSub === 0 };
}

function subStep(race, inputs, dt, sub) {
  race.t += dt;
  if (race.t < 0) return; // countdown: everyone waits on the line
  const C = race.course;
  // rubber band reference: the leading human (the same on every phone)
  let refX = null;
  for (const b of race.bikes) if (b.human && (refX == null || b.x > refX)) refX = b.x;
  if (race.control === 'burnout') {
    // riders further back earn their meter faster (the same order on every phone)
    const order = [...race.bikes].sort((a, b) => b.x - a.x || a.slot - b.slot);
    order.forEach((b, i) => { b.earnMul = 1 + (BURN.catchUp * i) / Math.max(1, order.length - 1); });
  }
  for (const b of race.bikes) {
    const given = b.human ? inputs[b.slot] : null;
    const inp = given ? humanInput(given, sub) : aiControl(race, b, dt);
    if (b.shoveCD > 0) b.shoveCD -= dt;
    if (b.spin) {
      // spinning out: no throttle, steering or boost until it's over
      inp.go = inp.turbo = inp.brake = false; inp.steer = 0;
      b.spin.t -= dt;
      if (b.spin.t <= 0 || b.state !== 'ride') b.spin = null;
    }
    b.braking = inp.brake;
    const curv = C.curvature(b.x);
    if (race.control === 'drift') driftControls(race, b, inp, curv, dt);
    else if (race.control === 'burnout') burnoutControls(race, b, inp, dt);
    // pace: slipstream for everyone; CPU riders a long way off the leading human ease off or push
    const lead = slipstream(race, b);
    let band = 1;
    if (!b.human && race.mode === 'race' && !race.demo && refX != null) {
      const gap = b.x - refX;
      band = gap > 600 ? 0.97 : gap < -500 ? 1.05 : 1;
    }
    // DRIFT controls: a bend lowers your top speed unless you drift through it
    const bendLoss = race.control === 'drift' && !b.drifting ? 1 - Math.min(DRIFTC.bendMax, Math.abs(curv) * b.v * DRIFTC.bend) : 1;
    const dmode = race.control === 'drift';
    b.capScale = b.baseCap * band * (lead && !dmode ? DRAFT.cap : 1) * (b.drifting ? DRIFTC.topMul : 1) * (b.nitroT > 0 ? NITRO.top : 1) * bendLoss;
    if (dmode && lead && b.state === 'ride') {
      // DRIFT slipstream: pulled along to a little faster than the rider in front, and it builds nitro
      const base = inp.turbo ? PHYS.V_TURBO : PHYS.V_MAX;
      b.capScale = Math.max(b.capScale, (lead.v * DRAFT.pull) / base);
      chargeNitro(race, b, dt / DRAFT.perNitro, 'draft');
    }
    if (race.control === 'burnout' && lead && b.state === 'ride') earn(race, b, BURN.draft * dt, null);
    if (lead && b.state === 'ride') b.heat = Math.max(0, b.heat - DRAFT.cool * dt);
    b.drafting = !!lead;
    // lanes are handled here, so the bike's own lane logic only sees "no steering"
    const steer = inp.steer;
    inp.up = inp.down = false;
    b.update(dt, inp);
    if (race.control === 'drift' || race.control === 'burnout') {
      b.heat = 0; // nitro and the burnout meter run cool
    } else {
      if (b.state === 'ride' && !inp.turbo) b.heat = Math.max(0, b.heat - HEAT.cool * dt);
      if (b.state === 'ride' && inp.turbo) b.heat = Math.max(0, Math.min(100, b.heat + HEAT.boost * dt));
    }
    // pick up speed in proportion to the higher top speed (quicker with nitro, or just out of a drift)
    if (b.state === 'ride' && !b.air && inp.go && !b.spin) {
      const cap = (inp.turbo ? PHYS.V_TURBO : PHYS.V_MAX) * b.capScale;
      const extra = (b.nitroT > 0 ? NITRO.accel : 1) * (b.exitT > 0 ? DRIFTC.exitAccel : 1) * (b.burnT > 0 ? BURN.accel : 1) * (b.drafting && race.control === 'drift' ? DRAFT.accel : 1);
      if (b.v < cap) b.v = Math.min(cap, b.v + (inp.turbo ? PHYS.ACC_TURBO : PHYS.ACC) * (SPEED - 1) * extra * dt);
    }
    if (race.control === 'drift' && b.state === 'ride' && !b.air) {
      // the kick out of a drift may run past top speed
      if (b.kickT > 0) { b.v += b.kickRate * dt; b.kickT -= dt; }
    }
    if (b.state === 'overheat' && b.timer > HEAT.stall) b.timer = HEAT.stall;
    if (inp.brake && b.state === 'ride' && !b.air) b.v = Math.max(0, b.v - BRAKE * dt);
    lateral(race, b, b.finished && b.human ? 0 : steer, dt);
    b.lane = b.lat;
    if (!b.finished && b.x >= C.finishX) {
      b.finished = true;
      b.finishTime = race.t;
      race.events.push({ type: 'finish', slot: b.slot });
    }
    for (const e of b.events) {
      if (e.type === 'crash') b.timer = Math.min(b.timer, CRASH_TIME);
      if (race.control === 'burnout') {
        if (e.type === 'air') earn(race, b, BURN.air, 'air');
        else if (e.type === 'perfect') earn(race, b, BURN.perfect, null);
        else if (e.type === 'boost') earn(race, b, BURN.boostPad, null);
      }
      race.events.push({ ...e, slot: b.slot });
    }
    b.events.length = 0;
  }
  collide(race);
  for (const b of race.bikes) b.lane = b.lat;
}

// CPU riders race to win: they slipstream, boost in short bursts when their engine is cool,
// shove riders alongside them and cut across the front wheel of riders they've just passed.
function aiControl(race, b, dt) {
  const ai = b.ai, R = () => rnd(race.rng);
  const inp = { go: true, turbo: false, brake: false, goPressed: b.state === 'crash' && R() < dt * 6 ? 1 : 0, steer: 0, left: false, right: false };
  if (b.state === 'crash') return inp;
  if (ai.target == null) ai.target = Math.round(b.lat);
  ai.think -= dt;
  ai.wander -= dt;
  ai.boostCD -= dt;
  if (ai.think <= 0) {
    ai.think = 0.2 + R() * 0.25;
    let ahead = null, alongside = null, justPassed = null;
    for (const o of race.bikes) {
      if (o === b || o.state === 'crash' || o.spin) continue;
      const gap = o.x - b.x, dl = o.lat - b.lat;
      if (Math.abs(dl) < 0.7 && gap > 0 && gap < 120 && (!ahead || gap < ahead.x - b.x)) ahead = o;
      if (Math.abs(gap) < 11 && Math.abs(dl) > 0.5 && Math.abs(dl) < 1.4) alongside = o;
      if (gap < -2 && gap > -12 && Math.abs(dl) > 0.6 && Math.abs(dl) < 1.5) justPassed = o;
    }
    const laneFree = (l) => !race.bikes.some((o) => o !== b && o.state !== 'crash' && Math.abs(o.lat - l) < 0.8 && o.x > b.x - 40 && o.x < b.x + 90);
    if (justPassed && R() < ai.aggro) {
      ai.target = clamp(Math.round(justPassed.lat), 0, 3); // takedown: swing across their front wheel
      ai.think = 0.5;
    } else if (alongside && R() < ai.aggro * 0.8) {
      ai.target = clamp(Math.round(alongside.lat), 0, 3); // shove: lean into the rider alongside
      ai.think = 0.4;
    } else if (ahead) {
      if (ahead.x - b.x < 60 && b.heat < 60 && ai.boostCD <= 0) {
        const opts = [Math.round(b.lat) - 1, Math.round(b.lat) + 1].filter((l) => l >= 0 && l <= 3 && laneFree(l));
        if (opts.length) { ai.target = opts[Math.floor(R() * opts.length)]; ai.boostT = AI_BOOST.pass + R() * AI_BOOST.pass; ai.boostCD = AI_BOOST.cd; }
      }
    } else {
      let pad = null;
      for (const d of race.course.decals) {
        if (d.x0 < b.x + 40) continue;
        if (d.x0 > b.x + 300) break;
        if (d.t === 'boost' || (d.t === 'arrow' && (race.control === 'drift' ? b.nitros < 3 : race.control === 'burnout' ? b.meter < BURN.segments : b.heat > 40))) { pad = d; break; }
      }
      if (pad && Math.abs(pad.lanes[0] - b.lat) < 1.6 && laneFree(pad.lanes[0])) ai.target = pad.lanes[0];
      else if (ai.wander <= 0) {
        ai.wander = 2 + R() * 4;
        const l = clamp(Math.round(b.lat) + (R() < 0.5 ? -1 : 1), 0, 3);
        if (laneFree(l)) ai.target = l;
      }
      if (b.heat < AI_BOOST.coolBelow && ai.boostCD <= 0 && R() < AI_BOOST.chance) { ai.boostT = AI_BOOST.burst + R() * AI_BOOST.burst; ai.boostCD = AI_BOOST.cd + R() * AI_BOOST.cd; }
    }
  }
  if (race.control === 'drift') {
    // CPU drifting: each bend they either drift it or not (by skill); nitro only to get past someone
    const k = race.course.curvature(b.x);
    if (Math.abs(k) > 0.0011) {
      if (!ai.inBend) { ai.inBend = true; ai.driftThis = R() < ai.driftSkill; }
    } else ai.inBend = false;
    inp.drift = ai.inBend && ai.driftThis && b.v > DRIFTC.minSpeed;
    inp.nitro = ai.boostT > 0 && b.nitros > 0 && b.nitroT <= 0;
    if (ai.boostT > 0) ai.boostT -= dt;
  } else if (race.control === 'burnout') {
    // fire a bar to pass, or on a clear road once they've saved two
    if (ai.boostT > 0) ai.boostT -= dt;
    inp.turbo = b.burnT > 0 || (b.meter >= 1 && (ai.boostT > 0 || (b.meter >= 2 && ai.boostCD <= 0 && R() < 0.4 * dt)));
  } else if (ai.boostT > 0) { ai.boostT -= dt; inp.turbo = b.heat < 80; }
  inp.steer = clamp((ai.target - b.lat) * 2.4 - b.latV * 0.6, -1, 1);
  return inp;
}

// DRIFT controls: drifting and slipstreaming fill the next nitro charge (driftCharge 0-1).
function chargeNitro(race, b, amount, why) {
  if (b.nitros >= NITRO.max) { b.driftCharge = 0; return; }
  b.driftCharge += amount;
  if (b.driftCharge >= 1) {
    b.driftCharge -= 1;
    b.nitros++;
    race.events.push({ type: 'nitroPickup', slot: b.slot, why });
  }
}

// DRIFT controls: nitro charges and the drift button (Farmyard Rally's mechanic).
function driftControls(race, b, inp, curv, dt) {
  // nitro cans: the yellow pads give you a charge
  const pad = b.air ? null : race.course.decalAt(b.x, Math.round(b.lat));
  const padIdx = pad && pad.t === 'arrow' ? race.course.decals.indexOf(pad) : -1;
  if (padIdx >= 0 && padIdx !== b.nitroPad && b.nitros < NITRO.max) {
    b.nitros++;
    race.events.push({ type: 'nitroPickup', slot: b.slot });
  }
  b.nitroPad = padIdx;
  if (inp.nitro && b.nitros > 0 && b.nitroT <= 0 && !b.finished && b.state === 'ride') {
    b.nitros--;
    b.nitroT = NITRO.time;
    race.events.push({ type: 'nitro', slot: b.slot });
  }
  if (b.nitroT > 0) b.nitroT -= dt;
  if (b.human && b.state !== 'crash' && !b.finished) {
    let lead = -Infinity;
    for (const o of race.bikes) if (o !== b && !o.finished && o.x > lead) lead = o.x;
    if (lead > b.x) chargeNitro(race, b, dt / TRICKLE.perNitro, 'catchup');
  }
  inp.turbo = b.nitroT > 0 && !inp.brake; // nitro uses the boost top speed, without heat
  b.exitT = Math.max(0, b.exitT - dt);
  const want = !!inp.drift && b.state === 'ride' && !b.air && !b.spin && b.v > DRIFTC.minSpeed;
  if (want) {
    if (!b.drifting) {
      b.driftSide = Math.sign(inp.steer) || Math.sign(curv) || 1;
      race.events.push({ type: 'drift', slot: b.slot });
    } else if (Math.abs(inp.steer) > 0.15 && Math.sign(inp.steer) !== b.driftSide) {
      b.driftSide = Math.sign(inp.steer); // swing into the opposite slide
    }
    b.driftT += dt;
    // drifting while turning (in a bend, or steering) builds nitro
    if (Math.abs(curv) > DRIFTC.chargeCurv || Math.abs(inp.steer) > DRIFTC.chargeSteer) chargeNitro(race, b, dt / DRIFTC.perNitro, 'drift');
  } else if (b.drifting) {
    // a kick out of the slide, but only when you let go (not when a jump or crash cuts it short)
    const released = !inp.drift;
    if (released) b.exitT = DRIFTC.exitTime;
    if (released && b.driftT > DRIFTC.kickMinTime) {
      const kick = Math.min(DRIFTC.kickMax, b.driftT * DRIFTC.kickPerSec) * SPEED;
      b.kickT = DRIFTC.kickTime;
      b.kickRate = kick / DRIFTC.kickTime;
      race.events.push({ type: 'driftKick', slot: b.slot, power: kick });
    }
    b.driftT = 0;
  }
  b.drifting = want;
}

// BURNOUT controls: yellow pads fill the meter; boost fires a bar as a burst (hold to chain bars).
function burnoutControls(race, b, inp, dt) {
  const pad = b.air ? null : race.course.decalAt(b.x, Math.round(b.lat));
  const padIdx = pad && pad.t === 'arrow' ? race.course.decals.indexOf(pad) : -1;
  if (padIdx >= 0 && padIdx !== b.burnPad) earn(race, b, BURN.meterPad, 'pad');
  b.burnPad = padIdx;
  if (inp.turbo && b.burnT <= 0 && b.meter >= 1 && !b.finished && b.state === 'ride') {
    b.meter -= 1;
    b.burnT = BURN.burn;
    race.events.push({ type: 'burn', slot: b.slot });
  }
  if (b.burnT > 0) b.burnT -= dt;
  inp.turbo = b.burnT > 0 && !inp.brake; // a burst uses the boost top speed
}

// Add to a rider's burnout meter (riders further back earn more). `why` names it for the renderer.
function earn(race, b, amount, why) {
  if (race.control !== 'burnout' || b.finished) return;
  const before = b.meter;
  b.meter = Math.min(BURN.segments, b.meter + amount * b.earnMul * (b.human ? 1 : BURN.cpuEarn));
  if (why) race.events.push({ type: 'meterGain', slot: b.slot, why, amount: b.meter - before });
  if (Math.floor(b.meter) > Math.floor(before)) race.events.push({ type: 'meterBar', slot: b.slot, bars: Math.floor(b.meter) });
}

// Tucked in behind another rider in the same lane: less drag, so a higher top speed and a cooler engine.
function slipstream(race, b) {
  if (b.state !== 'ride' || b.air) return null;
  let best = null;
  for (const o of race.bikes) {
    if (o === b || o.state === 'crash' || o.air || Math.abs(o.lat - b.lat) > 0.5) continue;
    const gap = o.x - b.x;
    if (gap > DRAFT.min && gap < DRAFT.max && (!best || gap < best.x - b.x)) best = o;
  }
  return best;
}

// Lanes are a guide, not rails: you slide across with momentum, and bends push you outward.
function lateral(race, b, steer, dt) {
  if (b.state === 'crash') { b.latV = 0; return; }
  if (b.stagger > 0) { b.stagger -= dt; steer = 0; }
  const grip = b.air ? STEER.airGrip : STEER.grip;
  const maxV = STEER.maxV * clamp(b.v / 110, 0.35, 1.25) * (b.drifting ? DRIFTC.turnBoost : 1);
  b.latV += (steer * maxV - b.latV) * Math.min(1, grip * dt);
  // bends push you to the outside, unless you're drifting through them
  if (!b.drifting) b.latV -= (race.course.curvature(b.x) * b.v * b.v * STEER.drift * dt) / LW;
  b.lat += b.latV * dt;
  const lim = b.lat < 0 ? 0 : b.lat > 3 ? 3 : null;
  if (lim != null) {
    if (Math.abs(b.latV) > 0.5) { // scraped the barrier
      b.v *= 0.985;
      race.events.push({ type: 'scrape', slot: b.slot, side: lim ? 1 : -1 });
    }
    b.lat = lim;
    b.latV = 0;
  }
}

// Contact between riders.
// Side by side: whoever is moving across shoves the other about a lane over.
// Back wheel on front wheel: if the rider in front caused it (cutting across or braking), the one behind
// spins out; if the one behind just drove into it, they get a bump, or a spin-out if they hit hard.
function collide(race) {
  const bs = race.bikes;
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      if (a.state === 'crash' || b.state === 'crash' || a.spin || b.spin) continue;
      const dl = b.lat - a.lat;
      if (Math.abs(dl) > 0.75 || Math.abs(a.z - b.z) > 8) continue;
      const [back, front] = a.x < b.x ? [a, b] : [b, a];
      const dx = front.x - back.x;
      if (dx >= 24) continue;
      if (dx >= 13) {
        const toward = Math.sign(back.lat - front.lat) || -Math.sign(front.latV) || 1;
        const cut = front.latV * toward; // only the front rider moving across counts
        if (cut > 0.8 || (front.braking && back.v > front.v + 5)) {
          spinOut(race, back, -toward, front);
          back.x = Math.min(back.x, front.x - 24);
        } else if (back.v > front.v + 60) {
          spinOut(race, back, toward, null);
          back.x = Math.min(back.x, front.x - 24);
          front.v += 8;
        } else if (back.v > front.v) {
          back.v = front.v - 12; front.v += 4;
          race.events.push({ type: 'bump', slot: back.slot });
        }
      } else {
        const dir = Math.sign(dl) || (a.lat < 1.5 ? 1 : -1); // from a toward b
        const closing = (a.latV - b.latV) * dir;
        if (closing > 0.4 && !(a.shoveCD > 0) && !(b.shoveCD > 0)) {
          const [hit, by, d] = a.latV * dir >= -b.latV * dir ? [b, a, dir] : [a, b, -dir];
          shove(race, hit, by, d, closing);
        } else {
          a.latV -= dir * 0.8 * DT; b.latV += dir * 0.8 * DT; // just leaning on each other
        }
      }
    }
  }
}

function shove(race, hit, by, d, closing) {
  hit.latV = d * (SHOVE.force + closing * 0.5);
  hit.stagger = SHOVE.stagger;
  hit.shoveCD = by.shoveCD = 0.3;
  by.latV *= -0.3;
  hit.ai.target = clamp(Math.round(hit.lat + d), 0, 3);
  race.events.push({ type: 'shove', slot: hit.slot, by: by.slot });
  earn(race, by, BURN.shove, 'shove');
}

// A spin-out: one quick turn on the spot, half your speed gone, back racing in about a second.
function spinOut(race, b, dir, by) {
  if (b.spin || b.state !== 'ride' || b.air) return;
  b.spin = { t: SPIN.time, dir: dir || 1 };
  b.v *= SPIN.keep;
  race.events.push({ type: 'spin', slot: b.slot, by: by ? by.slot : -1 });
  if (race.control === 'burnout') {
    b.meter = Math.max(0, b.meter - BURN.spunOut);
    b.burnT = 0;
    if (by) {
      earn(race, by, BURN.takedown, 'takedown');
      if (by.burnT > 0) by.burnT += BURN.chain; // a takedown mid-burst keeps it going
    }
  }
}

// Finishing order: finished riders by time, then the rest by distance.
export function standings(race) {
  return [...race.bikes].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    return b.x - a.x;
  }).map((b) => b.slot);
}

// ---------- lockstep support ----------
// Input: steer as a signed byte, then brake / boost / mash bits.
export function encodeInput(i) {
  const steer = Math.max(-127, Math.min(127, Math.round((i.steer || 0) * 127))) & 0xff;
  const flags = (i.brake ? 1 : 0) | (i.turbo ? 2 : 0) | (i.mash ? 4 : 0) | (i.drift ? 8 : 0) | (i.nitro ? 16 : 0);
  return (flags << 8) | steer;
}
export function decodeInput(n) {
  const steer = ((n & 0xff) << 24) >> 24;
  const f = n >> 8;
  return { steer: steer / 127, brake: !!(f & 1), turbo: !!(f & 2), mash: !!(f & 4), drift: !!(f & 8), nitro: !!(f & 16) };
}

const BIKE_KEYS = ['x', 'lane', 'lat', 'latV', 'z', 'vz', 'v', 'pitch', 'wheelie', 'heat', 'timer', 'airTime', 'holdAir', 'launchPitch', 'capScale', 'stagger', 'shoveCD', 'nitros', 'nitroT', 'driftSide', 'driftT', 'driftCharge', 'kickT', 'exitT', 'meter', 'burnT', 'burnPad', 'earnMul'];
const STATES = { ride: 1, overheat: 2, crash: 3 };
// A fingerprint of everything that moves, to check the phones agree.
export function hashState(race) {
  const buf = new DataView(new ArrayBuffer(8));
  let h = 0x811c9dc5;
  const num = (v) => {
    buf.setFloat64(0, typeof v === 'number' ? v : v ? 1 : 0);
    for (let i = 0; i < 8; i++) h = Math.imul(h ^ buf.getUint8(i), 16777619);
  };
  num(race.t);
  num(race.rng.state);
  for (const b of race.bikes) {
    for (const k of BIKE_KEYS) num(b[k]);
    num(STATES[b.state] || 0);
    num(b.air); num(b.finished); num(b.spin ? b.spin.t : -1); num(b.drifting);
    num(b.ai.target == null ? -1 : b.ai.target);
  }
  return h >>> 0;
}

// The whole race as text (the course is rebuilt from its seed on every phone), for a resync.
const LOCAL = ['track', 'events', 'colors', 'isPlayer'];
function bikeData(b, decals) {
  const o = {};
  for (const k of Object.keys(b)) if (!LOCAL.includes(k)) o[k] = b[k];
  o.lastDecal = b.lastDecal ? decals.indexOf(b.lastDecal) : -1;
  return o;
}
export function snapshot(race) {
  const d = race.course.decals;
  return JSON.stringify({ t: race.t, frame: race.frame, rng: race.rng.state, done: race.done, bikes: race.bikes.map((b) => bikeData(b, d)) });
}
export function restore(race, text) {
  const o = JSON.parse(text);
  race.t = o.t; race.frame = o.frame; race.rng.state = o.rng; race.done = o.done;
  o.bikes.forEach((src, i) => {
    const b = race.bikes[i];
    const { lastDecal, ...rest } = src;
    Object.assign(b, rest);
    b.lastDecal = lastDecal >= 0 ? race.course.decals[lastDecal] : null;
    b.events.length = 0;
  });
}
// A copy to run ahead for drawing (prediction): shares the course, nothing that moves.
export function cloneRace(race) {
  const bikes = race.bikes.map((b) => {
    const c = Object.assign(Object.create(Bike.prototype), b);
    c.crash = { ...b.crash };
    c.ai = { ...b.ai };
    c.spin = b.spin ? { ...b.spin } : null;
    c.events = [];
    return c;
  });
  return { ...race, bikes, rng: { state: race.rng.state }, events: [] };
}
