/**
 * NVDE PH.1 highway simulation: the physical player car on the real endless
 * highway. DOM-free and THREE-free so the same code runs in the game and in
 * Node tests with the real Rapier build.
 *
 * Owns: the Rapier world, the NVDE vehicle (PH.0 chassis + four ray-cast
 * wheels), the streamed road / kerb / guardrail / ramp colliders, the pooled
 * kinematic traffic stand-ins and the floating origin. It reports the car in
 * the game's road coordinates (road distance s, lateral offset u, height
 * above the road centre line) so the existing renderer and world assets
 * can follow it unchanged.
 *
 * Authority: the physics solver. Nothing here writes the chassis pose
 * except explicit recovery (player request, off-highway, upside down) and
 * the PH.0 NaN guard.
 */
import { createPhysicsWorld } from './physicsWorld.js';
import { createVehicle, quatToYawPitchRoll } from './vehicle.js';
import { createHighwayColliders, quatFromEulerXYZ } from './highway.js';
import { createTrafficBodies } from './trafficBodies.js';
import { AVENTADOR_SPEC } from './vehicleSpec.js';

export const PH1_PHYSICS_VERSION = 'nvde-0.2.0-ph1';
export const PH1_RULESET_ID = 'nvde-ph1-experimental';

/** Legacy pickups / breakables handled by geometry (not colliders). */
export const PICKUP_KINDS = Object.freeze(['boost', 'nitro', 'barrel', 'smashBarrier']);

/**
 * Breakable obstacles as a momentum exchange with a free mass (perfectly
 * inelastic, applied at the centre of mass). Masses are estimates:
 * 4 x ~100 kg steel drums; 3 x ~100 kg water-filled plastic barrier blocks.
 */
export const BREAKABLE_MASS_KG = Object.freeze({ barrel: 400, smashBarrier: 300 });

const RING = 3600;

function percentile(ring, count, p) {
  const n = Math.min(count, RING);
  if (!n) return 0;
  const a = Array.from(ring.subarray(0, n)).sort((x, y) => x - y);
  return a[Math.min(n - 1, Math.floor(p * (n - 1)))];
}

export function ringStats(ring, count) {
  const n = Math.min(count, RING);
  if (!n) return { n: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  let sum = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    sum += ring[i];
    if (ring[i] > max) max = ring[i];
  }
  return {
    n,
    mean: sum / n,
    p50: percentile(ring, count, 0.5),
    p95: percentile(ring, count, 0.95),
    p99: percentile(ring, count, 0.99),
    max,
  };
}

export function createHighwaySim(RAPIER, {
  evalRoadInto,
  spec = AVENTADOR_SPEC,
  wheelOverrides = null,
  startS = 0,
  startLaneX = 0,
  trafficPool = 10,
  segmentLength = 48,
  rebaseDistance = 256,
  offHighwayU = 21.5, // just past the guardrail (19.62 m)
  offHighwayResetSec = 0.6,
  upsideDownResetSec = 3.0,
  rampProfile = null, // PH.2 ramp geometry variant (see src/config/rampGeometry.js)
  physicsVersion = null, // PH.2 games pass PH2_PHYSICS_VERSION
} = {}) {
  if (typeof evalRoadInto !== 'function') throw new Error('createHighwaySim: evalRoadInto(out, s) is required');
  const physics = createPhysicsWorld(RAPIER);
  const highway = createHighwayColliders(physics, { evalRoadInto, segmentLength, rebaseDistance, rampProfile });
  const traffic = createTrafficBodies(physics, { poolSize: trafficPool });
  const frame = { x: 0, y: 0, yaw: 0, pitch: 0, bank: 0, dxds: 0, dyds: 0 };
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const t = { x: 0, y: 0, z: 0 };
  const v = { x: 0, y: 0, z: 0 };
  const ypr = { yaw: 0, pitch: 0, roll: 0 };

  highway.reset(startS);
  highway.update(startS, 0);
  const spawn = spawnPose(startS, startLaneX, 0.06);
  const vehicle = createVehicle(physics, { spec, wheelOverrides, position: spawn.p });
  vehicle.reset({ position: spawn.p, quaternion: spawn.q });
  physics.refreshQueries();

  // Collision classification: what did the chassis hit this step?
  const chassisHandles = new Set(vehicle.chassisColliders.map((c) => c.handle));
  const hitThisStep = { force: 0, kind: null };
  physics.onCollision((h1, h2, magnitude) => {
    const other = chassisHandles.has(h1) ? h2 : chassisHandles.has(h2) ? h1 : null;
    if (other == null) return;
    if (magnitude > hitThisStep.force) {
      hitThisStep.force = magnitude;
      hitThisStep.kind = traffic.isTrafficCollider(other) ? 'traffic' : highway.kindOf(other) ?? 'other';
    }
  });

  const state = {
    physicsVersion: physicsVersion || PH1_PHYSICS_VERSION,
    rulesetId: PH1_RULESET_ID,
    carS: startS,
    prevCarS: startS,
    worldAdvance: 0,
    laneX: startLaneX,
    relY: 0,
    speedMs: 0, // signed, along the chassis forward axis
    speedKmh: 0,
    groundSpeedMs: 0, // |v|
    distanceM: 0, // integral of |v| dt: the distance actually travelled
    maxSpeedKmh: 0,
    airborne: false,
    airTimeSec: 0,
    longestAirSec: 0,
    totalAirSec: 0,
    onRamp: false,
    lastGroundSurface: null,
    offHighwayFor: 0,
    upsideDownFor: 0,
    recoveries: 0,
    autoRecoveries: 0,
    simTime: 0,
  };
  // Per-step events (reused array; read after step()).
  const events = [];

  const stepRing = new Float32Array(RING);
  let stepCount = 0;
  const streamRing = new Float32Array(RING);
  let streamCount = 0;

  function spawnPose(s, laneX, lift) {
    evalRoadInto(frame, s);
    quatFromEulerXYZ(frame.pitch, frame.yaw, 0, q);
    return {
      p: { x: frame.x + laneX, y: frame.y + 0.032 + lift, z: highway.physZ(s) },
      q: { x: q.x, y: q.y, z: q.z, w: q.w },
    };
  }

  function readCar() {
    vehicle.body.translation(t);
    const s = highway.sFromPhysZ(t.z);
    evalRoadInto(frame, s);
    state.carS = s;
    state.laneX = t.x - frame.x;
    state.relY = t.y - frame.y;
  }

  /**
   * One fixed 1/60 s step.
   * controls: { throttle, brake, steer, handbrake, powerScale }
   * obstacles: rampAsset challenges in road coordinates
   *   [{ key, kind, s, laneX, halfWidth, halfLen, height, triggered }]
   * trafficEntries / trafficCount: nearby traffic in road coordinates
   *   [{ key, s, laneX, halfWidth, height, halfLength, yawOffset }]
   */
  const trafficPhys = [];
  function step(controls, obstacles = [], trafficEntries = [], trafficCount = trafficEntries.length) {
    events.length = 0;
    const t0 = performance.now();
    // Stream geometry around the car before the step (predictive look-ahead).
    highway.update(state.carS, state.speedMs);
    highway.syncObstacles(obstacles, state.carS);
    syncTraffic(trafficEntries, trafficCount);
    const t1 = performance.now();

    vehicle.setInput(controls.throttle, controls.brake, controls.steer);
    vehicle.setAux(controls.handbrake || 0, controls.powerScale || 1);
    hitThisStep.force = 0;
    hitThisStep.kind = null;
    const wasAirborne = state.airborne;
    physics.stepOnce(vehicle.preStep, vehicle.postStep);
    const tel = vehicle.telemetry;

    state.prevCarS = state.carS;
    readCar();
    state.worldAdvance = state.carS - state.prevCarS;
    vehicle.body.linvel(v);
    const ground = Math.hypot(v.x, v.y, v.z);
    state.groundSpeedMs = ground;
    state.distanceM += ground * physics.stepSec;
    state.speedMs = tel.speedMs;
    state.speedKmh = tel.speedKmh;
    if (Math.abs(tel.speedKmh) > state.maxSpeedKmh) state.maxSpeedKmh = Math.abs(tel.speedKmh);
    state.airborne = tel.airborne;
    state.airTimeSec = tel.airTimeSec;
    state.simTime = physics.simTime;
    if (tel.airborne) state.totalAirSec += physics.stepSec;
    let groundSurface = null;
    let onRamp = false;
    for (let i = 0; i < 4; i++) {
      const sf = tel.wheelSurface[i];
      if (sf) groundSurface = sf;
      if (sf === 'rampSteel') onRamp = true;
    }
    if (groundSurface) state.lastGroundSurface = onRamp ? 'rampSteel' : groundSurface;
    state.onRamp = onRamp;

    if (!wasAirborne && tel.airborne) {
      events.push({ type: 'takeoff', fromRamp: state.lastGroundSurface === 'rampSteel', speedKmh: tel.speedKmh });
    }
    if (tel.landingIntensity > 0) {
      const air = vehicle.touchdown.airTimeSec || 0;
      if (air > state.longestAirSec) state.longestAirSec = air;
      events.push({ type: 'landing', airTimeSec: air, peakLoadN: tel.landingIntensity });
    }
    if (hitThisStep.force > 0) {
      events.push({ type: 'collision', kind: hitThisStep.kind, forceN: hitThisStep.force });
    }

    // Pickups and breakables (geometry against the real chassis footprint).
    checkPickups(obstacles);

    // Floating origin.
    const dz = highway.maybeRebase(state.carS);
    if (dz !== 0) {
      vehicle.shiftFrame(0, 0, dz);
      physics.refreshQueries();
      events.push({ type: 'rebase', dz });
    }

    // Guard rails: beyond the barrier, upside down for long → recover.
    const dt = physics.stepSec;
    state.offHighwayFor = Math.abs(state.laneX) > offHighwayU || state.relY < -12 ? state.offHighwayFor + dt : 0;
    vehicle.body.rotation(q);
    quatToYawPitchRoll(q, ypr);
    const upsideDown = Math.abs(ypr.roll) > 1.75 || Math.abs(ypr.pitch) > 1.3;
    state.upsideDownFor = upsideDown && ground < 3 ? state.upsideDownFor + dt : 0;
    if (state.offHighwayFor > offHighwayResetSec) {
      recover('off-highway');
    } else if (state.upsideDownFor > upsideDownResetSec) {
      recover('upside-down');
    }

    const t2 = performance.now();
    stepRing[stepCount % RING] = t2 - t1;
    stepCount += 1;
    streamRing[streamCount % RING] = t1 - t0;
    streamCount += 1;
    return state;
  }

  function syncTraffic(entries, count) {
    let n = 0;
    for (let i = 0; i < count && n < traffic.poolSize; i++) {
      const e = entries[i];
      evalRoadInto(frame, e.s);
      quatFromEulerXYZ(frame.pitch, frame.yaw + (e.yawOffset || 0), 0, q);
      let o = trafficPhys[n];
      if (!o) {
        o = { key: null, x: 0, y: 0, z: 0, q: { x: 0, y: 0, z: 0, w: 1 }, halfWidth: 1, height: 1.5, halfLength: 2.4 };
        trafficPhys[n] = o;
      }
      o.key = e.key;
      o.x = frame.x + e.laneX;
      o.y = frame.y;
      o.z = highway.physZ(e.s);
      o.q.x = q.x; o.q.y = q.y; o.q.z = q.z; o.q.w = q.w;
      o.halfWidth = e.halfWidth;
      o.height = e.height;
      o.halfLength = e.halfLength;
      n += 1;
    }
    traffic.sync(trafficPhys, n);
  }

  const halfLen = spec.dimensions.length / 2;
  const halfWid = spec.dimensions.width / 2;
  function checkPickups(obstacles) {
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o.triggered || !PICKUP_KINDS.includes(o.kind)) continue;
      const rel = o.s - state.carS;
      if (Math.abs(rel) > o.halfLen + halfLen) continue;
      if (Math.abs(state.laneX - o.laneX) > o.halfWidth + halfWid) continue;
      if (o.kind === 'boost' && state.relY > 0.6) continue;
      if (o.kind !== 'boost' && state.relY > o.height + 0.3) continue;
      if (o.kind === 'barrel' || o.kind === 'smashBarrier') applyBreakableImpact(BREAKABLE_MASS_KG[o.kind]);
      events.push({ type: 'pickup', kind: o.kind, key: o.key });
    }
  }

  /** Perfectly inelastic impact with a free mass m at the centre of mass. */
  function applyBreakableImpact(massKg) {
    vehicle.body.linvel(v);
    const M = spec.massKg;
    const k = massKg / (M + massKg); // fraction of momentum handed to the debris
    vehicle.body.applyImpulse({ x: -v.x * M * k, y: 0, z: -v.z * M * k }, true);
    vehicle.acceptVelocityChange?.(); // a physical impact: the wheels keep spinning (PH.3)
  }

  /** Put the car back on the highway at its current road distance, upright. */
  function recover(reason = 'manual') {
    const s = state.carS;
    const lane = Math.max(-12.5, Math.min(12.5, Number.isFinite(state.laneX) ? state.laneX : 0));
    const pose = spawnPose(s, lane, 0.25);
    vehicle.reset({ position: pose.p, quaternion: pose.q });
    state.offHighwayFor = 0;
    state.upsideDownFor = 0;
    state.airborne = false;
    state.recoveries += 1;
    if (reason !== 'manual') state.autoRecoveries += 1;
    readCar();
    state.prevCarS = state.carS;
    events.push({ type: 'recover', reason });
  }

  /** Restart a run at s with zero motion and clean counters. */
  function restart(s = 0, laneX = 0) {
    traffic.clear();
    highway.reset(s);
    highway.update(s, 0);
    const pose = spawnPose(s, laneX, 0.06);
    vehicle.reset({ position: pose.p, quaternion: pose.q });
    physics.refreshQueries();
    Object.assign(state, {
      carS: s, prevCarS: s, worldAdvance: 0, laneX, relY: 0, speedMs: 0, speedKmh: 0, groundSpeedMs: 0,
      distanceM: 0, maxSpeedKmh: 0, airborne: false, airTimeSec: 0, longestAirSec: 0, totalAirSec: 0,
      onRamp: false, lastGroundSurface: null, offHighwayFor: 0, upsideDownFor: 0, recoveries: 0, autoRecoveries: 0,
    });
    readCar();
    state.prevCarS = state.carS;
    stepCount = 0;
    streamCount = 0;
  }

  /**
   * Render pose of the chassis in the game's render frame, interpolated by
   * alpha between the last two physics steps. Render z = physics z +
   * (roadDistance - sOrigin), with roadDistance = the latest carS.
   */
  function renderPose(alpha, out) {
    const { prev, curr } = vehicle.pose;
    const off = state.carS - highway.sOrigin;
    out.x = prev.p.x + (curr.p.x - prev.p.x) * alpha;
    out.y = prev.p.y + (curr.p.y - prev.p.y) * alpha;
    out.z = prev.p.z + (curr.p.z - prev.p.z) * alpha + off;
    return out;
  }

  function counts() {
    const c = physics.counts();
    return {
      ...c,
      surfaceTags: physics.surfaceTagCount,
      roadSegments: highway.segmentCount,
      obstacleColliders: highway.obstacleCount,
      highwayColliders: highway.colliderCount(),
      trafficBodiesActive: traffic.activeCount(),
      trafficPool: traffic.poolSize,
    };
  }

  function timing() {
    return {
      step: ringStats(stepRing, stepCount),
      streaming: ringStats(streamRing, streamCount),
      rapierWorldStep: { ...physics.timing },
    };
  }

  function resetTiming() {
    stepCount = 0;
    streamCount = 0;
  }

  function dispose() {
    vehicle.dispose();
    traffic.dispose();
    highway.dispose();
    physics.dispose();
  }

  return {
    physics,
    vehicle,
    highway,
    traffic,
    state,
    events,
    step,
    recover,
    restart,
    renderPose,
    applyBreakableImpact,
    counts,
    timing,
    resetTiming,
    dispose,
  };
}

/**
 * Map the game's digital controls to NVDE inputs.
 * The legacy game holds a cruise speed when no pedal is pressed; NVDE keeps
 * that as a declared driver assist (throttle request only, still traction
 * and power limited) so the experience is comparable.
 */
export function mapControls({ accel = false, brake = false, left = false, right = false, handbrake = false, boost = false } = {},
  speedKmh = 0, { cruiseKmh = 117, boostPowerScale = 1 } = {}, out = {}) {
  const steer = (right ? 1 : 0) - (left ? 1 : 0);
  let throttle = 0;
  let cruiseAssist = false;
  if (accel || boost) throttle = 1;
  else if (!brake && speedKmh < cruiseKmh) {
    throttle = Math.max(0, Math.min(1, (cruiseKmh - speedKmh) / 15));
    cruiseAssist = throttle > 0;
  }
  out.throttle = throttle;
  out.brake = brake ? 1 : 0;
  out.steer = steer;
  out.handbrake = handbrake ? 1 : 0;
  out.powerScale = boost ? boostPowerScale : 1;
  out.cruiseAssist = cruiseAssist;
  return out;
}

/**
 * Nitro as power: with drag-limited top speed v ∝ P^(1/3), the legacy car's
 * boost top speed / normal top speed ratio maps to a power multiplier of
 * (vBoost / vTop)^3. Aventador: (420 / 355)^3 ≈ 1.66.
 */
export function boostPowerScaleFor(car) {
  const top = Number(car?.topSpeedKMH) || 0;
  const boost = Number(car?.boostMaxKMH) || 0;
  if (!(top > 0) || !(boost > top)) return 1;
  return Math.min(3, (boost / top) ** 3);
}

/**
 * Simple lane-keeping steering for automation (tests, evidence capture,
 * benchmarks). Not used for player input. Returns steer in -1..1.
 */
const _lk = { x: 0, y: 0, z: 0, w: 1 };
const _lkYpr = { yaw: 0, pitch: 0, roll: 0 };
const _lkFrame = { x: 0, y: 0, yaw: 0, pitch: 0, bank: 0, dxds: 0, dyds: 0 };
export function laneKeepSteer(sim, targetLaneX, evalRoadInto, { gain = 3.0, lateralGain = 0.035, maxHeading = 0.12 } = {}) {
  sim.vehicle.body.rotation(_lk);
  quatToYawPitchRoll(_lk, _lkYpr);
  evalRoadInto(_lkFrame, sim.state.carS);
  let headingErr = _lkYpr.yaw - _lkFrame.yaw;
  headingErr = Math.atan2(Math.sin(headingErr), Math.cos(headingErr));
  const lateralErr = sim.state.laneX - targetLaneX;
  const desired = Math.max(-maxHeading, Math.min(maxHeading, lateralErr * lateralGain));
  const yawRate = sim.vehicle.telemetry.angularVelocity.y;
  return Math.max(-1, Math.min(1, gain * (headingErr - desired) + 0.35 * yawRate));
}
