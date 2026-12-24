// iPhone GPS and motion. Learns which way the car points, so the phone can be mounted at any angle.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.sqrt(dot(a, a));
const scale = (a, k) => a.map((x) => x * k);
const sub = (a, b) => a.map((x, i) => x - b[i]);

/**
 * Finds the forward direction by matching pushes on the phone with GPS speed changes.
 * That also settles the sign, which differs between browsers.
 */
export class ForwardFinder {
  /** memory: what `remember()` returned on an earlier drive, if anything. */
  constructor(memory = null) { this.memory = memory; this.reset(); }

  remember() { return this.forward && { forward: this.forward, level: this.level }; }

  /** Same mounting angle as last time: use the known direction, but keep checking it. */
  recall(u) {
    const m = this.memory; this.memory = null;
    if (!m || dot(u, m.level) / len(m.level) < Math.cos(0.17)) return;
    this.forward = m.forward; this.level = m.level; this.age = 30;
    this.sum = scale(m.forward, 12); this.weight = 12;
  }

  reset() {
    this.sum = [0, 0, 0]; this.weight = 0; this.push = [0, 0, 0]; this.up = null;
    this.trail = []; this.lastGps = null; this.forward = null; this.level = null; this.age = 0;
  }

  /** accel without gravity and raw accel with gravity, as [x, y, z]. */
  motion(t, dt, accel, raw) {
    const g = sub(raw, accel);
    if (len(g) > 5) {
      const u = scale(g, 1 / len(g));
      if (!this.up) { this.up = u; this.recall(u); }
      // The mount was moved: start again.
      if (dot(u, this.up) / len(this.up) < Math.cos(0.45)) { this.moved = (this.moved || 0) + dt; } else this.moved = 0;
      if (this.moved > 1) { this.reset(); this.up = u; }
      const k = Math.min(1, dt / 3);
      this.up = this.up.map((x, i) => x + (u[i] - x) * k);
      // Long-run average: what "up" is on flat road.
      this.age += dt;
      const slow = Math.min(1, dt / Math.min(90, this.age));
      this.level = this.level ? this.level.map((x, i) => x + (u[i] - x) * slow) : u;
    }
    this.push = this.push.map((x, i) => x + accel[i] * dt);
    this.trail.push([t, ...this.push]);
    if (this.trail.length > 400) this.trail.shift();
    if (!this.forward || !this.up) return { accel: null, grade: 0 };
    // On a hill gravity leans along the car; forward is square to the long-run average.
    const lean = dot(this.up, this.forward) / len(this.up);
    const grade = Math.max(-1.5, Math.min(1.5, 9.81 * 0.8 * lean));
    return { accel: dot(accel, this.forward), grade };
  }

  at(t) {
    let best = this.trail[0];
    for (const p of this.trail) { if (p[0] > t) break; best = p; }
    return best && best.slice(1);
  }

  gps(t, speed, delay = 0.6) {
    const now = this.at(t - delay), last = this.lastGps;
    this.lastGps = now && { t, speed, push: now };
    if (!last || !now || t - last.t > 3 || !this.up) return;
    const dv = speed - last.speed;
    if (Math.abs(dv) < 0.4) return;
    this.sum = this.sum.map((x, i) => x * 0.995 + (now[i] - last.push[i]) * dv);
    this.weight = this.weight * 0.995 + dv * dv;
    const u = scale(this.level, 1 / len(this.level));
    const flat = sub(this.sum, scale(u, dot(this.sum, u)));
    // How well pushes explain speed changes: about 1 when the direction is right.
    this.fit = len(flat) / this.weight;
    this.forward = this.weight > 9 && this.fit > 0.45 ? scale(flat, 1 / len(flat)) : null;
  }
}

export class PhoneSensors {
  constructor({ onMotion, onGps, onProblem, onShake, memory }) { Object.assign(this, { onMotion, onGps, onProblem, onShake }); this.finder = new ForwardFinder(memory); }

  /** Must be called directly from a tap: iOS only shows the motion prompt then. */
  async start() {
    const ask = window.DeviceMotionEvent?.requestPermission?.();
    this.watch = navigator.geolocation?.watchPosition((p) => this.position(p),
      (e) => this.onProblem(e.code === 1 ? 'location' : 'gps'),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    if (!navigator.geolocation) this.onProblem('gps');
    let motion = !!window.DeviceMotionEvent;
    if (ask) { try { motion = (await ask) === 'granted'; } catch { motion = false; } }
    if (!motion) { this.onProblem('motion'); return; }
    this.handler = (e) => this.motion(e);
    window.addEventListener('devicemotion', this.handler);
  }

  stop() {
    if (this.watch !== undefined) navigator.geolocation.clearWatch(this.watch);
    if (this.handler) window.removeEventListener('devicemotion', this.handler);
    this.watch = this.handler = undefined;
  }

  motion(e) {
    const a = e.acceleration, r = e.accelerationIncludingGravity;
    if (!a || a.x === null || !r || r.x === null) return;
    const t = performance.now() / 1000;
    const dt = Math.min(0.1, t - (this.lastMotion ?? t)); this.lastMotion = t;
    this.onShake?.(dt, [a.x, a.y, a.z]);
    const out = this.finder.motion(t, dt, [a.x, a.y, a.z], [r.x, r.y, r.z]);
    this.onMotion(t, out.accel, out.grade);
  }

  position(p) {
    const t = performance.now() / 1000, c = p.coords;
    if (c.accuracy > 60) return;
    let v = c.speed;
    if (v === null || v < 0) {
      // No Doppler speed: use distance between fixes.
      if (this.lastFix && p.timestamp > this.lastFix.at) {
        const R = 6371000, k = Math.PI / 180, dy = (c.latitude - this.lastFix.lat) * k;
        const dx = (c.longitude - this.lastFix.lon) * k * Math.cos(c.latitude * k);
        const d = R * Math.hypot(dx, dy);
        v = d < Math.min(c.accuracy, 8) * 0.5 ? 0 : d / ((p.timestamp - this.lastFix.at) / 1000);
      } else v = null;
    }
    this.lastFix = { lat: c.latitude, lon: c.longitude, at: p.timestamp };
    if (v === null || v > 70) return;
    this.finder.gps(t, v);
    this.onGps(t, v);
  }
}
