// Multiplayer races over a fake network (ported from Farmyard Rally's tests/lockstep.test.js).
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert';
import { Course } from '../js/course3d.js';
import * as Sim from '../js/race3d.js';
import { createLockstep } from '../js/net/lockstep.js';

const course = new Course();

// A small seeded random for the fake network, so failures repeat.
function rand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// `n` phones racing over a fake network for `seconds` of real time (or until every phone's race
// is done). Packets take `lag` ±`jitter` seconds and unreliable ones are lost `loss` of the time.
// Each phone's screen refreshes at a slightly different rate.
function race({ n = 2, seconds = 40, lag = 0.03, jitter = 0.02, loss = 0.1, seed = 11, delay = 4, events = {}, untilDone = false, raceId = 1, control = 'boost' }) {
  const slots = Array.from({ length: n }, (_, i) => i);
  const r = rand(seed);
  const queue = []; // { at, to, msg }
  let now = 0;
  const phones = slots.map((me) => {
    const sim = Sim.createRace(course, { seed: 77, humans: n, mode: 'race', control });
    const phone = { me, sim, gone: false, hashes: new Map(), fps: 60 * (1 + (me - 1) * 0.004), next: 0 };
    phone.ls = createLockstep({
      sim,
      me,
      slots,
      delay,
      raceId,
      isHost: me === 0,
      send(msg, reliable) {
        for (const other of slots) {
          if (other === me) continue;
          if (!reliable && r() < loss) continue;
          const at = Math.max(now + lag + (r() - 0.5) * 2 * jitter, phones[other].holdUntil || 0);
          queue.push({ at, to: other, msg: JSON.parse(JSON.stringify(msg)) });
        }
      },
      onStep(f) {
        sim.events.length = 0;
        if (f % 30 === 0) phone.hashes.set(f, Sim.hashState(sim));
      },
      onDesync(slot) {
        const m = phones[0].ls.resyncMessage(slot);
        queue.push({ at: now + lag, to: slot, msg: JSON.parse(JSON.stringify(m)) });
      },
    });
    return phone;
  });
  // Each human weaves and boosts in bursts, differently per phone.
  const weave = (me, f) => ({ steer: Math.sin(f / (31 + me * 5)) * 0.8, turbo: (f + me * 90) % 300 < 50, brake: f % 900 > 890, drift: (f + me * 40) % 240 < 90, nitro: (f + me * 70) % 400 === 0 });
  while (now < seconds) {
    const live = phones.filter((p) => !p.gone);
    if (untilDone && live.every((p) => p.sim.done)) break;
    const nextFrame = Math.min(...live.map((p) => p.next));
    queue.sort((a, b) => a.at - b.at);
    if (queue.length && queue[0].at <= nextFrame) {
      const { at, to, msg } = queue.shift();
      now = Math.max(now, at);
      if (!phones[to].gone) phones[to].ls.receive(msg);
      continue;
    }
    now = nextFrame;
    for (const p of live) {
      if (p.next > now) continue;
      p.next += 1 / p.fps;
      p.ls.tick(1 / p.fps, () => weave(p.me, p.ls.frame));
      // Drawing runs the race ahead every frame; that must never touch it.
      p.predicted = p.ls.predict();
    }
    for (const [t, fn] of Object.entries(events)) {
      if (now >= Number(t)) {
        fn(phones, queue);
        delete events[t];
      }
    }
  }
  return phones;
}

// Every frame two phones both fingerprinted must agree.
function agree(a, b, from = 0) {
  let checked = 0;
  for (const [f, h] of a.hashes) {
    if (f < from || !b.hashes.has(f)) continue;
    assert.equal(b.hashes.get(f), h, `phones ${a.me} and ${b.me} differ at frame ${f}`);
    checked++;
  }
  return checked;
}

test('inputs pack into 16 bits and unpack to the same thing every time', () => {
  for (const i of [{ steer: 0 }, { steer: -1, brake: true, turbo: true, mash: true }, { steer: 0.3337, turbo: true }, { steer: 2 }]) {
    const n = Sim.encodeInput(i);
    assert.ok(n >= 0 && n < 65536);
    const d = Sim.decodeInput(n);
    assert.ok(Math.abs(d.steer - Math.max(-1, Math.min(1, i.steer))) <= 1 / 127);
    assert.equal(Sim.encodeInput(d), n);
  }
});

test('two phones over a laggy, lossy link see exactly the same race', () => {
  const [a, b] = race({ n: 2, seconds: 40 });
  assert.ok(a.ls.frame > 60 * 40 * 0.9, `host kept up: ${a.ls.frame}`);
  assert.ok(b.ls.frame > 60 * 40 * 0.9, `guest kept up: ${b.ls.frame}`);
  assert.ok(Math.abs(a.ls.frame - b.ls.frame) <= 10);
  assert.ok(agree(a, b) > 50);
  assert.equal(b.ls.resyncs, 0);
});

test('four phones, worse link: still the same race on all of them', () => {
  const phones = race({ n: 4, seconds: 30, lag: 0.06, jitter: 0.04, loss: 0.25, delay: 6 });
  for (const p of phones.slice(1)) assert.ok(agree(phones[0], p) > 30);
  for (const p of phones) assert.ok(p.ls.frame > 60 * 30 * 0.8, `phone ${p.me} kept up: ${p.ls.frame}`);
});

test('a guest that drifts is put back in line by the host', () => {
  let nudgedAt = null;
  const [a, b] = race({
    n: 2,
    seconds: 30,
    events: {
      10: (phones) => {
        phones[1].sim.bikes[1].x += 0.5; // something only this phone got wrong
        nudgedAt = phones[1].ls.frame;
      },
    },
  });
  assert.ok(b.ls.resyncs >= 1, 'the guest was resynced');
  assert.ok(agree(a, b, nudgedAt + 120) > 10);
});

test('a player who drops out is taken over by the CPU and the race carries on', () => {
  const phones = race({
    n: 3,
    seconds: 30,
    events: {
      10: (ps) => {
        ps[2].gone = true;
        const msg = ps[0].ls.drop(2);
        assert.ok(msg, 'the host dropped them');
      },
    },
  });
  const [a, b] = phones;
  assert.ok(a.ls.frame > 60 * 28 * 0.9 && b.ls.frame > 60 * 28 * 0.9, `kept racing: ${a.ls.frame} / ${b.ls.frame}`);
  assert.ok(agree(a, b) > 30);
});

test('a whole race finishes the same on both phones', () => {
  const [a, b] = race({ n: 2, seconds: 400, untilDone: true });
  assert.ok(a.sim.done && b.sim.done, 'both races finished');
  assert.deepEqual(Sim.standings(a.sim), Sim.standings(b.sim));
  assert.equal(Sim.hashState(a.sim), Sim.hashState(b.sim));
});

test('burnout controls (earned boost meter): two phones still see the same race to the finish', () => {
  const [a, b] = race({ n: 2, seconds: 400, untilDone: true, control: 'burnout' });
  assert.ok(a.sim.done && b.sim.done, 'both races finished');
  assert.deepEqual(Sim.standings(a.sim), Sim.standings(b.sim));
  assert.equal(Sim.hashState(a.sim), Sim.hashState(b.sim));
  assert.ok(a.sim.bikes.some((bk) => bk.meter !== 1), 'meters moved');
});

test('drift controls (nitro + drift): two phones still see the same race to the finish', () => {
  const [a, b] = race({ n: 2, seconds: 400, untilDone: true, control: 'drift' });
  assert.ok(a.sim.done && b.sim.done, 'both races finished');
  assert.ok(agree(a, b) > 100);
  assert.deepEqual(Sim.standings(a.sim), Sim.standings(b.sim));
});
