/**
 * NVDE PH.1 game integration (browser side).
 *
 * Loaded ONLY with a dynamic import when the page runs with ?physics=nvde.
 * The default (Legacy) game never imports this file, so it never downloads
 * Rapier or initialises NVDE.
 *
 * Responsibilities:
 *   - load Rapier and build the highway simulation (src/physics/highwaySim.js)
 *     with the Aventador's real wheel positions read from the game model;
 *   - draw the game's car from interpolated physics poses at real scale
 *     (the legacy game draws cars 1.28x real), with per-wheel suspension,
 *     steering and spin;
 *   - an NVDE chase / cockpit camera that is separate from the chassis
 *     transform;
 *   - NVDE traffic (legacy AI, real m/s speeds, nearby physical stand-ins);
 *   - performance statistics for the diagnostics overlay and JSON report.
 */
import { loadRapier, getRapierLoadStats, getWasmMemoryBytes, RAPIER_MODULE_URL } from '../physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor, ringStats, laneKeepSteer } from '../physics/highwaySim.js';
import { LEGACY } from '../physics/units.js';
import { quatFromEulerXYZ } from '../physics/highway.js';
import { specForHandling, describeHandling } from '../physics/handlingProfiles.js';
import { createAudioFrame, fillAudioFrame } from '../physics/audioTelemetry.js';
import { PH2_PHYSICS_VERSION, PH4_PHYSICS_VERSION } from '../game/physicsMode.js';
import { chaseHeading, chaseRoll, rotateVec, isDiscontinuity } from './cameraMath.js';

export const VISUAL_SCALE = LEGACY.CAR_VISUAL_SCALE; // game models are drawn 1.28x real
const RING = 3600;

// Traffic collider footprints from trafficAssets.js (visual size; the
// traffic models are not yet normalised to real scale, see PH1.md).
const TRAFFIC_DIMS = Object.freeze({
  sedan: { halfWidth: 1.17, height: 1.67 },
  suv: { halfWidth: 1.22, height: 2.15 },
  coupe: { halfWidth: 1.14, height: 1.56 },
  truck: { halfWidth: 1.37, height: 3.9 },
});
const KMH_PER_LEGACY_SPEED = 345; // cars.js BASE_SPEED_KMH_UNIT

function angleDiff(a, b) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

export async function createNvdeGame({ THREE, evalRoadInto, playerCar, camera, car, tuning = {} }) {
  // PH.1H founder tuning (URL, development only): &steerAssist=<g> caps the
  // digital steering lock at that kinematic lateral acceleration.
  // PH.2: handling profile (&handling=) and steering mode (&steering=); see handlingProfiles.js.
  const steerAssistG = Number.isFinite(tuning.steerAssistG) && tuning.steerAssistG > 0 ? tuning.steerAssistG : null;
  // PH.3: &drivetrain=ph2 keeps the PH.2 force drivetrain for A/B comparison.
  const drivetrain = tuning.drivetrain === 'ph2' ? 'ph2' : 'ph3';
  // PH.4: every car has an NVDE setup; the spec follows the selected car.
  let spec = specForHandling(tuning.handling, tuning.steering, { steerAssistG, drivetrain, car: car?.id ?? null });
  const physicsVersion = drivetrain === 'ph3' ? PH4_PHYSICS_VERSION : PH2_PHYSICS_VERSION;
  let handling = describeHandling(spec);
  const tLoad0 = performance.now();
  const { RAPIER, stats: rapierStats } = await loadRapier();
  const tLoaded = performance.now();
  const carGroup = playerCar.carGroup;
  const bodySuspGroup = playerCar.bodySuspGroup;

  let sim = null;
  let pivots = [];
  let pivotRest = [];
  let aoPlanes = [];
  let runActive = false;
  let longAccelG = 0;
  let boostPowerScale = boostPowerScaleFor(car);
  const controls = {};
  const obstacleList = [];
  const trafficEntries = [];
  let trafficCount = 0;

  // ---- stats -----------------------------------------------------------
  const frameRing = new Float32Array(RING);
  let frameCount = 0;
  const loadInfo = {
    rapierVersion: rapierStats?.version ?? null,
    rapierImportMs: rapierStats?.importMs ?? null,
    rapierInitMs: rapierStats?.initMs ?? null,
    rapierTotalMs: rapierStats?.totalMs ?? null,
    nvdeCreateMs: null,
    timeToPlayableMs: null,
    rapierTransfer: null,
  };
  try {
    const entry = performance.getEntriesByName(RAPIER_MODULE_URL)[0];
    if (entry) {
      loadInfo.rapierTransfer = {
        transferSize: entry.transferSize || null,
        encodedBodySize: entry.encodedBodySize || null,
        decodedBodySize: entry.decodedBodySize || null,
      };
    }
  } catch {
    /* resource timing unavailable */
  }

  // ---- visuals ---------------------------------------------------------
  function collectPivots() {
    pivots = playerCar.spinWheels.map((spin) => ({ spin, pivot: spin.parent }));
    pivots.sort((a, b) => (Math.abs(a.pivot.position.z - b.pivot.position.z) > 0.5
      ? a.pivot.position.z - b.pivot.position.z
      : a.pivot.position.x - b.pivot.position.x));
    pivotRest = pivots.map((p) => ({ pos: p.pivot.position.clone(), rotY: p.pivot.rotation.y, spinX: p.spin.rotation.x }));
    return pivots.length === 4
      ? pivots.map((p) => ({ x: p.pivot.position.x / VISUAL_SCALE, z: p.pivot.position.z / VISUAL_SCALE }))
      : null;
  }

  function ensureSim(startS, laneX) {
    const wheelOverrides = collectPivots();
    if (!sim) {
      const t0 = performance.now();
      sim = createHighwaySim(RAPIER, { evalRoadInto, wheelOverrides, startS, startLaneX: laneX, spec, rampProfile: tuning.ramps || 'smooth', physicsVersion });
      loadInfo.nvdeCreateMs = performance.now() - t0;
      if (loadInfo.timeToPlayableMs == null) loadInfo.timeToPlayableMs = performance.now();
    } else {
      sim.restart(startS, laneX);
    }
  }

  /**
   * PH.4: switch the simulated car (lobby car selection). Rebuilds the
   * vehicle on the next run; refused while a run is active.
   */
  function setCar(nextCar) {
    if (runActive || !nextCar) return false;
    if (nextCar.id === car?.id && sim) return true;
    car = nextCar;
    spec = specForHandling(tuning.handling, tuning.steering, { steerAssistG, drivetrain, car: car.id });
    handling = describeHandling(spec);
    boostPowerScale = boostPowerScaleFor(car);
    if (sim) {
      sim.dispose();
      sim = null;
    }
    return true;
  }

  /** Begin an NVDE run at road distance 0, lane `laneX`. */
  function beginRun(laneX = 0, weather = null) {
    ensureSim(0, laneX);
    if (weather) setWeather(weather);
    carGroup.scale.setScalar(1 / VISUAL_SCALE);
    bodySuspGroup.position.set(0, 0, 0);
    bodySuspGroup.rotation.set(0, 0, 0);
    // The baked ground-AO plane is a flat-road trick; on a rolling rigid body it would tilt with the car.
    aoPlanes = [];
    carGroup.traverse((o) => {
      if (o.isMesh && o.geometry?.type === 'PlaneGeometry' && o.visible) {
        aoPlanes.push(o);
        o.visible = false;
      }
    });
    trafficCount = 0;
    resetCamera();
    frameCount = 0;
    frameLifetime.n = 0;
    frameLifetime.sum = 0;
    sim.resetTiming();
    runActive = true;
  }

  function endRun() {
    runActive = false;
  }

  /** Put the legacy presentation back (garage / lobby). */
  function restoreVisuals() {
    carGroup.scale.setScalar(1);
    for (const o of aoPlanes) o.visible = true;
    aoPlanes = [];
    pivots.forEach((p, i) => {
      const r = pivotRest[i];
      if (!r) return;
      p.pivot.position.copy(r.pos);
      p.pivot.rotation.y = r.rotY;
    });
    runActive = false;
  }

  function setWeather(env) {
    if (!sim) return;
    const surface = env?.isSnow ? 'snowAsphalt' : env?.isRain ? 'wetAsphalt' : 'asphalt';
    if (sim.highway.roadSurface !== surface) sim.highway.setRoadSurface(surface);
  }

  // ---- obstacles from the ramp asset -------------------------------------
  function buildObstacles(challenges, roadDistance) {
    for (let i = 0; i < challenges.length; i++) {
      const c = challenges[i];
      let o = obstacleList[i];
      if (!o) {
        o = { key: null, kind: '', s: 0, laneX: 0, halfWidth: 0, halfLen: 0, height: 0, triggered: false };
        obstacleList[i] = o;
      }
      o.key = c;
      o.kind = c.kind;
      o.s = roadDistance - c.z;
      o.laneX = c.laneX;
      o.halfWidth = c.halfWidth;
      o.halfLen = c.halfLen;
      o.height = c.height;
      o.triggered = c.triggered;
    }
    obstacleList.length = challenges.length;
    return obstacleList;
  }

  /** One fixed 1/60 s step. Returns the sim state; sim.events lists what happened. */
  function step(input, challenges, roadDistance) {
    mapControls(input, sim.state.speedKmh, { boostPowerScale }, controls);
    if (autopilot) {
      controls.throttle = autopilot.brake ? 0 : sim.state.speedKmh < autopilot.targetKmh ? 1 : 0;
      controls.brake = autopilot.brake ? 1 : 0;
      controls.steer = autopilot.lane != null ? laneKeepSteer(sim, autopilot.lane, evalRoadInto) : (autopilot.steer || 0);
      controls.handbrake = 0;
      controls.powerScale = 1;
      controls.cruiseAssist = false;
    }
    buildObstacles(challenges, roadDistance);
    const v0 = sim.state.speedMs;
    sim.step(controls, obstacleList, trafficEntries, trafficCount);
    // Measured longitudinal acceleration (g), lightly smoothed for display.
    const a = (sim.state.speedMs - v0) / sim.physics.stepSec / 9.81;
    longAccelG = Number.isFinite(a) ? longAccelG + (a - longAccelG) * 0.25 : 0;
    return sim.state;
  }

  /** PH.2 dynamics snapshot for the overlay and the JSON report. */
  function dynamics() {
    if (!sim) return null;
    const veh = sim.vehicle;
    const st = veh.steering;
    const wheels = veh.wheels.wheels
      ? veh.wheels.wheels.map((w) => ({
        id: w.id,
        contact: w.inContact ? w.contactMode : 'none',
        lengthM: +w.length.toFixed(4),
        travelFromStaticMm: +((w.c.staticLength - w.length) * 1000).toFixed(1),
        springN: Math.round(w.springN),
        damperN: Math.round(w.damperN),
        bumpStopN: Math.round(w.bumpN),
        antiRollN: Math.round(w.antiRollN),
        loadN: Math.round(w.loadN),
        tractionN: Math.round(w.inContact ? w.gripMu * w.loadN : 0),
        frictionUse: +w.frictionUse.toFixed(3),
        slipAngleDeg: +(w.slipAngle * 57.2958).toFixed(2),
      }))
      : null;
    return {
      handling,
      throttleRequest: controls.throttle ?? 0,
      brakeRequest: controls.brake ?? 0,
      cruiseAssist: !!controls.cruiseAssist,
      longitudinalAccelG: +longAccelG.toFixed(3),
      limiter: veh.drivetrain.state.limiter ?? 0,
      steering: {
        mode: st.mode ?? 'ph1',
        input: controls.steer ?? 0,
        request: st.request ?? null,
        wheelAngleDeg: +(st.angle * 57.2958).toFixed(3),
        lockDeg: +(st.maxAngleAt(sim.state.speedMs) * 57.2958).toFixed(3),
        assistCapped: !!st.capped,
      },
      availableTractionN: wheels ? wheels.reduce((acc, w) => acc + w.tractionN, 0) : null,
      wheels,
      contactStats: veh.wheels.stats ? { ...veh.wheels.stats } : null,
    };
  }

  // ---- traffic -------------------------------------------------------------
  /**
   * NVDE traffic update: the legacy AI (lane choice, ramp dodging, weaving,
   * recycling) with speeds read as real km/h (legacy speed x 345) and moved
   * by real metres, plus the list of nearby cars that get physical bodies.
   */
  function updateTraffic(trafficCars, { worldAdvance, dt, roadDistance, playerLaneX, maxBotCount, maxBotDist,
    lodCutoff, frameIdx, rampAsset, getRoadFrameInto, frameTmp, resetTrafficPosition, pickRandomRoadX, isSafeSpawn,
    onPassBy, nowMs }) {
    trafficCount = 0;
    const blinkPhase = Math.sin(nowMs * 0.015) > 0;
    for (let tIdx = 0; tIdx < trafficCars.length; tIdx++) {
      const traffic = trafficCars[tIdx];
      const ud = traffic.userData;
      if (tIdx >= maxBotCount) {
        traffic.visible = false;
        continue;
      }
      const vMs = (ud.speed * KMH_PER_LEGACY_SPEED) / 3.6;
      const trafficAdvance = vMs * dt;
      ud.z += worldAdvance - trafficAdvance;
      traffic.visible = ud.z > -maxBotDist && ud.z < 95;
      if (ud.z > 90) {
        resetTrafficPosition(traffic, 1200, 2400, playerLaneX);
        continue;
      } else if (ud.z < -3150) {
        resetTrafficPosition(traffic, 900, 2000, playerLaneX);
        continue;
      }
      if (!traffic.visible) continue;
      const isFarLod = ud.z < -lodCutoff;
      ud.setLod?.(isFarLod);
      if (!isFarLod) for (const w of ud.wheels) w.rotation.x -= trafficAdvance / 0.45;

      let shiftingDir = 0;
      const runLaneAi = ud.z >= -450 || ((frameIdx + tIdx) & 3) === 0;
      const avoid = runLaneAi ? rampAsset.getClearLaneForTraffic(ud.laneX, ud.z) : null;
      // Lateral rates: legacy units per 1/60 s step are lateral metres (u is metres in both modes).
      const step = dt * 60;
      if (avoid) {
        ud.targetX = avoid.escapeX;
        const xDiff = avoid.escapeX - ud.laneX;
        if (Math.abs(xDiff) > 0.05) {
          shiftingDir = Math.sign(xDiff);
          ud.laneX += shiftingDir * Math.min(Math.abs(xDiff), (avoid.inOverlapZone ? 0.68 : 0.26) * step);
        }
      } else if (runLaneAi && ud.canWeave && ud.z < -95 && ud.z > -1650) {
        ud.laneTimer -= dt;
        if (ud.laneTimer <= 0) {
          ud.laneTimer = 1.8 + Math.random() * 2.8;
          const nextX = pickRandomRoadX(Math.random() < 0.35, playerLaneX);
          if (isSafeSpawn(nextX, ud.z)) ud.targetX = nextX;
        }
        const xDiff = ud.targetX - ud.laneX;
        if (Math.abs(xDiff) > 0.06) {
          shiftingDir = Math.sign(xDiff);
          ud.laneX += shiftingDir * Math.min(Math.abs(xDiff), 0.055 * step);
        }
      }
      if (ud.leftSignal && ud.rightSignal) {
        ud.leftSignal.visible = shiftingDir < 0 && blinkPhase;
        ud.rightSignal.visible = shiftingDir > 0 && blinkPhase;
      }
      const ft = getRoadFrameInto(frameTmp, roadDistance, ud.z);
      traffic.position.set(ft.x + ud.laneX, ft.y, ud.z);
      traffic.rotation.set(ft.pitch, ft.yaw - shiftingDir * 0.08, 0);

      const dx = ud.laneX - playerLaneX;
      if (!ud.passed && ud.z > 2.2 && ud.z < 18 && Math.abs(dx) < 18) {
        ud.passed = true;
        onPassBy?.(dx, Math.max(0.35, Math.min(1.2, Math.abs(worldAdvance - trafficAdvance) * 0.5)));
      }

      // Nearby cars become physical (kinematic) stand-ins next step.
      if (ud.z > -70 && ud.z < 30 && Math.abs(dx) < 14 && trafficCount < sim.traffic.poolSize) {
        let e = trafficEntries[trafficCount];
        if (!e) {
          e = { key: null, s: 0, laneX: 0, halfWidth: 1, height: 1.5, halfLength: 2.4, yawOffset: 0 };
          trafficEntries[trafficCount] = e;
        }
        const dims = TRAFFIC_DIMS[ud.type] || TRAFFIC_DIMS.sedan;
        e.key = traffic;
        e.s = roadDistance - ud.z;
        e.laneX = ud.laneX;
        e.halfWidth = dims.halfWidth;
        e.height = dims.height;
        e.halfLength = ud.halfZ || 2.5;
        e.yawOffset = -shiftingDir * 0.08;
        trafficCount += 1;
      }
    }
  }

  // ---- render sync -----------------------------------------------------------
  const pos = { x: 0, y: 0, z: 0 };
  const qPrev = new THREE.Quaternion();
  const qCurr = new THREE.Quaternion();
  function syncVisuals(alpha) {
    if (!sim || !runActive) return;
    const a = Math.max(0, Math.min(1, alpha));
    sim.renderPose(a, pos);
    carGroup.position.set(pos.x, pos.y, pos.z);
    const { prev, curr } = sim.vehicle.pose;
    qPrev.set(prev.q.x, prev.q.y, prev.q.z, prev.q.w);
    qCurr.set(curr.q.x, curr.q.y, curr.q.z, curr.q.w);
    carGroup.quaternion.slerpQuaternions(qPrev, qCurr, a);
    if (pivots.length === 4) {
      for (let i = 0; i < 4; i++) {
        const w = sim.vehicle.wheelRender[i];
        const p = pivots[i];
        p.pivot.position.y = (w.prevY + (w.y - w.prevY) * a) * VISUAL_SCALE;
        if (i < 2) p.pivot.rotation.y = -w.steer; // three.js +y rotation = turn left
        p.spin.rotation.x = -w.spin;
      }
    }
  }

  // ---- camera ------------------------------------------------------------------
  const camState = {
    init: false,
    yaw: 0,
    pitch: 0,
    roll: 0,
    pos: new THREE.Vector3(),
    fov: 72,
    snaps: 0,
  };
  const lastTarget = { x: NaN, y: NaN, z: NaN };
  function resetCamera() {
    camState.init = false;
    lastTarget.x = NaN;
  }
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const target = new THREE.Vector3();
  const desired = new THREE.Vector3();
  const look = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const camQ = new THREE.Quaternion();
  const camEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const localA = new THREE.Vector3();
  const localB = new THREE.Vector3();

  /**
   * NVDE camera. cfg is the game's CAMERA_VIEWS entry. Chase modes follow
   * the car's heading and part of its pitch and roll with frame-rate
   * independent smoothing; the vertical follow is softer than the
   * horizontal so landings and suspension travel read as mass. Cockpit and
   * bonnet views are rigidly attached to the chassis (full physical pitch
   * and roll). The camera never writes the chassis.
   */
  function updateCamera(dt, cfg, { speedRatio = 0, boost = false, shake = 0, cockpitOffsets = null } = {}) {
    if (!sim) return;
    const t = sim.vehicle.telemetry;
    euler.setFromQuaternion(carGroup.quaternion, 'YXZ');
    if (!camState.init) {
      camState.yaw = chaseHeading(carGroup.quaternion, camState.yaw);
      camState.pitch = 0;
      camState.roll = 0;
      camState.fov = cfg.baseFov;
      camState.init = true;
      camState.pos.set(NaN, NaN, NaN);
    }
    const targetFov = cfg.baseFov + speedRatio * 14 + (boost ? 4 : 0) + (t.airborne ? 3 : 0);
    camState.fov += (targetFov - camState.fov) * (1 - Math.exp(-dt * 4));
    camera.fov = camState.fov;
    camera.updateProjectionMatrix();

    if (cfg.mode === 'cockpit' || cfg.mode === 'bonnet') {
      carGroup.updateMatrixWorld(true);
      const [cx, cy, cz] = cockpitOffsets?.[cfg.mode] || [0, 1.28, -1.55];
      localA.set(cx + (Math.random() - 0.5) * shake * 0.2, cy + (Math.random() - 0.5) * shake * 0.2, cz);
      localB.set(cx, cy - 0.18, cz - 40);
      carGroup.localToWorld(localA);
      carGroup.localToWorld(localB);
      camera.position.copy(localA);
      camera.up.set(0, 1, 0).applyQuaternion(carGroup.quaternion);
      camera.lookAt(localB);
      camera.up.set(0, 1, 0);
      camState.pos.copy(camera.position);
      camState.yaw = chaseHeading(carGroup.quaternion, camState.yaw);
      return;
    }

    // PH.1H: heading, pitch and roll from the chassis axes (continuous through
    // tumbles), not from an Euler decomposition that flips at ±90° pitch.
    const cq = carGroup.quaternion;
    const heading = chaseHeading(cq, camState.yaw);
    const fwd = rotateVec(cq, 0, 0, -1);
    const chassisPitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
    const kYaw = 1 - Math.exp(-dt * (t.airborne ? 2.2 : 5.5));
    camState.yaw += angleDiff(heading, camState.yaw) * kYaw;
    const kPitch = 1 - Math.exp(-dt * (t.airborne ? 0.8 : 3));
    const wantPitch = t.airborne ? camState.pitch : Math.max(-0.25, Math.min(0.25, chassisPitch * 0.6));
    camState.pitch += (wantPitch - camState.pitch) * kPitch;
    const kRoll = 1 - Math.exp(-dt * 3);
    camState.roll += (Math.max(-0.08, Math.min(0.08, chaseRoll(cq) * 0.15)) - camState.roll) * kRoll;

    const dist = cfg.dist / VISUAL_SCALE + speedRatio * 0.8 + (t.airborne ? 1.6 : 0) - (boost ? 0.5 : 0);
    const height = cfg.height / VISUAL_SCALE + (t.airborne ? 0.6 : 0);
    target.set(carGroup.position.x, carGroup.position.y + 0.9, carGroup.position.z);
    // A teleport, restart or recovery is a reset, not motion: snap instead of gliding.
    if (isDiscontinuity(lastTarget, target)) {
      camState.pos.set(NaN, NaN, NaN);
      camState.yaw = heading;
      camState.snaps += 1;
    }
    lastTarget.x = target.x;
    lastTarget.y = target.y;
    lastTarget.z = target.z;
    camEuler.set(-camState.pitch * 0.5, camState.yaw, 0, 'YXZ');
    camQ.setFromEuler(camEuler);
    offset.set(0, height, dist).applyQuaternion(camQ);
    desired.copy(target).add(offset);
    if (!Number.isFinite(camState.pos.x)) camState.pos.copy(desired);
    const kH = 1 - Math.exp(-dt * 14);
    const kV = 1 - Math.exp(-dt * 6.5);
    camState.pos.x += (desired.x - camState.pos.x) * kH;
    camState.pos.z += (desired.z - camState.pos.z) * kH;
    camState.pos.y += (desired.y - camState.pos.y) * kV;
    // Keep the camera from dropping into the car on hard landings.
    if (camState.pos.y < target.y + 0.4) camState.pos.y = target.y + 0.4;
    camera.position.copy(camState.pos);
    if (shake > 0) {
      camera.position.x += (Math.random() - 0.5) * shake;
      camera.position.y += (Math.random() - 0.5) * shake;
    }
    const ahead = ((cfg.lookAhead || 56) / VISUAL_SCALE) * 0.55;
    look.set(-Math.sin(camState.yaw) * ahead, 0.25, -Math.cos(camState.yaw) * ahead).add(target);
    camera.up.set(0, 1, 0);
    camera.lookAt(look);
    if (camState.roll) camera.rotateZ(camState.roll);
  }

  // ---- stats / report ------------------------------------------------------------
  const frameLifetime = { n: 0, sum: 0 };
  function recordFrame(dtSec) {
    if (!runActive || !(dtSec > 0)) return;
    frameRing[frameCount % RING] = dtSec * 1000;
    frameCount += 1;
    frameLifetime.n += 1;
    frameLifetime.sum += dtSec * 1000;
  }

  /** Window = last RING frames; lifetime* = the whole run. */
  function frameStats() {
    const w = ringStats(frameRing, frameCount);
    return { ...w, avgFps: w.mean > 0 ? 1000 / w.mean : 0, lifetimeFrames: frameLifetime.n, lifetimeAvgFps: frameLifetime.sum > 0 ? (1000 * frameLifetime.n) / frameLifetime.sum : 0 };
  }

  /**
   * Development scenario start (PH.1H): put the car on the road at the
   * current road distance and lateral offset `lane`, aligned with the road
   * plus `yawOffsetRad`, moving at `kmh`. Only the start pose and velocity
   * are set; everything afterwards is the simulation.
   */
  function launchAt({ lane = 0, kmh = 0, yawOffsetRad = 0 } = {}) {
    if (!sim) return;
    const s = sim.state.carS;
    sim.restart(s, lane);
    const fr = {};
    evalRoadInto(fr, s);
    const q = quatFromEulerXYZ(fr.pitch, fr.yaw + yawOffsetRad, 0);
    sim.vehicle.body.setRotation(q, true);
    const v = kmh / 3.6;
    const f = rotateVec(q, 0, 0, -1);
    sim.vehicle.body.setLinvel({ x: f.x * v, y: f.y * v, z: f.z * v }, true);
    resetCamera();
  }

  let autopilot = null;
  function setAutopilot(cfg) {
    autopilot = cfg ? { targetKmh: 0, lane: null, steer: 0, brake: false, ...cfg } : null;
  }

  function diagnostics() {
    if (!sim) return null;
    const timing = sim.timing();
    const frame = frameStats();
    return {
      physicsVersion: sim.state.physicsVersion,
      rulesetId: sim.state.rulesetId,
      state: sim.state,
      telemetry: sim.vehicle.telemetry,
      counts: sim.counts(),
      timing,
      frame,
      highway: { ...sim.highway.stats, sOrigin: sim.highway.sOrigin, roadSurface: sim.highway.roadSurface },
      traffic: { ...sim.traffic.stats },
      nanRecoveries: sim.vehicle.nanRecoveries,
      heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null,
      wasmMB: getWasmMemoryBytes() != null ? getWasmMemoryBytes() / 1048576 : null,
      load: loadInfo,
      controls,
      tuning: { steerAssistG, handling: tuning.handling ?? null, steering: tuning.steering ?? null, ramps: tuning.ramps || 'smooth', drivetrain },
      dynamics: dynamics(),
    };
  }

  loadInfo.loadMs = tLoaded - tLoad0;

  // A.1: the recorded engine's telemetry frame (nvde-audio-2), refilled on request.
  const audioFrame = createAudioFrame();
  function readAudioFrame() {
    if (!sim) return null;
    return fillAudioFrame(audioFrame, sim.vehicle.telemetry, sim.events);
  }

  return {
    readAudioFrame,
    get sim() {
      return sim;
    },
    get runActive() {
      return runActive;
    },
    loadInfo,
    get handling() {
      return handling;
    },
    get spec() {
      return spec;
    },
    get car() {
      return car;
    },
    setCar,
    dynamics,
    rapierStats: getRapierLoadStats(),
    get boostPowerScale() {
      return boostPowerScale;
    },
    beginRun,
    endRun,
    restoreVisuals,
    setWeather,
    step,
    updateTraffic,
    syncVisuals,
    updateCamera,
    recordFrame,
    frameStats,
    diagnostics,
    setAutopilot,
    launchAt,
    resetCamera,
    get cameraSnaps() {
      return camState.snaps;
    },
    recover: () => {
      sim?.recover('manual');
      resetCamera();
    },
  };
}
