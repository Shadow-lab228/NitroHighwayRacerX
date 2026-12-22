// NVDE PH.0: Rapier loading, world lifecycle, gravity, fixed-step integration,
// floating origin, determinism and resource cleanup (real Rapier, no mocks).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadRapier, RAPIER_VERSION, getWasmMemoryBytes } from '../src/physics/rapierLoader.js';
import { createPhysicsWorld } from '../src/physics/physicsWorld.js';
import { GRAVITY_MS2 } from '../src/physics/units.js';

const { RAPIER, stats } = await loadRapier();

function dropBall(physics, y = 100) {
  const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, y, 0).setCanSleep(false));
  physics.world.createCollider(RAPIER.ColliderDesc.ball(0.5), body);
  return body;
}

test('Rapier loads once, at the pinned version, and reports its load cost', async () => {
  assert.equal(stats.version, RAPIER_VERSION);
  assert.ok(stats.totalMs > 0);
  const again = await loadRapier();
  assert.equal(again.RAPIER, RAPIER);
});

test('world creation rejects invalid configuration', () => {
  assert.throws(() => createPhysicsWorld(null));
  assert.throws(() => createPhysicsWorld(RAPIER, { stepHz: 0 }));
  assert.throws(() => createPhysicsWorld(RAPIER, { gravity: Number.NaN }));
});

test('gravity: 1 s of free fall matches 9.81 m/s² (semi-implicit Euler tolerance)', () => {
  const physics = createPhysicsWorld(RAPIER);
  const ball = dropBall(physics);
  for (let i = 0; i < 60; i++) physics.stepOnce();
  const v = ball.linvel().y;
  const y = ball.translation().y;
  assert.ok(Math.abs(v + GRAVITY_MS2) < 0.01, `velocity after 1 s: ${v}`);
  // Exact 4.905 m; symplectic Euler at 60 Hz overshoots by g·dt/2 per s ≈ 0.08 m.
  assert.ok(Math.abs(100 - y - 4.905) < 0.1, `drop after 1 s: ${100 - y}`);
  physics.dispose();
});

test('fixed timestep: 30, 60, 120 Hz and irregular frame slicing give identical results', () => {
  const slicings = {
    hz30: Array(60).fill(1 / 30),
    hz60: Array(120).fill(1 / 60),
    hz120: Array(240).fill(1 / 120),
    irregular: [],
  };
  let acc = 0;
  const pattern = [0.011, 0.023, 0.017, 0.009, 0.031, 0.016];
  for (let i = 0; acc < 2 - 1e-9; i++) {
    const d = Math.min(pattern[i % pattern.length], 2 - acc);
    slicings.irregular.push(d);
    acc += d;
  }
  const results = {};
  for (const [name, frames] of Object.entries(slicings)) {
    const physics = createPhysicsWorld(RAPIER);
    const ball = dropBall(physics);
    let steps = 0;
    for (const f of frames) steps += physics.advance(f);
    results[name] = { steps, y: ball.translation().y };
    physics.dispose();
  }
  for (const r of Object.values(results)) {
    assert.equal(r.steps, 120);
    assert.equal(r.y, results.hz60.y, 'bit-identical position regardless of frame rate');
  }
});

test('fixed timestep: a huge frame runs at most maxSteps and drops the rest; bad dt is ignored', () => {
  const physics = createPhysicsWorld(RAPIER);
  assert.equal(physics.advance(1.0), physics.maxSteps);
  assert.ok(physics.droppedSec > 0.9);
  assert.equal(physics.advance(Number.NaN), 0);
  assert.equal(physics.advance(-1), 0);
  assert.equal(physics.advance(Infinity), 0);
  const a = physics.advance(1 / 120);
  assert.equal(a, 0);
  assert.ok(physics.alpha > 0.49 && physics.alpha < 0.51, 'half a step left for interpolation');
  physics.dispose();
});

test('floating origin: shifting the world mid-run preserves the motion (to f32 precision)', () => {
  // Same scenario simulated (a) entirely near the origin, (b) 1 km / 2 km away
  // and then shifted back to the origin after 0.5 s.
  const run = (ox, oz, shift) => {
    const physics = createPhysicsWorld(RAPIER);
    physics.world.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 50).setTranslation(ox, -0.5, oz));
    const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(ox, 2, oz).setLinvel(3, 0, -4));
    physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), body);
    for (let i = 0; i < 30; i++) physics.stepOnce();
    if (shift) {
      const before = body.translation();
      const vBefore = body.linvel();
      physics.shiftOrigin(ox, 0, oz);
      const after = body.translation();
      const vAfter = body.linvel();
      // The shift itself is exact up to f32 rounding of the new coordinates, and leaves velocity untouched.
      assert.ok(Math.abs(after.x - (before.x - ox)) < 1e-3 && Math.abs(after.z - (before.z - oz)) < 1e-3);
      assert.deepEqual(vAfter, vBefore);
    }
    for (let i = 0; i < 90; i++) physics.stepOnce();
    const t = body.translation();
    const v = body.linvel();
    physics.dispose();
    const dx = shift ? 0 : ox;
    const dz = shift ? 0 : oz;
    return { x: t.x - dx, y: t.y, z: t.z - dz, vx: v.x, vz: v.z };
  };
  const native = run(0, 0, false);
  const shifted = run(1000, -2000, true);
  for (const k of Object.keys(native)) {
    // f32 spacing at 1-2 km is ~0.06-0.12 mm per value; the 0.5 s simulated far
    // from the origin before the shift accumulates millimetres of drift, which is
    // exactly why the streaming world needs a floating origin.
    assert.ok(Math.abs(native[k] - shifted[k]) < 1e-2, `${k}: ${native[k]} vs ${shifted[k]}`);
  }
  const ground = run(0, 0, true);
  assert.deepEqual(ground, native, 'a zero shift changes nothing');
});

test('determinism within one process: identical inputs give bit-identical state', () => {
  const run = () => {
    const physics = createPhysicsWorld(RAPIER);
    physics.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5, 20).setTranslation(0, -0.5, 0));
    const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 0).setAngvel({ x: 1, y: 2, z: 3 }));
    physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.4, 0.3, 0.9), body);
    for (let i = 0; i < 300; i++) physics.stepOnce();
    const t = body.translation();
    const r = body.rotation();
    physics.dispose();
    return [t.x, t.y, t.z, r.x, r.y, r.z, r.w];
  };
  assert.deepEqual(run(), run());
});

test('contact-force events reach collision listeners', () => {
  const physics = createPhysicsWorld(RAPIER);
  const ground = physics.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5, 20).setTranslation(0, -0.5, 0));
  const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 4, 0));
  physics.world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5).setMass(100).setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(10),
    body
  );
  let peak = 0;
  physics.onCollision((h1, h2, f) => {
    if (h1 === ground.handle || h2 === ground.handle) peak = Math.max(peak, f);
  });
  for (let i = 0; i < 120; i++) physics.stepOnce();
  assert.ok(peak > 100 * GRAVITY_MS2, `impact force ${peak} N exceeds the box weight`);
  physics.dispose();
});

test('disposal: counts drop to zero, use-after-dispose throws, repeated cycles do not grow memory', () => {
  const physics = createPhysicsWorld(RAPIER);
  dropBall(physics);
  assert.equal(physics.counts().bodies, 1);
  physics.dispose();
  physics.dispose(); // idempotent
  assert.deepEqual(physics.counts(), { bodies: 0, colliders: 0, activeBodies: 0 });
  assert.throws(() => physics.stepOnce(), /after dispose/);

  const cycle = () => {
    const p = createPhysicsWorld(RAPIER);
    for (let i = 0; i < 50; i++) dropBall(p, 2 + i);
    p.world.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 50));
    for (let i = 0; i < 30; i++) p.stepOnce();
    p.dispose();
  };
  for (let i = 0; i < 20; i++) cycle(); // warm-up: WASM memory grows once, then is reused
  const before = getWasmMemoryBytes();
  assert.ok(before > 0, 'the loader can see Rapier\'s WebAssembly memory');
  for (let i = 0; i < 200; i++) cycle();
  const after = getWasmMemoryBytes();
  // WASM linear memory never shrinks, so a leak shows up as growth here.
  assert.equal(after, before, `WASM memory ${before} -> ${after} bytes over 200 create/dispose cycles`);
});
