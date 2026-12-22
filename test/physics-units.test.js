// NVDE PH.0: unit convention, legacy-scale audit, spec-derived parameters,
// steering and drivetrain (pure functions, no Rapier needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAVITY_MS2,
  msToKmh,
  kmhToMs,
  LEGACY,
  legacyScrollToHudRatio,
  legacyOdometerKmPerSecond,
  legacyWorldUnitsPerSecond,
  legacyGravityInterpretations,
} from '../src/physics/units.js';
import { AVENTADOR_SPEC, cornerSuspension, toControllerUnits, centreOfMass, wheelLayout } from '../src/physics/vehicleSpec.js';
import { createSteering } from '../src/physics/steering.js';
import { createDrivetrain, DRIVETRAIN_FEATURES } from '../src/physics/drivetrain.js';
import { BASE_SPEED_KMH_UNIT } from '../src/config/cars.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);

test('SI conventions: gravity and km/h conversions', () => {
  assert.equal(GRAVITY_MS2, 9.81);
  close(msToKmh(27.7778), 100, 1e-3);
  close(kmhToMs(msToKmh(12.34)), 12.34, 1e-12);
});

test('legacy audit constants match the shipped game code', () => {
  assert.equal(LEGACY.BASE_SPEED_KMH_UNIT, BASE_SPEED_KMH_UNIT);
});

test('legacy audit: the road scrolls ~2.63 world units per metre of displayed speed', () => {
  // 252 units/s per normalised speed vs 95.8 m/s on the HUD.
  close(legacyWorldUnitsPerSecond(1), 252, 1e-9);
  close(legacyScrollToHudRatio(), 2.63, 0.01);
});

test('legacy audit: the odometer counts world units as metres (km/s = units/s / 1000)', () => {
  close(legacyOdometerKmPerSecond(1) * 1000, legacyWorldUnitsPerSecond(1), 1e-9);
});

test('legacy audit: gravity 26 is 2.65x real gravity even before the 1.45x fall multiplier', () => {
  const g = legacyGravityInterpretations();
  close(g.ifUnitIsMetre / GRAVITY_MS2, 2.65, 0.01);
  close(g.fallingIfUnitIsMetre, 37.7, 0.01);
});

test('Aventador spec: wheelbase, track and centre of mass follow the published geometry', () => {
  const w = wheelLayout();
  close(w[2].z - w[0].z, AVENTADOR_SPEC.dimensions.wheelbase, 1e-9);
  close(w[1].x - w[0].x, AVENTADOR_SPEC.dimensions.trackFront, 1e-9);
  close(w[3].x - w[2].x, AVENTADOR_SPEC.dimensions.trackRear, 1e-9);
  const com = centreOfMass();
  // 43 % front: CoM sits 57 % of the wheelbase behind the front axle.
  close((com.z - w[0].z) / AVENTADOR_SPEC.dimensions.wheelbase, 0.57, 1e-9);
});

test('suspension: static sag = g / omega^2 and hard point puts the body at design ride height', () => {
  const corners = cornerSuspension();
  const omega = 2 * Math.PI * AVENTADOR_SPEC.suspension.rideFrequencyHz;
  for (const c of corners) {
    close(c.staticSag, GRAVITY_MS2 / (omega * omega), 1e-9);
    assert.ok(c.dampRebound > c.dampCompression);
  }
  const ctl = toControllerUnits(corners[0], AVENTADOR_SPEC.massKg);
  close(ctl.stiffness * AVENTADOR_SPEC.massKg, corners[0].springNm, 1e-6);
});

test('steering: lock falls with speed, is rate limited, and Ackermann turns the inner wheel more', () => {
  const s = createSteering(AVENTADOR_SPEC);
  assert.ok(s.maxAngleAt(0) > s.maxAngleAt(30));
  assert.ok(s.maxAngleAt(30) > s.maxAngleAt(60));
  const a = s.update(1, 0, 1 / 60);
  close(a, AVENTADOR_SPEC.steering.rateRadPerSec / 60, 1e-9, 'one step of rate limit');
  for (let i = 0; i < 120; i++) s.update(1, 0, 1 / 60);
  close(s.angle, AVENTADOR_SPEC.steering.maxAngleRad, 1e-9);
  const out = new Float64Array(2);
  s.ackermann(out);
  assert.ok(out[1] > out[0], 'turning right: right (inner) wheel angle > left (outer)');
  s.update(Number.NaN, 0, 1 / 60);
  assert.ok(Number.isFinite(s.angle));
});

test('drivetrain: power-limited at speed, traction-limited per wheel, reverse only from a stop', () => {
  const d = createDrivetrain(AVENTADOR_SPEC);
  const wheels = [true, true, false, false].map((front) => ({ front, load: 4000, gripMu: 1.15, inContact: true }));
  const out = { drive: new Float64Array(4), brake: new Float64Array(4) };

  d.update({ throttle: 1, brake: 0 }, 80, wheels, out);
  const total80 = out.drive.reduce((s, x) => s + x, 0);
  const p = AVENTADOR_SPEC.drivetrain;
  close(total80, (p.drivelineEfficiency * p.peakPowerW) / 80, 1e-6, 'power-limited force at 80 m/s');

  d.update({ throttle: 1, brake: 0 }, 2, wheels, out);
  for (let i = 0; i < 4; i++) assert.ok(out.drive[i] <= 1.15 * 4000 + 1e-9, 'never more than mu x load');

  const airborne = wheels.map((w) => ({ ...w, inContact: false }));
  d.update({ throttle: 1, brake: 0 }, 10, airborne, out);
  assert.deepEqual(Array.from(out.drive), [0, 0, 0, 0], 'no drive force without contact');

  d.update({ throttle: 0, brake: 1 }, 20, wheels, out);
  assert.equal(d.state.reversing, false, 'braking at speed is braking');
  assert.ok(out.brake[0] > out.brake[2], 'front brake bias');
  d.update({ throttle: 0, brake: 1 }, 0.1, wheels, out);
  assert.equal(d.state.reversing, true, 'brake held at standstill engages reverse');
  assert.ok(out.drive.every((x) => x <= 0));

  d.update({ throttle: Number.NaN, brake: Infinity }, 5, wheels, out);
  assert.ok(Array.from(out.drive).every(Number.isFinite));
  assert.equal(DRIVETRAIN_FEATURES.engineRpm, false);
  assert.equal(DRIVETRAIN_FEATURES.transmission, false);
});
