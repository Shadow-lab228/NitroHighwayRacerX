// NVDE PH.3: engine, clutch, automatic gearbox, wheel spin and traction.
// Pure model tests plus behavioural runs on the real Rapier build.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor } from '../src/physics/highwaySim.js';
import { createEngine, enginePeaks, interpTable, RAD_PER_RPM } from '../src/physics/engine.js';
import { createTransmission, SHIFT_PHASES } from '../src/physics/transmission.js';
import { POWERTRAIN_MODELS } from '../src/physics/powertrain.js';
import { AVENTADOR_ENGINE, AVENTADOR_TRANSMISSION, powertrainForProfile } from '../src/physics/powertrainSpec.js';
import { longitudinalForceCoefficient, slipRatio } from '../src/physics/wheelSolver.js';
import { specForHandling, PH1H_REFERENCE_SPEC, describeHandling } from '../src/physics/handlingProfiles.js';
import { unsupportedTelemetryFields } from '../src/physics/telemetry.js';
import { getCarById } from '../src/config/cars.js';

const { RAPIER } = await loadRapier();
const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const NITRO = boostPowerScaleFor(getCarById('nitro-xgt'));
const sim = (spec) => createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec, rampProfile: 'smooth' });
function settle(s, n = 30) {
  for (let i = 0; i < n; i++) s.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
}
function run(s, keys, sec, each = null) {
  const c = {};
  for (let i = 1; i <= sec * 60; i++) {
    mapControls(keys, s.state.speedKmh, { boostPowerScale: NITRO }, c);
    s.step(c, [], []);
    if (each && each(s, i) === true) return i / 60;
  }
  return null;
}
const timeTo = (s, kmh, keys = { accel: true }, maxSec = 40) => run(s, keys, maxSec, (x) => x.state.speedKmh >= kmh) ?? Infinity;

// ---- engine (pure) -------------------------------------------------------------------
test('engine: the curve passes the published points; power = torque × speed; peaks where published', () => {
  assert.equal(interpTable(AVENTADOR_ENGINE.torqueCurve, 5500), 690);
  const p = enginePeaks(AVENTADOR_ENGINE);
  assert.equal(p.peakTorqueNm, 690);
  assert.equal(p.peakTorqueRpm, 5500);
  assert.ok(Math.abs(p.peakPowerW - 515000) < 2500, `peak power ${p.peakPowerW}`);
  assert.ok(Math.abs(p.peakPowerRpm - 8250) <= 100, `peak power rpm ${p.peakPowerRpm}`);
  const e = createEngine(AVENTADOR_ENGINE);
  e.setDemand(1);
  for (let i = 0; i < 60; i++) e.updateControls(1 / 60);
  e.setOmega(6000 * RAD_PER_RPM);
  e.report();
  assert.ok(Math.abs(e.state.powerW - e.state.torqueNm * 6000 * RAD_PER_RPM) < 1e-6);
  assert.ok(e.state.load > 0.99, 'full throttle = full load');
});

test('engine: free-revs from its own inertia, idles without load, limiter caps it, throttle-off drags it down', () => {
  const e = createEngine(AVENTADOR_ENGINE);
  // Idle: no load, no throttle → settles near idle.
  for (let i = 0; i < 600; i++) { e.updateControls(1 / 60); e.integrate(0, 1 / 60); }
  assert.ok(Math.abs(e.state.rpm - AVENTADOR_ENGINE.idleRpm) < 120, `idle ${e.state.rpm.toFixed(0)}`);
  // Free rev: α = T / I in the first sub-step.
  e.setDemand(1);
  for (let i = 0; i < 10; i++) e.updateControls(1 / 60);
  const r0 = e.state.omega;
  const t0 = e.torqueAt(e.state.rpm);
  e.integrate(0, 0.001);
  assert.ok(Math.abs((e.state.omega - r0) / 0.001 - t0 / AVENTADOR_ENGINE.inertiaKgM2) < 5, 'dω/dt = T/I');
  let max = 0;
  for (let i = 0; i < 600; i++) { e.updateControls(1 / 60); for (let k = 0; k < 4; k++) e.integrate(0, 1 / 240); max = Math.max(max, e.state.rpm); }
  assert.ok(max < AVENTADOR_ENGINE.limiterRpm + 300, `free-rev max ${max.toFixed(0)} rpm stays at the limiter`);
  assert.ok(e.state.rpm > AVENTADOR_ENGINE.limiterRpm - 600, 'sits on the limiter with the throttle held');
  // Throttle off: engine braking torque is negative and slows the crank.
  e.setDemand(0);
  for (let i = 0; i < 20; i++) e.updateControls(1 / 60);
  e.report();
  assert.ok(e.state.torqueNm < 0 && e.state.overrun, 'overrun torque is negative');
  const before = e.state.rpm;
  for (let i = 0; i < 30; i++) { e.updateControls(1 / 60); e.integrate(0, 1 / 60); }
  assert.ok(e.state.rpm < before - 1000, 'revs fall when the throttle closes');
});

// ---- transmission (pure) ------------------------------------------------------------
test('transmission: ratios, hysteresis (no hunting), shift sequence timing, kickdown, manual over-rev refusal', () => {
  const t = createTransmission(AVENTADOR_TRANSMISSION);
  assert.equal(t.gearCount, 7);
  assert.ok(Math.abs(t.totalRatio(1) - 3.909 * 2.867) < 1e-9);
  assert.ok(t.totalRatio(-1) < 0);
  // Upshift at full throttle when the input passes upRpm.
  const sh = AVENTADOR_TRANSMISSION.shift;
  const omega = (rpm) => rpm * RAD_PER_RPM;
  t.update({ inputOmegaAbs: omega(sh.upshiftRpmFull + 10), throttle: 1, reversing: false, airborne: false, clutchLocked: true, limiterRpm: 8500 }, 1 / 60);
  assert.equal(t.state.phase, SHIFT_PHASES.CUT);
  let steps = 0;
  let minEngagement = 1;
  while (t.state.phase !== SHIFT_PHASES.NONE) { t.update({ inputOmegaAbs: omega(6000), throttle: 1, reversing: false, airborne: false, clutchLocked: false, limiterRpm: 8500 }, 1 / 60); steps++; minEngagement = Math.min(minEngagement, t.shiftEngagement()); }
  assert.equal(minEngagement, 0, 'the clutch opens fully during the swap');
  assert.equal(t.state.gear, 2);
  assert.ok(Math.abs(steps / 60 - (sh.cutSec + sh.engageSec)) < 2 / 60, `shift took ${(steps / 60).toFixed(3)} s`);
  // Hysteresis: right after an upshift the input in the new gear does not trigger a downshift.
  const after = (sh.upshiftRpmFull * t.totalRatio(2)) / t.totalRatio(1);
  for (let i = 0; i < 120; i++) t.update({ inputOmegaAbs: omega(after), throttle: 1, reversing: false, airborne: false, clutchLocked: true, limiterRpm: 8500 }, 1 / 60);
  assert.equal(t.state.gear, 2, 'no hunting back to first');
  // Airborne: no shifts.
  t.update({ inputOmegaAbs: omega(9000), throttle: 1, reversing: false, airborne: true, clutchLocked: true, limiterRpm: 8500 }, 1 / 60);
  assert.equal(t.state.phase, SHIFT_PHASES.NONE);
  // Kickdown from 5th at light throttle → full press drops several gears.
  const k = createTransmission(AVENTADOR_TRANSMISSION);
  k.state.gear = 5;
  const in5 = omega(3000);
  k.update({ inputOmegaAbs: in5, throttle: 0.2, reversing: false, airborne: false, clutchLocked: true, limiterRpm: 8500 }, 1 / 60);
  k.update({ inputOmegaAbs: in5, throttle: 1, reversing: false, airborne: false, clutchLocked: true, limiterRpm: 8500 }, 1 / 60);
  assert.ok(k.state.targetGear <= 3, `kickdown target ${k.state.targetGear}`);
  // Manual: a downshift that would over-rev is refused.
  const m = createTransmission({ ...AVENTADOR_TRANSMISSION, mode: 'manual' });
  m.state.gear = 3;
  m.requestShift(-1);
  m.update({ inputOmegaAbs: omega(7500), throttle: 1, reversing: false, airborne: false, clutchLocked: true, limiterRpm: 8500 }, 1 / 60);
  assert.equal(m.state.phase, SHIFT_PHASES.NONE);
  assert.equal(m.state.refusedManual, 1);
});

test('tyre: longitudinal force curve peaks near 10 % slip and slides at 80 %; slip ratio definition', () => {
  assert.equal(longitudinalForceCoefficient(0), 0);
  const peak = Math.max(...[0.05, 0.08, 0.1, 0.12].map((k) => longitudinalForceCoefficient(k)));
  assert.ok(peak > 0.99);
  assert.ok(Math.abs(longitudinalForceCoefficient(2) - 0.8) < 1e-9);
  assert.ok(longitudinalForceCoefficient(-0.1) < 0);
  assert.ok(Math.abs(slipRatio(110, 0.3, 30) - 0.1) < 1e-9);
  assert.ok(Math.abs(slipRatio(1, 0.3, 0) - 0.3 / 4) < 1e-9, 'low-speed floor');
});

// ---- powertrain in the simulation ----------------------------------------------------
test('profiles run the PH.3 powertrain; the PH.1H reference car keeps the PH.0 drivetrain and null drivetrain telemetry', () => {
  for (const id of ['authentic', 'sport', 'nitrox']) {
    const s = sim(specForHandling(id));
    assert.equal(s.vehicle.powertrainModel, POWERTRAIN_MODELS.PH3);
    assert.equal(describeHandling(s.vehicle.spec).powertrain, POWERTRAIN_MODELS.PH3);
    s.dispose();
  }
  const r = sim(PH1H_REFERENCE_SPEC);
  assert.equal(r.vehicle.powertrainModel, POWERTRAIN_MODELS.PH2);
  run(r, { accel: true }, 1);
  assert.equal(r.vehicle.telemetry.engineRpm, null);
  assert.equal(r.vehicle.telemetry.gear, null);
  r.dispose();
  assert.deepEqual(unsupportedTelemetryFields('nvde-ph3'), []);
  const a = sim(specForHandling('nitrox', null, { drivetrain: 'ph2' }));
  assert.equal(a.vehicle.powertrainModel, POWERTRAIN_MODELS.PH2, '&drivetrain=ph2 A/B path');
  a.dispose();
});

test('acceleration: NitroX keeps its PH.2 pace (0-100 ≤ 2.0 s, 0-300 ≤ 6.6 s); Authentic near the published 2.9 s; PH.2 A/B reproduces PH.2', () => {
  const t = {};
  for (const id of ['authentic', 'sport', 'nitrox']) {
    const s = sim(specForHandling(id));
    settle(s);
    t[id] = { t100: timeTo(s, 100) };
    if (id === 'nitrox') t[id].t300 = timeTo(s, 300) + t[id].t100;
    // Displayed speed is the chassis speed.
    const v = s.vehicle.body.linvel();
    assert.ok(Math.abs(Math.hypot(v.x, v.z) * 3.6 - s.state.speedKmh) < 1.5);
    s.dispose();
  }
  assert.ok(t.nitrox.t100 < t.sport.t100 && t.sport.t100 < t.authentic.t100, JSON.stringify(t));
  assert.ok(t.nitrox.t100 <= 2.0, `nitrox 0-100 ${t.nitrox.t100}`);
  assert.ok(t.nitrox.t300 <= 6.6, `nitrox 0-300 ${t.nitrox.t300}`);
  assert.ok(t.authentic.t100 > 2.5 && t.authentic.t100 < 3.3, `authentic 0-100 ${t.authentic.t100}`);
  const p2 = sim(specForHandling('nitrox', null, { drivetrain: 'ph2' }));
  settle(p2);
  assert.ok(Math.abs(timeTo(p2, 100) - 1.73) < 0.05, 'PH.2 drivetrain unchanged');
  p2.dispose();
});

test('gearbox in the car: climbs 1→6 without hunting, rpm comes from the crank and stays continuous, torque is cut during shifts', () => {
  const s = sim(specForHandling('nitrox'));
  settle(s);
  const gears = [];
  let lastRpm = s.vehicle.telemetry.engineRpm;
  let maxJump = 0;
  let maxRpm = 0;
  let cutDrive = 0;
  let downDuringAccel = 0;
  let wasLocked = false;
  run(s, { accel: true }, 14, (x) => {
    const t = x.vehicle.telemetry;
    if (!gears.length || gears[gears.length - 1] !== t.gear) {
      if (gears.length && t.gear < gears[gears.length - 1]) downDuringAccel += 1;
      gears.push(t.gear);
    }
    // Continuity while the engine is tied to the wheels (a slipping clutch
    // lets the crank free-rev, which is fast by design).
    const locked = x.vehicle.powertrain.state.clutchLocked;
    if (t.shiftPhase === 'none' && locked && wasLocked) maxJump = Math.max(maxJump, Math.abs(t.engineRpm - lastRpm));
    wasLocked = locked;
    if (t.shiftPhase !== 'none' && x.vehicle.powertrain.state.clutchEngagement === 0) cutDrive = Math.max(cutDrive, Math.abs(x.vehicle.powertrain.state.totalDriveN));
    maxRpm = Math.max(maxRpm, t.engineRpm);
    lastRpm = t.engineRpm;
  });
  assert.deepEqual(gears.slice(0, 6), [1, 2, 3, 4, 5, 6], `gear sequence ${gears}`);
  assert.equal(downDuringAccel, 0, 'no downshift under full throttle on a flat road');
  assert.ok(maxJump < 450, `largest rpm step outside shifts ${maxJump.toFixed(0)} rpm`);
  assert.ok(maxRpm < 8500 + 350, `max rpm ${maxRpm.toFixed(0)}`);
  assert.equal(cutDrive, 0, 'no drive with the clutch fully open');
  assert.ok(s.vehicle.powertrain.state.shifts >= 5);
  s.dispose();
});

test('engine braking and coasting: lifting off decelerates with negative crank torque; no energy gain without throttle', () => {
  const s = sim(specForHandling('authentic'));
  settle(s);
  run(s, { accel: true }, 6);
  const v0 = s.state.speedKmh;
  let braking = 0;
  let maxV = v0;
  run(s, {}, 4, (x) => {
    if (x.vehicle.telemetry.engineBraking) braking += 1;
    maxV = Math.max(maxV, x.state.speedKmh);
  });
  // mapControls' cruise assist holds 117 km/h with no keys: check below it.
  assert.ok(maxV <= v0 + 0.5, `no speed gain lifting off (${v0.toFixed(1)} → max ${maxV.toFixed(1)})`);
  assert.ok(braking > 30, `engine braking steps ${braking}`);
  s.dispose();
});

test('wheel slip and traction: rolling wheels have ~zero slip; a launch spins the wheels a little, traction control holds it', () => {
  const s = sim(specForHandling('nitrox'));
  settle(s);
  let maxSlipAfter = 0;
  run(s, { accel: true }, 3, (x, i) => {
    if (i > 30) for (const k of x.vehicle.telemetry.wheelSlipRatio) maxSlipAfter = Math.max(maxSlipAfter, k);
  });
  assert.ok(maxSlipAfter < 0.6, `slip after 0.5 s ${maxSlipAfter.toFixed(2)}`);
  // Steady cruise: slip near zero, wheel speed matches the road.
  const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  for (let i = 0; i < 240; i++) { c.throttle = Math.max(0, Math.min(1, (150 - s.state.speedKmh) / 5)); s.step(c, [], []); }
  const t = s.vehicle.telemetry;
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(t.wheelSlipRatio[i]) < 0.03, `cruise slip ${t.wheelSlipRatio[i]}`);
  const W = s.vehicle.wheels.wheels;
  assert.ok(Math.abs(W[2].omega * W[2].radius - s.state.speedKmh / 3.6) < 0.5);
  s.dispose();
  // Without traction control the same launch slips more.
  const spec = specForHandling('nitrox');
  const noTc = Object.freeze({ ...spec, drivetrain: Object.freeze({ ...spec.drivetrain, tractionControl: { ...spec.drivetrain.tractionControl, enabled: false } }) });
  const u = sim(noTc);
  settle(u);
  let maxNoTc = 0;
  run(u, { accel: true }, 3, (x, i) => { if (i > 30) for (const k of x.vehicle.telemetry.wheelSlipRatio) maxNoTc = Math.max(maxNoTc, k); });
  assert.ok(maxNoTc > maxSlipAfter, `TC off ${maxNoTc.toFixed(2)} > TC on ${maxSlipAfter.toFixed(2)}`);
  u.dispose();
});

test('airborne: driven wheels spin up free, the engine revs to the limiter without shifting, landing recovers with no NaN', () => {
  const s = sim(specForHandling('nitrox'));
  settle(s);
  run(s, { accel: true }, 3);
  const gear = s.vehicle.telemetry.gear;
  const p = s.vehicle.body.translation();
  s.vehicle.body.setTranslation({ x: p.x, y: p.y + 3, z: p.z }, true);
  let airborne = 0;
  let maxRpm = 0;
  let shiftedInAir = false;
  run(s, { accel: true }, 2.5, (x) => {
    const t = x.vehicle.telemetry;
    if (t.airborne) {
      airborne += 1;
      maxRpm = Math.max(maxRpm, t.engineRpm);
      if (t.gear !== gear) shiftedInAir = true;
    }
  });
  assert.ok(airborne > 20, `airborne steps ${airborne}`);
  assert.ok(!shiftedInAir, 'no gear change in the air');
  assert.ok(maxRpm > 7000 && maxRpm < 8500 + 400, `air rpm ${maxRpm.toFixed(0)}`);
  assert.equal(s.vehicle.nanRecoveries, 0);
  assert.ok(s.vehicle.telemetry.groundedWheels === 4 && s.state.speedKmh > 50);
  s.dispose();
});

test('launch / teleport: a car placed at speed gets matching wheel spin and a sensible gear (no skid, no lugging)', () => {
  const s = sim(specForHandling('nitrox'));
  settle(s);
  s.vehicle.body.setLinvel({ x: 0, y: 0, z: -200 / 3.6 }, true);
  s.step({ throttle: 0.5, brake: 0, steer: 0 }, [], []);
  const t = s.vehicle.telemetry;
  assert.ok(t.gear >= 3 && t.gear <= 5, `gear ${t.gear}`);
  assert.ok(t.engineRpm > 4000 && t.engineRpm < 8000, `rpm ${t.engineRpm}`);
  for (const k of t.wheelSlipRatio) assert.ok(Math.abs(k) < 0.05);
  s.dispose();
});

test('repeated restarts: the powertrain resets to first gear at idle every time; nothing leaks or drifts', () => {
  const s = sim(specForHandling('nitrox'));
  const colliders = [];
  for (let r = 0; r < 12; r++) {
    s.restart(0, 0);
    const t0 = s.vehicle.powertrain.state;
    assert.equal(t0.gear, 1);
    assert.ok(Math.abs(t0.rpm - AVENTADOR_ENGINE.idleRpm) < 1);
    run(s, { accel: true }, 1.5);
    assert.ok(s.state.speedKmh > 50);
    colliders.push(s.counts().colliders);
  }
  assert.ok(Math.max(...colliders) - Math.min(...colliders) <= 6, `colliders ${colliders}`);
  assert.equal(s.vehicle.nanRecoveries, 0);
  s.dispose();
});

test('reverse: brake held at a standstill selects R; the engine drives the car backwards, capped by the reverse speed', () => {
  const s = sim(specForHandling('authentic'));
  settle(s);
  run(s, { brake: true }, 4);
  const t = s.vehicle.telemetry;
  assert.equal(t.gear, -1);
  assert.ok(s.state.speedKmh < -5 && s.state.speedKmh > -(8 * 3.6 + 3), `reverse ${s.state.speedKmh.toFixed(1)} km/h`);
  s.dispose();
});

test('powertrain spec: every number carries a provenance; profiles only retune torque, shifts and clutch', () => {
  for (const id of ['authentic', 'sport', 'nitrox']) {
    const p = powertrainForProfile(id);
    assert.deepEqual(p.transmission.ratios, AVENTADOR_TRANSMISSION.ratios, 'same gear set');
    assert.equal(p.engine.torqueCurve, AVENTADOR_ENGINE.torqueCurve, 'same curve shape');
  }
  assert.ok(AVENTADOR_ENGINE.provenance.torqueCurve.includes('published'));
});

// ---- versioning and comparison switches ---------------------------------------------
test('PH.3 results use their own physics version and keys; PH.2 records stay untouched; &drivetrain and &engineAudio parse safely', async () => {
  const { resolveHandlingParams, nvdeStorageKeys, PH3_PHYSICS_VERSION } = await import('../src/game/physicsMode.js');
  const { saveNvdeResult, readNvdeBest, readNvdeResults } = await import('../src/nvde/nvdeRules.js');
  const def = resolveHandlingParams('?physics=nvde');
  assert.equal(def.drivetrain, 'ph3');
  assert.equal(def.engineAudio, null);
  const ab = resolveHandlingParams('?physics=nvde&drivetrain=PH2&engineAudio=legacy');
  assert.equal(ab.drivetrain, 'ph2');
  assert.equal(ab.engineAudio, 'legacy');
  const bad = resolveHandlingParams('?drivetrain=warp&engineAudio=<x>');
  assert.equal(bad.drivetrain, 'ph3');
  assert.equal(bad.engineAudio, null);
  assert.deepEqual(bad.invalid.map((x) => x.param).sort(), ['drivetrain', 'engineAudio']);
  assert.notEqual(nvdeStorageKeys('nitrox', 'ph3').bestScore, nvdeStorageKeys('nitrox', 'ph2').bestScore);
  const store = new Map([[nvdeStorageKeys('nitrox', 'ph2').bestScore, '7777']]);
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  saveNvdeResult({ score: 1200 }, storage, 'nitrox', 'ph3');
  assert.equal(readNvdeBest(storage, 'nitrox', 'ph3'), 1200);
  assert.equal(readNvdeBest(storage, 'nitrox', 'ph2'), 7777, 'PH.2 best untouched');
  const rec = readNvdeResults(storage, 'nitrox', 'ph3')[0];
  assert.equal(rec.physicsVersion, PH3_PHYSICS_VERSION);
  assert.equal(rec.drivetrain, 'ph3');
  // The A/B spec really is the PH.2 force drivetrain.
  assert.equal(describeHandling(specForHandling('nitrox', null, { drivetrain: 'ph2' })).powertrain, POWERTRAIN_MODELS.PH2);
  assert.equal(describeHandling(specForHandling('nitrox')).powertrain, POWERTRAIN_MODELS.PH3);
});
