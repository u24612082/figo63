// Plays the C63. Every loop runs all the time; revs and throttle set which are heard.

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Gain for each loop at this rpm: equal-power fade between the two nearest. */
export function loopGains(rpms, rpm) {
  const g = rpms.map(() => 0);
  if (rpm <= rpms[0]) { g[0] = 1; return g; }
  const last = rpms.length - 1;
  if (rpm >= rpms[last]) { g[last] = 1; return g; }
  const i = rpms.findIndex((r, k) => rpm >= r && rpm < rpms[k + 1]);
  const x = Math.log(rpm / rpms[i]) / Math.log(rpms[i + 1] / rpms[i]);
  g[i] = Math.cos(x * Math.PI / 2); g[i + 1] = Math.sin(x * Math.PI / 2);
  return g;
}

export class EngineAudio {
  constructor(ctx, pack) {
    this.ctx = ctx;
    this.hd = pack.version >= 2;
    this.settings = { volume: 0.8, bass: 4, burble: 0.35 };

    this.out = ctx.createGain(); this.out.gain.value = 0;
    this.limiter = ctx.createDynamicsCompressor();
    Object.assign(this.limiter.threshold, { value: -8 }); this.limiter.knee.value = 6;
    this.limiter.ratio.value = 14; this.limiter.attack.value = 0.003; this.limiter.release.value = 0.15;
    this.level = ctx.createGain(); this.level.gain.value = 0;
    this.bass = ctx.createBiquadFilter(); this.bass.type = 'lowshelf'; this.bass.frequency.value = 130;
    this.air = ctx.createBiquadFilter(); this.air.type = 'lowpass'; this.air.frequency.value = 6000; this.air.Q.value = 0.5;
    // A little saturation adds warmth and keeps the engine present on small speakers.
    this.warm = ctx.createWaveShaper();
    if (this.hd) {
      const drive = 1.6;
      this.warm.curve = Float32Array.from({ length: 2049 }, (_, i) => Math.tanh((i / 1024 - 1) * drive) / drive);
      this.warm.oversample = '2x';
    }
    this.level.connect(this.air).connect(this.warm).connect(this.bass).connect(this.limiter).connect(this.out).connect(ctx.destination);
    this.fx = ctx.createGain(); this.fx.connect(this.bass);

    const buffer = (s) => {
      const b = ctx.createBuffer(s.side ? 2 : 1, s.data.length, pack.sampleRate);
      if (s.side) {
        b.copyToChannel(s.data.map((x, i) => x + 0.7 * s.side[i]), 0);
        b.copyToChannel(s.data.map((x, i) => x - 0.7 * s.side[i]), 1);
      } else b.copyToChannel(s.data, 0);
      return b;
    };
    const voice = (s) => {
      const src = ctx.createBufferSource(), gain = ctx.createGain();
      src.buffer = buffer(s); src.loop = true; gain.gain.value = 0;
      src.connect(gain).connect(this.level); src.start();
      return { src, gain, rpm: s.rpm };
    };
    const of = (kind) => pack.sounds.filter((s) => s.kind === kind).sort((a, b) => a.rpm - b.rpm);
    const idle = of('idle').map(voice);
    this.on = [...idle, ...of('on').map(voice)];
    this.off = [...idle, ...of('off').map(voice)];
    this.voices = [...new Set([...this.on, ...this.off])];
    const start = pack.sounds.find((s) => s.kind === 'start');
    this.startBuffer = start && buffer(start);
    const off = pack.sounds.find((s) => s.kind === 'stop');
    this.stopBuffer = off && buffer(off);
    this.pops = pack.sounds.filter((s) => s.kind === 'burble').map(buffer);
    this.setSettings({});
    this.lastThrottle = 0; this.nextPop = 0; this.restUntil = 0; this.popsLeft = 0;
  }

  setSettings(s) {
    Object.assign(this.settings, s);
    this.bass.gain.value = this.settings.bass;
    if (this.running) this.out.gain.setTargetAtTime(this.settings.volume, this.ctx.currentTime, 0.05);
  }

  /** Fire up: real start-up recording, then fade into the idle loop. */
  start(t = this.ctx.currentTime) {
    this.running = true; this.readyAt = t;
    this.fx.gain.cancelScheduledValues(t); this.fx.gain.setValueAtTime(1, t);
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(this.settings.volume, t, 0.02);
    if (!this.startBuffer) return;
    const src = this.ctx.createBufferSource(); src.buffer = this.startBuffer;
    const g = this.ctx.createGain(); g.gain.value = 0.55;
    src.connect(g).connect(this.fx); src.start(t);
    this.readyAt = t + this.startBuffer.duration - 0.9;
  }

  /** Key off: the loops die away under the real shut-down recording, where the pack has one. */
  shutOff(t = this.ctx.currentTime) {
    this.running = false; this.popsLeft = 0;
    this.level.gain.cancelScheduledValues(t);
    this.level.gain.setTargetAtTime(0, t, 0.12);
    if (!this.stopBuffer) { this.out.gain.setTargetAtTime(0, t, 0.3); return; }
    const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
    src.buffer = this.stopBuffer; g.gain.value = 0.55;
    src.connect(g).connect(this.fx); src.start(t);
  }

  stop(t = this.ctx.currentTime) { this.running = false; this.out.gain.setTargetAtTime(0, t, 0.15); }

  /** rpm is C63 rpm, throttle 0 to 1. Call often. */
  update(rpm, throttle, t = this.ctx.currentTime) {
    const load = clamp(throttle * 1.6, 0, 1);
    const onG = loopGains(this.on.map((v) => v.rpm), rpm);
    const offG = loopGains(this.off.map((v) => v.rpm), rpm);
    const gOn = Math.sin(load * Math.PI / 2), gOff = Math.cos(load * Math.PI / 2);
    const sum = new Map(this.voices.map((v) => [v, 0]));
    this.on.forEach((v, i) => sum.set(v, sum.get(v) + (onG[i] * gOn) ** 2));
    this.off.forEach((v, i) => sum.set(v, sum.get(v) + (offG[i] * gOff) ** 2));
    for (const [v, p] of sum) {
      v.gain.gain.setTargetAtTime(Math.sqrt(p), t, 0.025);
      v.src.playbackRate.setTargetAtTime(rpm / v.rpm, t, 0.02);
    }
    const x = clamp((rpm - 800) / 6000, 0, 1);
    const db = -9 + 9 * x + 7 * throttle * (0.5 + 0.5 * x);
    const ready = t >= (this.readyAt ?? 0) ? 1 : 0;
    this.level.gain.setTargetAtTime(ready * 1.5 * 10 ** (db / 20), t, ready && t < this.readyAt + 1 ? 0.3 : 0.04);
    // Version 2 loops already have the right brightness, so barely filter them.
    const open = this.hd ? 9000 + 9000 * Math.max(throttle, x) : 2200 + 5000 * throttle + 7000 * x;
    this.air.frequency.setTargetAtTime(open, t, 0.05);

    // Burble: a few quiet pops after lifting off a hard pull, and only while the throttle stays shut.
    const lifted = this.lastThrottle > 0.45 && throttle < 0.25;
    if (lifted && rpm > 3800 && t > this.restUntil) {
      this.popsLeft = 1 + Math.floor(Math.random() * (1 + 2 * x));
      this.nextPop = t + 0.1; this.strength = 0.6 + 0.4 * x; this.restUntil = t + 2.5;
    }
    if (throttle > 0.3) this.popsLeft = 0;
    if (this.popsLeft > 0 && t >= this.nextPop) {
      this.pop(t, this.strength); this.popsLeft--;
      this.strength *= 0.7; this.nextPop = t + 0.18 + 0.35 * Math.random();
    }
    // The throttle is an estimate and takes a few tenths to fall, so remember the pull for a moment.
    this.lastThrottle = Math.max(throttle, this.lastThrottle * 0.985);
  }

  /** One recorded pop from the C63 itself. Packs without them stay silent here. */
  pop(t, strength) {
    const a = this.settings.burble * strength;
    if (a < 0.02 || !this.pops.length) return;
    const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
    src.buffer = this.pops[Math.floor(Math.random() * this.pops.length)];
    src.playbackRate.value = 0.94 + 0.12 * Math.random();
    g.gain.value = a * 1.4;
    src.connect(g).connect(this.fx); src.start(t);
  }
}
