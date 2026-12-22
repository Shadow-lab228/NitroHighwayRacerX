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

  /** Maximum centre-line angle allowed at this forward speed. */
  function maxAngleAt(speedMs) {
    const r = Math.abs(speedMs) / s.speedReferenceMs;
    return s.maxAngleRad / (1 + r * r);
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
