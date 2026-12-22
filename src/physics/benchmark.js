/**
 * NVDE CPU benchmark: a scripted, render-free drive across the proving
 * ground. Used by scripts/physics-bench.mjs (Node) and by the physics lab
 * (window.__nvdeLab.benchPhysics) so the same workload can be timed in Node
 * and in real browsers.
 *
 * Timed per fixed step: vehicle preStep + Rapier world.step + vehicle postStep.
 */
import { createPhysicsWorld } from './physicsWorld.js';
import { createVehicle } from './vehicle.js';
import { buildTestTrack, zoneSpawn } from './testTrack.js';

export const BENCH_SCRIPT = Object.freeze([
  { zone: 'rampFull', targetKmh: 110, seconds: 9 },
  { zone: 'terrain', targetKmh: 60, seconds: 9 },
  { zone: 'rampRight', targetKmh: 120, seconds: 9 },
  { zone: 'banked', targetKmh: 80, seconds: 6, steer: 0.05 },
  { zone: 'barrier', targetKmh: 50, seconds: 9 },
  { zone: 'handling', targetKmh: 70, seconds: 8, steer: 0.6 },
]);

function stats(samples) {
  const a = Array.from(samples).sort((x, y) => x - y);
  const n = a.length;
  const p = (f) => a[Math.min(n - 1, Math.floor(f * (n - 1)))];
  return {
    samples: n,
    meanMs: a.reduce((s, x) => s + x, 0) / n,
    p50Ms: p(0.5),
    p95Ms: p(0.95),
    p99Ms: p(0.99),
    maxMs: a[n - 1],
  };
}

/**
 * @param RAPIER initialised Rapier module
 * @param {object} opts extraDynamicBodies: add N free boxes near the route
 *   (a stand-in for nearby simplified traffic bodies) to test scaling.
 */
export function runVehicleBenchmark(RAPIER, { script = BENCH_SCRIPT, extraDynamicBodies = 0, warmupSteps = 120 } = {}) {
  const physics = createPhysicsWorld(RAPIER);
  buildTestTrack(physics);
  for (let i = 0; i < extraDynamicBodies; i++) {
    const body = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(-20 + (i % 10) * 4, 0.9, -20 - Math.floor(i / 10) * 6)
    );
    physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, 2.2).setMass(1400), body);
  }
  const first = zoneSpawn(script[0].zone);
  const car = createVehicle(physics, { position: first.position, yaw: first.yaw });
  const total = script.reduce((s, seg) => s + Math.round(seg.seconds * 60), 0);
  const times = new Float64Array(total);
  let k = 0;
  let t0 = 0;
  const pre = (dt) => {
    t0 = performance.now();
    car.preStep(dt);
  };
  const post = (dt) => {
    car.postStep(dt);
    if (k < total) times[k] = performance.now() - t0;
  };
  // Warm-up (JIT + WASM tier-up) is excluded from the measured samples but reported.
  const warm = new Float64Array(warmupSteps);
  for (let i = 0; i < warmupSteps; i++) {
    const a = performance.now();
    car.setInput(0, 0, 0);
    physics.stepOnce(car.preStep, car.postStep);
    warm[i] = performance.now() - a;
  }
  let maxBodies = 0;
  let maxColliders = 0;
  for (const seg of script) {
    const sp = zoneSpawn(seg.zone);
    car.reset({ position: sp.position, yaw: sp.yaw });
    const steps = Math.round(seg.seconds * 60);
    for (let s = 0; s < steps; s++) {
      const t = car.telemetry;
      car.setInput(t.speedKmh < seg.targetKmh ? 1 : 0, 0, seg.steer || 0);
      physics.stepOnce(pre, post);
      k += 1;
    }
    const c = physics.counts();
    maxBodies = Math.max(maxBodies, c.bodies);
    maxColliders = Math.max(maxColliders, c.colliders);
  }
  const result = {
    steps: stats(times),
    warmup: { firstStepMs: warm[0], meanMs: warm.reduce((s, x) => s + x, 0) / warm.length },
    simulatedSeconds: total / 60,
    bodies: maxBodies,
    colliders: maxColliders,
    extraDynamicBodies,
    nanRecoveries: car.nanRecoveries,
    finite: car.telemetry.finite,
  };
  car.dispose();
  physics.dispose();
  return result;
}
