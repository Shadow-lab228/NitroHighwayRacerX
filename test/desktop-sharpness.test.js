// Desktop sharpness (PH.4 follow-up): laptops looked blurry because the
// desktop presets drew at ~1x and stretched the picture to the screen
// (a Retina MacBook is 2x), and the post-processing chain had no MSAA.
import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const { GRAPHICS_PRESETS, pixelRatioFor } = await import('../src/config/graphics.js');

const DESKTOP = ['MEDIUM', 'HIGH', 'ULTRA', 'EXTREME'];

test('desktop presets render at the screen resolution (Retina 2x, Windows 125-150 %), not stretched from ~1x', () => {
  for (const id of ['HIGH', 'ULTRA', 'EXTREME']) {
    const p = GRAPHICS_PRESETS[id];
    assert.equal(pixelRatioFor(p, 2), 2, `${id} on a Retina MacBook`);
    assert.equal(pixelRatioFor(p, 1.5), 1.5, `${id} at 150 %`);
    assert.equal(pixelRatioFor(p, 1.25), 1.25, `${id} at 125 %`);
    assert.equal(pixelRatioFor(p, 1), 1, `${id} at 100 %`);
    assert.equal(pixelRatioFor(p, 3), 2, `${id} is capped at 2x`);
  }
  assert.equal(pixelRatioFor(GRAPHICS_PRESETS.MEDIUM, 2), 1.5);
});

test('desktop presets anti-alias the post-processing chain with MSAA (no SMAA blur on textures)', () => {
  for (const id of DESKTOP) {
    const p = GRAPHICS_PRESETS[id];
    assert.ok(p.useComposer, id);
    assert.equal(p.msaaSamples, 4, id);
    assert.equal(p.useSMAA, false, id);
  }
});

test('phones keep the LOW preset exactly as before (1x, no post-processing)', () => {
  const low = GRAPHICS_PRESETS.LOW;
  assert.equal(low.maxPixelRatio, 1.0);
  assert.equal(low.useComposer, false);
  assert.equal(pixelRatioFor(low, 3), 1.0);
  assert.equal(pixelRatioFor(low, 2, 0.5), low.minAdaptiveRatio);
});

test('the governor can still shed resolution under load, never below the preset floor', () => {
  const p = GRAPHICS_PRESETS.ULTRA;
  assert.ok(Math.abs(pixelRatioFor(p, 2, 0.82) - 1.64) < 1e-9);
  assert.equal(pixelRatioFor(p, 1, 0.5), p.minAdaptiveRatio);
  assert.equal(pixelRatioFor(p, Number.NaN), 1);
});
