// Works out revs, gear and throttle from speed and acceleration alone.
// Pure logic: no browser APIs, so it can be tested in Node.

export const DEFAULT_CAR = {
  // km/h per 1,000 rpm in gears 1 to 5. A starting guess until calibrated.
  kmhPer1000: [7.1, 13.2, 19.9, 26.8, 33.4],
  mass: 1200, idle: 800, redline: 6000,
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const RAD = Math.PI / 30;

/** Wide-open torque of a small petrol four, in Nm. */
export function maxTorque(rpm) {
  const pts = [[800, 80], [1500, 100], [2500, 116], [4000, 127], [5000, 120], [6000, 103], [6600, 80]];
  if (rpm <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (rpm <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      return y0 + (y1 - y0) * (rpm - x0) / (x1 - x0);
    }
  }
  return 60;
}

/** Rolling and air resistance as a deceleration, m/s². */
export const dragAccel = (v, mass) => (v > 0.3 ? 0.13 : 0) + 0.42 * v * v / mass;

/** Joins fast motion data to slow, late GPS speed. */
export class SpeedFilter {
  constructor(gpsDelay = 0.6) {
    this.gpsDelay = gpsDelay;
    this.v = 0; this.bias = 0; this.t = 0; this.a = 0;
    this.history = []; this.lastGps = null; this.gpsAccel = 0;
  }

  /** a: forward acceleration in m/s², or null when motion data is not usable yet. */
  motion(t, a) {
    const dt = clamp(t - this.t, 0, 0.1);
    this.t = t;
    const age = this.lastGps ? t - this.lastGps.at : Infinity;
    const raw = a === null ? (age < 2 ? this.gpsAccel : 0) : a - this.bias;
    this.a += (raw - this.a) * (1 - Math.exp(-dt / 0.07));
    this.v = Math.max(0, this.v + raw * dt);
    // With no GPS the integral drifts, so let it settle slowly.
    if (age > 4) this.v *= 1 - 0.01 * dt;
    this.history.push([t, this.v]);
    while (this.history.length > 200) this.history.shift();
  }

  /** speed in m/s as reported now, at time t. */
  gps(t, speed) {
    if (this.lastGps) {
      const dt = t - this.lastGps.at;
      if (dt > 0.2 && dt < 3) this.gpsAccel = (speed - this.lastGps.v) / dt;
    }
    const first = !this.lastGps || t - this.lastGps.at > 5;
    this.lastGps = { at: t, v: speed };
    const then = t - this.gpsDelay;
    let past = this.v;
    for (const [ht, hv] of this.history) { if (ht > then) break; past = hv; }
    const err = speed - past;
    const k = first || Math.abs(err) > 4 ? 1 : 0.35;
    this.v = Math.max(0, this.v + k * err);
    for (const h of this.history) h[1] += k * err;
    if (!first) this.bias = clamp(this.bias - 0.04 * err, -0.8, 0.8);
    if (speed < 0.4 && past < 1.5) { this.v = 0; for (const h of this.history) h[1] = 0; }
  }

  get gpsAge() { return this.lastGps ? this.t - this.lastGps.at : Infinity; }
}

/**
 * Follows the gear lever by watching for the gap in pull that a clutch press makes.
 * Keeps a probability for each gear, so one misread shift is corrected by later evidence.
 */
export class Drivetrain {
  constructor(car = {}) { this.setCar(car); this.reset(); }

  setCar(car) { this.car = { ...DEFAULT_CAR, ...car }; }

  reset() {
    this.gear = 1; this.mode = 'idle'; // idle | drive | coast
    this.odds = [1, 0, 0, 0, 0];
    this.rpm = this.car.idle; this.throttle = 0;
    this.pull = 0; this.peak = 0; this.sinceStrong = 0;
    this.coast = 0; this.coastV = 0; this.preRpm = 0;
    this.sinceShift = 9; this.event = null;
  }

  rpmIn(gear, v) { return v * 3.6 / this.car.kmhPer1000[gear - 1] * 1000; }

  /** Hardest acceleration the car could manage in this gear, m/s². */
  maxPull(gear, v) {
    const rpm = Math.max(this.rpmIn(gear, v), 1100);
    const radPerM = 3.6 / this.car.kmhPer1000[gear - 1] * 1000 * RAD;
    return maxTorque(rpm) * 0.9 * radPerM / this.car.mass;
  }

  /** How natural this gear is for the speed and pull. 0 is ideal, larger is odder. */
  oddness(gear, v) {
    const rpm = Math.max(this.rpmIn(gear, v), 200);
    const over = this.pull / this.maxPull(gear, v) - 1.1;
    const want = 2200 + 1500 * clamp(this.pull / 2.5, 0, 1);
    let x = Math.min(6, (Math.log(rpm / want) / 0.45) ** 2);
    if (over > 0) x += 12 * over;
    if (rpm > this.car.redline * 1.05) x += 15;
    if (rpm < 1150 && gear > 1 && this.pull > 0.3) x += 5;
    return x;
  }

  setOdds(odds) {
    const sum = odds.reduce((a, b) => a + b, 0) || 1;
    this.odds = odds.map((x) => Math.max(x / sum, 1e-4));
  }

  pick(margin) {
    const best = this.odds.indexOf(Math.max(...this.odds)) + 1;
    if (best !== this.gear && this.odds[best - 1] > this.odds[this.gear - 1] * margin) {
      this.event = best > this.gear ? 'up' : 'down';
      this.gear = best; this.sinceShift = 0;
    }
  }

  /** Pull has come back after a gap: where is the lever now? */
  reengage(v) {
    const gap = this.sinceStrong;
    const slowed = v < this.coastV * 0.92;
    // After a small loss of speed most people keep the gear; after a big one they change down.
    const stay = 1.2 + 9 * clamp((v / Math.max(this.coastV, 0.1) - 0.55) / 0.3, 0, 1);
    // Only a drop from real pull looks like a shift; a wobble while cruising does not.
    const sure = clamp((this.coastPeak - 0.35) / 0.35, 0, 1);
    const up = 0.01 + 0.85 * sure;
    const next = [0, 0, 0, 0, 0];
    for (let g = 1; g <= 5; g++) {
      for (let to = 1; to <= 5; to++) {
        const d = to - g;
        let k;
        if (slowed) k = d === 0 ? stay : d < 0 ? 1 : 0.05;
        else if (gap < 0.22) k = d === 0 ? 0.96 : d === 1 ? 0.01 + 0.05 * sure : 0.001;
        else if (gap < 2.2) k = d === 1 ? up : d === 0 ? 0.97 - up : d === 2 ? 0.02 * sure : d === -1 ? 0.004 + 0.02 * sure : 0.0005;
        else k = d === 0 ? 0.8 : d === 1 ? 0.03 + 0.25 * sure : d === -1 ? 0.03 : 0.003;
        next[to - 1] += this.odds[g - 1] * k * Math.exp(-(slowed ? 1 : 0.1 + 0.4 * sure) * this.oddness(to, v));
      }
    }
    this.setOdds(next);
    this.mode = 'drive'; this.coast = 0; this.peak = this.pull; this.sinceStrong = 0;
    this.pick(1);
    this.sinceShift = 0;
  }

  /**
   * dt seconds, v m/s, a forward acceleration m/s², grade the part of gravity
   * pulling the car back (m/s², uphill positive), lookahead seconds.
   */
  step(dt, v, a, grade = 0, lookahead = 0) {
    this.event = null;
    this.sinceShift += dt;
    const { idle, redline, mass } = this.car;
    const ease = (tau) => 1 - Math.exp(-dt / tau);
    this.pull += (a + dragAccel(v, mass) + grade - this.pull) * ease(0.08);
    this.peak = Math.max(this.pull, this.peak * (1 - 0.35 * dt));
    this.sinceStrong = this.mode !== 'coast' && this.pull > 0.65 * this.peak && this.pull > 0.15 ? 0 : this.sinceStrong + dt;

    if (v < 0.6 && this.pull < 0.5) {
      this.mode = 'idle'; this.gear = 1; this.odds = [1, 0, 0, 0, 0]; this.peak = 0;
    } else if (this.mode === 'idle') {
      this.mode = 'drive'; this.sinceShift = 0;
      this.setOdds(v < 3 ? [1, 0, 0, 0, 0] : [1, 2, 3, 4, 5].map((g) => Math.exp(-this.oddness(g, v))));
      this.pick(1);
    } else if (this.mode === 'drive') {
      const fell = this.peak - this.pull;
      if (this.sinceShift > 0.4 && ((this.pull < Math.max(0.2, 0.2 * this.peak) && fell > 0.28) || this.pull < -0.3)) {
        this.mode = 'coast'; this.coast = 0; this.coastV = v; this.low = this.slow = this.pull; this.coastPeak = this.peak; this.preRpm = this.rpmIn(this.gear, v);
      } else {
        this.setOdds(this.odds.map((p, i) => p * Math.exp(-dt * 0.5 * Math.max(0, this.oddness(i + 1, v) - 1.2))));
        this.pick(3);
      }
    } else {
      this.coast += dt;
      this.low = Math.min(this.low, this.pull);
      this.slow += (this.pull - this.slow) * ease(0.35);
      const bites = this.pull > 0.28 && this.pull > this.low + 0.2;
      const holds = this.coast > 0.6 && v > 3 && this.slow > 0.7 * dragAccel(v, mass);
      if (bites || holds) this.reengage(v);
    }

    const ahead = Math.max(0, v + clamp(a, -4, 4) * lookahead);
    let target = idle, throttle = 0, tau = 0.25;
    const tied = this.rpmIn(this.gear, ahead);
    if (this.mode === 'drive') {
      throttle = clamp(this.pull / Math.max(this.maxPull(this.gear, v), 0.3), 0, 1);
      // Clutch slip when pulling away.
      const slip = this.gear === 1 ? 1150 + 1300 * throttle : idle;
      target = clamp(Math.max(tied, slip), idle, redline * 1.04);
      tau = this.sinceShift < 0.35 ? 0.1 : 0.07;
    } else if (this.mode === 'coast') {
      const clutch = this.pull > -0.25 && this.coast < 1.3;
      if (clutch && this.coast > 0.08) {
        // Fall towards the next gear, so the revs are already right when it bites.
        target = Math.max(idle, this.gear < 5 ? this.rpmIn(this.gear + 1, ahead) : tied);
        tau = 0.16;
      } else {
        target = tied < 1050 ? idle : Math.min(tied, redline * 1.04);
        tau = 0.12;
      }
    }

    this.rpm += (target - this.rpm) * ease(tau);
    this.throttle += (throttle - this.throttle) * ease(0.055);
    return this;
  }
}

/** Stretch the Figo's rev range over the C63's. */
export function toC63(rpm, car = DEFAULT_CAR, idle = 850, redline = 7000, top = 7200) {
  const x = (rpm - car.idle) / (car.redline - car.idle);
  return clamp(idle + x * (redline - idle), idle * 0.95, top);
}

/** Turns five "holding this rpm at this speed" readings into gearing. */
export function gearingFrom(readings, base = DEFAULT_CAR.kmhPer1000) {
  const ratios = readings.map((r, i) => (r ? r.kmh / r.rpm * 1000 / base[i] : null));
  const known = ratios.filter((r) => r !== null);
  if (!known.length) return [...base];
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  const out = base.map((k, i) => k * (ratios[i] ?? mean));
  for (let i = 1; i < 5; i++) if (out[i] < out[i - 1] * 1.1) return null;
  return out;
}
