// Feels the engine start and stop through the phone's mount. Pure logic, so it can be tested in Node.

/**
 * Vibration is the change from one motion sample to the next, which ignores slow tilting.
 * Cranking and idling keep it up; a bump or a slammed door dies away quickly.
 */
export class IgnitionDetector {
  constructor(sensitivity = 0.5) {
    // 0 (needs a hard shake) to 1 (reacts to very little).
    this.floor = 0.5 * 4 ** (0.5 - sensitivity);
    this.running = false; this.level = 0; this.quiet = null; this.idle = null;
    this.prev = null; this.held = 0; this.still = 0; this.age = 0;
  }

  /** accel without gravity as [x, y, z]. Returns 'start', 'stop' or null. */
  motion(dt, accel, stationary = true) {
    const d = this.prev ? Math.hypot(...accel.map((x, i) => x - this.prev[i])) : 0;
    this.prev = accel;
    if (dt <= 0) return null;
    this.age += dt;
    this.level += (d - this.level) * (1 - Math.exp(-dt / 0.12));
    if (!this.running) {
      if (this.age < 1) { this.quiet = this.level; return null; }
      const threshold = Math.max(this.floor, this.quiet * 3);
      if (this.level > threshold) this.held += dt;
      else {
        this.held = 0;
        this.quiet += (this.level - this.quiet) * Math.min(1, dt / 1.5);
      }
      if (this.held < 0.55) return null;
      this.running = true; this.held = 0; this.age = 0; this.still = 0; this.idle = null;
      return 'start';
    }
    // Learn how the running engine feels, then watch for that to vanish.
    if (!stationary || this.age < 2.5) { this.still = 0; return null; }
    if (this.age < 5) { this.idle = this.idle === null ? this.level : this.idle + (this.level - this.idle) * Math.min(1, dt); return null; }
    // A mount that barely passes on the idle cannot tell us anything.
    if (this.idle === null || this.idle < this.quiet * 2 + 0.04) return null;
    this.still = this.level < (this.quiet + this.idle) / 2 ? this.still + dt : 0;
    if (this.still < 2) return null;
    this.running = false; this.age = 1; this.held = 0;
    return 'stop';
  }
}
