import test from 'node:test';
import assert from 'node:assert/strict';
import { ForwardFinder } from '../app/sensors.js';
import { SimCar, SimDriver, rng } from '../app/sim.js';

// Random orthonormal axes: the phone stuck to the dash at any angle.
function mount(r) {
  const n = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const f = n([r() - 0.5, r() - 0.5, r() - 0.5]);
  const l = n(cross(f, n([r() - 0.5, r() - 0.5, r() - 0.5])));
  return { f, l, u: cross(f, l) };
}

for (const sign of [1, -1]) {
  test(`finds forward at any mounting angle (${sign > 0 ? 'standard' : 'iPhone'} signs)`, () => {
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed), m = mount(r), car = new SimCar();
      const d = new SimDriver(car, [[2, 0], [20, 70, 0.8], [6, 70], [10, 0], [2, 0], [20, 60, 0.7], [20, 60]]);
      const ff = new ForwardFinder(); let next = 0, learnt = null, hill = 0;
      const past = [];
      while (car.t < 78) {
        car.slope = car.t > 70 ? 0.08 : 0;
        d.step(1 / 60);
        const side = Math.sin(car.t * 0.7) * Math.min(car.v / 8, 1) * 2;
        const mix = (a, b, c) => m.f.map((_, i) => sign * (a * m.f[i] + b * m.l[i] + c * m.u[i]));
        const noise = () => (r() - 0.5) * 0.6;
        const acc = mix(car.a + noise(), side + noise(), noise());
        const grav = mix(9.81 * Math.sin(car.slope), 0, 9.81 * Math.cos(car.slope));
        const out = ff.motion(car.t, 1 / 60, acc, acc.map((x, i) => x + grav[i]));
        past.push(car.v);
        if (car.t >= next) { next += 1; ff.gps(car.t, past[Math.max(0, past.length - 37)]); }
        if (ff.forward && learnt === null) learnt = car.t;
        if (car.t > 75) hill = out.grade;
      }
      const cos = ff.forward.reduce((a, x, i) => a + x * m.f[i] * sign, 0);
      assert.ok(cos > 0.94, `seed ${seed}: off by ${(Math.acos(cos) * 57.3).toFixed(0)} degrees`);
      assert.ok(learnt < 15, `took ${learnt} s`);
      assert.ok(hill > 0.3 && hill < 1, `hill read as ${hill}`);
    }
  });
}

test('mounting is remembered at the same angle and dropped at a new one', () => {
  const memory = { forward: [1, 0, 0], level: [0, 0, 1] };
  const feed = (ff, g) => { let out; for (let t = 0; t < 1; t += 1 / 60) out = ff.motion(t, 1 / 60, [2, 0, 0], [2 + g[0], g[1], g[2]]); return out; };
  const same = feed(new ForwardFinder(memory), [0, 0.5, 9.8]);
  assert.ok(Math.abs(same.accel - 2) < 1e-9 && Math.abs(same.grade) < 0.1);
  assert.equal(feed(new ForwardFinder(memory), [0, 6, 7.8]).accel, null);
});

test('a wrong remembered direction is corrected while driving', () => {
  // Same tilt, but the phone was turned round to face the other way.
  const ff = new ForwardFinder({ forward: [-1, 0, 0], level: [0, 0, 1] });
  const car = new SimCar(), d = new SimDriver(car, [[1, 0], [20, 70, 0.8], [5, 70], [10, 0], [3, 0]]);
  let next = 0; const past = [];
  while (car.t < 38) {
    d.step(1 / 60); past.push(car.v);
    ff.motion(car.t, 1 / 60, [car.a, 0, 0], [car.a, 0, 9.81]);
    if (car.t >= next) { next += 1; ff.gps(car.t, past[Math.max(0, past.length - 37)]); }
  }
  assert.ok(ff.forward[0] > 0.95);
});
