#!/usr/bin/env node
/**
 * NVDE PH.1 integrated CPU benchmark (render-free, Node).
 *
 * Runs the same highway simulation the game uses (real road function,
 * streamed colliders, ramp / barricade obstacles on the game's 2,640 m cycle,
 * up to 10 kinematic traffic stand-ins) for a long endless-highway drive,
 * then 30 restarts, and reports per-step timing percentiles, resource counts
 * and memory over time, plus download sizes. CPU-only: no rendering, so it
 * isolates the physics cost; it is not a frame-rate measurement.
 *
 *   node --expose-gc scripts/ph1-bench.mjs [minutes=10] > bench.json
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import { loadRapier, getWasmMemoryBytes, RAPIER_VERSION } from '../src/physics/rapierLoader.js';
import { createHighwaySim, laneKeepSteer, ringStats } from '../src/physics/highwaySim.js';
import { evaluateRoadAtDistanceInto as road } from '../src/core/roadSpline.js';

const minutes = Number(process.argv[2] || 10);
const t0 = performance.now();
const { RAPIER, stats: loadStats } = await loadRapier();
const sim = createHighwaySim(RAPIER, { evalRoadInto: road });
const createMs = performance.now() - t0;

// Obstacles on the game's cycle (rampAsset item list, fixed lanes).
const CYCLE = 2640;
const ITEMS = [
  ['launch', 315, 5.4, 16, 3.0, -4.5], ['hazard', 760, 4.4, 4.5, 1.5, 13.2], ['mega', 1010, 9.6, 34, 7.8, 9.0],
  ['launch', 1610, 5.4, 16, 3.0, 13.2], ['hazard', 1910, 4.4, 4.5, 1.5, -13.2], ['mega', 2325, 9.6, 34, 7.8, -9.0],
];
function obstaclesNear(s) {
  const base = Math.floor(s / CYCLE) * CYCLE;
  const out = [];
  for (const b of [base - CYCLE, base, base + CYCLE]) {
    for (const [kind, z, w, l, h, lane] of ITEMS) {
      out.push({ key: `${kind}@${b + z}`, kind, s: b + z, laneX: lane, halfWidth: w / 2, halfLen: l / 2, height: h, triggered: false });
    }
  }
  return out;
}
// Ten traffic stand-ins kept around the player in the neighbouring lanes
// (always active, so the pool is exercised every step; the autopilot keeps
// its own lane, so these are near misses rather than crashes).
const TRAFFIC_OFFSETS = [[-3.6, 25], [3.6, 18], [-7.2, 40], [7.2, 5], [-3.6, -20], [3.6, -35], [-7.2, -10], [7.2, 45], [-10.8, 60], [10.8, -50]];
const traffic = TRAFFIC_OFFSETS.map(([du, ds], i) => ({
  key: `t${i}`, s: ds, laneX: du, du, ds, halfWidth: 1.17, height: 1.6, halfLength: 2.8, yawOffset: 0,
}));

const steps = Math.round(minutes * 60 * 60);
const samples = [];
const c = { throttle: 1, brake: 0, steer: 0, handbrake: 0, powerScale: 1 };
const lanePlan = [0, -4.5, 4.5, 0, 2]; // crosses launch and mega ramps, avoids the barricade lanes
let obstacles = obstaclesNear(0);
const memStart = { rss: process.memoryUsage().rss, heap: process.memoryUsage().heapUsed, wasm: getWasmMemoryBytes() };
const tRun = performance.now();
for (let i = 0; i < steps; i++) {
  const lane = lanePlan[Math.floor(i / 1800) % lanePlan.length]; // change lane every 30 s
  const target = 140 + 140 * (0.5 + 0.5 * Math.sin(i / 3000)); // 140..280 km/h
  c.throttle = sim.state.speedKmh < target ? 1 : 0;
  c.brake = sim.state.speedKmh > target + 30 ? 0.5 : 0;
  c.steer = laneKeepSteer(sim, lane, road);
  if (i % 120 === 0) obstacles = obstaclesNear(sim.state.carS);
  for (const t of traffic) {
    t.s = sim.state.carS + t.ds + 8 * Math.sin(i / 200 + t.du);
    t.laneX = lane + t.du;
  }
  sim.step(c, obstacles, traffic);
  if (i % 3600 === 0) {
    if (globalThis.gc) globalThis.gc();
    const m = process.memoryUsage();
    samples.push({ minute: i / 3600, carS: Math.round(sim.state.carS), counts: sim.counts(), rssMB: +(m.rss / 1048576).toFixed(1), heapMB: +(m.heapUsed / 1048576).toFixed(1), wasmMB: +(getWasmMemoryBytes() / 1048576).toFixed(2) });
  }
}
const runWallSec = (performance.now() - tRun) / 1000;
const timing = sim.timing();
const drive = {
  simulatedMinutes: minutes,
  steps,
  wallSec: +runWallSec.toFixed(2),
  distanceKm: +(sim.state.distanceM / 1000).toFixed(2),
  maxSpeedKmh: +sim.state.maxSpeedKmh.toFixed(1),
  recoveries: sim.state.recoveries,
  autoRecoveries: sim.state.autoRecoveries,
  nanRecoveries: sim.vehicle.nanRecoveries,
  highway: { ...sim.highway.stats },
  traffic: { ...sim.traffic.stats },
  stepMs: timing.step,
  streamingMs: timing.streaming,
  samples,
};

// Restart stability.
const restart = [];
for (let r = 0; r < 30; r++) {
  sim.restart(r * 1000, 0);
  for (let i = 0; i < 300; i++) {
    c.throttle = 1;
    c.steer = laneKeepSteer(sim, 0, road);
    sim.step(c, obstaclesNear(sim.state.carS), traffic);
  }
  if (globalThis.gc) globalThis.gc();
  if (r % 5 === 4) restart.push({ restart: r + 1, counts: sim.counts(), wasmMB: +(getWasmMemoryBytes() / 1048576).toFixed(2), heapMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1) });
}

const rapierFile = fs.readFileSync(new URL('../vendor/rapier3d-compat@0.21.0/rapier.mjs', import.meta.url));
const report = {
  kind: 'nvde-ph1-cpu-benchmark',
  createdAt: new Date().toISOString(),
  environment: { node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length, platform: process.platform },
  rapier: { version: RAPIER_VERSION, loadStats, rawBytes: rapierFile.length, gzip9Bytes: zlib.gzipSync(rapierFile, { level: 9 }).length, brotli11Bytes: zlib.brotliCompressSync(rapierFile, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length },
  simCreateMs: +createMs.toFixed(1),
  memoryStart: memStart,
  drive,
  restart,
};
console.log(JSON.stringify(report, null, 2));
sim.dispose();
void ringStats;
