/**
 * NVDE PH.2 wheel solver: NVDE's own wheel contact, suspension and tyre
 * model, replacing Rapier's DynamicRayCastVehicleController for the car.
 *
 * Why a new solver (PH.2 commission §5–§7):
 *   - Rapier's controller casts one ray per wheel. A ray landing exactly on
 *     a trimesh triangle edge can miss (reproduced: 15 misses in 4,360
 *     probes, all on the road's 6 m vertex rows), kerbs and ramp edges are
 *     seen as instant height steps, and a wheel half on a ramp edge is
 *     either fully on or fully off.
 *   - Its suspension is a linear spring with linear damping and a hard
 *     clamp, with no bump stop, no droop limit and no anti-roll bars.
 *   - Its tyres cancel sideways velocity like rails until the friction
 *     circle saturates, so any steering angle turns straight into lateral
 *     acceleration (the "twitchy at speed" finding of PH.1H).
 *
 * What this solver does, every fixed step, before world.step():
 *
 *   Contact. Each wheel sweeps a cylinder of the tyre's real radius and
 *   width down the suspension axis (Rapier castShape), from 10 cm above the
 *   full-bump position to the droop limit. A shape cannot fall through a
 *   triangle edge, meets a kerb or ramp edge with the tyre's round profile
 *   (a smooth climb, not a step) and touches an edge it only partly
 *   overlaps. If the cylinder already overlaps something at the start of
 *   the sweep, or only touches a face steeper than `minNormalUp` (a wall),
 *   one centre ray is cast instead (hybrid fallback).
 *
 *   Suspension, per corner, along the contact normal at the contact point:
 *     spring   k·x·(1 + p·(x/x_ref)²)          progressive rate
 *     bump     k_b1·d + k_b2·d²                 progressive rubber stop in the
 *                                               last `bumpStopGap` of travel
 *     damper   separate compression / rebound coefficients, digressive
 *              above `damperKneeMs`
 *     droop    the wheel hangs at maxLength; beyond it there is no contact
 *     anti-roll per axle k_arb·(x_left − x_right), applied as an equal and
 *              opposite pair (a pure roll couple; through the droop stop
 *              when a wheel hangs)
 *   The total is clamped to [0, maxForceN]: a tyre cannot pull the road.
 *
 *   Tyres. Lateral force from the slip angle with a saturating curve
 *   F = μ·Fz·sin(C·atan(B·α)), never larger than the impulse that would
 *   just stop the contact patch sliding sideways this step (no overshoot,
 *   stable at walking pace). Drive and brake forces come from the
 *   drivetrain; brakes never reverse the wheel. Combined grip is a friction
 *   ellipse with the longitudinal force first (so a handbrake or full power
 *   in a corner frees the rear end: drifting stays possible).
 *
 *   Every force is an impulse at the wheel's contact point on the rigid
 *   body: pitch, roll and yaw come only from where the forces act. Impulses
 *   are applied one wheel after another to a local copy of the chassis
 *   velocity (Gauss-Seidel), so four wheels never over-correct together.
 *
 * PH.3 (torque mode, used with the PH.3 powertrain): each wheel has its own
 * spin speed and inertia (plus the engine's, reflected through the gear when
 * the clutch is locked). Drive and brake are torques on the wheel; the
 * longitudinal tyre force comes from the slip ratio with the same implicit
 * "never past zero slip" cap as the lateral force. The PH.2 force mode
 * (drive / brake as forces, wheel spin from ground speed) is kept for the
 * PH.2 drivetrain A/B path.
 *
 * Not simulated: tyre temperature,
 * camber, toe, suspension kinematics (the axle moves straight along the
 * chassis up axis).
 *
 * The solver exposes a small controller-like interface so vehicle.js can
 * drive either this solver or the PH.1 Rapier controller (A/B studies).
 */

export const WHEEL_MODELS = Object.freeze({ PH2: 'nvde-ph2', RAPIER_PH1: 'rapier-ph1' });
export const CONTACT_MODES = Object.freeze({ SHAPE: 'shape', RAY: 'ray' });

/** Default PH.2 suspension / tyre / contact parameters (estimates, see vehicleSpec.js). */
export const PH2_DEFAULTS = Object.freeze({
  contactMode: CONTACT_MODES.SHAPE,
  minNormalUp: 0.35,
  castLead: 0.1,
  tyreShoulderM: 0.06, // rounded tyre shoulder radius (estimate)
  tyreB: 9.1,
  tyreC: 1.9,
  lowSpeedMs: 0.5,
  slideRatio: 0.8, // sliding / peak friction (estimate)
  // PH.3 longitudinal tyre (slip ratio): F = μ·Fz·sin(C·atan(B·κ)), peak near
  // κ ≈ 0.10, sliding floor `slideRatio` past the peak (estimates).
  longB: 14,
  longC: 1.65,
  slipRefMs: 4.0, // slip-ratio denominator floor at low speed (peak slip speed 0.4 m/s at a standstill)
});

/** Saturating longitudinal tyre force coefficient (fraction of μ_long·Fz) for slip ratio κ. */
export function longitudinalForceCoefficient(kappa, B = PH2_DEFAULTS.longB, C = PH2_DEFAULTS.longC, slideRatio = PH2_DEFAULTS.slideRatio) {
  const k = Math.abs(kappa);
  let f = Math.sin(C * Math.atan(B * k));
  if (B * k > Math.tan(Math.PI / (2 * C)) && f < slideRatio) f = slideRatio;
  return kappa < 0 ? -f : f;
}

/** Slip ratio κ = (ω·R − v) / max(|v|, ref). */
export function slipRatio(omega, radius, vLong, ref = PH2_DEFAULTS.slipRefMs) {
  return (omega * radius - vLong) / Math.max(Math.abs(vLong), ref);
}

/**
 * Suspension force for one corner, pure function (tests and diagnostics).
 * length: hard point → wheel centre (m). lengthRate: dL/dt (m/s, + = extending).
 * Returns { spring, bump, damper, total } in N (+ pushes the chassis up).
 */
export function suspensionForce(c, length, lengthRate) {
  const x = c.restLength - length; // spring compression from free length
  let spring = 0;
  if (x > 0) {
    const r = x / c.progressiveRef;
    spring = c.springNm * x * (1 + c.progressiveRate * r * r);
  }
  const d = c.minLength + c.bumpStopGap - length; // bump-stop engagement
  let bump = 0;
  if (d > 0) bump = c.bumpK1 * d + c.bumpK2 * d * d;
  const v = lengthRate;
  const coef = v < 0 ? c.dampCompression : c.dampRebound;
  const av = Math.abs(v);
  const knee = c.damperKneeMs;
  const mag = av <= knee ? coef * av : coef * (knee + c.damperHighSpeedFactor * (av - knee));
  const damper = v < 0 ? mag : -mag; // compressing → pushes up; extending → pulls down
  return { spring, bump, damper, total: spring + bump + damper };
}

/** Saturating lateral tyre force coefficient (fraction of μ·Fz) for slip angle α (rad). */
export function lateralForceCoefficient(alpha, B = PH2_DEFAULTS.tyreB, C = PH2_DEFAULTS.tyreC, slideRatio = PH2_DEFAULTS.slideRatio) {
  const a = Math.abs(alpha);
  let f = Math.sin(C * Math.atan(B * a));
  // Past the peak a sliding tyre keeps most of its grip (sliding friction).
  if (B * a > Math.tan(Math.PI / (2 * C)) && f < slideRatio) f = slideRatio;
  return alpha < 0 ? -f : f;
}

/** Slip angle (rad) at which the lateral force coefficient peaks. */
export function peakSlipAngle(B = PH2_DEFAULTS.tyreB, C = PH2_DEFAULTS.tyreC) {
  return Math.tan(Math.PI / (2 * C)) / B;
}

// ---- small allocation-free vector helpers ---------------------------------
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
function rotateInv(q, vx, vy, vz, out) {
  const cq = _cq;
  cq.x = -q.x; cq.y = -q.y; cq.z = -q.z; cq.w = q.w;
  return rotate(cq, vx, vy, vz, out);
}
const _cq = { x: 0, y: 0, z: 0, w: 1 };
function qmul(a, b, out) {
  const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
  const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
  const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
  const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
  out.x = x; out.y = y; out.z = z; out.w = w;
  return out;
}

/**
 * Create the solver for one chassis body.
 * corners: cornerSuspension(spec) output (per-wheel spring, damping, hard point).
 * layout: wheelLayout(spec) output.
 */
export function createWheelSolver(physics, body, spec, layout, corners, options = {}) {
  const { RAPIER, world } = physics;
  const opts = { ...PH2_DEFAULTS, ...(spec.contact || {}), ...options };
  const tyre = spec.tyre;
  const B = Number.isFinite(tyre.B) ? tyre.B : opts.tyreB;
  const C = Number.isFinite(tyre.C) ? tyre.C : opts.tyreC;
  const longScale = Number.isFinite(tyre.muLongScale) && tyre.muLongScale > 0 ? tyre.muLongScale : 1;
  const longB = Number.isFinite(tyre.longB) ? tyre.longB : opts.longB;
  const longC = Number.isFinite(tyre.longC) ? tyre.longC : opts.longC;
  // Rear tyres are wider (335 vs 255 mm): more cornering stiffness per unit
  // load, which makes the car understeer slightly instead of sitting on the
  // edge of neutral steer at speed.
  const rearB = B * (Number.isFinite(tyre.rearStiffnessScale) ? tyre.rearStiffnessScale : 1);
  // Load sensitivity: a tyre's friction coefficient falls as its load rises
  // above nominal (μ·(1 − k·(Fz/Fz0 − 1))), so weight transfer across an axle
  // costs grip and the anti-roll bars set the front/rear balance.
  const loadSens = Number.isFinite(tyre.loadSensitivity) ? tyre.loadSensitivity : 0;
  const mass = spec.massKg;
  const invMass = 1 / mass;
  const inertia = spec.inertia; // principal, chassis axes: x pitch, y yaw, z roll
  const invI = { x: 1 / inertia.pitch, y: 1 / inertia.yaw, z: 1 / inertia.roll };
  const com = corners.com;
  const maxForceN = spec.suspension.maxForceN;
  const shoulder = Number.isFinite(opts.tyreShoulderM) ? opts.tyreShoulderM : 0.06;
  const antiRoll = [spec.suspension.antiRollFrontNm || 0, spec.suspension.antiRollRearNm || 0];

  // Per-wheel state (struct of arrays for the hot loop, objects for the API).
  const wheels = layout.map((w, i) => {
    const c = corners[i];
    return {
      id: w.id,
      front: w.front,
      left: w.left,
      x: w.x,
      z: w.z,
      radius: w.radius,
      halfWidth: w.width / 2,
      // Tyre: a cylinder with rounded shoulders (Minkowski sum with a sphere
      // of the shoulder radius), outer size = tyre radius × width, so a kerb
      // edge met sideways is climbed over the shoulder, not as a step.
      shape: shoulder > 0
        ? new RAPIER.RoundCylinder(Math.max(0.01, w.width / 2 - shoulder), Math.max(0.05, w.radius - shoulder), shoulder)
        : new RAPIER.Cylinder(w.width / 2, w.radius),
      c,
      hardPointY: c.hardPointY,
      nominalLoadN: c.cornerMass * 9.81,
      // inputs
      steer: 0, // road-wheel angle, rad, + = right
      driveN: 0,
      brakeN: 0,
      gripMu: tyre.mu,
      // contact
      inContact: false,
      contactMode: 'none', // 'shape' | 'ray' | 'none'
      groundCollider: null,
      groundHandle: null,
      length: c.maxLength,
      lengthRate: 0,
      compressionX: 0,
      normal: { x: 0, y: 1, z: 0 },
      contactPoint: { x: 0, y: 0, z: 0 },
      hardPoint: { x: 0, y: 0, z: 0 },
      // forces (N) of the last solve
      springN: 0,
      bumpN: 0,
      damperN: 0,
      antiRollN: 0,
      loadN: 0,
      lateralN: 0,
      longitudinalN: 0,
      frictionUse: 0,
      slipAngle: 0,
      forwardImpulse: 0,
      sideImpulse: 0,
      // PH.3 wheel spin (torque mode, set by the powertrain each step)
      torqueMode: false,
      omegaLimit: null, // set by the powertrain while the clutch slips
      omegaLimitDir: 0,
      omega: 0, // rad/s about the axle, + = rolling forwards
      inertiaEff: w.front ? (spec.wheels.inertiaFront || 1) : (spec.wheels.inertiaRear || 1.2),
      driveTorqueNm: 0,
      brakeTorqueNm: 0,
      slipRatio: 0,
      fMaxLongN: 0,
      // rendering
      rotation: 0,
      spinRate: 0,
      dirF: { x: 0, y: 0, z: -1 },
      dirS: { x: 1, y: 0, z: 0 },
      rel: { x: 0, y: 0, z: 0 },
    };
  });

  const stats = { shapeCasts: 0, rayCasts: 0, fallbacks: 0, misses: 0 };

  // ---- scratch ------------------------------------------------------------
  const t = { x: 0, y: 0, z: 0 };
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const lv = { x: 0, y: 0, z: 0 };
  const av = { x: 0, y: 0, z: 0 };
  const up = { x: 0, y: 0, z: 0 };
  const fwd = { x: 0, y: 0, z: 0 };
  const right = { x: 0, y: 0, z: 0 };
  const comW = { x: 0, y: 0, z: 0 };
  const tmp = { x: 0, y: 0, z: 0 };
  const tmp2 = { x: 0, y: 0, z: 0 };
  const castPos = { x: 0, y: 0, z: 0 };
  const castVel = { x: 0, y: 0, z: 0 };
  const castRot = { x: 0, y: 0, z: 0, w: 1 };
  const steerQ = { x: 0, y: 0, z: 0, w: 1 };
  // Cylinder axis (local y) → chassis x (axle): rotate +90° about z.
  const AXLE_Q = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
  const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  const r = { x: 0, y: 0, z: 0 };
  const dir = { x: 0, y: 0, z: 0 };
  const groundV = { x: 0, y: 0, z: 0 };

  /** Effective mass of the chassis at world offset r (from COM) along unit d. */
  function effectiveMass(rx, ry, rz, dx, dy, dz) {
    // c = r × d, expressed in chassis axes.
    const cx = ry * dz - rz * dy;
    const cy = rz * dx - rx * dz;
    const cz = rx * dy - ry * dx;
    rotateInv(q, cx, cy, cz, tmp2);
    const k = invMass + tmp2.x * tmp2.x * invI.x + tmp2.y * tmp2.y * invI.y + tmp2.z * tmp2.z * invI.z;
    return 1 / k;
  }

  /** Apply impulse J·d at world offset r to the local velocity copy. */
  function applyImpulse(J, dx, dy, dz, rx, ry, rz) {
    const jx = J * dx;
    const jy = J * dy;
    const jz = J * dz;
    lv.x += jx * invMass;
    lv.y += jy * invMass;
    lv.z += jz * invMass;
    // Δω = I_w⁻¹ (r × J): rotate to chassis axes, scale, rotate back.
    const cx = ry * jz - rz * jy;
    const cy = rz * jx - rx * jz;
    const cz = rx * jy - ry * jx;
    rotateInv(q, cx, cy, cz, tmp2);
    rotate(q, tmp2.x * invI.x, tmp2.y * invI.y, tmp2.z * invI.z, tmp);
    av.x += tmp.x;
    av.y += tmp.y;
    av.z += tmp.z;
  }

  function pointVelocity(rx, ry, rz, out) {
    out.x = lv.x + (av.y * rz - av.z * ry);
    out.y = lv.y + (av.z * rx - av.x * rz);
    out.z = lv.z + (av.x * ry - av.y * rx);
    return out;
  }

  /** Detect ground for wheel w; fills length, normal, contactPoint, ground. */
  function detect(w) {
    const c = w.c;
    // Hard point in world space.
    rotate(q, w.x, w.hardPointY, w.z, tmp);
    w.hardPoint.x = t.x + tmp.x;
    w.hardPoint.y = t.y + tmp.y;
    w.hardPoint.z = t.z + tmp.z;
    const startL = c.minLength - opts.castLead;
    const maxDist = c.maxLength - startL;
    w.inContact = false;
    w.contactMode = 'none';
    w.groundCollider = null;
    w.groundHandle = null;

    let hitDist = -1;
    if (opts.contactMode === CONTACT_MODES.SHAPE) {
      castPos.x = w.hardPoint.x - up.x * startL;
      castPos.y = w.hardPoint.y - up.y * startL;
      castPos.z = w.hardPoint.z - up.z * startL;
      castVel.x = -up.x; castVel.y = -up.y; castVel.z = -up.z;
      // Shape orientation: chassis · steer (about chassis up) · axle alignment.
      const half = -w.steer / 2; // + steer = right = negative rotation about +y
      steerQ.x = 0; steerQ.y = Math.sin(half); steerQ.z = 0; steerQ.w = Math.cos(half);
      qmul(q, steerQ, castRot);
      qmul(castRot, AXLE_Q, castRot);
      stats.shapeCasts += 1;
      const hit = world.castShape(castPos, castRot, castVel, w.shape, 0, maxDist, true, undefined, undefined, undefined, body);
      if (hit && hit.time_of_impact > 1e-5) {
        const n = hit.normal1;
        const nUp = n.x * up.x + n.y * up.y + n.z * up.z;
        if (nUp >= opts.minNormalUp) {
          hitDist = hit.time_of_impact;
          w.normal.x = n.x; w.normal.y = n.y; w.normal.z = n.z;
          // Contact point: the witness on the ground, moved onto the wheel's
          // centre plane (a flat face reports one end of the contact line).
          const p = hit.witness1;
          const cxw = castPos.x - up.x * hitDist;
          const cyw = castPos.y - up.y * hitDist;
          const czw = castPos.z - up.z * hitDist;
          rotate(castRot, 0, 1, 0, dir); // axle direction in world
          const off = (p.x - cxw) * dir.x + (p.y - cyw) * dir.y + (p.z - czw) * dir.z;
          w.contactPoint.x = p.x - dir.x * off;
          w.contactPoint.y = p.y - dir.y * off;
          w.contactPoint.z = p.z - dir.z * off;
          w.groundCollider = hit.collider;
          w.contactMode = 'shape';
        }
      }
      if (hitDist < 0 && hit) stats.fallbacks += 1; // overlap at start or a wall: ray below
    }
    if (hitDist < 0) {
      // Centre ray from the hard point (PH.1 behaviour; also the hybrid fallback).
      ray.origin.x = w.hardPoint.x; ray.origin.y = w.hardPoint.y; ray.origin.z = w.hardPoint.z;
      ray.dir.x = -up.x; ray.dir.y = -up.y; ray.dir.z = -up.z;
      stats.rayCasts += 1;
      const rh = world.castRayAndGetNormal(ray, c.maxLength + w.radius, true, undefined, undefined, undefined, body);
      if (rh) {
        const n = rh.normal;
        const nUp = n.x * up.x + n.y * up.y + n.z * up.z;
        if (nUp >= opts.minNormalUp) {
          const toi = rh.timeOfImpact;
          w.contactPoint.x = ray.origin.x + ray.dir.x * toi;
          w.contactPoint.y = ray.origin.y + ray.dir.y * toi;
          w.contactPoint.z = ray.origin.z + ray.dir.z * toi;
          w.normal.x = n.x; w.normal.y = n.y; w.normal.z = n.z;
          w.groundCollider = rh.collider;
          w.contactMode = 'ray';
          hitDist = toi - w.radius - startL; // express as a distance from the shape start
        }
      }
    }
    if (hitDist < 0) {
      stats.misses += 1;
      return false;
    }
    let L = startL + hitDist;
    if (L > c.maxLength) return false;
    w.length = L;
    w.inContact = true;
    w.groundHandle = w.groundCollider ? w.groundCollider.handle : null;
    return true;
  }

  /**
   * One solve: contact, suspension, anti-roll, tyres; writes the new chassis
   * velocity (forces as impulses over dt). Call before world.step().
   */
  function solve(dt) {
    body.translation(t);
    body.rotation(q);
    body.linvel(lv);
    body.angvel(av);
    rotate(q, 0, 1, 0, up);
    rotate(q, 0, 0, -1, fwd);
    rotate(q, 1, 0, 0, right);
    rotate(q, com.x, com.y, com.z, comW);
    comW.x += t.x; comW.y += t.y; comW.z += t.z;

    // 1. Contact detection.
    for (let i = 0; i < 4; i++) detect(wheels[i]);

    // 2. Suspension (spring, bump stop, damper) per corner.
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const c = w.c;
      w.antiRollN = 0;
      if (!w.inContact) {
        w.length = c.maxLength;
        w.lengthRate = 0;
        w.springN = w.bumpN = w.damperN = w.loadN = 0;
        w.compressionX = c.restLength - c.maxLength;
        continue;
      }
      r.x = w.contactPoint.x - comW.x; r.y = w.contactPoint.y - comW.y; r.z = w.contactPoint.z - comW.z;
      pointVelocity(r.x, r.y, r.z, tmp);
      groundVelocity(w, groundV);
      const n = w.normal;
      const proj = (tmp.x - groundV.x) * n.x + (tmp.y - groundV.y) * n.y + (tmp.z - groundV.z) * n.z;
      const nUp = n.x * up.x + n.y * up.y + n.z * up.z;
      w.lengthRate = proj / Math.max(opts.minNormalUp, nUp);
      const f = suspensionForce(c, w.length, w.lengthRate);
      w.springN = f.spring;
      w.bumpN = f.bump;
      w.damperN = f.damper;
      w.loadN = f.total;
      w.compressionX = c.restLength - w.length;
    }

    // 3. Anti-roll bars: an equal and opposite pair per axle.
    for (let axle = 0; axle < 2; axle++) {
      const k = antiRoll[axle];
      if (!(k > 0)) continue;
      const L = wheels[axle * 2];
      const R = wheels[axle * 2 + 1];
      if (!L.inContact && !R.inContact) continue;
      const f = k * (L.compressionX - R.compressionX);
      L.antiRollN = f;
      R.antiRollN = -f;
    }

    // 4. Apply the vertical forces; a hanging wheel passes its anti-roll share
    //    to the chassis through the droop stop at its hard point.
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (w.inContact) {
        let total = w.loadN + w.antiRollN;
        if (total < 0) total = 0;
        if (total > maxForceN) total = maxForceN;
        w.loadN = total;
        if (total > 0) {
          r.x = w.contactPoint.x - comW.x; r.y = w.contactPoint.y - comW.y; r.z = w.contactPoint.z - comW.z;
          applyImpulse(total * dt, w.normal.x, w.normal.y, w.normal.z, r.x, r.y, r.z);
        }
      } else if (w.antiRollN !== 0) {
        r.x = w.hardPoint.x - comW.x; r.y = w.hardPoint.y - comW.y; r.z = w.hardPoint.z - comW.z;
        applyImpulse(w.antiRollN * dt, up.x, up.y, up.z, r.x, r.y, r.z);
        w.loadN = 0;
      } else {
        w.loadN = 0;
      }
    }

    // 5. Tyres: longitudinal first, then lateral within the friction ellipse.
    //    Axle by axle (front, then rear); the two wheels of an axle are solved
    //    from the same chassis velocity and applied together, so left and right
    //    are treated identically (a sequential left-then-right pass yaws the
    //    car on a straight launch). Each wheel's "stop the slide" limit is its
    //    share of the axle's, so the pair never over-corrects.
    for (let axle = 0; axle < 2; axle++) {
      const a = wheels[axle * 2];
      const b = wheels[axle * 2 + 1];
      const share = a.inContact && a.loadN > 0 && b.inContact && b.loadN > 0 ? 0.5 : 1;
      tyreForces(a, dt, share);
      tyreForces(b, dt, share);
      applyTyre(a);
      applyTyre(b);
    }

    body.setLinvel(lv, true);
    body.setAngvel(av, true);
  }

  /** Tyre impulses for wheel w from the current local velocity (not applied yet). */
  function tyreForces(w, dt, share) {
    w.lateralN = 0;
    w.longitudinalN = 0;
    w.frictionUse = 0;
    w.slipAngle = 0;
    w.forwardImpulse = 0;
    w.sideImpulse = 0;
    if (!w.inContact || w.loadN <= 0) {
      w.fMaxLongN = 0;
      if (w.torqueMode) {
        // PH.3 free wheel: driven by its torque, slowed by its brake, no tyre force.
        let om = w.omega + (w.driveTorqueNm * dt) / w.inertiaEff;
        const bd = (w.brakeTorqueNm * dt) / w.inertiaEff;
        om = Math.abs(om) <= bd ? 0 : om - Math.sign(om) * bd;
        if (w.omegaLimit != null) {
          if (w.omegaLimitDir > 0 && om > w.omegaLimit) om = Math.max(w.omegaLimit, Math.min(om, w.omega));
          else if (w.omegaLimitDir < 0 && om < w.omegaLimit) om = Math.min(w.omegaLimit, Math.max(om, w.omega));
        }
        w.omega = om;
        w.spinRate = om;
        w.slipRatio = 0;
        w.rotation += om * dt;
        return;
      }
      // Free wheel: keeps spinning, slows when braked.
      if (w.brakeN > 0) w.spinRate = 0;
      w.rotation += w.spinRate * dt;
      return;
    }
    const n = w.normal;
    // Wheel heading: chassis forward rotated by steer about chassis up, projected on the contact plane.
    const cs = Math.cos(w.steer);
    const sn = Math.sin(w.steer);
    let hx = fwd.x * cs + right.x * sn;
    let hy = fwd.y * cs + right.y * sn;
    let hz = fwd.z * cs + right.z * sn;
    const hn = hx * n.x + hy * n.y + hz * n.z;
    hx -= n.x * hn; hy -= n.y * hn; hz -= n.z * hn;
    const hl = Math.hypot(hx, hy, hz) || 1;
    const F = w.dirF;
    const S = w.dirS;
    F.x = hx / hl; F.y = hy / hl; F.z = hz / hl;
    // Side axis (to the wheel's right) = forward × normal.
    S.x = F.y * n.z - F.z * n.y;
    S.y = F.z * n.x - F.x * n.z;
    S.z = F.x * n.y - F.y * n.x;
    const rr = w.rel;
    rr.x = w.contactPoint.x - comW.x; rr.y = w.contactPoint.y - comW.y; rr.z = w.contactPoint.z - comW.z;
    groundVelocity(w, groundV);
    pointVelocity(rr.x, rr.y, rr.z, tmp);
    const vx = tmp.x - groundV.x;
    const vy = tmp.y - groundV.y;
    const vz = tmp.z - groundV.z;
    const vLong = vx * F.x + vy * F.y + vz * F.z;
    const vLat = vx * S.x + vy * S.y + vz * S.z;
    const sens = loadSens > 0 ? Math.max(0.6, Math.min(1.15, 1 - loadSens * (w.loadN / w.nominalLoadN - 1))) : 1;
    const fMax = w.gripMu * sens * w.loadN;
    const slow = Math.abs(vLong) + Math.abs(vLat) <= opts.lowSpeedMs;

    // Longitudinal: drive pushes; brakes oppose motion but never reverse it.
    let Jlong = 0;
    let omNew = 0;
    if (w.torqueMode) {
      // PH.3: the wheel spins on its own inertia. Drive torque and brake act
      // on the wheel; the tyre force comes from the slip ratio, never larger
      // than the impulse that would just match the wheel's surface speed to
      // the ground this step (implicit, stable at 60 Hz and at a standstill).
      const R = w.radius;
      const I = w.inertiaEff;
      let om = w.omega + (w.driveTorqueNm * dt) / I;
      const bd = (w.brakeTorqueNm * dt) / I;
      const held = Math.abs(om) <= bd; // the brake can hold the wheel still
      om = held ? 0 : om - Math.sign(om) * bd;
      const mLong = effectiveMass(rr.x, rr.y, rr.z, F.x, F.y, F.z) * share;
      const lockedByBrake = held && w.brakeTorqueNm >= fMax * longScale * R;
      const fCap = fMax * longScale;
      const kRef = Math.max(Math.abs(vLong), opts.slipRefMs);
      if (lockedByBrake) {
        // The brake holds the wheel: the tyre slides (or sticks at a standstill).
        const Jstar = (om * R - vLong) * mLong;
        const Fc = fCap * Math.abs(longitudinalForceCoefficient((om * R - vLong) / kRef, longB, longC, opts.slideRatio));
        Jlong = Math.max(-Fc * dt, Math.min(Fc * dt, Jstar));
      } else {
        // Implicit wheel spin: find the end-of-step wheel speed ω where
        //   ω = ω_free − J(ω)·R / I,  J(ω) = μ·Fz·f(κ(ω))·dt
        // between zero slip and the torque-only speed (bisection, monotone
        // bracket), so a torque the tyre can carry settles below the peak
        // instead of overshooting it within one 60 Hz step.
        const omFree = om;
        const omZero = vLong / R;
        let lo = Math.min(omFree, omZero);
        let hi = Math.max(omFree, omZero);
        const sgn = omFree >= omZero ? 1 : -1;
        for (let it = 0; it < 14; it++) {
          const mid = 0.5 * (lo + hi);
          const J = fCap * longitudinalForceCoefficient((mid * R - vLong) / kRef, longB, longC, opts.slideRatio) * dt;
          const g = mid - omFree + (J * R) / I; // increasing toward the root from omZero's side
          if (g * sgn > 0) { if (sgn > 0) hi = mid; else lo = mid; }
          else if (sgn > 0) lo = mid;
          else hi = mid;
        }
        const omEq = 0.5 * (lo + hi);
        Jlong = fCap * longitudinalForceCoefficient((omEq * R - vLong) / kRef, longB, longC, opts.slideRatio) * dt;
        // Never past the impulse that matches wheel and ground this step
        // (wheel and chassis both respond).
        const Jstar = (omFree * R - vLong) / ((R * R) / I + 1 / mLong);
        if (Math.abs(Jlong) > Math.abs(Jstar)) Jlong = Jstar;
        om = omFree - (Jlong * R) / I;
      }
      if (w.omegaLimit != null) {
        // Slipping clutch: the wheel cannot overtake the engine (drive) or be
        // dragged past it (engine braking); the clutch would lock there.
        // (A wheel already past the limit keeps its speed rather than snapping back.)
        const om0 = om;
        if (w.omegaLimitDir > 0 && om > w.omegaLimit) om = Math.max(w.omegaLimit, Math.min(om, w.omega));
        else if (w.omegaLimitDir < 0 && om < w.omegaLimit) om = Math.min(w.omegaLimit, Math.max(om, w.omega));
        if (om !== om0 && !lockedByBrake) {
          // PH.4: the wheel stopped at the limit, so the tyre only carries
          // the force of the slip it actually reached (the drive torque that
          // would have spun it further was cut), never more than before.
          const Jc = fCap * longitudinalForceCoefficient((om * R - vLong) / kRef, longB, longC, opts.slideRatio) * dt;
          if (Math.sign(Jc) === Math.sign(Jlong) && Math.abs(Jc) < Math.abs(Jlong)) Jlong = Jc;
        }
      }
      omNew = om;
    } else if (w.driveN !== 0) {
      Jlong = w.driveN * dt;
    } else if (w.brakeN > 0) {
      const mLong = effectiveMass(rr.x, rr.y, rr.z, F.x, F.y, F.z);
      const stop = Math.abs(vLong) * mLong * share;
      Jlong = -Math.sign(vLong) * Math.min(w.brakeN * dt, stop);
    }
    const longN = Jlong / dt;
    // Lateral capacity left by the longitudinal force (friction ellipse; the
    // longitudinal axis may be longer: tyre.muLongScale).
    const fMaxLong = fMax * longScale;
    w.fMaxLongN = fMaxLong; // PH.3: longitudinal capacity (traction control reads it next step)
    const u = fMaxLong > 1e-9 ? longN / fMaxLong : 1;
    const latCap = fMax * Math.sqrt(Math.max(0, 1 - u * u));
    const alpha = slow ? 0 : Math.atan2(vLat, Math.abs(vLong));
    w.slipAngle = alpha;
    // Never more than this wheel's share of what stops the sideways slide this step.
    const mLat = effectiveMass(rr.x, rr.y, rr.z, S.x, S.y, S.z);
    const stopJ = -vLat * mLat * share;
    let Jlat;
    if (slow) Jlat = Math.max(-latCap * dt, Math.min(latCap * dt, stopJ));
    else {
      Jlat = -latCap * lateralForceCoefficient(alpha, w.front ? B : rearB, C) * dt;
      if (Math.abs(Jlat) > Math.abs(stopJ)) Jlat = stopJ;
    }
    const latN = Jlat / dt;
    w.forwardImpulse = Jlong;
    w.sideImpulse = Jlat;
    w.longitudinalN = longN;
    w.lateralN = latN;
    w.frictionUse = fMax > 1e-6 ? Math.hypot(longN / longScale, latN) / fMax : 0;
    if (w.torqueMode) {
      w.omega = omNew;
      w.spinRate = omNew;
      w.slipRatio = slipRatio(omNew, w.radius, vLong, opts.slipRefMs);
      w.rotation += omNew * dt;
      return;
    }
    w.spinRate = vLong / w.radius;
    if (!w.front && w.driveN === 0 && w.brakeN >= fMaxLong * 0.98 && Math.abs(Jlong) >= w.brakeN * dt * 0.999) {
      w.spinRate = 0; // locked by the handbrake
    }
    w.rotation += w.spinRate * dt;
  }

  function applyTyre(w) {
    const rr = w.rel;
    if (w.forwardImpulse !== 0) applyImpulse(w.forwardImpulse, w.dirF.x, w.dirF.y, w.dirF.z, rr.x, rr.y, rr.z);
    if (w.sideImpulse !== 0) applyImpulse(w.sideImpulse, w.dirS.x, w.dirS.y, w.dirS.z, rr.x, rr.y, rr.z);
  }

  function groundVelocity(w, out) {
    out.x = 0; out.y = 0; out.z = 0;
    const col = w.groundCollider;
    if (!col) return out;
    const parent = col.parent();
    if (!parent || parent.isFixed()) return out;
    const v = parent.velocityAtPoint(w.contactPoint);
    out.x = v.x; out.y = v.y; out.z = v.z;
    return out;
  }

  /** Static check: where is each wheel's ground right now (no forces). */
  function probe() {
    body.translation(t);
    body.rotation(q);
    rotate(q, 0, 1, 0, up);
    for (let i = 0; i < 4; i++) detect(wheels[i]);
    return wheels.map((w) => ({ id: w.id, inContact: w.inContact, mode: w.contactMode, length: w.length }));
  }

  function reset() {
    for (const w of wheels) {
      w.inContact = false;
      w.contactMode = 'none';
      w.length = w.c.maxLength;
      w.lengthRate = 0;
      w.springN = w.bumpN = w.damperN = w.antiRollN = w.loadN = 0;
      w.lateralN = w.longitudinalN = w.frictionUse = w.slipAngle = 0;
      w.spinRate = 0;
      w.driveN = 0;
      w.brakeN = 0;
      w.omega = 0;
      w.driveTorqueNm = 0;
      w.brakeTorqueNm = 0;
      w.slipRatio = 0;
    }
  }

  // ---- controller-like interface used by vehicle.js ------------------------
  return {
    model: WHEEL_MODELS.PH2,
    wheels,
    stats,
    solve,
    probe,
    reset,
    setSteer(i, angle) { wheels[i].steer = angle; },
    setDrive(i, n) { wheels[i].driveN = n; },
    setBrake(i, n) { wheels[i].brakeN = n; },
    setGrip(i, mu) { wheels[i].gripMu = mu; },
    inContact(i) { return wheels[i].inContact; },
    groundHandle(i) { return wheels[i].groundHandle; },
    load(i) { return wheels[i].loadN; },
    length(i) { return wheels[i].length; },
    steer(i) { return wheels[i].steer; },
    rotation(i) { return wheels[i].rotation; },
    hardPoint(i, out) { const h = wheels[i].hardPoint; out.x = h.x; out.y = h.y; out.z = h.z; return out; },
    contactPoint(i, out) { const p = wheels[i].contactPoint; out.x = p.x; out.y = p.y; out.z = p.z; return out; },
    frictionUse(i) { return wheels[i].frictionUse; },
    slipAngle(i) { return wheels[i].slipAngle; },
    omega(i) { return wheels[i].omega; },
    slipRatioOf(i) { return wheels[i].slipRatio; },
    dispose() {
      for (const w of wheels) w.shape = null;
    },
  };
}
