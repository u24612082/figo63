import test from 'node:test';
import assert from 'node:assert/strict';
import { Drivetrain, SpeedFilter, DEFAULT_CAR, toC63, gearingFrom } from '../app/drivetrain.js';
import { SimCar, SimDriver, SimSensors } from '../app/sim.js';

const DT = 1 / 60;

function run(legs, { car = {}, driver = {}, sensors = {}, slope = () => 0, gpsOk = () => true, k } = {}) {
  const c = new SimCar(car), d = new SimDriver(c, legs, driver), s = new SimSensors(sensors);
  const f = new SpeedFilter(), dt = new Drivetrain(k ? { kmhPer1000: k } : {});
  const total = legs.reduce((a, l) => a + l[0], 0);
  const r = { t: 0, right: 0, near: 0, moving: 0, vErr: 0, jump: 0, settle: [], log: [] };
  let wrongFor = 0;
  while (c.t < total) {
    c.slope = slope(c.t);
    d.step(DT);
    const { accel, gps } = s.read(c);
    f.motion(c.t, accel);
    if (gps !== null && gpsOk(c.t)) f.gps(c.t, gps);
    const before = dt.rpm;
    dt.step(DT, f.v, f.a, 9.81 * Math.sin(c.slope));
    const dr = Math.abs(dt.rpm - before);
    if (dt.mode === 'drive' && dt.sinceShift > 0.5) r.jump = Math.max(r.jump, dr);
    r.vErr = Math.max(r.vErr, Math.abs(f.v - c.v) * 3.6);
    if (c.v > 2 && c.clutch <= 0) {
      r.moving++;
      const ok = dt.gear === c.gear;
      if (ok) { r.right++; if (wrongFor) r.settle.push(wrongFor); wrongFor = 0; } else wrongFor += DT;
      if (Math.abs(dt.gear - c.gear) <= 1) r.near++;
    }
    r.log.push([c.t, c.v * 3.6, c.gear, dt.gear, c.rpm, dt.rpm, dt.mode]);
  }
  r.acc = r.right / r.moving; r.nearAcc = r.near / r.moving; r.c = c; r.dt = dt; r.f = f;
  return r;
}

const seeds = [1, 2, 3, 4, 5];
const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const report = (t, name, rs) => t.diagnostic(`${name}: right gear ${rs.map((r) => (r.acc * 100).toFixed(0) + '%').join(' ')}, worst speed error ${Math.max(...rs.map((r) => r.vErr)).toFixed(1)} km/h`);
const over = (legs, o) => seeds.map((seed) => run(legs, { ...o, sensors: { ...o?.sensors, seed } }));

test('pull through all five gears', (t) => {
  const rs = over([[2, 0], [40, 110, 0.9]], { driver: { shiftRpm: 3800 } });
  report(t, 'pull', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.85);
  for (const r of rs) { assert.equal(r.dt.gear, 5); assert.ok(r.nearAcc > 0.97); }
});

test('gentle driving with early shifts', (t) => {
  const rs = over([[2, 0], [25, 60, 0.45], [8, 60]], { driver: { shiftRpm: 2500 } });
  report(t, 'gentle', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.7);
});

test('hard driving to the redline', (t) => {
  const rs = over([[2, 0], [22, 110, 1]], { driver: { shiftRpm: 5600 } });
  report(t, 'hard', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.8);
});

test('stop-start traffic returns to idle at every stop', (t) => {
  const legs = [];
  for (let i = 0; i < 4; i++) legs.push([8, 30, 0.5], [7, 0]);
  const rs = over(legs);
  report(t, 'traffic', rs);
  for (const r of rs) for (const at of [14.8, 29.8, 44.8]) {
    const [, v, , , , rpm] = r.log.find((l) => l[0] >= at);
    assert.ok(v < 1 && rpm < 1000, `t=${at} v=${v} rpm=${rpm}`);
  }
  assert.ok(avg(rs.map((r) => r.acc)) > 0.7);
});

test('slow down then pull again picks a lower gear', (t) => {
  const rs = over([[2, 0], [22, 80, 0.8], [6, 80], [8, 30], [8, 70, 0.9]]);
  report(t, 'downshift', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.7);
});

test('uphill', (t) => {
  const rs = over([[2, 0], [30, 70, 0.95], [8, 70]], { slope: (s) => (s > 8 ? 0.06 : 0) });
  report(t, 'hill', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.7);
});

test('car heavier, weaker and geared differently from the defaults', (t) => {
  const rs = over([[2, 0], [30, 90, 0.8], [6, 90]], {
    car: { mass: 1380, torque: 0.88, k: [7.6, 14.2, 21.1, 28.6, 35.5], shiftTime: 0.8 },
  });
  report(t, 'mismatch', rs);
  assert.ok(avg(rs.map((r) => r.nearAcc)) > 0.95);
});

test('fifteen seconds without GPS stays usable', (t) => {
  const rs = over([[2, 0], [20, 70, 0.7], [25, 70]], { gpsOk: (s) => s < 20 || s > 35 });
  report(t, 'tunnel', rs);
  for (const r of rs) assert.ok(r.vErr < 15);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.75);
});

test('revs glide, never jump, away from shifts', () => {
  for (const r of over([[2, 0], [25, 90, 0.8], [6, 90], [8, 0]])) assert.ok(r.jump < 160, `jump ${r.jump}`);
});

test('revs match the real engine while in the right gear', () => {
  const r = run([[2, 0], [30, 90, 0.8], [8, 90]]);
  const errs = r.log.filter((l) => l[1] > 20 && l[2] === l[3] && l[6] === 'drive').map((l) => Math.abs(l[5] / l[4] - 1)).sort((a, b) => a - b);
  assert.ok(errs[Math.floor(errs.length * 0.9)] < 0.12, `p90 ${errs[Math.floor(errs.length * 0.9)]}`);
});

test('noise while parked does not rev the engine', () => {
  for (const r of over([[60, 0]], { sensors: { noise: 0.35, bias: 0.15 } })) {
    const top = Math.max(...r.log.filter((l) => l[0] > 5).map((l) => l[5]));
    assert.ok(top < 1000, `parked revs reached ${top}`);
  }
});

test('rev mapping and calibration', () => {
  assert.equal(toC63(DEFAULT_CAR.idle), 850);
  assert.equal(toC63(DEFAULT_CAR.redline), 7000);
  const half = gearingFrom([null, { kmh: 28, rpm: 2000 }, null, null, null]);
  assert.ok(Math.abs(half[1] - 14) < 1e-9 && half[2] > DEFAULT_CAR.kmhPer1000[2]);
  assert.equal(gearingFrom([null, { kmh: 60, rpm: 3000 }, { kmh: 60, rpm: 3000 }, null, null]), null);
});

test('rough road, poor GPS and sensor drift', (t) => {
  const rs = over([[2, 0], [25, 80, 0.7], [8, 80], [8, 0], [2, 0], [15, 60, 0.6]], { sensors: { noise: 0.9, bias: 0.3, gpsNoise: 0.5, gpsDelay: 1.1 } });
  report(t, 'rough', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.7);
});

for (const shiftTime of [0.35, 1.1]) {
  test(`driver who shifts in ${shiftTime} s`, (t) => {
    const rs = over([[2, 0], [35, 90, 0.8], [6, 90]], { car: { shiftTime } });
    report(t, `${shiftTime}s shifts`, rs);
    assert.ok(avg(rs.map((r) => r.acc)) > 0.8);
  });
}

test('lifting off for a corner is not mistaken for a shift for long', (t) => {
  const rs = over([[2, 0], [16, 60, 0.7], [3, 60], [2, 50], [6, 60, 0.6], [2, 48], [8, 60, 0.6]]);
  report(t, 'corners', rs);
  assert.ok(avg(rs.map((r) => r.acc)) > 0.75);
});

test('random drives across many seeds', (t) => {
  const accs = [], near = [];
  let shifts = 0, heard = 0;
  for (let seed = 10; seed < 50; seed++) {
    const c = new SimSensors({ seed }), legs = [[2, 0]];
    for (let i = 0; i < 8; i++) legs.push([6 + 8 * c.r(), c.r() < 0.2 ? 0 : 25 + 75 * c.r(), 0.4 + 0.6 * c.r()]);
    const r = run(legs, { sensors: { seed, noise: 0.5, bias: 0.15 }, driver: { shiftRpm: 2400 + 2200 * c.r() }, car: { shiftTime: 0.4 + 0.5 * c.r(), mass: 1080 + 320 * c.r() } });
    accs.push(r.acc); near.push(r.nearAcc);
    for (let i = 60; i < r.log.length - 90; i++) {
      const [, , g, , rpm, est] = r.log[i];
      if (r.log[i - 1][2] === g - 1 && r.log[i - 30][4] > 1800 && r.log[i + 60][4] < rpm) {
        shifts++;
        if (Math.min(...r.log.slice(i, i + 75).map((l) => l[5])) < r.log[i - 20][5] * 0.88) heard++;
      }
    }
  }
  accs.sort((a, b) => a - b);
  const pc = (x) => (x * 100).toFixed(0) + '%';
  t.diagnostic(`40 random drives: right gear ${pc(avg(accs))} (worst drive ${pc(accs[0])}), within one gear ${pc(avg(near))}, upshifts heard ${heard}/${shifts}`);
  assert.ok(avg(accs) > 0.7);
  assert.ok(avg(near) > 0.93);
  assert.ok(heard / shifts > 0.9);
});
