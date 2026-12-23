// NVDE PH.2: wheel solver (contact, suspension, tyres), handling profiles,
// steering controller and ramp variants. Every behavioural test runs the
// real Rapier build; assertions are about simulated behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor, laneKeepSteer } from '../src/physics/highwaySim.js';
import { quatFromEulerXYZ } from '../src/physics/highway.js';
import { suspensionForce, lateralForceCoefficient, peakSlipAngle, WHEEL_MODELS } from '../src/physics/wheelSolver.js';
import { cornerSuspension } from '../src/physics/vehicleSpec.js';
import { HANDLING_PROFILES, specForHandling, describeHandling, PH1H_REFERENCE_SPEC } from '../src/physics/handlingProfiles.js';
import { createSteering } from '../src/physics/steering.js';
import { createDrivetrain } from '../src/physics/drivetrain.js';
import { evaluateRoadAtDistanceInto as road } from '../src/core/roadSpline.js';
import { getCarById } from '../src/config/cars.js';
import { probeStudy, kerbStudy } from '../scripts/ph2-contact-study.mjs';
import { runRampScenario, RAMPS } from '../scripts/ph1h-ramp-study.mjs';

const { RAPIER } = await loadRapier();
const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const D = 180 / Math.PI;
const AUTH = specForHandling('authentic');
const NITRO = boostPowerScaleFor(getCarById('nitro-xgt'));

function sim(spec = AUTH, evalRoad = flat, rampProfile = 'smooth') {
  return createHighwaySim(RAPIER, { evalRoadInto: evalRoad, startS: 0, spec, rampProfile });
}
function settle(s, steps = 60) {
  for (let i = 0; i < steps; i++) s.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
}
function timeTo(s, kmh, keys = { accel: true }, maxSec = 40) {
  const c = {};
  for (let i = 1; i <= maxSec * 60; i++) {
    mapControls(keys, s.state.speedKmh, { boostPowerScale: NITRO }, c);
    s.step(c, [], []);
    if (s.state.speedKmh >= kmh) return i / 60;
  }
  return Infinity;
}

// ---- suspension and tyre model (pure) ----------------------------------------
test('suspension: progressive spring, bump stop only in the last of the travel, damping opposes motion', () => {
  const c = cornerSuspension(AUTH)[2];
  const atStatic = suspensionForce(c, c.staticLength, 0);
  assert.ok(Math.abs(atStatic.total - c.cornerMass * 9.81) < 1, `static force carries the corner weight (${atStatic.total.toFixed(0)} N)`);
  assert.equal(atStatic.bump, 0, 'no bump-stop force at ride height');
  // Progressive: the rate near full bump is higher than near static.
  const rate = (L) => (suspensionForce(c, L - 0.002, 0).spring - suspensionForce(c, L + 0.002, 0).spring) / 0.004;
  assert.ok(rate(c.minLength + 0.04) > rate(c.staticLength) * 1.1, 'spring rate rises with compression');
  // Bump stop engages only within bumpStopGap of full bump and keeps rising.
  assert.equal(suspensionForce(c, c.minLength + c.bumpStopGap + 0.001, 0).bump, 0);
  const b1 = suspensionForce(c, c.minLength + c.bumpStopGap / 2, 0).bump;
  const b2 = suspensionForce(c, c.minLength, 0).bump;
  const b3 = suspensionForce(c, c.minLength - 0.02, 0).bump;
  assert.ok(b1 > 0 && b2 > b1 * 2 && b3 > b2, `progressive bump stop ${b1.toFixed(0)} < ${b2.toFixed(0)} < ${b3.toFixed(0)}`);
  // Damping: compression pushes up, rebound pulls down, rebound is stiffer, digressive above the knee.
  const comp = suspensionForce(c, c.staticLength, -0.2).damper;
  const reb = suspensionForce(c, c.staticLength, 0.2).damper;
  assert.ok(comp > 0 && reb < 0 && Math.abs(reb) > comp);
  const slow = suspensionForce(c, c.staticLength, -c.damperKneeMs).damper;
  const fast = suspensionForce(c, c.staticLength, -4 * c.damperKneeMs).damper;
  assert.ok(fast < 4 * slow, 'digressive: four times the shaft speed gives less than four times the force');
  // Droop: no spring tension beyond the free length.
  assert.equal(suspensionForce(c, c.maxLength, 0).spring, 0);
});

test('tyre curve: linear at small slip, peaks, then falls off gently', () => {
  const pk = peakSlipAngle();
  assert.ok(pk > 0.08 && pk < 0.2, `peak slip ${(pk * D).toFixed(1)}°`);
  assert.ok(Math.abs(lateralForceCoefficient(pk) - 1) < 1e-9);
  assert.ok(lateralForceCoefficient(0.01) < lateralForceCoefficient(0.05));
  assert.ok(lateralForceCoefficient(0.5) < 1 && lateralForceCoefficient(0.5) >= 0.8 - 1e-9, 'a sliding tyre keeps 80 % of its peak grip');
  assert.equal(lateralForceCoefficient(-0.05), -lateralForceCoefficient(0.05));
});

// ---- contact -------------------------------------------------------------------
test('contact: the tyre-sized sweep never misses the road where single rays fall through vertex rows', () => {
  const p = probeStudy(RAPIER);
  assert.ok(p.probes >= 4000);
  assert.ok(p.singleRayMisses > 0, 'the PH.1 single-ray miss is reproduced (baseline)');
  assert.ok(p.singleRayMissRowsM.every((s) => Math.abs(s / 6 - Math.round(s / 6)) < 1e-9), 'all single-ray misses sit on 6 m vertex rows');
  assert.equal(p.cylinderSweepMisses, 0, 'zero misses with the PH.2 contact');
  assert.ok(p.cylinderSurfaceHeightErrorMaxM < 0.005, 'the sweep finds the real surface height');
});

test('contact: 2 km at 290 km/h on the real highway keeps every wheel on the asphalt', () => {
  const s = sim(AUTH, road);
  s.restart(300, 0);
  const f = {};
  road(f, 300);
  const n = Math.hypot(f.dxds, f.dyds, 1);
  s.vehicle.body.setLinvel({ x: (f.dxds / n) * 80.5, y: (f.dyds / n) * 80.5, z: (-1 / n) * 80.5 }, true);
  const c = { throttle: 0, brake: 0, steer: 0 };
  let lost = 0;
  let checked = 0;
  for (let i = 0; i < 1500; i++) {
    c.throttle = s.state.speedKmh < 290 ? 1 : 0;
    c.steer = laneKeepSteer(s, 0, road);
    s.step(c, [], []);
    if (i < 30) continue;
    for (let k = 0; k < 4; k++) { checked += 1; if (!s.vehicle.telemetry.wheelInContact[k]) lost += 1; }
  }
  assert.ok(checked > 5000);
  assert.equal(lost, 0);
  assert.equal(s.vehicle.wheels.stats.misses, 0);
  s.dispose();
});

test('contact: a kerb is climbed over the tyre shoulder: smaller per-step load jump than the PH.1 ray wheel', () => {
  const ref = kerbStudy(RAPIER, 'ref', PH1H_REFERENCE_SPEC);
  const ph2 = kerbStudy(RAPIER, 'ph2', AUTH);
  assert.ok(ref.reachedKerb && ph2.reachedKerb);
  assert.ok(ph2.peakWheelLoadJumpNPerStep < ref.peakWheelLoadJumpNPerStep, `${ph2.peakWheelLoadJumpNPerStep} N < ${ref.peakWheelLoadJumpNPerStep} N`);
  assert.ok(ph2.peakVerticalAccelG < 0.5);
});

test('contact: a wheel half over a ramp edge still finds the deck (partial contact)', () => {
  const s = sim(AUTH, flat, 'classic');
  const obstacles = [{ key: 'R', kind: 'launch', s: 10, laneX: 0, halfWidth: 2.7, halfLen: 8, height: 3.0, triggered: false }];
  s.highway.syncObstacles(obstacles, 0);
  s.physics.refreshQueries();
  // Put the car with its left wheels' centre lines 5 cm outside the ramp edge,
  // front axle over the deck's low end (deck ~0.22 m high, 1 m into the ramp).
  const w = s.vehicle.wheels.wheels;
  s.vehicle.reset({ position: { x: 2.7 + 0.05 - w[0].x, y: 0.25, z: -3 - w[0].z }, yaw: 0 });
  const probe = s.vehicle.wheels.probe();
  assert.equal(probe[0].inContact, true);
  assert.equal(probe[0].mode, 'shape', 'found by the tyre sweep (a centre ray would hit the road below)');
  s.dispose();
});

// ---- statics, symmetry, stability --------------------------------------------
test('at rest every profile carries its weight 43/57 at ride height, level, on the PH.2 solver', () => {
  for (const id of ['authentic', 'sport', 'nitrox']) {
    const spec = specForHandling(id);
    const s = sim(spec);
    settle(s, 120);
    const t = s.vehicle.telemetry;
    const L = Array.from(t.wheelLoadN);
    const total = L.reduce((a, b) => a + b, 0);
    assert.equal(s.vehicle.wheelModel, WHEEL_MODELS.PH2);
    assert.ok(Math.abs(total / (spec.massKg * 9.81) - 1) < 0.02, `${id}: total ${total.toFixed(0)} N`);
    assert.ok(Math.abs((L[0] + L[1]) / total - spec.frontWeightShare) < 0.01, `${id}: front share`);
    assert.ok(Math.abs(t.roll) < 0.002 && Math.abs(t.pitch) < 0.003);
    s.dispose();
  }
});

test('straight-line launch is symmetric: no yaw or lateral drift (left and right wheels solved together)', () => {
  const s = sim(specForHandling('nitrox'));
  settle(s);
  timeTo(s, 300);
  assert.ok(Math.abs(s.vehicle.telemetry.yaw) < 0.01, `yaw ${(s.vehicle.telemetry.yaw * D).toFixed(2)}°`);
  assert.ok(Math.abs(s.state.laneX) < 1.0, `lane drift ${s.state.laneX.toFixed(2)} m`);
  s.dispose();
});

test('anti-roll bars: a front-heavy bar takes a larger share of the cornering roll moment at the front', () => {
  const s = sim(AUTH);
  settle(s);
  s.vehicle.body.setLinvel({ x: 0, y: 0, z: -25 }, true);
  const c = { throttle: 0.3, brake: 0, steer: 0.6 };
  for (let i = 0; i < 90; i++) s.step(c, [], []);
  const w = s.vehicle.wheels.wheels;
  const front = Math.abs(w[0].antiRollN);
  const rear = Math.abs(w[2].antiRollN);
  assert.ok(front > 50 && rear > 0, `bars active (front ${front.toFixed(0)} N, rear ${rear.toFixed(0)} N)`);
  assert.ok(front > rear, 'front bar stiffer in roll');
  // Outer wheels (left in a right-hand turn) carry more load.
  assert.ok(w[0].loadN > w[1].loadN && w[2].loadN > w[3].loadN);
  s.dispose();
});

test('repeated landings and 3 simulated minutes of mixed driving stay finite, bounded and recover', () => {
  const s = sim(AUTH, road, 'smooth');
  s.restart(0, 0);
  const obstacles = [];
  for (let k = 0; k < 6; k++) obstacles.push({ key: `R${k}`, kind: 'launch', s: 120 + k * 260, laneX: 0, halfWidth: 2.7, halfLen: 8, height: 3.0, triggered: false });
  const c = { throttle: 1, brake: 0, steer: 0 };
  let landings = 0;
  for (let i = 0; i < 60 * 180; i++) {
    c.throttle = s.state.speedKmh < 150 ? 1 : 0;
    c.brake = i % 900 > 840 ? 1 : 0;
    c.steer = laneKeepSteer(s, 0, road);
    s.step(c, obstacles, []);
    landings += s.events.filter((e) => e.type === 'landing').length;
    assert.ok(Number.isFinite(s.state.carS) && Number.isFinite(s.state.speedMs));
  }
  assert.ok(landings >= 4, `${landings} landings`);
  assert.equal(s.vehicle.nanRecoveries, 0);
  assert.ok(Math.abs(s.state.laneX) < 20);
  s.dispose();
});

test('collision: 200 km/h into the guardrail stops sideways without tunnelling or NaN', () => {
  const s = sim(AUTH);
  settle(s);
  const yaw = -0.35;
  s.vehicle.body.setRotation(quatFromEulerXYZ(0, yaw, 0), true);
  s.vehicle.body.setLinvel({ x: -Math.sin(yaw) * 55.5, y: 0, z: -Math.cos(yaw) * 55.5 }, true);
  let hit = false;
  for (let i = 0; i < 180; i++) {
    s.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
    if (s.events.some((e) => e.type === 'collision' && e.kind === 'rail')) hit = true;
    assert.ok(s.state.laneX < 19.62 + 1.2, 'never passes through the rail');
  }
  assert.ok(hit);
  assert.equal(s.vehicle.nanRecoveries, 0);
  s.dispose();
});

test('restarts and streaming keep physics resources bounded (no collider or body growth)', () => {
  const s = sim(AUTH, road);
  const counts = [];
  for (let r = 0; r < 12; r++) {
    s.restart(r * 500, 0);
    s.vehicle.body.setLinvel({ x: 0, y: 0, z: -60 }, true);
    for (let i = 0; i < 240; i++) s.step({ throttle: 1, brake: 0, steer: laneKeepSteer(s, 0, road) }, [], []);
    counts.push(s.counts().colliders);
  }
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 6, `colliders ${counts.join(',')}`);
  s.dispose();
});

// ---- profiles: acceleration and response -----------------------------------
test('acceleration: NitroX > Sport > Authentic, Authentic ≈ the published 0-100 km/h; displayed speed is the physical speed', () => {
  const t = {};
  for (const id of ['authentic', 'sport', 'nitrox']) {
    const s = sim(specForHandling(id));
    settle(s, 30);
    t[id] = timeTo(s, 100);
    // HUD speed comes from the chassis forward velocity, never scaled.
    const v = s.vehicle.body.linvel();
    assert.ok(Math.abs(Math.hypot(v.x, v.z) * 3.6 - s.state.speedKmh) < 1.5);
    s.dispose();
  }
  assert.ok(t.nitrox < t.sport && t.sport < t.authentic, JSON.stringify(t));
  assert.ok(t.authentic > 2.5 && t.authentic < 3.2, `authentic 0-100 ${t.authentic.toFixed(2)} s`);
  assert.ok(t.nitrox < 2.0, `nitrox 0-100 ${t.nitrox.toFixed(2)} s`);
});

test('throttle response: drive force within one step of the key, no added input delay', () => {
  const s = sim(specForHandling('nitrox'));
  settle(s);
  s.vehicle.body.setLinvel({ x: 0, y: 0, z: -100 / 3.6 }, true);
  for (let i = 0; i < 30; i++) s.step({ throttle: Math.max(0, (100 - s.state.speedKmh) / 3), brake: 0, steer: 0 }, [], []);
  const v0 = s.state.speedMs;
  const c = {};
  mapControls({ accel: true }, s.state.speedKmh, {}, c);
  s.step(c, [], []);
  s.step(c, [], []);
  const a = (s.state.speedMs - v0) * 30 / 9.81;
  assert.ok(a > 0.4, `accel after two steps ${a.toFixed(2)} g`);
  s.dispose();
});

test('top speed: power fades at the profile limit (no speed is written), nitro raises it', () => {
  const d = createDrivetrain(specForHandling('nitrox'));
  const wheels = [true, true, false, false].map((front) => ({ front, load: 5000, gripMu: 1.6, inContact: true }));
  const out = { drive: new Float64Array(4), brake: new Float64Array(4) };
  d.update({ throttle: 1 }, 80, wheels, out);
  assert.ok(out.drive.reduce((a, b) => a + b, 0) > 0);
  d.update({ throttle: 1 }, 355 / 3.6 + 0.01, wheels, out);
  assert.equal(out.drive.reduce((a, b) => a + b, 0), 0, 'no drive at the top speed');
  d.update({ throttle: 1, powerScale: NITRO }, 355 / 3.6 + 0.01, wheels, out);
  assert.ok(out.drive.reduce((a, b) => a + b, 0) > 0, 'nitro continues to the boost top speed');
});

test('handbrake: the rear axle is decoupled and locks, so a drift is possible even with throttle held', () => {
  const s = sim(AUTH);
  settle(s);
  s.vehicle.body.setLinvel({ x: 0, y: 0, z: -80 / 3.6 }, true);
  let maxYaw = 0;
  for (let i = 0; i < 60; i++) {
    s.step({ throttle: 1, brake: 0, steer: -1, handbrake: 1 }, [], []);
    maxYaw = Math.max(maxYaw, Math.abs(s.vehicle.telemetry.yaw));
  }
  assert.ok(maxYaw > 25 / D, `yaw ${(maxYaw * D).toFixed(0)}°`);
  s.dispose();
});

// ---- steering ------------------------------------------------------------------
test('steering controller: digital input ramps progressively, returns faster, assisted lock is capped at speed', () => {
  const direct = createSteering(specForHandling('authentic', 'direct'));
  const assisted = createSteering(specForHandling('authentic', 'assisted'));
  // Progressive: one step is a fraction of full lock; the request grows over the rise time.
  direct.update(1, 5, 1 / 60);
  assert.ok(direct.request > 0 && direct.request < 1);
  for (let i = 0; i < 30; i++) direct.update(1, 5, 1 / 60);
  assert.ok(Math.abs(direct.request - 1) < 1e-9);
  // Slower rise at high speed.
  const hs = createSteering(specForHandling('authentic', 'direct'));
  hs.update(1, 80, 1 / 60);
  const ls = createSteering(specForHandling('authentic', 'direct'));
  ls.update(1, 5, 1 / 60);
  assert.ok(hs.request < ls.request);
  // Assisted: capped lock at speed (120 km/h), uncapped while the rear slides (drifts).
  assert.ok(assisted.maxAngleAt(33) < direct.maxAngleAt(33) * 0.6, `${assisted.maxAngleAt(33)} vs ${direct.maxAngleAt(33)}`);
  assert.equal(assisted.maxAngleAt(33, 0.3), direct.baseAngleAt(33));
  // Analogue input is progressive (gamepad).
  const g = createSteering(specForHandling('authentic', 'direct'));
  for (let i = 0; i < 60; i++) g.update(0.5, 5, 1 / 60);
  assert.ok(g.request < 0.5 && g.request > 0.2);
  // Low speed keeps the full lock.
  assert.ok(Math.abs(direct.maxAngleAt(0) - 0.58) < 1e-9);
});

test('steering stability: a 0.25 s key tap at 290 km/h never spins any profile and stays within the tyre limit', () => {
  for (const id of ['authentic', 'sport', 'nitrox']) {
    for (const mode of ['direct', 'assisted']) {
      const spec = specForHandling(id, mode);
      const s = sim(spec);
      settle(s, 30);
      s.vehicle.body.setLinvel({ x: 0, y: 0, z: -290 / 3.6 }, true);
      let maxYaw = 0;
      for (let i = 0; i < 120; i++) {
        s.step({ throttle: Math.max(0, Math.min(1, (290 - s.state.speedKmh) / 3)), brake: 0, steer: i < 15 ? 1 : 0 }, [], []);
        maxYaw = Math.max(maxYaw, Math.abs(s.vehicle.telemetry.yaw));
      }
      assert.ok(maxYaw < 10 / D, `${id}/${mode}: heading ${(maxYaw * D).toFixed(1)}°`);
      s.dispose();
    }
  }
});

// ---- ramps -------------------------------------------------------------------------
test('ramps: the smooth lead-in launches a full-width jump level (no nose strike), on every profile', () => {
  for (const id of ['authentic', 'sport', 'nitrox']) {
    const r = runRampScenario(RAPIER, { name: id, ramp: RAMPS.launch, lane: 0, kmh: 120, spec: specForHandling(id), rampProfile: 'smooth' });
    assert.ok(Math.abs(r.cumulativeRollDeg) < 4, `${id}: roll ${r.cumulativeRollDeg}°`);
    assert.ok(r.airtimeSec > 1.2, `${id}: airtime ${r.airtimeSec}`);
    assert.ok(r.finalState.upright);
  }
});

test('ramps: left and right one-sided hits mirror each other on the PH.2 solver', () => {
  // Away from roll-over thresholds (where tiny contact differences decide the
  // outcome, see the PH.2 report) the two sides agree.
  for (const kmh of [20, 40]) {
    const L = runRampScenario(RAPIER, { name: 'L', ramp: RAMPS.launch, lane: 3.0, kmh, spec: AUTH, rampProfile: 'flared' });
    const R = runRampScenario(RAPIER, { name: 'R', ramp: RAMPS.launch, lane: -3.0, kmh, spec: AUTH, rampProfile: 'flared' });
    assert.ok(Math.abs(L.maxRollDeg - R.maxRollDeg) < 3, `${kmh} km/h: ${L.maxRollDeg} vs ${R.maxRollDeg}`);
    assert.ok(Math.sign(L.cumulativeRollDeg) === -Math.sign(R.cumulativeRollDeg), 'opposite roll directions');
  }
});

test('ramps: a flared ramp holds a one-sided 20 km/h hit below the roll-over angle; a wide ramp turns lane 3 into a full-width jump', () => {
  const flared = runRampScenario(RAPIER, { name: 'f', ramp: RAMPS.launch, lane: 3.0, kmh: 20, spec: AUTH, rampProfile: 'flared' });
  assert.ok(flared.maxRollDeg < 50 && flared.finalState.upright, `flared max roll ${flared.maxRollDeg}°`);
  const wide = runRampScenario(RAPIER, { name: 'w', ramp: { ...RAMPS.launch, width: 5.4 * 1.6 }, lane: 3.0, kmh: 60, spec: AUTH, rampProfile: 'wide' });
  assert.ok(wide.maxRollDeg < 5 && wide.airtimeSec > 0.8, `wide roll ${wide.maxRollDeg}°`);
});

test('profiles are described for the overlay and keep the PH.1H car available as the A/B reference', () => {
  for (const id of Object.keys(HANDLING_PROFILES)) {
    const d = describeHandling(specForHandling(id));
    assert.equal(d.profile, id);
    assert.equal(d.wheelModel, WHEEL_MODELS.PH2);
  }
  assert.equal(describeHandling(PH1H_REFERENCE_SPEC).wheelModel, WHEEL_MODELS.RAPIER_PH1);
  assert.equal(specForHandling('nonsense').profile, 'nitrox', 'unknown ids fall back to the founder-chosen default');
  assert.equal(specForHandling().profile, 'nitrox');
  assert.equal(specForHandling('sport', 'direct').steering.mode, 'direct');
  assert.equal(specForHandling('authentic', null, { steerAssistG: 0.9 }).steering.lateralLimitG, 0.9);
});
