// NVDE PH.1H: acceptance tooling and corrective changes. Physics tests run
// the real Rapier build; tooling tests run the real modules with fakes for
// the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../src/boot/bootGuard.js';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, laneKeepSteer } from '../src/physics/highwaySim.js';
import { quatFromEulerXYZ } from '../src/physics/highway.js';
import { evaluateRoadAtDistanceInto } from '../src/core/roadSpline.js';
import { summarize, createSampleWindow, createRecorder, frameSummary, isSoftwareRenderer, timerResolutionMs } from '../src/game/perfStats.js';
import { parseBenchmarkOptions, phaseAt, profileKeys, createBenchmark, PROFILE, DEFAULT_DURATION_SEC } from '../src/game/benchmark.js';
import { CRITERIA, emptySheet, sanitizeSheet, tally, buildExport } from '../src/game/acceptance.js';
import { SCENARIOS, parseScenario, planScenario, createScenarioRecorder, MIN_AHEAD_M, APPROACH_M } from '../src/nvde/nvdeScenarios.js';
import { chaseHeading, chaseRoll, angleDiff, isDiscontinuity } from '../src/nvde/cameraMath.js';
import { deriveWarnings } from '../src/nvde/nvdeDiagnostics.js';
import { runRampScenario, RAMPS, staticRolloverDeg, rolloverLiftM } from '../scripts/ph1h-ramp-study.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { RAPIER } = await loadRapier();
const road = evaluateRoadAtDistanceInto;
const boot = globalThis.__NHRX_BOOT__;

// ---- boot guard ---------------------------------------------------------------
test('boot guard: capability problems are explained, fatal ones block, WASM only matters for NVDE', () => {
  const ok = { modules: true, importMap: true, webgl2: true, webgl1: true, wasm: true };
  assert.deepEqual(boot.evaluateCapabilities(ok, true), []);
  const noGl = boot.evaluateCapabilities({ ...ok, webgl2: false, webgl1: true }, false);
  assert.equal(noGl.length, 1);
  assert.equal(noGl[0].id, 'webgl2');
  assert.match(noGl[0].text, /WebGL 2/);
  assert.equal(noGl[0].fatal, true);
  assert.deepEqual(boot.evaluateCapabilities({ ...ok, wasm: false }, false), [], 'Legacy does not need WebAssembly');
  assert.equal(boot.evaluateCapabilities({ ...ok, wasm: false }, true)[0].id, 'wasm');
  assert.equal(boot.evaluateCapabilities({ ...ok, importMap: false }, false)[0].id, 'importmap');
});

test('boot guard: the benchmark RNG is seeded and reproducible', () => {
  const a = boot.seededRandom(1337);
  const b = boot.seededRandom(1337);
  const c = boot.seededRandom(1338);
  const sa = Array.from({ length: 50 }, a);
  assert.deepEqual(sa, Array.from({ length: 50 }, b));
  assert.notDeepEqual(sa, Array.from({ length: 50 }, c));
  assert.ok(sa.every((x) => x >= 0 && x < 1));
  assert.deepEqual(boot.parseQuery('?physics=nvde&benchmark=1&seed=42'), { physics: 'nvde', benchmark: '1', seed: '42' });
});

test('index.html loads the boot guard as a classic script before any module', () => {
  const html = read('index.html');
  const g = html.indexOf('src="./src/boot/bootGuard.js"');
  assert.ok(g > 0);
  assert.ok(g < html.indexOf('type="importmap"') && g < html.indexOf('type="module"'));
  assert.doesNotMatch(html.slice(g - 40, g + 40), /type="module"|defer|async/);
  const src = read('src/boot/bootGuard.js');
  assert.doesNotMatch(src, /^\s*(import|export)\s/m, 'classic script: no import/export');
});

// ---- perf stats --------------------------------------------------------------
test('perf stats: nearest-rank percentiles, lifetime figures survive window wrap', () => {
  const s = summarize(Float64Array.from([5, 1, 4, 2, 3, 100, 6, 7, 8, 9]), 10);
  assert.equal(s.p50, 5);
  assert.equal(s.max, 100);
  assert.equal(s.p95, 100);
  const w = createSampleWindow(4);
  for (const v of [10, 10, 10, 10, 20, 20, 20, 20]) w.add(v);
  const ws = w.summary();
  assert.equal(ws.windowSamples, 4);
  assert.equal(ws.mean, 20);
  assert.equal(ws.lifetimeMean, 15);
  assert.equal(ws.lifetimeSamples, 8);
  w.add(NaN);
  w.add(-1);
  assert.equal(w.count, 8, 'invalid samples are ignored');
  const r = createRecorder(2);
  for (let i = 0; i < 1000; i++) r.add(16.67);
  assert.equal(r.count, 1000);
  assert.ok(Math.abs(frameSummary(r).avgFps - 60) < 0.1);
  assert.equal(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'), true);
  assert.equal(isSoftwareRenderer('Apple M5 Max'), false);
  const res = timerResolutionMs();
  assert.ok(res > 0 && res < 2, `timer resolution ${res} ms`);
  let t = 0;
  assert.equal(timerResolutionMs({ now: () => (t += 1) }), 1, 'a 1 ms clock (Safari) reads as 1 ms');
});

// ---- benchmark ----------------------------------------------------------------
test('benchmark: options are opt-in, bounded and seeded', () => {
  assert.equal(parseBenchmarkOptions(''), null);
  assert.equal(parseBenchmarkOptions('?physics=nvde'), null);
  assert.deepEqual(parseBenchmarkOptions('?benchmark=1'), { seed: 1337, durationSec: DEFAULT_DURATION_SEC, governor: false });
  assert.deepEqual(parseBenchmarkOptions('?benchmark=1&seed=7&benchDuration=30&governor=1'), { seed: 7, durationSec: 30, governor: true });
  assert.equal(parseBenchmarkOptions('?benchmark=1&benchDuration=5').durationSec, DEFAULT_DURATION_SEC, 'too short → default');
  assert.equal(parseBenchmarkOptions('?benchmark=1&seed=abc').seed, 1337);
});

test('benchmark: the profile covers driving, nitro, steering, braking and a ramp; keys are deterministic', () => {
  const names = new Set();
  for (let t = 0; t < 70; t += 0.25) names.add(phaseAt(t, 70)?.name);
  assert.deepEqual([...names].sort(), PROFILE.map((p) => p.name).sort());
  assert.equal(phaseAt(70, 70), null, 'profile ends at the duration');
  const st = { speedKmh: 150, laneX: 0, rampLaneX: 9 };
  assert.deepEqual(profileKeys(phaseAt(50, 70), 50, st), profileKeys(phaseAt(50, 70), 50, st));
  const ramp = profileKeys(phaseAt(60, 70), 60, st);
  assert.equal(ramp.right, true, 'steers towards the ramp lane');
  assert.equal(profileKeys(phaseAt(15, 70), 15, st).nitro, true);
  assert.equal(profileKeys(phaseAt(40, 70), 40, st).brake, true);
  const slalom = [26.5, 27.7].map((t) => profileKeys(phaseAt(t, 70), t, { ...st, laneX: 0 }));
  assert.ok(slalom[0].left && !slalom[0].right && slalom[1].right && !slalom[1].left, 'slalom pulses alternate sides');
});

function fakeHost(overrides = {}) {
  let t = 0;
  let phase = 'lobby';
  const calls = { start: 0, stop: [] };
  const host = {
    mode: 'nvde',
    rulesetId: 'nvde-ph1-experimental',
    keys: {},
    startRace: () => {
      calls.start += 1;
      phase = 'racing';
    },
    stopRun: (reason) => {
      calls.stop.push(reason);
      phase = 'lobby';
    },
    phase: () => phase,
    setPhase: (p) => (phase = p),
    simTimeSec: () => t,
    advance: (dt) => (t += dt),
    clockState: () => ({ stepHz: 60, droppedSec: 0.05, simTimeSec: t }),
    driveState: () => ({ speedKmh: 120, laneX: 0, rampLaneX: 4.5 }),
    quality: () => (t > 10 ? 'MEDIUM' : 'HIGH'),
    governorState: () => null,
    extra: () => ({ colliders: 70, bodies: 11, activeBodies: 11, trafficBodiesActive: 6 }),
    environment: () => ({ gl: { renderer: 'SwiftShader' }, softwareRenderer: true }),
    heapMB: () => 20,
    ...overrides,
  };
  return { host, calls };
}

test('benchmark: runs the whole profile, measures every step, reports quality changes, never saves', () => {
  const { host, calls } = fakeHost();
  const b = createBenchmark(host, { seed: 1, durationSec: 20, governor: false }, null);
  b.begin();
  assert.equal(calls.start, 1);
  for (let i = 0; i < 60 * 25 && b.state !== 'done'; i++) {
    b.beforeStep();
    b.afterStep(0.05);
    host.advance(1 / 60);
    b.onFrame(16.7, 4);
  }
  const r = b.result;
  assert.equal(b.state, 'done');
  assert.equal(r.endedEarly, null);
  assert.ok(r.simulation.stepsMeasured >= 1190 && r.simulation.stepsMeasured <= 1201, `${r.simulation.stepsMeasured}`);
  assert.equal(r.simulation.droppedSteps, 3);
  assert.equal(r.qualityChanges.length, 1);
  assert.deepEqual([r.qualityChanges[0].from, r.qualityChanges[0].to], ['HIGH', 'MEDIUM']);
  assert.match(r.measurementValidity, /SOFTWARE RENDERER/);
  assert.deepEqual(r.competitive, { leaderboardSubmitted: false, scoreSaved: false, note: 'benchmark runs are never eligible and never saved' });
  assert.equal(r.phases.length, PROFILE.length);
  assert.equal(calls.stop.length, 1, 'left the run without the race-finish path');
  assert.ok(Object.values(host.keys).every((v) => v === false), 'keys released at the end');
});

test('benchmark: a crash that ends the run is reported, not hidden', () => {
  const { host } = fakeHost();
  const b = createBenchmark(host, { seed: 1, durationSec: 60, governor: false }, null);
  b.begin();
  for (let i = 0; i < 120; i++) {
    b.beforeStep();
    b.afterStep(0.1);
    host.advance(1 / 60);
    b.onFrame(16.7, 3);
  }
  host.setPhase('gameover');
  b.onFrame(16.7, 3);
  assert.equal(b.state, 'done');
  assert.match(b.result.endedEarly, /gameover/);
});

test('benchmark mode is isolated from scores in main.js', () => {
  const src = read('main.js');
  assert.match(src, /function saveLegacyBestScore\(value\) \{\s*if \(IS_NVDE \|\| BENCHMARK_REQUESTED\) return;/);
  const rec = src.slice(src.indexOf('function recordNvdeRun()'), src.indexOf('function recordNvdeRun()') + 400);
  assert.match(rec, /if \(BENCHMARK_REQUESTED\) \{\s*\/\/[^\n]*\n\s*nvdeGame\.endRun\(\);\s*return;/);
  // The benchmark leaves through returnToGarage(), never finishRace().
  const boot = src.slice(src.indexOf('function bootBenchmark()'), src.indexOf('if (BENCHMARK_REQUESTED) bootBenchmark();'));
  assert.ok(boot.includes('returnToGarage()'));
  assert.ok(!boot.includes('finishRace('));
  assert.ok(!/fetch\(|sendBeacon|XMLHttpRequest/.test(read('src/game/benchmark.js')));
});

// ---- acceptance checklist -------------------------------------------------------
test('acceptance: 18 criteria, all start "not tested", nothing is accepted automatically', () => {
  assert.equal(CRITERIA.length, 18);
  const s = emptySheet();
  const t = tally(s);
  assert.equal(t['not-tested'], 18);
  assert.equal(t.allAccepted, false);
  const bad = sanitizeSheet({ device: 'x'.repeat(999), items: { steering: { rating: 'passed!!', note: 'ok' }, bogus: { rating: 'accepted' } } });
  assert.equal(bad.items.steering.rating, 'not-tested', 'unknown rating rejected');
  assert.equal(bad.device.length, 200);
  assert.equal(bad.items.bogus, undefined);
  const exp = buildExport(s, { mode: 'nvde' });
  assert.equal(exp.tally.allAccepted, false);
  assert.equal(exp.kind, 'nhrx-ph1h-acceptance');
  assert.ok(!/fetch\(|sendBeacon|XMLHttpRequest/.test(read('src/game/acceptance.js')), 'nothing is sent anywhere');
});

// ---- scenarios -------------------------------------------------------------------
test('scenarios: validated ids and speeds; the plan targets the next ramp far enough ahead', () => {
  assert.equal(parseScenario('?scenario=nope'), null);
  assert.equal(parseScenario('?scenario=__proto__'), null);
  assert.equal(parseScenario('?scenario=ramp-left').kmh, SCENARIOS['ramp-left'].kmh);
  assert.equal(parseScenario('?scenario=ramp-left&speed=9999').kmh, SCENARIOS['ramp-left'].kmh);
  assert.equal(parseScenario('?scenario=ramp-left&speed=120').kmh, 120);
  const ch = [
    { kind: 'launch', s: 1050, laneX: -4.5, halfLen: 8 },
    { kind: 'launch', s: 1500, laneX: 13.2, halfLen: 8 },
    { kind: 'mega', s: 1300, laneX: 9, halfLen: 17 },
  ];
  const plan = planScenario(parseScenario('?scenario=ramp-left&speed=60'), ch, 1000);
  assert.equal(plan.target.s, 1500, `ramps closer than ${MIN_AHEAD_M} m are skipped`);
  assert.equal(plan.sStart, 1500 - APPROACH_M);
  assert.equal(plan.lane, 13.2 + 3.0);
  assert.equal(planScenario(parseScenario('?scenario=mega-full'), ch, 1300), null, 'no mega ahead → null');
  const rec = createScenarioRecorder();
  rec.step({ relY: 0.1, carS: 1 }, { wheelSurface: ['rampSteel', null, null, null], suspensionCompression: [1, 0, 0, 0], angularVelocity: { z: 0.6 }, roll: 0.1, airTimeSec: 0 }, [{ type: 'collision', kind: 'launch', forceN: 1000 }]);
  const sum = rec.summary();
  assert.deepEqual(sum.firstOnRamp, ['FL']);
  assert.equal(sum.bumpStopSteps[0], 1);
  assert.equal(sum.chassisContacts, 1);
});

test('NVDE scenarios start from a pose and velocity only (no scripted motion afterwards)', () => {
  const src = read('main.js');
  const fn = src.slice(src.indexOf('function stepNvdeScenario('), src.indexOf('function stepNvdeScenario(') + 900);
  assert.doesNotMatch(fn, /setTranslation|setRotation|setLinvel|setAngvel|applyImpulse/);
  const game = read('src/nvde/nvdeGame.js');
  const la = game.slice(game.indexOf('function launchAt('), game.indexOf('function launchAt(') + 900);
  assert.match(la, /sim\.restart\(/);
});

// ---- camera ----------------------------------------------------------------------
test('camera: heading follows yaw and stays continuous through a nose-over tumble', () => {
  for (const yaw of [-2.5, -1, 0, 0.7, 3]) {
    assert.ok(Math.abs(angleDiff(chaseHeading(quatFromEulerXYZ(0, yaw, 0)), yaw)) < 1e-6);
    assert.ok(Math.abs(angleDiff(chaseHeading(quatFromEulerXYZ(0.3, yaw, 0.4)), yaw)) < 0.25);
  }
  // Pitch the car end over end (YXZ order as three.js) and watch the heading.
  let prev = 0.4;
  let maxJump = 0;
  for (let p = 0; p <= Math.PI * 2; p += 0.01) {
    const q = quatFromYXZ(p, 0.4, 0);
    const h = chaseHeading(q, prev);
    maxJump = Math.max(maxJump, Math.abs(angleDiff(h, prev)));
    prev = h;
  }
  // A real flip of the forward axis past vertical changes the heading once
  // by π; PH.1's Euler yaw flipped back and forth around ±90°. The helper
  // holds the heading while the nose points (nearly) vertically.
  assert.ok(maxJump < 0.05 || maxJump > Math.PI - 0.05, `heading jump ${maxJump}`);
});

test('camera: roll indicator is continuous through a full barrel roll', () => {
  let prev = chaseRoll(quatFromYXZ(0, 0, 0));
  let maxStep = 0;
  for (let r = 0; r <= Math.PI * 2; r += 0.01) {
    const v = chaseRoll(quatFromYXZ(0, 0, r));
    maxStep = Math.max(maxStep, Math.abs(v - prev));
    prev = v;
  }
  assert.ok(maxStep < 0.02, `roll step ${maxStep}`);
  assert.ok(Math.abs(chaseRoll(quatFromYXZ(0, 0, Math.PI))) < 1e-6, 'upside down reads level, no tilt flip');
  assert.ok(chaseRoll(quatFromYXZ(0, 0, 0.3)) > 0, 'same sign as Euler z');
  assert.equal(isDiscontinuity({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 5 }), false);
  assert.equal(isDiscontinuity({ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }), true);
  assert.equal(isDiscontinuity({ x: NaN }, { x: 0, y: 0, z: 0 }), true);
});

function quatFromYXZ(x, y, z) {
  // three.js Euler order 'YXZ'.
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 - s1 * s2 * c3,
    w: c1 * c2 * c3 + s1 * s2 * s3,
  };
}

test('floating origin: the interpolated render pose (camera target) never jumps at a rebase', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, rebaseDistance: 96 });
  sim.restart(2000, 0);
  const c = { throttle: 1, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  const p0 = { x: 0, y: 0, z: 0 };
  const p1 = { x: 0, y: 0, z: 0 };
  let rebases = 0;
  let worst = 0;
  for (let i = 0; i < 60 * 25; i++) {
    c.steer = laneKeepSteer(sim, 0, road);
    sim.step(c, [], []);
    if (sim.events.some((e) => e.type === 'rebase')) rebases += 1;
    // alpha = 0 is the previous step's pose expressed in the current render
    // frame: it must sit one step's travel behind the current pose. Had the
    // rebase not shifted the stored poses, it would be ~96 m away.
    sim.renderPose(0, p0);
    sim.renderPose(1, p1);
    const gap = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
    const travel = sim.state.groundSpeedMs / 60;
    worst = Math.max(worst, gap - travel);
    assert.ok(Math.abs(p1.z) < 0.05, `car renders at z ≈ 0 (${p1.z})`);
  }
  assert.ok(rebases >= 3, `rebases ${rebases}`);
  assert.ok(worst < 0.05, `interpolation gap exceeds travel by ${worst} m`);
  sim.dispose();
});

// ---- diagnostics -------------------------------------------------------------------
test('diagnostics: warnings come from measurements and budgets only', () => {
  const quiet = { timing: { step: { p99: 0.2 } }, frame: { n: 100, p95: 16 }, nanRecoveries: 0 };
  assert.deepEqual(deriveWarnings(quiet, {}), []);
  const w = deriveWarnings({ timing: { step: { p99: 3.1 } }, frame: { n: 100, p95: 50 }, nanRecoveries: 2 }, { softwareRenderer: true, droppedSteps: 4, qualityChanges: 1 });
  assert.equal(w.length, 6);
  assert.ok(w.some((x) => /software renderer/.test(x)));
  assert.ok(w.some((x) => /4 simulation steps dropped/.test(x)));
});

// ---- ramp study --------------------------------------------------------------------
test('ramp study: runs are reproducible; rollover follows the geometry', () => {
  const a = runRampScenario(RAPIER, { name: 'a', ramp: RAMPS.launch, lane: 3.0, kmh: 60 });
  const b = runRampScenario(RAPIER, { name: 'a', ramp: RAMPS.launch, lane: 3.0, kmh: 60 });
  assert.deepEqual(a, b, 'identical inputs give identical results');
  assert.ok(Math.abs(staticRolloverDeg() - 61.3) < 0.5);
  assert.ok(Math.abs(rolloverLiftM() - 1.47) < 0.03);
  // The 3 m wedge lifts one side well past the static limit → over at 60 km/h.
  assert.ok(Math.abs(a.cumulativeRollDeg) > 150, `${a.cumulativeRollDeg}`);
  assert.deepEqual(a.wheelContact.firstOnRamp, ['FL']);
  // 20 km/h climbs the side to just under the limit and stays on its wheels.
  const slow = runRampScenario(RAPIER, { name: 's', ramp: RAMPS.launch, lane: 3.0, kmh: 20 });
  assert.ok(slow.onRampMaxRollDeg > 30 && slow.onRampMaxRollDeg < staticRolloverDeg(), `${slow.onRampMaxRollDeg}`);
  assert.ok(Math.abs(slow.cumulativeRollDeg) < 90);
  // A 0.5 m wedge under one side only tilts the car.
  const low = runRampScenario(RAPIER, { name: 'l', ramp: { kind: 'launch', width: 5.4, length: 16, height: 0.5 }, lane: 3.0, kmh: 120 });
  assert.ok(Math.abs(low.cumulativeRollDeg) < 45, `${low.cumulativeRollDeg}`);
  // Full-width hits stay level.
  const full = runRampScenario(RAPIER, { name: 'f', ramp: RAMPS.launch, lane: 0, kmh: 120 });
  assert.ok(full.maxRollDeg < 5 && full.airtimeSec > 1);
});

// ---- collisions, restarts, resources ---------------------------------------------------
test('repeated collisions (traffic, barricades, guardrail) never corrupt the state', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  sim.restart(5000, 0);
  const c = { throttle: 1, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  const counts = [];
  const hits = { rail: 0, hazard: 0, traffic: 0 };
  let maxSpeed = 0;
  for (let i = 0; i < 60 * 60; i++) {
    const s = sim.state.carS;
    const phase = Math.floor(i / (60 * 20)); // 20 s each: traffic, barricades, guardrail
    const lane = phase === 1 ? 6 : 0;
    c.steer = phase === 2 ? 0.45 : laneKeepSteer(sim, lane, road);
    c.throttle = sim.state.speedKmh < 140 ? 1 : 0;
    // Stationary traffic stand-ins every 90 m and barricades every 150 m, in the car's lane.
    const k = Math.floor(s / 90);
    const traffic = phase === 0 ? [k + 1, k + 2].map((n) => ({ key: `t${n}`, s: n * 90, laneX: 0, halfWidth: 1.1, height: 1.5, halfLength: 2.6, yawOffset: 0 })) : [];
    const h = Math.floor(s / 150);
    const obstacles = phase === 1 ? [h + 1, h + 2].map((n) => ({ key: `h${n}`, kind: 'hazard', s: n * 150, laneX: 6, halfWidth: 2.2, halfLen: 2.25, height: 1.15, triggered: false })) : [];
    sim.step(c, obstacles, traffic);
    for (const e of sim.events) if (e.type === 'collision' && hits[e.kind] != null) hits[e.kind] += 1;
    const st = sim.state;
    assert.ok(Number.isFinite(st.carS) && Number.isFinite(st.laneX) && Number.isFinite(st.relY), `finite state at ${i}`);
    maxSpeed = Math.max(maxSpeed, Math.abs(st.speedKmh));
    if (i % 600 === 0) counts.push(sim.counts().colliders);
  }
  assert.ok(hits.traffic > 0 && hits.hazard > 0 && hits.rail > 0, JSON.stringify(hits));
  assert.ok(maxSpeed < 200, `no runaway acceleration from impacts (${maxSpeed.toFixed(0)} km/h, cruise 140)`);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 10, `colliders bounded ${counts}`);
  assert.equal(sim.vehicle.nanRecoveries, 0);
  sim.dispose();
});

test('20 restarts and scenario-style relaunches keep bodies, colliders and surface tags bounded', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  const c = { throttle: 1, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  const seen = [];
  for (let r = 0; r < 20; r++) {
    sim.restart(r * 700, (r % 5) - 2);
    const q = quatFromEulerXYZ(0, 0.05 * (r % 3), 0);
    sim.vehicle.body.setRotation(q, true);
    sim.vehicle.body.setLinvel({ x: 0, y: 0, z: -30 }, true);
    const obstacles = [{ key: `L${r}`, kind: 'launch', s: r * 700 + 60, laneX: 0, halfWidth: 2.7, halfLen: 8, height: 3, triggered: false }];
    for (let i = 0; i < 240; i++) {
      c.steer = laneKeepSteer(sim, 0, road);
      sim.step(c, obstacles, []);
    }
    const k = sim.counts();
    seen.push([k.bodies, k.colliders, k.surfaceTags]);
  }
  const bodies = new Set(seen.map((x) => x[0]));
  assert.equal(bodies.size, 1, `bodies constant ${[...bodies]}`);
  const col = seen.map((x) => x[1]);
  const tags = seen.map((x) => x[2]);
  // The streamed window varies with speed (a few segments); what must not
  // happen is growth from restart to restart.
  assert.ok(Math.max(...col) <= 72 && col[19] <= col[0] + 4, `colliders ${col}`);
  assert.ok(Math.max(...tags) <= 72 && tags[19] <= tags[0] + 4, `surface tags ${tags}`);
  sim.dispose();
});

test('deploy config: static files only, docs and tooling excluded, Rapier served as JavaScript', () => {
  const v = JSON.parse(read('vercel.json'));
  assert.equal(v.buildCommand ?? null, null);
  const ignore = read('.vercelignore');
  for (const p of ["docs", "test", "scripts", "backend", "node_modules", "package.json"]) assert.match(ignore, new RegExp(`^/?${p}/?$`, 'm'), `${p} ignored`);
  assert.doesNotMatch(ignore, /^\/?(src|vendor|assets)\/?$/m, 'game files are deployed');
});

// ---- audio telemetry contract (A.1 / PH.3) ---------------------------------------------
test('audio telemetry: real values only; RPM, gear, load and engine braking are null until PH.3', async () => {
  const { AUDIO_FIELDS, createAudioFrame, fillAudioFrame } = await import('../src/physics/audioTelemetry.js');
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  const c = { throttle: 1, brake: 0, steer: 0, handbrake: 0, powerScale: 1.66 };
  const f = createAudioFrame();
  for (let i = 0; i < 120; i++) {
    c.steer = laneKeepSteer(sim, 0, road);
    sim.step(c, [], []);
    fillAudioFrame(f, sim.vehicle.telemetry, sim.events);
  }
  for (const [k, v] of Object.entries(AUDIO_FIELDS)) {
    if (!v.available) assert.equal(f[k], null, `${k} must not be fabricated`);
  }
  assert.ok(f.speedMs > 10 && f.throttle === 1 && f.nitro > 1, JSON.stringify(f));
  assert.equal(f.surface, 'asphalt');
  assert.equal(f.airborne, false);
  sim.dispose();
});

test('benchmark crash continuation is benchmark-only and solo-only', () => {
  const src = read('main.js');
  const fn = src.slice(src.indexOf('function handlePlayerCrash('), src.indexOf('function handlePlayerCrash(') + 900);
  assert.match(fn, /if \(BENCHMARK_REQUESTED && !isMultiplayer && benchmark\) \{/);
});
