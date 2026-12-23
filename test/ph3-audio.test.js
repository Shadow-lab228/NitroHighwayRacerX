// A.1 recorded engine audio: layer mixing maths, the Web Audio player (on a
// fake AudioContext), fallback, resource cleanup, telemetry v2, mixer and
// preferences. Assertions are about behaviour, not about specific numbers
// the code happens to produce.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { mixLayers, mixPower, checkBank, equalPower, createEngineAudioSmoother } from '../src/audio/engineBank.js';
import { ENGINE_BANKS, engineBankFor } from '../src/audio/engineBanks.js';
import { createRecordedEngine } from '../src/audio/recordedEngine.js';
import { createAudioMixer } from '../src/audio/mixer.js';
import { AUDIO_ASSETS, playableAsset } from '../src/audio/audioManifest.js';
import { readAudioPrefs, writeAudioPrefs, AUDIO_PREF_DEFAULTS, AUDIO_PREFS_KEY } from '../src/audio/audioPrefs.js';
import { createAudioFrame, fillAudioFrame, AUDIO_FIELDS, AUDIO_TELEMETRY_VERSION, AUDIO_TELEMETRY_COMPATIBLE } from '../src/physics/audioTelemetry.js';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls } from '../src/physics/highwaySim.js';
import { specForHandling, PH1H_REFERENCE_SPEC } from '../src/physics/handlingProfiles.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const BANK = ENGINE_BANKS['aventador-mutedio-provisional'];
const TEST_BANK = Object.freeze({
  id: 'test', idleRpm: 950, idleBlendRpm: 700, minRate: 0.8, maxRate: 1.25, crossfadeRpm: 1400,
  layers: [
    { id: 'idle', assetId: 'a.idle', role: 'idle', nominalRpm: 1000 },
    { id: 'on1', assetId: 'a.on1', role: 'on', nominalRpm: 2500 },
    { id: 'on2', assetId: 'a.on2', role: 'on', nominalRpm: 4500 },
    { id: 'on3', assetId: 'a.on3', role: 'on', nominalRpm: 6500 },
    { id: 'off1', assetId: 'a.off1', role: 'off', nominalRpm: 3000 },
    { id: 'off2', assetId: 'a.off2', role: 'off', nominalRpm: 6000 },
  ],
});

// ---- fake Web Audio ------------------------------------------------------------------
function fakeParam(v = 0) {
  return { value: v, target: v, setTargetAtTime(x) { this.target = x; this.value = x; }, cancelScheduledValues() {}, setValueAtTime(x) { this.value = x; } };
}
function fakeCtx() {
  const live = { sources: 0, started: 0, stopped: 0, gains: 0 };
  const node = () => ({ connections: 0, connect() { this.connections += 1; }, disconnect() { this.connections = 0; } });
  const ctx = {
    live,
    currentTime: 0,
    sampleRate: 48000,
    destination: node(),
    createGain() { live.gains += 1; return { ...node(), gain: fakeParam(1) }; },
    createBufferSource() {
      live.sources += 1;
      return { ...node(), buffer: null, loop: false, playbackRate: fakeParam(1), start() { live.started += 1; }, stop() { live.stopped += 1; } };
    },
    createDynamicsCompressor() { return { ...node(), threshold: fakeParam(), knee: fakeParam(), ratio: fakeParam(), attack: fakeParam(), release: fakeParam() }; },
  };
  return ctx;
}
const fakeBuffer = (sec = 3) => ({ duration: sec, sampleRate: 48000, numberOfChannels: 2 });

// ---- mixing maths --------------------------------------------------------------------
test('mix: equal-power crossfades keep total power ~1 at every rpm and load; gains move smoothly', () => {
  assert.deepEqual(checkBank(TEST_BANK), []);
  const [a, b] = equalPower(0.5);
  assert.ok(Math.abs(a * a + b * b - 1) < 1e-12);
  let prev = null;
  let maxStep = 0;
  for (const load of [0, 0.3, 0.7, 1]) {
    for (let rpm = 800; rpm <= 8600; rpm += 25) {
      const m = mixLayers(TEST_BANK, { rpm, load, idleRpm: 950 });
      assert.ok(Math.abs(mixPower(m.gains) - 1) < 1e-9, `power at ${rpm} rpm, load ${load}: ${mixPower(m.gains)}`);
      if (prev && prev.load === load) for (let i = 0; i < m.gains.length; i++) maxStep = Math.max(maxStep, Math.abs(m.gains[i] - prev.g[i]));
      prev = { load, g: Array.from(m.gains) };
    }
    prev = null;
  }
  assert.ok(maxStep < 0.06, `largest gain change per 25 rpm ${maxStep.toFixed(3)}`);
});

test('mix: playback rates stay within the conservative range; the next layer takes over instead of over-pitching', () => {
  for (let rpm = 600; rpm <= 9000; rpm += 50) {
    const m = mixLayers(TEST_BANK, { rpm, load: 1, idleRpm: 950 });
    for (let i = 0; i < m.rates.length; i++) {
      assert.ok(m.rates[i] >= 0.8 - 1e-12 && m.rates[i] <= 1.25 + 1e-12);
      // An audible layer is never far outside its own speed.
      // (Between the lowest and highest on-load layers; the end layers cover the edges.)
      if (rpm >= 2500 && rpm <= 6500 && m.gains[i] > 0.5) assert.ok(rpm / TEST_BANK.layers[i].nominalRpm < 1.6 && rpm / TEST_BANK.layers[i].nominalRpm > 0.5, `${TEST_BANK.layers[i].id} audible at ${rpm}`);
    }
  }
  // Off-load uses the off layers, on-load the on layers.
  const on = mixLayers(TEST_BANK, { rpm: 4500, load: 1, idleRpm: 950 });
  const off = mixLayers(TEST_BANK, { rpm: 4500, load: 0, idleRpm: 950 });
  assert.ok(on.gains[2] > 0.9 && off.gains[2] < 0.05);
  assert.ok(off.gains[4] + off.gains[5] > 0.9);
  // Idle layer at idle, gone well above it.
  assert.ok(mixLayers(TEST_BANK, { rpm: 950, load: 0, idleRpm: 950 }).gains[0] > 0.99);
  assert.equal(mixLayers(TEST_BANK, { rpm: 3000, load: 0, idleRpm: 950 }).gains[0], 0);
});

test('smoother: rpm follows quickly, load rises faster than it falls, shifts dip the level and recover', () => {
  const s = createEngineAudioSmoother();
  s.update({ engineRpm: 3000, engineLoad: 0 }, 1 / 60);
  for (let i = 0; i < 30; i++) s.update({ engineRpm: 6000, engineLoad: 1 }, 1 / 60);
  assert.ok(Math.abs(s.state.rpm - 6000) < 50);
  assert.ok(s.state.load > 0.95);
  for (let i = 0; i < 6; i++) s.update({ engineRpm: 6000, engineLoad: 0 }, 1 / 60);
  assert.ok(s.state.load > 0.3, 'load falls more slowly');
  for (let i = 0; i < 4; i++) s.update({ engineRpm: 6000, engineLoad: 1, shiftPhase: 'cut', clutchEngagement: 0 }, 1 / 60);
  assert.ok(s.state.shiftDip < 0.6);
  for (let i = 0; i < 20; i++) s.update({ engineRpm: 6000, engineLoad: 1, shiftPhase: 'none', clutchEngagement: 1 }, 1 / 60);
  assert.ok(s.state.shiftDip > 0.98);
});

// ---- the shipped bank and manifest ---------------------------------------------------
test('bank and manifest: the provisional bank is valid but not playable until the CC0 recordings are integrated; nothing claims a Lamborghini identity', () => {
  assert.deepEqual(checkBank(BANK), []);
  const info = engineBankFor('nitro-xgt');
  assert.equal(info.playable, false);
  assert.equal(info.missing.length, BANK.layers.length);
  for (const l of BANK.layers) {
    const a = AUDIO_ASSETS[l.assetId];
    assert.equal(a.status, 'missing');
    assert.equal(a.vehicleIdentity, 'unverified');
    assert.equal(playableAsset(l.assetId), null);
    assert.equal(l.nominalRpmSource, 'assigned');
  }
  assert.match(BANK.identityNote, /not claimed to be an Aventador/);
  assert.equal(engineBankFor('ghost-car').playable, false);
  assert.equal(AUDIO_ASSETS['startup.lamborghini'].status, 'pending-licence', 'the separately supplied start-up recording stays unshipped');
  assert.ok(!fs.existsSync(new URL('../assets/audio/vehicles/aventador/lamborghini_startup.opus', import.meta.url)));
});

// ---- the player ----------------------------------------------------------------------
test('recorded engine: missing assets → unavailable, plays nothing (legacy engine stays as the fallback)', async () => {
  const ctx = fakeCtx();
  const loader = { load: async () => null };
  const e = createRecordedEngine({ getContext: () => ctx, loader, bank: TEST_BANK });
  assert.equal(await e.load(), false);
  assert.equal(e.state, 'unavailable');
  assert.equal(e.available, false);
  assert.equal(e.start(), false);
  assert.equal(ctx.live.sources, 0);
});

test('recorded engine: one looping source per layer, telemetry drives gains and rates, stop / dispose release every node across restarts', async () => {
  const ctx = fakeCtx();
  const buffers = Object.fromEntries(TEST_BANK.layers.map((l) => [l.id, fakeBuffer()]));
  const e = createRecordedEngine({ getContext: () => ctx, bank: TEST_BANK, buffers });
  assert.equal(await e.load(), true);
  for (let r = 0; r < 10; r++) {
    assert.equal(e.start(), true);
    assert.equal(e.stats.liveSources, TEST_BANK.layers.length);
    const m = e.update({ engineRpm: 4500, engineLoad: 1, throttle: 1, idleRpm: 950, shiftPhase: 'none', clutchEngagement: 1 }, 1 / 60);
    assert.ok(m.gains[2] > 0.9);
    const info = e.inspect();
    assert.ok(info.layers.every((l) => l.rate >= 0.8 && l.rate <= 1.25));
    e.stop();
    assert.equal(e.stats.liveSources, 0);
  }
  assert.equal(ctx.live.started, ctx.live.stopped, 'every started source was stopped');
  assert.equal(e.stats.maxLiveSources, TEST_BANK.layers.length, 'never more than one source per layer');
  e.dispose();
  assert.equal(e.state, 'disposed');
});

test('recorded engine: shared loader means one fetch per asset, and only the selected bank is requested', async () => {
  const requested = [];
  const loader = { load: async (id) => { requested.push(id); return { buffer: fakeBuffer() }; } };
  const ctx = fakeCtx();
  const e = createRecordedEngine({ getContext: () => ctx, loader, bank: TEST_BANK });
  await e.load();
  await e.load(); // second call: already loaded, no new requests
  assert.deepEqual(requested.sort(), TEST_BANK.layers.map((l) => l.assetId).sort());
});

// ---- telemetry contract --------------------------------------------------------------
test('telemetry nvde-audio-2: a v1 superset; drivetrain fields are real on the PH.3 car and null on the PH.1H reference car', async () => {
  assert.equal(AUDIO_TELEMETRY_VERSION, 'nvde-audio-2');
  assert.ok(AUDIO_TELEMETRY_COMPATIBLE.includes('nvde-audio-1'));
  for (const k of ['engineRpm', 'gear', 'engineLoad', 'engineBraking', 'throttle', 'brake', 'speedMs', 'wheelSlipAngleMax', 'wheelSlipRatio', 'tyreFrictionUse', 'surface', 'nitro', 'airborne', 'airTimeSec', 'landingIntensityN', 'collisionIntensityN', 'collisionKind']) {
    assert.ok(k in AUDIO_FIELDS, `v1 field ${k} kept`);
  }
  for (const [k, v] of Object.entries(AUDIO_FIELDS)) assert.ok(v.unit && v.note, `${k} documents unit and meaning`);
  const { RAPIER } = await loadRapier();
  const flat = (o) => { o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0; return o; };
  const s = createHighwaySim(RAPIER, { evalRoadInto: flat, spec: specForHandling('nitrox'), rampProfile: 'smooth' });
  const f = createAudioFrame();
  const c = {};
  for (let i = 0; i < 150; i++) { mapControls({ accel: true }, s.state.speedKmh, {}, c); s.step(c, [], []); fillAudioFrame(f, s.vehicle.telemetry, s.events); }
  assert.ok(f.engineRpm > 1500 && f.engineRpm <= f.redlineRpm + 400, `rpm ${f.engineRpm}`);
  assert.ok(f.gear >= 1 && f.gear <= 7);
  assert.ok(f.engineLoad >= 0 && f.engineLoad <= 1);
  assert.equal(f.wheelSlipRatio.length, 4);
  assert.ok(['none', 'cut', 'engage'].includes(f.shiftPhase));
  s.dispose();
  const r = createHighwaySim(RAPIER, { evalRoadInto: flat, spec: PH1H_REFERENCE_SPEC });
  const g = createAudioFrame();
  r.step({ throttle: 1, brake: 0, steer: 0 }, [], []);
  fillAudioFrame(g, r.vehicle.telemetry, r.events);
  for (const k of ['engineRpm', 'gear', 'engineLoad', 'wheelSlipRatio', 'shiftPhase']) assert.equal(g[k], null, `${k} not fabricated for the reference car`);
  r.dispose();
});

// ---- mixer and settings --------------------------------------------------------------
test('mixer: independent bus levels, a limiter on the master, levels clamp to 0..1', () => {
  const ctx = fakeCtx();
  const m = createAudioMixer(ctx, { levels: { master: 0.5 } });
  assert.ok(m.limiter.threshold.value <= -1 && m.limiter.ratio.value >= 12, 'limiter guards against clipping');
  const eng = ctx.createGain();
  m.attach('engine', eng);
  m.setLevels({ engine: 0.25, master: 3 });
  assert.equal(eng.gain.value, 0.25);
  assert.equal(m.buses.master.gain.value, 1);
});

test('preferences: new volume fields default, persist, clamp; the PH.2 soundtrack setting carries over', () => {
  const store = new Map([[AUDIO_PREFS_KEY, JSON.stringify({ musicEnabled: false, musicVolume: 0.3 })]]);
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  const p = readAudioPrefs(storage);
  assert.equal(p.musicEnabled, false);
  assert.equal(p.musicVolume, 0.3);
  assert.equal(p.engineVolume, AUDIO_PREF_DEFAULTS.engineVolume);
  writeAudioPrefs({ engineVolume: 0.4, collisionVolume: 9, engineAudio: 'legacy' }, storage);
  const q = readAudioPrefs(storage);
  assert.equal(q.engineVolume, 0.4);
  assert.equal(q.collisionVolume, 1);
  assert.equal(q.engineAudio, 'legacy');
  store.set(AUDIO_PREFS_KEY, JSON.stringify({ engineAudio: 'synth' }));
  assert.equal(readAudioPrefs(storage).engineAudio, 'recorded', 'unknown engine source falls back');
});

// ---- game wiring (static) ------------------------------------------------------------
test('wiring: the recorded engine runs in NVDE only and silences the legacy oscillators while it plays; no synthesised engine was added', () => {
  const main = read('main.js');
  assert.match(main, /function recordedEngineWanted\(\) \{[^}]*return IS_NVDE &&/);
  assert.match(main, /sound\.setRecordedEngineActive\(active\)/);
  const audio = read('src/core/audio.js');
  assert.match(audio, /this\.recordedEngineActive \? 0 : 0\.055/);
  const player = read('src/audio/recordedEngine.js') + read('src/audio/engineBank.js');
  assert.doesNotMatch(player, /createOscillator|OscillatorNode|createPeriodicWave/, 'recorded engine never synthesises');
  // Audio lab exists, is labelled, and never references the 96 kHz masters.
  const lab = read('audio-lab.html') + read('src/audio-lab/audioLab.js');
  assert.match(lab, /MANUAL LAB TELEMETRY/);
  assert.match(lab, /LAB DRIVE MODEL/);
  assert.doesNotMatch(lab, /audio-masters|(fetch|src=|url)\W[^\n]*\.wav/i, 'no URL to a WAV master');
  const ignore = read('.vercelignore');
  assert.match(ignore, /\*\.wav/);
});
