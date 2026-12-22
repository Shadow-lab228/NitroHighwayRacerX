/**
 * PH.0 drivetrain: only what the prototype needs to be driven.
 *
 *   - Throttle: total drive force = min(force cap, efficiency × power / v),
 *     split front/rear by a fixed torque share (AWD), and each wheel's share
 *     is limited by its own traction (mu × surface grip × measured load).
 *   - Brake: total brake force split front/rear, traction-limited per wheel.
 *   - Reverse: brake held at (near) standstill with no throttle reverses,
 *     capped to a low speed.
 *
 * NOT simulated yet (reported as unsupported in telemetry, never faked):
 * engine RPM, torque curve, gears, clutch, differential, engine braking,
 * traction control, ABS, nitro, wheel spin dynamics.
 */

export const DRIVETRAIN_FEATURES = Object.freeze({
  throttle: true,
  braking: true,
  reverse: true,
  powerLimitedForce: true,
  tractionLimitedForce: true,
  engineRpm: false,
  torqueCurve: false,
  transmission: false,
  clutch: false,
  differential: false,
  engineBraking: false,
  tractionControl: false,
  abs: false,
  nitro: false,
});

const REVERSE_ENGAGE_SPEED_MS = 0.8;

export function createDrivetrain(spec) {
  const d = spec.drivetrain;
  const state = {
    throttle: 0,
    brake: 0,
    reversing: false,
    totalDriveN: 0,
    totalBrakeN: 0,
  };

  function sanitize(v) {
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  }

  /**
   * Compute per-wheel drive and brake forces.
   * wheels: [{ front, load, gripMu, inContact }] in FL, FR, RL, RR order.
   * out: { drive: Float64Array(4), brake: Float64Array(4) } (N, + = forwards).
   */
  function update(input, forwardSpeedMs, wheels, out) {
    const throttle = sanitize(input.throttle);
    const brake = sanitize(input.brake);
    state.throttle = throttle;
    state.brake = brake;

    // Reverse logic: brake at standstill without throttle engages reverse.
    if (brake > 0 && throttle === 0 && forwardSpeedMs < REVERSE_ENGAGE_SPEED_MS) {
      state.reversing = true;
    } else if (throttle > 0 || brake === 0) {
      state.reversing = state.reversing && forwardSpeedMs < -0.2 && brake > 0;
    }

    let totalDrive = 0;
    let totalBrake = 0;
    if (state.reversing) {
      const speedRoom = Math.max(0, 1 - Math.max(0, -forwardSpeedMs) / d.maxReverseSpeedMs);
      totalDrive = -d.maxReverseForceN * brake * speedRoom;
    } else {
      const v = Math.max(1, Math.abs(forwardSpeedMs));
      const powerLimited = (d.drivelineEfficiency * d.peakPowerW) / v;
      totalDrive = throttle * Math.min(d.maxDriveForceN, powerLimited);
      totalBrake = brake * d.maxBrakeForceN;
    }
    state.totalDriveN = totalDrive;
    state.totalBrakeN = totalBrake;

    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const driveShare = (w.front ? d.frontTorqueShare : 1 - d.frontTorqueShare) / 2;
      const brakeShare = (w.front ? d.brakeFrontShare : 1 - d.brakeFrontShare) / 2;
      const tractionN = w.inContact ? w.gripMu * Math.max(0, w.load) : 0;
      let drive = totalDrive * driveShare;
      if (Math.abs(drive) > tractionN) drive = Math.sign(drive) * tractionN;
      let brakeN = totalBrake * brakeShare;
      if (brakeN > tractionN) brakeN = tractionN;
      out.drive[i] = drive;
      out.brake[i] = brakeN;
    }
    return out;
  }

  function reset() {
    state.throttle = 0;
    state.brake = 0;
    state.reversing = false;
    state.totalDriveN = 0;
    state.totalBrakeN = 0;
  }

  return { update, reset, state, features: DRIVETRAIN_FEATURES };
}
