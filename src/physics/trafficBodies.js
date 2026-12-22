/**
 * NVDE PH.1: lightweight physical stand-ins for nearby traffic.
 *
 * Hybrid model (see docs/physics/PH1.md):
 *   - the player is the only fully dynamic vehicle;
 *   - the few traffic cars near the player get a pooled kinematic cuboid
 *     that follows the existing traffic AI exactly (position-based), so
 *     the player can physically hit, push against and bounce off them;
 *   - every other traffic car keeps the legacy lightweight simulation and
 *     has no physics at all.
 *
 * Kinematic bodies have infinite mass: traffic is never knocked off its
 * path in PH.1 (traffic reaction is PH.5). Bodies are pooled and disabled
 * when unused, so the body count is bounded by `poolSize`.
 */
import { GROUP_WORLD, interactionGroups } from './vehicle.js';

const ALL = 0xffff;

export function createTrafficBodies(physics, { poolSize = 10 } = {}) {
  const { RAPIER, world } = physics;
  const pool = [];
  const byHandle = new Map();
  for (let i = 0; i < poolSize; i++) {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -1000 - i * 10, 0)
    );
    body.setEnabled(false);
    pool.push({ body, collider: null, key: null, dims: null, active: false });
  }
  const stats = { assigned: 0, teleports: 0, maxActive: 0 };
  const seen = new Set();

  function ensureCollider(slot, hx, hy, hz) {
    const d = slot.dims;
    if (slot.collider && d && Math.abs(d.hx - hx) < 1e-3 && Math.abs(d.hy - hy) < 1e-3 && Math.abs(d.hz - hz) < 1e-3) return;
    if (slot.collider) {
      byHandle.delete(slot.collider.handle);
      world.removeCollider(slot.collider, false);
    }
    const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(0, hy, 0)
      .setFriction(0.4)
      .setRestitution(0.1)
      .setCollisionGroups(interactionGroups(GROUP_WORLD, ALL));
    slot.collider = world.createCollider(desc, slot.body);
    slot.dims = { hx, hy, hz };
    byHandle.set(slot.collider.handle, slot);
  }

  /**
   * entries: [{ key, x, y, z, q: {x,y,z,w}, halfWidth, height, halfLength }]
   * in physics space, at most poolSize (extra entries are ignored). A slot
   * keeps following the same key with setNextKinematic*; a slot that starts
   * following a new key is teleported.
   */
  function sync(entries, count = entries.length) {
    seen.clear();
    const n = Math.min(count, pool.length);
    for (let i = 0; i < n; i++) seen.add(entries[i].key);
    // Free slots whose car is no longer near.
    for (const slot of pool) {
      if (slot.active && !seen.has(slot.key)) {
        slot.active = false;
        slot.key = null;
        slot.body.setEnabled(false);
      }
    }
    let active = 0;
    for (let i = 0; i < n; i++) {
      const e = entries[i];
      let slot = pool.find((s) => s.active && s.key === e.key);
      if (!slot) {
        slot = pool.find((s) => !s.active);
        if (!slot) break;
        slot.active = true;
        slot.key = e.key;
        ensureCollider(slot, e.halfWidth, e.height / 2, e.halfLength);
        slot.body.setEnabled(true);
        slot.body.setTranslation({ x: e.x, y: e.y, z: e.z }, true);
        slot.body.setRotation(e.q, true);
        stats.teleports += 1;
        stats.assigned += 1;
      } else {
        slot.body.setNextKinematicTranslation({ x: e.x, y: e.y, z: e.z });
        slot.body.setNextKinematicRotation(e.q);
      }
      active += 1;
    }
    if (active > stats.maxActive) stats.maxActive = active;
    return active;
  }

  function isTrafficCollider(handle) {
    return byHandle.has(handle);
  }

  function activeCount() {
    let n = 0;
    for (const s of pool) if (s.active) n += 1;
    return n;
  }

  function clear() {
    for (const slot of pool) {
      slot.active = false;
      slot.key = null;
      slot.body.setEnabled(false);
    }
  }

  function dispose() {
    if (physics.disposed) return;
    for (const slot of pool) world.removeRigidBody(slot.body);
    pool.length = 0;
    byHandle.clear();
  }

  return { sync, isTrafficCollider, activeCount, clear, dispose, stats, poolSize };
}
