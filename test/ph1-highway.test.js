// NVDE PH.1: the physical car on the real endless highway. Every test here
// runs the real Rapier build with the game's real road function
// (src/core/roadSpline.js) unless it needs a straight road to isolate a
// symmetry. Assertions are about simulated behaviour, not source text.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadRapier, getWasmMemoryBytes } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor, laneKeepSteer, BREAKABLE_MASS_KG } from '../src/physics/highwaySim.js';
import { ROAD, quatFromEulerXYZ, wedgePoints } from '../src/physics/highway.js';
import { quatToYawPitchRoll } from '../src/physics/vehicle.js';
import { AVENTADOR_SPEC } from '../src/physics/vehicleSpec.js';
import { evaluateRoadAtDistanceInto } from '../src/core/roadSpline.js';
import { getCarById } from '../src/config/cars.js';

const { RAPIER } = await loadRapier();
const road = evaluateRoadAtDistanceInto;
const flatRoad = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const frame = {};

/** Test setup teleport: car at road distance s, lane, moving along the road at kmh. */
function launchAt(sim, evalRoad, s, lane, kmh, yawOffset = 0) {
  sim.restart(s, lane);
  evalRoad(frame, s);
  const n = Math.hypot(frame.dxds, frame.dyds, 1);
  const v = kmh / 3.6;
  let dx = frame.dxds / n;
  let dz = -1 / n;
  if (yawOffset) {
    const q = quatFromEulerXYZ(frame.pitch, frame.yaw + yawOffset, 0);
    sim.vehicle.body.setRotation(q, true);
    const c = Math.cos(yawOffset);
    const sn = Math.sin(yawOffset);
    [dx, dz] = [dx * c + dz * sn, -dx * sn + dz * c];
  }
  sim.vehicle.body.setLinvel({ x: dx * v, y: (frame.dyds / n) * v, z: dz * v }, true);
}

/** Hold a speed (throttle only) and a lane (lane-keeping steer, or fixed steer). */
function drive(sim, steps, { kmh = 100, lane = null, steer = 0, obstacles = [], traffic = [], onStep = null, evalRoad = road } = {}) {
  const c = {};
  for (let i = 0; i < steps; i++) {
    c.throttle = sim.state.speedKmh < kmh ? 1 : 0;
    c.brake = 0;
    c.steer = lane == null ? steer : laneKeepSteer(sim, lane, evalRoad);
    c.handbrake = 0;
    c.powerScale = 1;
    sim.step(c, obstacles, traffic);
    if (onStep && onStep(sim, i) === false) break;
  }
}

const rayHit = (sim, x, z) => {
  const hit = sim.physics.world.castRay(new RAPIER.Ray({ x, y: 50, z }, { x: 0, y: -1, z: 0 }), 200, true, undefined, undefined, undefined, sim.vehicle.body);
  return hit ? 50 - hit.timeOfImpact : null;
};

test('road colliders match the rendered road surface to the millimetre, including across seams', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, startS: 1200 });
  sim.highway.update(1200, 0);
  let checked = 0;
  let worst = 0;
  const L = sim.highway.segmentLength;
  for (const sBase of [1200, 1248, 1296, 1344, 1392]) {
    // Off exact vertex rows: a ray exactly on a triangle edge can miss (see PH1.md, known limits).
    for (const ds of [-0.001, 0.001, 0.37, 23.9, 47.999]) {
      const s = Math.floor(sBase / L) * L + ds;
      for (const u of [-18.9, -9.2, -1.7, 0, 3.3, 11.6, 18.9]) {
        road(frame, s);
        const y = rayHit(sim, frame.x + u, sim.highway.physZ(s));
        assert.notEqual(y, null, `missing road at s=${s} u=${u}`);
        const err = Math.abs(y - (frame.y + ROAD.asphaltY));
        if (err > worst) worst = err;
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 150);
  assert.ok(worst < 0.003, `road surface error ${worst} m`);
  // Kerbs and the guardrail are where the renderer draws them.
  road(frame, 1210);
  const kerb = rayHit(sim, frame.x + 19.3, sim.highway.physZ(1210));
  assert.ok(Math.abs(kerb - (frame.y + ROAD.kerbY)) < 0.003);
  const railTop = rayHit(sim, frame.x + ROAD.railU, sim.highway.physZ(1210));
  assert.ok(railTop > frame.y + 0.9, 'guardrail collider stands at the rail position');
  sim.dispose();
});

test('collider streaming: contiguous segments ahead of and behind the car, bounded counts, no duplicates', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, startS: 0 });
  launchAt(sim, road, 0, 0, 200);
  let maxColliders = 0;
  drive(sim, 60 * 60, {
    kmh: 330,
    lane: 0,
    onStep: (s) => {
      const idx = s.highway.segmentIndices();
      for (let k = 1; k < idx.length; k++) assert.equal(idx[k], idx[k - 1] + 1, 'segments are contiguous');
      const L = s.highway.segmentLength;
      assert.ok(idx[0] * L <= s.state.carS - 60, 'road exists behind the car');
      const ahead = (idx[idx.length - 1] + 1) * L - s.state.carS;
      assert.ok(ahead >= Math.max(240, Math.abs(s.state.speedMs) * 2.8), `road ahead ${ahead} m at ${s.state.speedKmh} km/h`);
      maxColliders = Math.max(maxColliders, s.physics.world.colliders.len());
    },
  });
  assert.ok(sim.state.carS > 4000, `drove ${sim.state.carS} m`);
  const st = sim.highway.stats;
  assert.ok(st.segmentsCreated > 80 && st.segmentsRemoved > 70);
  assert.ok(st.maxSegments <= 12, `max segments ${st.maxSegments}`);
  assert.ok(maxColliders <= 12 * 7 + 4 + 10, `max colliders ${maxColliders}`);
  sim.dispose();
});

test('high-speed road contact: four wheels on the road for 4+ km at up to 330 km/h, no fall-through at seams', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 0, -5, 150);
  drive(sim, 60, { kmh: 150, lane: -5 }); // settle
  let notGrounded = 0;
  let minRel = Infinity;
  let maxRel = -Infinity;
  let steps = 0;
  drive(sim, 60 * 55, {
    kmh: 330,
    lane: -5,
    onStep: (s) => {
      steps += 1;
      if (s.vehicle.telemetry.groundedWheels < 4) notGrounded += 1;
      minRel = Math.min(minRel, s.state.relY);
      maxRel = Math.max(maxRel, s.state.relY);
    },
  });
  assert.ok(sim.state.carS > 4000);
  assert.ok(sim.state.maxSpeedKmh > 300, `top ${sim.state.maxSpeedKmh}`);
  assert.equal(notGrounded, 0, `${notGrounded}/${steps} steps without four wheels down`);
  assert.ok(minRel > -0.1 && maxRel < 0.15, `ride height band ${minRel}..${maxRel}`);
  assert.ok(sim.highway.stats.rebases >= 10, 'crossed many floating-origin rebases');
  sim.dispose();
});

test('floating origin: rebasing keeps the motion continuous and coordinates small', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, rebaseDistance: 128 });
  launchAt(sim, road, 0, 0, 180);
  let rebases = 0;
  let worstJump = 0;
  let maxAbsZ = 0;
  drive(sim, 60 * 25, {
    kmh: 180,
    lane: 0,
    onStep: (s) => {
      const expected = s.state.groundSpeedMs / 60;
      const jump = Math.abs(s.state.worldAdvance - expected);
      if (jump > worstJump) worstJump = jump;
      if (s.events.some((e) => e.type === 'rebase')) rebases += 1;
      const p = s.vehicle.body.translation();
      maxAbsZ = Math.max(maxAbsZ, Math.abs(p.z));
    },
  });
  assert.ok(rebases >= 8, `rebases ${rebases}`);
  assert.ok(worstJump < 0.02, `road-distance step deviates by ${worstJump} m from v·dt`);
  assert.ok(maxAbsZ < 128 + 48 + 5, `physics |z| reached ${maxAbsZ}`);
  // The render pose is continuous across the shift too.
  const out = {};
  sim.renderPose(0, out);
  assert.ok(Math.abs(out.z) < 2, `interpolated render z ${out.z}`);
  sim.dispose();
});

test('speed and distance come from the simulated motion (no scroll multiplier)', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 500, 0, 120);
  const s0 = sim.state.carS;
  let roadArc = 0;
  let prevS = s0;
  drive(sim, 60 * 20, {
    kmh: 120,
    lane: 0,
    onStep: (s) => {
      const v = s.vehicle.body.linvel();
      const fwd = s.state.speedMs;
      assert.ok(Math.abs(s.state.speedKmh - fwd * 3.6) < 1e-6);
      assert.ok(Math.abs(Math.hypot(v.x, v.y, v.z) - Math.abs(fwd)) < 0.5, 'forward speed ≈ |v| when driving straight');
      // Road arc length between consecutive road distances.
      const a = {};
      const b = {};
      road(a, prevS);
      road(b, s.state.carS);
      roadArc += Math.hypot(b.x - a.x, b.y - a.y, s.state.carS - prevS);
      prevS = s.state.carS;
    },
  });
  const travelled = sim.state.distanceM;
  assert.ok(travelled > 600, `travelled ${travelled}`);
  assert.ok(Math.abs(travelled - roadArc) / roadArc < 0.01, `distance ${travelled} vs road arc ${roadArc}`);
  // 20 s at ~120 km/h is ~667 m; the legacy scroll would have moved the world 2.63x that.
  assert.ok(Math.abs(travelled - (120 / 3.6) * 20) < 25);
  sim.dispose();
});

test('full-width launch ramp: real takeoff from the ramp, ballistic flight, nose drops, no roll', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 3000, 0, 100);
  const obstacles = [{ key: 'L', kind: 'launch', s: 3060, laneX: 0, halfWidth: 2.7, halfLen: 8, height: 3, triggered: false }];
  let takeoff = null;
  let landing = null;
  let L = [];
  let cur = [];
  let peakRollDeg = 0;
  let flying = false;
  drive(sim, 60 * 6, {
    kmh: 100,
    steer: 0,
    obstacles,
    onStep: (s) => {
      for (const e of s.events) {
        if (e.type === 'takeoff' && !takeoff) takeoff = e;
        if (e.type === 'landing' && !landing) landing = e;
      }
      const t = s.vehicle.telemetry;
      peakRollDeg = Math.max(peakRollDeg, Math.abs(t.roll) * 57.3);
      if (t.airborne && !landing) {
        flying = true;
        cur.push(angularMomentum(s));
        if (cur.length > L.length) L = cur;
      } else {
        cur = [];
      }
    },
  });
  assert.ok(flying && takeoff && takeoff.fromRamp, 'took off from the ramp deck');
  assert.ok(landing, 'landed');
  assert.ok(landing.airTimeSec > 0.9 && landing.airTimeSec < 1.8, `air ${landing.airTimeSec}`);
  assert.ok(landing.peakLoadN > (AVENTADOR_SPEC.massKg * 9.81) / 4, 'landing load above static corner load');
  assert.ok(peakRollDeg < 5, `full-width ramp roll ${peakRollDeg}°`);
  // No torques act in flight (gravity and aero act at the centre of mass):
  // angular momentum is conserved by the solver, not held by game code.
  const inner = L.slice(3, -3);
  const lo = Math.min(...inner);
  const hi = Math.max(...inner);
  assert.ok(hi > 50, 'the car is rotating in the air (pitch)');
  assert.ok((hi - lo) / hi < 0.02, `angular momentum drift ${(hi - lo) / hi}`);
  sim.dispose();
});

function angularMomentum(sim) {
  const q = sim.vehicle.body.rotation();
  const w = sim.vehicle.body.angvel();
  const inv = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
  const wb = rotate(inv, w);
  const I = AVENTADOR_SPEC.inertia;
  const Lb = { x: wb.x * I.pitch, y: wb.y * I.yaw, z: wb.z * I.roll };
  const Lw = rotate(q, Lb);
  return Math.hypot(Lw.x, Lw.y, Lw.z);
}
function rotate(q, v) {
  const { x, y, z, w } = q;
  const ix = w * v.x + y * v.z - z * v.y;
  const iy = w * v.y + z * v.x - x * v.z;
  const iz = w * v.z + x * v.y - y * v.x;
  const iw = -x * v.x - y * v.y - z * v.z;
  return { x: ix * w + iw * -x + iy * -z - iz * -y, y: iy * w + iw * -y + iz * -x - ix * -z, z: iz * w + iw * -z + ix * -y - iy * -x };
}

function oneSidedRun(lane, kmh) {
  // Straight road isolates the mirror symmetry from the highway's curvature.
  const sim = createHighwaySim(RAPIER, { evalRoadInto: flatRoad, startS: 1000 });
  launchAt(sim, flatRoad, 1000, lane, kmh);
  const obstacles = [{ key: 'L', kind: 'launch', s: 1040, laneX: 0, halfWidth: 2.7, halfLen: 8, height: 3, triggered: false }];
  let cumRoll = 0;
  let peak = 0;
  let air = 0;
  let firstWheelOnRamp = null;
  let atFirstLanding = null;
  drive(sim, 60 * 6, {
    kmh,
    steer: 0,
    obstacles,
    evalRoad: flatRoad,
    onStep: (s, i) => {
      const t = s.vehicle.telemetry;
      cumRoll += t.angularVelocity.z / 60;
      if (Math.abs(cumRoll) > Math.abs(peak)) peak = cumRoll;
      air = Math.max(air, t.airTimeSec);
      if (atFirstLanding == null && s.events.some((e) => e.type === 'landing')) atFirstLanding = cumRoll * 57.2958;
      if (firstWheelOnRamp == null) {
        const on = t.wheelSurface.map((sf, k) => (sf === 'rampSteel' ? k : -1)).filter((k) => k >= 0);
        if (on.length) firstWheelOnRamp = { step: i, wheels: on };
      }
    },
  });
  sim.dispose();
  return { peakDeg: peak * 57.2958, rollAtFirstLandingDeg: atFirstLanding, air, firstWheelOnRamp };
}

test('one-sided ramp: only one side of wheels climbs, rotation emerges and is mirror-symmetric', () => {
  const results = {};
  for (const kmh of [20, 60, 160]) {
    const right = oneSidedRun(3.0, kmh); // left wheels on the ramp
    const left = oneSidedRun(-3.0, kmh); // right wheels on the ramp
    results[kmh] = { right, left };
    assert.deepEqual(right.firstWheelOnRamp.wheels.sort(), [0], 'car right of the ramp: front-left wheel meets it first');
    assert.deepEqual(left.firstWheelOnRamp.wheels.sort(), [1], 'car left of the ramp: front-right wheel meets it first');
    assert.ok(Math.sign(right.peakDeg) === -Math.sign(left.peakDeg), 'opposite sides roll opposite ways');
    // Up to the first touchdown the two runs are mirror images; after a
    // violent landing the motion is chaotic and may legitimately diverge.
    const a = kmh === 160 ? right.rollAtFirstLandingDeg : right.peakDeg;
    const b = kmh === 160 ? left.rollAtFirstLandingDeg : left.peakDeg;
    assert.ok(Math.abs(Math.abs(a) - Math.abs(b)) < 8, `mirror mismatch at ${kmh}: ${a} vs ${b}`);
  }
  // Speed decides the outcome; nothing is scripted or guaranteed:
  assert.ok(Math.abs(results[20].right.peakDeg) < 30, `20 km/h only tilts (${results[20].right.peakDeg}°)`);
  assert.ok(Math.abs(results[60].right.peakDeg) > 120, `60 km/h tips over (${results[60].right.peakDeg}°)`);
  assert.ok(Math.abs(results[160].right.peakDeg) > 300, `160 km/h barrel-rolls in the air (${results[160].right.peakDeg}°)`);
  assert.ok(results[160].right.air > 0.6);
});

test('partial front-wheel contact at an angle and an uneven landing on the real highway', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  // Car 6 m right of the ramp centre, angled 6° towards it: its front-left
  // wheel crosses the ramp's right edge first, partway up the slope.
  launchAt(sim, road, 6000, 6.0, 90, 0.105);
  const obstacles = [{ key: 'L', kind: 'launch', s: 6040, laneX: 0, halfWidth: 2.7, halfLen: 8, height: 3, triggered: false }];
  let order = null;
  let firstOnRamp = null;
  let maxRoll = 0;
  drive(sim, 60 * 5, {
    kmh: 90,
    steer: 0,
    obstacles,
    onStep: (s, i) => {
      const t = s.vehicle.telemetry;
      if (firstOnRamp == null) {
        const on = t.wheelSurface.map((sf, k) => (sf === 'rampSteel' ? k : -1)).filter((k) => k >= 0);
        if (on.length) firstOnRamp = on;
      }
      maxRoll = Math.max(maxRoll, Math.abs(t.roll));
      if (!order && s.events.some((e) => e.type === 'landing') && s.vehicle.touchdown.order.length) order = s.vehicle.touchdown;
      void i;
    },
  });
  assert.deepEqual(firstOnRamp, [0], 'only the front-left wheel touches the ramp first');
  assert.ok(maxRoll > 0.15, `asymmetric contact rolled the chassis (${(maxRoll * 57.3).toFixed(1)}°)`);
  assert.ok(order, 'touchdown recorded');
  sim.dispose();
});

test('guardrails are physical: steering into the barrier keeps the car on the highway', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 8000, 12, 140);
  let railHits = 0;
  let maxU = 0;
  drive(sim, 60 * 6, {
    kmh: 140,
    steer: 0.35,
    onStep: (s) => {
      if (s.events.some((e) => e.type === 'collision' && e.kind === 'rail')) railHits += 1;
      maxU = Math.max(maxU, Math.abs(s.state.laneX));
    },
  });
  assert.ok(railHits > 0, 'the chassis struck the guardrail collider');
  assert.ok(maxU < ROAD.railU, `car centre stayed inside the rail (max |u| ${maxU})`);
  sim.dispose();
});

test('traffic stand-ins: hitting a nearby car is a physical collision, not a pass-through', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 9000, 0, 130);
  const truck = { key: 'truck-1', s: 9045, laneX: 0, halfWidth: 1.37, height: 3.9, halfLength: 4.95, yawOffset: 0 };
  let hit = null;
  let minGap = Infinity;
  drive(sim, 60 * 4, {
    kmh: 130,
    steer: 0,
    traffic: [truck],
    onStep: (s) => {
      truck.s += (60 / 3.6) / 60; // traffic drives on at 60 km/h
      const e = s.events.find((ev) => ev.type === 'collision' && ev.kind === 'traffic');
      if (e && !hit) hit = { ...e, speedBefore: s.state.speedKmh };
      minGap = Math.min(minGap, truck.s - truck.halfLength - (s.state.carS + AVENTADOR_SPEC.dimensions.length / 2));
    },
  });
  assert.ok(hit, 'collision with the traffic body was reported');
  assert.ok(hit.forceN > 10000);
  assert.ok(minGap > -1.0, `the car did not drive through the truck (overlap ${minGap} m)`);
  assert.ok(sim.state.speedKmh < 80, `the impact slowed the car (${sim.state.speedKmh} km/h)`);
  assert.equal(sim.counts().trafficBodiesActive, 1);
  sim.step({ throttle: 0, brake: 0, steer: 0 }, [], [], 0);
  assert.equal(sim.counts().trafficBodiesActive, 0, 'unused stand-ins are released');
  sim.dispose();
});

test('roadwork barricade is a solid collider; barrels hand momentum to debris', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 12000, -4.5, 90);
  const obstacles = [{ key: 'H', kind: 'hazard', s: 12040, laneX: -4.5, halfWidth: 2.2, halfLen: 2.25, height: 1.5, triggered: false }];
  let hazard = null;
  drive(sim, 60 * 3, {
    kmh: 90,
    steer: 0,
    obstacles,
    onStep: (s) => {
      const e = s.events.find((ev) => ev.type === 'collision' && ev.kind === 'hazard');
      if (e && !hazard) hazard = e;
    },
  });
  assert.ok(hazard, 'hit the barricade');
  assert.ok(sim.state.carS < 12040, 'stopped by the barricade, not through it');
  // Barrel: perfectly inelastic exchange with 400 kg at the centre of mass.
  launchAt(sim, road, 13000, 0, 100);
  const v0 = sim.state.speedMs || 100 / 3.6;
  const before = sim.vehicle.body.linvel();
  const vb = Math.hypot(before.x, before.z);
  sim.applyBreakableImpact(BREAKABLE_MASS_KG.barrel);
  const after = sim.vehicle.body.linvel();
  const va = Math.hypot(after.x, after.z);
  const M = AVENTADOR_SPEC.massKg;
  assert.ok(Math.abs(va / vb - M / (M + 400)) < 1e-3, `v ratio ${va / vb}`);
  void v0;
  sim.dispose();
});

test('pickups use the real chassis footprint and fire once', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 14000, 4.5, 100);
  const pads = [
    { key: 'B', kind: 'boost', s: 14030, laneX: 4.5, halfWidth: 2.6, halfLen: 7.5, height: 0, triggered: false },
    { key: 'N', kind: 'nitro', s: 14060, laneX: -13.2, halfWidth: 1.4, halfLen: 1.5, height: 2.5, triggered: false },
  ];
  const got = [];
  drive(sim, 60 * 3, {
    kmh: 100,
    lane: 4.5,
    obstacles: pads,
    onStep: (s) => {
      for (const e of s.events) {
        if (e.type === 'pickup') {
          got.push(e.kind);
          pads.find((p) => p.key === e.key).triggered = true;
        }
      }
    },
  });
  assert.deepEqual(got, ['boost'], 'boost pad in our lane fires once; the cylinder 18 m away does not');
  sim.dispose();
});

test('restarts and long runs do not grow colliders, bodies or WASM memory', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  const baseline = sim.counts();
  const mem = [];
  for (let r = 0; r < 25; r++) {
    sim.restart(r * 777, (r % 5) - 2);
    drive(sim, 120, { kmh: 160, lane: 0, obstacles: [{ key: 'L' + r, kind: 'launch', s: r * 777 + 80, laneX: 9, halfWidth: 2.7, halfLen: 8, height: 3, triggered: false }] });
    const c = sim.counts();
    assert.ok(c.colliders <= baseline.colliders + 12, `colliders ${c.colliders}`);
    assert.equal(c.bodies, baseline.bodies, 'body count is fixed (car + pooled traffic)');
    assert.ok(c.surfaceTags <= c.colliders, `surface tags ${c.surfaceTags} vs colliders ${c.colliders}`);
    if (r >= 5) mem.push(getWasmMemoryBytes());
  }
  assert.ok(Math.max(...mem) - Math.min(...mem) <= 2 * 65536 * 16, 'WASM memory is flat after warm-up');
  assert.equal(sim.vehicle.nanRecoveries, 0);
  sim.dispose();
});

test('telemetry for audio: real quantities, unsupported drivetrain fields stay null, nitro is a power multiplier', () => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
  launchAt(sim, road, 15000, 0, 80);
  const c = {};
  mapControls({ boost: true }, sim.state.speedKmh, { boostPowerScale: boostPowerScaleFor(getCarById('nitro-xgt')) }, c);
  sim.step(c);
  const t = sim.vehicle.telemetry;
  assert.ok(t.nitro > 1.6 && t.nitro < 1.7, `nitro power scale ${t.nitro}`);
  assert.equal(t.engineRpm, null);
  assert.equal(t.gear, null);
  assert.equal(t.engineLoad, null);
  assert.equal(t.wheelSlipRatio, null);
  assert.ok(t.speedMs > 20 && t.wheelLoadN.every((x) => x > 0));
  for (const k of ['throttle', 'brake', 'groundedWheels', 'airborne', 'landingIntensity', 'collisionIntensity']) assert.ok(k in t);
  mapControls({}, sim.state.speedKmh, {}, c);
  sim.step(c);
  assert.equal(sim.vehicle.telemetry.nitro, 0);
  sim.dispose();
});

test('controls: cruise assist only below the legacy cruise speed, boost maps to (vBoost/vTop)^3', () => {
  const c = {};
  mapControls({}, 60, {}, c);
  assert.ok(c.throttle > 0 && c.cruiseAssist);
  mapControls({}, 130, {}, c);
  assert.equal(c.throttle, 0);
  mapControls({ brake: true }, 60, {}, c);
  assert.equal(c.throttle, 0);
  assert.equal(c.brake, 1);
  mapControls({ left: true, handbrake: true }, 100, {}, c);
  assert.equal(c.steer, -1);
  assert.equal(c.handbrake, 1);
  assert.ok(Math.abs(boostPowerScaleFor(getCarById('nitro-xgt')) - (420 / 355) ** 3) < 1e-9);
});

test('weather changes grip physically: braking from 100 km/h is longer on a wet road', () => {
  function brakeDistance(surface) {
    const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
    sim.highway.setRoadSurface(surface);
    launchAt(sim, road, 20000, 0, 100);
    sim.step({ throttle: 0, brake: 0, steer: 0 });
    const s0 = sim.state.distanceM;
    for (let i = 0; i < 600 && Math.abs(sim.state.speedMs) > 0.5; i++) sim.step({ throttle: 0, brake: 1, steer: 0 });
    const d = sim.state.distanceM - s0;
    sim.dispose();
    return d;
  }
  const dry = brakeDistance('asphalt');
  const wet = brakeDistance('wetAsphalt');
  assert.ok(dry > 25 && dry < 45, `dry braking ${dry} m`);
  assert.ok(wet > dry * 1.2, `wet ${wet} m vs dry ${dry} m`);
});

test('ramp hull geometry matches the rendered wedge (high edge ahead, deck 4 cm up)', () => {
  const p = wedgePoints(5.4, 16, 3);
  let maxY = -Infinity;
  let zAtMax = 0;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] > maxY) {
      maxY = p[i + 1];
      zAtMax = p[i + 2];
    }
  }
  assert.ok(Math.abs(maxY - 3.04) < 1e-6);
  assert.equal(zAtMax, -8, 'the high edge faces the direction of travel (-z)');
  const q = quatFromEulerXYZ(0.1, 0.2, 0);
  assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-12);
  const ypr = quatToYawPitchRoll(quatFromEulerXYZ(0, 0.3, 0), {});
  assert.ok(Math.abs(ypr.yaw - 0.3) < 1e-9);
});
