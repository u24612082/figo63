import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loopGains } from '../app/engine-audio.js';
import { parsePack } from '../app/pack-store.js';

const PACK = new URL('../build/c63.pack', import.meta.url);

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
