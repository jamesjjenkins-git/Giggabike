// "Radio": original procedurally sequenced synthwave, built from WebAudio oscillators.
export const STATIONS = [
  {
    name: 'NEON FM 88.6', bpm: 104,
    prog: [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]], // Am F C G
    bass: [45, 41, 48, 43],
  },
  {
    name: 'CHROME WAVE 101', bpm: 92,
    prog: [[62, 65, 69], [58, 62, 65], [55, 58, 62], [57, 61, 64]], // Dm Bb Gm A
    bass: [38, 34, 31, 33],
  },
  {
    name: 'PALM TURBO 106', bpm: 122,
    prog: [[64, 67, 71], [60, 64, 67], [62, 66, 69], [59, 62, 66]], // Em C D Bm
    bass: [40, 36, 38, 35],
  },
];

const mtof = (n) => 440 * Math.pow(2, (n - 69) / 12);

export class Radio {
  constructor(sfx) {
    this.sfx = sfx;
    this.station = -1;
    this.timer = null;
    this.step = 0;
    this.next = 0;
    this.bus = null;
  }

  get name() { return this.station >= 0 ? STATIONS[this.station].name : 'RADIO OFF'; }

  setStation(i) {
    this.station = i;
    if (i < 0) this.stop(); else this.start();
  }

  ensureBus() {
    const ctx = this.sfx.ctx;
    if (!ctx || this.bus) return !!ctx;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0.32;
    this.bus.connect(this.sfx.master);
    // echo for the arpeggio
    this.echoIn = ctx.createGain();
    this.echo = ctx.createDelay(1);
    this.echoFb = ctx.createGain();
    this.echoFb.gain.value = 0.38;
    this.echoIn.connect(this.echo);
    this.echo.connect(this.echoFb);
    this.echoFb.connect(this.echo);
    this.echo.connect(this.bus);
    this.echoIn.connect(this.bus);
    return true;
  }

  start() {
    if (this.station < 0 || !this.ensureBus()) return;
    const ctx = this.sfx.ctx;
    const st = STATIONS[this.station];
    this.echo.delayTime.value = (60 / st.bpm) * 0.75;
    this.next = ctx.currentTime + 0.08;
    this.step = 0;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    const ctx = this.sfx.ctx;
    if (!ctx || this.station < 0) return;
    const st = STATIONS[this.station];
    const dur = 60 / st.bpm / 4;
    if (this.next < ctx.currentTime - 0.5) this.next = ctx.currentTime + 0.05; // tab was asleep
    while (this.next < ctx.currentTime + 0.15) {
      this.play(this.step, this.next, dur, st);
      this.next += dur;
      this.step++;
    }
  }

  play(step, t, dur, st) {
    const bar = Math.floor(step / 16) % 4, s = step % 16;
    const ch = st.prog[bar];
    if (s === 0) this.pad(ch, t, dur * 16);
    if (s % 4 === 0) this.kick(t);
    if (s === 4 || s === 12) this.snare(t);
    if (s % 2 === 0) this.hat(t, s % 4 === 2 ? 0.05 : 0.025);
    if (s % 2 === 0) this.bass(st.bass[bar] + (s % 8 === 6 ? 12 : 0), t, dur * 1.7);
    if (step >= 64) { // arp joins after the intro
      const notes = [ch[0], ch[1], ch[2], ch[0] + 12];
      this.arp(notes[step % 4] + 12, t, dur * 0.8);
    }
  }

  env(g, t, a, peak, dur) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  kick(t) {
    const ctx = this.sfx.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    this.env(g, t, 0.005, 0.7, 0.28);
    o.connect(g); g.connect(this.bus);
    o.start(t); o.stop(t + 0.3);
  }

  noise(t, type, freq, vol, dur) {
    const ctx = this.sfx.ctx;
    const s = ctx.createBufferSource();
    s.buffer = this.sfx.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = ctx.createGain();
    this.env(g, t, 0.003, vol, dur);
    s.connect(f); f.connect(g); g.connect(this.bus);
    s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
  }

  snare(t) {
    this.noise(t, 'bandpass', 1800, 0.35, 0.22);
    const ctx = this.sfx.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(220, t);
    this.env(g, t, 0.003, 0.15, 0.08);
    o.connect(g); g.connect(this.bus); o.start(t); o.stop(t + 0.1);
  }

  hat(t, vol) { this.noise(t, 'highpass', 7500, vol, 0.04); }

  bass(n, t, dur) {
    const ctx = this.sfx.ctx;
    const o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'sawtooth'; o.frequency.value = mtof(n);
    f.type = 'lowpass';
    f.frequency.setValueAtTime(900, t);
    f.frequency.exponentialRampToValueAtTime(200, t + dur);
    this.env(g, t, 0.005, 0.22, dur);
    o.connect(f); f.connect(g); g.connect(this.bus);
    o.start(t); o.stop(t + dur + 0.02);
  }

  arp(n, t, dur) {
    const ctx = this.sfx.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'square'; o.frequency.value = mtof(n);
    this.env(g, t, 0.005, 0.045, dur);
    o.connect(g); g.connect(this.echoIn);
    o.start(t); o.stop(t + dur + 0.02);
  }

  pad(ch, t, dur) {
    const ctx = this.sfx.ctx;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1100;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.5);
    g.gain.setValueAtTime(0.05, t + dur - 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    f.connect(g); g.connect(this.bus);
    for (const n of ch) {
      for (const det of [-8, 8]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth'; o.frequency.value = mtof(n); o.detune.value = det;
        o.connect(f); o.start(t); o.stop(t + dur + 0.05);
      }
    }
  }
}
