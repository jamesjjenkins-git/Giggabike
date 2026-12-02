// A multiplayer party: one phone hosts, up to three more join. This is the
// talk between phones (who's in, which slot, how laggy, start); the race
// itself runs in lockstep (lockstep.js) once started.
//
// Works over any transport with this shape (link.js has Apple's
// MultipeerConnectivity, and a browser one for testing):
//   start({ role, name }), stop(), invite(peerId),
//   send(msg, { reliable, to }) — to: a peer id, or everyone when left out,
//   on(type, fn) for 'found' {id, name}, 'lost' {id}, 'connected' {id, name},
//     'disconnected' {id}, 'message' {id, msg}.
// Ported from Farmyard Rally (hay-roller/js/tractor/party.js).
const root = globalThis;
// Bump when anything phones say to each other changes; phones on different
// versions won't race (App Store updates don't arrive everywhere at once).
const PROTOCOL = 1;
const MAX_PLAYERS = 4;
// Messages for the race itself (lockstep.js), passed straight through.
const RACE = ['in', 'sync', 'drop'];
// Pongs needed from each guest before the host can start (so the input
// delay is picked from a measured round trip).
const PINGS_NEEDED = 3;
// Guests: say hello this often until the host answers (a message sent the
// moment a link opens can be lost), and give up joining after JOIN_TIMEOUT.
const HELLO_EVERY = 700;
const JOIN_TIMEOUT = 45000;
const SPARE_COLORS = ['#e2412f', '#2f7de2', '#2fae4a', '#f4c20d', '#8e44c9', '#f07c1b', '#ff7ab8', '#ffffff'];
const now = () => (root.performance ? root.performance.now() : Date.now());
const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

// Frames of input delay for a round trip of `rtt` ms (the worst recent
// one): the trip plus a margin, at 60 frames a second. Bluetooth is jittery,
// and too little delay makes the race stop and start; a little more is
// hardly felt in a tractor.
function delayFor(rtt) {
  return Math.max(4, Math.min(12, Math.ceil((rtt + 40) / (1000 / 60))));
}

function createParty({ transport, role, name, color, build = 'dev', onChange = () => {}, onStart = () => {}, onRace = () => {}, onLeft = () => {}, onEnded = () => {}, joinTimeout = JOIN_TIMEOUT }) {
  const isHost = role === 'host';
  // Host: everyone in the party, slot order. Guests get a copy (roster).
  let players = isHost ? [{ id: 'host', name, color, slot: 0, rtt: 0 }] : [];
  let myId = isHost ? 'host' : null; // our id as the host knows it
  const mySlotNow = () => {
    const p = players.find((x) => x.id === myId);
    return p ? p.slot : null;
  };
  let hostId = null;
  let racing = false;
  let rejected = null;
  let rejectDetail = null; // why, in a few words, for the small print
  let helloTimer = null;
  let joinTimer = null;
  let error = null; // the radio couldn't start (e.g. Local Network refused)
  const found = new Map(); // guests: hosts nearby, id -> name
  const pings = new Map(); // host: ping number -> time sent
  let pingN = 0;
  let pingTimer = null;
  const offs = [];

  const roster = () => players.map(({ id, name: n, color: c, slot }) => ({ id, name: n, color: c, slot }));
  // Grid places stay packed from 0 (the race puts humans first).
  const compact = () => players.forEach((p, i) => (p.slot = i));
  const changed = () => onChange(api.state());

  function ping() {
    if (players.length < 2) return;
    pings.set(++pingN, now());
    pings.delete(pingN - 20);
    transport.send({ t: 'ping', n: pingN }, { reliable: false });
  }

  function sendRoster() {
    transport.send({ t: 'roster', players: roster() }, { reliable: true });
    changed();
  }

  const nextSlot = () => (players.length < MAX_PLAYERS ? players.length : -1);

  // Each player keeps their own paint unless someone earlier has it. Only
  // a plain #rrggbb from another phone: it ends up in the page.
  function uniqueColor(c) {
    const taken = players.map((p) => p.color);
    if (isColor(c) && !taken.includes(c)) return c;
    return SPARE_COLORS.find((s) => !taken.includes(s));
  }

  function on(type, fn) {
    transport.on(type, fn);
    offs.push([type, fn]);
  }

  on('error', ({ message }) => {
    error = message || 'error';
    changed();
  });
  on('found', ({ id, name: n }) => {
    if (isHost) return;
    found.set(id, n);
    changed();
  });
  on('lost', ({ id }) => {
    if (found.delete(id)) changed();
  });
  const hello = () => {
    if (hostId && myId == null && !rejected) transport.send({ t: 'hello', v: PROTOCOL, build, name, color }, { reliable: true, to: hostId });
  };
  function stopJoining() {
    clearInterval(helloTimer);
    clearTimeout(joinTimer);
    helloTimer = joinTimer = null;
  }
  // Couldn't get in: say why, and go back to looking.
  function joinFailed(why, detail) {
    if (myId != null) return;
    stopJoining();
    hostId = null;
    rejected = why;
    rejectDetail = detail || null;
    changed();
  }
  on('connected', ({ id }) => {
    if (!isHost && id === hostId) hello();
  });
  on('disconnected', ({ id }) => {
    if (isHost) {
      const p = players.find((x) => x.id === id);
      if (!p) return;
      players = players.filter((x) => x !== p);
      if (racing) onLeft(p.slot, p.name);
      else compact(); // mid-race the slots must stay put
      sendRoster();
    } else if (id === hostId && myId == null) {
      // Never got in (the invitation failed or timed out): keep looking.
      joinFailed('connect', 'the link closed');
    } else if (id === hostId) {
      racing = false;
      hostId = null;
      players = [];
      onEnded('host-left');
      changed();
    }
  });
  on('message', ({ id, msg }) => {
    if (!msg || typeof msg !== 'object') return;
    if (isHost) hostMessage(id, msg);
    else guestMessage(id, msg);
  });

  function hostMessage(id, msg) {
    if (msg.t === 'hello') {
      // Different protocol, or a race sim that plays out differently: the
      // phones would see different races.
      if (msg.v !== PROTOCOL || msg.build !== build) {
        transport.send({ t: 'reject', why: 'version', v: PROTOCOL, build }, { reliable: true, to: id });
        return;
      }
      if (racing || nextSlot() < 0) {
        transport.send({ t: 'reject', why: racing ? 'racing' : 'full' }, { reliable: true, to: id });
        return;
      }
      if (!players.some((p) => p.id === id)) players.push({ id, name: String(msg.name || 'Player').slice(0, 20), color: uniqueColor(msg.color), slot: nextSlot(), rtt: 0 });
      transport.send({ t: 'welcome', you: id }, { reliable: true, to: id });
      sendRoster();
      ping();
    } else if (msg.t === 'pong') {
      const sent = pings.get(msg.n);
      const p = players.find((x) => x.id === id);
      if (sent != null && p) {
        const trip = now() - sent;
        p.rtt = p.rtt ? p.rtt * 0.7 + trip * 0.3 : trip;
        p.trips = [...(p.trips || []), trip].slice(-10);
        const was = p.pongs || 0;
        p.pongs = was + 1;
        if (was < PINGS_NEEDED && p.pongs >= PINGS_NEEDED) changed();
      }
    } else if (msg.t === 'leave') {
      transport.disconnect ? transport.disconnect(id) : null;
    } else if (RACE.includes(msg.t)) {
      // Even just after a race ends: a phone may still need these to finish.
      onRace(msg, id);
      // Pass guests' inputs on to the other guests too, in case they aren't
      // connected to each other directly (repeats are harmless).
      if (msg.t === 'in') for (const p of players) if (p.id !== 'host' && p.id !== id) transport.send(msg, { reliable: false, to: p.id });
    }
  }

  function guestMessage(id, msg) {
    if (msg.t === 'welcome') {
      if (id !== hostId) return;
      stopJoining();
      myId = msg.you;
      changed();
    } else if (msg.t === 'reject') {
      if (id !== hostId || myId != null) return;
      joinFailed(msg.why, msg.why === 'version' ? `this phone ${build}, host ${msg.build || `protocol ${msg.v}`}` : null);
    } else if (msg.t === 'roster') {
      if (!Array.isArray(msg.players)) return;
      players = msg.players.map((p) => ({ ...p, color: isColor(p.color) ? p.color : '#ffffff' }));
      changed();
    } else if (msg.t === 'ping') {
      transport.send({ t: 'pong', n: msg.n }, { reliable: false, to: id });
    } else if (msg.t === 'start') {
      racing = true;
      onStart({ ...msg.race, me: mySlotNow() });
    } else if (msg.t === 'ended') {
      racing = false;
      changed();
    } else if (RACE.includes(msg.t)) {
      onRace(msg, id);
    }
  }

  const api = {
    isHost,
    get racing() { return racing; },
    get mySlot() { return mySlotNow(); },

    state() {
      return {
        isHost,
        players: roster(),
        hosts: [...found].map(([id, n]) => ({ id, name: n })),
        joinedTo: hostId,
        mySlot: mySlotNow(),
        rejected,
        rejectDetail,
        racing,
        delay: delayFor(Math.max(0, ...players.map((p) => Math.max(p.rtt || 0, ...(p.trips || []))))),
        rtt: Math.round(Math.max(0, ...players.map((p) => p.rtt || 0))),
        // Host: every guest has answered enough pings to start.
        measured: players.every((p) => p.id === 'host' || (p.pongs || 0) >= PINGS_NEEDED),
        error,
      };
    },

    start() {
      transport.start({ role, name });
      if (isHost) pingTimer = setInterval(ping, 400);
      changed();
    },

    clearRejected() {
      rejected = null;
      rejectDetail = null;
      changed();
    },

    join(id) {
      stopJoining();
      hostId = id;
      rejected = null;
      rejectDetail = null;
      // The invitation can fail on the phone's side (e.g. the host has
      // just gone): that's a failed join, not a silent wait.
      Promise.resolve(transport.invite(id)).catch((e) => id === hostId && joinFailed('connect', (e && e.message) || 'invitation failed'));
      hello();
      helloTimer = setInterval(hello, HELLO_EVERY);
      joinTimer = setTimeout(() => joinFailed('connect', 'no answer from the host'), joinTimeout);
      changed();
    },

    // Host: everything that shapes the race, so every phone builds the same
    // one. Returns what was sent.
    startRace({ seed, mode = 'race', control = 'boost' }) {
      if (!isHost || players.length < 2 || !api.state().measured) return null;
      compact();
      const race = {
        seed,
        mode,
        control,
        players: players.map((p) => ({ name: p.name, color: p.color })),
        slots: players.map((p) => p.slot),
        delay: api.state().delay,
        rtt: api.state().rtt,
      };
      racing = true;
      transport.send({ t: 'start', race }, { reliable: true });
      onStart({ ...race, me: 0 });
      return race;
    },

    // The race is over (everyone back in the lobby).
    endRace() {
      racing = false;
      if (isHost) transport.send({ t: 'ended' }, { reliable: true });
      changed();
    },

    send(msg, reliable) {
      transport.send(msg, { reliable });
    },

    leave() {
      if (!isHost && hostId) transport.send({ t: 'leave' }, { reliable: true, to: hostId });
      stopJoining();
      clearInterval(pingTimer);
      for (const [type, fn] of offs) if (transport.off) transport.off(type, fn);
      transport.stop();
    },
  };
  return api;
}

export { createParty, delayFor, isColor, PROTOCOL, MAX_PLAYERS, JOIN_TIMEOUT };
