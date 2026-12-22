/**
 * PH.1H: the telemetry contract for the authentic-audio work (A.1) and the
 * engine model (PH.3). Pure, DOM-free.
 *
 * The audio engine must be driven by real simulation values. Fields the
 * simulation cannot produce yet are present and null, with `available:
 * false` in AUDIO_FIELDS; they are never estimated from speed (no fake RPM
 * or gear). PH.3 fills them from the engine / transmission model without
 * changing this shape.
 */
export const AUDIO_TELEMETRY_VERSION = 'nvde-audio-1';

export const AUDIO_FIELDS = Object.freeze({
  engineRpm: { unit: 'rpm', available: false, phase: 'PH.3', note: 'needs the engine and transmission model' },
  gear: { unit: 'index (-1 R, 0 N, 1..n)', available: false, phase: 'PH.3', note: 'no transmission yet; the HUD shows D/R only' },
  engineLoad: { unit: '0..1', available: false, phase: 'PH.3', note: 'needs engine torque model' },
  engineBraking: { unit: 'bool', available: false, phase: 'PH.3', note: 'needs engine model (overrun)' },
  throttle: { unit: '0..1', available: true, phase: 'PH.1', note: 'driver throttle after the cruise assist' },
  brake: { unit: '0..1', available: true, phase: 'PH.1', note: 'driver brake' },
  speedMs: { unit: 'm/s', available: true, phase: 'PH.1', note: 'forward speed of the chassis' },
  wheelSlipAngleMax: { unit: 'rad', available: true, phase: 'PH.1', note: 'largest kinematic slip angle of the grounded wheels (tyre squeal)' },
  wheelSlipRatio: { unit: 'ratio[4]', available: false, phase: 'PH.3', note: 'no wheel-spin dynamics in the ray-cast wheels' },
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
    gear: null,
    engineLoad: null,
    engineBraking: null,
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
  // Never estimated: these stay null until PH.3 provides them.
  out.engineRpm = null;
  out.gear = null;
  out.engineLoad = null;
  out.engineBraking = null;
  out.wheelSlipRatio = null;
  return out;
}
