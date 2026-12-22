// 300 dynamic boxes dropped in a pile onto a ground box; 600 steps at 1/60 s.
const which = process.argv[2]; const N = 600, B = 300; const times = new Float64Array(N);
const pos = (i) => [((i % 10) - 5) * 1.1, 1 + Math.floor(i / 100) * 1.2 + (i % 3) * 0.05, ((Math.floor(i / 10) % 10) - 5) * 1.1];
let step;
if (which === 'rapier') {
  const { default: R } = await import('@dimforge/rapier3d-compat'); await R.init();
  const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.createCollider(R.ColliderDesc.cuboid(100, 0.5, 100).setTranslation(0, -0.5, 0));
  for (let i = 0; i < B; i++) { const [x, y, z] = pos(i); const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z)); w.createCollider(R.ColliderDesc.cuboid(0.5, 0.5, 0.5), b); }
  step = () => w.step();
} else if (which === 'jolt') {
  const { default: initJolt } = await import('jolt-physics/wasm-compat'); const J = await initJolt();
  const ol = new J.ObjectLayerPairFilterTable(2); ol.EnableCollision(0, 1); ol.EnableCollision(1, 1);
  const bpi = new J.BroadPhaseLayerInterfaceTable(2, 2); bpi.MapObjectToBroadPhaseLayer(0, new J.BroadPhaseLayer(0)); bpi.MapObjectToBroadPhaseLayer(1, new J.BroadPhaseLayer(1));
  const s = new J.JoltSettings(); s.mObjectLayerPairFilter = ol; s.mBroadPhaseLayerInterface = bpi; s.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(bpi, 2, ol, 2);
  const jolt = new J.JoltInterface(s); const ps = jolt.GetPhysicsSystem(); const bi = ps.GetBodyInterface(); ps.SetGravity(new J.Vec3(0, -9.81, 0));
  const add = (hx, hy, hz, x, y, z, dyn) => { const cs = new J.BodyCreationSettings(new J.BoxShape(new J.Vec3(hx, hy, hz), 0.05, null), new J.RVec3(x, y, z), new J.Quat(0, 0, 0, 1), dyn ? J.EMotionType_Dynamic : J.EMotionType_Static, dyn ? 1 : 0); const b = bi.CreateBody(cs); bi.AddBody(b.GetID(), dyn ? J.EActivation_Activate : J.EActivation_DontActivate); J.destroy(cs); };
  add(100, 0.5, 100, 0, -0.5, 0, false); for (let i = 0; i < B; i++) { const [x, y, z] = pos(i); add(0.5, 0.5, 0.5, x, y, z, true); }
  step = () => jolt.Step(1 / 60, 1);
} else {
  const C = await import('cannon-es');
  const w = new C.World({ gravity: new C.Vec3(0, -9.81, 0) }); w.broadphase = new C.SAPBroadphase(w); w.allowSleep = true;
  const g = new C.Body({ mass: 0 }); g.addShape(new C.Box(new C.Vec3(100, 0.5, 100))); g.position.set(0, -0.5, 0); w.addBody(g);
  for (let i = 0; i < B; i++) { const [x, y, z] = pos(i); const b = new C.Body({ mass: 1 }); b.addShape(new C.Box(new C.Vec3(0.5, 0.5, 0.5))); b.position.set(x, y, z); w.addBody(b); }
  step = () => w.step(1 / 60);
}
for (let s = 0; s < N; s++) { const a = performance.now(); step(); times[s] = performance.now() - a; }
const sorted = Array.from(times).sort((a, b) => a - b); const p = (f) => sorted[Math.floor(f * (N - 1))];
const first120 = times.slice(0, 120).reduce((a, b) => a + b) / 120;
console.log(JSON.stringify({ engine: which, bodies: B, meanMs: +(sorted.reduce((a, b) => a + b) / N).toFixed(3), first2sMeanMs: +first120.toFixed(3), p99: +p(0.99).toFixed(3), max: +p(1).toFixed(2) }));
