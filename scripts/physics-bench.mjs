#!/usr/bin/env node
/**
 * NVDE PH.0 CPU benchmark (Node). Same scripted drive as the lab's
 * window.__nvdeLab.benchPhysics(). Node numbers are NOT browser or mobile
 * numbers; they are a regression baseline for the physics code itself.
 *
 *   node scripts/physics-bench.mjs            # default scenario
 *   node scripts/physics-bench.mjs --traffic 40   # plus 40 free car-sized bodies
 */
import os from 'node:os';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { runVehicleBenchmark } from '../src/physics/benchmark.js';

const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : def;
};

const { RAPIER, stats } = await loadRapier();
const runs = arg('--runs', 3);
const traffic = arg('--traffic', 0);
const results = [];
for (let r = 0; r < runs; r++) results.push(runVehicleBenchmark(RAPIER, { extraDynamicBodies: traffic }));
const mem = process.memoryUsage();
console.log(JSON.stringify({
  host: { node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length, platform: `${os.platform()} ${os.arch()}` },
  rapierLoad: stats,
  traffic,
  runs: results.map((r) => ({ ...r.steps, warmupFirstStepMs: r.warmup.firstStepMs, bodies: r.bodies, colliders: r.colliders, finite: r.finite, nanRecoveries: r.nanRecoveries })),
  memoryMB: { rss: +(mem.rss / 1e6).toFixed(1), heapUsed: +(mem.heapUsed / 1e6).toFixed(1), arrayBuffers: +(mem.arrayBuffers / 1e6).toFixed(1) },
}, null, 2));
