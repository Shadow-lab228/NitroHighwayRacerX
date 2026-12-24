#!/usr/bin/env node
/**
 * PH.1H NVDE CPU benchmark (render-free, Node, reproducible).
 *
 * Same simulation as the game (real road function, streamed colliders, the
 * game's ramp / barricade cycle, 10 pooled traffic stand-ins) driven through
 * the benchmark profile of src/game/benchmark.js (normal driving, nitro,
 * steering slalom, braking, ramp approach) repeated for `minutes`, then 30
 * restarts. Unlike scripts/ph1-bench.mjs (whose percentiles come from the
 * simulation's 3,600-step rolling window, i.e. the last minute only), every
 * step of the run is recorded here.
 *
 *   node --expose-gc scripts/ph1h-cpu-bench.mjs [minutes=10] [out.json] [profile] [car]
 *
 * CPU only: says nothing about rendering or real-device frame rates.
 */
import fs from 'node:fs';
import os from 'node:os';
import { loadRapier, getWasmMemoryBytes, RAPIER_VERSION } from '../src/physics/rapierLoader.js';
import { createHighwaySim, laneKeepSteer, boostPowerScaleFor, mapControls } from '../src/physics/highwaySim.js';
import { evaluateRoadAtDistanceInto as road } from '../src/core/roadSpline.js';
import { getCarById } from '../src/config/cars.js';
import { createRecorder } from '../src/game/perfStats.js';
import { PROFILE, phaseAt, profileKeys } from '../src/game/benchmark.js';
import { createAudioFrame, fillAudioFrame } from '../src/physics/audioTelemetry.js';

const minutes = Number(process.argv[2] || 10);
const outPath = process.argv[3] || null;
const t0 = performance.now();
const { RAPIER, stats: loadStats } = await loadRapier();
// PH.2: optional handling profile (3rd argument: authentic | sport | nitrox | ph1h).
const profileArg = process.argv[4] || 'ph1h';
const { specForHandling, PH1H_REFERENCE_SPEC } = await import('../src/physics/handlingProfiles.js');
// PH.4: optional car (4th argument: a game car id; default the Aventador).
const carArg = process.argv[5] || 'nitro-xgt';
const benchSpec = profileArg === 'ph1h' ? PH1H_REFERENCE_SPEC : specForHandling(profileArg, null, { car: carArg });
const sim = createHighwaySim(RAPIER, { evalRoadInto: road, spec: benchSpec, rampProfile: profileArg === 'ph1h' ? null : 'smooth' });
const createMs = performance.now() - t0;
const nitroScale = boostPowerScaleFor(getCarById(carArg));

const CYCLE = 2640;
// Ramps of the game's cycle. Barricades are left out of this CPU run: a
// scripted driver pinned against one measures nothing useful (barricade
// impacts are covered by test/ph1h-acceptance.test.js).
const ITEMS = [
  ['launch', 315, 5.4, 16, 3.0, -4.5], ['mega', 1010, 9.6, 34, 7.8, 9.0],
  ['launch', 1610, 5.4, 16, 3.0, 13.2], ['mega', 2325, 9.6, 34, 7.8, -9.0],
];
function obstaclesNear(s) {
  const base = Math.floor(s / CYCLE) * CYCLE;
  const out = [];
  for (const b of [base - CYCLE, base, base + CYCLE]) {
    for (const [kind, z, w, l, h, lane] of ITEMS) out.push({ key: `${kind}@${b + z}`, kind, s: b + z, laneX: lane, halfWidth: w / 2, halfLen: l / 2, height: h, triggered: false });
  }
  return out;
}
// Ten traffic stand-ins with their own speeds (90-150 km/h) in the outer
// lanes, recycled ahead when the player passes them, as the game's traffic
// AI does. (They must not be tied to the player's position: a kinematic box
// that follows the car pushes it with infinite mass.)
const TRAFFIC = [[-7.2, 40, 100], [7.2, 80, 120], [-10.8, 120, 90], [10.8, 160, 140], [-7.2, 200, 110], [7.2, 240, 130], [-10.8, 280, 95], [10.8, 320, 150], [-14.4, 360, 100], [14.4, 400, 120]];
const traffic = TRAFFIC.map(([lane, ds, kmh], i) => ({ key: `t${i}`, s: ds, laneX: lane, ms: kmh / 3.6, halfWidth: 1.17, height: 1.6, halfLength: 2.8, yawOffset: 0 }));

const PROFILE_SEC = 70; // one benchmark profile; repeated
const steps = Math.round(minutes * 3600);
const all = createRecorder(steps);
let over2ms = 0;
let over5ms = 0;
const perPhase = Object.fromEntries(PROFILE.map((p) => [p.name, createRecorder(4096)]));
const c = { throttle: 0, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
let obstacles = obstaclesNear(0);
let stuckFor = 0;
const counters = { manualRecoveries: 0, maxColliders: 0, maxBodies: 0, rampContactSteps: 0, takeoffs: 0, landings: 0, collisionStepsByKind: {}, recoveries: 0 };
const memory = [];
// PH.3: powertrain and audio-telemetry counters (null on the PH.1H reference car).
const pt = { maxRpm: 0, rpmOverLimiter: 0, gearSteps: {}, audioFrame: createRecorder(steps), nonFinite: 0 };
const audioFrame = createAudioFrame();
const tRun = performance.now();
for (let i = 0; i < steps; i++) {
  const t = (i / 60) % PROFILE_SEC;
  const ph = phaseAt(t, PROFILE_SEC);
  const next = obstacles.filter((o) => (o.kind === 'launch' || o.kind === 'mega') && o.s - sim.state.carS > 25).sort((a, b) => a.s - b.s)[0];
  const k = profileKeys(ph, t, { speedKmh: sim.state.speedKmh, laneX: sim.state.laneX, rampLaneX: next ? next.laneX : null });
  // Pedals and nitro through the game's key mapping (mapControls); steering
  // by smooth lane-keeping towards the profile's target lane (the centre, a
  // ±4 m slalom, or the next ramp), so the drive is repeatable at any speed.
  mapControls({ accel: k.accel, brake: k.brake, boost: k.nitro }, sim.state.speedKmh, { boostPowerScale: nitroScale }, c);
  let targetLane = ph?.input === 'ramp' && next ? next.laneX : ph?.input === 'slalom' ? (t % 2.4 < 1.2 ? -4 : 4) : 0;
  c.steer = laneKeepSteer(sim, targetLane, road);
  // A driver who is stuck presses Recover (R).
  stuckFor = Math.abs(sim.state.speedKmh) < 5 && i > 600 ? stuckFor + 1 : 0;
  if (stuckFor > 180) {
    sim.recover('manual');
    counters.manualRecoveries += 1;
    stuckFor = 0;
  }
  if (i % 120 === 0) obstacles = obstaclesNear(sim.state.carS);
  for (const tr of traffic) {
    tr.s += tr.ms / 60;
    const rel = tr.s - sim.state.carS;
    if (rel < -60 || rel > 600) tr.s = sim.state.carS + 250 + ((i * 37 + tr.laneX * 13) % 200); // recycled ahead
  }
  traffic.sort((a, b) => Math.abs(a.s - sim.state.carS) - Math.abs(b.s - sim.state.carS));
  const a = performance.now();
  sim.step(c, obstacles, traffic);
  const ms = performance.now() - a;
  all.add(ms);
  if (ms > 2) over2ms += 1;
  if (ms > 5) over5ms += 1;
  if (ph) perPhase[ph.name].add(ms);
  for (const e of sim.events) {
    if (e.type === 'takeoff') counters.takeoffs += 1;
    else if (e.type === 'landing') counters.landings += 1;
    else if (e.type === 'collision') counters.collisionStepsByKind[e.kind] = (counters.collisionStepsByKind[e.kind] || 0) + 1;
    else if (e.type === 'recover') counters.recoveries += 1;
  }
  if (sim.state.onRamp) counters.rampContactSteps += 1;
  if (sim.vehicle.powertrain) {
    const tel = sim.vehicle.telemetry;
    if (!Number.isFinite(tel.engineRpm)) pt.nonFinite += 1;
    if (tel.engineRpm > pt.maxRpm) pt.maxRpm = tel.engineRpm;
    if (tel.engineRpm > tel.limiterRpm + 0.5) pt.aboveLimiter = (pt.aboveLimiter || 0) + 1;
    if (tel.engineRpm > tel.limiterRpm + 200) {
      pt.rpmOverLimiter += 1;
      if ((pt.overEvents ||= []).length < 12) pt.overEvents.push({ step: i, rpm: Math.round(tel.engineRpm), gear: tel.gear, shift: tel.shiftPhase, locked: tel.clutchLocked, airborne: tel.airborne, kmh: Math.round(sim.state.speedKmh), phase: ph?.name ?? null, slip: Array.from(tel.wheelSlipRatio).map((x) => +x.toFixed(2)), collision: Math.round(tel.collisionIntensity) });
    }
    pt.gearSteps[tel.gear] = (pt.gearSteps[tel.gear] || 0) + 1;
    const fa = performance.now();
    fillAudioFrame(audioFrame, tel, sim.events);
    pt.audioFrame.add(performance.now() - fa);
  }
  const n = sim.counts();
  if (n.colliders > counters.maxColliders) counters.maxColliders = n.colliders;
  if (n.bodies > counters.maxBodies) counters.maxBodies = n.bodies;
  if (i % 3600 === 0) {
    if (globalThis.gc) globalThis.gc();
    memory.push({ minute: i / 3600, heapMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1), wasmMB: +(getWasmMemoryBytes() / 1048576).toFixed(2), colliders: n.colliders });
  }
}
const wallSec = (performance.now() - tRun) / 1000;
const driveEnd = { distanceKm: +(sim.state.distanceM / 1000).toFixed(2), maxSpeedKmh: +sim.state.maxSpeedKmh.toFixed(1), recoveries: sim.state.recoveries, autoRecoveries: sim.state.autoRecoveries };
const restart = [];
for (let r = 0; r < 30; r++) {
  sim.restart(r * 1000, 0);
  for (let i = 0; i < 300; i++) {
    c.throttle = 1;
    c.brake = 0;
    c.powerScale = 1;
    c.steer = laneKeepSteer(sim, 0, road);
    sim.step(c, obstaclesNear(sim.state.carS), []);
  }
  if (globalThis.gc) globalThis.gc();
  if (r % 10 === 9) restart.push({ restart: r + 1, counts: sim.counts(), heapMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1), wasmMB: +(getWasmMemoryBytes() / 1048576).toFixed(2) });
}
const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(4) : v]));
const report = {
  kind: 'nvde-ph1h-cpu-benchmark',
  car: profileArg === 'ph1h' ? 'nitro-xgt' : carArg,
  profile: profileArg,
  createdAt: new Date().toISOString(),
  environment: { node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length, platform: process.platform, note: 'shared cloud VM; numbers vary run to run by roughly ±20 %' },
  rapier: { version: RAPIER_VERSION, loadStats },
  simCreateMs: +createMs.toFixed(1),
  drive: {
    simulatedMinutes: minutes,
    steps,
    wallSec: +wallSec.toFixed(2),
    ...driveEnd,
    stepMsAllSteps: round(all.summary()),
    stepsOver2ms: over2ms,
    powertrain: sim.vehicle.powertrain ? { model: sim.vehicle.powertrainModel, maxRpm: Math.round(pt.maxRpm), stepsMoreThan200RpmOverLimiter: pt.rpmOverLimiter, overLimiterEvents: pt.overEvents ?? [], nonFiniteRpmSteps: pt.nonFinite, shifts: sim.vehicle.powertrain.state.shifts, limiterRpm: sim.vehicle.powertrain.state.limiterRpm, stepsAboveLimiter: pt.aboveLimiter ?? 0, limiterGuardClamps: sim.vehicle.powertrain.state.limiterClamps ?? null, overspeedUnlocks: sim.vehicle.powertrain.state.overspeedUnlocks ?? null, stepsPerGear: pt.gearSteps, audioFrameFillMs: round(pt.audioFrame.summary()) } : null,
    stepsOver5ms: over5ms,
    stepMsByPhase: Object.fromEntries(Object.entries(perPhase).map(([k, r]) => [k, round(r.summary())])),
    counters,
    highway: { ...sim.highway.stats },
    nanRecoveries: sim.vehicle.nanRecoveries,
    memory,
  },
  restart,
};
const json = JSON.stringify(report, null, 2);
if (outPath) fs.writeFileSync(outPath, json);
console.log(json);
sim.dispose();
