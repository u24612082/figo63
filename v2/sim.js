// A pretend Figo and driver. Feeds the demo drive and the tests.
import { maxTorque, dragAccel } from './drivetrain.js';

const RAD = Math.PI / 30;
const G = 9.81;

export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimCar {
  constructor(o = {}) {
    Object.assign(this, {
      k: [7.1, 13.2, 19.9, 26.8, 33.4], mass: 1200, torque: 1, shiftTime: 0.55,
      gear: 1, v: 0, a: 0, rpm: 800, t: 0, clutch: 0, throttle: 0, brake: 0, slope: 0, pending: null,
    }, o);
  }

  shift(g) { if (g !== this.gear && !this.pending) { this.pending = g; this.clutch = this.shiftTime; } }

  step(dt) {
    this.t += dt;
    const tied = this.v * 3.6 / this.k[this.gear - 1] * 1000;
    let drive = 0;
    if (this.clutch > 0) {
      this.clutch -= dt;
      if (this.clutch < this.shiftTime / 2 && this.pending) { this.gear = this.pending; this.pending = null; }
      this.rpm += (Math.max(800, tied) - this.rpm) * Math.min(1, dt * 6);
    } else {
      const rpm = Math.max(tied, this.throttle > 0.02 ? 1300 : 800);
      const nm = this.throttle > 0.01 ? maxTorque(rpm) * this.torque * this.throttle
        : tied > 1000 ? -(12 + tied / 220) : 0;
      drive = nm * 0.9 * (3.6 / this.k[this.gear - 1] * 1000 * RAD) / this.mass;
      this.rpm += (rpm - this.rpm) * Math.min(1, dt * 15);
    }
    let a = drive - dragAccel(this.v, this.mass) - G * Math.sin(this.slope) - this.brake * 7;
    if (this.v <= 0.05 && a < 0) a = 0;
    this.a += (a - this.a) * Math.min(1, dt * 14);
    this.v = Math.max(0, this.v + this.a * dt);
    return this;
  }
}

/** Follows a list of [seconds, target km/h, throttle limit] legs, shifting at shiftRpm. */
export class SimDriver {
  constructor(car, legs, { shiftRpm = 3000 } = {}) { this.car = car; this.legs = legs; this.shiftRpm = shiftRpm; this.lastShift = 0; }

  step(dt) {
    const c = this.car;
    let t = c.t, leg = this.legs[this.legs.length - 1];
    for (const l of this.legs) { if (t < l[0]) { leg = l; break; } t -= l[0]; }
    const [, kmh, limit = 0.6] = leg;
    const err = kmh / 3.6 - c.v;
    c.brake = err < -1.2 ? Math.min(0.45, -err * 0.09) : 0;
    if (kmh === 0 && c.v < 3) c.brake = 0.2;
    const want = err > 0.25 ? Math.min(limit, err * 0.35 + 0.18) : err > -0.4 ? Math.max(0, 0.16 + err * 0.4 + Math.sin(c.slope) * 1.6) : 0;
    c.throttle += (want - c.throttle) * Math.min(1, dt * 5);
    const rpm = c.v * 3.6 / c.k[c.gear - 1] * 1000;
    const cruise = Math.abs(err) < 1.5;
    if (c.clutch > 0) this.lastShift = c.t;
    if (c.clutch <= 0) {
      if (rpm > (cruise ? Math.min(2700, this.shiftRpm) : this.shiftRpm) && c.gear < 5 && !c.brake) c.shift(c.gear + 1);
      else if (c.gear > 1 && !c.brake && c.throttle > 0.02 && rpm < 1450 && c.t - this.lastShift > 2) {
        let g = c.gear; while (g > 1 && c.v * 3.6 / c.k[g - 1] * 1000 < 1750) g--;
        c.shift(g);
      } else if (c.v < 0.5 && c.gear > 1) { c.gear = 1; }
      if (c.brake && rpm < 1000 && c.v > 0.5) c.clutch = 0.1;
    }
    c.step(dt);
  }
}

/** What an iPhone would report for the simulated car. */
export class SimSensors {
  constructor({ seed = 1, noise = 0.25, bias = 0.08, gpsDelay = 0.6, gpsNoise = 0.15 } = {}) {
    this.r = rng(seed); Object.assign(this, { noise, bias, gpsDelay, gpsNoise });
    this.trail = []; this.nextGps = 0;
  }

  gauss() { return Math.sqrt(-2 * Math.log(1 - this.r())) * Math.cos(2 * Math.PI * this.r()); }

  /** Returns { accel, gps } where gps is null except about once a second. */
  read(car) {
    this.trail.push([car.t, car.v]);
    if (this.trail.length > 200) this.trail.shift();
    let gps = null;
    if (car.t >= this.nextGps) {
      this.nextGps = car.t + 1;
      let v = this.trail[0][1];
      for (const [t, x] of this.trail) { if (t > car.t - this.gpsDelay) break; v = x; }
      gps = Math.max(0, v + this.gauss() * this.gpsNoise);
    }
    return { accel: car.a + this.bias + this.gauss() * this.noise, gps };
  }
}

export const DEMO_LEGS = [
  [3, 0], [16, 62, 0.75], [6, 60], [6, 0], [3, 0], [22, 100, 1], [7, 98], [8, 45], [9, 80, 0.8], [10, 0], [4, 0],
];
