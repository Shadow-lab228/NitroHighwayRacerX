// Vehicle scene (chassis + 4 ray wheels, ground, wedge ramp, 30 static blocks), 3600 steps at 60 Hz.
import initJolt from 'jolt-physics/wasm-compat';
const t0 = performance.now();
const Jolt = await initJolt();
const tInit = performance.now() - t0;
const L_STATIC = 0, L_MOVING = 1;
const ol = new Jolt.ObjectLayerPairFilterTable(2);
ol.EnableCollision(L_STATIC, L_MOVING); ol.EnableCollision(L_MOVING, L_MOVING);
const bpi = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
bpi.MapObjectToBroadPhaseLayer(L_STATIC, new Jolt.BroadPhaseLayer(0));
bpi.MapObjectToBroadPhaseLayer(L_MOVING, new Jolt.BroadPhaseLayer(1));
const settings = new Jolt.JoltSettings();
settings.mObjectLayerPairFilter = ol; settings.mBroadPhaseLayerInterface = bpi;
settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(bpi, 2, ol, 2);
const jolt = new Jolt.JoltInterface(settings);
const ps = jolt.GetPhysicsSystem(); const bi = ps.GetBodyInterface();
ps.SetGravity(new Jolt.Vec3(0, -9.81, 0));
function addStatic(hx, hy, hz, x, y, z, q = new Jolt.Quat(0, 0, 0, 1)) {
  const cs = new Jolt.BodyCreationSettings(new Jolt.BoxShape(new Jolt.Vec3(hx, hy, hz), 0.05, null), new Jolt.RVec3(x, y, z), q, Jolt.EMotionType_Static, L_STATIC);
  const b = bi.CreateBody(cs); bi.AddBody(b.GetID(), Jolt.EActivation_DontActivate); Jolt.destroy(cs);
}
addStatic(200, 0.5, 400, 0, -0.5, 0);
addStatic(4, 0.5, 8, 0, 0.3, -40, new Jolt.Quat(Math.sin(0.105), 0, 0, Math.cos(0.105)));
for (let i = 0; i < 30; i++) addStatic(0.5, 0.6, 0.5, -30 + (i % 2) * 60, 0.6, -10 * i);
const carShape = new Jolt.OffsetCenterOfMassShapeSettings(new Jolt.Vec3(0, -0.3, 0), new Jolt.BoxShapeSettings(new Jolt.Vec3(1.0, 0.3, 2.3)));
const cbs = new Jolt.BodyCreationSettings(carShape.Create().Get(), new Jolt.RVec3(0, 1.0, 0), new Jolt.Quat(0, 0, 0, 1), Jolt.EMotionType_Dynamic, L_MOVING);
cbs.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
cbs.mMassPropertiesOverride.mMass = 1575;
const car = bi.CreateBody(cbs); bi.AddBody(car.GetID(), Jolt.EActivation_Activate);
const vs = new Jolt.VehicleConstraintSettings();
vs.mWheels.clear();
const W = [[-0.85, -0.1, -1.4], [0.85, -0.1, -1.4], [-0.85, -0.1, 1.3], [0.85, -0.1, 1.3]];
W.forEach(([x, y, z], i) => {
  const w = new Jolt.WheelSettingsWV();
  w.mPosition = new Jolt.Vec3(x, y, z); w.mRadius = 0.34; w.mWidth = 0.3;
  w.mMaxSteerAngle = i < 2 ? 0.5 : 0; w.mSuspensionMinLength = 0.1; w.mSuspensionMaxLength = 0.4;
  vs.mWheels.push_back(w);
});
const ctl = new Jolt.WheeledVehicleControllerSettings();
ctl.mEngine.mMaxTorque = 500;
ctl.mDifferentials.clear();
const diff = new Jolt.VehicleDifferentialSettings(); diff.mLeftWheel = 2; diff.mRightWheel = 3; ctl.mDifferentials.push_back(diff);
vs.mController = ctl;
const vcon = new Jolt.VehicleConstraint(car, vs);
vcon.SetVehicleCollisionTester(new Jolt.VehicleCollisionTesterCastCylinder(L_MOVING, 0.05));
ps.AddConstraint(vcon);
ps.AddStepListener(new Jolt.VehicleConstraintStepListener(vcon));
const controller = Jolt.castObject(vcon.GetController(), Jolt.WheeledVehicleController);
const N = 3600, times = new Float64Array(N);
for (let s = 0; s < N; s++) {
  const a = performance.now();
  controller.SetDriverInput(1.0, 0.3 * Math.sin(s / 120), 0, 0);
  bi.ActivateBody(car.GetID());
  jolt.Step(1 / 60, 1);
  times[s] = performance.now() - a;
}
const sorted = Array.from(times).sort((a, b) => a - b); const p = (f) => sorted[Math.floor(f * (N - 1))];
const pos = car.GetPosition(); const v = car.GetLinearVelocity();
console.log(JSON.stringify({ engine: 'jolt-physics-1.1.2-wasm-compat', initMs: +tInit.toFixed(1), meanMs: +(sorted.reduce((a, b) => a + b) / N).toFixed(4), p50: +p(0.5).toFixed(4), p99: +p(0.99).toFixed(4), max: +p(1).toFixed(3), finalPos: [pos.GetX().toFixed(1), pos.GetY().toFixed(2), pos.GetZ().toFixed(1)], speed: v.Length().toFixed(2), rssMB: +(process.memoryUsage().rss / 1e6).toFixed(1) }));
