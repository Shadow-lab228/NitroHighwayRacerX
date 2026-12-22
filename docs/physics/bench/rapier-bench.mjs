// Vehicle scene (chassis + 4 ray wheels, ground, wedge ramp, 30 static blocks), 3600 steps at 60 Hz.
import RAPIER from '@dimforge/rapier3d-compat';
const t0 = performance.now();
await RAPIER.init();
const tInit = performance.now() - t0;
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 400).setTranslation(0, -0.5, 0));
// ramp wedge: box rotated 12 deg about x, ahead at z=-40
const q = { x: Math.sin(0.105), y: 0, z: 0, w: Math.cos(0.105) };
world.createCollider(RAPIER.ColliderDesc.cuboid(4, 0.5, 8).setTranslation(0, 0.3, -40).setRotation(q));
for (let i = 0; i < 30; i++) world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.6, 0.5).setTranslation(-30 + (i % 2) * 60, 0.6, -10 * i));
const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.0, 0).setCanSleep(false).setCcdEnabled(true).setLinearDamping(0.3));
world.createCollider(RAPIER.ColliderDesc.cuboid(1.0, 0.3, 2.3).setMass(1575), body);
const vc = world.createVehicleController(body);
console.log('default forward axis', vc.indexForwardAxis, 'up', vc.indexUpAxis);
vc.setIndexForwardAxis = 2;
const W = [[-0.85, 0, -1.4], [0.85, 0, -1.4], [-0.85, 0, 1.3], [0.85, 0, 1.3]];
for (const [x, y, z] of W) {
  vc.addWheel({ x, y, z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, 0.35, 0.34);
}
for (let i = 0; i < 4; i++) { vc.setWheelSuspensionStiffness(i, 30); vc.setWheelFrictionSlip(i, 2.0); vc.setWheelMaxSuspensionTravel(i, 0.2); }
const N = 3600, times = new Float64Array(N);
for (let s = 0; s < N; s++) {
  const a = performance.now();
  for (let i = 2; i < 4; i++) vc.setWheelEngineForce(i, -1500);
  for (let i = 0; i < 2; i++) vc.setWheelSteering(i, 0.15 * Math.sin(s / 120));
  vc.updateVehicle(world.timestep);
  world.step();
  times[s] = performance.now() - a;
}
const sorted = Array.from(times).sort((a, b) => a - b);
const p = (f) => sorted[Math.floor(f * (N - 1))];
const tr = body.translation();
console.log(JSON.stringify({ engine: 'rapier-0.21.0-compat', initMs: +tInit.toFixed(1), meanMs: +(sorted.reduce((a, b) => a + b) / N).toFixed(4), p50: +p(0.5).toFixed(4), p99: +p(0.99).toFixed(4), max: +p(1).toFixed(3), finalPos: [tr.x.toFixed(1), tr.y.toFixed(2), tr.z.toFixed(1)], speed: vc.currentVehicleSpeed().toFixed(2), heapMB: +(process.memoryUsage().heapUsed / 1e6).toFixed(1), rssMB: +(process.memoryUsage().rss / 1e6).toFixed(1) }));
