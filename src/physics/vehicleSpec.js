/**
 * NVDE vehicle specifications, in SI units at REAL scale (the legacy game
 * draws cars 1.28x real; NVDE simulates real metres and the lab scales the
 * visual model down to match).
 *
 * Chassis local frame (same as the game's car models):
 *   +x right, +y up, -z forward. Origin on the ground plane under the
 *   body's bounding-box centre at design ride height.
 *
 * Sources: Lamborghini published figures for the Aventador LP700-4 where a
 * figure is marked "published"; everything else is an engineering estimate
 * and is marked "estimate". Estimates are tuning inputs, not claims.
 */
import { GRAVITY_MS2 } from './units.js';

export const AVENTADOR_SPEC = Object.freeze({
  id: 'nitro-xgt',
  name: 'Lamborghini Aventador LP700-4 (NVDE prototype)',
  dimensions: Object.freeze({
    length: 4.78, // published
    width: 2.03, // published, without mirrors
    height: 1.136, // published
    wheelbase: 2.7, // published
    trackFront: 1.72, // published
    trackRear: 1.68, // published
    frontAxleZ: -1.33, // estimate: from ~1.06 m front overhang
  }),
  massKg: 1575, // published dry weight
  frontWeightShare: 0.43, // published-ish 43/57 split; estimate
  comHeight: 0.46, // estimate
  // Principal moments of inertia about the centre of mass (kg·m²), estimate:
  // box formula on the body envelope with a 0.8 concentration factor.
  inertia: Object.freeze({ pitch: 2530, yaw: 2830, roll: 560 }),
  // Collision envelope: a compound of cuboids, chassis frame. The nose and
  // tail blocks sit higher than the floor block so the approach (~12°) and
  // departure (~16°) angles resemble the real car instead of a box's 0°.
  // (A single convex hull was tried and rejected: hull-vs-hull contacts made
  // mirror-image ramp runs diverge by up to 30°; cuboids stay symmetric.)
  colliders: Object.freeze([
    { name: 'floor', half: [1.0, 0.245, 1.975], center: [0, 0.375, 0.025] },
    { name: 'nose', half: [0.95, 0.165, 0.205], center: [0, 0.385, -2.155] },
    { name: 'tail', half: [0.95, 0.16, 0.18], center: [0, 0.46, 2.18] },
    { name: 'cabin', half: [0.68, 0.25, 0.92], center: [0, 0.87, 0.12] },
  ]),
  wheels: Object.freeze({
    radiusFront: 0.33, // 255/35 R19: 0.661 m diameter
    radiusRear: 0.355, // 335/30 R20: 0.709 m diameter
    widthFront: 0.255,
    widthRear: 0.335,
  }),
  suspension: Object.freeze({
    restLength: 0.3, // hard point to wheel centre at zero load, m
    maxTravel: 0.15, // ± around rest, m (≈ 9 cm of bump travel beyond static sag)
    rideFrequencyHz: 2.0, // estimate, typical road supercar
    dampingRatioCompression: 0.32,
    dampingRatioRebound: 0.5,
    maxForceN: 30000, // per corner; beyond this the chassis collider takes the load
  }),
  tyre: Object.freeze({
    mu: 1.15, // dry asphalt, sport tyre, estimate
    sideStiffness: 1.0, // Rapier side_friction_stiffness
  }),
  drivetrain: Object.freeze({
    layout: 'AWD',
    frontTorqueShare: 0.3, // Haldex varies 0..60 %; fixed estimate
    peakPowerW: 515000, // published 700 PS
    drivelineEfficiency: 0.85, // estimate
    maxDriveForceN: 18000, // first-gear wheel force cap, estimate
    maxReverseForceN: 4000,
    maxReverseSpeedMs: 8.0,
    maxBrakeForceN: 22000, // total, estimate (~1.4 g)
    brakeFrontShare: 0.6,
  }),
  steering: Object.freeze({
    maxAngleRad: 0.58, // road-wheel lock, estimate
    speedReferenceMs: 28, // lock halves at ~100 km/h
    rateRadPerSec: 2.6,
  }),
  aero: Object.freeze({
    cdA: 0.68, // Cd 0.33 × 2.06 m², estimate
    clA: 0.25, // downforce coefficient × area, estimate
    rollingResistance: 0.013,
  }),
});

/** Corner layout in chassis space: FL, FR, RL, RR. */
export function wheelLayout(spec = AVENTADOR_SPEC, overrides = null) {
  const d = spec.dimensions;
  const rearAxleZ = d.frontAxleZ + d.wheelbase;
  const base = [
    { id: 'FL', front: true, left: true, x: -d.trackFront / 2, z: d.frontAxleZ, radius: spec.wheels.radiusFront, width: spec.wheels.widthFront },
    { id: 'FR', front: true, left: false, x: d.trackFront / 2, z: d.frontAxleZ, radius: spec.wheels.radiusFront, width: spec.wheels.widthFront },
    { id: 'RL', front: false, left: true, x: -d.trackRear / 2, z: rearAxleZ, radius: spec.wheels.radiusRear, width: spec.wheels.widthRear },
    { id: 'RR', front: false, left: false, x: d.trackRear / 2, z: rearAxleZ, radius: spec.wheels.radiusRear, width: spec.wheels.widthRear },
  ];
  if (overrides) {
    overrides.forEach((o, i) => {
      if (!o) return;
      if (Number.isFinite(o.x)) base[i].x = o.x;
      if (Number.isFinite(o.z)) base[i].z = o.z;
    });
  }
  return base;
}

/** Centre of mass in chassis space from the axle positions and weight split. */
export function centreOfMass(spec = AVENTADOR_SPEC) {
  const d = spec.dimensions;
  const z = d.frontAxleZ + (1 - spec.frontWeightShare) * d.wheelbase;
  return { x: 0, y: spec.comHeight, z };
}

/**
 * Physical suspension parameters per corner, in N/m and N·s/m, plus the
 * static sag and the hard-point height that puts the body at design ride
 * height when the car is at rest.
 */
export function cornerSuspension(spec = AVENTADOR_SPEC, gravity = GRAVITY_MS2, overrides = null) {
  const s = spec.suspension;
  const omega = 2 * Math.PI * s.rideFrequencyHz;
  const ph2 = Number.isFinite(s.minLength) && Number.isFinite(s.maxLength);
  const corners = wheelLayout(spec, overrides).map((w) => {
    const share = w.front ? spec.frontWeightShare : 1 - spec.frontWeightShare;
    const cornerMass = (spec.massKg * share) / 2;
    const springNm = omega * omega * cornerMass;
    const critical = 2 * Math.sqrt(springNm * cornerMass);
    let sag = (cornerMass * gravity) / springNm;
    const corner = {
      id: w.id,
      cornerMass,
      springNm,
      dampCompression: s.dampingRatioCompression * critical,
      dampRebound: s.dampingRatioRebound * critical,
      staticSag: sag,
      hardPointY: w.radius + s.restLength - sag,
    };
    if (ph2) {
      // PH.2 corner: progressive spring, bump stop, droop limit, digressive damper.
      const progressiveRef = s.restLength - s.minLength;
      const progressiveRate = s.progressiveRate || 0;
      // Static sag of the progressive spring: solve k·x·(1 + p·(x/ref)²) = m·g (Newton).
      const load = cornerMass * gravity;
      let x = sag;
      for (let i = 0; i < 20; i++) {
        const r = x / progressiveRef;
        const f = springNm * x * (1 + progressiveRate * r * r) - load;
        const df = springNm * (1 + 3 * progressiveRate * r * r);
        x -= f / df;
      }
      sag = x;
      const gap = s.bumpStopGap;
      const bumpK1 = springNm * (s.bumpStopInitialRate ?? 1.0);
      const bumpK2 = Math.max(0, (s.bumpStopPeakN - bumpK1 * gap) / (gap * gap));
      Object.assign(corner, {
        staticSag: sag,
        hardPointY: w.radius + s.restLength - sag,
        restLength: s.restLength,
        minLength: s.minLength,
        maxLength: s.maxLength,
        staticLength: s.restLength - sag,
        progressiveRate,
        progressiveRef,
        bumpStopGap: gap,
        bumpK1,
        bumpK2,
        damperKneeMs: s.damperKneeMs,
        damperHighSpeedFactor: s.damperHighSpeedFactor,
      });
    }
    return corner;
  });
  corners.com = centreOfMass(spec);
  return corners;
}

/**
 * Rapier's ray-cast vehicle multiplies suspension stiffness and damping by
 * the chassis mass internally (they are per-kilogram quantities). Convert
 * physical per-corner values to the controller's units.
 */
export function toControllerUnits(corner, chassisMass) {
  return {
    stiffness: corner.springNm / chassisMass,
    compression: corner.dampCompression / chassisMass,
    relaxation: corner.dampRebound / chassisMass,
  };
}

/**
 * PH.1H: the same car with the digital-input steering assist set (see
 * steering.js). g = null or 0 gives the PH.1 steering unchanged.
 */
export function withSteeringAssist(spec = AVENTADOR_SPEC, lateralLimitG = null) {
  const g = Number(lateralLimitG);
  return Object.freeze({ ...spec, steering: Object.freeze({ ...spec.steering, lateralLimitG: Number.isFinite(g) && g > 0 ? g : null }) });
}

/** Default assist for keyboard / touch steering in NVDE (founder can override with &steerAssist=). */
export const DEFAULT_STEER_ASSIST_G = 1.0;
