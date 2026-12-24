/**
 * NVDE PH.2 handling profiles (development, founder A/B/C testing).
 *
 *   authentic  calibrated toward the Aventador LP700-4's published figures
 *              (0-100 km/h ~2.9 s, 0-200 ~8.6-8.8 s, 350 km/h); direct steering
 *   sport      stronger power, grip and brakes, quicker response, assisted
 *              steering; still a believable road car
 *   nitrox     premium arcade tune toward Legacy's responsiveness: much more
 *              power, arcade tyre grip and downforce, Legacy's top speeds
 *              (355 / 420 km/h with nitro), assisted steering
 *
 * Every profile is the same rigid-body car on the same PH.2 wheel solver
 * (shape-cast contact, progressive suspension with bump stops and anti-roll
 * bars, slip-angle tyres). Profiles only change physical parameters: power,
 * force caps, tyre friction, aero coefficients, suspension rates, centre of
 * mass height and the steering input mapping. No profile scales displayed
 * speed or distance, moves the car, or adds forces that are not a tyre, a
 * spring, a damper, a bar, aero or gravity.
 *
 * Numbers marked "estimate" are tuning values, not manufacturer data. The
 * founder chose `nitrox` as the default on 22 Dec 2026
 * (DEFAULT_HANDLING_PROFILE); authentic and sport stay selectable.
 */
import { AVENTADOR_SPEC } from './vehicleSpec.js';
import { WHEEL_MODELS } from './wheelSolver.js';
import { powertrainForProfile, AVENTADOR_WHEEL_INERTIA } from './powertrainSpec.js';
import { POWERTRAIN_MODELS } from './powertrain.js';
import { enginePeaks } from './engine.js';
import { PH4_CARS } from './vehicleCatalog.js';

import { HANDLING_IDS, STEERING_MODES, DEFAULT_HANDLING } from '../game/physicsMode.js';

export { HANDLING_IDS, STEERING_MODES };
export const DEFAULT_HANDLING_PROFILE = DEFAULT_HANDLING; // founder's choice

/** PH.2 suspension shared by all profiles (estimates unless noted). */
const PH2_SUSPENSION = Object.freeze({
  restLength: 0.3, // hard point to wheel centre at zero spring load
  maxTravel: 0.15, // PH.1 Rapier controller only
  minLength: 0.15, // full bump: ~88 mm of bump travel from static ride
  maxLength: 0.31, // droop limit: ~72 mm below static ride
  rideFrequencyHz: 2.0,
  progressiveRate: 0.15, // +45 % wheel rate at full bump
  bumpStopGap: 0.035, // rubber stop engages 35 mm before full bump
  bumpStopInitialRate: 1.0, // × spring rate at first touch
  bumpStopPeakN: 16000, // at full bump; keeps rising past it
  dampingRatioCompression: 0.32,
  dampingRatioRebound: 0.55,
  damperKneeMs: 0.25, // digressive above this shaft speed
  damperHighSpeedFactor: 0.45,
  antiRollFrontNm: 32000, // N/m at the wheel, front-biased roll stiffness (stable)
  antiRollRearNm: 22000,
  maxForceN: 45000,
});

const STEERING_BASE = Object.freeze({
  maxAngleRad: 0.58,
  speedReferenceMs: 28,
  rateRadPerSec: 2.6,
  riseSecLow: 0.06, // digital key: 0 → full request at parking speed
  riseSecHigh: 0.2, // … and at speedForHighMs and above
  returnSec: 0.1, // release: full → centre
  speedForHighMs: 60,
  analogExponent: 1.5, // gamepad stick: progressive centre
  slipReleaseRad: 0.12, // rear slip angle above which the assist cap is lifted (drifts)
});

const STEERING = Object.freeze({
  direct: Object.freeze({ ...STEERING_BASE, mode: 'direct', riseSecLow: 0.03, riseSecHigh: 0.1, returnSec: 0.06, lateralLimitG: null }),
  assisted: Object.freeze({ ...STEERING_BASE, mode: 'assisted', lateralLimitG: 1.0 }),
});

function freezeDeep(o) {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) freezeDeep(v);
  return Object.freeze(o);
}

const BASE = AVENTADOR_SPEC;

// PH.3: rotating inertia per wheel for the wheel-spin model.
const WHEELS_PH3 = { ...BASE.wheels, inertiaFront: AVENTADOR_WHEEL_INERTIA.front, inertiaRear: AVENTADOR_WHEEL_INERTIA.rear };

/** PH.3 engine, gearbox, traction control and ABS for a profile. */
function ph3(id) {
  const p = powertrainForProfile(id);
  return { engine: p.engine, transmission: p.transmission, tc: p.tractionControl, abs: p.abs };
}
const PT = { authentic: ph3('authentic'), sport: ph3('sport'), nitrox: ph3('nitrox') };

export const HANDLING_PROFILES = freezeDeep({
  authentic: {
    id: 'authentic',
    label: 'Authentic',
    summary: 'Aventador LP700-4 published performance, direct steering',
    steeringDefault: 'direct',
    spec: {
      ...BASE,
      wheelModel: WHEEL_MODELS.PH2,
      powertrainModel: POWERTRAIN_MODELS.PH3,
      profile: 'authentic',
      wheels: WHEELS_PH3,
      engine: PT.authentic.engine,
      transmission: PT.authentic.transmission,
      suspension: { ...PH2_SUSPENSION },
      tyre: { mu: 1.15, B: 9.1, C: 1.9, rearStiffnessScale: 1.3, loadSensitivity: 0.12, sideStiffness: 1.0 },
      drivetrain: {
        ...BASE.drivetrain,
        drivelineEfficiency: 0.8, // estimate; calibrated to 0-200 km/h ~8.7 s without gears (PH.3)
        maxDriveForceN: 16500, // estimate; 0-100 km/h ~2.9 s
        handbrakeDecouplesRear: true,
        tractionControl: PT.authentic.tc,
        frontShareMin: 0.1, // PH.3 active centre coupling range (estimate; Haldex sends 0-60 % forward)
        frontShareMax: 0.5,
        abs: PT.authentic.abs,
        topSpeedKmh: 350, // published top speed (power fades near it like the rev limit in top gear)
        boostTopSpeedKmh: 420, // Legacy boost cap
      },
      steering: { ...STEERING.direct },
    },
  },
  sport: {
    id: 'sport',
    label: 'Sport',
    summary: 'more power, grip and brakes; assisted steering',
    steeringDefault: 'assisted',
    spec: {
      ...BASE,
      wheelModel: WHEEL_MODELS.PH2,
      powertrainModel: POWERTRAIN_MODELS.PH3,
      profile: 'sport',
      wheels: WHEELS_PH3,
      engine: PT.sport.engine,
      transmission: PT.sport.transmission,
      comHeight: 0.44,
      suspension: { ...PH2_SUSPENSION, rideFrequencyHz: 2.3, antiRollFrontNm: 40000, antiRollRearNm: 28000, dampingRatioCompression: 0.36 },
      tyre: { mu: 1.3, B: 9.6, C: 1.9, rearStiffnessScale: 1.3, loadSensitivity: 0.12, sideStiffness: 1.0 },
      aero: { ...BASE.aero, clA: 0.45 },
      drivetrain: {
        ...BASE.drivetrain,
        peakPowerW: 700000, // tuning value (≈ 950 PS)
        drivelineEfficiency: 0.85,
        maxDriveForceN: 21000,
        handbrakeDecouplesRear: true,
        tractionControl: PT.sport.tc,
        frontShareMin: 0.1, // PH.3 active centre coupling range (estimate; Haldex sends 0-60 % forward)
        frontShareMax: 0.5,
        abs: PT.sport.abs,
        maxBrakeForceN: 26000,
        topSpeedKmh: 355, // Legacy top speed
        boostTopSpeedKmh: 420,
      },
      steering: { ...STEERING.assisted, lateralLimitG: 1.15 },
    },
  },
  nitrox: {
    id: 'nitrox',
    label: 'NitroX',
    summary: 'arcade power and grip toward Legacy; assisted steering',
    steeringDefault: 'assisted',
    spec: {
      ...BASE,
      wheelModel: WHEEL_MODELS.PH2,
      powertrainModel: POWERTRAIN_MODELS.PH3,
      profile: 'nitrox',
      wheels: WHEELS_PH3,
      engine: PT.nitrox.engine,
      transmission: PT.nitrox.transmission,
      comHeight: 0.42,
      suspension: { ...PH2_SUSPENSION, rideFrequencyHz: 2.5, antiRollFrontNm: 46000, antiRollRearNm: 32000, dampingRatioCompression: 0.4, dampingRatioRebound: 0.6 },
      tyre: { mu: 1.6, muLongScale: 1.25, B: 10.5, C: 1.9, rearStiffnessScale: 1.3, loadSensitivity: 0.12, sideStiffness: 1.0 }, // arcade grip: 1.6 across, 2.0 along (no road tyre reaches either)
      aero: { ...BASE.aero, clA: 0.9 },
      drivetrain: {
        ...BASE.drivetrain,
        peakPowerW: 1600000, // arcade tuning value
        drivelineEfficiency: 0.85,
        frontTorqueShare: 0.4,
        maxDriveForceN: 34000, // traction decides (≈ μ_long × weight)
        handbrakeDecouplesRear: true,
        tractionControl: PT.nitrox.tc,
        frontShareMin: 0.1, // PH.3 active centre coupling range (estimate; Haldex sends 0-60 % forward)
        frontShareMax: 0.5,
        abs: PT.nitrox.abs,
        maxBrakeForceN: 32000,
        topSpeedKmh: 355, // Legacy top speed
        boostTopSpeedKmh: 420, // Legacy boost top speed
      },
      steering: { ...STEERING.assisted, lateralLimitG: 1.45, riseSecLow: 0.05, riseSecHigh: 0.16 },
    },
  },
});

// ---- PH.4: the other four cars -------------------------------------------

/** Clutch capacity margin: holds the tuned peak torque × the largest nitro scale (≈1.76) with ~30 % to spare. */
const CLUTCH_MARGIN = 1.3 * 1.8;

/** Build the three handling profiles of a vehicleCatalog.js entry. */
function buildCarProfiles(car) {
  const base = car.spec;
  const pt = car.powertrain;
  const out = {};
  for (const id of HANDLING_IDS) {
    const p = car.profiles[id];
    const pp = p.powertrain || {};
    const engine = Object.freeze({
      ...pt.engine,
      torqueScale: pp.torqueScale ?? 1,
      throttleTauSec: pp.throttleTauSec ?? pt.engine.throttleTauSec,
      inertiaKgM2: pp.inertiaKgM2 ?? pt.engine.inertiaKgM2,
    });
    const peaks = enginePeaks(engine);
    const tBase = pp.transmission ? { ...pt.transmission, ...pp.transmission } : pt.transmission;
    const clutchNm = Math.max(tBase.clutch.maxTorqueNm * (pp.clutchScale ?? 1), Math.round(peaks.peakTorqueNm * CLUTCH_MARGIN));
    const transmission = Object.freeze({
      ...tBase,
      shift: Object.freeze({ ...tBase.shift, ...(pp.shift || {}) }),
      clutch: Object.freeze({ ...tBase.clutch, ...(pp.launch || {}), maxTorqueNm: clutchNm }),
    });
    const steeringBase = { ...(base.steering || {}), ...(p.steering || {}) };
    delete steeringBase.lateralLimitG;
    const mode = p.steeringDefault;
    out[id] = {
      id,
      label: LABELS[id],
      summary: p.summary,
      steeringDefault: mode,
      steeringBase,
      carId: car.id,
      character: car.character,
      spec: {
        ...base,
        wheelModel: WHEEL_MODELS.PH2,
        powertrainModel: POWERTRAIN_MODELS.PH3,
        profile: id,
        wheels: { ...base.wheels, inertiaFront: pt.wheelInertia.front, inertiaRear: pt.wheelInertia.rear },
        engine,
        transmission,
        comHeight: p.comHeight ?? base.comHeight,
        suspension: { ...PH2_SUSPENSION, ...(p.suspension || {}) },
        tyre: { ...p.tyre },
        aero: { ...base.aero, ...(p.aero || {}) },
        drivetrain: {
          ...base.drivetrain,
          ...(p.drivetrain || {}),
          peakPowerW: Math.round(peaks.peakPowerW), // the profile's engine (tuning for Sport / NitroX)
          tractionControl: { ...pt.tractionControl, ...(pp.tractionControl || {}) },
          abs: { ...pt.abs, ...(pp.abs || {}) },
        },
        steering: { ...STEERING[mode], ...steeringBase, ...(p.steering?.lateralLimitG != null ? { lateralLimitG: p.steering.lateralLimitG } : {}) },
      },
    };
  }
  return freezeDeep(out);
}
const LABELS = Object.freeze({ authentic: 'Authentic', sport: 'Sport', nitrox: 'NitroX' });

/** Every NVDE car's three profiles, by game car id (PH.4: all five cars). */
export const HANDLING_PROFILES_BY_CAR = Object.freeze({
  'nitro-xgt': HANDLING_PROFILES,
  ...Object.fromEntries(Object.entries(PH4_CARS).map(([id, car]) => [id, buildCarProfiles(car)])),
});

/** Game car ids with an NVDE physics configuration. */
export const NVDE_SUPPORTED_CAR_IDS = Object.freeze(Object.keys(HANDLING_PROFILES_BY_CAR));
export const NVDE_DEFAULT_CAR_ID = 'nitro-xgt';

export function isNvdeCarSupported(carId) {
  return Object.prototype.hasOwnProperty.call(HANDLING_PROFILES_BY_CAR, carId);
}

/** The PH.1H car (Rapier ray-cast wheels, PH.1 steering) kept as the A/B reference. */
export const PH1H_REFERENCE_SPEC = Object.freeze({ ...BASE, wheelModel: WHEEL_MODELS.RAPIER_PH1, profile: 'ph1h-reference' });

/**
 * Vehicle spec for a profile and steering mode, with an optional PH.1H
 * &steerAssist=<g> override (assisted lateral limit).
 */
export function specForHandling(id = DEFAULT_HANDLING_PROFILE, steering = null, { steerAssistG = null, drivetrain = null, car = null } = {}) {
  // PH.4: `car` picks the vehicle (game car id); unknown or missing → the Aventador.
  const set = (car && HANDLING_PROFILES_BY_CAR[car]) || HANDLING_PROFILES;
  const profile = set[HANDLING_IDS.includes(id) ? id : DEFAULT_HANDLING_PROFILE];
  const mode = STEERING_MODES.includes(steering) ? steering : profile.steeringDefault;
  let steer = mode === profile.spec.steering.mode ? profile.spec.steering : { ...STEERING[mode], ...(profile.steeringBase || {}) };
  if (Number.isFinite(steerAssistG) && steerAssistG > 0) steer = { ...steer, mode: 'assisted', lateralLimitG: steerAssistG };
  // PH.3: `drivetrain: 'ph2'` keeps the PH.2 force drivetrain for A/B runs.
  const ptModel = drivetrain === 'ph2' ? POWERTRAIN_MODELS.PH2 : POWERTRAIN_MODELS.PH3;
  if (steer === profile.spec.steering && ptModel === profile.spec.powertrainModel) return profile.spec;
  return Object.freeze({ ...profile.spec, powertrainModel: ptModel, steering: Object.freeze({ ...steer }) });
}

/** Compact, display-ready description of a profile (overlay, JSON report). */
export function describeHandling(spec) {
  const d = spec.drivetrain;
  return {
    car: spec.id ?? null,
    carName: spec.name ?? null,
    layout: d.layout ?? null,
    massKg: spec.massKg ?? null,
    profile: spec.profile ?? 'ph1h-reference',
    wheelModel: spec.wheelModel ?? WHEEL_MODELS.RAPIER_PH1,
    steering: spec.steering?.mode ?? 'ph1',
    steeringLateralLimitG: spec.steering?.lateralLimitG ?? null,
    peakPowerKw: Math.round(d.peakPowerW / 1000),
    drivelineEfficiency: d.drivelineEfficiency,
    maxDriveForceN: d.maxDriveForceN,
    maxBrakeForceN: d.maxBrakeForceN,
    topSpeedKmh: d.topSpeedKmh ?? null,
    boostTopSpeedKmh: d.boostTopSpeedKmh ?? null,
    tyreMu: spec.tyre.mu,
    clA: spec.aero.clA,
    cdA: spec.aero.cdA,
    comHeightM: spec.comHeight,
    rideFrequencyHz: spec.suspension.rideFrequencyHz,
    powertrain: spec.engine && spec.powertrainModel !== POWERTRAIN_MODELS.PH2 ? POWERTRAIN_MODELS.PH3 : POWERTRAIN_MODELS.PH2,
    engineTorqueScale: spec.engine?.torqueScale ?? null,
    gearCount: spec.transmission?.ratios.length ?? null,
    limiterRpm: spec.engine?.limiterRpm ?? null,
    transmission: spec.transmission?.name ?? null,
    lsd: d.lsd ? { ...d.lsd } : null,
    tractionControl: d.tractionControl ? d.tractionControl.enabled !== false : null,
    abs: d.abs ? d.abs.enabled !== false : null,
    antiRollFrontNm: spec.suspension.antiRollFrontNm ?? null,
    antiRollRearNm: spec.suspension.antiRollRearNm ?? null,
  };
}
