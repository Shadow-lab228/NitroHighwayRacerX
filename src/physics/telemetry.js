/**
 * NVDE telemetry contract (consumed by the debug overlay now and by the
 * future physics-driven audio engine, phase A.1).
 *
 * Every field states whether PH.0 actually simulates it. Unsupported fields
 * stay null; nothing is synthesised to look like a finished drivetrain.
 */

export const TELEMETRY_VERSION = 1;

export const TELEMETRY_FIELDS = Object.freeze({
  speedMs: { unit: 'm/s', supported: true, note: 'chassis velocity along its forward axis' },
  speedKmh: { unit: 'km/h', supported: true, note: 'display conversion of speedMs' },
  throttle: { unit: '0..1', supported: true, note: 'sanitised driver input' },
  brake: { unit: '0..1', supported: true, note: 'sanitised driver input' },
  reversing: { unit: 'bool', supported: true, note: 'reverse engaged' },
  driveForceN: { unit: 'N', supported: true, note: 'total requested drive force after power limit' },
  // PH.3: supported by the PH.3 powertrain (NVDE handling profiles); still
  // null on the PH.1H reference car (Rapier wheels, PH.0 drivetrain).
  engineRpm: { unit: 'rpm', supported: false, ph3: true, note: 'PH.3 powertrain only (null on the PH.1H reference car)' },
  gear: { unit: 'index', supported: false, ph3: true, note: 'PH.3 powertrain only' },
  engineLoad: { unit: '0..1', supported: false, ph3: true, note: 'PH.3 powertrain only' },
  nitro: { unit: 'x', supported: true, note: 'PH.1: power multiplier requested by nitro/boost (0 = off); provisional, no engine model' },
  wheelSlipAngle: { unit: 'rad[4]', supported: true, note: 'kinematic slip angle at each contact patch' },
  wheelSlipRatio: { unit: 'ratio[4]', supported: false, ph3: true, note: 'PH.3 wheel-spin model only' },
  wheelFrictionUse: { unit: '0..1+[4]', supported: true, note: 'tyre force used / available (squeal proxy)' },
  wheelSurface: { unit: 'id[4]', supported: true, note: 'surface id under each wheel, null when airborne' },
  suspensionCompression: { unit: '0..1[4]', supported: true, note: '0 = full droop, 1 = bump stop' },
  wheelLoadN: { unit: 'N[4]', supported: true, note: 'suspension force at each wheel' },
  groundedWheels: { unit: 'count', supported: true, note: 'wheels whose ray hits ground' },
  airborne: { unit: 'bool', supported: true, note: 'no wheel and no chassis contact' },
  chassisContact: { unit: 'bool', supported: true, note: 'chassis collider pressed against something this step' },
  airTimeSec: { unit: 's', supported: true, note: 'time since last wheel contact' },
  landingIntensity: { unit: 'N', supported: true, note: 'peak suspension force in the touchdown step' },
  collisionIntensity: { unit: 'N', supported: true, note: 'largest chassis contact force this step' },
});

export function createTelemetryFrame() {
  return {
    version: TELEMETRY_VERSION,
    simTime: 0,
    speedMs: 0,
    speedKmh: 0,
    throttle: 0,
    brake: 0,
    reversing: false,
    driveForceN: 0,
    engineRpm: null,
    gear: null,
    engineLoad: null,
    nitro: 0,
    wheelSlipAngle: new Float64Array(4),
    wheelSlipRatio: null,
    wheelFrictionUse: new Float64Array(4),
    wheelSurface: [null, null, null, null],
    suspensionCompression: new Float64Array(4),
    wheelLoadN: new Float64Array(4),
    wheelInContact: [false, false, false, false],
    groundedWheels: 0,
    airborne: false,
    chassisContact: false,
    airTimeSec: 0,
    landingIntensity: 0,
    collisionIntensity: 0,
    // Chassis pose / motion for the overlay.
    position: { x: 0, y: 0, z: 0 },
    linearVelocity: { x: 0, y: 0, z: 0 },
    angularVelocity: { x: 0, y: 0, z: 0 },
    pitch: 0,
    yaw: 0,
    roll: 0,
    steerAngle: 0,
    finite: true,
  };
}

/** Fields a car does not simulate: the PH.1H reference car by default, none with the PH.3 powertrain. */
export function unsupportedTelemetryFields(powertrain = 'ph2-force') {
  return Object.entries(TELEMETRY_FIELDS)
    .filter(([, v]) => !v.supported && !(powertrain === 'nvde-ph3' && v.ph3))
    .map(([k]) => k);
}
