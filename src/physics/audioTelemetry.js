/**
 * Telemetry contract for the recorded engine audio (A.1), PH.3 version.
 * Pure, DOM-free.
 *
 * nvde-audio-2 is a compatible superset of PH.1H's nvde-audio-1: every v1
 * field keeps its name, unit and meaning, and the v1 drivetrain fields
 * (engineRpm, gear, engineLoad, engineBraking, wheelSlipRatio) are now
 * filled by the PH.3 powertrain. New fields are appended.
 *
 * The audio engine must be driven by real simulation values. A field the
 * simulation cannot produce for the current car stays null (the PH.1H
 * reference car has no engine model, so its drivetrain fields stay null);
 * nothing is estimated from road speed.
 */
export const AUDIO_TELEMETRY_VERSION = 'nvde-audio-2';
export const AUDIO_TELEMETRY_COMPATIBLE = Object.freeze(['nvde-audio-1', 'nvde-audio-2']);

// available: true = always real; 'powertrain' = real when the car runs the
// PH.3 powertrain (all NVDE handling profiles), null on the PH.1H reference car.
export const AUDIO_FIELDS = Object.freeze({
  engineRpm: { unit: 'rpm, 0..limiterRpm (+ brief overshoot)', available: 'powertrain', phase: 'PH.3', note: 'crankshaft speed integrated from engine torque, clutch torque and inertia' },
  idleRpm: { unit: 'rpm', available: 'powertrain', phase: 'PH.3', note: 'engine idle speed of the car' },
  redlineRpm: { unit: 'rpm', available: 'powertrain', phase: 'PH.3', note: 'tachometer red line' },
  gear: { unit: 'index (-1 R, 0 N, 1..n)', available: 'powertrain', phase: 'PH.3', note: 'engaged gear; changes at the clutch-open point of a shift' },
  engineLoad: { unit: '0..1', available: 'powertrain', phase: 'PH.3', note: 'positive crank torque / full-throttle torque at this rpm' },
  engineTorqueNm: { unit: 'N·m (negative = engine braking)', available: 'powertrain', phase: 'PH.3', note: 'net crank torque' },
  enginePowerW: { unit: 'W', available: 'powertrain', phase: 'PH.3', note: 'crank torque × crank speed' },
  enginePlate: { unit: '0..1', available: 'powertrain', phase: 'PH.3', note: 'effective throttle after lag, idle control and torque cuts' },
  shiftPhase: { unit: "'none' | 'cut' | 'engage'", available: 'powertrain', phase: 'PH.3', note: 'gear-change sequence state' },
  shiftDirection: { unit: '+1 up, -1 down, 0', available: 'powertrain', phase: 'PH.3', note: 'direction of the running shift' },
  clutchEngagement: { unit: '0..1', available: 'powertrain', phase: 'PH.3', note: 'clutch closing fraction (launch / shift)' },
  clutchLocked: { unit: 'bool', available: 'powertrain', phase: 'PH.3', note: 'engine turning with the gearbox' },
  engineBraking: { unit: 'bool', available: 'powertrain', phase: 'PH.3', note: 'throttle shut and the engine absorbing drive torque (overrun)' },
  revLimiter: { unit: 'bool', available: 'powertrain', phase: 'PH.3', note: 'fuel cut active' },
  throttle: { unit: '0..1', available: true, phase: 'PH.1', note: 'driver throttle after the cruise assist' },
  brake: { unit: '0..1', available: true, phase: 'PH.1', note: 'driver brake' },
  speedMs: { unit: 'm/s', available: true, phase: 'PH.1', note: 'forward speed of the chassis' },
  wheelSlipAngleMax: { unit: 'rad', available: true, phase: 'PH.1', note: 'largest kinematic slip angle of the grounded wheels (tyre squeal)' },
  wheelSlipRatio: { unit: 'ratio[4], (ωR − v) / max(|v|, 4 m/s), FL FR RL RR', available: 'powertrain', phase: 'PH.3', note: 'longitudinal slip of each grounded wheel (0 when airborne)' },
  wheelOmega: { unit: 'rad/s[4]', available: 'powertrain', phase: 'PH.3', note: 'wheel spin speed' },
  tyreFrictionUse: { unit: '0..1+', available: true, phase: 'PH.1', note: 'largest tyre force used / available (squeal proxy)' },
  surface: { unit: 'surface id', available: true, phase: 'PH.1', note: 'surface under most grounded wheels (asphalt, wetAsphalt, snowAsphalt, curb, grass, rampSteel...)' },
  nitro: { unit: 'bool + power scale', available: true, phase: 'PH.1', note: 'nitro / boost power multiplier requested (0 = off)' },
  airborne: { unit: 'bool', available: true, phase: 'PH.1', note: 'no wheel and no chassis contact' },
  airTimeSec: { unit: 's', available: true, phase: 'PH.1', note: 'time since the last wheel contact' },
  landingIntensityN: { unit: 'N', available: true, phase: 'PH.1', note: 'peak suspension force in the touchdown step' },
  collisionIntensityN: { unit: 'N', available: true, phase: 'PH.1', note: 'largest chassis contact force this step' },
  collisionKind: { unit: 'id', available: true, phase: 'PH.1', note: 'what the chassis hit (rail, traffic, hazard, launch, mega, road, kerb, apron)' },
});

export function createAudioFrame() {
  return {
    version: AUDIO_TELEMETRY_VERSION,
    engineRpm: null,
    idleRpm: null,
    redlineRpm: null,
    gear: null,
    engineLoad: null,
    engineTorqueNm: null,
    enginePowerW: null,
    enginePlate: null,
    shiftPhase: null,
    shiftDirection: null,
    clutchEngagement: null,
    clutchLocked: null,
    engineBraking: null,
    revLimiter: null,
    wheelOmega: null,
    throttle: 0,
    brake: 0,
    speedMs: 0,
    wheelSlipAngleMax: 0,
    wheelSlipRatio: null,
    tyreFrictionUse: 0,
    surface: null,
    nitro: 0,
    airborne: false,
    airTimeSec: 0,
    landingIntensityN: 0,
    collisionIntensityN: 0,
    collisionKind: null,
  };
}

/**
 * Fill an audio frame from one simulation step. tel = vehicle.telemetry,
 * events = sim.events of the same step. Allocation-free.
 */
export function fillAudioFrame(out, tel, events = []) {
  out.throttle = tel.throttle;
  out.brake = tel.brake;
  out.speedMs = tel.speedMs;
  out.nitro = tel.nitro || 0;
  out.airborne = !!tel.airborne;
  out.airTimeSec = tel.airTimeSec;
  out.landingIntensityN = tel.landingIntensity || 0;
  out.collisionIntensityN = tel.collisionIntensity || 0;
  let slip = 0;
  let use = 0;
  const counts = {};
  let best = null;
  for (let i = 0; i < 4; i++) {
    const sf = tel.wheelSurface[i];
    if (!sf) continue;
    const a = Math.abs(tel.wheelSlipAngle[i]);
    if (a > slip) slip = a;
    if (tel.wheelFrictionUse[i] > use) use = tel.wheelFrictionUse[i];
    counts[sf] = (counts[sf] || 0) + 1;
    if (!best || counts[sf] > counts[best]) best = sf;
  }
  out.wheelSlipAngleMax = slip;
  out.tyreFrictionUse = use;
  out.surface = best;
  out.collisionKind = null;
  for (const e of events) if (e.type === 'collision') out.collisionKind = e.kind;
  // PH.3 powertrain fields: copied when the car simulates them, else null
  // (never estimated from road speed).
  const pt = Number.isFinite(tel.engineRpm);
  out.engineRpm = pt ? tel.engineRpm : null;
  out.idleRpm = pt ? tel.idleRpm : null;
  out.redlineRpm = pt ? tel.redlineRpm : null;
  out.gear = pt ? tel.gear : null;
  out.engineLoad = pt ? tel.engineLoad : null;
  out.engineTorqueNm = pt ? tel.engineTorqueNm : null;
  out.enginePowerW = pt ? tel.enginePowerW : null;
  out.enginePlate = pt ? tel.enginePlate : null;
  out.shiftPhase = pt ? tel.shiftPhase : null;
  out.shiftDirection = pt ? tel.shiftDirection : null;
  out.clutchEngagement = pt ? tel.clutchEngagement : null;
  out.clutchLocked = pt ? tel.clutchLocked : null;
  out.engineBraking = pt ? tel.engineBraking : null;
  out.revLimiter = pt ? tel.revLimiter : null;
  if (pt && tel.wheelSlipRatio) {
    if (!out.wheelSlipRatio) out.wheelSlipRatio = new Float64Array(4);
    if (!out.wheelOmega) out.wheelOmega = new Float64Array(4);
    for (let i = 0; i < 4; i++) {
      out.wheelSlipRatio[i] = tel.wheelSlipRatio[i];
      out.wheelOmega[i] = tel.wheelOmega[i];
    }
  } else {
    out.wheelSlipRatio = null;
    out.wheelOmega = null;
  }
  return out;
}
