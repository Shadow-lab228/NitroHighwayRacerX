// NVDE PH.0: the Aventador prototype on the proving ground. Every assertion
// here is about simulated motion produced by Rapier + NVDE, with tolerances.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadRapier } from '../src/physics/rapierLoader.js';
import { createPhysicsWorld } from '../src/physics/physicsWorld.js';
import { createVehicle } from '../src/physics/vehicle.js';
import { buildTestTrack, zoneSpawn, trackLayout, terrainHeight } from '../src/physics/testTrack.js';
import { AVENTADOR_SPEC, centreOfMass } from '../src/physics/vehicleSpec.js';
import { GRAVITY_MS2 } from '../src/physics/units.js';
import { TELEMETRY_FIELDS, unsupportedTelemetryFields } from '../src/physics/telemetry.js';
import { encodeVehicleState, applyVehicleState, isValidVehicleState, LEADERBOARD_ELIGIBLE, PHYSICS_VERSION } from '../src/physics/netState.js';

const { RAPIER } = await loadRapier();
const DEG = Math.PI / 180;

function setup(zone = 'straight', opts = {}) {
  const physics = createPhysicsWorld(RAPIER);
  const track = buildTestTrack(physics);
  const sp = zoneSpawn(zone);
  const car = createVehicle(physics, { position: sp.position, yaw: sp.yaw, ...opts });
  return { physics, track, car, t: car.telemetry };
}

/** Cruise at targetKmh (throttle on/off) for `seconds`, calling onStep after every step. */
function drive({ physics, car, t }, targetKmh, seconds, onStep, steer = 0) {
  const n = Math.round(seconds * 60);
  for (let i = 0; i < n; i++) {
    car.setInput(t.speedKmh < targetKmh ? 1 : 0, 0, steer);
    physics.stepOnce(car.preStep, car.postStep);
    if (onStep && onStep(i) === false) break;
  }
}

function settle(s, seconds = 1) {
  for (let i = 0; i < seconds * 60; i++) {
    s.car.setInput(0, 0, 0);
    s.physics.stepOnce(s.car.preStep, s.car.postStep);
  }
}

test('the chassis is a genuine dynamic rigid body with the specified mass and centre of mass', () => {
  const s = setup();
  s.physics.stepOnce(s.car.preStep, s.car.postStep); // mass properties are finalised by the first step
  assert.ok(s.car.body.isDynamic());
  assert.ok(Math.abs(s.car.body.mass() - AVENTADOR_SPEC.massKg) < 1e-3);
  const com = s.car.body.localCom();
  const expected = centreOfMass();
  for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(com[k] - expected[k]) < 1e-4, `CoM ${k}`);
  assert.equal(s.car.chassisColliders.length, AVENTADOR_SPEC.colliders.length, 'simplified compound collider, not the visual mesh');
  s.physics.dispose();
});

test('at rest: four wheel contacts carry the full weight with a 43/57 split, body level at ride height', () => {
  const s = setup();
  settle(s, 2);
  const L = s.t.wheelLoadN;
  const total = L[0] + L[1] + L[2] + L[3];
  assert.equal(s.t.groundedWheels, 4);
  assert.ok(Math.abs(total - AVENTADOR_SPEC.massKg * GRAVITY_MS2) / (AVENTADOR_SPEC.massKg * GRAVITY_MS2) < 0.03, `total load ${total}`);
  assert.ok(Math.abs((L[0] + L[1]) / total - 0.43) < 0.02, 'front share');
  assert.ok(Math.abs(s.t.pitch) < 0.5 * DEG && Math.abs(s.t.roll) < 0.5 * DEG);
  assert.ok(Math.abs(s.t.position.y) < 0.01, `ride height offset ${s.t.position.y}`);
  s.physics.dispose();
});

test('acceleration: 0-100 km/h in a plausible supercar time, forward is -z', () => {
  const s = setup();
  settle(s, 0.5);
  let t100 = null;
  drive(s, 400, 8, (i) => {
    if (t100 === null && s.t.speedKmh >= 100) {
      t100 = (i + 1) / 60;
      return false;
    }
  });
  assert.ok(t100 !== null && t100 > 2.0 && t100 < 4.0, `0-100 km/h: ${t100} s`);
  assert.ok(s.t.position.z < -30);
  assert.ok(s.t.pitch > 0, 'squat: nose rises under acceleration');
  s.physics.dispose();
});

test('braking: 100-0 km/h stops in a realistic distance, without NaNs, and brakes dive the nose', () => {
  const s = setup();
  drive(s, 100, 6);
  const z0 = s.t.position.z;
  let minPitch = 0;
  for (let i = 0; i < 600 && s.t.speedKmh > 0.5; i++) {
    s.car.setInput(0, 1, 0);
    s.physics.stepOnce(s.car.preStep, s.car.postStep);
    minPitch = Math.min(minPitch, s.t.pitch);
  }
  const dist = z0 - s.t.position.z;
  assert.ok(dist > 22 && dist < 45, `stopping distance ${dist.toFixed(1)} m`);
  assert.ok(minPitch < -0.3 * DEG, 'dive under braking');
  assert.ok(s.t.finite);
  s.physics.dispose();
});

test('steering: right input turns right, left input turns left, yaw rate from tyre forces', () => {
  for (const [steer, sign] of [[0.6, 1], [-0.6, -1]]) {
    const s = setup('handling');
    drive(s, 50, 3);
    const x0 = s.t.position.x;
    drive(s, 50, 2.5, null, steer);
    assert.ok(Math.sign(s.t.position.x - x0) === sign, `steer ${steer}: x moved ${s.t.position.x - x0}`);
    assert.ok(Math.sign(-s.t.angularVelocity.y) === sign, 'yaw rate sign');
    s.physics.dispose();
  }
});

test('wheel independence: a block under the front-right wheel only compresses that corner (and warps the chassis)', () => {
  const physics = createPhysicsWorld(RAPIER);
  physics.world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.5, 30).setTranslation(0, -0.5, 0));
  const car = createVehicle(physics, { position: { x: 0, y: 0.25, z: 0 } });
  const fr = car.layout[1];
  // 12 cm block under the front-right wheel only.
  physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.4, 0.06, 0.5).setTranslation(fr.x, 0.06, fr.z));
  for (let i = 0; i < 180; i++) physics.stepOnce(car.preStep, car.postStep);
  const t = car.telemetry;
  const c = t.suspensionCompression;
  assert.equal(t.groundedWheels, 4);
  assert.ok(c[1] - c[0] > 0.1, `FR (${c[1].toFixed(2)}) compressed more than FL (${c[0].toFixed(2)})`);
  // A rigid chassis on four independent springs warps diagonally: RL loads up, RR unloads.
  assert.ok(c[2] - c[3] > 0.1, `RL (${c[2].toFixed(2)}) compressed more than RR (${c[3].toFixed(2)})`);
  assert.ok(t.wheelLoadN[1] > t.wheelLoadN[0] && t.wheelLoadN[2] > t.wheelLoadN[3]);
  assert.ok(t.roll > 0.5 * DEG, `right side raised: roll ${(t.roll / DEG).toFixed(2)}°`);
  physics.dispose();
});

test('uneven terrain: the four wheels report different compressions at the same instant', () => {
  const s = setup('terrain');
  let maxSpread = 0;
  let minLoad = Infinity;
  drive(s, 45, 10, () => {
    const c = s.t.suspensionCompression;
    maxSpread = Math.max(maxSpread, Math.max(...c) - Math.min(...c));
    if (s.t.groundedWheels === 4) minLoad = Math.min(minLoad, ...s.t.wheelLoadN);
  });
  assert.ok(maxSpread > 0.25, `compression spread ${maxSpread.toFixed(2)}`);
  assert.ok(s.t.finite);
  s.physics.dispose();
});

test('terrain collider matches the analytic height field it was built from', () => {
  const s = setup('terrain');
  const piece = trackLayout().pieces.find((p) => p.id === 'terrain');
  s.physics.stepOnce(); // query structures are built by the first step
  // Sample points deliberately off the 0.5 m × 1 m cell grid: vertical rays that
  // pass exactly through a cell edge can miss a Rapier 0.21 heightfield (see
  // docs/physics/PH0.md, "Known limitations").
  for (const [lx, lz] of [[0.13, 0.21], [5.07, -30.3], [-6.21, 40.4], [3.37, 61.6], [-9.83, -70.7]]) {
    const ray = new RAPIER.Ray({ x: piece.cx + lx, y: 5, z: piece.cz + lz }, { x: 0, y: -1, z: 0 });
    const hit = s.physics.world.castRay(ray, 10, true);
    const y = 5 - hit.timeOfImpact;
    assert.ok(Math.abs(y - terrainHeight(lx, lz, piece.sizeX, piece.sizeZ)) < 0.03, `(${lx}, ${lz}): ${y}`);
  }
  s.physics.dispose();
});

function rampRun(zone, kmh, seconds = 7) {
  const s = setup(zone);
  const series = [];
  drive(s, kmh, seconds, () => {
    series.push({
      z: s.t.position.z,
      roll: s.t.roll,
      pitch: s.t.pitch,
      rollRate: s.t.angularVelocity.z,
      airborne: s.t.airborne,
      grounded: s.t.groundedWheels,
      loads: Array.from(s.t.wheelLoadN),
      comp: Array.from(s.t.suspensionCompression),
      chassisContact: s.t.chassisContact,
      inContact: [...s.t.wheelInContact],
    });
  });
  return { s, series };
}

test('asymmetric right-wheel ramp at 60 km/h: one-sided support rolls the car right-side-up, then it recovers', () => {
  const { s, series } = rampRun('rampRight', 60, 9);
  // The first step where the front-right wheel is pushed up by the ramp.
  const hit = series.findIndex((p) => p.comp[1] - p.comp[0] > 0.04);
  assert.ok(hit > 0, 'front-right wheel meets the ramp');
  const before = series[hit - 1];
  const window = series.slice(hit, hit + 10);
  assert.ok(Math.abs(before.roll) < 0.2 * DEG && Math.abs(before.rollRate) < 0.02, 'level before the ramp');
  // Only the right side is supported higher: right-side load exceeds left-side load
  // and a positive roll rate (right side rising) appears immediately.
  // The chassis then twists across the FR-RL diagonal, so the clean signal is on the front axle.
  assert.ok(window.every((p) => p.loads[1] > p.loads[0]), 'front-right carries more load than front-left');
  assert.ok(window.slice(0, 8).every((p) => p.rollRate > 0.1), 'roll rate builds from the one-sided support');
  assert.ok(Math.max(...window.map((p) => p.rollRate)) > 0.5);
  const maxRoll = Math.max(...series.map((p) => p.roll));
  const minRoll = Math.min(...series.map((p) => p.roll));
  assert.ok(maxRoll > 15 * DEG, `max roll ${(maxRoll / DEG).toFixed(1)}°`);
  assert.ok(minRoll > -10 * DEG, 'no large roll the wrong way');
  const last = series[series.length - 1];
  assert.ok(Math.abs(last.roll) < 3 * DEG, `settled upright, roll ${(last.roll / DEG).toFixed(1)}°`);
  s.physics.dispose();
});

test('asymmetric left-wheel ramp mirrors the right-wheel ramp', () => {
  const right = rampRun('rampRight', 60, 9);
  const left = rampRun('rampLeft', 60, 9);
  const rMax = Math.max(...right.series.map((p) => p.roll));
  const lMin = Math.min(...left.series.map((p) => p.roll));
  assert.ok(lMin < -15 * DEG, `left ramp rolls the other way: ${(lMin / DEG).toFixed(1)}°`);
  assert.ok(Math.abs(rMax + lMin) < 3 * DEG, `mirror symmetry: +${(rMax / DEG).toFixed(1)}° vs ${(lMin / DEG).toFixed(1)}°`);
  right.s.physics.dispose();
  left.s.physics.dispose();
});

test('the same one-sided ramp is speed dependent: tilt at 40 km/h, roll-over at 120 km/h (no scripted roll)', () => {
  const slow = rampRun('rampRight', 40, 9);
  const fast = rampRun('rampRight', 120, 9);
  const slowMax = Math.max(...slow.series.map((p) => p.roll));
  const fastAbsMax = Math.max(...fast.series.map((p) => Math.abs(p.roll)));
  assert.ok(slowMax > 10 * DEG && slowMax < 60 * DEG, `40 km/h tilt ${(slowMax / DEG).toFixed(1)}°`);
  assert.ok(Math.abs(slow.series.at(-1).roll) < 3 * DEG, '40 km/h: lands back on its wheels');
  assert.ok(fastAbsMax > 170 * DEG, `120 km/h rolls over: ${(fastAbsMax / DEG).toFixed(1)}°`);
  slow.s.physics.dispose();
  fast.s.physics.dispose();
});

test('symmetric full-width ramp: level launch, natural pitch, ~1 s+ of air, no roll', () => {
  const { s, series } = rampRun('rampFull', 110, 7);
  const air = series.filter((p) => p.airborne && p.z < -60);
  assert.ok(air.length / 60 > 0.8, `air time ${(air.length / 60).toFixed(2)} s`);
  assert.ok(Math.max(...series.map((p) => Math.abs(p.roll))) < 3 * DEG, 'symmetric launch stays level in roll');
  const launchPitch = air[0].pitch;
  const landingPitch = air[air.length - 1].pitch;
  assert.ok(launchPitch > 4 * DEG, `nose up off the lip: ${(launchPitch / DEG).toFixed(1)}°`);
  assert.ok(launchPitch - landingPitch > 5 * DEG, 'nose drops during flight from the lip rotation, not from a target');
  s.physics.dispose();
});

test('airborne: angular momentum is conserved while no wheel or chassis touches anything', () => {
  const s = setup('rampFull');
  const I = AVENTADOR_SPEC.inertia; // principal, chassis frame: x pitch, y yaw, z roll
  const samples = [];
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const w = { x: 0, y: 0, z: 0 };
  drive(s, 110, 7, () => {
    if (!s.t.airborne || s.t.position.z > -60) return;
    s.car.body.rotation(q);
    s.car.body.angvel(w);
    // L = R · I · Rᵀ · ω (world frame)
    const { x, y, z, w: qw } = q;
    const R = [
      [1 - 2 * (y * y + z * z), 2 * (x * y - qw * z), 2 * (x * z + qw * y)],
      [2 * (x * y + qw * z), 1 - 2 * (x * x + z * z), 2 * (y * z - qw * x)],
      [2 * (x * z - qw * y), 2 * (y * z + qw * x), 1 - 2 * (x * x + y * y)],
    ];
    const wl = [0, 1, 2].map((i) => R[0][i] * w.x + R[1][i] * w.y + R[2][i] * w.z); // Rᵀω
    const Iw = [I.pitch * wl[0], I.yaw * wl[1], I.roll * wl[2]];
    samples.push([0, 1, 2].map((i) => R[i][0] * Iw[0] + R[i][1] * Iw[1] + R[i][2] * Iw[2]));
  });
  assert.ok(samples.length >= 8, `airborne samples: ${samples.length}`);
  // Skip the first step (lip impulse) and compare the rest of the flight.
  const a = samples[1];
  const b = samples[samples.length - 1];
  const mag = Math.hypot(...a);
  assert.ok(mag > 200, `there is real angular momentum: ${mag.toFixed(0)} N·m·s`);
  const diff = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  assert.ok(diff / mag < 0.03, `|ΔL|/|L| = ${(diff / mag).toFixed(4)}`);
  s.physics.dispose();
});

test('landing: touchdown loads the suspension far beyond static and records which wheel landed first', () => {
  const s = setup('landing');
  let peakComp = 0;
  drive(s, 60, 8, () => {
    if (s.car.touchdown.order.length) peakComp = Math.max(peakComp, ...s.t.suspensionCompression);
  });
  const td = s.car.touchdown;
  assert.ok(td.order.length >= 2, `touchdown order ${td.order}`);
  const staticRear = ((1 - AVENTADOR_SPEC.frontWeightShare) * AVENTADOR_SPEC.massKg * GRAVITY_MS2) / 2;
  assert.ok(td.peakLoadN > 1.5 * staticRear, `peak load ${td.peakLoadN.toFixed(0)} N`);
  assert.ok(peakComp > 0.85, `peak compression ${peakComp.toFixed(2)}`);
  s.physics.dispose();
});

test('uneven landing after the one-sided ramp: wheels touch down one after another', () => {
  const s = setup('rampRight');
  drive(s, 95, 7);
  const td = s.car.touchdown;
  assert.equal(td.order.length, 4);
  assert.ok(td.spreadSec > 0.05, `touchdown spread ${(td.spreadSec * 1000).toFixed(0)} ms, order ${td.order.join('>')}`);
  s.physics.dispose();
});

test('banked surface: the body settles at the bank angle', () => {
  const s = setup('banked');
  drive(s, 60, 6);
  const bank = Math.atan2(4, 18);
  assert.ok(Math.abs(s.t.roll - bank) < 1.5 * DEG, `roll ${(s.t.roll / DEG).toFixed(2)}° vs bank ${(bank / DEG).toFixed(2)}°`);
  s.physics.dispose();
});

test('barrier: the car stops at the wall with a measured impact force and does not tunnel', () => {
  const s = setup('barrier');
  let peak = 0;
  let minFrontZ = Infinity;
  drive(s, 50, 12, () => {
    peak = Math.max(peak, s.t.collisionIntensity);
    minFrontZ = Math.min(minFrontZ, s.t.position.z - 2.36);
  });
  assert.ok(Math.abs(s.t.speedKmh) < 3, `speed at the wall ${s.t.speedKmh}`);
  assert.ok(minFrontZ > -120.35, `front bumper never passes the wall face: ${minFrontZ.toFixed(2)}`);
  assert.ok(peak > 10000, `impact ${peak.toFixed(0)} N`);
  s.physics.dispose();
});

test('continuous collision detection: 250 km/h head-on into the wall does not pass through it', () => {
  const s = setup('barrier');
  s.car.reset({ position: { x: 130, y: 0.05, z: -104 }, yaw: 0 });
  s.car.body.setLinvel({ x: 0, y: 0, z: -69.4 }, true);
  let minZ = Infinity;
  for (let i = 0; i < 90; i++) {
    s.car.setInput(1, 0, 0);
    s.physics.stepOnce(s.car.preStep, s.car.postStep);
    minZ = Math.min(minZ, s.t.position.z);
  }
  assert.ok(minZ - 2.36 > -120.6, `deepest front position ${(minZ - 2.36).toFixed(2)}`);
  assert.ok(s.t.finite);
  s.physics.dispose();
});

test('invalid input is sanitised and never reaches the solver', () => {
  const s = setup();
  s.car.setInput(Number.NaN, Infinity, -5);
  assert.deepEqual({ ...s.car.input }, { throttle: 0, brake: 0, steer: -1 });
  s.car.setInput('x', undefined, null);
  for (let i = 0; i < 60; i++) s.physics.stepOnce(s.car.preStep, s.car.postStep);
  assert.ok(s.t.finite);
  s.physics.dispose();
});

test('numerical stability: 4 simulated minutes of random driving across every zone stay finite and bounded', () => {
  const s = setup();
  const zones = ['straight', 'rampFull', 'rampRight', 'rampLeft', 'terrain', 'banked', 'barrier', 'landing', 'handling', 'flat'];
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const colliders0 = s.physics.counts().colliders;
  let maxSpeed = 0;
  for (let k = 0; k < 4 * 60 * 60; k++) {
    if (k % 600 === 0) {
      const sp = zoneSpawn(zones[(k / 600) % zones.length]);
      s.car.reset({ position: sp.position, yaw: sp.yaw });
    }
    if (k % 30 === 0) s.car.setInput(rnd(), rnd() < 0.15 ? 1 : 0, rnd() * 2 - 1);
    s.physics.stepOnce(s.car.preStep, s.car.postStep);
    assert.ok(s.t.finite);
    maxSpeed = Math.max(maxSpeed, Math.hypot(s.t.linearVelocity.x, s.t.linearVelocity.y, s.t.linearVelocity.z));
  }
  assert.equal(s.car.nanRecoveries, 0);
  assert.equal(s.physics.counts().colliders, colliders0, 'no collider growth');
  assert.ok(maxSpeed < 110, `speed bounded: ${maxSpeed.toFixed(1)} m/s`);
  s.physics.dispose();
});

test('vehicle disposal removes its body, colliders and controller', () => {
  const s = setup();
  const before = s.physics.counts();
  s.car.dispose();
  const after = s.physics.counts();
  assert.equal(after.bodies, before.bodies - 1);
  assert.equal(after.colliders, before.colliders - AVENTADOR_SPEC.colliders.length);
  s.physics.stepOnce(); // world still steps cleanly
  s.physics.dispose();
});

test('telemetry: supported fields are live numbers, unsupported drivetrain fields stay null', () => {
  const s = setup();
  drive(s, 80, 4);
  const t = s.t;
  assert.deepEqual(unsupportedTelemetryFields().sort(), ['engineLoad', 'engineRpm', 'gear', 'nitro', 'wheelSlipRatio'].sort());
  for (const k of unsupportedTelemetryFields()) assert.equal(t[k], null, `${k} must not be faked`);
  for (const [k, v] of Object.entries(TELEMETRY_FIELDS)) {
    if (!v.supported) continue;
    assert.ok(k in t, `${k} present`);
  }
  assert.ok(Math.abs(t.speedKmh - 80) < 5);
  assert.ok(Math.abs(t.speedKmh - t.speedMs * 3.6) < 1e-9);
  assert.ok(t.wheelLoadN.every((x) => x > 0) && t.groundedWheels === 4 && !t.airborne);
  s.physics.dispose();
});

test('net state: snapshot round-trips, rejects corrupt data, and PH.0 is not leaderboard-eligible', () => {
  const a = setup();
  drive(a, 70, 3);
  const snap = encodeVehicleState(a.car, a.physics.simTime);
  assert.ok(isValidVehicleState(snap));
  const b = setup();
  assert.ok(applyVehicleState(b.car, snap));
  const tb = b.car.body.translation();
  assert.ok(Math.abs(tb.z - a.t.position.z) < 1e-3);
  const bad = snap.slice();
  bad[5] = Number.NaN;
  assert.equal(applyVehicleState(b.car, bad), false);
  assert.equal(LEADERBOARD_ELIGIBLE, false);
  assert.match(PHYSICS_VERSION, /^nvde-/);
  a.physics.dispose();
  b.physics.dispose();
});
