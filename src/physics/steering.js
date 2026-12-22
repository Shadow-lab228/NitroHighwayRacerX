/**
 * Steering: speed-sensitive lock, rate limiting and Ackermann geometry.
 * Input convention: steer +1 = full right, -1 = full left.
 * Output angles: road-wheel angle in radians, positive = towards the right.
 */
export function createSteering(spec) {
  const s = spec.steering;
  if (s.mode === 'direct' || s.mode === 'assisted') return createPh2Steering(spec);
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

/**
 * PH.2 steering controller (profiles' `direct` and `assisted` modes).
 *
 * Input shaping, not forces: the controller only decides the road-wheel
 * angle; every lateral force still comes from the tyres.
 *   - Digital keys / touch (input exactly 0 or ±1): the request ramps from
 *     centre to full in riseSecLow at parking speed and riseSecHigh at
 *     speedForHighMs and above (progressive, no dead time), and returns to
 *     centre in returnSec.
 *   - Analogue input (gamepad, |x| strictly between 0 and 1): progressive
 *     curve sign(x)·|x|^analogExponent, same rate limits.
 *   - Lock: speed-sensitive base lock maxAngle / (1 + (v / vRef)²).
 *   - Assisted: the lock is also capped at the angle that asks the tyres for
 *     `lateralLimitG` at this speed: kinematic angle atan(L·a / v²) plus the
 *     front slip angle the tyre curve needs for that acceleration. The cap is
 *     lifted while the rear slides (rear slip > slipReleaseRad) so the driver
 *     can counter-steer and hold a drift.
 *   - The road-wheel actuator is rate limited (rateRadPerSec).
 */
export function createPh2Steering(spec) {
  const s = spec.steering;
  const wheelbase = spec.dimensions.wheelbase;
  const track = spec.dimensions.trackFront;
  const tyre = spec.tyre || {};
  const mu = Number.isFinite(tyre.mu) ? tyre.mu : 1.15;
  const B = Number.isFinite(tyre.B) ? tyre.B : 9.1;
  const C = Number.isFinite(tyre.C) ? tyre.C : 1.9;
  const limitG = Number.isFinite(s.lateralLimitG) && s.lateralLimitG > 0 ? s.lateralLimitG : 0;
  // Slip angle the tyre curve needs for limitG: sin(C·atan(B·α)) = limitG / μ.
  const ratio = Math.min(0.999, limitG / mu);
  const slipForLimit = limitG ? Math.tan(Math.asin(ratio) / C) / B : 0;
  const slipShare = Number.isFinite(s.assistSlipShare) ? s.assistSlipShare : 0.4;
  let angle = 0;
  let request = 0;
  let capped = false;

  function baseAngleAt(speedMs) {
    const r = Math.abs(speedMs) / s.speedReferenceMs;
    return s.maxAngleRad / (1 + r * r);
  }

  function assistAngleAt(speedMs) {
    const v2 = speedMs * speedMs;
    if (!limitG || v2 < 1) return Infinity;
    // Kinematic angle plus part of the steady-state slip angle: the yaw
    // response of a quick key press overshoots the steady state, so asking
    // for the whole slip angle at once lets the car rotate past the target.
    return Math.atan((wheelbase * limitG * 9.81) / v2) + slipShare * slipForLimit;
  }

  function maxAngleAt(speedMs, rearSlip = 0) {
    const base = baseAngleAt(speedMs);
    if (!limitG || Math.abs(rearSlip) > s.slipReleaseRad) return base;
    return Math.min(base, assistAngleAt(speedMs));
  }

  function shape(input, speedMs, dt) {
    const a = Math.abs(input);
    const analog = a > 1e-6 && Math.abs(a - 1) > 1e-6;
    const target = analog ? Math.sign(input) * Math.pow(a, s.analogExponent) : input;
    const sp = Math.min(1, Math.abs(speedMs) / s.speedForHighMs);
    const rise = s.riseSecLow + (s.riseSecHigh - s.riseSecLow) * sp;
    const returning = Math.abs(target) < Math.abs(request) - 1e-9 || (request !== 0 && Math.sign(target) !== Math.sign(request));
    const rate = (returning ? 1 / Math.max(1e-3, s.returnSec) : 1 / Math.max(1e-3, rise)) * dt;
    request += Math.max(-rate, Math.min(rate, target - request));
    return request;
  }

  function update(steerInput, speedMs, dt, ctx = null) {
    const input = Number.isFinite(steerInput) ? Math.max(-1, Math.min(1, steerInput)) : 0;
    const v = Number.isFinite(speedMs) ? speedMs : 0;
    const rearSlip = ctx && Number.isFinite(ctx.rearSlip) ? ctx.rearSlip : 0;
    const req = shape(input, v, dt);
    const lock = maxAngleAt(v, rearSlip);
    capped = limitG > 0 && lock < baseAngleAt(v) - 1e-9;
    const target = req * lock;
    const maxDelta = s.rateRadPerSec * dt;
    angle += Math.max(-maxDelta, Math.min(maxDelta, target - angle));
    return angle;
  }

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
    out[0] = sign * (a > 0 ? outer : inner);
    out[1] = sign * (a > 0 ? inner : outer);
    return out;
  }

  function reset() {
    angle = 0;
    request = 0;
    capped = false;
  }

  return {
    mode: s.mode,
    update,
    ackermann,
    maxAngleAt,
    baseAngleAt,
    assistAngleAt,
    reset,
    get angle() { return angle; },
    get request() { return request; },
    get capped() { return capped; },
  };
}
