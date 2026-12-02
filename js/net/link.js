// How phones find and talk to each other for multiplayer (see party.js for
// the transport shape).
//
// - native: the GigaLink plugin in the app: Apple's Network framework on iPhone
//   (Bonjour, TCP + UDP, peer-to-peer Wi-Fi allowed).
// - channel: a BroadcastChannel, so two browser tabs on one computer can race
//   each other (for testing; open the game with ?link). Can add lag and loss.
// Ported from Farmyard Rally (hay-roller/js/tractor/link.js). Native side: plugins/giga-link.
const root = globalThis;
const SERVICE = 'giggabike'; // must match NSBonjourServices in Info.plist

function emitter() {
  const fns = new Map();
  return {
    on(type, fn) {
      if (!fns.has(type)) fns.set(type, new Set());
      fns.get(type).add(fn);
    },
    off(type, fn) {
      if (fns.has(type)) fns.get(type).delete(fn);
    },
    emit(type, data) {
      for (const fn of fns.get(type) || []) fn(data);
    },
  };
}

// ---------- iPhone: MultipeerConnectivity ----------

function nativePlugin() {
  const cap = root.Capacitor;
  return cap && cap.isPluginAvailable && cap.isPluginAvailable('GigaLink') ? cap.Plugins.GigaLink : null;
}

// Big messages (a whole race, to resync a phone) go in parts: Android's
// Nearby Connections takes at most 32KB at a time.
const PART = 15000;

function createNativeTransport() {
  const plugin = nativePlugin();
  const ev = emitter();
  const parts = new Map(); // `${peer}:${key}` -> pieces so far
  let partKey = 0;
  const handles = [];
  const listen = async (type, fn) => handles.push(await plugin.addListener(type, fn));
  let started = false;
  return {
    kind: 'native',
    on: ev.on,
    off: ev.off,
    async start({ role, name }) {
      if (started) return;
      started = true;
      await listen('found', (d) => ev.emit('found', d));
      await listen('lost', (d) => ev.emit('lost', d));
      await listen('connected', (d) => ev.emit('connected', d));
      await listen('disconnected', (d) => ev.emit('disconnected', d));
      await listen('error', (d) => ev.emit('error', d));
      await listen('message', (d) => {
        let msg;
        try {
          msg = JSON.parse(d.data);
          if (msg && msg.t === '~part') {
            const k = `${d.id}:${msg.k}`;
            const got = parts.get(k) || [];
            got[msg.i] = msg.d;
            parts.set(k, got);
            if (got.filter((x) => x != null).length < msg.n) return;
            parts.delete(k);
            msg = JSON.parse(got.join(''));
          }
        } catch (e) {
          return;
        }
        ev.emit('message', { id: d.id, msg });
      });
      try {
        await plugin.start({ role, name, service: SERVICE });
      } catch (e) {
        // Permission refused, Bluetooth off...: the lobby says what to check.
        ev.emit('error', { message: (e && e.message) || 'error' });
      }
    },
    stop() {
      started = false;
      handles.splice(0).forEach((h) => h.remove());
      return plugin.stop();
    },
    invite(id) {
      return plugin.invite({ id }); // the party handles a refusal
    },
    disconnect(id) {
      return plugin.disconnect({ id }).catch(() => {});
    },
    send(msg, { reliable = true, to } = {}) {
      const text = JSON.stringify(msg);
      // A send to a phone that isn't linked (yet, or any more) fails;
      // the game resends what matters.
      if (text.length <= PART) {
        plugin.send({ data: text, reliable, to: to || null }).catch(() => {});
        return;
      }
      const k = ++partKey;
      const n = Math.ceil(text.length / PART);
      for (let i = 0; i < n; i++) {
        plugin.send({ data: JSON.stringify({ t: '~part', k, i, n, d: text.slice(i * PART, (i + 1) * PART) }), reliable: true, to: to || null }).catch(() => {});
      }
    },
  };
}

// ---------- Browser tabs: BroadcastChannel ----------

// `lag`/`jitter` in ms and `loss` (0-1, unreliable messages only) fake a
// poor connection.
function createChannelTransport({ lag = 0, jitter = 0, loss = 0, channel = 'giga-link' } = {}) {
  const ev = emitter();
  const me = Math.random().toString(36).slice(2, 10);
  let bc = null;
  let role = null;
  let name = '';
  let session = null; // the host's id once joined (ours when hosting)
  const members = new Map(); // id -> last heard (ms)
  const hosts = new Map(); // guests: id -> { name, at }
  let timer = null;

  const post = (frame, reliable = true) => {
    if (!bc) return;
    if (!reliable && Math.random() < loss) return;
    const wait = lag + (Math.random() - 0.5) * 2 * jitter;
    if (wait > 0) setTimeout(() => bc && bc.postMessage(frame), wait);
    else bc.postMessage(frame);
  };

  function onFrame(f) {
    if (!f || f.from === me) return;
    if (f.to && f.to !== me) return;
    const t = Date.now();
    if (f.k === 'adv' && role === 'guest') {
      const known = hosts.has(f.from);
      hosts.set(f.from, { name: f.name, at: t });
      if (!known) ev.emit('found', { id: f.from, name: f.name });
    } else if (f.k === 'join' && role === 'host') {
      members.set(f.from, t);
      post({ k: 'accept', from: me, to: f.from });
      ev.emit('connected', { id: f.from, name: f.name });
    } else if (f.k === 'accept' && role === 'guest') {
      session = f.from;
      members.set(f.from, t);
      ev.emit('connected', { id: f.from, name: hosts.has(f.from) ? hosts.get(f.from).name : '' });
    } else if (f.k === 'beat' && f.sess === session) {
      if (role === 'host' || f.from === session) members.set(f.from, t);
    } else if (f.k === 'bye' && members.has(f.from)) {
      members.delete(f.from);
      ev.emit('disconnected', { id: f.from });
    } else if (f.k === 'msg' && session && f.sess === session) {
      if (role === 'host' && !members.has(f.from)) return;
      members.set(f.from, t);
      ev.emit('message', { id: f.from, msg: f.body });
    }
  }

  function heartbeat() {
    const t = Date.now();
    if (role === 'host') post({ k: 'adv', from: me, name });
    if (session) post({ k: 'beat', from: me, sess: session });
    for (const [id, at] of members) {
      if (t - at > 4000) {
        members.delete(id);
        ev.emit('disconnected', { id });
      }
    }
    for (const [id, h] of hosts) {
      if (t - h.at > 4000) {
        hosts.delete(id);
        ev.emit('lost', { id });
      }
    }
  }

  return {
    kind: 'channel',
    id: me,
    on: ev.on,
    off: ev.off,
    start(opts) {
      role = opts.role;
      name = opts.name;
      bc = new root.BroadcastChannel(channel);
      bc.onmessage = (e) => onFrame(e.data);
      if (role === 'host') session = me;
      heartbeat();
      timer = setInterval(heartbeat, 700);
    },
    stop() {
      if (!bc) return;
      post({ k: 'bye', from: me });
      clearInterval(timer);
      const c = bc;
      bc = null;
      setTimeout(() => c.close(), lag + jitter + 50);
      members.clear();
      hosts.clear();
      session = null;
    },
    invite(id) {
      post({ k: 'join', from: me, to: id, name });
    },
    disconnect(id) {
      post({ k: 'bye', from: me, to: id });
      if (members.delete(id)) ev.emit('disconnected', { id });
    },
    send(msg, { reliable = true, to } = {}) {
      post({ k: 'msg', from: me, to, sess: session, body: msg }, reliable);
    },
  };
}

// Which kind of phone, for the lobby's wording ('ios', 'android', or 'web').
function platform() {
  const cap = root.Capacitor;
  return cap && cap.getPlatform ? cap.getPlatform() : 'web';
}

// Multiplayer is offered in the apps, or in a browser with ?link (two tabs
// racing each other, for testing).
function available() {
  if (nativePlugin()) return 'native';
  const q = root.location ? root.location.search : '';
  if (/[?&]link\b/.test(q) && root.BroadcastChannel) return 'channel';
  return null;
}

function createTransport() {
  const kind = available();
  if (kind === 'native') return createNativeTransport();
  if (kind === 'channel') {
    const q = new URLSearchParams(root.location.search);
    return createChannelTransport({ lag: +(q.get('lag') || 0), jitter: +(q.get('jitter') || 0), loss: +(q.get('loss') || 0) });
  }
  return null;
}

export { available, platform, createTransport, createChannelTransport, SERVICE };
