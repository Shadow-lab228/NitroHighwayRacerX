/**
 * NVDE PH.3 powertrain definitions: engine, gearbox, clutch, wheel inertia,
 * traction control and ABS for the Aventador-class NVDE car, plus the
 * per-profile tuning used by handlingProfiles.js.
 *
 * Provenance labels (every number carries one):
 *   published   Lamborghini's published figure for the Aventador LP700-4
 *   cited       a figure widely cited for the LP700-4 that this phase could
 *               not check against a primary Lamborghini document
 *   estimate    an engineering estimate chosen to be plausible
 *   tuning      a game value (Sport / NitroX arcade tuning), not a car figure
 *
 * Other vehicles: a definition is plain data, so the other four cars get a
 * powertrain by adding an entry with the same shape (POWERTRAIN_DEFINITIONS)
 * and pointing their spec at it.
 */

// Full-throttle torque at the crank (N·m) against rpm. The two published
// points are 690 N·m at 5,500 rpm and 515 kW (700 PS) at 8,250 rpm (596 N·m);
// the rest of the curve is an estimate shaped through them.
export const AVENTADOR_TORQUE_CURVE = Object.freeze([
  [800, 330],
  [1000, 380], // estimate
  [2000, 480], // estimate
  [3000, 570], // estimate
  [4000, 640], // estimate
  [5000, 680], // estimate
  [5500, 690], // published peak torque
  [6000, 688], // estimate
  [7000, 665], // estimate
  [7500, 648], // estimate
  [8000, 614], // estimate
  [8250, 596], // published peak power (515 kW)
  [8500, 565], // estimate
  [9000, 480], // estimate (beyond the limiter; only reached on overshoot)
].map((p) => Object.freeze(p)));

export const AVENTADOR_ENGINE = Object.freeze({
  id: 'l539-v12',
  name: '6.5 L V12 (Aventador LP700-4 class)',
  idleRpm: 950, // estimate
  redlineRpm: 8500, // cited (tachometer red line / maximum engine speed)
  limiterRpm: 8500, // estimate: hard cut at the red line
  limiterHysteresisRpm: 150, // estimate
  inertiaKgM2: 0.18, // estimate: crank, light flywheel, clutch for a high-revving V12
  torqueCurve: AVENTADOR_TORQUE_CURVE,
  torqueScale: 1,
  // Throttle-shut friction + pumping torque (engine braking), estimate:
  // ~37 N·m at idle rising to ~130 N·m at 8,500 rpm.
  drag: Object.freeze({ c0: 25, c1: 0.0124, c2: 0 }),
  throttleTauSec: 0.06, // estimate: drive-by-wire throttle body lag
  idleGainPer1000Rpm: 0.6, // idle controller gain
  provenance: Object.freeze({
    torqueCurve: 'published peak torque and power points; curve shape estimate',
    idleRpm: 'estimate',
    redlineRpm: 'cited',
    inertiaKgM2: 'estimate',
    drag: 'estimate',
  }),
});

// Seven-speed ISR automated manual. The ratios below are the figures commonly
// cited for the LP700-4; they were not checked against a primary Lamborghini
// document in this phase ("cited").
export const AVENTADOR_TRANSMISSION = Object.freeze({
  id: 'isr-7',
  name: '7-speed ISR (automated single clutch)',
  mode: 'auto',
  ratios: Object.freeze([3.909, 2.438, 1.81, 1.458, 1.185, 0.967, 0.844]), // cited
  finalDrive: 2.867, // cited
  reverseRatio: 2.9, // estimate
  efficiency: 0.88, // estimate: gearbox + final drive + AWD coupling
  shift: Object.freeze({
    upshiftRpmFull: 8150, // estimate: just past peak power at full throttle
    upshiftRpmLight: 3600, // estimate: early upshifts when cruising
    downshiftRpmFull: 5300, // estimate
    downshiftRpmLight: 1700, // estimate
    hysteresisRpm: 700, // estimate: no gear hunting
    minTimeInGearSec: 0.45, // estimate
    kickdownThrottle: 0.95,
    kickdownWindowSec: 0.25,
    kickdownTargetRpm: 7200, // estimate
    cutSec: 0.05, // estimate: ISR shifts are ~50 ms in Corsa (cited); total 150 ms here
    engageSec: 0.1,
  }),
  clutch: Object.freeze({
    maxTorqueNm: 1400, // estimate: ~2 × peak engine torque (twin-plate)
    engageStartRpm: 2200, // estimate: launch controller starts closing
    launchRpm: 4800, // estimate: fully closed by this engine speed during a launch
    lockToleranceRpm: 25,
  }),
});

/** Wheel + tyre + disc + hub rotating inertia per wheel (kg·m²), estimate. */
export const AVENTADOR_WHEEL_INERTIA = Object.freeze({ front: 0.85, rear: 1.1 }); // forged wheels, carbon-ceramic discs

export const AVENTADOR_TRACTION_CONTROL = Object.freeze({ enabled: true, slipTarget: 0.1, slipWindow: 0.15, maxCut: 0.6, attack: 0.2, release: 0.15, torqueMargin: 0.4, launchFraction: 0.92 });
export const AVENTADOR_ABS = Object.freeze({ enabled: true, slipTarget: 0.14, release: 0.25, recover: 0.08, minFactor: 0.35 });

/**
 * Per-profile powertrain tuning. Authentic keeps the car's figures; Sport and
 * NitroX raise torque (tuning) and shorten shifts so the PH.3 car is not
 * slower than its PH.2 calibration (see docs/physics/PH3.md).
 */
export const PROFILE_POWERTRAIN = Object.freeze({
  authentic: Object.freeze({
    torqueScale: 1.0, // published engine
    shift: Object.freeze({}),
    clutchScale: 1.0,
    tractionControl: Object.freeze({ slipTarget: 0.09, launchFraction: 0.97 }),
  }),
  sport: Object.freeze({
    torqueScale: 1.36, // tuning (≈ 950 PS, the PH.2 Sport power)
    shift: Object.freeze({ cutSec: 0.04, engageSec: 0.07, upshiftRpmFull: 8200 }),
    clutchScale: 1.6, // holds the tuned torque with nitro
    tractionControl: Object.freeze({ slipTarget: 0.1 }),
  }),
  nitrox: Object.freeze({
    torqueScale: 3.5, // tuning: arcade power, calibrated to PH.2 NitroX acceleration
    inertiaKgM2: 0.15, // tuning: lighter rotating assembly for arcade response
    shift: Object.freeze({ cutSec: 0.03, engageSec: 0.05, upshiftRpmFull: 8250, kickdownTargetRpm: 7500 }),
    clutchScale: 3.6, // holds 3.5 × peak torque × nitro (1.66) with margin
    launch: Object.freeze({ engageStartRpm: 2500, launchRpm: 6000 }),
    tractionControl: Object.freeze({ slipTarget: 0.11 }),
    throttleTauSec: 0.04,
  }),
});

/** Build a profile's frozen engine / transmission / TC / ABS objects. */
export function powertrainForProfile(id) {
  const p = PROFILE_POWERTRAIN[id] || PROFILE_POWERTRAIN.authentic;
  const engine = Object.freeze({
    ...AVENTADOR_ENGINE,
    torqueScale: p.torqueScale,
    throttleTauSec: p.throttleTauSec ?? AVENTADOR_ENGINE.throttleTauSec,
    inertiaKgM2: p.inertiaKgM2 ?? AVENTADOR_ENGINE.inertiaKgM2,
  });
  const transmission = Object.freeze({
    ...AVENTADOR_TRANSMISSION,
    shift: Object.freeze({ ...AVENTADOR_TRANSMISSION.shift, ...p.shift }),
    clutch: Object.freeze({ ...AVENTADOR_TRANSMISSION.clutch, ...(p.launch || {}), maxTorqueNm: AVENTADOR_TRANSMISSION.clutch.maxTorqueNm * p.clutchScale }),
  });
  return {
    engine,
    transmission,
    tractionControl: Object.freeze({ ...AVENTADOR_TRACTION_CONTROL, ...(p.tractionControl || {}) }),
    abs: AVENTADOR_ABS,
  };
}

/** Registry for the other vehicles (PH.3 ships the Aventador only). */
export const POWERTRAIN_DEFINITIONS = Object.freeze({
  'nitro-xgt': Object.freeze({ engine: AVENTADOR_ENGINE, transmission: AVENTADOR_TRANSMISSION, wheelInertia: AVENTADOR_WHEEL_INERTIA }),
});
