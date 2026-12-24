import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { EngineAudio, loopGains } from '../app/engine-audio.js';
import { parsePack } from '../app/pack-store.js';

const PACK = new URL('../build/c63.pack', import.meta.url);
const PACK2 = new URL('../build/c63-v2.pack', import.meta.url);

test('crossfade keeps constant power and never drops out', () => {
  const rpms = [1175, 1500, 2100, 3100, 6100];
  for (let r = 600; r < 7500; r += 7) {
    const p = loopGains(rpms, r).reduce((a, g) => a + g * g, 0);
    assert.ok(Math.abs(p - 1) < 1e-9, `power ${p} at ${r}`);
  }
});

test('bad packs are refused', () => {
  assert.throws(() => parsePack(new TextEncoder().encode('not a pack at all').buffer), /not a Figo63/);
  assert.throws(() => parsePack(new ArrayBuffer(2)), /not a Figo63/);
});

test('real pack parses, and a truncated copy is refused', { skip: !existsSync(PACK) }, () => {
  const b = readFileSync(PACK), whole = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  const { sounds } = parsePack(whole);
  assert.equal(sounds.filter((s) => s.kind === 'on').length, 10);
  assert.equal(sounds.filter((s) => s.kind === 'off').length, 10);
  assert.ok(sounds.some((s) => s.kind === 'idle') && sounds.some((s) => s.kind === 'start'));
  assert.throws(() => parsePack(whole.slice(0, whole.byteLength - 1000)), /incomplete/);
});

/** Build a small pack in memory. */
function makePack(head, sounds) {
  let offset = 0;
  const entries = sounds.map(([kind, rpm, data]) => { const e = { kind, rpm, offset, samples: data.length }; offset += data.length; return e; });
  let json = JSON.stringify({ name: 't', sampleRate: 48000, ...head, entries });
  json += ' '.repeat(json.length % 2);
  const buf = new ArrayBuffer(8 + json.length + offset * 2), bytes = new Uint8Array(buf);
  bytes.set(new TextEncoder().encode('C63P')); new DataView(buf).setUint32(4, json.length, true);
  bytes.set(new TextEncoder().encode(json), 8);
  new Int16Array(buf, 8 + json.length).set(sounds.flatMap((s) => s[2]));
  return buf;
}

test('version 2 packs give each loop its own stereo side, and version 1 packs stay mono', () => {
  const v2 = parsePack(makePack({ version: 2, idle: 900 }, [
    ['on', 2000, [16384, 0]], ['on.side', 2000, [8192, 0]], ['on', 3000, [1, 2]], ['on.side', 3000, [3, 4]], ['burble', 0, [5]],
  ]));
  assert.equal(v2.idle, 900);
  assert.deepEqual(v2.sounds.map((s) => s.kind), ['on', 'on', 'burble']);
  assert.equal(v2.sounds[0].side[0], 0.25);
  assert.equal(v2.sounds[1].side[1], 4 / 32768);
  assert.equal(v2.sounds[2].side, null);
  const v1 = parsePack(makePack({ version: 1 }, [['on', 2000, [1, 2]]]));
  assert.equal(v1.idle, 850);
  assert.equal(v1.sounds[0].side, null);
});

test('real version 2 pack: stereo loops, pops, no clipping, clean loop joins', { skip: !existsSync(PACK2) }, () => {
  const b = readFileSync(PACK2), { version, idle, sounds } = parsePack(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  assert.equal(version, 2);
  assert.equal(idle, 900);
  assert.ok(sounds.find((s) => s.kind === 'stop').data.length > 48000);
  assert.equal(sounds.filter((s) => s.kind === 'burble').length, 8);
  const loops = sounds.filter((s) => ['on', 'off', 'idle'].includes(s.kind));
  assert.ok(loops.filter((s) => s.kind === 'on').length >= 10 && loops.filter((s) => s.kind === 'off').length >= 10);
  for (const s of loops) {
    if (s.kind !== 'idle') assert.equal(s.side.length, s.data.length, `${s.kind} ${s.rpm} side`);
    let step = 0, peak = 0;
    for (let i = 1; i < s.data.length; i++) { step = Math.max(step, Math.abs(s.data[i] - s.data[i - 1])); peak = Math.max(peak, Math.abs(s.data[i])); }
    assert.ok(peak < 0.999, `${s.kind} ${s.rpm} clips`);
    assert.ok(Math.abs(s.data[0] - s.data.at(-1)) <= step, `${s.kind} ${s.rpm} clicks where it repeats`);
  }
});

test('burble is a few pops after a hard pull, and nothing when gentle or back on the throttle', () => {
  const make = () => Object.assign(Object.create(EngineAudio.prototype), {
    hd: true, on: [], off: [], voices: [], lastThrottle: 0, nextPop: 0, restUntil: 0, popsLeft: 0, n: 0, pop() { this.n++; },
    level: { gain: { setTargetAtTime() {} } }, air: { frequency: { setTargetAtTime() {} } },
  });
  const drive = (rpm, pull, after) => {
    const a = make();
    for (let t = 0; t < 6; t += 1 / 60) a.update(rpm, t < 2 ? pull : after(t), t);
    return a.n;
  };
  const coast = (t) => Math.max(0, 0.8 - (t - 2) * 3); // the estimate takes a few tenths to fall
  for (let i = 0; i < 50; i++) {
    const n = drive(6000, 0.8, coast);
    assert.ok(n >= 1 && n <= 3, `${n} pops`);
  }
  assert.equal(drive(6000, 0.3, () => 0), 0);
  assert.equal(drive(2500, 0.8, coast), 0);
  assert.ok(drive(6000, 0.8, (t) => (t < 2.35 ? coast(t) : 0.8)) <= 1);
});

for (const [car, idle, hasStop] of [['huracan', 800, true], ['f488', 1000, false]]) {
  const file = new URL(`../build/${car}.pack`, import.meta.url);
  test(`${car} pack: names its car, has a start and clean loops`, { skip: !existsSync(file) }, () => {
    const b = readFileSync(file), pack = parsePack(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    assert.equal(pack.car, car);
    assert.equal(pack.idle, idle);
    assert.ok(pack.sounds.some((s) => s.kind === 'start'));
    assert.equal(pack.sounds.some((s) => s.kind === 'stop'), hasStop);
    for (const s of pack.sounds.filter((x) => ['on', 'off', 'idle'].includes(x.kind))) {
      assert.ok(s.data.every((x) => Math.abs(x) < 0.999), `${s.kind} ${s.rpm} clips`);
    }
  });
}
