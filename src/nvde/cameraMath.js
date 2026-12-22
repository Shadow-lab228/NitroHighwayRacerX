/**
 * NVDE chase-camera orientation helpers (PH.1H). Pure functions on a unit
 * quaternion {x, y, z, w} so they can be tested in Node without three.js.
 *
 * PH.1 took the camera heading from a 'YXZ' Euler decomposition of the
 * chassis. That decomposition is discontinuous when the chassis pitches
 * through ±90° (nose-down after a mega ramp, end-over-end tumbles): the yaw
 * flips by 180° in one frame and the camera swings round. These helpers use
 * the chassis axes directly instead:
 *   heading = direction of the chassis forward axis in the ground plane,
 *             kept from the previous frame while the nose points almost
 *             straight up or down (no meaningful heading);
 *   roll    = asin of the right axis' vertical component: continuous,
 *             0 when level and also when upside down, so the camera never
 *             flips its tilt sign mid-roll.
 */

/** Rotate v by q (q·v·q⁻¹). */
export function rotateVec(q, vx, vy, vz) {
  const { x, y, z, w } = q;
  const ix = w * vx + y * vz - z * vy;
  const iy = w * vy + z * vx - x * vz;
  const iz = w * vz + x * vy - y * vx;
  const iw = -x * vx - y * vy - z * vz;
  return {
    x: ix * w + iw * -x + iy * -z - iz * -y,
    y: iy * w + iw * -y + iz * -x - ix * -z,
    z: iz * w + iw * -z + ix * -y - iy * -x,
  };
}

/** Minimum horizontal length of the forward axis for a usable heading. */
export const HEADING_MIN_HORIZONTAL = 0.25;

/**
 * Chassis heading (three.js yaw: rotation about +Y, 0 = facing -Z).
 * Returns prevYaw when the forward axis is near vertical.
 */
export function chaseHeading(q, prevYaw = 0) {
  const f = rotateVec(q, 0, 0, -1);
  const h = Math.hypot(f.x, f.z);
  if (h < HEADING_MIN_HORIZONTAL) return prevYaw;
  // While upside down and pitched past vertical the forward axis points
  // backwards; that is still the car's nose direction, so use it as is.
  return Math.atan2(-f.x, -f.z);
}

/** Continuous roll indicator in [-π/2, π/2]; same sign as a three.js 'YXZ' Euler z for small angles. */
export function chaseRoll(q) {
  const r = rotateVec(q, 1, 0, 0);
  return Math.asin(Math.max(-1, Math.min(1, r.y)));
}

/** Shortest signed angle a - b in (-π, π]. */
export function angleDiff(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

/** A camera target that moved further than this in one frame is a reset, not motion. */
export const CAMERA_SNAP_DISTANCE_M = 12;

export function isDiscontinuity(prev, next, limit = CAMERA_SNAP_DISTANCE_M) {
  if (!prev || !Number.isFinite(prev.x)) return true;
  return Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z) > limit;
}
