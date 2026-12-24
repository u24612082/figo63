import test from 'node:test';
import assert from 'node:assert/strict';
import { IgnitionDetector } from '../app/ignition.js';

/** Feed `seconds` of shaking of size amp at 60 Hz; returns the events seen. */
function shake(d, seconds, amp, stationary = true) {
  const seen = [];
  for (let i = 0; i < seconds * 60; i++) {
    const s = (i % 2 ? amp : -amp) / 2;
    const e = d.motion(1 / 60, [s, 0, 0], stationary);
    if (e) seen.push(e);
  }
  return seen;
}

test('a quiet car never starts, and a short bump or door slam is ignored', () => {
  const d = new IgnitionDetector();
  assert.deepEqual(shake(d, 10, 0.03), []);
  assert.deepEqual(shake(d, 0.15, 3), []);
  assert.deepEqual(shake(d, 5, 0.03), []);
});

test('cranking starts it once, and switching off stops it once', () => {
  const d = new IgnitionDetector();
  shake(d, 3, 0.03);
  assert.deepEqual(shake(d, 1.2, 2), ['start']);
  assert.deepEqual(shake(d, 8, 0.3), []);
  assert.deepEqual(shake(d, 4, 0.03), ['stop']);
  assert.deepEqual(shake(d, 1.2, 2), ['start']);
});

test('smooth driving or waiting is not mistaken for switching off', () => {
  const d = new IgnitionDetector();
  shake(d, 3, 0.03); shake(d, 1.2, 2); shake(d, 8, 0.3);
  assert.deepEqual(shake(d, 10, 0.03, false), []);
});

test('a mount that hides the idle never triggers a stop', () => {
  const d = new IgnitionDetector();
  shake(d, 3, 0.03); shake(d, 1.2, 2);
  assert.deepEqual(shake(d, 20, 0.035), []);
});
