#!/usr/bin/env node
/**
 * PH.2 handling study (Node, render-free, reproducible): acceleration,
 * response, braking, recovery and steering for Legacy, the PH.1H reference
 * car and the three PH.2 handling profiles, all through the game's own key
 * mapping (mapControls: digital keys → throttle / brake / steering request).
 *
 *   node scripts/ph2-handling-study.mjs [out.json]
 *
 * Legacy is not a physical model: its speed rule (main.js stepSimulation,
 * constants main.js 1187-1191, accelRate / nitroAccelMult / brakePower /
 * topSpeedKMH / boostMaxKMH from src/config/cars.js) is replayed here step by
 * step with the same 1/60 s clock, so the numbers are what the Legacy HUD
 * shows. Legacy's scenery also scrolls 2.63× faster than its HUD speed if a
 * world unit is a metre (PH.0 units audit): `legacyScenerySpeedKmh`.
 *
 * Straight flat road; nothing in the simulation is changed for the study.
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor } from '../src/physics/highwaySim.js';
import { specForHandling, PH1H_REFERENCE_SPEC, describeHandling } from '../src/physics/handlingProfiles.js';
import { getCarById } from '../src/config/cars.js';
import { LEGACY, legacyWorldUnitsPerSecond } from '../src/physics/units.js';

const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const CAR = getCarById('nitro-xgt');
const NITRO = boostPowerScaleFor(CAR);
const MARKS = [50, 100, 160, 200, 300];
const D = 180 / Math.PI;
const r2 = (x) => (x == null ? null : +x.toFixed(2));

// ---- Legacy speed rule (main.js stepSimulation, Aventador) -----------------
const L = Object.freeze({
  unit: LEGACY.BASE_SPEED_KMH_UNIT, // 345 km/h per speed unit
  cruise: 0.34, auto: 0.0022, turbo: 0.0085, nitroAcc: 0.0185, brake: 0.032,
  accelRate: CAR.accelRate, nitroMult: CAR.nitroAccelMult, brakePower: CAR.brakePower,
  top: CAR.topSpeedKMH / LEGACY.BASE_SPEED_KMH_UNIT, boostTop: CAR.boostMaxKMH / LEGACY.BASE_SPEED_KMH_UNIT,
});
function legacyStep(speed, { accel = false, brake = false, nitro = false, steering = false } = {}) {
  let s = speed;
  if (nitro && s > 0.1) s += L.nitroAcc * L.nitroMult;
  else if (accel) s += L.turbo * L.accelRate;
  else if (s < L.cruise) s += L.auto * L.accelRate;
  else if (s > L.top) s -= 0.0055;
  else if (s > L.cruise) s -= 0.0022;
  if (brake) s -= L.brake * L.brakePower * (steering ? 0.25 : 1);
  const cap = nitro && speed > 0.1 ? L.boostTop : L.top;
  return Math.max(0, Math.min(cap, s));
}
function legacyRun(fromKmh, keys, untilKmh, maxSec = 60) {
  let s = fromKmh / L.unit;
  for (let i = 1; i <= maxSec * 60; i++) {
    s = legacyStep(s, keys);
    const k = s * L.unit;
    if ((untilKmh >= fromKmh && k >= untilKmh) || (untilKmh < fromKmh && k <= untilKmh)) return i / 60;
  }
  return null;
}
function legacyStudy() {
  const marks = {};
  for (const m of MARKS) marks[m] = r2(legacyRun(0, { accel: true }, m));
  const nitroMarks = {};
  for (const m of MARKS) nitroMarks[m] = r2(legacyRun(0, { nitro: true }, m));
  // Braking distance 100-0 / 200-0 in HUD metres (km/h integrated over time).
  const brakeDist = (from) => {
    let s = from / L.unit;
    let d = 0;
    let n = 0;
    while (s > 0 && n < 6000) { s = legacyStep(s, { brake: true }); d += (s * L.unit) / 3.6 / 60; n++; }
    return { metres: +d.toFixed(1), sec: r2(n / 60) };
  };
  return {
    id: 'legacy',
    note: 'speed rule replayed from main.js; HUD km/h; not a physical model',
    timeToKmh: marks,
    nitroTimeToKmh: nitroMarks,
    rolling80to120: r2(legacyRun(80, { accel: true }, 120)),
    rolling100to200: r2(legacyRun(100, { accel: true }, 200)),
    nitro100to200: r2(legacyRun(100, { nitro: true }, 200)),
    peakAccelG: +((L.turbo * L.accelRate * L.unit / 3.6 * 60) / 9.81).toFixed(2),
    throttleLatencySec: r2(1 / 60),
    brake100: brakeDist(100),
    brake200: brakeDist(200),
    recover100to200Sec: r2(legacyRun(100, { accel: true }, 200)),
    barrelHit150: { speedAfterKmh: +(Math.max(0.18, (150 / L.unit) * 0.76) * L.unit).toFixed(1), recoverSec: r2(legacyRun(Math.max(0.18, (150 / L.unit) * 0.76) * L.unit, { accel: true }, 150)) },
    topSpeedKmh: CAR.topSpeedKMH,
    nitroTopSpeedKmh: CAR.boostMaxKMH,
    legacyScenerySpeedAt100Kmh: +((legacyWorldUnitsPerSecond(100 / L.unit) * 3.6)).toFixed(0),
  };
}

// ---- NVDE ---------------------------------------------------------------
function makeSim(RAPIER, spec) {
  return createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec, rampProfile: 'smooth' });
}
function launch(sim, kmh, lane = 0) {
  sim.restart(0, lane);
  for (let i = 0; i < 30; i++) sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []); // settle on the springs
  if (kmh > 0) sim.vehicle.body.setLinvel({ x: 0, y: 0, z: -kmh / 3.6 }, true);
}
function drive(sim, keys, stopWhen, maxSec = 60) {
  const c = {};
  for (let i = 1; i <= maxSec * 60; i++) {
    mapControls(keys, sim.state.speedKmh, { boostPowerScale: NITRO }, c);
    sim.step(c, [], []);
    if (stopWhen(sim, i)) return i / 60;
  }
  return null;
}
function holdSpeed(sim, kmh, sec) {
  const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  for (let i = 0; i < sec * 60; i++) {
    c.throttle = Math.max(0, Math.min(1, (kmh - sim.state.speedKmh) / 3));
    sim.step(c, [], []);
  }
}

function nvdeStudy(RAPIER, id, spec) {
  const sim = makeSim(RAPIER, spec);
  const out = { id, handling: describeHandling(spec) };
  // Standing start, W held.
  launch(sim, 0);
  const marks = {};
  let topAt30 = 0;
  drive(sim, { accel: true }, (s, i) => {
    for (const m of MARKS) if (marks[m] == null && s.state.speedKmh >= m) marks[m] = r2(i / 60);
    if (i === 30 * 60) topAt30 = s.state.speedKmh;
    return false;
  }, 30);
  out.timeToKmh = Object.fromEntries(MARKS.map((m) => [m, marks[m] ?? null]));
  out.speedAfter30sKmh = +topAt30.toFixed(1);
  // Standing start with nitro held.
  launch(sim, 0);
  const nm = {};
  drive(sim, { boost: true }, (s, i) => {
    for (const m of MARKS) if (nm[m] == null && s.state.speedKmh >= m) nm[m] = r2(i / 60);
    return false;
  }, 30);
  out.nitroTimeToKmh = Object.fromEntries(MARKS.map((m) => [m, nm[m] ?? null]));
  out.nitroTopSpeedKmh = +sim.state.speedKmh.toFixed(1);
  // Rolling acceleration.
  launch(sim, 80); holdSpeed(sim, 80, 1);
  out.rolling80to120 = r2(drive(sim, { accel: true }, (s) => s.state.speedKmh >= 120, 20));
  launch(sim, 100); holdSpeed(sim, 100, 1);
  out.rolling100to200 = r2(drive(sim, { accel: true }, (s) => s.state.speedKmh >= 200, 30));
  launch(sim, 100); holdSpeed(sim, 100, 1);
  out.nitro100to200 = r2(drive(sim, { boost: true }, (s) => s.state.speedKmh >= 200, 30));
  // Throttle response from a 100 km/h cruise: time to 0.3 g and to 90 % of the 0.5 s accel.
  launch(sim, 100); holdSpeed(sim, 100, 1.5);
  {
    let prev = sim.state.speedMs;
    const a = [];
    drive(sim, { accel: true }, (s, i) => { a.push((s.state.speedMs - prev) * 60 / 9.81); prev = s.state.speedMs; return i >= 30; }, 1);
    const ref = a[a.length - 1];
    out.throttleTo0p3gSec = r2((a.findIndex((x) => x >= 0.3) + 1) / 60);
    out.throttleTo90pctSec = r2((a.findIndex((x) => x >= 0.9 * ref) + 1) / 60);
    out.accelAt100KmhG = r2(ref);
    out.peakAccelG = r2(Math.max(...a));
  }
  // Braking 100-0 and 200-0 (dry), metres and seconds.
  for (const from of [100, 200]) {
    launch(sim, from);
    const d0 = sim.state.distanceM;
    const t = drive(sim, { brake: true }, (s) => s.state.speedKmh <= 0.5, 30);
    out[`brake${from}`] = { metres: +(sim.state.distanceM - d0).toFixed(1), sec: r2(t) };
  }
  // Speed recovery: brake 200 → 100, then W back to 200.
  launch(sim, 200);
  drive(sim, { brake: true }, (s) => s.state.speedKmh <= 100, 20);
  out.recover100to200Sec = r2(drive(sim, { accel: true }, (s) => s.state.speedKmh >= 200, 30));
  // Collision recovery: a barrel cluster (400 kg free mass, inelastic) at 150 km/h.
  launch(sim, 150); holdSpeed(sim, 150, 0.5);
  sim.applyBreakableImpact(400);
  sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
  const after = sim.state.speedKmh;
  out.barrelHit150 = { speedAfterKmh: +after.toFixed(1), recoverSec: r2(drive(sim, { accel: true }, (s) => s.state.speedKmh >= 150, 20)) };
  // Steering: a key tap (0.25 s) at speed, then hands off with cruise / throttle hold.
  out.steering = {};
  for (const kmh of [60, 120, 200, 290]) {
    launch(sim, kmh); holdSpeed(sim, kmh, 0.5);
    const x0 = sim.state.laneX;
    let peakG = 0;
    let maxHead = 0;
    const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
    let pv = sim.vehicle.body.linvel();
    for (let i = 0; i < 90; i++) {
      c.throttle = Math.max(0, Math.min(1, (kmh - sim.state.speedKmh) / 3));
      c.steer = i < 15 ? 1 : 0;
      sim.step(c, [], []);
      const t = sim.vehicle.telemetry;
      // Lateral acceleration: velocity change along the chassis right axis.
      const v = sim.vehicle.body.linvel();
      const q = sim.vehicle.body.rotation();
      const rx = 1 - 2 * (q.y * q.y + q.z * q.z);
      const rz = 2 * (q.x * q.z - q.w * q.y);
      const latG = Math.abs(((v.x - pv.x) * rx + (v.z - pv.z) * rz) * 60) / 9.81;
      pv = v;
      if (latG > peakG) peakG = latG;
      maxHead = Math.max(maxHead, Math.abs(t.yaw));
    }
    out.steering[kmh] = { tap025SidewaysM: +(sim.state.laneX - x0).toFixed(2), peakLatG: r2(peakG), maxHeadingDeg: +(maxHead * D).toFixed(1), spun: maxHead > 1.2 };
  }
  // Low-speed manoeuvring: 30 km/h, full lock held 2 s → turning circle.
  launch(sim, 30); holdSpeed(sim, 30, 0.5);
  {
    const c = { throttle: 0, brake: 0, steer: 1, handbrake: 0, powerScale: 1 };
    let yawRate = 0;
    for (let i = 0; i < 120; i++) { c.throttle = Math.max(0, Math.min(1, (30 - sim.state.speedKmh) / 3)); sim.step(c, [], []); yawRate = sim.vehicle.telemetry.angularVelocity.y; }
    out.lowSpeed30TurningRadiusM = +(Math.abs(sim.state.speedMs / (yawRate || 1e-9))).toFixed(1);
  }
  // Drift: 80 km/h, handbrake + full lock 0.8 s, then counter-steer 1 s (throttle held).
  launch(sim, 80); holdSpeed(sim, 80, 0.5);
  {
    const c = { throttle: 1, brake: 0, steer: -1, handbrake: 1, powerScale: 1 };
    let maxRearSlip = 0;
    let maxYaw = 0;
    for (let i = 0; i < 108; i++) {
      if (i >= 48) { c.handbrake = 0; c.steer = 0.6; }
      sim.step(c, [], []);
      const t = sim.vehicle.telemetry;
      maxRearSlip = Math.max(maxRearSlip, Math.abs(t.wheelSlipAngle[2]), Math.abs(t.wheelSlipAngle[3]));
      maxYaw = Math.max(maxYaw, Math.abs(t.yaw));
    }
    out.drift80 = { maxRearSlipDeg: +(maxRearSlip * D).toFixed(1), maxYawDeg: +(maxYaw * D).toFixed(1), finalSpeedKmh: +sim.state.speedKmh.toFixed(1) };
  }
  out.nanRecoveries = sim.vehicle.nanRecoveries;
  sim.dispose();
  return out;
}

export async function runHandlingStudy() {
  const { RAPIER } = await loadRapier();
  const rows = [legacyStudy(), nvdeStudy(RAPIER, 'ph1h-reference', PH1H_REFERENCE_SPEC)];
  for (const id of ['authentic', 'sport', 'nitrox']) {
    for (const steering of ['direct', 'assisted']) rows.push(nvdeStudy(RAPIER, `${id}/${steering}`, specForHandling(id, steering)));
  }
  return { kind: 'nvde-ph2-handling-study', createdAt: new Date().toISOString(), node: process.version, nitroPowerScale: +NITRO.toFixed(3), rows };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outPath = process.argv[2] || 'docs/physics/ph2-evidence/handling-study.json';
  const res = await runHandlingStudy();
  fs.writeFileSync(outPath, JSON.stringify(res, null, 1));
  for (const r of res.rows) {
    const t = r.timeToKmh;
    console.log(`${r.id.padEnd(20)} 0-50/100/160/200/300 ${MARKS.map((m) => t[m] ?? '-').join(' / ')} | nitro ${MARKS.map((m) => r.nitroTimeToKmh[m] ?? '-').join(' / ')} | 80-120 ${r.rolling80to120} 100-200 ${r.rolling100to200} | thr 0.3g ${r.throttleTo0p3gSec ?? r.throttleLatencySec} | brake100 ${r.brake100.metres} m | rec ${r.recover100to200Sec} | barrel ${JSON.stringify(r.barrelHit150)}`);
    if (r.steering) console.log(`${''.padEnd(20)} tap 60/120/200/290: ${[60, 120, 200, 290].map((k) => `${r.steering[k].tap025SidewaysM} m ${r.steering[k].peakLatG} g`).join(' | ')} | R30 ${r.lowSpeed30TurningRadiusM} m | drift ${JSON.stringify(r.drift80)}`);
  }
  console.log('wrote', outPath);
}
