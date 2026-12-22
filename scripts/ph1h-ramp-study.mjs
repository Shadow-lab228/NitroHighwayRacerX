#!/usr/bin/env node
/**
 * PH.1H controlled ramp study (development tool, Node, render-free).
 *
 * Reproducible scenarios on the real NVDE simulation (same Rapier build,
 * same vehicle, same ramp hull as the game) with a straight, flat road so
 * that only the ramp causes rotation. Each run records, step by step:
 * wheel contact sequence on the ramp deck, suspension compression and
 * bump-stop hits, chassis contacts with the ramp, roll / pitch, angular
 * velocity, airtime and landing load. Nothing here alters the physics: the
 * study only places the car and holds a speed with throttle.
 *
 *   node scripts/ph1h-ramp-study.mjs [out.json]
 *
 * A geometry sweep (one-sided hits on lower wedges) separates the effect of
 * ramp height from suspension or chassis effects. Those lower wedges are
 * study variants only; the game's ramps are unchanged.
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim } from '../src/physics/highwaySim.js';
import { quatFromEulerXYZ } from '../src/physics/highway.js';
import { AVENTADOR_SPEC } from '../src/physics/vehicleSpec.js';

export const RAMPS = Object.freeze({
  launch: { kind: 'launch', width: 5.4, length: 16, height: 3.0 },
  mega: { kind: 'mega', width: 9.6, length: 34, height: 7.8 },
});

const DEG = 180 / Math.PI;
const flatRoad = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};

/** Static rollover angle: the CoM passes over the low-side contact line. */
export function staticRolloverDeg(spec = AVENTADOR_SPEC) {
  const track = Math.min(spec.dimensions.trackFront, spec.dimensions.trackRear);
  return Math.atan(track / 2 / spec.comHeight) * DEG;
}

/**
 * Lift of one side of the car that alone reaches the static rollover angle
 * (the other side's wheels stay on the road).
 */
export function rolloverLiftM(spec = AVENTADOR_SPEC) {
  const track = Math.min(spec.dimensions.trackFront, spec.dimensions.trackRear);
  return track * Math.sin(staticRolloverDeg(spec) / DEG);
}

/**
 * One scenario. lane: car lateral offset from the ramp centre (+ = car to
 * the right, its LEFT wheels meet the ramp). yawDeg: approach angle (+ turns
 * the nose to the left, towards a ramp on the left).
 */
export function runRampScenario(RAPIER, { name, ramp = RAMPS.launch, lane = 0, yawDeg = 0, kmh = 100, seconds = null, spec = AVENTADOR_SPEC, rampProfile = null } = {}) {
  // Long enough to reach the ramp, cross it and settle (or finish rolling).
  if (seconds == null) seconds = (45 + ramp.length) / (kmh / 3.6) + 5;
  const S0 = 1000;
  const rampS = S0 + 45;
  const sim = createHighwaySim(RAPIER, { evalRoadInto: flatRoad, startS: S0, spec, rampProfile });
  sim.restart(S0, lane);
  const yaw = yawDeg / DEG;
  if (yaw) sim.vehicle.body.setRotation(quatFromEulerXYZ(0, yaw, 0), true);
  const v = kmh / 3.6;
  sim.vehicle.body.setLinvel({ x: -Math.sin(yaw) * v, y: 0, z: -Math.cos(yaw) * v }, true);
  const obstacles = [{ key: 'R', kind: ramp.kind, s: rampS, laneX: 0, halfWidth: ramp.width / 2, halfLen: ramp.length / 2, height: ramp.height, triggered: false }];

  const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  const out = {
    name,
    ramp: { ...ramp, slopeDeg: +(Math.atan(ramp.height / ramp.length) * DEG).toFixed(2), deckHeightM: ramp.height + 0.04 },
    approach: { lateralOffsetM: lane, yawDeg, speedKmh: kmh },
    wheelContact: { firstOnRamp: null, sequence: [] },
    suspension: { maxCompression: [0, 0, 0, 0], bumpStopSteps: [0, 0, 0, 0] },
    chassis: { rampContactSteps: 0, maxRampContactN: 0, otherContactSteps: 0 },
    maxRollDeg: 0,
    maxPitchDeg: 0,
    cumulativeRollDeg: 0,
    peakRollRateDegS: 0,
    peakPitchRateDegS: 0,
    airtimeSec: 0,
    peakHeightM: 0,
    landing: null,
    rollAtTakeoffDeg: null,
    onRampMaxRollDeg: 0,
    finalState: null,
  };
  let cum = 0;
  let prevOn = [false, false, false, false];
  let tookOff = false;
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) {
    c.throttle = sim.state.speedKmh < kmh ? 1 : 0;
    sim.step(c, obstacles, []);
    const t = sim.vehicle.telemetry;
    const on = t.wheelSurface.map((sf) => sf === 'rampSteel');
    for (let k = 0; k < 4; k++) {
      if (on[k] !== prevOn[k]) out.wheelContact.sequence.push({ t: +(i / 60).toFixed(3), wheel: ['FL', 'FR', 'RL', 'RR'][k], event: on[k] ? 'on' : 'off' });
      const comp = t.suspensionCompression[k];
      if (comp > out.suspension.maxCompression[k]) out.suspension.maxCompression[k] = comp;
      if (comp >= 0.98) out.suspension.bumpStopSteps[k] += 1;
    }
    if (out.wheelContact.firstOnRamp == null && on.some(Boolean)) out.wheelContact.firstOnRamp = on.map((x, k) => (x ? ['FL', 'FR', 'RL', 'RR'][k] : null)).filter(Boolean);
    prevOn = on;
    const anyOn = on.some(Boolean);
    if (anyOn) out.onRampMaxRollDeg = Math.max(out.onRampMaxRollDeg, Math.abs(t.roll * DEG));
    for (const e of sim.events) {
      if (e.type === 'collision') {
        if (e.kind === ramp.kind) {
          out.chassis.rampContactSteps += 1;
          out.chassis.maxRampContactN = Math.max(out.chassis.maxRampContactN, e.forceN);
        } else if (e.kind !== 'road') out.chassis.otherContactSteps += 1;
      }
      if (e.type === 'takeoff' && e.fromRamp && !tookOff) {
        tookOff = true;
        out.rollAtTakeoffDeg = +(t.roll * DEG).toFixed(1);
      }
      if (e.type === 'landing' && !out.landing && tookOff) {
        out.landing = { t: +(i / 60).toFixed(3), airTimeSec: +e.airTimeSec.toFixed(3), peakLoadN: Math.round(e.peakLoadN), loadG: +(e.peakLoadN / (spec.massKg * 9.81)).toFixed(2), touchdownOrder: [...(sim.vehicle.touchdown.order || [])], rollAtLandingDeg: +(t.roll * DEG).toFixed(1), cumulativeRollAtLandingDeg: +(cum * DEG).toFixed(1) };
      }
    }
    // PH.2: the landing load is the peak over the touchdown (the PH.2 wheel
    // solver builds load over a few steps; Rapier's ray wheels peak at once).
    if (out.landing && i - Math.round(out.landing.t * 60) <= 30) {
      const peak = Math.max(...t.wheelLoadN) + 0;
      const sum = t.wheelLoadN.reduce((a, b) => a + b, 0);
      if (peak > out.landing.peakLoadN) out.landing.peakLoadN = Math.round(peak);
      const g = +(sum / (spec.massKg * 9.81)).toFixed(2);
      if (!(out.landing.totalLoadG >= g)) out.landing.totalLoadG = g;
    }
    cum += t.angularVelocity.z / 60;
    out.cumulativeRollDeg = Math.abs(cum * DEG) > Math.abs(out.cumulativeRollDeg) ? cum * DEG : out.cumulativeRollDeg;
    out.maxRollDeg = Math.max(out.maxRollDeg, Math.abs(t.roll * DEG));
    out.maxPitchDeg = Math.max(out.maxPitchDeg, Math.abs(t.pitch * DEG));
    out.peakRollRateDegS = Math.max(out.peakRollRateDegS, Math.abs(t.angularVelocity.z * DEG));
    out.peakPitchRateDegS = Math.max(out.peakPitchRateDegS, Math.abs(t.angularVelocity.x * DEG));
    out.airtimeSec = Math.max(out.airtimeSec, t.airTimeSec);
    out.peakHeightM = Math.max(out.peakHeightM, sim.state.relY);
    if (!Number.isFinite(sim.state.carS)) throw new Error(`${name}: invalid state`);
  }
  const st = sim.state;
  out.finalState = { upright: Math.abs(sim.vehicle.telemetry.roll * DEG) < 60, rollDeg: +(sim.vehicle.telemetry.roll * DEG).toFixed(1), speedKmh: +st.speedKmh.toFixed(1), autoRecoveries: st.autoRecoveries, nanRecoveries: sim.vehicle.nanRecoveries };
  for (const k of ['maxRollDeg', 'maxPitchDeg', 'cumulativeRollDeg', 'peakRollRateDegS', 'peakPitchRateDegS', 'airtimeSec', 'peakHeightM', 'onRampMaxRollDeg']) out[k] = +out[k].toFixed(2);
  out.suspension.maxCompression = out.suspension.maxCompression.map((x) => +x.toFixed(3));
  out.chassis.maxRampContactN = Math.round(out.chassis.maxRampContactN);
  sim.dispose();
  return out;
}

/** The commissioned scenario matrix plus the geometry sweep. */
export function studyMatrix() {
  const speeds = { low: 20, medium: 60, high: 120 };
  const list = [];
  for (const [band, kmh] of Object.entries(speeds)) {
    list.push({ name: `full-width launch ramp, ${band} ${kmh} km/h`, ramp: RAMPS.launch, lane: 0, kmh });
    list.push({ name: `left-side ramp (left wheels), ${band} ${kmh} km/h`, ramp: RAMPS.launch, lane: 3.0, kmh });
    list.push({ name: `right-side ramp (right wheels), ${band} ${kmh} km/h`, ramp: RAMPS.launch, lane: -3.0, kmh });
    list.push({ name: `partial front-wheel contact (6° approach), ${band} ${kmh} km/h`, ramp: RAMPS.launch, lane: 6.0, yawDeg: 6, kmh });
    list.push({ name: `asymmetric landing (2° yaw across the deck), ${band} ${kmh} km/h`, ramp: RAMPS.launch, lane: 0.8, yawDeg: 2, kmh });
  }
  for (const kmh of [40, 80, 160]) list.push({ name: `left-side ramp (left wheels), ${kmh} km/h`, ramp: RAMPS.launch, lane: 3.0, kmh });
  list.push({ name: 'full-width mega ramp, 160 km/h', ramp: RAMPS.mega, lane: 0, kmh: 160 });
  // Geometry sweep: same one-sided hit, lower wedges (study only).
  for (const h of [0.5, 1.0, 1.5, 2.0]) {
    for (const kmh of [60, 120]) list.push({ name: `sweep: left-side ${h} m wedge, ${kmh} km/h`, ramp: { kind: 'launch', width: 5.4, length: 16, height: h }, lane: 3.0, kmh, sweep: true });
  }
  return list;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outPath = process.argv[2] || 'docs/physics/ph1h-evidence/ramp-study.json';
  const { RAPIER } = await loadRapier();
  const results = studyMatrix().map((sc) => runRampScenario(RAPIER, sc));
  const report = {
    kind: 'nvde-ph1h-ramp-study',
    createdAt: new Date().toISOString(),
    road: 'straight flat test road (isolates the ramp); ramp hull identical to the game',
    vehicle: { id: 'nitro-xgt (Aventador)', massKg: AVENTADOR_SPEC.massKg, trackFrontM: AVENTADOR_SPEC.dimensions.trackFront, trackRearM: AVENTADOR_SPEC.dimensions.trackRear, comHeightM: AVENTADOR_SPEC.comHeight, wheelbaseM: AVENTADOR_SPEC.dimensions.wheelbase, suspensionTravelM: AVENTADOR_SPEC.suspension.maxTravel },
    staticRolloverDeg: +staticRolloverDeg().toFixed(1),
    oneSideLiftForRolloverM: +rolloverLiftM().toFixed(2),
    results,
  };
  fs.mkdirSync(outPath.replace(/\/[^/]+$/, ''), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`static rollover ${report.staticRolloverDeg}°, one-side lift ${report.oneSideLiftForRolloverM} m`);
  for (const r of results) {
    console.log(pad(r.name, 62), pad(`first ${r.wheelContact.firstOnRamp?.join('+') ?? '-'}`, 14), pad(`rollOnRamp ${r.onRampMaxRollDeg}`, 18), pad(`cumRoll ${r.cumulativeRollDeg}`, 18), pad(`air ${r.airtimeSec}`, 10), pad(`bump ${r.suspension.bumpStopSteps.join('/')}`, 16), pad(`chassis ${r.chassis.rampContactSteps}`, 12), `land ${r.landing ? r.landing.loadG + 'g' : '-'}`, `upright ${r.finalState.upright}`);
  }
}
