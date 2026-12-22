/**
 * Steering: speed-sensitive lock, rate limiting and Ackermann geometry.
 * Input convention: steer +1 = full right, -1 = full left.
 * Output angles: road-wheel angle in radians, positive = towards the right.
 */
export function createSteering(spec) {
  const s = spec.steering;
  const wheelbase = spec.dimensions.wheelbase;
  const track = spec.dimensions.trackFront;
  let angle = 0; // centre-line (bicycle) angle, rad

  // PH.1H digital-input steering assist (optional, spec.steering.lateralLimitG):
  // a keyboard or touch button can only ask for full lock, so the lock is
  // also capped at the kinematic angle that would demand `lateralLimitG` of
  // lateral acceleration at this speed: tan(δ) = L·a / v². This is the
  // input mapping of a digital controller, not a change to the tyres or
  // the chassis; null/0 disables it (PH.1 behaviour).
  const limitG = Number.isFinite(s.lateralLimitG) && s.lateralLimitG > 0 ? s.lateralLimitG : 0;

  /** Maximum centre-line angle allowed at this forward speed. */
  function maxAngleAt(speedMs) {
    const r = Math.abs(speedMs) / s.speedReferenceMs;
    const base = s.maxAngleRad / (1 + r * r);
    if (!limitG) return base;
    const v2 = speedMs * speedMs;
    if (v2 < 1) return base;
    return Math.min(base, Math.atan((wheelbase * limitG * 9.81) / v2));
  }

  function update(steerInput, speedMs, dt) {
    const input = Number.isFinite(steerInput) ? Math.max(-1, Math.min(1, steerInput)) : 0;
    const target = input * maxAngleAt(speedMs);
    const maxDelta = s.rateRadPerSec * dt;
    const delta = Math.max(-maxDelta, Math.min(maxDelta, target - angle));
    angle += delta;
    return angle;
  }

  /**
   * Split the centre-line angle into left and right road-wheel angles with
   * Ackermann geometry (inner wheel turns more). Writes into out[0], out[1].
   */
  function ackermann(out) {
    const a = angle;
    if (Math.abs(a) < 1e-5) {
      out[0] = a;
      out[1] = a;
      return out;
    }
    const radius = wheelbase / Math.tan(Math.abs(a));
    const inner = Math.atan(wheelbase / Math.max(0.01, radius - track / 2));
    const outer = Math.atan(wheelbase / (radius + track / 2));
    const sign = Math.sign(a);
    // Turning right (a > 0): the right wheel is inner.
    out[0] = sign * (a > 0 ? outer : inner); // left wheel
    out[1] = sign * (a > 0 ? inner : outer); // right wheel
    return out;
  }

  function reset() {
    angle = 0;
  }

  return {
    update,
    ackermann,
    maxAngleAt,
    reset,
    get angle() {
      return angle;
    },
  };
}
