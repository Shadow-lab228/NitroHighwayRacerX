/**
 * NVDE PH.4 vehicle catalogue: the four cars that joined the Aventador
 * (vehicleSpec.js / powertrainSpec.js) on the NVDE physics. Plain data,
 * SI units, real scale. handlingProfiles.js turns each entry into the three
 * handling profiles (authentic / sport / nitrox).
 *
 * Provenance labels, as in PH.3:
 *   published  the manufacturer's figure (press kit / data sheet)
 *   cited      a widely cited figure this phase read in a secondary source
 *              (encyclopedia, road test, trade press) but not in a primary
 *              manufacturer document
 *   estimate   an engineering estimate chosen to be plausible
 *   tuning     a game value (Sport / NitroX arcade tuning), not a car figure
 *
 * Sources read in PH.4: Porsche 992 911 GT3 PDK technical data (EU, 06/2021);
 * Wikipedia "Ferrari 458" (engine, ratios, final drive, dimensions); Old Cars
 * Weekly "1970 LS6 Chevelle" (LS6 rating, tyre, road-test axle and times);
 * carsales.com.au "McLaren P1 GTR full details" (1,000 hp, 1,490 kg kerb,
 * 660 kg downforce at 150 mph).
 *
 * Each profile's sport/nitrox top speeds are the Legacy game's top and boost
 * speeds for that car (cars.js), so the five cars keep the Legacy balance in
 * the arcade profiles; Authentic uses the real car's top speed.
 */

/** Principal inertia estimate: solid box on the body envelope × 0.8 (PH.1 method). */
export function boxInertia(massKg, d, concentration = 0.8) {
  const L2 = d.length * d.length;
  const W2 = d.width * d.width;
  const H2 = d.height * d.height;
  const k = (massKg / 12) * concentration;
  return Object.freeze({ pitch: Math.round(k * (L2 + H2)), yaw: Math.round(k * (L2 + W2)), roll: Math.round(k * (W2 + H2)) });
}

/**
 * Compound-cuboid collision envelope scaled from the Aventador's (floor,
 * nose, tail, cabin), estimate. The game reads the wheel positions from the
 * car's model; the envelope only has to be about the right size.
 */
const AVENTADOR_ENVELOPE = Object.freeze({ length: 4.78, width: 2.03, height: 1.136 });
const AVENTADOR_COLLIDERS = [
  { name: 'floor', half: [1.0, 0.245, 1.975], center: [0, 0.375, 0.025] },
  { name: 'nose', half: [0.95, 0.165, 0.205], center: [0, 0.385, -2.155] },
  { name: 'tail', half: [0.95, 0.16, 0.18], center: [0, 0.46, 2.18] },
  { name: 'cabin', half: [0.68, 0.25, 0.92], center: [0, 0.87, 0.12] },
];
export function scaledColliders(d, { cabinScale = 1 } = {}) {
  const sx = d.width / AVENTADOR_ENVELOPE.width;
  const sy = d.height / AVENTADOR_ENVELOPE.height;
  const sz = d.length / AVENTADOR_ENVELOPE.length;
  return Object.freeze(AVENTADOR_COLLIDERS.map((c) => {
    const cab = c.name === 'cabin' ? cabinScale : 1;
    return Object.freeze({
      name: c.name,
      half: Object.freeze([+(c.half[0] * sx).toFixed(3), +(c.half[1] * sy * cab).toFixed(3), +(c.half[2] * sz * cab).toFixed(3)]),
      center: Object.freeze([0, +(c.center[1] * sy).toFixed(3), +(c.center[2] * sz).toFixed(3)]),
    });
  }));
}

const PH1_SUSPENSION = Object.freeze({
  restLength: 0.3,
  maxTravel: 0.15,
  rideFrequencyHz: 2.0,
  dampingRatioCompression: 0.32,
  dampingRatioRebound: 0.5,
  maxForceN: 30000,
});

const TC_DEFAULT = Object.freeze({ enabled: true, slipTarget: 0.1, slipWindow: 0.15, maxCut: 0.6, attack: 0.2, release: 0.15, torqueMargin: 0.4, launchFraction: 0.92 });
const ABS_DEFAULT = Object.freeze({ enabled: true, slipTarget: 0.14, release: 0.25, recover: 0.08, minFactor: 0.35 });
/**
 * Rear-drive traction control: aims below the tyre's peak slip (≈0.10) with
 * little torque head-room, because a rear tyre at its peak drive force has
 * almost no side grip left and the car would turn into a spin. Estimate.
 */
const TC_RWD = Object.freeze({ ...TC_DEFAULT, slipTarget: 0.07, slipWindow: 0.08, torqueMargin: 0.12, cornerReserve: 0.3, cornerReserveAngleRad: 0.05 }); // in a corner the torque limit drops to ~82 % of traction, leaving side grip
/** Stability control (ESC) for the rear-drive cars: torque cut from the driven axle's slip angle. Estimate. */
const ESC_DEFAULT = Object.freeze({ enabled: true, slipAngleRad: 0.035, windowRad: 0.05, yawRateThreshold: 0.05, yawRateWindow: 0.12, maxCut: 0.85, attack: 0.35, release: 0.08 });

function curve(points) {
  return Object.freeze(points.map((p) => Object.freeze(p)));
}
function car(def) {
  const d = def.spec.dimensions;
  return Object.freeze({
    ...def,
    spec: Object.freeze({
      ...def.spec,
      inertia: def.spec.inertia || boxInertia(def.spec.massKg, d),
      colliders: def.spec.colliders || scaledColliders(d, def.envelope || {}),
    }),
  });
}

// ---------------------------------------------------------------------------
// Porsche 911 GT3 (992), game id apex-rs
// ---------------------------------------------------------------------------
const GT3 = car({
  id: 'apex-rs',
  character: 'Light, rear-engined and rear-driven: a 9,000 rpm flat-six, the quickest gearbox and the sharpest steering of the five; the tail can step out if you lift mid-corner.',
  spec: {
    id: 'apex-rs',
    name: 'Porsche 911 GT3 (992) (NVDE)',
    dimensions: Object.freeze({
      length: 4.573, // published
      width: 1.852, // published, without mirrors
      height: 1.279, // published
      wheelbase: 2.457, // published
      trackFront: 1.601, // published
      trackRear: 1.553, // published
      frontAxleZ: -1.257, // estimate: ~1.03 m front overhang
    }),
    massKg: 1435, // published DIN kerb weight (PDK)
    frontWeightShare: 0.39, // estimate: rear-engined (about 39/61)
    comHeight: 0.45, // estimate
    wheels: Object.freeze({
      radiusFront: 0.343, // 255/35 ZR20 (published size)
      radiusRear: 0.361, // 315/30 ZR21 (published size)
      widthFront: 0.255,
      widthRear: 0.315,
    }),
    suspension: PH1_SUSPENSION,
    tyre: Object.freeze({ mu: 1.2, sideStiffness: 1.0 }),
    drivetrain: Object.freeze({
      layout: 'RWD',
      frontTorqueShare: 0,
      frontShareMin: 0,
      frontShareMax: 0,
      peakPowerW: 375000, // published 510 PS
      drivelineEfficiency: 0.88, // estimate
      maxDriveForceN: 14000, // PH.2 A/B force drivetrain only, estimate
      maxReverseForceN: 4000,
      maxReverseSpeedMs: 8.0,
      maxBrakeForceN: 22000, // estimate (~1.55 g)
      brakeFrontShare: 0.58, // estimate: rear-heavy car, more rear bias
      handbrakeDecouplesRear: false, // rear-wheel drive: nothing to decouple
      lsd: Object.freeze({ preloadNm: 60, lockFraction: 0.35, coastFraction: 0.25 }), // estimate (electronically locked rear differential)
      stability: ESC_DEFAULT, // PSM, estimate thresholds
    }),
    steering: Object.freeze({ maxAngleRad: 0.6, speedReferenceMs: 30, rateRadPerSec: 3.0 }),
    aero: Object.freeze({
      cdA: 0.721, // published Cd 0.35 × A 2.06 m²
      clA: 0.75, // estimate: swan-neck wing, ~150 kg at 200 km/h
      rollingResistance: 0.013,
    }),
  },
  powertrain: {
    engine: Object.freeze({
      id: 'gt3-4.0-flat6',
      name: '4.0 L flat-six (911 GT3, 992)',
      idleRpm: 900, // estimate
      redlineRpm: 9000, // published maximum engine speed
      limiterRpm: 9000, // published maximum engine speed
      limiterHysteresisRpm: 150,
      inertiaKgM2: 0.13, // estimate: light flywheel, high-revving
      torqueCurve: curve([
        [800, 220], [1000, 250], [2000, 320], [3000, 370], [4000, 410], [5000, 445],
        [6100, 470], // published peak torque
        [7000, 462], [8000, 440],
        [8400, 426], // published peak power, 375 kW
        [9000, 395], [9500, 330], // estimate (9,500: overshoot only)
      ]),
      torqueScale: 1,
      drag: Object.freeze({ c0: 22, c1: 0.011, c2: 0 }), // estimate
      throttleTauSec: 0.05, // estimate: individual throttle bodies
      idleGainPer1000Rpm: 0.6,
    }),
    transmission: Object.freeze({
      id: 'pdk-7',
      name: '7-speed PDK (dual clutch)',
      mode: 'auto',
      ratios: Object.freeze([3.75, 2.38, 1.72, 1.34, 1.11, 0.96, 0.84]), // published
      finalDrive: 4.19, // published
      reverseRatio: 3.42, // published
      efficiency: 0.9, // estimate (rear drive, no centre coupling)
      shift: Object.freeze({
        upshiftRpmFull: 8800, upshiftRpmLight: 3800, downshiftRpmFull: 5600, downshiftRpmLight: 1900,
        hysteresisRpm: 700, minTimeInGearSec: 0.4, kickdownThrottle: 0.95, kickdownWindowSec: 0.25, kickdownTargetRpm: 7800,
        cutSec: 0.03, engageSec: 0.07, // estimate: dual clutch, near-seamless
      }),
      clutch: Object.freeze({ maxTorqueNm: 1150, engageStartRpm: 2400, launchRpm: 5200, lockToleranceRpm: 25 }), // estimate
    }),
    wheelInertia: Object.freeze({ front: 0.8, rear: 1.0 }), // estimate (forged wheels)
    tractionControl: TC_RWD,
    abs: ABS_DEFAULT,
  },
  profiles: {
    authentic: {
      summary: 'Porsche 911 GT3 (992) published engine, gearing and weight; direct steering',
      steeringDefault: 'direct',
      suspension: { rideFrequencyHz: 2.4, antiRollFrontNm: 38000, antiRollRearNm: 26000, dampingRatioCompression: 0.34, dampingRatioRebound: 0.58 },
      tyre: { mu: 1.25, muLongScale: 1.08, B: 9.8, C: 1.9, rearStiffnessScale: 1.4, loadSensitivity: 0.12, sideStiffness: 1.0 }, // Cup-type tyre (a little more grip along than across), estimate
      drivetrain: { topSpeedKmh: 318, boostTopSpeedKmh: 320 }, // published top speed; Legacy boost cap
      steering: { rateRadPerSec: 3.0, maxAngleRad: 0.6 },
      powertrain: { torqueScale: 1.0, tractionControl: { slipTarget: 0.08, launchFraction: 0.97 } },
    },
    sport: {
      summary: 'more power, grip and brakes; assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.43,
      suspension: { rideFrequencyHz: 2.6, antiRollFrontNm: 44000, antiRollRearNm: 30000, dampingRatioCompression: 0.38, dampingRatioRebound: 0.6 },
      tyre: { mu: 1.38, muLongScale: 1.15, B: 10.2, C: 1.9, rearStiffnessScale: 1.4, loadSensitivity: 0.12, sideStiffness: 1.0 },
      aero: { clA: 0.95 },
      drivetrain: { topSpeedKmh: 265, boostTopSpeedKmh: 320, maxBrakeForceN: 26000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.05, windowRad: 0.06, yawRateThreshold: 0.07 } }, // Legacy speeds
      steering: { lateralLimitG: 1.2, rateRadPerSec: 3.1 },
      powertrain: { torqueScale: 1.4, shift: { cutSec: 0.025, engageSec: 0.05 }, tractionControl: { slipTarget: 0.07 } },
    },
    nitrox: {
      summary: 'arcade power and grip toward Legacy; the best-handling car; assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.41,
      suspension: { rideFrequencyHz: 2.8, antiRollFrontNm: 50000, antiRollRearNm: 34000, dampingRatioCompression: 0.42, dampingRatioRebound: 0.62 },
      tyre: { mu: 1.68, muLongScale: 1.3, B: 11.0, C: 1.9, rearStiffnessScale: 1.35, loadSensitivity: 0.12, sideStiffness: 1.0 },
      aero: { clA: 1.1 },
      drivetrain: { topSpeedKmh: 265, boostTopSpeedKmh: 320, maxBrakeForceN: 32000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.075, windowRad: 0.07, yawRateThreshold: 0.09, yawRateWindow: 0.15, maxCut: 0.8 } },
      steering: { lateralLimitG: 1.55, rateRadPerSec: 3.2, riseSecLow: 0.045, riseSecHigh: 0.14 },
      powertrain: {
        torqueScale: 2.4, // tuning
        inertiaKgM2: 0.11,
        throttleTauSec: 0.035,
        shift: { cutSec: 0.02, engageSec: 0.04, upshiftRpmFull: 8850, kickdownTargetRpm: 8000 },
        launch: { engageStartRpm: 2600, launchRpm: 6500 },
        tractionControl: { slipTarget: 0.08 },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Chevrolet Chevelle SS 454 LS6 (1970), game id viper-gtr
// ---------------------------------------------------------------------------
const T56 = Object.freeze({
  id: 't56-magnum-6',
  name: 'Tremec T-56 Magnum 6-speed (restomod swap, tuning)',
  ratios: Object.freeze([2.66, 1.78, 1.3, 1.0, 0.8, 0.63]), // Tremec published ratios
  finalDrive: 3.55, // tuning: lets 6th reach the game's 355 km/h nitro speed
  reverseRatio: 2.9,
});
const CHEVELLE = car({
  id: 'viper-gtr',
  character: 'Heavy, front-heavy and soft: a huge slow-revving torque curve, a four-speed with slow shifts, skinny bias-ply tyres and no driver aids in Authentic. Smoky launches and lots of body roll.',
  envelope: { cabinScale: 1.05 },
  spec: {
    id: 'viper-gtr',
    name: 'Chevrolet Chevelle SS 454 LS6 (1970) (NVDE)',
    dimensions: Object.freeze({
      length: 5.009, // estimate from the commonly cited 197.2 in
      width: 1.915, // estimate (75.4 in)
      height: 1.339, // estimate (52.7 in)
      wheelbase: 2.845, // cited 112 in (A-body coupe)
      trackFront: 1.524, // estimate (60 in)
      trackRear: 1.524, // estimate (60 in)
      frontAxleZ: -1.535, // estimate: ~0.97 m front overhang
    }),
    massKg: 1740, // estimate (~3,840 lb with the SS options, driver excluded)
    frontWeightShare: 0.56, // estimate: cast-iron big-block up front
    comHeight: 0.55, // estimate
    wheels: Object.freeze({
      radiusFront: 0.335, // F70-14 (cited size), estimate radius
      radiusRear: 0.335,
      widthFront: 0.19,
      widthRear: 0.19,
    }),
    suspension: PH1_SUSPENSION,
    tyre: Object.freeze({ mu: 0.95, sideStiffness: 1.0 }),
    drivetrain: Object.freeze({
      layout: 'RWD',
      frontTorqueShare: 0,
      frontShareMin: 0,
      frontShareMax: 0,
      peakPowerW: 285000, // estimate: ~380 hp net from the 450 hp gross rating
      drivelineEfficiency: 0.85,
      maxDriveForceN: 12000, // PH.2 A/B only, estimate
      maxReverseForceN: 4000,
      maxReverseSpeedMs: 8.0,
      maxBrakeForceN: 13000, // estimate: front discs, rear drums (~0.8 g)
      brakeFrontShare: 0.62,
      handbrakeDecouplesRear: false,
      lsd: Object.freeze({ preloadNm: 120, lockFraction: 0.3, coastFraction: 0.15 }), // G80 Positraction cone clutch (cited option), estimate values
      stability: Object.freeze({ ...ESC_DEFAULT, enabled: false }), // 1970: none
    }),
    steering: Object.freeze({ maxAngleRad: 0.62, speedReferenceMs: 22, rateRadPerSec: 1.7 }), // slow recirculating-ball box, estimate
    aero: Object.freeze({
      cdA: 1.0, // estimate: Cd ~0.48 × 2.1 m²
      clA: 0, // estimate (the real body lifts a little; not modelled)
      rollingResistance: 0.016, // bias-ply, estimate
    }),
  },
  powertrain: {
    engine: Object.freeze({
      id: 'ls6-454',
      name: '7.4 L LS6 454 big-block V8 (1970)',
      idleRpm: 750, // estimate (solid-lifter cam)
      redlineRpm: 6500, // estimate
      limiterRpm: 6500, // estimate: valve-float ceiling, modelled as a cut
      limiterHysteresisRpm: 200,
      inertiaKgM2: 0.32, // estimate: heavy crank and flywheel
      // Gross SAE rating (cited): 450 hp at 5,600 rpm, 500 lb-ft (678 N·m) at
      // 3,600 rpm. Authentic scales it by 0.85 toward a net figure.
      torqueCurve: curve([
        [600, 380], [1000, 470], [1500, 535], [2000, 590], [2500, 630], [3000, 660],
        [3600, 678], // cited peak torque (gross)
        [4000, 672], [4500, 655], [5000, 625],
        [5600, 572], // cited peak power (gross, 450 hp)
        [6000, 525], [6500, 455], [7000, 360],
      ]),
      torqueScale: 1,
      drag: Object.freeze({ c0: 35, c1: 0.018, c2: 0 }), // estimate: big engine braking
      throttleTauSec: 0.1, // estimate: four-barrel carburettor
      idleGainPer1000Rpm: 0.5,
    }),
    transmission: Object.freeze({
      id: 'm22-4',
      name: 'Muncie M22 4-speed (close ratio)',
      mode: 'auto',
      ratios: Object.freeze([2.2, 1.64, 1.28, 1.0]), // cited
      finalDrive: 3.77, // cited (road-test car's axle)
      reverseRatio: 2.27, // cited
      efficiency: 0.86, // estimate
      shift: Object.freeze({
        upshiftRpmFull: 6000, upshiftRpmLight: 2400, downshiftRpmFull: 3800, downshiftRpmLight: 1200,
        hysteresisRpm: 600, minTimeInGearSec: 0.8, kickdownThrottle: 0.95, kickdownWindowSec: 0.3, kickdownTargetRpm: 5000,
        cutSec: 0.12, engageSec: 0.25, // estimate: a driver's power shift
      }),
      clutch: Object.freeze({ maxTorqueNm: 1100, engageStartRpm: 1400, launchRpm: 3200, lockToleranceRpm: 25 }),
    }),
    wheelInertia: Object.freeze({ front: 1.25, rear: 1.7 }), // estimate: steel wheels, drums, live axle
    // 1970: no traction control. A keyboard or touch throttle is all or
    // nothing, so Authentic keeps a loose player assist standing in for the
    // driver's right foot (slip target 0.18: the tyres still smoke); no ABS,
    // no stability control.
    tractionControl: Object.freeze({ ...TC_RWD, slipTarget: 0.18, slipWindow: 0.2, maxCut: 0.5, torqueMargin: 0.35, cornerReserve: 0, launchFraction: 1.0, playerAssist: true }),
    abs: Object.freeze({ ...ABS_DEFAULT, enabled: false }), // 1970: none
  },
  profiles: {
    authentic: {
      summary: '1970 Chevelle SS 454 LS6: four-speed, bias-ply tyres, no ABS or traction control; direct steering',
      steeringDefault: 'direct',
      suspension: {
        restLength: 0.4, minLength: 0.18, maxLength: 0.43, rideFrequencyHz: 1.35, progressiveRate: 0.1, bumpStopGap: 0.04,
        antiRollFrontNm: 16000, antiRollRearNm: 4000, dampingRatioCompression: 0.24, dampingRatioRebound: 0.38,
        damperKneeMs: 0.3, damperHighSpeedFactor: 0.5,
      },
      tyre: { mu: 1.0, B: 7.2, C: 1.75, rearStiffnessScale: 1.2, loadSensitivity: 0.16, sideStiffness: 1.0 },
      drivetrain: { topSpeedKmh: 215, boostTopSpeedKmh: 355 }, // estimate; the four-speed runs out of revs at ~218 km/h
      steering: { rateRadPerSec: 1.7, maxAngleRad: 0.62, speedReferenceMs: 22, riseSecLow: 0.05, riseSecHigh: 0.16 },
      powertrain: { torqueScale: 0.85 }, // gross → net estimate
    },
    sport: {
      summary: 'restomod: six-speed, modern tyres, ABS and traction control; assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.5,
      suspension: {
        restLength: 0.38, minLength: 0.19, maxLength: 0.4, rideFrequencyHz: 1.7, progressiveRate: 0.12, bumpStopGap: 0.04,
        antiRollFrontNm: 28000, antiRollRearNm: 14000, dampingRatioCompression: 0.32, dampingRatioRebound: 0.52,
      },
      tyre: { mu: 1.15, muLongScale: 1.15, B: 8.5, C: 1.85, rearStiffnessScale: 1.2, loadSensitivity: 0.14, sideStiffness: 1.0 },
      drivetrain: { topSpeedKmh: 295, boostTopSpeedKmh: 355, maxBrakeForceN: 20000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.05, windowRad: 0.06, yawRateThreshold: 0.07 } },
      steering: { lateralLimitG: 1.0, rateRadPerSec: 2.1, speedReferenceMs: 24 },
      powertrain: {
        torqueScale: 1.3, // tuning
        transmission: T56,
        shift: { cutSec: 0.08, engageSec: 0.15, upshiftRpmFull: 6100, minTimeInGearSec: 0.6 },
        tractionControl: { enabled: true, slipTarget: 0.08 },
        abs: { enabled: true },
      },
    },
    nitrox: {
      summary: 'arcade muscle: huge torque, a tail that slides, assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.48,
      suspension: {
        restLength: 0.36, minLength: 0.19, maxLength: 0.38, rideFrequencyHz: 2.0, progressiveRate: 0.15, bumpStopGap: 0.035,
        antiRollFrontNm: 34000, antiRollRearNm: 14000, dampingRatioCompression: 0.34, dampingRatioRebound: 0.52,
      },
      tyre: { mu: 1.45, muLongScale: 1.6, B: 10.5, C: 1.9, rearStiffnessScale: 1.35, loadSensitivity: 0.13, sideStiffness: 1.0 },
      aero: { clA: 0.5 }, // tuning
      drivetrain: { topSpeedKmh: 295, boostTopSpeedKmh: 355, maxBrakeForceN: 28000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.075, windowRad: 0.07, yawRateThreshold: 0.09, yawRateWindow: 0.15, maxCut: 0.8 } },
      steering: { lateralLimitG: 1.3, rateRadPerSec: 2.3, speedReferenceMs: 24, riseSecHigh: 0.2 },
      powertrain: {
        torqueScale: 3.8, // tuning
        transmission: T56,
        inertiaKgM2: 0.24,
        throttleTauSec: 0.06,
        shift: { cutSec: 0.05, engageSec: 0.09, upshiftRpmFull: 6200, minTimeInGearSec: 0.5 },
        launch: { engageStartRpm: 1800, launchRpm: 4200 },
        tractionControl: { enabled: true, slipTarget: 0.09 },
        abs: { enabled: true },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Ferrari 458 Italia, game id solaris-v10
// ---------------------------------------------------------------------------
const FERRARI = car({
  id: 'solaris-v10',
  character: 'Mid-engined and rear-driven: a 9,000 rpm V8 that pulls hardest at the top, very quick steering, an E-Diff that lets the car rotate on the throttle.',
  spec: {
    id: 'solaris-v10',
    name: 'Ferrari 458 Italia (NVDE)',
    dimensions: Object.freeze({
      length: 4.527, // cited
      width: 1.937, // cited
      height: 1.213, // cited
      wheelbase: 2.65, // cited
      trackFront: 1.672, // estimate
      trackRear: 1.606, // estimate
      frontAxleZ: -1.294, // estimate: ~0.97 m front overhang
    }),
    massKg: 1485, // estimate (EU kerb with lightweight options; US kerb is cited at 1,565 kg)
    frontWeightShare: 0.42, // estimate (mid-engine, ~42/58)
    comHeight: 0.44, // estimate
    wheels: Object.freeze({
      radiusFront: 0.336, // 235/35 R20, estimate size
      radiusRear: 0.357, // 295/35 R20, estimate size
      widthFront: 0.235,
      widthRear: 0.295,
    }),
    suspension: PH1_SUSPENSION,
    tyre: Object.freeze({ mu: 1.15, sideStiffness: 1.0 }),
    drivetrain: Object.freeze({
      layout: 'RWD',
      frontTorqueShare: 0,
      frontShareMin: 0,
      frontShareMax: 0,
      peakPowerW: 419000, // cited 570 PS
      drivelineEfficiency: 0.88,
      maxDriveForceN: 15000, // PH.2 A/B only, estimate
      maxReverseForceN: 4000,
      maxReverseSpeedMs: 8.0,
      maxBrakeForceN: 22000, // estimate
      brakeFrontShare: 0.6,
      handbrakeDecouplesRear: false,
      lsd: Object.freeze({ preloadNm: 40, lockFraction: 0.45, coastFraction: 0.3 }), // E-Diff, estimate values
      stability: ESC_DEFAULT, // ESC, estimate thresholds
    }),
    steering: Object.freeze({ maxAngleRad: 0.58, speedReferenceMs: 28, rateRadPerSec: 3.2 }), // quick rack, estimate
    aero: Object.freeze({
      cdA: 0.66, // estimate: Cd ~0.33 × 2.0 m²
      clA: 0.7, // estimate from the cited 140 kg at 200 km/h
      rollingResistance: 0.013,
    }),
  },
  powertrain: {
    engine: Object.freeze({
      id: 'f136-4.5-v8',
      name: '4.5 L F136 V8 (458 Italia)',
      idleRpm: 1000, // estimate
      redlineRpm: 9000, // cited
      limiterRpm: 9000, // cited red line
      limiterHysteresisRpm: 150,
      inertiaKgM2: 0.12, // estimate: flat-plane crank
      torqueCurve: curve([
        [800, 230], [1000, 255], [2000, 345],
        [3250, 432], // cited: 80 % of peak torque at 3,250 rpm
        [4000, 468], [5000, 510],
        [6000, 540], // cited peak torque
        [7000, 532], [8000, 500], [8500, 478],
        [9000, 445], // cited peak power, 419 kW
        [9500, 380],
      ]),
      torqueScale: 1,
      drag: Object.freeze({ c0: 22, c1: 0.011, c2: 0 }),
      throttleTauSec: 0.045,
      idleGainPer1000Rpm: 0.6,
    }),
    transmission: Object.freeze({
      id: 'getrag-dct-7',
      name: '7-speed dual clutch',
      mode: 'auto',
      ratios: Object.freeze([3.08, 2.18, 1.63, 1.29, 1.03, 0.84, 0.69]), // cited
      finalDrive: 5.14, // cited
      reverseRatio: 2.9, // estimate
      efficiency: 0.9,
      shift: Object.freeze({
        upshiftRpmFull: 8800, upshiftRpmLight: 3800, downshiftRpmFull: 6000, downshiftRpmLight: 1900,
        hysteresisRpm: 700, minTimeInGearSec: 0.4, kickdownThrottle: 0.95, kickdownWindowSec: 0.25, kickdownTargetRpm: 7800,
        cutSec: 0.025, engageSec: 0.045, // estimate: dual clutch
      }),
      clutch: Object.freeze({ maxTorqueNm: 1300, engageStartRpm: 2500, launchRpm: 5500, lockToleranceRpm: 25 }),
    }),
    wheelInertia: Object.freeze({ front: 0.8, rear: 1.0 }),
    tractionControl: TC_RWD,
    abs: ABS_DEFAULT,
  },
  profiles: {
    authentic: {
      summary: 'Ferrari 458 Italia cited engine and gearing; direct steering',
      steeringDefault: 'direct',
      suspension: { rideFrequencyHz: 2.2, antiRollFrontNm: 34000, antiRollRearNm: 24000, dampingRatioCompression: 0.32, dampingRatioRebound: 0.55 },
      tyre: { mu: 1.18, muLongScale: 1.08, B: 9.4, C: 1.9, rearStiffnessScale: 1.3, loadSensitivity: 0.12, sideStiffness: 1.0 },
      drivetrain: { topSpeedKmh: 325, boostTopSpeedKmh: 390 },
      steering: { rateRadPerSec: 3.2 },
      powertrain: { torqueScale: 1.0, tractionControl: { slipTarget: 0.08, launchFraction: 0.97 } },
    },
    sport: {
      summary: 'more power, grip and brakes; assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.42,
      suspension: { rideFrequencyHz: 2.45, antiRollFrontNm: 42000, antiRollRearNm: 30000, dampingRatioCompression: 0.36, dampingRatioRebound: 0.58 },
      tyre: { mu: 1.32, muLongScale: 1.15, B: 9.8, C: 1.9, rearStiffnessScale: 1.3, loadSensitivity: 0.12, sideStiffness: 1.0 },
      aero: { clA: 0.9 },
      drivetrain: { topSpeedKmh: 325, boostTopSpeedKmh: 390, maxBrakeForceN: 26000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.05, windowRad: 0.06, yawRateThreshold: 0.07 } },
      steering: { lateralLimitG: 1.15, rateRadPerSec: 3.3 },
      powertrain: {
        torqueScale: 1.45, // tuning
        transmission: { finalDrive: 4.3 }, // tuning: 7th reaches the game's 390 km/h nitro speed
        shift: { cutSec: 0.02, engageSec: 0.04 },
        tractionControl: { slipTarget: 0.07 },
      },
    },
    nitrox: {
      summary: 'arcade power and grip toward Legacy; rotates on the throttle; assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.41,
      suspension: { rideFrequencyHz: 2.65, antiRollFrontNm: 48000, antiRollRearNm: 34000, dampingRatioCompression: 0.4, dampingRatioRebound: 0.6 },
      tyre: { mu: 1.6, muLongScale: 1.5, B: 10.8, C: 1.9, rearStiffnessScale: 1.25, loadSensitivity: 0.12, sideStiffness: 1.0 },
      aero: { clA: 1.0 },
      drivetrain: { topSpeedKmh: 325, boostTopSpeedKmh: 390, maxBrakeForceN: 31000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.075, windowRad: 0.07, yawRateThreshold: 0.09, yawRateWindow: 0.15, maxCut: 0.8 } },
      steering: { lateralLimitG: 1.45, rateRadPerSec: 3.4, riseSecLow: 0.045, riseSecHigh: 0.15 },
      powertrain: {
        torqueScale: 3.8, // tuning
        transmission: { finalDrive: 4.3 },
        inertiaKgM2: 0.1,
        throttleTauSec: 0.03,
        shift: { cutSec: 0.02, engageSec: 0.035, upshiftRpmFull: 8900, kickdownTargetRpm: 8000 },
        launch: { engageStartRpm: 2600, launchRpm: 6500 },
        tractionControl: { slipTarget: 0.08 },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// McLaren P1 GTR, game id hyperion-450
// ---------------------------------------------------------------------------
const P1GTR = car({
  id: 'hyperion-450',
  character: 'Track hypercar: twin-turbo V8 with an electric motor that fills the turbo lag, slick tyres and enough downforce to corner harder the faster it goes.',
  spec: {
    id: 'hyperion-450',
    name: 'McLaren P1 GTR (NVDE)',
    dimensions: Object.freeze({
      length: 4.6, // estimate
      width: 2.05, // estimate (wider front track than the road car)
      height: 1.14, // estimate (50 mm lower than the road car, cited; wing excluded)
      wheelbase: 2.67, // cited (P1)
      trackFront: 1.738, // estimate: road car + 80 mm (cited)
      trackRear: 1.62, // estimate
      frontAxleZ: -1.28, // estimate: ~1.02 m front overhang
    }),
    massKg: 1490, // cited kerb weight
    frontWeightShare: 0.42, // estimate
    comHeight: 0.38, // estimate
    wheels: Object.freeze({
      radiusFront: 0.33, // 19 in slick, estimate
      radiusRear: 0.345,
      widthFront: 0.29,
      widthRear: 0.34,
    }),
    suspension: PH1_SUSPENSION,
    tyre: Object.freeze({ mu: 1.7, sideStiffness: 1.0 }),
    drivetrain: Object.freeze({
      layout: 'RWD',
      frontTorqueShare: 0,
      frontShareMin: 0,
      frontShareMax: 0,
      peakPowerW: 736000, // cited 1,000 hp combined
      drivelineEfficiency: 0.9,
      maxDriveForceN: 20000, // PH.2 A/B only, estimate
      maxReverseForceN: 4000,
      maxReverseSpeedMs: 8.0,
      maxBrakeForceN: 28000, // estimate
      brakeFrontShare: 0.6,
      handbrakeDecouplesRear: false,
      lsd: Object.freeze({ preloadNm: 50, lockFraction: 0.35, coastFraction: 0.25 }), // estimate
      stability: ESC_DEFAULT, // estimate thresholds
    }),
    steering: Object.freeze({ maxAngleRad: 0.55, speedReferenceMs: 32, rateRadPerSec: 3.0 }),
    aero: Object.freeze({
      cdA: 1.0, // estimate (fixed wing)
      clA: 2.35, // from the cited 660 kg of downforce at 150 mph
      rollingResistance: 0.012,
    }),
  },
  powertrain: {
    engine: Object.freeze({
      id: 'm838tq-hybrid',
      name: '3.8 L twin-turbo V8 + electric motor (P1 GTR)',
      idleRpm: 1000,
      redlineRpm: 8500, // cited (M838T family)
      limiterRpm: 8500,
      limiterHysteresisRpm: 150,
      inertiaKgM2: 0.16, // estimate
      // Full-boost engine curve, estimate shaped to ~588 kW (800 PS) at
      // 7,500 rpm; with the motor below that is the cited 1,000 hp combined.
      torqueCurve: curve([
        [800, 260], [1000, 300], [2000, 480], [3000, 700], [4000, 800], [5000, 800], [6000, 800],
        [7000, 790], [7500, 749], [8000, 690], [8500, 620], [9000, 500],
      ]),
      turbo: Object.freeze({ boostShare: 0.6, spoolTauSec: 0.32, bleedTauSec: 0.15, spoolStartRpm: 1800, fullBoostRpm: 3800 }), // estimate
      electric: Object.freeze({ torqueNm: 260, powerW: 148000 }), // estimate: 1,000 hp combined minus the engine
      torqueScale: 1,
      drag: Object.freeze({ c0: 25, c1: 0.012, c2: 0 }),
      throttleTauSec: 0.05,
      idleGainPer1000Rpm: 0.6,
    }),
    transmission: Object.freeze({
      id: 'ssg-7',
      name: '7-speed seamless-shift dual clutch',
      mode: 'auto',
      ratios: Object.freeze([3.23, 2.19, 1.71, 1.39, 1.16, 0.93, 0.73]), // estimate (12C-family gearbox)
      finalDrive: 3.31, // estimate
      reverseRatio: 2.9, // estimate
      efficiency: 0.9,
      shift: Object.freeze({
        upshiftRpmFull: 8200, upshiftRpmLight: 3600, downshiftRpmFull: 5200, downshiftRpmLight: 1800,
        hysteresisRpm: 700, minTimeInGearSec: 0.4, kickdownThrottle: 0.95, kickdownWindowSec: 0.25, kickdownTargetRpm: 7200,
        cutSec: 0.025, engageSec: 0.04,
      }),
      clutch: Object.freeze({ maxTorqueNm: 2200, engageStartRpm: 2400, launchRpm: 4800, lockToleranceRpm: 25 }),
    }),
    wheelInertia: Object.freeze({ front: 0.85, rear: 1.05 }),
    tractionControl: TC_RWD,
    abs: ABS_DEFAULT,
  },
  profiles: {
    authentic: {
      summary: 'McLaren P1 GTR cited power, weight and downforce; slicks; direct steering',
      steeringDefault: 'direct',
      suspension: {
        restLength: 0.27, minLength: 0.17, maxLength: 0.28, rideFrequencyHz: 3.0, progressiveRate: 0.2, bumpStopGap: 0.025,
        antiRollFrontNm: 60000, antiRollRearNm: 42000, dampingRatioCompression: 0.38, dampingRatioRebound: 0.62, maxForceN: 60000,
      },
      tyre: { mu: 1.7, B: 12.0, C: 1.9, rearStiffnessScale: 1.35, loadSensitivity: 0.15, sideStiffness: 1.0 },
      drivetrain: { topSpeedKmh: 350, boostTopSpeedKmh: 450 }, // estimate (road P1 is limited to 350)
      steering: { rateRadPerSec: 3.0 },
      powertrain: { torqueScale: 1.0, tractionControl: { slipTarget: 0.07, launchFraction: 0.97 } },
    },
    sport: {
      summary: 'more power, grip and downforce; assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.37,
      suspension: {
        restLength: 0.27, minLength: 0.17, maxLength: 0.28, rideFrequencyHz: 3.2, progressiveRate: 0.2, bumpStopGap: 0.025,
        antiRollFrontNm: 66000, antiRollRearNm: 46000, dampingRatioCompression: 0.4, dampingRatioRebound: 0.62, maxForceN: 60000,
      },
      tyre: { mu: 1.8, muLongScale: 1.1, B: 12.5, C: 1.9, rearStiffnessScale: 1.35, loadSensitivity: 0.15, sideStiffness: 1.0 },
      aero: { clA: 2.5 },
      drivetrain: { topSpeedKmh: 380, boostTopSpeedKmh: 450, maxBrakeForceN: 32000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.05, windowRad: 0.06, yawRateThreshold: 0.07 } },
      steering: { lateralLimitG: 1.3 },
      powertrain: { torqueScale: 1.15, shift: { cutSec: 0.02, engageSec: 0.035 }, tractionControl: { slipTarget: 0.07 } },
    },
    nitrox: {
      summary: 'arcade hypercar: the fastest car, huge downforce, assisted steering',
      steeringDefault: 'assisted',
      comHeight: 0.36,
      suspension: {
        restLength: 0.27, minLength: 0.17, maxLength: 0.28, rideFrequencyHz: 3.3, progressiveRate: 0.2, bumpStopGap: 0.025,
        antiRollFrontNm: 70000, antiRollRearNm: 50000, dampingRatioCompression: 0.42, dampingRatioRebound: 0.64, maxForceN: 60000,
      },
      tyre: { mu: 1.9, muLongScale: 1.5, B: 13.0, C: 1.9, rearStiffnessScale: 1.3, loadSensitivity: 0.15, sideStiffness: 1.0 },
      aero: { clA: 2.6 },
      drivetrain: { topSpeedKmh: 380, boostTopSpeedKmh: 450, maxBrakeForceN: 36000, stability: { ...ESC_DEFAULT, slipAngleRad: 0.075, windowRad: 0.07, yawRateThreshold: 0.09, yawRateWindow: 0.15, maxCut: 0.8 } },
      steering: { lateralLimitG: 1.6, rateRadPerSec: 3.2, riseSecLow: 0.045, riseSecHigh: 0.15 },
      powertrain: {
        torqueScale: 2.8, // tuning
        inertiaKgM2: 0.13,
        throttleTauSec: 0.035,
        shift: { cutSec: 0.015, engageSec: 0.03, upshiftRpmFull: 8300, kickdownTargetRpm: 7500 },
        launch: { engageStartRpm: 2600, launchRpm: 5800 },
        tractionControl: { slipTarget: 0.08 },
      },
    },
  },
});

/** The four PH.4 cars by game id (the Aventador lives in vehicleSpec.js / powertrainSpec.js). */
export const PH4_CARS = Object.freeze({
  'apex-rs': GT3,
  'viper-gtr': CHEVELLE,
  'solaris-v10': FERRARI,
  'hyperion-450': P1GTR,
});
