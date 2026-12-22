#!/usr/bin/env node
/**
 * PH.1H handling study (Node, render-free, reproducible): the measurements
 * behind the handling section of the PH.1H report.
 *
 *   node scripts/ph1h-handling-study.mjs [out.json]
 *
 * Straight flat road, Aventador, inputs through the game's own key mapping
 * (mapControls: digital keys → full throttle / brake / steering lock).
 *   - acceleration 0-100, 0-200 km/h, with and without nitro
 *   - braking 100-0 and 200-0 on dry, wet and snow asphalt
 *   - steering: a key held for 0.2 s / 0.5 s / 2 s at 60-290 km/h, with the
 *     PH.1 steering (no assist) and with the PH.1H digital-input assist
 *   - handbrake at 60 km/h
 * Outputs metrics only; nothing in the simulation is changed for the study.
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor } from '../src/physics/highwaySim.js';
import { AVENTADOR_SPEC, withSteeringAssist } from '../src/physics/vehicleSpec.js';
import { getCarById } from '../src/config/cars.js';

const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const D = 180 / Math.PI;
const nitro = boostPowerScaleFor(getCarById('nitro-xgt'));

export function makeSim(RAPIER, spec = AVENTADOR_SPEC, surface = 'asphalt') {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec });
  if (surface !== 'asphalt') {
    sim.highway.setRoadSurface(surface);
    sim.restart(0, 0);
  }
  return sim;
}

function launch(sim, kmh, lane = 0) {
  sim.restart(0, lane);
  sim.vehicle.body.setLinvel({ x: 0, y: 0, z: -kmh / 3.6 }, true);
}

function heading(sim) {
  const q = sim.vehicle.body.rotation();
  const fx = 2 * (q.x * q.z + q.w * q.y) * -1;
  const fz = (1 - 2 * (q.x * q.x + q.y * q.y)) * -1;
  return Math.atan2(-fx, -fz);
}

export function accel(RAPIER, { boost = false } = {}) {
  const sim = makeSim(RAPIER);
  const c = {};
  const out = { to100: null, to200: null, at10s: 0 };
  for (let i = 1; i <= 60 * 30; i++) {
    mapControls({ accel: true, boost }, sim.state.speedKmh, { boostPowerScale: nitro }, c);
    sim.step(c, [], []);
    const v = sim.state.speedKmh;
    if (out.to100 == null && v >= 100) out.to100 = +(i / 60).toFixed(2);
    if (out.to200 == null && v >= 200) out.to200 = +(i / 60).toFixed(2);
    if (i === 600) out.at10s = +v.toFixed(1);
  }
  out.after30s = +sim.state.speedKmh.toFixed(1);
  sim.dispose();
  return out;
}

export function braking(RAPIER, kmh, surface) {
  const sim = makeSim(RAPIER, AVENTADOR_SPEC, surface);
  launch(sim, kmh);
  const c = {};
  const s0 = sim.state.carS;
  let t = 0;
  let maxDecelG = 0;
  let prev = sim.state.speedMs;
  for (let i = 1; i < 60 * 30; i++) {
    mapControls({ brake: true }, sim.state.speedKmh, {}, c);
    sim.step(c, [], []);
    const dv = (prev - sim.state.speedMs) * 60;
    prev = sim.state.speedMs;
    maxDecelG = Math.max(maxDecelG, dv / 9.81);
    t = i / 60;
    if (sim.state.speedKmh <= 1) break;
  }
  const r = { surface, fromKmh: kmh, distanceM: +(sim.state.carS - s0).toFixed(1), timeSec: +t.toFixed(2), peakDecelG: +maxDecelG.toFixed(2), laneDriftM: +sim.state.laneX.toFixed(2) };
  sim.dispose();
  return r;
}

export function steerTap(RAPIER, kmh, holdSec, assistG) {
  const sim = makeSim(RAPIER, withSteeringAssist(AVENTADOR_SPEC, assistG));
  // Start at the right edge and steer left: 34 m of road before the left rail.
  launch(sim, kmh, 15);
  const c = {};
  const h0 = heading(sim);
  let peakYawRate = 0;
  let peakLatG = 0;
  let maxHeadingDeg = 0;
  let reachedRail = false;
  let prev = sim.vehicle.body.linvel();
  for (let i = 0; i < 60 * 3; i++) {
    const holding = i < holdSec * 60;
    mapControls({ left: holding }, sim.state.speedKmh, {}, c);
    c.throttle = sim.state.speedKmh < kmh ? 0.6 : 0; // hold the speed (no cruise assist)
    sim.step(c, [], []);
    const v = sim.vehicle.body.linvel();
    const q = sim.vehicle.body.rotation();
    // Chassis right axis in world space.
    const rx = 1 - 2 * (q.y * q.y + q.z * q.z);
    const rz = 2 * (q.x * q.z - q.w * q.y);
    const ax = (v.x - prev.x) * 60;
    const az = (v.z - prev.z) * 60;
    prev = v;
    if (sim.state.laneX < -16) {
      reachedRail = true;
      break;
    }
    peakLatG = Math.max(peakLatG, Math.abs(ax * rx + az * rz) / 9.81);
    peakYawRate = Math.max(peakYawRate, Math.abs(sim.vehicle.body.angvel().y) * D);
    const dh = Math.abs(Math.atan2(Math.sin(heading(sim) - h0), Math.cos(heading(sim) - h0))) * D;
    maxHeadingDeg = Math.max(maxHeadingDeg, dh);
  }
  const r = {
    kmh,
    holdSec,
    assistG: assistG || 'off (PH.1)',
    peakYawRateDegS: +peakYawRate.toFixed(1),
    peakLateralG: +peakLatG.toFixed(2),
    maxHeadingChangeDeg: +maxHeadingDeg.toFixed(1),
    lateralMoveM: +(sim.state.laneX - 15).toFixed(2),
    endSpeedKmh: +sim.state.speedKmh.toFixed(0),
    reachedLeftRail: reachedRail,
    spun: maxHeadingDeg > 90,
  };
  sim.dispose();
  return r;
}

export function handbrake(RAPIER, kmh = 60) {
  const sim = makeSim(RAPIER);
  launch(sim, kmh);
  const c = {};
  const h0 = heading(sim);
  let maxH = 0;
  for (let i = 0; i < 60 * 3; i++) {
    mapControls({ left: i < 90, handbrake: i < 60 }, sim.state.speedKmh, {}, c);
    c.throttle = 0;
    sim.step(c, [], []);
    maxH = Math.max(maxH, Math.abs(Math.atan2(Math.sin(heading(sim) - h0), Math.cos(heading(sim) - h0))) * D);
  }
  const r = { fromKmh: kmh, headingChangeDeg: +maxH.toFixed(1), endSpeedKmh: +sim.state.speedKmh.toFixed(0) };
  sim.dispose();
  return r;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outPath = process.argv[2] || 'docs/physics/ph1h-evidence/handling-study.json';
  const { RAPIER } = await loadRapier();
  const report = { kind: 'nvde-ph1h-handling-study', createdAt: new Date().toISOString(), car: 'nitro-xgt (Aventador)', inputs: 'game key mapping (mapControls)' };
  report.acceleration = { normal: accel(RAPIER), nitro: accel(RAPIER, { boost: true }) };
  report.braking = [];
  for (const surface of ['asphalt', 'wetAsphalt', 'snowAsphalt']) for (const kmh of [100, 200]) report.braking.push(braking(RAPIER, kmh, surface));
  report.steering = [];
  for (const assist of [null, 1.0, 1.3]) for (const kmh of [60, 120, 200, 290]) for (const hold of [0.1, 0.25, 0.5]) report.steering.push(steerTap(RAPIER, kmh, hold, assist));
  report.handbrake = handbrake(RAPIER, 60);
  fs.mkdirSync(outPath.replace(/\/[^/]+$/, ''), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.acceleration), '\n', report.braking.map((b) => `${b.surface} ${b.fromKmh}: ${b.distanceM} m ${b.peakDecelG} g`).join('\n '));
  for (const r of report.steering) console.log(`${String(r.assistG).padEnd(11)} ${String(r.kmh).padStart(3)} km/h hold ${r.holdSec}s  yaw ${r.peakYawRateDegS}°/s  lat ${r.peakLateralG} g  heading ${r.maxHeadingChangeDeg}°  move ${r.lateralMoveM} m  end ${r.endSpeedKmh}  ${r.spun ? 'SPUN' : ''} ${r.reachedLeftRail ? 'RAIL' : ''}`);
  console.log('handbrake', JSON.stringify(report.handbrake));
}
