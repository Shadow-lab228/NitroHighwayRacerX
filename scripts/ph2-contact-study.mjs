#!/usr/bin/env node
/**
 * PH.2 wheel contact study (Node, render-free, reproducible).
 *
 *   node scripts/ph2-contact-study.mjs [out.json]
 *
 * 1. Seam / vertex probes on the real highway colliders (real road function,
 *    src/core/roadSpline.js): a grid every 0.5 m along the road (every 6 m
 *    vertex row and every 48 m segment seam included) × 10 lateral positions,
 *    probed with (a) the PH.1 single ray and (b) the PH.2 tyre-sized cylinder
 *    sweep, both from 5 m above the road.
 * 2. Live driving: the PH.1H reference car (Rapier ray wheels) and the PH.2
 *    Authentic car drive 3 km of the real highway at 290 km/h; every step,
 *    every wheel that should be on the asphalt is checked for contact.
 * 3. Kerb mount: 60 km/h at 1.5° towards the right kerb (8 cm step); peak
 *    roll rate, peak vertical acceleration of the chassis and the suspension
 *    force jump on the wheel that climbs it.
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, laneKeepSteer } from '../src/physics/highwaySim.js';
import { quatFromEulerXYZ } from '../src/physics/highway.js';
import { specForHandling, PH1H_REFERENCE_SPEC } from '../src/physics/handlingProfiles.js';
import { evaluateRoadAtDistanceInto as road } from '../src/core/roadSpline.js';

const D = 180 / Math.PI;

export function probeStudy(RAPIER) {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, startS: 0 });
  const w = sim.physics.world;
  const f = {};
  const cyl = new RAPIER.Cylinder(0.1275, 0.33);
  const rot = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
  const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  let probes = 0;
  let rayMiss = 0;
  let shapeMiss = 0;
  let shapeHeightErrMax = 0;
  const rayMissS = new Set();
  for (let s = 2; s < 220; s += 0.5) {
    road(f, s);
    const z = sim.highway.physZ(s);
    for (let k = 0; k < 10; k++) {
      const u = -15 + k * 3.3;
      const x = f.x + u;
      probes += 1;
      ray.origin.x = x; ray.origin.y = f.y + 5; ray.origin.z = z;
      const rh = w.castRay(ray, 20, true, undefined, undefined, undefined, sim.vehicle.body);
      if (!rh) { rayMiss += 1; rayMissS.add(s); }
      const sh = w.castShape({ x, y: f.y + 5, z }, rot, { x: 0, y: -1, z: 0 }, cyl, 0, 20, true, undefined, undefined, undefined, sim.vehicle.body);
      if (!sh) shapeMiss += 1;
      else {
        const bottom = f.y + 5 - sh.time_of_impact - 0.33;
        shapeHeightErrMax = Math.max(shapeHeightErrMax, Math.abs(bottom - (f.y + 0.032)));
      }
    }
  }
  sim.dispose();
  return {
    probes,
    grid: '0.5 m steps along s = 2..220 m (every 6 m vertex row and 48 m seam) × 10 lateral offsets -15..+14.7 m',
    singleRayMisses: rayMiss,
    singleRayMissRowsM: [...rayMissS].sort((a, b) => a - b),
    cylinderSweepMisses: shapeMiss,
    cylinderSurfaceHeightErrorMaxM: +shapeHeightErrMax.toFixed(5),
  };
}

export function liveContactStudy(RAPIER, id, spec, { km = 3, kmh = 290 } = {}) {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: road, startS: 0, spec, rampProfile: 'smooth' });
  const f = {};
  sim.restart(200, 0);
  road(f, 200);
  const n = Math.hypot(f.dxds, f.dyds, 1);
  sim.vehicle.body.setLinvel({ x: (f.dxds / n) * kmh / 3.6, y: (f.dyds / n) * kmh / 3.6, z: (-1 / n) * kmh / 3.6 }, true);
  const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  let wheelSteps = 0;
  let lost = 0;
  let steps = 0;
  const lostByWheel = [0, 0, 0, 0];
  const d0 = sim.state.distanceM;
  while (sim.state.distanceM - d0 < km * 1000 && steps < 60 * 120) {
    c.throttle = sim.state.speedKmh < kmh ? 1 : 0;
    c.steer = laneKeepSteer(sim, 0, road);
    sim.step(c, [], []);
    steps += 1;
    if (steps < 30) continue; // settle
    const t = sim.vehicle.telemetry;
    if (t.airborne || Math.abs(sim.state.laneX) > 15) continue;
    for (let i = 0; i < 4; i++) {
      wheelSteps += 1;
      if (!t.wheelInContact[i]) { lost += 1; lostByWheel[i] += 1; }
    }
  }
  const out = { id, distanceKm: +((sim.state.distanceM - d0) / 1000).toFixed(2), steps, wheelSteps, contactLosses: lost, lostByWheel, contactStats: sim.vehicle.wheels.stats ? { ...sim.vehicle.wheels.stats } : null, nanRecoveries: sim.vehicle.nanRecoveries };
  sim.dispose();
  return out;
}

export function kerbStudy(RAPIER, id, spec, { kmh = 60, yawDeg = -1.5 } = {}) {
  const flat = (o) => { o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0; return o; };
  const sim = createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec, rampProfile: 'smooth' });
  sim.restart(0, 17.6);
  for (let i = 0; i < 30; i++) sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
  const yaw = yawDeg / D;
  sim.vehicle.body.setRotation(quatFromEulerXYZ(0, yaw, 0), true);
  const v = kmh / 3.6;
  sim.vehicle.body.setLinvel({ x: -Math.sin(yaw) * v, y: 0, z: -Math.cos(yaw) * v }, true);
  const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
  let peakRollRate = 0;
  let peakVertAccel = 0;
  let peakLoadJump = 0;
  let prevVy = sim.vehicle.body.linvel().y;
  let prevLoad = Array.from(sim.vehicle.telemetry.wheelLoadN);
  let firstKerb = null;
  const trace = [];
  for (let i = 0; i < 240; i++) {
    c.throttle = sim.state.speedKmh < kmh ? 1 : 0;
    sim.step(c, [], []);
    const t = sim.vehicle.telemetry;
    const vy = sim.vehicle.body.linvel().y;
    const ay = Math.abs(vy - prevVy) * 60;
    prevVy = vy;
    const onKerb = t.wheelSurface.map((s) => s === 'curb');
    if (firstKerb == null && onKerb.some(Boolean)) firstKerb = i;
    if (firstKerb != null && i - firstKerb < 60) {
      peakRollRate = Math.max(peakRollRate, Math.abs(t.angularVelocity.z * D));
      peakVertAccel = Math.max(peakVertAccel, ay / 9.81);
      for (let k = 0; k < 4; k++) peakLoadJump = Math.max(peakLoadJump, Math.abs(t.wheelLoadN[k] - prevLoad[k]));
      trace.push({ step: i - firstKerb, lane: +sim.state.laneX.toFixed(3), rollDeg: +(t.roll * D).toFixed(2), loads: Array.from(t.wheelLoadN).map((x) => Math.round(x)), kerb: onKerb });
    }
    prevLoad = Array.from(t.wheelLoadN);
    if (sim.events.some((e) => e.type === 'collision' && e.kind === 'rail')) break;
  }
  const out = { id, kmh, yawDeg, reachedKerb: firstKerb != null, peakRollRateDegS: +peakRollRate.toFixed(1), peakVerticalAccelG: +peakVertAccel.toFixed(2), peakWheelLoadJumpNPerStep: Math.round(peakLoadJump), trace: trace.slice(0, 24) };
  sim.dispose();
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outPath = process.argv[2] || 'docs/physics/ph2-evidence/contact-study.json';
  const { RAPIER } = await loadRapier();
  const probes = probeStudy(RAPIER);
  console.log('probes', JSON.stringify(probes));
  const configs = [['ph1h-reference', PH1H_REFERENCE_SPEC], ['authentic', specForHandling('authentic')], ['nitrox', specForHandling('nitrox')]];
  const live = configs.map(([id, spec]) => liveContactStudy(RAPIER, id, spec));
  for (const l of live) console.log('live', JSON.stringify(l));
  const kerb = configs.map(([id, spec]) => kerbStudy(RAPIER, id, spec));
  for (const k of kerb) console.log('kerb', k.id, 'reached', k.reachedKerb, 'roll rate', k.peakRollRateDegS, 'vert g', k.peakVerticalAccelG, 'load jump/step', k.peakWheelLoadJumpNPerStep);
  fs.writeFileSync(outPath, JSON.stringify({ kind: 'nvde-ph2-contact-study', createdAt: new Date().toISOString(), node: process.version, probes, live, kerb }, null, 1));
  console.log('wrote', outPath);
}
