/**
 * NVDE vehicle: a dynamic Rapier rigid-body chassis carried by four
 * independent ray-cast wheels (Rapier DynamicRayCastVehicleController),
 * with NVDE's own drivetrain, steering, aerodynamics, surface grip and
 * telemetry layered on top.
 *
 * What is physical here:
 *   - The chassis is a 6-DOF rigid body with explicit mass, centre of mass
 *     and principal inertia. Its orientation is never written by game code
 *     during normal driving; pitch, roll and yaw come from the solver.
 *   - Each wheel casts its own ray, measures its own suspension length and
 *     pushes on the chassis at its own contact point along the contact
 *     normal. A wheel that meets a ramp alone therefore produces a torque
 *     about the centre of mass, exactly as any off-centre force does.
 *   - Tyre forces are capped per wheel by (mu × surface grip × wheel load).
 *
 * What is a known simplification (documented in docs/physics/PH0.md):
 *   - Wheels are rays, not shapes: narrow obstacles between rays are
 *     missed and step edges are seen as an instant height change.
 *   - Rapier applies lateral tyre impulses close to the centre-of-mass
 *     height (roll_influence 0.1, not exposed to JS), which under-states
 *     cornering roll moment; ramp/landing roll is unaffected.
 *   - No wheel spin dynamics: wheel rotation is derived from ground speed.
 *
 * Chassis frame: +x right, +y up, -z forward (same as the game's models).
 */
import { AVENTADOR_SPEC, wheelLayout, centreOfMass, cornerSuspension, toControllerUnits } from './vehicleSpec.js';
import { createSteering } from './steering.js';
import { createDrivetrain } from './drivetrain.js';
import { createPowertrain, POWERTRAIN_MODELS } from './powertrain.js';
import { aeroForces, rollingResistanceN } from './aerodynamics.js';
import { surfaceProps } from './surfaces.js';
import { createTelemetryFrame } from './telemetry.js';
import { createWheelSolver, WHEEL_MODELS } from './wheelSolver.js';

// Collision groups: chassis colliders are members of VEHICLE.
export const GROUP_WORLD = 0x0001;
export const GROUP_VEHICLE = 0x0002;
const ALL = 0xffff;
export function interactionGroups(membership, filter) {
  return ((membership & 0xffff) << 16) | (filter & 0xffff);
}

export const DEFAULT_ASSISTS = Object.freeze({
  // Driver torque while airborne. OFF by default: with it off, every
  // airborne rotation is purely the result of launch conditions.
  airControlTorqueNm: 0,
});

function yawQuat(yaw) {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

/** Rotate vector v by unit quaternion q into out (allocation-free). */
function rotate(q, vx, vy, vz, out) {
  const { x, y, z, w } = q;
  const ix = w * vx + y * vz - z * vy;
  const iy = w * vy + z * vx - x * vz;
  const iz = w * vz + x * vy - y * vx;
  const iw = -x * vx - y * vy - z * vz;
  out.x = ix * w + iw * -x + iy * -z - iz * -y;
  out.y = iy * w + iw * -y + iz * -x - ix * -z;
  out.z = iz * w + iw * -z + ix * -y - iy * -x;
  return out;
}

/** Tait-Bryan angles (yaw about +y, then pitch about +x, then roll about +z). */
export function quatToYawPitchRoll(q, out) {
  const { x, y, z, w } = q;
  // Matrix elements of the rotation.
  const m02 = 2 * (x * z + w * y);
  const m12 = 2 * (y * z - w * x);
  const m22 = 1 - 2 * (x * x + y * y);
  const m10 = 2 * (x * y + w * z);
  const m11 = 1 - 2 * (x * x + z * z);
  out.pitch = Math.asin(Math.max(-1, Math.min(1, -m12)));
  out.yaw = Math.atan2(m02, m22);
  out.roll = Math.atan2(m10, m11);
  return out;
}

function isFiniteVec(v) {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

export function createVehicle(physics, {
  spec = AVENTADOR_SPEC,
  position = { x: 0, y: 0.05, z: 0 },
  yaw = 0,
  wheelOverrides = null,
  assists = DEFAULT_ASSISTS,
} = {}) {
  const { RAPIER, world } = physics;
  const layout = wheelLayout(spec, wheelOverrides);
  const corners = cornerSuspension(spec, -world.gravity.y);
  const com = centreOfMass(spec);

  // ---- Chassis rigid body ------------------------------------------------
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(position.x, position.y, position.z)
    .setRotation(yawQuat(yaw))
    .setCanSleep(false)
    .setCcdEnabled(true)
    .setAdditionalMassProperties(
      spec.massKg,
      com,
      { x: spec.inertia.pitch, y: spec.inertia.yaw, z: spec.inertia.roll },
      { x: 0, y: 0, z: 0, w: 1 }
    );
  const body = world.createRigidBody(bodyDesc);
  const chassisColliders = [];
  const chassisHandles = new Set();
  for (const c of spec.colliders) {
    const desc = RAPIER.ColliderDesc.cuboid(c.half[0], c.half[1], c.half[2])
      .setTranslation(c.center[0], c.center[1], c.center[2])
      .setDensity(0) // mass comes only from setAdditionalMassProperties
      .setFriction(0.55)
      .setRestitution(0.05)
      .setCollisionGroups(interactionGroups(GROUP_VEHICLE, ALL))
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(500);
    const collider = world.createCollider(desc, body);
    chassisColliders.push(collider);
    chassisHandles.add(collider.handle);
  }

  // ---- Wheels -------------------------------------------------------------
  // PH.2: NVDE's own wheel solver (shape-cast contact, progressive suspension,
  // bump stops, anti-roll bars, slip-angle tyres) unless the spec asks for the
  // PH.1 Rapier ray-cast controller (kept as the A/B reference).
  const wheelModel = spec.wheelModel === WHEEL_MODELS.PH2 ? WHEEL_MODELS.PH2 : WHEEL_MODELS.RAPIER_PH1;
  const wheels = wheelModel === WHEEL_MODELS.PH2
    ? createWheelSolver(physics, body, spec, layout, corners)
    : createRapierWheels(physics, body, spec, layout, corners);
  const controller = wheels.controller ?? null;

  const steering = createSteering(spec);
  // PH.3: engine, clutch, gearbox and wheel spin when the spec defines an
  // engine and a transmission on the PH.2 wheel solver (unless the spec asks
  // for the PH.2 force drivetrain for A/B runs). The PH.1H reference car keeps
  // the PH.0 drivetrain.
  const powertrainModel = wheelModel === WHEEL_MODELS.PH2 && spec.engine && spec.transmission && spec.powertrainModel !== POWERTRAIN_MODELS.PH2
    ? POWERTRAIN_MODELS.PH3
    : POWERTRAIN_MODELS.PH2;
  const powertrain = powertrainModel === POWERTRAIN_MODELS.PH3 ? createPowertrain(spec) : null;
  const drivetrain = powertrain ?? createDrivetrain(spec);
  const telemetry = createTelemetryFrame();

  // ---- Preallocated scratch -------------------------------------------------
  const input = { throttle: 0, brake: 0, steer: 0 };
  // PH.1 auxiliary controls kept apart from the PH.0 input contract.
  const aux = { handbrake: 0, powerScale: 1 };
  const driveIn = { throttle: 0, brake: 0, handbrake: 0, powerScale: 1, yawRate: 0, steerAngle: 0 };
  const forces = { drive: new Float64Array(4), brake: new Float64Array(4) };
  const wheelIn = layout.map((w) => ({ front: w.front, load: 0, gripMu: spec.tyre.mu, inContact: false }));
  const wheelAngles = new Float64Array(2);
  const t = { x: 0, y: 0, z: 0 };
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const v = { x: 0, y: 0, z: 0 };
  const w = { x: 0, y: 0, z: 0 };
  const upTmp = { x: 0, y: 0, z: 0 };
  const tmp = { x: 0, y: 0, z: 0 };
  const fwd = { x: 0, y: 0, z: 0 };
  const right = { x: 0, y: 0, z: 0 };
  const up = { x: 0, y: 0, z: 0 };
  const cp = { x: 0, y: 0, z: 0 };
  const cv = { x: 0, y: 0, z: 0 };
  const ypr = { yaw: 0, pitch: 0, roll: 0 };
  const forceVec = { x: 0, y: 0, z: 0 };
  const steerCtx = { rearSlip: 0 };
  const suspMin = wheelModel === WHEEL_MODELS.PH2 ? spec.suspension.minLength : spec.suspension.restLength - spec.suspension.maxTravel;
  const suspMax = wheelModel === WHEEL_MODELS.PH2 ? spec.suspension.maxLength : spec.suspension.restLength + spec.suspension.maxTravel;

  // Render state: previous and current chassis pose + per-wheel local state.
  const pose = {
    prev: { p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } },
    curr: { p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } },
  };
  const wheelRender = layout.map((wl) => ({
    id: wl.id,
    x: wl.x,
    z: wl.z,
    radius: wl.radius,
    width: wl.width,
    prevY: 0,
    y: 0,
    steer: 0,
    spin: 0,
    hardPointY: 0,
    contact: false,
    contactPoint: { x: 0, y: 0, z: 0 },
    hardPoint: { x: 0, y: 0, z: 0 },
  }));
  layout.forEach((wl, i) => {
    wheelRender[i].hardPointY = corners[i].hardPointY;
    wheelRender[i].y = corners[i].hardPointY - spec.suspension.restLength;
    wheelRender[i].prevY = wheelRender[i].y;
  });

  const lastPostV = { x: 0, y: 0, z: 0 };
  let airTime = 0;
  let wasAirborne = false;
  let wheelsOffSteps = 0;
  let wheelsOffTime = 0;
  let collisionThisStep = 0;
  let nanRecoveries = 0;
  const safePose = { p: { x: position.x, y: position.y, z: position.z }, q: yawQuat(yaw) };
  const touchdown = { order: [], firstTime: 0, spreadSec: 0, peakLoadN: 0, active: false };

  const unsubscribe = physics.onCollision((h1, h2, magnitude) => {
    if (chassisHandles.has(h1) || chassisHandles.has(h2)) {
      if (magnitude > collisionThisStep) collisionThisStep = magnitude;
    }
  });

  function capturePose(target) {
    body.translation(t);
    body.rotation(q);
    target.p.x = t.x;
    target.p.y = t.y;
    target.p.z = t.z;
    target.q.x = q.x;
    target.q.y = q.y;
    target.q.z = q.z;
    target.q.w = q.w;
  }
  capturePose(pose.curr);
  capturePose(pose.prev);

  function setInput(throttle, brake, steer) {
    input.throttle = Number.isFinite(throttle) ? Math.max(0, Math.min(1, throttle)) : 0;
    input.brake = Number.isFinite(brake) ? Math.max(0, Math.min(1, brake)) : 0;
    input.steer = Number.isFinite(steer) ? Math.max(-1, Math.min(1, steer)) : 0;
  }

  /** PH.1 auxiliary controls: rear handbrake (0..1) and power scale (nitro). */
  function setAux(handbrake = 0, powerScale = 1) {
    aux.handbrake = Number.isFinite(handbrake) ? Math.max(0, Math.min(1, handbrake)) : 0;
    aux.powerScale = Number.isFinite(powerScale) && powerScale > 0 ? Math.min(3, powerScale) : 1;
  }

  /**
   * Floating origin support: the world was shifted by (-dx, -dy, -dz)
   * (physicsWorld.shiftOrigin). Move the stored render poses and the last
   * safe pose by the same amount so interpolation and NaN recovery stay
   * in the new frame.
   */
  function shiftFrame(dx, dy, dz) {
    for (const p of [pose.prev.p, pose.curr.p, safePose.p]) {
      p.x -= dx;
      p.y -= dy;
      p.z -= dz;
    }
    for (const wr of wheelRender) {
      wr.contactPoint.x -= dx; wr.contactPoint.y -= dy; wr.contactPoint.z -= dz;
      wr.hardPoint.x -= dx; wr.hardPoint.y -= dy; wr.hardPoint.z -= dz;
    }
    telemetry.position.x -= dx;
    telemetry.position.y -= dy;
    telemetry.position.z -= dz;
  }

  function forwardSpeed() {
    body.rotation(q);
    body.linvel(v);
    rotate(q, 0, 0, -1, fwd);
    return v.x * fwd.x + v.y * fwd.y + v.z * fwd.z;
  }

  /**
   * Called inside each fixed step, BEFORE world.step(): reads wheel loads
   * from the previous step, applies steering, drive, brake and chassis
   * forces, and lets the vehicle controller resolve the wheel impulses.
   */
  function preStep(dt) {
    collisionThisStep = 0;
    const speedFwd = forwardSpeed();
    // PH.3: nothing changes the chassis velocity between postStep and the next
    // preStep except game code (launch, teleport, network state). When that
    // happens the wheels are re-matched to the new rolling speed, as they
    // would be on a car already moving at that speed.
    // (Threshold 0.3 m/s: the 1 µs broad-phase refresh step after an origin
    // shift changes the velocity by ~1e-5 m/s and must not count.)
    if (powertrain && (Math.abs(v.x - lastPostV.x) + Math.abs(v.y - lastPostV.y) + Math.abs(v.z - lastPostV.z) > 0.3)) {
      matchRollingSpeed(speedFwd);
    }

    // Wheel loads and grip from the last update.
    let grounded = 0;
    let totalLoad = 0;
    let rollingMult = 0;
    for (let i = 0; i < 4; i++) {
      // NOTE: in rapier3d-compat 0.21.0 wheelGroundObject() returns collider
      // handle 0 when the wheel touches nothing, so contact must come from
      // wheelIsInContact() and the ground object is only read when in contact.
      const inContact = wheels.inContact(i);
      const ground = inContact ? wheels.groundHandle(i) : null;
      const surface = inContact ? surfaceProps(physics.surfaceOf(ground)) : null;
      const load = inContact ? Math.min(wheels.load(i) ?? 0, spec.suspension.maxForceN) : 0;
      const wi = wheelIn[i];
      wi.inContact = inContact;
      wi.load = load;
      wi.gripMu = spec.tyre.mu * (surface ? surface.grip : 1);
      wheels.setGrip(i, wi.gripMu);
      if (inContact) {
        grounded += 1;
        totalLoad += load;
        rollingMult += surface.rollingMult;
      }
    }

    // Steering (Ackermann). Rapier: positive steering turns left.
    steerCtx.rearSlip = telemetry.wheelInContact[2] || telemetry.wheelInContact[3]
      ? Math.max(Math.abs(telemetry.wheelSlipAngle[2]), Math.abs(telemetry.wheelSlipAngle[3]))
      : 0;
    steering.update(input.steer, speedFwd, dt, steerCtx);
    steering.ackermann(wheelAngles);
    wheels.setSteer(0, wheelAngles[0]);
    wheels.setSteer(1, wheelAngles[1]);
    wheels.setSteer(2, 0);
    wheels.setSteer(3, 0);

    // Drive and brakes.
    driveIn.throttle = input.throttle;
    driveIn.brake = input.brake;
    driveIn.handbrake = aux.handbrake;
    driveIn.powerScale = aux.powerScale;
    if (powertrain) {
      // PH.4: yaw rate about the chassis up axis and the mean road-wheel
      // angle, for the stability control's yaw-rate check.
      body.angvel(w);
      rotate(q, 0, 1, 0, upTmp);
      driveIn.yawRate = w.x * upTmp.x + w.y * upTmp.y + w.z * upTmp.z;
      driveIn.steerAngle = 0.5 * (wheelAngles[0] + wheelAngles[1]);
      powertrain.preSolve(driveIn, speedFwd, wheelIn, wheels.wheels, dt);
    } else {
      drivetrain.update(driveIn, speedFwd, wheelIn, forces);
      for (let i = 0; i < 4; i++) {
        wheels.setDrive(i, forces.drive[i]);
        wheels.setBrake(i, forces.drive[i] !== 0 ? 0 : forces.brake[i]);
      }
    }

    // Chassis forces: aero drag + downforce, rolling resistance, assists.
    body.resetForces(false);
    body.linvel(v);
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed > 0.05) {
      const aero = aeroForces(spec, speedFwd, speed);
      const inv = 1 / speed;
      let resist = aero.dragN;
      if (grounded > 0) resist += rollingResistanceN(spec, totalLoad, rollingMult / grounded);
      forceVec.x = -v.x * inv * resist;
      forceVec.y = -v.y * inv * resist;
      forceVec.z = -v.z * inv * resist;
      body.addForce(forceVec, false);
      if (aero.downforceN > 0) {
        rotate(q, 0, -aero.downforceN, 0, forceVec);
        body.addForce(forceVec, false);
      }
    }
    if (grounded === 0 && assists.airControlTorqueNm > 0) {
      rotate(q, 0, -input.steer * assists.airControlTorqueNm, 0, forceVec);
      body.addTorque(forceVec, false);
    }

    wheels.solve(dt);
    if (powertrain) powertrain.postSolve(wheels.wheels, dt);
  }

  /** Called inside each fixed step, AFTER world.step(): pose, telemetry, guards. */
  function postStep(dt) {
    // Shift render poses.
    const prev = pose.prev;
    pose.prev = pose.curr;
    pose.curr = prev;
    capturePose(pose.curr);

    body.translation(t);
    body.rotation(q);
    body.linvel(v);
    body.angvel(w);

    // NaN / Inf guard: restore the last safe pose rather than poisoning the world.
    if (!isFiniteVec(t) || !isFiniteVec(v) || !isFiniteVec(w) || !Number.isFinite(q.w)) {
      nanRecoveries += 1;
      telemetry.finite = false;
      reset({ position: safePose.p, quaternion: safePose.q });
      return;
    }
    telemetry.finite = true;

    rotate(q, 0, 0, -1, fwd);
    rotate(q, 1, 0, 0, right);
    rotate(q, 0, 1, 0, up);
    const speedFwd = v.x * fwd.x + v.y * fwd.y + v.z * fwd.z;

    let grounded = 0;
    let maxLoad = 0;
    for (let i = 0; i < 4; i++) {
      const wr = wheelRender[i];
      const inContact = wheels.inContact(i);
      const ground = inContact ? wheels.groundHandle(i) : null;
      const suspLen = wheels.length(i) ?? spec.suspension.restLength;
      wr.prevY = wr.y;
      wr.y = wr.hardPointY - suspLen;
      wr.steer = i < 2 ? wheels.steer(i) ?? 0 : 0;
      wr.spin = wheels.rotation(i) ?? 0;
      wr.contact = inContact;
      wheels.hardPoint(i, wr.hardPoint);
      if (inContact) wheels.contactPoint(i, wr.contactPoint);

      telemetry.suspensionCompression[i] = Math.max(0, Math.min(1, (suspMax - suspLen) / (suspMax - suspMin)));
      const load = inContact ? wheels.load(i) ?? 0 : 0;
      telemetry.wheelLoadN[i] = load;
      telemetry.wheelInContact[i] = inContact;
      telemetry.wheelSurface[i] = inContact ? physics.surfaceOf(ground) : null;
      if (inContact) {
        grounded += 1;
        if (load > maxLoad) maxLoad = load;
        // Kinematic slip angle at the contact patch.
        body.velocityAtPoint(wr.contactPoint, cv);
        const steerA = wr.steer;
        // Wheel heading in the ground plane: chassis forward rotated by steer about up.
        const c = Math.cos(steerA);
        const s = Math.sin(steerA);
        const hx = fwd.x * c + right.x * s;
        const hy = fwd.y * c + right.y * s;
        const hz = fwd.z * c + right.z * s;
        const sx = right.x * c - fwd.x * s;
        const sy = right.y * c - fwd.y * s;
        const sz = right.z * c - fwd.z * s;
        const vLong = cv.x * hx + cv.y * hy + cv.z * hz;
        const vLat = cv.x * sx + cv.y * sy + cv.z * sz;
        telemetry.wheelSlipAngle[i] = Math.abs(vLong) + Math.abs(vLat) > 0.5 ? Math.atan2(vLat, Math.abs(vLong)) : 0;
        telemetry.wheelFrictionUse[i] = wheels.frictionUse(i, load, dt, wheelIn[i].gripMu);
      } else {
        telemetry.wheelSlipAngle[i] = 0;
        telemetry.wheelFrictionUse[i] = 0;
      }
    }

    // Airborne / landing bookkeeping (touchdown order shows asymmetric landings).
    // Airborne = no wheel contact AND no chassis contact (a car sliding on its
    // roof has no wheel contact but is not airborne).
    const chassisContact = collisionThisStep > 0;
    const airborne = grounded === 0 && !chassisContact;
    telemetry.landingIntensity = 0;
    if (airborne) airTime += dt;
    else airTime = 0;
    // Touchdown tracking is wheel-based: it starts when a wheel regains contact
    // after all four were off the ground for at least 3 steps (even if the
    // chassis was scraping), and records the order the wheels come back.
    if (grounded === 0) {
      wheelsOffSteps += 1;
      wheelsOffTime += dt;
      if (wheelsOffSteps === 1) touchdown.active = false;
    } else {
      if (wheelsOffSteps >= 3) {
        telemetry.landingIntensity = maxLoad;
        touchdown.order = [];
        touchdown.firstTime = physics.simTime;
        touchdown.spreadSec = 0;
        touchdown.peakLoadN = maxLoad;
        touchdown.active = true;
        touchdown.airTimeSec = wheelsOffTime;
      }
      if (touchdown.active) {
        for (let i = 0; i < 4; i++) {
          if (telemetry.wheelInContact[i] && !touchdown.order.includes(layout[i].id)) {
            touchdown.order.push(layout[i].id);
            touchdown.spreadSec = physics.simTime - touchdown.firstTime;
          }
        }
        if (maxLoad > touchdown.peakLoadN) touchdown.peakLoadN = maxLoad;
        if (touchdown.order.length === 4 || physics.simTime - touchdown.firstTime > 1.0) touchdown.active = false;
      }
      wheelsOffSteps = 0;
      wheelsOffTime = 0;
    }
    wasAirborne = airborne;

    // Remember a safe pose while upright-ish and grounded.
    if (grounded >= 3) {
      safePose.p.x = t.x;
      safePose.p.y = t.y + 0.05;
      safePose.p.z = t.z;
      safePose.q.x = q.x;
      safePose.q.y = q.y;
      safePose.q.z = q.z;
      safePose.q.w = q.w;
    }

    quatToYawPitchRoll(q, ypr);
    telemetry.simTime = physics.simTime;
    telemetry.speedMs = speedFwd;
    telemetry.speedKmh = speedFwd * 3.6;
    telemetry.throttle = drivetrain.state.throttle;
    telemetry.brake = drivetrain.state.brake;
    telemetry.reversing = drivetrain.state.reversing;
    telemetry.driveForceN = drivetrain.state.totalDriveN;
    telemetry.groundedWheels = grounded;
    telemetry.airborne = airborne;
    telemetry.chassisContact = chassisContact;
    telemetry.airTimeSec = airTime;
    telemetry.collisionIntensity = collisionThisStep;
    telemetry.position.x = t.x;
    telemetry.position.y = t.y;
    telemetry.position.z = t.z;
    telemetry.linearVelocity.x = v.x;
    telemetry.linearVelocity.y = v.y;
    telemetry.linearVelocity.z = v.z;
    // Angular velocity in the chassis frame: x = pitch rate, y = yaw rate, z = roll rate.
    telemetry.angularVelocity.x = w.x * right.x + w.y * right.y + w.z * right.z;
    telemetry.angularVelocity.y = w.x * up.x + w.y * up.y + w.z * up.z;
    telemetry.angularVelocity.z = -(w.x * fwd.x + w.y * fwd.y + w.z * fwd.z);
    telemetry.pitch = ypr.pitch;
    telemetry.yaw = ypr.yaw;
    telemetry.roll = ypr.roll;
    telemetry.steerAngle = steering.angle;
    telemetry.nitro = drivetrain.state.powerScale > 1 ? drivetrain.state.powerScale : 0;
    if (powertrain) fillPowertrainTelemetry(telemetry, powertrain, wheels.wheels);
    lastPostV.x = v.x; lastPostV.y = v.y; lastPostV.z = v.z;
  }

  /** Teleport (recovery / test setup). Zeroes all motion. */
  function reset({ position: p = null, yaw: yw = null, quaternion = null } = {}) {
    if (p) body.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
    if (quaternion) body.setRotation(quaternion, true);
    else if (yw != null) body.setRotation(yawQuat(yw), true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.resetForces(true);
    body.resetTorques(true);
    steering.reset();
    drivetrain.reset();
    wheels.reset();
    lastPostV.x = 0; lastPostV.y = 0; lastPostV.z = 0;
    airTime = 0;
    wasAirborne = false;
    wheelsOffSteps = 0;
    wheelsOffTime = 0;
    capturePose(pose.curr);
    capturePose(pose.prev);
    // Keep telemetry consistent with the teleport until the next step refreshes it.
    telemetry.position.x = pose.curr.p.x;
    telemetry.position.y = pose.curr.p.y;
    telemetry.position.z = pose.curr.p.z;
    telemetry.speedMs = 0;
    telemetry.speedKmh = 0;
    telemetry.airborne = false;
    telemetry.airTimeSec = 0;
  }

  /** Upright the car where it is (keeps heading), lifted clear of the ground. */
  function recover(lift = 1.0) {
    body.translation(t);
    body.rotation(q);
    quatToYawPitchRoll(q, ypr);
    reset({ position: { x: t.x, y: t.y + lift, z: t.z }, yaw: ypr.yaw });
  }

  /** PH.3: a physical impulse applied by game code (breakable impact): keep the wheels spinning. */
  function acceptVelocityChange() {
    body.linvel(v);
    lastPostV.x = v.x; lastPostV.y = v.y; lastPostV.z = v.z;
  }

  /** PH.3: set every wheel's spin to the ground speed and re-gear the powertrain. */
  function matchRollingSpeed(speedFwd = forwardSpeed()) {
    if (!powertrain) return;
    for (const sw of wheels.wheels) {
      sw.omega = speedFwd / sw.radius;
      sw.slipRatio = 0;
    }
    powertrain.syncToRolling(wheels.wheels);
  }

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    if (!physics.disposed) {
      wheels.dispose(world);
      world.removeRigidBody(body); // also removes its colliders
    }
  }

  return {
    spec,
    body,
    controller,
    wheels,
    wheelModel,
    steering,
    drivetrain,
    powertrain,
    powertrainModel,
    chassisColliders,
    layout,
    corners,
    centreOfMassLocal: com,
    telemetry,
    pose,
    wheelRender,
    touchdown,
    input,
    aux,
    setInput,
    setAux,
    shiftFrame,
    preStep,
    postStep,
    reset,
    recover,
    dispose,
    forwardSpeed,
    matchRollingSpeed,
    acceptVelocityChange,
    get nanRecoveries() {
      return nanRecoveries;
    },
  };
}

/** PH.3: copy the simulated engine / gearbox / wheel-spin state into the telemetry frame. */
export function fillPowertrainTelemetry(t, pt, solverWheels) {
  const s = pt.state;
  t.powertrainModel = s.model;
  t.engineRpm = s.rpm;
  t.idleRpm = s.idleRpm;
  t.redlineRpm = s.redlineRpm;
  t.limiterRpm = s.limiterRpm;
  t.engineLoad = s.engineLoad;
  t.engineTorqueNm = s.engineTorqueNm;
  t.enginePowerW = s.enginePowerW;
  t.enginePlate = s.plate;
  t.gear = s.gear;
  t.gearCount = s.gearCount;
  t.shiftPhase = s.shiftPhase;
  t.shiftDirection = s.shiftDirection;
  t.shiftProgress = s.shiftProgress;
  t.clutchEngagement = s.clutchEngagement;
  t.clutchLocked = s.clutchLocked;
  t.clutchSlipRpm = s.clutchSlipRpm;
  t.engineBraking = s.engineBraking;
  t.revLimiter = s.revLimiter;
  t.tractionControlCut = s.tcCut;
  t.absActive = s.absActive;
  t.topSpeedGovernor = s.limiter;
  if (!t.wheelOmega) t.wheelOmega = new Float64Array(4);
  if (!t.wheelSlipRatio) t.wheelSlipRatio = new Float64Array(4);
  for (let i = 0; i < 4; i++) {
    t.wheelOmega[i] = solverWheels[i].omega;
    t.wheelSlipRatio[i] = solverWheels[i].inContact ? solverWheels[i].slipRatio : 0;
  }
}

/**
 * PH.1 wheels: Rapier's DynamicRayCastVehicleController behind the same
 * interface as the PH.2 solver (A/B reference; PH1H_REFERENCE_SPEC).
 * Steering sign: the solver uses + = right; Rapier uses + = left.
 */
function createRapierWheels(physics, body, spec, layout, corners) {
  const { world } = physics;
  const controller = world.createVehicleController(body);
  controller.setIndexForwardAxis = 2; // Rapier's (odd) setter name; speed sign handled by the caller
  const mass = spec.massKg;
  const brakeN = new Float64Array(4);
  layout.forEach((w, i) => {
    const corner = corners[i];
    controller.addWheel(
      { x: w.x, y: corner.hardPointY, z: w.z },
      { x: 0, y: -1, z: 0 },
      // Axle +x: Rapier's per-wheel forward is (normal × axle) = -z = our forward.
      { x: 1, y: 0, z: 0 },
      spec.suspension.restLength,
      w.radius
    );
    const ctl = toControllerUnits(corner, mass);
    controller.setWheelSuspensionStiffness(i, ctl.stiffness);
    controller.setWheelSuspensionCompression(i, ctl.compression);
    controller.setWheelSuspensionRelaxation(i, ctl.relaxation);
    controller.setWheelMaxSuspensionTravel(i, spec.suspension.maxTravel);
    controller.setWheelMaxSuspensionForce(i, spec.suspension.maxForceN);
    controller.setWheelFrictionSlip(i, spec.tyre.mu);
    controller.setWheelSideFrictionStiffness(i, spec.tyre.sideStiffness);
  });
  // NOTE: in rapier3d-compat 0.21.0 wheelGroundObject() returns collider
  // handle 0 when the wheel touches nothing, so contact must come from
  // wheelIsInContact() and the ground object is only read when in contact.
  return {
    model: WHEEL_MODELS.RAPIER_PH1,
    controller,
    stats: null,
    solve(dt) {
      for (let i = 0; i < 4; i++) controller.setWheelBrake(i, brakeN[i] * dt); // Rapier: per-step impulse cap
      controller.updateVehicle(dt);
    },
    reset() {},
    setSteer(i, a) { controller.setWheelSteering(i, -a); },
    setDrive(i, n) { controller.setWheelEngineForce(i, n); },
    setBrake(i, n) { brakeN[i] = n; },
    setGrip(i, mu) { controller.setWheelFrictionSlip(i, mu); },
    inContact(i) { return controller.wheelIsInContact(i); },
    groundHandle(i) { const g = controller.wheelGroundObject(i); return g == null ? null : g.handle ?? g; },
    load(i) { return controller.wheelSuspensionForce(i) ?? 0; },
    length(i) { return controller.wheelSuspensionLength(i); },
    steer(i) { return -(controller.wheelSteering(i) ?? 0); },
    rotation(i) { return controller.wheelRotation(i) ?? 0; },
    hardPoint(i, out) { return controller.wheelHardPoint(i, out); },
    contactPoint(i, out) { return controller.wheelContactPoint(i, out); },
    frictionUse(i, load, dt, mu = spec.tyre.mu) {
      const available = load * dt * mu;
      const fi = (controller.wheelForwardImpulse(i) ?? 0) * 0.5;
      const si = controller.wheelSideImpulse(i) ?? 0;
      return available > 1e-6 ? Math.hypot(fi, si) / available : 0;
    },
    dispose(w) { w.removeVehicleController(controller); },
  };
}
