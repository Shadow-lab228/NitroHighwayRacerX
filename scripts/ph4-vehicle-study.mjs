#!/usr/bin/env node
/**
 * PH.4 vehicle study (Node, render-free, reproducible): every car × handling
 * profile on a straight flat road, through the game's key mapping
 * (mapControls) with the lane-keeping driver used by the benchmarks.
 *
 *   - time to 100 / 200 / 300 km/h (W held), with and without nitro
 *   - speed after 50 s, peak rpm against the limiter
 *   - 100-0 km/h braking distance
 *   - hands-off stability: peak yaw rate in 15 s of full throttle with the
 *     wheel untouched (stopped if the car drifts to the road edge)
 *
 *   node scripts/ph4-vehicle-study.mjs [out.json]
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { createHighwaySim, mapControls, boostPowerScaleFor, laneKeepSteer } from '../src/physics/highwaySim.js';
import { specForHandling, describeHandling, NVDE_SUPPORTED_CAR_IDS } from '../src/physics/handlingProfiles.js';
import { getCarById } from '../src/config/cars.js';

const flat = (o) => {
  o.x = 0; o.y = 0; o.yaw = 0; o.pitch = 0; o.bank = 0; o.dxds = 0; o.dyds = 0;
  return o;
};
const r2 = (x) => (x == null ? null : +x.toFixed(2));
const { RAPIER } = await loadRapier();
const make = (spec) => {
  const sim = createHighwaySim(RAPIER, { evalRoadInto: flat, startS: 0, spec, rampProfile: 'smooth' });
  sim.restart(0, 0);
  for (let i = 0; i < 30; i++) sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
  return sim;
};

function accelRun(spec, carId, nitro) {
  const sim = make(spec);
  const ns = boostPowerScaleFor(getCarById(carId));
  const marks = {};
  let maxRpm = 0;
  let maxYaw = 0;
  const c = {};
  for (let i = 1; i <= 50 * 60; i++) {
    mapControls({ accel: true, boost: nitro }, sim.state.speedKmh, { boostPowerScale: ns }, c);
    c.steer = laneKeepSteer(sim, 0, flat);
    sim.step(c, [], []);
    maxRpm = Math.max(maxRpm, sim.vehicle.telemetry.engineRpm);
    maxYaw = Math.max(maxYaw, Math.abs(sim.vehicle.body.angvel().y));
    for (const m of [100, 200, 300]) if (marks[m] == null && sim.state.speedKmh >= m) marks[m] = r2(i / 60);
  }
  const out = { timeToKmh: marks, speedAfter50sKmh: Math.round(sim.state.speedKmh), peakRpm: Math.round(maxRpm), peakYawRate: r2(maxYaw) };
  sim.dispose();
  return out;
}
function braking(spec) {
  const sim = make(spec);
  sim.vehicle.body.setLinvel({ x: 0, y: 0, z: -100 / 3.6 }, true);
  sim.step({ throttle: 0, brake: 0, steer: 0 }, [], []);
  const s0 = sim.state.distanceM;
  for (let k = 0; k < 600 && sim.state.speedKmh > 1; k++) sim.step({ throttle: 0, brake: 1, steer: 0 }, [], []);
  const d = sim.state.distanceM - s0;
  sim.dispose();
  return r2(d);
}
function handsOff(spec) {
  const sim = make(spec);
  const c = {};
  let maxYaw = 0;
  for (let i = 0; i < 15 * 60; i++) {
    mapControls({ accel: true }, sim.state.speedKmh, { boostPowerScale: 1 }, c);
    c.steer = 0;
    sim.step(c, [], []);
    if (Math.abs(sim.state.laneX) > 14) break;
    maxYaw = Math.max(maxYaw, Math.abs(sim.vehicle.body.angvel().y));
  }
  sim.dispose();
  return r2(maxYaw);
}

const rows = [];
for (const car of NVDE_SUPPORTED_CAR_IDS) {
  for (const profile of ['authentic', 'sport', 'nitrox']) {
    const spec = specForHandling(profile, null, { car });
    rows.push({
      car,
      profile,
      handling: describeHandling(spec),
      limiterRpm: spec.engine.limiterRpm,
      run: accelRun(spec, car, false),
      nitroRun: accelRun(spec, car, true),
      brake100to0M: braking(spec),
      handsOffPeakYawRate: handsOff(spec),
    });
  }
}
const report = { kind: 'nvde-ph4-vehicle-study', createdAt: new Date().toISOString(), node: process.version, note: '60 Hz, flat straight road, W held through mapControls, lane-keeping driver; seconds of simulated time', rows };
const json = JSON.stringify(report, null, 2);
if (process.argv[2]) fs.writeFileSync(process.argv[2], json);
for (const r of rows) console.log(r.car.padEnd(13), r.profile.padEnd(9), JSON.stringify(r.run.timeToKmh), 'nitro', JSON.stringify(r.nitroRun.timeToKmh), 'top', r.run.speedAfter50sKmh, '/', r.nitroRun.speedAfter50sKmh, 'rpm', r.nitroRun.peakRpm, '/', r.limiterRpm, 'brake', r.brake100to0M, 'yaw', r.handsOffPeakYawRate);
