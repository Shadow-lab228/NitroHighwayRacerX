// NVDE PH.4: all five cars on NVDE, and a rev limiter that holds.
// Pure model tests plus behavioural runs on the real Rapier build.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor, laneKeepSteer } from '../src/physics/highwaySim.js';
import { createEngine, RAD_PER_RPM } from '../src/physics/engine.js';
import { createPowertrain } from '../src/physics/powertrain.js';
import { evaluateRoadAtDistanceInto as road } from '../src/core/roadSpline.js';
import { PROFILE, phaseAt, profileKeys } from '../src/game/benchmark.js';
import {
  specForHandling, describeHandling, HANDLING_PROFILES, HANDLING_PROFILES_BY_CAR, NVDE_SUPPORTED_CAR_IDS, isNvdeCarSupported,
} from '../src/physics/handlingProfiles.js';
import { PH4_CARS } from '../src/physics/vehicleCatalog.js';
import { CAR_ROSTER, getCarById } from '../src/config/cars.js';
import { NVDE_CAR_IDS, isNvdeCar, nvdeStorageKeys, PH4_PHYSICS_VERSION, PH3_PHYSICS_VERSION } from '../src/game/physicsMode.js';
import { saveNvdeResult, readNvdeBest } from '../src/nvde/nvdeRules.js';
import { runRampScenario, RAMPS } from '../scripts/ph1h-ramp-study.mjs';

const { RAPIER } = await loadRapier();
const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const PROFILES = ['authentic', 'sport', 'nitrox'];
const OTHER_CARS = ['apex-rs', 'viper-gtr', 'solaris-v10', 'hyperion-450'];
const D = 180 / Math.PI;
const flatSim = (spec) => createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec, rampProfile: 'smooth' });
function settle(s, n = 30) {
  for (let i = 0; i < n; i++) s.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
}

// ---- roster ----------------------------------------------------------------------------
test('roster: every game car has an NVDE setup, and the default game keeps the same list', () => {
  const roster = CAR_ROSTER.map((c) => c.id).sort();
  assert.deepEqual([...NVDE_SUPPORTED_CAR_IDS].sort(), roster);
  assert.deepEqual([...NVDE_CAR_IDS].sort(), roster);
  for (const id of roster) {
    assert.ok(isNvdeCar(id) && isNvdeCarSupported(id), id);
    for (const p of PROFILES) assert.equal(specForHandling(p, null, { car: id }).id, id);
  }
  assert.ok(!isNvdeCar('not-a-car'));
  // The Aventador's PH.3 profiles are the very same objects (unchanged).
  assert.equal(HANDLING_PROFILES_BY_CAR['nitro-xgt'], HANDLING_PROFILES);
  assert.equal(specForHandling('nitrox'), HANDLING_PROFILES.nitrox.spec);
  assert.equal(specForHandling('nitrox', null, { car: 'unknown' }), HANDLING_PROFILES.nitrox.spec);
});

test('cars: each car is its own machine (layout, engine, gearbox, mass), every number carries a provenance', () => {
  const sig = new Set();
  for (const id of OTHER_CARS) {
    const a = describeHandling(specForHandling('authentic', null, { car: id }));
    sig.add(`${a.layout}/${a.limiterRpm}/${a.gearCount}/${a.massKg}/${a.peakPowerKw}`);
    assert.equal(a.layout, 'RWD');
    assert.ok(PH4_CARS[id].character.length > 20);
  }
  sig.add('AWD/8500/7/1575/515');
  assert.equal(sig.size, 5);
  // Published figures where Porsche publishes them.
  const gt3 = specForHandling('authentic', null, { car: 'apex-rs' });
  assert.deepEqual([...gt3.transmission.ratios], [3.75, 2.38, 1.72, 1.34, 1.11, 0.96, 0.84]);
  assert.equal(gt3.transmission.finalDrive, 4.19);
  assert.equal(gt3.massKg, 1435);
  assert.equal(gt3.engine.limiterRpm, 9000);
  // Peak power of the Authentic engines (within 2 %).
  const kw = { 'apex-rs': 375, 'solaris-v10': 419, 'hyperion-450': 736 };
  for (const [id, want] of Object.entries(kw)) {
    const got = describeHandling(specForHandling('authentic', null, { car: id })).peakPowerKw;
    assert.ok(Math.abs(got - want) / want < 0.02, `${id}: ${got} kW vs ${want}`);
  }
  // The Chevelle's restomod gearbox is Sport / NitroX only.
  assert.equal(specForHandling('authentic', null, { car: 'viper-gtr' }).transmission.ratios.length, 4);
  assert.equal(specForHandling('nitrox', null, { car: 'viper-gtr' }).transmission.ratios.length, 6);
});

test('gearing: in Sport and NitroX every car can reach its nitro top speed below the limiter', () => {
  for (const id of OTHER_CARS) {
    for (const p of ['sport', 'nitrox']) {
      const s = specForHandling(p, null, { car: id });
      const t = s.transmission;
      const top = t.ratios[t.ratios.length - 1] * t.finalDrive;
      const kmh = ((s.engine.limiterRpm * RAD_PER_RPM) / top) * s.wheels.radiusRear * 3.6;
      assert.ok(kmh >= s.drivetrain.boostTopSpeedKmh, `${id}/${p}: ${kmh.toFixed(0)} km/h at the limiter`);
      // The clutch holds the tuned torque with nitro.
      const peak = Math.max(...s.engine.torqueCurve.map(([, nm]) => nm)) + (s.engine.electric?.torqueNm ?? 0);
      assert.ok(t.clutch.maxTorqueNm >= peak * s.engine.torqueScale * boostPowerScaleFor(getCarById(id)), `${id}/${p}: clutch`);
    }
  }
});

// ---- rev limiter -----------------------------------------------------------------------
test('rev limiter (engine): huge free-revving torque cannot carry the crank past the limit inside a step', () => {
  const e = createEngine({ ...specForHandling('nitrox').engine, torqueScale: 6, inertiaKgM2: 0.08 });
  e.setDemand(1, 0, 3);
  let max = 0;
  for (let i = 0; i < 600; i++) {
    e.updateControls(1 / 60, 0);
    for (let k = 0; k < 4; k++) e.integrate(0, 1 / 240);
    max = Math.max(max, e.state.rpm);
  }
  assert.ok(max <= e.def.limiterRpm + 1e-6, `${max}`);
});

test('rev limiter (clutch): wheels spun past the limiter speed slip the clutch instead of dragging the engine over', () => {
  const spec = specForHandling('nitrox');
  const pt = createPowertrain(spec);
  const wheels = [0, 1, 2, 3].map((i) => ({ omega: 0, radius: i < 2 ? spec.wheels.radiusFront : spec.wheels.radiusRear, slipRatio: 0, slipAngle: 0, fMaxLongN: 0, inContact: true }));
  const wheelIn = wheels.map((w, i) => ({ front: i < 2, load: 4000, gripMu: 1.6, inContact: true }));
  // Cruise in 2nd near the limiter with the clutch locked.
  const v = 40;
  for (const w of wheels) w.omega = v / w.radius;
  pt.syncToRolling(wheels);
  assert.ok(pt.state.clutchLocked);
  // A kerb spins one rear wheel far past the limiter speed.
  const g = pt.transmission.totalRatio(pt.state.gear);
  wheels[2].omega = (2 * spec.engine.limiterRpm * RAD_PER_RPM) / g;
  wheels[3].omega = wheels[2].omega;
  pt.preSolve({ throttle: 1, brake: 0, handbrake: 0, powerScale: 1 }, v, wheelIn, wheels, 1 / 60);
  pt.postSolve(wheels, 1 / 60);
  assert.ok(pt.state.rpm <= spec.engine.limiterRpm + 1e-6, `${pt.state.rpm}`);
  assert.equal(pt.state.clutchLocked, false);
  assert.ok(pt.state.overspeedUnlocks >= 1);
});

// The game's benchmark drive (normal driving, nitro, slalom, braking, ramp
// approach) on the real road with the game's ramps: the engine never reads
// above the limiter, for every car and profile.
const CYCLE = 2640;
const ITEMS = [['launch', 315, 5.4, 16, 3.0, -4.5], ['mega', 1010, 9.6, 34, 7.8, 9.0], ['launch', 1610, 5.4, 16, 3.0, 13.2], ['mega', 2325, 9.6, 34, 7.8, -9.0]];
function obstaclesNear(s) {
  const base = Math.floor(s / CYCLE) * CYCLE;
  const out = [];
  for (const b of [base - CYCLE, base, base + CYCLE]) for (const [kind, z, w, l, h, lane] of ITEMS) out.push({ key: `${kind}@${b + z}`, kind, s: b + z, laneX: lane, halfWidth: w / 2, halfLen: l / 2, height: h, triggered: false });
  return out;
}
function benchmarkDrive(spec, carId, seconds) {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, spec, rampProfile: 'smooth' });
  const nitro = boostPowerScaleFor(getCarById(carId));
  const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  let obstacles = obstaclesNear(0);
  let maxRpm = 0;
  let above = 0;
  let nonFinite = 0;
  let stuck = 0;
  for (let i = 0; i < seconds * 60; i++) {
    const t = (i / 60) % 70;
    const ph = phaseAt(t, 70);
    const next = obstacles.filter((o) => o.s - sim.state.carS > 25).sort((a, b) => a.s - b.s)[0];
    const k = profileKeys(ph, t, { speedKmh: sim.state.speedKmh, laneX: sim.state.laneX, rampLaneX: next ? next.laneX : null });
    mapControls({ accel: k.accel, brake: k.brake, boost: k.nitro }, sim.state.speedKmh, { boostPowerScale: nitro }, c);
    const lane = ph?.input === 'ramp' && next ? next.laneX : ph?.input === 'slalom' ? (t % 2.4 < 1.2 ? -4 : 4) : 0;
    c.steer = laneKeepSteer(sim, lane, road);
    stuck = Math.abs(sim.state.speedKmh) < 5 && i > 600 ? stuck + 1 : 0;
    if (stuck > 180) {
      sim.recover('manual');
      stuck = 0;
    }
    if (i % 120 === 0) obstacles = obstaclesNear(sim.state.carS);
    sim.step(c, obstacles, []);
    const rpm = sim.vehicle.telemetry.engineRpm;
    if (!Number.isFinite(rpm)) nonFinite += 1;
    if (rpm > maxRpm) maxRpm = rpm;
    if (rpm > spec.engine.limiterRpm + 0.5) above += 1;
  }
  const out = { maxRpm, above, nonFinite, limiter: spec.engine.limiterRpm, km: sim.state.distanceM / 1000 };
  sim.dispose();
  return out;
}

test('rev limiter (integrated): 70 s of the benchmark drive never shows the engine above the limiter, any car or profile', () => {
  for (const id of NVDE_SUPPORTED_CAR_IDS) {
    for (const p of PROFILES) {
      const r = benchmarkDrive(specForHandling(p, null, { car: id }), id, 70);
      assert.equal(r.nonFinite, 0, `${id}/${p}: non-finite rpm`);
      assert.equal(r.above, 0, `${id}/${p}: ${r.above} steps above ${r.limiter} (max ${r.maxRpm.toFixed(0)})`);
      assert.ok(r.maxRpm > r.limiter * 0.85, `${id}/${p}: reached ${r.maxRpm.toFixed(0)} rpm`);
      assert.ok(r.km > 1.0, `${id}/${p}: only ${r.km.toFixed(2)} km`);
    }
  }
});

// ---- behaviour -------------------------------------------------------------------------
function accel(spec, carId, kmh, maxSec = 30) {
  const s = flatSim(spec);
  settle(s);
  const c = {};
  let t = Infinity;
  for (let i = 1; i <= maxSec * 60; i++) {
    mapControls({ accel: true }, s.state.speedKmh, { boostPowerScale: boostPowerScaleFor(getCarById(carId)) }, c);
    c.steer = laneKeepSteer(s, 0, flat);
    s.step(c, [], []);
    if (s.state.speedKmh >= kmh) {
      t = i / 60;
      break;
    }
  }
  s.dispose();
  return t;
}

test('performance: each car gets quicker from Authentic to Sport to NitroX, and Authentic is near the real car', () => {
  const real0to100 = { 'apex-rs': [3.2, 4.0], 'viper-gtr': [5.5, 7.5], 'solaris-v10': [3.2, 4.3], 'hyperion-450': [2.5, 3.2] };
  for (const id of OTHER_CARS) {
    const t = PROFILES.map((p) => accel(specForHandling(p, null, { car: id }), id, 100));
    assert.ok(t[0] > t[1] && t[1] > t[2], `${id}: ${t.join(' / ')}`);
    const [lo, hi] = real0to100[id];
    assert.ok(t[0] >= lo && t[0] <= hi, `${id} authentic 0-100 ${t[0]} s`);
  }
});

test('stability: full throttle with hands off the wheel never spins a car with stability control (8 s on the road)', () => {
  for (const id of NVDE_SUPPORTED_CAR_IDS) {
    for (const p of PROFILES) {
      const spec = specForHandling(p, null, { car: id });
      const s = flatSim(spec);
      settle(s);
      const c = {};
      let maxYaw = 0;
      for (let i = 0; i < 8 * 60; i++) {
        mapControls({ accel: true }, s.state.speedKmh, { boostPowerScale: 1 }, c);
        c.steer = 0;
        s.step(c, [], []);
        if (Math.abs(s.state.laneX) > 14) break;
        maxYaw = Math.max(maxYaw, Math.abs(s.vehicle.body.angvel().y));
      }
      assert.ok(maxYaw < 0.35, `${id}/${p}: yaw rate ${maxYaw.toFixed(2)} rad/s`);
      s.dispose();
    }
  }
});

test('stability: a 0.25 s key tap at 250 km/h never spins any car (Sport and NitroX, assisted steering)', () => {
  for (const id of OTHER_CARS) {
    for (const p of ['sport', 'nitrox']) {
      const s = flatSim(specForHandling(p, null, { car: id }));
      settle(s);
      s.vehicle.body.setLinvel({ x: 0, y: 0, z: -250 / 3.6 }, true);
      let maxYaw = 0;
      for (let i = 0; i < 120; i++) {
        s.step({ throttle: Math.max(0, Math.min(1, (250 - s.state.speedKmh) / 3)), brake: 0, steer: i < 15 ? 1 : 0 }, [], []);
        maxYaw = Math.max(maxYaw, Math.abs(s.vehicle.telemetry.yaw));
      }
      assert.ok(maxYaw < 12 / D, `${id}/${p}: heading ${(maxYaw * D).toFixed(1)}°`);
      s.dispose();
    }
  }
});

test('ramps: the smooth lead-in launches every car level on every profile', () => {
  for (const id of OTHER_CARS) {
    for (const p of PROFILES) {
      const r = runRampScenario(RAPIER, { name: `${id}/${p}`, ramp: RAMPS.launch, lane: 0, kmh: 120, spec: specForHandling(p, null, { car: id }), rampProfile: 'smooth' });
      assert.ok(Math.abs(r.cumulativeRollDeg) < 4.5, `${id}/${p}: roll ${r.cumulativeRollDeg}°`);
      assert.ok(r.airtimeSec > 1.2, `${id}/${p}: airtime ${r.airtimeSec}`);
      assert.ok(r.finalState.upright, `${id}/${p}: not upright`);
    }
  }
});

test('engine options: the P1 GTR turbo builds boost with lag and its motor fills the gap at once', () => {
  const spec = specForHandling('authentic', null, { car: 'hyperion-450' });
  const e = createEngine(spec.engine);
  e.setOmega(4500 * RAD_PER_RPM);
  e.setDemand(1, 0, 1);
  e.updateControls(1 / 60, 0);
  const t0 = e.torqueAt(4500);
  assert.ok(e.state.boost < 0.2, `boost ${e.state.boost}`);
  assert.ok(e.motorTorque(4500) > 200);
  for (let i = 0; i < 60; i++) {
    e.updateControls(1 / 60, 0);
    e.setOmega(4500 * RAD_PER_RPM);
  }
  assert.ok(e.state.boost > 0.9, `boost ${e.state.boost}`);
  assert.ok(e.torqueAt(4500) > t0 * 1.5);
  // A naturally aspirated engine is untouched by the option code.
  const na = createEngine(specForHandling('authentic', null, { car: 'solaris-v10' }).engine);
  assert.equal(na.state.boost, 1);
  assert.equal(na.motorTorque(5000), 0);
});

test('records: results are kept per car and profile under PH.4 keys; old calls keep their PH.3 keys', () => {
  const k1 = nvdeStorageKeys('nitrox', 'ph3', 'apex-rs');
  const k2 = nvdeStorageKeys('nitrox', 'ph3', 'hyperion-450');
  assert.notEqual(k1.bestScore, k2.bestScore);
  assert.match(k1.bestScore, /^nhrx_nvde_ph4_nitrox_apex-rs_best$/);
  assert.equal(nvdeStorageKeys('nitrox', 'ph3').bestScore, 'nhrx_nvde_ph3_nitrox_best');
  assert.equal(nvdeStorageKeys('nitrox', 'ph3', 'bogus').bestScore, 'nhrx_nvde_ph3_nitrox_best');
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const rec = saveNvdeResult({ car: 'apex-rs', score: 1234 }, storage, 'nitrox', 'ph3', 'apex-rs');
  assert.equal(rec.physicsVersion, PH4_PHYSICS_VERSION);
  assert.equal(readNvdeBest(storage, 'nitrox', 'ph3', 'apex-rs'), 1234);
  assert.equal(readNvdeBest(storage, 'nitrox', 'ph3', 'hyperion-450'), 0);
  assert.equal(saveNvdeResult({ score: 1 }, storage, 'nitrox', 'ph3').physicsVersion, PH3_PHYSICS_VERSION);
});
