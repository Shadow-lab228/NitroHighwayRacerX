#!/usr/bin/env node
/**
 * PH.3 acceleration study (Node, render-free, reproducible). Each handling
 * profile with the PH.3 powertrain and with the PH.2 force drivetrain
 * (`&drivetrain=ph2`), from a standstill and rolling, with and without nitro,
 * through the game's own key mapping (mapControls), on a straight flat road.
 * Also records the gear-change times, the peak rpm and the share of time the
 * clutch slipped.
 *
 *   node scripts/ph3-accel-study.mjs [out.json]
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor } from '../src/physics/highwaySim.js';
import { specForHandling, describeHandling } from '../src/physics/handlingProfiles.js';
import { getCarById } from '../src/config/cars.js';

const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const MARKS = [50, 100, 160, 200, 250, 300];
const NITRO = boostPowerScaleFor(getCarById('nitro-xgt'));
const r2 = (x) => (x == null ? null : +x.toFixed(2));

function makeSim(RAPIER, spec) {
  return createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec, rampProfile: 'smooth' });
}
function launch(sim, kmh = 0) {
  sim.restart(0, 0);
  for (let i = 0; i < 30; i++) sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
  if (kmh > 0) {
    sim.vehicle.body.setLinvel({ x: 0, y: 0, z: -kmh / 3.6 }, true);
    sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
  }
}
function drive(sim, keys, sec, each) {
  const c = {};
  for (let i = 1; i <= sec * 60; i++) {
    mapControls(keys, sim.state.speedKmh, { boostPowerScale: NITRO }, c);
    sim.step(c, [], []);
    if (each(sim, i) === true) return i / 60;
  }
  return null;
}

function study(RAPIER, id, drivetrain) {
  const spec = specForHandling(id, null, { drivetrain });
  const sim = makeSim(RAPIER, spec);
  const out = { profile: id, drivetrain: sim.vehicle.powertrainModel, handling: describeHandling(spec) };
  launch(sim);
  const marks = {};
  const shifts = [];
  let peakRpm = 0;
  let slipSteps = 0;
  let steps = 0;
  let lastGear = sim.vehicle.telemetry.gear;
  drive(sim, { accel: true }, 30, (s, i) => {
    for (const m of MARKS) if (marks[m] == null && s.state.speedKmh >= m) marks[m] = r2(i / 60);
    const t = s.vehicle.telemetry;
    if (Number.isFinite(t.engineRpm)) {
      peakRpm = Math.max(peakRpm, t.engineRpm);
      steps += 1;
      if (!t.clutchLocked) slipSteps += 1;
      if (t.gear !== lastGear) { shifts.push({ to: t.gear, t: r2(i / 60), kmh: Math.round(s.state.speedKmh) }); lastGear = t.gear; }
    }
    return false;
  });
  out.timeToKmh = marks;
  out.speedAfter30sKmh = +sim.state.speedKmh.toFixed(1);
  if (steps) {
    out.gearChanges = shifts;
    out.peakRpm = Math.round(peakRpm);
    out.clutchSlipShareFirst30s = +(slipSteps / steps).toFixed(3);
  }
  launch(sim);
  const nm = {};
  drive(sim, { boost: true }, 30, (s, i) => {
    for (const m of MARKS) if (nm[m] == null && s.state.speedKmh >= m) nm[m] = r2(i / 60);
    return false;
  });
  out.nitroTimeToKmh = nm;
  out.nitroTopKmh = +sim.state.speedKmh.toFixed(1);
  launch(sim, 80);
  out.rolling80to120 = r2(drive(sim, { accel: true }, 20, (s) => s.state.speedKmh >= 120));
  launch(sim, 100);
  out.rolling100to200 = r2(drive(sim, { accel: true }, 30, (s) => s.state.speedKmh >= 200));
  // Throttle latency: first step with ≥ 0.3 g forward from a 100 km/h cruise.
  launch(sim, 100);
  let v0 = sim.state.speedKmh / 3.6;
  out.throttleLatencySec = r2(drive(sim, { accel: true }, 2, (s) => {
    const v = s.state.speedKmh / 3.6;
    const a = (v - v0) * 60 / 9.81;
    v0 = v;
    return a >= 0.3;
  }));
  sim.dispose();
  return out;
}

const { RAPIER } = await loadRapier();
const rows = [];
for (const id of ['authentic', 'sport', 'nitrox']) {
  rows.push(study(RAPIER, id, null));
  rows.push(study(RAPIER, id, 'ph2'));
}
const report = { kind: 'nvde-ph3-acceleration-study', createdAt: new Date().toISOString(), node: process.version, note: '60 Hz, flat straight road, W key held through mapControls; times in seconds of simulated time', rows };
const outPath = process.argv[2];
if (outPath) fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
for (const r of rows) console.log(r.profile.padEnd(9), r.drivetrain.padEnd(10), JSON.stringify(r.timeToKmh), 'nitro', JSON.stringify(r.nitroTimeToKmh), '80-120', r.rolling80to120, '100-200', r.rolling100to200, 'lat', r.throttleLatencySec);
