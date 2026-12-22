/**
 * NVDE physics world: owns the Rapier world, the fixed-timestep accumulator,
 * collision (contact-force) events, surface tags, step timing and disposal.
 *
 * Fixed step: 60 Hz by default, matching src/core/fixedStep.js. The
 * accumulator uses the same spiral-of-death rule as the game clock (at most
 * `maxSteps` steps per rendered frame; unpayable time debt is dropped and
 * counted) and additionally exposes `alpha`, the fraction of a step left in
 * the accumulator, which the renderer uses to interpolate poses.
 */
import { GRAVITY_MS2 } from './units.js';

export const DEFAULT_STEP_HZ = 60;
export const DEFAULT_MAX_STEPS = 5;
const EPS = 1e-9;

export function createPhysicsWorld(RAPIER, {
  gravity = GRAVITY_MS2,
  stepHz = DEFAULT_STEP_HZ,
  maxSteps = DEFAULT_MAX_STEPS,
  solverIterations = null,
} = {}) {
  if (!RAPIER || typeof RAPIER.World !== 'function') {
    throw new Error('createPhysicsWorld: an initialised RAPIER module is required');
  }
  if (!(stepHz > 0) || !Number.isFinite(stepHz)) throw new Error('createPhysicsWorld: stepHz must be positive');
  if (!Number.isFinite(gravity)) throw new Error('createPhysicsWorld: gravity must be finite');

  const world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
  const stepSec = 1 / stepHz;
  world.timestep = stepSec;
  if (solverIterations) world.numSolverIterations = solverIterations;
  const eventQueue = new RAPIER.EventQueue(true);

  const surfaceByCollider = new Map();
  const collisionListeners = new Set();

  let accumulator = 0;
  let totalSteps = 0;
  let droppedSec = 0;
  let simTime = 0;
  let disposed = false;

  // Step timing, measured around world.step() only (vehicle update is timed by the caller).
  const timing = { lastMs: 0, avgMs: 0, maxMs: 0, samples: 0 };

  function assertLive() {
    if (disposed) throw new Error('NVDE physics world used after dispose()');
  }

  function tagSurface(collider, surfaceId) {
    surfaceByCollider.set(collider.handle, surfaceId);
  }

  /** Forget a collider's surface tag; call when the collider is removed (PH.1 streaming). */
  function untagSurface(collider) {
    if (collider) surfaceByCollider.delete(collider.handle);
  }

  function surfaceOf(colliderOrHandle) {
    if (colliderOrHandle == null) return null;
    const handle = typeof colliderOrHandle === 'number' ? colliderOrHandle : colliderOrHandle.handle;
    return surfaceByCollider.get(handle) ?? 'default';
  }

  function onCollision(fn) {
    collisionListeners.add(fn);
    return () => collisionListeners.delete(fn);
  }

  /** One fixed step: hooks run inside the step, then contact-force events are drained. */
  function stepOnce(beforeStep, afterStep) {
    assertLive();
    if (beforeStep) beforeStep(stepSec);
    const t0 = performance.now();
    world.step(eventQueue);
    const ms = performance.now() - t0;
    timing.lastMs = ms;
    timing.samples += 1;
    timing.avgMs = timing.samples === 1 ? ms : timing.avgMs * 0.95 + ms * 0.05;
    if (ms > timing.maxMs) timing.maxMs = ms;
    simTime += stepSec;
    totalSteps += 1;
    if (collisionListeners.size) {
      eventQueue.drainContactForceEvents((ev) => {
        const magnitude = ev.totalForceMagnitude();
        const h1 = ev.collider1();
        const h2 = ev.collider2();
        for (const fn of collisionListeners) fn(h1, h2, magnitude);
      });
    } else {
      eventQueue.clear();
    }
    if (afterStep) afterStep(stepSec);
  }

  /**
   * Feed one rendered frame's duration. Runs 0..maxSteps fixed steps and
   * returns how many ran. Non-finite or non-positive frame times are ignored.
   */
  function advance(frameDtSec, beforeStep, afterStep) {
    assertLive();
    if (!(frameDtSec > 0) || !Number.isFinite(frameDtSec)) return 0;
    accumulator += frameDtSec;
    let steps = 0;
    while (accumulator + EPS >= stepSec && steps < maxSteps) {
      accumulator -= stepSec;
      stepOnce(beforeStep, afterStep);
      steps += 1;
    }
    if (steps === maxSteps && accumulator + EPS >= stepSec) {
      droppedSec += accumulator;
      accumulator = 0;
    }
    if (accumulator < 0) accumulator = 0;
    return steps;
  }

  /**
   * Floating origin: move every body and every parentless collider by
   * (-dx, -dy, -dz) so the area of interest returns near the origin, where
   * f32 positions keep millimetre precision. Velocities are unchanged.
   */
  function shiftOrigin(dx, dy, dz) {
    assertLive();
    world.forEachRigidBody((body) => {
      const t = body.translation();
      body.setTranslation({ x: t.x - dx, y: t.y - dy, z: t.z - dz }, false);
    });
    world.forEachCollider((collider) => {
      if (collider.parent()) return;
      const t = collider.translation();
      collider.setTranslation({ x: t.x - dx, y: t.y - dy, z: t.z - dz });
    });
  }

  /**
   * PH.1: make colliders created or moved since the last step visible to
   * scene queries (the vehicle's wheel rays) before the next step. Rapier
   * refreshes its broad-phase only inside world.step(), so without this the
   * first step after spawning or shifting the origin casts against stale
   * bounds and the wheels see no ground for one step. Rapier skips a step
   * of exactly zero length, so this runs a 1 µs step (a body at 100 m/s
   * moves 0.1 mm); it is not counted in simTime or the step statistics.
   */
  const REFRESH_DT = 1e-6;
  function refreshQueries() {
    assertLive();
    const dt = world.timestep;
    world.timestep = REFRESH_DT;
    world.step(eventQueue);
    world.timestep = dt;
    eventQueue.clear();
  }

  function counts() {
    if (disposed) return { bodies: 0, colliders: 0, activeBodies: 0 };
    let active = 0;
    world.forEachActiveRigidBody(() => {
      active += 1;
    });
    return { bodies: world.bodies.len(), colliders: world.colliders.len(), activeBodies: active };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    collisionListeners.clear();
    surfaceByCollider.clear();
    eventQueue.free();
    world.free();
  }

  return {
    RAPIER,
    world,
    eventQueue,
    stepSec,
    stepHz,
    maxSteps,
    tagSurface,
    untagSurface,
    surfaceOf,
    onCollision,
    stepOnce,
    advance,
    shiftOrigin,
    refreshQueries,
    counts,
    dispose,
    /** Number of collider surface tags held (PH.1 leak check). */
    get surfaceTagCount() {
      return surfaceByCollider.size;
    },
    get alpha() {
      return accumulator / stepSec;
    },
    get simTime() {
      return simTime;
    },
    get totalSteps() {
      return totalSteps;
    },
    get droppedSec() {
      return droppedSec;
    },
    get timing() {
      return timing;
    },
    get disposed() {
      return disposed;
    },
  };
}
