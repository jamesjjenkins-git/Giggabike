// Multiplayer races in lockstep: every phone runs the same race (same start,
// same seed) and steps frame F only once it has every human's input for F.
// Only inputs travel. Your own input is used `delay` frames after you make
// it, which hides the trip to the other phones.
//
// Each packet repeats your last few inputs, so a lost packet doesn't stall
// the race. Every so often each phone sends a fingerprint of its race; if a
// guest's differs from the host's, the host sends its whole race over and the
// guest carries on from there.
//
// When a player drops out, the host picks the frame their racer goes over to
// the AI, and sends it (with the last of their inputs) so every phone
// switches on the same frame.
// Ported from Farmyard Rally (hay-roller/js/tractor/lockstep.js); the race here is race3d.js.
import * as Sim from '../race3d.js';

const REPEAT = 8; // inputs repeated in each packet
const HASH_EVERY = 30; // frames between fingerprints
const KEEP = 600; // frames of history kept
const MAX_STEPS = 8; // most confirmed frames stepped in one tick when catching up
// Rollback: this phone's clock keeps running even when another phone's
// inputs are late, up to MAX_AHEAD frames past the confirmed race. What's
// drawn is the confirmed race run on to now with the missing inputs guessed
// (predict), so the screen never freezes for a late packet; when the real
// inputs arrive the confirmed race catches up and the guess is corrected.
// Only past MAX_AHEAD does the race wait.
const MAX_AHEAD = 30;
// Input delay adjusts itself during a race. Each phone notes how many frames
// ahead of its own race the others' inputs arrive (their margin), and tells
// them the smallest it saw every WINDOW frames. A phone whose inputs come
// in with less than RAISE_BELOW frames to spare adds RAISE frames of delay;
// one with at least LOWER_ABOVE to spare for CALM windows running drops a
// frame (never below where it started). Only when inputs are used changes,
// not the race, so every phone still sees the same race; and the drawn race
// runs ahead to our newest input (predict), so more delay is hardly felt.
const WINDOW = 60;
const RAISE_BELOW = 2;
const RAISE = 3;
const LOWER_ABOVE = 8;
const CALM = 3;
const MAX_DELAY = 24;

// `slots`: the racer ids driven by people. `me`: this phone's slot.
// `send(msg, reliable)`: to everyone else (the host relays nothing; every
// phone talks to every other).
// `raceId`: tags every message, so a late packet from the last race can't
// land in the next one.
function createLockstep({ sim, me, slots, delay = 4, isHost = false, raceId = 0, send, onDesync, onResync, onStep, beforeStep, onDrop }) {
  const inputs = new Map(slots.map((s) => [s, new Map()]));
  const dropped = new Map(); // slot -> first frame the AI drives it
  const seen = new Map(slots.map((s) => [s, -1])); // newest input frame heard per slot
  const needs = new Map(slots.map((s) => [s, 0])); // the frame each phone is waiting on
  const myHashes = new Map(); // frame -> hash
  const theirHashes = []; // { slot, f, h } waiting for us to reach f
  const ignoreBefore = new Map(); // slot -> frame: its older fingerprints predate a resync
  let frame = 0; // next frame to step
  let clock = 0; // this phone's own race time, in frames (runs ahead of `frame`)
  let localNext = delay; // next frame to make our own input for
  let stalled = 0; // seconds spent waiting
  let pendingHash = null;
  let resyncs = 0;
  let lastFlush = 0;
  let behindTime = 0; // seconds the confirmed race lagged (hidden by prediction)
  const clocks = new Map(slots.map((s) => [s, 0])); // each phone's clock, as last heard
  let sinceSend = 0;
  let stalls = 0; // times we've had to wait for another phone
  let stalledTime = 0; // seconds spent waiting, in all
  const startDelay = delay;
  let maxDelay = delay;
  const margins = new Map(); // slot -> smallest margin of theirs seen this window
  let report = null; // last window's margins, to send with our next packet
  const told = new Map(); // slot -> the smallest margin they saw of ours
  let windowEnd = WINDOW;
  let calm = 0;

  // Nobody moves before the first `delay` frames anyway (it's the start).
  const idle = Sim.encodeInput({ steer: 0, brake: false, turbo: false });
  for (const s of slots) for (let f = 0; f < delay; f++) inputs.get(s).set(f, idle);
  seen.set(me, delay - 1);

  const has = (slot, f) => (dropped.has(slot) && f >= dropped.get(slot)) || inputs.get(slot).has(f);
  const ready = () => slots.every((s) => has(s, frame));
  const waitingFor = () => slots.filter((s) => !has(s, frame));

  function makeLocal(getInput) {
    let made = false;
    while (localNext <= Math.floor(clock) + delay) {
      inputs.get(me).set(localNext, Sim.encodeInput(getInput()));
      seen.set(me, localNext);
      localNext++;
      made = true;
    }
    return made;
  }

  function stepOne() {
    const step = {};
    for (const s of slots) {
      if (dropped.has(s) && frame >= dropped.get(s)) continue; // the AI drives
      step[s] = Sim.decodeInput(inputs.get(s).get(frame));
    }
    if (beforeStep) beforeStep();
    Sim.step(sim, step);
    frame++;
    if (onStep) onStep(frame);
    if (frame >= windowEnd) endWindow();
    if (frame % HASH_EVERY === 0) {
      const h = Sim.hashState(sim);
      myHashes.set(frame, h);
      pendingHash = { f: frame, h };
      checkHashes();
    }
    // Forget what's too old to matter.
    const old = frame - KEEP;
    if (old >= 0) {
      for (const m of inputs.values()) m.delete(old);
      myHashes.delete(old);
    }
  }

  // Our inputs from the oldest frame anyone still needs (so a lost packet
  // is always made up), and at least the last few.
  function packet() {
    const last = seen.get(me);
    let from = last - REPEAT + 1;
    for (const s of slots) if (s !== me && !dropped.has(s)) from = Math.min(from, needs.get(s));
    from = Math.max(0, from, last - 120);
    const codes = [];
    for (let f = from; f <= last; f++) codes.push(inputs.get(me).get(f));
    const msg = { t: 'in', r: raceId, s: me, f: last, c: codes, w: frame, k: Math.floor(clock) };
    if (report) {
      msg.lm = report;
      report = null;
    }
    if (pendingHash) {
      msg.hf = pendingHash.f;
      msg.hh = pendingHash.h;
      pendingHash = null;
    }
    return msg;
  }

  // Every WINDOW frames: pass on the margins we saw, and settle our own
  // delay from what the others said about ours.
  function endWindow() {
    windowEnd = frame + WINDOW;
    if (margins.size) report = [...margins];
    margins.clear();
    if (!told.size) return;
    const worst = Math.min(...told.values());
    told.clear();
    if (worst < RAISE_BELOW && delay < MAX_DELAY) {
      delay = Math.min(MAX_DELAY, delay + RAISE);
      maxDelay = Math.max(maxDelay, delay);
      calm = 0;
    } else if (worst >= LOWER_ABOVE) {
      if (++calm >= CALM && delay > startDelay) {
        delay--;
        calm = 0;
      }
    } else calm = 0;
  }

  // The host compares each guest's fingerprint with its own.
  function checkHashes() {
    if (!isHost) return;
    for (let i = theirHashes.length - 1; i >= 0; i--) {
      const { slot, f, h } = theirHashes[i];
      if (f <= (ignoreBefore.get(slot) || -1)) {
        theirHashes.splice(i, 1);
        continue;
      }
      if (!myHashes.has(f)) {
        if (f < frame - KEEP) theirHashes.splice(i, 1);
        continue;
      }
      theirHashes.splice(i, 1);
      if (myHashes.get(f) !== h && onDesync) onDesync(slot, f);
    }
  }

  // A whole race to bring a drifted guest back in line, with every input we
  // hold from that frame on so it can carry straight on.
  function resyncMessage(to) {
    ignoreBefore.set(to, frame);
    const hold = {};
    for (const [s, m] of inputs) {
      const fs = [...m.keys()].filter((f) => f >= frame);
      if (fs.length) hold[s] = { from: Math.min(...fs), c: fs.sort((a, b) => a - b).map((f) => m.get(f)) };
    }
    return { t: 'sync', r: raceId, to, f: frame, snap: Sim.snapshot(sim), inputs: hold, dropped: [...dropped] };
  }

  function mergeInputs(slot, from, codes) {
    const m = inputs.get(slot);
    if (!m) return;
    codes.forEach((c, i) => {
      const f = from + i;
      if (c != null && f >= frame - KEEP && !m.has(f)) m.set(f, c);
    });
    seen.set(slot, Math.max(seen.get(slot), from + codes.length - 1));
  }

  return {
    get frame() { return frame; },
    get delay() { return delay; },
    get stalled() { return stalled; },
    get resyncs() { return resyncs; },
    get stats() { return { frame, delay, maxDelay, stalls, stalledTime, behindTime, resyncs }; },
    // How far into the next frame real time has got (0-1), for drawing.
    get alpha() { return clock - Math.floor(clock); },
    get clock() { return clock; },
    waitingFor,

    // Called every animation frame with real seconds passed. Steps the race
    // as far as everyone's inputs allow, catching up a little when we've
    // fallen behind the others.
    tick(dt, getInput) {
      if (sim.done) {
        // The race is over here, but another phone may still need our
        // last inputs: keep sending them for a while (see game.js).
        lastFlush += dt;
        if (lastFlush >= 0.1) {
          lastFlush = 0;
          send(packet(), false);
        }
        stalled = 0;
        return 0;
      }
      // Our clock runs on in real time (a little faster while we're behind
      // the furthest-on phone), but no more than MAX_AHEAD frames past the
      // confirmed race.
      const lead = Math.max(...slots.filter((s) => s !== me && !dropped.has(s)).map((s) => clocks.get(s)), -1);
      const behind = lead - clock;
      const extra = behind > 2 ? Math.min(2, behind - 2) : 0;
      clock = Math.min(clock + dt / Sim.DT + extra, frame + MAX_AHEAD);
      let made = makeLocal(getInput);
      // The confirmed race: as far as everyone's inputs allow, up to now.
      let stepped = 0;
      while (stepped < MAX_STEPS && frame < Math.floor(clock) && ready() && !sim.done) {
        stepOne();
        stepped++;
      }
      made = makeLocal(getInput) || made;
      // Waiting for real: the clock has hit the limit.
      const waiting = clock >= frame + MAX_AHEAD && !ready();
      if (waiting && stalled === 0) stalls++;
      if (waiting) stalledTime += dt;
      stalled = waiting ? stalled + dt : 0;
      behindTime = frame < Math.floor(clock) - delay && !ready() ? behindTime + dt : behindTime;
      // Send what's new, and while we're waiting send again every frame:
      // the other phone may be waiting on a packet of ours that was lost.
      sinceSend += dt;
      if (made || stepped || (waiting && sinceSend >= Sim.DT)) {
        send(packet(), false);
        sinceSend = 0;
      }
      return stepped;
    },

    receive(msg) {
      if (msg.r !== raceId) return; // from another race
      if (msg.t === 'in') {
        // How far ahead of our race their newest input is.
        if (msg.s !== me && inputs.has(msg.s)) margins.set(msg.s, Math.min(margins.has(msg.s) ? margins.get(msg.s) : Infinity, msg.f - Math.floor(clock)));
        if (msg.lm) for (const [slot, m] of msg.lm) if (slot === me) told.set(msg.s, Math.min(told.has(msg.s) ? told.get(msg.s) : Infinity, m));
        mergeInputs(msg.s, msg.f - msg.c.length + 1, msg.c);
        if (msg.w != null) needs.set(msg.s, Math.max(needs.get(msg.s) || 0, msg.w));
        if (msg.k != null && clocks.has(msg.s)) clocks.set(msg.s, Math.max(clocks.get(msg.s), msg.k));
        if (msg.hf != null && isHost) {
          theirHashes.push({ slot: msg.s, f: msg.hf, h: msg.hh });
          checkHashes();
        }
      } else if (msg.t === 'sync' && msg.to === me) {
        Sim.restore(sim, msg.snap);
        frame = msg.f;
        for (const [s, at] of msg.dropped) dropped.set(s, at);
        for (const [s, { from, c }] of Object.entries(msg.inputs)) if (Number(s) !== me) mergeInputs(Number(s), from, c);
        localNext = Math.max(localNext, frame);
        clock = Math.max(clock, frame);
        myHashes.clear();
        resyncs++;
        if (onResync) onResync();
      } else if (msg.t === 'drop') {
        if (msg.inputs) mergeInputs(msg.s, msg.from, msg.inputs);
        dropped.set(msg.s, msg.at);
        if (onDrop) onDrop(msg.s);
      }
    },

    // Host: a player has gone. Their racer is driven by the AI from the
    // first frame we don't have their input for; tell everyone.
    drop(slot) {
      if (dropped.has(slot) || slot === me) return null;
      let at = frame;
      while (inputs.get(slot).has(at)) at++;
      // A phone still a few frames behind us may need these.
      const from = Math.max(0, frame - delay - REPEAT);
      const codes = [];
      for (let f = from; f < at; f++) codes.push(inputs.get(slot).get(f));
      dropped.set(slot, at);
      if (onDrop) onDrop(slot);
      const msg = { t: 'drop', r: raceId, s: slot, at, from, inputs: codes };
      send(msg, true);
      return msg;
    },

    resyncMessage,

    // The race as it is now, for drawing: the confirmed race run on to the
    // newest input we've made, so our own vehicle answers the controls at
    // once instead of `delay` frames later. Other players' inputs we don't
    // have yet are guessed as their last one. Only drawn: the real race
    // carries on from confirmed inputs. `beforeLast` runs before the final
    // step (to keep positions for smooth drawing).
    predict(beforeLast) {
      const ahead = localNext - frame;
      if (ahead <= 0 || sim.done) return sim;
      const p = Sim.cloneRace(sim);
      const last = {};
      for (let f = frame; f < localNext; f++) {
        const step = {};
        for (const s of slots) {
          if (dropped.has(s) && f >= dropped.get(s)) continue;
          const m = inputs.get(s);
          if (m.has(f)) last[s] = m.get(f);
          else if (last[s] == null) {
            // Their newest input before this frame.
            for (let g = f - 1; g >= f - KEEP && g >= 0; g--) {
              if (m.has(g)) {
                last[s] = m.get(g);
                break;
              }
            }
          }
          if (last[s] != null) step[s] = Sim.decodeInput(last[s]);
        }
        if (f === localNext - 1 && beforeLast) beforeLast(p);
        Sim.step(p, step);
        if (p.done) break;
      }
      p.events.length = 0;
      return p;
    },
  };
}

export { createLockstep, REPEAT, HASH_EVERY };
