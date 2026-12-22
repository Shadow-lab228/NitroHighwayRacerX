// Vehicle scene (chassis + 4 ray wheels, ground, wedge ramp, 30 static blocks), 3600 steps at 60 Hz.
const t0 = performance.now();
const CANNON = await import('cannon-es');
const tInit = performance.now() - t0;
const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
world.broadphase = new CANNON.SAPBroadphase(world);
function addStatic(hx, hy, hz, x, y, z, qx = 0, qw = 1) {
  const b = new CANNON.Body({ mass: 0 }); b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
  b.position.set(x, y, z); b.quaternion.set(qx, 0, 0, qw); world.addBody(b);
}
addStatic(200, 0.5, 400, 0, -0.5, 0);
addStatic(4, 0.5, 8, 0, 0.3, -40, Math.sin(0.105), Math.cos(0.105));
for (let i = 0; i < 30; i++) addStatic(0.5, 0.6, 0.5, -30 + (i % 2) * 60, 0.6, -10 * i);
const chassis = new CANNON.Body({ mass: 1575, linearDamping: 0.3 });
chassis.addShape(new CANNON.Box(new CANNON.Vec3(1.0, 0.3, 2.3))); chassis.position.set(0, 1.0, 0);
const vehicle = new CANNON.RaycastVehicle({ chassisBody: chassis, indexRightAxis: 0, indexUpAxis: 1, indexForwardAxis: 2 });
for (const [x, z] of [[-0.85, -1.4], [0.85, -1.4], [-0.85, 1.3], [0.85, 1.3]]) {
  vehicle.addWheel({ radius: 0.34, directionLocal: new CANNON.Vec3(0, -1, 0), suspensionStiffness: 30, suspensionRestLength: 0.35, frictionSlip: 2, dampingRelaxation: 2.3, dampingCompression: 4.4, maxSuspensionForce: 1e5, rollInfluence: 0.01, axleLocal: new CANNON.Vec3(-1, 0, 0), chassisConnectionPointLocal: new CANNON.Vec3(x, 0, z), maxSuspensionTravel: 0.2 });
}
vehicle.addToWorld(world);
const N = 3600, times = new Float64Array(N);
for (let s = 0; s < N; s++) {
  const a = performance.now();
  vehicle.applyEngineForce(-1500, 2); vehicle.applyEngineForce(-1500, 3);
  vehicle.setSteeringValue(0.15 * Math.sin(s / 120), 0); vehicle.setSteeringValue(0.15 * Math.sin(s / 120), 1);
  world.step(1 / 60);
  times[s] = performance.now() - a;
}
const sorted = Array.from(times).sort((a, b) => a - b); const p = (f) => sorted[Math.floor(f * (N - 1))];
const pos = chassis.position;
console.log(JSON.stringify({ engine: 'cannon-es-0.20.0', initMs: +tInit.toFixed(1), meanMs: +(sorted.reduce((a, b) => a + b) / N).toFixed(4), p50: +p(0.5).toFixed(4), p99: +p(0.99).toFixed(4), max: +p(1).toFixed(3), finalPos: [pos.x.toFixed(1), pos.y.toFixed(2), pos.z.toFixed(1)], speed: chassis.velocity.length().toFixed(2), rssMB: +(process.memoryUsage().rss / 1e6).toFixed(1) }));
