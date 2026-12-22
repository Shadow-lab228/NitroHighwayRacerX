/**
 * NVDE compatibility identifiers and vehicle-state serialisation.
 *
 * - PHYSICS_VERSION identifies the simulation model. Runs, replays and
 *   multiplayer peers must only be compared within the same version.
 * - RULESET_ID identifies scoring rules. PH.0 is experimental and is NOT
 *   eligible for the existing leaderboard (LEADERBOARD_ELIGIBLE = false):
 *   nothing in src/physics or the lab submits scores.
 * - Vehicle state is a fixed 20-float snapshot (position, orientation,
 *   velocities, inputs) for network sync or replay checkpoints. Rapier is
 *   not bit-deterministic across browsers/CPUs, so peers must exchange
 *   state snapshots and correct towards them; they cannot rely on
 *   lock-step re-simulation (see docs/physics/PH0.md).
 */
export const PHYSICS_VERSION = 'nvde-0.1.0-ph0';
export const RULESET_ID = 'nvde-ph0-experimental';
export const LEADERBOARD_ELIGIBLE = false;
export const STATE_FLOATS = 20;
const STATE_TAG = 0x4e56; // 'NV'

const t = { x: 0, y: 0, z: 0 };
const q = { x: 0, y: 0, z: 0, w: 1 };
const v = { x: 0, y: 0, z: 0 };
const w = { x: 0, y: 0, z: 0 };

/** Snapshot the vehicle into out (Float32Array(20)); returns out. */
export function encodeVehicleState(vehicle, simTime, out = new Float32Array(STATE_FLOATS)) {
  const b = vehicle.body;
  b.translation(t);
  b.rotation(q);
  b.linvel(v);
  b.angvel(w);
  out[0] = STATE_TAG;
  out[1] = 1; // layout version
  out[2] = simTime;
  out[3] = t.x; out[4] = t.y; out[5] = t.z;
  out[6] = q.x; out[7] = q.y; out[8] = q.z; out[9] = q.w;
  out[10] = v.x; out[11] = v.y; out[12] = v.z;
  out[13] = w.x; out[14] = w.y; out[15] = w.z;
  out[16] = vehicle.input.throttle;
  out[17] = vehicle.input.brake;
  out[18] = vehicle.input.steer;
  out[19] = vehicle.telemetry.groundedWheels;
  return out;
}

/** Validate a snapshot; returns false for wrong tag/version or any non-finite value. */
export function isValidVehicleState(s) {
  if (!s || s.length !== STATE_FLOATS || s[0] !== STATE_TAG || s[1] !== 1) return false;
  for (let i = 0; i < STATE_FLOATS; i++) if (!Number.isFinite(s[i])) return false;
  const qn = Math.hypot(s[6], s[7], s[8], s[9]);
  return Math.abs(qn - 1) < 1e-3;
}

/** Apply a snapshot to a vehicle (hard correction). Returns false if rejected. */
export function applyVehicleState(vehicle, s) {
  if (!isValidVehicleState(s)) return false;
  const b = vehicle.body;
  b.setTranslation({ x: s[3], y: s[4], z: s[5] }, true);
  b.setRotation({ x: s[6], y: s[7], z: s[8], w: s[9] }, true);
  b.setLinvel({ x: s[10], y: s[11], z: s[12] }, true);
  b.setAngvel({ x: s[13], y: s[14], z: s[15] }, true);
  vehicle.setInput(s[16], s[17], s[18]);
  return true;
}
